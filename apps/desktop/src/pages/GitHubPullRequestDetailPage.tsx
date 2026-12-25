import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';

import {
  errorMessage,
  tauriApi,
  type DesktopApi,
  type GitHubPullRequest,
  type Source,
} from '../api';
import { Button, StatePanel, StatusBadge } from '../ui';
import {
  SOURCE_FRESHNESS_LABEL,
  findGithubSource,
  sourceFreshnessTone,
} from './sourceFormat';
import { isoDateTime, localTimestamp } from './projectFormat';
import { GITHUB_PR_STATE_LABEL, githubPrStateTone } from './githubPullRequestFormat';

interface GitHubPullRequestDetailPageProps {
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

function BranchValue({
  value,
  label,
  name,
}: {
  value: string | null;
  label: string;
  name: string;
}) {
  if (value === null) {
    return (
      <span className="github-branch is-unknown" data-field={name}>
        {label}未获取
      </span>
    );
  }
  return (
    <code className="github-branch" data-field={name}>
      {value}
    </code>
  );
}

function PrBody({ pr }: { pr: GitHubPullRequest }) {
  if (pr.body !== null && pr.body.trim() !== '') {
    return (
      <div className="github-markdown-body" data-field="body">
        {pr.body}
      </div>
    );
  }
  if (pr.detailsSyncedAt === null) {
    return (
      <p className="github-empty-copy" data-field="body">
        描述尚未同步。当前快照只包含最小字段，下次同步后会回填 PR 描述。
      </p>
    );
  }
  return <p className="github-empty-copy" data-field="body">暂无描述。</p>;
}

function MergeableValue({ pr }: { pr: GitHubPullRequest }) {
  if (pr.mergeable === null) {
    return <span className="github-check-value is-unknown">未获取</span>;
  }
  if (pr.mergeable) {
    return <span className="github-check-value is-success">可合并</span>;
  }
  return <span className="github-check-value is-attention">不可自动合并</span>;
}

function PrComments({ pr }: { pr: GitHubPullRequest }) {
  if (pr.commentsCount === null) {
    return <p className="github-empty-copy">评论数量与 Review 讨论尚未同步。</p>;
  }
  if (pr.commentsCount === 0) {
    return <p className="github-empty-copy">暂无评论；Review 讨论尚未同步。</p>;
  }
  return (
    <p className="github-empty-copy">
      GitHub 报告 {pr.commentsCount} 条评论；评论内容与 Review 讨论尚未同步。
    </p>
  );
}

export function GitHubPullRequestDetailPage({ api = tauriApi }: GitHubPullRequestDetailPageProps) {
  const { repositoryId = '', pullRequestId = '' } = useParams<{
    repositoryId: string;
    pullRequestId: string;
  }>();
  const routeKey = `${repositoryId}:${pullRequestId}`;
  const [pr, setPr] = useState<GitHubPullRequest | null>(null);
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
    const requestedPullRequestId = pullRequestId;
    const requestedKey = `${requestedRepositoryId}:${requestedPullRequestId}`;
    const token = ++generationRef.current;
    setStateKey(requestedKey);
    setSourceError(null);
    setLoadError(null);
    setSource(null);
    if (!requestedRepositoryId || !requestedPullRequestId) {
      setPr(null);
      setLoadError('未提供 GitHub Pull Request 身份（repositoryId 与 pullRequestId）。');
      setLoading(false);
      return;
    }
    setPr(null);
    setLoading(true);
    const [prResult, sourcesResult] = await Promise.allSettled([
      api.getGithubPullRequest(requestedRepositoryId, requestedPullRequestId),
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
    if (prResult.status === 'fulfilled') {
      setPr(prResult.value);
    } else {
      setPr(null);
      setLoadError(errorMessage(prResult.reason));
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
  }, [api, repositoryId, pullRequestId]);

  const stateIsForRoute = stateKey === routeKey;
  const showLoading = !stateIsForRoute || loading;
  const showLoadError = stateIsForRoute && !loading && loadError !== null;
  const showPr = stateIsForRoute && !loading && loadError === null && pr !== null;

  return (
    <div className="page-frame github-page github-detail-page github-pr-detail-page" aria-busy={showLoading}>
      <p className="github-detail-back">
        <Link className="quiet-link" to="/github/pull-requests">
          ← 返回 Pull Request 列表
        </Link>
      </p>

      {showLoading && (
        <StatePanel
          kind="loading"
          title="正在读取 Pull Request 详情…"
          description="通过 Tauri IPC 读取本地已同步的 Pull Request 快照；不会访问 GitHub。"
        />
      )}

      {showLoadError && (
        <>
          <div className="github-entity-header">
            <p className="github-entity-crumbs">GitHub Pull Request</p>
            <h1>Pull Request 详情</h1>
            <p className="github-entity-sub">无法读取这个已同步的 Pull Request。</p>
          </div>
          <StatePanel
            kind="error"
            title="无法读取 Pull Request 详情"
            description={loadError}
            action={<Button onClick={() => { void load(); }}>重试</Button>}
          />
          <p className="github-detail-note-text">
            该 Pull Request 可能尚未同步过，或本地快照不存在。返回 Pull Request 列表可查看当前已同步的快照。
          </p>
        </>
      )}

      {showPr && pr && (
        <>
          <header className="github-entity-header">
            <p className="github-entity-crumbs">
              <Link to={`/github/${pr.repositoryId}`}>{pr.repositoryFullName}</Link>
              <span aria-hidden="true">·</span>
              <span>Pull Request</span>
            </p>
            <div className="github-entity-title-row">
              <span className="github-entity-number">#{pr.number}</span>
              <h1 data-field="title">{pr.title}</h1>
              <StatusBadge tone={githubPrStateTone(pr.state)}>
                {GITHUB_PR_STATE_LABEL[pr.state]}
              </StatusBadge>
              {pr.draft === true && <span className="github-draft-chip">草稿</span>}
              {pr.missingAt !== null && (
                <span className="github-inline-flag is-kept">当前 GitHub 列表未返回 · 历史保留</span>
              )}
            </div>
            <p className="github-entity-sub">
              创建于 {pr.sourceCreatedAt !== null ? (
                <time dateTime={isoDateTime(pr.sourceCreatedAt)}>
                  {localTimestamp(pr.sourceCreatedAt)}
                </time>
              ) : '未提供'}
              {' · '}更新于 {pr.sourceUpdatedAt !== null ? (
                <time dateTime={isoDateTime(pr.sourceUpdatedAt)}>
                  {localTimestamp(pr.sourceUpdatedAt)}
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
              <section className="github-content-card" aria-labelledby="github-pr-branches-title">
                <h2 id="github-pr-branches-title">分支</h2>
                <div className="github-branch-line">
                  <BranchValue value={pr.sourceBranch} label="源分支" name="sourceBranch" />
                  <span className="github-branch-arrow" aria-hidden="true">→</span>
                  <BranchValue value={pr.targetBranch} label="目标分支" name="targetBranch" />
                </div>
              </section>

              <section className="github-content-card" aria-labelledby="github-pr-body-title">
                <h2 id="github-pr-body-title">描述</h2>
                <PrBody pr={pr} />
              </section>

              <section className="github-content-card" aria-labelledby="github-pr-checks-title">
                <h2 id="github-pr-checks-title">Review · CI · Mergeable</h2>
                <div className="github-check-grid">
                  <div className="github-check-cell">
                    <span className="github-check-label">Review 状态</span>
                    <span className="github-check-value is-unknown">未获取</span>
                  </div>
                  <div className="github-check-cell">
                    <span className="github-check-label">CI Checks</span>
                    <span className="github-check-value is-unknown">未获取</span>
                  </div>
                  <div className="github-check-cell" data-field="mergeable">
                    <span className="github-check-label">Mergeable</span>
                    <MergeableValue pr={pr} />
                  </div>
                </div>
                <p className="github-check-note">
                  Review 与 CI 需要扩展采集；未获取状态不是失败，也不会显示为红叉。
                </p>
              </section>

              <section className="github-content-card" aria-labelledby="github-pr-commits-title">
                <h2 id="github-pr-commits-title">Commits · Files Changed</h2>
                <p className="github-empty-copy">Commits 与 Files Changed 尚未同步（当前快照未采集）。</p>
              </section>

              <section className="github-content-card" aria-labelledby="github-pr-comments-title">
                <h2 id="github-pr-comments-title">评论与 Review 讨论</h2>
                <PrComments pr={pr} />
              </section>

              <details className="github-detail-tech">
                <summary>技术标识与快照诊断</summary>
                <dl className="github-tech-facts">
                  <Fact name="repositoryId" label="仓库外部 ID">
                    <code>{pr.repositoryId}</code>
                  </Fact>
                  <Fact name="pullRequestId" label="Pull Request 外部 ID">
                    <code>{pr.pullRequestId}</code>
                  </Fact>
                  <Fact name="firstSeenAt" label="首次发现">
                    <TimeValue value={pr.firstSeenAt} empty="尚未记录" />
                  </Fact>
                  <Fact name="lastConfirmedAt" label="最近成功确认">
                    <TimeValue value={pr.lastConfirmedAt} empty="尚未记录" />
                  </Fact>
                  <Fact name="refreshedInLatest" label="最近一次同步覆盖">
                    {pr.refreshedInLatest ? '已确认' : '未覆盖'}
                  </Fact>
                  <Fact name="missingAt" label="当前列表缺失标记">
                    {pr.missingAt === null ? '未标记缺失' : (
                      <>
                        <TimeValue value={pr.missingAt} />
                        <span className="github-detail-note">
                          当前 GitHub 列表未返回该 Pull Request · 历史快照保留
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

            <aside className="github-detail-aside" aria-label="Pull Request 元信息">
              <section className="github-aside-card" data-freshness={pr.freshness}>
                <h2>元信息</h2>
                <dl className="github-aside-facts">
                  <Fact name="repositoryFullName" label="仓库">
                    <Link to={`/github/${pr.repositoryId}`}>{pr.repositoryFullName}</Link>
                  </Fact>
                  <Fact name="authorLogin" label="作者">
                    {pr.authorLogin !== null ? `@${pr.authorLogin}` : '未提供'}
                  </Fact>
                  <Fact name="state" label="状态">
                    <StatusBadge tone={githubPrStateTone(pr.state)}>
                      {GITHUB_PR_STATE_LABEL[pr.state]}
                    </StatusBadge>
                  </Fact>
                  <Fact name="draft" label="草稿">
                    {pr.draft === null ? '未提供' : pr.draft ? '是' : '否'}
                  </Fact>
                  <Fact name="sourceCreatedAt" label="创建时间">
                    <TimeValue value={pr.sourceCreatedAt} />
                  </Fact>
                  <Fact name="sourceUpdatedAt" label="更新时间">
                    <TimeValue value={pr.sourceUpdatedAt} />
                  </Fact>
                  {pr.mergedAt !== null && (
                    <Fact name="mergedAt" label="合并时间">
                      <TimeValue value={pr.mergedAt} />
                    </Fact>
                  )}
                  {pr.closedAt !== null && (
                    <Fact name="closedAt" label="关闭时间">
                      <TimeValue value={pr.closedAt} />
                    </Fact>
                  )}
                </dl>
                <a
                  className="github-ext-link-button"
                  data-field="htmlUrl"
                  href={pr.htmlUrl}
                  target="_blank"
                  rel="noreferrer noopener"
                >
                  在 GitHub 查看 Pull Request ↗
                </a>
                <p className="github-snapshot-note">
                  数据来源：本地只读快照 · 快照更新于{' '}
                  <span data-field="lastSyncedAt">
                    <time dateTime={isoDateTime(pr.lastSyncedAt)}>
                      {localTimestamp(pr.lastSyncedAt)}
                    </time>
                  </span>
                  <br />
                  鲜度：
                  <span data-field="freshness" data-freshness={pr.freshness}>
                    <StatusBadge tone={sourceFreshnessTone(pr.freshness)}>
                      {SOURCE_FRESHNESS_LABEL[pr.freshness]}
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

export default GitHubPullRequestDetailPage;
