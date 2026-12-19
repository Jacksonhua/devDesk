import { Link } from 'react-router-dom';

import {
  tauriApi,
  type DesktopApi,
  type GitHubPullRequest,
  type GitHubPullRequestsView,
  type Source,
} from '../api';
import { Button, PageHeader, StatePanel, StatusBadge } from '../ui';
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
import { GITHUB_PR_STATE_LABEL, githubPrStateTone } from './githubPullRequestFormat';
import { useGithubPullRequests } from './useGithubPullRequests';

interface GitHubPullRequestsPageProps {
  api?: DesktopApi;
}

/**
 * PR diagnostics come from the PR-scoped sync record in the view. GitHub Source health,
 * Source freshness and TTL are separate facts and are never merged into the PR result.
 */
function GitHubPullRequestDiagnostics({
  view,
  source,
  sourceError,
  onRetry,
  reloading,
  busy,
}: {
  view: GitHubPullRequestsView | null;
  source: Source | null;
  sourceError: string | null;
  onRetry: () => void;
  reloading: boolean;
  busy: boolean;
}) {
  const latestSync = view?.latestSync ?? null;
  const gaps = latestSync ? latestSync.coverage.filter((coverage) => !coverage.refreshed) : [];
  const coveredPages = latestSync ? latestSync.coverage.length - gaps.length : 0;

  return (
    <section
      className="github-source-panel github-pr-diagnostics"
      aria-labelledby="github-pr-diagnostics-title"
      data-health={source?.health.status}
      data-freshness={source?.freshness}
    >
      <p className="eyebrow">PULL REQUEST SYNC DIAGNOSTICS</p>
      <h2 id="github-pr-diagnostics-title">Pull Request 同步诊断</h2>
      <p className="panel-copy">
        最近一次 PR 同步结果与覆盖范围来自 Pull Request 同步记录；GitHub 来源健康、来源数据鲜度与 TTL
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

      {(source || view !== null) && (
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

          {view !== null && (
            <div className="github-source-fact" data-field="prLatestSync">
              <span className="metric-label">最近一次 PR 同步 · PR SYNC RESULT</span>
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
                <p className="source-time">尚无 Pull Request 同步记录。</p>
              )}
            </div>
          )}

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
      )}

      {view === null ? (
        <p className="source-time">Pull Request 快照尚未读取，无法展示 PR 同步记录。</p>
      ) : (
        <section className="source-block" aria-label="最近一次 PR 同步未覆盖的分页">
          <h3>最近一次 PR 同步未覆盖的分页</h3>
          {latestSync === null ? (
            <p className="source-empty">尚无 Pull Request 同步记录，暂无覆盖明细。</p>
          ) : latestSync.coverage.length === 0 ? (
            <p className="source-empty">最近一次 PR 同步记录没有覆盖明细（未记录范围）。</p>
          ) : gaps.length === 0 ? (
            <p className="source-empty">最近一次 PR 同步没有未覆盖的分页。</p>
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
      )}
    </section>
  );
}

function GitHubPullRequestCard({
  pr,
  showCoverageGap,
}: {
  pr: GitHubPullRequest;
  showCoverageGap: boolean;
}) {
  const titleId = `github-pr-title-${pr.repositoryId}-${pr.pullRequestId}`;
  return (
    <li className="github-repo-item github-pr-item">
      <article
        className="github-repo-card github-pr-card"
        data-pr-key={`${pr.repositoryId}:${pr.pullRequestId}`}
        data-repository-id={pr.repositoryId}
        data-pull-request-id={pr.pullRequestId}
        data-state={pr.state}
        aria-labelledby={titleId}
      >
        <header className="github-repo-card-head">
          <div>
            <p className="eyebrow github-pr-eyebrow">
              <span>GITHUB PULL REQUEST</span>
              <span className="github-pr-number">#{pr.number}</span>
            </p>
            <h3 id={titleId}>{pr.title}</h3>
            <p className="github-pr-repo">{pr.repositoryFullName}</p>
          </div>
          <div className="github-repo-badges">
            <StatusBadge tone={githubPrStateTone(pr.state)}>{pr.state}</StatusBadge>
            <span className="source-status-label">{GITHUB_PR_STATE_LABEL[pr.state]}</span>
            {pr.draft === true && <StatusBadge tone="neutral">草稿</StatusBadge>}
            <StatusBadge tone={sourceFreshnessTone(pr.freshness)}>
              {pr.freshness}
            </StatusBadge>
            <span className="source-status-label">
              {SOURCE_FRESHNESS_LABEL[pr.freshness]}
            </span>
            {showCoverageGap && (
              <StatusBadge tone="attention">最近一次同步未覆盖</StatusBadge>
            )}
            {pr.missingAt !== null && (
              <StatusBadge tone="attention">当前 GitHub 列表未返回 · 历史保留</StatusBadge>
            )}
          </div>
        </header>

        <dl className="github-repo-facts github-pr-facts">
          <div data-field="authorLogin">
            <dt>作者 · AUTHOR</dt>
            <dd>{pr.authorLogin ?? '未知作者'}</dd>
          </div>
          <div data-field="lastConfirmedAt">
            <dt>最近成功确认</dt>
            <dd>
              <time dateTime={isoDateTime(pr.lastConfirmedAt)}>
                {localTimestamp(pr.lastConfirmedAt)}
              </time>
            </dd>
          </div>
          {pr.sourceUpdatedAt !== null && (
            <div data-field="sourceUpdatedAt">
              <dt>来源更新时间（来源元数据，不是事件时间）</dt>
              <dd>
                <time dateTime={isoDateTime(pr.sourceUpdatedAt)}>
                  {localTimestamp(pr.sourceUpdatedAt)}
                </time>
              </dd>
            </div>
          )}
          {pr.mergedAt !== null && (
            <div data-field="mergedAt">
              <dt>合并时间 · merged_at</dt>
              <dd>
                <time dateTime={isoDateTime(pr.mergedAt)}>
                  {localTimestamp(pr.mergedAt)}
                </time>
              </dd>
            </div>
          )}
        </dl>

        <footer className="github-repo-card-footer github-pr-card-footer">
          <a
            className="quiet-link"
            href={pr.htmlUrl}
            target="_blank"
            rel="noreferrer noopener"
          >
            在 GitHub 查看 Pull Request
          </a>
          <Link
            className="quiet-link"
            to={`/github/pull-requests/${pr.repositoryId}/${pr.pullRequestId}`}
            aria-label={`查看 Pull Request 详情：${pr.title}（#${pr.number}）`}
          >
            查看 Pull Request 详情
          </Link>
        </footer>
      </article>
    </li>
  );
}

export function GitHubPullRequestsPage({ api = tauriApi }: GitHubPullRequestsPageProps) {
  const {
    view,
    source,
    loading,
    loadError,
    sourceError,
    busy,
    actionError,
    notice,
    reload,
    sync,
  } = useGithubPullRequests(api);

  const initialLoading = loading && view === null && loadError === null;
  const pullRequests = view?.pullRequests ?? [];

  return (
    <div className="page-frame github-page github-pr-page" aria-busy={loading || busy}>
      <p className="github-detail-back">
        <Link className="quiet-link" to="/github">← 返回 GitHub 仓库列表</Link>
      </p>

      <PageHeader
        eyebrow="CONNECTIONS / GITHUB / PULL REQUESTS"
        title="Pull Requests"
        description="只读查看已同步的 GitHub Pull Request 快照、稳定身份、部分覆盖诊断与数据鲜度。DevDesk 不会在 GitHub 上评论、修改、合并、评审或触发任何操作。"
        actions={(
          <Button onClick={() => { void sync(); }} disabled={busy || loading}>
            {busy ? '正在同步…' : '同步 Pull Requests'}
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
          title="正在读取 Pull Request…"
          description="通过 Tauri IPC 读取本地已同步的 Pull Request 快照与 PR 同步诊断；加载时不会访问 GitHub。"
        />
      )}

      {loadError && (
        <StatePanel
          kind="error"
          title="无法读取 Pull Request"
          description={loadError}
          action={(
            <Button onClick={() => { void reload(); }} disabled={loading || busy}>
              {loading ? '正在重试…' : '重试'}
            </Button>
          )}
        />
      )}

      {!initialLoading && (
        <GitHubPullRequestDiagnostics
          view={view}
          source={source}
          sourceError={sourceError}
          onRetry={() => { void reload(); }}
          reloading={loading}
          busy={busy}
        />
      )}

      {view !== null && loadError === null && pullRequests.length === 0 && (
        <StatePanel
          kind="empty"
          title="还没有同步的 Pull Request"
          description="DevDesk 只同步你在 Settings → “GitHub 连接 / 同步仓库范围”中明确选择且当前可用的仓库的 Pull Request。请先连接 GitHub 并选择仓库，然后回到这里点击“同步 Pull Requests”。"
          action={(
            <Link className="ui-link-button" to="/settings">
              前往 Settings 选择同步仓库范围
            </Link>
          )}
        />
      )}

      {pullRequests.length > 0 && (
        <section className="github-repos-section github-prs-section" aria-labelledby="github-prs-title">
          <div className="github-section-heading">
            <div>
              <p className="eyebrow">SYNCED PULL REQUESTS</p>
              <h2 id="github-prs-title">已同步的 Pull Request</h2>
            </div>
            <span className="project-count">{pullRequests.length} 个（本地快照）</span>
          </div>
          <ul className="github-repo-list github-pr-list">
            {pullRequests.map((pr) => (
              <GitHubPullRequestCard
                key={`${pr.repositoryId}:${pr.pullRequestId}`}
                pr={pr}
                showCoverageGap={view?.latestSync ? !pr.refreshedInLatest : false}
              />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

export default GitHubPullRequestsPage;
