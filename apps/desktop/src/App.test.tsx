import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import App from './App';
import type {
  BackupApi,
  BackupOverview,
  DesktopApi,
  HealthReport,
  PersistenceCheck,
} from './api';

const readyHealth: HealthReport = {
  state: 'ready',
  databasePath: 'C:\\Users\\developer\\AppData\\Local\\DevDesk\\data\\devdesk.db',
  sqliteVersion: '3.46.0',
  journalMode: 'wal',
  foreignKeys: true,
  migrationVersion: 1,
  migrations: [{ version: 1, description: 'initial persistence diagnostics', success: true }],
  checkedAt: 1_797_610_000_000,
};

function makeApi(overrides: Partial<DesktopApi> = {}): DesktopApi {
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

describe('DevDesk foundation health page', () => {
  function renderSettings(api: DesktopApi) {
    window.location.hash = '#/settings';
    return render(<App api={api} />);
  }

  it('shows loading first, then real diagnostics after the local section is expanded', async () => {
    const api = makeApi();
    renderSettings(api);

    expect(screen.getByText('正在读取本地状态…')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: '展开诊断' }));
    expect(screen.getByText(readyHealth.databasePath)).toBeTruthy();
    expect(screen.getByText('3.46.0')).toBeTruthy();
    expect(screen.getByText('WAL')).toBeTruthy();
    expect(screen.getByText('已启用')).toBeTruthy();
    expect(screen.getAllByText('v1')).toHaveLength(2);
    expect(screen.getByText('initial persistence diagnostics')).toBeTruthy();
    expect(api.getHealth).toHaveBeenCalledOnce();
    expect(api.listPersistenceChecks).toHaveBeenCalledOnce();
  });

  it('presents Settings with a plain title and purpose instead of the old foundation demo copy', async () => {
    renderSettings(makeApi());

    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeTruthy();
    expect(screen.getByText('连接、数据同步与本地状态')).toBeTruthy();
    expect(screen.queryByText(/最小桌面壳/)).toBeNull();
    expect(screen.queryByText(/没有隐藏的业务仪表盘/)).toBeNull();
    expect(screen.queryByText(/从可信的底层开始/)).toBeNull();
    expect(screen.queryByText(/TRUST THE FOUNDATION/)).toBeNull();
    expect(await screen.findByText('本地就绪')).toBeTruthy();
    expect(screen.getByRole('button', { name: '展开诊断' })).toBeTruthy();
  });

  it('shows a real error and lets the user retry the inspection', async () => {
    const getHealth = vi.fn().mockRejectedValueOnce(new Error('database locked')).mockResolvedValueOnce(readyHealth);
    const api = makeApi({ getHealth });
    renderSettings(api);

    fireEvent.click(await screen.findByRole('button', { name: '展开诊断' }));
    expect(await screen.findByText(/database locked/)).toBeTruthy();
    expect(screen.getByText('本地状态未知')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '重新检查' }));
    expect(await screen.findByText('数据库、Migration、外键约束与 WAL 均已确认。')).toBeTruthy();
    expect(getHealth).toHaveBeenCalledTimes(2);
  });

  it('does not report ready when the real health check reports attention', async () => {
    const api = makeApi({ getHealth: vi.fn().mockResolvedValue({ ...readyHealth, state: 'attention', foreignKeys: false }) });
    renderSettings(api);

    expect(await screen.findByText('本地需要检查')).toBeTruthy();
    expect(screen.getByText('本地运行需要检查')).toBeTruthy();
    expect(screen.queryByText('本地就绪')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '展开诊断' }));
    expect(screen.getByText('未启用')).toBeTruthy();
  });

  it('mounts the local backup panel in Settings when the desktop backup API is provided', async () => {
    const overview: BackupOverview = {
      backupDirectory: 'C:\\Users\\developer\\AppData\\Roaming\\com.devdesk.desktop\\backups',
      databaseBytes: 64_000,
      walBytes: 4_096,
      backupCount: 0,
      backupBytes: 0,
      anomalies: [],
      currentSchemaVersion: 23,
      latestSupportedSchemaVersion: 23,
    };
    const backup: BackupApi = {
      getOverview: vi.fn().mockResolvedValue(overview),
      pickDirectory: vi.fn().mockResolvedValue(null),
      pickBackupFile: vi.fn().mockResolvedValue(null),
      createBackup: vi.fn(),
      validateBackup: vi.fn(),
      restoreBackup: vi.fn(),
    };
    renderSettings(makeApi({ backup }));

    fireEvent.click(await screen.findByRole('button', { name: '展开诊断' }));
    expect(await screen.findByRole('heading', { name: '本地备份与恢复' })).toBeTruthy();
    expect(await screen.findByText(overview.backupDirectory)).toBeTruthy();
    expect(backup.getOverview).toHaveBeenCalledOnce();
  });

  it('rejects a blank persistence probe in the UI without calling IPC', async () => {
    const createPersistenceCheck = vi.fn();
    const api = makeApi({ createPersistenceCheck });
    renderSettings(api);
    fireEvent.click(await screen.findByRole('button', { name: '展开诊断' }));

    fireEvent.change(screen.getByLabelText('持久化验证内容'), { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: '写入本地数据库' }));
    expect(await screen.findByText('保存内容不能为空')).toBeTruthy();
    expect(createPersistenceCheck).not.toHaveBeenCalled();
    expect(screen.getByText('还没有验证记录。写入一条，然后完全退出并重新打开 DevDesk。')).toBeTruthy();
  });

  it('writes a trimmed probe and shows the returned record with the existing list', async () => {
    const saved: PersistenceCheck = { id: 'probe-1', note: '重启后这条还在吗？', createdAt: 1_797_610_123_000 };
    const createPersistenceCheck = vi.fn().mockResolvedValue(saved);
    const api = makeApi({ createPersistenceCheck });
    renderSettings(api);
    fireEvent.click(await screen.findByRole('button', { name: '展开诊断' }));

    const input = screen.getByLabelText('持久化验证内容');
    fireEvent.change(input, { target: { value: '  重启后这条还在吗？  ' } });
    fireEvent.click(screen.getByRole('button', { name: '写入本地数据库' }));

    expect(await screen.findByText('重启后这条还在吗？')).toBeTruthy();
    expect(createPersistenceCheck).toHaveBeenCalledWith('重启后这条还在吗？');
    expect((input as HTMLTextAreaElement).value).toBe('');
    expect(screen.getByText(/已保存到 SQLite/)).toBeTruthy();
    expect(screen.queryByText('还没有验证记录。写入一条，然后完全退出并重新打开 DevDesk。')).toBeNull();
  });

  it('preloads persisted records with an honest timestamp and shows write errors', async () => {
    const existing: PersistenceCheck = { id: 'probe-existing', note: '上次启动的记录', createdAt: 1_797_609_000_000 };
    const createPersistenceCheck = vi.fn().mockRejectedValue(new Error('disk full'));
    const api = makeApi({
      listPersistenceChecks: vi.fn().mockResolvedValue([existing]),
      createPersistenceCheck,
    });
    renderSettings(api);
    fireEvent.click(await screen.findByRole('button', { name: '展开诊断' }));
    expect(await screen.findByText('上次启动的记录')).toBeTruthy();
    expect(screen.getByTestId('probe-time-probe-existing').getAttribute('datetime')).toBe(new Date(existing.createdAt).toISOString());

    fireEvent.change(screen.getByLabelText('持久化验证内容'), { target: { value: '这次会失败' } });
    fireEvent.click(screen.getByRole('button', { name: '写入本地数据库' }));
    await waitFor(() => expect(screen.getByText('disk full')).toBeTruthy());
    expect(screen.getByText('上次启动的记录')).toBeTruthy();
  });
});
