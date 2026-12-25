import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ExternalLink, Settings2 } from 'lucide-react';

import { tauriApi, type DesktopApi, type GitHubRepo, type Source } from '../api';
import { ExternalLinkAnchor } from '../ExternalLinkAnchor';
import { Button, PageHeader, SearchField, SelectField, StatePanel, StatusBadge } from '../ui';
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
import { useGithubRepos } from './useGithubRepos';
import { GITHUB_APP_INSTALL_URL, GITHUB_CHOOSE_REPOS_LABEL } from './projectGithubGuideModel';

interface GitHubPageProps {
  api?: DesktopApi;
}

type RepoStatusFilter = 'all' | 'fresh' | 'stale' | 'unverified' | 'sync-failed';

const REPO_STATUS_OPTIONS: { value: RepoStatusFilter; label: string }[] = [
  { value: 'all', label: '状态：全部' },
  { value: 'fresh', label: '数据正常' },
  { value: 'stale', label: '数据已过期' },
  { value: 'unverified', label: '尚未同步' },
  { value: 'sync-failed', label: '最近同步失败' },
];

/**
 * The honest data state of one repository card. Freshness, the latest per-repo
 * sync result and the connection state are separate facts (ADR-0009): a failed
 * sync never turns existing data stale, and "not synced" is not a zero.
 */
type RepoDataState = 'fresh' | 'stale' | 'unverified' | 'sync-failed';

function repoDataState(repo: GitHubRepo): RepoDataState {
  if (repo.lastSyncResult === 'FAILED') return 'sync-failed';
  if (repo.freshness === 'FRESH') return 'fresh';
  if (repo.freshness === 'STALE') return 'stale';
  return 'unverified';
}

function CountChip({
  label,
  count,
  href,
  ariaLabel,
}: {
  label: string;
  count: number | null;
  href: string;
  ariaLabel: string;
}) {
  // null = PR/Issue data never synced (or currently unavailable): shown as an
  // explicit unknown, never as a fake 0. A real confirmed 0 shows as "0 条".
  const known = count !== null;
  return (
    <Link className={known ? 'github-count-chip' : 'github-count-chip is-unknown'} to={href} aria-label={ariaLabel}>
      <span className="github-count-label">{label}</span>
      <span className="github-count-value">{known ? `${count} 条` : '未同步'}</span>
    </Link>
  );
}

/** Health, latest sync coverage and freshness live here as separate facts, never merged. */
export function GitHubDiagnosticsPanel({
  source,
  sourceError,
  onRetry,
  reloading,
  busy,
}: {
  source: Source | null;
  sourceError: string | null;
  onRetry: () => void;
  reloading: boolean;
  busy: boolean;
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
          <Button variant="quiet" onClick={onRetry} disabled={reloading || busy}>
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
            <p className="github-scope-paused" role="status">
              GitHub 来源已停用；请在 Settings 的 GitHub 连接区域重新启用后再同步。下方是停用前仍保留的真实诊断。
            </p>
          )}

          <div className="github-source-facts">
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

            <div className="github-source-fact">
              <span className="metric-label">最近同步 · SYNC RESULT</span>
              {source.latestSync ? (
                <>
                  <div className="source-fact-value">
                    <StatusBadge tone={sourceSyncTone(source.latestSync.result)}>
                      {source.latestSync.result}
                    </StatusBadge>
                    <span className="source-status-label">
                      {SOURCE_SYNC_LABEL[source.latestSync.result]}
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
          </div>

          <section className="source-block" aria-label="最近一次同步未覆盖的范围">
            <h3>最近一次同步未覆盖的范围</h3>
            {!source.latestSync ? (
              <p className="source-empty">尚无同步记录，暂无覆盖明细。</p>
            ) : source.latestSync.coverage.length === 0 ? (
              <p className="source-empty">最近一次同步记录没有覆盖明细（未记录范围）。</p>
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
  const state = repoDataState(repo);

  return (
    <li className="github-repo-item">
      <article
        className={`github-repo-card${state === 'unverified' ? ' is-unverified' : ''}`}
        data-repository-id={repo.repositoryId}
        data-state={state}
        aria-labelledby={titleId}
      >
        <header className="github-repo-card-head">
          <div>
            <div className="github-repo-title-row">
              <h3 id={titleId} className="github-repo-name">{repo.fullName}</h3>
              <span className="github-visibility-tag">
                {repo.private ? '私有' : '公开'}
              </span>
              <ExternalLinkAnchor
                className="github-external-link"
                href={repo.htmlUrl}
                rel="noreferrer noopener"
                aria-label={`在 GitHub 打开 ${repo.fullName}`}
              >
                <ExternalLink size={15} strokeWidth={1.8} aria-hidden="true" />
              </ExternalLinkAnchor>
            </div>
            <p className="github-repo-description">{repo.description ?? '（无描述）'}</p>
          </div>
          {repo.archived && <StatusBadge tone="attention">已归档</StatusBadge>}
        </header>

        <div className="github-repo-counts">
          <CountChip
            label="PR"
            count={repo.openPullRequestCount}
            href="/github/pull-requests"
            ariaLabel={`查看 ${repo.fullName} 的 Pull Requests（${
              repo.openPullRequestCount === null ? '尚未同步' : `${repo.openPullRequestCount} 条开放`
            }）`}
          />
          <CountChip
            label="Issues"
            count={repo.openIssueCount}
            href="/github/issues"
            ariaLabel={`查看 ${repo.fullName} 的 Issues（${
              repo.openIssueCount === null ? '尚未同步' : `${repo.openIssueCount} 条开放`
            }）`}
          />
        </div>

        <p className="github-repo-data-state">
          <StatusBadge tone={sourceFreshnessTone(repo.freshness)}>
            {repo.freshness === 'FRESH' ? '数据正常' : repo.freshness === 'STALE' ? '数据已过期' : '尚未同步'}
          </StatusBadge>
          {state === 'sync-failed' && <StatusBadge tone="attention">最近同步失败</StatusBadge>}
          {repo.lastActivityAt !== null && (
            <>
              <span className="github-state-sep">·</span>
              <span>
                最近活动{' '}
                <time dateTime={isoDateTime(repo.lastActivityAt)}>
                  {localTimestamp(repo.lastActivityAt)}
                </time>
              </span>
            </>
          )}
          <span className="github-state-sep">·</span>
          <span>
            {state === 'unverified'
              ? '尚未同步'
              : (
                <>
                  快照时间{' '}
                  <time dateTime={isoDateTime(repo.lastConfirmedAt)}>
                    {localTimestamp(repo.lastConfirmedAt)}
                  </time>
                </>
              )}
          </span>
          {state === 'sync-failed' && repo.lastSyncError && (
            <span className="source-reason github-repo-sync-error">
              上次同步失败：{repo.lastSyncError.message}
            </span>
          )}
        </p>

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
  const {
    repos,
    source,
    connection,
    connectionError,
    selectedRepos,
    loading,
    loadError,
    sourceError,
    busy,
    actionError,
    notice,
    reload,
    sync,
  } = useGithubRepos(api);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<RepoStatusFilter>('all');

  const initialLoading = loading && repos === null && loadError === null;
  const connected = connection?.state === 'CONNECTED';

  const filteredRepos = useMemo(() => {
    if (repos === null) return null;
    const query = search.trim().toLowerCase();
    return repos.filter((repo) => {
      if (query && !`${repo.fullName} ${repo.description ?? ''}`.toLowerCase().includes(query)) {
        return false;
      }
      if (statusFilter !== 'all' && repoDataState(repo) !== statusFilter) return false;
      return true;
    });
  }, [repos, search, statusFilter]);

  return (
    <div className="page-frame github-page" aria-busy={loading || busy}>
      <PageHeader
        eyebrow="CONNECTIONS / GITHUB"
        title="GitHub"
        description="查看和了解已关联的 GitHub 仓库及其动态信息。"
        actions={(
          <>
            <Button variant="quiet" onClick={() => { void sync(); }} disabled={busy || loading}>
              {busy ? '正在同步…' : '同步仓库'}
            </Button>
            <Link className="ui-link-button" to="/settings">
              <Settings2 size={15} strokeWidth={1.8} aria-hidden="true" />
              连接设置
            </Link>
          </>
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
          description="通过 Tauri IPC 读取本地已同步的仓库快照与连接状态；加载时不会访问 GitHub。"
        />
      )}

      {loadError && (
        <StatePanel
          kind="error"
          title="无法读取 GitHub 仓库"
          description={loadError}
          action={(
            <Button onClick={() => { void reload(); }} disabled={loading || busy}>
              {loading ? '正在重试…' : '重试'}
            </Button>
          )}
        />
      )}

      {!initialLoading && (
        <div className="github-connection-strip" data-state={connection?.state ?? 'UNKNOWN'}>
          {connectionError && (
            <span className="github-connection-text" role="alert">
              无法读取连接状态：{connectionError}
            </span>
          )}
          {!connectionError && (
            <>
              <StatusBadge
                tone={connected ? 'success' : connection?.state === 'REAUTH_REQUIRED' ? 'attention' : 'neutral'}
              >
                {connected ? '已连接' : connection?.state === 'REAUTH_REQUIRED' ? '需要重新授权' : '未连接'}
              </StatusBadge>
              {source !== null && source.latestSync !== null && (
                <span className="github-connection-text">
                  最近同步{' '}
                  <time dateTime={isoDateTime(source.latestSync.startedAt)}>
                    {localTimestamp(source.latestSync.startedAt)}
                  </time>
                </span>
              )}
              {source !== null && source.latestSync === null && (
                <span className="github-connection-text">尚未同步</span>
              )}
            </>
          )}
          <span className="github-connection-spacer" />
          <button
            type="button"
            className="github-diagnostics-toggle"
            aria-label="跳转到连接与同步诊断"
            onClick={() => {
              document
                .getElementById('github-diagnostics')
                ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }}
          >
            连接与同步诊断
          </button>
        </div>
      )}

      {!initialLoading && !loadError && (
        <section className="github-repos-section" aria-labelledby="github-repos-title">
          <div className="github-section-heading">
            <div>
              <h2 id="github-repos-title">我的仓库</h2>
            </div>
            <div className="github-global-links">
              <Link className="quiet-link" to="/github/pull-requests">全部 Pull Requests</Link>
              <Link className="quiet-link" to="/github/issues">全部 Issues</Link>
            </div>
            {filteredRepos !== null && (
              <span className="project-count">
                {filteredRepos.length === repos?.length
                  ? `${repos.length} 个`
                  : `${filteredRepos.length} / ${repos?.length ?? 0} 个`}
              </span>
            )}
          </div>

          {repos !== null && repos.length > 0 && (
            <div className="github-repo-toolbar">
              <SearchField
                label="搜索仓库"
                className="github-repo-search"
                placeholder="搜索 owner / repo 或描述"
                value={search}
                onChange={(event) => { setSearch(event.target.value); }}
              />
              <SelectField
                label="筛选仓库"
                className="github-repo-filter"
                value={statusFilter}
                onChange={(event) => { setStatusFilter(event.target.value as RepoStatusFilter); }}
              >
                {REPO_STATUS_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </SelectField>
            </div>
          )}

          {repos !== null && repos.length > 0 && filteredRepos !== null && filteredRepos.length === 0 && (
            <StatePanel
              kind="empty"
              title="没有匹配的仓库"
              description="当前搜索或筛选条件下没有仓库。调整条件后重试。"
            />
          )}

          {repos !== null && repos.length === 0 && (
            <StatePanel
              kind="empty"
              title={
                connected
                  ? selectedRepos !== null && selectedRepos.length === 0
                    ? '还没有加入同步范围的仓库'
                    : '已选择仓库，尚未同步'
                  : '还没有可展示的仓库'
              }
              description={
                connected
                  ? selectedRepos !== null && selectedRepos.length === 0
                    ? 'DevDesk 只读取你在连接设置中明确选择的仓库；未选择的仓库不会被读取。'
                    : '仓库已加入同步范围，但还没有同步过数据。点击右上角「同步仓库」开始第一次同步。'
                  : '连接 GitHub 并选择仓库后，这里会显示它们的 Pull Requests、Issues 与动态信息。'
              }
              action={(
                connected && selectedRepos !== null && selectedRepos.length > 0
                  ? <Button onClick={() => { void sync(); }} disabled={busy || loading}>同步仓库</Button>
                  : <Link className="ui-link-button" to="/settings">前往连接设置</Link>
              )}
            />
          )}

          {filteredRepos !== null && filteredRepos.length > 0 && (
            <ul className="github-repo-list">
              {filteredRepos.map((repo) => (
                <GitHubRepoCard key={repo.repositoryId} repo={repo} />
              ))}
            </ul>
          )}
        </section>
      )}

      {!initialLoading && !loadError && (
        <details className="github-diagnostics" id="github-diagnostics">
          <summary>连接与同步诊断</summary>
          <div className="github-diagnostics-body">
            <GitHubDiagnosticsPanel
              source={source}
              sourceError={sourceError}
              onRetry={() => { void reload(); }}
              reloading={loading}
              busy={busy}
            />
            <section className="github-scope-block github-diagnostics-scope" aria-labelledby="github-diagnostics-scope-title">
              <h3 id="github-diagnostics-scope-title">授权范围</h3>
              <p className="panel-copy">
                GitHub App 的安装与仓库访问范围只在 GitHub 上管理；DevDesk 只读取你明确加入读取列表的仓库，
                不会修改 GitHub 上的安装范围。连接、重新授权与选择仓库都在连接设置中完成。
              </p>
              <p className="github-diagnostics-actions">
                <ExternalLinkAnchor
                  className="github-app-install-link"
                  href={GITHUB_APP_INSTALL_URL}
                  rel="noreferrer noopener"
                >
                  {GITHUB_CHOOSE_REPOS_LABEL}
                  <ExternalLink size={13} strokeWidth={1.9} aria-hidden="true" />
                </ExternalLinkAnchor>
                <Link className="quiet-link" to="/settings">打开连接设置</Link>
              </p>
            </section>
          </div>
        </details>
      )}
    </div>
  );
}

export default GitHubPage;
