import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';

import {
  errorMessage,
  tauriApi,
  type DesktopApi,
  type GitHubRepo,
  type Source,
} from '../api';
import { ExternalLinkAnchor } from '../ExternalLinkAnchor';
import { Button, PageHeader, StatePanel, StatusBadge } from '../ui';
import {
  SOURCE_FRESHNESS_LABEL,
  SOURCE_HEALTH_LABEL,
  SOURCE_SYNC_LABEL,
  findGithubSource,
  sourceFreshnessTone,
  sourceHealthTone,
  sourceSyncTone,
} from './sourceFormat';
import { isoDateTime, localTimestamp } from './projectFormat';

interface GitHubRepoDetailPageProps {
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

export function GitHubRepoDetailPage({ api = tauriApi }: GitHubRepoDetailPageProps) {
  const { repositoryId = '' } = useParams<{ repositoryId: string }>();
  const [repo, setRepo] = useState<GitHubRepo | null>(null);
  const [source, setSource] = useState<Source | null>(null);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  // The route id whose request produced the state above; renders for another id are loading.
  const [stateId, setStateId] = useState(repositoryId);
  const generationRef = useRef(0);
  const mountedRef = useRef(true);
  const requestedIdRef = useRef(repositoryId);
  requestedIdRef.current = repositoryId;

  async function load() {
    const requestedId = repositoryId;
    const token = ++generationRef.current;
    setStateId(requestedId);
    setSourceError(null);
    setLoadError(null);
    if (!requestedId) {
      setRepo(null);
      setLoadError('未提供 GitHub 仓库 ID。');
      setLoading(false);
      return;
    }
    setRepo(null);
    setLoading(true);
    const [repoResult, sourcesResult] = await Promise.allSettled([
      api.getGithubRepo(requestedId),
      api.listSources(),
    ]);
    // A newer request or route id wins; stale results never commit state.
    if (
      !mountedRef.current ||
      token !== generationRef.current ||
      requestedIdRef.current !== requestedId
    ) {
      return;
    }
    if (repoResult.status === 'fulfilled') {
      setRepo(repoResult.value);
    } else {
      setRepo(null);
      setLoadError(errorMessage(repoResult.reason));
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
      // Invalidate pending results for the previous repositoryId and on unmount.
      generationRef.current += 1;
    };
    // The API object and repositoryId are the boundary for this view; retries call load again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, repositoryId]);

  const stateIsForRoute = stateId === repositoryId;
  const showLoading = !stateIsForRoute || loading;
  const showLoadError = stateIsForRoute && !loading && loadError !== null;
  const showRepo = stateIsForRoute && !loading && loadError === null && repo !== null;

  return (
    <div className="page-frame github-page github-detail-page" aria-busy={showLoading}>
      <p className="github-detail-back">
        <Link className="quiet-link" to="/github">← 返回 GitHub 仓库列表</Link>
      </p>

      {showLoading && (
        <StatePanel
          kind="loading"
          title="正在读取 GitHub 仓库详情…"
          description="通过 Tauri IPC 读取本地已同步的仓库快照与同步诊断；不会访问 GitHub。"
        />
      )}

      {showLoadError && (
        <>
          <PageHeader
            eyebrow="CONNECTIONS / GITHUB / REPOSITORY"
            title="GitHub 仓库详情"
            description="无法读取这个已同步的 GitHub 仓库。"
          />
          <StatePanel
            kind="error"
            title="无法读取 GitHub 仓库详情"
            description={loadError}
            action={<Button onClick={() => { void load(); }}>重试</Button>}
          />
          <p className="github-detail-note-text">
            该仓库可能尚未同步过，或本地快照不存在。返回列表可查看当前已同步的 GitHub 仓库。
          </p>
        </>
      )}

      {showRepo && repo && (
        <>
          <PageHeader
            eyebrow="CONNECTIONS / GITHUB / REPOSITORY"
            title={repo.fullName}
            description="以 GitHub 外部 Repository ID 为稳定身份的本地只读仓库快照；改名或转移不会创建新对象。"
            actions={(
              <ExternalLinkAnchor
                className="ui-link-button"
                href={repo.htmlUrl}
                rel="noreferrer noopener"
              >
                在 GitHub 查看仓库
              </ExternalLinkAnchor>
            )}
          />

          <div className="github-detail-badges">
            <StatusBadge tone={repo.private ? 'neutral' : 'info'}>
              {repo.private ? '私有' : '公开'}
            </StatusBadge>
            <StatusBadge tone="neutral">{repo.visibility}</StatusBadge>
            {repo.archived && <StatusBadge tone="attention">已归档</StatusBadge>}
            {repo.fork && <StatusBadge tone="neutral">Fork</StatusBadge>}
            <StatusBadge tone={sourceFreshnessTone(repo.freshness)}>
              {repo.freshness}
            </StatusBadge>
            <span className="source-status-label">{SOURCE_FRESHNESS_LABEL[repo.freshness]}</span>
          </div>

          <section className="github-detail-card" aria-labelledby="github-identity-title">
            <p className="eyebrow">IDENTITY</p>
            <h2 id="github-identity-title">稳定身份</h2>
            <p className="panel-copy">
              GitHub 外部 Repository ID 是唯一稳定身份；fullName、ownerLogin、name 与 URL 只是当前展示元数据。
            </p>
            <dl className="github-detail-facts">
              <Fact name="repositoryId" label="GitHub 外部 Repository ID（稳定身份）">
                <code>{repo.repositoryId}</code>
                <span className="github-detail-note">
                  改名、转移或 SSH / HTTPS remote 差异都不会改变这个 ID。
                </span>
              </Fact>
              <Fact name="installationId" label="installationId">
                <code>{repo.installationId}</code>
              </Fact>
              <Fact name="fullName" label="fullName">
                {repo.fullName}
              </Fact>
              <Fact name="ownerLogin" label="ownerLogin">
                {repo.ownerLogin}
              </Fact>
              <Fact name="name" label="name">
                {repo.name}
              </Fact>
              <Fact name="htmlUrl" label="htmlUrl">
                <ExternalLinkAnchor href={repo.htmlUrl} rel="noreferrer noopener">
                  {repo.htmlUrl}
                </ExternalLinkAnchor>
              </Fact>
              <Fact name="description" label="description" wide>
                {repo.description ?? '（无描述）'}
              </Fact>
              <Fact name="visibility" label="visibility / private">
                {repo.visibility} · {repo.private ? '私有' : '公开'}
              </Fact>
              <Fact name="archived" label="archived">
                {repo.archived ? '是（已归档）' : '否'}
              </Fact>
              <Fact name="fork" label="fork">
                {repo.fork ? '是（Fork）' : '否'}
              </Fact>
              <Fact name="defaultBranch" label="defaultBranch">
                {repo.defaultBranch ?? '未提供'}
              </Fact>
            </dl>
          </section>

          <section className="github-detail-card" aria-labelledby="github-source-meta-title">
            <p className="eyebrow">SOURCE METADATA</p>
            <h2 id="github-source-meta-title">来源元数据</h2>
            <p className="panel-copy">
              来自 GitHub 的时间只作来源元数据展示。updated_at 只作为来源元数据保存，不是事件发生时间；未提供时保持“未提供”。
            </p>
            <dl className="github-detail-facts">
              <Fact name="sourceCreatedAt" label="sourceCreatedAt（GitHub created_at）">
                <TimeValue value={repo.sourceCreatedAt} />
              </Fact>
              <Fact
                name="sourceUpdatedAt"
                label="sourceUpdatedAt（来源元数据 updated_at，不是事件时间）"
              >
                <TimeValue value={repo.sourceUpdatedAt} />
              </Fact>
              <Fact name="sourcePushedAt" label="sourcePushedAt（GitHub pushed_at）">
                <TimeValue value={repo.sourcePushedAt} />
              </Fact>
            </dl>
          </section>

          <section className="github-detail-card" aria-labelledby="github-sync-title">
            <p className="eyebrow">LOCAL SYNC DIAGNOSTICS</p>
            <h2 id="github-sync-title">本地同步诊断</h2>
            <p className="panel-copy">
              本地确认时间、数据鲜度与最近单仓库同步结果分别记录；同步失败不会伪造 Source Health。
            </p>
            <dl className="github-detail-facts">
              <Fact name="firstSeenAt" label="firstSeenAt（首次发现）">
                <TimeValue value={repo.firstSeenAt} empty="尚未记录" />
              </Fact>
              <Fact name="lastSyncedAt" label="lastSyncedAt（最近快照写入）">
                <TimeValue value={repo.lastSyncedAt} empty="尚未记录" />
              </Fact>
              <Fact name="lastConfirmedAt" label="lastConfirmedAt（最近成功确认）">
                <TimeValue value={repo.lastConfirmedAt} empty="尚未记录" />
              </Fact>
              <Fact name="freshness" label="数据鲜度 · FRESHNESS">
                <StatusBadge tone={sourceFreshnessTone(repo.freshness)}>
                  {repo.freshness}
                </StatusBadge>
                <span className="source-status-label">
                  {SOURCE_FRESHNESS_LABEL[repo.freshness]}
                </span>
              </Fact>
              <Fact name="lastSyncResult" label="最近单仓库同步结果 · SYNC RESULT">
                {repo.lastSyncResult ? (
                  <>
                    <StatusBadge tone={sourceSyncTone(repo.lastSyncResult)}>
                      {repo.lastSyncResult}
                    </StatusBadge>
                    <span className="source-status-label">
                      {SOURCE_SYNC_LABEL[repo.lastSyncResult]}
                    </span>
                  </>
                ) : (
                  '尚无单仓库同步结果'
                )}
              </Fact>
              <Fact name="lastSyncError" label="最近单仓库同步错误 · lastSyncError">
                {repo.lastSyncError ? (
                  <span className="source-reason">
                    {repo.lastSyncError.message}
                    <span className="source-reason-code">{repo.lastSyncError.code}</span>
                  </span>
                ) : (
                  '无'
                )}
              </Fact>
            </dl>

            {source && (
              <div className="github-detail-source-health" data-health={source.health.status}>
                <h3>GitHub 来源健康</h3>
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

            {sourceError && (
              <p className="form-message is-error" role="alert">
                无法读取 GitHub 来源状态：{sourceError}
              </p>
            )}

            <p className="github-detail-note-text">
              此页面只展示已同步的本地快照与诊断，不提供任何 GitHub 写操作或评审信息。
            </p>
          </section>
        </>
      )}
    </div>
  );
}

export default GitHubRepoDetailPage;
