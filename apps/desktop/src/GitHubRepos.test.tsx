import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { MemoryRouter, RouterProvider, createMemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import { ApplicationRoutes } from './App';
import type {
  DesktopApi,
  GitHubConnection,
  GitHubRepo,
  GitHubRepoSyncOutcome,
  Source,
  SourceSyncRecord,
} from './api';
import GitHubRepoDetailPage from './pages/GitHubRepoDetailPage';
import { isoDateTime, localTimestamp } from './pages/projectFormat';
import { useGithubRepos } from './pages/useGithubRepos';

const T0 = 1_797_610_000_000;
const GAP_MESSAGE = 'GitHub 服务器请求失败，请稍后重试。';

function makeRecord(overrides: Partial<SourceSyncRecord> = {}): SourceSyncRecord {
  return {
    id: 'github-sync-1',
    sourceId: 'github',
    startedAt: T0,
    finishedAt: T0 + 20,
    result: 'SUCCEEDED',
    error: null,
    coverage: [
      {
        scopeKey: 'github_repo:42',
        scopeLabel: 'GitHub 仓库 · acme/alpha',
        refreshed: true,
        confirmedAt: T0,
        reason: null,
      },
      {
        scopeKey: 'github_repo:43',
        scopeLabel: 'GitHub 仓库 · acme/beta',
        refreshed: true,
        confirmedAt: T0,
        reason: null,
      },
    ],
    ...overrides,
  };
}

function makeSource(overrides: Partial<Source> = {}): Source {
  const latestSync = makeRecord();
  return {
    id: 'github',
    sourceType: 'GITHUB',
    providerKey: null,
    displayName: 'GitHub',
    enabled: true,
    health: { status: 'AVAILABLE', reason: null, checkedAt: T0 },
    refreshIntervalMs: 900_000,
    ttlMs: 1_800_000,
    freshness: 'FRESH',
    lastSuccessAt: T0,
    latestSync,
    history: [latestSync],
    scopes: [
      {
        scopeKey: 'github_repo:42',
        scopeLabel: 'GitHub 仓库 · acme/alpha',
        lastConfirmedAt: T0,
        freshness: 'FRESH',
        refreshedInLatest: true,
        reason: null,
      },
      {
        scopeKey: 'github_repo:43',
        scopeLabel: 'GitHub 仓库 · acme/beta',
        lastConfirmedAt: T0,
        freshness: 'FRESH',
        refreshedInLatest: true,
        reason: null,
      },
    ],
    ...overrides,
  };
}

function makeRepo(overrides: Partial<GitHubRepo> = {}): GitHubRepo {
  return {
    repositoryId: '42',
    installationId: '9001',
    ownerLogin: 'acme',
    name: 'alpha',
    fullName: 'acme/alpha',
    htmlUrl: 'https://github.com/acme/alpha',
    description: 'Alpha repo description',
    private: false,
    fork: false,
    archived: false,
    visibility: 'public',
    defaultBranch: 'main',
    sourceCreatedAt: T0 - 70_000,
    sourceUpdatedAt: T0 - 60_000,
    sourcePushedAt: T0 - 50_000,
    firstSeenAt: T0 - 100_000,
    lastSyncedAt: T0 - 10_000,
    lastConfirmedAt: T0 - 10_000,
    freshness: 'FRESH',
    lastSyncResult: 'SUCCEEDED',
    lastSyncError: null,
    openPullRequestCount: 2,
    openIssueCount: 1,
    lastActivityAt: T0 - 30_000,
    ...overrides,
  };
}

function makeConnection(overrides: Partial<GitHubConnection> = {}): GitHubConnection {
  return {
    state: 'CONNECTED',
    connectedAt: T0 - 60_000,
    accessExpiresAt: null,
    refreshExpiresAt: null,
    lastRefreshedAt: null,
    lastError: null,
    needsRefresh: false,
    ...overrides,
  };
}

function makeApi(overrides: Partial<DesktopApi> = {}): DesktopApi {
  return {
    listGithubRepos: vi.fn().mockResolvedValue([]),
    getGithubRepo: vi.fn(),
    syncGithubRepos: vi.fn(),
    listGithubPullRequests: vi.fn().mockResolvedValue({ pullRequests: [], latestSync: null }),
    getGithubPullRequest: vi.fn(),
    syncGithubPullRequests: vi.fn(),
    listGithubIssues: vi.fn().mockResolvedValue({ issues: [], latestSync: null }),
    getGithubIssue: vi.fn(),
    syncGithubIssues: vi.fn(),
    listSources: vi.fn().mockResolvedValue([]),
    getGitHubConnection: vi.fn().mockResolvedValue(makeConnection()),
    listGithubSyncRepositories: vi.fn().mockResolvedValue([]),
    ...overrides,
  } as unknown as DesktopApi;
}

function renderAt(path: string, api: DesktopApi) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <ApplicationRoutes api={api} />
    </MemoryRouter>,
  );
  return api;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function repoCard(repositoryId: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(`[data-repository-id="${repositoryId}"]`);
  if (!element) throw new Error(`repo card ${repositoryId} is not rendered`);
  return element;
}

function detailField(name: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(`[data-field="${name}"]`);
  if (!element) throw new Error(`detail field ${name} is not rendered`);
  return element;
}

/** Expands the collapsed 连接与同步诊断 details so its content becomes accessible. */
function expandDiagnostics() {
  const summary = document.querySelector<HTMLElement>('details.github-diagnostics > summary');
  if (!summary) throw new Error('diagnostics details summary is not rendered');
  fireEvent.click(summary);
}

describe('GitHub repository list and diagnostics', () => {
  it('shows loading first, then real synced repos with stable links, freshness and fallbacks', async () => {
    const pending = deferred<GitHubRepo[]>();
    const listGithubRepos = vi.fn(() => pending.promise);
    const listSources = vi.fn().mockResolvedValue([makeSource()]);
    const api = makeApi({ listGithubRepos, listSources });
    renderAt('/github', api);

    expect(screen.getByText('正在读取 GitHub 仓库…')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'GitHub' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '同步仓库' })).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: '同步仓库' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(screen.queryByRole('heading', { level: 1, name: 'GitHub 尚未接入' })).toBeNull();
    expect(screen.queryByText('这里不会显示占位统计或虚构数据。')).toBeNull();

    const alpha = makeRepo();
    const beta = makeRepo({
      repositoryId: '43',
      name: 'beta',
      fullName: 'acme/beta',
      htmlUrl: 'https://github.com/acme/beta',
      description: null,
      private: true,
      fork: true,
      archived: true,
      visibility: 'private',
      freshness: 'STALE',
      lastConfirmedAt: T0 - 1_000_000,
      lastSyncedAt: T0 - 1_000_000,
      lastSyncResult: 'FAILED',
      lastSyncError: { code: 'github-server-error', message: GAP_MESSAGE },
    });
    pending.resolve([alpha, beta]);

    expect(await screen.findByRole('heading', { level: 3, name: 'acme/alpha' })).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('正在读取 GitHub 仓库…')).toBeNull());
    expect(
      (screen.getByRole('button', { name: '同步仓库' }) as HTMLButtonElement).disabled,
    ).toBe(false);

    const alphaCard = repoCard('42');
    expect(within(alphaCard).getByText('Alpha repo description')).toBeTruthy();
    expect(within(alphaCard).getByText('公开')).toBeTruthy();
    expect(within(alphaCard).getByText('数据正常')).toBeTruthy();
    expect(within(alphaCard).getByText('PR')).toBeTruthy();
    expect(within(alphaCard).getByText('2 条')).toBeTruthy();
    expect(within(alphaCard).getByText('Issues')).toBeTruthy();
    expect(within(alphaCard).getByText('1 条')).toBeTruthy();
    expect(
      within(alphaCard).getByRole('link', { name: '在 GitHub 打开 acme/alpha' }),
    ).toBeTruthy();
    // The status row renders the activity time first, then the snapshot time.
    const statusTimes = alphaCard.querySelectorAll('.github-repo-data-state time');
    const confirmed = statusTimes[statusTimes.length - 1];
    expect(confirmed?.getAttribute('dateTime')).toBe(isoDateTime(alpha.lastConfirmedAt));
    expect(confirmed?.textContent).toBe(localTimestamp(alpha.lastConfirmedAt));
    expect(within(alphaCard).getByRole('link', { name: '查看详情' }).getAttribute('href')).toBe(
      '/github/42',
    );

    const betaCard = repoCard('43');
    expect(within(betaCard).getByText('（无描述）')).toBeTruthy();
    expect(within(betaCard).getByText('私有')).toBeTruthy();
    expect(within(betaCard).getByText('已归档')).toBeTruthy();
    expect(within(betaCard).getByText('数据已过期')).toBeTruthy();
    expect(within(betaCard).getByText('最近同步失败')).toBeTruthy();
    expect(within(betaCard).getByText(`上次同步失败：${GAP_MESSAGE}`)).toBeTruthy();
    expect(within(betaCard).getByRole('link', { name: '查看详情' }).getAttribute('href')).toBe(
      '/github/43',
    );

    expect(listGithubRepos).toHaveBeenCalledOnce();
    expect(listSources).toHaveBeenCalledOnce();
    expect(screen.getByText('我的仓库')).toBeTruthy();
    expect(screen.getByText('2 个')).toBeTruthy();
  });

  it('honestly reports an empty list and a missing GitHub source without inventing health or freshness', async () => {
    const listGithubRepos = vi.fn().mockResolvedValue([]);
    const listSources = vi.fn().mockResolvedValue([]);
    const api = makeApi({ listGithubRepos, listSources });
    renderAt('/github', api);

    const emptyTitle = await screen.findByText('还没有加入同步范围的仓库');
    const emptyPanel = emptyTitle.closest('section');
    expect(emptyPanel).not.toBeNull();
    const empty = within(emptyPanel as HTMLElement);
    expect(empty.getByText(/DevDesk 只读取你在连接设置中明确选择的仓库/)).toBeTruthy();
    const settingsLink = empty.getByRole('link', { name: /前往连接设置/ });
    expect(settingsLink.getAttribute('href')).toBe('/settings');

    expandDiagnostics();
    expect(await screen.findByText(/GitHub 来源尚未初始化或尚未连接/)).toBeTruthy();
    expect(document.querySelector('[data-health]')).toBeNull();
    expect(document.querySelector('[data-freshness]')).toBeNull();
    expect(screen.queryByText('AVAILABLE')).toBeNull();
    expect(screen.queryByText('FRESH')).toBeNull();
    expect(screen.queryByText('STALE')).toBeNull();
    expect(screen.queryByRole('heading', { name: '已同步的 GitHub 仓库' })).toBeNull();
    expect(listGithubRepos).toHaveBeenCalledOnce();
    expect(listSources).toHaveBeenCalledOnce();
  });

  it('shows source health, latest sync result, coverage gaps and freshness as separate facts', async () => {
    const gapReason = { code: 'github-server-error', message: GAP_MESSAGE };
    const latestSync = makeRecord({
      result: 'PARTIAL',
      coverage: [
        {
          scopeKey: 'github_repo:42',
          scopeLabel: 'GitHub 仓库 · acme/alpha',
          refreshed: true,
          confirmedAt: T0,
          reason: null,
        },
        {
          scopeKey: 'github_repo:43',
          scopeLabel: 'GitHub 仓库 · acme/beta',
          refreshed: false,
          confirmedAt: null,
          reason: gapReason,
        },
      ],
    });
    const source = makeSource({
      freshness: 'STALE',
      lastSuccessAt: T0 - 30_000,
      latestSync,
      history: [latestSync],
      scopes: [
        {
          scopeKey: 'github_repo:42',
          scopeLabel: 'GitHub 仓库 · acme/alpha',
          lastConfirmedAt: T0 - 30_000,
          freshness: 'FRESH',
          refreshedInLatest: true,
          reason: null,
        },
        {
          scopeKey: 'github_repo:43',
          scopeLabel: 'GitHub 仓库 · acme/beta',
          lastConfirmedAt: T0 - 1_200_000,
          freshness: 'STALE',
          refreshedInLatest: false,
          reason: gapReason,
        },
      ],
    });
    const alpha = makeRepo({ lastConfirmedAt: T0 - 30_000, freshness: 'FRESH' });
    const beta = makeRepo({
      repositoryId: '43',
      name: 'beta',
      fullName: 'acme/beta',
      htmlUrl: 'https://github.com/acme/beta',
      freshness: 'STALE',
      lastConfirmedAt: T0 - 1_200_000,
      lastSyncedAt: T0 - 1_200_000,
      lastSyncResult: 'FAILED',
      lastSyncError: gapReason,
    });
    const unrelated = makeSource({
      id: 'project_scanner',
      sourceType: 'PROJECT_SCANNER',
      displayName: 'Project Scanner',
    });
    const api = makeApi({
      listGithubRepos: vi.fn().mockResolvedValue([alpha, beta]),
      listSources: vi.fn().mockResolvedValue([unrelated, source]),
    });
    renderAt('/github', api);

    await screen.findByRole('heading', { level: 3, name: 'acme/alpha' });
    expandDiagnostics();
    const panel = screen.getByRole('region', { name: 'GitHub 来源状态' });
    expect(panel.getAttribute('data-health')).toBe('AVAILABLE');
    expect(panel.getAttribute('data-freshness')).toBe('STALE');
    expect(within(panel).getByText('AVAILABLE')).toBeTruthy();
    expect(within(panel).getByText('可用')).toBeTruthy();
    expect(within(panel).getByText('PARTIAL')).toBeTruthy();
    expect(within(panel).getByText('部分完成')).toBeTruthy();
    expect(within(panel).getByText('STALE')).toBeTruthy();
    expect(within(panel).getByText('已过期')).toBeTruthy();

    const lastSuccess = within(panel).getByText(/最后成功确认/);
    expect(lastSuccess.querySelector('time')?.getAttribute('dateTime')).toBe(
      isoDateTime(T0 - 30_000),
    );

    const gaps = within(panel).getByRole('region', { name: '最近一次同步未覆盖的范围' });
    expect(within(gaps).getByText('未覆盖')).toBeTruthy();
    expect(within(gaps).getByText('GitHub 仓库 · acme/beta')).toBeTruthy();
    expect(within(gaps).getByText(GAP_MESSAGE)).toBeTruthy();
    expect(within(gaps).getByText('github-server-error')).toBeTruthy();
    expect(within(gaps).queryByText('GitHub 仓库 · acme/alpha')).toBeNull();
    expect(within(gaps).queryByText('已刷新')).toBeNull();

    expect(within(panel).getByText('同步历史（1）')).toBeTruthy();
    expect(screen.queryByText('Project Scanner')).toBeNull();

    expect(within(repoCard('42')).getByText('数据正常')).toBeTruthy();
    expect(within(repoCard('43')).getByText('数据已过期')).toBeTruthy();
    expect(within(repoCard('43')).getByText('最近同步失败')).toBeTruthy();
    expect(within(repoCard('43')).getByText(`上次同步失败：${GAP_MESSAGE}`)).toBeTruthy();
  });

  it('does not claim full coverage when the latest sync record has no coverage entries', async () => {
    const latestSync = makeRecord({ result: 'SUCCEEDED', coverage: [] });
    const source = makeSource({ latestSync, history: [latestSync], scopes: [] });
    const api = makeApi({
      listGithubRepos: vi.fn().mockResolvedValue([makeRepo()]),
      listSources: vi.fn().mockResolvedValue([source]),
    });
    renderAt('/github', api);

    await screen.findByRole('heading', { level: 3, name: 'acme/alpha' });
    expandDiagnostics();
    const panel = screen.getByRole('region', { name: 'GitHub 来源状态' });
    expect(within(panel).getByText('SUCCEEDED')).toBeTruthy();
    expect(within(panel).getByText('最近一次同步记录没有覆盖明细（未记录范围）。')).toBeTruthy();
    expect(within(panel).queryByText('最近一次同步没有未覆盖的范围。')).toBeNull();
    const gapSection = within(panel).getByRole('region', { name: '最近一次同步未覆盖的范围' });
    expect(within(gapSection).queryByRole('list')).toBeNull();
    expect(within(gapSection).queryByText('未覆盖')).toBeNull();
  });

  it('says there are no gaps only when coverage exists and every scope refreshed', async () => {
    const api = makeApi({
      listGithubRepos: vi.fn().mockResolvedValue([makeRepo()]),
      listSources: vi.fn().mockResolvedValue([makeSource()]),
    });
    renderAt('/github', api);

    await screen.findByRole('heading', { level: 3, name: 'acme/alpha' });
    expandDiagnostics();
    const panel = screen.getByRole('region', { name: 'GitHub 来源状态' });
    expect(within(panel).getByText('最近一次同步没有未覆盖的范围。')).toBeTruthy();
    expect(within(panel).queryByText('最近一次同步记录没有覆盖明细（未记录范围）。')).toBeNull();
    expect(
      within(panel).getByRole('heading', { level: 3, name: '最近一次同步未覆盖的范围' }),
    ).toBeTruthy();
    expect(within(panel).queryByRole('heading', { level: 4 })).toBeNull();
    expect(screen.queryByRole('heading', { level: 4 })).toBeNull();
  });

  it('disables the sync button while busy and applies the returned outcome', async () => {
    const alphaBefore = makeRepo({
      freshness: 'STALE',
      lastSyncResult: 'FAILED',
      lastSyncError: { code: 'github-server-error', message: GAP_MESSAGE },
    });
    const sourceBefore = makeSource({ freshness: 'STALE' });
    const pending = deferred<GitHubRepoSyncOutcome>();
    const syncGithubRepos = vi.fn(() => pending.promise);
    const listGithubRepos = vi.fn().mockResolvedValue([alphaBefore]);
    const listSources = vi.fn().mockResolvedValue([sourceBefore]);
    const api = makeApi({ listGithubRepos, listSources, syncGithubRepos });
    renderAt('/github', api);

    await screen.findByRole('heading', { level: 3, name: 'acme/alpha' });
    fireEvent.click(screen.getByRole('button', { name: '同步仓库' }));
    await waitFor(() => expect(syncGithubRepos).toHaveBeenCalledOnce());
    const busyButton = screen.getByRole('button', { name: '正在同步…' }) as HTMLButtonElement;
    expect(busyButton.disabled).toBe(true);

    const alphaAfter = makeRepo({ freshness: 'FRESH' });
    const betaAfter = makeRepo({
      repositoryId: '43',
      name: 'beta',
      fullName: 'acme/beta',
      htmlUrl: 'https://github.com/acme/beta',
      freshness: 'FRESH',
    });
    pending.resolve({
      source: makeSource({ freshness: 'FRESH' }),
      repos: [alphaAfter, betaAfter],
      refreshed: 2,
      failed: 0,
    });

    expect(await screen.findByText('已同步 2 个仓库。')).toBeTruthy();
    expect(await screen.findByRole('heading', { level: 3, name: 'acme/beta' })).toBeTruthy();
    expect(within(repoCard('42')).getByText('数据正常')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '正在同步…' })).toBeNull();
    expect(
      (screen.getByRole('button', { name: '同步仓库' }) as HTMLButtonElement).disabled,
    ).toBe(false);
    expect(syncGithubRepos).toHaveBeenCalledOnce();
    expect(listGithubRepos).toHaveBeenCalledOnce();
    expect(listSources).toHaveBeenCalledOnce();

    expandDiagnostics();
    const panel = screen.getByRole('region', { name: 'GitHub 来源状态' });
    expect(panel.getAttribute('data-freshness')).toBe('FRESH');
    expect(within(panel).getByText('SUCCEEDED')).toBeTruthy();
    expect(within(panel).queryByText('FAILED')).toBeNull();
  });

  it('reports a partial outcome with refreshed and failed counts', async () => {
    const gapReason = { code: 'github-server-error', message: GAP_MESSAGE };
    const partialSync = makeRecord({
      result: 'PARTIAL',
      coverage: [
        {
          scopeKey: 'github_repo:42',
          scopeLabel: 'GitHub 仓库 · acme/alpha',
          refreshed: true,
          confirmedAt: T0,
          reason: null,
        },
        {
          scopeKey: 'github_repo:43',
          scopeLabel: 'GitHub 仓库 · acme/beta',
          refreshed: false,
          confirmedAt: null,
          reason: gapReason,
        },
      ],
    });
    const syncGithubRepos = vi.fn().mockResolvedValue({
      source: makeSource({ freshness: 'FRESH', latestSync: partialSync, history: [partialSync] }),
      repos: [
        makeRepo({ freshness: 'FRESH' }),
        makeRepo({
          repositoryId: '43',
          name: 'beta',
          fullName: 'acme/beta',
          htmlUrl: 'https://github.com/acme/beta',
          freshness: 'STALE',
          lastSyncResult: 'FAILED',
          lastSyncError: gapReason,
        }),
      ],
      refreshed: 1,
      failed: 1,
    });
    const api = makeApi({
      listGithubRepos: vi.fn().mockResolvedValue([makeRepo()]),
      listSources: vi.fn().mockResolvedValue([makeSource()]),
      syncGithubRepos,
    });
    renderAt('/github', api);

    await screen.findByRole('heading', { level: 3, name: 'acme/alpha' });
    fireEvent.click(screen.getByRole('button', { name: '同步仓库' }));

    expect(await screen.findByText('已同步 1 个仓库，1 个失败。')).toBeTruthy();
    await waitFor(() => expect(repoCard('43')).toBeTruthy());
    expect(within(repoCard('43')).getByText('最近同步失败')).toBeTruthy();
    expect(within(repoCard('43')).getByText(`上次同步失败：${GAP_MESSAGE}`)).toBeTruthy();
    expect(screen.getByRole('button', { name: '同步仓库' })).toBeTruthy();
  });

  it('shows the real sync error, preserves loaded repos, and performs exactly one bounded reload', async () => {
    const syncError = { code: 'github-authorization-revoked', message: 'GitHub 授权已失效，请重新授权。' };
    const healthReason = {
      code: 'github-authorization-revoked',
      message: 'GitHub 健康检查确认授权不可用。',
    };
    const recordError = {
      code: 'github-authorization-revoked',
      message: '最近的同步失败：授权已失效。',
    };
    const alpha = makeRepo();
    const beta = makeRepo({
      repositoryId: '43',
      name: 'beta',
      fullName: 'acme/beta',
      htmlUrl: 'https://github.com/acme/beta',
    });
    const sourceAfter = makeSource({
      health: { status: 'PERMISSION_DENIED', reason: healthReason, checkedAt: T0 + 5_000 },
      freshness: 'STALE',
      latestSync: makeRecord({ result: 'FAILED', error: recordError }),
    });
    const listGithubRepos = vi
      .fn()
      .mockResolvedValueOnce([alpha, beta])
      .mockResolvedValueOnce([alpha, beta]);
    const listSources = vi
      .fn()
      .mockResolvedValueOnce([makeSource()])
      .mockResolvedValueOnce([sourceAfter]);
    const syncGithubRepos = vi.fn().mockRejectedValue(syncError);
    const api = makeApi({ listGithubRepos, listSources, syncGithubRepos });
    renderAt('/github', api);

    await screen.findByRole('heading', { level: 3, name: 'acme/alpha' });
    fireEvent.click(screen.getByRole('button', { name: '同步仓库' }));

    expect(await screen.findByText(syncError.message)).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain(syncError.message);

    await waitFor(() => expect(listGithubRepos).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(listSources).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: '同步仓库' }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );

    // Existing repository data stays visible after the failed sync and the bounded reload.
    expect(within(repoCard('42')).getByText('acme/alpha')).toBeTruthy();
    expect(within(repoCard('43')).getByText('acme/beta')).toBeTruthy();

    expandDiagnostics();
    const panel = screen.getByRole('region', { name: 'GitHub 来源状态' });
    expect(panel.getAttribute('data-health')).toBe('PERMISSION_DENIED');
    expect(within(panel).getByText('权限被拒绝')).toBeTruthy();

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(syncGithubRepos).toHaveBeenCalledOnce();
    expect(listGithubRepos).toHaveBeenCalledTimes(2);
    expect(listSources).toHaveBeenCalledTimes(2);
  });

  it('shows the real list load error and recovers on explicit retry', async () => {
    const message = '本地数据库暂时不可用。';
    const listGithubRepos = vi
      .fn()
      .mockRejectedValueOnce(new Error(message))
      .mockResolvedValueOnce([makeRepo()]);
    const api = makeApi({
      listGithubRepos,
      listSources: vi.fn().mockResolvedValue([makeSource()]),
    });
    renderAt('/github', api);

    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain(message);
    expect(screen.getByText('无法读取 GitHub 仓库')).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 3, name: 'acme/alpha' })).toBeNull();
    expect(listGithubRepos).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole('button', { name: '重试' }));

    expect(await screen.findByRole('heading', { level: 3, name: 'acme/alpha' })).toBeTruthy();
    expect(listGithubRepos).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(message)).toBeNull();
    expect(screen.queryByText('无法读取 GitHub 仓库')).toBeNull();
  });

  it('keeps the loaded repository list visible with an inline alert when source diagnostics fail', async () => {
    const message = '来源状态暂时不可用。';
    const api = makeApi({
      listGithubRepos: vi.fn().mockResolvedValue([makeRepo()]),
      listSources: vi.fn().mockRejectedValue(new Error(message)),
    });
    renderAt('/github', api);

    expect(await screen.findByRole('heading', { level: 3, name: 'acme/alpha' })).toBeTruthy();
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('无法读取 GitHub 来源状态：');
    expect(alert.textContent).toContain(message);
    expect(within(repoCard('42')).getByText('Alpha repo description')).toBeTruthy();
    expect(screen.queryByText(/GitHub 来源尚未初始化或尚未连接/)).toBeNull();
    expect(document.querySelector('[data-health]')).toBeNull();
    expect(document.querySelector('[data-freshness]')).toBeNull();
    expect(screen.getByRole('button', { name: '重试读取来源' })).toBeTruthy();
  });

  it('shows unknown PR/Issue counts as 未同步 instead of a fake zero', async () => {
    const api = makeApi({
      listGithubRepos: vi.fn().mockResolvedValue([
        makeRepo(),
        makeRepo({ repositoryId: '43', name: 'beta', fullName: 'acme/beta', htmlUrl: 'https://github.com/acme/beta', openPullRequestCount: null, openIssueCount: null }),
        makeRepo({ repositoryId: '44', name: 'gamma', fullName: 'acme/gamma', htmlUrl: 'https://github.com/acme/gamma', openIssueCount: 0 }),
      ]),
      listSources: vi.fn().mockResolvedValue([makeSource()]),
    });
    renderAt('/github', api);

    await screen.findByRole('heading', { level: 3, name: 'acme/beta' });
    const beta = repoCard('43');
    expect(within(beta).getAllByText('未同步').length).toBeGreaterThan(0);
    expect(within(beta).queryByText('0 条')).toBeNull();
    const gamma = repoCard('44');
    expect(within(gamma).getByText('PR')).toBeTruthy();
    expect(within(gamma).getByText('0 条')).toBeTruthy();
  });

  it('searches and filters repositories and reports the honest filtered count', async () => {
    const api = makeApi({
      listGithubRepos: vi.fn().mockResolvedValue([
        makeRepo(),
        makeRepo({
          repositoryId: '43',
          name: 'beta',
          fullName: 'acme/beta',
          htmlUrl: 'https://github.com/acme/beta',
          description: 'Beta repo description',
          freshness: 'STALE',
        }),
      ]),
      listSources: vi.fn().mockResolvedValue([makeSource()]),
    });
    renderAt('/github', api);

    await screen.findByRole('heading', { level: 3, name: 'acme/alpha' });
    const search = screen.getByLabelText('搜索仓库');
    fireEvent.change(search, { target: { value: 'beta' } });
    expect(screen.queryByRole('heading', { level: 3, name: 'acme/alpha' })).toBeNull();
    expect(screen.getByRole('heading', { level: 3, name: 'acme/beta' })).toBeTruthy();
    expect(screen.getByText('1 / 2 个')).toBeTruthy();

    fireEvent.change(search, { target: { value: 'no-such-repo' } });
    expect(await screen.findByText('没有匹配的仓库')).toBeTruthy();

    fireEvent.change(search, { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('筛选仓库'), { target: { value: 'stale' } });
    expect(screen.queryByRole('heading', { level: 3, name: 'acme/alpha' })).toBeNull();
    expect(screen.getByRole('heading', { level: 3, name: 'acme/beta' })).toBeTruthy();
  });

  it('distinguishes connected-but-not-synced, disconnected and selected-but-unsynced empty states', async () => {
    const disconnectedApi = makeApi({
      listGithubRepos: vi.fn().mockResolvedValue([]),
      listSources: vi.fn().mockResolvedValue([]),
      getGitHubConnection: vi.fn().mockResolvedValue(makeConnection({ state: 'DISCONNECTED' })),
    });
    renderAt('/github', disconnectedApi);
    expect(await screen.findByText('还没有可展示的仓库')).toBeTruthy();
    expect(screen.getByText('未连接')).toBeTruthy();
    cleanup();

    const selectedApi = makeApi({
      listGithubRepos: vi.fn().mockResolvedValue([]),
      listSources: vi.fn().mockResolvedValue([makeSource()]),
      listGithubSyncRepositories: vi.fn().mockResolvedValue([
        { repositoryId: '42', installationId: '9001', ownerLogin: 'acme', name: 'alpha', fullName: 'acme/alpha', htmlUrl: 'https://github.com/acme/alpha', private: false, selectedAt: T0 },
      ]),
    });
    renderAt('/github', selectedApi);
    expect(await screen.findByText('已选择仓库，尚未同步')).toBeTruthy();
    // One in the header actions, one as the empty-state CTA: both start the same sync.
    expect(screen.getAllByRole('button', { name: '同步仓库' }).length).toBe(2);
  });

  it('keeps repo-scoped permission denial distinct from account-level authorization loss', async () => {
    // The account is connected; only this repository is outside the GitHub App
    // installation scope, so the card shows the repo-scoped reason and the
    // strip never claims the account needs re-authorization.
    const api = makeApi({
      listGithubRepos: vi.fn().mockResolvedValue([
        makeRepo({
          freshness: 'UNVERIFIED',
          lastSyncResult: 'FAILED',
          lastSyncError: {
            code: 'github-permission-denied',
            message: 'GitHub 拒绝访问这个仓库：权限不足，请检查 App 安装与仓库访问权限后重试。',
          },
        }),
      ]),
      listSources: vi.fn().mockResolvedValue([makeSource()]),
    });
    renderAt('/github', api);

    expect(await screen.findByText('已连接')).toBeTruthy();
    const card = repoCard('42');
    expect(
      within(card).getByText(
        '上次同步失败：GitHub 拒绝访问这个仓库：权限不足，请检查 App 安装与仓库访问权限后重试。',
      ),
    ).toBeTruthy();
    expect(within(card).getByText('尚未同步')).toBeTruthy();
    expect(screen.queryByText('需要重新授权')).toBeNull();
  });
});

describe('GitHub repository state guards', () => {
  it('keeps a newer sync outcome when an older pending list request resolves last', async () => {
    const pendingList = deferred<GitHubRepo[]>();
    const listGithubRepos = vi.fn(() => pendingList.promise);
    const listSources = vi.fn().mockResolvedValue([makeSource()]);
    const pendingSync = deferred<GitHubRepoSyncOutcome>();
    const syncGithubRepos = vi.fn(() => pendingSync.promise);
    const api = makeApi({ listGithubRepos, listSources, syncGithubRepos });
    const { result } = renderHook(() => useGithubRepos(api));

    expect(result.current.loading).toBe(true);
    expect(result.current.repos).toBeNull();

    // The page disables the sync button while loading; the generation guard also protects
    // programmatic callers that start a sync while an older load is still pending.
    let syncing!: Promise<void>;
    act(() => {
      syncing = result.current.sync();
    });
    expect(result.current.busy).toBe(true);

    const syncedRepos = [makeRepo({ freshness: 'FRESH' })];
    await act(async () => {
      pendingSync.resolve({
        source: makeSource({ freshness: 'FRESH' }),
        repos: syncedRepos,
        refreshed: 1,
        failed: 0,
      });
      await syncing;
    });
    expect(result.current.repos).toEqual(syncedRepos);
    expect(result.current.notice).toBe('已同步 1 个仓库。');
    expect(result.current.loading).toBe(false);
    expect(result.current.busy).toBe(false);

    // The older initial list resolves last and must never overwrite the sync outcome.
    await act(async () => {
      pendingList.resolve([
        makeRepo({ repositoryId: '99', name: 'old', fullName: 'acme/old' }),
      ]);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(result.current.repos).toEqual(syncedRepos);
    expect(result.current.notice).toBe('已同步 1 个仓库。');
    expect(result.current.loadError).toBeNull();
    expect(result.current.loading).toBe(false);
  });

  it('ignores reloads while sync owns state and performs exactly one bounded reload after a sync error', async () => {
    const listGithubRepos = vi.fn().mockResolvedValue([makeRepo()]);
    const listSources = vi.fn().mockResolvedValue([makeSource()]);
    const failure = {
      code: 'github-authorization-revoked',
      message: 'GitHub 授权已失效，请重新授权。',
    };
    const pendingSync = deferred<GitHubRepoSyncOutcome>();
    const syncGithubRepos = vi.fn(() => pendingSync.promise);
    const api = makeApi({ listGithubRepos, listSources, syncGithubRepos });
    const { result } = renderHook(() => useGithubRepos(api));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(listGithubRepos).toHaveBeenCalledOnce();

    let syncing!: Promise<void>;
    act(() => {
      syncing = result.current.sync();
    });
    expect(result.current.busy).toBe(true);

    // An explicit reload cannot start a competing load while the sync is in flight.
    await act(async () => {
      await result.current.reload();
    });
    expect(listGithubRepos).toHaveBeenCalledOnce();
    expect(listSources).toHaveBeenCalledOnce();

    await act(async () => {
      pendingSync.reject(failure);
      await syncing;
    });
    expect(result.current.actionError).toBe(failure.message);
    expect(listGithubRepos).toHaveBeenCalledTimes(2);
    expect(result.current.repos).toEqual([makeRepo()]);
    expect(result.current.loading).toBe(false);
    expect(result.current.busy).toBe(false);
    expect(syncGithubRepos).toHaveBeenCalledOnce();

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(listGithubRepos).toHaveBeenCalledTimes(2);
  });
});

describe('GitHub repository detail', () => {
  it('renders real detail fields, the stable external repository id, and source metadata times', async () => {
    const pending = deferred<GitHubRepo>();
    const getGithubRepo = vi.fn(() => pending.promise);
    const listSources = vi.fn().mockResolvedValue([makeSource()]);
    const api = makeApi({ getGithubRepo, listSources });
    renderAt('/github/42', api);

    expect(screen.getByText('正在读取 GitHub 仓库详情…')).toBeTruthy();

    const repo = makeRepo({ archived: true, fork: true });
    pending.resolve(repo);

    expect(await screen.findByRole('heading', { level: 1, name: 'acme/alpha' })).toBeTruthy();
    expect(getGithubRepo).toHaveBeenCalledWith('42');

    expect(within(detailField('repositoryId')).getByText('42')).toBeTruthy();
    expect(within(detailField('repositoryId')).getByText(/稳定身份/)).toBeTruthy();
    expect(within(detailField('installationId')).getByText('9001')).toBeTruthy();
    expect(within(detailField('ownerLogin')).getByText('acme')).toBeTruthy();
    expect(within(detailField('name')).getByText('alpha')).toBeTruthy();
    expect(within(detailField('fullName')).getByText('acme/alpha')).toBeTruthy();

    const htmlLink = within(detailField('htmlUrl')).getByRole('link', {
      name: 'https://github.com/acme/alpha',
    });
    expect(htmlLink.getAttribute('href')).toBe('https://github.com/acme/alpha');
    expect(within(detailField('description')).getByText('Alpha repo description')).toBeTruthy();
    expect(within(detailField('visibility')).getByText(/public · 公开/)).toBeTruthy();
    expect(within(detailField('archived')).getByText('是（已归档）')).toBeTruthy();
    expect(within(detailField('fork')).getByText('是（Fork）')).toBeTruthy();
    expect(within(detailField('defaultBranch')).getByText('main')).toBeTruthy();
    expect(within(detailField('freshness')).getByText('FRESH')).toBeTruthy();
    expect(within(detailField('freshness')).getByText('新鲜')).toBeTruthy();
    expect(within(detailField('lastSyncResult')).getByText('SUCCEEDED')).toBeTruthy();
    expect(within(detailField('lastSyncResult')).getByText('完整成功')).toBeTruthy();
    expect(within(detailField('lastSyncError')).getByText('无')).toBeTruthy();

    const times = [
      ['sourceCreatedAt', T0 - 70_000],
      ['sourceUpdatedAt', T0 - 60_000],
      ['sourcePushedAt', T0 - 50_000],
      ['firstSeenAt', T0 - 100_000],
      ['lastSyncedAt', T0 - 10_000],
      ['lastConfirmedAt', T0 - 10_000],
    ] as const;
    for (const [name, value] of times) {
      const time = detailField(name).querySelector('time');
      expect(time?.getAttribute('dateTime')).toBe(isoDateTime(value));
      expect(time?.textContent).toBe(localTimestamp(value));
    }
    expect(detailField('sourceUpdatedAt').textContent).toContain('来源元数据');
    expect(detailField('sourceUpdatedAt').textContent).toContain('不是事件时间');

    const detailPage = document.querySelector<HTMLElement>('.github-detail-page');
    expect(detailPage).not.toBeNull();
    const detail = within(detailPage as HTMLElement);
    expect(
      detail.queryAllByRole('button').filter((button) => !button.classList.contains('theme-toggle')),
    ).toHaveLength(0);
    expect(detail.getAllByRole('link').map((link) => link.textContent)).toEqual([
      '← 返回 GitHub 仓库列表',
      '在 GitHub 查看仓库',
      'https://github.com/acme/alpha',
    ]);
    expect(screen.getByRole('link', { name: 'GitHub' }).getAttribute('aria-current')).toBe('page');
  });

  it('keeps unknown branches, source times and sync results honest instead of inventing values', async () => {
    const repo = makeRepo({
      description: null,
      private: true,
      visibility: 'private',
      defaultBranch: null,
      sourceCreatedAt: null,
      sourceUpdatedAt: null,
      sourcePushedAt: null,
      lastSyncResult: null,
      lastSyncError: null,
      freshness: 'UNVERIFIED',
    });
    const api = makeApi({
      getGithubRepo: vi.fn().mockResolvedValue(repo),
      listSources: vi.fn().mockResolvedValue([]),
    });
    renderAt('/github/42', api);

    expect(await screen.findByRole('heading', { level: 1, name: 'acme/alpha' })).toBeTruthy();
    expect(within(detailField('description')).getByText('（无描述）')).toBeTruthy();
    expect(within(detailField('visibility')).getByText(/private · 私有/)).toBeTruthy();
    expect(within(detailField('defaultBranch')).getByText('未提供')).toBeTruthy();

    for (const name of ['sourceCreatedAt', 'sourceUpdatedAt', 'sourcePushedAt']) {
      expect(within(detailField(name)).getByText('未提供')).toBeTruthy();
      expect(detailField(name).querySelector('time')).toBeNull();
    }

    expect(within(detailField('freshness')).getByText('UNVERIFIED')).toBeTruthy();
    expect(within(detailField('freshness')).getByText('尚未确认')).toBeTruthy();
    expect(within(detailField('lastSyncResult')).getByText('尚无单仓库同步结果')).toBeTruthy();
    expect(within(detailField('lastSyncError')).getByText('无')).toBeTruthy();

    // No branch name or source timestamp is invented when GitHub did not provide one.
    expect(screen.queryByText('main')).toBeNull();
    expect(screen.queryByText('master')).toBeNull();
    expect(screen.queryByText('STALE')).toBeNull();
    expect(screen.queryByText('FRESH')).toBeNull();
  });

  it('shows the real not-found error and recovers on explicit retry', async () => {
    const notFound = { code: 'github-repo-not-found', message: '找不到这个已同步的 GitHub 仓库。' };
    const getGithubRepo = vi
      .fn()
      .mockRejectedValueOnce(notFound)
      .mockResolvedValueOnce(makeRepo({ repositoryId: '999' }));
    const listSources = vi.fn().mockResolvedValue([]);
    const api = makeApi({ getGithubRepo, listSources });
    renderAt('/github/999', api);

    expect(await screen.findByText(notFound.message)).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain(notFound.message);
    expect(getGithubRepo).toHaveBeenCalledWith('999');
    expect(screen.queryByRole('heading', { level: 1, name: 'acme/alpha' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '重试' }));

    expect(await screen.findByRole('heading', { level: 1, name: 'acme/alpha' })).toBeTruthy();
    expect(getGithubRepo).toHaveBeenCalledTimes(2);
    expect(getGithubRepo).toHaveBeenLastCalledWith('999');
    expect(within(detailField('repositoryId')).getByText('999')).toBeTruthy();
    expect(screen.queryByText(notFound.message)).toBeNull();
    expect(screen.getByRole('link', { name: '← 返回 GitHub 仓库列表' }).getAttribute('href')).toBe(
      '/github',
    );
  });

  it('keeps the GitHub navigation item active on /github/:repositoryId and returns to the real list', async () => {
    const api = makeApi({
      getGithubRepo: vi.fn().mockResolvedValue(makeRepo()),
      listSources: vi.fn().mockResolvedValue([]),
    });
    renderAt('/github/42', api);

    await screen.findByRole('heading', { level: 1, name: 'acme/alpha' });
    const nav = screen.getByRole('navigation', { name: '主导航' });
    expect(within(nav).getByRole('link', { name: 'GitHub' }).getAttribute('aria-current')).toBe(
      'page',
    );
    expect(within(nav).getByRole('link', { name: 'Projects' }).getAttribute('aria-current')).toBeNull();
    expect(within(nav).getByRole('link', { name: 'Settings' }).getAttribute('aria-current')).toBeNull();

    fireEvent.click(screen.getByRole('link', { name: '← 返回 GitHub 仓库列表' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'GitHub' })).toBeTruthy();
    expect(await screen.findByText('还没有加入同步范围的仓库')).toBeTruthy();
    expect(within(nav).getByRole('link', { name: 'GitHub' }).getAttribute('aria-current')).toBe(
      'page',
    );
  });

  it('never renders a stale repo when repositoryId changes while the first request is pending', async () => {
    const first = deferred<GitHubRepo>();
    const second = deferred<GitHubRepo>();
    const getGithubRepo = vi.fn((repositoryId: string) =>
      repositoryId === '42' ? first.promise : second.promise,
    );
    const api = makeApi({
      getGithubRepo,
      listSources: vi.fn().mockResolvedValue([]),
    });
    const router = createMemoryRouter(
      [{ path: '/github/:repositoryId', element: <GitHubRepoDetailPage api={api} /> }],
      { initialEntries: ['/github/42'] },
    );
    render(<RouterProvider router={router} />);

    expect(screen.getByText('正在读取 GitHub 仓库详情…')).toBeTruthy();
    expect(getGithubRepo).toHaveBeenCalledWith('42');

    await act(async () => {
      await router.navigate('/github/43');
    });
    expect(getGithubRepo).toHaveBeenCalledWith('43');

    const beta = makeRepo({
      repositoryId: '43',
      name: 'beta',
      fullName: 'acme/beta',
      htmlUrl: 'https://github.com/acme/beta',
      description: 'Beta repo description',
    });
    await act(async () => {
      second.resolve(beta);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'acme/beta' })).toBeTruthy();
    expect(within(detailField('repositoryId')).getByText('43')).toBeTruthy();

    // The previous route's request resolves last and must never show its stale repo.
    await act(async () => {
      first.resolve(makeRepo());
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.getByRole('heading', { level: 1, name: 'acme/beta' })).toBeTruthy();
    expect(screen.queryByText('acme/alpha')).toBeNull();
    expect(screen.queryByText('Alpha repo description')).toBeNull();
    expect(screen.getByText('Beta repo description')).toBeTruthy();
    expect(within(detailField('repositoryId')).getByText('43')).toBeTruthy();
    expect(getGithubRepo).toHaveBeenCalledTimes(2);
  });

  it('keeps the repository detail visible with an inline alert when source diagnostics fail', async () => {
    const message = '来源状态暂时不可用。';
    const api = makeApi({
      getGithubRepo: vi.fn().mockResolvedValue(makeRepo()),
      listSources: vi.fn().mockRejectedValue(new Error(message)),
    });
    renderAt('/github/42', api);

    expect(await screen.findByRole('heading', { level: 1, name: 'acme/alpha' })).toBeTruthy();
    expect(within(detailField('repositoryId')).getByText('42')).toBeTruthy();
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('无法读取 GitHub 来源状态：');
    expect(alert.textContent).toContain(message);
    expect(within(detailField('fullName')).getByText('acme/alpha')).toBeTruthy();
  });
});
