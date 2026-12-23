import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AppWindow,
  Bot,
  ChevronDown,
  ExternalLink,
  Folder,
  FolderKanban,
  Info,
  Lock,
  RefreshCw,
} from 'lucide-react';

import {
  errorMessage,
  tauriApi,
  type AgentProjectAssociation,
  type AgentProvider,
  type AgentSession,
  type AgentSessionStatus,
  type CodexOpenReadiness,
  type CodexSessionOpenReadiness,
  type DesktopApi,
  type OpenAvailability,
  type Project,
  type Source,
  type SourceHealthStatus,
} from '../api';
import { ThemeToggleButton } from '../ThemeToggleButton';
import { Button, StatePanel, StatusBadge, type StateKind } from '../ui';
import { clockTime } from '../overview/overviewFormat';
import { localTimestamp, isoDateTime } from './projectFormat';
import {
  SOURCE_FRESHNESS_LABEL,
  SOURCE_HEALTH_LABEL,
  SOURCE_SYNC_LABEL,
  sourceFreshnessTone,
  sourceHealthTone,
  sourceSyncTone,
} from './sourceFormat';
import './agentsPage.css';

function healthInlineTone(status: SourceHealthStatus): string {
  if (status === 'AVAILABLE') return 'success';
  if (status === 'UNSUPPORTED' || status === 'UNKNOWN') return 'neutral';
  return 'attention';
}

function unavailableKind(status: SourceHealthStatus): StateKind {
  if (status === 'PERMISSION_DENIED') return 'permission-denied';
  if (status === 'ERROR') return 'error';
  return 'unavailable';
}

const ASSOCIATION_LABEL: Record<AgentProjectAssociation, string> = {
  AUTO: '自动关联',
  CANDIDATE: '候选待确认',
  USER: '用户确认',
  UNASSOCIATED: '未关联',
};

const SESSION_STATUS_TONE: Record<
  AgentSessionStatus,
  'neutral' | 'success' | 'attention' | 'info'
> = {
  ACTIVE: 'info',
  COMPLETED: 'success',
  FAILED: 'attention',
  UNKNOWN: 'neutral',
};

const NATIVE_STATUS_LABEL: Record<string, string> = {
  task_started: 'task_started · 开始',
  task_complete: 'task_complete · 完成',
  'task_complete:error': 'task_complete · 错误',
  turn_aborted: 'turn_aborted · 中断',
  busy: 'busy · 运行中',
  'idle:succeeded': 'idle:succeeded · 完成',
  'idle:failed': 'idle:failed · 失败',
  'idle:interrupted': 'idle:interrupted · 中断',
};

function projectDetailPath(session: AgentSession): string | null {
  if (
    session.projectId !== null &&
    session.project !== null &&
    session.project.id === session.projectId &&
    session.project.status === 'active' &&
    (session.projectAssociation === 'AUTO' || session.projectAssociation === 'USER')
  ) {
    return `/projects/${session.project.id}`;
  }
  return null;
}

function SessionRow({
  session,
  projects,
  busy,
  error,
  onAssign,
  providerKey,
  codexOpenReadiness,
  codexOpenReadinessMessage,
  openBusy,
  openErrors,
  onOpenSession,
  onOpenDirectory,
}: {
  session: AgentSession;
  projects: Project[];
  busy: boolean;
  error?: string;
  onAssign: (sessionId: string, projectId: string | null) => void;
  providerKey: string;
  codexOpenReadiness?: CodexSessionOpenReadiness;
  codexOpenReadinessMessage: string | null;
  openBusy: 'session' | 'directory' | null;
  openErrors: { session?: string; directory?: string };
  onOpenSession: (sessionId: string) => void;
  onOpenDirectory: (sessionId: string) => void;
}) {
  const associationLabel = ASSOCIATION_LABEL[session.projectAssociation];
  const codex = providerKey === 'codex';
  const openFallback: OpenAvailability = {
    available: false,
    code: null,
    message: codexOpenReadinessMessage ?? '正在检查 Codex 打开条件…',
  };
  const sessionOpen = codexOpenReadiness?.session ?? openFallback;
  const directoryOpen = codexOpenReadiness?.directory ?? openFallback;
  const projectHref = projectDetailPath(session);
  return (
    <article className="agents-session-row" role="listitem">
      <div className="agents-session-ident">
        {session.title && <span className="agents-session-title">{session.title}</span>}
        {!session.title && <span className="agents-session-title-empty">未提供显式标题</span>}
        <span className="agents-session-id is-secondary" title="Session ID">
          {session.externalSessionId}
        </span>
        {codex && (
          <div className="agents-open-actions">
            <button
              type="button"
              className="agents-open-button"
              aria-label="在 Codex 中打开会话"
              disabled={openBusy !== null || !sessionOpen.available}
              title={sessionOpen.available ? undefined : sessionOpen.message ?? undefined}
              onClick={() => onOpenSession(session.id)}
            >
              <ExternalLink size={12} strokeWidth={1.8} aria-hidden="true" />
              {openBusy === 'session' ? '正在打开会话…' : '在 Codex 中打开会话'}
            </button>
            {!sessionOpen.available && (
              <span className="agents-open-reason">{sessionOpen.message ?? '当前无法打开这个会话。'}</span>
            )}
            {openErrors.session && (
              <span className="agents-open-error" role="alert">
                {openErrors.session}
              </span>
            )}
          </div>
        )}
      </div>
      <div className="agents-dir-cell">
        <Folder size={13} strokeWidth={1.8} aria-hidden="true" />
        {session.workingDirectory ? (
          <span className="agents-dir-path">{session.workingDirectory}</span>
        ) : (
          <span className="agents-missing-value">未提供</span>
        )}
        <div className="agents-dir-with-actions">
          {projectHref && (
            <Link
              className="agents-project-detail-link"
              to={projectHref}
              aria-label={`查看 Project 详情：${session.project?.name ?? ''}`}
            >
              Project 详情
            </Link>
          )}
          {codex && (
            <div className="agents-open-actions">
              <button
                type="button"
                className="agents-open-button"
                aria-label="用 Codex 打开目录"
                disabled={openBusy !== null || !directoryOpen.available}
                title={directoryOpen.available ? undefined : directoryOpen.message ?? undefined}
                onClick={() => onOpenDirectory(session.id)}
              >
                <AppWindow size={12} strokeWidth={1.8} aria-hidden="true" />
                {openBusy === 'directory' ? '正在打开目录…' : '用 Codex 打开目录'}
              </button>
              {!directoryOpen.available && (
                <span className="agents-open-reason">
                  {directoryOpen.message ?? '当前无法用 Codex 打开目录。'}
                </span>
              )}
              {openErrors.directory && (
                <span className="agents-open-error" role="alert">
                  {openErrors.directory}
                </span>
              )}
            </div>
          )}
        </div>
      </div>
      <div
        className="agents-project-cell"
        data-association={session.projectAssociation}
      >
        <span className={`agents-association is-${session.projectAssociation.toLowerCase()}`}>
          <i aria-hidden="true" />
          <span>{associationLabel}</span>
          {session.project && (
            <>
              <span aria-hidden="true">·</span>
              <span className="agents-project-name">{session.project.name}</span>
              {session.project.status === 'archived' && (
                <span className="agents-project-archived">已归档</span>
              )}
            </>
          )}
        </span>
        {session.projectAssociation === 'CANDIDATE' && session.candidateProjects.length > 0 && (
          <span className="agents-candidate-list">
            候选：{session.candidateProjects.map((candidate) => candidate.name).join(' / ')}
          </span>
        )}
        <div className="agents-association-actions">
          <select
            className="agents-project-select"
            aria-label={`设置会话 ${session.externalSessionId} 的项目`}
            value={session.projectId ?? ''}
            disabled={busy}
            onChange={(event) => {
              if (event.target.value) onAssign(session.id, event.target.value);
            }}
          >
            <option value="">{session.projectId ? '更改项目…' : '选择项目…'}</option>
            {session.project?.status === 'archived' && (
              <option value={session.project.id} disabled>
                {session.project.name}（已归档）
              </option>
            )}
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
          {session.projectAssociation !== 'UNASSOCIATED' && (
            <button
              type="button"
              className="agents-unlink-button"
              disabled={busy}
              onClick={() => onAssign(session.id, null)}
            >
              {session.projectAssociation === 'CANDIDATE' ? '保持未关联' : '解除关联'}
            </button>
          )}
        </div>
        {error && (
          <span className="agents-session-error" role="alert">
            {error}
          </span>
        )}
      </div>
      {session.startedAt !== null ? (
        <time className="agents-time-cell" dateTime={isoDateTime(session.startedAt)}>
          {localTimestamp(session.startedAt)}
        </time>
      ) : (
        <span className="agents-missing-value">未提供</span>
      )}
      <div className="agents-status-cell">
        <StatusBadge tone={SESSION_STATUS_TONE[session.status]}>{session.status}</StatusBadge>
        {session.statusNative ? (
          <>
            <span className="agents-status-evidence">
              来源 {NATIVE_STATUS_LABEL[session.statusNative] ?? session.statusNative}
            </span>
            {session.statusObservedAt !== null && (
              <time
                className="agents-status-observed"
                dateTime={isoDateTime(session.statusObservedAt)}
              >
                最近观察 {localTimestamp(session.statusObservedAt)}
              </time>
            )}
          </>
        ) : (
          <span className="agents-status-evidence is-empty">尚无状态证据</span>
        )}
      </div>
    </article>
  );
}

interface SessionGroup {
  key: string;
  label: string;
  sessions: AgentSession[];
}

function groupSessionsBySourceProject(sessions: AgentSession[]): SessionGroup[] {
  const byKey = new Map<string, SessionGroup>();
  for (const session of sessions) {
    const key = session.sourceGroupKey ?? '__unclassified__';
    const label = session.sourceGroupLabel ?? '未归类';
    const group = byKey.get(key);
    if (group) {
      group.sessions.push(session);
    } else {
      byKey.set(key, { key, label, sessions: [session] });
    }
  }
  return Array.from(byKey.values()).sort((left, right) => {
    if (left.key === '__unclassified__') return 1;
    if (right.key === '__unclassified__') return -1;
    return 0;
  });
}

function ProviderBlock({
  provider,
  busy,
  actionError,
  projects,
  busySessionId,
  sessionErrors,
  codexOpenReadiness,
  codexOpenReadinessMessage,
  openBusyKey,
  openErrors,
  onToggle,
  onRefresh,
  onAssign,
  onOpenApp,
  onOpenSession,
  onOpenDirectory,
}: {
  provider: AgentProvider;
  busy: boolean;
  actionError?: string;
  projects: Project[];
  busySessionId: string | null;
  sessionErrors: Record<string, string>;
  codexOpenReadiness: CodexOpenReadiness | null;
  codexOpenReadinessMessage: string | null;
  openBusyKey: string | null;
  openErrors: Record<string, string>;
  onToggle: (source: Source, enabled: boolean) => void;
  onRefresh: (source: Source) => void;
  onAssign: (sessionId: string, projectId: string | null) => void;
  onOpenApp: (providerId: string) => void;
  onOpenSession: (sessionId: string) => void;
  onOpenDirectory: (sessionId: string) => void;
}) {
  const { source, sessions } = provider;
  const healthReady = source.health.status === 'AVAILABLE';
  const healthReason = source.health.reason?.message;
  const latestSync = source.latestSync;
  const unavailable = source.enabled && !healthReady;
  const emptyAfterSuccess = source.enabled && healthReady && sessions.length === 0;
  const codex = provider.providerKey === 'codex';
  const appAvailability: OpenAvailability = codexOpenReadiness?.app ?? {
    available: false,
    code: null,
    message: codexOpenReadinessMessage ?? '正在检查 Codex 打开条件…',
  };
  const appBusy = openBusyKey === `app:${provider.id}`;
  const appError = openErrors[`app:${provider.id}`];
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());

  function toggleGroup(key: string) {
    setCollapsedGroups((current) => {
      const next = new Set(current);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  }

  return (
    <section className="agents-provider" aria-labelledby={`agent-provider-${provider.id}`}>
      <div className="agents-provider-card">
        <header className="agents-provider-head">
          <div className="agents-provider-identity">
            <span className="agents-provider-icon" aria-hidden="true">
              <Bot size={19} strokeWidth={1.8} />
            </span>
            <div>
              <div className="agents-provider-title-row">
                <h2 id={`agent-provider-${provider.id}`}>{provider.displayName}</h2>
                <span className={`agents-inline-health is-${healthInlineTone(source.health.status)}`}>
                  <i aria-hidden="true" />
                  {SOURCE_HEALTH_LABEL[source.health.status]}
                </span>
              </div>
              <p className="agents-provider-subtitle">
                只读来源 <span aria-hidden="true">·</span> 仅会话元数据
              </p>
            </div>
          </div>
          <div className="agents-provider-actions">
            <label className="agents-source-toggle">
              <input
                type="checkbox"
                checked={source.enabled}
                disabled={busy}
                aria-label={`启用 ${source.displayName}`}
                onChange={(event) => onToggle(source, event.target.checked)}
              />
              <span>{source.enabled ? '已启用' : '已停用'}</span>
            </label>
            <Button
              variant="ghost"
              className="agents-refresh-button"
              disabled={busy || !source.enabled}
              onClick={() => onRefresh(source)}
            >
              <RefreshCw
                size={14}
                strokeWidth={1.8}
                aria-hidden="true"
                className={busy ? 'agents-spin' : undefined}
              />
              {busy ? '正在刷新…' : '刷新来源'}
            </Button>
            {codex && (
              <Button
                variant="ghost"
                className="agents-open-app-button"
                aria-label="打开 Codex 应用"
                disabled={busy || openBusyKey !== null || !appAvailability.available}
                title={
                  busy
                    ? '来源操作进行中…'
                    : appAvailability.available
                      ? undefined
                      : appAvailability.message ?? undefined
                }
                onClick={() => onOpenApp(provider.id)}
              >
                <AppWindow size={14} strokeWidth={1.8} aria-hidden="true" />
                {appBusy ? '正在打开…' : '打开 Codex 应用'}
              </Button>
            )}
            {codex && (
              <span className="agents-open-reason agents-open-reason-provider">
                {appAvailability.available
                  ? '仅在点击时启动 Codex；不会发送提示词'
                  : appAvailability.message ?? '当前无法打开 Codex 应用。'}
              </span>
            )}
          </div>
        </header>

        {actionError && (
          <p className="agents-action-error" role="alert">
            {actionError}
          </p>
        )}
        {appError && (
          <p className="agents-action-error" role="alert">
            {appError}
          </p>
        )}

        <dl className="agents-provider-facts" aria-label={`${provider.displayName} 来源状态`}>
          <div className="agents-provider-fact">
            <dt>来源健康</dt>
            <dd className="agents-fact-value">
              <StatusBadge tone={sourceHealthTone(source.health.status)}>
                {source.health.status}
              </StatusBadge>
              <span className="agents-fact-cn">{SOURCE_HEALTH_LABEL[source.health.status]}</span>
            </dd>
            <dd className="agents-fact-sub">
              {source.health.checkedAt !== null
                ? `${localTimestamp(source.health.checkedAt)} 检查`
                : '尚未检查'}
            </dd>
            {healthReason && <dd className="agents-reason">{healthReason}</dd>}
          </div>
          <div className="agents-provider-fact">
            <dt>数据鲜度</dt>
            <dd className="agents-fact-value">
              <StatusBadge tone={sourceFreshnessTone(source.freshness)}>
                {source.freshness}
              </StatusBadge>
              <span className="agents-fact-cn">{SOURCE_FRESHNESS_LABEL[source.freshness]}</span>
            </dd>
            <dd className="agents-fact-sub">内部 TTL 内</dd>
          </div>
          <div className="agents-provider-fact">
            <dt>最近同步</dt>
            <dd className="agents-fact-value">
              {latestSync ? (
                <>
                  <StatusBadge tone={sourceSyncTone(latestSync.result)}>
                    {latestSync.result}
                  </StatusBadge>
                  <span className="agents-fact-cn">{SOURCE_SYNC_LABEL[latestSync.result]}</span>
                </>
              ) : (
                <span className="agents-missing-value">尚无同步记录</span>
              )}
            </dd>
            <dd className="agents-fact-sub">
              {latestSync ? `${localTimestamp(latestSync.startedAt)}–${localTimestamp(latestSync.finishedAt)}` : '尚未同步'}
            </dd>
            {latestSync?.error && <dd className="agents-reason">{latestSync.error.message}</dd>}
          </div>
          <div className="agents-provider-fact">
            <dt>最近成功确认</dt>
            <dd className="agents-fact-value">
              {source.lastSuccessAt !== null ? (
                <time className="agents-fact-time" dateTime={isoDateTime(source.lastSuccessAt)}>
                  {localTimestamp(source.lastSuccessAt)}
                </time>
              ) : (
                <span className="agents-missing-value">尚无成功确认</span>
              )}
            </dd>
            <dd className="agents-fact-sub">{sessions.length} 个会话已确认</dd>
          </div>
        </dl>

        <footer className="agents-provider-foot">
          <span className="agents-readonly">
            <Lock size={13} strokeWidth={1.8} aria-hidden="true" />
            只读来源 · 仅元数据
          </span>
          <span>不读取对话正文、推理或工具输出</span>
        </footer>
      </div>

      <section className="agents-sessions-panel" aria-labelledby={`agent-sessions-${provider.id}`}>
        <header className="agents-sessions-head">
          <div>
            <div className="agents-sessions-title-line">
              <h2 id={`agent-sessions-${provider.id}`}>已同步会话</h2>
              <span className="agents-count-chip" aria-label={`${sessions.length} 个会话`}>
                {sessions.length}
              </span>
            </div>
            <p className="agents-sessions-sub">
            按来源自带项目分组 · 组内按来源时间排序 · 未命中项目时归入未归类
            </p>
          </div>
          <span className="agents-sessions-note">来源明确给出的字段</span>
        </header>

        {!source.enabled && sessions.length === 0 && (
          <StatePanel
            className="agents-state-panel"
            kind="unavailable"
            title="来源已停用"
            description={`启用 ${provider.displayName} 来源并刷新后，才会同步会话元数据。`}
          />
        )}
        {unavailable && (
          <StatePanel
            className="agents-state-panel"
            kind={unavailableKind(source.health.status)}
            title={`来源当前${SOURCE_HEALTH_LABEL[source.health.status]}`}
            description={healthReason ?? '来源健康检查还未确认可用。请稍后重试。'}
          />
        )}
        {emptyAfterSuccess && (
          <StatePanel
            className="agents-state-panel"
            kind="empty"
            title={latestSync?.result === 'SUCCEEDED' ? '尚无已同步会话' : '尚未完成首次同步'}
            description={
              latestSync?.result === 'SUCCEEDED'
                ? '来源可用，本次同步没有发现可展示的会话。'
                : '来源可用，等待第一次成功的只读扫描。'
            }
          />
        )}
        {sessions.length > 0 && (
          <>
            <div className="agents-session-columns" aria-hidden="true">
              <span>会话</span>
              <span>工作目录</span>
              <span>项目</span>
              <span>来源时间</span>
              <span>状态</span>
            </div>
            {groupSessionsBySourceProject(sessions).map((group) => {
              const collapsed = collapsedGroups.has(group.key);
              const listId = `agents-group-list-${provider.id}-${group.key}`;
              return (
                <section key={group.key} className="agents-source-group">
                  <header className="agents-source-group-head">
                    <h3 className="agents-source-group-title">
                      <button
                        type="button"
                        className="agents-source-group-toggle"
                        aria-expanded={!collapsed}
                        aria-controls={listId}
                        onClick={() => toggleGroup(group.key)}
                      >
                        <ChevronDown
                          size={14}
                          strokeWidth={1.8}
                          aria-hidden="true"
                          className={`agents-source-group-chevron${collapsed ? ' is-collapsed' : ''}`}
                        />
                        <FolderKanban size={14} strokeWidth={1.8} aria-hidden="true" />
                        <span>{group.label}</span>
                      </button>
                    </h3>
                    <span className="agents-source-group-count">
                      {group.sessions.length} 个会话
                    </span>
                  </header>
                  {!collapsed && (
                    <div
                      id={listId}
                      className="agents-session-list"
                      role="list"
                      aria-label={`${provider.displayName} · ${group.label} 会话`}
                    >
                      {group.sessions.map((session) => (
                        <SessionRow
                          key={session.id}
                          session={session}
                          projects={projects}
                          busy={busySessionId === session.id}
                          error={sessionErrors[session.id]}
                          onAssign={onAssign}
                          providerKey={provider.providerKey}
                          codexOpenReadiness={
                            codex ? codexOpenReadiness?.sessions[session.id] : undefined
                          }
                          codexOpenReadinessMessage={codexOpenReadinessMessage}
                          openBusy={
                            openBusyKey === `session:${session.id}`
                              ? 'session'
                              : openBusyKey === `directory:${session.id}`
                                ? 'directory'
                                : null
                          }
                          openErrors={{
                            session: openErrors[`session:${session.id}`],
                            directory: openErrors[`directory:${session.id}`],
                          }}
                          onOpenSession={onOpenSession}
                          onOpenDirectory={onOpenDirectory}
                        />
                      ))}
                    </div>
                  )}
                </section>
              );
            })}
          </>
        )}
      </section>
    </section>
  );
}

/**
 * Read-only Agents view: every provider is rendered from the real AgentProvider
 * read model, with its unique Source health, sync, freshness and explicit
 * session metadata kept as separate facts.
 */
export default function AgentsPage({ api = tauriApi }: { api?: DesktopApi }) {
  const [providers, setProviders] = useState<AgentProvider[] | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busySourceId, setBusySourceId] = useState<string | null>(null);
  const [busySessionId, setBusySessionId] = useState<string | null>(null);
  const [actionErrors, setActionErrors] = useState<Record<string, string>>({});
  const [sessionErrors, setSessionErrors] = useState<Record<string, string>>({});
  const [codexOpenReadiness, setCodexOpenReadiness] = useState<CodexOpenReadiness | null>(null);
  const [codexOpenReadinessMessage, setCodexOpenReadinessMessage] = useState<string | null>(null);
  const [openBusyKey, setOpenBusyKey] = useState<string | null>(null);
  const [openErrors, setOpenErrors] = useState<Record<string, string>>({});
  const [lastLoadedAt, setLastLoadedAt] = useState<number | null>(null);
  const requestRef = useRef(0);

  async function readCodexReadiness(): Promise<
    { ok: true; value: CodexOpenReadiness } | { ok: false; error: string }
  > {
    try {
      return { ok: true, value: await api.getCodexOpenReadiness() };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  function applyCodexReadiness(
    readiness: { ok: true; value: CodexOpenReadiness } | { ok: false; error: string },
  ) {
    if (readiness.ok) {
      setCodexOpenReadiness(readiness.value);
      setCodexOpenReadinessMessage(null);
    } else {
      setCodexOpenReadiness(null);
      setCodexOpenReadinessMessage(`无法检查 Codex 打开条件：${readiness.error}`);
    }
  }

  async function loadAgents() {
    const requestId = ++requestRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const [next, nextProjects, readiness] = await Promise.all([
        api.listAgents(),
        api.listProjects(),
        readCodexReadiness(),
      ]);
      if (requestId !== requestRef.current) return;
      setProviders(next);
      setProjects(nextProjects);
      applyCodexReadiness(readiness);
      setOpenErrors({});
      setLastLoadedAt(Date.now());
    } catch (error) {
      if (requestId !== requestRef.current) return;
      setProviders(null);
      setLoadError(errorMessage(error));
    } finally {
      if (requestId === requestRef.current) setLoading(false);
    }
  }

  useEffect(() => {
    void loadAgents();
    // The API object is the IPC boundary for this mount; refresh/retry are explicit actions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    return () => {
      requestRef.current += 1;
    };
  }, [api]);

  async function toggleSource(source: Source, enabled: boolean) {
    setBusySourceId(source.id);
    setActionErrors((current) => {
      const next = { ...current };
      delete next[source.id];
      return next;
    });
    try {
      const updated = await api.setSourceEnabled(source.id, enabled);
      setProviders((current) =>
        current
          ? current.map((provider) =>
              provider.source.id === updated.id ? { ...provider, source: updated } : provider,
            )
          : current,
      );
    } catch (error) {
      setActionErrors((current) => ({ ...current, [source.id]: errorMessage(error) }));
    } finally {
      setBusySourceId(null);
    }
  }

  async function refreshSource(source: Source) {
    setBusySourceId(source.id);
    setActionErrors((current) => {
      const next = { ...current };
      delete next[source.id];
      return next;
    });
    try {
      await api.refreshSource(source.id);
      const [next, nextProjects, readiness] = await Promise.all([
        api.listAgents(),
        api.listProjects(),
        readCodexReadiness(),
      ]);
      setProviders(next);
      setProjects(nextProjects);
      applyCodexReadiness(readiness);
      setLastLoadedAt(Date.now());
    } catch (error) {
      setActionErrors((current) => ({ ...current, [source.id]: errorMessage(error) }));
      try {
        const [next, nextProjects, readiness] = await Promise.all([
          api.listAgents(),
          api.listProjects(),
          readCodexReadiness(),
        ]);
        setProviders(next);
        setProjects(nextProjects);
        applyCodexReadiness(readiness);
      } catch {
        // The original refresh error is the actionable message; keep the last real view if
        // the follow-up read also fails.
      }
    } finally {
      setBusySourceId(null);
    }
  }

  async function assignProject(sessionId: string, projectId: string | null) {
    setBusySessionId(sessionId);
    setSessionErrors((current) => {
      const next = { ...current };
      delete next[sessionId];
      return next;
    });
    try {
      const next = await api.assignAgentSessionProject(sessionId, projectId);
      setProviders(next);
    } catch (error) {
      setSessionErrors((current) => ({
        ...current,
        [sessionId]: errorMessage(error),
      }));
    } finally {
      setBusySessionId(null);
    }
  }

  async function runOpenAction(key: string, action: () => Promise<void>) {
    setOpenBusyKey(key);
    setOpenErrors((current) => {
      if (!(key in current)) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
    try {
      await action();
    } catch (error) {
      setOpenErrors((current) => ({ ...current, [key]: errorMessage(error) }));
    } finally {
      setOpenBusyKey((current) => (current === key ? null : current));
    }
  }

  function openCodexApp(providerId: string) {
    void runOpenAction(`app:${providerId}`, () => api.openCodexApp());
  }

  function openCodexSession(sessionId: string) {
    void runOpenAction(`session:${sessionId}`, () => api.openCodexSession(sessionId));
  }

  function openCodexSessionDirectory(sessionId: string) {
    void runOpenAction(`directory:${sessionId}`, () =>
      api.openCodexSessionDirectory(sessionId),
    );
  }

  const latestSuccess = providers
    ?.map((provider) => provider.source.lastSuccessAt)
    .filter((value): value is number => value !== null)
    .reduce<number | null>((latest, value) => (latest === null || value > latest ? value : latest), null);
  const activeProjects = projects.filter((project) => project.status === 'active');

  return (
    <main
      className="agents-page"
      aria-busy={loading || busySourceId !== null || openBusyKey !== null}
    >
      <header className="agents-head">
        <div>
          <h1>Agents</h1>
          <p className="agents-lede">查看已验证的本地 AI Coding 工具及其会话元数据。</p>
        </div>
        <div className="agents-head-actions">
          <span className="agents-updated">
            {lastLoadedAt !== null ? `${clockTime(latestSuccess ?? lastLoadedAt)} 更新` : '尚未确认'}
          </span>
          <ThemeToggleButton />
        </div>
      </header>

      {loading && providers === null && (
        <StatePanel
          kind="loading"
          title="正在读取 Agents…"
          description="正在读取本地 Provider、唯一 Source 与已同步会话。"
        />
      )}

      {loadError && (
        <StatePanel
          kind="error"
          title="无法读取 Agents"
          description={loadError}
          action={<Button onClick={() => { void loadAgents(); }}>重试</Button>}
        />
      )}

      {!loading && !loadError && providers !== null && providers.length === 0 && (
        <StatePanel
          kind="empty"
          title="还没有 Agent 来源"
          description="经过验证的本地 AI Coding 工具会显示在这里。"
        />
      )}

      {providers?.map((provider) => (
        <ProviderBlock
          key={provider.id}
          provider={provider}
          busy={busySourceId === provider.source.id}
          actionError={actionErrors[provider.source.id]}
          projects={activeProjects}
          busySessionId={busySessionId}
          sessionErrors={sessionErrors}
          codexOpenReadiness={codexOpenReadiness}
          codexOpenReadinessMessage={codexOpenReadinessMessage}
          openBusyKey={openBusyKey}
          openErrors={openErrors}
          onToggle={(source, enabled) => { void toggleSource(source, enabled); }}
          onRefresh={(source) => { void refreshSource(source); }}
          onAssign={(sessionId, projectId) => { void assignProject(sessionId, projectId); }}
          onOpenApp={openCodexApp}
          onOpenSession={openCodexSession}
          onOpenDirectory={openCodexSessionDirectory}
        />
      ))}

      {providers !== null && providers.length > 0 && (
        <p className="agents-scope-note">
          <Info size={13} strokeWidth={1.8} aria-hidden="true" />
          <span>
            状态只按已验证来源的显式生命周期映射；Codex 的 task_started／task_complete／turn_aborted 与
            OpenCode 的 time_busy／time_idle + idle_outcome 各有固定映射与脱敏测试；Claude
            Code 当前没有可验证的会话级状态，保持{' '}
            <span className="agents-mono">UNKNOWN</span>（不是失败）；来源新鲜度单独显示，不会从静默、时长或正文推断。
          </span>
        </p>
      )}
    </main>
  );
}
