import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import App from './App';
import type { DesktopApi, HealthReport, StartupFailure, StartupStatus } from './api';
import StartupRecovery from './pages/StartupRecovery';

const readyHealth: HealthReport = {
  state: 'ready',
  databasePath: 'C:\\Users\\developer\\AppData\\Roaming\\com.devdesk.desktop\\data\\devdesk.db',
  sqliteVersion: '3.46.0',
  journalMode: 'wal',
  foreignKeys: true,
  migrationVersion: 1,
  migrations: [{ version: 1, description: 'initial', success: true }],
  checkedAt: 1_797_610_000_000,
};

const failure: StartupFailure = {
  code: 'migration-failed',
  stage: 'migrate',
  title: '数据库结构升级失败',
  summary:
    'SQLite 文件可以打开，但 schema Migration 没有成功完成。为避免数据不一致，DevDesk 没有进入就绪状态。',
  reason: 'error returned from database: (code: 1) table persistence_checks already exists',
  advice: [
    '完全退出 DevDesk，先将数据目录复制到安全位置。',
    '确认你安装的是较新或与数据匹配的 DevDesk 版本。',
    '修复后回到此页点击“重试初始化”。',
  ],
  diagnostic: [
    'DevDesk startup diagnostics (redacted)',
    'app: DevDesk 0.1.0',
    'stage: migrate',
    'code: migration-failed',
    'reason: error returned from database: (code: 1) table persistence_checks already exists',
    'data: <APP_DATA>/data/devdesk.db',
    'logs: <APP_LOG>/devdesk.log',
  ].join('\n'),
  logLocation: '<APP_LOG>/devdesk.log',
  occurredAt: 1_797_610_000_000,
  appVersion: '0.1.0',
};

const failedStatus: StartupStatus = { state: 'failed', failure };
const readyStatus: StartupStatus = { state: 'ready' };

function makeFailedApi(overrides: Partial<DesktopApi> = {}): DesktopApi {
  return {
    getStartupStatus: vi.fn().mockResolvedValue(failedStatus),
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
    getGitHubConnection: vi.fn(),
    beginGitHubDeviceFlow: vi.fn(),
    pollGitHubDeviceFlow: vi.fn(),
    cancelGitHubDeviceFlow: vi.fn(),
    refreshGitHubCredentials: vi.fn(),
    clearGitHubCredentials: vi.fn(),
    listGithubSyncRepositories: vi.fn(),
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
    ...overrides,
  };
}

describe('startup recovery screen', () => {
  it('shows the real failure with advice and diagnostics, never READY or health checks', async () => {
    const api = makeFailedApi();
    render(<App api={api} />);

    expect(screen.getByText('正在读取本地状态…')).toBeTruthy();
    expect(
      await screen.findByRole('heading', { level: 1, name: 'DevDesk 无法打开本地数据库。' }),
    ).toBeTruthy();
    expect(screen.getByText('数据库结构升级失败')).toBeTruthy();
    expect(screen.getByText(failure.summary)).toBeTruthy();
    for (const tip of failure.advice) {
      expect(screen.getByText(tip)).toBeTruthy();
    }
    const diagnostic = screen.getByTestId('startup-diagnostic');
    expect(diagnostic.textContent).toBe(failure.diagnostic);
    expect(diagnostic.getAttribute('tabindex')).toBe('0');
    expect(diagnostic.textContent).toContain(failure.reason);
    expect(screen.getByText(/DevDesk 不会自动删除数据库/)).toBeTruthy();

    expect(screen.queryByText('本地就绪')).toBeNull();
    expect(screen.queryByText('READY')).toBeNull();
    expect(screen.queryByRole('navigation', { name: '主导航' })).toBeNull();
    expect(api.getHealth).not.toHaveBeenCalled();
    expect(api.listPersistenceChecks).not.toHaveBeenCalled();
  });

  it('copies the exact redacted diagnostics and announces success', async () => {
    const copy = vi.fn().mockResolvedValue(true);
    const onRetry = vi.fn();
    render(<StartupRecovery failure={failure} onRetry={onRetry} copy={copy} />);

    fireEvent.click(screen.getByRole('button', { name: '复制脱敏诊断' }));

    await waitFor(() => expect(copy).toHaveBeenCalledExactlyOnceWith(failure.diagnostic));
    expect(await screen.findByRole('status')).toBeTruthy();
    expect(screen.getByText('已复制脱敏诊断详情。')).toBeTruthy();
    expect(onRetry).not.toHaveBeenCalled();
  });

  it('keeps the diagnostic text selectable and explains manual copy when clipboard writing fails', async () => {
    const copy = vi.fn().mockRejectedValue(new Error('clipboard denied'));
    render(<StartupRecovery failure={failure} onRetry={vi.fn()} copy={copy} />);

    fireEvent.click(screen.getByRole('button', { name: '复制脱敏诊断' }));

    const alert = await screen.findByText(/无法写入剪贴板/);
    expect(alert.getAttribute('role')).toBe('alert');
    expect(alert.textContent).toContain('手动复制');
    expect(screen.getByTestId('startup-diagnostic').textContent).toBe(failure.diagnostic);
  });

  it('reports a false clipboard result without claiming success', async () => {
    const copy = vi.fn().mockResolvedValue(false);
    render(<StartupRecovery failure={failure} onRetry={vi.fn()} copy={copy} />);

    fireEvent.click(screen.getByRole('button', { name: '复制脱敏诊断' }));

    expect(await screen.findByText(/无法写入剪贴板/)).toBeTruthy();
    expect(screen.queryByText('已复制脱敏诊断详情。')).toBeNull();
  });

  it('retries through the startup API and enters the app only after a real ready status', async () => {
    const retryStartup = vi.fn().mockResolvedValue(readyStatus);
    const api = makeFailedApi({ retryStartup });
    window.location.hash = '#/settings';
    render(<App api={api} />);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'DevDesk 无法打开本地数据库。' }),
    ).toBeTruthy();
    expect(screen.queryByText('本地就绪')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '重试初始化' }));

    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeTruthy();
    expect(await screen.findByText('本地就绪')).toBeTruthy();
    expect(retryStartup).toHaveBeenCalledOnce();
    expect(api.getHealth).toHaveBeenCalledOnce();
    expect(screen.getByRole('navigation', { name: '主导航' })).toBeTruthy();
  });

  it('keeps the recovery screen with the new failure when retry still fails', async () => {
    const secondFailure: StartupFailure = {
      ...failure,
      code: 'permission-denied',
      stage: 'directory',
      title: '没有权限访问本地数据',
      summary: 'DevDesk 无法访问本机的应用数据位置（权限被拒绝）。',
      reason: 'Access is denied. (os error 5)',
      diagnostic: failure.diagnostic
        .replace('code: migration-failed', 'code: permission-denied')
        .replace(
          'reason: error returned from database: (code: 1) table persistence_checks already exists',
          'reason: Access is denied. (os error 5)',
        ),
    };
    const retryStartup = vi.fn().mockResolvedValue({ state: 'failed', failure: secondFailure });
    const api = makeFailedApi({ retryStartup });
    render(<App api={api} />);
    await screen.findByText('数据库结构升级失败');

    fireEvent.click(screen.getByRole('button', { name: '重试初始化' }));

    expect(await screen.findByRole('heading', { level: 2, name: '没有权限访问本地数据' })).toBeTruthy();
    expect(screen.getByTestId('startup-diagnostic').textContent).toContain(
      'reason: Access is denied. (os error 5)',
    );
    expect(screen.queryByText('本地就绪')).toBeNull();
    expect(screen.queryByText('READY')).toBeNull();
    expect(api.getHealth).not.toHaveBeenCalled();
    expect(retryStartup).toHaveBeenCalledOnce();
  });

  it('shows a retry IPC error without ever faking a ready state', async () => {
    const retryStartup = vi.fn().mockRejectedValue(new Error('IPC unavailable'));
    const api = makeFailedApi({ retryStartup });
    render(<App api={api} />);
    await screen.findByText('数据库结构升级失败');

    fireEvent.click(screen.getByRole('button', { name: '重试初始化' }));

    expect(await screen.findByText('重试没有完成：IPC unavailable')).toBeTruthy();
    expect(
      screen.getByRole('heading', { level: 1, name: 'DevDesk 无法打开本地数据库。' }),
    ).toBeTruthy();
    expect(screen.queryByText('本地就绪')).toBeNull();
    expect(api.getHealth).not.toHaveBeenCalled();
  });

  it('lets the settings page report an IPC failure when the startup status query itself is unavailable', async () => {
    const api = makeFailedApi({
      getStartupStatus: vi.fn().mockRejectedValue(new Error('Tauri IPC is unavailable')),
      getHealth: vi.fn().mockRejectedValue(new Error('无法连接到桌面 IPC')),
    });
    window.location.hash = '#/settings';
    render(<App api={api} />);

    fireEvent.click(await screen.findByRole('button', { name: '展开诊断' }));
    expect(await screen.findByText('无法读取本地状态')).toBeTruthy();
    expect(await screen.findByText('无法连接到桌面 IPC')).toBeTruthy();
    expect(screen.queryByText('本地就绪')).toBeNull();
    expect(screen.queryByText('DevDesk 无法打开本地数据库。')).toBeNull();
  });
});
