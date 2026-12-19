import { useEffect, useState } from 'react';

import {
  errorMessage,
  isApiError,
  tauriApi,
  type DesktopApi,
  type GitHubConnection,
  type GitHubRepositoryCatalog,
  type GitHubRepositoryProblem,
  type GitHubSyncRepository,
} from '../api';
import { Button, StatePanel } from '../ui';
import { isoDateTime, localTimestamp } from './projectFormat';

interface GitHubRepositorySelectionProps {
  api?: DesktopApi;
  connection: GitHubConnection;
  /** Reload the parent's connection view when an API call made the auth invalid. */
  onConnectionRefresh?: () => void;
}

const AUTH_INVALID_CODES = new Set([
  'github-authorization-revoked',
  'github-reauth-required',
  'github-credential-missing',
  'github-credential-expired',
]);

function authWasInvalidated(error: unknown): boolean {
  return isApiError(error) && AUTH_INVALID_CODES.has(error.code);
}

function RepositoryProblems({ problems }: { problems: GitHubRepositoryProblem[] }) {
  if (problems.length === 0) return null;
  return (
    <section className="github-scope-problems" aria-label="GitHub 仓库诊断">
      <p className="eyebrow">ACCESS DIAGNOSTICS</p>
      <ul>
        {problems.map((problem, index) => (
          <li key={`${problem.code}-${problem.installationId ?? 'global'}-${index}`} role="alert">
            <span>{problem.message}</span>
            <code>{problem.code}</code>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function GitHubRepositorySelection({
  api = tauriApi,
  connection,
  onConnectionRefresh,
}: GitHubRepositorySelectionProps) {
  const [selected, setSelected] = useState<GitHubSyncRepository[] | null>(null);
  const [selectedError, setSelectedError] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<GitHubRepositoryCatalog | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [pickedIds, setPickedIds] = useState<string[]>([]);
  const [problems, setProblems] = useState<GitHubRepositoryProblem[]>([]);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const connected = connection.state === 'CONNECTED';

  async function loadSelected() {
    setSelectedError(null);
    try {
      setSelected(await api.listGithubSyncRepositories());
    } catch (error) {
      setSelectedError(errorMessage(error));
    }
  }

  async function loadCatalog() {
    if (connection.state !== 'CONNECTED') {
      setCatalog(null);
      setCatalogError(null);
      setCatalogLoading(false);
      setProblems([]);
      setPickedIds([]);
      return;
    }
    setCatalogLoading(true);
    setCatalogError(null);
    setPickedIds([]);
    try {
      const next = await api.listGithubAvailableRepositories();
      setCatalog(next);
      setProblems(next.problems);
      setCatalogError(null);
    } catch (error) {
      setCatalog(null);
      setProblems([]);
      setCatalogError(errorMessage(error));
      if (authWasInvalidated(error)) onConnectionRefresh?.();
    } finally {
      setCatalogLoading(false);
    }
  }

  useEffect(() => {
    void loadSelected();
    // The API object is the boundary for this mount; explicit remove/add calls update selected.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);

  useEffect(() => {
    if (connection.state === 'CONNECTED') {
      void loadCatalog();
    } else {
      // Keep the local selection visible; never fetch the network catalog while
      // disconnected or requiring reauthorization.
      setCatalog(null);
      setCatalogError(null);
      setCatalogLoading(false);
      setProblems([]);
      setPickedIds([]);
    }
    // Reload the catalog whenever the account moves into CONNECTED.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, connection.state]);

  function togglePicked(repositoryId: string, checked: boolean) {
    setPickedIds((current) =>
      checked
        ? current.includes(repositoryId)
          ? current
          : [...current, repositoryId]
        : current.filter((id) => id !== repositoryId),
    );
  }

  async function addPicked() {
    if (pickedIds.length === 0 || busy) return;
    setBusy(true);
    setActionError(null);
    setNotice(null);
    try {
      const beforeIds = new Set((selected ?? []).map((repository) => repository.repositoryId));
      const result = await api.addGithubSyncRepositories(pickedIds);
      setSelected(result.selected);
      setProblems(result.problems);
      setPickedIds([]);
      const added = result.selected.filter(
        (repository) => !beforeIds.has(repository.repositoryId),
      ).length;
      setNotice(added > 0 ? `已加入 ${added} 个同步仓库。` : '没有仓库被加入同步范围。');
    } catch (error) {
      setActionError(errorMessage(error));
      if (authWasInvalidated(error)) onConnectionRefresh?.();
    } finally {
      setBusy(false);
    }
  }

  async function removeRepository(repository: GitHubSyncRepository) {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    setNotice(null);
    try {
      const next = await api.removeGithubSyncRepositories([repository.repositoryId]);
      setSelected(next);
      setPickedIds((current) => current.filter((id) => id !== repository.repositoryId));
      setNotice(`已从同步范围移除 ${repository.fullName}；历史数据保留。`);
    } catch (error) {
      setActionError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  const selectedIds = new Set((selected ?? []).map((repository) => repository.repositoryId));
  const availableIds = catalog
    ? new Set(catalog.available.map((repository) => repository.repositoryId))
    : null;
  const availableToPick = (catalog?.available ?? []).filter(
    (repository) => !selectedIds.has(repository.repositoryId),
  );

  return (
    <section
      className="github-repository-section"
      aria-labelledby="github-repository-title"
      aria-busy={catalogLoading || busy}
    >
      <div className="github-scope-heading">
        <div>
          <p className="eyebrow">GITHUB SYNC SCOPE</p>
          <h3 id="github-repository-title">同步仓库范围</h3>
          <p className="panel-copy">
            只有你明确加入、且当前 App 安装且账号可访问的仓库才会成为同步目标；初始范围为空。
            DevDesk 不会修改 GitHub 上的 App 安装范围或仓库权限。
          </p>
        </div>
        {connected && (
          <Button
            variant="quiet"
            onClick={() => { void loadCatalog(); }}
            disabled={catalogLoading || busy}
          >
            {catalogLoading ? '正在读取可用仓库…' : '刷新可用仓库'}
          </Button>
        )}
      </div>

      {!connected && (
        <p className="github-scope-paused" role="status">
          GitHub 未连接或需要重新授权，后台同步已暂停；已选范围仍保留，重新授权后可继续。
          你可以移除范围，历史数据不会被删除。
        </p>
      )}

      {selectedError && (
        <StatePanel
          kind="error"
          title="无法读取已选同步范围"
          description={selectedError}
          action={(
            <Button onClick={() => { void loadSelected(); }}>
              重试读取已选范围
            </Button>
          )}
        />
      )}

      {selected === null && !selectedError && (
        <StatePanel
          kind="loading"
          title="正在读取已选同步范围…"
          description="读取本地保存的显式选择；不会自动加入任何仓库。"
        />
      )}

      {selected !== null && (
        <section className="github-scope-block" aria-labelledby="github-selected-title">
          <h4 id="github-selected-title">已选同步范围（{selected.length}）</h4>
          {selected.length === 0 ? (
            <p className="source-empty">尚未选择任何同步仓库。</p>
          ) : (
            <ul className="github-selected-list">
              {selected.map((repository) => {
                const missingFromCatalog = availableIds !== null && !availableIds.has(repository.repositoryId);
                return (
                  <li key={repository.repositoryId} className="github-selected-row">
                    <div className="github-repository-main">
                      <span className="github-repository-name">{repository.fullName}</span>
                      <span className="github-repository-meta">
                        {repository.private ? '私有' : '公开'} · 选择于{' '}
                        <time dateTime={isoDateTime(repository.selectedAt)}>
                          {localTimestamp(repository.selectedAt)}
                        </time>
                      </span>
                      {missingFromCatalog && (
                        <span className="source-reason">
                          当前未出现在可访问仓库列表中，可能需要检查 App 安装、仓库权限或组织审批。
                        </span>
                      )}
                    </div>
                    <Button
                      variant="quiet"
                      aria-label={`移除 ${repository.fullName}`}
                      disabled={busy}
                      onClick={() => { void removeRepository(repository); }}
                    >
                      移除
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {actionError && (
        <p className="form-message is-error" role="alert">
          {actionError}
        </p>
      )}
      {notice && (
        <p className="form-message is-saved" role="status">
          {notice}
        </p>
      )}

      {connected && (
        <section className="github-scope-block" aria-labelledby="github-available-title">
          <h4 id="github-available-title">可选择的仓库</h4>
          {catalogLoading && catalog === null && (
            <StatePanel
              kind="loading"
              title="正在读取可访问仓库…"
              description="通过只读 GitHub API 读取 App 安装且当前账号可访问的仓库；不会自动选择。"
            />
          )}
          {catalogError && (
            <StatePanel
              kind="error"
              title="无法读取可选择的 GitHub 仓库"
              description={catalogError}
              action={<Button onClick={() => { void loadCatalog(); }}>重试读取可用仓库</Button>}
            />
          )}
          {catalog && (
            <>
              {catalog.available.length === 0 && (
                <p className="source-empty">
                  未发现 App 已安装且当前账号可访问的仓库。请到 GitHub 检查 App 安装范围、仓库访问权限或组织审批，然后刷新。
                </p>
              )}
              {availableToPick.length > 0 && (
                <ul className="github-available-list">
                  {availableToPick.map((repository) => (
                    <li key={repository.repositoryId} className="github-available-row">
                      <label className="github-repository-pick">
                        <input
                          type="checkbox"
                          checked={pickedIds.includes(repository.repositoryId)}
                          disabled={busy}
                          aria-label={`选择 ${repository.fullName}`}
                          onChange={(event) => {
                            togglePicked(repository.repositoryId, event.target.checked);
                          }}
                        />
                        <span className="github-repository-name">{repository.fullName}</span>
                      </label>
                      <span className="github-repository-meta">
                        {repository.private ? '私有' : '公开'} · 安装 {repository.installationId}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {availableToPick.length === 0 && catalog.available.length > 0 && (
                <p className="source-empty">当前可访问的仓库都已加入同步范围。</p>
              )}
              <div className="github-scope-actions">
                <Button
                  onClick={() => { void addPicked(); }}
                  disabled={pickedIds.length === 0 || busy}
                >
                  {busy
                    ? '正在处理…'
                    : `将选中的 ${pickedIds.length} 个仓库加入同步`}
                </Button>
              </div>
              <RepositoryProblems problems={problems} />
              <p className="source-time">
                目录读取于{' '}
                <time dateTime={isoDateTime(catalog.fetchedAt)}>
                  {localTimestamp(catalog.fetchedAt)}
                </time>
                。可见但未选中的仓库不会进入后续 Repo／PR／Issue 同步计划。
              </p>
            </>
          )}
        </section>
      )}
    </section>
  );
}
