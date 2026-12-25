import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';

import type {
  GitHubCiSummary,
  GitHubDetailStatus,
  GitHubReviewSummary,
  Source,
  SourceSyncRecord,
} from '../api';
import { Button, StatusBadge } from '../ui';
import {
  SOURCE_FRESHNESS_LABEL,
  SOURCE_HEALTH_LABEL,
  SOURCE_SYNC_LABEL,
  formatSourceTtl,
  sourceFreshnessTone,
  sourceHealthTone,
  sourceSyncTone,
} from './sourceFormat';
import { isoDateTime, localTimestamp } from './projectFormat';

/** Short local display time used by compact GitHub rows. */
export function shortGithubTimestamp(milliseconds: number): string {
  const date = new Date(milliseconds);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function detailStatusFor(
  statuses: GitHubDetailStatus[],
  area: string,
): GitHubDetailStatus | undefined {
  return statuses.find((status) => status.area === area);
}

export function reviewSummaryLabel(summary: GitHubReviewSummary | null): string {
  if (summary === null) return 'Review 未获取';
  if (summary.total === 0) return '暂无 Review';
  const parts: string[] = [];
  if (summary.approved > 0) parts.push(`${summary.approved} 批准`);
  if (summary.changesRequested > 0) parts.push(`${summary.changesRequested} 修改`);
  if (summary.commented > 0) parts.push(`${summary.commented} 评论`);
  if (summary.pending > 0) parts.push(`${summary.pending} 待处理`);
  if (summary.dismissed > 0) parts.push(`${summary.dismissed} 已忽略`);
  return parts.length > 0 ? `Review ${parts.join(' · ')}` : `Review ${summary.total} 条`;
}

export function ciSummaryLabel(summary: GitHubCiSummary | null): string {
  if (summary === null) return 'CI 未获取';
  switch (summary.state) {
    case 'SUCCESS':
      return summary.neutral > 0
        ? `CI 通过 ${summary.success} · 跳过 ${summary.neutral}`
        : `CI 通过 ${summary.success}`;
    case 'FAILURE':
      return `CI 失败 ${summary.failure}`;
    case 'PENDING':
      return `CI 进行中 ${summary.pending}`;
    case 'NEUTRAL':
      return `CI 无失败（${summary.neutral}）`;
    case 'UNKNOWN':
      return `CI 状态未知（${summary.unknown}）`;
    case 'NONE':
      return '暂无 CI 检查';
    default:
      return 'CI 未获取';
  }
}

export type GitHubSyncEntity = 'issue' | 'pr';

const ENTITY_COPY: Record<
  GitHubSyncEntity,
  { label: string; scopeLabel: string; resultLabel: string }
> = {
  issue: {
    label: 'Issue',
    scopeLabel: 'GitHub Issue',
    resultLabel: '最近一次 Issue 同步 · ISSUE SYNC RESULT',
  },
  pr: {
    label: 'Pull Request',
    scopeLabel: 'GitHub PR',
    resultLabel: '最近一次 PR 同步 · PR SYNC RESULT',
  },
};

const FRESHNESS_COPY: Record<Source['freshness'], string> = {
  FRESH: '数据正常',
  STALE: '数据已过期',
  UNVERIFIED: '数据尚未确认',
};

const STRIP_SYNC_LABEL: Record<SourceSyncRecord['result'], string> = {
  SUCCEEDED: '完整成功',
  PARTIAL: '部分完成',
  FAILED: '同步失败',
  CANCELLED: '已取消',
};

function syncResultClass(result: SourceSyncRecord['result']): string {
  if (result === 'SUCCEEDED') return 'is-success';
  if (result === 'FAILED') return 'is-failed';
  if (result === 'PARTIAL') return 'is-attention';
  return 'is-neutral';
}

/**
 * Compact, business-first sync state for the GitHub Issues / Pull Request list
 * pages. It reports the stored sync result, last attempt time, how many local
 * snapshots were covered by the latest run and the independent freshness axis.
 * Full diagnostics never live here.
 */
export function GitHubSyncStatusStrip({
  latestSync,
  source,
  snapshots,
}: {
  latestSync: SourceSyncRecord | null;
  source: Source | null;
  snapshots: { refreshedInLatest: boolean }[];
}) {
  const coveredSnapshots = snapshots.filter((snapshot) => snapshot.refreshedInLatest).length;
  const coveredPages = latestSync
    ? latestSync.coverage.filter((coverage) => coverage.refreshed).length
    : 0;

  return (
    <div
      className="github-sync-strip"
      role="status"
      data-result={latestSync?.result ?? 'NONE'}
      data-freshness={source?.freshness}
    >
      {latestSync ? (
        <>
          <span className={`github-sync-result ${syncResultClass(latestSync.result)}`}>
            <i aria-hidden="true" />
            {STRIP_SYNC_LABEL[latestSync.result]}
          </span>
          <span className="github-sync-sep" aria-hidden="true">·</span>
          <span className="github-sync-meta">
            最近同步{' '}
            <time dateTime={isoDateTime(latestSync.startedAt)}>
              {shortGithubTimestamp(latestSync.startedAt)}
            </time>
          </span>
          <span className="github-sync-sep" aria-hidden="true">·</span>
          <span className="github-sync-meta">
            本次覆盖 <strong>{coveredSnapshots}</strong> 条
          </span>
          {latestSync.coverage.length > 0 && (
            <>
              <span className="github-sync-sep" aria-hidden="true">·</span>
              <span className="github-sync-meta">
                分页 {coveredPages}/{latestSync.coverage.length}
              </span>
            </>
          )}
        </>
      ) : (
        <span className="github-sync-meta">尚无同步记录</span>
      )}
      {source && (
        <>
          <span className="github-sync-sep" aria-hidden="true">·</span>
          <span className={`github-sync-freshness is-${source.freshness.toLowerCase()}`}>
            {FRESHNESS_COPY[source.freshness]}
          </span>
        </>
      )}
      {source && !source.enabled && (
        <span className="github-sync-meta github-sync-paused">GitHub 来源已停用</span>
      )}
    </div>
  );
}

/**
 * Full, honest diagnostics for the Issue/PR scopes. Every fact that used to be
 * on the list page is kept: Source health, sync result, coverage gaps, failure
 * reasons, freshness, TTL and history. The surrounding list page only shows
 * the compact strip above; this component is rendered inside the drawer.
 */
export function GitHubSyncDiagnostics({
  entity,
  latestSync,
  source,
  sourceError,
  onRetry,
  reloading,
  busy,
}: {
  entity: GitHubSyncEntity;
  latestSync: SourceSyncRecord | null;
  source: Source | null;
  sourceError: string | null;
  onRetry: () => void;
  reloading: boolean;
  busy: boolean;
}) {
  const copy = ENTITY_COPY[entity];
  const gaps = latestSync ? latestSync.coverage.filter((coverage) => !coverage.refreshed) : [];
  const coveredPages = latestSync ? latestSync.coverage.length - gaps.length : 0;
  const scopePrefix = entity === 'issue' ? 'github_issues:' : 'github_prs:';
  const scopedHistory = source
    ? source.history.filter((record) =>
        record.coverage.some((coverage) => coverage.scopeKey.startsWith(scopePrefix)),
      )
    : [];
  const recentHistory = scopedHistory.slice(0, 5);
  const titleId = `github-${entity}-diagnostics-title`;

  return (
    <section
      className="github-source-panel github-issue-pr-diagnostics"
      aria-labelledby={titleId}
      data-health={source?.health.status}
      data-freshness={source?.freshness}
    >
      <p className="eyebrow">{entity === 'issue' ? 'ISSUE SYNC DIAGNOSTICS' : 'PULL REQUEST SYNC DIAGNOSTICS'}</p>
      <h2 id={titleId}>{copy.label} 同步诊断</h2>
      <p className="panel-copy">
        最近一次 {copy.label} 同步结果与覆盖范围来自 {copy.label} 同步记录；GitHub 来源健康、来源数据鲜度与 TTL
        单独记录，互不覆盖，同步失败不会伪造健康或鲜度。
      </p>

      {sourceError && (
        <div className="github-source-error">
          <p className="form-message is-error" role="alert">
            无法读取 GitHub 来源状态：{sourceError}
            {source ? '（下方为上一次成功读取的诊断，可能不是最新。）' : ''}
          </p>
          <Button variant="quiet" onClick={onRetry} disabled={reloading || busy}>
            {reloading ? '正在重试…' : '重试读取来源'}
          </Button>
        </div>
      )}

      {!source && !sourceError && !reloading && (
        <p className="github-source-missing" role="status">
          GitHub 来源尚未初始化或尚未连接，请先到 Settings → GitHub 连接并选择仓库。本页不会显示虚构的健康状态或数据鲜度。
        </p>
      )}

      {!source && !sourceError && reloading && (
        <p className="source-time" role="status">正在读取 GitHub 来源状态…</p>
      )}

      {source && !source.enabled && (
        <p className="github-scope-paused" role="status">
          GitHub 来源已停用；请在 Settings 的 GitHub 连接区域重新启用后再同步。下方是停用前仍保留的真实诊断。
        </p>
      )}

      <div className="github-source-facts">
        {source && (
          <div className="github-source-fact">
            <span className="metric-label">健康 · HEALTH</span>
            <div className="source-fact-value">
              <StatusBadge tone={sourceHealthTone(source.health.status)}>
                {source.health.status}
              </StatusBadge>
              <span className="source-status-label">
                {SOURCE_HEALTH_LABEL[source.health.status]}
              </span>
            </div>
            {source.health.reason && (
              <p className="source-reason">
                {source.health.reason.message}
                <span className="source-reason-code">{source.health.reason.code}</span>
              </p>
            )}
            <p className="source-time">
              {source.health.checkedAt !== null ? (
                <>
                  健康检查于{' '}
                  <time dateTime={isoDateTime(source.health.checkedAt)}>
                    {localTimestamp(source.health.checkedAt)}
                  </time>
                </>
              ) : (
                '尚未检查'
              )}
            </p>
          </div>
        )}

        <div className="github-source-fact" data-field={`${entity}LatestSync`}>
          <span className="metric-label">{copy.resultLabel}</span>
          {latestSync ? (
            <>
              <div className="source-fact-value">
                <StatusBadge tone={sourceSyncTone(latestSync.result)}>
                  {latestSync.result}
                </StatusBadge>
                <span className="source-status-label">
                  {SOURCE_SYNC_LABEL[latestSync.result]}
                </span>
              </div>
              {latestSync.error && (
                <p className="source-reason">
                  {latestSync.error.message}
                  <span className="source-reason-code">{latestSync.error.code}</span>
                </p>
              )}
              {latestSync.coverage.length > 0 && (
                <p className="source-time">
                  {`共 ${latestSync.coverage.length} 页，已覆盖 ${coveredPages} 页，未覆盖 ${gaps.length} 页。`}
                </p>
              )}
              <p className="source-time">
                开始{' '}
                <time dateTime={isoDateTime(latestSync.startedAt)}>
                  {localTimestamp(latestSync.startedAt)}
                </time>
                {' '}· 结束{' '}
                <time dateTime={isoDateTime(latestSync.finishedAt)}>
                  {localTimestamp(latestSync.finishedAt)}
                </time>
              </p>
            </>
          ) : (
            <p className="source-time">{entity === 'issue' ? '尚无 Issue 同步记录。' : '尚无 Pull Request 同步记录。'}</p>
          )}
        </div>

        {source && (
          <div className="github-source-fact">
            <span className="metric-label">来源数据鲜度 · SOURCE FRESHNESS</span>
            <div className="source-fact-value">
              <StatusBadge tone={sourceFreshnessTone(source.freshness)}>
                {source.freshness}
              </StatusBadge>
              <span className="source-status-label">
                {SOURCE_FRESHNESS_LABEL[source.freshness]}
              </span>
            </div>
            <p className="source-time">
              {source.lastSuccessAt !== null ? (
                <>
                  最后成功确认{' '}
                  <time dateTime={isoDateTime(source.lastSuccessAt)}>
                    {localTimestamp(source.lastSuccessAt)}
                  </time>
                </>
              ) : (
                '尚无成功确认'
              )}
            </p>
            <p className="source-time">内部 TTL：{formatSourceTtl(source.ttlMs)}（只读）</p>
          </div>
        )}
      </div>

      <section className="source-block" aria-label={`最近一次 ${copy.label} 同步未覆盖的分页`}>
        <h3>最近一次 {copy.label} 同步未覆盖的分页</h3>
        {latestSync === null ? (
          <p className="source-empty">尚无 {copy.label} 同步记录，暂无覆盖明细。</p>
        ) : latestSync.coverage.length === 0 ? (
          <p className="source-empty">最近一次 {copy.label} 同步记录没有覆盖明细（未记录范围）。</p>
        ) : gaps.length === 0 ? (
          <p className="source-empty">最近一次 {copy.label} 同步没有未覆盖的分页。</p>
        ) : (
          <ul className="source-coverage-list">
            {gaps.map((coverage, index) => (
              <li
                key={`${coverage.scopeKey}-${index}`}
                data-refreshed="false"
                data-scope-key={coverage.scopeKey}
              >
                <div className="source-coverage-head">
                  <span className="source-coverage-state is-gap">未覆盖</span>
                  <span className="source-coverage-label">{coverage.scopeLabel}</span>
                </div>
                {coverage.reason && (
                  <p className="source-reason">
                    {coverage.reason.message}
                    <span className="source-reason-code">{coverage.reason.code}</span>
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {source && (
        <section className="source-block" aria-label="同步历史">
          <h3>同步历史（最近 5 次）</h3>
          {recentHistory.length === 0 ? (
            <p className="source-empty">还没有同步历史。</p>
          ) : (
            <ol className="source-history-list">
              {recentHistory.map((record) => (
                <li key={record.id}>
                  <span className="source-history-time">
                    <time dateTime={isoDateTime(record.startedAt)}>
                      {localTimestamp(record.startedAt)}
                    </time>
                  </span>
                  <span className="source-history-result">
                    {record.result} · {SOURCE_SYNC_LABEL[record.result]}
                  </span>
                  {record.error && (
                    <span className="source-reason">
                      {record.error.message}
                      <span className="source-reason-code">{record.error.code}</span>
                    </span>
                  )}
                </li>
              ))}
            </ol>
          )}
          {scopedHistory.length > recentHistory.length && (
            <p className="source-time">仅显示最近 5 条。</p>
          )}
        </section>
      )}
    </section>
  );
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

/**
 * Right-side diagnostics drawer. Keeps the list page focused on business
 * content; the drawer exposes every sync diagnostic and restores focus to
 * the control that opened it when closed.
 */
export function GitHubDiagnosticsDrawer({
  open,
  onClose,
  entity,
  latestSync,
  source,
  sourceError,
  onRetry,
  reloading,
  busy,
}: {
  open: boolean;
  onClose: () => void;
  entity: GitHubSyncEntity;
  latestSync: SourceSyncRecord | null;
  source: Source | null;
  sourceError: string | null;
  onRetry: () => void;
  reloading: boolean;
  busy: boolean;
}) {
  const panelRef = useRef<HTMLElement>(null);
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const titleId = `github-${entity}-diagnostics-drawer-title`;
  const copy = ENTITY_COPY[entity];

  useEffect(() => {
    if (!open) return undefined;
    previouslyFocusedRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const panel = panelRef.current;
    const firstFocusable = panel?.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
    firstFocusable?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const root = panelRef.current;
      if (!root) return;
      const focusable = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        (element) => !element.hasAttribute('disabled'),
      );
      if (focusable.length === 0) {
        event.preventDefault();
        root.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !root.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !root.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    };

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
      const previous = previouslyFocusedRef.current;
      if (previous && document.contains(previous)) previous.focus();
    };
  }, [open]);

  if (!open) return null;

  return (
    <div
      className="github-drawer-layer"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <aside
        ref={panelRef}
        className="github-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <header className="github-drawer-head">
          <div>
            <h2 id={titleId}>{copy.label} 同步记录与诊断</h2>
            <p className="github-drawer-sub">完整同步诊断；列表页只保留轻量状态。</p>
          </div>
          <button type="button" className="github-drawer-close" aria-label="关闭同步诊断" onClick={onClose}>
            <X size={16} strokeWidth={1.8} aria-hidden="true" />
          </button>
        </header>
        <div className="github-drawer-body">
          <GitHubSyncDiagnostics
            entity={entity}
            latestSync={latestSync}
            source={source}
            sourceError={sourceError}
            onRetry={onRetry}
            reloading={reloading}
            busy={busy}
          />
        </div>
      </aside>
    </div>
  );
}

/**
 * Small, shared list foundation: pagination controls with a "show more"
 * action. The caller keeps the visible count; this only presents the count and
 * button when there are more rows.
 */
export function GitHubListMore({
  visibleCount,
  totalCount,
  onShowMore,
}: {
  visibleCount: number;
  totalCount: number;
  onShowMore: () => void;
}) {
  if (totalCount === 0) return null;
  return (
    <div className="github-list-more">
      <span className="github-list-more-count">
        显示 {visibleCount} / {totalCount}
      </span>
      {visibleCount < totalCount && (
        <button type="button" className="quiet-link github-list-more-button" onClick={onShowMore}>
          加载更多
        </button>
      )}
    </div>
  );
}
