import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import desktopPackage from '../package.json';
import { ApplicationRoutes } from './App';
import type { DesktopApi, HealthReport } from './api';

const readyHealth: HealthReport = {
  state: 'ready',
  databasePath: 'C:\\Users\\developer\\AppData\\Local\\DevDesk\\data\\devdesk.db',
  sqliteVersion: '3.46.0',
  journalMode: 'wal',
  foreignKeys: true,
  migrationVersion: 1,
  migrations: [{ version: 1, description: 'initial', success: true }],
  checkedAt: 1_797_610_000_000,
};

function makeApi(): DesktopApi {
  return {
    getStartupStatus: vi.fn().mockResolvedValue({ state: 'ready' }),
    retryStartup: vi.fn(),
    getHealth: vi.fn().mockResolvedValue(readyHealth),
    listPersistenceChecks: vi.fn().mockResolvedValue([]),
    createPersistenceCheck: vi.fn(),
    listProjects: vi.fn().mockResolvedValue([]),
    pickProjectDirectory: vi.fn().mockResolvedValue(null),
    scanProjectDirectory: vi.fn(),
    confirmProjectCandidate: vi.fn(),
    getProject: vi.fn(),
    refreshProject: vi.fn(),
    openProjectPathInExplorer: vi.fn(),
    setProjectArchived: vi.fn(),
    mergeProjects: vi.fn(),
    splitProject: vi.fn(),
    addGitRootToProject: vi.fn(),
    addNonGitRootToProject: vi.fn(),
    shareProjectPath: vi.fn(),
    removeProjectPath: vi.fn(),
    listSources: vi.fn().mockResolvedValue([]),
    listAgents: vi.fn().mockResolvedValue([]),
    assignAgentSessionProject: vi.fn().mockResolvedValue([]),
    getAgentOpenReadiness: vi.fn().mockResolvedValue({ providers: {} }),
    openAgentApp: vi.fn().mockResolvedValue(undefined),
    openAgentSession: vi.fn().mockResolvedValue(undefined),
    openAgentSessionDirectory: vi.fn().mockResolvedValue(undefined),
    listTaskLinks: vi.fn().mockResolvedValue([]),
    createTaskLink: vi.fn().mockResolvedValue([]),
    unlinkTaskLink: vi.fn().mockResolvedValue([]),
    setSourceEnabled: vi.fn(),
    refreshSource: vi.fn(),
    getGitHubConnection: vi.fn().mockResolvedValue({
      state: 'DISCONNECTED',
      connectedAt: null,
      accessExpiresAt: null,
      refreshExpiresAt: null,
      lastRefreshedAt: null,
      lastError: null,
      needsRefresh: false,
    }),
    beginGitHubDeviceFlow: vi.fn(),
    pollGitHubDeviceFlow: vi.fn(),
    cancelGitHubDeviceFlow: vi.fn(),
    refreshGitHubCredentials: vi.fn(),
    clearGitHubCredentials: vi.fn(),
    listGithubSyncRepositories: vi.fn().mockResolvedValue([]),
    listGithubAvailableRepositories: vi.fn(),
    addGithubSyncRepositories: vi.fn(),
    removeGithubSyncRepositories: vi.fn(),
    listGithubRepos: vi.fn().mockResolvedValue([]),
    getGithubRepo: vi.fn(),
    syncGithubRepos: vi.fn(),
    listGithubPullRequests: vi.fn().mockResolvedValue({ pullRequests: [], latestSync: null }),
    getGithubPullRequest: vi.fn(),
    syncGithubPullRequests: vi.fn(),
    listGithubIssues: vi.fn().mockResolvedValue({ issues: [], latestSync: null }),
    getGithubIssue: vi.fn(),
    syncGithubIssues: vi.fn(),
    confirmProjectRepo: vi.fn(),
    updateProjectRepo: vi.fn(),
    removeProjectRepo: vi.fn(),
    listProjectRepoGithubMatches: vi.fn().mockResolvedValue([]),
    linkProjectRepoGithubRepo: vi.fn(),
    unlinkProjectRepoGithubRepo: vi.fn(),
    listTasks: vi.fn().mockResolvedValue([]),
    createTask: vi.fn(),
    updateTask: vi.fn(),
    setTaskStatus: vi.fn(),
    listDeletedTasks: vi.fn().mockResolvedValue([]),
    deleteTask: vi.fn(),
    restoreTask: vi.fn(),
    listActivityEvents: vi.fn().mockResolvedValue([]),
  };
}

function renderAt(path: string, api = makeApi()) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <ApplicationRoutes api={api} />
    </MemoryRouter>,
  );
  return api;
}

describe('application navigation shell', () => {
  it('renders all seven primary destinations grouped by function', () => {
    renderAt('/settings');
    const nav = screen.getByRole('navigation', { name: '主导航' });
    const links = within(nav).getAllByRole('link');
    expect(links.map((link) => link.textContent?.trim())).toEqual([
      'Overview',
      'Projects',
      'Tasks',
      'Activity',
      'Agents',
      'GitHub',
      'Settings',
    ]);
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/overview',
      '/projects',
      '/tasks',
      '/activity',
      '/agents',
      '/github',
      '/settings',
    ]);
    expect(within(nav).getByText('工作台')).toBeTruthy();
    expect(within(nav).getByText('连接')).toBeTruthy();
    expect(within(nav).getByText('系统')).toBeTruthy();
  });

  it('shows the current desktop package version in the sidebar', () => {
    renderAt('/settings');
    expect(screen.getByText(`v${desktopPackage.version}`)).toBeTruthy();
  });

  it('sends the root route to Overview and marks Overview current', async () => {
    const api = renderAt('/');
    const heading = await screen.findByRole('heading', { level: 1 });
    expect(heading.textContent).toMatch(/^(早上好|中午好|下午好|晚上好)。$/);
    expect(screen.getByRole('link', { name: 'Overview' }).getAttribute('aria-current')).toBe('page');
    expect(await screen.findByText('还没有 Task')).toBeTruthy();
    expect(api.listProjects).toHaveBeenCalledOnce();
    expect(api.listAgents).toHaveBeenCalledOnce();
    expect(api.getHealth).not.toHaveBeenCalled();
  });

  it('renders the real Agents page at /agents and marks Agents current', async () => {
    const api = renderAt('/agents');
    expect(await screen.findByRole('heading', { level: 1, name: 'Agents' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Agents' }).getAttribute('aria-current')).toBe('page');
    expect(await screen.findByText('还没有 Agent 来源')).toBeTruthy();
    expect(screen.queryByText('本地就绪')).toBeNull();
    expect(api.listAgents).toHaveBeenCalledOnce();
    expect(api.getHealth).not.toHaveBeenCalled();
    expect(api.listPersistenceChecks).not.toHaveBeenCalled();
    expect(api.listActivityEvents).not.toHaveBeenCalled();
  });

  it('renders the real Overview at /overview and marks Overview current', async () => {
    const api = renderAt('/overview');
    const heading = await screen.findByRole('heading', { level: 1 });
    expect(heading.textContent).toMatch(/^(早上好|中午好|下午好|晚上好)。$/);
    expect(screen.getByRole('link', { name: 'Overview' }).getAttribute('aria-current')).toBe('page');
    expect(await screen.findByText('还没有 Task')).toBeTruthy();
    expect(api.listProjects).toHaveBeenCalledOnce();
    expect(api.listTasks).toHaveBeenCalledOnce();
    expect(api.listActivityEvents).toHaveBeenCalledOnce();
    expect(api.getGitHubConnection).toHaveBeenCalledOnce();
    expect(api.listAgents).toHaveBeenCalledOnce();
    expect(api.getHealth).not.toHaveBeenCalled();
    expect(api.listPersistenceChecks).not.toHaveBeenCalled();
    // The Overview is a read-only composition: no Task write is triggered on load.
    expect(api.createTask).not.toHaveBeenCalled();
    expect(api.setTaskStatus).not.toHaveBeenCalled();
    expect(api.deleteTask).not.toHaveBeenCalled();
  });

  it('renders the real GitHub page at /github and marks GitHub current', async () => {
    const api = renderAt('/github');
    expect(await screen.findByRole('heading', { level: 1, name: 'GitHub' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'GitHub' }).getAttribute('aria-current')).toBe('page');
    expect(screen.queryByRole('heading', { level: 1, name: 'GitHub 尚未接入' })).toBeNull();
    expect(screen.queryByText('这里不会显示占位统计或虚构数据。')).toBeNull();
    expect(await screen.findByText('还没有可展示的仓库')).toBeTruthy();
    expect(api.listGithubRepos).toHaveBeenCalledOnce();
    expect(await screen.findByText(/GitHub 来源尚未初始化或尚未连接/)).toBeTruthy();
    expect(api.listSources).toHaveBeenCalledOnce();
    expect(api.getHealth).not.toHaveBeenCalled();
    expect(api.listPersistenceChecks).not.toHaveBeenCalled();
  });

  it('renders the real Projects page at /projects and marks Projects current', async () => {
    const api = renderAt('/projects');
    expect(await screen.findByRole('heading', { level: 1, name: 'Projects' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Projects' }).getAttribute('aria-current')).toBe('page');
    expect(screen.queryByRole('heading', { level: 1, name: 'Projects 尚未接入' })).toBeNull();
    expect(screen.getByText('还没有已确认的 Project')).toBeTruthy();
    expect(api.listProjects).toHaveBeenCalledOnce();
    expect(api.getHealth).not.toHaveBeenCalled();
    expect(api.listPersistenceChecks).not.toHaveBeenCalled();
  });

  it('renders the real Tasks kanban at /tasks and marks Tasks current', async () => {
    const api = renderAt('/tasks');
    expect(await screen.findByRole('heading', { level: 1, name: 'Tasks' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Tasks' }).getAttribute('aria-current')).toBe('page');
    expect(screen.queryByRole('heading', { level: 1, name: 'Tasks 尚未接入' })).toBeNull();
    expect(await screen.findByRole('region', { name: 'Task 看板' })).toBeTruthy();
    expect(await screen.findByText('还没有 Task')).toBeTruthy();
    expect(api.listTasks).toHaveBeenCalledOnce();
    expect(api.listProjects).toHaveBeenCalledOnce();
    expect(api.getHealth).not.toHaveBeenCalled();
    expect(api.listPersistenceChecks).not.toHaveBeenCalled();
  });

  it('renders the real read-only Activity timeline at /activity and marks Activity current', async () => {
    const api = renderAt('/activity');
    expect(await screen.findByRole('heading', { level: 1, name: 'Activity' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Activity' }).getAttribute('aria-current')).toBe('page');
    expect(screen.queryByRole('heading', { level: 1, name: 'Activity 尚未接入' })).toBeNull();
    expect(screen.queryByText('这里不会显示占位统计或虚构数据。')).toBeNull();
    expect(await screen.findByText('所选范围内没有已确认发生时间的记录')).toBeTruthy();
    expect(screen.getByRole('button', { name: '今天' }).getAttribute('aria-pressed')).toBe('true');
    expect(api.listActivityEvents).toHaveBeenCalledOnce();
    expect(api.listProjects).toHaveBeenCalledOnce();
    expect(api.getHealth).not.toHaveBeenCalled();
    expect(api.listPersistenceChecks).not.toHaveBeenCalled();
    // The timeline never renders any Task/database write control.
    expect(api.createTask).not.toHaveBeenCalled();
    expect(api.setTaskStatus).not.toHaveBeenCalled();
    expect(api.deleteTask).not.toHaveBeenCalled();
  });

  it('navigates from Agents to diagnostics with keyboard-activatable links', async () => {
    const api = renderAt('/agents');
    expect(await screen.findByRole('heading', { level: 1, name: 'Agents' })).toBeTruthy();
    const settings = screen.getByRole('link', { name: 'Settings' });
    fireEvent.click(settings);
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeTruthy();
    expect(await screen.findByText('本地就绪')).toBeTruthy();
    expect(settings.getAttribute('aria-current')).toBe('page');
    expect(api.getHealth).toHaveBeenCalledOnce();
  });
});
