import { MemoryRouter } from 'react-router-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type {
  DesktopApi,
  GitHubAvailableRepository,
  GitHubConnection,
  GitHubRepo,
  GitHubRepositoryCatalog,
  HealthReport,
  Project,
  ProjectRepo,
  Source,
  SourceSyncRecord,
} from './api';
import DiagnosticsPage from './pages/DiagnosticsPage';

const T0 = 1_797_610_000_000;

function makeHealth(overrides: Partial<HealthReport> = {}): HealthReport {
  return {
    state: 'ready',
    databasePath: 'C:\\Users\\developer\\AppData\\Local\\DevDesk\\data\\devdesk.db',
    sqliteVersion: '3.46.0',
    journalMode: 'wal',
    foreignKeys: true,
    migrationVersion: 24,
    migrations: [{ version: 24, description: 'settings schema', success: true }],
    checkedAt: T0,
    ...overrides,
  };
}

function makeRecord(overrides: Partial<SourceSyncRecord> = {}): SourceSyncRecord {
  return {
    id: 'sync-1',
    sourceId: 'source',
    startedAt: T0,
    finishedAt: T0 + 20,
    result: 'SUCCEEDED',
    error: null,
    coverage: [],
    ...overrides,
  };
}

function makeSource(overrides: Partial<Source> = {}): Source {
  return {
    id: 'git',
    sourceType: 'GIT',
    providerKey: null,
    displayName: 'Git',
    enabled: true,
    health: { status: 'AVAILABLE', reason: null, checkedAt: T0 },
    refreshIntervalMs: 300_000,
    ttlMs: 900_000,
    freshness: 'FRESH',
    lastSuccessAt: T0,
    latestSync: makeRecord({ sourceId: 'git' }),
    history: [],
    scopes: [],
    ...overrides,
  };
}

function makeGithubSource(overrides: Partial<Source> = {}): Source {
  return makeSource({
    id: 'github',
    sourceType: 'GITHUB',
    displayName: 'GitHub',
    refreshIntervalMs: 900_000,
    ttlMs: 1_800_000,
    latestSync: makeRecord({ sourceId: 'github' }),
    ...overrides,
  });
}

function makeConnection(overrides: Partial<GitHubConnection> = {}): GitHubConnection {
  return {
    state: 'CONNECTED',
    connectedAt: T0 - 60_000,
    accessExpiresAt: T0 + 28_800_000,
    refreshExpiresAt: T0 + 15_897_600_000,
    lastRefreshedAt: null,
    lastError: null,
    needsRefresh: false,
    ...overrides,
  };
}

function makeRepo(repositoryId: string, fullName: string, overrides: Partial<GitHubRepo> = {}): GitHubRepo {
  return {
    repositoryId,
    installationId: '101',
    ownerLogin: fullName.split('/')[0] ?? 'acme',
    name: fullName.split('/')[1] ?? 'repo',
    fullName,
    htmlUrl: `https://github.com/${fullName}`,
    description: null,
    private: false,
    fork: false,
    archived: false,
    visibility: 'public',
    defaultBranch: 'main',
    sourceCreatedAt: T0,
    sourceUpdatedAt: T0,
    sourcePushedAt: T0,
    firstSeenAt: T0,
    lastSyncedAt: T0,
    lastConfirmedAt: T0,
    freshness: 'FRESH',
    lastSyncResult: 'SUCCEEDED',
    lastSyncError: null,
    openPullRequestCount: 0,
    openIssueCount: 0,
    lastActivityAt: null,
    ...overrides,
  };
}

function makeAvailableRepo(index: number): GitHubAvailableRepository {
  return {
    repositoryId: String(10_000 + index),
    installationId: '101',
    ownerLogin: 'acme',
    name: `repo-${index}`,
    fullName: `acme/repo-${index}`,
    htmlUrl: `https://github.com/acme/repo-${index}`,
    private: false,
  };
}

function makeCatalog(count: number, viewerLogin: string | null = 'alice'): GitHubRepositoryCatalog {
  return {
    available: Array.from({ length: count }, (_, index) => makeAvailableRepo(index)),
    problems: [],
    fetchedAt: T0,
    viewerLogin,
  };
}

function makeProjectRepo(externalRepoId: string, index: number): ProjectRepo {
  return {
    id: `repo-link-${index}`,
    projectId: 'project-1',
    provider: 'github',
    externalRepoId,
    locatorKind: 'network',
    repoUrl: `https://github.com/acme/repo-${externalRepoId}`,
    normalizedRepoUrl: `github.com/acme/repo-${externalRepoId}`,
    createdAt: T0,
    updatedAt: T0,
  };
}

function makeProject(id: string, externalRepoIds: string[]): Project {
  return {
    id,
    name: `Project ${id}`,
    description: null,
    status: 'active',
    mergedIntoProjectId: null,
    createdAt: T0,
    updatedAt: T0,
    paths: [],
    repos: externalRepoIds.map((repositoryId, index) => makeProjectRepo(repositoryId, index)),
    repoCandidates: [],
  };
}

function makeApi(overrides: Partial<DesktopApi> = {}): DesktopApi {
  return {
    getHealth: vi.fn().mockResolvedValue(makeHealth()),
    listPersistenceChecks: vi.fn().mockResolvedValue([]),
    createPersistenceCheck: vi.fn(),
    listSources: vi.fn().mockResolvedValue([]),
    setSourceEnabled: vi.fn(),
    refreshSource: vi.fn(),
    getGitHubConnection: vi.fn().mockResolvedValue(makeConnection({ state: 'DISCONNECTED' })),
    listGithubRepos: vi.fn().mockResolvedValue([]),
    listProjects: vi.fn().mockResolvedValue([]),
    listGithubAvailableRepositories: vi.fn().mockResolvedValue(makeCatalog(0)),
    listGithubSyncRepositories: vi.fn().mockResolvedValue([]),
    addGithubSyncRepositories: vi.fn().mockResolvedValue({ selected: [], problems: [] }),
    removeGithubSyncRepositories: vi.fn().mockResolvedValue([]),
    beginGitHubDeviceFlow: vi.fn(),
    pollGitHubDeviceFlow: vi.fn(),
    cancelGitHubDeviceFlow: vi.fn(),
    refreshGitHubCredentials: vi.fn(),
    clearGitHubCredentials: vi.fn(),
    ...overrides,
  } as unknown as DesktopApi;
}

function renderSettings(api: DesktopApi, state?: Record<string, unknown>) {
  return render(
    <MemoryRouter initialEntries={[{ pathname: '/settings', state }]}>
      <DiagnosticsPage api={api} />
    </MemoryRouter>,
  );
}

function countBox(label: string): HTMLElement {
  const element = Array.from(document.querySelectorAll<HTMLElement>('.settings-github-count')).find(
    (node) => node.querySelector('.settings-count-label')?.textContent === label,
  );
  if (!element) throw new Error(`GitHub count box ${label} is not rendered`);
  return element;
}

describe('Settings page', () => {
  it('renders one vertical page in the agreed order, with no alert and diagnostics collapsed', async () => {
    const api = makeApi({
      listSources: vi.fn().mockResolvedValue([makeSource()]),
    });
    renderSettings(api);

    expect(await screen.findByText('本地就绪')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toBeTruthy();
    expect(screen.getByText('连接、数据同步与本地状态')).toBeTruthy();
    expect(screen.getByRole('button', { name: '切换到浅色主题' })).toBeTruthy();
    expect(screen.queryByLabelText('数据异常提醒')).toBeNull();
    expect(screen.queryByLabelText('数据库诊断')).toBeNull();

    const sectionHeadings = screen
      .getAllByRole('heading', { level: 2 })
      .map((heading) => heading.textContent);
    expect(sectionHeadings.slice(0, 3)).toEqual([
      'GitHub 连接与数据',
      '数据源管理',
      '本地诊断',
    ]);
    expect(screen.getByRole('button', { name: '展开诊断' }).getAttribute('aria-expanded')).toBe('false');
  });

  it('shows a lightweight actionable alert and locates the GitHub section on click', async () => {
    const api = makeApi({
      getGitHubConnection: vi.fn().mockResolvedValue(makeConnection()),
      listSources: vi.fn().mockResolvedValue([
        makeGithubSource({
          freshness: 'STALE',
          latestSync: makeRecord({ sourceId: 'github', result: 'PARTIAL' }),
        }),
      ]),
      listGithubRepos: vi.fn().mockResolvedValue([
        makeRepo('1', 'acme/alpha', { lastSyncResult: 'FAILED' }),
      ]),
    });
    renderSettings(api);

    const alert = await screen.findByLabelText('数据异常提醒');
    expect(within(alert).getByText('1 项数据需要关注')).toBeTruthy();
    expect(within(alert).getByText('GitHub 同步部分完成')).toBeTruthy();
    expect(within(alert).queryByText('最近同步失败')).toBeNull();

    fireEvent.click(within(alert).getByRole('button'));
    await waitFor(() => {
      expect(document.getElementById('settings-github-section')?.classList.contains('is-target')).toBe(true);
      expect(document.activeElement?.id).toBe('settings-github-section');
    });
  });

  it('aggregates different sources, expands the compact locator, and opens the target row', async () => {
    const git = makeSource({
      id: 'git',
      displayName: 'Git',
      health: { status: 'UNAVAILABLE', reason: null, checkedAt: T0 },
    });
    const github = makeGithubSource({ freshness: 'STALE' });
    const api = makeApi({ listSources: vi.fn().mockResolvedValue([git, github]) });
    renderSettings(api);

    const alert = await screen.findByLabelText('数据异常提醒');
    expect(within(alert).getByText('2 项数据需要关注')).toBeTruthy();
    expect(within(alert).getByText('Git 不可用')).toBeTruthy();
    expect(within(alert).queryByRole('button', { name: /定位/ })).toBeNull();

    fireEvent.click(within(alert).getByRole('button'));
    const locators = await screen.findByRole('list', { name: '需要关注的问题' });
    const listButtons = within(locators).getAllByRole('button');
    expect(listButtons.map((button) => button.textContent)).toEqual([
      'Git 不可用定位',
      'GitHub 数据已过期定位',
    ]);
    fireEvent.click(listButtons[0]);

    await waitFor(() => {
      expect(document.getElementById('settings-source-git')?.classList.contains('is-target')).toBe(true);
      expect(document.activeElement?.id).toBe('settings-source-git');
    });
    expect(screen.getByRole('button', { name: '收起 Git 的详情' })).toBeTruthy();
    expect(screen.getByText('覆盖范围与鲜度')).toBeTruthy();
  });

  it('locates a local attention item and expands local diagnostics automatically', async () => {
    const api = makeApi({
      getHealth: vi.fn().mockResolvedValue(makeHealth({ state: 'attention', foreignKeys: false })),
    });
    renderSettings(api);

    const alert = await screen.findByLabelText('数据异常提醒');
    expect(within(alert).getByText('本地运行需要检查')).toBeTruthy();
    fireEvent.click(within(alert).getByRole('button'));

    expect(await screen.findByLabelText('数据库诊断')).toBeTruthy();
    expect(screen.getByRole('button', { name: '收起' })).toBeTruthy();
    await waitFor(() => {
      expect(document.getElementById('settings-local-diagnostics')?.classList.contains('is-target')).toBe(true);
      expect(document.activeElement?.id).toBe('settings-local-diagnostics');
    });
  });

  it('shows real GitHub account/sync details, separate counts, sorted attention rows, and overflow', async () => {
    const repos = [
      makeRepo('1', 'acme/error-z', { lastSyncResult: 'FAILED' }),
      makeRepo('2', 'acme/error-a', { lastSyncResult: 'PARTIAL' }),
      makeRepo('3', 'acme/stale-a', { freshness: 'STALE' }),
      makeRepo('4', 'acme/stale-b', { freshness: 'STALE' }),
      makeRepo('5', 'acme/stale-c', { freshness: 'STALE' }),
      makeRepo('6', 'acme/stale-d', { freshness: 'STALE' }),
      makeRepo('7', 'acme/unverified', { freshness: 'UNVERIFIED', lastSyncResult: null }),
      makeRepo('8', 'acme/healthy'),
    ];
    const projects = [
      makeProject('p1', ['1001', '1002', '1002']),
      makeProject('p2', ['1001', '1003']),
    ];
    const api = makeApi({
      getGitHubConnection: vi.fn().mockResolvedValue(makeConnection()),
      listSources: vi.fn().mockResolvedValue([makeGithubSource()]),
      listGithubAvailableRepositories: vi.fn().mockResolvedValue(makeCatalog(50, 'alice')),
      listGithubRepos: vi.fn().mockResolvedValue(repos),
      listProjects: vi.fn().mockResolvedValue(projects),
    });
    renderSettings(api);

    expect(await screen.findByText('@alice')).toBeTruthy();
    expect(await screen.findByRole('heading', { name: 'GitHub 连接与数据' })).toBeTruthy();
    expect(screen.getByText('GitHub 已连接')).toBeTruthy();
    expect(screen.getByText('已安装')).toBeTruthy();
    expect(screen.getByText('授权有效')).toBeTruthy();
    expect(screen.getByText('完整成功')).toBeTruthy();

    expect(await within(countBox('已授权仓库')).findByText('50')).toBeTruthy();
    expect(within(countBox('已关联项目')).getByText('3')).toBeTruthy();
    expect(within(countBox('仓库数据')).getByText('6 个需关注')).toBeTruthy();
    expect(within(countBox('仓库数据')).getByText('采集异常 2 · 数据过期 4')).toBeTruthy();

    const rows = Array.from(document.querySelectorAll<HTMLElement>('.settings-repo-list li'));
    expect(rows).toHaveLength(5);
    expect(rows.map((row) => row.querySelector('.settings-repo-name')?.textContent)).toEqual([
      'acme/error-a',
      'acme/error-z',
      'acme/stale-a',
      'acme/stale-b',
      'acme/stale-c',
    ]);
    expect(screen.getByRole('link', { name: /另有 1 个，在 GitHub 中查看/ }).getAttribute('href')).toBe('/github');
    expect(screen.queryByText('acme/unverified')).toBeNull();

    const alert = screen.getByLabelText('数据异常提醒');
    expect(within(alert).getByText('1 项数据需要关注')).toBeTruthy();
    expect(within(alert).getByText('GitHub 仓库采集异常')).toBeTruthy();
  });

  it('does not let an empty or unverified repository list become an alert', async () => {
    const api = makeApi({
      getGitHubConnection: vi.fn().mockResolvedValue(makeConnection()),
      listSources: vi.fn().mockResolvedValue([makeGithubSource()]),
      listGithubAvailableRepositories: vi.fn().mockResolvedValue(makeCatalog(0)),
      listGithubRepos: vi.fn().mockResolvedValue([
        makeRepo('1', 'acme/unverified', { freshness: 'UNVERIFIED', lastSyncResult: null }),
      ]),
      listProjects: vi.fn().mockResolvedValue([]),
    });
    renderSettings(api);

    expect(await screen.findByText('GitHub 已连接')).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('需要关注的仓库')).toBeNull());
    expect(screen.queryByLabelText('数据异常提醒')).toBeNull();
    expect(within(countBox('仓库数据')).getByText('暂无需要关注的仓库')).toBeTruthy();
  });

  it('hides GitHub attention when the GitHub source is disabled and removes alerts after a source toggle', async () => {
    const github = makeGithubSource({ enabled: false });
    const at = makeSource({
      id: 'git',
      displayName: 'Git',
      health: { status: 'UNAVAILABLE', reason: null, checkedAt: T0 },
    });
    const setSourceEnabled = vi.fn().mockImplementation(async (_id: string, enabled: boolean) => ({
      ...at,
      enabled,
    }));
    const api = makeApi({
      getGitHubConnection: vi.fn().mockResolvedValue(makeConnection()),
      listSources: vi.fn().mockResolvedValue([at, github]),
      listGithubAvailableRepositories: vi.fn().mockResolvedValue(makeCatalog(4, 'alice')),
      listGithubRepos: vi.fn().mockResolvedValue([
        makeRepo('1', 'acme/alpha', { lastSyncResult: 'FAILED' }),
      ]),
      setSourceEnabled,
    });
    renderSettings(api);

    const alert = await screen.findByLabelText('数据异常提醒');
    expect(within(alert).getByText('Git 不可用')).toBeTruthy();
    expect(screen.queryByText('需要关注的仓库')).toBeNull();
    expect(within(countBox('仓库数据')).getByText('数据源已停用')).toBeTruthy();
    expect(screen.queryByLabelText('数据异常提醒')).not.toBeNull();
    expect(screen.getByText(/GitHub 数据源已停用；下方不再列出需要关注的仓库/)).toBeTruthy();

    fireEvent.click(screen.getByRole('checkbox', { name: '启用 Git' }));
    await waitFor(() => expect(setSourceEnabled).toHaveBeenCalledWith('git', false));
    await waitFor(() => expect(screen.queryByLabelText('数据异常提醒')).toBeNull());
  });

  it('shows unknown counts honestly when catalog/projects reads fail', async () => {
    const api = makeApi({
      getGitHubConnection: vi.fn().mockResolvedValue(makeConnection()),
      listSources: vi.fn().mockResolvedValue([makeGithubSource()]),
      listGithubAvailableRepositories: vi.fn().mockRejectedValue(new Error('GitHub API unavailable')),
      listProjects: vi.fn().mockRejectedValue(new Error('projects locked')),
      listGithubRepos: vi.fn().mockResolvedValue([]),
    });
    renderSettings(api);

    expect(await screen.findByText('GitHub 已连接')).toBeTruthy();
    await waitFor(() => {
      expect(within(countBox('已授权仓库')).getByText('暂时不可用')).toBeTruthy();
      expect(within(countBox('已关联项目')).getByText('暂时不可用')).toBeTruthy();
    });
    expect(screen.getByText(/无法读取已关联项目：projects locked/)).toBeTruthy();
    expect(screen.getByText(/无法读取 GitHub App 可访问仓库：GitHub API unavailable/)).toBeTruthy();
  });

  it('keeps account management and repository-scope details behind a disclosure, and opens it for guide links', async () => {
    const api = makeApi({
      getGitHubConnection: vi.fn().mockResolvedValue(makeConnection()),
      listSources: vi.fn().mockResolvedValue([makeGithubSource()]),
      listGithubAvailableRepositories: vi.fn().mockResolvedValue(makeCatalog(2, 'alice')),
    });
    const { unmount } = renderSettings(api);
    expect(await screen.findByText('@alice')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: '允许 DevDesk 读取 GitHub' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /管理 GitHub 连接与同步范围/ }));
    expect(await screen.findByRole('heading', { name: '允许 DevDesk 读取 GitHub' })).toBeTruthy();
    await screen.findByRole('heading', { name: 'DevDesk 可以读取的仓库' });
    expect(api.getGitHubConnection).toHaveBeenCalled();
    unmount();
  });

  it('opens the GitHub management disclosure when navigated from the project guide', async () => {
    const api = makeApi({
      getGitHubConnection: vi.fn().mockResolvedValue(makeConnection()),
      listSources: vi.fn().mockResolvedValue([makeGithubSource()]),
      listGithubAvailableRepositories: vi.fn().mockResolvedValue(makeCatalog(1, 'alice')),
    });
    renderSettings(api, { scrollTo: 'github-connection' });

    expect(await screen.findByRole('heading', { name: '允许 DevDesk 读取 GitHub' })).toBeTruthy();
    expect(await screen.findByRole('heading', { name: 'DevDesk 可以读取的仓库' })).toBeTruthy();
  });

  it('keeps GitHub repository links inside the authenticated read-only scope', async () => {
    const api = makeApi({
      getGitHubConnection: vi.fn().mockResolvedValue(makeConnection()),
      listSources: vi.fn().mockResolvedValue([makeGithubSource()]),
      listGithubAvailableRepositories: vi.fn().mockResolvedValue(makeCatalog(4, 'alice')),
      listGithubRepos: vi.fn().mockResolvedValue([
        makeRepo('42', 'acme/alpha', { freshness: 'STALE' }),
      ]),
    });
    renderSettings(api);

    expect(await screen.findByText('acme/alpha')).toBeTruthy();
    expect(
      screen.getByRole('link', { name: '查看 acme/alpha 的仓库详情' }).getAttribute('href'),
    ).toBe('/github/42');
  });
});
