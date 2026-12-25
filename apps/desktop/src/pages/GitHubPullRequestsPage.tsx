import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';

import { tauriApi, type DesktopApi, type GitHubPullRequest, type GitHubPullRequestState } from '../api';
import { Button, PageHeader, SearchField, SelectField, StatePanel } from '../ui';
import { isoDateTime, localTimestamp } from './projectFormat';
import { useGithubPullRequests } from './useGithubPullRequests';
import {
  ciSummaryLabel,
  detailStatusFor,
  GitHubDiagnosticsDrawer,
  GitHubListMore,
  GitHubSyncStatusStrip,
  reviewSummaryLabel,
  shortGithubTimestamp,
} from './githubIssuePrShared';

interface GitHubPullRequestsPageProps {
  api?: DesktopApi;
}

const PAGE_SIZE = 20;

type PrStatusFilter = 'all' | GitHubPullRequestState;
type PrDraftFilter = 'all' | 'draft' | 'ready' | 'unknown';
type PrSort = 'updated' | 'created' | 'number';

const PR_STATE_LABEL: Record<GitHubPullRequestState, string> = {
  OPEN: 'Open',
  MERGED: 'Merged',
  CLOSED: 'Closed',
};

function PullRequestMergeable({ pr }: { pr: GitHubPullRequest }) {
  if (pr.mergeable === null) {
    return <span className="github-unknown-inline">Mergeable 未获取</span>;
  }
  if (pr.mergeable) {
    return <span className="github-row-check is-success">可合并</span>;
  }
  return <span className="github-row-check is-attention">不可自动合并</span>;
}

function PullRequestBranches({ pr }: { pr: GitHubPullRequest }) {
  if (pr.sourceBranch === null && pr.targetBranch === null) {
    return <span className="github-unknown-inline">分支未获取</span>;
  }
  return (
    <span className="github-row-branches" aria-label="Source Branch → Target Branch">
      <code>{pr.sourceBranch ?? '源分支未获取'}</code>
      <span className="github-branch-arrow" aria-hidden="true">→</span>
      <code>{pr.targetBranch ?? '目标分支未获取'}</code>
    </span>
  );
}

function GitHubPullRequestRow({
  pr,
  showCoverageGap,
}: {
  pr: GitHubPullRequest;
  showCoverageGap: boolean;
}) {
  const titleId = `github-pr-title-${pr.repositoryId}-${pr.pullRequestId}`;
  const href = `/github/pull-requests/${pr.repositoryId}/${pr.pullRequestId}`;
  const reviewStatus = detailStatusFor(pr.detailStatuses, 'REVIEWS');
  const checkStatus = detailStatusFor(pr.detailStatuses, 'CHECKS');
  const ciPermissionDenied = checkStatus?.error?.code === 'github-ci-permission-denied';
  const ciClass = pr.ciSummary
    ? pr.ciSummary.state === 'SUCCESS'
      ? 'github-row-check is-success'
      : pr.ciSummary.state === 'FAILURE'
        ? 'github-row-check is-failure'
        : pr.ciSummary.state === 'PENDING'
          ? 'github-row-check is-attention'
          : 'github-row-check is-neutral'
    : ciPermissionDenied
      ? 'github-row-check is-needs-permission'
      : 'github-unknown-inline';
  const ciLabel = pr.ciSummary
    ? ciSummaryLabel(pr.ciSummary)
    : ciPermissionDenied
      ? 'CI 需要授权'
      : 'CI 未获取';
  return (
    <li className="github-compact-item github-pr-item">
      <article
        className="github-compact-row github-pr-row"
        data-pr-key={`${pr.repositoryId}:${pr.pullRequestId}`}
        data-repository-id={pr.repositoryId}
        data-pr-id={pr.pullRequestId}
        data-state={pr.state}
        data-freshness={pr.freshness}
        aria-labelledby={titleId}
      >
        <div className="github-row-head">
          <Link className="github-row-number" to={href} aria-label={`Pull Request #${pr.number}`}>
            #{pr.number}
          </Link>
          <h3 id={titleId} className="github-row-title">
            <Link to={href}>{pr.title}</Link>
          </h3>
          {pr.sourceUpdatedAt !== null ? (
            <time
              className="github-row-updated"
              dateTime={isoDateTime(pr.sourceUpdatedAt)}
              title={`更新于 ${localTimestamp(pr.sourceUpdatedAt)}`}
            >
              {shortGithubTimestamp(pr.sourceUpdatedAt)}
            </time>
          ) : (
            <span className="github-row-updated is-unknown">更新时间未提供</span>
          )}
        </div>

        <div className="github-row-meta">
          <span className={`github-state-label is-${pr.state.toLowerCase()}`}>
            <i aria-hidden="true" />
            {PR_STATE_LABEL[pr.state]}
          </span>
          {pr.draft === true && <span className="github-draft-chip">草稿</span>}
          <PullRequestBranches pr={pr} />
          <span className="github-row-author">
            {pr.authorLogin !== null ? `@${pr.authorLogin}` : '作者未提供'}
          </span>
          <span
            className={pr.reviewSummary ? 'github-row-check is-neutral' : 'github-unknown-inline'}
            title={reviewStatus?.error?.message}
          >
            {reviewSummaryLabel(pr.reviewSummary)}
          </span>
          <span className={ciClass} title={checkStatus?.error?.message}>
            {ciLabel}
          </span>
          <PullRequestMergeable pr={pr} />
          {pr.missingAt !== null && (
            <span className="github-inline-flag is-kept">当前 GitHub 列表未返回 · 历史保留</span>
          )}
          {showCoverageGap && (
            <span className="github-inline-flag is-gap">最近一次同步未覆盖</span>
          )}
          <span className="github-row-repo">{pr.repositoryFullName}</span>
        </div>
      </article>
    </li>
  );
}

export function GitHubPullRequestsPage({ api = tauriApi }: GitHubPullRequestsPageProps) {
  const {
    view,
    source,
    connection,
    loading,
    loadError,
    sourceError,
    busy,
    actionError,
    notice,
    reload,
    sync,
  } = useGithubPullRequests(api);

  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<PrStatusFilter>('all');
  const [draftFilter, setDraftFilter] = useState<PrDraftFilter>('all');
  const [sortBy, setSortBy] = useState<PrSort>('updated');
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  const initialLoading = loading && view === null && loadError === null;
  const pullRequests = view?.pullRequests ?? [];
  const latestSync = view?.latestSync ?? null;

  const statusCounts = useMemo(
    () => ({
      open: pullRequests.filter((pr) => pr.state === 'OPEN').length,
      merged: pullRequests.filter((pr) => pr.state === 'MERGED').length,
      closed: pullRequests.filter((pr) => pr.state === 'CLOSED').length,
    }),
    [pullRequests],
  );

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const matches = pullRequests.filter((pr) => {
      if (statusFilter !== 'all' && pr.state !== statusFilter) return false;
      if (draftFilter === 'draft' && pr.draft !== true) return false;
      if (draftFilter === 'ready' && pr.draft !== false) return false;
      if (draftFilter === 'unknown' && pr.draft !== null) return false;
      if (needle) {
        const haystack = [
          pr.title,
          `#${pr.number}`,
          String(pr.number),
          pr.authorLogin ?? '',
          pr.repositoryFullName,
          pr.sourceBranch ?? '',
          pr.targetBranch ?? '',
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(needle)) return false;
      }
      return true;
    });
    return matches.sort((a, b) => {
      if (sortBy === 'number') return b.number - a.number;
      if (sortBy === 'created') {
        return (b.sourceCreatedAt ?? -1) - (a.sourceCreatedAt ?? -1) || b.number - a.number;
      }
      return (b.sourceUpdatedAt ?? -1) - (a.sourceUpdatedAt ?? -1) || b.number - a.number;
    });
  }, [pullRequests, query, statusFilter, draftFilter, sortBy]);

  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [query, statusFilter, draftFilter, sortBy]);

  const visiblePullRequests = filtered.slice(0, visibleCount);
  const isDisconnected = connection !== null && connection.state !== 'CONNECTED';

  return (
    <div className="page-frame github-page github-list-page github-pr-page" aria-busy={loading || busy}>
      <p className="github-detail-back">
        <Link className="quiet-link" to="/github">← 返回 GitHub 仓库列表</Link>
      </p>

      <PageHeader
        eyebrow="CONNECTIONS / GITHUB / PULL REQUESTS"
        title="Pull Requests"
        description="查看已同步的 GitHub Pull Requests，了解代码变更与评审进展。DevDesk 只读展示本地快照。"
        actions={(
          <>
            <Button variant="quiet" onClick={() => { void sync(); }} disabled={busy || loading}>
              {busy ? '正在同步…' : '同步 Pull Requests'}
            </Button>
            <Button
              variant="quiet"
              onClick={(event) => { event.currentTarget.focus(); setDiagnosticsOpen(true); }}
              aria-haspopup="dialog"
              aria-expanded={diagnosticsOpen}
            >
              同步记录与诊断
            </Button>
          </>
        )}
      />

      {notice && (
        <p className="form-message is-saved github-notice" role="status">{notice}</p>
      )}
      {actionError && (
        <p className="form-message is-error github-notice" role="alert">{actionError}</p>
      )}
      {sourceError && (
        <p className="form-message is-error github-notice" role="alert">
          无法读取 GitHub 来源状态：{sourceError}
        </p>
      )}

      {initialLoading && (
        <StatePanel
          kind="loading"
          title="正在读取 Pull Request…"
          description="通过 Tauri IPC 读取本地已同步的 Pull Request 快照与同步状态；加载时不会访问 GitHub。"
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

      {!initialLoading && !loadError && (
        <GitHubSyncStatusStrip latestSync={latestSync} source={source} snapshots={pullRequests} />
      )}

      {!initialLoading && !loadError && pullRequests.length > 0 && (
        <>
          <div className="github-entity-stats" aria-label="Pull Request 状态统计">
            <span className="github-stat is-open">
              <i aria-hidden="true" />Open <strong>{statusCounts.open}</strong>
            </span>
            <span className="github-stat is-merged">
              <i aria-hidden="true" />Merged <strong>{statusCounts.merged}</strong>
            </span>
            <span className="github-stat is-closed">
              <i aria-hidden="true" />Closed <strong>{statusCounts.closed}</strong>
            </span>
            <span className="github-stat-note">按本地同步快照统计，不代表 GitHub 全量</span>
          </div>

          <div className="github-list-toolbar">
            <SearchField
              label="搜索 Pull Requests"
              className="github-list-search"
              placeholder="搜索标题、编号、作者或分支"
              value={query}
              onChange={(event) => { setQuery(event.target.value); }}
            />
            <SelectField
              label="状态筛选"
              className="github-list-filter"
              value={statusFilter}
              onChange={(event) => { setStatusFilter(event.target.value as PrStatusFilter); }}
            >
              <option value="all">全部状态</option>
              <option value="OPEN">Open</option>
              <option value="MERGED">Merged</option>
              <option value="CLOSED">Closed</option>
            </SelectField>
            <SelectField
              label="草稿筛选"
              className="github-list-filter"
              value={draftFilter}
              onChange={(event) => { setDraftFilter(event.target.value as PrDraftFilter); }}
            >
              <option value="all">全部草稿状态</option>
              <option value="draft">仅草稿</option>
              <option value="ready">非草稿</option>
              <option value="unknown">未获取</option>
            </SelectField>
            <SelectField
              label="排序方式"
              className="github-list-filter"
              value={sortBy}
              onChange={(event) => { setSortBy(event.target.value as PrSort); }}
            >
              <option value="updated">最近更新</option>
              <option value="created">最近创建</option>
              <option value="number">编号</option>
            </SelectField>
          </div>
        </>
      )}

      {!initialLoading && !loadError && view !== null && pullRequests.length === 0 && (
        <StatePanel
          kind="empty"
          title={isDisconnected ? '还没有可展示的 Pull Request' : '还没有同步的 Pull Request'}
          description={
            isDisconnected
              ? '连接 GitHub、选择仓库并同步后，这里会显示 Pull Request 列表。'
              : 'DevDesk 只同步你在 Settings → “GitHub 连接 / 同步仓库范围”中明确选择且当前可用的仓库的 Pull Request。请先连接 GitHub 并选择仓库，然后回到这里点击“同步 Pull Requests”。'
          }
          action={(
            <Link className="ui-link-button" to="/settings">
              {isDisconnected ? '前往连接设置' : '前往 Settings 选择同步仓库范围'}
            </Link>
          )}
        />
      )}

      {!initialLoading && !loadError && pullRequests.length > 0 && filtered.length === 0 && (
        <StatePanel
          kind="empty"
          title="没有匹配的 Pull Request"
          description="当前搜索或筛选条件下没有 Pull Request。调整条件后重试。"
        />
      )}

      {!initialLoading && !loadError && pullRequests.length > 0 && filtered.length > 0 && (
        <section className="github-repos-section github-prs-section" aria-labelledby="github-prs-title">
          <div className="github-list-heading-row">
            <h2 id="github-prs-title" className="github-list-heading">已同步的 Pull Request</h2>
            <span className="project-count">{pullRequests.length} 个（本地快照）</span>
          </div>
          <ul className="github-compact-list github-pr-list">
            {visiblePullRequests.map((pr) => (
              <GitHubPullRequestRow
                key={`${pr.repositoryId}:${pr.pullRequestId}`}
                pr={pr}
                showCoverageGap={latestSync ? !pr.refreshedInLatest : false}
              />
            ))}
          </ul>
          <GitHubListMore
            visibleCount={visiblePullRequests.length}
            totalCount={filtered.length}
            onShowMore={() => { setVisibleCount((count) => count + PAGE_SIZE); }}
          />
        </section>
      )}

      <GitHubDiagnosticsDrawer
        open={diagnosticsOpen}
        onClose={() => { setDiagnosticsOpen(false); }}
        entity="pr"
        latestSync={latestSync}
        source={source}
        sourceError={sourceError}
        onRetry={() => { void reload(); }}
        reloading={loading}
        busy={busy}
      />
    </div>
  );
}

export default GitHubPullRequestsPage;
