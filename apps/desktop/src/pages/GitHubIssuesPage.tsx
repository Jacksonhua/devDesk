import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';

import { tauriApi, type DesktopApi, type GitHubIssue, type GitHubIssueState } from '../api';
import { Button, PageHeader, SearchField, SelectField, StatePanel } from '../ui';
import { isoDateTime, localTimestamp } from './projectFormat';
import { useGithubIssues } from './useGithubIssues';
import {
  GitHubDiagnosticsDrawer,
  GitHubListMore,
  GitHubSyncStatusStrip,
  shortGithubTimestamp,
} from './githubIssuePrShared';

interface GitHubIssuesPageProps {
  api?: DesktopApi;
}

const PAGE_SIZE = 20;

type IssueStatusFilter = 'all' | GitHubIssueState;
type IssueSort = 'updated' | 'created' | 'number';

const ISSUE_STATE_LABEL: Record<GitHubIssueState, string> = {
  OPEN: 'Open',
  CLOSED: 'Closed',
};

function IssueLabel({ issue }: { issue: GitHubIssue }) {
  if (issue.labels === null) {
    return <span className="github-unknown-inline">Labels 未获取</span>;
  }
  if (issue.labels.length === 0) {
    return <span className="github-muted-inline">无标签</span>;
  }
  return (
    <span className="github-label-list" aria-label="Labels">
      {issue.labels.map((label) => (
        <span className="github-label-chip" key={label}>{label}</span>
      ))}
    </span>
  );
}

function IssueAssignee({ issue }: { issue: GitHubIssue }) {
  if (issue.assignees === null) {
    return <span className="github-unknown-inline">Assignee 未获取</span>;
  }
  if (issue.assignees.length === 0) {
    return <span className="github-muted-inline">未分配</span>;
  }
  return (
    <span className="github-row-assignee">
      Assignee {issue.assignees.map((login) => `@${login}`).join('、')}
    </span>
  );
}

function GitHubIssueRow({
  issue,
  showCoverageGap,
}: {
  issue: GitHubIssue;
  showCoverageGap: boolean;
}) {
  const titleId = `github-issue-title-${issue.repositoryId}-${issue.issueId}`;
  const href = `/github/issues/${issue.repositoryId}/${issue.issueId}`;
  return (
    <li className="github-compact-item github-issue-item">
      <article
        className="github-compact-row github-issue-row"
        data-issue-key={`${issue.repositoryId}:${issue.issueId}`}
        data-repository-id={issue.repositoryId}
        data-issue-id={issue.issueId}
        data-state={issue.state}
        aria-labelledby={titleId}
      >
        <div className="github-row-head">
          <Link className="github-row-number" to={href} aria-label={`Issue #${issue.number}`}>
            #{issue.number}
          </Link>
          <h3 id={titleId} className="github-row-title">
            <Link to={href}>{issue.title}</Link>
          </h3>
          {issue.sourceUpdatedAt !== null ? (
            <time
              className="github-row-updated"
              dateTime={isoDateTime(issue.sourceUpdatedAt)}
              title={`更新于 ${localTimestamp(issue.sourceUpdatedAt)}`}
            >
              {shortGithubTimestamp(issue.sourceUpdatedAt)}
            </time>
          ) : (
            <span className="github-row-updated is-unknown">更新时间未提供</span>
          )}
        </div>

        <div className="github-row-meta">
          <span className={`github-state-label is-${issue.state.toLowerCase()}`}>
            <i aria-hidden="true" />
            {ISSUE_STATE_LABEL[issue.state]}
          </span>
          <IssueLabel issue={issue} />
          <span className="github-row-author">
            {issue.authorLogin !== null ? `@${issue.authorLogin}` : '作者未提供'}
          </span>
          <IssueAssignee issue={issue} />
          <span className={issue.commentsCount === null ? 'github-unknown-inline' : 'github-row-meta-item'}>
            {issue.commentsCount === null ? '评论未获取' : `评论 ${issue.commentsCount}`}
          </span>
          {issue.missingAt !== null && (
            <span className="github-inline-flag is-kept">当前 GitHub 列表未返回 · 历史保留</span>
          )}
          {showCoverageGap && (
            <span className="github-inline-flag is-gap">最近一次同步未覆盖</span>
          )}
          <span className="github-row-repo">{issue.repositoryFullName}</span>
        </div>
      </article>
    </li>
  );
}

export function GitHubIssuesPage({ api = tauriApi }: GitHubIssuesPageProps) {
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
  } = useGithubIssues(api);

  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<IssueStatusFilter>('all');
  const [labelFilter, setLabelFilter] = useState('all');
  const [sortBy, setSortBy] = useState<IssueSort>('updated');
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  const initialLoading = loading && view === null && loadError === null;
  const issues = view?.issues ?? [];
  const latestSync = view?.latestSync ?? null;

  const statusCounts = useMemo(
    () => ({
      open: issues.filter((issue) => issue.state === 'OPEN').length,
      closed: issues.filter((issue) => issue.state === 'CLOSED').length,
    }),
    [issues],
  );

  const labels = useMemo(
    () =>
      Array.from(new Set(issues.flatMap((issue) => issue.labels ?? []))).sort((a, b) =>
        a.localeCompare(b),
      ),
    [issues],
  );
  const labelDataAvailable = issues.some((issue) => issue.labels !== null);
  const hasUnknownLabels = issues.some((issue) => issue.labels === null);

  const filteredIssues = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const filtered = issues.filter((issue) => {
      if (statusFilter !== 'all' && issue.state !== statusFilter) return false;
      if (labelFilter === 'none' && (issue.labels === null || issue.labels.length > 0)) return false;
      if (labelFilter === 'unknown' && issue.labels !== null) return false;
      if (labelFilter.startsWith('label:') && !(issue.labels ?? []).includes(labelFilter.slice(6))) {
        return false;
      }
      if (needle) {
        const haystack = [
          issue.title,
          `#${issue.number}`,
          String(issue.number),
          issue.authorLogin ?? '',
          issue.repositoryFullName,
          ...(issue.labels ?? []),
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(needle)) return false;
      }
      return true;
    });
    return filtered.sort((a, b) => {
      if (sortBy === 'number') return b.number - a.number;
      if (sortBy === 'created') {
        return (b.sourceCreatedAt ?? -1) - (a.sourceCreatedAt ?? -1) || b.number - a.number;
      }
      return (b.sourceUpdatedAt ?? -1) - (a.sourceUpdatedAt ?? -1) || b.number - a.number;
    });
  }, [issues, query, statusFilter, labelFilter, sortBy]);

  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [query, statusFilter, labelFilter, sortBy]);

  const visibleIssues = filteredIssues.slice(0, visibleCount);
  const isDisconnected = connection !== null && connection.state !== 'CONNECTED';

  return (
    <div className="page-frame github-page github-list-page github-issue-page" aria-busy={loading || busy}>
      <p className="github-detail-back">
        <Link className="quiet-link" to="/github">← 返回 GitHub 仓库列表</Link>
      </p>

      <PageHeader
        eyebrow="CONNECTIONS / GITHUB / ISSUES"
        title="Issues"
        description="查看已同步的 GitHub Issues，了解值得关注的讨论与进展。DevDesk 只读展示本地快照。"
        actions={(
          <>
            <Button variant="quiet" onClick={() => { void sync(); }} disabled={busy || loading}>
              {busy ? '正在同步…' : '同步 Issues'}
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
          title="正在读取 Issue…"
          description="通过 Tauri IPC 读取本地已同步的 Issue 快照与同步状态；加载时不会访问 GitHub。"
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

      {!initialLoading && !loadError && (
        <GitHubSyncStatusStrip latestSync={latestSync} source={source} snapshots={issues} />
      )}

      {!initialLoading && !loadError && issues.length > 0 && (
        <>
          <div className="github-entity-stats" aria-label="Issue 状态统计">
            <span className="github-stat is-open">
              <i aria-hidden="true" />Open <strong>{statusCounts.open}</strong>
            </span>
            <span className="github-stat is-closed">
              <i aria-hidden="true" />Closed <strong>{statusCounts.closed}</strong>
            </span>
            <span className="github-stat-note">按本地同步快照统计，不代表 GitHub 全量</span>
          </div>

          <div className="github-list-toolbar">
            <SearchField
              label="搜索 Issues"
              className="github-list-search"
              placeholder="搜索标题、编号或作者"
              value={query}
              onChange={(event) => { setQuery(event.target.value); }}
            />
            <SelectField
              label="状态筛选"
              className="github-list-filter"
              value={statusFilter}
              onChange={(event) => { setStatusFilter(event.target.value as IssueStatusFilter); }}
            >
              <option value="all">全部状态</option>
              <option value="OPEN">Open</option>
              <option value="CLOSED">Closed</option>
            </SelectField>
            <SelectField
              label="筛选 Label"
              className={`github-list-filter${!labelDataAvailable ? ' is-unknown' : ''}`}
              value={labelFilter}
              disabled={!labelDataAvailable}
              onChange={(event) => { setLabelFilter(event.target.value); }}
            >
              {!labelDataAvailable ? (
                <option value="all">Label：未获取</option>
              ) : (
                <>
                  <option value="all">全部 Label</option>
                  {labels.map((label) => (
                    <option key={label} value={`label:${label}`}>{label}</option>
                  ))}
                  <option value="none">无标签</option>
                  {hasUnknownLabels && <option value="unknown">未获取</option>}
                </>
              )}
            </SelectField>
            <SelectField
              label="排序方式"
              className="github-list-filter"
              value={sortBy}
              onChange={(event) => { setSortBy(event.target.value as IssueSort); }}
            >
              <option value="updated">最近更新</option>
              <option value="created">最近创建</option>
              <option value="number">编号</option>
            </SelectField>
          </div>
        </>
      )}

      {!initialLoading && !loadError && view !== null && issues.length === 0 && (
        <StatePanel
          kind="empty"
          title={isDisconnected ? '还没有可展示的 Issue' : '还没有同步的 Issue'}
          description={
            isDisconnected
              ? '连接 GitHub、选择仓库并同步后，这里会显示 Issue 列表。'
              : 'DevDesk 只同步你在 Settings → “GitHub 连接 / 同步仓库范围”中明确选择且当前可用的仓库的 Issue。请先连接 GitHub 并选择仓库，然后回到这里点击“同步 Issues”。'
          }
          action={(
            <Link className="ui-link-button" to="/settings">
              {isDisconnected ? '前往连接设置' : '前往 Settings 选择同步仓库范围'}
            </Link>
          )}
        />
      )}

      {!initialLoading && !loadError && issues.length > 0 && filteredIssues.length === 0 && (
        <StatePanel
          kind="empty"
          title="没有匹配的 Issue"
          description="当前搜索或筛选条件下没有 Issue。调整条件后重试。"
        />
      )}

      {!initialLoading && !loadError && issues.length > 0 && filteredIssues.length > 0 && (
        <section className="github-repos-section github-issues-section" aria-labelledby="github-issues-title">
          <div className="github-list-heading-row">
            <h2 id="github-issues-title" className="github-list-heading">已同步的 Issue</h2>
            <span className="project-count">{issues.length} 个（本地快照）</span>
          </div>
          <ul className="github-compact-list github-issue-list">
            {visibleIssues.map((issue) => (
              <GitHubIssueRow
                key={`${issue.repositoryId}:${issue.issueId}`}
                issue={issue}
                showCoverageGap={latestSync ? !issue.refreshedInLatest : false}
              />
            ))}
          </ul>
          <GitHubListMore
            visibleCount={visibleIssues.length}
            totalCount={filteredIssues.length}
            onShowMore={() => { setVisibleCount((count) => count + PAGE_SIZE); }}
          />
        </section>
      )}

      <GitHubDiagnosticsDrawer
        open={diagnosticsOpen}
        onClose={() => { setDiagnosticsOpen(false); }}
        entity="issue"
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

export default GitHubIssuesPage;
