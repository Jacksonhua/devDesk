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
  /** The parent overview may use the changed sync scope. */
  onChanged?: () => void;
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
  onChanged,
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
      setNotice(
        added > 0
          ? `已把 ${added} 个仓库加入 DevDesk 的读取列表。`
          : '没有仓库加入 DevDesk 的读取列表。',
      );
      onChanged?.();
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
      setNotice(`已从 DevDesk 的读取列表移除 ${repository.fullName}；历史数据保留。`);
      onChanged?.();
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
          <p className="eyebrow">GITHUB REPOSITORY ACCESS</p>
          <h3 id="github-repository-title">DevDesk 可以读取的仓库</h3>
          <p className="panel-copy">
            这里是你允许 GitHub App `DevDesk-Jacksonhua` 只读的仓库。只有加入读取列表的仓库，
            DevDesk 才会读取它的资料；DevDesk 不会修改 GitHub 上的仓库访问范围。
          </p>
        </div>
        {connected && (
          <Button
            variant="quiet"
            onClick={() => { void loadCatalog(); }}
            disabled={catalogLoading || busy}
          >
            {catalogLoading ? '正在检查 DevDesk 可以读取的仓库…' : '重新检查'}
          </Button>
        )}
      </div>

      {!connected && (
        <p className="github-scope-paused" role="status">
          DevDesk 现在读不到你的 GitHub 仓库；需要重新登录 GitHub 并允许 DevDesk 后才能继续读取。
          已加入读取列表的仓库和历史数据仍保留，你也可以移除读取列表中的仓库。
        </p>
      )}

      {selectedError && (
        <StatePanel
          kind="error"
          title="无法读取 DevDesk 的仓库列表"
          description={selectedError}
          action={(
            <Button onClick={() => { void loadSelected(); }}>
              重试读取仓库列表
            </Button>
          )}
        />
      )}

      {selected === null && !selectedError && (
        <StatePanel
          kind="loading"
          title="正在读取 DevDesk 的仓库列表…"
          description="读取 DevDesk 保存的仓库列表；不会自动扩大 GitHub App 的仓库访问范围。"
        />
      )}

      {selected !== null && (
        <section className="github-scope-block" aria-labelledby="github-selected-title">
          <h4 id="github-selected-title">已加入读取列表（{selected.length}）</h4>
          {selected.length === 0 ? (
            <p className="source-empty">还没有仓库加入 DevDesk 的读取列表。</p>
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
                          当前未出现在可读取的仓库中，可能需要到 GitHub 检查 GitHub App
                          `DevDesk-Jacksonhua` 的安装、仓库访问范围或组织审批。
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
          <h4 id="github-available-title">可以加入读取列表的仓库</h4>
          {catalogLoading && catalog === null && (
            <StatePanel
              kind="loading"
              title="正在检查 DevDesk 可以读取的仓库…"
              description="通过只读 GitHub API 读取你允许 GitHub App `DevDesk-Jacksonhua` 读取的仓库；不会自动加入读取列表。"
            />
          )}
          {catalogError && (
            <StatePanel
              kind="error"
              title="无法检查 DevDesk 可以读取的 GitHub 仓库"
              description={catalogError}
              action={<Button onClick={() => { void loadCatalog(); }}>重试检查</Button>}
            />
          )}
          {catalog && (
            <>
              {catalog.available.length === 0 && (
                <p className="source-empty">
                  还没有在 GitHub 上允许 DevDesk 读取的仓库。请到 GitHub 允许 GitHub App
                  `DevDesk-Jacksonhua` 读取这个仓库，然后重新检查。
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
                <p className="source-empty">DevDesk 可以读取的仓库都已加入读取列表。</p>
              )}
              <div className="github-scope-actions">
                <Button
                  onClick={() => { void addPicked(); }}
                  disabled={pickedIds.length === 0 || busy}
                >
                  {busy
                    ? '正在处理…'
                    : `将选中的 ${pickedIds.length} 个仓库加入读取列表`}
                </Button>
              </div>
              <RepositoryProblems problems={problems} />
              <p className="source-time">
                检查于{' '}
                <time dateTime={isoDateTime(catalog.fetchedAt)}>
                  {localTimestamp(catalog.fetchedAt)}
                </time>
                。未加入读取列表的仓库，DevDesk 不会读取它的资料和 Pull Request／Issue。
              </p>
            </>
          )}
        </section>
      )}
    </section>
  );
}
