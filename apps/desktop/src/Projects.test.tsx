import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApplicationRoutes } from './App';
import type {
  ActivityEvent,
  AddProjectPathResult,
  AgentProvider,
  AgentSession,
  ConfirmProjectRepoResult,
  DesktopApi,
  GitHubAvailableRepository,
  GitHubConnection,
  GitHubRepo,
  GitHubRepoMatchInfo,
  GitHubRepoSyncOutcome,
  GitHubRepositoryCatalog,
  GitHubSyncRepository,
  GitSnapshot,
  Project,
  ProjectCandidate,
  ProjectPath,
  ProjectRepo,
  ProjectRepoCandidate,
  ProjectRepoGithubMatch,
  RemoteLocatorKind,
  ScanResult,
} from './api';

const T0 = 1_797_610_000_000;
const COMMIT_HASH = 'a'.repeat(40);
const DETACHED_HASH = 'b'.repeat(40);

beforeEach(() => {
  window.localStorage.removeItem('devdesk.projects.scanFeedback.v1');
});

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function snapshot(overrides: Partial<GitSnapshot> = {}): GitSnapshot {
  return {
    head: { kind: 'branch', name: 'main', unborn: false, oid: COMMIT_HASH },
    workingTree: { clean: true, staged: 0, modified: 0, untracked: 0, conflicted: 0 },
    recentCommit: {
      hash: COMMIT_HASH,
      subject: 'initial commit',
      committedAt: T0 - 60_000,
    },
    remotes: [{ name: 'origin', url: 'https://example.com/team/demo.git', redacted: false }],
    observedAt: T0,
    ...overrides,
  };
}

function makeCandidate(name = 'alpha', overrides: Partial<ProjectCandidate> = {}): ProjectCandidate {
  return {
    rootPath: `C:\\work\\${name}`,
    canonicalPathHash: `hash-${name}`,
    suggestedName: name,
    git: snapshot(),
    sharedRemoteHints: [],
    ...overrides,
  };
}

function makePath(name = 'demo', overrides: Partial<ProjectPath> = {}): ProjectPath {
  return {
    id: `path-${name}`,
    rootPath: `C:\\work\\${name}`,
    canonicalPathHash: `hash-${name}`,
    kind: 'git',
    isPrimary: true,
    lastScannedAt: T0,
    lastVerifiedAt: T0,
    availability: 'available',
    availabilityIssue: null,
    snapshot: snapshot(),
    ...overrides,
  };
}

function makeProject(name = 'demo', overrides: Partial<Project> = {}): Project {
  return {
    id: `project-${name}`,
    name,
    description: null,
    status: 'active',
    mergedIntoProjectId: null,
    createdAt: T0 - 10_000,
    updatedAt: T0,
    paths: [makePath(name)],
    repos: [],
    repoCandidates: [],
    ...overrides,
  };
}

function makeRepo(name = 'app', overrides: Partial<ProjectRepo> = {}): ProjectRepo {
  const repoUrl = `example.com/team/${name}`;
  return {
    id: `repo-${name}`,
    projectId: 'project-demo',
    provider: 'local',
    externalRepoId: null,
    locatorKind: 'network',
    repoUrl,
    normalizedRepoUrl: repoUrl,
    createdAt: T0 - 5_000,
    updatedAt: T0 - 1_000,
    ...overrides,
  };
}

function makeRepoCandidate(
  name = 'app',
  overrides: Partial<ProjectRepoCandidate> = {},
): ProjectRepoCandidate {
  const locator = `example.com/team/${name}`;
  return {
    normalizedLocator: locator,
    locatorKind: 'network',
    confirmed: false,
    evidence: [
      {
        projectPathId: 'path-demo',
        rootPath: 'C:\\work\\demo',
        remoteName: 'origin',
        observedUrl: `https://${locator}.git`,
        redacted: false,
        observedAt: T0,
        pathAvailable: true,
      },
    ],
    ...overrides,
  };
}

function emptyScan(overrides: Partial<ScanResult> = {}): ScanResult {
  return {
    scanRoot: 'C:\\work',
    scannedAt: T0,
    candidates: [],
    alreadyConfirmed: [],
    warnings: [],
    coverage: {
      visitedDirectories: 0,
      filteredDirectories: 0,
      skippedLinks: 0,
      limitHits: [],
      warningsOmitted: 0,
    },
    ...overrides,
  };
}

function makeActivity(
  id: string,
  projectId: string | null,
  occurredAt: number | null,
  overrides: Partial<ActivityEvent> = {},
): ActivityEvent {
  return {
    id,
    projectId,
    sourceType: 'GIT',
    sourceId: 'source-git',
    eventType: 'GIT_COMMIT_CREATED',
    title: 'commit',
    description: null,
    payloadJson: null,
    occurredAt,
    collectedAt: Date.now(),
    timeSource: null,
    isBackfilled: false,
    dedupeKey: null,
    ...overrides,
  };
}

function makeApi(overrides: Partial<DesktopApi> = {}): DesktopApi {
  const providedGetProject = overrides.getProject ?? vi.fn();
  const loadedProjects = new Map<string, Project>();
  // Project detail automatically re-observes on entry. Unless a test overrides the
  // observation result, the default returns the just-loaded Project without re-reading it.
  const getProject = vi.fn(async (projectId: string) => {
    const project = await providedGetProject(projectId);
    if (project) loadedProjects.set(projectId, project);
    return project;
  });
  const refreshProject = overrides.refreshProject ?? vi.fn(async (projectId: string) => {
    const project = loadedProjects.get(projectId);
    if (!project) {
      throw { code: 'project-not-found', message: '找不到这个已确认的 Project。' };
    }
    return project;
  });
  const api: DesktopApi = {
    getStartupStatus: vi.fn().mockResolvedValue({ state: 'ready' }),
    retryStartup: vi.fn(),
    getHealth: vi.fn(),
    listPersistenceChecks: vi.fn().mockResolvedValue([]),
    createPersistenceCheck: vi.fn(),
    listProjects: vi.fn().mockResolvedValue([]),
    pickProjectDirectory: vi.fn().mockResolvedValue(null),
    scanProjectDirectory: vi.fn(),
    confirmProjectCandidate: vi.fn(),
    openProjectPathInExplorer: vi.fn().mockResolvedValue(undefined),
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
    getProject,
    refreshProject,
  };
  return api;
}

function renderAt(path: string, api: DesktopApi) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <ApplicationRoutes api={api} />
    </MemoryRouter>,
  );
  return api;
}

describe('Projects list and scanning', () => {
  it('loads confirmed projects and shows an honest empty state without inventing data', async () => {
    const api = makeApi();
    renderAt('/projects', api);

    expect(screen.getByRole('heading', { level: 1, name: 'Projects' })).toBeTruthy();
    expect(screen.getByText('正在读取已确认项目…')).toBeTruthy();
    expect(await screen.findByText('还没有已确认的 Project')).toBeTruthy();
    expect(screen.getByText(/候选不会自动成为 Project/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'demo' })).toBeNull();
    expect(api.listProjects).toHaveBeenCalledOnce();
    expect(api.scanProjectDirectory).not.toHaveBeenCalled();
    expect(api.getHealth).not.toHaveBeenCalled();
    expect(api.listPersistenceChecks).not.toHaveBeenCalled();
    expect(screen.getByRole('link', { name: 'Projects' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByText('还没有已确认的 Project').closest('[role="status"]')).toBeTruthy();
  });

  it('shows a real projects read error and retries it', async () => {
    const listProjects = vi
      .fn()
      .mockRejectedValueOnce({ code: 'database-error', message: '本地 Project 数据读取或保存失败，请重试。' })
      .mockResolvedValueOnce([makeProject('demo')]);
    const api = makeApi({ listProjects });
    renderAt('/projects', api);

    expect(await screen.findByText('无法读取已确认项目')).toBeTruthy();
    expect(screen.getByText('本地 Project 数据读取或保存失败，请重试。')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'Projects' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));

    expect(await screen.findByRole('link', { name: 'demo' })).toBeTruthy();
    expect(listProjects).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('无法读取已确认项目')).toBeNull();
  });

  it('validates the directory, sends the trimmed path and shows visible scan loading', async () => {
    const pending = deferred<ScanResult>();
    const scanProjectDirectory = vi.fn().mockReturnValue(pending.promise);
    const api = makeApi({ scanProjectDirectory });
    renderAt('/projects', api);
    await screen.findByText('还没有已确认的 Project');

    fireEvent.click(screen.getByRole('button', { name: '扫描工作副本' }));
    expect(await screen.findByText('请输入要扫描的目录路径。')).toBeTruthy();
    expect(scanProjectDirectory).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('扫描目录'), { target: { value: '   C:\\work   ' } });
    fireEvent.click(screen.getByRole('button', { name: '扫描工作副本' }));

    expect(scanProjectDirectory).toHaveBeenCalledWith('C:\\work');
    expect(screen.getByText('正在扫描本地工作副本…')).toBeTruthy();
    const scanningButton = screen.getByRole('button', { name: '正在扫描…' });
    expect((scanningButton as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText('没有待确认的候选')).toBeNull();

    await act(async () => {
      pending.resolve(emptyScan());
    });

    expect(await screen.findByText('没有待确认的候选')).toBeTruthy();
    expect(screen.getByRole('button', { name: '扫描工作副本' })).toBeTruthy();
    expect(screen.queryByText('正在扫描本地工作副本…')).toBeNull();
    expect(screen.queryByRole('article')).toBeNull();
  });

  it('shows scan warnings, already-confirmed paths and the specific limit honestly', async () => {
    const scan = emptyScan({
      alreadyConfirmed: [{ projectId: 'project-demo', projectName: 'demo', rootPath: 'C:\\work\\demo' }],
      warnings: [
        {
          directory: 'broken',
          code: 'not-a-worktree',
          message: '该目录不是可读取的 Git 工作副本。',
        },
      ],
      coverage: {
        visitedDirectories: 5000,
        filteredDirectories: 12,
        skippedLinks: 2,
        limitHits: [
          {
            kind: 'directory-limit',
            limit: 5000,
            observed: 5000,
            directory: '.',
          },
        ],
        warningsOmitted: 0,
      },
    });
    const api = makeApi({ scanProjectDirectory: vi.fn().mockResolvedValue(scan) });
    renderAt('/projects', api);
    await screen.findByText('还没有已确认的 Project');

    fireEvent.change(screen.getByLabelText('扫描目录'), { target: { value: 'C:\\work' } });
    fireEvent.click(screen.getByRole('button', { name: '扫描工作副本' }));

    expect(await screen.findByText('没有待确认的候选')).toBeTruthy();
    expect(screen.getByText(/已有 1 个已确认项目未重复列出/)).toBeTruthy();
    expect(screen.getByText('broken')).toBeTruthy();
    expect(screen.getByText('该目录不是可读取的 Git 工作副本。')).toBeTruthy();
    expect(screen.getByText('不是有效的 Git 工作副本')).toBeTruthy();
    expect(screen.getByText('not-a-worktree')).toBeTruthy();
    expect(screen.getByText(/检查了 5000 个目录/)).toBeTruthy();
    expect(screen.getByText(/按名称跳过 12 个目录，跳过 2 个符号链接/)).toBeTruthy();
    expect(screen.getByText('达到目录数上限')).toBeTruthy();
    expect(screen.getByText(/已检查 5000 个目录，达到目录数上限（5000）/)).toBeTruthy();
    expect(screen.getByText(/分成几个项目文件夹分别扫描/)).toBeTruthy();
    expect(screen.queryByText(/扫描达到安全上限，结果可能不完整/)).toBeNull();
    // Scanning does not make the already-confirmed Project appear until listProjects says so.
    expect(screen.queryByRole('link', { name: 'demo' })).toBeNull();
  });

  it('explains depth and worktree limits and omitted warnings without calling them a generic safety limit', async () => {
    const scan = emptyScan({
      coverage: {
        visitedDirectories: 420,
        filteredDirectories: 0,
        skippedLinks: 0,
        limitHits: [
          { kind: 'depth-limit', limit: 8, observed: 8, directory: 'packages/app' },
          { kind: 'worktree-limit', limit: 200, observed: 200, directory: '.' },
        ],
        warningsOmitted: 3,
      },
    });
    const api = makeApi({ scanProjectDirectory: vi.fn().mockResolvedValue(scan) });
    renderAt('/projects', api);
    await screen.findByText('还没有已确认的 Project');
    fireEvent.change(screen.getByLabelText('扫描目录'), { target: { value: 'C:\\work' } });
    fireEvent.click(screen.getByRole('button', { name: '扫描工作副本' }));

    expect(await screen.findByText('达到递归深度上限')).toBeTruthy();
    expect(screen.getByText(/“packages\/app”时达到 8 层递归上限/)).toBeTruthy();
    expect(screen.getByText('达到工作副本数量上限')).toBeTruthy();
    expect(screen.getByText(/已找到 200 个工作副本，达到数量上限（200）/)).toBeTruthy();
    expect(screen.getByText(/另有 3 条提示未列出（已达到提示记录上限）/)).toBeTruthy();
    expect(screen.getByText(/目录扫描仍已继续/)).toBeTruthy();
    expect(screen.queryByText(/扫描达到安全上限/)).toBeNull();
  });

  it('shows a structured scan error without clearing already confirmed projects', async () => {
    const listProjects = vi.fn().mockResolvedValue([makeProject('existing')]);
    const scanProjectDirectory = vi.fn().mockRejectedValue({
      code: 'scan-root-unavailable',
      message: '无法访问扫描目录：目录不存在或不可读取。',
    });
    const api = makeApi({ listProjects, scanProjectDirectory });
    renderAt('/projects', api);
    expect(await screen.findByRole('link', { name: 'existing' })).toBeTruthy();

    const input = screen.getByLabelText('扫描目录');
    fireEvent.change(input, { target: { value: 'C:\\missing' } });
    fireEvent.click(screen.getByRole('button', { name: '扫描工作副本' }));

    expect(await screen.findByText('无法访问扫描目录：目录不存在或不可读取。')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'existing' })).toBeTruthy();
    expect((input as HTMLInputElement).value).toBe('C:\\missing');
    expect(screen.getByRole('button', { name: '扫描工作副本' })).toBeTruthy();
    expect(screen.queryByRole('article')).toBeNull();
    expect(listProjects).toHaveBeenCalledOnce();
  });

  it('keeps a prominent last scan result after leaving and returning to Projects', async () => {
    const scan = emptyScan({
      coverage: {
        visitedDirectories: 7,
        filteredDirectories: 1,
        skippedLinks: 0,
        limitHits: [],
        warningsOmitted: 0,
      },
    });
    const api = makeApi({ scanProjectDirectory: vi.fn().mockResolvedValue(scan) });
    renderAt('/projects', api);
    await screen.findByText('还没有已确认的 Project');
    fireEvent.change(screen.getByLabelText('扫描目录'), { target: { value: 'C:\\work' } });
    fireEvent.click(screen.getByRole('button', { name: '扫描工作副本' }));

    const banner = await screen.findByRole('status', { name: '最近扫描结果' });
    expect(banner.className).toContain('is-success');
    expect(banner.textContent).toContain('扫描完成');
    expect(banner.textContent).toContain('检查 7 个目录，发现 0 个候选、0 个已确认项目；0 条提示。');
    expect(banner.querySelector('time')).toBeTruthy();

    cleanup();
    renderAt('/projects', api);
    const restored = await screen.findByRole('status', { name: '最近扫描结果' });
    expect(restored.textContent).toContain('扫描完成');
    expect(restored.textContent).toContain('检查 7 个目录');
    expect(restored.querySelector('time')).toBeTruthy();
  });

  it('keeps candidates unconfirmed with real evidence and shared-remote hints until the user confirms one', async () => {
    const alpha = makeCandidate('alpha', {
      git: snapshot({
        workingTree: { clean: false, staged: 1, modified: 1, untracked: 2, conflicted: 0 },
        remotes: [{ name: 'origin', url: 'https://example.com/team/shared.git', redacted: false }],
      }),
      sharedRemoteHints: [
        { remoteName: 'origin', normalizedUrl: 'example.com/team/shared', sharedWithCandidates: 1 },
      ],
    });
    const beta = makeCandidate('beta', {
      rootPath: 'C:\\other\\beta',
      git: snapshot({
        head: { kind: 'detached', oid: DETACHED_HASH },
        recentCommit: {
          hash: DETACHED_HASH,
          subject: 'detached work',
          committedAt: T0 - 30_000,
        },
        remotes: [{ name: 'origin', url: 'https://example.com/team/shared.git', redacted: true }],
      }),
      sharedRemoteHints: [
        { remoteName: 'origin', normalizedUrl: 'example.com/team/shared', sharedWithCandidates: 1 },
      ],
    });
    const scan = emptyScan({ candidates: [alpha, beta] });
    const scanProjectDirectory = vi.fn().mockResolvedValue(scan);
    const pendingConfirm = deferred<Project>();
    const confirmProjectCandidate = vi.fn().mockReturnValue(pendingConfirm.promise);
    const listProjects = vi.fn().mockResolvedValue([]);
    const api = makeApi({ listProjects, scanProjectDirectory, confirmProjectCandidate });
    renderAt('/projects', api);
    await screen.findByText('还没有已确认的 Project');

    fireEvent.change(screen.getByLabelText('扫描目录'), { target: { value: 'C:\\work' } });
    fireEvent.click(screen.getByRole('button', { name: '扫描工作副本' }));

    expect(await screen.findByRole('heading', { level: 2, name: '候选（未确认）' })).toBeTruthy();
    const alphaCard = screen.getByRole('article', { name: 'alpha' });
    const betaCard = screen.getByRole('article', { name: 'beta' });
    // Real, persisted evidence is shown for each candidate.
    expect(within(alphaCard).getByText('候选 · 未确认')).toBeTruthy();
    expect(within(alphaCard).getByText('C:\\work\\alpha')).toBeTruthy();
    expect(within(alphaCard).getByText('main')).toBeTruthy();
    expect(within(alphaCard).getByText(/已暂存 1/)).toBeTruthy();
    expect(within(alphaCard).getByText(/已修改 1/)).toBeTruthy();
    expect(within(alphaCard).getByText(/未跟踪 2/)).toBeTruthy();
    expect(within(alphaCard).getByText('initial commit')).toBeTruthy();
    expect(within(alphaCard).getByText('aaaaaaa')).toBeTruthy();
    expect(within(alphaCard).getByText('https://example.com/team/shared.git')).toBeTruthy();
    expect(within(alphaCard).getByText(/仅作提示，不会自动合并或关联/)).toBeTruthy();
    expect(
      within(alphaCard).getByTestId('candidate-commit-time').getAttribute('datetime'),
    ).toBe(new Date(T0 - 60_000).toISOString());

    expect(within(betaCard).getByText('分离 HEAD')).toBeTruthy();
    expect(within(betaCard).getAllByText('bbbbbbb').length).toBeGreaterThan(0);
    expect(within(betaCard).getByText('detached work')).toBeTruthy();
    expect(within(betaCard).getByText(/已移除 URL 中的凭据/)).toBeTruthy();
    expect(within(betaCard).getByText('干净')).toBeTruthy();

    // Neither candidate has entered the confirmed list; confirming requires a click.
    expect(screen.getByText('还没有已确认的 Project')).toBeTruthy();
    const confirmedSection = screen.getByRole('region', { name: '已确认项目' });
    expect(within(confirmedSection).queryByRole('link', { name: 'alpha' })).toBeNull();
    expect(screen.queryByText('已确认 · ACTIVE')).toBeNull();
    expect(within(alphaCard).getByRole('button', { name: '确认为 Project' })).toBeTruthy();
    expect(within(betaCard).getByRole('button', { name: '确认为 Project' })).toBeTruthy();
    expect(confirmProjectCandidate).not.toHaveBeenCalled();

    fireEvent.click(within(alphaCard).getByRole('button', { name: '确认为 Project' }));
    expect(confirmProjectCandidate).toHaveBeenCalledWith('C:\\work\\alpha');
    const confirming = within(alphaCard).getByRole('button', { name: '正在确认…' });
    expect((confirming as HTMLButtonElement).disabled).toBe(true);
    expect(
      (within(betaCard).getByRole('button', { name: '确认为 Project' }) as HTMLButtonElement).disabled,
    ).toBe(true);

    await act(async () => {
      pendingConfirm.resolve(makeProject('alpha'));
    });

    expect(await screen.findByText('已确认 Project「alpha」。它已移入已确认项目列表。')).toBeTruthy();
    expect(screen.queryByRole('article', { name: 'alpha' })).toBeNull();
    expect(screen.getByRole('article', { name: 'beta' })).toBeTruthy();
    const confirmedAlpha = within(confirmedSection).getByRole('link', { name: 'alpha' });
    expect(confirmedAlpha.getAttribute('href')).toBe('/projects/project-alpha');
    expect(within(confirmedSection).queryByText('已确认')).toBeNull();
    expect(within(confirmedSection).queryByText('C:\\work\\alpha')).toBeNull();
    expect(within(confirmedAlpha).getByText('main')).toBeTruthy();
    expect(confirmedAlpha.querySelector('time')?.getAttribute('datetime')).toBe(
      new Date(T0 - 60_000).toISOString(),
    );
    expect(within(confirmedSection).queryByText('候选 · 未确认')).toBeNull();
    expect(screen.queryByText('还没有已确认的 Project')).toBeNull();
    expect(confirmProjectCandidate).toHaveBeenCalledOnce();
    expect(scanProjectDirectory).toHaveBeenCalledOnce();
    // Initial load plus the post-scan refresh of confirmed projects; confirming locally
    // upserts the returned Project without another list read.
    expect(listProjects).toHaveBeenCalledTimes(2);
  });

  it('shows a confirm error and keeps the candidate available for a retry', async () => {
    const candidate = makeCandidate('alpha');
    const scan = emptyScan({ candidates: [candidate] });
    const confirmProjectCandidate = vi
      .fn()
      .mockRejectedValueOnce({ code: 'git-timeout', message: 'Git 读取超时，本次没有更新观察。' })
      .mockResolvedValueOnce(makeProject('alpha'));
    const api = makeApi({
      scanProjectDirectory: vi.fn().mockResolvedValue(scan),
      confirmProjectCandidate,
    });
    renderAt('/projects', api);
    await screen.findByText('还没有已确认的 Project');
    fireEvent.change(screen.getByLabelText('扫描目录'), { target: { value: 'C:\\work' } });
    fireEvent.click(screen.getByRole('button', { name: '扫描工作副本' }));
    const card = await screen.findByRole('article', { name: 'alpha' });

    fireEvent.click(within(card).getByRole('button', { name: '确认为 Project' }));
    expect(await screen.findByText('Git 读取超时，本次没有更新观察。')).toBeTruthy();
    expect(screen.getByRole('article', { name: 'alpha' })).toBeTruthy();
    expect(screen.getByText('还没有已确认的 Project')).toBeTruthy();
    const retry = within(screen.getByRole('article', { name: 'alpha' })).getByRole('button', {
      name: '确认为 Project',
    });
    expect((retry as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(retry);
    expect(await screen.findByText('已确认 Project「alpha」。它已移入已确认项目列表。')).toBeTruthy();
    expect(confirmProjectCandidate).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('link', { name: 'alpha' })).toBeTruthy();
  });
});

function agentSessionFixture(overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    id: 'agent-session-1',
    providerId: 'codex',
    externalSessionId: 'external-session-1',
    projectId: null,
    project: null,
    projectAssociation: 'UNASSOCIATED',
    candidateProjects: [],
    sourceGroupKey: null,
    sourceGroupLabel: null,
    title: null,
    workingDirectory: 'C:\\work\\demo',
    sourceReference: null,
    status: 'UNKNOWN',
    statusNative: null,
    statusObservedAt: null,
    startedAt: T0,
    endedAt: null,
    lastActivityAt: null,
    collectedAt: T0,
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

function agentProviderFixture(sessions: AgentSession[]): AgentProvider {
  return {
    id: 'codex',
    providerKey: 'codex',
    displayName: 'Codex',
    adapterKey: 'codex',
    source: {} as AgentProvider['source'],
    sessions,
  };
}

describe('AgentSession project visibility', () => {
  it('marks Projects list cards with only AUTO/USER associated session counts', async () => {
    const project = makeProject('demo');
    const other = makeProject('other', { id: 'project-other' });
    const visibleForDemo = agentSessionFixture({
      id: 'auto',
      externalSessionId: 'auto-session',
      projectId: 'project-demo',
      projectAssociation: 'AUTO',
    });
    const userForDemo = agentSessionFixture({
      id: 'user',
      externalSessionId: 'user-session',
      projectId: 'project-demo',
      projectAssociation: 'USER',
    });
    const candidate = agentSessionFixture({
      id: 'candidate',
      externalSessionId: 'candidate-session',
      projectAssociation: 'CANDIDATE',
      candidateProjects: [{ id: 'project-demo', name: 'demo', basis: 'PATH_ROOT', matchedPath: 'C:\\work\\demo' }],
    });
    const otherProjectSession = agentSessionFixture({
      id: 'other',
      externalSessionId: 'other-session',
      projectId: 'project-other',
      projectAssociation: 'AUTO',
    });
    const api = makeApi({
      listProjects: vi.fn().mockResolvedValue([project, other]),
      listAgents: vi.fn().mockResolvedValue([
        agentProviderFixture([visibleForDemo, userForDemo, candidate, otherProjectSession]),
      ]),
    });
    renderAt('/projects', api);
    const demoCard = (await screen.findByRole('link', { name: 'demo' })).closest('.project-tile');
    const otherCard = screen.getByRole('link', { name: 'other' }).closest('.project-tile');
    expect(demoCard).toBeTruthy();
    expect(otherCard).toBeTruthy();
    expect(await within(demoCard as HTMLElement).findByText('2 个会话')).toBeTruthy();
    expect(within(demoCard as HTMLElement).getByTitle('已关联 2 个 Agent 会话')).toBeTruthy();
    expect(within(otherCard as HTMLElement).getByText('1 个会话')).toBeTruthy();
    expect(within(demoCard as HTMLElement).queryByText('candidate-session')).toBeNull();
  });

  it('shows only confirmed linked sessions in Project detail, with metadata and no candidates', async () => {
    const project = makeProject('demo');
    const linked = agentSessionFixture({
      id: 'linked',
      externalSessionId: 'linked-session',
      projectId: 'project-demo',
      projectAssociation: 'USER',
      workingDirectory: 'C:\\work\\demo',
    });
    const candidate = agentSessionFixture({
      id: 'candidate',
      externalSessionId: 'candidate-session',
      projectAssociation: 'CANDIDATE',
      candidateProjects: [{ id: 'project-demo', name: 'demo', basis: 'PATH_ROOT', matchedPath: 'C:\\work\\demo' }],
    });
    const api = makeApi({
      getProject: vi.fn().mockResolvedValue(project),
      refreshProject: vi.fn().mockResolvedValue(project),
      listAgents: vi.fn().mockResolvedValue([agentProviderFixture([linked, candidate])]),
    });
    renderAt('/projects/project-demo', api);
    expect(await screen.findByRole('heading', { level: 1, name: 'demo' })).toBeTruthy();
    const section = await screen.findByRole('region', { name: 'Agent 会话' });
    expect(await within(section).findByText('linked-session')).toBeTruthy();
    expect(within(section).getByText('未提供显式标题')).toBeTruthy();
    expect(within(section).getByText('C:\\work\\demo')).toBeTruthy();
    expect(within(section).queryByText('candidate-session')).toBeNull();
    expect(within(section).getByRole('link', { name: '在 Agents 中管理' })).toBeTruthy();
  });
});

describe('Projects directory picker and scan form layout', () => {
  it('opens the native directory chooser, fills the path, and waits for explicit scan', async () => {
    const pending = deferred<string | null>();
    const pickProjectDirectory = vi.fn().mockReturnValue(pending.promise);
    const api = makeApi({ pickProjectDirectory });
    renderAt('/projects', api);
    await screen.findByText('还没有已确认的 Project');

    fireEvent.click(screen.getByRole('button', { name: '选择目录' }));

    expect(pickProjectDirectory).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: '正在打开目录…' })).toBeTruthy();
    expect((screen.getByRole('button', { name: '扫描工作副本' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: '正在打开目录…' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      pending.resolve('C:\\Users\\developer\\Projects');
    });

    const input = screen.getByLabelText('扫描目录') as HTMLInputElement;
    expect(await waitFor(() => expect(input.value).toBe('C:\\Users\\developer\\Projects'))).toBeTruthy();
    expect(screen.getByRole('button', { name: '选择目录' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '扫描工作副本' })).toBeTruthy();
    expect(api.scanProjectDirectory).not.toHaveBeenCalled();
    expect(api.confirmProjectCandidate).not.toHaveBeenCalled();
    expect(api.listProjects).toHaveBeenCalledOnce();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps the typed directory and existing state when the chooser is cancelled', async () => {
    const existing = makeProject('existing');
    const pickProjectDirectory = vi.fn().mockResolvedValue(null);
    const api = makeApi({
      listProjects: vi.fn().mockResolvedValue([existing]),
      pickProjectDirectory,
    });
    renderAt('/projects', api);
    expect(await screen.findByRole('link', { name: 'existing' })).toBeTruthy();
    const input = screen.getByLabelText('扫描目录') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'C:\\keep\\me' } });

    fireEvent.click(screen.getByRole('button', { name: '选择目录' }));

    await waitFor(() => expect(pickProjectDirectory).toHaveBeenCalledOnce());
    expect(input.value).toBe('C:\\keep\\me');
    expect(screen.getByRole('link', { name: 'existing' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText('扫描完成：', { exact: false })).toBeNull();
    expect(api.scanProjectDirectory).not.toHaveBeenCalled();
  });

  it('reports a chooser failure without clearing the typed path or confirmed projects', async () => {
    const existing = makeProject('existing');
    const pickProjectDirectory = vi.fn().mockRejectedValue(new Error('dialog service unavailable'));
    const api = makeApi({
      listProjects: vi.fn().mockResolvedValue([existing]),
      pickProjectDirectory,
    });
    renderAt('/projects', api);
    expect(await screen.findByRole('link', { name: 'existing' })).toBeTruthy();
    const input = screen.getByLabelText('扫描目录') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'C:\\typed\\path' } });

    fireEvent.click(screen.getByRole('button', { name: '选择目录' }));

    expect(await screen.findByText('无法打开目录选择器：dialog service unavailable')).toBeTruthy();
    expect(screen.getByRole('button', { name: '选择目录' })).toBeTruthy();
    expect(input.value).toBe('C:\\typed\\path');
    expect(screen.getByRole('link', { name: 'existing' })).toBeTruthy();
    expect(api.scanProjectDirectory).not.toHaveBeenCalled();
    expect((screen.getByRole('button', { name: '扫描工作副本' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('keeps one safety sentence outside the controls and puts the complete scan notes in help', async () => {
    const api = makeApi();
    renderAt('/projects', api);
    await screen.findByText('还没有已确认的 Project');
    const input = screen.getByLabelText('扫描目录');
    const form = input.closest('form');
    const hint = document.getElementById('project-scan-hint') as HTMLElement;
    const help = screen.getByText('扫描说明').closest('details') as HTMLDetailsElement;

    expect(form).not.toBeNull();
    expect(hint).not.toBeNull();
    expect(hint.id).toBe('project-scan-hint');
    expect(form?.getAttribute('aria-describedby')).toBe('project-scan-hint');
    expect(form?.contains(hint)).toBe(false);
    expect(hint.textContent).toContain('只读扫描 Git 元数据，不会修改仓库');
    expect(hint.textContent).toContain('候选需由你确认后才会加入项目');
    expect(hint.textContent).not.toContain('node_modules');
    expect(help).not.toBeNull();
    expect(help.querySelector('summary')).toBeTruthy();
    expect(help.textContent).toContain('递归查找');
    expect(help.textContent).toContain('node_modules');
    expect(help.textContent).toContain('不会自动确认候选');
    expect(form?.contains(screen.getByRole('button', { name: '选择目录' }))).toBe(true);
    expect(form?.contains(screen.getByRole('button', { name: '扫描工作副本' }))).toBe(true);
  });
});

describe('Projects lightweight cards and tab filtering', () => {
  it('uses the concise page header, keeps the header theme switch and removes the long scan copy', async () => {
    const api = makeApi();
    renderAt('/projects', api);
    await screen.findByText('还没有已确认的 Project');

    const header = document.querySelector('.projects-index-header') as HTMLElement;
    expect(header).toBeTruthy();
    expect(within(header).getByRole('heading', { level: 1, name: 'Projects' })).toBeTruthy();
    expect(within(header).getByText('管理你的本地开发项目。')).toBeTruthy();
    expect(within(header).getByRole('button', { name: /切换到(浅色|深色)主题/ })).toBeTruthy();
    expect(within(header).queryByText(/WORKSPACE/)).toBeNull();
    expect(within(header).queryByText(/管理已确认的本地工作流容器/)).toBeNull();
    expect(screen.queryByText(/递归查找实际包含/)).toBeNull();
  });

  it('switches project tabs with arrow keys, Home and End, wrapping focus with selection', async () => {
    const active = makeProject('active-one');
    const archived = makeProject('archived-one', { status: 'archived' });
    const api = makeApi({ listProjects: vi.fn().mockResolvedValue([active, archived]) });
    renderAt('/projects', api);

    const activeTab = await screen.findByRole('tab', { name: /活跃项目\s*1/ });
    const allTab = screen.getByRole('tab', { name: /全部项目\s*2/ });
    const archivedTab = screen.getByRole('tab', { name: /已归档\s*1/ });
    activeTab.focus();

    fireEvent.keyDown(activeTab, { key: 'ArrowRight' });
    expect(archivedTab.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(archivedTab);
    expect(screen.getByRole('link', { name: 'archived-one' })).toBeTruthy();

    fireEvent.keyDown(archivedTab, { key: 'ArrowRight' });
    expect(allTab.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(allTab);

    fireEvent.keyDown(allTab, { key: 'End' });
    expect(archivedTab.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(archivedTab);

    fireEvent.keyDown(archivedTab, { key: 'Home' });
    expect(allTab.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(allTab);

    fireEvent.keyDown(allTab, { key: 'ArrowLeft' });
    expect(archivedTab.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(archivedTab);
  });

  it('keeps only the compact card fields and uses newer known activity evidence', async () => {
    const now = Date.now();
    const eventAt = now - 30_000;
    const commitAt = now - 300_000;
    const project = makeProject('alpha', {
      description: '  本地开发工具。  ',
      createdAt: now - 1_000_000,
      updatedAt: now - 900_000,
      paths: [
        makePath('alpha', {
          lastScannedAt: now - 5_000,
          lastVerifiedAt: now - 6_000,
          snapshot: snapshot({
            head: { kind: 'branch', name: 'feature/cards', unborn: false, oid: COMMIT_HASH },
            workingTree: { clean: false, staged: 0, modified: 1, untracked: 0, conflicted: 0 },
            recentCommit: {
              hash: COMMIT_HASH,
              subject: 'work',
              committedAt: commitAt,
            },
            observedAt: now - 7_000,
          }),
        }),
      ],
    });
    const api = makeApi({
      listProjects: vi.fn().mockResolvedValue([project]),
      listActivityEvents: vi.fn().mockResolvedValue([makeActivity('event-alpha', project.id, eventAt)]),
    });
    renderAt('/projects', api);

    const card = await screen.findByRole('link', { name: 'alpha' });
    expect(card.getAttribute('href')).toBe('/projects/project-alpha');
    expect(card.querySelector('.project-tile-icon svg')).toBeTruthy();
    expect(within(card).getByText('本地开发工具。')).toBeTruthy();
    expect(within(card).getByText('feature/cards')).toBeTruthy();
    expect(within(card).getByText('有未提交变更')).toBeTruthy();
    const time = card.querySelector('time') as HTMLTimeElement;
    expect(time.getAttribute('datetime')).toBe(new Date(eventAt).toISOString());
    expect(time.closest('[title]')?.getAttribute('title')).toContain('最近活动');
    expect(card.querySelector('.ui-badge')).toBeNull();
    expect(within(card).queryByText('C:\\work\\alpha')).toBeNull();
    expect(within(card).queryByText('已确认')).toBeNull();
    expect(within(card).queryByText(/最近扫描/)).toBeNull();
    expect(api.listActivityEvents).toHaveBeenCalledOnce();
  });

  it('falls back to commit time, ignores unknown occurrence times and shows 暂无活动 without real evidence', async () => {
    const now = Date.now();
    const commitProject = makeProject('commit-only', {
      updatedAt: now + 10_000,
      paths: [
        makePath('commit-only', {
          lastScannedAt: now + 9_000,
          snapshot: snapshot({
            observedAt: now + 8_000,
            recentCommit: {
              hash: COMMIT_HASH,
              subject: 'only commit',
              committedAt: now - 2_000,
            },
          }),
        }),
      ],
    });
    const quietProject = makeProject('quiet', {
      updatedAt: now + 10_000,
      paths: [
        makePath('quiet', {
          lastScannedAt: now + 9_000,
          snapshot: snapshot({ observedAt: now + 8_000, recentCommit: null }),
        }),
      ],
    });
    const api = makeApi({
      listProjects: vi.fn().mockResolvedValue([commitProject, quietProject]),
      listActivityEvents: vi.fn().mockResolvedValue([
        makeActivity('unknown', commitProject.id, null, { collectedAt: now + 20_000 }),
      ]),
    });
    renderAt('/projects', api);

    const commitCard = await screen.findByRole('link', { name: 'commit-only' });
    expect(commitCard.querySelector('time')?.getAttribute('datetime')).toBe(
      new Date(now - 2_000).toISOString(),
    );
    const quietCard = screen.getByRole('link', { name: 'quiet' });
    expect(within(quietCard).getByText('暂无活动')).toBeTruthy();
    expect(quietCard.querySelector('time')).toBeNull();
    expect(within(quietCard).queryByText(/最近扫描/)).toBeNull();
  });

  it('keeps unavailable, non-Git and conflict states honest in the card summary', async () => {
    const conflictProject = makeProject('conflict', {
      paths: [
        makePath('conflict', {
          snapshot: snapshot({
            workingTree: { clean: false, staged: 0, modified: 0, untracked: 0, conflicted: 2 },
          }),
        }),
      ],
    });
    const unavailable = makeProject('unavailable', {
      paths: [
        makePath('unavailable', {
          availability: 'unavailable',
          availabilityIssue: { code: 'missing', message: '路径不存在' },
        }),
      ],
    });
    const nonGit = makeProject('notes', {
      paths: [makePath('notes', { kind: 'nonGit', snapshot: null })],
    });
    const api = makeApi({
      listProjects: vi.fn().mockResolvedValue([conflictProject, unavailable, nonGit]),
    });
    renderAt('/projects', api);

    const conflictCard = await screen.findByRole('link', { name: 'conflict' });
    expect(within(conflictCard).getByText('有冲突')).toBeTruthy();
    expect(conflictCard.querySelector('.project-tile-workspace.is-conflict')).toBeTruthy();

    const unavailableCard = screen.getByRole('link', { name: 'unavailable' });
    expect(within(unavailableCard).getByText('暂不可访问')).toBeTruthy();
    expect(within(unavailableCard).getByText('main')).toBeTruthy();
    expect(unavailableCard.querySelector('.project-tile-workspace.is-unavailable')).toBeTruthy();
    expect(within(unavailableCard).queryByText('干净')).toBeNull();

    const nonGitCard = screen.getByRole('link', { name: 'notes' });
    expect(within(nonGitCard).getByText('非 Git 目录')).toBeTruthy();
    expect(nonGitCard.querySelector('.project-tile-branch')).toBeNull();
    expect(within(nonGitCard).getByText('暂无活动')).toBeTruthy();
  });

  it('keeps loaded projects visible when activity reading fails and retries only that read', async () => {
    const now = Date.now();
    const eventAt = now - 10_000;
    const project = makeProject('demo');
    const listActivityEvents = vi
      .fn()
      .mockRejectedValueOnce(new Error('activity store unavailable'))
      .mockResolvedValueOnce([makeActivity('event-demo', project.id, eventAt)]);
    const api = makeApi({
      listProjects: vi.fn().mockResolvedValue([project]),
      listActivityEvents,
    });
    renderAt('/projects', api);

    const card = await screen.findByRole('link', { name: 'demo' });
    expect(await screen.findByText(/活动记录读取失败/)).toBeTruthy();
    expect(card.querySelector('time')?.getAttribute('datetime')).toBe(
      new Date(T0 - 60_000).toISOString(),
    );
    fireEvent.click(screen.getByRole('button', { name: '重试活动记录' }));

    await waitFor(() => expect(listActivityEvents).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(card.querySelector('time')?.getAttribute('datetime')).toBe(
        new Date(eventAt).toISOString(),
      ),
    );
    expect(screen.queryByText(/活动记录读取失败/)).toBeNull();
  });
});

describe('Project detail', () => {
  it('shows persisted canonical root, branch, working tree, commit, observer time and remote evidence', async () => {
    const project = makeProject('demo', {
      paths: [
        makePath('demo', {
          lastScannedAt: T0 + 500,
          lastVerifiedAt: T0,
          snapshot: snapshot({
            workingTree: { clean: false, staged: 1, modified: 2, untracked: 3, conflicted: 1 },
          }),
        }),
      ],
    });
    const getProject = vi.fn().mockResolvedValue(project);
    const api = makeApi({ getProject });
    renderAt('/projects/project-demo', api);

    expect(screen.getByText('正在读取 Project…')).toBeTruthy();
    expect(await screen.findByRole('heading', { level: 1, name: 'demo' })).toBeTruthy();
    expect(getProject).toHaveBeenCalledWith('project-demo');
    expect(screen.getByText('已确认 · ACTIVE')).toBeTruthy();
    expect(screen.getByText('C:\\work\\demo')).toBeTruthy();
    expect(screen.getAllByText('main').length).toBeGreaterThan(0);
    expect(screen.getAllByText(/已暂存 1/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/已修改 2/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/未跟踪 3/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/冲突 1/).length).toBeGreaterThan(0);
    expect(screen.getAllByText('有未提交变更').length).toBeGreaterThan(0);
    expect(screen.getAllByText('aaaaaaa').length).toBeGreaterThan(0);
    expect(screen.getAllByText('initial commit').length).toBeGreaterThan(0);
    expect(screen.getByTestId('commit-time').getAttribute('datetime')).toBe(
      new Date(T0 - 60_000).toISOString(),
    );
    expect(screen.getByTestId('observed-at').getAttribute('datetime')).toBe(new Date(T0).toISOString());
    expect(screen.getByTestId('path-last-scanned').getAttribute('datetime')).toBe(
      new Date(T0 + 500).toISOString(),
    );
    expect(screen.getByTestId('path-last-verified').getAttribute('datetime')).toBe(
      new Date(T0).toISOString(),
    );
    expect(screen.getAllByText('https://example.com/team/demo.git').length).toBeGreaterThan(0);
    expect(screen.getAllByText('origin').length).toBeGreaterThan(0);
    expect(
      screen.getByText(/不会自动创建 ProjectRepo 关联，也不会连接或同步 GitHub/),
    ).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Projects' }).getAttribute('aria-current')).toBe('page');
    expect(api.listProjects).not.toHaveBeenCalled();
    // Entering the detail page automatically re-observes the local Project once.
    expect(api.refreshProject).toHaveBeenCalledWith('project-demo');
    expect(api.refreshProject).toHaveBeenCalledTimes(1);
    expect(api.getHealth).not.toHaveBeenCalled();
  });

  it('reuses a recent local observation on entry without calling refreshProject', async () => {
    const recentlyVerified = Date.now() - 14 * 60_000;
    const project = makeProject('demo', {
      paths: [makePath('demo', { lastVerifiedAt: recentlyVerified })],
    });
    const refreshProject = vi.fn();
    const api = makeApi({
      getProject: vi.fn().mockResolvedValue(project),
      refreshProject,
    });
    renderAt('/projects/project-demo', api);

    expect(await screen.findByRole('heading', { level: 1, name: 'demo' })).toBeTruthy();
    expect(refreshProject).not.toHaveBeenCalled();
    expect(screen.getAllByText('main').length).toBeGreaterThan(0);
  });

  it('still observes on entry once the oldest path reached 15 minutes or was never verified', async () => {
    const now = Date.now();
    const boundary = makeProject('demo', {
      paths: [makePath('demo', { lastVerifiedAt: now - 15 * 60_000 })],
    });
    const boundaryApi = makeApi({ getProject: vi.fn().mockResolvedValue(boundary) });
    renderAt('/projects/project-demo', boundaryApi);

    expect(await screen.findByRole('heading', { level: 1, name: 'demo' })).toBeTruthy();
    expect(boundaryApi.refreshProject).toHaveBeenCalledWith('project-demo');
    expect(boundaryApi.refreshProject).toHaveBeenCalledTimes(1);
  });

  it('observes on entry when any of several paths is older than the reuse window', async () => {
    const now = Date.now();
    const mixed = makeProject('demo', {
      paths: [
        makePath('demo', { lastVerifiedAt: now - 60_000 }),
        makePath('second', { lastVerifiedAt: now - 15 * 60_000 - 1 }),
      ],
    });
    const mixedApi = makeApi({ getProject: vi.fn().mockResolvedValue(mixed) });
    renderAt('/projects/project-demo', mixedApi);

    expect(await screen.findByRole('heading', { level: 1, name: 'demo' })).toBeTruthy();
    expect(mixedApi.refreshProject).toHaveBeenCalledTimes(1);
  });

  it('observes on entry when a previously unverified path has no successful timestamp', async () => {
    const neverVerified = makeProject('demo', {
      paths: [makePath('demo', { lastVerifiedAt: null })],
    });
    const neverVerifiedApi = makeApi({
      getProject: vi.fn().mockResolvedValue(neverVerified),
    });
    renderAt('/projects/project-demo', neverVerifiedApi);

    expect(await screen.findByRole('heading', { level: 1, name: 'demo' })).toBeTruthy();
    expect(neverVerifiedApi.refreshProject).toHaveBeenCalledWith('project-demo');
    expect(neverVerifiedApi.refreshProject).toHaveBeenCalledTimes(1);
  });

  it('keeps an explicit refresh observation even when the page-entry observation was reused', async () => {
    const now = Date.now();
    const project = makeProject('demo', {
      paths: [makePath('demo', { lastVerifiedAt: now - 60_000 })],
    });
    const refreshed = makeProject('demo', {
      updatedAt: now,
      paths: [makePath('demo', { lastVerifiedAt: now, snapshot: snapshot({ observedAt: now }) })],
    });
    const refreshProject = vi.fn().mockResolvedValue(refreshed);
    const api = makeApi({
      getProject: vi.fn().mockResolvedValue(project),
      refreshProject,
    });
    renderAt('/projects/project-demo', api);

    expect(await screen.findByRole('heading', { level: 1, name: 'demo' })).toBeTruthy();
    expect(refreshProject).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '刷新观察' }));
    expect(refreshProject).toHaveBeenCalledWith('project-demo');
    expect(await screen.findByText('已刷新 Git 观察。')).toBeTruthy();
  });

  it('keeps the last good snapshot when a path is unavailable, names the reason and marks the data old', async () => {
    const project = makeProject('demo', {
      paths: [
        makePath('demo', {
          availability: 'unavailable',
          availabilityIssue: {
            code: 'worktree-unavailable',
            message: '工作副本目录不存在或当前不可访问。',
          },
          lastScannedAt: T0 + 2_000,
          lastVerifiedAt: T0,
        }),
      ],
    });
    const api = makeApi({ getProject: vi.fn().mockResolvedValue(project) });
    renderAt('/projects/project-demo', api);
    expect(await screen.findByRole('heading', { level: 1, name: 'demo' })).toBeTruthy();

    expect(screen.getByText('暂不可访问')).toBeTruthy();
    expect(screen.getByText(/工作副本目录不存在或当前不可访问。/)).toBeTruthy();
    expect(screen.getByText(/不代表当前状态/)).toBeTruthy();
    // The last successful snapshot stays visible, with its own older observed time.
    expect(screen.getAllByText('main').length).toBeGreaterThan(0);
    expect(screen.getByText('initial commit')).toBeTruthy();
    expect(screen.getByTestId('observed-at').getAttribute('datetime')).toBe(new Date(T0).toISOString());
    expect(screen.getByTestId('path-last-scanned').getAttribute('datetime')).toBe(
      new Date(T0 + 2_000).toISOString(),
    );
    expect(screen.getByTestId('path-last-verified').getAttribute('datetime')).toBe(
      new Date(T0).toISOString(),
    );
    // The Project stays confirmed and ACTIVE; only this path is unavailable.
    expect(screen.getByText('已确认 · ACTIVE')).toBeTruthy();
  });

  it('never invents Git fields when no successful observation exists', async () => {
    const project = makeProject('demo', {
      paths: [
        makePath('demo', {
          availability: 'unavailable',
          availabilityIssue: { code: 'not-a-worktree', message: '该目录不是可读取的 Git 工作副本。' },
          snapshot: null,
          lastVerifiedAt: null,
        }),
      ],
    });
    const api = makeApi({ getProject: vi.fn().mockResolvedValue(project) });
    renderAt('/projects/project-demo', api);
    expect(await screen.findByRole('heading', { level: 1, name: 'demo' })).toBeTruthy();

    expect(screen.getByText('没有可显示的 Git 观察')).toBeTruthy();
    expect(screen.getByText(/不会显示或编造分支、提交或 remote/)).toBeTruthy();
    expect(screen.queryByText('当前分支')).toBeNull();
    expect(screen.queryByText('最近提交')).toBeNull();
    expect(screen.queryByText('main')).toBeNull();
    expect(screen.queryByTestId('observed-at')).toBeNull();
    expect(screen.queryByText('干净')).toBeNull();
  });

  it('describes detached and unborn heads honestly', async () => {
    const project = makeProject('demo', {
      paths: [
        makePath('demo', {
          snapshot: snapshot({
            head: { kind: 'branch', name: 'main', unborn: true, oid: null },
            recentCommit: null,
            workingTree: { clean: false, staged: 0, modified: 0, untracked: 1, conflicted: 0 },
            remotes: [],
          }),
        }),
      ],
    });
    const api = makeApi({ getProject: vi.fn().mockResolvedValue(project) });
    renderAt('/projects/project-demo', api);
    expect(await screen.findByRole('heading', { level: 1, name: 'demo' })).toBeTruthy();

    expect(screen.getAllByText('main（尚无提交）').length).toBeGreaterThan(0);
    expect(screen.getAllByText('尚无提交').length).toBeGreaterThan(0);
    expect(screen.queryByTestId('commit-time')).toBeNull();
    expect(screen.getByText('未观察到 Git remote。')).toBeTruthy();

    const detached = makeProject('detached', {
      paths: [
        makePath('detached', {
          snapshot: snapshot({
            head: { kind: 'detached', oid: DETACHED_HASH },
            recentCommit: { hash: DETACHED_HASH, subject: 'detached work', committedAt: T0 - 5_000 },
          }),
        }),
      ],
    });
    const secondApi = makeApi({ getProject: vi.fn().mockResolvedValue(detached) });
    renderAt('/projects/project-detached', secondApi);
    expect(await screen.findByRole('heading', { level: 1, name: 'detached' })).toBeTruthy();
    expect(screen.getAllByText('分离 HEAD').length).toBeGreaterThan(0);
    expect(screen.getAllByText('bbbbbbb').length).toBeGreaterThan(0);
    expect(screen.getAllByText('detached work').length).toBeGreaterThan(0);
  });

  it('refreshes the observation explicitly and preserves data when a refresh fails', async () => {
    const initial = makeProject('demo');
    const pending = deferred<Project>();
    const updated = makeProject('demo', {
      updatedAt: T0 + 6_000,
      paths: [
        makePath('demo', {
          lastScannedAt: T0 + 6_000,
          lastVerifiedAt: T0 + 6_000,
          snapshot: snapshot({
            head: { kind: 'branch', name: 'feature/new', unborn: false, oid: DETACHED_HASH },
            recentCommit: {
              hash: DETACHED_HASH,
              subject: 'new work',
              committedAt: T0 + 5_000,
            },
            observedAt: T0 + 6_000,
          }),
        }),
      ],
    });
    const refreshProject = vi
      .fn()
      .mockResolvedValueOnce(initial)
      .mockReturnValueOnce(pending.promise)
      .mockRejectedValueOnce({ code: 'git-timeout', message: 'Git 读取超时，本次没有更新观察。' });
    const api = makeApi({
      getProject: vi.fn().mockResolvedValue(initial),
      refreshProject,
    });
    renderAt('/projects/project-demo', api);
    expect(await screen.findByRole('heading', { level: 1, name: 'demo' })).toBeTruthy();
    // The entry observation already ran once and did not claim a manual refresh happened.
    expect(refreshProject).toHaveBeenCalledWith('project-demo');
    expect(refreshProject).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('已刷新 Git 观察。')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '刷新观察' }));
    expect(refreshProject).toHaveBeenCalledWith('project-demo');
    expect(refreshProject).toHaveBeenCalledTimes(2);
    const refreshing = screen.getByRole('button', { name: '正在刷新…' });
    expect((refreshing as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/页面当前显示的是上次成功观察/)).toBeTruthy();

    await act(async () => {
      pending.resolve(updated);
    });
    expect(await screen.findByText('已刷新 Git 观察。')).toBeTruthy();
    expect(screen.queryByText(/页面当前显示的是上次成功观察/)).toBeNull();
    expect(screen.getAllByText('feature/new').length).toBeGreaterThan(0);
    expect(screen.getAllByText('new work').length).toBeGreaterThan(0);
    expect(screen.getByTestId('observed-at').getAttribute('datetime')).toBe(
      new Date(T0 + 6_000).toISOString(),
    );
    expect(screen.getByRole('button', { name: '刷新观察' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '刷新观察' }));
    expect(await screen.findByText('Git 读取超时，本次没有更新观察。')).toBeTruthy();
    // The failed refresh does not erase the previously displayed good data.
    expect(screen.getAllByText('feature/new').length).toBeGreaterThan(0);
    expect(screen.getAllByText('new work').length).toBeGreaterThan(0);
    expect(screen.getByTestId('observed-at').getAttribute('datetime')).toBe(
      new Date(T0 + 6_000).toISOString(),
    );
    expect(screen.getByRole('button', { name: '刷新观察' })).toBeTruthy();
    expect(refreshProject).toHaveBeenCalledTimes(3);
  });

  it('automatically observes once on entry and reveals only the fresh snapshot after success', async () => {
    const stale = makeProject('demo');
    const fresh = makeProject('demo', {
      updatedAt: T0 + 6_000,
      paths: [
        makePath('demo', {
          lastScannedAt: T0 + 6_000,
          lastVerifiedAt: T0 + 6_000,
          snapshot: snapshot({
            head: { kind: 'branch', name: 'feature/auto', unborn: false, oid: DETACHED_HASH },
            recentCommit: {
              hash: DETACHED_HASH,
              subject: 'entry observation',
              committedAt: T0 + 5_000,
            },
            observedAt: T0 + 6_000,
          }),
        }),
      ],
    });
    const pending = deferred<Project>();
    const refreshProject = vi.fn().mockReturnValueOnce(pending.promise);
    const api = makeApi({ getProject: vi.fn().mockResolvedValue(stale), refreshProject });
    renderAt('/projects/project-demo', api);

    expect(screen.getByText('正在读取 Project…')).toBeTruthy();
    await waitFor(() => expect(refreshProject).toHaveBeenCalledWith('project-demo'));
    expect(refreshProject).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/正在读取 Project 和本地 Git 观察与路径状态/)).toBeTruthy();
    // The old persisted snapshot is not presented as current while the entry observation is
    // still running: the loading panel stays until the fresh result is ready.
    expect(screen.queryByRole('heading', { level: 1, name: 'demo' })).toBeNull();
    expect(screen.queryByText('initial commit')).toBeNull();

    await act(async () => {
      pending.resolve(fresh);
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'demo' })).toBeTruthy();
    expect(screen.getAllByText('feature/auto').length).toBeGreaterThan(0);
    expect(screen.getAllByText('entry observation').length).toBeGreaterThan(0);
    expect(screen.getByTestId('observed-at').getAttribute('datetime')).toBe(
      new Date(T0 + 6_000).toISOString(),
    );
    expect(screen.queryByText('已刷新 Git 观察。')).toBeNull();
    expect(refreshProject).toHaveBeenCalledTimes(1);
  });

  it('keeps the last good snapshot with an explicit retry when the entry observation fails', async () => {
    const initial = makeProject('demo');
    const recovered = makeProject('demo', {
      updatedAt: T0 + 8_000,
      paths: [
        makePath('demo', {
          lastScannedAt: T0 + 8_000,
          lastVerifiedAt: T0 + 8_000,
          snapshot: snapshot({
            head: { kind: 'branch', name: 'feature/recovered', unborn: false, oid: DETACHED_HASH },
            recentCommit: {
              hash: DETACHED_HASH,
              subject: 'recovered observation',
              committedAt: T0 + 7_000,
            },
            observedAt: T0 + 8_000,
          }),
        }),
      ],
    });
    const refreshProject = vi
      .fn()
      .mockRejectedValueOnce({ code: 'git-timeout', message: 'Git 读取超时，本次没有更新观察。' })
      .mockResolvedValueOnce(recovered);
    const api = makeApi({
      getProject: vi.fn().mockResolvedValue(initial),
      refreshProject,
    });
    renderAt('/projects/project-demo', api);

    expect(await screen.findByRole('heading', { level: 1, name: 'demo' })).toBeTruthy();
    expect(screen.getByText('Git 读取超时，本次没有更新观察。')).toBeTruthy();
    expect(screen.getAllByText('initial commit').length).toBeGreaterThan(0);
    expect(screen.getByTestId('observed-at').getAttribute('datetime')).toBe(
      new Date(T0).toISOString(),
    );
    expect(refreshProject).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '重试刷新观察' }));
    expect(refreshProject).toHaveBeenCalledTimes(2);
    expect(await screen.findByText('已刷新 Git 观察。')).toBeTruthy();
    expect(screen.getAllByText('feature/recovered').length).toBeGreaterThan(0);
    expect(screen.getAllByText('recovered observation').length).toBeGreaterThan(0);
    expect(screen.queryByText('Git 读取超时，本次没有更新观察。')).toBeNull();
    expect(screen.getByRole('button', { name: '刷新观察' })).toBeTruthy();
  });

  it('keeps entry and manual observation local-only', async () => {
    const project = makeProject('demo');
    const refreshProject = vi.fn().mockResolvedValue(project);
    const api = makeApi({ getProject: vi.fn().mockResolvedValue(project), refreshProject });
    renderAt('/projects/project-demo', api);

    expect(await screen.findByRole('heading', { level: 1, name: 'demo' })).toBeTruthy();
    expect(refreshProject).toHaveBeenCalledTimes(1);

    const expectNoGithubSyncOrMatchingWrites = () => {
      expect(api.syncGithubRepos).not.toHaveBeenCalled();
      expect(api.syncGithubPullRequests).not.toHaveBeenCalled();
      expect(api.syncGithubIssues).not.toHaveBeenCalled();
      expect(api.refreshSource).not.toHaveBeenCalled();
      expect(api.linkProjectRepoGithubRepo).not.toHaveBeenCalled();
      expect(api.unlinkProjectRepoGithubRepo).not.toHaveBeenCalled();
      expect(api.confirmProjectRepo).not.toHaveBeenCalled();
      expect(api.updateProjectRepo).not.toHaveBeenCalled();
      expect(api.removeProjectRepo).not.toHaveBeenCalled();
    };
    expectNoGithubSyncOrMatchingWrites();

    fireEvent.click(screen.getByRole('button', { name: '刷新观察' }));
    await waitFor(() => expect(refreshProject).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('已刷新 Git 观察。')).toBeTruthy();
    expectNoGithubSyncOrMatchingWrites();
  });

  it('does not schedule polling while the detail page stays open', async () => {
    const project = makeProject('demo');
    const refreshProject = vi.fn().mockResolvedValue(project);
    const api = makeApi({ getProject: vi.fn().mockResolvedValue(project), refreshProject });
    renderAt('/projects/project-demo', api);
    expect(await screen.findByRole('heading', { level: 1, name: 'demo' })).toBeTruthy();
    expect(refreshProject).toHaveBeenCalledTimes(1);
    // Testing Library's waitFor above uses setInterval internally, so install the spy only
    // after the page has settled.
    const interval = vi.spyOn(window, 'setInterval');
    try {
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(refreshProject).toHaveBeenCalledTimes(1);
      expect(interval).not.toHaveBeenCalled();
    } finally {
      interval.mockRestore();
    }
  });

  it('does not start the entry observation after leaving before the snapshot loads', async () => {
    const pending = deferred<Project>();
    const getProject = vi.fn().mockReturnValue(pending.promise);
    const api = makeApi({ getProject });
    const view = render(
      <MemoryRouter initialEntries={['/projects/project-demo']}>
        <ApplicationRoutes api={api} />
      </MemoryRouter>,
    );
    await waitFor(() => expect(getProject).toHaveBeenCalledWith('project-demo'));
    view.unmount();

    await act(async () => {
      pending.resolve(makeProject('demo'));
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(api.refreshProject).not.toHaveBeenCalled();
  });

  it('offers Explorer on every accessible workspace and opens exactly that root without refreshing', async () => {
    const gitPath = makePath('demo', { id: 'path-git', rootPath: 'C:\\work\\demo' });
    const plainPath = makePath('notes', {
      id: 'path-plain',
      rootPath: 'C:\\work\\notes',
      kind: 'nonGit',
      isPrimary: false,
      snapshot: null,
    });
    const project = makeProject('demo', { paths: [gitPath, plainPath] });
    const openProjectPathInExplorer = vi.fn().mockResolvedValue(undefined);
    const refreshProject = vi.fn().mockResolvedValue(project);
    const api = makeApi({
      getProject: vi.fn().mockResolvedValue(project),
      refreshProject,
      openProjectPathInExplorer,
    });
    renderAt('/projects/project-demo', api);
    expect(await screen.findByRole('heading', { level: 1, name: 'demo' })).toBeTruthy();

    const gitButton = screen.getByRole('button', {
      name: '在资源管理器中打开 C:\\work\\demo',
    });
    const plainButton = screen.getByRole('button', {
      name: '在资源管理器中打开 C:\\work\\notes',
    });
    expect((gitButton as HTMLButtonElement).disabled).toBe(false);
    expect((plainButton as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(gitButton);
    await waitFor(() =>
      expect(openProjectPathInExplorer).toHaveBeenCalledWith('project-demo', 'path-git'),
    );
    fireEvent.click(plainButton);
    await waitFor(() =>
      expect(openProjectPathInExplorer).toHaveBeenLastCalledWith('project-demo', 'path-plain'),
    );
    expect(openProjectPathInExplorer).toHaveBeenCalledTimes(2);
    expect(refreshProject).toHaveBeenCalledTimes(1);
    expect(api.setProjectArchived).not.toHaveBeenCalled();
    expect(api.syncGithubRepos).not.toHaveBeenCalled();
    expect(api.syncGithubPullRequests).not.toHaveBeenCalled();
    expect(api.syncGithubIssues).not.toHaveBeenCalled();
  });

  it('disables Explorer with a reason for an unavailable workspace and never calls the backend', async () => {
    const gonePath = makePath('gone', {
      id: 'path-gone',
      rootPath: 'C:\\work\\gone',
      isPrimary: false,
      availability: 'unavailable',
      availabilityIssue: { code: 'path-unavailable', message: '路径不存在或当前不可访问。' },
      snapshot: null,
    });
    const project = makeProject('demo', { paths: [gonePath] });
    const openProjectPathInExplorer = vi.fn().mockResolvedValue(undefined);
    const api = makeApi({
      getProject: vi.fn().mockResolvedValue(project),
      refreshProject: vi.fn().mockResolvedValue(project),
      openProjectPathInExplorer,
    });
    renderAt('/projects/project-demo', api);
    expect(await screen.findByRole('heading', { level: 1, name: 'demo' })).toBeTruthy();

    const button = screen.getByRole('button', {
      name: '在资源管理器中打开 C:\\work\\gone',
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('aria-describedby')).toBe('project-workspace-warning-path-gone');
    const warning = document.getElementById('project-workspace-warning-path-gone');
    expect(warning?.textContent).toContain('路径不存在或当前不可访问。');
    fireEvent.click(button);
    expect(openProjectPathInExplorer).not.toHaveBeenCalled();
  });

  it('shows the backend error when opening Explorer fails and does not open a parent folder', async () => {
    const project = makeProject('demo');
    const openProjectPathInExplorer = vi
      .fn()
      .mockRejectedValueOnce({ code: 'explorer-open-failed', message: '无法打开 Windows 资源管理器，请重试。' });
    const api = makeApi({
      getProject: vi.fn().mockResolvedValue(project),
      refreshProject: vi.fn().mockResolvedValue(project),
      openProjectPathInExplorer,
    });
    renderAt('/projects/project-demo', api);
    expect(await screen.findByRole('heading', { level: 1, name: 'demo' })).toBeTruthy();

    fireEvent.click(
      screen.getByRole('button', { name: '在资源管理器中打开 C:\\work\\demo' }),
    );
    expect(await screen.findByText('无法打开 Windows 资源管理器，请重试。')).toBeTruthy();
    expect(openProjectPathInExplorer).toHaveBeenCalledTimes(1);
    expect(openProjectPathInExplorer).toHaveBeenCalledWith('project-demo', 'path-demo');
    // A failed open reports an error and leaves the existing snapshot untouched.
    expect(screen.getAllByText('main').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: '刷新观察' })).toBeTruthy();
  });

  it('shows a real detail load error with retry and a way back to Projects', async () => {
    const getProject = vi
      .fn()
      .mockRejectedValueOnce({ code: 'project-not-found', message: '找不到这个已确认的 Project。' })
      .mockResolvedValueOnce(makeProject('demo'));
    const api = makeApi({ getProject });
    renderAt('/projects/missing', api);

    expect(await screen.findByText('无法读取 Project')).toBeTruthy();
    expect(screen.getByText('找不到这个已确认的 Project。')).toBeTruthy();
    expect(screen.getByRole('link', { name: /返回 Projects/ }).getAttribute('href')).toBe('/projects');
    expect(api.refreshProject).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'demo' })).toBeTruthy();
    expect(getProject).toHaveBeenCalledTimes(2);
    expect(getProject).toHaveBeenLastCalledWith('missing');
  });

  it('shows archived projects honestly as archived and does not claim ACTIVE', async () => {
    const archived = makeProject('archive-me', { status: 'archived' });
    const api = makeApi({ getProject: vi.fn().mockResolvedValue(archived) });
    renderAt('/projects/project-archive-me', api);
    expect(await screen.findByRole('heading', { level: 1, name: 'archive-me' })).toBeTruthy();
    expect(screen.getByText('已确认 · ARCHIVED')).toBeTruthy();
    expect(screen.queryByText('已确认 · ACTIVE')).toBeNull();
    await waitFor(() => expect(api.getProject).toHaveBeenCalledWith('project-archive-me'));
  });
});

describe('Project lifecycle: archive, restore, paths and sharing', () => {
  it('hides archived projects from the default active list and exposes them through the filter', async () => {
    const active = makeProject('active-one');
    const archived = makeProject('archived-one', { status: 'archived' });
    const api = makeApi({ listProjects: vi.fn().mockResolvedValue([active, archived]) });
    renderAt('/projects', api);
    expect(await screen.findByRole('link', { name: 'active-one' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'archived-one' })).toBeNull();
    expect(screen.queryByRole('link', { name: /查看 archived-one 的详情/ })).toBeNull();
    const allTab = screen.getByRole('tab', { name: /全部项目\s*2/ });
    const activeTab = screen.getByRole('tab', { name: /活跃项目\s*1/ });
    const archivedTab = screen.getByRole('tab', { name: /已归档\s*1/ });
    expect(activeTab.getAttribute('aria-selected')).toBe('true');
    expect(allTab.getAttribute('aria-selected')).toBe('false');
    expect(archivedTab.getAttribute('aria-selected')).toBe('false');
    expect(screen.queryByLabelText('显示项目')).toBeNull();

    fireEvent.click(archivedTab);
    const archivedLink = await screen.findByRole('link', { name: 'archived-one' });
    expect(archivedLink.getAttribute('href')).toBe('/projects/project-archived-one');
    expect(screen.queryByRole('link', { name: 'active-one' })).toBeNull();
    const archivedCard = archivedLink.closest('.project-tile') as HTMLElement;
    expect(within(archivedCard).getByText('已归档')).toBeTruthy();
    expect(within(archivedCard).getByText('打开详情可恢复')).toBeTruthy();
    expect(within(archivedCard).queryByText('已确认')).toBeNull();
    expect(within(archivedCard).queryByText('C:\\work\\archived-one')).toBeNull();

    fireEvent.click(allTab);
    expect(screen.getByRole('link', { name: 'active-one' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'archived-one' })).toBeTruthy();

    fireEvent.click(activeTab);
    expect(screen.queryByRole('link', { name: 'archived-one' })).toBeNull();
  });

  it('never treats an all-archived list as empty and explains how to reach archived projects', async () => {
    const archived = makeProject('archived-one', { status: 'archived' });
    const api = makeApi({ listProjects: vi.fn().mockResolvedValue([archived]) });
    renderAt('/projects', api);
    expect(await screen.findByText('还没有活跃的 Project')).toBeTruthy();
    expect(screen.getByText(/已归档的 1 个 Project 仍完整保留/)).toBeTruthy();
    expect(screen.queryByText('还没有已确认的 Project')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: /已归档\s*1/ }));
    expect(await screen.findByRole('link', { name: 'archived-one' })).toBeTruthy();
  });

  it('archives and restores a Project only after explicit confirmation and keeps its data visible', async () => {
    const active = makeProject('demo');
    const archived = makeProject('demo', { status: 'archived', updatedAt: T0 + 1_000 });
    const restored = makeProject('demo', { status: 'active', updatedAt: T0 + 2_000 });
    const pendingArchive = deferred<Project>();
    const setProjectArchived = vi
      .fn()
      .mockReturnValueOnce(pendingArchive.promise)
      .mockResolvedValueOnce(restored);
    const api = makeApi({ getProject: vi.fn().mockResolvedValue(active), setProjectArchived });
    renderAt('/projects/project-demo', api);
    expect(await screen.findByRole('heading', { level: 1, name: 'demo' })).toBeTruthy();
    expect(screen.getByText('已确认 · ACTIVE')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '归档 Project' }));
    const dialog = screen.getByRole('dialog', { name: '归档 Project？' });
    expect(dialog.textContent).toContain('只改变默认列表可见性');
    expect(dialog.textContent).toContain('不会删除 Project');
    expect(dialog.textContent).toContain('不会修改');
    expect(setProjectArchived).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(setProjectArchived).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '归档 Project' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确认归档' }));
    expect(setProjectArchived).toHaveBeenCalledWith('project-demo', true);
    const archiveBusy = within(screen.getByRole('dialog')).getByRole('button', { name: '正在归档…' });
    expect((archiveBusy as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      pendingArchive.resolve(archived);
    });
    expect(await screen.findByText('已确认 · ARCHIVED')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText(/已归档 Project「demo」/)).toBeTruthy();
    expect(screen.getByText(/此 Project 已归档：默认列表隐藏/)).toBeTruthy();
    // Archive keeps the path, evidence and times visible; nothing is hidden as deleted.
    expect(screen.getByText('C:\\work\\demo')).toBeTruthy();
    expect(screen.getAllByText('main').length).toBeGreaterThan(0);
    expect(screen.getAllByText('initial commit').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: '恢复为活跃 Project' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '归档 Project' })).toBeNull();
    expect(screen.queryByText('已确认 · ACTIVE')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '恢复为活跃 Project' }));
    const restoreDialog = screen.getByRole('dialog', { name: '恢复为活跃 Project？' });
    expect(restoreDialog.textContent).toContain('不会修改路径可访问性');
    fireEvent.click(within(restoreDialog).getByRole('button', { name: '确认恢复' }));
    expect(setProjectArchived).toHaveBeenLastCalledWith('project-demo', false);
    expect(await screen.findByText('已确认 · ACTIVE')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText(/已恢复 Project「demo」为活跃/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '归档 Project' })).toBeTruthy();
    expect(setProjectArchived).toHaveBeenCalledTimes(2);
  });

  it('keeps the archive dialog, intent and data unchanged when archiving fails', async () => {
    const active = makeProject('demo');
    const archived = makeProject('demo', { status: 'archived' });
    const setProjectArchived = vi
      .fn()
      .mockRejectedValueOnce({ code: 'database-error', message: '本地 Project 数据读取或保存失败，请重试。' })
      .mockResolvedValueOnce(archived);
    const api = makeApi({ getProject: vi.fn().mockResolvedValue(active), setProjectArchived });
    renderAt('/projects/project-demo', api);
    await screen.findByRole('heading', { level: 1, name: 'demo' });
    fireEvent.click(screen.getByRole('button', { name: '归档 Project' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确认归档' }));
    expect(await screen.findByText('本地 Project 数据读取或保存失败，请重试。')).toBeTruthy();
    expect(screen.getByRole('dialog', { name: '归档 Project？' })).toBeTruthy();
    expect(screen.getByText('已确认 · ACTIVE')).toBeTruthy();
    expect(screen.getByText('C:\\work\\demo')).toBeTruthy();
    expect(
      (within(screen.getByRole('dialog')).getByRole('button', { name: '确认归档' }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确认归档' }));
    expect(await screen.findByText('已确认 · ARCHIVED')).toBeTruthy();
    expect(setProjectArchived).toHaveBeenCalledTimes(2);
  });

  it('removes a ProjectPath association only after confirmation, keeping the Project and promoting the remaining path', async () => {
    const first = makePath('one');
    const second = makePath('two', {
      id: 'path-two',
      rootPath: 'C:\\work\\two',
      canonicalPathHash: 'hash-two',
      isPrimary: false,
    });
    const project = makeProject('demo', { paths: [first, second] });
    const remaining = { ...second, isPrimary: true };
    const updated = makeProject('demo', { paths: [remaining], updatedAt: T0 + 500 });
    const removeProjectPath = vi.fn().mockResolvedValue(updated);
    const api = makeApi({ getProject: vi.fn().mockResolvedValue(project), removeProjectPath });
    renderAt('/projects/project-demo', api);
    await screen.findByRole('heading', { level: 1, name: 'demo' });

    fireEvent.click(screen.getByRole('button', { name: '移除 C:\\work\\one 的关联' }));
    const dialog = screen.getByRole('dialog', { name: '移除 ProjectPath 关联？' });
    expect(dialog.textContent).toContain('C:\\work\\one');
    expect(dialog.textContent).toContain('不会删除 Project');
    expect(dialog.textContent).toContain('不会触碰磁盘上的任何文件');
    expect(dialog.textContent).toContain('最早登记的一条');
    expect(removeProjectPath).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(removeProjectPath).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '移除 C:\\work\\two 的关联' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '移除 C:\\work\\one 的关联' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确认移除关联' }));
    expect(removeProjectPath).toHaveBeenCalledWith('project-demo', 'path-one');
    expect(
      await screen.findByText('已移除 ProjectPath 关联。Project、其他路径与已有记录仍保留。'),
    ).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('C:\\work\\one')).toBeNull();
    expect(screen.getByText('C:\\work\\two')).toBeTruthy();
    expect(screen.getByText('主路径')).toBeTruthy();
    expect(screen.getByText('已确认 · ACTIVE')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '移除 C:\\work\\one 的关联' })).toBeNull();
  });

  it('keeps an ACTIVE zero-path Project after removing the last path and keeps the dialog on failure', async () => {
    const only = makePath('demo');
    const project = makeProject('demo', { paths: [only] });
    const emptied = makeProject('demo', { paths: [], updatedAt: T0 + 700 });
    const removeProjectPath = vi
      .fn()
      .mockRejectedValueOnce({ code: 'database-error', message: '本地 Project 数据读取或保存失败，请重试。' })
      .mockResolvedValueOnce(emptied);
    const api = makeApi({ getProject: vi.fn().mockResolvedValue(project), removeProjectPath });
    renderAt('/projects/project-demo', api);
    await screen.findByRole('heading', { level: 1, name: 'demo' });

    fireEvent.click(screen.getByRole('button', { name: '移除 C:\\work\\demo 的关联' }));
    const dialog = screen.getByRole('dialog', { name: '移除 ProjectPath 关联？' });
    expect(dialog.textContent).toContain('最后一个路径');
    expect(dialog.textContent).toContain('状态（活跃／已归档）不变');
    expect(dialog.textContent).not.toContain('最早登记的一条');
    fireEvent.click(within(dialog).getByRole('button', { name: '确认移除关联' }));
    expect(await screen.findByText('本地 Project 数据读取或保存失败，请重试。')).toBeTruthy();
    expect(screen.getByRole('dialog', { name: '移除 ProjectPath 关联？' })).toBeTruthy();
    expect(screen.getByText('已确认 · ACTIVE')).toBeTruthy();
    expect(screen.getAllByText('C:\\work\\demo').length).toBeGreaterThan(0);
    expect(removeProjectPath).toHaveBeenCalledTimes(1);

    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确认移除关联' }));
    expect(await screen.findByText('这个 Project 暂无关联路径')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('已确认 · ACTIVE')).toBeTruthy();
    expect(screen.queryByText('已确认 · ARCHIVED')).toBeNull();
    expect(screen.queryByText('C:\\work\\demo')).toBeNull();
    expect(removeProjectPath).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/Project 与已有历史仍然保留/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '添加路径…' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '共享已登记的路径…' })).toBeTruthy();
  });

  it('adds an explicit Git root and keeps the dialog open with sanitized errors when it cannot', async () => {
    const project = makeProject('demo');
    const other = makePath('other', {
      id: 'path-other',
      rootPath: 'C:\\work\\other',
      canonicalPathHash: 'hash-other',
      isPrimary: false,
    });
    const updated = makeProject('demo', {
      paths: [project.paths[0], other],
      updatedAt: T0 + 1_000,
    });
    const pending = deferred<AddProjectPathResult>();
    const addGitRootToProject = vi
      .fn()
      .mockReturnValueOnce(pending.promise)
      .mockRejectedValueOnce({
        code: 'worktree-unavailable',
        message: '工作副本目录不存在或当前不可访问。',
      });
    const api = makeApi({ getProject: vi.fn().mockResolvedValue(project), addGitRootToProject });
    renderAt('/projects/project-demo', api);
    await screen.findByRole('heading', { level: 1, name: 'demo' });
    expect(addGitRootToProject).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '添加路径…' }));
    const dialog = screen.getByRole('dialog', { name: '添加路径' });
    expect((within(dialog).getByLabelText('路径类型') as HTMLSelectElement).value).toBe('git');
    expect(dialog.textContent).toContain('工作树顶层');
    expect(dialog.textContent).toContain('linked worktree');
    expect(dialog.textContent).toContain('只编辑 DevDesk 的 Project 元数据');

    fireEvent.click(within(dialog).getByRole('button', { name: '确认添加 Git 根' }));
    expect(await within(dialog).findByText('请输入要添加的目录路径。')).toBeTruthy();
    expect(addGitRootToProject).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByLabelText('目录路径'), {
      target: { value: '   C:\\work\\other   ' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '确认添加 Git 根' }));
    expect(addGitRootToProject).toHaveBeenCalledWith('project-demo', 'C:\\work\\other');
    const busy = within(dialog).getByRole('button', { name: '正在添加…' });
    expect((busy as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      pending.resolve({ project: updated, added: true });
    });
    expect(await screen.findByText(/已添加并确认路径/)).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('C:\\work\\other')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '添加路径…' }));
    const reopened = screen.getByRole('dialog', { name: '添加路径' });
    expect((within(reopened).getByLabelText('目录路径') as HTMLInputElement).value).toBe('');
    fireEvent.change(within(reopened).getByLabelText('目录路径'), {
      target: { value: 'C:\\missing' },
    });
    fireEvent.click(within(reopened).getByRole('button', { name: '确认添加 Git 根' }));
    expect(await within(reopened).findByText('工作副本目录不存在或当前不可访问。')).toBeTruthy();
    expect(screen.getByRole('dialog', { name: '添加路径' })).toBeTruthy();
    expect(screen.getByText('C:\\work\\demo')).toBeTruthy();
    expect(addGitRootToProject).toHaveBeenCalledTimes(2);
  });

  it('confirms a non-Git root explicitly, fills a picked directory without submitting, and renders honest non-Git evidence', async () => {
    const project = makeProject('demo');
    const plain = makePath('plain', {
      id: 'path-plain',
      rootPath: 'C:\\docs\\plain',
      canonicalPathHash: 'hash-plain',
      kind: 'nonGit',
      isPrimary: false,
      snapshot: null,
      lastScannedAt: T0 + 500,
      lastVerifiedAt: T0 + 500,
    });
    const updated = makeProject('demo', {
      paths: [project.paths[0], plain],
      updatedAt: T0 + 500,
    });
    const addNonGitRootToProject = vi
      .fn()
      .mockRejectedValueOnce({
        code: 'git-worktree-root-required',
        message:
          '该目录位于 Git 工作副本内。Git 工作副本请使用 Git 根（会登记工作树顶层）；非 Git 根只能选择不属于任何 Git 工作副本的独立目录。',
      })
      .mockResolvedValueOnce({ project: updated, added: true });
    const pickProjectDirectory = vi.fn().mockResolvedValue('C:\\docs\\plain');
    const api = makeApi({
      getProject: vi.fn().mockResolvedValue(project),
      addNonGitRootToProject,
      pickProjectDirectory,
    });
    renderAt('/projects/project-demo', api);
    await screen.findByRole('heading', { level: 1, name: 'demo' });

    fireEvent.click(screen.getByRole('button', { name: '添加路径…' }));
    const dialog = screen.getByRole('dialog', { name: '添加路径' });
    fireEvent.change(within(dialog).getByLabelText('路径类型'), {
      target: { value: 'nonGit' },
    });
    expect(within(dialog).getByText(/非 Git 根：只在明确确认后/)).toBeTruthy();
    expect(
      within(dialog).getByText(/不会读取、显示也不编造分支、提交或 remote/),
    ).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: '确认添加非 Git 根' })).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: '选择目录' }));
    await waitFor(() => expect(pickProjectDirectory).toHaveBeenCalledOnce());
    expect(pickProjectDirectory).toHaveBeenCalledWith('选择要添加的目录');
    await waitFor(() =>
      expect((within(dialog).getByLabelText('目录路径') as HTMLInputElement).value).toBe(
        'C:\\docs\\plain',
      ),
    );
    expect(addNonGitRootToProject).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: '确认添加非 Git 根' }));
    expect(addNonGitRootToProject).toHaveBeenCalledWith('project-demo', 'C:\\docs\\plain');
    expect(await within(dialog).findByText(/该目录位于 Git 工作副本内/)).toBeTruthy();
    expect(screen.getByRole('dialog', { name: '添加路径' })).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: '确认添加非 Git 根' }));
    expect(await screen.findByText(/已添加并确认路径/)).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();

    const plainCard = screen.getByText('C:\\docs\\plain').closest('section') as HTMLElement;
    expect(within(plainCard).getByText('非 Git 根')).toBeTruthy();
    expect(within(plainCard).getByText(/这是一个非 Git 根目录/)).toBeTruthy();
    expect(within(plainCard).getByText('可访问')).toBeTruthy();
    expect(within(plainCard).queryByText('当前分支')).toBeNull();
    expect(within(plainCard).queryByText('最近提交')).toBeNull();
    expect(within(plainCard).queryByText('没有可显示的 Git 观察')).toBeNull();
    expect(within(plainCard).queryByText('Git 工作树')).toBeNull();
    const gitCard = screen.getByText('C:\\work\\demo').closest('section') as HTMLElement;
    expect(within(gitCard).getByText('Git 工作树')).toBeTruthy();
    expect(within(gitCard).getByText('当前分支')).toBeTruthy();
    expect(within(gitCard).getByText('主路径')).toBeTruthy();
    expect(addNonGitRootToProject).toHaveBeenCalledTimes(2);
  });

  it('shares an already registered path into the current Project only after an explicit choice and confirmation', async () => {
    const target = makeProject('target', { id: 'project-target' });
    const source = makeProject('source', {
      id: 'project-source',
      paths: [
        makePath('source', {
          id: 'path-source',
          rootPath: 'C:\\work\\source',
          canonicalPathHash: 'hash-source',
        }),
      ],
    });
    const old = makeProject('old', {
      id: 'project-old',
      status: 'archived',
      paths: [
        makePath('old', {
          id: 'path-old',
          rootPath: 'C:\\work\\old',
          canonicalPathHash: 'hash-old',
        }),
      ],
    });
    const shared = makePath('source', {
      id: 'path-shared',
      rootPath: 'C:\\work\\source',
      canonicalPathHash: 'hash-source',
      isPrimary: false,
      lastScannedAt: T0 + 3000,
      lastVerifiedAt: T0 + 3000,
      snapshot: snapshot({ observedAt: T0 + 3000 }),
    });
    const updated = makeProject('target', {
      id: 'project-target',
      paths: [...target.paths, shared],
      updatedAt: T0 + 3000,
    });
    const pendingList = deferred<Project[]>();
    const listProjects = vi
      .fn()
      .mockReturnValueOnce(pendingList.promise)
      .mockResolvedValue([target, source, old]);
    const shareProjectPath = vi
      .fn()
      .mockResolvedValueOnce({ project: updated, added: true })
      .mockResolvedValueOnce({ project: updated, added: false });
    const api = makeApi({
      getProject: vi.fn().mockResolvedValue(target),
      listProjects,
      shareProjectPath,
    });
    renderAt('/projects/project-target', api);
    await screen.findByRole('heading', { level: 1, name: 'target' });
    expect(listProjects).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '共享已登记的路径…' }));
    let dialog = screen.getByRole('dialog', { name: '共享已登记的路径' });
    expect(within(dialog).getByText('正在读取已登记的路径…')).toBeTruthy();
    await act(async () => {
      pendingList.resolve([target, source, old]);
    });
    const select = (await within(dialog).findByLabelText('已登记的路径')) as HTMLSelectElement;
    const optionTexts = within(select)
      .getAllByRole('option')
      .map((option) => option.textContent ?? '');
    expect(
      optionTexts.some((text) => text.includes('C:\\work\\source') && text.includes('source')),
    ).toBe(true);
    expect(
      optionTexts.some((text) => text.includes('C:\\work\\old') && text.includes('已归档')),
    ).toBe(true);
    expect(optionTexts.some((text) => text.includes('C:\\work\\target'))).toBe(false);
    const confirmBefore = within(dialog).getByRole('button', {
      name: '确认共享到此 Project',
    }) as HTMLButtonElement;
    expect(confirmBefore.disabled).toBe(true);
    expect(shareProjectPath).not.toHaveBeenCalled();

    fireEvent.change(select, { target: { value: 'path-source' } });
    expect(within(dialog).getByText(/来源 Project：source/)).toBeTruthy();
    expect(within(dialog).getByText('类型：Git 工作树')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: '确认共享到此 Project' }));
    expect(shareProjectPath).toHaveBeenCalledWith('path-source', 'project-target');
    expect(await screen.findByText('已把已登记的路径共享到 Project「target」。')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('C:\\work\\source')).toBeTruthy();
    expect(screen.getByText('C:\\work\\target')).toBeTruthy();
    expect(listProjects).toHaveBeenCalledTimes(1);

    // Re-open: the list is re-read; sharing the same path again is idempotent and says so.
    fireEvent.click(screen.getByRole('button', { name: '共享已登记的路径…' }));
    dialog = screen.getByRole('dialog', { name: '共享已登记的路径' });
    const secondSelect = (await within(dialog).findByLabelText(
      '已登记的路径',
    )) as HTMLSelectElement;
    expect(secondSelect.value).toBe('');
    fireEvent.change(secondSelect, { target: { value: 'path-source' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '确认共享到此 Project' }));
    expect(
      await screen.findByText('Project「target」已经登记了这个根路径，未重复添加。'),
    ).toBeTruthy();
    expect(listProjects).toHaveBeenCalledTimes(2);
    expect(shareProjectPath).toHaveBeenCalledTimes(2);
    expect(screen.getAllByText('C:\\work\\source')).toHaveLength(1);
  });

  it('shows honest loading, error/retry and empty states in the share dialog', async () => {
    const target = makeProject('target', { id: 'project-target' });
    const listProjects = vi
      .fn()
      .mockRejectedValueOnce({ code: 'database-error', message: '本地 Project 数据读取或保存失败，请重试。' })
      .mockResolvedValueOnce([target]);
    const api = makeApi({ getProject: vi.fn().mockResolvedValue(target), listProjects });
    renderAt('/projects/project-target', api);
    await screen.findByRole('heading', { level: 1, name: 'target' });
    fireEvent.click(screen.getByRole('button', { name: '共享已登记的路径…' }));
    const dialog = screen.getByRole('dialog', { name: '共享已登记的路径' });
    expect(await within(dialog).findByText('无法读取已登记的路径')).toBeTruthy();
    expect(within(dialog).getByText('本地 Project 数据读取或保存失败，请重试。')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: '重试' }));
    expect(await within(dialog).findByText('没有其他 Project 的已登记路径')).toBeTruthy();
    expect(within(dialog).queryByLabelText('已登记的路径')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('ProjectRepo associations from local remote evidence', () => {
  function repoFixture() {
    const path = makePath('demo', {
      id: 'path-demo',
      snapshot: snapshot({
        remotes: [
          { name: 'origin', url: 'https://example.com/team/demo.git', redacted: false },
          { name: 'upstream', url: 'git@example.com:team/demo.git', redacted: false },
          { name: 'mirror', url: 'ssh://git@mirror.example.com/team/demo.git', redacted: false },
        ],
      }),
    });
    const appRepo = makeRepo('demo', {
      id: 'repo-a',
      projectId: 'project-demo',
      repoUrl: 'example.com/team/demo',
      normalizedRepoUrl: 'example.com/team/demo',
    });
    const toolsRepo = makeRepo('tools', {
      id: 'repo-b',
      projectId: 'project-demo',
      repoUrl: 'https://other.example.com/team/tools.git',
      normalizedRepoUrl: 'other.example.com/team/tools',
      createdAt: T0 - 4_000,
      updatedAt: T0 - 2_000,
    });
    const demoCandidate: ProjectRepoCandidate = {
      normalizedLocator: 'example.com/team/demo',
      locatorKind: 'network',
      confirmed: true,
      evidence: [
        {
          projectPathId: path.id,
          rootPath: path.rootPath,
          remoteName: 'origin',
          observedUrl: 'https://example.com/team/demo.git',
          redacted: false,
          observedAt: T0,
          pathAvailable: true,
        },
        {
          projectPathId: path.id,
          rootPath: path.rootPath,
          remoteName: 'upstream',
          observedUrl: 'git@example.com:team/demo.git',
          redacted: false,
          observedAt: T0,
          pathAvailable: true,
        },
      ],
    };
    const mirrorCandidate: ProjectRepoCandidate = {
      normalizedLocator: 'mirror.example.com/team/demo',
      locatorKind: 'network',
      confirmed: false,
      evidence: [
        {
          projectPathId: path.id,
          rootPath: path.rootPath,
          remoteName: 'mirror',
          observedUrl: 'ssh://git@mirror.example.com/team/demo.git',
          redacted: false,
          observedAt: T0,
          pathAvailable: true,
        },
      ],
    };
    return {
      path,
      appRepo,
      toolsRepo,
      project: makeProject('demo', {
        paths: [path],
        repos: [appRepo, toolsRepo],
        repoCandidates: [demoCandidate, mirrorCandidate],
      }),
    };
  }

  it('keeps observed remotes as evidence until the user explicitly confirms a candidate', async () => {
    const candidate = makeRepoCandidate('demo');
    const repo = makeRepo('demo', { projectId: 'project-demo' });
    const before = makeProject('demo', { repoCandidates: [candidate] });
    const after = makeProject('demo', {
      updatedAt: T0 + 1_000,
      repos: [repo],
      repoCandidates: [{ ...candidate, confirmed: true }],
    });
    const pending = deferred<ConfirmProjectRepoResult>();
    const confirmProjectRepo = vi.fn().mockReturnValue(pending.promise);
    const api = makeApi({
      getProject: vi.fn().mockResolvedValue(before),
      confirmProjectRepo,
    });
    renderAt('/projects/project-demo', api);
    await screen.findByRole('heading', { level: 1, name: 'demo' });

    const section = screen.getByRole('region', { name: 'ProjectRepo 关联' });
    expect(within(section).getByRole('heading', { name: 'GitHub 仓库' })).toBeTruthy();
    expect(within(section).getByText(/确认前它们不是/)).toBeTruthy();
    expect(within(section).getByText(/匹配操作只更新 DevDesk 内部元数据/)).toBeTruthy();
    expect(within(section).getByText(/不访问网络、不修改 GitHub/)).toBeTruthy();
    expect(within(section).getByText('尚未确认任何 ProjectRepo 关联。')).toBeTruthy();

    const candidateCard = within(section).getByRole('listitem', {
      name: 'remote 候选 网络地址 example.com/team/demo',
    });
    expect(within(candidateCard).getByText('候选 · 未确认')).toBeTruthy();
    expect(within(candidateCard).getByText('网络地址')).toBeTruthy();
    expect(within(candidateCard).getByText('example.com/team/demo')).toBeTruthy();
    expect(within(candidateCard).getByText('https://example.com/team/demo.git')).toBeTruthy();
    expect(within(candidateCard).getByText(/remote origin/)).toBeTruthy();
    expect(within(candidateCard).getByText('C:\\work\\demo')).toBeTruthy();
    expect(
      within(candidateCard).getByTestId('repo-evidence-observed-at').getAttribute('datetime'),
    ).toBe(new Date(T0).toISOString());
    expect(confirmProjectRepo).not.toHaveBeenCalled();
    expect(within(section).queryByText('已确认关联')).toBeNull();
    expect(within(section).queryByText('已确认')).toBeNull();

    fireEvent.click(
      within(candidateCard).getByRole('button', {
        name: '确认 remote 候选 网络地址 example.com/team/demo',
      }),
    );
    const dialog = screen.getByRole('dialog', { name: '确认 ProjectRepo 关联？' });
    expect(within(dialog).getByText('example.com/team/demo')).toBeTruthy();
    expect(within(dialog).getByText(/只会创建 DevDesk 内部的 ProjectRepo 关联/)).toBeTruthy();
    expect(within(dialog).getByText(/不会访问、同步或修改任何远程仓库/)).toBeTruthy();
    expect(confirmProjectRepo).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: '确认 ProjectRepo 关联' }));
    expect(confirmProjectRepo).toHaveBeenCalledWith('project-demo', 'network', 'example.com/team/demo');
    const confirming = within(dialog).getByRole('button', { name: '正在确认…' });
    expect((confirming as HTMLButtonElement).disabled).toBe(true);

    await act(async () => {
      pending.resolve({ project: after, repo, created: true });
    });
    expect(await screen.findByText(/已确认 ProjectRepo 关联/)).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    const confirmedItem = within(section).getByRole('listitem', {
      name: '已确认 ProjectRepo 关联 网络地址 example.com/team/demo',
    });
    expect(within(confirmedItem).getByText('已确认')).toBeTruthy();
    expect(within(confirmedItem).getByText('本地确认')).toBeTruthy();
    expect(within(section).getAllByText('已确认关联')).toHaveLength(1);
    expect(
      within(section).queryByRole('button', {
        name: '确认 remote 候选 网络地址 example.com/team/demo',
      }),
    ).toBeNull();
    // The evidence is still displayed next to the now-confirmed association.
    expect(within(section).getByText('https://example.com/team/demo.git')).toBeTruthy();
    expect(api.getProject).toHaveBeenCalledTimes(1);
  });

  it('lists multiple remotes and treats a candidate already confirmed by normalized form as confirmed', async () => {
    const app = makeRepo('app', { id: 'repo-app' });
    const docs = makeRepo('docs', { id: 'repo-docs' });
    const appCandidate = makeRepoCandidate('app', { confirmed: true });
    const docsCandidate = makeRepoCandidate('docs', {
      evidence: [
        {
          projectPathId: 'path-demo',
          rootPath: 'C:\\work\\demo',
          remoteName: 'upstream',
          observedUrl: 'git@example.com:team/docs.git',
          redacted: false,
          observedAt: T0,
          pathAvailable: true,
        },
      ],
    });
    const before = makeProject('demo', {
      repos: [app],
      repoCandidates: [appCandidate, docsCandidate],
    });
    const after = makeProject('demo', {
      updatedAt: T0 + 2_000,
      repos: [app, docs],
      repoCandidates: [appCandidate, { ...docsCandidate, confirmed: true }],
    });
    const confirmProjectRepo = vi
      .fn()
      .mockResolvedValue({ project: after, repo: docs, created: true });
    const api = makeApi({
      getProject: vi.fn().mockResolvedValue(before),
      confirmProjectRepo,
    });
    renderAt('/projects/project-demo', api);
    await screen.findByRole('heading', { level: 1, name: 'demo' });

    const section = screen.getByRole('region', { name: 'ProjectRepo 关联' });
    expect(within(section).getAllByRole('listitem', { name: /^已确认 ProjectRepo 关联 / })).toHaveLength(1);
    expect(within(section).getAllByText('已确认关联')).toHaveLength(1);
    expect(
      within(section).queryByRole('button', { name: '确认 remote 候选 网络地址 example.com/team/app' }),
    ).toBeNull();

    const docsCard = within(section).getByRole('listitem', {
      name: 'remote 候选 网络地址 example.com/team/docs',
    });
    expect(within(docsCard).getByText('候选 · 未确认')).toBeTruthy();
    expect(within(docsCard).getByText('git@example.com:team/docs.git')).toBeTruthy();
    fireEvent.click(
      within(docsCard).getByRole('button', { name: '确认 remote 候选 网络地址 example.com/team/docs' }),
    );
    fireEvent.click(
      within(screen.getByRole('dialog', { name: '确认 ProjectRepo 关联？' })).getByRole('button', {
        name: '确认 ProjectRepo 关联',
      }),
    );
    expect(await screen.findByText(/已确认 ProjectRepo 关联/)).toBeTruthy();
    expect(confirmProjectRepo).toHaveBeenCalledWith('project-demo', 'network', 'example.com/team/docs');
    expect(within(section).getAllByRole('listitem', { name: /^已确认 ProjectRepo 关联 / })).toHaveLength(2);
    expect(within(section).getAllByText('已确认关联')).toHaveLength(2);
    expect(within(section).queryByRole('button', { name: /^确认 remote 候选/ })).toBeNull();
  });

  it('does not pretend a duplicate confirmation created a new association', async () => {
    const candidate = makeRepoCandidate('demo');
    const repo = makeRepo('demo', { id: 'repo-demo', projectId: 'project-demo' });
    const before = makeProject('demo', { repoCandidates: [candidate] });
    const after = makeProject('demo', {
      repos: [repo],
      repoCandidates: [{ ...candidate, confirmed: true }],
    });
    const confirmProjectRepo = vi
      .fn()
      .mockResolvedValue({ project: after, repo, created: false });
    const api = makeApi({
      getProject: vi.fn().mockResolvedValue(before),
      confirmProjectRepo,
    });
    renderAt('/projects/project-demo', api);
    await screen.findByRole('heading', { level: 1, name: 'demo' });
    const section = screen.getByRole('region', { name: 'ProjectRepo 关联' });
    fireEvent.click(
      within(section).getByRole('button', { name: '确认 remote 候选 网络地址 example.com/team/demo' }),
    );
    fireEvent.click(
      within(screen.getByRole('dialog', { name: '确认 ProjectRepo 关联？' })).getByRole('button', {
        name: '确认 ProjectRepo 关联',
      }),
    );
    expect(
      await screen.findByText('这个 Project 已经确认过相同的规范化地址；未重复创建关联。'),
    ).toBeTruthy();
    expect(within(section).getAllByRole('listitem', { name: /^已确认 ProjectRepo 关联 / })).toHaveLength(1);
    expect(within(section).getAllByText('已确认关联')).toHaveLength(1);
  });

  it('keeps the confirmation dialog open with a real error and can retry', async () => {
    const candidate = makeRepoCandidate('demo');
    const repo = makeRepo('demo', { id: 'repo-demo', projectId: 'project-demo' });
    const before = makeProject('demo', { repoCandidates: [candidate] });
    const after = makeProject('demo', {
      repos: [repo],
      repoCandidates: [{ ...candidate, confirmed: true }],
    });
    const confirmProjectRepo = vi
      .fn()
      .mockRejectedValueOnce({
        code: 'database-error',
        message: '本地 Project 数据读取或保存失败，请重试。',
      })
      .mockResolvedValueOnce({ project: after, repo, created: true });
    const api = makeApi({
      getProject: vi.fn().mockResolvedValue(before),
      confirmProjectRepo,
    });
    renderAt('/projects/project-demo', api);
    await screen.findByRole('heading', { level: 1, name: 'demo' });
    const section = screen.getByRole('region', { name: 'ProjectRepo 关联' });
    fireEvent.click(
      within(section).getByRole('button', { name: '确认 remote 候选 网络地址 example.com/team/demo' }),
    );
    const dialog = screen.getByRole('dialog', { name: '确认 ProjectRepo 关联？' });
    fireEvent.click(within(dialog).getByRole('button', { name: '确认 ProjectRepo 关联' }));
    expect(await within(dialog).findByRole('alert')).toBeTruthy();
    expect(within(dialog).getByText('本地 Project 数据读取或保存失败，请重试。')).toBeTruthy();
    expect(screen.getByRole('dialog', { name: '确认 ProjectRepo 关联？' })).toBeTruthy();
    expect(within(section).getByText('尚未确认任何 ProjectRepo 关联。')).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: '确认 ProjectRepo 关联' }));
    expect(await screen.findByText(/已确认 ProjectRepo 关联/)).toBeTruthy();
    expect(confirmProjectRepo).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('corrects an association by choosing observed evidence or editing it explicitly, keeping the row identity', async () => {
    const { appRepo, toolsRepo, project } = repoFixture();
    const updatedRepo = {
      ...appRepo,
      repoUrl: 'ssh://mirror.example.com/team/demo.git',
      normalizedRepoUrl: 'mirror.example.com/team/demo',
      updatedAt: T0 + 3_000,
    };
    const after: Project = {
      ...project,
      updatedAt: T0 + 3_000,
      repos: [updatedRepo, toolsRepo],
      repoCandidates: project.repoCandidates.map((candidate) => ({
        ...candidate,
        confirmed: candidate.normalizedLocator === 'mirror.example.com/team/demo',
      })),
    };
    const updateProjectRepo = vi.fn().mockResolvedValue(after);
    const api = makeApi({
      getProject: vi.fn().mockResolvedValue(project),
      updateProjectRepo,
    });
    renderAt('/projects/project-demo', api);
    await screen.findByRole('heading', { level: 1, name: 'demo' });
    const section = screen.getByRole('region', { name: 'ProjectRepo 关联' });
    expect(within(section).getAllByRole('listitem', { name: /^已确认 ProjectRepo 关联 / })).toHaveLength(2);

    fireEvent.click(
      within(section).getByRole('button', { name: '修正 ProjectRepo 关联：网络地址 example.com/team/demo' }),
    );
    let dialog = screen.getByRole('dialog', { name: '修正 ProjectRepo 关联' });
    const field = within(dialog).getByLabelText('ProjectRepo 当前显示地址') as HTMLInputElement;
    expect(field.value).toBe('example.com/team/demo');
    const select = within(dialog).getByLabelText('从已观察到的 remote 地址中选择') as HTMLSelectElement;
    const optionValues = Array.from(select.options).map((option) => option.value);
    expect(optionValues).toEqual(
      expect.arrayContaining([
        'https://example.com/team/demo.git',
        'git@example.com:team/demo.git',
        'ssh://git@mirror.example.com/team/demo.git',
      ]),
    );
    fireEvent.change(select, {
      target: { value: 'ssh://git@mirror.example.com/team/demo.git' },
    });
    expect(field.value).toBe('ssh://git@mirror.example.com/team/demo.git');
    fireEvent.change(field, { target: { value: 'https://mirror.example.com/team/demo.git' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '保存修正' }));
    expect(updateProjectRepo).toHaveBeenCalledWith(
      'project-demo',
      'repo-a',
      'https://mirror.example.com/team/demo.git',
    );
    expect(await screen.findByText(/已修正 ProjectRepo 关联/)).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(within(section).getAllByRole('listitem', { name: /^已确认 ProjectRepo 关联 / })).toHaveLength(2);
    expect(
      within(section).getByRole('listitem', {
        name: '已确认 ProjectRepo 关联 网络地址 ssh://mirror.example.com/team/demo.git',
      }),
    ).toBeTruthy();
    expect(
      within(section).getByRole('listitem', {
        name: '已确认 ProjectRepo 关联 网络地址 https://other.example.com/team/tools.git',
      }),
    ).toBeTruthy();
    expect(within(section).getAllByText('已确认关联')).toHaveLength(1);
    expect(within(section).getAllByText('C:\\work\\demo').length).toBeGreaterThan(0);

    // Empty explicit edit is rejected before any write; the dialog still lets the user cancel.
    fireEvent.click(
      within(section).getByRole('button', {
        name: '修正 ProjectRepo 关联：网络地址 ssh://mirror.example.com/team/demo.git',
      }),
    );
    dialog = screen.getByRole('dialog', { name: '修正 ProjectRepo 关联' });
    fireEvent.change(within(dialog).getByLabelText('ProjectRepo 当前显示地址'), {
      target: { value: '   ' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '保存修正' }));
    expect(within(dialog).getByRole('alert').textContent).toContain(
      '请输入或选择一个 remote 地址。',
    );
    expect(updateProjectRepo).toHaveBeenCalledTimes(1);
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows a duplicate-locator error in the correction dialog without changing the association', async () => {
    const { project } = repoFixture();
    const updateProjectRepo = vi.fn().mockRejectedValue({
      code: 'project-repo-exists',
      message: '这个 Project 已经确认过相同规范化地址的 ProjectRepo 关联；请先修正或解除已有那条关联。',
    });
    const api = makeApi({
      getProject: vi.fn().mockResolvedValue(project),
      updateProjectRepo,
    });
    renderAt('/projects/project-demo', api);
    await screen.findByRole('heading', { level: 1, name: 'demo' });
    const section = screen.getByRole('region', { name: 'ProjectRepo 关联' });
    fireEvent.click(
      within(section).getByRole('button', { name: '修正 ProjectRepo 关联：网络地址 example.com/team/demo' }),
    );
    const dialog = screen.getByRole('dialog', { name: '修正 ProjectRepo 关联' });
    const field = within(dialog).getByLabelText('ProjectRepo 当前显示地址') as HTMLInputElement;
    fireEvent.change(field, { target: { value: 'https://example.com/team/tools.git' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '保存修正' }));
    expect(await within(dialog).findByRole('alert')).toBeTruthy();
    expect(
      within(dialog).getByText(
        '这个 Project 已经确认过相同规范化地址的 ProjectRepo 关联；请先修正或解除已有那条关联。',
      ),
    ).toBeTruthy();
    expect(field.value).toBe('https://example.com/team/tools.git');
    expect(screen.getByRole('dialog', { name: '修正 ProjectRepo 关联' })).toBeTruthy();
    expect(within(section).getAllByText('example.com/team/demo').length).toBeGreaterThan(0);
    expect(within(section).queryByText('https://example.com/team/tools.git')).toBeNull();
    expect(within(section).getAllByRole('listitem', { name: /^已确认 ProjectRepo 关联 / })).toHaveLength(2);
    expect(updateProjectRepo).toHaveBeenCalledTimes(1);
  });

  it('unlinks only the selected association after explicit confirmation, even for an archived Project', async () => {
    const { toolsRepo, project } = repoFixture();
    const archived: Project = { ...project, status: 'archived' };
    const pending = deferred<Project>();
    const removeProjectRepo = vi.fn().mockReturnValue(pending.promise);
    const api = makeApi({
      getProject: vi.fn().mockResolvedValue(archived),
      removeProjectRepo,
    });
    renderAt('/projects/project-demo', api);
    await screen.findByRole('heading', { level: 1, name: 'demo' });
    expect(screen.getByText('已确认 · ARCHIVED')).toBeTruthy();
    const section = screen.getByRole('region', { name: 'ProjectRepo 关联' });
    const removeButton = within(section).getByRole('button', {
      name: '解除 ProjectRepo 关联：网络地址 example.com/team/demo',
    });
    expect((removeButton as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(removeButton);
    let dialog = screen.getByRole('dialog', { name: '解除 ProjectRepo 关联？' });
    expect(
      within(dialog).getByText(/只解除这个 Project 与下面地址之间的内部关联/),
    ).toBeTruthy();
    expect(
      within(dialog).getByText(/不会删除 Project、ProjectPath、Git 快照或其他 ProjectRepo 关联/),
    ).toBeTruthy();
    expect(within(dialog).getByText('example.com/team/demo')).toBeTruthy();
    expect(removeProjectRepo).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(removeProjectRepo).not.toHaveBeenCalled();

    fireEvent.click(removeButton);
    dialog = screen.getByRole('dialog', { name: '解除 ProjectRepo 关联？' });
    fireEvent.click(within(dialog).getByRole('button', { name: '确认解除关联' }));
    expect(removeProjectRepo).toHaveBeenCalledWith('project-demo', 'repo-a');
    expect(within(dialog).getByRole('button', { name: '正在解除…' })).toBeTruthy();

    const after: Project = {
      ...archived,
      updatedAt: T0 + 4_000,
      repos: [toolsRepo],
      repoCandidates: archived.repoCandidates.map((candidate) =>
        candidate.normalizedLocator === 'example.com/team/demo'
          ? { ...candidate, confirmed: false }
          : candidate,
      ),
    };
    await act(async () => {
      pending.resolve(after);
    });
    expect(
      await screen.findByText(
        '已解除 ProjectRepo 关联。Project、ProjectPath、快照与其他关联仍保留。',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(within(section).getAllByRole('listitem', { name: /^已确认 ProjectRepo 关联 / })).toHaveLength(1);
    expect(
      within(section).getByRole('listitem', {
        name: '已确认 ProjectRepo 关联 网络地址 https://other.example.com/team/tools.git',
      }),
    ).toBeTruthy();
    expect(screen.getByText('已确认 · ARCHIVED')).toBeTruthy();
    expect(within(section).getAllByText('C:\\work\\demo').length).toBeGreaterThan(0);
    expect(
      within(section).getByRole('listitem', { name: 'remote 候选 网络地址 example.com/team/demo' }),
    ).toBeTruthy();
    expect(within(section).getAllByText('候选 · 未确认')).toHaveLength(2);
  });

  it('keeps the unlink dialog and all associations when removal fails', async () => {
    const { project } = repoFixture();
    const removeProjectRepo = vi.fn().mockRejectedValue({
      code: 'database-error',
      message: '本地 Project 数据读取或保存失败，请重试。',
    });
    const api = makeApi({
      getProject: vi.fn().mockResolvedValue(project),
      removeProjectRepo,
    });
    renderAt('/projects/project-demo', api);
    await screen.findByRole('heading', { level: 1, name: 'demo' });
    const section = screen.getByRole('region', { name: 'ProjectRepo 关联' });
    fireEvent.click(
      within(section).getByRole('button', { name: '解除 ProjectRepo 关联：网络地址 example.com/team/demo' }),
    );
    const dialog = screen.getByRole('dialog', { name: '解除 ProjectRepo 关联？' });
    fireEvent.click(within(dialog).getByRole('button', { name: '确认解除关联' }));
    expect(await within(dialog).findByRole('alert')).toBeTruthy();
    expect(within(dialog).getByText('本地 Project 数据读取或保存失败，请重试。')).toBeTruthy();
    expect(screen.getByRole('dialog', { name: '解除 ProjectRepo 关联？' })).toBeTruthy();
    expect(within(section).getAllByRole('listitem', { name: /^已确认 ProjectRepo 关联 / })).toHaveLength(2);
    expect(removeProjectRepo).toHaveBeenCalledTimes(1);
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('marks evidence from an unavailable path as stale and shows redaction honestly', async () => {
    const stale = makeProject('stale', {
      paths: [
        makePath('stale', {
          id: 'path-stale',
          availability: 'unavailable',
          availabilityIssue: {
            code: 'worktree-unavailable',
            message: '工作副本目录不存在或当前不可访问。',
          },
          snapshot: snapshot({
            observedAt: T0 - 9_000,
            remotes: [
              { name: 'origin', url: 'https://example.com/team/stale.git', redacted: true },
            ],
          }),
        }),
        makePath('stale', {
          id: 'path-plain',
          kind: 'nonGit',
          isPrimary: false,
          rootPath: 'C:\\work\\plain',
          snapshot: null,
        }),
      ],
      repoCandidates: [
        {
          normalizedLocator: 'example.com/team/stale',
          locatorKind: 'network',
          confirmed: false,
          evidence: [
            {
              projectPathId: 'path-stale',
              rootPath: 'C:\\work\\stale',
              remoteName: 'origin',
              observedUrl: 'https://example.com/team/stale.git',
              redacted: true,
              observedAt: T0 - 9_000,
              pathAvailable: false,
            },
          ],
        },
      ],
    });
    const api = makeApi({ getProject: vi.fn().mockResolvedValue(stale) });
    renderAt('/projects/project-stale', api);
    await screen.findByRole('heading', { level: 1, name: 'stale' });
    const section = screen.getByRole('region', { name: 'ProjectRepo 关联' });
    const card = within(section).getByRole('listitem', {
      name: 'remote 候选 网络地址 example.com/team/stale',
    });
    expect(within(card).getByText('候选 · 未确认')).toBeTruthy();
    expect(within(card).getByText('上次成功观察 · 路径当前不可访问')).toBeTruthy();
    expect(within(card).getByText('（已移除 URL 中的凭据）')).toBeTruthy();
    expect(
      within(card).getByTestId('repo-evidence-observed-at').getAttribute('datetime'),
    ).toBe(new Date(T0 - 9_000).toISOString());
    expect(within(card).queryByText('当前可用')).toBeNull();
    expect(
      within(card).getByRole('button', { name: '确认 remote 候选 网络地址 example.com/team/stale' }),
    ).toBeTruthy();
    expect(api.confirmProjectRepo).not.toHaveBeenCalled();
    expect(within(section).getByText('尚未确认任何 ProjectRepo 关联。')).toBeTruthy();
  });

  it('never fabricates candidates or associations for non-Git roots', async () => {
    const plain = makeProject('plain', {
      paths: [
        makePath('plain', {
          id: 'path-plain-only',
          kind: 'nonGit',
          snapshot: null,
          rootPath: 'C:\\work\\only-plain',
        }),
      ],
      repos: [],
      repoCandidates: [],
    });
    const plainApi = makeApi({ getProject: vi.fn().mockResolvedValue(plain) });
    renderAt('/projects/project-plain', plainApi);
    await screen.findByRole('heading', { level: 1, name: 'plain' });
    const section = screen.getByRole('region', { name: 'ProjectRepo 关联' });
    expect(within(section).getByText('尚未确认任何 ProjectRepo 关联。')).toBeTruthy();
    expect(within(section).getByText(/没有 remote 候选/)).toBeTruthy();
    expect(within(section).queryByRole('button', { name: /^确认 remote 候选/ })).toBeNull();
    expect(within(section).queryByRole('listitem', { name: /^已确认 ProjectRepo 关联/ })).toBeNull();
    expect(within(section).queryByRole('listitem', { name: /^remote 候选/ })).toBeNull();
    expect(plainApi.confirmProjectRepo).not.toHaveBeenCalled();
  });

  it('sends the exact candidate identity picked and keeps collision-prone candidates separate', async () => {
    const evidence = (
      projectPathId: string,
      rootPath: string,
      remoteName: string,
      observedUrl: string,
    ) => ({
      projectPathId,
      rootPath,
      remoteName,
      observedUrl,
      redacted: false,
      observedAt: T0,
      pathAvailable: true,
    });
    // A (explicit port in an ssh:// URL) and C (SCP-like URL whose path starts with
    // "2222/") normalize to different strings. Re-normalizing A's already-normalized
    // locator used to parse it as SCP-like and match C instead.
    const sshPort = makeRepoCandidate('ssh-port', {
      normalizedLocator: 'example.com:2222/team/mirror',
      locatorKind: 'network',
      evidence: [
        evidence(
          'path-ssh',
          'C:\\work\\ssh',
          'ssh_port',
          'ssh://git@example.com:2222/team/mirror.git',
        ),
      ],
    });
    const scpPort = makeRepoCandidate('scp-port', {
      normalizedLocator: 'example.com/2222/team/mirror',
      locatorKind: 'network',
      evidence: [
        evidence(
          'path-scp',
          'C:\\work\\scp',
          'scp_port',
          'git@example.com:2222/team/mirror.git',
        ),
      ],
    });
    // Two different candidate families share the exact same normalized locator string.
    const crossNetwork = makeRepoCandidate('cross-network', {
      normalizedLocator: 'local:222/foo',
      locatorKind: 'network',
      evidence: [
        evidence('path-net', 'C:\\work\\net', 'net_lookalike', 'ssh://git@local:222/foo.git'),
      ],
    });
    const crossLocal = makeRepoCandidate('cross-local', {
      normalizedLocator: 'local:222/foo',
      locatorKind: 'local',
      evidence: [evidence('path-local', 'C:\\work\\local', 'local_lookalike', '222/foo')],
    });
    const before = makeProject('collide', {
      paths: [],
      repos: [],
      repoCandidates: [sshPort, scpPort, crossNetwork, crossLocal],
    });
    let current = before;
    const confirmProjectRepo = vi.fn(
      async (
        _projectId: string,
        locatorKind: RemoteLocatorKind,
        normalizedLocator: string,
      ): Promise<ConfirmProjectRepoResult> => {
        const repo = makeRepo('picked', {
          id: `repo-${locatorKind}-${normalizedLocator}`,
          projectId: 'project-collide',
          locatorKind,
          repoUrl: normalizedLocator,
          normalizedRepoUrl: normalizedLocator,
        });
        current = {
          ...current,
          repos: [...current.repos, repo],
          repoCandidates: current.repoCandidates.map((candidate) =>
            candidate.locatorKind === locatorKind &&
            candidate.normalizedLocator === normalizedLocator
              ? { ...candidate, confirmed: true }
              : candidate,
          ),
        };
        return { project: current, repo, created: true };
      },
    );
    const api = makeApi({
      getProject: vi.fn().mockResolvedValue(before),
      confirmProjectRepo,
    });
    renderAt('/projects/project-collide', api);
    await screen.findByRole('heading', { level: 1, name: 'collide' });
    const section = screen.getByRole('region', { name: 'ProjectRepo 关联' });
    expect(within(section).getAllByRole('listitem', { name: /^remote 候选/ })).toHaveLength(4);

    // Pick candidate A (explicit-port network form). The UI must send A's exact identity,
    // never C's lookalike locator.
    fireEvent.click(
      within(section).getByRole('button', {
        name: '确认 remote 候选 网络地址 example.com:2222/team/mirror',
      }),
    );
    let dialog = screen.getByRole('dialog', { name: '确认 ProjectRepo 关联？' });
    expect(within(dialog).getByText('网络地址')).toBeTruthy();
    expect(within(dialog).getByText('example.com:2222/team/mirror')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: '确认 ProjectRepo 关联' }));
    await waitFor(() => expect(confirmProjectRepo).toHaveBeenCalledTimes(1));
    expect(confirmProjectRepo).toHaveBeenLastCalledWith(
      'project-collide',
      'network',
      'example.com:2222/team/mirror',
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(
      within(section).getByRole('listitem', {
        name: '已确认 ProjectRepo 关联 网络地址 example.com:2222/team/mirror',
      }),
    ).toBeTruthy();
    expect(
      within(section).queryByRole('button', {
        name: '确认 remote 候选 网络地址 example.com:2222/team/mirror',
      }),
    ).toBeNull();
    expect(
      within(section).getByRole('button', {
        name: '确认 remote 候选 网络地址 example.com/2222/team/mirror',
      }),
    ).toBeTruthy();

    // Pick the Local-kind candidate that shares the normalized string with a Network one.
    fireEvent.click(
      within(section).getByRole('button', {
        name: '确认 remote 候选 本地路径 local:222/foo',
      }),
    );
    dialog = screen.getByRole('dialog', { name: '确认 ProjectRepo 关联？' });
    expect(within(dialog).getByText('本地路径')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: '确认 ProjectRepo 关联' }));
    await waitFor(() => expect(confirmProjectRepo).toHaveBeenCalledTimes(2));
    expect(confirmProjectRepo).toHaveBeenLastCalledWith('project-collide', 'local', 'local:222/foo');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(
      within(section).getByRole('listitem', {
        name: '已确认 ProjectRepo 关联 本地路径 local:222/foo',
      }),
    ).toBeTruthy();
    expect(
      within(section).getByRole('button', { name: '确认 remote 候选 网络地址 local:222/foo' }),
    ).toBeTruthy();
    expect(
      within(section).getByRole('button', {
        name: '确认 remote 候选 网络地址 example.com/2222/team/mirror',
      }),
    ).toBeTruthy();
    expect(confirmProjectRepo).toHaveBeenCalledTimes(2);
  });
});

describe('Projects card GitHub guide', () => {
  const GITHUB_APP_URL =
    'https://github.com/apps/devdesk-jacksonhua/installations/new';
  const BANNED_USER_WORDS = [
    'ProjectRepo',
    'GitHubRepo',
    '同步范围',
    '确认匹配',
    '安装 / 配置',
    '获取仓库信息',
    '连接 GitHub',
    '接通 GitHub',
    '授权 GitHub App',
    '加入同步范围',
    '同步仓库信息',
  ];

  function githubConnection(state: GitHubConnection['state']): GitHubConnection {
    return {
      state,
      connectedAt: state === 'CONNECTED' ? T0 : null,
      accessExpiresAt: null,
      refreshExpiresAt: null,
      lastRefreshedAt: null,
      lastError: null,
      needsRefresh: false,
    };
  }

  function availableRepo(
    repositoryId = '101',
    name = 'alpha',
  ): GitHubAvailableRepository {
    return {
      repositoryId,
      installationId: 'inst-1',
      ownerLogin: 'acme',
      name,
      fullName: `acme/${name}`,
      htmlUrl: `https://github.com/acme/${name}`,
      private: false,
    };
  }

  function selectedRepo(repositoryId = '101', name = 'alpha'): GitHubSyncRepository {
    return {
      repositoryId,
      installationId: 'inst-1',
      ownerLogin: 'acme',
      name,
      fullName: `acme/${name}`,
      htmlUrl: `https://github.com/acme/${name}`,
      private: false,
      selectedAt: T0 - 1000,
    };
  }

  function syncedRepo(repositoryId = '101', name = 'alpha'): GitHubRepo {
    return {
      repositoryId,
      installationId: 'inst-1',
      ownerLogin: 'acme',
      name,
      fullName: `acme/${name}`,
      htmlUrl: `https://github.com/acme/${name}`,
      description: null,
      private: false,
      fork: false,
      archived: false,
      visibility: 'public',
      defaultBranch: 'main',
      sourceCreatedAt: null,
      sourceUpdatedAt: null,
      sourcePushedAt: null,
      firstSeenAt: T0,
      lastSyncedAt: T0,
      lastConfirmedAt: T0,
      freshness: 'FRESH',
      lastSyncResult: null,
      lastSyncError: null,
      openPullRequestCount: null,
      openIssueCount: null,
      lastActivityAt: null,
    };
  }

  function matchInfo(
    repositoryId = '101',
    name = 'alpha',
  ): GitHubRepoMatchInfo {
    return {
      repositoryId,
      ownerLogin: 'acme',
      name,
      fullName: `acme/${name}`,
      htmlUrl: `https://github.com/acme/${name}`,
      private: false,
      archived: false,
      lastConfirmedAt: T0,
    };
  }

  function repoMatch(
    state: ProjectRepoGithubMatch['state'] = 'UNLINKED',
    overrides: Partial<ProjectRepoGithubMatch> = {},
  ): ProjectRepoGithubMatch {
    return {
      projectRepoId: 'repo-alpha',
      state,
      linkedRepo: state === 'CONFIRMED' ? matchInfo() : null,
      candidates: state === 'CANDIDATES' ? [matchInfo()] : [],
      ...overrides,
    };
  }

  function catalog(
    available: GitHubAvailableRepository[] = [availableRepo()],
    problems: GitHubRepositoryCatalog['problems'] = [],
  ): GitHubRepositoryCatalog {
    return { available, problems, fetchedAt: T0 };
  }

  function githubProjectRepo(
    name = 'alpha',
    overrides: Partial<ProjectRepo> = {},
  ): ProjectRepo {
    return makeRepo(name, {
      provider: 'github',
      externalRepoId: '101',
      repoUrl: `https://github.com/acme/${name}.git`,
      normalizedRepoUrl: `github.com/acme/${name}`,
      ...overrides,
    });
  }

  function githubProject(repos: ProjectRepo[]): Project {
    return makeProject('demo', { repos });
  }

  function githubCandidate(): ProjectRepoCandidate {
    return makeRepoCandidate('alpha', {
      normalizedLocator: 'github.com/acme/alpha',
      locatorKind: 'network',
      evidence: [
        {
          projectPathId: 'path-demo',
          rootPath: 'C:\\work\\demo',
          remoteName: 'origin',
          observedUrl: 'https://github.com/acme/alpha.git',
          redacted: false,
          observedAt: T0,
          pathAvailable: true,
        },
      ],
    });
  }

  function syncOutcome(repos: GitHubRepo[], failed = 0): GitHubRepoSyncOutcome {
    return {
      source: { latestSync: null } as unknown as GitHubRepoSyncOutcome['source'],
      repos,
      refreshed: repos.length,
      failed,
    };
  }

  /**
   * Default is a settled non-auto state: already readable and already read, with no
   * candidate. Tests that exercise automatic continuation override the relevant calls.
   */
  function guideApi(project: Project, overrides: Partial<DesktopApi> = {}): DesktopApi {
    return makeApi({
      listProjects: vi.fn().mockResolvedValue([project]),
      getGitHubConnection: vi.fn().mockResolvedValue(githubConnection('CONNECTED')),
      listGithubSyncRepositories: vi.fn().mockResolvedValue([selectedRepo()]),
      listGithubAvailableRepositories: vi.fn().mockResolvedValue(catalog()),
      listGithubRepos: vi.fn().mockResolvedValue([syncedRepo()]),
      listProjectRepoGithubMatches: vi.fn().mockResolvedValue([repoMatch()]),
      addGithubSyncRepositories: vi.fn().mockResolvedValue({ selected: [], problems: [] }),
      syncGithubRepos: vi.fn(),
      linkProjectRepoGithubRepo: vi.fn(),
      ...overrides,
    });
  }

  /** Stateful backend for the authorized chain: add -> read -> single-candidate link. */
  function autoReadApi(
    project: Project,
    candidates: GitHubRepoMatchInfo[] = [],
  ): {
    api: DesktopApi;
    add: ReturnType<typeof vi.fn>;
    sync: ReturnType<typeof vi.fn>;
    link: ReturnType<typeof vi.fn>;
  } {
    let selected: GitHubSyncRepository[] = [];
    let synced: GitHubRepo[] = [];
    let match = repoMatch('UNLINKED');
    const add = vi.fn(async (repositoryIds: string[]) => {
      selected = repositoryIds.map((repositoryId) => selectedRepo(repositoryId, 'alpha'));
      return { selected, problems: [] };
    });
    const sync = vi.fn(async () => {
      synced = [syncedRepo()];
      match = candidates.length > 0
        ? repoMatch('CANDIDATES', { candidates })
        : repoMatch('UNLINKED');
      return syncOutcome(synced);
    });
    const link = vi.fn(
      async (_projectId: string, _repoId: string, githubRepositoryId: string) => {
        const chosen = candidates.find((item) => item.repositoryId === githubRepositoryId) ?? matchInfo();
        match = repoMatch('CONFIRMED', { linkedRepo: chosen });
        return { project, matches: [match] };
      },
    );
    return {
      api: guideApi(project, {
        listGithubSyncRepositories: vi.fn(async () => [...selected]),
        listGithubRepos: vi.fn(async () => [...synced]),
        listProjectRepoGithubMatches: vi.fn(async () => [match]),
        addGithubSyncRepositories: add,
        syncGithubRepos: sync,
        linkProjectRepoGithubRepo: link,
      }),
      add,
      sync,
      link,
    };
  }

  function cardFor(name = 'demo'): HTMLElement {
    const link = screen.getByRole('link', { name });
    const card = link.closest('.project-tile');
    if (!(card instanceof HTMLElement)) throw new Error('找不到项目卡片');
    return card;
  }

  function expectNoImplementationWords(element: HTMLElement) {
    for (const word of BANNED_USER_WORDS) {
      expect(element.textContent, word).not.toContain(word);
    }
  }

  it('does not show the guide or call GitHub reads when there is no GitHub remote', async () => {
    const project = makeProject('demo');
    const api = guideApi(project, {
      listGithubSyncRepositories: vi.fn().mockResolvedValue([]),
      listGithubRepos: vi.fn().mockResolvedValue([]),
      listProjectRepoGithubMatches: vi.fn().mockResolvedValue([]),
      listGithubAvailableRepositories: vi.fn().mockResolvedValue(catalog([])),
    });
    renderAt('/projects', api);

    await screen.findByRole('link', { name: 'demo' });
    const card = cardFor();
    expect(card.querySelector('.project-github-guide')).toBeNull();
    expect(api.getGitHubConnection).not.toHaveBeenCalled();
    expect(api.listGithubAvailableRepositories).not.toHaveBeenCalled();
  });

  it('shows one login action before account permission without requesting the catalog', async () => {
    const project = githubProject([githubProjectRepo()]);
    const listCatalog = vi.fn().mockResolvedValue(catalog());
    const api = guideApi(project, {
      getGitHubConnection: vi.fn().mockResolvedValue(githubConnection('DISCONNECTED')),
      listGithubAvailableRepositories: listCatalog,
    });
    renderAt('/projects', api);

    await screen.findByRole('link', { name: 'demo' });
    const card = cardFor();
    expect(await within(card).findByText(/DevDesk 还没有得到你的允许/)).toBeTruthy();
    const login = await within(card).findByRole('link', {
      name: '登录 GitHub 并允许 DevDesk',
    });
    expect(login.getAttribute('href')).toBe('/settings');
    expect(listCatalog).not.toHaveBeenCalled();
    expect(within(card).queryByRole('button', { name: /重新检查|加入读取列表|获取仓库信息/ })).toBeNull();
    const guide = card.querySelector('.project-github-guide') as HTMLElement;
    expect(guide.textContent).toContain('acme/alpha');
    expect(guide.querySelectorAll('a,button')).toHaveLength(1);
    expectNoImplementationWords(guide);
  });

  it('keeps the GitHub link even when the account permission was lost', async () => {
    const project = githubProject([githubProjectRepo()]);
    const listCatalog = vi.fn().mockResolvedValue(catalog());
    const api = guideApi(project, {
      getGitHubConnection: vi.fn().mockResolvedValue(githubConnection('REAUTH_REQUIRED')),
      listGithubAvailableRepositories: listCatalog,
      listProjectRepoGithubMatches: vi.fn().mockResolvedValue([
        repoMatch('CONFIRMED', { linkedRepo: matchInfo() }),
      ]),
    });
    renderAt('/projects', api);

    await screen.findByRole('link', { name: 'demo' });
    const card = cardFor();
    const detail = await within(card).findByRole('link', { name: '查看 GitHub 仓库' });
    expect(detail.getAttribute('href')).toBe('/github/101');
    expect(within(card).queryByRole('link', { name: '登录 GitHub 并允许 DevDesk' })).toBeNull();
    expect(listCatalog).not.toHaveBeenCalled();
  });

  it('keeps the GitHub link when a later read-only GitHub check fails', async () => {
    const project = githubProject([githubProjectRepo()]);
    const getConnection = vi
      .fn()
      .mockResolvedValueOnce(githubConnection('CONNECTED'))
      .mockRejectedValueOnce(new Error('GitHub 暂时不可访问'));
    const api = guideApi(project, {
      getGitHubConnection: getConnection,
      listProjectRepoGithubMatches: vi.fn().mockResolvedValue([
        repoMatch('CONFIRMED', { linkedRepo: matchInfo() }),
      ]),
    });
    renderAt('/projects', api);

    await screen.findByRole('link', { name: 'demo' });
    const card = cardFor();
    expect(await within(card).findByRole('link', { name: '查看 GitHub 仓库' })).toBeTruthy();
    expect(getConnection).toHaveBeenCalledTimes(1);

    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(getConnection).toHaveBeenCalledTimes(2));
    expect(within(card).getByRole('link', { name: '查看 GitHub 仓库' })).toBeTruthy();
    expect(within(card).queryByText('DevDesk 现在读不到这个 GitHub 仓库')).toBeNull();
    expect(within(card).queryByRole('link', { name: '登录 GitHub 并允许 DevDesk' })).toBeNull();
  });

  it('offers only the GitHub access link when the App cannot read this repository', async () => {
    const problem = {
      code: 'github-installation-access-blocked',
      message: 'org-x 仍在等待组织批准。',
      installationId: 'inst-1',
    };
    const project = githubProject([githubProjectRepo()]);
    const api = guideApi(project, {
      listGithubAvailableRepositories: vi.fn().mockResolvedValue(catalog([], [problem])),
    });
    renderAt('/projects', api);

    await screen.findByRole('link', { name: 'demo' });
    const card = cardFor();
    expect(await within(card).findByText('DevDesk 现在读不到这个 GitHub 仓库')).toBeTruthy();
    const allow = within(card).getByRole('link', {
      name: '去 GitHub 允许读取这个 GitHub 仓库',
    });
    expect(allow.getAttribute('href')).toBe(GITHUB_APP_URL);
    expect(allow.getAttribute('target')).toBe('_blank');
    expect(within(card).queryByRole('button', { name: '重新检查' })).toBeNull();
    expect(within(card).queryByRole('link', { name: '登录 GitHub 并允许 DevDesk' })).toBeNull();
    const guide = card.querySelector('.project-github-guide') as HTMLElement;
    expect(guide.querySelectorAll('a,button')).toHaveLength(1);
    expectNoImplementationWords(guide);

    fireEvent.click(within(card).getByText('查看详细原因'));
    expect(within(card).getByText('org-x 仍在等待组织批准。')).toBeTruthy();
  });

  it('keeps transient check failures as the same short result with one recheck action', async () => {
    const failure = {
      code: 'github-rate-limited',
      message: 'GitHub 请求被限流，请稍后重试。',
    };
    const listCatalog = vi
      .fn()
      .mockRejectedValueOnce(failure)
      .mockResolvedValue(catalog());
    const project = githubProject([githubProjectRepo()]);
    const api = guideApi(project, { listGithubAvailableRepositories: listCatalog });
    renderAt('/projects', api);

    await screen.findByRole('link', { name: 'demo' });
    const card = cardFor();
    expect(await within(card).findByText('DevDesk 现在读不到这个 GitHub 仓库')).toBeTruthy();
    expect(within(card).queryByRole('link', { name: '去 GitHub 允许读取这个 GitHub 仓库' })).toBeNull();
    const summary = await within(card).findByText('查看错误');
    fireEvent.click(summary);
    expect(within(card).getByText('GitHub 请求被限流，请稍后重试。')).toBeTruthy();
    expect(within(card).getByText('github-rate-limited')).toBeTruthy();

    fireEvent.click(within(card).getByRole('button', { name: '重新检查' }));
    await waitFor(() => expect(listCatalog).toHaveBeenCalledTimes(2));
    expect(await within(card).findByText('没找到能和这个项目对上的 GitHub 仓库')).toBeTruthy();
    expect(api.addGithubSyncRepositories).not.toHaveBeenCalled();
    expect(api.syncGithubRepos).not.toHaveBeenCalled();
    expect(api.linkProjectRepoGithubRepo).not.toHaveBeenCalled();
  });

  it('automatically adds the repository, reads its metadata and links a unique candidate', async () => {
    const candidate = matchInfo();
    const project = githubProject([githubProjectRepo()]);
    const { api, add, sync, link } = autoReadApi(project, [candidate]);
    renderAt('/projects', api);

    await screen.findByRole('link', { name: 'demo' });
    const card = cardFor();
    const detail = await within(card).findByRole('link', { name: '查看 GitHub 仓库' });
    expect(detail.getAttribute('href')).toBe('/github/101');
    expect(add).toHaveBeenCalledWith(['101']);
    expect(add).toHaveBeenCalledTimes(1);
    expect(sync).toHaveBeenCalledTimes(1);
    expect(link).toHaveBeenCalledTimes(1);
    expect(link).toHaveBeenCalledWith('project-demo', 'repo-alpha', '101');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(within(card).queryByText('正在读取…')).toBeNull();

    // Already linked: no confirmation dialog, no extra read, and no PR/Issue sync.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(add).toHaveBeenCalledTimes(1);
    expect(sync).toHaveBeenCalledTimes(1);
    expect(link).toHaveBeenCalledTimes(1);
    expect(api.syncGithubPullRequests).not.toHaveBeenCalled();
    expect(api.syncGithubIssues).not.toHaveBeenCalled();
    expectNoImplementationWords(card);
  });

  it('shows only "正在读取…" while an authorized read is in flight', async () => {
    const addPending = deferred<Awaited<ReturnType<DesktopApi['addGithubSyncRepositories']>>>();
    const project = githubProject([githubProjectRepo()]);
    let selected: GitHubSyncRepository[] = [];
    let synced: GitHubRepo[] = [];
    let match = repoMatch('UNLINKED');
    const add = vi.fn().mockImplementation(async (repositoryIds: string[]) => {
      await addPending.promise;
      selected = repositoryIds.map((repositoryId) => selectedRepo(repositoryId, 'alpha'));
      return { selected, problems: [] };
    });
    const api = guideApi(project, {
      listGithubSyncRepositories: vi.fn(async () => [...selected]),
      listGithubRepos: vi.fn(async () => [...synced]),
      listProjectRepoGithubMatches: vi.fn(async () => [match]),
      addGithubSyncRepositories: add,
      syncGithubRepos: vi.fn(async () => {
        synced = [syncedRepo()];
        match = repoMatch('CANDIDATES', { candidates: [matchInfo()] });
        return syncOutcome(synced);
      }),
      linkProjectRepoGithubRepo: vi.fn(async () => {
        match = repoMatch('CONFIRMED', { linkedRepo: matchInfo() });
        return { project, matches: [match] };
      }),
    });
    renderAt('/projects', api);

    await screen.findByRole('link', { name: 'demo' });
    const card = cardFor();
    await within(card).findByText('正在读取…');
    expect(add).toHaveBeenCalledWith(['101']);
    expect(within(card).queryByRole('button', { name: /加入读取列表|获取仓库信息|同步仓库信息/ })).toBeNull();
    expect(api.syncGithubRepos).not.toHaveBeenCalled();
    expect(api.linkProjectRepoGithubRepo).not.toHaveBeenCalled();

    await act(async () => {
      addPending.resolve({ selected: [selectedRepo()], problems: [] });
    });
    // Let the authorized chain finish so the test leaves no unresolved async state.
    await within(card).findByRole('link', { name: '查看 GitHub 仓库' });
  });

  it('stops after a read failure with one retry action and continues after the retry', async () => {
    let synced: GitHubRepo[] = [];
    let match = repoMatch('UNLINKED');
    const sync = vi
      .fn()
      .mockRejectedValueOnce({ code: 'github-repo-rate-limited', message: 'GitHub 请求被限流。' })
      .mockImplementation(async () => {
        synced = [syncedRepo()];
        return syncOutcome(synced);
      });
    const project = githubProject([githubProjectRepo()]);
    const api = guideApi(project, {
      listGithubSyncRepositories: vi.fn().mockResolvedValue([selectedRepo()]),
      listGithubRepos: vi.fn(async () => [...synced]),
      listProjectRepoGithubMatches: vi.fn(async () => [match]),
      syncGithubRepos: sync,
    });
    renderAt('/projects', api);

    await screen.findByRole('link', { name: 'demo' });
    const card = cardFor();
    expect(await within(card).findByText('读取失败')).toBeTruthy();
    const retry = within(card).getByRole('button', { name: '重试' });
    expect(within(card).queryByText('正在读取…')).toBeNull();
    fireEvent.click(within(card).getByText('查看错误'));
    expect(within(card).getByText('GitHub 请求被限流。')).toBeTruthy();
    expect(within(card).getByText('github-repo-rate-limited')).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sync).toHaveBeenCalledTimes(1);

    fireEvent.click(retry);
    expect(await within(card).findByText('没找到能和这个项目对上的 GitHub 仓库')).toBeTruthy();
    expect(sync).toHaveBeenCalledTimes(2);
    expect(api.linkProjectRepoGithubRepo).not.toHaveBeenCalled();
  });

  it('makes the user choose among multiple candidates without preselecting or auto-linking', async () => {
    const candidateA = matchInfo('101', 'alpha');
    const candidateB = matchInfo('202', 'alpha-fork');
    const project = githubProject([githubProjectRepo()]);
    const { api, link } = autoReadApi(project, [candidateA, candidateB]);
    renderAt('/projects', api);

    await screen.findByRole('link', { name: 'demo' });
    const card = cardFor();
    const choose = await within(card).findByRole('button', { name: '选择 GitHub 仓库' });
    expect(link).not.toHaveBeenCalled();
    fireEvent.click(choose);

    const dialog = await screen.findByRole('dialog', { name: '选择 GitHub 仓库' });
    const radios = within(dialog).getAllByRole('radio');
    expect(radios).toHaveLength(2);
    expect(radios.every((radio) => !(radio as HTMLInputElement).checked)).toBe(true);
    expect(within(dialog).getByText(/GitHub 仓库 ID 202/)).toBeTruthy();
    const confirm = within(dialog).getByRole('button', { name: '确认关联' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    expect(link).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('radio', { name: /acme\/alpha-fork/ }));
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);
    await waitFor(() => expect(link).toHaveBeenCalledOnce());
    expect(link).toHaveBeenCalledWith('project-demo', 'repo-alpha', '202');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await within(card).findByRole('link', { name: '查看 GitHub 仓库' })).toBeTruthy();
    expectNoImplementationWords(dialog);
  });

  it('shows the agreed no-candidate message with a single explicit recheck action', async () => {
    const matches = vi.fn().mockResolvedValue([repoMatch()]);
    const project = githubProject([githubProjectRepo()]);
    const api = guideApi(project, { listProjectRepoGithubMatches: matches });
    renderAt('/projects', api);

    await screen.findByRole('link', { name: 'demo' });
    const card = cardFor();
    expect(await within(card).findByText('没找到能和这个项目对上的 GitHub 仓库')).toBeTruthy();
    const guide = card.querySelector('.project-github-guide') as HTMLElement;
    expect(guide.querySelectorAll('a,button')).toHaveLength(1);
    expectNoImplementationWords(guide);

    fireEvent.click(within(card).getByRole('button', { name: '重新检查' }));
    await waitFor(() => expect(matches).toHaveBeenCalledTimes(2));
    expect(api.addGithubSyncRepositories).not.toHaveBeenCalled();
    expect(api.syncGithubRepos).not.toHaveBeenCalled();
    expect(api.linkProjectRepoGithubRepo).not.toHaveBeenCalled();
  });

  it('rechecks automatically after the window regains focus without a manual recheck click', async () => {
    const project = githubProject([githubProjectRepo()]);
    const listCatalog = vi
      .fn()
      .mockResolvedValueOnce(catalog([]))
      .mockResolvedValue(catalog());
    const api = guideApi(project, {
      listGithubAvailableRepositories: listCatalog,
    });
    renderAt('/projects', api);

    await screen.findByRole('link', { name: 'demo' });
    const card = cardFor();
    expect(await within(card).findByText('DevDesk 现在读不到这个 GitHub 仓库')).toBeTruthy();
    expect(within(card).getByRole('link', { name: '去 GitHub 允许读取这个 GitHub 仓库' })).toBeTruthy();
    expect(listCatalog).toHaveBeenCalledTimes(1);

    act(() => {
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await waitFor(() => expect(listCatalog).toHaveBeenCalledTimes(2));
    expect(await within(card).findByText('没找到能和这个项目对上的 GitHub 仓库')).toBeTruthy();
    expect(within(card).queryByRole('button', { name: '重新检查' })).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(listCatalog).toHaveBeenCalledTimes(2);
  });

  it('summarizes multiple GitHub repositories and expands to each one', async () => {
    const project = githubProject([
      githubProjectRepo('alpha'),
      githubProjectRepo('beta', { id: 'repo-beta', externalRepoId: '202' }),
    ]);
    const api = guideApi(project, {
      listGithubSyncRepositories: vi.fn().mockResolvedValue([
        selectedRepo('101', 'alpha'),
        selectedRepo('202', 'beta'),
      ]),
      listGithubAvailableRepositories: vi.fn().mockResolvedValue(
        catalog([availableRepo('101', 'alpha'), availableRepo('202', 'beta')]),
      ),
      listGithubRepos: vi.fn().mockResolvedValue([
        syncedRepo('101', 'alpha'),
        syncedRepo('202', 'beta'),
      ]),
      listProjectRepoGithubMatches: vi.fn().mockResolvedValue([
        repoMatch('UNLINKED'),
        repoMatch('UNLINKED', { projectRepoId: 'repo-beta' }),
      ]),
    });
    renderAt('/projects', api);

    await screen.findByRole('link', { name: 'demo' });
    const card = cardFor();
    const summary = await within(card).findByText('2 个仓库');
    const details = summary.closest('details') as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(within(details).getByText('2 个待处理')).toBeTruthy();
    fireEvent.click(summary);
    expect(details.open).toBe(true);
    expect(within(details).getByRole('group', { name: 'GitHub：acme/alpha' })).toBeTruthy();
    expect(within(details).getByRole('group', { name: 'GitHub：acme/beta' })).toBeTruthy();
    expect(within(details).getAllByText('没找到能和这个项目对上的 GitHub 仓库')).toHaveLength(2);
    expectNoImplementationWords(details);
  });

  it('asks to log in with the agreed action after a connection-check failure and retries on demand', async () => {
    const getConnection = vi
      .fn()
      .mockRejectedValueOnce({ code: 'database-locked', message: '数据库暂时被占用。' })
      .mockResolvedValue(githubConnection('DISCONNECTED'));
    const project = githubProject([githubProjectRepo()]);
    const api = guideApi(project, { getGitHubConnection: getConnection });
    renderAt('/projects', api);

    await screen.findByRole('link', { name: 'demo' });
    const card = cardFor();
    expect(await within(card).findByText('DevDesk 现在读不到这个 GitHub 仓库')).toBeTruthy();
    expect(within(card).queryByRole('link', { name: '登录 GitHub 并允许 DevDesk' })).toBeNull();
    fireEvent.click(within(card).getByText('查看错误'));
    expect(within(card).getByText('数据库暂时被占用。')).toBeTruthy();
    expect(within(card).getByText('database-locked')).toBeTruthy();
    fireEvent.click(within(card).getByRole('button', { name: '重新检查' }));
    expect(await within(card).findByRole('link', { name: '登录 GitHub 并允许 DevDesk' })).toBeTruthy();
    expect(getConnection).toHaveBeenCalledTimes(2);
    expect(api.listGithubAvailableRepositories).not.toHaveBeenCalled();
  });

  it('opens the existing remote evidence dialog for an unconfirmed github.com remote and confirms it', async () => {
    const candidate = githubCandidate();
    const project = makeProject('demo', { repoCandidates: [candidate] });
    const confirmedRepo = githubProjectRepo();
    const confirmedProject = makeProject('demo', {
      repos: [confirmedRepo],
      repoCandidates: [{ ...candidate, confirmed: true }],
    });
    const confirmProjectRepo = vi.fn().mockResolvedValue({
      project: confirmedProject,
      repo: confirmedRepo,
      created: true,
    });
    const api = guideApi(project, { confirmProjectRepo });
    renderAt('/projects', api);

    await screen.findByRole('link', { name: 'demo' });
    const card = cardFor();
    expect(await within(card).findByText('发现了一个 GitHub 地址，还没确认')).toBeTruthy();
    const start = within(card).getByRole('button', { name: '确认关联' });
    expect(api.getGitHubConnection).not.toHaveBeenCalled();
    expect(api.listGithubAvailableRepositories).not.toHaveBeenCalled();
    expect(card.querySelectorAll('.project-github-guide a, .project-github-guide button')).toHaveLength(1);

    fireEvent.click(start);
    const dialog = await screen.findByRole('dialog', { name: '确认关联这个 GitHub 地址？' });
    expect(dialog.textContent).toContain('https://github.com/acme/alpha.git');
    expect(dialog.textContent).toContain('C:\\work\\demo');
    expect(dialog.textContent).not.toContain('ProjectRepo');
    expect(confirmProjectRepo).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: '确认关联' }));

    await waitFor(() =>
      expect(confirmProjectRepo).toHaveBeenCalledWith(
        'project-demo',
        'network',
        'github.com/acme/alpha',
      ),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await screen.findByText('没找到能和这个项目对上的 GitHub 仓库')).toBeTruthy();
    expect(api.getGitHubConnection).toHaveBeenCalledTimes(1);
    expect(api.listGithubAvailableRepositories).toHaveBeenCalled();
    expectNoImplementationWords(cardFor());
  });
});

describe('Project detail GitHub section anchor', () => {
  it('scrolls to the GitHub section instead of replacing the current route hash', async () => {
    const project = makeProject('demo');
    const api = makeApi({ getProject: vi.fn().mockResolvedValue(project) });
    renderAt('/projects/project-demo', api);
    expect(await screen.findByRole('heading', { level: 1, name: 'demo' })).toBeTruthy();

    const statusLink = screen.getByRole('link', { name: 'GitHub 尚未关联' });
    expect(statusLink.getAttribute('href')).toBe('#project-github-section');
    const section = document.getElementById('project-github-section');
    expect(section).not.toBeNull();
    const scrollIntoView = vi.fn();
    Object.defineProperty(section, 'scrollIntoView', {
      configurable: true,
      value: scrollIntoView,
    });

    // `fireEvent.click` returns false when the anchor's default hash navigation
    // was prevented; without the handler HashRouter would treat the hash as a
    // new route and send the page to the catch-all Overview redirect.
    expect(fireEvent.click(statusLink)).toBe(false);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start' });
    expect(screen.getByRole('heading', { level: 1, name: 'demo' })).toBeTruthy();
  });
});
