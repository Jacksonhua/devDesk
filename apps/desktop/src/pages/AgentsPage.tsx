import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AppWindow,
  Bot,
  Check,
  ChevronDown,
  ExternalLink,
  Folder,
  Info,
  Lock,
  MoreHorizontal,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';

import {
  errorMessage,
  tauriApi,
  type AgentProjectAssociation,
  type AgentProjectCandidate,
  type AgentProvider,
  type AgentSession,
  type AgentSessionStatus,
  type CodexOpenReadiness,
  type DesktopApi,
  type OpenAvailability,
  type Project,
  type Source,
  type SourceHealthStatus,
} from '../api';
import { ThemeToggleButton } from '../ThemeToggleButton';
import { Button, StatePanel, StatusBadge } from '../ui';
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

const PAGE_SIZE = 25;
type SessionSort = 'activity_desc' | 'activity_asc' | 'started_desc';
const SORT_LABEL: Record<SessionSort, string> = {
  activity_desc: '最近活动',
  activity_asc: '最早活动',
  started_desc: '来源时间',
};

/**
 * Project association is one exclusive state per Session: the four values come
 * from a single enum field, so the counts below always add up to the total.
 */
const ASSOCIATION_LABEL: Record<AgentProjectAssociation, string> = {
  AUTO: '自动关联',
  USER: '用户确认',
  CANDIDATE: '候选待确认',
  UNASSOCIATED: '未关联',
};

const ASSOCIATION_ORDER: AgentProjectAssociation[] = [
  'AUTO',
  'USER',
  'CANDIDATE',
  'UNASSOCIATED',
];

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

const BASIS_LABEL: Record<AgentProjectCandidate['basis'], string> = {
  PATH_ROOT: '路径匹配 · 工作目录 = Project 路径',
  PATH_ANCESTOR: '路径匹配 · 工作目录位于 Project 路径内',
  GIT_COMMON: '弱证据 · 同一 Git 仓库',
};

/** Weak (Git common-dir) evidence is advisory only; it never auto-links. */
function isDeterministic(candidate: AgentProjectCandidate): boolean {
  return candidate.basis !== 'GIT_COMMON';
}

interface SessionEntry {
  session: AgentSession;
  providerKey: string;
  providerName: string;
}

interface AssociationCounts extends Record<AgentProjectAssociation, number> {
  total: number;
}

function countAssociations(entries: SessionEntry[]): AssociationCounts {
  const counts: AssociationCounts = {
    AUTO: 0,
    USER: 0,
    CANDIDATE: 0,
    UNASSOCIATED: 0,
    total: entries.length,
  };
  for (const entry of entries) counts[entry.session.projectAssociation] += 1;
  // Exclusive by construction: every session increments exactly one bucket.
  const sum = counts.AUTO + counts.USER + counts.CANDIDATE + counts.UNASSOCIATED;
  if (sum !== counts.total) {
    throw new Error(`Agent association counts drifted: ${sum} !== ${counts.total}`);
  }
  return counts;
}

function sessionActivityAt(session: AgentSession): number {
  return session.lastActivityAt ?? session.startedAt ?? session.collectedAt;
}

function sessionLabel(session: AgentSession): string {
  return session.title?.trim() || '未提供会话标题';
}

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

function openAvailabilityFor(
  entry: SessionEntry,
  readiness: CodexOpenReadiness | null,
  readinessMessage: string | null,
): OpenAvailability {
  if (entry.providerKey !== 'codex') {
    return {
      available: false,
      code: 'provider-unsupported',
      message: '该 Provider 暂不支持从 DevDesk 定位并打开具体会话。',
    };
  }
  return (
    readiness?.sessions[entry.session.id]?.session ?? {
      available: false,
      code: null,
      message: readinessMessage ?? '正在检查 Codex 打开条件…',
    }
  );
}

function directoryAvailabilityFor(
  entry: SessionEntry,
  readiness: CodexOpenReadiness | null,
  readinessMessage: string | null,
): OpenAvailability {
  if (entry.providerKey !== 'codex') {
    return {
      available: false,
      code: 'provider-unsupported',
      message: '该 Provider 暂不支持打开工作目录。',
    };
  }
  return (
    readiness?.sessions[entry.session.id]?.directory ?? {
      available: false,
      code: null,
      message: readinessMessage ?? '正在检查 Codex 打开条件…',
    }
  );
}

function AssociationBadge({ association }: { association: AgentProjectAssociation }) {
  const tone =
    association === 'AUTO'
      ? 'is-auto'
      : association === 'USER'
        ? 'is-user'
        : association === 'CANDIDATE'
          ? 'is-candidate'
          : 'is-none';
  return (
    <span className={`agents-association-badge ${tone}`}>
      <i aria-hidden="true" />
      {ASSOCIATION_LABEL[association]}
    </span>
  );
}

function StatsBar({
  counts,
  providers,
}: {
  counts: AssociationCounts;
  providers: AgentProvider[];
}) {
  const connected = providers.filter(
    (provider) => provider.source.enabled && provider.source.health.status === 'AVAILABLE',
  );
  const latestSuccess = providers
    .map((provider) => provider.source.lastSuccessAt)
    .filter((value): value is number => value !== null)
    .reduce<number | null>((latest, value) => (latest === null || value > latest ? value : latest), null);
  return (
    <section className="agents-stats" aria-label="Agent 会话概览">
      <div className="agents-stat">
        <span className="agents-stat-label">已连接 PROVIDER</span>
        <div className="agents-stat-value">
          {connected.length}
          <small>{providers.map((provider) => provider.displayName).join(' · ')}</small>
        </div>
        <p className="agents-stat-note">
          {connected.length === providers.length
            ? `${providers.length} 个来源已启用且健康`
            : `${connected.length} / ${providers.length} 个来源已启用且健康`}
        </p>
      </div>
      <div className="agents-stat">
        <span className="agents-stat-label">已采集 SESSION</span>
        <div className="agents-stat-value">
          {counts.total}
          <small>
            {providers
              .map((provider) => `${provider.displayName} ${provider.sessions.length}`)
              .join(' · ')}
          </small>
        </div>
        <p className="agents-stat-note">
          {latestSuccess !== null
            ? `最近成功确认 ${localTimestamp(latestSuccess)}`
            : '尚无成功确认'}
        </p>
      </div>
      <div
        className={`agents-stat is-pending${counts.CANDIDATE > 0 ? ' has-pending' : ''}`}
        title="自动关联、用户确认、候选待确认、未关联四类互斥，合计等于已采集 Session 数"
      >
        <span className="agents-stat-label">待确认关联</span>
        <div className="agents-stat-value">
          {counts.CANDIDATE}
          <small>
            {counts.CANDIDATE > 0 ? '需要你确认项目归属' : '没有需要你决定的归属'}
          </small>
        </div>
        <p className="agents-stat-note agents-stat-breakdown">
          自动关联 {counts.AUTO} · 用户确认 {counts.USER} · 未关联 {counts.UNASSOCIATED}
        </p>
        <p className="agents-stat-note">四类互斥 · 合计 {counts.total} = 全部会话</p>
      </div>
    </section>
  );
}

interface PendingItemProps {
  entry: SessionEntry;
  busy: boolean;
  error?: string;
  onConfirm: (sessionId: string, projectId: string) => void;
  onKeepUnassociated: (sessionId: string) => void;
}

function PendingItem({ entry, busy, error, onConfirm, onKeepUnassociated }: PendingItemProps) {
  const candidates = entry.session.candidateProjects;
  const [chosen, setChosen] = useState(candidates[0]?.id ?? '');
  const chosenCandidate = candidates.find((candidate) => candidate.id === chosen) ?? candidates[0];
  return (
    <li className="agents-pending-item">
      <div className="agents-pending-main">
        <span className="agents-pending-title">{sessionLabel(entry.session)}</span>
        <span className="agents-pending-sub">
          {entry.providerName} · {entry.session.workingDirectory ?? '未提供工作目录'}
        </span>
      </div>
      <div className="agents-pending-match">
        <span className="agents-pending-recommend">推荐</span>
        {candidates.length > 1 ? (
          <select
            className="agents-pending-select"
            aria-label={`${sessionLabel(entry.session)} 的推荐 Project`}
            value={chosen}
            disabled={busy}
            onChange={(event) => setChosen(event.target.value)}
          >
            {candidates.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {candidate.name} · {BASIS_LABEL[candidate.basis]}
              </option>
            ))}
          </select>
        ) : (
          <span className="agents-pending-chip">{chosenCandidate?.name ?? '无候选'}</span>
        )}
        {chosenCandidate && (
          <span
            className={`agents-pending-basis${isDeterministic(chosenCandidate) ? '' : ' is-weak'}`}
          >
            {BASIS_LABEL[chosenCandidate.basis]}
            {chosenCandidate.matchedPath && (
              <code className="agents-pending-path">{chosenCandidate.matchedPath}</code>
            )}
          </span>
        )}
      </div>
      <div className="agents-pending-actions">
        <Button
          className="agents-pending-confirm"
          disabled={busy || !chosenCandidate}
          onClick={() => {
            if (chosenCandidate) onConfirm(entry.session.id, chosenCandidate.id);
          }}
        >
          {busy ? '正在确认…' : '确认关联'}
        </Button>
        <Button
          variant="ghost"
          disabled={busy}
          onClick={() => onKeepUnassociated(entry.session.id)}
        >
          保持未关联
        </Button>
      </div>
      {error && (
        <p className="agents-pending-error" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}

function PendingPanel({
  entries,
  busySessionId,
  sessionErrors,
  onConfirm,
  onKeepUnassociated,
  onShowAll,
  onShowUnassociated,
}: {
  entries: SessionEntry[];
  busySessionId: string | null;
  sessionErrors: Record<string, string>;
  onConfirm: (sessionId: string, projectId: string) => void;
  onKeepUnassociated: (sessionId: string) => void;
  onShowAll: () => void;
  onShowUnassociated: () => void;
}) {
  if (entries.length === 0) {
    return (
      <section className="agents-pending is-clear" aria-label="待确认关联">
        <span className="agents-pending-clear-icon" aria-hidden="true">
          <Check size={13} strokeWidth={2} />
        </span>
        <div className="agents-pending-clear-copy">
          <h2 className="agents-pending-title-head">没有待确认的项目关联</h2>
          <p className="agents-pending-copy">
            自动关联只在工作目录唯一匹配 Project 路径时写入；有歧义的会话不会替你决定。
          </p>
        </div>
        <Button variant="ghost" onClick={onShowUnassociated}>
          查看未关联
        </Button>
      </section>
    );
  }
  const visible = entries.slice(0, 5);
  return (
    <section className="agents-pending is-attention" aria-labelledby="agents-pending-heading">
      <header className="agents-pending-head">
        <div>
          <h2 id="agents-pending-heading" className="agents-pending-title-head">
            {entries.length} 个会话待确认项目关联
          </h2>
          <p className="agents-pending-copy">
            推荐来自工作目录与 Project 路径的匹配；弱证据只作参考，确认前不会写入归属。
          </p>
        </div>
        <Button variant="ghost" onClick={onShowAll}>
          只看待确认
        </Button>
      </header>
      <ul className="agents-pending-list">
        {visible.map((entry) => (
          <PendingItem
            key={entry.session.id}
            entry={entry}
            busy={busySessionId === entry.session.id}
            error={sessionErrors[entry.session.id]}
            onConfirm={onConfirm}
            onKeepUnassociated={onKeepUnassociated}
          />
        ))}
      </ul>
      {entries.length > visible.length && (
        <p className="agents-pending-more">
          还有 {entries.length - visible.length} 个待确认会话，筛选后可逐个处理。
        </p>
      )}
    </section>
  );
}

function ProviderCard({
  provider,
  busy,
  actionError,
  codexReadiness,
  codexReadinessMessage,
  openBusyKey,
  openError,
  onToggle,
  onRefresh,
  onOpenApp,
}: {
  provider: AgentProvider;
  busy: boolean;
  actionError?: string;
  codexReadiness: CodexOpenReadiness | null;
  codexReadinessMessage: string | null;
  openBusyKey: string | null;
  openError?: string;
  onToggle: (source: Source, enabled: boolean) => void;
  onRefresh: (source: Source) => void;
  onOpenApp: (providerId: string) => void;
}) {
  const { source, sessions } = provider;
  const healthReady = source.health.status === 'AVAILABLE';
  const latestSync = source.latestSync;
  const codex = provider.providerKey === 'codex';
  const appAvailability: OpenAvailability = codexReadiness?.app ??
    (codex
      ? {
          available: false,
          code: null,
          message: codexReadinessMessage ?? '正在检查 Codex 打开条件…',
        }
      : { available: false, code: 'unsupported', message: '该 Provider 暂不支持从 DevDesk 启动。' });
  const appBusy = openBusyKey === `app:${provider.id}`;
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  return (
    <article className="agents-provider-card" aria-labelledby={`agent-provider-${provider.id}`}>
      <header className="agents-provider-head">
        <span className="agents-provider-icon" aria-hidden="true">
          <Bot size={17} strokeWidth={1.8} />
        </span>
        <div className="agents-provider-identity">
          <div className="agents-provider-title-row">
            <h2 id={`agent-provider-${provider.id}`}>{provider.displayName}</h2>
          </div>
          <p className="agents-provider-sub">只读来源 · 仅会话元数据</p>
        </div>
        <span
          className={`agents-health-pill is-${healthReady ? 'ok' : 'attention'}`}
          title={source.health.reason?.message}
        >
          <i aria-hidden="true" />
          {SOURCE_HEALTH_LABEL[source.health.status]}
        </span>
      </header>

      <dl className="agents-provider-facts" aria-label={`${provider.displayName} 摘要`}>
        <div>
          <dt>会话</dt>
          <dd>{sessions.length}</dd>
        </div>
        <div>
          <dt>最近同步</dt>
          <dd className={latestSync && latestSync.result !== 'SUCCEEDED' ? 'is-attention' : undefined}>
            {latestSync ? localTimestamp(latestSync.finishedAt) : '尚未同步'}
          </dd>
        </div>
        <div>
          <dt>启用</dt>
          <dd>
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
          </dd>
        </div>
      </dl>

      {actionError && (
        <p className="agents-action-error" role="alert">
          {actionError}
        </p>
      )}
      {openError && (
        <p className="agents-action-error" role="alert">
          {openError}
        </p>
      )}

      <footer className="agents-provider-foot">
        <div className="agents-provider-actions">
          <Button
            variant="ghost"
            className="agents-refresh-button"
            disabled={busy || !source.enabled}
            onClick={() => onRefresh(source)}
          >
            <RefreshCw
              size={13}
              strokeWidth={1.8}
              aria-hidden="true"
              className={busy ? 'agents-spin' : undefined}
            />
            {busy ? '正在刷新…' : '刷新'}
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
              <AppWindow size={13} strokeWidth={1.8} aria-hidden="true" />
              {appBusy ? '正在打开…' : '打开应用'}
            </Button>
          )}
        </div>
        <button
          type="button"
          className="agents-diagnostics-toggle"
          aria-expanded={diagnosticsOpen}
          aria-controls={`diagnostics-${provider.id}`}
          aria-label={`${provider.displayName} 诊断与来源详情`}
          onClick={() => setDiagnosticsOpen((value) => !value)}
        >
          诊断
          <ChevronDown
            size={12}
            strokeWidth={1.8}
            aria-hidden="true"
            className={diagnosticsOpen ? 'is-open' : undefined}
          />
        </button>
      </footer>

      {diagnosticsOpen && (
        <div id={`diagnostics-${provider.id}`} className="agents-diagnostics-panel">
        <dl className="agents-diagnostics-grid">
          <div>
            <dt>来源健康</dt>
            <dd>
              <StatusBadge tone={sourceHealthTone(source.health.status)}>
                {source.health.status}
              </StatusBadge>
              <span>{SOURCE_HEALTH_LABEL[source.health.status]}</span>
            </dd>
            <dd className="agents-diagnostics-sub">
              {source.health.checkedAt !== null
                ? `${localTimestamp(source.health.checkedAt)} 检查`
                : '尚未检查'}
            </dd>
            {source.health.reason?.message && (
              <dd className="agents-diagnostics-reason">{source.health.reason.message}</dd>
            )}
          </div>
          <div>
            <dt>数据鲜度</dt>
            <dd>
              <StatusBadge tone={sourceFreshnessTone(source.freshness)}>
                {source.freshness}
              </StatusBadge>
              <span>{SOURCE_FRESHNESS_LABEL[source.freshness]}</span>
            </dd>
            <dd className="agents-diagnostics-sub">内部 TTL：{Math.round(source.ttlMs / 60000)} 分钟</dd>
          </div>
          <div>
            <dt>最近同步</dt>
            <dd>
              {latestSync ? (
                <>
                  <StatusBadge tone={sourceSyncTone(latestSync.result)}>
                    {latestSync.result}
                  </StatusBadge>
                  <span>{SOURCE_SYNC_LABEL[latestSync.result]}</span>
                </>
              ) : (
                <span className="agents-missing-value">尚无同步记录</span>
              )}
            </dd>
            <dd className="agents-diagnostics-sub">
              {latestSync
                ? `${localTimestamp(latestSync.startedAt)}–${localTimestamp(latestSync.finishedAt)}`
                : '尚未同步'}
            </dd>
            {latestSync?.error?.message && (
              <dd className="agents-diagnostics-reason">{latestSync.error.message}</dd>
            )}
          </div>
          <div>
            <dt>最近成功确认</dt>
            <dd>
              {source.lastSuccessAt !== null ? (
                <time dateTime={isoDateTime(source.lastSuccessAt)}>
                  {localTimestamp(source.lastSuccessAt)}
                </time>
              ) : (
                <span className="agents-missing-value">尚无成功确认</span>
              )}
            </dd>
            <dd className="agents-diagnostics-sub">来源声明 TTL 内</dd>
          </div>
        </dl>
        <p className="agents-diagnostics-foot">
          <Lock size={12} strokeWidth={1.8} aria-hidden="true" />
          只读来源 · 仅元数据 · 不读取对话正文、推理或工具输出
        </p>
        </div>
      )}
    </article>
  );
}

interface SessionTableProps {
  entries: SessionEntry[];
  total: number;
  grandTotal: number;
  query: string;
  association: 'ALL' | AgentProjectAssociation;
  providerFilter: string;
  projectFilter: string;
  sort: SessionSort;
  providerOptions: { key: string; name: string }[];
  projectOptions: Project[];
  busySessionId: string | null;
  sessionErrors: Record<string, string>;
  codexReadiness: CodexOpenReadiness | null;
  codexReadinessMessage: string | null;
  openBusyKey: string | null;
  onQuery: (value: string) => void;
  onAssociation: (value: 'ALL' | AgentProjectAssociation) => void;
  onProviderFilter: (value: string) => void;
  onProjectFilter: (value: string) => void;
  onSort: (value: SessionSort) => void;
  onClear: () => void;
  onOpen: (sessionId: string) => void;
  onOpenDirectory: (sessionId: string) => void;
  onAssign: (sessionId: string, projectId: string | null) => void;
  onSelect: (sessionId: string) => void;
  onShowPending: () => void;
}

function SessionTable(props: SessionTableProps) {
  const {
    entries,
    total,
    grandTotal,
    query,
    association,
    providerFilter,
    projectFilter,
    sort,
    providerOptions,
    projectOptions,
    busySessionId,
    sessionErrors,
    codexReadiness,
    codexReadinessMessage,
    openBusyKey,
    onQuery,
    onAssociation,
    onProviderFilter,
    onProjectFilter,
    onSort,
    onClear,
    onOpen,
    onOpenDirectory,
    onAssign,
    onSelect,
    onShowPending,
  } = props;
  const hasFilters =
    query !== '' ||
    association !== 'ALL' ||
    providerFilter !== 'ALL' ||
    projectFilter !== 'ALL';
  const [menuId, setMenuId] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (menuId === null) return;
    function onPointerDown(event: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenuId(null);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setMenuId(null);
    }
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuId]);

  return (
    <section className="agents-sessions" aria-labelledby="agents-sessions-heading">
      <header className="agents-sessions-head">
        <h2 id="agents-sessions-heading">会话</h2>
        <span className="agents-sessions-count">
          {total}
          {total !== grandTotal ? ` / ${grandTotal}` : ''}
        </span>
        <span className="agents-sessions-spacer" />
        <label className="agents-sessions-sort">
          <span>排序</span>
          <select
            aria-label="排序会话"
            value={sort}
            onChange={(event) => onSort(event.target.value as SessionSort)}
          >
            {(Object.keys(SORT_LABEL) as SessionSort[]).map((value) => (
              <option key={value} value={value}>
                {SORT_LABEL[value]}
              </option>
            ))}
          </select>
        </label>
      </header>
      <div className="agents-toolbar">
        <div className="agents-search">
          <Search size={13} strokeWidth={1.8} aria-hidden="true" />
          <input
            type="search"
            aria-label="搜索会话"
            placeholder="搜索标题、目录或 Session ID"
            value={query}
            onChange={(event) => onQuery(event.target.value)}
          />
        </div>
        <label className="agents-filter">
          <span className="agents-filter-label">Provider</span>
          <select
            aria-label="筛选 Provider"
            value={providerFilter}
            onChange={(event) => onProviderFilter(event.target.value)}
          >
            <option value="ALL">全部</option>
            {providerOptions.map((option) => (
              <option key={option.key} value={option.key}>
                {option.name}
              </option>
            ))}
          </select>
        </label>
        <label className="agents-filter">
          <span className="agents-filter-label">Project</span>
          <select
            aria-label="筛选 Project"
            value={projectFilter}
            onChange={(event) => onProjectFilter(event.target.value)}
          >
            <option value="ALL">全部</option>
            <option
              value="UNASSOCIATED"
              title="当前未分配 Project 的会话（包含候选待确认）"
            >
              未关联 Project
            </option>
            {projectOptions.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
                {project.status === 'archived' ? '（已归档）' : ''}
              </option>
            ))}
          </select>
        </label>
        <label className="agents-filter">
          <span className="agents-filter-label">关联</span>
          <select
            aria-label="筛选关联状态"
            value={association}
            onChange={(event) =>
              onAssociation(event.target.value as 'ALL' | AgentProjectAssociation)
            }
          >
            <option value="ALL">全部</option>
            {ASSOCIATION_ORDER.map((value) => (
              <option key={value} value={value}>
                {ASSOCIATION_LABEL[value]}
              </option>
            ))}
          </select>
        </label>
        <span className="agents-toolbar-spacer" />
        {hasFilters && (
          <button type="button" className="agents-clear-filters" onClick={onClear}>
            清除筛选
          </button>
        )}
        {!hasFilters && (
          <button type="button" className="agents-show-pending" onClick={onShowPending}>
            待确认
          </button>
        )}
      </div>

      {entries.length === 0 ? (
        <p className="agents-sessions-empty">
          {grandTotal === 0
            ? '没有会话可显示。启用来源并刷新后会同步会话元数据。'
            : '没有符合当前筛选的会话。'}
        </p>
      ) : (
        <>
          <div className="agents-table-head" aria-hidden="true">
            <span>会话</span>
            <span>项目</span>
            <span>Provider</span>
            <span>最近活动</span>
            <span>状态</span>
            <span>关联</span>
            <span className="agents-cell-actions">操作</span>
          </div>
          <div className="agents-table-body" role="list">
            {entries.map((entry) => {
              const { session, providerKey, providerName } = entry;
              const openAvailability = openAvailabilityFor(
                entry,
                codexReadiness,
                codexReadinessMessage,
              );
              const openAvailable = openAvailability.available;
              const supportsOpen = providerKey === 'codex';
              const directoryAvailability = directoryAvailabilityFor(
                entry,
                codexReadiness,
                codexReadinessMessage,
              );
              const href = projectDetailPath(session);
              const busy = busySessionId === session.id;
              const menuOpen = menuId === session.id;
              const candidate =
                session.candidateProjects.find(isDeterministic) ?? session.candidateProjects[0];
              const error = sessionErrors[session.id];
              return (
                <div
                  key={session.id}
                  className="agents-row"
                  role="listitem"
                  data-association={session.projectAssociation}
                >
                  <div className="agents-cell-title">
                    <button
                      type="button"
                      className="agents-session-open"
                      onClick={() => onSelect(session.id)}
                    >
                      {sessionLabel(session)}
                    </button>
                    <span className="agents-session-sub">
                      <code>{session.workingDirectory ?? '未提供工作目录'}</code>
                    </span>
                  </div>
                  <div className="agents-cell-project">
                    {session.project ? (
                      href ? (
                        <Link
                          className="agents-project-link"
                          to={href}
                          aria-label={`查看 Project 详情：${session.project.name}`}
                        >
                          <Folder size={12} strokeWidth={1.8} aria-hidden="true" />
                          <span className="agents-project-name">{session.project.name}</span>
                        </Link>
                      ) : (
                        <span className="agents-project-static">
                          <Folder size={12} strokeWidth={1.8} aria-hidden="true" />
                          <span className="agents-project-name">{session.project.name}</span>
                          {session.project.status === 'archived' && (
                            <span className="agents-project-archived">已归档</span>
                          )}
                        </span>
                      )
                    ) : session.projectAssociation === 'CANDIDATE' ? (
                      <span className="agents-candidate-hint">
                        待确认
                        {candidate ? ` · ${candidate.name}` : ''}
                        {candidate && (
                          <em className={isDeterministic(candidate) ? '' : 'is-weak'}>
                            {candidate.basis === 'GIT_COMMON' ? '弱证据' : '路径匹配'}
                          </em>
                        )}
                      </span>
                    ) : (
                      <span className="agents-missing-value">未关联</span>
                    )}
                  </div>
                  <div className="agents-cell-provider">{providerName}</div>
                  <div className="agents-cell-time">{localTimestamp(sessionActivityAt(session))}</div>
                  <div className="agents-cell-status">
                    <StatusBadge tone={SESSION_STATUS_TONE[session.status]}>
                      {session.status}
                    </StatusBadge>
                  </div>
                  <div className="agents-cell-association">
                    <AssociationBadge association={session.projectAssociation} />
                  </div>
                  <div className="agents-cell-actions">
                    {supportsOpen ? (
                      <Button
                        variant="ghost"
                        className="agents-row-open"
                        disabled={busy || openBusyKey !== null || !openAvailable}
                        title={openAvailability.message ?? undefined}
                        aria-label={`在 Codex 中打开会话 ${sessionLabel(session)}`}
                        onClick={() => onOpen(session.id)}
                      >
                        <ExternalLink size={12} strokeWidth={1.8} aria-hidden="true" />
                        {openBusyKey === `session:${session.id}` ? '正在打开…' : '打开'}
                      </Button>
                    ) : (
                      <Button
                        variant="ghost"
                        className="agents-row-open"
                        aria-label={`查看会话 ${sessionLabel(session)} 详情`}
                        onClick={() => onSelect(session.id)}
                      >
                        详情
                      </Button>
                    )}
                    <div className="agents-row-menu-wrap" ref={menuOpen ? menuRef : undefined}>
                      <button
                        type="button"
                        className="agents-menu-button"
                        aria-haspopup="menu"
                        aria-expanded={menuOpen}
                        aria-label={`${sessionLabel(session)} 的更多操作`}
                        onClick={() => setMenuId(menuOpen ? null : session.id)}
                      >
                        <MoreHorizontal size={14} strokeWidth={1.8} aria-hidden="true" />
                      </button>
                      {menuOpen && (
                        <div className="agents-menu" role="menu">
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setMenuId(null);
                              onSelect(session.id);
                            }}
                          >
                            查看详情
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setMenuId(null);
                              onSelect(session.id);
                            }}
                          >
                            修改项目归属
                          </button>
                          {providerKey === 'codex' && (
                            <button
                              type="button"
                              role="menuitem"
                              disabled={!directoryAvailability.available || busy}
                              title={directoryAvailability.message ?? undefined}
                              onClick={() => {
                                setMenuId(null);
                                onOpenDirectory(session.id);
                              }}
                            >
                              用 Codex 打开目录
                            </button>
                          )}
                          {session.projectAssociation === 'CANDIDATE' && candidate && (
                            <button
                              type="button"
                              role="menuitem"
                              disabled={busy}
                              onClick={() => {
                                setMenuId(null);
                                onAssign(session.id, candidate.id);
                              }}
                            >
                              确认关联到 {candidate.name}
                            </button>
                          )}
                          {(session.projectAssociation === 'AUTO' ||
                            session.projectAssociation === 'USER' ||
                            session.projectAssociation === 'CANDIDATE') && (
                            <button
                              type="button"
                              role="menuitem"
                              className="is-danger"
                              disabled={busy}
                              onClick={() => {
                                setMenuId(null);
                                onAssign(session.id, null);
                              }}
                            >
                              {session.projectAssociation === 'CANDIDATE'
                                ? '保持未关联'
                                : '解除关联'}
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                  {error && (
                    <p className="agents-row-error" role="alert">
                      {error}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}

function SessionDrawer({
  entry,
  projects,
  busy,
  error,
  codexReadiness,
  codexReadinessMessage,
  openBusyKey,
  openError,
  onClose,
  onOpen,
  onAssign,
}: {
  entry: SessionEntry;
  projects: Project[];
  busy: boolean;
  error?: string;
  codexReadiness: CodexOpenReadiness | null;
  codexReadinessMessage: string | null;
  openBusyKey: string | null;
  openError?: string;
  onClose: () => void;
  onOpen: (sessionId: string) => void;
  onAssign: (sessionId: string, projectId: string | null) => void;
}) {
  const { session, providerName } = entry;
  const openAvailability = openAvailabilityFor(entry, codexReadiness, codexReadinessMessage);
  const supportsOpen = entry.providerKey === 'codex';
  const [chosen, setChosen] = useState(session.projectId ?? '');
  const candidate = session.candidateProjects.find(isDeterministic);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const closeHandler = useRef(onClose);
  closeHandler.current = onClose;

  useEffect(() => {
    closeRef.current?.focus();
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') closeHandler.current();
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <div className="agents-drawer-layer">
      <button
        type="button"
        className="agents-drawer-scrim"
        aria-label="关闭会话详情"
        onClick={onClose}
      />
      <aside
        className="agents-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="agents-drawer-title"
      >
        <header className="agents-drawer-head">
          <span className="agents-drawer-eyebrow">会话详情</span>
          <button
            type="button"
            ref={closeRef}
            className="agents-drawer-close"
            aria-label="关闭"
            onClick={onClose}
          >
            <X size={15} strokeWidth={1.8} aria-hidden="true" />
          </button>
        </header>
        <div className="agents-drawer-body">
          <h2 id="agents-drawer-title" className="agents-drawer-title">
            {sessionLabel(session)}
          </h2>
          <div className="agents-drawer-badges">
            <StatusBadge tone={SESSION_STATUS_TONE[session.status]}>{session.status}</StatusBadge>
            <AssociationBadge association={session.projectAssociation} />
          </div>

          <dl className="agents-drawer-facts">
            <div>
              <dt>SESSION ID</dt>
              <dd className="agents-mono">{session.externalSessionId}</dd>
            </div>
            <div>
              <dt>PROVIDER</dt>
              <dd>{providerName}</dd>
            </div>
            <div>
              <dt>工作目录</dt>
              <dd className="agents-mono">{session.workingDirectory ?? '未提供'}</dd>
            </div>
            <div>
              <dt>来源时间</dt>
              <dd>
                {session.startedAt !== null
                  ? `开始 ${localTimestamp(session.startedAt)}`
                  : '开始时间未知'}
                {session.endedAt !== null && ` · 结束 ${localTimestamp(session.endedAt)}`}
                {session.lastActivityAt !== null &&
                  ` · 最近活动 ${localTimestamp(session.lastActivityAt)}`}
              </dd>
            </div>
            <div>
              <dt>状态证据</dt>
              <dd>
                {session.statusNative ? (
                  <>
                    来源 {NATIVE_STATUS_LABEL[session.statusNative] ?? session.statusNative}
                    {session.statusObservedAt !== null &&
                      ` · 观察于 ${localTimestamp(session.statusObservedAt)}`}
                  </>
                ) : (
                  '来源未提供会话级状态，保持 UNKNOWN'
                )}
              </dd>
            </div>
          </dl>

          <section className="agents-drawer-block">
            <h3>项目归属</h3>
            {session.project ? (
              <div className="agents-drawer-project">
                <Folder size={13} strokeWidth={1.8} aria-hidden="true" />
                <span>{session.project.name}</span>
                {session.project.status === 'archived' && (
                  <span className="agents-project-archived">已归档</span>
                )}
                {projectDetailPath(session) && (
                  <Link className="agents-project-link" to={projectDetailPath(session) as string}>
                    打开 Project ›
                  </Link>
                )}
              </div>
            ) : (
              <p className="agents-drawer-muted">未关联 Project</p>
            )}
            {session.projectAssociation === 'CANDIDATE' && session.candidateProjects.length > 0 && (
              <ul className="agents-candidate-list">
                {session.candidateProjects.map((item) => (
                  <li key={item.id}>
                    <span className="agents-candidate-name">{item.name}</span>
                    <span
                      className={`agents-pending-basis${isDeterministic(item) ? '' : ' is-weak'}`}
                    >
                      {BASIS_LABEL[item.basis]}
                      {item.matchedPath && (
                        <code className="agents-pending-path">{item.matchedPath}</code>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <p className="agents-drawer-hint">
              {session.projectAssociation === 'USER'
                ? '你确认的归属不会被后续自动同步覆盖。'
                : session.projectAssociation === 'AUTO'
                  ? '自动关联依据工作目录与 Project 路径的唯一匹配；修改后转为用户确认。'
                  : session.projectAssociation === 'CANDIDATE'
                    ? '确认后才写入归属；弱证据仅供你参考。'
                    : '没有可确认的 Project；你仍可手动选择。'}
            </p>
            {session.projectAssociation === 'CANDIDATE' && candidate && (
              <Button
                className="agents-drawer-confirm"
                disabled={busy}
                onClick={() => onAssign(session.id, candidate.id)}
              >
                确认关联到 {candidate.name}
              </Button>
            )}
            {session.projectAssociation === 'CANDIDATE' && (
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => onAssign(session.id, null)}
              >
                保持未关联
              </Button>
            )}
          </section>

          {session.projectAssociation !== 'CANDIDATE' && (
            <section className="agents-drawer-block">
              <h3>修改项目归属</h3>
              <div className="agents-drawer-assign">
                <select
                  aria-label={`设置会话 ${session.externalSessionId} 的项目`}
                  value={chosen}
                  disabled={busy}
                  onChange={(event) => setChosen(event.target.value)}
                >
                  <option value="">未关联</option>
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
                <Button
                  disabled={busy || chosen === (session.projectId ?? '')}
                  onClick={() => onAssign(session.id, chosen === '' ? null : chosen)}
                >
                  保存归属
                </Button>
              </div>
            </section>
          )}

          {error && (
            <p className="agents-action-error" role="alert">
              {error}
            </p>
          )}
          {openError && (
            <p className="agents-action-error" role="alert">
              {openError}
            </p>
          )}

          <footer className="agents-drawer-actions">
            {supportsOpen ? (
              <Button
                className="agents-drawer-primary"
                disabled={busy || openBusyKey !== null || !openAvailability.available}
                title={openAvailability.message ?? undefined}
                onClick={() => onOpen(session.id)}
              >
                <ExternalLink size={13} strokeWidth={1.8} aria-hidden="true" />
                {openBusyKey === `session:${session.id}` ? '正在打开…' : '在 Codex 中打开会话'}
              </Button>
            ) : null}
            {!openAvailability.available && (
              <p className="agents-open-reason">
                {openAvailability.message ?? '当前无法在外部应用中打开这个会话。'}
              </p>
            )}
            {(session.projectAssociation === 'AUTO' || session.projectAssociation === 'USER') && (
              <Button
                variant="ghost"
                className="agents-drawer-unlink"
                disabled={busy}
                onClick={() => onAssign(session.id, null)}
              >
                解除关联
              </Button>
            )}
          </footer>
          <p className="agents-drawer-note">
            只读取来源提供的元数据；打开动作由你手动触发，解除关联只清除归属，不删除会话或历史。
          </p>
        </div>
      </aside>
    </div>
  );
}

/**
 * Agents workspace. Provider health, session lifecycle status and Project
 * association are three separate facts: association counts always sum to the
 * session total, session status only mirrors provider evidence (UNKNOWN when
 * absent), and weak Git-common evidence is never auto-linked.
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
  const [query, setQuery] = useState('');
  const [association, setAssociation] = useState<'ALL' | AgentProjectAssociation>('ALL');
  const [providerFilter, setProviderFilter] = useState('ALL');
  const [projectFilter, setProjectFilter] = useState('ALL');
  const [sort, setSort] = useState<SessionSort>('activity_desc');
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [refreshingAll, setRefreshingAll] = useState(false);
  const [headerError, setHeaderError] = useState<string | null>(null);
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
        // Keep the last real view when the follow-up read also fails.
      }
    } finally {
      setBusySourceId(null);
    }
  }

  async function refreshAllSources() {
    if (!providers || refreshingAll) return;
    const enabled = providers.filter((provider) => provider.source.enabled);
    if (enabled.length === 0) {
      setHeaderError('没有已启用的来源可刷新。');
      return;
    }
    setRefreshingAll(true);
    setHeaderError(null);
    setActionErrors((current) => {
      const next = { ...current };
      for (const provider of enabled) delete next[provider.source.id];
      return next;
    });
    const failures: Record<string, string> = {};
    for (const provider of enabled) {
      setBusySourceId(provider.source.id);
      try {
        await api.refreshSource(provider.source.id);
      } catch (error) {
        failures[provider.source.id] = errorMessage(error);
      }
    }
    setBusySourceId(null);
    if (Object.keys(failures).length > 0) {
      setActionErrors((current) => ({ ...current, ...failures }));
    }
    try {
      const [next, nextProjects, readiness] = await Promise.all([
        api.listAgents(),
        api.listProjects(),
        readCodexReadiness(),
      ]);
      setProviders(next);
      setProjects(nextProjects);
      applyCodexReadiness(readiness);
    } catch (error) {
      setHeaderError(`刷新后读取失败：${errorMessage(error)}`);
    } finally {
      setRefreshingAll(false);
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
      setSessionErrors((current) => ({ ...current, [sessionId]: errorMessage(error) }));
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

  const entries = useMemo<SessionEntry[]>(() => {
    if (!providers) return [];
    return providers.flatMap((provider) =>
      provider.sessions.map((session) => ({
        session,
        providerKey: provider.providerKey,
        providerName: provider.displayName,
      })),
    );
  }, [providers]);

  const counts = useMemo(() => countAssociations(entries), [entries]);
  const pendingEntries = useMemo(
    () => entries.filter((entry) => entry.session.projectAssociation === 'CANDIDATE'),
    [entries],
  );

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return entries
      .filter((entry) => association === 'ALL' || entry.session.projectAssociation === association)
      .filter((entry) => providerFilter === 'ALL' || entry.providerKey === providerFilter)
      .filter((entry) => {
        if (projectFilter === 'ALL') return true;
        if (projectFilter === 'UNASSOCIATED') return entry.session.projectId === null;
        return entry.session.projectId === projectFilter;
      })
      .filter((entry) => {
        if (needle === '') return true;
        const { session } = entry;
        return [
          session.title ?? '',
          session.externalSessionId,
          session.workingDirectory ?? '',
          session.project?.name ?? '',
          entry.providerName,
        ]
          .join(' ')
          .toLowerCase()
          .includes(needle);
      })
      .sort((left, right) => {
        let compared = 0;
        if (sort === 'activity_desc') {
          compared = sessionActivityAt(right.session) - sessionActivityAt(left.session);
        } else if (sort === 'activity_asc') {
          compared = sessionActivityAt(left.session) - sessionActivityAt(right.session);
        } else {
          compared =
            (right.session.startedAt ?? right.session.collectedAt) -
            (left.session.startedAt ?? left.session.collectedAt);
        }
        return compared !== 0 ? compared : left.session.id.localeCompare(right.session.id);
      });
  }, [entries, query, association, providerFilter, projectFilter, sort]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const visible = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  useEffect(() => {
    setPage(1);
  }, [query, association, providerFilter, projectFilter, sort]);

  const selectedEntry = entries.find((entry) => entry.session.id === selectedId) ?? null;
  const activeProjects = projects.filter((project) => project.status === 'active');
  const providerOptions = (providers ?? []).map((provider) => ({
    key: provider.providerKey,
    name: provider.displayName,
  }));
  const sourceBusy = busySourceId !== null || refreshingAll;

  function focusAssociation(value: AgentProjectAssociation) {
    setAssociation(value);
    setQuery('');
    setProviderFilter('ALL');
    setProjectFilter('ALL');
  }

  return (
    <main
      className="agents-page"
      aria-busy={loading || sourceBusy || openBusyKey !== null}
    >
      <header className="agents-head">
        <div>
          <p className="eyebrow">连接 · AGENTS</p>
          <h1>Agents</h1>
          <p className="agents-lede">管理本地 AI Coding 工具，查看开发会话与项目关联。</p>
        </div>
        <div className="agents-head-actions">
          <ThemeToggleButton />
          <Button
            variant="ghost"
            className="agents-head-refresh"
            disabled={loading || sourceBusy || providers === null || providers.length === 0}
            onClick={() => {
              void refreshAllSources();
            }}
          >
            <RefreshCw
              size={13}
              strokeWidth={1.8}
              aria-hidden="true"
              className={refreshingAll ? 'agents-spin' : undefined}
            />
            {refreshingAll ? '正在刷新…' : '刷新来源'}
          </Button>
        </div>
      </header>
      {headerError && (
        <p className="agents-action-error" role="alert">
          {headerError}
        </p>
      )}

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
          action={
            <Button
              onClick={() => {
                void loadAgents();
              }}
            >
              重试
            </Button>
          }
        />
      )}

      {!loading && !loadError && providers !== null && providers.length === 0 && (
        <StatePanel
          kind="empty"
          title="还没有 Agent 来源"
          description="经过验证的本地 AI Coding 工具会显示在这里。"
        />
      )}

      {providers !== null && providers.length > 0 && (
        <>
          <StatsBar counts={counts} providers={providers} />

          <PendingPanel
            entries={pendingEntries}
            busySessionId={busySessionId}
            sessionErrors={sessionErrors}
            onConfirm={(sessionId, projectId) => {
              void assignProject(sessionId, projectId);
            }}
            onKeepUnassociated={(sessionId) => {
              void assignProject(sessionId, null);
            }}
            onShowAll={() => {
              focusAssociation('CANDIDATE');
            }}
            onShowUnassociated={() => focusAssociation('UNASSOCIATED')}
          />

          <section className="agents-provider-grid" aria-label="Provider">
            {providers.map((provider) => (
              <ProviderCard
                key={provider.id}
                provider={provider}
                busy={busySourceId === provider.source.id || refreshingAll}
                actionError={actionErrors[provider.source.id]}
                codexReadiness={codexOpenReadiness}
                codexReadinessMessage={codexOpenReadinessMessage}
                openBusyKey={openBusyKey}
                openError={openErrors[`app:${provider.id}`]}
                onToggle={(source, enabled) => {
                  void toggleSource(source, enabled);
                }}
                onRefresh={(source) => {
                  void refreshSource(source);
                }}
                onOpenApp={(providerId) => {
                  void runOpenAction(`app:${providerId}`, () => api.openCodexApp());
                }}
              />
            ))}
          </section>

          <SessionTable
            entries={visible}
            total={filtered.length}
            grandTotal={counts.total}
            query={query}
            association={association}
            providerFilter={providerFilter}
            projectFilter={projectFilter}
            sort={sort}
            providerOptions={providerOptions}
            projectOptions={projects}
            busySessionId={busySessionId}
            sessionErrors={sessionErrors}
            codexReadiness={codexOpenReadiness}
            codexReadinessMessage={codexOpenReadinessMessage}
            openBusyKey={openBusyKey}
            onQuery={setQuery}
            onAssociation={setAssociation}
            onProviderFilter={setProviderFilter}
            onProjectFilter={setProjectFilter}
            onSort={setSort}
            onClear={() => {
              setQuery('');
              setAssociation('ALL');
              setProviderFilter('ALL');
              setProjectFilter('ALL');
            }}
            onOpen={(sessionId) => {
              void runOpenAction(`session:${sessionId}`, () => api.openCodexSession(sessionId));
            }}
            onOpenDirectory={(sessionId) => {
              void runOpenAction(`directory:${sessionId}`, () =>
                api.openCodexSessionDirectory(sessionId),
              );
            }}
            onAssign={(sessionId, projectId) => {
              void assignProject(sessionId, projectId);
            }}
            onSelect={setSelectedId}
            onShowPending={() => {
              focusAssociation('CANDIDATE');
            }}
          />

          <div className="agents-pager">
            <span>
              显示 {(currentPage - 1) * PAGE_SIZE + (visible.length > 0 ? 1 : 0)}–
              {(currentPage - 1) * PAGE_SIZE + visible.length} / {filtered.length}
            </span>
            <span className="agents-pager-spacer" />
            <Button
              variant="ghost"
              disabled={currentPage <= 1}
              onClick={() => setPage(currentPage - 1)}
            >
              上一页
            </Button>
            <span className="agents-pager-current">
              第 {currentPage} / {pageCount} 页
            </span>
            <Button
              variant="ghost"
              disabled={currentPage >= pageCount}
              onClick={() => setPage(currentPage + 1)}
            >
              下一页
            </Button>
          </div>

          <p className="agents-scope-note">
            <Info size={13} strokeWidth={1.8} aria-hidden="true" />
            <span>
              会话状态只采用来源明确给出的生命周期证据：Codex 的 task_started／task_complete／turn_aborted 与
              OpenCode 的 time_busy／time_idle + idle_outcome 各有固定映射；Claude Code
              当前没有可验证的会话级状态，保持 <span className="agents-mono">UNKNOWN</span>
              （不是失败）。不会从最后消息、文件时间或静默推断完成或失败。关联状态与生命周期状态是两个独立维度。
            </span>
          </p>
        </>
      )}

      {selectedEntry && (
        <SessionDrawer
          entry={selectedEntry}
          projects={activeProjects}
          busy={busySessionId === selectedEntry.session.id}
          error={sessionErrors[selectedEntry.session.id]}
          codexReadiness={codexOpenReadiness}
          codexReadinessMessage={codexOpenReadinessMessage}
          openBusyKey={openBusyKey}
          openError={openErrors[`session:${selectedEntry.session.id}`]}
          onClose={() => setSelectedId(null)}
          onOpen={(sessionId) => {
            void runOpenAction(`session:${sessionId}`, () => api.openCodexSession(sessionId));
          }}
          onAssign={(sessionId, projectId) => {
            void assignProject(sessionId, projectId);
          }}
        />
      )}
    </main>
  );
}
