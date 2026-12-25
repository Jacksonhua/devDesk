import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, ChevronDown, Settings2 } from 'lucide-react';

import {
  errorMessage,
  type DesktopApi,
  type GitHubConnection,
  type GitHubRepo,
  type GitHubRepositoryCatalog,
  type Project,
  type Source,
} from '../api';
import { Button, StatusBadge, type BadgeTone } from '../ui';
import { GitHubConnectionPanel } from './GitHubConnectionPanel';
import {
  attentionRepositories,
  countLinkedGithubRepositories,
} from './settingsModel';
import {
  findGithubSource,
  SOURCE_FRESHNESS_LABEL,
  SOURCE_SYNC_LABEL,
  sourceFreshnessTone,
  sourceSyncTone,
} from './sourceFormat';
import { isoDateTime, localTimestamp } from './projectFormat';

interface SettingsGitHubSectionProps {
  api: DesktopApi;
  connection: GitHubConnection | null;
  connectionError: string | null;
  sources: Source[] | null;
  sourcesError: string | null;
  githubRepos: GitHubRepo[] | null;
  githubReposError: string | null;
  catalog: GitHubRepositoryCatalog | null;
  catalogError: string | null;
  catalogLoading: boolean;
  projects: Project[] | null;
  projectsError: string | null;
  highlighted: boolean;
  openManagementOnMount?: boolean;
  onRefresh: () => void | Promise<void>;
  onSourceUpdated: (source: Source) => void;
}

function connectionBadge(connection: GitHubConnection | null, error: string | null): {
  tone: BadgeTone;
  label: string;
} {
  if (connection === null) {
    return { tone: 'neutral', label: error ? '连接状态不可用' : '正在读取连接状态…' };
  }
  if (connection.state === 'CONNECTED') {
    return connection.needsRefresh
      ? { tone: 'attention', label: 'GitHub 已连接 · 待刷新令牌' }
      : { tone: 'success', label: 'GitHub 已连接' };
  }
  if (connection.state === 'REAUTH_REQUIRED') {
    return { tone: 'attention', label: 'GitHub 需要重新授权' };
  }
  return { tone: 'neutral', label: '未连接 GitHub' };
}

function authorizationLabel(connection: GitHubConnection | null): string {
  if (connection === null) return '—';
  if (connection.state === 'DISCONNECTED') return '尚未授权';
  if (connection.state === 'REAUTH_REQUIRED') return '需要重新授权';
  if (connection.needsRefresh) return '访问令牌需要刷新';
  return '授权有效';
}

function installLabel(
  connection: GitHubConnection | null,
  catalog: GitHubRepositoryCatalog | null,
  catalogError: string | null,
  catalogLoading: boolean,
): string {
  if (connection === null) return '—';
  if (connection.state !== 'CONNECTED') return '连接后检查';
  if (catalogError) return '无法确认';
  if (catalogLoading && catalog === null) return '检查中…';
  if (catalog === null) return '尚未检查';
  const installations = new Set(catalog.available.map((repo) => repo.installationId)).size;
  if (catalog.problems.length > 0) {
    return installations > 0 ? '已安装 · 部分连接需关注' : '安装状态需要关注';
  }
  return installations > 0 ? '已安装' : '未检测到可访问仓库';
}

function currentAccountLabel(
  connection: GitHubConnection | null,
  catalog: GitHubRepositoryCatalog | null,
  catalogError: string | null,
  catalogLoading: boolean,
): string {
  if (connection?.state !== 'CONNECTED') return '—';
  const login = catalog?.viewerLogin?.trim();
  if (login) return `@${login}`;
  if (catalogError) return '暂时不可用';
  if (catalogLoading && catalog === null) return '读取中…';
  return '暂不可用';
}

function repositorySummary(
  repos: GitHubRepo[] | null,
  reposError: string | null,
  source: Source | null,
  total: number,
  errorCount: number,
  staleCount: number,
): { value: string; detail: string | null } {
  if (repos === null) {
    return { value: reposError ? '暂时不可用' : '正在读取…', detail: null };
  }
  if (source !== null && !source.enabled) {
    return { value: '数据源已停用', detail: '启用 GitHub 数据源后继续报告仓库状态' };
  }
  if (total > 0) {
    const parts: string[] = [];
    if (errorCount > 0) parts.push(`采集异常 ${errorCount}`);
    if (staleCount > 0) parts.push(`数据过期 ${staleCount}`);
    return { value: `${total} 个需关注`, detail: parts.join(' · ') };
  }
  if (repos.length === 0) return { value: '尚无仓库数据', detail: null };
  return { value: '暂无需要关注的仓库', detail: null };
}

export function SettingsGitHubSection({
  api,
  connection,
  connectionError,
  sources,
  sourcesError,
  githubRepos,
  githubReposError,
  catalog,
  catalogError,
  catalogLoading,
  projects,
  projectsError,
  highlighted,
  openManagementOnMount = false,
  onRefresh,
  onSourceUpdated,
}: SettingsGitHubSectionProps) {
  const [managementOpen, setManagementOpen] = useState(openManagementOnMount);
  const [sourceBusy, setSourceBusy] = useState(false);
  const [sourceError, setSourceError] = useState<string | null>(null);

  useEffect(() => {
    if (openManagementOnMount) setManagementOpen(true);
  }, [openManagementOnMount]);

  const githubSource = sources === null ? null : findGithubSource([...sources]);
  const connected = connection?.state === 'CONNECTED';
  const badge = connectionBadge(connection, connectionError);
  const hasCatalogError =
    connection !== null &&
    connection.state === 'CONNECTED' &&
    catalogError !== null;
  const authorizedValue =
    connection === null
      ? '—'
      : connection.state !== 'CONNECTED'
        ? '连接后读取'
        : hasCatalogError
          ? '暂时不可用'
          : catalogLoading
            ? '读取中…'
            : catalog !== null
              ? String(catalog.available.length)
              : '尚未读取';
  const linkedValue =
    projects === null
      ? projectsError
        ? '暂时不可用'
        : '读取中…'
      : String(countLinkedGithubRepositories(projects));
  const repoAttention =
    githubRepos === null ? null : attentionRepositories(githubRepos);
  const repoSummary = repositorySummary(
    githubRepos,
    githubReposError,
    githubSource,
    repoAttention?.total ?? 0,
    repoAttention?.errorCount ?? 0,
    repoAttention?.staleCount ?? 0,
  );
  const showAttention =
    repoAttention !== null &&
    repoAttention.total > 0 &&
    (githubSource === null || githubSource.enabled);

  let syncLabel = sources === null ? (sourcesError ? '无法读取' : '正在读取…') : '尚未初始化';
  let syncTone: BadgeTone = 'neutral';
  if (sources !== null && githubSource !== null) {
    if (!githubSource.enabled) {
      syncLabel = '已停用';
    } else if (!githubSource.latestSync) {
      syncLabel = '尚未同步';
    } else {
      syncLabel = SOURCE_SYNC_LABEL[githubSource.latestSync.result];
      syncTone = sourceSyncTone(githubSource.latestSync.result);
    }
  }

  async function toggleGithubSource(enabled: boolean) {
    if (githubSource === null || sourceBusy) return;
    setSourceBusy(true);
    setSourceError(null);
    try {
      const updated = await api.setSourceEnabled(githubSource.id, enabled);
      onSourceUpdated(updated);
    } catch (error) {
      setSourceError(errorMessage(error));
    } finally {
      setSourceBusy(false);
    }
  }

  const errors = [
    sourcesError ? `无法读取 GitHub 数据源：${sourcesError}` : null,
    connectionError ? `无法读取 GitHub 连接状态：${connectionError}` : null,
    githubReposError ? `无法读取 GitHub 仓库数据：${githubReposError}` : null,
    projectsError ? `无法读取已关联项目：${projectsError}` : null,
    hasCatalogError ? `无法读取 GitHub App 可访问仓库：${catalogError}` : null,
  ].filter((message): message is string => message !== null);

  const manageLabel = connected
    ? '管理 GitHub 连接与同步范围'
    : connection?.state === 'REAUTH_REQUIRED'
      ? '重新授权 GitHub 或管理同步范围'
      : '连接 GitHub 或管理同步范围';

  return (
    <section
      id="settings-github-section"
      className={`settings-card settings-github-section${highlighted ? ' is-target' : ''}`}
      aria-labelledby="settings-github-title"
      tabIndex={-1}
    >
      <header className="settings-section-head">
        <div>
          <p className="settings-section-kicker">GitHub</p>
          <h2 id="settings-github-title">GitHub 连接与数据</h2>
        </div>
        <Link className="quiet-link settings-section-link" to="/github">
          打开 GitHub
          <ArrowRight size={13} strokeWidth={1.8} aria-hidden="true" />
        </Link>
      </header>

      {connectionError && (
        <p className="form-message is-error" role="alert">
          无法读取 GitHub 连接状态：{connectionError}
        </p>
      )}

      <div className="settings-github-status-columns">
        <section className="settings-github-status-block" aria-labelledby="settings-github-account-title">
          <h3 id="settings-github-account-title">账号与授权</h3>
          <p className="settings-github-status-line">
            <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
          </p>
          <dl className="settings-facts">
            <div>
              <dt>当前账号</dt>
              <dd>{currentAccountLabel(connection, catalog, catalogError, catalogLoading)}</dd>
            </div>
            <div>
              <dt>GitHub App</dt>
              <dd>{installLabel(connection, catalog, catalogError, catalogLoading)}</dd>
            </div>
            <div>
              <dt>授权状态</dt>
              <dd className={connected && !connection?.needsRefresh ? '' : 'is-muted'}>
                {authorizationLabel(connection)}
              </dd>
            </div>
          </dl>
          {!connected && connection !== null && (
            <Button variant="quiet" onClick={() => setManagementOpen(true)}>
              {connection.state === 'REAUTH_REQUIRED' ? '重新授权 GitHub' : '连接 GitHub'}
            </Button>
          )}
        </section>

        <section className="settings-github-status-block" aria-labelledby="settings-github-sync-title">
          <h3 id="settings-github-sync-title">数据同步</h3>
          <p className="settings-github-status-line">
            <StatusBadge tone={syncTone}>{syncLabel}</StatusBadge>
            {githubSource !== null && (
              <span className="settings-freshness-text">
                数据鲜度：{SOURCE_FRESHNESS_LABEL[githubSource.freshness]}
              </span>
            )}
          </p>
          <dl className="settings-facts">
            <div>
              <dt>最近同步</dt>
              <dd>
                {githubSource?.latestSync ? (
                  <time dateTime={isoDateTime(githubSource.latestSync.finishedAt)}>
                    {localTimestamp(githubSource.latestSync.finishedAt)}
                  </time>
                ) : '尚无同步记录'}
              </dd>
            </div>
            <div>
              <dt>最近成功确认</dt>
              <dd>
                {githubSource?.lastSuccessAt != null ? (
                  <time dateTime={isoDateTime(githubSource.lastSuccessAt)}>
                    {localTimestamp(githubSource.lastSuccessAt)}
                  </time>
                ) : '尚无成功确认'}
              </dd>
            </div>
          </dl>
          {githubSource !== null && (
            <label className="source-toggle settings-github-source-toggle">
              <input
                type="checkbox"
                checked={githubSource.enabled}
                disabled={sourceBusy}
                aria-label="启用 GitHub 数据源"
                onChange={(event) => { void toggleGithubSource(event.target.checked); }}
              />
              <span>{githubSource.enabled ? 'GitHub 数据源已启用' : 'GitHub 数据源已停用'}</span>
            </label>
          )}
          {sourceError && (
            <p className="form-message is-error" role="alert">{sourceError}</p>
          )}
        </section>
      </div>

      <div className="settings-github-counts" aria-label="GitHub 仓库概况">
        <div className="settings-github-count">
          <span className="settings-count-label">已授权仓库</span>
          <strong>{authorizedValue}</strong>
          <span className="settings-count-note">
            {connected ? 'GitHub App 当前允许读取的仓库' : '连接 GitHub 后读取真实数量'}
          </span>
        </div>
        <div className="settings-github-count">
          <span className="settings-count-label">已关联项目</span>
          <strong>{linkedValue}</strong>
          <span className="settings-count-note">已与本地 Project 建立关联的 GitHub 仓库</span>
        </div>
        <div className="settings-github-count settings-github-count-status">
          <span className="settings-count-label">仓库数据</span>
          <strong>{repoSummary.value}</strong>
          <span className="settings-count-note">
            {repoSummary.detail ?? '采集异常优先于数据过期'}
          </span>
        </div>
      </div>

      {errors.length > 0 && (
        <div className="settings-inline-errors">
          {errors.map((message) => (
            <p key={message} className="form-message is-error" role="alert">{message}</p>
          ))}
          <Button variant="quiet" onClick={() => { void onRefresh(); }}>
            重新读取 GitHub 状态
          </Button>
        </div>
      )}

      {githubSource !== null && !githubSource.enabled && repoAttention !== null && repoAttention.total > 0 && (
        <p className="settings-source-paused" role="status">
          GitHub 数据源已停用；下方不再列出需要关注的仓库，启用后再继续报告。
        </p>
      )}

      {showAttention && repoAttention !== null && (
        <section className="settings-repo-attention" aria-labelledby="settings-github-attention-title">
          <div className="settings-attention-head">
            <h3 id="settings-github-attention-title">需要关注的仓库</h3>
            <span>{repoAttention.total} 个</span>
          </div>
          <ul className="settings-repo-list">
            {repoAttention.items.map((item) => (
              <li key={item.repo.repositoryId}>
                <span className="settings-repo-name">{item.repo.fullName}</span>
                <StatusBadge tone="attention">{item.label}</StatusBadge>
                <span className="settings-repo-detail">
                  {item.kind === 'stale' ? (
                    <>
                      最近确认{' '}
                      <time dateTime={isoDateTime(item.repo.lastConfirmedAt)}>
                        {localTimestamp(item.repo.lastConfirmedAt)}
                      </time>
                    </>
                  ) : item.detail}
                </span>
                <Link
                  className="quiet-link settings-repo-link"
                  to={`/github/${item.repo.repositoryId}`}
                  aria-label={`查看 ${item.repo.fullName} 的仓库详情`}
                >
                  查看仓库
                  <ArrowRight size={12} strokeWidth={1.8} aria-hidden="true" />
                </Link>
              </li>
            ))}
          </ul>
          {repoAttention.hiddenCount > 0 && (
            <Link className="quiet-link settings-repo-overflow" to="/github">
              另有 {repoAttention.hiddenCount} 个，在 GitHub 中查看
              <ArrowRight size={13} strokeWidth={1.8} aria-hidden="true" />
            </Link>
          )}
        </section>
      )}

      <div className="settings-github-management">
        <button
          type="button"
          className="settings-disclosure-button"
          aria-expanded={managementOpen}
          aria-controls="settings-github-management"
          onClick={() => setManagementOpen((current) => !current)}
        >
          <Settings2 size={15} strokeWidth={1.8} aria-hidden="true" />
          <span>{manageLabel}</span>
          <ChevronDown
            size={15}
            strokeWidth={1.8}
            aria-hidden="true"
            className={managementOpen ? 'is-open' : ''}
          />
        </button>
        {managementOpen && (
          <div id="settings-github-management" className="settings-github-management-body">
            <GitHubConnectionPanel
              api={api}
              onChanged={() => { void onRefresh(); }}
            />
          </div>
        )}
      </div>
    </section>
  );
}
