import { useState } from 'react';
import { ChevronDown } from 'lucide-react';

import {
  errorMessage,
  tauriApi,
  type DesktopApi,
  type Source,
} from '../api';
import { Button, StatePanel, StatusBadge } from '../ui';
import { isoDateTime, localTimestamp } from './projectFormat';
import {
  SOURCE_FRESHNESS_LABEL as FRESHNESS_LABEL,
  SOURCE_HEALTH_LABEL as HEALTH_LABEL,
  SOURCE_SYNC_LABEL as SYNC_LABEL,
  formatSourceTtl as formatTtl,
  sourceFreshnessTone as freshnessTone,
  sourceHealthTone as healthTone,
  sourceSyncTone as syncTone,
} from './sourceFormat';

interface SourcesPanelProps {
  api?: DesktopApi;
  sources: Source[] | null;
  error?: string | null;
  onRetry?: () => void;
  onSourceUpdated: (source: Source) => void;
  expandedSourceId?: string | null;
  onExpandedChange?: (sourceId: string | null) => void;
  highlightedSourceId?: string | null;
}

const SOURCE_TYPE_LABEL: Record<Source['sourceType'], string> = {
  PROJECT_SCANNER: 'Project Scanner',
  GIT: 'Git',
  AGENT: 'Agent',
  GITHUB: 'GitHub',
};

/**
 * Compact source overview. Rows keep enable/disable in the default view and
 * reveal the existing health, sync, coverage, TTL and history facts on demand.
 * GitHub is managed by the dedicated GitHub connection/data module above.
 */
export function SourcesPanel({
  api = tauriApi,
  sources,
  error = null,
  onRetry,
  onSourceUpdated,
  expandedSourceId,
  onExpandedChange,
  highlightedSourceId = null,
}: SourcesPanelProps) {
  const [internalExpandedId, setInternalExpandedId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionErrors, setActionErrors] = useState<Record<string, string>>({});

  const expandedId = expandedSourceId === undefined ? internalExpandedId : expandedSourceId;
  function setExpanded(sourceId: string | null) {
    if (onExpandedChange) onExpandedChange(sourceId);
    else setInternalExpandedId(sourceId);
  }

  async function updateSource(sourceId: string, action: () => Promise<Source>) {
    setBusyId(sourceId);
    setActionErrors((current) => {
      const next = { ...current };
      delete next[sourceId];
      return next;
    });
    try {
      const updated = await action();
      onSourceUpdated(updated);
    } catch (caught) {
      setActionErrors((current) => ({
        ...current,
        [sourceId]: errorMessage(caught),
      }));
    } finally {
      setBusyId(null);
    }
  }

  const visibleSources = (sources ?? []).filter((source) => source.sourceType !== 'GITHUB');

  return (
    <section
      className="settings-card settings-sources-section"
      aria-labelledby="sources-title"
      aria-busy={busyId !== null}
    >
      <header className="settings-section-head">
        <div>
          <p className="settings-section-kicker">来源</p>
          <h2 id="sources-title">数据源管理</h2>
        </div>
        <p className="settings-section-note">
          启用、停用或手动刷新来源；健康、同步结果与鲜度分开查看。
        </p>
      </header>

      {error && (
        <StatePanel
          kind="error"
          title="无法读取来源状态"
          description={error}
          action={onRetry ? <Button onClick={onRetry}>重试</Button> : undefined}
        />
      )}

      {sources === null && !error && (
        <p className="settings-loading-line" role="status">正在读取数据源…</p>
      )}

      {sources !== null && visibleSources.length === 0 && (
        <p className="settings-empty-line">还没有其他可管理的本地数据源。</p>
      )}

      {visibleSources.length > 0 && (
        <div className="settings-source-list">
          {visibleSources.map((source) => {
            const busy = busyId === source.id;
            const actionError = actionErrors[source.id];
            const expanded = expandedId === source.id;
            const detailsId = `settings-source-details-${source.id}`;
            return (
              <article
                key={source.id}
                id={`settings-source-${source.id}`}
                className={`settings-source-row${expanded ? ' is-expanded' : ''}${highlightedSourceId === source.id ? ' is-target' : ''}`}
                data-source-id={source.id}
                data-health={source.health.status}
                data-freshness={source.freshness}
                aria-labelledby={`source-name-${source.id}`}
                aria-busy={busy}
                tabIndex={-1}
              >
                <div className="settings-source-line">
                  <div className="settings-source-title">
                    <h3 id={`source-name-${source.id}`}>{source.displayName}</h3>
                    {SOURCE_TYPE_LABEL[source.sourceType] !== source.displayName && (
                      <span>{SOURCE_TYPE_LABEL[source.sourceType]}</span>
                    )}
                  </div>
                  <label className="source-toggle settings-source-toggle">
                    <input
                      type="checkbox"
                      checked={source.enabled}
                      disabled={busyId !== null}
                      aria-label={`启用 ${source.displayName}`}
                      onChange={(event) => {
                        const enabled = event.target.checked;
                        void updateSource(source.id, () =>
                          api.setSourceEnabled(source.id, enabled),
                        );
                      }}
                    />
                    <span>{source.enabled ? '已启用' : '已停用'}</span>
                  </label>
                  <div className="settings-source-state" aria-label={`${source.displayName} 状态`}>
                    {source.enabled ? (
                      <>
                        <StatusBadge tone={healthTone(source.health.status)}>
                          {HEALTH_LABEL[source.health.status]}
                        </StatusBadge>
                        <StatusBadge tone={freshnessTone(source.freshness)}>
                          {FRESHNESS_LABEL[source.freshness]}
                        </StatusBadge>
                        {source.latestSync && source.latestSync.result !== 'SUCCEEDED' && (
                          <StatusBadge tone={syncTone(source.latestSync.result)}>
                            {SYNC_LABEL[source.latestSync.result]}
                          </StatusBadge>
                        )}
                      </>
                    ) : (
                      <span className="settings-source-disabled">已停用</span>
                    )}
                  </div>
                  <button
                    type="button"
                    className="settings-row-disclosure"
                    aria-expanded={expanded}
                    aria-controls={detailsId}
                    aria-label={`${expanded ? '收起' : '查看'} ${source.displayName} 的详情`}
                    onClick={() => setExpanded(expanded ? null : source.id)}
                  >
                    <span>{expanded ? '收起' : '详情'}</span>
                    <ChevronDown
                      size={14}
                      strokeWidth={1.8}
                      aria-hidden="true"
                      className={expanded ? 'is-open' : ''}
                    />
                  </button>
                </div>

                {actionError && (
                  <p className="form-message is-error settings-source-action-error" role="alert">
                    {actionError}
                  </p>
                )}

                {expanded && (
                  <div id={detailsId} className="settings-source-details">
                    <div className="source-facts">
                      <section className="source-fact" aria-label={`${source.displayName} 健康`}>
                        <span className="metric-label">健康 · HEALTH</span>
                        <div className="source-fact-value">
                          <StatusBadge tone={healthTone(source.health.status)}>
                            {source.health.status}
                          </StatusBadge>
                          <span className="source-status-label">{HEALTH_LABEL[source.health.status]}</span>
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
                          ) : '尚未检查'}
                        </p>
                      </section>

                      <section className="source-fact" aria-label={`${source.displayName} 数据鲜度`}>
                        <span className="metric-label">数据鲜度 · FRESHNESS</span>
                        <div className="source-fact-value">
                          <StatusBadge tone={freshnessTone(source.freshness)}>
                            {source.freshness}
                          </StatusBadge>
                          <span className="source-status-label">{FRESHNESS_LABEL[source.freshness]}</span>
                        </div>
                        <p className="source-time">
                          {source.lastSuccessAt !== null ? (
                            <>
                              最后成功确认{' '}
                              <time dateTime={isoDateTime(source.lastSuccessAt)}>
                                {localTimestamp(source.lastSuccessAt)}
                              </time>
                            </>
                          ) : '尚无成功确认'}
                        </p>
                        <p className="source-time">
                          内部刷新周期：{formatTtl(source.refreshIntervalMs)}（只读）
                        </p>
                        <p className="source-time">
                          内部 TTL：{formatTtl(source.ttlMs)}（只读）
                        </p>
                      </section>

                      <section className="source-fact" aria-label={`${source.displayName} 最近同步`}>
                        <span className="metric-label">最近同步 · SYNC RESULT</span>
                        {source.latestSync ? (
                          <>
                            <div className="source-fact-value">
                              <StatusBadge tone={syncTone(source.latestSync.result)}>
                                {source.latestSync.result}
                              </StatusBadge>
                              <span className="source-status-label">
                                {SYNC_LABEL[source.latestSync.result]}
                              </span>
                            </div>
                            {source.latestSync.error && (
                              <p className="source-reason">
                                {source.latestSync.error.message}
                                <span className="source-reason-code">
                                  {source.latestSync.error.code}
                                </span>
                              </p>
                            )}
                            <p className="source-time">
                              开始{' '}
                              <time dateTime={isoDateTime(source.latestSync.startedAt)}>
                                {localTimestamp(source.latestSync.startedAt)}
                              </time>
                              {' '}· 结束{' '}
                              <time dateTime={isoDateTime(source.latestSync.finishedAt)}>
                                {localTimestamp(source.latestSync.finishedAt)}
                              </time>
                            </p>
                          </>
                        ) : (
                          <p className="source-time">尚无同步记录。</p>
                        )}
                      </section>
                    </div>

                    <section className="source-block" aria-label={`${source.displayName} 覆盖范围与鲜度`}>
                      <h4>覆盖范围与鲜度</h4>
                      {source.scopes.length === 0 ? (
                        <p className="source-empty">尚无当前覆盖范围。</p>
                      ) : (
                        <ul className="source-scope-list">
                          {source.scopes.map((scope) => (
                            <li key={scope.scopeKey} data-freshness={scope.freshness}>
                              <div className="source-scope-main">
                                <span className="source-scope-name">{scope.scopeLabel}</span>
                                {scope.reason && (
                                  <span className="source-reason">{scope.reason.message}</span>
                                )}
                              </div>
                              <div className="source-scope-meta">
                                <StatusBadge tone={freshnessTone(scope.freshness)}>
                                  {scope.freshness}
                                </StatusBadge>
                                <span>
                                  {scope.lastConfirmedAt !== null ? (
                                    <>
                                      最后确认{' '}
                                      <time dateTime={isoDateTime(scope.lastConfirmedAt)}>
                                        {localTimestamp(scope.lastConfirmedAt)}
                                      </time>
                                    </>
                                  ) : '尚未成功确认'}
                                </span>
                                {scope.refreshedInLatest && (
                                  <span className="source-refreshed">本次已刷新</span>
                                )}
                              </div>
                            </li>
                          ))}
                        </ul>
                      )}
                    </section>

                    <section
                      className="source-block"
                      aria-label={`${source.displayName} 最近一次同步的覆盖`}
                    >
                      <h4>最近一次同步的覆盖</h4>
                      {!source.latestSync ? (
                        <p className="source-empty">尚无覆盖明细。</p>
                      ) : source.latestSync.coverage.length === 0 ? (
                        <p className="source-empty">本次同步没有覆盖任何范围。</p>
                      ) : (
                        <ul className="source-coverage-list">
                          {source.latestSync.coverage.map((coverage, index) => (
                            <li
                              key={`${coverage.scopeKey}-${index}`}
                              data-refreshed={coverage.refreshed}
                            >
                              <div className="source-coverage-head">
                                <span
                                  className={`source-coverage-state${coverage.refreshed ? ' is-refreshed' : ' is-gap'}`}
                                >
                                  {coverage.refreshed ? '已刷新' : '未覆盖'}
                                </span>
                                <span className="source-coverage-label">{coverage.scopeLabel}</span>
                              </div>
                              {coverage.reason && (
                                <p className="source-reason">
                                  {coverage.reason.message}
                                  <span className="source-reason-code">
                                    {coverage.reason.code}
                                  </span>
                                </p>
                              )}
                            </li>
                          ))}
                        </ul>
                      )}
                    </section>

                    <details className="source-history">
                      <summary>同步历史（{source.history.length}）</summary>
                      {source.history.length === 0 ? (
                        <p className="source-empty">还没有同步历史。</p>
                      ) : (
                        <ol className="source-history-list">
                          {source.history.map((record) => (
                            <li key={record.id}>
                              <span className="source-history-time">
                                <time dateTime={isoDateTime(record.startedAt)}>
                                  {localTimestamp(record.startedAt)}
                                </time>
                              </span>
                              <span className="source-history-result">
                                {record.result} · {SYNC_LABEL[record.result]}
                              </span>
                              {record.error && (
                                <span className="source-reason">{record.error.message}</span>
                              )}
                            </li>
                          ))}
                        </ol>
                      )}
                    </details>

                    <div className="source-actions">
                      <Button
                        variant="quiet"
                        disabled={busyId !== null || !source.enabled}
                        aria-label={`手动刷新 ${source.displayName}`}
                        onClick={() => {
                          void updateSource(source.id, () => api.refreshSource(source.id));
                        }}
                      >
                        {busy ? '正在刷新…' : '手动刷新'}
                      </Button>
                      {!source.enabled && (
                        <span className="source-action-note">来源已停用；启用后才能刷新。</span>
                      )}
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      <p className="settings-github-note">GitHub 数据源的状态与启停由上方 GitHub 模块统一管理。</p>
    </section>
  );
}
