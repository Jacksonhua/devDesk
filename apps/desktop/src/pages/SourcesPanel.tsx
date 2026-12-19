import { useEffect, useState } from 'react';

import {
  errorMessage,
  tauriApi,
  type DataFreshness,
  type DesktopApi,
  type Source,
  type SourceHealthStatus,
  type SyncResult,
} from '../api';
import { Button, StatePanel, StatusBadge, type BadgeTone } from '../ui';
import { isoDateTime, localTimestamp } from './projectFormat';

interface SourcesPanelProps {
  api?: DesktopApi;
}

const HEALTH_LABEL: Record<SourceHealthStatus, string> = {
  AVAILABLE: '可用',
  UNAVAILABLE: '不可用',
  PERMISSION_DENIED: '权限被拒绝',
  UNSUPPORTED: '不支持',
  ERROR: '错误',
  UNKNOWN: '未知',
};

const FRESHNESS_LABEL: Record<DataFreshness, string> = {
  UNVERIFIED: '尚未确认',
  FRESH: '新鲜',
  STALE: '已过期',
};

const SYNC_LABEL: Record<SyncResult, string> = {
  SUCCEEDED: '完整成功',
  PARTIAL: '部分完成',
  FAILED: '失败',
  CANCELLED: '已取消',
};

const SOURCE_TYPE_LABEL: Record<Source['sourceType'], string> = {
  PROJECT_SCANNER: 'Project Scanner',
  GIT: 'Git',
  AGENT: 'Agent',
  GITHUB: 'GitHub',
};

function healthTone(status: SourceHealthStatus): BadgeTone {
  if (status === 'AVAILABLE') return 'success';
  if (status === 'UNKNOWN' || status === 'UNSUPPORTED') return 'neutral';
  return 'attention';
}

function freshnessTone(freshness: DataFreshness): BadgeTone {
  if (freshness === 'FRESH') return 'success';
  if (freshness === 'STALE') return 'attention';
  return 'neutral';
}

function syncTone(result: SyncResult): BadgeTone {
  if (result === 'SUCCEEDED') return 'success';
  if (result === 'PARTIAL' || result === 'FAILED') return 'attention';
  return 'neutral';
}

function formatTtl(ttlMs: number): string {
  const minutes = ttlMs / 60_000;
  if (Number.isInteger(minutes)) return `${minutes} 分钟`;
  return `${Math.round(ttlMs / 1000)} 秒`;
}

export function SourcesPanel({ api = tauriApi }: SourcesPanelProps) {
  const [sources, setSources] = useState<Source[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionErrors, setActionErrors] = useState<Record<string, string>>({});

  async function loadSources() {
    setLoading(true);
    setLoadError(null);
    try {
      setSources(await api.listSources());
    } catch (error) {
      setLoadError(errorMessage(error));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadSources();
    // The API object is the IPC boundary for this mount; an explicit refresh is available.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);

  async function updateSource(sourceId: string, action: () => Promise<Source>) {
    setBusyId(sourceId);
    setActionErrors((current) => {
      const next = { ...current };
      delete next[sourceId];
      return next;
    });
    try {
      const updated = await action();
      setSources((current) =>
        current
          ? current.map((source) => (source.id === updated.id ? updated : source))
          : [updated],
      );
    } catch (error) {
      setActionErrors((current) => ({ ...current, [sourceId]: errorMessage(error) }));
    } finally {
      setBusyId(null);
    }
  }

  const initialLoading = loading && sources === null;
  const hasVisibleSources = sources !== null && sources.length > 0;

  return (
    <section
      className="sources-section"
      aria-labelledby="sources-title"
      aria-busy={loading || busyId !== null}
    >
      <div className="sources-heading">
        <div>
          <p className="eyebrow">SOURCE DIAGNOSTICS</p>
          <h2 id="sources-title">来源状态</h2>
          <p className="panel-copy">
            健康、最近同步的结果与覆盖、数据鲜度分别记录，互不覆盖。内部刷新周期与 TTL 是只读默认值。
          </p>
        </div>
        <Button variant="quiet" onClick={() => { void loadSources(); }} disabled={loading}>
          {loading ? '正在读取来源…' : '重新读取来源'}
        </Button>
      </div>

      {loadError && (
        <StatePanel
          kind="error"
          title="无法读取来源状态"
          description={loadError}
          action={<Button onClick={() => { void loadSources(); }}>重试</Button>}
        />
      )}

      {initialLoading && (
        <StatePanel
          kind="loading"
          title="正在读取来源状态…"
          description="通过 Tauri IPC 读取唯一 Source 实例、同步历史与覆盖范围。"
        />
      )}

      {!initialLoading && !loadError && sources !== null && sources.length === 0 && (
        <StatePanel
          kind="empty"
          title="还没有来源"
          description="Project Scanner 与 Git 会在这里显示真实的健康、鲜度与同步历史。"
        />
      )}

      {hasVisibleSources && (
        <div className="source-grid">
          {sources.map((source) => {
            const busy = busyId === source.id;
            const actionError = actionErrors[source.id];
            return (
              <article
                key={source.id}
                className="source-card"
                data-source-id={source.id}
                data-health={source.health.status}
                data-freshness={source.freshness}
                aria-labelledby={`source-name-${source.id}`}
                aria-busy={busy}
              >
                <header className="source-card-head">
                  <div>
                    <p className="eyebrow">{SOURCE_TYPE_LABEL[source.sourceType]} · SOURCE</p>
                    <h3 id={`source-name-${source.id}`}>{source.displayName}</h3>
                  </div>
                  <label className="source-toggle">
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
                </header>

                <div className="source-facts">
                  <div className="source-fact">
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
                      ) : (
                        '尚未检查'
                      )}
                    </p>
                  </div>

                  <div className="source-fact">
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
                      ) : (
                        '尚无成功确认'
                      )}
                    </p>
                    <p className="source-time">
                      内部 TTL：{formatTtl(source.ttlMs)}（只读）
                    </p>
                  </div>

                  <div className="source-fact">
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
                  </div>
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
                              ) : (
                                '尚未成功确认'
                              )}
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

                {actionError && (
                  <p className="form-message is-error" role="alert">
                    {actionError}
                  </p>
                )}

                <div className="source-actions">
                  {source.sourceType === 'GITHUB' ? (
                    <span className="source-action-note">
                      GitHub 的授权与刷新由“GitHub 连接”管理。
                    </span>
                  ) : (
                    <>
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
                    </>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
