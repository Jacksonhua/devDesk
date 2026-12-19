import { Link } from 'react-router-dom';

import {
  tauriApi,
  type DesktopApi,
  type GitHubIssue,
  type GitHubIssuesView,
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
import { GITHUB_ISSUE_STATE_LABEL, githubIssueStateTone } from './githubIssueFormat';
import { useGithubIssues } from './useGithubIssues';

interface GitHubIssuesPageProps {
  api?: DesktopApi;
}

/**
 * Issue diagnostics come from the Issue-scoped sync record in the view. GitHub Source
 * health, Source freshness and TTL are separate facts and are never merged into the
 * Issue result.
 */
function GitHubIssueDiagnostics({
  view,
  source,
  sourceError,
  onRetry,
  reloading,
  busy,
}: {
  view: GitHubIssuesView | null;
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
      className="github-source-panel github-issue-diagnostics"
      aria-labelledby="github-issue-diagnostics-title"
      data-health={source?.health.status}
      data-freshness={source?.freshness}
    >
      <p className="eyebrow">ISSUE SYNC DIAGNOSTICS</p>
      <h2 id="github-issue-diagnostics-title">Issue 同步诊断</h2>
      <p className="panel-copy">
        最近一次 Issue 同步结果与覆盖范围来自 Issue 同步记录；GitHub 来源健康、来源数据鲜度与 TTL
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
            <div className="github-source-fact" data-field="issueLatestSync">
              <span className="metric-label">最近一次 Issue 同步 · ISSUE SYNC RESULT</span>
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
                <p className="source-time">尚无 Issue 同步记录。</p>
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
        <p className="source-time">Issue 快照尚未读取，无法展示 Issue 同步记录。</p>
      ) : (
        <section className="source-block" aria-label="最近一次 Issue 同步未覆盖的分页">
          <h3>最近一次 Issue 同步未覆盖的分页</h3>
          {latestSync === null ? (
            <p className="source-empty">尚无 Issue 同步记录，暂无覆盖明细。</p>
          ) : latestSync.coverage.length === 0 ? (
            <p className="source-empty">最近一次 Issue 同步记录没有覆盖明细（未记录范围）。</p>
          ) : gaps.length === 0 ? (
            <p className="source-empty">最近一次 Issue 同步没有未覆盖的分页。</p>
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

function GitHubIssueCard({
  issue,
  showCoverageGap,
}: {
  issue: GitHubIssue;
  showCoverageGap: boolean;
}) {
  const titleId = `github-issue-title-${issue.repositoryId}-${issue.issueId}`;
  return (
    <li className="github-repo-item github-issue-item">
      <article
        className="github-repo-card github-issue-card"
        data-issue-key={`${issue.repositoryId}:${issue.issueId}`}
        data-repository-id={issue.repositoryId}
        data-issue-id={issue.issueId}
        data-state={issue.state}
        aria-labelledby={titleId}
      >
        <header className="github-repo-card-head">
          <div>
            <p className="eyebrow github-issue-eyebrow">
              <span>GITHUB ISSUE</span>
              <span className="github-issue-number">#{issue.number}</span>
            </p>
            <h3 id={titleId}>{issue.title}</h3>
            <p className="github-issue-repo">{issue.repositoryFullName}</p>
          </div>
          <div className="github-repo-badges">
            <StatusBadge tone={githubIssueStateTone(issue.state)}>{issue.state}</StatusBadge>
            <span className="source-status-label">{GITHUB_ISSUE_STATE_LABEL[issue.state]}</span>
            <StatusBadge tone={sourceFreshnessTone(issue.freshness)}>
              {issue.freshness}
            </StatusBadge>
            <span className="source-status-label">
              {SOURCE_FRESHNESS_LABEL[issue.freshness]}
            </span>
            {showCoverageGap && (
              <StatusBadge tone="attention">最近一次同步未覆盖</StatusBadge>
            )}
            {issue.missingAt !== null && (
              <StatusBadge tone="attention">当前 GitHub 列表未返回 · 历史保留</StatusBadge>
            )}
          </div>
        </header>

        <dl className="github-repo-facts github-issue-facts">
          <div data-field="authorLogin">
            <dt>作者 · AUTHOR</dt>
            <dd>{issue.authorLogin ?? '未知作者'}</dd>
          </div>
          <div data-field="lastConfirmedAt">
            <dt>最近成功确认</dt>
            <dd>
              <time dateTime={isoDateTime(issue.lastConfirmedAt)}>
                {localTimestamp(issue.lastConfirmedAt)}
              </time>
            </dd>
          </div>
          {issue.sourceUpdatedAt !== null && (
            <div data-field="sourceUpdatedAt">
              <dt>来源更新时间（来源元数据，不是事件时间）</dt>
              <dd>
                <time dateTime={isoDateTime(issue.sourceUpdatedAt)}>
                  {localTimestamp(issue.sourceUpdatedAt)}
                </time>
              </dd>
            </div>
          )}
          {issue.closedAt !== null && (
            <div data-field="closedAt">
              <dt>关闭时间 · closedAt</dt>
              <dd>
                <time dateTime={isoDateTime(issue.closedAt)}>
                  {localTimestamp(issue.closedAt)}
                </time>
              </dd>
            </div>
          )}
        </dl>

        <footer className="github-repo-card-footer github-issue-card-footer">
          <a
            className="quiet-link"
            href={issue.htmlUrl}
            target="_blank"
            rel="noreferrer noopener"
          >
            在 GitHub 查看 Issue
          </a>
          <Link
            className="quiet-link"
            to={`/github/issues/${issue.repositoryId}/${issue.issueId}`}
            aria-label={`查看 Issue 详情：${issue.title}（#${issue.number}）`}
          >
            查看 Issue 详情
          </Link>
        </footer>
      </article>
    </li>
  );
}

export function GitHubIssuesPage({ api = tauriApi }: GitHubIssuesPageProps) {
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
  } = useGithubIssues(api);

  const initialLoading = loading && view === null && loadError === null;
  const issues = view?.issues ?? [];

  return (
    <div className="page-frame github-page github-issue-page" aria-busy={loading || busy}>
      <p className="github-detail-back">
        <Link className="quiet-link" to="/github">← 返回 GitHub 仓库列表</Link>
      </p>

      <PageHeader
        eyebrow="CONNECTIONS / GITHUB / ISSUES"
        title="Issues"
        description="只读查看已同步的 GitHub Issue 快照、稳定身份、部分覆盖诊断与数据鲜度。DevDesk 不会在 GitHub 上创建、编辑、评论、关闭、加标签或指派任何 Issue 操作。"
        actions={(
          <Button onClick={() => { void sync(); }} disabled={busy || loading}>
            {busy ? '正在同步…' : '同步 Issues'}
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
          title="正在读取 Issue…"
          description="通过 Tauri IPC 读取本地已同步的 Issue 快照与 Issue 同步诊断；加载时不会访问 GitHub。"
        />
      )}

      {loadError && (
        <StatePanel
          kind="error"
          title="无法读取 Issue"
          description={loadError}
          action={(
            <Button onClick={() => { void reload(); }} disabled={loading || busy}>
              {loading ? '正在重试…' : '重试'}
            </Button>
          )}
        />
      )}

      {!initialLoading && (
        <GitHubIssueDiagnostics
          view={view}
          source={source}
          sourceError={sourceError}
          onRetry={() => { void reload(); }}
          reloading={loading}
          busy={busy}
        />
      )}

      {view !== null && loadError === null && issues.length === 0 && (
        <StatePanel
          kind="empty"
          title="还没有同步的 Issue"
          description="DevDesk 只同步你在 Settings → “GitHub 连接 / 同步仓库范围”中明确选择且当前可用的仓库的 Issue。请先连接 GitHub 并选择仓库，然后回到这里点击“同步 Issues”。"
          action={(
            <Link className="ui-link-button" to="/settings">
              前往 Settings 选择同步仓库范围
            </Link>
          )}
        />
      )}

      {issues.length > 0 && (
        <section className="github-repos-section github-issues-section" aria-labelledby="github-issues-title">
          <div className="github-section-heading">
            <div>
              <p className="eyebrow">SYNCED ISSUES</p>
              <h2 id="github-issues-title">已同步的 Issue</h2>
            </div>
            <span className="project-count">{issues.length} 个（本地快照）</span>
          </div>
          <ul className="github-repo-list github-issue-list">
            {issues.map((issue) => (
              <GitHubIssueCard
                key={`${issue.repositoryId}:${issue.issueId}`}
                issue={issue}
                showCoverageGap={view?.latestSync ? !issue.refreshedInLatest : false}
              />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

export default GitHubIssuesPage;
