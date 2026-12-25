import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';

import {
  errorMessage,
  tauriApi,
  type DesktopApi,
  type GitHubIssue,
  type Source,
} from '../api';
import { ExternalLinkAnchor } from '../ExternalLinkAnchor';
import { Button, StatePanel, StatusBadge } from '../ui';
import {
  SOURCE_FRESHNESS_LABEL,
  findGithubSource,
  sourceFreshnessTone,
} from './sourceFormat';
import { isoDateTime, localTimestamp } from './projectFormat';
import { GITHUB_ISSUE_STATE_LABEL, githubIssueStateTone } from './githubIssueFormat';
import { detailStatusFor } from './githubIssuePrShared';

interface GitHubIssueDetailPageProps {
  api?: DesktopApi;
}

function TimeValue({ value, empty = '未提供' }: { value: number | null; empty?: string }) {
  if (value === null) return <span>{empty}</span>;
  return (
    <time dateTime={isoDateTime(value)}>
      {localTimestamp(value)}
    </time>
  );
}

function Fact({
  name,
  label,
  children,
}: {
  name: string;
  label: ReactNode;
  children: ReactNode;
}) {
  return (
    <div data-field={name} className="github-aside-fact">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function IssueBody({ issue }: { issue: GitHubIssue }) {
  if (issue.body !== null && issue.body.trim() !== '') {
    return (
      <div className="github-markdown-body" data-field="body">
        {issue.body}
      </div>
    );
  }
  if (issue.detailsSyncedAt === null) {
    return (
      <p className="github-empty-copy" data-field="body">
        正文尚未同步。当前快照只包含最小字段，下次同步后会回填 Issue 正文。
      </p>
    );
  }
  return <p className="github-empty-copy" data-field="body">暂无描述。</p>;
}

function IssueComments({ issue }: { issue: GitHubIssue }) {
  const status = detailStatusFor(issue.detailStatuses, 'COMMENTS');
  const comments = issue.comments;
  if (comments === null) {
    return (
      <p className="github-empty-copy">
        {status?.error
          ? `评论详情同步失败：${status.error.message}`
          : '评论内容尚未同步。点击右上角「同步 Issues」后重试。'}
      </p>
    );
  }
  return (
    <>
      {status?.result === 'FAILED' && status.error && (
        <p className="github-area-error" role="status">
          最近一次评论刷新失败：{status.error.message} 以下为上次成功快照。
        </p>
      )}
      {comments.length === 0 ? (
        <p className="github-empty-copy">暂无评论。</p>
      ) : (
        <ol className="github-discussion-list" aria-label="Issue 评论">
          {comments.map((comment) => (
            <li className="github-discussion-item" key={comment.id}>
              <div className="github-discussion-head">
                <strong>{comment.authorLogin !== null ? `@${comment.authorLogin}` : '未知作者'}</strong>
                {comment.createdAt !== null && (
                  <time dateTime={isoDateTime(comment.createdAt)}>
                    {localTimestamp(comment.createdAt)}
                  </time>
                )}
                {comment.htmlUrl !== null && (
                  <ExternalLinkAnchor
                    href={comment.htmlUrl}
                    rel="noreferrer noopener"
                    className="github-discussion-link"
                  >
                    在 GitHub 查看 ↗
                  </ExternalLinkAnchor>
                )}
              </div>
              <div className="github-discussion-body">{comment.body}</div>
            </li>
          ))}
        </ol>
      )}
    </>
  );
}

function LabelsValue({ issue }: { issue: GitHubIssue }) {
  if (issue.labels === null) return <span className="github-unknown-inline">未获取</span>;
  if (issue.labels.length === 0) return <span className="github-muted-inline">无标签</span>;
  return (
    <span className="github-label-list">
      {issue.labels.map((label) => (
        <span className="github-label-chip" key={label}>{label}</span>
      ))}
    </span>
  );
}

function AssigneesValue({ issue }: { issue: GitHubIssue }) {
  if (issue.assignees === null) return <span className="github-unknown-inline">未获取</span>;
  if (issue.assignees.length === 0) return <span className="github-muted-inline">未分配</span>;
  return <span>{issue.assignees.map((login) => `@${login}`).join('、')}</span>;
}

export function GitHubIssueDetailPage({ api = tauriApi }: GitHubIssueDetailPageProps) {
  const { repositoryId = '', issueId = '' } = useParams<{
    repositoryId: string;
    issueId: string;
  }>();
  const routeKey = `${repositoryId}:${issueId}`;
  const [issue, setIssue] = useState<GitHubIssue | null>(null);
  const [source, setSource] = useState<Source | null>(null);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  // The route identity whose request produced the state above; renders for another key are loading.
  const [stateKey, setStateKey] = useState(routeKey);
  const generationRef = useRef(0);
  const mountedRef = useRef(true);
  const requestedKeyRef = useRef(routeKey);
  requestedKeyRef.current = routeKey;

  async function load() {
    const requestedRepositoryId = repositoryId;
    const requestedIssueId = issueId;
    const requestedKey = `${requestedRepositoryId}:${requestedIssueId}`;
    const token = ++generationRef.current;
    setStateKey(requestedKey);
    setSourceError(null);
    setLoadError(null);
    setSource(null);
    if (!requestedRepositoryId || !requestedIssueId) {
      setIssue(null);
      setLoadError('未提供 GitHub Issue 身份（repositoryId 与 issueId）。');
      setLoading(false);
      return;
    }
    setIssue(null);
    setLoading(true);
    const [issueResult, sourcesResult] = await Promise.allSettled([
      api.getGithubIssue(requestedRepositoryId, requestedIssueId),
      api.listSources(),
    ]);
    // A newer request or route id wins; stale results never commit state.
    if (
      !mountedRef.current ||
      token !== generationRef.current ||
      requestedKeyRef.current !== requestedKey
    ) {
      return;
    }
    if (issueResult.status === 'fulfilled') {
      setIssue(issueResult.value);
    } else {
      setIssue(null);
      setLoadError(errorMessage(issueResult.reason));
    }
    if (sourcesResult.status === 'fulfilled') {
      setSource(findGithubSource(sourcesResult.value));
    } else {
      setSourceError(errorMessage(sourcesResult.reason));
    }
    setLoading(false);
  }

  useEffect(() => {
    mountedRef.current = true;
    void load();
    return () => {
      mountedRef.current = false;
      // Invalidate pending results for the previous route identity and on unmount.
      generationRef.current += 1;
    };
    // The API object and both route ids are the boundary for this view; retries call load again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, repositoryId, issueId]);

  const stateIsForRoute = stateKey === routeKey;
  const showLoading = !stateIsForRoute || loading;
  const showLoadError = stateIsForRoute && !loading && loadError !== null;
  const showIssue = stateIsForRoute && !loading && loadError === null && issue !== null;

  return (
    <div className="page-frame github-page github-detail-page github-issue-detail-page" aria-busy={showLoading}>
      <p className="github-detail-back">
        <Link className="quiet-link" to="/github/issues">
          ← 返回 Issue 列表
        </Link>
      </p>

      {showLoading && (
        <StatePanel
          kind="loading"
          title="正在读取 Issue 详情…"
          description="通过 Tauri IPC 读取本地已同步的 Issue 快照；不会访问 GitHub。"
        />
      )}

      {showLoadError && (
        <>
          <div className="github-entity-header">
            <p className="github-entity-crumbs">GitHub Issue</p>
            <h1>Issue 详情</h1>
            <p className="github-entity-sub">无法读取这个已同步的 Issue。</p>
          </div>
          <StatePanel
            kind="error"
            title="无法读取 Issue 详情"
            description={loadError}
            action={<Button onClick={() => { void load(); }}>重试</Button>}
          />
          <p className="github-detail-note-text">
            该 Issue 可能尚未同步过，或本地快照不存在。返回 Issue 列表可查看当前已同步的快照。
          </p>
        </>
      )}

      {showIssue && issue && (
        <>
          <header className="github-entity-header">
            <p className="github-entity-crumbs">
              <Link to={`/github/${issue.repositoryId}`}>{issue.repositoryFullName}</Link>
              <span aria-hidden="true">·</span>
              <span>Issue</span>
            </p>
            <div className="github-entity-title-row">
              <span className="github-entity-number">#{issue.number}</span>
              <h1 data-field="title">{issue.title}</h1>
              <span data-field="state">
                <StatusBadge tone={githubIssueStateTone(issue.state)}>
                  {GITHUB_ISSUE_STATE_LABEL[issue.state]}
                </StatusBadge>
              </span>
              {issue.missingAt !== null && (
                <span className="github-inline-flag is-kept">当前 GitHub 列表未返回 · 历史保留</span>
              )}
            </div>
            <p className="github-entity-sub">
              创建于 {issue.sourceCreatedAt !== null ? (
                <time dateTime={isoDateTime(issue.sourceCreatedAt)}>
                  {localTimestamp(issue.sourceCreatedAt)}
                </time>
              ) : '未提供'}
              {' · '}更新于 {issue.sourceUpdatedAt !== null ? (
                <time dateTime={isoDateTime(issue.sourceUpdatedAt)}>
                  {localTimestamp(issue.sourceUpdatedAt)}
                </time>
              ) : '未提供'}
            </p>
          </header>

          {sourceError && (
            <p className="form-message is-error" role="alert">
              无法读取 GitHub 来源状态：{sourceError}
            </p>
          )}

          <div className="github-detail-layout">
            <main className="github-detail-main">
              <section className="github-content-card" aria-labelledby="github-issue-body-title">
                <h2 id="github-issue-body-title">描述</h2>
                <IssueBody issue={issue} />
              </section>

              <section className="github-content-card" aria-labelledby="github-issue-comments-title">
                <h2 id="github-issue-comments-title">评论与讨论</h2>
                <IssueComments issue={issue} />
              </section>

              <details className="github-detail-tech">
                <summary>技术标识与快照诊断</summary>
                <dl className="github-tech-facts">
                  <Fact name="repositoryId" label="仓库外部 ID">
                    <code>{issue.repositoryId}</code>
                  </Fact>
                  <Fact name="issueId" label="Issue 外部 ID">
                    <code>{issue.issueId}</code>
                  </Fact>
                  <Fact name="firstSeenAt" label="首次发现">
                    <TimeValue value={issue.firstSeenAt} empty="尚未记录" />
                  </Fact>
                  <Fact name="lastConfirmedAt" label="最近成功确认">
                    <TimeValue value={issue.lastConfirmedAt} empty="尚未记录" />
                  </Fact>
                  <Fact name="refreshedInLatest" label="最近一次同步覆盖">
                    {issue.refreshedInLatest ? '已确认' : '未覆盖'}
                  </Fact>
                  <Fact name="missingAt" label="当前列表缺失标记">
                    {issue.missingAt === null ? '未标记缺失' : (
                      <>
                        <TimeValue value={issue.missingAt} />
                        <span className="github-detail-note">
                          当前 GitHub 列表未返回该 Issue · 历史快照保留
                        </span>
                      </>
                    )}
                    <span className="github-detail-note">
                      只有完整成功枚举未返回它时才会标记；未覆盖不能说明仍存在或 GitHub 当前返回了它。
                    </span>
                  </Fact>
                </dl>
              </details>
            </main>

            <aside className="github-detail-aside" aria-label="Issue 元信息">
              <section className="github-aside-card">
                <h2>元信息</h2>
                <dl className="github-aside-facts">
                  <Fact name="repositoryFullName" label="仓库">
                    <Link to={`/github/${issue.repositoryId}`}>{issue.repositoryFullName}</Link>
                  </Fact>
                  <Fact name="authorLogin" label="作者">
                    {issue.authorLogin !== null ? `@${issue.authorLogin}` : '未提供'}
                  </Fact>
                  <Fact name="labels" label="Labels">
                    <LabelsValue issue={issue} />
                  </Fact>
                  <Fact name="assignees" label="Assignee">
                    <AssigneesValue issue={issue} />
                  </Fact>
                  <Fact name="milestoneTitle" label="Milestone">
                    {issue.milestoneTitle !== null
                      ? issue.milestoneTitle
                      : issue.detailsSyncedAt === null
                        ? <span className="github-unknown-inline">未获取</span>
                        : <span className="github-muted-inline">未设置</span>}
                  </Fact>
                  <Fact name="commentsCount" label="评论">
                    {issue.commentsCount === null
                      ? <span className="github-unknown-inline">未获取</span>
                      : `${issue.commentsCount} 条`}
                  </Fact>
                  <Fact name="sourceCreatedAt" label="创建时间">
                    <TimeValue value={issue.sourceCreatedAt} />
                  </Fact>
                  <Fact name="sourceUpdatedAt" label="更新时间">
                    <TimeValue value={issue.sourceUpdatedAt} />
                  </Fact>
                  {issue.closedAt !== null && (
                    <Fact name="closedAt" label="关闭时间">
                      <TimeValue value={issue.closedAt} />
                    </Fact>
                  )}
                </dl>
                <ExternalLinkAnchor
                  className="github-ext-link-button"
                  data-field="htmlUrl"
                  href={issue.htmlUrl}
                  rel="noreferrer noopener"
                >
                  在 GitHub 查看 Issue ↗
                </ExternalLinkAnchor>
                <p className="github-snapshot-note">
                  数据来源：本地只读快照 · 快照更新于{' '}
                  <span data-field="lastSyncedAt">
                    <time dateTime={isoDateTime(issue.lastSyncedAt)}>
                      {localTimestamp(issue.lastSyncedAt)}
                    </time>
                  </span>
                  <br />
                  鲜度：
                  <span data-field="freshness" data-freshness={issue.freshness}>
                    <StatusBadge tone={sourceFreshnessTone(issue.freshness)}>
                      {SOURCE_FRESHNESS_LABEL[issue.freshness]}
                    </StatusBadge>
                  </span>
                  {source === null && !sourceError && (
                    <span className="github-muted-inline"> 来源状态未读取</span>
                  )}
                </p>
              </section>
            </aside>
          </div>
        </>
      )}
    </div>
  );
}

export default GitHubIssueDetailPage;
