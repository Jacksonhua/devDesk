import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';

import {
  errorMessage,
  tauriApi,
  type DesktopApi,
  type GitHubIssue,
  type Source,
} from '../api';
import { Button, PageHeader, StatePanel, StatusBadge } from '../ui';
import {
  SOURCE_FRESHNESS_LABEL,
  SOURCE_HEALTH_LABEL,
  findGithubSource,
  formatSourceTtl,
  sourceFreshnessTone,
  sourceHealthTone,
} from './sourceFormat';
import { isoDateTime, localTimestamp } from './projectFormat';
import { GITHUB_ISSUE_STATE_LABEL, githubIssueStateTone } from './githubIssueFormat';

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
  wide = false,
}: {
  name: string;
  label: ReactNode;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <div data-field={name} className={wide ? 'github-detail-wide' : undefined}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function GitHubSourceHealthBlock({ source }: { source: Source }) {
  return (
    <div className="github-detail-source-health" data-health={source.health.status}>
      <h3>GitHub 来源健康</h3>
      {!source.enabled && (
        <p className="github-detail-note">
          GitHub 来源已停用；请在 Settings 的 GitHub 连接区域重新启用后再同步。
        </p>
      )}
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

      <div className="github-detail-source-freshness">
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
    </div>
  );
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
          description="通过 Tauri IPC 读取本地已同步的 Issue 快照与同步诊断；不会访问 GitHub。"
        />
      )}

      {showLoadError && (
        <>
          <PageHeader
            eyebrow="CONNECTIONS / GITHUB / ISSUE"
            title="Issue 详情"
            description="无法读取这个已同步的 Issue。"
          />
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
          <PageHeader
            eyebrow="CONNECTIONS / GITHUB / ISSUE"
            title={issue.title}
            description="以（仓库外部 ID，Issue 外部 ID）为稳定身份的本地只读 Issue 快照；number 只在所属仓库内唯一，来源时间仅作元数据展示。"
            actions={(
              <>
                <Link className="ui-link-button" to={`/github/${issue.repositoryId}`}>
                  查看所属 GitHub 仓库
                </Link>
                <a
                  className="ui-link-button"
                  href={issue.htmlUrl}
                  target="_blank"
                  rel="noreferrer noopener"
                >
                  在 GitHub 查看 Issue
                </a>
              </>
            )}
          />

          <div className="github-detail-badges">
            <StatusBadge tone={githubIssueStateTone(issue.state)}>{issue.state}</StatusBadge>
            <span className="source-status-label">{GITHUB_ISSUE_STATE_LABEL[issue.state]}</span>
            <StatusBadge tone={sourceFreshnessTone(issue.freshness)}>
              {issue.freshness}
            </StatusBadge>
            <span className="source-status-label">{SOURCE_FRESHNESS_LABEL[issue.freshness]}</span>
          </div>

          <section className="github-detail-card" aria-labelledby="github-issue-identity-title">
            <p className="eyebrow">IDENTITY</p>
            <h2 id="github-issue-identity-title">稳定身份与基本信息</h2>
            <p className="panel-copy">
              repositoryId 与 issueId 共同构成稳定身份；number 只在仓库内唯一，不是跨仓库身份。本页只展示已保存的真实字段，缺失值保持“未提供”。
            </p>
            <dl className="github-detail-facts">
              <Fact name="repositoryFullName" label="所属仓库 · repositoryFullName">
                <Link to={`/github/${issue.repositoryId}`}>{issue.repositoryFullName}</Link>
                <span className="github-detail-note">
                  当前仓库名称；仓库改名或转移后仍使用同一个 repositoryId。
                </span>
              </Fact>
              <Fact name="repositoryId" label="GitHub Repository ID（仓库稳定身份）">
                <code>{issue.repositoryId}</code>
                <span className="github-detail-note">
                  GitHub 外部 Repository ID，是所属仓库的稳定身份。
                </span>
              </Fact>
              <Fact name="issueId" label="GitHub Issue ID（Issue 稳定身份）">
                <code>{issue.issueId}</code>
                <span className="github-detail-note">
                  与 repositoryId 共同构成 Issue 的稳定身份，不是仓库内编号。
                </span>
              </Fact>
              <Fact name="number" label="number（仓库内编号）">
                <span>#{issue.number}</span>
                <span className="github-detail-note">
                  number 仅在所属仓库内唯一，不是跨仓库身份，也不用于取数。
                </span>
              </Fact>
              <Fact name="title" label="标题 · title" wide>
                {issue.title}
              </Fact>
              <Fact name="state" label="状态 · state">
                <StatusBadge tone={githubIssueStateTone(issue.state)}>{issue.state}</StatusBadge>
                <span className="source-status-label">{GITHUB_ISSUE_STATE_LABEL[issue.state]}</span>
              </Fact>
              <Fact name="htmlUrl" label="htmlUrl">
                <a href={issue.htmlUrl} target="_blank" rel="noreferrer noopener">
                  {issue.htmlUrl}
                </a>
              </Fact>
              <Fact name="authorLogin" label="作者登录名 · authorLogin">
                {issue.authorLogin ?? '未提供'}
              </Fact>
            </dl>
          </section>

          <section className="github-detail-card" aria-labelledby="github-issue-source-meta-title">
            <p className="eyebrow">SOURCE METADATA</p>
            <h2 id="github-issue-source-meta-title">来源元数据</h2>
            <p className="panel-copy">
              来自 GitHub 的时间只作来源元数据展示。sourceUpdatedAt（GitHub updated_at）是来源更新时间（元数据，不是事件时间），不会当作事件发生时间；未提供时保持“未提供”。
            </p>
            <dl className="github-detail-facts">
              <Fact name="sourceCreatedAt" label="sourceCreatedAt（GitHub created_at，来源元数据）">
                <TimeValue value={issue.sourceCreatedAt} />
              </Fact>
              <Fact
                name="sourceUpdatedAt"
                label="sourceUpdatedAt · 来源更新时间（元数据，不是事件时间）"
              >
                <TimeValue value={issue.sourceUpdatedAt} />
              </Fact>
              <Fact name="closedAt" label="closedAt（GitHub closed_at）">
                <TimeValue value={issue.closedAt} />
              </Fact>
            </dl>
          </section>

          <section className="github-detail-card" aria-labelledby="github-issue-sync-title">
            <p className="eyebrow">LOCAL SYNC DIAGNOSTICS</p>
            <h2 id="github-issue-sync-title">本地同步诊断</h2>
            <p className="panel-copy">
              本地确认时间、数据鲜度与最近一次 Issue 同步覆盖分别记录；同步失败不会伪造 Source Health，也不会把 TTL 内的数据立即标为过期。
            </p>
            <dl className="github-detail-facts">
              <Fact name="firstSeenAt" label="firstSeenAt（首次发现）">
                <TimeValue value={issue.firstSeenAt} empty="尚未记录" />
              </Fact>
              <Fact name="lastSyncedAt" label="lastSyncedAt（最近快照写入）">
                <TimeValue value={issue.lastSyncedAt} empty="尚未记录" />
              </Fact>
              <Fact name="lastConfirmedAt" label="lastConfirmedAt（最近成功确认）">
                <TimeValue value={issue.lastConfirmedAt} empty="尚未记录" />
              </Fact>
              <Fact name="freshness" label="数据鲜度 · FRESHNESS">
                <StatusBadge tone={sourceFreshnessTone(issue.freshness)}>
                  {issue.freshness}
                </StatusBadge>
                <span className="source-status-label">
                  {SOURCE_FRESHNESS_LABEL[issue.freshness]}
                </span>
              </Fact>
              <Fact name="refreshedInLatest" label="最近一次 Issue 同步覆盖 · refreshedInLatest">
                {issue.refreshedInLatest ? (
                  <>
                    <span>已确认</span>
                    <span className="github-detail-note">
                      最近一次 Issue 同步覆盖了这个 Issue。
                    </span>
                  </>
                ) : (
                  <>
                    <span>未覆盖</span>
                    <span className="github-detail-note">
                      最近一次 Issue 同步未确认这个 Issue；保留旧的确认时间与快照。
                    </span>
                  </>
                )}
              </Fact>
              <Fact name="missingAt" label="missingAt（当前列表缺失标记）">
                {issue.missingAt === null ? (
                  <>
                    <span>未标记缺失</span>
                    <span className="github-detail-note">
                      只有完整成功枚举未返回它时才会标记；未覆盖不能说明仍存在，也不能说明 GitHub 当前返回了它。
                    </span>
                  </>
                ) : (
                  <>
                    <TimeValue value={issue.missingAt} />
                    <span className="github-detail-note">
                      当前 GitHub 列表未返回该 Issue · 历史快照保留
                    </span>
                  </>
                )}
              </Fact>
            </dl>

            {source && <GitHubSourceHealthBlock source={source} />}

            {sourceError && (
              <p className="form-message is-error" role="alert">
                无法读取 GitHub 来源状态：{sourceError}
              </p>
            )}

            {!source && !sourceError && !loading && (
              <p className="github-source-missing" role="status">
                GitHub 来源尚未初始化或尚未连接。本页不会显示虚构的健康状态或数据鲜度。
              </p>
            )}

            <p className="github-detail-note-text">
              此页面只读展示已同步的本地快照与诊断，不提供评论、修改、关闭、标签、评审或任何 GitHub 写入入口。
            </p>
          </section>
        </>
      )}
    </div>
  );
}

export default GitHubIssueDetailPage;
