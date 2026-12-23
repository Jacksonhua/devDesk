import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type {
  DesktopApi,
  Project,
  Task,
  TaskLifecycleResult,
  TaskPriority,
  TaskStatus,
} from './api';
import TasksPage from './pages/TasksPage';
import stylesCss from './styles.css?raw';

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
    mergedIntoProjectId: null,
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
    deletedAt: null,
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
    getCodexOpenReadiness: vi.fn().mockResolvedValue({ app: { available: true, code: null, message: null }, sessions: {} }),
    openCodexApp: vi.fn().mockResolvedValue(undefined),
    openCodexSession: vi.fn().mockResolvedValue(undefined),
    openCodexSessionDirectory: vi.fn().mockResolvedValue(undefined),
    listTaskLinks: vi.fn().mockResolvedValue([]),
    createTaskLink: vi.fn().mockResolvedValue([]),
    unlinkTaskLink: vi.fn().mockResolvedValue([]),
    setSourceEnabled: vi.fn(),
    refreshSource: vi.fn(),
    confirmProjectRepo: vi.fn(),
    updateProjectRepo: vi.fn(),
    removeProjectRepo: vi.fn(),
    listProjectRepoGithubMatches: vi.fn().mockResolvedValue([]),
    linkProjectRepoGithubRepo: vi.fn(),
    unlinkProjectRepoGithubRepo: vi.fn(),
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

/** Small in-memory backend for persistence / remount tests; it mirrors the documented
 * completed_at semantics, but all UI assertions still go through rendered components. */
function makeStatefulApi(initialTasks: Task[], projects: Project[] = []): DesktopApi {
  const tasks = initialTasks.map((task) => ({ ...task }));
  let clock = T0 + 1_000;
  return makeApi({
    listTasks: vi.fn(async () =>
      tasks.filter((task) => task.deletedAt === null).map((task) => ({ ...task })),
    ),
    listDeletedTasks: vi.fn(async () =>
      tasks
        .filter((task) => task.deletedAt !== null)
        .sort(
          (a, b) =>
            (b.deletedAt ?? 0) - (a.deletedAt ?? 0) ||
            (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
        )
        .map((task) => ({ ...task })),
    ),
    listProjects: vi.fn(async () => projects),
    deleteTask: vi.fn(async (taskId: string): Promise<TaskLifecycleResult> => {
      const task = tasks.find((candidate) => candidate.id === taskId);
      if (!task) throw new Error('task missing');
      if (task.deletedAt !== null) return { task: { ...task }, changed: false };
      clock += 1;
      task.deletedAt = clock;
      task.updatedAt = clock;
      return { task: { ...task }, changed: true };
    }),
    restoreTask: vi.fn(async (taskId: string): Promise<TaskLifecycleResult> => {
      const task = tasks.find((candidate) => candidate.id === taskId);
      if (!task) throw new Error('task missing');
      if (task.deletedAt === null) return { task: { ...task }, changed: false };
      clock += 1;
      task.deletedAt = null;
      task.updatedAt = clock;
      return { task: { ...task }, changed: true };
    }),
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
    createTask: vi.fn(
      async (
        title: string,
        description: string | null,
        projectId: string | null,
        priority: TaskPriority | null,
        dueDate: string | null,
      ) => {
        clock += 1;
        const task = makeTask({
          id: `task-${clock}`,
          title,
          description,
          projectId,
          priority,
          dueDate,
          createdAt: clock,
          updatedAt: clock,
        });
        tasks.push(task);
        return { ...task };
      },
    ),
    updateTask: vi.fn(
      async (
        taskId: string,
        title: string,
        description: string | null,
        projectId: string | null,
        priority: TaskPriority | null,
        dueDate: string | null,
      ) => {
        const task = tasks.find((candidate) => candidate.id === taskId);
        if (!task) throw new Error('task missing');
        const nextDescription = description && description.trim() ? description : null;
        if (
          task.title !== title ||
          task.description !== nextDescription ||
          task.projectId !== projectId ||
          task.priority !== priority ||
          task.dueDate !== dueDate
        ) {
          clock += 1;
          task.title = title;
          task.description = nextDescription;
          task.projectId = projectId;
          task.priority = priority;
          task.dueDate = dueDate;
          task.updatedAt = clock;
        }
        return { ...task };
      },
    ),
  });
}

async function renderLoaded(api: DesktopApi) {
  render(<TasksPage api={api} />);
  return screen.findByRole('region', { name: 'Task 看板' });
}

function boardHeadings(): string[] {
  const board = screen.getByRole('region', { name: 'Task 看板' });
  return within(board)
    .getAllByRole('heading', { level: 2 })
    .map((heading) => heading.getAttribute('aria-label') ?? heading.textContent ?? '');
}

function columnFor(status: TaskStatus): HTMLElement {
  const heading = screen.getByRole('heading', {
    level: 2,
    name: `${STATUS_LABELS[status]} ${status}`,
  });
  const column = heading.closest('section');
  if (!column) throw new Error(`no rendered column for ${status}`);
  return column;
}

function openTaskMove(title = 'Alpha task'): HTMLElement {
  openTaskMenu(title);
  fireEvent.click(screen.getByRole('menuitem', { name: `移动 Task「${title}」` }));
  return screen.getByRole('dialog', { name: '移动 Task' });
}

function moveOption(dialog: HTMLElement, status: TaskStatus): HTMLButtonElement {
  return within(dialog).getByRole('button', {
    name: `${STATUS_LABELS[status]} ${status}`,
  }) as HTMLButtonElement;
}

function openTask(title = 'Alpha task'): HTMLElement {
  fireEvent.click(screen.getByRole('button', { name: `打开 Task 详情：${title}` }));
  return screen.getByRole('dialog', { name: `任务详情：${title}` });
}

function openTaskMenu(title = 'Alpha task') {
  fireEvent.click(screen.getByRole('button', { name: `更多操作：${title}` }));
}

function openTaskEdit(title = 'Alpha task'): HTMLElement {
  openTaskMenu(title);
  fireEvent.click(screen.getByRole('menuitem', { name: `编辑 Task「${title}」` }));
  return screen.getByRole('dialog', { name: '编辑 Task' });
}

function openTaskDelete(title = 'Alpha task'): HTMLElement {
  openTaskMenu(title);
  fireEvent.click(screen.getByRole('menuitem', { name: `删除 Task「${title}」` }));
  return screen.getByRole('dialog', { name: '删除 Task？' });
}

function overviewCounts(): { all: number; unfinished: number; completed: number; cancelled: number } {
  const overview = screen.getByLabelText('任务数量概览');
  const read = (metric: string) =>
    Number(overview.querySelector(`[data-metric="${metric}"] dd`)?.textContent ?? NaN);
  return {
    all: read('all'),
    unfinished: read('unfinished'),
    completed: read('completed'),
    cancelled: read('cancelled'),
  };
}

function fireBoardDragPointerEvent(
  element: HTMLElement,
  type: 'dragstart' | 'dragenter' | 'dragover' | 'dragleave' | 'drop',
  clientX: number,
  clientY: number,
  dataTransfer?: DataTransfer,
) {
  // jsdom's DragEvent constructor drops clientX/clientY; a MouseEvent with a drag type keeps
  // the pointer coordinates while React still dispatches it to onDragOver / onDrop.
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY });
  if (dataTransfer !== undefined) {
    Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
  }
  fireEvent(element, event);
  return event;
}

function cardTitlesIn(status: TaskStatus): string[] {
  return within(columnFor(status))
    .queryAllByRole('article')
    .map(
      (article) =>
        within(article).getByRole('heading', { level: 3 }).textContent ?? '',
    );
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
      STATUSES.map((status) => `${STATUS_LABELS[status]} ${status}`),
    );
    for (const status of STATUSES) {
      expect(within(columnFor(status)).getAllByText('暂无任务')).toHaveLength(1);
    }
    expect((screen.getByRole('button', { name: '新建 Task' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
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
      STATUSES.map((status) => `${STATUS_LABELS[status]} ${status}`),
    );
    for (const status of STATUSES) {
      const column = columnFor(status);
      const card = within(column).getByRole('article', { name: `Task ${status}` });
      const drawer = openTask(`Task ${status}`);
      expect(within(drawer).queryByRole('combobox')).toBeNull();
      expect(within(drawer).getByText(`${STATUS_LABELS[status]} · ${status}`)).toBeTruthy();
      if (status === 'DONE') {
        expect(within(drawer).getByText('完成时间')).toBeTruthy();
        expect(
          drawer.querySelector(`time[dateTime="${new Date(T0 + 50).toISOString()}"]`),
        ).toBeTruthy();
      } else {
        expect(within(drawer).queryByText('完成时间')).toBeNull();
      }
      expect(within(card).queryByText('已确认')).toBeNull();
      fireEvent.click(within(drawer).getByRole('button', { name: '关闭任务详情' }));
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

    expect(createTask).toHaveBeenCalledWith(
      'New task',
      'Details for the task',
      'project-a',
      null,
      null,
    );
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
    expect(card.closest('section')?.dataset.status).toBe('BACKLOG');
    expect(within(card).queryByText('未设置')).toBeNull();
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
    expect(createTask).toHaveBeenCalledWith('Draft title', 'Keep this text', null, null, null);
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

    const dialog = openTaskEdit('Alpha task');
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
      null,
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

    let dialog = openTaskEdit('Alpha task');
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
    dialog = openTaskEdit('Alpha task');
    expect((within(dialog).getByLabelText('标题') as HTMLInputElement).value).toBe('Alpha task');

    fireEvent.change(within(dialog).getByLabelText('标题'), { target: { value: 'Second try' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '保存修改' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const card = within(columnFor('BACKLOG')).getByRole('article', { name: 'Second try' });
    expect(within(card).getByText('Original description')).toBeTruthy();
    expect(within(card).getByText('Project A')).toBeTruthy();
    expect(updateTask).toHaveBeenCalledTimes(2);
  });

  it('moves a task to every other status via its accessible move dialog (arbitrary jumps) and reloads the saved state after remount', async () => {
    const api = makeStatefulApi([makeTask({ projectId: 'project-a' })], [makeProject()]);
    const view = render(<TasksPage api={api} />);
    await screen.findByRole('region', { name: 'Task 看板' });
    const setTaskStatus = api.setTaskStatus as ReturnType<typeof vi.fn>;

    // The current status is shown but disabled: it is never a move or an API call.
    let dialog = openTaskMove();
    for (const status of STATUSES) expect(moveOption(dialog, status)).toBeTruthy();
    expect(moveOption(dialog, 'BACKLOG').disabled).toBe(true);
    fireEvent.click(moveOption(dialog, 'BACKLOG'));
    expect(setTaskStatus).not.toHaveBeenCalled();

    let current: TaskStatus = 'BACKLOG';
    for (const target of ['DONE', 'CANCELLED', 'REVIEW', 'BACKLOG', 'TODO', 'IN_PROGRESS'] as TaskStatus[]) {
      if (target !== 'DONE') dialog = openTaskMove();
      expect(moveOption(dialog, current).disabled).toBe(true);
      fireEvent.click(moveOption(dialog, target));
      await waitFor(() =>
        expect(
          within(columnFor(target)).getByRole('article', { name: 'Alpha task' }),
        ).toBeTruthy(),
      );
      expect(setTaskStatus).toHaveBeenLastCalledWith('task-1', target);
      await waitFor(() => expect(screen.queryByRole('dialog', { name: '移动 Task' })).toBeNull());
      const card = within(columnFor(target)).getByRole('article', { name: 'Alpha task' });
      const preview = openTask('Alpha task');
      expect(within(preview).queryByRole('combobox')).toBeNull();
      expect(within(preview).getByText(`${STATUS_LABELS[target]} · ${target}`)).toBeTruthy();
      if (target === 'DONE') {
        expect(within(preview).getByText('完成时间')).toBeTruthy();
      } else {
        expect(within(preview).queryByText('完成时间')).toBeNull();
      }
      expect(within(card).getByText('Project A')).toBeTruthy();
      fireEvent.click(within(preview).getByRole('button', { name: '关闭任务详情' }));
      current = target;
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
    expect(within(card).getByRole('heading', { level: 3, name: 'Alpha task' })).toBeTruthy();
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

    let dialog = openTaskMove();
    fireEvent.click(moveOption(dialog, 'TODO'));
    expect(setTaskStatus).toHaveBeenCalledWith('task-1', 'TODO');
    expect(moveOption(dialog, 'BACKLOG').disabled).toBe(true);
    expect(moveOption(dialog, 'TODO').disabled).toBe(true);
    expect(within(dialog).getByRole('status').textContent).toBe('正在保存状态…');
    const card = screen.getByRole('article', { name: 'Alpha task' });
    expect(card.getAttribute('aria-busy')).toBe('true');
    expect(within(card).getByText('正在保存状态…')).toBeTruthy();
    expect(
      within(columnFor('BACKLOG')).getByRole('article', { name: 'Alpha task' }),
    ).toBeTruthy();
    expect(moveOption(dialog, 'BACKLOG').disabled).toBe(true);

    await act(async () => {
      pending.reject(new Error('状态保存失败'));
    });
    expect(within(dialog).getByRole('alert').textContent).toBe('移动失败：状态保存失败');
    const alert = await within(card).findByRole('alert');
    expect(alert.textContent).toContain('移动失败：状态保存失败');
    expect(
      within(columnFor('BACKLOG')).getByRole('article', { name: 'Alpha task' }),
    ).toBeTruthy();
    expect(moveOption(dialog, 'TODO').disabled).toBe(false);
    expect(moveOption(dialog, 'BACKLOG').disabled).toBe(true);
    expect(card.getAttribute('aria-busy')).toBe('false');

    fireEvent.click(moveOption(dialog, 'TODO'));
    await waitFor(() =>
      expect(within(columnFor('TODO')).getByRole('article', { name: 'Alpha task' })).toBeTruthy(),
    );
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '移动 Task' })).toBeNull());
    expect(setTaskStatus).toHaveBeenCalledTimes(2);
    expect(
      within(within(columnFor('TODO')).getByRole('article', { name: 'Alpha task' })).queryByRole(
        'alert',
      ),
    ).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('状态已更新：TODO · 待办');
  });

  it('keeps drawer status read-only and opens a keyboard-accessible move dialog from the more menu', async () => {
    const api = makeApi({ listTasks: vi.fn().mockResolvedValue([makeTask({ status: 'TODO' })]) });
    await renderLoaded(api);
    const drawer = openTask('Alpha task');
    expect(within(drawer).getByText('待办 · TODO')).toBeTruthy();
    expect(within(drawer).queryByRole('combobox')).toBeNull();
    expect(within(drawer).queryByLabelText('移动 Task「Alpha task」')).toBeNull();
    fireEvent.click(within(drawer).getByRole('button', { name: '关闭任务详情' }));

    openTaskMenu('Alpha task');
    fireEvent.click(screen.getByRole('menuitem', { name: '移动 Task「Alpha task」' }));
    const dialog = screen.getByRole('dialog', { name: '移动 Task' });
    expect(screen.queryByRole('menu')).toBeNull();
    for (const status of STATUSES) expect(moveOption(dialog, status)).toBeTruthy();
    expect(moveOption(dialog, 'TODO').disabled).toBe(true);
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '移动 Task' })).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: '更多操作：Alpha task' }),
      ),
    );
    expect(api.setTaskStatus).not.toHaveBeenCalled();
  });

  it('labels archived Projects in the selector and on cards and still allows associating them', async () => {
    const archived = makeProject({ id: 'project-old', name: 'Old project', status: 'archived' });
    const createTask = vi.fn(
      async (
        title: string,
        _description: string | null,
        projectId: string | null,
        priority: TaskPriority | null,
        dueDate: string | null,
      ) =>
        makeTask({
          id: 'task-archived',
          title,
          projectId,
          priority,
          dueDate,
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
    expect(createTask).toHaveBeenCalledWith('Archived task', null, 'project-old', null, null);
    const created = within(columnFor('BACKLOG')).getByRole('article', { name: 'Archived task' });
    expect(within(created).getByText('Old project（已归档）')).toBeTruthy();
  });

  it('shows unset priority and due date on cards and exposes labeled native fields with unset defaults', async () => {
    const api = makeApi({ listTasks: vi.fn().mockResolvedValue([makeTask()]) });
    await renderLoaded(api);

    const card = screen.getByRole('article', { name: 'Alpha task' });
    expect(within(card).queryByText('优先级')).toBeNull();
    expect(within(card).queryByText('截止日期')).toBeNull();
    expect(within(card).queryByText('未设置')).toBeNull();
    expect(within(card).queryByText(/T00:|GMT|UTC|剩余|临近/)).toBeNull();
    const drawer = openTask('Alpha task');
    expect(within(drawer).getAllByText('未设置')).toHaveLength(2);
    expect(within(drawer).queryByText(/T00:|GMT|UTC|剩余|临近/)).toBeNull();
    fireEvent.click(within(drawer).getByRole('button', { name: '关闭任务详情' }));

    fireEvent.click(screen.getByRole('button', { name: '新建 Task' }));
    const dialog = screen.getByRole('dialog', { name: '新建 Task' });
    const priority = within(dialog).getByLabelText('优先级') as HTMLSelectElement;
    expect(priority.tagName).toBe('SELECT');
    expect(Array.from(priority.options).map((option) => option.textContent)).toEqual([
      '未设置',
      'LOW · 低',
      'MEDIUM · 中',
      'HIGH · 高',
      'URGENT · 紧急',
    ]);
    expect(priority.value).toBe('');
    const dueDate = within(dialog).getByLabelText('截止日期') as HTMLInputElement;
    expect(dueDate.getAttribute('type')).toBe('date');
    expect(dueDate.value).toBe('');
    const clearDate = within(dialog).getByRole('button', { name: '清空日期' }) as HTMLButtonElement;
    expect(clearDate.disabled).toBe(true);
    // Both controls are native, labeled and keyboard-focusable.
    priority.focus();
    expect(document.activeElement).toBe(priority);
    dueDate.focus();
    expect(document.activeElement).toBe(dueDate);
  });

  it('creates a task with a priority and local calendar due date and renders the date verbatim', async () => {
    const pending = deferred<Task>();
    const createTask = vi.fn(() => pending.promise);
    const api = makeApi({ createTask });
    await renderLoaded(api);

    fireEvent.click(screen.getByRole('button', { name: '新建 Task' }));
    const dialog = screen.getByRole('dialog', { name: '新建 Task' });
    fireEvent.change(within(dialog).getByLabelText('标题'), {
      target: { value: 'Urgent release' },
    });
    const priority = within(dialog).getByLabelText('优先级') as HTMLSelectElement;
    const dueDate = within(dialog).getByLabelText('截止日期') as HTMLInputElement;
    fireEvent.change(priority, { target: { value: 'URGENT' } });
    fireEvent.change(dueDate, { target: { value: '2024-02-29' } });
    expect(dueDate.value).toBe('2024-02-29');
    fireEvent.click(within(dialog).getByRole('button', { name: '创建 Task' }));

    expect(createTask).toHaveBeenCalledWith(
      'Urgent release',
      null,
      null,
      'URGENT',
      '2024-02-29',
    );
    const pendingButton = within(dialog).getByRole('button', {
      name: '正在创建…',
    }) as HTMLButtonElement;
    expect(pendingButton.disabled).toBe(true);
    expect(priority.disabled).toBe(true);
    expect(dueDate.disabled).toBe(true);
    expect(
      (within(dialog).getByRole('button', { name: '清空日期' }) as HTMLButtonElement).disabled,
    ).toBe(true);

    await act(async () => {
      pending.resolve(
        makeTask({
          id: 'task-dated',
          title: 'Urgent release',
          priority: 'URGENT',
          dueDate: '2024-02-29',
        }),
      );
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const card = within(columnFor('BACKLOG')).getByRole('article', { name: 'Urgent release' });
    expect(within(card).getByText('紧急')).toBeTruthy();
    const due = within(card).getByText('已逾期 · 2月29日');
    expect(due.tagName).toBe('TIME');
    expect(due.getAttribute('dateTime')).toBe('2024-02-29');
    expect(card.textContent).not.toMatch(/T00:|GMT|UTC|剩余|临近|提醒|2024-02-28|2024-03-01/);
  });

  it('sets and clears priority and due date through the edit dialog', async () => {
    const updateTask = vi
      .fn()
      .mockResolvedValueOnce(makeTask({ priority: null, dueDate: null, updatedAt: T0 + 1 }))
      .mockResolvedValueOnce(
        makeTask({ priority: 'LOW', dueDate: '2026-01-01', updatedAt: T0 + 2 }),
      );
    const api = makeApi({
      listTasks: vi
        .fn()
        .mockResolvedValue([makeTask({ priority: 'HIGH', dueDate: '2025-03-09' })]),
      updateTask,
    });
    await renderLoaded(api);
    let card = screen.getByRole('article', { name: 'Alpha task' });
    expect(within(card).getByText('高')).toBeTruthy();
    expect(within(card).getByText('已逾期 · 3月9日').getAttribute('dateTime')).toBe('2025-03-09');

    let dialog = openTaskEdit('Alpha task');
    const priority = within(dialog).getByLabelText('优先级') as HTMLSelectElement;
    const dueDate = within(dialog).getByLabelText('截止日期') as HTMLInputElement;
    expect(priority.value).toBe('HIGH');
    expect(dueDate.value).toBe('2025-03-09');
    fireEvent.change(priority, { target: { value: '' } });
    expect(
      (within(dialog).getByRole('button', { name: '清空日期' }) as HTMLButtonElement).disabled,
    ).toBe(false);
    fireEvent.click(within(dialog).getByRole('button', { name: '清空日期' }));
    expect(dueDate.value).toBe('');
    expect(priority.value).toBe('');
    expect(
      (within(dialog).getByRole('button', { name: '清空日期' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: '保存修改' }));
    expect(updateTask).toHaveBeenCalledWith('task-1', 'Alpha task', null, null, null, null);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    card = screen.getByRole('article', { name: 'Alpha task' });
    expect(within(card).queryByText('高')).toBeNull();
    expect(within(card).queryByText('3月9日')).toBeNull();

    // Reopen: the cleared values are persisted in the server response; now set both again.
    dialog = openTaskEdit('Alpha task');
    expect((within(dialog).getByLabelText('优先级') as HTMLSelectElement).value).toBe('');
    expect((within(dialog).getByLabelText('截止日期') as HTMLInputElement).value).toBe('');
    fireEvent.change(within(dialog).getByLabelText('优先级'), { target: { value: 'LOW' } });
    fireEvent.change(within(dialog).getByLabelText('截止日期'), {
      target: { value: '2026-01-01' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '保存修改' }));
    expect(updateTask).toHaveBeenLastCalledWith(
      'task-1',
      'Alpha task',
      null,
      null,
      'LOW',
      '2026-01-01',
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    card = screen.getByRole('article', { name: 'Alpha task' });
    expect(within(card).getByText('低')).toBeTruthy();
    expect(within(card).getByText('已逾期 · 1月1日').getAttribute('dateTime')).toBe('2026-01-01');
  });

  it('surfaces a server invalid-date error, keeps all entered fields for retry, and saves after retry', async () => {
    const error = {
      code: 'invalid-due-date',
      message: '截止日期必须是有效的本机日历日期（YYYY-MM-DD，年份 0001–9999），或留空。',
    };
    const updated = makeTask({
      title: 'Retry date',
      priority: 'MEDIUM',
      dueDate: '2024-02-29',
      updatedAt: T0 + 5,
    });
    const updateTask = vi.fn().mockRejectedValueOnce(error).mockResolvedValueOnce(updated);
    const api = makeApi({ listTasks: vi.fn().mockResolvedValue([makeTask()]), updateTask });
    await renderLoaded(api);

    const dialog = openTaskEdit('Alpha task');
    fireEvent.change(within(dialog).getByLabelText('标题'), {
      target: { value: 'Retry date' },
    });
    fireEvent.change(within(dialog).getByLabelText('优先级'), { target: { value: 'MEDIUM' } });
    fireEvent.change(within(dialog).getByLabelText('截止日期'), {
      target: { value: '2024-02-29' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '保存修改' }));

    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toBe(error.message);
    expect((within(dialog).getByLabelText('标题') as HTMLInputElement).value).toBe('Retry date');
    expect((within(dialog).getByLabelText('优先级') as HTMLSelectElement).value).toBe('MEDIUM');
    expect((within(dialog).getByLabelText('截止日期') as HTMLInputElement).value).toBe(
      '2024-02-29',
    );
    expect(screen.getByRole('article', { name: 'Alpha task' })).toBeTruthy();
    expect(
      (within(dialog).getByRole('button', { name: '保存修改' }) as HTMLButtonElement).disabled,
    ).toBe(false);
    expect(updateTask).toHaveBeenNthCalledWith(
      1,
      'task-1',
      'Retry date',
      null,
      null,
      'MEDIUM',
      '2024-02-29',
    );

    fireEvent.click(within(dialog).getByRole('button', { name: '保存修改' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const card = screen.getByRole('article', { name: 'Retry date' });
    expect(within(card).getByText('中')).toBeTruthy();
    expect(within(card).getByText('已逾期 · 2月29日').getAttribute('dateTime')).toBe('2024-02-29');
    expect(updateTask).toHaveBeenCalledTimes(2);
  });

  it('sorts each status column by priority, due date, created time and id with unset values last', async () => {
    const backlog = [
      makeTask({ id: 'n3', title: 'Unset tie B', priority: null, dueDate: null, createdAt: T0 }),
      makeTask({ id: 'n2', title: 'Unset tie A', priority: null, dueDate: null, createdAt: T0 }),
      makeTask({
        id: 'n0',
        title: 'Unset no due oldest',
        priority: null,
        dueDate: null,
        createdAt: T0 - 1,
      }),
      makeTask({
        id: 'n1',
        title: 'Unset later due',
        priority: null,
        dueDate: '2024-01-01',
        createdAt: T0 + 1,
      }),
      makeTask({
        id: 'n4',
        title: 'Unset earliest due',
        priority: null,
        dueDate: '2023-01-01',
        createdAt: T0 + 100,
      }),
      makeTask({
        id: 'l1',
        title: 'Low early',
        priority: 'LOW',
        dueDate: '2020-01-01',
        createdAt: T0 + 99,
      }),
      makeTask({ id: 'l2', title: 'Low no date', priority: 'LOW', dueDate: null, createdAt: T0 }),
      makeTask({
        id: 'm1',
        title: 'Medium late',
        priority: 'MEDIUM',
        dueDate: '9999-12-31',
        createdAt: T0 + 5,
      }),
      makeTask({ id: 'm2', title: 'Medium no date', priority: 'MEDIUM', dueDate: null, createdAt: T0 }),
      makeTask({
        id: 'm3',
        title: 'Medium earliest',
        priority: 'MEDIUM',
        dueDate: '0001-01-01',
        createdAt: T0 + 1000,
      }),
      makeTask({
        id: 'h1',
        title: 'High late',
        priority: 'HIGH',
        dueDate: '2030-12-31',
        createdAt: T0 + 2,
      }),
      makeTask({
        id: 'h2',
        title: 'High early',
        priority: 'HIGH',
        dueDate: '2024-02-29',
        createdAt: T0 + 9,
      }),
      makeTask({
        id: 'u1',
        title: 'Urgent no date newer',
        priority: 'URGENT',
        dueDate: null,
        createdAt: T0 + 20,
      }),
      makeTask({
        id: 'u2',
        title: 'Urgent no date older',
        priority: 'URGENT',
        dueDate: null,
        createdAt: T0 + 10,
      }),
      makeTask({
        id: 'u3',
        title: 'Urgent due later',
        priority: 'URGENT',
        dueDate: '2025-01-02',
        createdAt: T0,
      }),
      makeTask({
        id: 'u4',
        title: 'Urgent due earlier',
        priority: 'URGENT',
        dueDate: '2025-01-01',
        createdAt: T0 + 50,
      }),
      makeTask({
        id: 'u5',
        title: 'Urgent same due A',
        priority: 'URGENT',
        dueDate: '2025-01-01',
        createdAt: T0 + 60,
      }),
      makeTask({
        id: 'u6',
        title: 'Urgent same due B',
        priority: 'URGENT',
        dueDate: '2025-01-01',
        createdAt: T0 + 60,
      }),
    ];
    const todo = [
      makeTask({
        id: 'todo-low',
        title: 'Todo low',
        status: 'TODO',
        priority: 'LOW',
        dueDate: '2020-01-01',
        createdAt: T0,
      }),
      makeTask({
        id: 'todo-urgent',
        title: 'Todo urgent',
        status: 'TODO',
        priority: 'URGENT',
        dueDate: '2030-01-01',
        createdAt: T0 + 50,
      }),
      makeTask({
        id: 'todo-none',
        title: 'Todo unset',
        status: 'TODO',
        priority: null,
        dueDate: '0001-01-01',
        createdAt: T0,
      }),
    ];
    const api = makeApi({ listTasks: vi.fn().mockResolvedValue([...backlog, ...todo]) });
    const view = render(<TasksPage api={api} />);
    await screen.findByRole('region', { name: 'Task 看板' });

    const expectedBacklog = [
      'Urgent due earlier',
      'Urgent same due A',
      'Urgent same due B',
      'Urgent due later',
      'Urgent no date older',
      'Urgent no date newer',
      'High early',
      'High late',
      'Medium earliest',
      'Medium late',
      'Medium no date',
      'Low early',
      'Low no date',
      'Unset earliest due',
      'Unset later due',
      'Unset no due oldest',
      'Unset tie A',
      'Unset tie B',
    ];
    expect(cardTitlesIn('BACKLOG')).toEqual(expectedBacklog);
    expect(cardTitlesIn('TODO')).toEqual(['Todo urgent', 'Todo low', 'Todo unset']);
    for (const status of ['IN_PROGRESS', 'REVIEW', 'DONE', 'CANCELLED'] as TaskStatus[]) {
      expect(cardTitlesIn(status)).toEqual([]);
    }
    // A past-due local calendar date is labelled as overdue (amber) without reminders or
    // timezone conversion; the raw date stays on <time dateTime>.
    const lowCard = screen.getByRole('article', { name: 'Low early' });
    const overdueDue = within(lowCard).getByText('已逾期 · 1月1日');
    expect(overdueDue.getAttribute('dateTime')).toBe('2020-01-01');
    expect(overdueDue.closest('.task-due')?.classList.contains('is-overdue')).toBe(true);
    expect(lowCard.textContent).not.toMatch(/临近|提醒|剩余|due soon/i);

    // Reload: the same unsorted server list renders with the same deterministic per-column order.
    view.unmount();
    render(<TasksPage api={api} />);
    await screen.findByRole('region', { name: 'Task 看板' });
    expect(cardTitlesIn('BACKLOG')).toEqual(expectedBacklog);
    expect(cardTitlesIn('TODO')).toEqual(['Todo urgent', 'Todo low', 'Todo unset']);
    expect(api.listTasks).toHaveBeenCalledTimes(2);
  });

  it('re-sorts live columns after create, edit, and status moves and keeps the order after reload', async () => {
    const urgentNoDate = makeTask({
      id: 'task-urgent',
      title: 'Urgent no date',
      priority: 'URGENT',
      dueDate: null,
      createdAt: T0,
    });
    const low = makeTask({
      id: 'task-low',
      title: 'Low dated',
      priority: 'LOW',
      dueDate: '2024-01-01',
      createdAt: T0 + 1,
    });
    const todoMedium = makeTask({
      id: 'task-todo-medium',
      title: 'Todo medium',
      status: 'TODO',
      priority: 'MEDIUM',
      dueDate: '2025-01-01',
      createdAt: T0,
    });
    const todoLow = makeTask({
      id: 'task-todo-low',
      title: 'Todo low',
      status: 'TODO',
      priority: 'LOW',
      dueDate: null,
      createdAt: T0 + 5,
    });
    const api = makeStatefulApi([low, urgentNoDate, todoMedium, todoLow]);
    const view = render(<TasksPage api={api} />);
    await screen.findByRole('region', { name: 'Task 看板' });
    expect(cardTitlesIn('BACKLOG')).toEqual(['Urgent no date', 'Low dated']);
    expect(cardTitlesIn('TODO')).toEqual(['Todo medium', 'Todo low']);

    // Create a URGENT Task with an earlier due date: inserted before the undated URGENT.
    fireEvent.click(screen.getByRole('button', { name: '新建 Task' }));
    let dialog = screen.getByRole('dialog', { name: '新建 Task' });
    fireEvent.change(within(dialog).getByLabelText('标题'), {
      target: { value: 'Urgent dated' },
    });
    fireEvent.change(within(dialog).getByLabelText('优先级'), { target: { value: 'URGENT' } });
    fireEvent.change(within(dialog).getByLabelText('截止日期'), {
      target: { value: '2024-01-01' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '创建 Task' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(cardTitlesIn('BACKLOG')).toEqual(['Urgent dated', 'Urgent no date', 'Low dated']);
    expect(api.listTasks).toHaveBeenCalledTimes(1);

    // Edit LOW → URGENT with an earlier due date: re-sorts to the top of the same column.
    dialog = openTaskEdit('Low dated');
    fireEvent.change(within(dialog).getByLabelText('标题'), {
      target: { value: 'Promoted urgent' },
    });
    fireEvent.change(within(dialog).getByLabelText('优先级'), { target: { value: 'URGENT' } });
    fireEvent.change(within(dialog).getByLabelText('截止日期'), {
      target: { value: '2023-01-01' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '保存修改' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(cardTitlesIn('BACKLOG')).toEqual(['Promoted urgent', 'Urgent dated', 'Urgent no date']);

    // Move a MEDIUM Task into BACKLOG: inserted after URGENT, before any lower priority.
    fireEvent.click(moveOption(openTaskMove('Todo medium'), 'BACKLOG'));
    await waitFor(() =>
      expect(
        screen.getByRole('article', { name: 'Todo medium' }).closest('section')?.dataset.status,
      ).toBe('BACKLOG'),
    );
    expect(cardTitlesIn('BACKLOG')).toEqual([
      'Promoted urgent',
      'Urgent dated',
      'Urgent no date',
      'Todo medium',
    ]);
    expect(cardTitlesIn('TODO')).toEqual(['Todo low']);

    // Move an URGENT Task into TODO: it lands before the existing LOW there.
    fireEvent.click(moveOption(openTaskMove('Urgent dated'), 'TODO'));
    await waitFor(() =>
      expect(
        screen.getByRole('article', { name: 'Urgent dated' }).closest('section')?.dataset.status,
      ).toBe('TODO'),
    );
    expect(cardTitlesIn('TODO')).toEqual(['Urgent dated', 'Todo low']);
    expect(cardTitlesIn('BACKLOG')).toEqual(['Promoted urgent', 'Urgent no date', 'Todo medium']);
    expect(api.listTasks).toHaveBeenCalledTimes(1);

    // Reload: the in-memory backend returns insertion order; the page re-sorts identically.
    view.unmount();
    render(<TasksPage api={api} />);
    await screen.findByRole('region', { name: 'Task 看板' });
    expect(cardTitlesIn('TODO')).toEqual(['Urgent dated', 'Todo low']);
    expect(cardTitlesIn('BACKLOG')).toEqual(['Promoted urgent', 'Urgent no date', 'Todo medium']);
    expect(api.listTasks).toHaveBeenCalledTimes(2);
  });

  it('renders the due date as the same calendar date under different timezone settings without Date conversion', async () => {
    // Vitest runs in Node, but the app tsconfig has no Node typings; reach env through globalThis.
    const env = (
      globalThis as { process?: { env: Record<string, string | undefined> } }
    ).process?.env;
    const originalTz = env?.TZ;
    try {
      for (const tz of ['Pacific/Kiritimati', 'America/Los_Angeles', 'UTC']) {
        if (env) env.TZ = tz;
        const api = makeApi({
          listTasks: vi.fn().mockResolvedValue([
            makeTask({
              id: `tz-${tz}`,
              title: 'Calendar date only',
              priority: 'HIGH',
              dueDate: '2024-02-29',
            }),
          ]),
        });
        const view = render(<TasksPage api={api} />);
        const card = await screen.findByRole('article', { name: 'Calendar date only' });
        const due = within(card).getByText('已逾期 · 2月29日');
        expect(due.tagName).toBe('TIME');
        expect(due.getAttribute('dateTime')).toBe('2024-02-29');
        expect(due.textContent).toBe('已逾期 · 2月29日');
        expect(card.textContent).not.toMatch(/T00:|GMT|UTC|2024-02-28|2024-03-01|\d{1,2}:\d{2}/);
        view.unmount();
      }
    } finally {
      if (env) {
        if (originalTz === undefined) delete env.TZ;
        else env.TZ = originalTz;
      }
    }
  });
});

describe('Tasks redesign interactions', () => {
  it('renders the concise header, toolbar, overview and six accessible column headings', async () => {
    const tasks = [
      makeTask({ id: 't1', title: 'Alpha task', status: 'BACKLOG' }),
      makeTask({ id: 't2', title: 'Beta task', status: 'DONE', completedAt: T0 + 1 }),
      makeTask({ id: 't3', title: 'Gamma task', status: 'CANCELLED' }),
    ];
    const api = makeApi({ listTasks: vi.fn().mockResolvedValue(tasks) });
    await renderLoaded(api);

    const header = document.querySelector('.tasks-index-header') as HTMLElement;
    expect(within(header).getByRole('heading', { level: 1, name: 'Tasks' })).toBeTruthy();
    expect(within(header).getByText('管理你的个人任务。')).toBeTruthy();
    expect(within(header).getByRole('button', { name: /切换到(浅色|深色)主题/ })).toBeTruthy();
    expect(within(header).getByRole('button', { name: '已删除 Task…' })).toBeTruthy();
    expect(within(header).getByRole('button', { name: '新建 Task' })).toBeTruthy();
    expect(screen.queryByText('WORKSPACE / TASKS')).toBeNull();
    expect(screen.queryByText(/列内按 优先级/)).toBeNull();

    expect(screen.getByLabelText('搜索任务')).toBeTruthy();
    expect(screen.getByLabelText('按项目筛选')).toBeTruthy();
    expect(screen.getByLabelText('按优先级筛选')).toBeTruthy();
    expect(screen.getByRole('button', { name: '排序方式：默认排序' })).toBeTruthy();
    expect(boardHeadings()).toEqual(
      STATUSES.map((status) => `${STATUS_LABELS[status]} ${status}`),
    );
    expect(overviewCounts()).toEqual({ all: 3, unfinished: 1, completed: 1, cancelled: 1 });
  });

  it('searches, filters, clears and changes the view sort without losing tasks', async () => {
    const tasks = [
      makeTask({
        id: 'a',
        title: 'Release checklist',
        description: 'Audit installer',
        status: 'BACKLOG',
        projectId: 'project-a',
        priority: 'HIGH',
        dueDate: '2026-02-01',
        createdAt: T0 + 2,
      }),
      makeTask({
        id: 'b',
        title: 'Tidy icons',
        description: 'Release notes',
        status: 'BACKLOG',
        projectId: 'project-b',
        priority: 'LOW',
        dueDate: '2026-01-01',
        createdAt: T0 + 1,
      }),
      makeTask({
        id: 'c',
        title: 'Urgent no due',
        status: 'BACKLOG',
        projectId: 'project-a',
        priority: 'URGENT',
        createdAt: T0,
      }),
      makeTask({
        id: 'd',
        title: 'Unlinked',
        status: 'TODO',
        createdAt: T0 + 3,
      }),
    ];
    const api = makeApi({
      listTasks: vi.fn().mockResolvedValue(tasks),
      listProjects: vi.fn().mockResolvedValue([
        makeProject(),
        makeProject({ id: 'project-b', name: 'Project B' }),
      ]),
    });
    await renderLoaded(api);

    fireEvent.change(screen.getByLabelText('搜索任务'), { target: { value: 'release' } });
    expect(cardTitlesIn('BACKLOG')).toEqual(['Release checklist', 'Tidy icons']);
    expect(cardTitlesIn('TODO')).toEqual([]);
    expect(overviewCounts()).toEqual({ all: 2, unfinished: 2, completed: 0, cancelled: 0 });
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
    expect(overviewCounts().all).toBe(4);

    fireEvent.change(screen.getByLabelText('按项目筛选'), { target: { value: 'project-a' } });
    expect(cardTitlesIn('BACKLOG')).toEqual(['Urgent no due', 'Release checklist']);
    expect(cardTitlesIn('TODO')).toEqual([]);
    fireEvent.change(screen.getByLabelText('按优先级筛选'), { target: { value: 'HIGH' } });
    expect(cardTitlesIn('BACKLOG')).toEqual(['Release checklist']);
    expect(overviewCounts()).toEqual({ all: 1, unfinished: 1, completed: 0, cancelled: 0 });
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));

    fireEvent.click(screen.getByRole('button', { name: '排序方式：默认排序' }));
    expect(screen.getByRole('listbox', { name: '排序方式' })).toBeTruthy();
    fireEvent.click(screen.getByRole('option', { name: /截止日期优先/ }));
    expect(cardTitlesIn('BACKLOG')).toEqual(['Tidy icons', 'Release checklist', 'Urgent no due']);
    fireEvent.click(screen.getByRole('button', { name: '排序方式：截止日期优先' }));
    fireEvent.click(screen.getByRole('option', { name: /最近创建/ }));
    expect(cardTitlesIn('BACKLOG')).toEqual(['Release checklist', 'Tidy icons', 'Urgent no due']);
    expect(overviewCounts().all).toBe(4);
  });

  it('opens a read-only detail drawer and edits in the drawer', async () => {
    const original = makeTask({
      title: 'Alpha task',
      description: 'Full description',
      status: 'TODO',
      projectId: 'project-a',
      priority: 'HIGH',
      dueDate: '2024-02-29',
      createdAt: T0,
    });
    const api = makeStatefulApi([original], [makeProject()]);
    await renderLoaded(api);

    const card = screen.getByRole('article', { name: 'Alpha task' });
    expect(within(card).getByText('Project A')).toBeTruthy();
    expect(within(card).queryByRole('button', { name: '编辑 Task「Alpha task」' })).toBeNull();
    expect(within(card).queryByLabelText('移动 Task「Alpha task」')).toBeNull();

    const drawer = openTask('Alpha task');
    expect(within(drawer).getByRole('heading', { level: 2, name: 'Alpha task' })).toBeTruthy();
    expect(within(drawer).getByText('Full description')).toBeTruthy();
    expect(within(drawer).getByText('Project A')).toBeTruthy();
    expect(within(drawer).getByText('HIGH · 高')).toBeTruthy();
    expect(within(drawer).getByText('2024-02-29')).toBeTruthy();
    expect(within(drawer).getByText('创建时间')).toBeTruthy();
    expect(within(drawer).queryByText('完成时间')).toBeNull();
    // Status is a read-only property here; moving is deliberately not offered in the drawer.
    expect(within(drawer).getByText('待办 · TODO')).toBeTruthy();
    expect(within(drawer).queryByRole('combobox')).toBeNull();
    expect(within(drawer).queryByLabelText('移动 Task「Alpha task」')).toBeNull();
    expect(api.setTaskStatus).not.toHaveBeenCalled();

    fireEvent.click(within(drawer).getByRole('button', { name: '编辑 Task「Alpha task」' }));
    const editDrawer = screen.getByRole('dialog', { name: '编辑 Task' });
    expect(document.activeElement).toBe(within(editDrawer).getByLabelText('标题'));
    expect((within(editDrawer).getByLabelText('标题') as HTMLInputElement).value).toBe('Alpha task');
    fireEvent.change(within(editDrawer).getByLabelText('标题'), {
      target: { value: 'Renamed task' },
    });
    fireEvent.click(within(editDrawer).getByRole('button', { name: '保存修改' }));
    expect(api.updateTask).toHaveBeenCalledWith(
      'task-1',
      'Renamed task',
      'Full description',
      'project-a',
      'HIGH',
      '2024-02-29',
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(
      within(columnFor('TODO')).getByRole('article', { name: 'Renamed task' }),
    ).toBeTruthy();
  });

  it('folds DONE and CANCELLED columns, keeps counts, and shows completion time only in the drawer', async () => {
    const done = makeTask({
      id: 'task-done',
      title: 'Done task',
      status: 'DONE',
      priority: 'HIGH',
      completedAt: T0 + 100,
    });
    const cancelled = makeTask({
      id: 'task-cancelled',
      title: 'Cancelled task',
      status: 'CANCELLED',
    });
    const api = makeApi({ listTasks: vi.fn().mockResolvedValue([done, cancelled]) });
    await renderLoaded(api);

    const doneColumn = columnFor('DONE');
    expect(within(doneColumn).getByLabelText('1 个任务').textContent).toBe('1');
    expect(within(doneColumn).getByRole('article', { name: 'Done task' })).toBeTruthy();
    fireEvent.click(within(doneColumn).getByRole('button', { name: '收起已完成列' }));
    expect(
      (within(doneColumn).getByRole('button', { name: '展开已完成列' }) as HTMLButtonElement)
        .getAttribute('aria-expanded'),
    ).toBe('false');
    expect(within(doneColumn).queryByRole('article')).toBeNull();
    expect(within(doneColumn).getByLabelText('1 个任务').textContent).toBe('1');
    fireEvent.click(within(doneColumn).getByRole('button', { name: '展开已完成列' }));
    expect(within(doneColumn).getByRole('article', { name: 'Done task' })).toBeTruthy();

    const detail = openTask('Done task');
    expect(within(detail).getByText('完成时间')).toBeTruthy();
    expect(detail.querySelector(`time[dateTime="${new Date(T0 + 100).toISOString()}"]`)).toBeTruthy();
    expect(within(detail).getByRole('button', { name: '删除 Task「Done task」' })).toBeTruthy();

    fireEvent.click(within(detail).getByRole('button', { name: '关闭任务详情' }));
    openTaskMenu('Done task');
    expect(screen.getByRole('menu')).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: '编辑 Task「Done task」' })).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: '编辑 Task「Done task」' }));
    expect(screen.getByRole('dialog', { name: '编辑 Task' })).toBeTruthy();
  });

  it('moves a task by dragging it to another column and keeps it in place on failure', async () => {
    const pending = deferred<Task>();
    const setTaskStatus = vi
      .fn()
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(makeTask({ status: 'TODO', updatedAt: T0 + 20 }));
    const api = makeApi({
      listTasks: vi.fn().mockResolvedValue([makeTask({ status: 'BACKLOG' })]),
      setTaskStatus,
    });
    await renderLoaded(api);

    fireEvent.dragStart(screen.getByRole('article', { name: 'Alpha task' }));
    fireEvent.dragOver(columnFor('BACKLOG'));
    fireEvent.drop(columnFor('BACKLOG'));
    expect(setTaskStatus).not.toHaveBeenCalled();

    fireEvent.dragStart(screen.getByRole('article', { name: 'Alpha task' }));
    fireEvent.dragOver(columnFor('TODO'));
    fireEvent.drop(columnFor('TODO'));
    expect(setTaskStatus).toHaveBeenCalledWith('task-1', 'TODO');
    expect(
      within(columnFor('BACKLOG')).getByRole('article', { name: 'Alpha task' }).getAttribute('aria-busy'),
    ).toBe('true');
    expect(within(columnFor('BACKLOG')).getByText('正在保存状态…')).toBeTruthy();

    await act(async () => {
      pending.reject(new Error('状态保存失败'));
    });
    const failedCard = within(columnFor('BACKLOG')).getByRole('article', { name: 'Alpha task' });
    expect(failedCard.getAttribute('aria-busy')).toBe('false');
    expect((await within(failedCard).findByRole('alert')).textContent).toContain(
      '移动失败：状态保存失败',
    );
    expect(within(columnFor('TODO')).queryByRole('article', { name: 'Alpha task' })).toBeNull();

    fireEvent.dragStart(failedCard);
    fireEvent.dragOver(columnFor('TODO'));
    fireEvent.drop(columnFor('TODO'));
    await waitFor(() =>
      expect(within(columnFor('TODO')).getByRole('article', { name: 'Alpha task' })).toBeTruthy(),
    );
    expect(setTaskStatus).toHaveBeenCalledTimes(2);
  });

  it('moves focus into the drawer, keeps Tab inside, closes on Escape and restores the trigger focus', async () => {
    const api = makeApi({ listTasks: vi.fn().mockResolvedValue([makeTask()]) });
    await renderLoaded(api);
    const trigger = screen.getByRole('button', { name: '打开 Task 详情：Alpha task' });
    trigger.focus();
    fireEvent.click(trigger);
    const drawer = screen.getByRole('dialog', { name: '任务详情：Alpha task' });
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(drawer).getByRole('button', { name: '关闭任务详情' }),
      ),
    );
    fireEvent.keyDown(window, { key: 'Tab', shiftKey: true });
    expect(drawer.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(trigger);
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(trigger);
  });

  it('accepts a drop in the gap between columns by resolving the nearest column from pointer x', async () => {
    const setTaskStatus = vi.fn().mockResolvedValue(makeTask({ status: 'TODO', updatedAt: T0 + 20 }));
    const api = makeApi({ listTasks: vi.fn().mockResolvedValue([makeTask()]), setTaskStatus });
    await renderLoaded(api);
    const board = screen.getByRole('region', { name: 'Task 看板' });
    const columns = STATUSES.map((status) => columnFor(status));
    const original = HTMLElement.prototype.getBoundingClientRect;
    const spy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const index = columns.indexOf(this);
      if (index < 0) return original.call(this);
      const left = index * 276;
      return {
        x: left,
        y: 0,
        left,
        top: 0,
        right: left + 260,
        bottom: 420,
        width: 260,
        height: 420,
        toJSON() {},
      } as DOMRect;
    });
    try {
      fireEvent.dragStart(screen.getByRole('article', { name: 'Alpha task' }));
      // 270px is inside the 16px gap: 10px from BACKLOG's right edge and 6px from TODO's left.
      const enter = fireBoardDragPointerEvent(board, 'dragenter', 270, 250);
      expect(enter.defaultPrevented).toBe(true);
      fireBoardDragPointerEvent(board, 'dragover', 270, 250);
      expect(columnFor('TODO').classList.contains('is-drop-target')).toBe(true);
      fireBoardDragPointerEvent(board, 'drop', 270, 250);
    } finally {
      spy.mockRestore();
    }
    expect(setTaskStatus).toHaveBeenCalledTimes(1);
    expect(setTaskStatus).toHaveBeenCalledWith('task-1', 'TODO');
  });

  it('accepts a drop on blank board area below an empty column, not only inside the short column box', async () => {
    const setTaskStatus = vi.fn().mockResolvedValue(makeTask({ status: 'TODO', updatedAt: T0 + 20 }));
    const api = makeApi({ listTasks: vi.fn().mockResolvedValue([makeTask()]), setTaskStatus });
    await renderLoaded(api);
    const board = screen.getByRole('region', { name: 'Task 看板' });
    const columns = STATUSES.map((status) => columnFor(status));
    const original = HTMLElement.prototype.getBoundingClientRect;
    const spy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const index = columns.indexOf(this);
      if (index < 0) return original.call(this);
      const left = index * 276;
      return {
        x: left,
        y: 0,
        left,
        top: 0,
        right: left + 260,
        bottom: 420,
        width: 260,
        height: 420,
        toJSON() {},
      } as DOMRect;
    });
    try {
      fireEvent.dragStart(screen.getByRole('article', { name: 'Alpha task' }));
      // The TODO column is empty and visually short before the fix; this point is over the
      // board's blank area underneath it, horizontally aligned with TODO's center.
      const enter = fireBoardDragPointerEvent(board, 'dragenter', 406, 560);
      expect(enter.defaultPrevented).toBe(true);
      fireBoardDragPointerEvent(board, 'dragover', 406, 560);
      expect(columnFor('TODO').classList.contains('is-drop-target')).toBe(true);
      fireBoardDragPointerEvent(board, 'drop', 406, 560);
    } finally {
      spy.mockRestore();
    }
    expect(setTaskStatus).toHaveBeenCalledTimes(1);
    expect(setTaskStatus).toHaveBeenCalledWith('task-1', 'TODO');
  });

  it('uses the whole task card as the drag image with the pointer offset and keeps the transfer id', async () => {
    const api = makeApi({ listTasks: vi.fn().mockResolvedValue([makeTask()]) });
    await renderLoaded(api);
    const card = screen.getByRole('article', { name: 'Alpha task' });
    const open = within(card).getByRole('button', { name: '打开 Task 详情：Alpha task' });
    vi.spyOn(card, 'getBoundingClientRect').mockReturnValue({
      x: 100,
      y: 50,
      left: 100,
      top: 50,
      right: 340,
      bottom: 120,
      width: 240,
      height: 70,
      toJSON() {},
    } as DOMRect);
    const setDragImage = vi.fn();
    const setData = vi.fn();
    const dataTransfer = {
      effectAllowed: 'none',
      setDragImage,
      setData,
      getData: vi.fn(),
    } as unknown as DataTransfer;

    fireBoardDragPointerEvent(open, 'dragstart', 160, 74, dataTransfer);

    expect(setDragImage).toHaveBeenCalledWith(card, 60, 24);
    expect(setData).toHaveBeenCalledWith('text/plain', 'task-1');
    expect(card.classList.contains('is-dragging')).toBe(true);
  });

  it('leaves drag auto-scroll to the browser and does not add a second programmatic scroll', async () => {
    const api = makeApi({ listTasks: vi.fn().mockResolvedValue([makeTask()]) });
    await renderLoaded(api);
    const board = screen.getByRole('region', { name: 'Task 看板' });
    const card = screen.getByRole('article', { name: 'Alpha task' });
    const scroller = document.querySelector('.task-board-scroll') as HTMLDivElement;
    Object.defineProperty(scroller, 'clientWidth', { value: 400, configurable: true });
    Object.defineProperty(scroller, 'scrollWidth', { value: 1200, configurable: true });
    const original = HTMLElement.prototype.getBoundingClientRect;
    const spy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this === scroller) {
        return { x: 0, y: 0, left: 0, top: 0, right: 400, bottom: 300, width: 400, height: 300, toJSON() {} } as DOMRect;
      }
      return original.call(this);
    });
    try {
      scroller.scrollLeft = 400;
      fireEvent.dragStart(card);
      fireBoardDragPointerEvent(board, 'dragover', 390, 150);
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(scroller.scrollLeft).toBe(400);
      fireEvent.dragEnd(card);
    } finally {
      spy.mockRestore();
    }
  });

  it('resolves the target from pointer x as the board scrolls and ignores a stale drop target', async () => {
    const setTaskStatus = vi.fn().mockResolvedValue(makeTask({ status: 'IN_PROGRESS', updatedAt: T0 + 20 }));
    const api = makeApi({ listTasks: vi.fn().mockResolvedValue([makeTask()]), setTaskStatus });
    await renderLoaded(api);
    const board = screen.getByRole('region', { name: 'Task 看板' });
    const card = screen.getByRole('article', { name: 'Alpha task' });
    const scroller = document.querySelector('.task-board-scroll') as HTMLDivElement;
    const columns = STATUSES.map((status) => columnFor(status));
    Object.defineProperty(scroller, 'clientWidth', { value: 400, configurable: true });
    Object.defineProperty(scroller, 'scrollWidth', { value: 1200, configurable: true });
    const original = HTMLElement.prototype.getBoundingClientRect;
    const spy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this === scroller) {
        return { x: 0, y: 0, left: 0, top: 0, right: 400, bottom: 300, width: 400, height: 300, toJSON() {} } as DOMRect;
      }
      const index = columns.indexOf(this);
      if (index >= 0) {
        const left = index * 276 - scroller.scrollLeft;
        return { x: left, y: 0, left, top: 0, right: left + 260, bottom: 300, width: 260, height: 300, toJSON() {} } as DOMRect;
      }
      return original.call(this);
    });
    try {
      fireEvent.dragStart(card);
      fireBoardDragPointerEvent(board, 'dragover', 400, 100);
      expect(columnFor('TODO').classList.contains('is-drop-target')).toBe(true);

      // Simulate native drag auto-scroll moving the columns under a stationary pointer.
      scroller.scrollLeft = 276;
      fireEvent.scroll(scroller);
      expect(columnFor('IN_PROGRESS').classList.contains('is-drop-target')).toBe(true);
      expect(columnFor('TODO').classList.contains('is-drop-target')).toBe(false);

      // Browsers can deliver drop to the previously accepted column after scrolling; the
      // pointer x under the visible columns is the authoritative target.
      fireBoardDragPointerEvent(columnFor('TODO'), 'drop', 400, 100);
    } finally {
      spy.mockRestore();
    }
    expect(setTaskStatus).toHaveBeenCalledTimes(1);
    expect(setTaskStatus).toHaveBeenCalledWith('task-1', 'IN_PROGRESS');
  });
});

describe('Tasks filter dropdown focus styling (0051)', () => {
  it('uses one focus ring on the filter frame and does not outline the native select too', () => {
    const css = stylesCss.replace(/\s+/g, ' ');
    // The rounded frame already becomes outlined via :focus-within when the select is focused.
    // A second focus-visible outline directly on the select produces a double blue border.
    expect(css).toMatch(/\.task-filter:focus-within\s*\{[^}]*outline:\s*2px solid var\(--ds-accent-hover\)/);
    expect(css).toMatch(
      /\.tasks-index-page \.task-filter select:focus-visible\s*\{[^}]*outline:\s*(?:0|none)/,
    );
  });
});

describe('Task soft delete, restore and history preservation (0008)', () => {
  it('soft-deletes only after confirmation, removes the card and updates active counts', async () => {
    const doneTask = makeTask({
      id: 'task-done',
      title: 'Done task',
      status: 'DONE',
      completedAt: T0 + 50,
    });
    const todoTask = makeTask({ id: 'task-todo', title: 'Todo task', status: 'TODO' });
    const backlogTask = makeTask({ id: 'task-backlog', title: 'Backlog task', status: 'BACKLOG' });
    const api = makeStatefulApi([doneTask, todoTask, backlogTask]);
    const view = render(<TasksPage api={api} />);
    await screen.findByRole('region', { name: 'Task 看板' });
    expect(overviewCounts()).toMatchObject({ all: 3, completed: 1 });
    expect(screen.getByRole('button', { name: '已删除 Task…' })).toBeTruthy();

    let dialog = openTaskDelete('Todo task');
    expect(api.deleteTask).not.toHaveBeenCalled();
    expect(dialog.textContent).toContain('Todo task');
    expect(dialog.textContent).toContain('Activity 历史');
    expect(dialog.textContent).toContain('恢复');
    expect(dialog.textContent).toContain('仍保留');
    expect(within(dialog).queryByRole('button', { name: /永久删除|彻底删除|清空/ })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: /取消.*状态|标记取消/ })).toBeNull();

    // Cancel is a real cancel: nothing is called and the card stays.
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.deleteTask).not.toHaveBeenCalled();
    expect(screen.getByRole('article', { name: 'Todo task' })).toBeTruthy();

    dialog = openTaskDelete('Todo task');
    fireEvent.click(within(dialog).getByRole('button', { name: '删除 Task' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.deleteTask).toHaveBeenCalledWith('task-todo');
    expect(screen.queryByRole('article', { name: 'Todo task' })).toBeNull();
    expect(within(columnFor('TODO')).queryAllByRole('article')).toHaveLength(0);
    expect(overviewCounts()).toMatchObject({ all: 2, completed: 1 });
    expect(screen.getByRole('status').textContent).toContain('已删除');
    // Deleting is not a status change: no status/completion mutation or other Task API ran.
    expect(api.setTaskStatus).not.toHaveBeenCalled();
    expect(api.updateTask).not.toHaveBeenCalled();
    expect(api.createTask).not.toHaveBeenCalled();

    // The separate deleted list is the discoverable restore entry.
    fireEvent.click(screen.getByRole('button', { name: '已删除 Task…' }));
    const deletedDialog = await screen.findByRole('dialog', { name: '已删除 Task' });
    expect(await within(deletedDialog).findByText('Todo task')).toBeTruthy();
    expect(within(deletedDialog).getByText('TODO · 待办')).toBeTruthy();
    expect(within(deletedDialog).getByRole('button', { name: '恢复 Task「Todo task」' })).toBeTruthy();
    expect(within(deletedDialog).queryByRole('button', { name: /永久删除|彻底删除|清空/ })).toBeNull();
    fireEvent.click(within(deletedDialog).getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    view.unmount();
  });

  it('keeps the delete confirmation open while pending and retains the Task on failure for retry', async () => {
    const pending = deferred<TaskLifecycleResult>();
    const deleteTask = vi.fn(() => pending.promise);
    const api = makeApi({
      listTasks: vi.fn().mockResolvedValue([makeTask({ id: 'task-1', title: 'Keep on failure' })]),
      deleteTask,
    });
    await renderLoaded(api);

    const dialog = openTaskDelete('Keep on failure');
    fireEvent.click(within(dialog).getByRole('button', { name: '删除 Task' }));
    expect(deleteTask).toHaveBeenCalledWith('task-1');
    const pendingButton = within(dialog).getByRole('button', {
      name: '正在删除…',
    }) as HTMLButtonElement;
    expect(pendingButton.disabled).toBe(true);
    expect(
      (within(dialog).getByRole('button', { name: '取消' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    // Pending cannot be dismissed by Escape or backdrop; the confirmation stays visible.
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.mouseDown(dialog.closest('.ui-modal-layer') as HTMLElement);
    expect(screen.getByRole('dialog', { name: '删除 Task？' })).toBeTruthy();

    await act(async () => {
      pending.reject(new Error('删除暂时失败'));
    });
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain('删除暂时失败');
    expect(screen.getByRole('article', { name: 'Keep on failure' })).toBeTruthy();
    expect(overviewCounts()).toMatchObject({ all: 1, completed: 0 });
    expect(
      (within(dialog).getByRole('button', { name: '删除 Task' }) as HTMLButtonElement).disabled,
    ).toBe(false);

    deleteTask.mockResolvedValueOnce({
      task: makeTask({
        id: 'task-1',
        title: 'Keep on failure',
        updatedAt: T0 + 5,
        deletedAt: T0 + 5,
      }),
      changed: true,
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '删除 Task' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(deleteTask).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('article', { name: 'Keep on failure' })).toBeNull();
    expect(overviewCounts()).toMatchObject({ all: 0, completed: 0 });
  });

  it('opens the deleted-Task entry without navigation and shows honest loading then empty state', async () => {
    const pending = deferred<Task[]>();
    const listDeletedTasks = vi.fn(() => pending.promise);
    const api = makeApi({
      listTasks: vi.fn().mockResolvedValue([makeTask()]),
      listDeletedTasks,
    });
    await renderLoaded(api);

    const entry = screen.getByRole('button', { name: '已删除 Task…' });
    expect(listDeletedTasks).not.toHaveBeenCalled();
    fireEvent.click(entry);
    const dialog = screen.getByRole('dialog', { name: '已删除 Task' });
    expect(within(dialog).getByRole('status').textContent).toContain('正在读取已删除的 Task');
    expect(listDeletedTasks).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('heading', { level: 1, name: 'Tasks' })).toBeTruthy();

    await act(async () => {
      pending.resolve([]);
    });
    await waitFor(() => expect(within(dialog).getByText('没有已删除的 Task')).toBeTruthy());
    expect(dialog.textContent).toContain('恢复');
    expect(dialog.textContent).toContain('历史');
    expect(within(dialog).queryAllByRole('button', { name: /删除/ })).toHaveLength(0);
    expect(within(dialog).queryByRole('button', { name: /清空/ })).toBeNull();
    expect(api.listTasks).toHaveBeenCalledTimes(1);
    expect(api.deleteTask).not.toHaveBeenCalled();
  });

  it('shows a real error with retry for the deleted list, renders metadata and never mixes deleted Tasks into the board', async () => {
    const deletedTask = makeTask({
      id: 'task-deleted',
      title: 'Hidden history',
      status: 'REVIEW',
      priority: 'URGENT',
      dueDate: '2025-06-30',
      projectId: 'project-a',
      updatedAt: T0 + 500,
      deletedAt: T0 + 500,
    });
    const activeTask = makeTask({ id: 'task-active', title: 'Still visible', status: 'TODO' });
    const listDeletedTasks = vi
      .fn()
      .mockRejectedValueOnce(new Error('已删除列表读取失败'))
      .mockResolvedValueOnce([deletedTask])
      .mockResolvedValue([deletedTask]);
    const api = makeApi({
      // listTasks is contractually active-only. Even if a deleted row leaks into the
      // response, the board, columns and counts must still exclude it consistently.
      listTasks: vi.fn().mockResolvedValue([activeTask, deletedTask]),
      listProjects: vi.fn().mockResolvedValue([makeProject()]),
      listDeletedTasks,
    });
    await renderLoaded(api);
    expect(cardTitlesIn('TODO')).toEqual(['Still visible']);
    expect(cardTitlesIn('REVIEW')).toEqual([]);
    expect(screen.queryByRole('article', { name: 'Hidden history' })).toBeNull();
    expect(overviewCounts()).toMatchObject({ all: 1, completed: 0 });

    fireEvent.click(screen.getByRole('button', { name: '已删除 Task…' }));
    let dialog = screen.getByRole('dialog', { name: '已删除 Task' });
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain('已删除列表读取失败');
    expect(within(dialog).getByText('无法读取已删除的 Task')).toBeTruthy();
    // A failed deleted-list read is not an empty list and does not touch the live board.
    expect(screen.queryByRole('article', { name: 'Hidden history' })).toBeNull();
    expect(cardTitlesIn('TODO')).toEqual(['Still visible']);

    fireEvent.click(within(dialog).getByRole('button', { name: '重试' }));
    await within(dialog).findByText('Hidden history');
    expect(listDeletedTasks).toHaveBeenCalledTimes(2);
    expect(within(dialog).getByText('REVIEW · 待评审')).toBeTruthy();
    expect(within(dialog).getByText('URGENT · 紧急')).toBeTruthy();
    expect(within(dialog).getByText('2025-06-30')).toBeTruthy();
    expect(within(dialog).getByText('Project A')).toBeTruthy();
    const deletedTime = within(dialog).getByText(/删除于/);
    expect(deletedTime.querySelector('time')?.getAttribute('dateTime')).toBe(
      new Date(T0 + 500).toISOString(),
    );
    expect(
      within(dialog).getByRole('button', { name: '恢复 Task「Hidden history」' }),
    ).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: /永久删除|彻底删除|清空/ })).toBeNull();

    fireEvent.click(within(dialog).getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // Reopening reads the deleted list again instead of keeping stale list state.
    fireEvent.click(screen.getByRole('button', { name: '已删除 Task…' }));
    dialog = screen.getByRole('dialog', { name: '已删除 Task' });
    await within(dialog).findByText('Hidden history');
    expect(listDeletedTasks).toHaveBeenCalledTimes(3);
  });

  it('restores a deleted Task into its original column and sort position with the same identity', async () => {
    const urgent = makeTask({
      id: 'task-urgent',
      title: 'Urgent existing',
      status: 'BACKLOG',
      priority: 'URGENT',
      createdAt: T0 + 50,
    });
    const restoreMe = makeTask({
      id: 'task-restore',
      title: 'Restore me',
      description: 'Description kept through delete and restore',
      status: 'BACKLOG',
      priority: 'HIGH',
      dueDate: '2024-03-01',
      projectId: 'project-a',
      createdAt: T0 + 100,
      updatedAt: T0 + 100,
    });
    const highEarlier = makeTask({
      id: 'task-high',
      title: 'High earlier',
      status: 'BACKLOG',
      priority: 'HIGH',
      dueDate: '2024-03-01',
      createdAt: T0 + 10,
    });
    const todo = makeTask({ id: 'task-todo', title: 'Todo untouched', status: 'TODO' });
    const api = makeStatefulApi([restoreMe, urgent, highEarlier, todo], [makeProject()]);
    const view = render(<TasksPage api={api} />);
    await screen.findByRole('region', { name: 'Task 看板' });
    expect(cardTitlesIn('BACKLOG')).toEqual(['Urgent existing', 'High earlier', 'Restore me']);

    const confirm = openTaskDelete('Restore me');
    fireEvent.click(within(confirm).getByRole('button', { name: '删除 Task' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(cardTitlesIn('BACKLOG')).toEqual(['Urgent existing', 'High earlier']);
    expect(overviewCounts()).toMatchObject({ all: 3, completed: 0 });

    fireEvent.click(screen.getByRole('button', { name: '已删除 Task…' }));
    const dialog = await screen.findByRole('dialog', { name: '已删除 Task' });
    await within(dialog).findByText('Restore me');
    expect(within(dialog).getByText('BACKLOG · 待整理')).toBeTruthy();
    expect(within(dialog).getByText('HIGH · 高')).toBeTruthy();
    expect(within(dialog).getByText('2024-03-01')).toBeTruthy();
    expect(within(dialog).getByText('Project A')).toBeTruthy();
    const deleteButton = within(dialog).getByRole('button', {
      name: '恢复 Task「Restore me」',
    });
    fireEvent.click(deleteButton);

    await waitFor(() =>
      expect(
        within(dialog).queryByRole('button', { name: '恢复 Task「Restore me」' }),
      ).toBeNull(),
    );
    expect(api.restoreTask).toHaveBeenCalledWith('task-restore');
    expect(api.setTaskStatus).not.toHaveBeenCalled();
    expect(api.createTask).not.toHaveBeenCalled();
    expect(within(dialog).getByText('没有已删除的 Task')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    // The same Task identity returns to BACKLOG in its original priority/date/created order.
    expect(cardTitlesIn('BACKLOG')).toEqual(['Urgent existing', 'High earlier', 'Restore me']);
    const restoredCard = screen.getByRole('article', { name: 'Restore me' });
    expect(restoredCard.getAttribute('data-task-id')).toBe('task-restore');
    expect(restoredCard.closest('section')?.dataset.status).toBe('BACKLOG');
    expect(within(restoredCard).getByText('Description kept through delete and restore')).toBeTruthy();
    expect(within(restoredCard).getByText('已逾期 · 3月1日').getAttribute('dateTime')).toBe('2024-03-01');
    expect(screen.queryByRole('button', { name: '恢复 Task「Restore me」' })).toBeNull();
    expect(overviewCounts()).toMatchObject({ all: 4, completed: 0 });
    expect(screen.getAllByRole('article')).toHaveLength(4);
    expect(document.querySelector('.task-notice')?.textContent).toContain('恢复');

    // Refreshing the app reads the active-only list and still shows the restored Task.
    view.unmount();
    render(<TasksPage api={api} />);
    await screen.findByRole('region', { name: 'Task 看板' });
    expect(cardTitlesIn('BACKLOG')).toEqual(['Urgent existing', 'High earlier', 'Restore me']);
    expect(overviewCounts()).toMatchObject({ all: 4, completed: 0 });
    fireEvent.click(screen.getByRole('button', { name: '已删除 Task…' }));
    const reopenedDialog = await screen.findByRole('dialog', { name: '已删除 Task' });
    await waitFor(() =>
      expect(within(reopenedDialog).getByText('没有已删除的 Task')).toBeTruthy(),
    );
  });

  it('retains a deleted Task while restore is pending or fails and restores it on retry', async () => {
    const pendingRestore = deferred<TaskLifecycleResult>();
    const activeTask = makeTask({
      id: 'task-1',
      title: 'Restore on retry',
      status: 'REVIEW',
      priority: 'HIGH',
    });
    const deletedTask = makeTask({
      id: 'task-1',
      title: 'Restore on retry',
      status: 'REVIEW',
      priority: 'HIGH',
      updatedAt: T0 + 100,
      deletedAt: T0 + 100,
    });
    const restoreTask = vi.fn(() => pendingRestore.promise);
    const api = makeApi({
      listTasks: vi.fn().mockResolvedValue([]),
      listDeletedTasks: vi.fn().mockResolvedValue([deletedTask]),
      restoreTask,
    });
    await renderLoaded(api);

    fireEvent.click(screen.getByRole('button', { name: '已删除 Task…' }));
    const dialog = await screen.findByRole('dialog', { name: '已删除 Task' });
    await within(dialog).findByText('Restore on retry');
    fireEvent.click(within(dialog).getByRole('button', { name: '恢复 Task「Restore on retry」' }));
    expect(restoreTask).toHaveBeenCalledWith('task-1');
    const pendingButton = within(dialog).getByRole('button', {
      name: '正在恢复 Task「Restore on retry」',
    }) as HTMLButtonElement;
    expect(pendingButton.disabled).toBe(true);
    expect(pendingButton.textContent).toContain('正在恢复');
    expect(within(dialog).getByText('Restore on retry')).toBeTruthy();
    // Pending restore keeps the deleted row and the panel open on Escape/backdrop.
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.mouseDown(dialog.closest('.ui-modal-layer') as HTMLElement);
    expect(screen.getByRole('dialog', { name: '已删除 Task' })).toBeTruthy();

    await act(async () => {
      pendingRestore.reject(new Error('恢复暂时失败'));
    });
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain('恢复暂时失败');
    expect(within(dialog).getByText('Restore on retry')).toBeTruthy();
    expect(
      within(dialog).getByRole('button', { name: '恢复 Task「Restore on retry」' }),
    ).toBeTruthy();
    expect(screen.queryByRole('article', { name: 'Restore on retry' })).toBeNull();
    expect(overviewCounts()).toMatchObject({ all: 0, completed: 0 });

    restoreTask.mockResolvedValueOnce({
      task: { ...activeTask, updatedAt: T0 + 200 },
      changed: true,
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '恢复 Task「Restore on retry」' }));
    await waitFor(() => expect(within(dialog).queryByText('Restore on retry')).toBeNull());
    expect(restoreTask).toHaveBeenCalledTimes(2);
    const restoredCard = within(columnFor('REVIEW')).getByRole('article', {
      name: 'Restore on retry',
    });
    expect(restoredCard.getAttribute('data-task-id')).toBe('task-1');
    expect(overviewCounts()).toMatchObject({ all: 1, completed: 0 });
    expect(within(dialog).getByText('没有已删除的 Task')).toBeTruthy();
    expect(within(dialog).queryByRole('alert')).toBeNull();

    fireEvent.click(within(dialog).getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});
