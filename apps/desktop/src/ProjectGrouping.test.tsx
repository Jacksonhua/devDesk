import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import { ApplicationRoutes } from './App';
import type {
  ActivityEvent,
  DesktopApi,
  Project,
  ProjectMergeOutcome,
  ProjectPath,
  ProjectRepo,
  ProjectSplitOutcome,
  Task,
} from './api';

const T0 = 1_797_610_000_000;
const COMMIT_HASH = 'a'.repeat(40);

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makePath(id: string, rootPath: string, overrides: Partial<ProjectPath> = {}): ProjectPath {
  return {
    id,
    rootPath,
    canonicalPathHash: `hash-${id}`,
    kind: 'git',
    isPrimary: false,
    lastScannedAt: T0,
    lastVerifiedAt: T0,
    availability: 'available',
    availabilityIssue: null,
    snapshot: null,
    ...overrides,
  };
}

function makeRepo(id: string, name: string, overrides: Partial<ProjectRepo> = {}): ProjectRepo {
  return {
    id,
    projectId: 'project-source',
    provider: 'local',
    externalRepoId: null,
    locatorKind: 'network',
    repoUrl: `https://github.com/acme/${name}.git`,
    normalizedRepoUrl: `github.com/acme/${name}`,
    createdAt: T0 - 5_000,
    updatedAt: T0 - 1_000,
    ...overrides,
  };
}

function makeProject(name: string, overrides: Partial<Project> = {}): Project {
  return {
    id: `project-${name}`,
    name,
    description: null,
    status: 'active',
    mergedIntoProjectId: null,
    createdAt: T0 - 10_000,
    updatedAt: T0,
    paths: [],
    repos: [],
    repoCandidates: [],
    ...overrides,
  };
}

function makeTask(id: string, title: string, overrides: Partial<Task> = {}): Task {
  return {
    id,
    title,
    description: null,
    status: 'TODO',
    priority: null,
    dueDate: null,
    projectId: 'project-source',
    createdAt: T0,
    updatedAt: T0,
    completedAt: null,
    deletedAt: null,
    ...overrides,
  };
}

function makeEvent(overrides: Partial<ActivityEvent> = {}): ActivityEvent {
  return {
    id: 'event-1',
    projectId: 'project-keeper',
    sourceType: 'GIT',
    sourceId: COMMIT_HASH,
    eventType: 'GIT_COMMIT_CREATED',
    title: 'commit',
    description: null,
    payloadJson: null,
    occurredAt: T0,
    collectedAt: T0 + 1_000,
    timeSource: null,
    isBackfilled: false,
    dedupeKey: null,
    ...overrides,
  };
}

function makeApi(overrides: Partial<DesktopApi> = {}): DesktopApi {
  const providedGetProject = overrides.getProject ?? vi.fn();
  const loadedProjects = new Map<string, Project>();
  // Detail pages auto-observe once on entry; default it to the Project just loaded.
  const getProject = vi.fn(async (projectId: string) => {
    const project = await providedGetProject(projectId);
    if (project) loadedProjects.set(projectId, project);
    return project;
  });
  const refreshProject = overrides.refreshProject ?? vi.fn(async (projectId: string) => {
    const project = loadedProjects.get(projectId);
    if (!project) throw new Error(`Project not loaded: ${projectId}`);
    return project;
  });
  return {
    listProjects: vi.fn().mockResolvedValue([]),
    listAgents: vi.fn().mockResolvedValue([]),
    openProjectPathInExplorer: vi.fn().mockResolvedValue(undefined),
    setProjectArchived: vi.fn(),
    mergeProjects: vi.fn(),
    splitProject: vi.fn(),
    listTasks: vi.fn().mockResolvedValue([]),
    listDeletedTasks: vi.fn().mockResolvedValue([]),
    listActivityEvents: vi.fn().mockResolvedValue([]),
    listProjectRepoGithubMatches: vi.fn().mockResolvedValue([]),
    ...overrides,
    getProject,
    refreshProject,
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

function RouteJumpButton({ to, label }: { to: string; label: string }) {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => { navigate(to); }}>
      {label}
    </button>
  );
}

function renderWithRouteJump(
  path: string,
  api: DesktopApi,
  jumpTo: string,
  label: string,
) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <ApplicationRoutes api={api} />
      <RouteJumpButton to={jumpTo} label={label} />
    </MemoryRouter>,
  );
  return api;
}

function fieldCheckbox(container: HTMLElement, text: string): HTMLInputElement {
  const label = within(container).getByText(text).closest('label') as HTMLElement | null;
  if (!label) throw new Error(`No checkbox label found for ${text}`);
  return within(label).getByRole('checkbox') as HTMLInputElement;
}

describe('Project merge', () => {
  it('requires an explicit keeper and previews every source association and Task with dedupe hints', async () => {
    const keeperPath = makePath('keeper-path', 'C:\\work\\keeper', {
      canonicalPathHash: 'hash-shared-path',
    });
    const sourcePath = makePath('source-path', 'C:\\work\\source-path', {
      canonicalPathHash: 'hash-shared-path',
    });
    const sourceOtherPath = makePath('source-other-path', 'C:\\work\\source-other');
    const keeperRepo = makeRepo('keeper-repo', 'shared');
    const sourceRepo = makeRepo('source-repo', 'shared', { provider: 'github', externalRepoId: '42' });
    const sourceOtherRepo = makeRepo('source-other-repo', 'source-only');
    const source = makeProject('source', {
      id: 'project-source',
      paths: [sourcePath, sourceOtherPath],
      repos: [sourceRepo, sourceOtherRepo],
    });
    const keeper = makeProject('keeper', {
      id: 'project-keeper',
      paths: [keeperPath],
      repos: [keeperRepo],
    });
    const archived = makeProject('archived', {
      id: 'project-archived',
      status: 'archived',
    });
    const alias = makeProject('already-alias', {
      id: 'project-alias',
      status: 'archived',
      mergedIntoProjectId: keeper.id,
    });
    const todo = makeTask('task-todo', 'TODO task');
    const done = makeTask('task-done', 'DONE task', { status: 'DONE', completedAt: T0 });
    const cancelled = makeTask('task-cancelled', 'CANCELLED task', { status: 'CANCELLED' });
    const deleted = makeTask('task-deleted', 'Deleted CANCELLED task', {
      status: 'CANCELLED',
      deletedAt: T0,
    });
    const keeperTask = makeTask('task-keeper', 'Keeper unrelated task', {
      projectId: keeper.id,
    });
    const deletedOther = makeTask('task-deleted-other', 'Unrelated deleted task', {
      projectId: keeper.id,
      deletedAt: T0,
    });
    const api = makeApi({
      getProject: vi.fn().mockResolvedValue(source),
      listProjects: vi.fn().mockResolvedValue([source, keeper, archived, alias]),
      listTasks: vi.fn().mockResolvedValue([todo, done, cancelled, keeperTask]),
      listDeletedTasks: vi.fn().mockResolvedValue([deleted, deletedOther]),
    });
    renderAt('/projects/project-source', api);
    await screen.findByRole('heading', { level: 1, name: 'source' });

    fireEvent.click(screen.getByRole('button', { name: '合并 Project…' }));
    const dialog = await screen.findByRole('dialog', { name: '合并 Project「source」' });
    const select = (await within(dialog).findByLabelText('保留者 Project')) as HTMLSelectElement;
    const confirm = within(dialog).getByRole('button', { name: '确认合并' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    expect(within(select).getByRole('option', { name: 'keeper' })).toBeTruthy();
    expect(within(select).queryByRole('option', { name: 'source' })).toBeNull();
    expect(within(select).queryByRole('option', { name: 'archived' })).toBeNull();
    expect(within(select).queryByRole('option', { name: 'already-alias' })).toBeNull();

    fireEvent.change(select, { target: { value: keeper.id } });

    expect(
      within(dialog).getByText(/被合并的 Project「source」将成为归档别名，保留者为「keeper」/),
    ).toBeTruthy();
    expect(within(dialog).getByText('C:\\work\\source-path')).toBeTruthy();
    expect(within(dialog).getByText('C:\\work\\source-other')).toBeTruthy();
    expect(within(dialog).getByText('https://github.com/acme/shared.git')).toBeTruthy();
    expect(within(dialog).getByText('https://github.com/acme/source-only.git')).toBeTruthy();
    expect(within(dialog).getByText('TODO task')).toBeTruthy();
    expect(within(dialog).getByText('DONE task')).toBeTruthy();
    expect(within(dialog).getByText('CANCELLED task')).toBeTruthy();
    expect(within(dialog).getByText('Deleted CANCELLED task')).toBeTruthy();
    expect(within(dialog).getByText('DONE · 已完成')).toBeTruthy();
    expect(within(dialog).getAllByText('CANCELLED · 已取消')).toHaveLength(2);
    expect(within(dialog).getByText('已删除')).toBeTruthy();
    expect(within(dialog).queryByText('Keeper unrelated task')).toBeNull();
    expect(within(dialog).queryByText('Unrelated deleted task')).toBeNull();
    expect(within(dialog).getAllByText('重复，合并时去重（不新增）')).toHaveLength(2);
    expect(within(dialog).getByText(/Activity 历史保留原始 Project 归因/)).toBeTruthy();
    expect(confirm.disabled).toBe(false);
    expect(api.mergeProjects).not.toHaveBeenCalled();
  });

  it('calls mergeProjects once with the chosen keeper, then becomes an alias and reloads history', async () => {
    const source = makeProject('source', {
      id: 'project-source',
      paths: [makePath('source-path', 'C:\\work\\source')],
    });
    const keeper = makeProject('keeper', { id: 'project-keeper' });
    const mergedSource = makeProject('source', {
      id: 'project-source',
      status: 'archived',
      mergedIntoProjectId: keeper.id,
    });
    const mergedKeeper = makeProject('keeper', { id: 'project-keeper' });
    let merged = false;
    const listProjects = vi.fn(async () =>
      merged ? [mergedSource, mergedKeeper] : [source, keeper],
    );
    const pending = deferred<ProjectMergeOutcome>();
    const mergeProjects = vi.fn().mockReturnValue(pending.promise);
    const listActivityEvents = vi.fn().mockResolvedValue([]);
    const api = makeApi({
      getProject: vi.fn().mockResolvedValue(source),
      listProjects,
      mergeProjects,
      listActivityEvents,
    });
    const outcome: ProjectMergeOutcome = {
      source: mergedSource,
      keeper: mergedKeeper,
      movedPaths: 1,
      deduplicatedPaths: 2,
      movedRepos: 0,
      deduplicatedRepos: 3,
      movedTasks: 4,
    };
    renderAt('/projects/project-source', api);
    await screen.findByRole('heading', { level: 1, name: 'source' });
    await waitFor(() => expect(listActivityEvents).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: '合并 Project…' }));
    const dialog = await screen.findByRole('dialog', { name: '合并 Project「source」' });
    const select = await within(dialog).findByLabelText('保留者 Project');
    fireEvent.change(select, { target: { value: keeper.id } });
    fireEvent.click(within(dialog).getByRole('button', { name: '确认合并' }));

    expect(mergeProjects).toHaveBeenCalledTimes(1);
    expect(mergeProjects).toHaveBeenCalledWith(source.id, keeper.id);
    const busy = within(dialog).getByRole('button', { name: '正在合并…' }) as HTMLButtonElement;
    expect(busy.disabled).toBe(true);
    expect((within(dialog).getByRole('button', { name: '取消' }) as HTMLButtonElement).disabled).toBe(true);

    merged = true;
    await act(async () => {
      pending.resolve(outcome);
    });

    expect(await screen.findByText(/此 Project 已合并至「keeper」；它作为归档别名保留/)).toBeTruthy();
    expect(screen.getByText(/已合并到「keeper」；被合并 Project 保留为归档别名/)).toBeTruthy();
    expect(screen.getByText(/去重 2 个路径/)).toBeTruthy();
    expect(screen.getByText(/去重 3 个仓库关联/)).toBeTruthy();
    expect(screen.getByText(/迁移 4 个 Task/)).toBeTruthy();
    expect(screen.getByRole('link', { name: '前往保留者「keeper」' }).getAttribute('href')).toBe(
      '/projects/project-keeper',
    );
    expect(screen.queryByRole('button', { name: '恢复为活跃 Project' })).toBeNull();
    expect(screen.queryByRole('button', { name: '合并 Project…' })).toBeNull();
    expect(screen.queryByRole('button', { name: '拆分…' })).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(listActivityEvents).toHaveBeenCalledTimes(2));
    expect(mergeProjects).toHaveBeenCalledTimes(1);
  });

  it('blocks confirmation when Tasks cannot load and retries the modal data locally', async () => {
    const source = makeProject('source', { id: 'project-source' });
    const keeper = makeProject('keeper', { id: 'project-keeper' });
    const listTasks = vi
      .fn()
      .mockRejectedValueOnce({ code: 'database-error', message: 'Task 列表读取失败。' })
      .mockResolvedValueOnce([]);
    const api = makeApi({
      getProject: vi.fn().mockResolvedValue(source),
      listProjects: vi.fn().mockResolvedValue([source, keeper]),
      listTasks,
    });
    renderAt('/projects/project-source', api);
    await screen.findByRole('heading', { level: 1, name: 'source' });
    fireEvent.click(screen.getByRole('button', { name: '合并 Project…' }));
    const dialog = await screen.findByRole('dialog', { name: '合并 Project「source」' });

    expect(await within(dialog).findByRole('alert')).toBeTruthy();
    expect(within(dialog).getByText('无法读取 Task 列表：Task 列表读取失败。')).toBeTruthy();
    expect(
      (within(dialog).getByRole('button', { name: '确认合并' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: '重试读取' }));

    const select = await within(dialog).findByLabelText('保留者 Project');
    expect(within(dialog).queryByRole('alert')).toBeNull();
    expect(listTasks).toHaveBeenCalledTimes(2);
    fireEvent.change(select, { target: { value: keeper.id } });
    expect(
      (within(dialog).getByRole('button', { name: '确认合并' }) as HTMLButtonElement).disabled,
    ).toBe(false);
    expect(api.mergeProjects).not.toHaveBeenCalled();
  });

  it('keeps the merge modal and chosen keeper on failure, shows the real alert and never retries automatically', async () => {
    const source = makeProject('source', { id: 'project-source' });
    const keeper = makeProject('keeper', { id: 'project-keeper' });
    const mergeProjects = vi.fn().mockRejectedValue({
      code: 'project-merge-not-active',
      message: '只能合并活跃且未合并的 Project，未执行合并。',
    });
    const api = makeApi({
      getProject: vi.fn().mockResolvedValue(source),
      listProjects: vi.fn().mockResolvedValue([source, keeper]),
      mergeProjects,
    });
    renderAt('/projects/project-source', api);
    await screen.findByRole('heading', { level: 1, name: 'source' });

    fireEvent.click(screen.getByRole('button', { name: '合并 Project…' }));
    const dialog = await screen.findByRole('dialog', { name: '合并 Project「source」' });
    const select = (await within(dialog).findByLabelText('保留者 Project')) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: keeper.id } });
    fireEvent.click(within(dialog).getByRole('button', { name: '确认合并' }));

    expect(await within(dialog).findByRole('alert')).toBeTruthy();
    expect(within(dialog).getByText('只能合并活跃且未合并的 Project，未执行合并。')).toBeTruthy();
    expect(screen.getByRole('dialog', { name: '合并 Project「source」' })).toBeTruthy();
    expect(select.value).toBe(keeper.id);
    expect((within(dialog).getByRole('button', { name: '确认合并' }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByRole('heading', { level: 1, name: 'source' })).toBeTruthy();
    expect(screen.queryByText(/此 Project 已合并至/)).toBeNull();
    expect(mergeProjects).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(mergeProjects).toHaveBeenCalledTimes(1));
  });

  it('ignores a pending merge that resolves after another Project has loaded', async () => {
    const projectA = makeProject('A', { id: 'project-a' });
    const projectB = makeProject('B', {
      id: 'project-b',
      paths: [makePath('b-path', 'C:\\work\\b')],
    });
    const keeper = makeProject('keeper', { id: 'project-keeper' });
    const pending = deferred<ProjectMergeOutcome>();
    const mergeProjects = vi.fn().mockReturnValue(pending.promise);
    const api = makeApi({
      getProject: vi.fn(async (id: string) => (id === projectB.id ? projectB : projectA)),
      listProjects: vi.fn().mockResolvedValue([projectA, projectB, keeper]),
      mergeProjects,
    });
    renderWithRouteJump('/projects/project-a', api, '/projects/project-b', '去 B');
    await screen.findByRole('heading', { level: 1, name: 'A' });

    fireEvent.click(screen.getByRole('button', { name: '合并 Project…' }));
    const dialog = await screen.findByRole('dialog', { name: '合并 Project「A」' });
    const select = await within(dialog).findByLabelText('保留者 Project');
    fireEvent.change(select, { target: { value: keeper.id } });
    fireEvent.click(within(dialog).getByRole('button', { name: '确认合并' }));
    expect(mergeProjects).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '去 B' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'B' })).toBeTruthy();
    expect(screen.getByText('C:\\work\\b')).toBeTruthy();

    await act(async () => {
      pending.resolve({
        source: { ...projectA, status: 'archived', mergedIntoProjectId: keeper.id },
        keeper,
        movedPaths: 0,
        deduplicatedPaths: 0,
        movedRepos: 0,
        deduplicatedRepos: 0,
        movedTasks: 0,
      });
    });

    expect(screen.getByRole('heading', { level: 1, name: 'B' })).toBeTruthy();
    expect(screen.getByText('C:\\work\\b')).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 1, name: 'A' })).toBeNull();
    expect(screen.queryByText(/此 Project 已合并至/)).toBeNull();
    expect(screen.queryByText(/已合并到「keeper」/)).toBeNull();
    expect(mergeProjects).toHaveBeenCalledTimes(1);
  });
});

describe('Project split', () => {
  it('offers active targets and only current-tree aliases, sends only selected ids, then updates the source', async () => {
    const pathKeep = makePath('path-keep', 'C:\\work\\keep');
    const pathMove = makePath('path-move', 'C:\\work\\move');
    const repoMove = makeRepo('repo-move', 'moved', { provider: 'github', externalRepoId: '9' });
    const repoKeep = makeRepo('repo-keep', 'kept');
    const source = makeProject('source', {
      id: 'project-source',
      paths: [pathKeep, pathMove],
      repos: [repoMove, repoKeep],
    });
    const target = makeProject('target', { id: 'project-target' });
    const oldAlias = makeProject('old alias', {
      id: 'project-old',
      status: 'archived',
      mergedIntoProjectId: source.id,
    });
    const manuallyArchived = makeProject('manual archived', {
      id: 'project-manual',
      status: 'archived',
    });
    const otherActive = makeProject('other active', { id: 'project-other' });
    const otherTreeAlias = makeProject('target alias', {
      id: 'project-target-alias',
      status: 'archived',
      mergedIntoProjectId: target.id,
    });
    const taskKeep = makeTask('task-keep', 'Task keep');
    const taskDone = makeTask('task-done', 'Task done move', {
      status: 'DONE',
      completedAt: T0,
    });
    const taskDeleted = makeTask('task-deleted', 'Task deleted move', {
      status: 'CANCELLED',
      deletedAt: T0,
    });
    const targetTask = makeTask('task-target', 'Target task', { projectId: target.id });
    const pending = deferred<ProjectSplitOutcome>();
    const splitProject = vi.fn().mockReturnValue(pending.promise);
    const api = makeApi({
      getProject: vi.fn().mockResolvedValue(source),
      listProjects: vi
        .fn()
        .mockResolvedValue([source, target, oldAlias, manuallyArchived, otherActive, otherTreeAlias]),
      listTasks: vi.fn().mockResolvedValue([taskKeep, taskDone, targetTask]),
      listDeletedTasks: vi.fn().mockResolvedValue([taskDeleted]),
      splitProject,
    });
    renderAt('/projects/project-source', api);
    await screen.findByRole('heading', { level: 1, name: 'source' });

    fireEvent.click(screen.getByRole('button', { name: '拆分…' }));
    const dialog = await screen.findByRole('dialog', { name: '拆分 Project「source」' });
    const select = (await within(dialog).findByLabelText('目标 Project')) as HTMLSelectElement;
    expect(within(select).getByRole('option', { name: 'target' })).toBeTruthy();
    expect(within(select).getByRole('option', { name: 'other active' })).toBeTruthy();
    expect(
      within(select).getByRole('option', { name: 'old alias（别名 · 拆分后恢复为活跃）' }),
    ).toBeTruthy();
    expect(within(select).queryByRole('option', { name: /manual archived/ })).toBeNull();
    expect(within(select).queryByRole('option', { name: /target alias/ })).toBeNull();
    expect(within(select).queryByRole('option', { name: 'source' })).toBeNull();
    const confirm = within(dialog).getByRole('button', { name: '确认拆分' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);

    fireEvent.change(select, { target: { value: target.id } });
    expect(confirm.disabled).toBe(true);
    const movePathBox = fieldCheckbox(dialog, 'C:\\work\\move');
    const keepPathBox = fieldCheckbox(dialog, 'C:\\work\\keep');
    const moveRepoBox = fieldCheckbox(dialog, 'https://github.com/acme/moved.git');
    const keepRepoBox = fieldCheckbox(dialog, 'https://github.com/acme/kept.git');
    const doneBox = fieldCheckbox(dialog, 'Task done move');
    const deletedBox = fieldCheckbox(dialog, 'Task deleted move');
    const keepTaskBox = fieldCheckbox(dialog, 'Task keep');

    fireEvent.click(movePathBox);
    fireEvent.click(moveRepoBox);
    fireEvent.click(doneBox);
    fireEvent.click(deletedBox);
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);

    expect(splitProject).toHaveBeenCalledTimes(1);
    expect(splitProject).toHaveBeenCalledWith(source.id, target.id, {
      pathIds: ['path-move'],
      repoIds: ['repo-move'],
      taskIds: ['task-done', 'task-deleted'],
    });
    expect(keepPathBox.checked).toBe(false);
    expect(keepRepoBox.checked).toBe(false);
    expect(keepTaskBox.checked).toBe(false);
    expect(
      (within(dialog).getByRole('button', { name: '正在拆分…' }) as HTMLButtonElement).disabled,
    ).toBe(true);

    const updatedSource = makeProject('source', {
      id: source.id,
      paths: [pathKeep],
      repos: [repoKeep],
    });
    const updatedTarget = makeProject('target', {
      id: target.id,
      paths: [pathMove],
      repos: [repoMove],
    });
    await act(async () => {
      pending.resolve({
        source: updatedSource,
        target: updatedTarget,
        movedPaths: 1,
        movedRepos: 1,
        movedTasks: 2,
      });
    });

    expect(
      await screen.findByText('已移动 1 个路径、1 个仓库关联、2 个 Task 到「target」。'),
    ).toBeTruthy();
    expect(screen.queryByText(/别名已恢复为活跃 Project/)).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('C:\\work\\move')).toBeNull();
    expect(splitProject).toHaveBeenCalledTimes(1);
  });

  it('labels a current-tree alias target as restored and reports restoration after success', async () => {
    const sourcePath = makePath('path-move', 'C:\\work\\move');
    const source = makeProject('source', {
      id: 'project-source',
      paths: [sourcePath],
    });
    const oldAlias = makeProject('old alias', {
      id: 'project-old',
      status: 'archived',
      mergedIntoProjectId: source.id,
    });
    const splitProject = vi.fn().mockResolvedValue({
      source: { ...source, paths: [] },
      target: { ...oldAlias, status: 'active', mergedIntoProjectId: null, paths: [sourcePath] },
      movedPaths: 1,
      movedRepos: 0,
      movedTasks: 0,
    } satisfies ProjectSplitOutcome);
    const api = makeApi({
      getProject: vi.fn().mockResolvedValue(source),
      listProjects: vi.fn().mockResolvedValue([source, oldAlias]),
      splitProject,
    });
    renderAt('/projects/project-source', api);
    await screen.findByRole('heading', { level: 1, name: 'source' });

    fireEvent.click(screen.getByRole('button', { name: '拆分…' }));
    const dialog = await screen.findByRole('dialog', { name: '拆分 Project「source」' });
    const select = (await within(dialog).findByLabelText('目标 Project')) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: oldAlias.id } });
    expect(
      within(dialog).getByText(/目标「old alias」是当前合并树的归档别名/),
    ).toBeTruthy();
    fireEvent.click(fieldCheckbox(dialog, 'C:\\work\\move'));
    fireEvent.click(within(dialog).getByRole('button', { name: '确认拆分' }));

    expect(splitProject).toHaveBeenCalledTimes(1);
    expect(splitProject).toHaveBeenCalledWith(source.id, oldAlias.id, {
      pathIds: ['path-move'],
      repoIds: [],
      taskIds: [],
    });
    expect(
      await screen.findByText('已移动 1 个路径、0 个仓库关联、0 个 Task 到「old alias」；别名已恢复为活跃 Project。'),
    ).toBeTruthy();
    expect(splitProject).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['still points at the source', true],
    ['returns archived', false],
  ])(
    'does not claim alias restoration when the returned alias target %s',
    async (_label, stillPointsAtSource) => {
      const sourcePath = makePath('path-move', 'C:\\work\\move');
      const source = makeProject('source', {
        id: 'project-source',
        paths: [sourcePath],
      });
      const oldAlias = makeProject('old alias', {
        id: 'project-old',
        status: 'archived',
        mergedIntoProjectId: source.id,
      });
      const returnedTarget = stillPointsAtSource
        ? { ...oldAlias, status: 'active' as const, mergedIntoProjectId: source.id }
        : { ...oldAlias, status: 'archived' as const, mergedIntoProjectId: null };
      const splitProject = vi.fn().mockResolvedValue({
        source: { ...source, paths: [] },
        target: returnedTarget,
        movedPaths: 1,
        movedRepos: 0,
        movedTasks: 0,
      } satisfies ProjectSplitOutcome);
      const api = makeApi({
        getProject: vi.fn().mockResolvedValue(source),
        listProjects: vi.fn().mockResolvedValue([source, oldAlias]),
        splitProject,
      });
      renderAt('/projects/project-source', api);
      await screen.findByRole('heading', { level: 1, name: 'source' });

      fireEvent.click(screen.getByRole('button', { name: '拆分…' }));
      const dialog = await screen.findByRole('dialog', { name: '拆分 Project「source」' });
      const select = (await within(dialog).findByLabelText('目标 Project')) as HTMLSelectElement;
      fireEvent.change(select, { target: { value: oldAlias.id } });
      fireEvent.click(fieldCheckbox(dialog, 'C:\\work\\move'));
      fireEvent.click(within(dialog).getByRole('button', { name: '确认拆分' }));

      expect(
        await screen.findByText('已移动 1 个路径、0 个仓库关联、0 个 Task 到「old alias」。'),
      ).toBeTruthy();
      expect(screen.queryByText(/别名已恢复为活跃 Project/)).toBeNull();
      expect(splitProject).toHaveBeenCalledTimes(1);
    },
  );

  it('cancels without writing, resets on reopen and keeps selections on a backend conflict', async () => {
    const pathOne = makePath('path-one', 'C:\\work\\one');
    const pathTwo = makePath('path-two', 'C:\\work\\two');
    const source = makeProject('source', {
      id: 'project-source',
      paths: [pathOne, pathTwo],
    });
    const target = makeProject('target', { id: 'project-target' });
    const splitProject = vi.fn().mockRejectedValue({
      code: 'project-split-path-conflict',
      message: '目标 Project 已有相同路径关联，拆分未执行。',
    });
    const api = makeApi({
      getProject: vi.fn().mockResolvedValue(source),
      listProjects: vi.fn().mockResolvedValue([source, target]),
      splitProject,
    });
    renderAt('/projects/project-source', api);
    await screen.findByRole('heading', { level: 1, name: 'source' });

    fireEvent.click(screen.getByRole('button', { name: '拆分…' }));
    let dialog = await screen.findByRole('dialog', { name: '拆分 Project「source」' });
    let select = (await within(dialog).findByLabelText('目标 Project')) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: target.id } });
    fireEvent.click(fieldCheckbox(dialog, 'C:\\work\\two'));
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(splitProject).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '拆分…' }));
    dialog = await screen.findByRole('dialog', { name: '拆分 Project「source」' });
    select = (await within(dialog).findByLabelText('目标 Project')) as HTMLSelectElement;
    expect(select.value).toBe('');
    const twoBox = fieldCheckbox(dialog, 'C:\\work\\two');
    const oneBox = fieldCheckbox(dialog, 'C:\\work\\one');
    expect(twoBox.checked).toBe(false);
    expect(oneBox.checked).toBe(false);

    fireEvent.change(select, { target: { value: target.id } });
    fireEvent.click(twoBox);
    fireEvent.click(within(dialog).getByRole('button', { name: '确认拆分' }));
    expect(await within(dialog).findByRole('alert')).toBeTruthy();
    expect(within(dialog).getByText('目标 Project 已有相同路径关联，拆分未执行。')).toBeTruthy();
    expect(select.value).toBe(target.id);
    expect(twoBox.checked).toBe(true);
    expect(oneBox.checked).toBe(false);
    expect(
      (within(dialog).getByRole('button', { name: '确认拆分' }) as HTMLButtonElement).disabled,
    ).toBe(false);
    expect(splitProject).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('heading', { level: 1, name: 'source' })).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(splitProject).toHaveBeenCalledTimes(1);
  });

  it('ignores a pending split that resolves after another Project has loaded', async () => {
    const pathA = makePath('a-path', 'C:\\work\\a');
    const projectA = makeProject('A', { id: 'project-a', paths: [pathA] });
    const projectB = makeProject('B', {
      id: 'project-b',
      paths: [makePath('b-path', 'C:\\work\\b')],
    });
    const target = makeProject('target', { id: 'project-target' });
    const pending = deferred<ProjectSplitOutcome>();
    const splitProject = vi.fn().mockReturnValue(pending.promise);
    const api = makeApi({
      getProject: vi.fn(async (id: string) => (id === projectB.id ? projectB : projectA)),
      listProjects: vi.fn().mockResolvedValue([projectA, projectB, target]),
      splitProject,
    });
    renderWithRouteJump('/projects/project-a', api, '/projects/project-b', '去 B');
    await screen.findByRole('heading', { level: 1, name: 'A' });

    fireEvent.click(screen.getByRole('button', { name: '拆分…' }));
    const dialog = await screen.findByRole('dialog', { name: '拆分 Project「A」' });
    const select = (await within(dialog).findByLabelText('目标 Project')) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: target.id } });
    fireEvent.click(fieldCheckbox(dialog, 'C:\\work\\a'));
    fireEvent.click(within(dialog).getByRole('button', { name: '确认拆分' }));
    expect(splitProject).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '去 B' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'B' })).toBeTruthy();
    expect(screen.getByText('C:\\work\\b')).toBeTruthy();

    await act(async () => {
      pending.resolve({
        source: { ...projectA, paths: [] },
        target: { ...target, paths: [pathA] },
        movedPaths: 1,
        movedRepos: 0,
        movedTasks: 0,
      });
    });

    expect(screen.getByRole('heading', { level: 1, name: 'B' })).toBeTruthy();
    expect(screen.getByText('C:\\work\\b')).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 1, name: 'A' })).toBeNull();
    expect(screen.queryByText(/已移动 1 个路径/)).toBeNull();
    expect(splitProject).toHaveBeenCalledTimes(1);
  });
});

describe('Archived aliases and ordinary archived Projects', () => {
  it('shows resolved alias cards only in the archived/all lists while active filtering stays unchanged', async () => {
    const keeper = makeProject('keeper', { id: 'project-keeper' });
    const alias = makeProject('alias', {
      id: 'project-alias',
      status: 'archived',
      mergedIntoProjectId: keeper.id,
    });
    const chained = makeProject('chained alias', {
      id: 'project-chained',
      status: 'archived',
      mergedIntoProjectId: alias.id,
    });
    const manual = makeProject('manual archived', {
      id: 'project-manual',
      status: 'archived',
    });
    const api = makeApi({
      listProjects: vi.fn().mockResolvedValue([keeper, alias, chained, manual]),
    });
    renderAt('/projects', api);
    expect(await screen.findByRole('link', { name: 'keeper' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'alias' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'chained alias' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'manual archived' })).toBeNull();

    fireEvent.click(screen.getByRole('tab', { name: /已归档/ }));
    const aliasCard = screen.getByRole('link', { name: 'alias' }).closest('.project-tile') as HTMLElement;
    expect(within(aliasCard).getByText('归档别名')).toBeTruthy();
    expect(within(aliasCard).getByText('已合并至「keeper」')).toBeTruthy();
    expect(within(aliasCard).queryByText(/打开详情可恢复/)).toBeNull();

    const chainedCard = screen
      .getByRole('link', { name: 'chained alias' })
      .closest('.project-tile') as HTMLElement;
    expect(within(chainedCard).getByText('归档别名')).toBeTruthy();
    expect(within(chainedCard).getByText('已合并至「keeper」')).toBeTruthy();

    const manualCard = screen
      .getByRole('link', { name: 'manual archived' })
      .closest('.project-tile') as HTMLElement;
    expect(within(manualCard).getByText('已归档')).toBeTruthy();
    expect(within(manualCard).queryByText('归档别名')).toBeNull();
    expect(within(manualCard).queryByText(/已合并至/)).toBeNull();
    expect(within(manualCard).getByText(/打开详情可恢复/)).toBeTruthy();
  });

  it('keeps the ordinary archived restore flow and button unchanged', async () => {
    const manual = makeProject('manual', {
      id: 'project-manual',
      status: 'archived',
    });
    const restored = { ...manual, status: 'active' as const };
    const setProjectArchived = vi.fn().mockResolvedValue(restored);
    const api = makeApi({
      getProject: vi.fn().mockResolvedValue(manual),
      setProjectArchived,
    });
    renderAt('/projects/project-manual', api);
    await screen.findByRole('heading', { level: 1, name: 'manual' });
    fireEvent.click(screen.getByRole('button', { name: '恢复为活跃 Project' }));
    const dialog = await screen.findByRole('dialog', { name: '恢复为活跃 Project？' });
    fireEvent.click(within(dialog).getByRole('button', { name: '确认恢复' }));
    expect(await screen.findByText('已恢复 Project「manual」为活跃。')).toBeTruthy();
    expect(setProjectArchived).toHaveBeenCalledWith(manual.id, false);
    expect(screen.getByRole('button', { name: '归档 Project' })).toBeTruthy();
    expect(screen.queryByText(/已合并至/)).toBeNull();
  });

  it('keeps the root history, original attribution and keeper link on an alias detail', async () => {
    const keeper = makeProject('Keeper', { id: 'project-keeper' });
    const alias = makeProject('Alpha', {
      id: 'project-alpha',
      status: 'archived',
      mergedIntoProjectId: keeper.id,
    });
    const other = makeProject('Other', { id: 'project-other' });
    const ownEvent = makeEvent({ id: 'event-own', projectId: keeper.id, title: 'keeper commit' });
    const aliasEvent = makeEvent({
      id: 'event-alias',
      projectId: alias.id,
      sourceType: 'TASK',
      sourceId: 'task-1',
      eventType: 'TASK_STATUS_CHANGED',
      title: 'Alias task',
      payloadJson: JSON.stringify({ fromStatus: 'IN_PROGRESS', toStatus: 'DONE' }),
      occurredAt: null,
      collectedAt: T0 + 2_000,
    });
    const unrelated = makeEvent({
      id: 'event-other',
      projectId: other.id,
      title: 'Unrelated commit',
    });
    const api = makeApi({
      getProject: vi.fn().mockResolvedValue(alias),
      listProjects: vi.fn().mockResolvedValue([keeper, alias, other]),
      listActivityEvents: vi.fn().mockResolvedValue([ownEvent, aliasEvent, unrelated]),
    });
    renderAt('/projects/project-alpha', api);
    expect(await screen.findByRole('heading', { level: 1, name: 'Alpha' })).toBeTruthy();
    expect(
      await screen.findByText(
        '此 Project 已合并至「Keeper」；它作为归档别名保留，关联与当前工作项已转入保留者，历史归因仍保留。',
      ),
    ).toBeTruthy();
    expect(screen.getByRole('link', { name: '前往保留者「Keeper」' }).getAttribute('href')).toBe(
      '/projects/project-keeper',
    );
    expect(screen.queryByRole('button', { name: '恢复为活跃 Project' })).toBeNull();
    expect(screen.queryByRole('button', { name: '合并 Project…' })).toBeNull();
    expect(screen.queryByRole('button', { name: '拆分…' })).toBeNull();

    const history = await screen.findByRole('region', { name: '活动动态' });
    expect(await within(history).findByText('提交「keeper commit」')).toBeTruthy();
    expect(within(history).getByText('状态变更「Alias task」')).toBeTruthy();
    expect(within(history).getByText('原归因：Keeper')).toBeTruthy();
    expect(within(history).getByText('原归因：Alpha（已合并别名）')).toBeTruthy();
    expect(within(history).queryByText('Unrelated commit')).toBeNull();
  });

  it('falls back to the raw pointer id without crashing when alias resolution fails', async () => {
    const alias = makeProject('Alpha', {
      id: 'project-alpha',
      status: 'archived',
      mergedIntoProjectId: 'project-keeper',
    });
    const api = makeApi({
      getProject: vi.fn().mockResolvedValue(alias),
      listProjects: vi.fn().mockRejectedValue({
        code: 'database-error',
        message: 'Project 列表暂时无法读取。',
      }),
    });
    renderAt('/projects/project-alpha', api);
    expect(await screen.findByRole('heading', { level: 1, name: 'Alpha' })).toBeTruthy();
    expect(
      await screen.findByText(/此 Project 已合并至「project-keeper」；它作为归档别名保留/),
    ).toBeTruthy();
    expect(screen.queryByRole('link', { name: /前往保留者/ })).toBeNull();
    expect(screen.getByRole('heading', { name: '活动动态' })).toBeTruthy();
  });
});

describe('Project activity history', () => {
  it('shows keeper, child and chained-alias events in backend order with original attribution only', async () => {
    const keeper = makeProject('Keeper', { id: 'project-keeper' });
    const alpha = makeProject('Alpha', {
      id: 'project-alpha',
      status: 'archived',
      mergedIntoProjectId: keeper.id,
    });
    const beta = makeProject('Beta', {
      id: 'project-beta',
      status: 'archived',
      mergedIntoProjectId: alpha.id,
    });
    const other = makeProject('Other', { id: 'project-other' });
    const own = makeEvent({ id: 'event-own', projectId: keeper.id, title: 'keeper commit' });
    const alphaEvent = makeEvent({
      id: 'event-alpha',
      projectId: alpha.id,
      sourceType: 'TASK',
      sourceId: 'task-1',
      eventType: 'TASK_STATUS_CHANGED',
      title: 'Alias task',
      payloadJson: JSON.stringify({ fromStatus: 'IN_PROGRESS', toStatus: 'DONE' }),
      occurredAt: null,
      collectedAt: T0 + 2_000,
    });
    const betaEvent = makeEvent({
      id: 'event-beta',
      projectId: beta.id,
      sourceType: 'GITHUB',
      sourceId: '501',
      eventType: 'GITHUB_PR_MERGED',
      title: 'Merged PR',
      occurredAt: T0 - 5_000,
      collectedAt: T0 + 3_000,
    });
    const unrelated = makeEvent({
      id: 'event-other',
      projectId: other.id,
      title: 'Unrelated commit',
      occurredAt: T0 - 10_000,
    });
    const unassociated = makeEvent({
      id: 'event-none',
      projectId: null,
      title: 'Unassociated commit',
      occurredAt: T0 - 11_000,
    });
    const api = makeApi({
      getProject: vi.fn().mockResolvedValue(keeper),
      listProjects: vi.fn().mockResolvedValue([keeper, alpha, beta, other]),
      listActivityEvents: vi.fn().mockResolvedValue([own, alphaEvent, betaEvent, unrelated, unassociated]),
    });
    renderAt('/projects/project-keeper', api);
    await screen.findByRole('heading', { level: 1, name: 'Keeper' });
    const history = await screen.findByRole('region', { name: '活动动态' });
    expect(await within(history).findByText('提交「keeper commit」')).toBeTruthy();

    const articles = within(history).getAllByRole('article');
    expect(articles).toHaveLength(3);
    expect(articles[0].textContent).toContain('提交「keeper commit」');
    expect(articles[1].textContent).toContain('Merged PR');
    expect(articles[2].textContent).toContain('状态变更「Alias task」');

    const ownArticle = articles[0];
    expect(within(ownArticle).getByText('原归因：Keeper')).toBeTruthy();
    expect(within(ownArticle).queryByText(/（已合并别名）/)).toBeNull();
    expect(within(ownArticle).getByText('GIT_COMMIT_CREATED')).toBeTruthy();
    expect(within(ownArticle).getByText(/来源 Git/)).toBeTruthy();
    expect(within(ownArticle).queryByText('发生时间未知 · 仅检测到')).toBeNull();
    expect(ownArticle.querySelectorAll('time')).toHaveLength(2);

    const aliasArticle = articles[2];
    expect(within(aliasArticle).getByText('IN_PROGRESS · 进行中 → DONE · 已完成')).toBeTruthy();
    expect(within(aliasArticle).getByText('原归因：Alpha（已合并别名）')).toBeTruthy();
    expect(within(aliasArticle).getByText('发生时间未知 · 仅检测到')).toBeTruthy();
    expect(within(aliasArticle).getByText('TASK_STATUS_CHANGED')).toBeTruthy();
    expect(within(aliasArticle).getByText(/来源 Task/)).toBeTruthy();
    expect(within(aliasArticle).queryByText('原归因：Keeper')).toBeNull();
    expect(aliasArticle.querySelectorAll('time')).toHaveLength(1);

    const chainedArticle = articles[1];
    expect(within(chainedArticle).getByText('Merged PR')).toBeTruthy();
    expect(within(chainedArticle).getByText('原归因：Beta（已合并别名）')).toBeTruthy();
    expect(within(chainedArticle).getByText('GITHUB_PR_MERGED')).toBeTruthy();
    expect(within(chainedArticle).getByText(/来源 GitHub/)).toBeTruthy();
    expect(within(chainedArticle).queryByText('发生时间未知 · 仅检测到')).toBeNull();

    expect(within(history).queryByText('Unrelated commit')).toBeNull();
    expect(within(history).queryByText('Unassociated commit')).toBeNull();
  });

  it('shows an honest empty history and retries a local failure without hiding the Project body', async () => {
    const keeper = makeProject('Keeper', { id: 'project-keeper', paths: [makePath('p', 'C:\\work\\k')] });
    const listActivityEvents = vi
      .fn()
      .mockRejectedValueOnce({ code: 'database-error', message: '活动历史暂时无法读取。' })
      .mockResolvedValueOnce([]);
    const api = makeApi({
      getProject: vi.fn().mockResolvedValue(keeper),
      listProjects: vi.fn().mockResolvedValue([keeper]),
      listActivityEvents,
    });
    renderAt('/projects/project-keeper', api);
    await screen.findByRole('heading', { level: 1, name: 'Keeper' });
    expect(screen.getByText('C:\\work\\k')).toBeTruthy();
    const history = await screen.findByRole('region', { name: '活动动态' });
    expect(await within(history).findByRole('alert')).toBeTruthy();
    expect(within(history).getByText('活动历史暂时无法读取。')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'Keeper' })).toBeTruthy();
    fireEvent.click(within(history).getByRole('button', { name: '重试' }));
    expect(await within(history).findByText('尚无活动历史')).toBeTruthy();
    expect(listActivityEvents).toHaveBeenCalledTimes(2);
  });
});
