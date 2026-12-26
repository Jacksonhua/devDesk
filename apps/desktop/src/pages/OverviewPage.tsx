import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  LoaderCircle,
  RefreshCw,
} from 'lucide-react';

import {
  errorMessage,
  tauriApi,
  type ActivityEvent,
  type AgentProvider,
  type DesktopApi,
  type GitHubConnection,
  type Project,
  type Source,
  type Task,
} from '../api';
import { Button, StatePanel } from '../ui';
import { ThemeToggleButton } from '../ThemeToggleButton';
import { useAfterAutoRefresh } from '../autoRefresh';
import {
  ActivityItem,
  EmptyState,
  ProjectItem,
  SectionHeader,
  SourceStatus,
  TaskItem,
  type StatusTone,
} from '../overview/OverviewComponents';
import { overviewDateLabel, activityDateLabel, clockTime, dueDateSummary, greetingForHour } from '../overview/overviewFormat';
import '../overview/overview.css';
import { localDateKey } from './activityModel';
import {
  buildRecentAgentSessions,
  buildRecentActivity,
  buildRecentProjects,
  buildTodayTasks,
  summarizeGitHubConnection,
} from './overviewModel';
import { isoDateTime, localTimestamp } from './projectFormat';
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
 * 0041 Overview — Graphite Ledger.
 *
 * The page remains a read-only composition of the existing typed reads:
 * `listProjects`, `listTasks`, `listActivityEvents`, `getGitHubConnection` and
 * `listSources`. It adds no backend command, no SQLite access, no write/mutation call, no
 * outbound request and no fabricated Session/PR/AI metric. Initial failures show the real
 * error; failed refreshes keep the last good data and mark it stale rather than replacing it
 * with zero or empty defaults.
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

function ArrowLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link className="ov-text-link" to={to}>
      {children}
      <ArrowRight size={13} strokeWidth={1.8} aria-hidden="true" />
    </Link>
  );
}

function StaleNotice({ error, onRetry }: { error: string; onRetry: Reload }) {
  return (
    <div className="ov-stale-note" role="alert">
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

function InlineAlert({
  message,
  retryLabel,
  onRetry,
}: {
  message: string;
  retryLabel: string;
  onRetry: Reload;
}) {
  return (
    <div className="ov-inline-alert" role="alert">
      <p>{message}</p>
      <Button variant="ghost" aria-label={retryLabel} onClick={onRetry}>
        重试
      </Button>
    </div>
  );
}

const ATTENTION_CONDITION_LABEL: Record<NeedsAttentionSourceCondition, string> = {
  health: '来源异常',
  'partial-sync': '同步部分完成',
  stale: '数据已过期',
};

interface AttentionDisplayItem {
  key: string;
  entity: 'source' | 'task';
  sourceId?: string;
  taskId?: string;
  condition: NeedsAttentionSourceCondition | 'overdue';
  title: string;
  meta: ReactNode;
  linkTo: string;
  linkLabel: string;
}

function sourceAttentionMeta(item: NeedsAttentionSourceItem): ReactNode {
  const timeLabel =
    item.condition === 'health'
      ? { prefix: '健康检查于', missing: '尚无健康检查时间' }
      : item.condition === 'partial-sync'
        ? { prefix: '同步结束于', missing: '尚无同步结束时间' }
        : { prefix: '最近成功确认于', missing: '尚无成功确认时间' };
  return (
    <>
      {item.reason}
      <span className="ov-meta-sep"> · </span>
      {item.at !== null ? (
        <>
          {timeLabel.prefix} {localTimestamp(item.at)}
        </>
      ) : (
        timeLabel.missing
      )}
    </>
  );
}

function taskAttentionMeta(item: NeedsAttentionTaskItem): ReactNode {
  const due = dueDateSummary(item.dueDate, item.todayKey);
  return (
    <>
      {item.projectName !== null && item.projectId !== null ? (
        <Link to={`/projects/${item.projectId}`}>{item.projectName}</Link>
      ) : item.projectId !== null ? (
        <span>
          未知 Project · <code>{item.projectId}</code>
        </span>
      ) : (
        <span>未关联 Project</span>
      )}
      <span className="ov-meta-sep"> · </span>
      <span>
        截止 <time dateTime={item.dueDate}>{due.shortDate ?? item.dueDate}</time>
      </span>
    </>
  );
}

function buildAttentionDisplayItems(
  sources: NeedsAttentionSourceItem[],
  tasks: NeedsAttentionTaskItem[],
): AttentionDisplayItem[] {
  return [
    ...sources.map((item) => ({
      key: `source:${item.sourceId}`,
      entity: 'source' as const,
      sourceId: item.sourceId,
      condition: item.condition,
      title: `${ATTENTION_CONDITION_LABEL[item.condition]}「${item.sourceName}」`,
      meta: sourceAttentionMeta(item),
      linkTo: '/settings',
      linkLabel: '查看来源',
    })),
    ...tasks.map((item) => ({
      key: `task:${item.taskId}`,
      entity: 'task' as const,
      taskId: item.taskId,
      condition: 'overdue' as const,
      title: `逾期 Task「${item.title.trim() === '' ? '（无标题）' : item.title}」`,
      meta: taskAttentionMeta(item),
      linkTo: '/tasks',
      linkLabel: '查看 Task',
    })),
  ];
}

function sourceSummaryForStrip(source: Source): {
  state: string;
  tone: StatusTone;
  title: string;
} {
  const rawDetail = `健康 ${source.health.status} · 鲜度 ${source.freshness}${
    source.latestSync !== null ? ` · 最近同步 ${source.latestSync.result}` : ''
  }`;
  if (!source.enabled) return { state: '已停用', tone: 'neutral', title: `已停用 · ${rawDetail}` };

  const parts: string[] = [];
  if (source.health.status !== 'UNKNOWN') {
    parts.push(SOURCE_HEALTH_LABEL[source.health.status]);
  }
  if (source.freshness === 'UNVERIFIED') {
    parts.push('尚未确认');
  } else {
    parts.push(SOURCE_FRESHNESS_LABEL[source.freshness]);
  }
  if (source.latestSync !== null && source.latestSync.result !== 'SUCCEEDED') {
    parts.push(`同步${SOURCE_SYNC_LABEL[source.latestSync.result]}`);
  }

  const abnormalHealth = source.health.status !== 'AVAILABLE' && source.health.status !== 'UNKNOWN';
  const abnormalSync =
    source.latestSync !== null &&
    (source.latestSync.result === 'PARTIAL' || source.latestSync.result === 'FAILED');
  const needsAttention = abnormalHealth || source.freshness === 'STALE' || abnormalSync;
  const healthy =
    source.health.status === 'AVAILABLE' &&
    source.freshness === 'FRESH' &&
    (source.latestSync === null || source.latestSync.result === 'SUCCEEDED');
  return {
    state: parts.join(' · '),
    tone: needsAttention ? 'attention' : healthy ? 'success' : 'neutral',
    title: rawDetail,
  };
}

function githubFooterDisplay(
  status: NonNullable<ReturnType<typeof summarizeGitHubConnection>>,
): { state: string; tone: StatusTone } {
  switch (status.state) {
    case 'CONNECTED':
      return { state: '已连接', tone: 'success' };
    case 'REAUTH_REQUIRED':
      return { state: '需要重新授权', tone: 'attention' };
    case 'DISCONNECTED':
      return { state: '尚未连接', tone: 'neutral' };
    default:
      return { state: '状态未知', tone: 'neutral' };
  }
}

function projectCountNote(
  view: ReturnType<typeof buildRecentProjects> | null,
): string | undefined {
  if (view === null || view.eligibleCount === 0) return undefined;
  if (view.moreCount > 0) {
    return `显示 ${view.items.length} / ${view.eligibleCount} 个活跃项目`;
  }
  return `${view.eligibleCount} 个活跃项目`;
}

function taskCountNote(view: ReturnType<typeof buildTodayTasks> | null): string | undefined {
  if (view === null) return undefined;
  if (view.todayTotal === view.openTodayTotal) {
    return `${view.openTodayTotal} 个未完成`;
  }
  return `今日 ${view.todayTotal} 个 · 未完成 ${view.openTodayTotal} 个`;
}

export default function OverviewPage({ api = tauriApi }: { api?: DesktopApi }) {
  const [projects, setProjects] = useState<PanelState<Project[]>>(initialPanel);
  const [tasks, setTasks] = useState<PanelState<Task[]>>(initialPanel);
  const [events, setEvents] = useState<PanelState<ActivityEvent[]>>(initialPanel);
  const [github, setGithub] = useState<PanelState<GitHubConnection>>(initialPanel);
  const [sources, setSources] = useState<PanelState<Source[]>>(initialPanel);
  const [agents, setAgents] = useState<PanelState<AgentProvider[]>>(initialPanel);
  const [refreshing, setRefreshing] = useState(true);
  const [lastLoadedAt, setLastLoadedAt] = useState<number | null>(null);
  const [attentionExpanded, setAttentionExpanded] = useState(false);
  const requestRef = useRef(0);

  async function loadOverview(silent = false) {
    const requestId = ++requestRef.current;
    if (!silent) {
      setRefreshing(true);
      setProjects((prev) => ({ ...prev, loading: true, error: null }));
      setTasks((prev) => ({ ...prev, loading: true, error: null }));
      setEvents((prev) => ({ ...prev, loading: true, error: null }));
      setGithub((prev) => ({ ...prev, loading: true, error: null }));
      setSources((prev) => ({ ...prev, loading: true, error: null }));
      setAgents((prev) => ({ ...prev, loading: true, error: null }));
    }

    // Independent allSettled reads: one failing source never blanks another panel.
    const [
      projectsResult,
      tasksResult,
      eventsResult,
      githubResult,
      sourcesResult,
      agentsResult,
    ] = await Promise.allSettled([
      api.listProjects(),
      api.listTasks(),
      api.listActivityEvents(),
      api.getGitHubConnection(),
      api.listSources(),
      api.listAgents(),
    ]);
    if (requestId !== requestRef.current) return;

    setProjects((prev) => settle(prev, projectsResult));
    setTasks((prev) => settle(prev, tasksResult));
    setEvents((prev) => settle(prev, eventsResult));
    setGithub((prev) => settle(prev, githubResult));
    setSources((prev) => settle(prev, sourcesResult));
    setAgents((prev) => settle(prev, agentsResult));
    // A silent re-read may supersede an in-flight non-silent load (and invalidate its
    // request id). Whichever load commits the newest result owns the refreshing state and
    // must clear it, otherwise “正在刷新…” and the disabled refresh button stick forever.
    setRefreshing(false);
    setLastLoadedAt(Date.now());
  }

  useEffect(() => {
    void loadOverview();
    // The API object is the IPC boundary for this mount; refresh/retry are explicit actions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    return () => {
      requestRef.current += 1;
    };
  }, [api]);

  const reload: Reload = () => {
    void loadOverview();
  };
  useAfterAutoRefresh(() => {
    void loadOverview(true);
  });

  const nowMs = Date.now();
  const projectList = projects.data ?? [];
  const projectsView =
    projects.data !== null ? buildRecentProjects(projects.data, events.data ?? []) : null;
  const tasksView = tasks.data !== null ? buildTodayTasks(tasks.data, nowMs) : null;
  const activityView = events.data !== null ? buildRecentActivity(events.data) : null;
  const githubStatus = github.data !== null ? summarizeGitHubConnection(github.data) : null;
  const agentsView = agents.data !== null ? buildRecentAgentSessions(agents.data) : null;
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
  const attentionItems = buildAttentionDisplayItems(
    attentionView.sourceItems,
    attentionView.taskItems,
  );
  const visibleAttentionItems = attentionExpanded
    ? attentionItems
    : attentionItems.slice(0, 2);
  const attentionLoading =
    (sources.loading && sources.data === null) ||
    (tasks.loading && tasks.data === null);

  const staleFailures: string[] = [];
  if (projects.data !== null && projects.error !== null) staleFailures.push('Projects');
  if (tasks.data !== null && tasks.error !== null) staleFailures.push('Tasks');
  if (events.data !== null && events.error !== null) staleFailures.push('Activity');
  if (github.data !== null && github.error !== null) staleFailures.push('GitHub');
  if (sources.data !== null && sources.error !== null) staleFailures.push('Sources');
  if (agents.data !== null && agents.error !== null) staleFailures.push('Agents');

  const attentionErrors = (
    <div className="ov-attention-errors">
      {sources.error !== null && (
        <InlineAlert
          message={
            sources.data === null
              ? `无法读取来源状态（${sources.error}），来源提醒可能不完整。`
              : `来源状态本次刷新失败（${sources.error}），以下仍保留上次成功读取的结果。`
          }
          retryLabel="重试读取来源状态"
          onRetry={reload}
        />
      )}
      {tasks.error !== null && (
        <InlineAlert
          message={
            tasks.data === null
              ? `无法读取 Tasks（${tasks.error}），逾期 Task 可能不完整。`
              : `Tasks 本次刷新失败（${tasks.error}），以下仍保留上次成功读取的结果。`
          }
          retryLabel="重试读取 Tasks"
          onRetry={reload}
        />
      )}
      {projects.data === null && projects.error !== null && attentionView.taskItems.length > 0 && (
        <p className="ov-attention-note" role="note">
          Projects 读取失败，涉及 Project 的名称暂不可用。
        </p>
      )}
    </div>
  );

  const githubPresentation = githubStatus !== null ? githubFooterDisplay(githubStatus) : null;

  return (
    <div className="overview-page">
      <header className="ov-header">
        <div className="ov-greeting">
          <div className="ov-date-line">
            工作台 <span className="ov-date-sep">·</span> {overviewDateLabel(nowMs)}
          </div>
          <h1>{greetingForHour(new Date(nowMs).getHours())}</h1>
        </div>
        <div className="ov-header-actions">
          <p className="ov-updated" role="status" aria-live="polite">
            {refreshing ? (
              lastLoadedAt === null ? '正在读取…' : '正在刷新…'
            ) : lastLoadedAt !== null ? (
              <>
                <time dateTime={isoDateTime(lastLoadedAt)} title={localTimestamp(lastLoadedAt)}>
                  {clockTime(lastLoadedAt)}
                </time>{' '}
                更新
              </>
            ) : null}
          </p>
          <ThemeToggleButton />
          <Button
            variant="ghost"
            className="ov-refresh"
            onClick={reload}
            disabled={refreshing}
            aria-label="刷新 Overview"
          >
            <RefreshCw size={14} strokeWidth={1.9} aria-hidden="true" />
            刷新
          </Button>
        </div>
      </header>

      {staleFailures.length > 0 && (
        <p className="ov-partial-alert" role="alert">
          本次刷新有 {staleFailures.length} 个来源失败（{staleFailures.join('、')}）；以下保留上次成功读取的数据。
        </p>
      )}

      {attentionClear ? (
        <section className="ov-attention is-clear" aria-labelledby="overview-attention-heading">
          <h2 id="overview-attention-heading" className="ov-sr-only">需要关注</h2>
          <div className="ov-attention-clear-line">
            <CheckCircle2 size={16} strokeWidth={1.9} aria-hidden="true" />
            <span>当前没有需要关注的事项</span>
          </div>
          <ArrowLink to="/settings">查看来源状态</ArrowLink>
        </section>
      ) : attentionItems.length > 0 || attentionHasError ? (
        <section className="ov-attention is-issues" aria-labelledby="overview-attention-heading">
          <div className="ov-attention-inner">
            <div className="ov-attention-leading">
              <AlertTriangle size={15} strokeWidth={1.9} aria-hidden="true" />
              <h2 id="overview-attention-heading">需要关注</h2>
              {attentionView.totalCount > 0 && (
                <span className="ov-attention-count">{attentionView.totalCount} 项</span>
              )}
            </div>
            {attentionItems.length > 0 && (
              <ul className="ov-attention-list" id="overview-attention-items" aria-label="需要关注的事项">
                {visibleAttentionItems.map((item) => (
                  <li
                    className="ov-attention-item"
                    key={item.key}
                    data-entity={item.entity}
                    data-source-id={item.sourceId}
                    data-task-id={item.taskId}
                    data-condition={item.condition}
                  >
                    <div className="ov-attention-item-content">
                      <span className="ov-attention-item-title">{item.title}</span>
                      <span className="ov-attention-item-meta">{item.meta}</span>
                    </div>
                    <ArrowLink to={item.linkTo}>{item.linkLabel}</ArrowLink>
                  </li>
                ))}
              </ul>
            )}
            {attentionItems.length > 2 && (
              <button
                type="button"
                className="ov-attention-more"
                aria-expanded={attentionExpanded}
                aria-controls="overview-attention-items"
                onClick={() => setAttentionExpanded((expanded) => !expanded)}
              >
                {attentionExpanded ? '收起' : `查看全部 ${attentionItems.length} 项`}
              </button>
            )}
          </div>
          {attentionErrors}
        </section>
      ) : (
        <section className="ov-attention is-loading" aria-labelledby="overview-attention-heading">
          <h2 id="overview-attention-heading" className="ov-sr-only">需要关注</h2>
          <LoaderCircle className="ov-spin" size={15} strokeWidth={1.9} aria-hidden="true" />
          {sources.loading && sources.data === null && <span role="status">正在读取来源状态…</span>}
          {tasks.loading && tasks.data === null && <span role="status">正在读取 Tasks…</span>}
          {!attentionLoading && !attentionComplete && !attentionHasError && (
            <span role="status">正在检查需要关注的事项…</span>
          )}
        </section>
      )}

      <div className="ov-workbench">
        <section className="ov-projects-pane" aria-labelledby="overview-projects-heading">
          <SectionHeader
            id="overview-projects-heading"
            title="我的项目"
            note={projectCountNote(projectsView)}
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
                <p className="ov-panel-note" role="note">
                  Activity 读取失败，最近项目排序暂未计入活动证据。
                </p>
              )}

              {projectsView.items.length === 0 ? (
                <EmptyState
                  title={
                    projects.data !== null && projects.data.length === 0
                      ? '还没有已确认的 Project'
                      : '暂无可显示的最近项目'
                  }
                  description={
                    projects.data !== null && projects.data.length === 0
                      ? '在 Projects 中确认本地工作副本后，这里会显示真实项目。'
                      : '没有同时满足“活跃、路径可访问、有活动证据”的 Project。'
                  }
                  action={<ArrowLink to="/projects">前往 Projects</ArrowLink>}
                />
              ) : (
                <ul className="ov-project-list" aria-label="最近项目">
                  {projectsView.items.map((item) => (
                    <ProjectItem key={item.project.id} item={item} nowMs={nowMs} />
                  ))}
                </ul>
              )}
            </>
          )}
        </section>

        <div className="ov-side-pane">
          <section className="ov-tasks-block" aria-labelledby="overview-tasks-heading">
            <SectionHeader
              id="overview-tasks-heading"
              title="今日任务"
              note={taskCountNote(tasksView)}
              link={{ to: '/tasks', label: 'Tasks 看板' }}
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

                {!tasksView.hasLiveTasks ? (
                  <EmptyState
                    title="还没有 Task"
                    description="创建第一个 Task，安排今天要推进的事。"
                    action={<ArrowLink to="/tasks">前往 Tasks 创建</ArrowLink>}
                  />
                ) : !tasksView.hasTodayTasks ? (
                  <EmptyState
                    title="今天没有到期或新建的 Task"
                    description="今日任务仅包含今天到期或今天创建的 Task。"
                    action={<ArrowLink to="/tasks">查看全部 Tasks</ArrowLink>}
                  />
                ) : !tasksView.hasOpenTodayTasks ? (
                  <EmptyState
                    title="今天的 Task 都已完成或取消"
                    description="没有还需要推进的今日任务。"
                    action={<ArrowLink to="/tasks">查看全部 Tasks</ArrowLink>}
                  />
                ) : (
                  <>
                    <ul className="ov-task-list" aria-label="今日未完成的 Task">
                      {tasksView.todayItems.map((task) => (
                        <TaskItem key={task.id} task={task} todayKey={tasksView.todayKey} />
                      ))}
                    </ul>
                    {tasksView.moreTodayCount > 0 && (
                      <p className="ov-more-note">
                        另有 {tasksView.moreTodayCount} 个未完成 Task，前往 Tasks 看板查看。
                      </p>
                    )}
                  </>
                )}
              </>
            )}
          </section>

          <section className="ov-ai-block" aria-labelledby="overview-agent-heading">
            <header className="ov-ai-head">
              <h3 id="overview-agent-heading">AI Coding</h3>
              <ArrowLink to="/agents">查看 Agents</ArrowLink>
            </header>
            {agentsView === null ? (
              agents.loading && agents.error === null ? (
                <div className="ov-ai-empty" role="status">
                  <LoaderCircle className="ov-spin" size={14} strokeWidth={1.9} aria-hidden="true" />
                  <span>正在读取 Agent 会话…</span>
                </div>
              ) : (
                <div className="ov-ai-empty ov-ai-error" role="alert">
                  <span>无法读取 Agent 数据：{agents.error ?? '未知错误'}</span>
                  <button
                    type="button"
                    className="ov-ai-retry"
                    onClick={() => {
                      void loadOverview();
                    }}
                  >
                    重试
                  </button>
                </div>
              )
            ) : agentsView.totalCount === 0 ? (
              <div className="ov-ai-empty" role="status">
                <span className="ov-hollow" aria-hidden="true" />
                <span>
                  {agentsView.providerCount === 0
                    ? '尚未接入 Agent 数据'
                    : '还没有同步到 Agent 会话'}
                </span>
              </div>
            ) : (
              <>
                <p className="ov-ai-summary">
                  {agentsView.providerCount} 个已启用 Provider · {agentsView.totalCount} 个会话
                </p>
                <ul className="ov-ai-list" aria-label="最近 Agent 会话">
                  {agentsView.items.map((item) => {
                    const title = item.session.title?.trim() || '未提供会话标题';
                    return (
                      <li key={item.session.id} className="ov-ai-item">
                        <span className="ov-ai-item-title" title={title}>
                          {title}
                        </span>
                        <span className="ov-ai-item-meta">
                          {item.providerName} ·{' '}
                          <time
                            dateTime={isoDateTime(item.activityAt)}
                            title={localTimestamp(item.activityAt)}
                          >
                            {localTimestamp(item.activityAt)}
                          </time>
                        </span>
                      </li>
                    );
                  })}
                </ul>
                {agentsView.totalCount > agentsView.items.length && (
                  <p className="ov-ai-more">
                    仅显示最近 {agentsView.items.length} 个，共 {agentsView.totalCount} 个会话。
                  </p>
                )}
              </>
            )}
          </section>
        </div>
      </div>

      <section className="ov-activity-section" aria-labelledby="overview-activity-heading">
        <SectionHeader
          id="overview-activity-heading"
          title="最近动态"
          link={{ to: '/activity', label: '全部动态' }}
        />

        {events.error !== null && events.data !== null && (
          <StaleNotice error={events.error} onRetry={reload} />
        )}
        {projects.data === null && projects.error !== null && (
          <p className="ov-panel-note" role="note">
            Projects 读取失败，事件的项目名称暂不可用。
          </p>
        )}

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
          <div className="ov-activity-band">
            {activityView.known.length === 0 && activityView.unknown.length === 0 ? (
              <EmptyState
                className="is-band"
                title="还没有 Activity 记录"
                description="Git 提交、工作区变化、GitHub 活动和 Task 操作会按真实时间出现在这里。"
                action={<ArrowLink to="/activity">打开 Activity</ArrowLink>}
              />
            ) : (
              <>
                {activityView.known.length === 0 && (
                  <p className="ov-more-note">当前没有带已确认发生时间的记录。</p>
                )}
                {activityView.days.map((day) => {
                  const label = activityDateLabel(day.dateKey, nowMs);
                  const headingId = `overview-activity-day-${day.dateKey}`;
                  return (
                    <section
                      key={day.dateKey}
                      className="ov-day-group"
                      data-date={day.dateKey}
                      aria-labelledby={headingId}
                    >
                      <div className="ov-day-head">
                        <h3 className="ov-day-heading" id={headingId}>
                          {label.lead !== null && <span className="ov-day-label">{label.lead}</span>}
                          <span className="ov-day-date">{label.date}</span>
                        </h3>
                        <span className="ov-day-line" aria-hidden="true" />
                        <span className="ov-day-count">{day.events.length} 条</span>
                      </div>
                      <ul
                        className="ov-event-list"
                        aria-label={`${label.full}的已确认活动`}
                      >
                        {day.events.map((event) => (
                          <ActivityItem
                            key={event.id}
                            event={event}
                            projects={projectList}
                            unknown={false}
                          />
                        ))}
                      </ul>
                    </section>
                  );
                })}

                {activityView.unknown.length > 0 && (
                  <section
                    className="ov-day-group is-unknown"
                    aria-labelledby="overview-activity-unknown-heading"
                  >
                    <div className="ov-day-head">
                      <h3
                        className="ov-day-heading"
                        id="overview-activity-unknown-heading"
                      >
                        <span className="ov-day-label">仅有检测时间</span>
                        <span className="ov-day-date">发生时间未知 · 仅检测到</span>
                      </h3>
                      <span className="ov-day-line" aria-hidden="true" />
                      <span className="ov-day-count">{activityView.unknown.length} 条</span>
                    </div>
                    <ul
                      className="ov-event-list"
                      aria-label="发生时间未知的 Activity"
                    >
                      {activityView.unknown.map((event) => (
                        <ActivityItem
                          key={event.id}
                          event={event}
                          projects={projectList}
                          unknown
                        />
                      ))}
                    </ul>
                  </section>
                )}

                {(activityView.hiddenKnownCount > 0 ||
                  activityView.hiddenUnknownCount > 0) && (
                  <p className="ov-more-note">
                    另有{' '}
                    {activityView.hiddenKnownCount + activityView.hiddenUnknownCount}{' '}
                    条记录，前往 Activity 查看全部。
                  </p>
                )}
              </>
            )}
          </div>
        )}
      </section>

      <section className="ov-source-footer" aria-label="数据源状态">
        <div className="ov-source-row">
          <h2 className="ov-source-label">数据源</h2>
          {githubStatus !== null && githubPresentation !== null ? (
            <SourceStatus
              label="GitHub"
              state={githubPresentation.state}
              tone={githubPresentation.tone}
              href="/github"
              title={githubStatus.headline}
            />
          ) : github.loading ? (
            <SourceStatus label="GitHub" state="正在读取…" />
          ) : (
            <SourceStatus label="GitHub" state="读取失败" tone="danger" href="/github" />
          )}

          {sources.data === null ? (
            sources.loading ? (
              <SourceStatus label="来源" state="正在读取…" />
            ) : (
              <SourceStatus label="来源" state="读取失败" tone="danger" />
            )
          ) : sources.data.length === 0 ? (
            <SourceStatus label="来源" state="尚无来源" />
          ) : (
            sources.data.map((source) => {
              const summary = sourceSummaryForStrip(source);
              return (
                <SourceStatus
                  key={source.id}
                  label={source.displayName}
                  state={summary.state}
                  tone={summary.tone}
                  title={summary.title}
                />
              );
            })
          )}
          <ArrowLink to="/settings">来源设置</ArrowLink>
        </div>

        {(githubStatus?.state === 'REAUTH_REQUIRED' || githubStatus?.state === 'UNKNOWN') && (
          <p className="ov-source-detail">{githubStatus.detail}</p>
        )}
        {github.error !== null && (
          <InlineAlert
            message={
              github.data === null
                ? `GitHub 状态读取失败（${github.error}），状态暂时不可用。`
                : `GitHub 状态本次刷新失败（${github.error}），以下仍保留上次成功状态。`
            }
            retryLabel="重试读取 GitHub 状态"
            onRetry={reload}
          />
        )}
        {sources.error !== null && (
          <InlineAlert
            message={
              sources.data === null
                ? `来源状态读取失败（${sources.error}），来源状态暂时不可用。`
                : `来源状态本次刷新失败（${sources.error}），以下仍保留上次成功来源状态。`
            }
            retryLabel="重试读取来源状态"
            onRetry={reload}
          />
        )}
      </section>
    </div>
  );
}
