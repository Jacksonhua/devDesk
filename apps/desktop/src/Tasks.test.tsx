import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { DesktopApi, Project, Task, TaskStatus } from './api';
import TasksPage from './pages/TasksPage';

const T0 = 1_797_610_000_000;
const STATUSES: TaskStatus[] = ['BACKLOG', 'TODO', 'IN_PROGRESS', 'REVIEW', 'DONE', 'CANCELLED'];
const STATUS_LABELS: Record<TaskStatus, string> = {
  BACKLOG: '待整理',
  TODO: '待办',
  IN_PROGRESS: '进行中',
  REVIEW: '待评审',
  DONE: '已完成',
  CANCELLED: '已取消',
};

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: 'project-a',
    name: 'Project A',
    description: null,
    status: 'active',
    createdAt: 1,
    updatedAt: 1,
    paths: [],
    repos: [],
    repoCandidates: [],
    ...overrides,
  };
}

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 'task-1',
    title: 'Alpha task',
    description: null,
    status: 'BACKLOG',
    priority: null,
    dueDate: null,
    projectId: null,
    createdAt: T0,
    updatedAt: T0,
    completedAt: null,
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
    setProjectArchived: vi.fn(),
    addGitRootToProject: vi.fn(),
    addNonGitRootToProject: vi.fn(),
    shareProjectPath: vi.fn(),
    removeProjectPath: vi.fn(),
    listSources: vi.fn().mockResolvedValue([]),
    setSourceEnabled: vi.fn(),
    refreshSource: vi.fn(),
    getGitHubConnection: vi.fn(),
    beginGitHubDeviceFlow: vi.fn(),
    pollGitHubDeviceFlow: vi.fn(),
    cancelGitHubDeviceFlow: vi.fn(),
    refreshGitHubCredentials: vi.fn(),
    clearGitHubCredentials: vi.fn(),
    confirmProjectRepo: vi.fn(),
    updateProjectRepo: vi.fn(),
    removeProjectRepo: vi.fn(),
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
    listTasks: vi.fn().mockResolvedValue([]),
    createTask: vi.fn(),
    updateTask: vi.fn(),
    setTaskStatus: vi.fn(),
    ...overrides,
  };
}

/** Small in-memory backend for persistence / remount tests; it mirrors the documented
 * completed_at semantics, but all UI assertions still go through rendered components. */
function makeStatefulApi(initialTasks: Task[], projects: Project[] = []): DesktopApi {
  const tasks = initialTasks.map((task) => ({ ...task }));
  let clock = T0 + 1_000;
  return makeApi({
    listTasks: vi.fn(async () => tasks.map((task) => ({ ...task }))),
    listProjects: vi.fn(async () => projects),
    setTaskStatus: vi.fn(async (taskId: string, status: TaskStatus) => {
      const task = tasks.find((candidate) => candidate.id === taskId);
      if (!task) throw new Error('task missing');
      if (task.status !== status) {
        clock += 1;
        task.status = status;
        task.updatedAt = clock;
        task.completedAt = status === 'DONE' ? clock : null;
      }
      return { ...task };
    }),
    createTask: vi.fn(async (title: string, description: string | null, projectId: string | null) => {
      clock += 1;
      const task = makeTask({
        id: `task-${clock}`,
        title,
        description,
        projectId,
        createdAt: clock,
        updatedAt: clock,
      });
      tasks.push(task);
      return { ...task };
    }),
    updateTask: vi.fn(
      async (taskId: string, title: string, description: string | null, projectId: string | null) => {
        clock += 1;
        const task = tasks.find((candidate) => candidate.id === taskId);
        if (!task) throw new Error('task missing');
        task.title = title;
        task.description = description && description.trim() ? description : null;
        task.projectId = projectId;
        task.updatedAt = clock;
        return { ...task };
      },
    ),
  });
}

async function renderLoaded(api: DesktopApi) {
  render(<TasksPage api={api} />);
  return screen.findByRole('region', { name: 'Task 看板' });
}

function boardHeadings(): (string | null)[] {
  const board = screen.getByRole('region', { name: 'Task 看板' });
  return within(board)
    .getAllByRole('heading', { level: 2 })
    .map((heading) => heading.textContent);
}

function columnFor(status: TaskStatus): HTMLElement {
  const heading = screen.getByRole('heading', {
    level: 2,
    name: `${status} ${STATUS_LABELS[status]}`,
  });
  const column = heading.closest('section');
  if (!column) throw new Error(`no rendered column for ${status}`);
  return column;
}

function moveSelect(title = 'Alpha task'): HTMLSelectElement {
  return screen.getByLabelText(`移动 Task「${title}」`) as HTMLSelectElement;
}

describe('Tasks kanban page', () => {
  it('shows loading, then six real columns in fixed order with an honest empty state', async () => {
    const pendingTasks = deferred<Task[]>();
    const api = makeApi({ listTasks: vi.fn(() => pendingTasks.promise) });
    render(<TasksPage api={api} />);

    expect(screen.getByRole('heading', { level: 1, name: 'Tasks' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('正在读取 Task 看板');
    expect((screen.getByRole('button', { name: '新建 Task' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(screen.queryByRole('region', { name: 'Task 看板' })).toBeNull();

    await act(async () => {
      pendingTasks.resolve([]);
    });
    const board = await screen.findByRole('region', { name: 'Task 看板' });
    expect(screen.getByText('还没有 Task')).toBeTruthy();
    expect(boardHeadings()).toEqual(
      STATUSES.map((status) => `${status} ${STATUS_LABELS[status]}`),
    );
    for (const status of STATUSES) {
      expect(within(columnFor(status)).getAllByText('暂无 Task')).toHaveLength(1);
    }
    expect((screen.getByRole('button', { name: '新建 Task' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
    expect(screen.getByRole('button', { name: '创建第一个 Task' })).toBeTruthy();
    expect(api.createTask).not.toHaveBeenCalled();
  });

  it('shows an honest error when Tasks cannot be read and recovers on retry', async () => {
    const listTasks = vi
      .fn()
      .mockRejectedValueOnce(new Error('本地 Task 读取失败'))
      .mockResolvedValueOnce([]);
    const api = makeApi({ listTasks });
    render(<TasksPage api={api} />);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('本地 Task 读取失败');
    expect(screen.getByText('无法读取 Task 看板')).toBeTruthy();
    expect((screen.getByRole('button', { name: '新建 Task' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(screen.queryByRole('region', { name: 'Task 看板' })).toBeNull();

    fireEvent.click(within(alert).getByRole('button', { name: '重试' }));
    await screen.findByRole('region', { name: 'Task 看板' });
    expect(listTasks).toHaveBeenCalledTimes(2);
  });

  it('shows a Project load error instead of rendering tasks without attribution, then recovers', async () => {
    const listProjects = vi
      .fn()
      .mockRejectedValueOnce(new Error('本地 Project 读取失败'))
      .mockResolvedValueOnce([makeProject()]);
    const api = makeApi({
      listProjects,
      listTasks: vi.fn().mockResolvedValue([makeTask({ projectId: 'project-a' })]),
    });
    render(<TasksPage api={api} />);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('本地 Project 读取失败');
    expect(screen.getByText('无法读取 Task 看板')).toBeTruthy();
    expect(screen.queryByText('Alpha task')).toBeNull();

    fireEvent.click(within(alert).getByRole('button', { name: '重试' }));
    const card = await screen.findByRole('article', { name: 'Alpha task' });
    expect(within(card).getByText('Project A')).toBeTruthy();
    expect(listProjects).toHaveBeenCalledTimes(2);
  });

  it('places every task in its own status column and shows completion text for DONE only', async () => {
    const tasks = STATUSES.map((status, index) =>
      makeTask({
        id: `task-${index}`,
        title: `Task ${status}`,
        status,
        completedAt: status === 'DONE' ? T0 + 50 : null,
      }),
    );
    const api = makeApi({ listTasks: vi.fn().mockResolvedValue(tasks) });
    await renderLoaded(api);

    expect(boardHeadings()).toEqual(
      STATUSES.map((status) => `${status} ${STATUS_LABELS[status]}`),
    );
    for (const status of STATUSES) {
      const column = columnFor(status);
      const card = within(column).getByRole('article', { name: `Task ${status}` });
      expect(within(card).getByText(`${status} · ${STATUS_LABELS[status]}`)).toBeTruthy();
      expect(moveSelect(`Task ${status}`).value).toBe(status);
      if (status === 'DONE') {
        const completed = within(card).getByText(/完成于/);
        expect(completed.querySelector('time')?.getAttribute('dateTime')).toBe(
          new Date(T0 + 50).toISOString(),
        );
      } else {
        expect(within(card).queryByText(/完成于/)).toBeNull();
      }
    }
  });

  it('creates a task with title, description and project and blocks close while pending', async () => {
    const pending = deferred<Task>();
    const createTask = vi.fn(() => pending.promise);
    const api = makeApi({
      createTask,
      listProjects: vi
        .fn()
        .mockResolvedValue([
          makeProject(),
          makeProject({ id: 'project-old', name: 'Old project', status: 'archived' }),
        ]),
    });
    await renderLoaded(api);

    fireEvent.click(screen.getByRole('button', { name: '新建 Task' }));
    const dialog = screen.getByRole('dialog', { name: '新建 Task' });
    expect(document.activeElement).toBe(within(dialog).getByLabelText('标题'));
    const projectSelect = within(dialog).getByLabelText('Project') as HTMLSelectElement;
    expect(Array.from(projectSelect.options).map((option) => option.textContent)).toEqual([
      '未关联',
      'Project A',
      'Old project（已归档）',
    ]);

    fireEvent.change(within(dialog).getByLabelText('标题'), {
      target: { value: '  New task  ' },
    });
    fireEvent.change(within(dialog).getByLabelText('描述'), {
      target: { value: 'Details for the task' },
    });
    fireEvent.change(projectSelect, { target: { value: 'project-a' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '创建 Task' }));

    expect(createTask).toHaveBeenCalledWith('New task', 'Details for the task', 'project-a');
    const pendingButton = within(dialog).getByRole('button', {
      name: '正在创建…',
    }) as HTMLButtonElement;
    expect(pendingButton.disabled).toBe(true);
    expect((within(dialog).getByLabelText('标题') as HTMLInputElement).disabled).toBe(true);
    expect((within(dialog).getByLabelText('描述') as HTMLTextAreaElement).disabled).toBe(true);
    expect(projectSelect.disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByRole('dialog', { name: '新建 Task' })).toBeTruthy();

    await act(async () => {
      pending.resolve(
        makeTask({
          id: 'task-new',
          title: 'New task',
          description: 'Details for the task',
          projectId: 'project-a',
        }),
      );
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('status').textContent).toBe('已创建 Task。');
    const card = within(columnFor('BACKLOG')).getByRole('article', { name: 'New task' });
    expect(within(card).getByText('Details for the task')).toBeTruthy();
    expect(within(card).getByText('Project A')).toBeTruthy();
    expect(within(card).getByText('BACKLOG · 待整理')).toBeTruthy();
    expect(api.listTasks).toHaveBeenCalledTimes(1);
  });

  it('validates a blank title locally and preserves the draft when creation fails for retry', async () => {
    const createTask = vi
      .fn()
      .mockRejectedValueOnce(new Error('本地保存失败'))
      .mockResolvedValueOnce(
        makeTask({
          id: 'task-2',
          title: 'Draft title',
          description: 'Keep this text',
        }),
      );
    const api = makeApi({ createTask });
    await renderLoaded(api);

    fireEvent.click(screen.getByRole('button', { name: '新建 Task' }));
    const dialog = screen.getByRole('dialog', { name: '新建 Task' });
    expect(
      Array.from((within(dialog).getByLabelText('Project') as HTMLSelectElement).options).map(
        (option) => option.textContent,
      ),
    ).toEqual(['未关联']);
    expect(within(dialog).getByText(/还没有已确认的 Project/)).toBeTruthy();

    fireEvent.change(within(dialog).getByLabelText('标题'), { target: { value: '   ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '创建 Task' }));
    expect(createTask).not.toHaveBeenCalled();
    expect(within(dialog).getByRole('alert').textContent).toBe('请输入 Task 标题。');

    fireEvent.change(within(dialog).getByLabelText('标题'), { target: { value: 'Draft title' } });
    fireEvent.change(within(dialog).getByLabelText('描述'), { target: { value: 'Keep this text' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '创建 Task' }));
    expect(createTask).toHaveBeenCalledWith('Draft title', 'Keep this text', null);
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain('本地保存失败');
    expect((within(dialog).getByLabelText('标题') as HTMLInputElement).value).toBe('Draft title');
    expect((within(dialog).getByLabelText('描述') as HTMLTextAreaElement).value).toBe(
      'Keep this text',
    );
    expect((within(dialog).getByLabelText('标题') as HTMLInputElement).disabled).toBe(false);
    expect(screen.getByRole('dialog', { name: '新建 Task' })).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: '创建 Task' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(createTask).toHaveBeenCalledTimes(2);
    expect(
      within(columnFor('BACKLOG')).getByRole('article', { name: 'Draft title' }),
    ).toBeTruthy();
  });

  it('cancels the create dialog with Escape or cancel without calling the API or keeping a draft', async () => {
    const api = makeApi();
    await renderLoaded(api);

    fireEvent.click(screen.getByRole('button', { name: '新建 Task' }));
    let dialog = screen.getByRole('dialog', { name: '新建 Task' });
    fireEvent.change(within(dialog).getByLabelText('标题'), {
      target: { value: 'Throw away' },
    });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.createTask).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '新建 Task' }));
    dialog = screen.getByRole('dialog', { name: '新建 Task' });
    expect((within(dialog).getByLabelText('标题') as HTMLInputElement).value).toBe('');
    fireEvent.change(within(dialog).getByLabelText('标题'), {
      target: { value: 'Also throw away' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.createTask).not.toHaveBeenCalled();
    expect(screen.queryByText('Also throw away')).toBeNull();
  });

  it('edits title, description and Project (including clearing it) and blocks close while pending', async () => {
    const pending = deferred<Task>();
    const updateTask = vi.fn(() => pending.promise);
    const api = makeApi({
      listTasks: vi
        .fn()
        .mockResolvedValue([makeTask({ description: 'Old description', projectId: 'project-a' })]),
      listProjects: vi
        .fn()
        .mockResolvedValue([makeProject(), makeProject({ id: 'project-b', name: 'Project B' })]),
      updateTask,
    });
    await renderLoaded(api);

    fireEvent.click(screen.getByRole('button', { name: '编辑 Task「Alpha task」' }));
    const dialog = screen.getByRole('dialog', { name: '编辑 Task' });
    expect(document.activeElement).toBe(within(dialog).getByLabelText('标题'));
    expect((within(dialog).getByLabelText('标题') as HTMLInputElement).value).toBe('Alpha task');
    expect((within(dialog).getByLabelText('描述') as HTMLTextAreaElement).value).toBe(
      'Old description',
    );
    expect((within(dialog).getByLabelText('Project') as HTMLSelectElement).value).toBe(
      'project-a',
    );

    fireEvent.change(within(dialog).getByLabelText('标题'), {
      target: { value: 'Renamed task' },
    });
    fireEvent.change(within(dialog).getByLabelText('描述'), {
      target: { value: 'Updated description' },
    });
    fireEvent.change(within(dialog).getByLabelText('Project'), { target: { value: '' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '保存修改' }));

    expect(updateTask).toHaveBeenCalledWith(
      'task-1',
      'Renamed task',
      'Updated description',
      null,
    );
    const pendingButton = within(dialog).getByRole('button', {
      name: '正在保存…',
    }) as HTMLButtonElement;
    expect(pendingButton.disabled).toBe(true);
    expect((within(dialog).getByLabelText('标题') as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByRole('dialog', { name: '编辑 Task' })).toBeTruthy();

    await act(async () => {
      pending.resolve(
        makeTask({
          title: 'Renamed task',
          description: 'Updated description',
          projectId: null,
          updatedAt: T0 + 9,
        }),
      );
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('status').textContent).toBe('已保存 Task。');
    const card = within(columnFor('BACKLOG')).getByRole('article', { name: 'Renamed task' });
    expect(within(card).getByText('Updated description')).toBeTruthy();
    expect(within(card).getByText('未关联')).toBeTruthy();
    expect(screen.queryByText('Alpha task')).toBeNull();
    expect(api.createTask).not.toHaveBeenCalled();
    expect(api.setTaskStatus).not.toHaveBeenCalled();
  });

  it('keeps the edit dialog and draft on failure for retry, and cancelling discards local edits', async () => {
    const updateTask = vi
      .fn()
      .mockRejectedValueOnce(new Error('更新失败'))
      .mockResolvedValueOnce(
        makeTask({
          title: 'Second try',
          description: 'Original description',
          projectId: 'project-a',
          updatedAt: T0 + 3,
        }),
      );
    const api = makeApi({
      listTasks: vi
        .fn()
        .mockResolvedValue([
          makeTask({ description: 'Original description', projectId: 'project-a' }),
        ]),
      listProjects: vi.fn().mockResolvedValue([makeProject()]),
      updateTask,
    });
    await renderLoaded(api);

    fireEvent.click(screen.getByRole('button', { name: '编辑 Task「Alpha task」' }));
    let dialog = screen.getByRole('dialog', { name: '编辑 Task' });
    fireEvent.change(within(dialog).getByLabelText('标题'), {
      target: { value: 'First try' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '保存修改' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain('更新失败');
    expect((within(dialog).getByLabelText('标题') as HTMLInputElement).value).toBe('First try');
    expect(screen.getByRole('article', { name: 'Alpha task' })).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('article', { name: 'Alpha task' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '编辑 Task「Alpha task」' }));
    dialog = screen.getByRole('dialog', { name: '编辑 Task' });
    expect((within(dialog).getByLabelText('标题') as HTMLInputElement).value).toBe('Alpha task');

    fireEvent.change(within(dialog).getByLabelText('标题'), { target: { value: 'Second try' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '保存修改' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const card = within(columnFor('BACKLOG')).getByRole('article', { name: 'Second try' });
    expect(within(card).getByText('Original description')).toBeTruthy();
    expect(within(card).getByText('Project A')).toBeTruthy();
    expect(updateTask).toHaveBeenCalledTimes(2);
  });

  it('moves a task to every other status via its accessible select (arbitrary jumps) and reloads the saved state after remount', async () => {
    const api = makeStatefulApi([makeTask({ projectId: 'project-a' })], [makeProject()]);
    const view = render(<TasksPage api={api} />);
    await screen.findByRole('region', { name: 'Task 看板' });
    const setTaskStatus = api.setTaskStatus as ReturnType<typeof vi.fn>;

    // Selecting the status the task already has is never a move and never calls the API.
    fireEvent.change(moveSelect(), { target: { value: 'BACKLOG' } });
    expect(setTaskStatus).not.toHaveBeenCalled();

    for (const target of ['DONE', 'CANCELLED', 'REVIEW', 'BACKLOG', 'TODO', 'IN_PROGRESS'] as TaskStatus[]) {
      fireEvent.change(moveSelect(), { target: { value: target } });
      await waitFor(() =>
        expect(
          within(columnFor(target)).getByRole('article', { name: 'Alpha task' }),
        ).toBeTruthy(),
      );
      expect(setTaskStatus).toHaveBeenLastCalledWith('task-1', target);
      const card = within(columnFor(target)).getByRole('article', { name: 'Alpha task' });
      expect(within(card).getByText(`${target} · ${STATUS_LABELS[target]}`)).toBeTruthy();
      expect(moveSelect().value).toBe(target);
      if (target === 'DONE') {
        expect(within(card).getByText(/完成于/)).toBeTruthy();
      } else {
        expect(within(card).queryByText(/完成于/)).toBeNull();
      }
      expect(within(card).getByText('Project A')).toBeTruthy();
    }
    expect(setTaskStatus).toHaveBeenCalledTimes(6);
    expect(setTaskStatus.mock.calls.map((call) => call[1] as TaskStatus)).toEqual([
      'DONE',
      'CANCELLED',
      'REVIEW',
      'BACKLOG',
      'TODO',
      'IN_PROGRESS',
    ]);

    view.unmount();
    render(<TasksPage api={api} />);
    await screen.findByRole('region', { name: 'Task 看板' });
    const card = within(columnFor('IN_PROGRESS')).getByRole('article', { name: 'Alpha task' });
    expect(within(card).getByText('IN_PROGRESS · 进行中')).toBeTruthy();
    expect(api.listTasks).toHaveBeenCalledTimes(2);
  });

  it('shows status-move pending state, keeps the persisted column on error, and allows retry', async () => {
    const pending = deferred<Task>();
    const setTaskStatus = vi
      .fn()
      .mockImplementationOnce(() => pending.promise)
      .mockResolvedValueOnce(makeTask({ status: 'TODO', updatedAt: T0 + 20 }));
    const api = makeApi({
      listTasks: vi.fn().mockResolvedValue([makeTask()]),
      setTaskStatus,
    });
    await renderLoaded(api);

    fireEvent.change(moveSelect(), { target: { value: 'TODO' } });
    expect(setTaskStatus).toHaveBeenCalledWith('task-1', 'TODO');
    expect(moveSelect().disabled).toBe(true);
    const card = screen.getByRole('article', { name: 'Alpha task' });
    expect(card.getAttribute('aria-busy')).toBe('true');
    expect(within(card).getByText('正在保存状态…')).toBeTruthy();
    expect(moveSelect().value).toBe('BACKLOG');
    expect(
      within(columnFor('BACKLOG')).getByRole('article', { name: 'Alpha task' }),
    ).toBeTruthy();

    await act(async () => {
      pending.reject(new Error('状态保存失败'));
    });
    const alert = await within(card).findByRole('alert');
    expect(alert.textContent).toContain('移动失败：状态保存失败');
    expect(
      within(columnFor('BACKLOG')).getByRole('article', { name: 'Alpha task' }),
    ).toBeTruthy();
    expect(moveSelect().disabled).toBe(false);
    expect(moveSelect().value).toBe('BACKLOG');
    expect(card.getAttribute('aria-busy')).toBe('false');

    fireEvent.change(moveSelect(), { target: { value: 'TODO' } });
    await waitFor(() =>
      expect(within(columnFor('TODO')).getByRole('article', { name: 'Alpha task' })).toBeTruthy(),
    );
    expect(setTaskStatus).toHaveBeenCalledTimes(2);
    expect(within(columnFor('TODO')).queryByRole('alert')).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('状态已更新：TODO · 待办');
  });

  it('labels archived Projects in the selector and on cards and still allows associating them', async () => {
    const archived = makeProject({ id: 'project-old', name: 'Old project', status: 'archived' });
    const createTask = vi.fn(
      async (title: string, _description: string | null, projectId: string | null) =>
        makeTask({
          id: 'task-archived',
          title,
          projectId,
          createdAt: T0 + 4,
          updatedAt: T0 + 4,
        }),
    );
    const api = makeApi({
      listTasks: vi.fn().mockResolvedValue([makeTask({ projectId: 'project-old' })]),
      listProjects: vi.fn().mockResolvedValue([makeProject(), archived]),
      createTask,
    });
    await renderLoaded(api);

    const existing = screen.getByRole('article', { name: 'Alpha task' });
    expect(within(existing).getByText('Old project（已归档）')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '新建 Task' }));
    const dialog = screen.getByRole('dialog', { name: '新建 Task' });
    const projectSelect = within(dialog).getByLabelText('Project') as HTMLSelectElement;
    expect(Array.from(projectSelect.options).map((option) => option.textContent)).toEqual([
      '未关联',
      'Project A',
      'Old project（已归档）',
    ]);
    fireEvent.change(within(dialog).getByLabelText('标题'), {
      target: { value: 'Archived task' },
    });
    fireEvent.change(projectSelect, { target: { value: 'project-old' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '创建 Task' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(createTask).toHaveBeenCalledWith('Archived task', null, 'project-old');
    const created = within(columnFor('BACKLOG')).getByRole('article', { name: 'Archived task' });
    expect(within(created).getByText('Old project（已归档）')).toBeTruthy();
  });
});
