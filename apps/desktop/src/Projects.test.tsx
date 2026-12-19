import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import { ApplicationRoutes } from './App';
import type {
  DesktopApi,
  GitSnapshot,
  Project,
  ProjectCandidate,
  ProjectPath,
  ScanResult,
} from './api';

const T0 = 1_797_610_000_000;
const COMMIT_HASH = 'a'.repeat(40);
const DETACHED_HASH = 'b'.repeat(40);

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
    createdAt: T0 - 10_000,
    updatedAt: T0,
    paths: [makePath(name)],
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
    truncated: false,
    ...overrides,
  };
}

function makeApi(overrides: Partial<DesktopApi> = {}): DesktopApi {
  return {
    getStartupStatus: vi.fn().mockResolvedValue({ state: 'ready' }),
    retryStartup: vi.fn(),
    getHealth: vi.fn(),
    listPersistenceChecks: vi.fn().mockResolvedValue([]),
    createPersistenceCheck: vi.fn(),
    listProjects: vi.fn().mockResolvedValue([]),
    pickProjectDirectory: vi.fn().mockResolvedValue(null),
    scanProjectDirectory: vi.fn(),
    confirmProjectCandidate: vi.fn(),
    getProject: vi.fn(),
    refreshProject: vi.fn(),
    ...overrides,
  };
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

  it('shows scan warnings, already-confirmed paths and a truncated-scan notice honestly', async () => {
    const scan = emptyScan({
      alreadyConfirmed: [{ projectId: 'project-demo', projectName: 'demo', rootPath: 'C:\\work\\demo' }],
      warnings: [
        {
          directory: 'broken',
          code: 'not-a-worktree',
          message: '该目录不是可读取的 Git 工作副本。',
        },
      ],
      truncated: true,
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
    expect(screen.getByText('not-a-worktree')).toBeTruthy();
    expect(screen.getByText(/结果可能不完整/)).toBeTruthy();
    // Scanning does not make the already-confirmed Project appear until listProjects says so.
    expect(screen.queryByRole('link', { name: 'demo' })).toBeNull();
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
    expect(within(confirmedSection).getByText('已确认')).toBeTruthy();
    expect(within(confirmedSection).getByText('C:\\work\\alpha')).toBeTruthy();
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

  it('keeps the hint outside the controls so actions align with the input and explains both ways to choose', async () => {
    const api = makeApi();
    renderAt('/projects', api);
    await screen.findByText('还没有已确认的 Project');
    const input = screen.getByLabelText('扫描目录');
    const form = input.closest('form');
    const field = input.closest('.ui-field');
    const hint = screen.getByText(/输入本机目录的完整路径/);

    expect(form).not.toBeNull();
    expect(hint.id).toBe('project-scan-hint');
    expect(form?.getAttribute('aria-describedby')).toBe('project-scan-hint');
    expect(form?.contains(hint)).toBe(false);
    expect(field?.contains(hint)).toBe(false);
    expect(hint.textContent).toContain('选择目录');
    expect(form?.contains(screen.getByRole('button', { name: '选择目录' }))).toBe(true);
    expect(form?.contains(screen.getByRole('button', { name: '扫描工作副本' }))).toBe(true);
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
    expect(screen.getByText('main')).toBeTruthy();
    expect(screen.getByText(/已暂存 1/)).toBeTruthy();
    expect(screen.getByText(/已修改 2/)).toBeTruthy();
    expect(screen.getByText(/未跟踪 3/)).toBeTruthy();
    expect(screen.getByText(/冲突 1/)).toBeTruthy();
    expect(screen.getByText('有未提交变更')).toBeTruthy();
    expect(screen.getByText('aaaaaaa')).toBeTruthy();
    expect(screen.getByText('initial commit')).toBeTruthy();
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
    expect(screen.getByText('https://example.com/team/demo.git')).toBeTruthy();
    expect(screen.getByText('origin')).toBeTruthy();
    expect(screen.getByText(/不会据此创建 ProjectRepo 关联，也不会连接或同步 GitHub/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Projects' }).getAttribute('aria-current')).toBe('page');
    expect(api.listProjects).not.toHaveBeenCalled();
    expect(api.refreshProject).not.toHaveBeenCalled();
    expect(api.getHealth).not.toHaveBeenCalled();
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
    expect(screen.getByText('main')).toBeTruthy();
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

    expect(screen.getByText('main（尚无提交）')).toBeTruthy();
    expect(screen.getByText('尚无提交')).toBeTruthy();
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
    expect(screen.getByText('分离 HEAD')).toBeTruthy();
    expect(screen.getAllByText('bbbbbbb').length).toBeGreaterThan(0);
    expect(screen.getByText('detached work')).toBeTruthy();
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
      .mockReturnValueOnce(pending.promise)
      .mockRejectedValueOnce({ code: 'git-timeout', message: 'Git 读取超时，本次没有更新观察。' });
    const api = makeApi({
      getProject: vi.fn().mockResolvedValue(initial),
      refreshProject,
    });
    renderAt('/projects/project-demo', api);
    expect(await screen.findByRole('heading', { level: 1, name: 'demo' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '刷新观察' }));
    expect(refreshProject).toHaveBeenCalledWith('project-demo');
    const refreshing = screen.getByRole('button', { name: '正在刷新…' });
    expect((refreshing as HTMLButtonElement).disabled).toBe(true);

    await act(async () => {
      pending.resolve(updated);
    });
    expect(await screen.findByText('已刷新 Git 观察。')).toBeTruthy();
    expect(screen.getByText('feature/new')).toBeTruthy();
    expect(screen.getByText('new work')).toBeTruthy();
    expect(screen.getByTestId('observed-at').getAttribute('datetime')).toBe(
      new Date(T0 + 6_000).toISOString(),
    );
    expect(screen.getByRole('button', { name: '刷新观察' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '刷新观察' }));
    expect(await screen.findByText('Git 读取超时，本次没有更新观察。')).toBeTruthy();
    // The failed refresh does not erase the previously displayed good data.
    expect(screen.getByText('feature/new')).toBeTruthy();
    expect(screen.getByText('new work')).toBeTruthy();
    expect(screen.getByTestId('observed-at').getAttribute('datetime')).toBe(
      new Date(T0 + 6_000).toISOString(),
    );
    expect(screen.getByRole('button', { name: '刷新观察' })).toBeTruthy();
    expect(refreshProject).toHaveBeenCalledTimes(2);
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
