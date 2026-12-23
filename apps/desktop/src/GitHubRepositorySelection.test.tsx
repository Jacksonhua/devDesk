import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type {
  DesktopApi,
  GitHubAvailableRepository,
  GitHubConnection,
  GitHubRepositoryCatalog,
  GitHubRepositoryProblem,
  GitHubSyncRepository,
} from './api';
import { GitHubRepositorySelection } from './pages/GitHubRepositorySelection';

const T0 = 1_797_610_000_000;

const connected: GitHubConnection = {
  state: 'CONNECTED',
  connectedAt: T0,
  accessExpiresAt: T0 + 28_800_000,
  refreshExpiresAt: T0 + 15_897_600_000,
  lastRefreshedAt: null,
  lastError: null,
  needsRefresh: false,
};

function available(
  repositoryId: string,
  owner: string,
  name: string,
  overrides: Partial<GitHubAvailableRepository> = {},
): GitHubAvailableRepository {
  return {
    repositoryId,
    installationId: '101',
    ownerLogin: owner,
    name,
    fullName: `${owner}/${name}`,
    htmlUrl: `https://github.com/${owner}/${name}`,
    private: false,
    ...overrides,
  };
}

function selected(
  repository: GitHubAvailableRepository,
  selectedAt = T0 - 1_000,
): GitHubSyncRepository {
  return { ...repository, selectedAt };
}

function catalog(
  repos: GitHubAvailableRepository[],
  problems: GitHubRepositoryProblem[] = [],
): GitHubRepositoryCatalog {
  return { available: repos, problems, fetchedAt: T0 };
}

function problem(
  code: string,
  message: string,
  installationId: string | null = null,
): GitHubRepositoryProblem {
  return { code, message, installationId };
}

function makeApi(overrides: Partial<DesktopApi> = {}): DesktopApi {
  return {
    listGithubSyncRepositories: vi.fn().mockResolvedValue([]),
    listGithubAvailableRepositories: vi.fn().mockResolvedValue(catalog([])),
    addGithubSyncRepositories: vi.fn().mockResolvedValue({ selected: [], problems: [] }),
    removeGithubSyncRepositories: vi.fn().mockResolvedValue([]),
    listGithubPullRequests: vi.fn().mockResolvedValue({ pullRequests: [], latestSync: null }),
    getGithubPullRequest: vi.fn(),
    syncGithubPullRequests: vi.fn(),
    listGithubIssues: vi.fn().mockResolvedValue({ issues: [], latestSync: null }),
    getGithubIssue: vi.fn(),
    syncGithubIssues: vi.fn(),
    ...overrides,
  } as unknown as DesktopApi;
}

const alpha = available('101', 'acme', 'alpha');
const beta = available('102', 'acme', 'beta', { private: true });
const gamma = available('103', 'acme', 'gamma');
const delta = available('104', 'other', 'delta');

describe('GitHubRepositorySelection', () => {
  it('shows retained local selections while disconnected without fetching the catalog', async () => {
    const listGithubAvailableRepositories = vi.fn();
    const api = makeApi({
      listGithubSyncRepositories: vi.fn().mockResolvedValue([selected(alpha)]),
      listGithubAvailableRepositories,
    });
    render(
      <GitHubRepositorySelection api={api} connection={{ ...connected, state: 'DISCONNECTED' }} />,
    );

    expect(await screen.findByText('acme/alpha')).toBeTruthy();
    expect(screen.getByText('已加入读取列表（1）')).toBeTruthy();
    expect(screen.getByText(/DevDesk 现在读不到你的 GitHub 仓库/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '移除 acme/alpha' })).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(listGithubAvailableRepositories).not.toHaveBeenCalled();
  });

  it('starts with an empty selection and never auto-selects visible repositories', async () => {
    const api = makeApi({
      listGithubAvailableRepositories: vi.fn().mockResolvedValue(catalog([alpha, beta, gamma])),
    });
    render(<GitHubRepositorySelection api={api} connection={connected} />);

    expect(await screen.findByText('已加入读取列表（0）')).toBeTruthy();
    expect(screen.getByText('还没有仓库加入 DevDesk 的读取列表。')).toBeTruthy();
    const checkboxes = await screen.findAllByRole('checkbox');
    expect(checkboxes).toHaveLength(3);
    for (const checkbox of checkboxes) {
      expect((checkbox as HTMLInputElement).checked).toBe(false);
    }
    expect(
      (screen.getByRole('button', { name: '将选中的 0 个仓库加入读取列表' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(api.addGithubSyncRepositories).not.toHaveBeenCalled();
  });

  it('adds a checked batch through one explicit IPC call and removes it from available choices', async () => {
    const addGithubSyncRepositories = vi.fn().mockResolvedValue({
      selected: [selected(alpha), selected(beta)],
      problems: [],
    });
    const api = makeApi({
      listGithubAvailableRepositories: vi.fn().mockResolvedValue(catalog([alpha, beta, gamma])),
      addGithubSyncRepositories,
    });
    render(<GitHubRepositorySelection api={api} connection={connected} />);

    await screen.findByText('已加入读取列表（0）');
    await screen.findByRole('checkbox', { name: '选择 acme/alpha' });
    fireEvent.click(screen.getByRole('checkbox', { name: '选择 acme/alpha' }));
    fireEvent.click(screen.getByRole('checkbox', { name: '选择 acme/beta' }));
    const addButton = screen.getByRole('button', { name: '将选中的 2 个仓库加入读取列表' });
    fireEvent.click(addButton);

    await waitFor(() => expect(addGithubSyncRepositories).toHaveBeenCalledTimes(1));
    expect(addGithubSyncRepositories).toHaveBeenCalledWith(['101', '102']);
    expect(await screen.findByText('已把 2 个仓库加入 DevDesk 的读取列表。')).toBeTruthy();
    expect(screen.getByText('已加入读取列表（2）')).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: '选择 acme/alpha' })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: '选择 acme/beta' })).toBeNull();
    expect(screen.getByRole('checkbox', { name: '选择 acme/gamma' })).toBeTruthy();
  });

  it('removes a selected scope locally, restores it to available choices, and allows idempotent reselect', async () => {
    const removeGithubSyncRepositories = vi.fn().mockResolvedValue([]);
    const addGithubSyncRepositories = vi.fn().mockResolvedValue({
      selected: [selected(alpha, T0 + 5_000)],
      problems: [],
    });
    const api = makeApi({
      listGithubSyncRepositories: vi.fn().mockResolvedValue([selected(alpha)]),
      listGithubAvailableRepositories: vi.fn().mockResolvedValue(catalog([alpha, beta])),
      removeGithubSyncRepositories,
      addGithubSyncRepositories,
    });
    render(<GitHubRepositorySelection api={api} connection={connected} />);

    expect(await screen.findByText('已加入读取列表（1）')).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: '选择 acme/alpha' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '移除 acme/alpha' }));

    await waitFor(() => expect(removeGithubSyncRepositories).toHaveBeenCalledWith(['101']));
    expect(await screen.findByText(/已从 DevDesk 的读取列表移除 acme\/alpha；历史数据保留/)).toBeTruthy();
    expect(screen.getByText('已加入读取列表（0）')).toBeTruthy();
    const alphaCheckbox = await screen.findByRole('checkbox', { name: '选择 acme/alpha' });
    fireEvent.click(alphaCheckbox);
    fireEvent.click(screen.getByRole('button', { name: '将选中的 1 个仓库加入读取列表' }));
    await waitFor(() => expect(addGithubSyncRepositories).toHaveBeenCalledWith(['101']));
    expect(await screen.findByText('已加入读取列表（1）')).toBeTruthy();
  });

  it('surfaces installation and approval problems while keeping usable choices selectable', async () => {
    const blocked = problem(
      'github-installation-access-blocked',
      'org-x 的 GitHub App 安装当前不可访问：可能仍在等待组织批准、权限不足或安装受限。请在 GitHub 检查 App 安装与组织审批后重试。',
      '202',
    );
    const api = makeApi({
      listGithubAvailableRepositories: vi
        .fn()
        .mockResolvedValue(catalog([alpha], [blocked])),
    });
    render(<GitHubRepositorySelection api={api} connection={connected} />);

    expect(await screen.findByText(/可能仍在等待组织批准/)).toBeTruthy();
    expect(screen.getByText('github-installation-access-blocked')).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: '选择 acme/alpha' })).toBeTruthy();
    expect(screen.getByText('已加入读取列表（0）')).toBeTruthy();
    expect(api.addGithubSyncRepositories).not.toHaveBeenCalled();
  });

  it('shows a retryable catalog error and reloads on explicit retry', async () => {
    const listGithubAvailableRepositories = vi
      .fn()
      .mockRejectedValueOnce(new Error('GitHub 网络请求失败，请稍后重试。'))
      .mockResolvedValueOnce(catalog([alpha]));
    const api = makeApi({ listGithubAvailableRepositories });
    render(<GitHubRepositorySelection api={api} connection={connected} />);

    expect(await screen.findByText('无法检查 DevDesk 可以读取的 GitHub 仓库')).toBeTruthy();
    expect(screen.getByText('GitHub 网络请求失败，请稍后重试。')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '重试检查' }));
    expect(await screen.findByRole('checkbox', { name: '选择 acme/alpha' })).toBeTruthy();
    expect(listGithubAvailableRepositories).toHaveBeenCalledTimes(2);
  });

  it('asks the parent to refresh the connection when the API reports revoked authorization', async () => {
    const onConnectionRefresh = vi.fn();
    const listGithubAvailableRepositories = vi.fn().mockRejectedValue({
      code: 'github-authorization-revoked',
      message: 'GitHub 授权已失效，请重新授权。',
    });
    const api = makeApi({ listGithubAvailableRepositories });
    render(
      <GitHubRepositorySelection
        api={api}
        connection={connected}
        onConnectionRefresh={onConnectionRefresh}
      />,
    );

    expect(await screen.findByText('GitHub 授权已失效，请重新授权。')).toBeTruthy();
    expect(onConnectionRefresh).toHaveBeenCalledOnce();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('shows add-result problems without pretending unavailable repositories were added', async () => {
    const addGithubSyncRepositories = vi.fn().mockResolvedValue({
      selected: [],
      problems: [
        problem(
          'github-repository-not-available',
          '该仓库不在当前 App 安装且你可访问的仓库中，未加入同步。请在 GitHub 检查 App 安装、仓库访问权限或组织审批后重试。',
        ),
      ],
    });
    const api = makeApi({
      listGithubAvailableRepositories: vi.fn().mockResolvedValue(catalog([alpha, beta])),
      addGithubSyncRepositories,
    });
    render(<GitHubRepositorySelection api={api} connection={connected} />);

    await screen.findByRole('checkbox', { name: '选择 acme/alpha' });
    fireEvent.click(screen.getByRole('checkbox', { name: '选择 acme/alpha' }));
    fireEvent.click(screen.getByRole('button', { name: '将选中的 1 个仓库加入读取列表' }));
    expect(await screen.findByText(/未加入同步/)).toBeTruthy();
    expect(screen.getByText('github-repository-not-available')).toBeTruthy();
    expect(screen.getByText('已加入读取列表（0）')).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: '选择 acme/alpha' })).toBeTruthy();
  });

  it('marks a retained selection that is absent from the fresh catalog without discarding it', async () => {
    const api = makeApi({
      listGithubSyncRepositories: vi.fn().mockResolvedValue([selected(delta)]),
      listGithubAvailableRepositories: vi.fn().mockResolvedValue(catalog([alpha])),
    });
    render(<GitHubRepositorySelection api={api} connection={connected} />);

    expect(await screen.findByText('other/delta')).toBeTruthy();
    expect(screen.getByText('已加入读取列表（1）')).toBeTruthy();
    expect(await screen.findByText(/当前未出现在可读取的仓库中/)).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: '选择 acme/alpha' })).toBeTruthy();
  });
});
