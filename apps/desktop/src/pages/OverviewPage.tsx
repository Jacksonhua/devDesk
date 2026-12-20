import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';

import {
  errorMessage,
  tauriApi,
  type ActivityEvent,
  type DesktopApi,
  type GitHubConnection,
  type Project,
  type Source,
  type Task,
  type TaskPriority,
} from '../api';
import { Button, PageHeader, StatePanel, StatusBadge } from '../ui';
import { TASK_STATUS_LABELS, describeActivityEvent } from './activityFormat';
import { isKnownOccurrenceTime, localDateKey } from './activityModel';
import {
  buildRecentActivity,
  buildRecentProjects,
  buildTodayTasks,
  summarizeGitHubConnection,
  type RecentProjectItem,
  type RecentProjectsView,
} from './overviewModel';
import { isoDateTime, localTimestamp, shortHash } from './projectFormat';
import {
  SOURCE_FRESHNESS_LABEL,
  SOURCE_HEALTH_LABEL,
} from './sourceFormat';
import {
  buildNeedsAttention,
  type NeedsAttentionSourceCondition,
  type NeedsAttentionSourceItem,
  type NeedsAttentionTaskItem,
} from './needsAttention';

/**
 * 0012 Overview (Dashboard): a read-only composition of already-existing typed desktop reads.
 *
 * Every number and row comes from `listProjects`, `listTasks`, `listActivityEvents`,
 * `getGitHubConnection` or `listSources` (0013 Needs Attention). There is no new backend
 * command, no SQLite access from React, no write/mutation call, no outbound request and no
 * fabricated Session/PR/AI metric.
 *
 * Refresh semantics: each source is an independent panel. A failed initial read shows the
 * shared error StatePanel with a real message and retry. A failed refresh keeps the last
 * successfully loaded data for that panel and shows an explicit stale-data warning (and a
 * page-level partial-failure summary) — never zero/empty defaults.
 */

interface PanelState<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
}

function initialPanel<T>(): PanelState<T> {
  return { data: null, loading: true, error: null };
}

function settle<T>(previous: PanelState<T>, result: PromiseSettledResult<T>): PanelState<T> {
  if (result.status === 'fulfilled') return { data: result.value, loading: false, error: null };
  return { ...previous, loading: false, error: errorMessage(result.reason) };
}

type Reload = () => void;

function PanelHeading({
  id,
  eyebrow,
  title,
  link,
}: {
  id: string;
  eyebrow: string;
  title: string;
  link: { to: string; label: string };
}) {
  return (
    <header className="overview-panel-head">
      <div>
        <p className="eyebrow">{eyebrow}</p>
        <h2 id={id}>{title}</h2>
      </div>
      <Link className="quiet-link overview-panel-link" to={link.to}>
        {link.label}
      </Link>
    </header>
  );
}

function StaleNotice({ error, onRetry }: { error: string; onRetry: Reload }) {
  return (
    <div className="overview-stale-note" role="alert">
      <p>本次刷新失败：{error}。下面仍是上次成功读取的数据。</p>
      <Button variant="ghost" onClick={onRetry}>
        重试
      </Button>
    </div>
  );
}

function PanelError({ title, error, onRetry }: { title: string; error: string; onRetry: Reload }) {
  return (
    <StatePanel
      kind="error"
      title={title}
      description={error}
      action={<Button onClick={onRetry}>重试</Button>}
    />
  );
}

function exclusionSummary(view: RecentProjectsView): string {
  const parts: string[] = [];
  if (view.archivedCount > 0) parts.push(`已归档 ${view.archivedCount}`);
  if (view.unavailableCount > 0) parts.push(`无可访问路径 ${view.unavailableCount}`);
  if (view.withoutEvidenceCount > 0) parts.push(`暂无活动证据 ${view.withoutEvidenceCount}`);
  return parts.length > 0 ? `已排除：${parts.join(' · ')}。` : '';
}

const EVIDENCE_LABEL: Record<RecentProjectItem['evidenceKind'], string> = {
  commit: '最近提交',
  activity: '最近活动',
  observation: '最近确认',
};

function RecentProjectRow({ item }: { item: RecentProjectItem }) {
  const { project, evidenceKind, evidenceAt, commit, activity } = item;
  const nameId = `overview-project-${project.id}`;
  return (
    <li className="overview-project-item">
      <article className="overview-project" aria-labelledby={nameId}>
        <div className="overview-project-head">
          <h3 id={nameId} className="overview-project-name">
            <Link to={`/projects/${project.id}`}>{project.name}</Link>
          </h3>
          <span className="overview-evidence-label">{EVIDENCE_LABEL[evidenceKind]}</span>
        </div>
        {evidenceKind === 'commit' && commit !== null && (
          <p className="overview-project-evidence">
            <span className="overview-project-subject">{commit.subject || '（无提交说明）'}</span>
            <code>{shortHash(commit.hash)}</code>
            <time dateTime={isoDateTime(commit.committedAt)}>{localTimestamp(commit.committedAt)}</time>
          </p>
        )}
        {evidenceKind === 'activity' && activity !== null && (
          <p className="overview-project-evidence">
            {activity.isBackfilled && <StatusBadge tone="attention">历史回填</StatusBadge>}
            <span className="overview-project-subject">{describeActivityEvent(activity).headline}</span>
            <time dateTime={isoDateTime(activity.occurredAt as number)}>
              {localTimestamp(activity.occurredAt as number)}
            </time>
          </p>
        )}
        {evidenceKind === 'observation' && (
          <p className="overview-project-evidence">
            <time dateTime={isoDateTime(evidenceAt)}>{localTimestamp(evidenceAt)}</time>
          </p>
        )}
        <p className="overview-project-meta">{item.availablePathCount} 个可访问路径</p>
      </article>
    </li>
  );
}

function TodayTaskRow({ task, todayKey }: { task: Task; todayKey: string }) {
  const dueToday = task.dueDate === todayKey;
  const createdToday =
    typeof task.createdAt === 'number' &&
    Number.isFinite(task.createdAt) &&
    localDateKey(task.createdAt) === todayKey;
  return (
    <li className="overview-task-item">
      <div className="overview-task-head">
        <span className="overview-task-title">{task.title}</span>
        <span className="overview-task-status">
          {task.status} · {TASK_STATUS_LABELS[task.status]}
        </span>
      </div>
      <p className="overview-task-meta">
        {dueToday && <span>今天到期 · {task.dueDate}</span>}
        {createdToday && <span>今天创建</span>}
        {task.priority !== null && <code>{task.priority}</code>}
      </p>
    </li>
  );
}

function ActivitySummaryRow({ event, unknown }: { event: ActivityEvent; unknown: boolean }) {
  const description = describeActivityEvent(event);
  const known = isKnownOccurrenceTime(event.occurredAt);
  return (
    <li
      className={`overview-activity-item${unknown ? ' is-unknown-time' : ''}`}
      data-event-id={event.id}
      data-event-type={event.eventType}
    >
      <div className="overview-activity-head">
        <span className="overview-activity-headline">{description.headline}</span>
        <span className="overview-activity-badges">
          {event.isBackfilled && <StatusBadge tone="attention">历史回填</StatusBadge>}
          {unknown && <StatusBadge tone="attention">发生时间未知 · 仅检测到</StatusBadge>}
        </span>
      </div>
      {description.detail !== null && (
        <p className="overview-activity-detail">{description.detail}</p>
      )}
      <p className="overview-activity-meta">
        <code>{event.sourceType}</code>
        {known && !unknown ? (
          <>
            <span>
              发生{' '}
              <time dateTime={isoDateTime(event.occurredAt as number)}>
                {localTimestamp(event.occurredAt as number)}
              </time>
            </span>
            <span>
              确认 <time dateTime={isoDateTime(event.collectedAt)}>{localTimestamp(event.collectedAt)}</time>
            </span>
          </>
        ) : (
          <span>
            仅检测到{' '}
            <time dateTime={isoDateTime(event.collectedAt)}>{localTimestamp(event.collectedAt)}</time>
          </span>
        )}
      </p>
      {event.isBackfilled && (
        <p className="overview-activity-note">
          历史回填：发生时间来自来源历史记录，不代表 DevDesk 刚刚观察到它。
        </p>
      )}
    </li>
  );
}

const ATTENTION_CONDITION_LABEL: Record<NeedsAttentionSourceCondition, string> = {
  health: '来源异常',
  'partial-sync': '同步部分完成',
  stale: '数据已过期',
};

const TASK_PRIORITY_LABEL: Record<TaskPriority, string> = {
  LOW: '低',
  MEDIUM: '中',
  HIGH: '高',
  URGENT: '紧急',
};

function SourceAttentionRow({ item }: { item: NeedsAttentionSourceItem }) {
  const timeLabel =
    item.condition === 'health'
      ? { prefix: '健康检查于', missing: '尚无健康检查时间' }
      : item.condition === 'partial-sync'
        ? { prefix: '同步结束于', missing: '尚无同步结束时间' }
        : { prefix: '最近成功确认于', missing: '尚无成功确认时间' };
  return (
    <li
      className="overview-attention-item"
      data-entity="source"
      data-condition={item.condition}
      data-source-id={item.sourceId}
    >
      <div className="overview-attention-item-head">
        <h4 className="overview-attention-title">{ATTENTION_CONDITION_LABEL[item.condition]}</h4>
        <StatusBadge tone="attention">
          {item.condition === 'health'
            ? `${item.healthStatus} · ${SOURCE_HEALTH_LABEL[item.healthStatus]}`
            : item.condition === 'partial-sync'
              ? 'PARTIAL'
              : 'STALE'}
        </StatusBadge>
      </div>
      <p className="overview-attention-meta">
        <span className="overview-attention-entity">{item.sourceName}</span>
        <code>{item.sourceType}</code>
        <code>{item.sourceId}</code>
        {item.reasonCode !== null && (
          <span>
            原因代码 <code>{item.reasonCode}</code>
          </span>
        )}
      </p>
      <p className="overview-attention-meta">
        <span>
          健康 <code>{item.healthStatus}</code> · {SOURCE_HEALTH_LABEL[item.healthStatus]}
        </span>
        <span>
          鲜度 <code>{item.freshness}</code> · {SOURCE_FRESHNESS_LABEL[item.freshness]}
        </span>
      </p>
      <p className="overview-attention-reason">{item.reason}</p>
      <p className="overview-attention-time">
        {item.at !== null ? (
          <>
            {timeLabel.prefix}{' '}
            <time dateTime={isoDateTime(item.at)}>{localTimestamp(item.at)}</time>
          </>
        ) : (
          timeLabel.missing
        )}
      </p>
    </li>
  );
}

function TaskAttentionRow({ item }: { item: NeedsAttentionTaskItem }) {
  return (
    <li
      className="overview-attention-item"
      data-entity="task"
      data-condition="overdue"
      data-task-id={item.taskId}
    >
      <div className="overview-attention-item-head">
        <h4 className="overview-attention-title">
          <Link to="/tasks">{item.title.trim() === '' ? '（无标题）' : item.title}</Link>
        </h4>
        <StatusBadge tone="attention">逾期 Task</StatusBadge>
      </div>
      <p className="overview-attention-meta">
        <span>
          状态 <code>{item.status}</code> · {TASK_STATUS_LABELS[item.status]}
        </span>
        <span>
          优先级{' '}
          {item.priority !== null ? (
            <>
              <code>{item.priority}</code> · {TASK_PRIORITY_LABEL[item.priority]}
            </>
          ) : (
            '未设置'
          )}
        </span>
        <span>
          截止 <time dateTime={item.dueDate}>{item.dueDate}</time>
        </span>
      </p>
      <p className="overview-attention-project">
        Project：
        {item.projectName !== null && item.projectId !== null ? (
          <Link to={`/projects/${item.projectId}`}>{item.projectName}</Link>
        ) : item.projectId !== null ? (
          <>
            未知 Project · <code>{item.projectId}</code>
          </>
        ) : (
          '未关联 Project'
        )}
      </p>
      <p className="overview-attention-reason">{item.reason}</p>
    </li>
  );
}

export default function OverviewPage({ api = tauriApi }: { api?: DesktopApi }) {
  const [projects, setProjects] = useState<PanelState<Project[]>>(initialPanel);
  const [tasks, setTasks] = useState<PanelState<Task[]>>(initialPanel);
  const [events, setEvents] = useState<PanelState<ActivityEvent[]>>(initialPanel);
  const [github, setGithub] = useState<PanelState<GitHubConnection>>(initialPanel);
  const [sources, setSources] = useState<PanelState<Source[]>>(initialPanel);
  const [refreshing, setRefreshing] = useState(true);
  const [lastLoadedAt, setLastLoadedAt] = useState<number | null>(null);
  const requestRef = useRef(0);

  async function loadOverview() {
    const requestId = ++requestRef.current;
    setRefreshing(true);
    setProjects((prev) => ({ ...prev, loading: true, error: null }));
    setTasks((prev) => ({ ...prev, loading: true, error: null }));
    setEvents((prev) => ({ ...prev, loading: true, error: null }));
    setGithub((prev) => ({ ...prev, loading: true, error: null }));
    setSources((prev) => ({ ...prev, loading: true, error: null }));

    // Independent allSettled reads: one failing source never blanks another panel.
    const [projectsResult, tasksResult, eventsResult, githubResult, sourcesResult] =
      await Promise.allSettled([
        api.listProjects(),
        api.listTasks(),
        api.listActivityEvents(),
        api.getGitHubConnection(),
        api.listSources(),
      ]);
    if (requestId !== requestRef.current) return;

    setProjects((prev) => settle(prev, projectsResult));
    setTasks((prev) => settle(prev, tasksResult));
    setEvents((prev) => settle(prev, eventsResult));
    setGithub((prev) => settle(prev, githubResult));
    setSources((prev) => settle(prev, sourcesResult));
    setRefreshing(false);
    setLastLoadedAt(Date.now());
  }

  useEffect(() => {
    void loadOverview();
    // The API object is the IPC boundary for this mount; refresh/retry are explicit actions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    return () => {
      // Ignore a late response after unmount or after the api prop changes.
      requestRef.current += 1;
    };
  }, [api]);

  const reload: Reload = () => {
    void loadOverview();
  };

  const nowMs = Date.now();
  const projectsView =
    projects.data !== null ? buildRecentProjects(projects.data, events.data ?? []) : null;
  const tasksView = tasks.data !== null ? buildTodayTasks(tasks.data, nowMs) : null;
  const activityView = events.data !== null ? buildRecentActivity(events.data) : null;
  const githubStatus = github.data !== null ? summarizeGitHubConnection(github.data) : null;
  const attentionComplete = sources.data !== null && tasks.data !== null;
  const attentionView = buildNeedsAttention(
    sources.data ?? [],
    tasks.data ?? [],
    projects.data ?? [],
    localDateKey(nowMs),
  );

  const staleFailures: string[] = [];
  if (projects.data !== null && projects.error !== null) staleFailures.push('Projects');
  if (tasks.data !== null && tasks.error !== null) staleFailures.push('Tasks');
  if (events.data !== null && events.error !== null) staleFailures.push('Activity');
  if (github.data !== null && github.error !== null) staleFailures.push('GitHub');
  if (sources.data !== null && sources.error !== null) staleFailures.push('Sources');

  return (
    <div className="page-frame overview-page">
      <PageHeader
        eyebrow="WORKSPACE / OVERVIEW"
        title="Overview"
        description="从真实的 Project、Task 与 Activity 事实源汇总本机工作状态。每块数据独立读取；未接入的来源如实说明，不显示虚构的 Session、PR 或指标。"
        actions={
          <Button variant="ghost" onClick={reload} disabled={refreshing}>
            刷新 Overview
          </Button>
        }
      />

      <p className="overview-refresh-line" role="status" aria-live="polite">
        {refreshing
          ? lastLoadedAt === null
            ? '正在读取本地数据…'
            : '正在刷新 Overview…'
          : lastLoadedAt !== null
            ? (
                <>
                  本次读取完成于{' '}
                  <time dateTime={isoDateTime(lastLoadedAt)}>{localTimestamp(lastLoadedAt)}</time>
                </>
              )
            : null}
      </p>

      {staleFailures.length > 0 && (
        <p className="overview-partial-alert form-message is-error" role="alert">
          本次刷新有 {staleFailures.length} 个来源失败（{staleFailures.join('、')}）；下面保留的是上次成功读取的数据，没有用空值或 0 替代。
        </p>
      )}

      <section className="panel overview-attention" aria-labelledby="overview-attention-heading">
        <div className="overview-attention-head">
          <div>
            <p className="eyebrow">ATTENTION</p>
            <h2 id="overview-attention-heading">Needs Attention</h2>
          </div>
          <StatusBadge
            tone={
              attentionComplete && attentionView.totalCount > 0 ? 'attention' : 'neutral'
            }
          >
            {attentionComplete ? `${attentionView.totalCount} 项` : '部分数据不可用'}
          </StatusBadge>
        </div>
        <p className="overview-attention-copy">
          被动规则摘要：仅列出已启用来源的健康异常、部分同步或 TTL 过期，以及本机日历日已过截止日期的未完成
          Task。这里只显示真实数据、原因与时间，不是通知，也不执行任何动作。
        </p>

        {sources.loading && sources.data === null && (
          <p className="overview-attention-loading" role="status">
            正在读取来源状态…
          </p>
        )}
        {tasks.loading && tasks.data === null && (
          <p className="overview-attention-loading" role="status">
            正在读取 Tasks…
          </p>
        )}

        {sources.error !== null && (
          <div className="overview-attention-alert" role="alert">
            <p>
              {sources.data === null
                ? `无法读取来源状态（${sources.error}），来源类待关注事项可能不完整。`
                : `无法读取来源状态（本次刷新失败：${sources.error}），来源类待关注事项可能不完整。下方为上次成功读取的数据。`}
            </p>
            <Button variant="ghost" onClick={reload}>
              重试
            </Button>
          </div>
        )}
        {tasks.error !== null && (
          <div className="overview-attention-alert" role="alert">
            <p>
              {tasks.data === null
                ? `无法读取 Tasks（${tasks.error}），逾期 Task 可能不完整。`
                : `无法读取 Tasks（本次刷新失败：${tasks.error}），逾期 Task 可能不完整。下方为上次成功读取的数据。`}
            </p>
            <Button variant="ghost" onClick={reload}>
              重试
            </Button>
          </div>
        )}

        {projects.data === null && projects.error !== null && attentionView.taskItems.length > 0 && (
          <p className="overview-attention-note" role="note">
            Projects 读取失败，涉及 Project 的名称暂不可用。
          </p>
        )}

        {attentionComplete && attentionView.totalCount === 0 ? (
          <p className="overview-attention-empty" role="status">
            当前没有需要关注的事项。
          </p>
        ) : attentionView.totalCount > 0 ? (
          <div className="overview-attention-groups">
            {attentionView.sourceItems.length > 0 && (
              <section
                className="overview-attention-group"
                aria-labelledby="overview-attention-sources-heading"
              >
                <h3 id="overview-attention-sources-heading">
                  来源 · {attentionView.sourceItems.length}
                </h3>
                <ul className="overview-attention-list" aria-label="需要关注的来源">
                  {attentionView.sourceItems.map((item) => (
                    <SourceAttentionRow key={item.id} item={item} />
                  ))}
                </ul>
              </section>
            )}
            {attentionView.taskItems.length > 0 && (
              <section
                className="overview-attention-group"
                aria-labelledby="overview-attention-tasks-heading"
              >
                <h3 id="overview-attention-tasks-heading">
                  Task · {attentionView.taskItems.length}
                </h3>
                <ul className="overview-attention-list" aria-label="需要关注的 Task">
                  {attentionView.taskItems.map((item) => (
                    <TaskAttentionRow key={item.id} item={item} />
                  ))}
                </ul>
              </section>
            )}
          </div>
        ) : null}
      </section>

      <div className="overview-columns">
        <div className="overview-column">
          <section
            className="panel overview-panel overview-tasks"
            aria-labelledby="overview-tasks-heading"
          >
            <PanelHeading
              id="overview-tasks-heading"
              eyebrow="TODAY"
              title="今日 Task"
              link={{ to: '/tasks', label: '查看 Tasks' }}
            />
            <p className="overview-panel-copy">
              今日 Task = 截止日期为今天，或创建于今天的未删除 Task（本机日历日）。
            </p>

            {tasksView === null ? (
              tasks.loading ? (
                <StatePanel
                  kind="loading"
                  title="正在读取 Tasks…"
                  description="正在从本地 Task 事实源读取未删除的 Task。"
                />
              ) : (
                <PanelError
                  title="无法读取 Tasks"
                  error={tasks.error ?? '未知错误'}
                  onRetry={reload}
                />
              )
            ) : (
              <>
                {tasks.error !== null && <StaleNotice error={tasks.error} onRetry={reload} />}
                <p className="overview-total-line">
                  今日 <strong>{tasksView.todayTotal}</strong> 个 · 全部未删除 Task{' '}
                  <strong>{tasksView.liveTotal}</strong> 个
                </p>

                {!tasksView.hasLiveTasks ? (
                  <StatePanel
                    kind="empty"
                    title="还没有 Task"
                    description="当前没有未删除的 Task。创建第一个 Task 后，今日事项与状态分布会显示在这里。"
                    action={
                      <Link className="ui-link-button" to="/tasks">
                        前往 Tasks 创建
                      </Link>
                    }
                  />
                ) : (
                  <>
                    {tasksView.hasTodayTasks ? (
                      <>
                        <ul className="overview-task-list" aria-label="今日 Task">
                          {tasksView.todayItems.map((task) => (
                            <TodayTaskRow key={task.id} task={task} todayKey={tasksView.todayKey} />
                          ))}
                        </ul>
                        {tasksView.moreTodayCount > 0 && (
                          <p className="overview-more-note">
                            另有 {tasksView.moreTodayCount} 个今日 Task 未在此列出；前往 Tasks 查看全部。
                          </p>
                        )}
                      </>
                    ) : (
                      <StatePanel
                        kind="empty"
                        title="今天没有到期或新建的 Task"
                        description="今日 Task 只包含截止日期为今天或创建于今天的未删除 Task；下方仍显示全部未删除 Task 的状态分布。"
                        action={
                          <Link className="ui-link-button" to="/tasks">
                            查看全部 Tasks
                          </Link>
                        }
                      />
                    )}

                    <h3 className="overview-distribution-heading">状态分布 · 全部未删除 Task</h3>
                    <ul className="overview-distribution" aria-label="全部未删除 Task 状态分布">
                      {tasksView.distribution.map((entry) => (
                        <li
                          key={entry.status}
                          data-status={entry.status}
                          aria-label={`${entry.status} · ${entry.label}：${entry.count} 个`}
                        >
                          <span className="overview-distribution-label">
                            <code>{entry.status}</code> · {entry.label}
                          </span>
                          <span className="overview-distribution-count">{entry.count}</span>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </>
            )}
          </section>

          <section
            className="panel overview-panel overview-projects"
            aria-labelledby="overview-projects-heading"
          >
            <PanelHeading
              id="overview-projects-heading"
              eyebrow="RECENT"
              title="最近项目"
              link={{ to: '/projects', label: '查看 Projects' }}
            />
            <p className="overview-panel-copy">
              仅显示已确认、活跃且至少有一个可访问路径的 Project；按最近提交、活动或确认证据排序，最多 5
              个。候选、归档与失联 Project 不会出现。
            </p>

            {projectsView === null ? (
              projects.loading ? (
                <StatePanel
                  kind="loading"
                  title="正在读取 Projects…"
                  description="正在从本地 Project 列表读取已确认项目与路径可用性。"
                />
              ) : (
                <PanelError
                  title="无法读取 Projects"
                  error={projects.error ?? '未知错误'}
                  onRetry={reload}
                />
              )
            ) : (
              <>
                {projects.error !== null && <StaleNotice error={projects.error} onRetry={reload} />}
                {events.data === null && events.error !== null && (
                  <p className="overview-panel-note" role="note">
                    Activity 读取失败，最近项目排序暂未计入活动证据。
                  </p>
                )}

                {projectsView.items.length === 0 ? (
                  <StatePanel
                    kind="empty"
                    title={
                      projects.data !== null && projects.data.length === 0
                        ? '还没有已确认的 Project'
                        : '暂无可显示的最近项目'
                    }
                    description={
                      projects.data !== null && projects.data.length === 0
                        ? '自动发现只会产生候选。在 Projects 中确认本地工作副本后，这里才会显示真实项目与活动证据。'
                        : `没有同时满足“已确认、活跃、有可访问路径、有真实证据”的 Project。${exclusionSummary(projectsView)}`
                    }
                    action={
                      <Link className="ui-link-button" to="/projects">
                        前往 Projects
                      </Link>
                    }
                  />
                ) : (
                  <ol className="overview-project-list" aria-label="最近项目">
                    {projectsView.items.map((item) => (
                      <RecentProjectRow key={item.project.id} item={item} />
                    ))}
                  </ol>
                )}

                <p className="overview-panel-foot">
                  已确认 Project {projectsView.totalCount} 个 · 符合条件 {projectsView.eligibleCount}{' '}
                  个 · 显示 {projectsView.items.length} 个
                  {projectsView.moreCount > 0 ? ` · 另有 ${projectsView.moreCount} 个未显示` : ''}
                  {exclusionSummary(projectsView) !== ''
                    ? ` · ${exclusionSummary(projectsView)}`
                    : ''}
                </p>
              </>
            )}
          </section>
        </div>

        <div className="overview-column">
          <section
            className="panel overview-panel overview-activity"
            aria-labelledby="overview-activity-heading"
          >
            <PanelHeading
              id="overview-activity-heading"
              eyebrow="RECENT"
              title="最近活动"
              link={{ to: '/activity', label: '查看 Activity' }}
            />
            <p className="overview-panel-copy">
              来自只读时间线的摘要：已确认发生时间与“仅检测到”分开显示，历史回填不会当成刚刚发生。
            </p>

            {activityView === null ? (
              events.loading ? (
                <StatePanel
                  kind="loading"
                  title="正在读取 Activity…"
                  description="正在从本地数据库读取默认可见的活动事件。"
                />
              ) : (
                <PanelError
                  title="无法读取 Activity"
                  error={events.error ?? '未知错误'}
                  onRetry={reload}
                />
              )
            ) : (
              <>
                {events.error !== null && <StaleNotice error={events.error} onRetry={reload} />}
                {activityView.knownTotal === 0 && activityView.unknownTotal === 0 ? (
                  <StatePanel
                    kind="empty"
                    title="还没有 Activity 记录"
                    description="Activity 只记录来源证据能证明的发生或变化；首次发现只建立基线，不伪造历史事件。"
                    action={
                      <Link className="ui-link-button" to="/activity">
                        打开 Activity
                      </Link>
                    }
                  />
                ) : (
                  <>
                    <p className="overview-total-line">
                      已确认发生 {activityView.knownTotal} 条
                      {activityView.unknownTotal > 0
                        ? ` · 发生时间未知（仅检测到）${activityView.unknownTotal} 条`
                        : ''}
                    </p>

                    {activityView.known.length > 0 ? (
                      <ol
                        className="overview-activity-list"
                        aria-label="已确认发生时间的最近活动"
                      >
                        {activityView.known.map((event) => (
                          <ActivitySummaryRow key={event.id} event={event} unknown={false} />
                        ))}
                      </ol>
                    ) : (
                      <p className="overview-more-note">没有带已确认发生时间的记录。</p>
                    )}
                    {activityView.hiddenKnownCount > 0 && (
                      <p className="overview-more-note">
                        另有 {activityView.hiddenKnownCount} 条已确认发生的记录，前往 Activity 查看全部。
                      </p>
                    )}

                    {activityView.unknown.length > 0 && (
                      <section
                        className="overview-activity-unknown"
                        aria-labelledby="overview-activity-unknown-heading"
                      >
                        <h3 id="overview-activity-unknown-heading">发生时间未知 · 仅检测到</h3>
                        <p className="overview-unknown-note">
                          这些记录没有可确认的发生时间，不归入已确认发生，也不代表发生在今天；只显示
                          DevDesk 检测到的时间。
                        </p>
                        <ol className="overview-activity-list" aria-label="发生时间未知的 Activity">
                          {activityView.unknown.map((event) => (
                            <ActivitySummaryRow key={event.id} event={event} unknown />
                          ))}
                        </ol>
                        {activityView.hiddenUnknownCount > 0 && (
                          <p className="overview-more-note">
                            另有 {activityView.hiddenUnknownCount} 条发生时间未知的记录。
                          </p>
                        )}
                      </section>
                    )}
                  </>
                )}
              </>
            )}
          </section>

          <section
            className="panel overview-panel overview-github"
            aria-labelledby="overview-github-heading"
          >
            <PanelHeading
              id="overview-github-heading"
              eyebrow="UPSTREAM · GITHUB"
              title="GitHub"
              link={{ to: '/github', label: '打开 GitHub' }}
            />

            {githubStatus === null ? (
              github.loading ? (
                <StatePanel
                  kind="loading"
                  title="正在读取 GitHub 状态…"
                  description="只读取本机保存的非机密连接状态，不访问网络。"
                />
              ) : (
                <PanelError
                  title="无法读取 GitHub 状态"
                  error={github.error ?? '未知错误'}
                  onRetry={reload}
                />
              )
            ) : (
              <>
                {github.error !== null && <StaleNotice error={github.error} onRetry={reload} />}
                <div className="overview-upstream-status">
                  <div className="overview-upstream-head">
                    <StatusBadge tone={githubStatus.tone}>{githubStatus.badgeLabel}</StatusBadge>
                  </div>
                  <h3>{githubStatus.headline}</h3>
                  <p>{githubStatus.detail}</p>
                  <Link className="quiet-link" to="/github">
                    {githubStatus.actionLabel}
                  </Link>
                </div>
                <p className="overview-panel-foot">
                  只显示真实连接状态与已有的只读同步入口；此页不访问网络，不虚构 PR / Issue 数量。
                </p>
              </>
            )}
          </section>

          <section
            className="panel overview-panel overview-agent"
            aria-labelledby="overview-agent-heading"
          >
            <PanelHeading
              id="overview-agent-heading"
              eyebrow="UPSTREAM · AGENT"
              title="Agent 会话"
              link={{ to: '/agents', label: '查看 Agents' }}
            />
            <StatePanel
              kind="unavailable"
              title="尚未接入 Agent 数据"
              description="当前版本尚未接入 Agent 会话数据源，因此没有 Session、状态、活动或指标可显示。接入真实来源后会复用这里，而不会创建假会话。"
            />
          </section>
        </div>
      </div>
    </div>
  );
}
