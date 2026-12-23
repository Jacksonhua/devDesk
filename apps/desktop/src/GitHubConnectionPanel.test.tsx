import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type {
  DesktopApi,
  GitHubConnection,
  GitHubDeviceFlow,
  GitHubDeviceFlowPoll,
} from './api';
import { GitHubConnectionPanel } from './pages/GitHubConnectionPanel';

const T0 = 1_797_610_000_000;

function connection(overrides: Partial<GitHubConnection> = {}): GitHubConnection {
  return {
    state: 'DISCONNECTED',
    connectedAt: null,
    accessExpiresAt: null,
    refreshExpiresAt: null,
    lastRefreshedAt: null,
    lastError: null,
    needsRefresh: false,
    ...overrides,
  };
}

function connectedConnection(overrides: Partial<GitHubConnection> = {}): GitHubConnection {
  return connection({
    state: 'CONNECTED',
    connectedAt: T0,
    accessExpiresAt: T0 + 28_800_000,
    refreshExpiresAt: T0 + 15_897_600_000,
    ...overrides,
  });
}

function deviceFlow(overrides: Partial<GitHubDeviceFlow> = {}): GitHubDeviceFlow {
  return {
    flowId: 'flow-1',
    userCode: 'ABCD-EFGH',
    verificationUri: 'https://github.com/login/device',
    expiresAt: T0 + 900_000,
    intervalSeconds: 0.02,
    ...overrides,
  };
}

function poll(overrides: Partial<GitHubDeviceFlowPoll> = {}): GitHubDeviceFlowPoll {
  return {
    status: 'PENDING',
    intervalSeconds: 0.02,
    reason: null,
    connection: null,
    ...overrides,
  };
}

function makeApi(overrides: Partial<DesktopApi>): DesktopApi {
  return {
    getGitHubConnection: vi.fn().mockResolvedValue(connection()),
    beginGitHubDeviceFlow: vi.fn().mockResolvedValue(deviceFlow()),
    pollGitHubDeviceFlow: vi.fn().mockResolvedValue(poll()),
    cancelGitHubDeviceFlow: vi.fn().mockResolvedValue(true),
    refreshGitHubCredentials: vi.fn().mockResolvedValue(connectedConnection()),
    clearGitHubCredentials: vi.fn().mockResolvedValue(connection()),
    listGithubSyncRepositories: vi.fn().mockResolvedValue([]),
    listGithubAvailableRepositories: vi.fn().mockResolvedValue({
      available: [],
      problems: [],
      fetchedAt: T0,
    }),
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

describe('GitHubConnectionPanel', () => {
  it('starts device flow, shows the one-time code and cancels without marking connected', async () => {
    const cancelGitHubDeviceFlow = vi.fn().mockResolvedValue(true);
    const pollGitHubDeviceFlow = vi.fn().mockResolvedValue(poll({ intervalSeconds: 0.05 }));
    const api = makeApi({
      cancelGitHubDeviceFlow,
      pollGitHubDeviceFlow,
    });
    render(<GitHubConnectionPanel api={api} />);

    expect(await screen.findByText('DevDesk 还没有得到你的允许')).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByPlaceholderText(/token|PAT|访问令牌/i)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '登录 GitHub 并允许 DevDesk' }));
    expect(await screen.findByText('ABCD-EFGH')).toBeTruthy();
    const link = screen.getByRole('link', { name: 'https://github.com/login/device' });
    expect(link.getAttribute('href')).toBe('https://github.com/login/device');
    expect(screen.getByText(/有效期至/)).toBeTruthy();
    expect(screen.getByText('等待你在 GitHub 批准…')).toBeTruthy();
    await waitFor(() => expect(pollGitHubDeviceFlow).toHaveBeenCalledWith('flow-1'));
    expect(screen.queryByText('DevDesk 已得到你的允许')).toBeNull();
    expect(screen.queryByRole('button', { name: '清除本机凭据并断开' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '取消等待' }));
    await waitFor(() => expect(cancelGitHubDeviceFlow).toHaveBeenCalledWith('flow-1'));
    await waitFor(() => expect(screen.queryByText('ABCD-EFGH')).toBeNull());
    expect(screen.getByText('已取消登录 GitHub。')).toBeTruthy();
    expect(screen.getByRole('button', { name: '登录 GitHub 并允许 DevDesk' })).toBeTruthy();
  });

  it('keeps the flow pending through pending and slow_down, then becomes connected only on CONNECTED', async () => {
    const finalConnection = connectedConnection({
      lastRefreshedAt: T0 + 500,
      needsRefresh: false,
    });
    const pollGitHubDeviceFlow = vi
      .fn()
      .mockResolvedValueOnce(poll({ status: 'PENDING', intervalSeconds: 0.02 }))
      .mockResolvedValueOnce(poll({ status: 'SLOW_DOWN', intervalSeconds: 0.15 }))
      .mockResolvedValue(poll({
        status: 'CONNECTED',
        intervalSeconds: null,
        connection: finalConnection,
      }));
    const api = makeApi({
      pollGitHubDeviceFlow,
      beginGitHubDeviceFlow: vi.fn().mockResolvedValue(deviceFlow()),
    });
    render(<GitHubConnectionPanel api={api} />);

    await screen.findByText('DevDesk 还没有得到你的允许');
    fireEvent.click(screen.getByRole('button', { name: '登录 GitHub 并允许 DevDesk' }));
    expect(await screen.findByText('GitHub 要求降低轮询频率，继续等待…')).toBeTruthy();
    expect(screen.queryByText('DevDesk 已得到你的允许')).toBeNull();
    expect(await screen.findByText('DevDesk 已得到你的允许')).toBeTruthy();
    expect(pollGitHubDeviceFlow).toHaveBeenCalledTimes(3);
    expect(screen.getByText('清除本机凭据并断开')).toBeTruthy();
    expect(screen.getByRole('button', { name: '刷新访问令牌' })).toBeTruthy();
    expect(screen.getByText(/访问令牌有效期至/)).toBeTruthy();
    expect(screen.getByText(/刷新令牌有效期至/)).toBeTruthy();
    expect(screen.getByText('已允许')).toBeTruthy();
    expect(screen.queryByText('ABCD-EFGH')).toBeNull();
  });

  it('shows expiry reasons and returns to the retryable disconnected state', async () => {
    const pollGitHubDeviceFlow = vi.fn().mockResolvedValue(poll({
      status: 'EXPIRED',
      intervalSeconds: null,
      reason: { code: 'github-device-code-expired', message: '配对码已过期，请重新发起授权。' },
    }));
    const api = makeApi({ pollGitHubDeviceFlow });
    render(<GitHubConnectionPanel api={api} />);

    await screen.findByText('DevDesk 还没有得到你的允许');
    fireEvent.click(screen.getByRole('button', { name: '登录 GitHub 并允许 DevDesk' }));
    expect(await screen.findByText('配对码已过期，请重新发起授权。')).toBeTruthy();
    expect(screen.queryByText('ABCD-EFGH')).toBeNull();
    expect(screen.queryByText('DevDesk 已得到你的允许')).toBeNull();
    expect(screen.getByRole('button', { name: '登录 GitHub 并允许 DevDesk' })).toBeTruthy();
  });

  it('stops polling and shows an error when a device-flow poll request fails', async () => {
    const pollGitHubDeviceFlow = vi
      .fn()
      .mockRejectedValue(new Error('GitHub 网络请求失败，请稍后重试。'));
    const cancelGitHubDeviceFlow = vi.fn().mockResolvedValue(true);
    const api = makeApi({ pollGitHubDeviceFlow, cancelGitHubDeviceFlow });
    render(<GitHubConnectionPanel api={api} />);

    await screen.findByText('DevDesk 还没有得到你的允许');
    fireEvent.click(screen.getByRole('button', { name: '登录 GitHub 并允许 DevDesk' }));
    expect(await screen.findByText('GitHub 网络请求失败，请稍后重试。')).toBeTruthy();
    await waitFor(() => expect(cancelGitHubDeviceFlow).toHaveBeenCalledWith('flow-1'));
    expect(screen.queryByText('ABCD-EFGH')).toBeNull();
    expect(screen.queryByText('DevDesk 已得到你的允许')).toBeNull();
    expect(pollGitHubDeviceFlow).toHaveBeenCalledTimes(1);
  });

  it('shows expiry metadata, refreshes an expired access token and keeps connected data on error', async () => {
    const needsRefresh = connectedConnection({
      accessExpiresAt: T0 - 1_000,
      needsRefresh: true,
    });
    const refreshed = connectedConnection({
      accessExpiresAt: T0 + 60_000,
      lastRefreshedAt: T0 + 500,
      needsRefresh: false,
    });
    const refreshGitHubCredentials = vi.fn().mockResolvedValue(refreshed);
    const api = makeApi({
      getGitHubConnection: vi.fn().mockResolvedValue(needsRefresh),
      refreshGitHubCredentials,
    });
    render(<GitHubConnectionPanel api={api} />);

    expect(await screen.findByText('DevDesk 已得到你的允许')).toBeTruthy();
    expect(screen.getByText('访问令牌已过期，需要刷新后才能继续读取 GitHub。')).toBeTruthy();
    expect(screen.getByText('尚未刷新')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '刷新访问令牌' }));
    await waitFor(() => expect(refreshGitHubCredentials).toHaveBeenCalledOnce());
    expect(await screen.findByText('已刷新 GitHub 访问令牌。')).toBeTruthy();
    await waitFor(() => expect(
      screen.queryByText('访问令牌已过期，需要刷新后才能继续读取 GitHub。'),
    ).toBeNull());
    expect(screen.getByText('DevDesk 已得到你的允许')).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('reloads a rejected refresh into reauthorization state without hiding the error', async () => {
    const needsRefresh = connectedConnection({ needsRefresh: true, accessExpiresAt: T0 - 1_000 });
    const reauth = connection({
      state: 'REAUTH_REQUIRED',
      connectedAt: T0,
      accessExpiresAt: T0 - 1_000,
      refreshExpiresAt: T0 + 100_000,
      lastError: { code: 'github-authorization-revoked', message: 'GitHub 授权已失效，请重新授权。' },
    });
    const refreshGitHubCredentials = vi
      .fn()
      .mockRejectedValue(new Error('GitHub 授权已失效，请重新授权。'));
    const api = makeApi({
      getGitHubConnection: vi
        .fn()
        .mockResolvedValueOnce(needsRefresh)
        .mockResolvedValueOnce(reauth),
      refreshGitHubCredentials,
    });
    render(<GitHubConnectionPanel api={api} />);

    expect(await screen.findByText('DevDesk 已得到你的允许')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '刷新访问令牌' }));
    expect(await screen.findByText('DevDesk 需要重新得到你的允许')).toBeTruthy();
    expect(screen.getAllByText('GitHub 授权已失效，请重新授权。').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: '登录 GitHub 并允许 DevDesk' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '清除本机凭据' })).toBeTruthy();
    expect(screen.queryByText('DevDesk 已得到你的允许')).toBeNull();
  });

  it('clears a reauth-required local credential and shows recoverable disconnected state', async () => {
    const reauth = connection({
      state: 'REAUTH_REQUIRED',
      connectedAt: T0,
      accessExpiresAt: T0 + 1_000,
      refreshExpiresAt: T0 + 100_000,
      lastError: { code: 'github-credential-missing', message: '本机 GitHub 凭据缺失，请重新授权。' },
    });
    const clearGitHubCredentials = vi.fn().mockResolvedValue(connection());
    const api = makeApi({
      getGitHubConnection: vi.fn().mockResolvedValue(reauth),
      clearGitHubCredentials,
    });
    render(<GitHubConnectionPanel api={api} />);

    expect(await screen.findByText('DevDesk 需要重新得到你的允许')).toBeTruthy();
    expect(screen.getByText('本机 GitHub 凭据缺失，请重新授权。')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '清除本机凭据' }));
    await waitFor(() => expect(clearGitHubCredentials).toHaveBeenCalledOnce());
    expect(await screen.findByText('DevDesk 还没有得到你的允许')).toBeTruthy();
    expect(screen.getByText('已清除本机 GitHub 凭据。')).toBeTruthy();
    expect(screen.queryByText('DevDesk 需要重新得到你的允许')).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('shows a load error and retries through getGitHubConnection', async () => {
    const getGitHubConnection = vi
      .fn()
      .mockRejectedValueOnce(new Error('database locked'))
      .mockResolvedValueOnce(connection());
    const api = makeApi({ getGitHubConnection });
    render(<GitHubConnectionPanel api={api} />);

    expect(await screen.findByText('无法读取 DevDesk 的 GitHub 允许状态')).toBeTruthy();
    expect(screen.getByText('database locked')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('DevDesk 还没有得到你的允许')).toBeTruthy();
    expect(getGitHubConnection).toHaveBeenCalledTimes(2);
  });

  it('offers the GitHub repository chooser only after DevDesk is allowed', async () => {
    const failed = makeApi({
      getGitHubConnection: vi.fn().mockRejectedValue(new Error('database locked')),
    });
    const first = render(<GitHubConnectionPanel api={failed} />);
    expect(await screen.findByText('无法读取 DevDesk 的 GitHub 允许状态')).toBeTruthy();
    expect(screen.queryByRole('link', { name: '去 GitHub 选择仓库' })).toBeNull();
    expect(screen.queryByText('选择 DevDesk 可以读取的仓库')).toBeNull();
    expect(screen.queryByPlaceholderText(/token|PAT|访问令牌/i)).toBeNull();
    first.unmount();

    const connected = makeApi({
      getGitHubConnection: vi.fn().mockResolvedValue(connectedConnection()),
      listGithubAvailableRepositories: vi.fn().mockResolvedValue({
        available: [],
        problems: [],
        fetchedAt: T0,
      }),
    });
    render(<GitHubConnectionPanel api={connected} />);
    expect(await screen.findByText('DevDesk 已得到你的允许')).toBeTruthy();
    expect(screen.getByText('选择 DevDesk 可以读取的仓库')).toBeTruthy();
    const link = screen.getByRole('link', { name: '去 GitHub 选择仓库' });
    expect(link.getAttribute('href')).toBe(
      'https://github.com/apps/devdesk-jacksonhua/installations/new',
    );
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noreferrer');
    expect(screen.getByText(/在 GitHub 上让 GitHub App/)).toBeTruthy();
    expect(screen.getAllByText(/不会修改 GitHub 上的仓库访问范围/).length).toBeGreaterThan(0);
    expect(
      await screen.findByText(/还没有在 GitHub 上允许 DevDesk 读取的仓库/),
    ).toBeTruthy();
    expect(screen.getByRole('link', { name: '去 GitHub 选择仓库' })).toBeTruthy();
  });
});
