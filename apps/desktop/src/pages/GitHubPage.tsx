import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';

import {
  errorMessage,
  tauriApi,
  type DesktopApi,
  type GitHubRepo,
  type Source,
} from '../api';
import { Button, PageHeader, StatePanel, StatusBadge } from '../ui';
import {
  findGithubSource,
  formatSourceTtl,
  GITHUB_FRESHNESS_LABEL,
  GITHUB_HEALTH_LABEL,
  GITHUB_SYNC_LABEL,
  githubFreshnessTone,
  githubHealthTone,
  githubSyncTone,
} from './githubFormat';
import { isoDateTime, localTimestamp } from './projectFormat';

interface GitHubPageProps {
  api?: DesktopApi;
}

/** Health, latest sync coverage and freshness are shown as separate facts, never merged. */
function GitHubSourceSummary({
  source,
  sourceError,
  onRetry,
  reloading,
}: {
  source: Source | null;
  sourceError: string | null;
  onRetry: () => void;
  reloading: boolean;
}) {
  const gaps = source?.latestSync
    ? source.latestSync.coverage.filter((coverage) => !coverage.refreshed)
    : [];
  const recentHistory = source ? source.history.slice(0, 5) : [];

  return (
    <section
      className="github-source-panel"
      aria-labelledby="github-source-title"
      data-health={source?.health.status}
      data-freshness={source?.freshness}
    >
      <p className="eyebrow">GITHUB SOURCE DIAGNOSTICS</p>
      <h2 id="github-source-title">GitHub 来源状态</h2>
      <p className="panel-copy">
        健康、最近同步结果、未覆盖范围与数据鲜度分别记录，互不覆盖；同步失败不会伪造健康或鲜度。
      </p>

      {sourceError && (
        <div className="github-source-error">
          <p className="form-message is-error" role="alert">
            无法读取 GitHub 来源状态：{sourceError}
            {source ? '（下方为上一次成功读取的诊断，可能不是最新。）' : ''}
          </p>
          <Button variant="quiet" onClick={onRetry} disabled={reloading}>
            {reloading ? '正在重试…' : '重试读取来源'}
          </Button>
        </div>
      )}

      {!source && !sourceError && !reloading && (
        <p className="github-source-missing" role="status">
          GitHub 来源尚未初始化或尚未连接。请先到 Settings → “GitHub 连接 / 同步仓库范围”完成连接并选择仓库；本页不会显示虚构的健康状态或数据鲜度。
        </p>
      )}

      {!source && !sourceError && reloading && (
        <p className="source-time" role="status">正在读取 GitHub 来源状态…</p>
      )}

      {source && (
        <>
          {!source.enabled && (
            <p className="github-source-paused" role="status">
              GitHub 来源已停用；请在 Settings 的 GitHub 连接区域重新启用后再同步。下方是停用前仍保留的真实诊断。
            </p>
          )}

          <div className="github-source-facts">
            <div className="github-source-fact">
              <span className="metric-label">健康 · HEALTH</span>
              <div className="source-fact-value">
                <StatusBadge tone={githubHealthTone(source.health.status)}>
                  {source.health.status}
                </StatusBadge>
                <span className="source-status-label">
                  {GITHUB_HEALTH_LABEL[source.health.status]}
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

            <div className="github-source-fact">
              <span className="metric-label">最近同步 · SYNC RESULT</span>
              {source.latestSync ? (
                <>
                  <div className="source-fact-value">
                    <StatusBadge tone={githubSyncTone(source.latestSync.result)}>
                      {source.latestSync.result}
                    </StatusBadge>
                    <span className="source-status-label">
                      {GITHUB_SYNC_LABEL[source.latestSync.result]}
                    </span>
                  </div>
                  {source.latestSync.error && (
                    <p className="source-reason">
                      {source.latestSync.error.message}
                      <span className="source-reason-code">{source.latestSync.error.code}</span>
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

            <div className="github-source-fact">
              <span className="metric-label">数据鲜度 · FRESHNESS</span>
              <div className="source-fact-value">
                <StatusBadge tone={githubFreshnessTone(source.freshness)}>
                  {source.freshness}
                </StatusBadge>
                <span className="source-status-label">
                  {GITHUB_FRESHNESS_LABEL[source.freshness]}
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
          </div>

          <section className="source-block" aria-label="最近一次同步未覆盖的范围">
            <h4>最近一次同步未覆盖的范围</h4>
            {!source.latestSync ? (
              <p className="source-empty">尚无同步记录，暂无覆盖明细。</p>
            ) : gaps.length === 0 ? (
              <p className="source-empty">最近一次同步没有未覆盖的范围。</p>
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

          <details className="source-history">
            <summary>同步历史（{source.history.length}）</summary>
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
                      {record.result} · {GITHUB_SYNC_LABEL[record.result]}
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
            {source.history.length > recentHistory.length && (
              <p className="source-time">仅显示最近 {recentHistory.length} 条。</p>
            )}
          </details>
        </>
      )}
    </section>
  );
}

function GitHubRepoCard({ repo }: { repo: GitHubRepo }) {
  const titleId = `github-repo-name-${repo.repositoryId}`;
  return (
    <li className="github-repo-item">
      <article
        className="github-repo-card"
        data-repository-id={repo.repositoryId}
        aria-labelledby={titleId}
      >
        <header className="github-repo-card-head">
          <div>
            <p className="eyebrow">GITHUB REPOSITORY · ID {repo.repositoryId}</p>
            <h3 id={titleId}>{repo.fullName}</h3>
            <p className="github-repo-description">{repo.description ?? '（无描述）'}</p>
          </div>
          <div className="github-repo-badges">
            <StatusBadge tone={repo.private ? 'neutral' : 'info'}>
              {repo.private ? '私有' : '公开'}
            </StatusBadge>
            <StatusBadge tone="neutral">{repo.visibility}</StatusBadge>
            {repo.archived && <StatusBadge tone="attention">已归档</StatusBadge>}
            {repo.fork && <StatusBadge tone="neutral">Fork</StatusBadge>}
          </div>
        </header>

        <dl className="github-repo-facts">
          <div>
            <dt>数据鲜度 · FRESHNESS</dt>
            <dd>
              <StatusBadge tone={githubFreshnessTone(repo.freshness)}>
                {repo.freshness}
              </StatusBadge>
              <span className="source-status-label">{GITHUB_FRESHNESS_LABEL[repo.freshness]}</span>
            </dd>
          </div>
          <div>
            <dt>最近成功确认</dt>
            <dd>
              <time dateTime={isoDateTime(repo.lastConfirmedAt)}>
                {localTimestamp(repo.lastConfirmedAt)}
              </time>
            </dd>
          </div>
          <div>
            <dt>最近单仓库同步 · SYNC RESULT</dt>
            <dd>
              {repo.lastSyncResult ? (
                <>
                  <StatusBadge tone={githubSyncTone(repo.lastSyncResult)}>
                    {repo.lastSyncResult}
                  </StatusBadge>
                  <span className="source-status-label">
                    {GITHUB_SYNC_LABEL[repo.lastSyncResult]}
                  </span>
                </>
              ) : (
                '尚无单仓库同步结果'
              )}
            </dd>
          </div>
        </dl>

        {repo.lastSyncError && (
          <p className="source-reason">
            {repo.lastSyncError.message}
            <span className="source-reason-code">{repo.lastSyncError.code}</span>
          </p>
        )}

        <footer className="github-repo-card-footer">
          <Link className="quiet-link" to={`/github/${repo.repositoryId}`}>
            查看详情
          </Link>
        </footer>
      </article>
    </li>
  );
}

export function GitHubPage({ api = tauriApi }: GitHubPageProps) {
  const [repos, setRepos] = useState<GitHubRepo[] | null>(null);
  const [source, setSource] = useState<Source | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    setLoadError(null);
    setSourceError(null);
    const [reposResult, sourcesResult] = await Promise.allSettled([
      api.listGithubRepos(),
      api.listSources(),
    ]);
    if (reposResult.status === 'fulfilled') {
      setRepos(reposResult.value);
    } else {
      setLoadError(errorMessage(reposResult.reason));
    }
    if (sourcesResult.status === 'fulfilled') {
      setSource(findGithubSource(sourcesResult.value));
    } else {
      setSourceError(errorMessage(sourcesResult.reason));
    }
    setLoading(false);
  }

  useEffect(() => {
    void load();
    // The API object is the IPC boundary for this mount; explicit retries call load again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);

  async function sync() {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    setNotice(null);
    try {
      const outcome = await api.syncGithubRepos();
      setRepos(outcome.repos);
      setSource(outcome.source);
      setLoadError(null);
      setSourceError(null);
      setNotice(
        outcome.failed > 0
          ? `已同步 ${outcome.refreshed} 个仓库，${outcome.failed} 个失败。`
          : `已同步 ${outcome.refreshed} 个仓库。`,
      );
    } catch (error) {
      setActionError(errorMessage(error));
      // One bounded reload after a failed sync (for example 401 or no active targets);
      // never an automatic retry loop. Existing data stays visible while reloading.
      await load();
    } finally {
      setBusy(false);
    }
  }

  const initialLoading = loading && repos === null && loadError === null;

  return (
    <div className="page-frame github-page" aria-busy={loading || busy}>
      <PageHeader
        eyebrow="CONNECTIONS / GITHUB"
        title="GitHub"
        description="只读查看已同步的 GitHub 仓库快照、稳定身份与同步诊断。DevDesk 不会在 GitHub 上创建、修改、评审或触发任何操作。"
        actions={(
          <Button onClick={() => { void sync(); }} disabled={busy}>
            {busy ? '正在同步…' : '同步所选仓库'}
          </Button>
        )}
      />

      {notice && (
        <p className="form-message is-saved github-notice" role="status">{notice}</p>
      )}
      {actionError && (
        <p className="form-message is-error github-notice" role="alert">{actionError}</p>
      )}

      {initialLoading && (
        <StatePanel
          kind="loading"
          title="正在读取 GitHub 仓库…"
          description="通过 Tauri IPC 读取本地已同步的仓库快照与 GitHub 来源诊断；加载时不会访问 GitHub。"
        />
      )}

      {loadError && (
        <StatePanel
          kind="error"
          title="无法读取 GitHub 仓库"
          description={loadError}
          action={(
            <Button onClick={() => { void load(); }} disabled={loading}>
              {loading ? '正在重试…' : '重试'}
            </Button>
          )}
        />
      )}

      {!initialLoading && (
        <GitHubSourceSummary
          source={source}
          sourceError={sourceError}
          onRetry={() => { void load(); }}
          reloading={loading}
        />
      )}

      {repos !== null && repos.length === 0 && (
        <StatePanel
          kind="empty"
          title="还没有同步的 GitHub 仓库"
          description="DevDesk 只同步你在 Settings 的“GitHub 连接 / 同步仓库范围”中明确选择且当前可用的仓库。请先连接 GitHub 并选择仓库，然后回到这里点击“同步所选仓库”。"
          action={(
            <Link className="ui-link-button" to="/settings">
              前往 Settings 选择同步仓库范围
            </Link>
          )}
        />
      )}

      {repos !== null && repos.length > 0 && (
        <section className="github-repos-section" aria-labelledby="github-repos-title">
          <div className="github-section-heading">
            <div>
              <p className="eyebrow">SYNCED REPOSITORIES</p>
              <h2 id="github-repos-title">已同步的 GitHub 仓库</h2>
            </div>
            <span className="project-count">{repos.length} 个（本地快照）</span>
          </div>
          <ul className="github-repo-list">
            {repos.map((repo) => (
              <GitHubRepoCard key={repo.repositoryId} repo={repo} />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

export default GitHubPage;
