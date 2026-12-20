import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  Bot,
  CircleAlert,
  CircleCheck,
  FolderKanban,
  GitBranch,
  LoaderCircle,
  RefreshCw,
} from 'lucide-react';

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
import { Button, PageHeader, StatePanel, StatusBadge, type BadgeTone } from '../ui';
import { TASK_STATUS_LABELS, describeActivityEvent } from './activityFormat';
import {
  formatActivityDateHeading,
  isKnownOccurrenceTime,
  localDateKey,
} from './activityModel';
import {
  buildRecentActivity,
  buildRecentProjects,
  buildTodayTasks,
  resolveActivityProjectLabel,
  summarizeGitHubConnection,
  type RecentProjectItem,
  type RecentProjectsView,
} from './overviewModel';
import { isoDateTime, localTimestamp, shortHash } from './projectFormat';
import {
  SOURCE_FRESHNESS_LABEL,
  SOURCE_HEALTH_LABEL,
  SOURCE_SYNC_LABEL,
} from './sourceFormat';
import {
  buildNeedsAttention,
  type NeedsAttentionSourceCondition,
  type NeedsAttentionSourceItem,
  type NeedsAttentionTaskItem,
} from './needsAttention';

/**
 * Overview V2: a compact, read-only personal developer workbench.
 *
 * Every number and row still comes only from the existing typed reads:
 * `listProjects`, `listTasks`, `listActivityEvents`, `getGitHubConnection` and
 * `listSources`. There is no new backend command, no SQLite access from React, no
 * write/mutation call, no outbound request and no fabricated Session/PR/AI metric.
 * Initial failures show a real error; failed refreshes keep the last good data and mark it
 * stale instead of replacing it with zero or empty defaults.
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
        <ArrowRight size={13} strokeWidth={1.8} aria-hidden="true" />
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

function InlineEmpty({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children?: ReactNode;
}) {
  return (
    <div className="overview-empty" role="status">
      <h3>{title}</h3>
      {description !== undefined && <p>{description}</p>}
      {children !== undefined && <div className="overview-empty-action">{children}</div>}
    </div>
  );
}

function exclusionSummary(view: RecentProjectsView): string {
  const parts: string[] = [];
  if (view.archivedCount > 0) parts.push(`已归档 ${view.archivedCount}`);
  if (view.unavailableCount > 0) parts.push(`无可访问路径 ${view.unavailableCount}`);
  if (view.withoutEvidenceCount > 0) parts.push(`暂无活动证据 ${view.withoutEvidenceCount}`);
  return parts.length > 0 ? `已排除：${parts.join(' · ')}。` : '';
}

function workspaceStateLabel(item: RecentProjectItem): string {
  if (item.workspace.pathKind === 'nonGit') return '非 Git 项目';
  if (item.workspace.branchLabel === null) return 'Git 状态未读取';
  return item.workspace.workingTreeLabel ?? '工作区状态待确认';
}

function workspaceStateClass(item: RecentProjectItem): string {
  if (item.workspace.pathKind === 'nonGit') return 'is-non-git';
  return `is-${item.workspace.workingTreeState ?? 'unknown'}`;
}

function RecentProjectRow({ item }: { item: RecentProjectItem }) {
  const { project, commit, activity, evidenceKind, evidenceAt, workspace } = item;
  const nameId = `overview-project-${project.id}`;
  const hasKnownActivity =
    activity !== null && isKnownOccurrenceTime(activity.occurredAt);
  return (
    <li className="overview-project-item">
      <article className="overview-project" aria-labelledby={nameId}>
        <div className="overview-project-head">
          <div className="overview-project-title-line">
            <span className="overview-project-glyph" aria-hidden="true">
              <FolderKanban size={15} strokeWidth={1.8} />
            </span>
            <h3 id={nameId} className="overview-project-name">
              <Link to={`/projects/${project.id}`}>{project.name}</Link>
            </h3>
            {workspace.branchLabel !== null ? (
              <span className="overview-branch" title="最近观察到的 Git 分支">
                <GitBranch size={12} strokeWidth={1.9} aria-hidden="true" />
                <code>{workspace.branchLabel}</code>
              </span>
            ) : null}
            <span
              className={`overview-workspace-state ${workspaceStateClass(item)}`}
              title={workspace.workingTreeDetail ?? undefined}
            >
              <i aria-hidden="true" />
              {workspaceStateLabel(item)}
            </span>
          </div>
          <Link
            className="overview-project-open"
            to={`/projects/${project.id}`}
            aria-label={`查看项目 ${project.name}`}
          >
            <ArrowRight size={15} strokeWidth={1.8} aria-hidden="true" />
          </Link>
        </div>

        {commit !== null ? (
          <p className="overview-project-commit">
            <code className="overview-commit-hash">{shortHash(commit.hash)}</code>
            <span className="overview-commit-subject">
              {commit.subject || '（无提交说明）'}
            </span>
            <time dateTime={isoDateTime(commit.committedAt)}>
              {localTimestamp(commit.committedAt)}
            </time>
          </p>
        ) : (
          <p className="overview-project-commit is-empty">最近提交：暂无记录</p>
        )}

        <p className="overview-project-meta">
          {hasKnownActivity ? (
            <span>
              最近活动{' '}
              <time dateTime={isoDateTime(activity.occurredAt as number)}>
                {localTimestamp(activity.occurredAt as number)}
              </time>
            </span>
          ) : evidenceKind === 'observation' ? (
            <span>
              最近确认{' '}
              <time dateTime={isoDateTime(evidenceAt)}>{localTimestamp(evidenceAt)}</time>
            </span>
          ) : (
            <span>最近活动：暂无记录</span>
          )}
          {workspace.gitWorktreeCount > 1 && (
            <span>{workspace.gitWorktreeCount} 个 Git 工作区</span>
          )}
          {item.availablePathCount > 1 && (
            <span>{item.availablePathCount} 个可访问路径</span>
          )}
        </p>
      </article>
    </li>
  );
}

const TASK_PRIORITY_LABEL: Record<TaskPriority, string> = {
  LOW: '低',
  MEDIUM: '中',
  HIGH: '高',
  URGENT: '紧急',
};

function taskStatusTone(status: Task['status']): BadgeTone {
  if (status === 'DONE') return 'success';
  if (status === 'IN_PROGRESS') return 'info';
  if (status === 'REVIEW') return 'attention';
  return 'neutral';
}

function TodayTaskRow({ task, todayKey }: { task: Task; todayKey: string }) {
  let dueNode: ReactNode;
  let dueClass = 'overview-task-due';
  if (task.dueDate === null) {
    dueNode = '未设截止';
  } else if (task.dueDate === todayKey) {
    dueNode = (
      <>
        今天截止 · <time dateTime={task.dueDate}>{task.dueDate}</time>
      </>
    );
  } else if (task.dueDate < todayKey) {
    dueClass += ' is-overdue';
    dueNode = (
      <>
        已逾期 · <time dateTime={task.dueDate}>{task.dueDate}</time>
      </>
    );
  } else {
    dueNode = (
      <>
        截止 <time dateTime={task.dueDate}>{task.dueDate}</time>
      </>
    );
  }

  return (
    <li className="overview-task-item" data-task-id={task.id}>
      <span className="overview-task-title">
        {task.title.trim() === '' ? '（无标题）' : task.title}
      </span>
      <p className="overview-task-meta">
        <StatusBadge tone={taskStatusTone(task.status)}>
          {task.status} · {TASK_STATUS_LABELS[task.status]}
        </StatusBadge>
        <span className={dueClass}>{dueNode}</span>
        {task.priority !== null && (
          <span className="overview-task-priority">
            <code>{task.priority}</code> · {TASK_PRIORITY_LABEL[task.priority]}
          </span>
        )}
      </p>
    </li>
  );
}

const ACTIVITY_SOURCE_LABELS: Record<string, string> = {
  TASK: 'Task',
  GIT: 'Git',
  GITHUB: 'GitHub',
  AGENT: 'Agent',
  SYSTEM: 'System',
  PROJECT_SCANNER: 'Project Scanner',
};

function activitySourceLabel(sourceType: string): string {
  return ACTIVITY_SOURCE_LABELS[sourceType] ?? sourceType;
}

function localClock(milliseconds: number): string {
  return new Intl.DateTimeFormat('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(milliseconds));
}

function ActivityWorkRow({
  event,
  projects,
  unknown,
}: {
  event: ActivityEvent;
  projects: Project[];
  unknown: boolean;
}) {
  const description = describeActivityEvent(event);
  const known = isKnownOccurrenceTime(event.occurredAt);
  const projectLabel = resolveActivityProjectLabel(event.projectId, projects);
  const source = activitySourceLabel(event.sourceType);
  const occurredAt = known ? event.occurredAt : null;
  const accessibleTime =
    occurredAt !== null
      ? `发生时间 ${localTimestamp(occurredAt)}，检测时间 ${localTimestamp(event.collectedAt)}`
      : `发生时间未知，检测时间 ${localTimestamp(event.collectedAt)}`;

  return (
    <li
      className={`overview-work-item${unknown ? ' is-unknown-time' : ''}`}
      data-event-id={event.id}
      data-event-type={event.eventType}
      aria-label={`${description.headline}；来源 ${source}；项目 ${projectLabel}；${accessibleTime}`}
    >
      <div className="overview-work-time">
        {unknown ? (
          <>
            <span>检测</span>
            <time dateTime={isoDateTime(event.collectedAt)}>
              {localClock(event.collectedAt)}
            </time>
          </>
        ) : (
          <time dateTime={isoDateTime(occurredAt as number)}>
            {localClock(occurredAt as number)}
          </time>
        )}
      </div>
      <div className="overview-work-body">
        <div className="overview-work-title-line">
          <span className="overview-work-headline">{description.headline}</span>
          {event.isBackfilled && <StatusBadge tone="attention">历史回填</StatusBadge>}
          {unknown && <StatusBadge tone="attention">发生时间未知 · 仅检测到</StatusBadge>}
        </div>
        {description.detail !== null && (
          <p className="overview-work-detail">{description.detail}</p>
        )}
        <p className="overview-work-meta">
          <span className="overview-work-source">{source}</span>
          <span>{projectLabel}</span>
          {occurredAt !== null ? (
            <span>
              检测于{' '}
              <time dateTime={isoDateTime(event.collectedAt)}>
                {localTimestamp(event.collectedAt)}
              </time>
            </span>
          ) : (
            <span>
              仅检测到{' '}
              <time dateTime={isoDateTime(event.collectedAt)}>
                {localTimestamp(event.collectedAt)}
              </time>
            </span>
          )}
        </p>
      </div>
    </li>
  );
}

const ATTENTION_CONDITION_LABEL: Record<NeedsAttentionSourceCondition, string> = {
  health: '来源异常',
  'partial-sync': '同步部分完成',
  stale: '数据已过期',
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
      <div className="overview-attention-item-main">
        <div className="overview-attention-item-head">
          <h4 className="overview-attention-title">
            <Link to="/settings">{item.sourceName}</Link>
          </h4>
          <StatusBadge tone="attention">
            {ATTENTION_CONDITION_LABEL[item.condition]}
          </StatusBadge>
        </div>
        <p className="overview-attention-meta">
          <code>{item.sourceType}</code>
          {item.condition === 'health' ? (
            <span>
              {item.healthStatus} · {SOURCE_HEALTH_LABEL[item.healthStatus]}
            </span>
          ) : item.condition === 'partial-sync' ? (
            <span>
              PARTIAL · {item.freshness} · {SOURCE_FRESHNESS_LABEL[item.freshness]}
            </span>
          ) : (
            <span>
              STALE · {SOURCE_FRESHNESS_LABEL[item.freshness]}
            </span>
          )}
          {item.at !== null ? (
            <span>
              {timeLabel.prefix}{' '}
              <time dateTime={isoDateTime(item.at)}>{localTimestamp(item.at)}</time>
            </span>
          ) : (
            <span>{timeLabel.missing}</span>
          )}
        </p>
        <p className="overview-attention-reason">{item.reason}</p>
      </div>
      <Link
        className="quiet-link overview-attention-action"
        to="/settings"
        aria-label={`查看 ${item.sourceName} 的来源详情`}
      >
        查看来源
      </Link>
    </li>
  );
}

function TaskAttentionRow({ item }: { item: NeedsAttentionTaskItem }) {
  const title = item.title.trim() === '' ? '（无标题）' : item.title;
  return (
    <li
      className="overview-attention-item"
      data-entity="task"
      data-condition="overdue"
      data-task-id={item.taskId}
    >
      <div className="overview-attention-item-main">
        <div className="overview-attention-item-head">
          <h4 className="overview-attention-title">
            <Link to="/tasks">{title}</Link>
          </h4>
          <StatusBadge tone="attention">逾期 Task</StatusBadge>
        </div>
        <p className="overview-attention-meta">
          <span>
            {item.status} · {TASK_STATUS_LABELS[item.status]}
          </span>
          <span>
            截止 <time dateTime={item.dueDate}>{item.dueDate}</time>
          </span>
          {item.priority !== null && (
            <span>
              {item.priority} · {TASK_PRIORITY_LABEL[item.priority]}
            </span>
          )}
          <span className="overview-attention-project">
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
          </span>
        </p>
        <p className="overview-attention-reason">{item.reason}</p>
      </div>
      <Link
        className="quiet-link overview-attention-action"
        to="/tasks"
        aria-label={`打开 Tasks 看板：${title}`}
      >
        查看 Task
      </Link>
    </li>
  );
}

interface SourceStripSummary {
  label: string;
  tone: BadgeTone;
}

function summarizeSourceForStrip(source: Source): SourceStripSummary {
  if (!source.enabled) return { label: '已停用', tone: 'neutral' };
  const parts = [
    SOURCE_HEALTH_LABEL[source.health.status],
    SOURCE_FRESHNESS_LABEL[source.freshness],
  ];
  if (source.latestSync !== null && source.latestSync.result !== 'SUCCEEDED') {
    parts.push(`同步${SOURCE_SYNC_LABEL[source.latestSync.result]}`);
  }
  const needsAttention =
    source.health.status !== 'AVAILABLE' ||
    source.freshness === 'STALE' ||
    (source.latestSync !== null && source.latestSync.result !== 'SUCCEEDED');
  return {
    label: parts.join(' · '),
    tone: needsAttention
      ? 'attention'
      : source.health.status === 'AVAILABLE'
        ? 'success'
        : 'neutral',
  };
}

function SourceStrip({
  github,
  githubStatus,
  sources,
  onRetry,
}: {
  github: PanelState<GitHubConnection>;
  githubStatus: ReturnType<typeof summarizeGitHubConnection> | null;
  sources: PanelState<Source[]>;
  onRetry: Reload;
}) {
  const githubFailed = github.error !== null;
  const sourcesFailed = sources.error !== null;

  return (
    <section className="overview-sources" aria-labelledby="overview-sources-heading">
      <div className="overview-sources-head">
        <h2 id="overview-sources-heading">数据源状态</h2>
        <Link className="quiet-link" to="/settings">
          来源设置
        </Link>
      </div>
      <div className="overview-sources-row">
        <div className="overview-source-entry" data-source-kind="github">
          <span className="overview-source-kind">GitHub 连接</span>
          {githubStatus === null ? (
            github.loading ? (
              <span className="overview-source-state">正在读取…</span>
            ) : (
              <span className="overview-source-state is-error" role="alert">
                读取失败：{github.error ?? '未知错误'}
              </span>
            )
          ) : (
            <>
              <Link
                className={`overview-source-link is-${githubStatus.tone}`}
                to="/github"
              >
                {githubStatus.headline}
              </Link>
              {(githubStatus.state === 'REAUTH_REQUIRED' ||
                githubStatus.state === 'UNKNOWN') && (
                <span className="overview-source-detail">{githubStatus.detail}</span>
              )}
              {githubFailed && (
                <span className="overview-source-stale" role="alert">
                  本次刷新失败：{github.error}。保留上次状态。
                </span>
              )}
            </>
          )}
          {(github.data === null && !github.loading && githubFailed) ||
          (githubStatus !== null && githubFailed) ? (
            <Button
              variant="ghost"
              aria-label="重试读取 GitHub 状态"
              onClick={onRetry}
            >
              重试
            </Button>
          ) : null}
        </div>

        <div className="overview-sources-divider" aria-hidden="true" />

        <div className="overview-source-entry overview-source-entry-sources">
          <span className="overview-source-kind">来源</span>
          {sources.data === null ? (
            sources.loading ? (
              <span className="overview-source-state">正在读取…</span>
            ) : (
              <span className="overview-source-state is-error" role="alert">
                来源读取失败：{sources.error ?? '未知错误'}
              </span>
            )
          ) : sources.data.length === 0 ? (
            <span className="overview-source-state">尚无来源</span>
          ) : (
            <ul className="overview-source-list" aria-label="已配置来源">
              {sources.data.map((source) => {
                const summary = summarizeSourceForStrip(source);
                return (
                  <li key={source.id}>
                    <Link
                      className={`overview-source-pill is-${summary.tone}`}
                      to="/settings"
                      data-source-id={source.id}
                    >
                      <span className="overview-source-name">{source.displayName}</span>
                      {' '}
                      <span className="overview-source-state">{summary.label}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
          {sources.data !== null && sourcesFailed && (
            <span className="overview-source-stale" role="alert">
              本次刷新失败：{sources.error}。保留上次来源状态。
            </span>
          )}
          {(sources.data === null && !sources.loading && sourcesFailed) ||
          (sources.data !== null && sourcesFailed) ? (
            <Button
              variant="ghost"
              aria-label="重试读取来源状态"
              onClick={onRetry}
            >
              重试
            </Button>
          ) : null}
        </div>
      </div>
    </section>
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
  const projectList = projects.data ?? [];
  const projectsView =
    projects.data !== null ? buildRecentProjects(projects.data, events.data ?? []) : null;
  const tasksView = tasks.data !== null ? buildTodayTasks(tasks.data, nowMs) : null;
  const activityView = events.data !== null ? buildRecentActivity(events.data) : null;
  const githubStatus = github.data !== null ? summarizeGitHubConnection(github.data) : null;
  const attentionComplete = sources.data !== null && tasks.data !== null;
  const attentionView = buildNeedsAttention(
    sources.data ?? [],
    tasks.data ?? [],
    projectList,
    localDateKey(nowMs),
  );
  const attentionHasError = sources.error !== null || tasks.error !== null;
  const attentionClear =
    attentionComplete && !attentionHasError && attentionView.totalCount === 0;

  const staleFailures: string[] = [];
  if (projects.data !== null && projects.error !== null) staleFailures.push('Projects');
  if (tasks.data !== null && tasks.error !== null) staleFailures.push('Tasks');
  if (events.data !== null && events.error !== null) staleFailures.push('Activity');
  if (github.data !== null && github.error !== null) staleFailures.push('GitHub');
  if (sources.data !== null && sources.error !== null) staleFailures.push('Sources');

  const attentionBadge =
    attentionHasError && attentionView.totalCount === 0
      ? '部分数据不可用'
      : attentionClear
        ? '0 项'
        : attentionComplete
          ? `${attentionView.totalCount} 项`
          : attentionHasError
            ? '部分数据不可用'
            : '检查中…';
  const attentionTone: BadgeTone = attentionClear
    ? 'neutral'
    : attentionHasError || attentionView.totalCount > 0
      ? 'attention'
      : 'neutral';

  return (
    <div className="page-frame overview-page">
      <PageHeader
        eyebrow="WORKSPACE / OVERVIEW"
        title="Overview"
        description="先看需要关注的事，再看项目、最近工作和今天的 Task。"
        actions={
          <div className="overview-header-actions">
            <p className="overview-refresh-line" role="status" aria-live="polite">
              {refreshing
                ? lastLoadedAt === null
                  ? '正在读取本地数据…'
                  : '正在刷新 Overview…'
                : lastLoadedAt !== null
                  ? (
                      <>
                        本次读取完成于{' '}
                        <time dateTime={isoDateTime(lastLoadedAt)}>
                          {localTimestamp(lastLoadedAt)}
                        </time>
                      </>
                    )
                  : null}
            </p>
            <Button variant="ghost" onClick={reload} disabled={refreshing}>
              <RefreshCw size={14} strokeWidth={1.9} aria-hidden="true" />
              刷新 Overview
            </Button>
          </div>
        }
      />

      {staleFailures.length > 0 && (
        <p className="overview-partial-alert form-message is-error" role="alert">
          本次刷新有 {staleFailures.length} 个来源失败（{staleFailures.join('、')}）；以下保留上次成功读取的数据。
        </p>
      )}

      <section
        className={`panel overview-attention${attentionClear ? ' is-clear' : ''}`}
        aria-labelledby="overview-attention-heading"
      >
        <header className="overview-attention-head">
          <div className="overview-attention-title-line">
            {attentionClear ? (
              <CircleCheck size={17} strokeWidth={1.9} aria-hidden="true" />
            ) : attentionHasError || attentionView.totalCount > 0 ? (
              <CircleAlert size={17} strokeWidth={1.9} aria-hidden="true" />
            ) : (
              <LoaderCircle
                className="overview-spin"
                size={17}
                strokeWidth={1.9}
                aria-hidden="true"
              />
            )}
            <h2 id="overview-attention-heading">Needs Attention</h2>
            <StatusBadge tone={attentionTone}>{attentionBadge}</StatusBadge>
          </div>
          {attentionClear && (
            <>
              <p className="overview-attention-clear">当前没有需要关注的事项。</p>
              <Link className="quiet-link overview-attention-link" to="/settings">
                查看来源状态
              </Link>
            </>
          )}
        </header>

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
                ? `无法读取来源状态（${sources.error}），来源提醒可能不完整。`
                : `来源状态本次刷新失败（${sources.error}），以下仍保留上次成功读取的结果。`}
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
                : `Tasks 本次刷新失败（${tasks.error}），以下仍保留上次成功读取的结果。`}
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

        {attentionView.totalCount > 0 && (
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
        )}
      </section>

      <div className="overview-columns">
        <section
          className="panel overview-panel overview-projects"
          aria-labelledby="overview-projects-heading"
        >
          <PanelHeading
            id="overview-projects-heading"
            eyebrow="MY PROJECTS"
            title="我的项目"
            link={{ to: '/projects', label: '全部项目' }}
          />

          {projectsView === null ? (
            projects.loading ? (
              <StatePanel
                kind="loading"
                title="正在读取 Projects…"
                description="正在读取已确认项目与路径可用性。"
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
                <InlineEmpty
                  title={
                    projects.data !== null && projects.data.length === 0
                      ? '还没有已确认的 Project'
                      : '暂无可显示的最近项目'
                  }
                  description={
                    projects.data !== null && projects.data.length === 0
                      ? '在 Projects 中确认本地工作副本后，这里会显示真实项目。'
                      : `没有同时满足“活跃、路径可访问、有活动证据”的 Project。${exclusionSummary(projectsView)}`
                  }
                >
                  <Link className="ui-link-button" to="/projects">
                    前往 Projects
                  </Link>
                </InlineEmpty>
              ) : (
                <ol className="overview-project-list" aria-label="最近项目">
                  {projectsView.items.map((item) => (
                    <RecentProjectRow key={item.project.id} item={item} />
                  ))}
                </ol>
              )}

              <p className="overview-panel-foot">
                已确认 Project {projectsView.totalCount} 个 · 符合条件 {projectsView.eligibleCount} 个 · 显示{' '}
                {projectsView.items.length} 个
                {projectsView.moreCount > 0
                  ? ` · 另有 ${projectsView.moreCount} 个未显示`
                  : ''}
                {exclusionSummary(projectsView) !== ''
                  ? ` · ${exclusionSummary(projectsView)}`
                  : ''}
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
            eyebrow="AGENT SESSIONS"
            title="Agent 会话"
            link={{ to: '/agents', label: '查看 Agents' }}
          />
          <div className="overview-agent-empty" role="status">
            <span className="overview-agent-icon" aria-hidden="true">
              <Bot size={17} strokeWidth={1.8} />
            </span>
            <div>
              <h3>尚未接入 Agent 数据</h3>
              <p>接入后在这里显示最近 2–3 条会话与状态，不生成占位会话。</p>
            </div>
          </div>
        </section>

        <section
          className="panel overview-panel overview-activity"
          aria-labelledby="overview-activity-heading"
        >
          <PanelHeading
            id="overview-activity-heading"
            eyebrow="RECENT WORK"
            title="最近工作"
            link={{ to: '/activity', label: '完整 Activity' }}
          />

          {activityView === null ? (
            events.loading ? (
              <StatePanel
                kind="loading"
                title="正在读取 Activity…"
                description="正在读取可见的真实活动事件。"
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
              {projects.data === null && projects.error !== null && (
                <p className="overview-panel-note" role="note">
                  Projects 读取失败，事件的项目名称暂不可用。
                </p>
              )}

              {activityView.known.length === 0 && activityView.unknown.length === 0 ? (
                <InlineEmpty
                  title="还没有 Activity 记录"
                  description="Git 提交、工作区变化、GitHub 活动和 Task 操作会按真实时间出现在这里。"
                >
                  <Link className="ui-link-button" to="/activity">
                    打开 Activity
                  </Link>
                </InlineEmpty>
              ) : (
                <>
                  {activityView.known.length === 0 ? (
                    <p className="overview-more-note">当前没有带已确认发生时间的记录。</p>
                  ) : (
                    activityView.days.map((day) => {
                      const heading = formatActivityDateHeading(day.dateKey, nowMs);
                      const headingId = `overview-work-day-${day.dateKey}`;
                      return (
                        <section
                          key={day.dateKey}
                          className="overview-work-day"
                          data-date={day.dateKey}
                          aria-labelledby={headingId}
                        >
                          <header className="overview-work-day-head">
                            <h3 id={headingId}>{heading}</h3>
                            <span>{day.events.length} 条</span>
                          </header>
                          <ol
                            className="overview-work-list"
                            aria-label={`${heading}的已确认活动`}
                          >
                            {day.events.map((event) => (
                              <ActivityWorkRow
                                key={event.id}
                                event={event}
                                projects={projectList}
                                unknown={false}
                              />
                            ))}
                          </ol>
                        </section>
                      );
                    })
                  )}

                  {activityView.unknown.length > 0 && (
                    <section
                      className="overview-work-unknown"
                      aria-labelledby="overview-work-unknown-heading"
                    >
                      <header className="overview-work-day-head">
                        <h3 id="overview-work-unknown-heading">
                          发生时间未知 · 仅检测到
                        </h3>
                        <span>{activityView.unknown.length} 条</span>
                      </header>
                      <p className="overview-unknown-note">
                        未计入上面的日期分组，仅显示 DevDesk 检测到的时间。
                      </p>
                      <ol
                        className="overview-work-list"
                        aria-label="发生时间未知的 Activity"
                      >
                        {activityView.unknown.map((event) => (
                          <ActivityWorkRow
                            key={event.id}
                            event={event}
                            projects={projectList}
                            unknown
                          />
                        ))}
                      </ol>
                    </section>
                  )}

                  {(activityView.hiddenKnownCount > 0 ||
                    activityView.hiddenUnknownCount > 0) && (
                    <p className="overview-more-note">
                      另有{' '}
                      {activityView.hiddenKnownCount + activityView.hiddenUnknownCount}{' '}
                      条记录，前往 Activity 查看全部。
                    </p>
                  )}
                </>
              )}
            </>
          )}
        </section>

        <section
          className="panel overview-panel overview-tasks"
          aria-labelledby="overview-tasks-heading"
        >
          <PanelHeading
            id="overview-tasks-heading"
            eyebrow="TODAY'S TASKS"
            title="今日任务"
            link={{ to: '/tasks', label: '打开 Tasks 看板' }}
          />

          {tasksView === null ? (
            tasks.loading ? (
              <StatePanel
                kind="loading"
                title="正在读取 Tasks…"
                description="正在从本地 Task 事实源读取任务。"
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
              <p className="overview-count-line">
                今日 <strong>{tasksView.todayTotal}</strong> 个 · 未完成{' '}
                <strong>{tasksView.openTodayTotal}</strong> 个
              </p>

              {!tasksView.hasLiveTasks ? (
                <InlineEmpty
                  title="还没有 Task"
                  description="创建第一个 Task，安排今天要推进的事。"
                >
                  <Link className="ui-link-button" to="/tasks">
                    前往 Tasks 创建
                  </Link>
                </InlineEmpty>
              ) : !tasksView.hasTodayTasks ? (
                <InlineEmpty
                  title="今天没有到期或新建的 Task"
                  description="今日任务仅包含今天到期或今天创建的 Task。"
                >
                  <Link className="ui-link-button" to="/tasks">
                    查看全部 Tasks
                  </Link>
                </InlineEmpty>
              ) : !tasksView.hasOpenTodayTasks ? (
                <InlineEmpty
                  title="今天的 Task 都已完成或取消"
                  description="没有还需要推进的今日任务。"
                >
                  <Link className="ui-link-button" to="/tasks">
                    查看全部 Tasks
                  </Link>
                </InlineEmpty>
              ) : (
                <>
                  <ul className="overview-task-list" aria-label="今日未完成的 Task">
                    {tasksView.todayItems.map((task) => (
                      <TodayTaskRow key={task.id} task={task} todayKey={tasksView.todayKey} />
                    ))}
                  </ul>
                  {tasksView.moreTodayCount > 0 && (
                    <p className="overview-more-note">
                      另有 {tasksView.moreTodayCount} 个未完成 Task，前往 Tasks 看板查看。
                    </p>
                  )}
                </>
              )}
            </>
          )}
        </section>
      </div>

      <SourceStrip
        github={github}
        githubStatus={githubStatus}
        sources={sources}
        onRetry={reload}
      />
    </div>
  );
}
