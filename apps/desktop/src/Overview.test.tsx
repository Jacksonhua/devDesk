import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  ActivityEvent,
  DesktopApi,
  GitHubConnection,
  GitSnapshot,
  Project,
  ProjectPath,
  Task,
} from './api';
import { localDateKey } from './pages/activityModel';
import OverviewPage from './pages/OverviewPage';
import { isoDateTime, localTimestamp } from './pages/projectFormat';

const NOW_MS = new Date(2026, 11, 19, 12, 0, 0, 0).getTime();
const TODAY_KEY = localDateKey(NOW_MS);
const HOUR = 3_600_000;
const MINUTE = 60_000;

type OverviewReads = Pick<
  DesktopApi,
  'listProjects' | 'listTasks' | 'listActivityEvents' | 'getGitHubConnection'
>;

const disconnected: GitHubConnection = {
  state: 'DISCONNECTED',
  connectedAt: null,
  accessExpiresAt: null,
  refreshExpiresAt: null,
  lastRefreshedAt: null,
  lastError: null,
  needsRefresh: false,
};

const connected: GitHubConnection = {
  ...disconnected,
  state: 'CONNECTED',
  connectedAt: NOW_MS - 5 * HOUR,
};

function makeApi(overrides: Partial<OverviewReads> = {}): DesktopApi {
  return {
    listProjects: vi.fn().mockResolvedValue([]),
    listTasks: vi.fn().mockResolvedValue([]),
    listActivityEvents: vi.fn().mockResolvedValue([]),
    getGitHubConnection: vi.fn().mockResolvedValue(disconnected),
    ...overrides,
  } as unknown as DesktopApi;
}

function renderOverview(api: DesktopApi) {
  return render(
    <MemoryRouter initialEntries={['/overview']}>
      <OverviewPage api={api} />
    </MemoryRouter>,
  );
}

function flat(element: Element): string {
  return (element.textContent ?? '').replace(/\s+/g, ' ').trim();
}

function snapshot(committedAt: number | null, observedAt: number, subject = 'commit subject'): GitSnapshot {
  return {
    head: { kind: 'branch', name: 'main', unborn: false, oid: 'a'.repeat(40) },
    workingTree: { clean: true, staged: 0, modified: 0, untracked: 0, conflicted: 0 },
    recentCommit:
      committedAt === null
        ? null
        : { hash: 'a'.repeat(40), subject, committedAt },
    remotes: [],
    observedAt,
  };
}

function makePath(overrides: Partial<ProjectPath> = {}): ProjectPath {
  return {
    id: 'path-1',
    rootPath: 'C:\\work\\project',
    canonicalPathHash: 'hash',
    kind: 'git',
    isPrimary: true,
    lastScannedAt: null,
    lastVerifiedAt: null,
    availability: 'available',
    availabilityIssue: null,
    snapshot: null,
    ...overrides,
  };
}

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: 'p1',
    name: 'Alpha',
    description: null,
    status: 'active',
    mergedIntoProjectId: null,
    createdAt: NOW_MS - 100 * HOUR,
    updatedAt: NOW_MS - 100 * HOUR,
    paths: [],
    repos: [],
    repoCandidates: [],
    ...overrides,
  };
}

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 't1',
    title: 'Task',
    description: null,
    status: 'TODO',
    priority: null,
    dueDate: null,
    projectId: null,
    createdAt: NOW_MS - 2 * HOUR,
    updatedAt: NOW_MS - 2 * HOUR,
    completedAt: null,
    deletedAt: null,
    ...overrides,
  };
}

function makeEvent(overrides: Partial<ActivityEvent> = {}): ActivityEvent {
  return {
    id: 'e1',
    projectId: null,
    sourceType: 'TASK',
    sourceId: 'task-1',
    eventType: 'TASK_CREATED',
    title: 'Ship overview',
    description: null,
    payloadJson: '{"status":"IN_PROGRESS"}',
    occurredAt: NOW_MS - 30 * MINUTE,
    collectedAt: NOW_MS - 29 * MINUTE,
    timeSource: 'user_operation',
    isBackfilled: false,
    dedupeKey: null,
    ...overrides,
  };
}

const COMMIT_AT = NOW_MS - 2 * HOUR;
const BETA_EVENT_AT = NOW_MS - 40 * MINUTE;
const GAMMA_VERIFIED_AT = NOW_MS - 4 * HOUR;
const BACKFILL_AT = new Date(2026, 10, 20, 9, 0, 0, 0).getTime();
const BACKFILL_COLLECTED = NOW_MS - 10 * MINUTE;
const UNKNOWN_COLLECTED = NOW_MS - 5 * MINUTE;

function populatedProjects(): Project[] {
  return [
    makeProject({
      id: 'p1',
      name: 'Alpha',
      paths: [
        makePath({
          id: 'alpha-path',
          snapshot: snapshot(COMMIT_AT, NOW_MS - HOUR, 'Add overview model'),
          lastScannedAt: NOW_MS - HOUR,
        }),
      ],
    }),
    makeProject({
      id: 'p2',
      name: 'Beta',
      paths: [
        makePath({
          id: 'beta-path',
          lastScannedAt: NOW_MS - 3 * HOUR,
          lastVerifiedAt: NOW_MS - 3 * HOUR,
        }),
      ],
    }),
    makeProject({
      id: 'p3',
      name: 'Gamma',
      paths: [
        makePath({
          id: 'gamma-path',
          kind: 'nonGit',
          snapshot: null,
          lastVerifiedAt: GAMMA_VERIFIED_AT,
        }),
      ],
    }),
    makeProject({
      id: 'p-archived',
      name: 'Old project',
      status: 'archived',
      paths: [makePath({ id: 'old-path', snapshot: snapshot(NOW_MS - 20 * MINUTE, NOW_MS - MINUTE) })],
    }),
    makeProject({
      id: 'p-unavailable',
      name: 'Lost project',
      paths: [
        makePath({
          id: 'lost-path',
          availability: 'unavailable',
          snapshot: snapshot(NOW_MS - 10 * MINUTE, NOW_MS - 10 * MINUTE, 'Retained old snapshot'),
          lastScannedAt: NOW_MS - 10 * MINUTE,
        }),
      ],
    }),
    makeProject({
      id: 'p-no-evidence',
      name: 'Fresh project',
      paths: [makePath({ id: 'fresh-path' })],
    }),
  ];
}

function populatedTasks(): Task[] {
  return [
    makeTask({
      id: 't1',
      title: 'Ship overview',
      status: 'IN_PROGRESS',
      priority: 'HIGH',
      dueDate: TODAY_KEY,
      createdAt: NOW_MS - 3 * HOUR,
    }),
    makeTask({ id: 't2', title: 'Review copy', status: 'TODO', createdAt: NOW_MS - HOUR }),
    makeTask({ id: 't3', title: 'Old backlog', status: 'BACKLOG', createdAt: NOW_MS - 72 * HOUR }),
    makeTask({
      id: 't4',
      title: 'Done yesterday',
      status: 'DONE',
      createdAt: NOW_MS - 72 * HOUR,
      completedAt: NOW_MS - 24 * HOUR,
    }),
  ];
}

function populatedEvents(): ActivityEvent[] {
  return [
    makeEvent({
      id: 'e1',
      title: 'Ship overview',
      occurredAt: NOW_MS - 30 * MINUTE,
      collectedAt: NOW_MS - 29 * MINUTE,
      payloadJson: '{"status":"IN_PROGRESS"}',
    }),
    makeEvent({
      id: 'e4',
      projectId: 'p2',
      title: 'Beta task',
      eventType: 'TASK_STATUS_CHANGED',
      payloadJson: '{"fromStatus":"TODO","toStatus":"DONE"}',
      occurredAt: BETA_EVENT_AT,
      collectedAt: NOW_MS - 39 * MINUTE,
    }),
    makeEvent({
      id: 'e2',
      sourceType: 'GIT',
      sourceId: 'b'.repeat(40),
      eventType: 'GIT_COMMIT_CREATED',
      title: 'Initial commit',
      description: null,
      payloadJson: null,
      occurredAt: BACKFILL_AT,
      collectedAt: BACKFILL_COLLECTED,
      timeSource: 'git_commit_committer',
      isBackfilled: true,
    }),
    makeEvent({
      id: 'e3',
      sourceType: 'GITHUB',
      sourceId: 'issue-1',
      eventType: 'GITHUB_ISSUE_UPDATED',
      title: 'Issue detected without time',
      payloadJson: null,
      occurredAt: null,
      collectedAt: UNKNOWN_COLLECTED,
      timeSource: null,
    }),
  ];
}

function makePopulatedApi(overrides: Partial<OverviewReads> = {}): DesktopApi {
  return makeApi({
    listProjects: vi.fn().mockResolvedValue(populatedProjects()),
    listTasks: vi.fn().mockResolvedValue(populatedTasks()),
    listActivityEvents: vi.fn().mockResolvedValue(populatedEvents()),
    getGitHubConnection: vi.fn().mockResolvedValue(connected),
    ...overrides,
  });
}

let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  // Fake only Date so React Testing Library keeps real timers. “Today” is 2026-12-19 local.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW_MS);
  consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  expect(consoleErrorSpy).not.toHaveBeenCalled();
  consoleErrorSpy.mockRestore();
  vi.useRealTimers();
});

describe('Overview page — populated real-data dashboard', () => {
  it('loads from the four typed reads, shows loading states first, then real Tasks, Projects, Activity and GitHub', async () => {
    const api = makePopulatedApi();
    renderOverview(api);

    expect(screen.getByRole('heading', { level: 1, name: 'Overview' })).toBeTruthy();
    const refresh = screen.getByRole('button', { name: '刷新 Overview' }) as HTMLButtonElement;
    expect(refresh.disabled).toBe(true);
    for (const title of [
      '正在读取 Tasks…',
      '正在读取 Projects…',
      '正在读取 Activity…',
      '正在读取 GitHub 状态…',
    ]) {
      expect(screen.getByText(title)).toBeTruthy();
    }
    expect(screen.getByText('正在读取本地数据…')).toBeTruthy();

    await screen.findByRole('link', { name: 'Alpha' });

    expect(screen.queryByText('正在读取 Tasks…')).toBeNull();
    expect(screen.queryByText('正在读取 Projects…')).toBeNull();
    expect(screen.queryByText('正在读取 Activity…')).toBeNull();
    expect(screen.queryByText('正在读取 GitHub 状态…')).toBeNull();
    expect(screen.getByRole('button', { name: '刷新 Overview' })).toBe(refresh);
    expect(refresh.disabled).toBe(false);
    expect(flat(screen.getByText(/本次读取完成于/))).toContain(localTimestamp(NOW_MS));
    expect(screen.queryByText('正在读取本地数据…')).toBeNull();

    // --- one read of each source only, and nothing else on the API stub exists to call ---
    expect(api.listProjects).toHaveBeenCalledOnce();
    expect(api.listTasks).toHaveBeenCalledOnce();
    expect(api.listActivityEvents).toHaveBeenCalledOnce();
    expect(api.getGitHubConnection).toHaveBeenCalledOnce();

    // --- Today Task + real six-status distribution ---
    const tasksRegion = screen.getByRole('region', { name: '今日 Task' });
    expect(flat(tasksRegion)).toContain('今日 2 个 · 全部未删除 Task 4 个');
    expect(flat(tasksRegion)).toContain('今天到期 · 2026-12-19');
    expect(within(tasksRegion).getByText('Ship overview')).toBeTruthy();
    expect(within(tasksRegion).getByText('IN_PROGRESS · 进行中')).toBeTruthy();
    expect(within(tasksRegion).getByText('HIGH')).toBeTruthy();
    expect(within(tasksRegion).getByText('Review copy')).toBeTruthy();
    expect(within(tasksRegion).getAllByText('今天创建')).toHaveLength(2);
    const todayList = within(tasksRegion).getByRole('list', { name: '今日 Task' });
    const todayItems = within(todayList).getAllByRole('listitem');
    expect(todayItems).toHaveLength(2);
    expect(flat(todayItems[0])).toContain('Ship overview');
    expect(flat(todayItems[1])).toContain('Review copy');

    const distribution = within(tasksRegion).getByRole('list', {
      name: '全部未删除 Task 状态分布',
    });
    for (const [label, count] of [
      ['BACKLOG · 待整理', 1],
      ['TODO · 待办', 1],
      ['IN_PROGRESS · 进行中', 1],
      ['REVIEW · 待评审', 0],
      ['DONE · 已完成', 1],
      ['CANCELLED · 已取消', 0],
    ] as const) {
      expect(
        within(distribution).getByRole('listitem', { name: `${label}：${count} 个` }),
      ).toBeTruthy();
    }
    // The distribution covers every live Task, but only today's matching Tasks are listed.
    expect(within(tasksRegion).queryByText('Old backlog')).toBeNull();
    expect(within(tasksRegion).queryByText('Done yesterday')).toBeNull();

    // --- Recent Projects: active + available with evidence only, ranked, with excluded counts ---
    const projectsRegion = screen.getByRole('region', { name: '最近项目' });
    const projectList = within(projectsRegion).getByRole('list', { name: '最近项目' });
    const projectItems = within(projectList).getAllByRole('listitem');
    expect(projectItems).toHaveLength(3);
    expect(flat(projectItems[0])).toContain('Beta');
    expect(flat(projectItems[0])).toContain('最近活动');
    expect(flat(projectItems[0])).toContain('状态变更「Beta task」');
    expect(flat(projectItems[1])).toContain('Alpha');
    expect(flat(projectItems[1])).toContain('最近提交');
    expect(flat(projectItems[1])).toContain('Add overview model');
    expect(flat(projectItems[1])).toContain('a'.repeat(40).slice(0, 7));
    expect(flat(projectItems[1])).toContain(localTimestamp(COMMIT_AT));
    expect(flat(projectItems[2])).toContain('Gamma');
    expect(flat(projectItems[2])).toContain('最近确认');
    expect(flat(projectItems[2])).toContain(localTimestamp(GAMMA_VERIFIED_AT));
    expect(within(projectsRegion).getByRole('link', { name: 'Alpha' }).getAttribute('href')).toBe(
      '/projects/p1',
    );
    expect(flat(projectsRegion)).toContain('已确认 Project 6 个 · 符合条件 3 个 · 显示 3 个');
    expect(flat(projectsRegion)).toContain('已排除：已归档 1 · 无可访问路径 1 · 暂无活动证据 1');
    for (const hidden of ['Old project', 'Lost project', 'Fresh project', 'Retained old snapshot']) {
      expect(projectsRegion.textContent).not.toContain(hidden);
    }

    // --- Recent Activity: known/unknown separated, backfill and both times preserved ---
    const activityRegion = screen.getByRole('region', { name: '最近活动' });
    expect(flat(activityRegion)).toContain(
      '已确认发生 3 条 · 发生时间未知（仅检测到）1 条',
    );
    const knownList = within(activityRegion).getByRole('list', {
      name: '已确认发生时间的最近活动',
    });
    const knownItems = within(knownList).getAllByRole('listitem');
    expect(knownItems.map((item) => item.getAttribute('data-event-id'))).toEqual([
      'e1',
      'e4',
      'e2',
    ]);
    expect(flat(knownItems[0])).toContain('创建 Task「Ship overview」');
    expect(flat(knownItems[0])).toContain('初始状态：IN_PROGRESS · 进行中');
    expect(flat(knownItems[0])).toContain('TASK');
    expect(flat(knownItems[0])).toContain(`发生 ${localTimestamp(NOW_MS - 30 * MINUTE)}`);
    expect(flat(knownItems[0])).toContain(`确认 ${localTimestamp(NOW_MS - 29 * MINUTE)}`);
    expect(knownItems[0].querySelector('time[datetime="' + isoDateTime(NOW_MS - 30 * MINUTE) + '"]')).toBeTruthy();
    expect(flat(knownItems[2])).toContain('历史回填');
    expect(flat(knownItems[2])).toContain('提交「Initial commit」');
    expect(flat(knownItems[2])).toContain('不代表 DevDesk 刚刚观察到它');
    expect(flat(knownItems[2])).toContain(`发生 ${localTimestamp(BACKFILL_AT)}`);
    expect(flat(knownItems[2])).toContain(`确认 ${localTimestamp(BACKFILL_COLLECTED)}`);

    const unknownList = within(activityRegion).getByRole('list', {
      name: '发生时间未知的 Activity',
    });
    const unknownItems = within(unknownList).getAllByRole('listitem');
    expect(unknownItems.map((item) => item.getAttribute('data-event-id'))).toEqual(['e3']);
    expect(flat(unknownItems[0])).toContain('Issue detected without time');
    expect(flat(unknownItems[0])).toContain('发生时间未知 · 仅检测到');
    expect(flat(unknownItems[0])).toContain(`仅检测到 ${localTimestamp(UNKNOWN_COLLECTED)}`);
    expect(flat(unknownItems[0])).not.toContain(' 发生 ');
    expect(unknownItems[0].querySelector('time')?.getAttribute('datetime')).toBe(
      isoDateTime(UNKNOWN_COLLECTED),
    );
    // The unknown observation is not duplicated into the known-occurrence list.
    expect(within(knownList).queryByText(/Issue detected without time/)).toBeNull();

    // --- honest GitHub connection status and Agent unavailable state ---
    const githubRegion = screen.getByRole('region', { name: 'GitHub' });
    expect(flat(githubRegion)).toContain('GitHub 已连接');
    expect(within(githubRegion).getByText('已连接')).toBeTruthy();
    expect(within(githubRegion).getByRole('link', { name: '查看 GitHub' }).getAttribute('href')).toBe(
      '/github',
    );
    const agentRegion = screen.getByRole('region', { name: 'Agent 会话' });
    expect(within(agentRegion).getByText('尚未接入 Agent 数据')).toBeTruthy();
    expect(flat(agentRegion)).toContain('没有 Session、状态、活动或指标可显示');
    expect(within(agentRegion).getByRole('link', { name: '查看 Agents' }).getAttribute('href')).toBe(
      '/agents',
    );

    // --- Needs Attention is a clearly labeled reserved container only ---
    const attention = screen.getByRole('region', { name: 'Needs Attention' });
    expect(within(attention).getByRole('heading', { level: 2, name: 'Needs Attention' })).toBeTruthy();
    expect(flat(attention)).toContain('预留位 · 尚未启用');
    expect(flat(attention)).toContain('不计算、不显示任何待关注项目或数量');
    expect(within(attention).queryAllByRole('listitem')).toHaveLength(0);
    expect(within(attention).queryAllByRole('button')).toHaveLength(0);
  });

  it('shows actionable empty states for no Projects, Tasks, Activity, GitHub and Agent (no fake zeros)', async () => {
    renderOverview(makeApi());

    await screen.findByText('还没有 Task');

    const tasksRegion = screen.getByRole('region', { name: '今日 Task' });
    expect(within(tasksRegion).getByText('还没有 Task')).toBeTruthy();
    expect(within(tasksRegion).getByRole('link', { name: '前往 Tasks 创建' }).getAttribute('href')).toBe(
      '/tasks',
    );
    // A successful empty read may show real zero totals; it must not invent a distribution.
    expect(flat(tasksRegion)).toContain('今日 0 个 · 全部未删除 Task 0 个');
    expect(tasksRegion.querySelector('.overview-distribution')).toBeNull();

    const projectsRegion = screen.getByRole('region', { name: '最近项目' });
    expect(within(projectsRegion).getByText('还没有已确认的 Project')).toBeTruthy();
    expect(within(projectsRegion).getByRole('link', { name: '前往 Projects' }).getAttribute('href')).toBe(
      '/projects',
    );

    const activityRegion = screen.getByRole('region', { name: '最近活动' });
    expect(within(activityRegion).getByText('还没有 Activity 记录')).toBeTruthy();
    expect(within(activityRegion).getByRole('link', { name: '打开 Activity' }).getAttribute('href')).toBe(
      '/activity',
    );

    const githubRegion = screen.getByRole('region', { name: 'GitHub' });
    expect(flat(githubRegion)).toContain('GitHub 尚未连接');
    expect(within(githubRegion).getByText('未连接')).toBeTruthy();
    expect(within(githubRegion).getByRole('link', { name: '前往 GitHub 连接' }).getAttribute('href')).toBe(
      '/github',
    );
    expect(flat(githubRegion)).toContain('只读同步所选仓库');

    const agentRegion = screen.getByRole('region', { name: 'Agent 会话' });
    expect(within(agentRegion).getByText('尚未接入 Agent 数据')).toBeTruthy();

    const attention = screen.getByRole('region', { name: 'Needs Attention' });
    expect(flat(attention)).toContain('不计算、不显示任何待关注项目或数量');
    expect(within(attention).queryAllByRole('listitem')).toHaveLength(0);
  });

  it('keeps the real status distribution and an action when there are live Tasks but none today', async () => {
    const oldDone = makeTask({
      id: 'old-done',
      title: 'Finished earlier',
      status: 'DONE',
      createdAt: NOW_MS - 72 * HOUR,
      completedAt: NOW_MS - 24 * HOUR,
    });
    const api = makeApi({ listTasks: vi.fn().mockResolvedValue([oldDone]) });
    renderOverview(api);

    const tasksRegion = screen.getByRole('region', { name: '今日 Task' });
    expect(await within(tasksRegion).findByText('今天没有到期或新建的 Task')).toBeTruthy();
    expect(flat(tasksRegion)).toContain('今日 0 个 · 全部未删除 Task 1 个');
    expect(
      within(tasksRegion).getByRole('listitem', { name: 'DONE · 已完成：1 个' }),
    ).toBeTruthy();
    expect(
      within(tasksRegion).getByRole('listitem', { name: 'BACKLOG · 待整理：0 个' }),
    ).toBeTruthy();
    expect(within(tasksRegion).getByRole('link', { name: '查看全部 Tasks' }).getAttribute('href')).toBe(
      '/tasks',
    );
    expect(within(tasksRegion).queryByRole('list', { name: '今日 Task' })).toBeNull();
  });

  it('is a semantic, keyboard-focusable page: one h1, named regions, native controls and text-backed state', async () => {
    renderOverview(makePopulatedApi());
    await screen.findByRole('link', { name: 'Alpha' });

    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    for (const name of [
      'Needs Attention',
      '今日 Task',
      '最近项目',
      '最近活动',
      'GitHub',
      'Agent 会话',
    ]) {
      expect(screen.getByRole('region', { name })).toBeTruthy();
    }
    const refresh = screen.getByRole('button', { name: '刷新 Overview' });
    refresh.focus();
    expect(document.activeElement).toBe(refresh);
    for (const link of screen.getAllByRole('link')) {
      expect(link.getAttribute('href')).toBeTruthy();
    }
    // State is always carried by text, not color alone.
    expect(within(screen.getByRole('region', { name: 'GitHub' })).getByText('已连接')).toBeTruthy();
    expect(screen.getAllByText('历史回填').length).toBeGreaterThan(0);
    expect(screen.getAllByText('发生时间未知 · 仅检测到').length).toBeGreaterThan(0);
    expect(screen.getAllByText('预留位 · 尚未启用').length).toBe(1);
  });
});

describe('Overview page — errors, retry, freshness', () => {
  it('shows real initial errors per panel with retry, while independently loaded panels stay visible', async () => {
    const listProjects = vi.fn().mockRejectedValue(new Error('projects read failed'));
    const listTasks = vi
      .fn()
      .mockRejectedValueOnce(new Error('tasks read failed'))
      .mockResolvedValue(populatedTasks());
    const listActivityEvents = vi.fn().mockResolvedValue(populatedEvents());
    const getGitHubConnection = vi.fn().mockRejectedValue(new Error('github status failed'));
    renderOverview(
      makeApi({ listProjects, listTasks, listActivityEvents, getGitHubConnection }),
    );

    const activityRegion = screen.getByRole('region', { name: '最近活动' });
    expect(await within(activityRegion).findByRole('list', { name: '已确认发生时间的最近活动' })).toBeTruthy();
    expect(flat(activityRegion)).toContain('创建 Task「Ship overview」');

    const tasksRegion = screen.getByRole('region', { name: '今日 Task' });
    expect(within(tasksRegion).getByRole('alert')).toBeTruthy();
    expect(within(tasksRegion).getByText('无法读取 Tasks')).toBeTruthy();
    expect(within(tasksRegion).getByText('tasks read failed')).toBeTruthy();
    expect(within(tasksRegion).queryByText('还没有 Task')).toBeNull();
    expect(tasksRegion.textContent).not.toMatch(/今日\s*0\s*个/);

    const projectsRegion = screen.getByRole('region', { name: '最近项目' });
    expect(within(projectsRegion).getByText('无法读取 Projects')).toBeTruthy();
    expect(within(projectsRegion).getByText('projects read failed')).toBeTruthy();
    expect(within(projectsRegion).queryByText('还没有已确认的 Project')).toBeNull();

    const githubRegion = screen.getByRole('region', { name: 'GitHub' });
    expect(within(githubRegion).getByText('无法读取 GitHub 状态')).toBeTruthy();
    expect(within(githubRegion).getByText('github status failed')).toBeTruthy();
    expect(within(githubRegion).queryByText('GitHub 尚未连接')).toBeNull();

    expect(within(screen.getByRole('region', { name: 'Agent 会话' })).getByText('尚未接入 Agent 数据')).toBeTruthy();

    // Retry just the Tasks panel: it refetches all sources, Tasks recovers, the others stay honest.
    fireEvent.click(within(tasksRegion).getByRole('button', { name: '重试' }));
    await waitFor(() => expect(within(tasksRegion).getByText('Ship overview')).toBeTruthy());
    expect(within(tasksRegion).getByText('IN_PROGRESS · 进行中')).toBeTruthy();
    expect(within(tasksRegion).queryByText('无法读取 Tasks')).toBeNull();
    expect(listTasks).toHaveBeenCalledTimes(2);
    expect(listProjects).toHaveBeenCalledTimes(2);
    expect(within(projectsRegion).getByText('无法读取 Projects')).toBeTruthy();
    expect(within(githubRegion).getByText('无法读取 GitHub 状态')).toBeTruthy();
    expect(flat(activityRegion)).toContain('创建 Task「Ship overview」');
  });

  it('keeps the last good data on a partial refresh failure, marks it stale, and recovers on retry', async () => {
    const alpha = makeProject({
      id: 'p1',
      name: 'Alpha',
      paths: [
        makePath({
          id: 'alpha-path',
          snapshot: snapshot(COMMIT_AT, NOW_MS - HOUR, 'Old commit subject'),
          lastScannedAt: NOW_MS - HOUR,
        }),
      ],
    });
    const oldTask = makeTask({ id: 't1', title: 'Old task title', dueDate: TODAY_KEY });
    const oldEvent = makeEvent({ id: 'e1', title: 'Old event title' });
    const listProjects = vi.fn().mockResolvedValue([alpha]);
    const listTasks = vi.fn().mockResolvedValue([oldTask]);
    const listActivityEvents = vi.fn().mockResolvedValue([oldEvent]);
    const getGitHubConnection = vi.fn().mockResolvedValue(connected);
    renderOverview(makeApi({ listProjects, listTasks, listActivityEvents, getGitHubConnection }));
    await screen.findByRole('link', { name: 'Alpha' });
    expect(screen.getByText('Old task title')).toBeTruthy();
    expect(flat(screen.getByRole('region', { name: '最近活动' }))).toContain('Old event title');

    const newTask = makeTask({
      id: 't-new',
      title: 'New task after refresh',
      dueDate: TODAY_KEY,
      createdAt: NOW_MS - 10 * MINUTE,
    });
    listProjects.mockRejectedValueOnce(new Error('projects refresh failed'));
    listTasks.mockResolvedValueOnce([newTask]);
    listActivityEvents.mockRejectedValueOnce(new Error('activity refresh failed'));

    fireEvent.click(screen.getByRole('button', { name: '刷新 Overview' }));

    const partialAlert = await screen.findByText(/本次刷新有 2 个来源失败/);
    expect(partialAlert.getAttribute('role')).toBe('alert');
    expect(flat(partialAlert)).toContain('Projects、Activity');
    expect(flat(partialAlert)).toContain('保留的是上次成功读取的数据');

    const projectsRegion = screen.getByRole('region', { name: '最近项目' });
    const activityRegion = screen.getByRole('region', { name: '最近活动' });
    const tasksRegion = screen.getByRole('region', { name: '今日 Task' });

    // Last good Projects and Activity data is preserved (not replaced by empty/zero defaults).
    expect(within(projectsRegion).getByRole('link', { name: 'Alpha' })).toBeTruthy();
    expect(within(projectsRegion).queryByText('还没有已确认的 Project')).toBeNull();
    expect(within(projectsRegion).queryByText('暂无可显示的最近项目')).toBeNull();
    expect(within(projectsRegion).getByText(/本次刷新失败：projects refresh failed/)).toBeTruthy();
    expect(within(projectsRegion).getByText(/下面仍是上次成功读取的数据/)).toBeTruthy();
    expect(flat(activityRegion)).toContain('创建 Task「Old event title」');
    expect(within(activityRegion).queryByText('还没有 Activity 记录')).toBeNull();
    expect(within(activityRegion).getByText(/本次刷新失败：activity refresh failed/)).toBeTruthy();

    // The successful Tasks read did replace the old data with the fresh facts.
    await waitFor(() => expect(within(tasksRegion).getByText('New task after refresh')).toBeTruthy());
    expect(within(tasksRegion).queryByText('Old task title')).toBeNull();
    expect(screen.getByRole('button', { name: '刷新 Overview' })).toBeTruthy();

    // Retry after the transient error: refresh again, stale markers disappear with real data.
    fireEvent.click(within(projectsRegion).getByRole('button', { name: '重试' }));
    await waitFor(() => expect(screen.queryByText(/本次刷新有/)).toBeNull());
    await waitFor(() => expect(screen.queryByText(/projects refresh failed/)).toBeNull());
    await waitFor(() => expect(within(tasksRegion).getByText('Old task title')).toBeTruthy());
    expect(within(projectsRegion).getByRole('link', { name: 'Alpha' })).toBeTruthy();
    expect(listProjects).toHaveBeenCalledTimes(3);
    expect(listTasks).toHaveBeenCalledTimes(3);
    expect(listActivityEvents).toHaveBeenCalledTimes(3);
    expect(getGitHubConnection).toHaveBeenCalledTimes(3);
  });

  it('manual reload reflects changed Tasks, commit evidence, Activity and GitHub status', async () => {
    const oldProject = makeProject({
      id: 'p-old',
      name: 'Old project name',
      paths: [
        makePath({
          id: 'old-path',
          snapshot: snapshot(NOW_MS - 6 * HOUR, NOW_MS - 6 * HOUR, 'Old commit subject'),
          lastScannedAt: NOW_MS - 6 * HOUR,
        }),
      ],
    });
    const oldTask = makeTask({ id: 't-old', title: 'Old task title', dueDate: TODAY_KEY });
    const oldEvent = makeEvent({ id: 'e-old', title: 'Old event title' });
    const listProjects = vi.fn().mockResolvedValue([oldProject]);
    const listTasks = vi.fn().mockResolvedValue([oldTask]);
    const listActivityEvents = vi.fn().mockResolvedValue([oldEvent]);
    const getGitHubConnection = vi.fn().mockResolvedValue(disconnected);
    renderOverview(makeApi({ listProjects, listTasks, listActivityEvents, getGitHubConnection }));

    await screen.findByRole('link', { name: 'Old project name' });
    expect(flat(screen.getByRole('region', { name: 'GitHub' }))).toContain('GitHub 尚未连接');

    const newProject = makeProject({
      id: 'p-new',
      name: 'New project name',
      paths: [
        makePath({
          id: 'new-path',
          snapshot: snapshot(NOW_MS - 15 * MINUTE, NOW_MS - 15 * MINUTE, 'Fresh commit subject'),
          lastScannedAt: NOW_MS - 15 * MINUTE,
        }),
      ],
    });
    listProjects.mockResolvedValue([newProject]);
    listTasks.mockResolvedValue([
      makeTask({ id: 't-new', title: 'Fresh today task', dueDate: TODAY_KEY, createdAt: NOW_MS - MINUTE }),
    ]);
    listActivityEvents.mockResolvedValue([
      makeEvent({
        id: 'e-new',
        title: 'Fresh activity title',
        occurredAt: NOW_MS - 5 * MINUTE,
        collectedAt: NOW_MS - 4 * MINUTE,
        payloadJson: '{"status":"TODO"}',
      }),
    ]);
    getGitHubConnection.mockResolvedValue(connected);

    fireEvent.click(screen.getByRole('button', { name: '刷新 Overview' }));

    await screen.findByRole('link', { name: 'New project name' });
    expect(screen.queryByRole('link', { name: 'Old project name' })).toBeNull();
    expect(screen.queryByText(/Old commit subject/)).toBeNull();
    expect(screen.queryByText('Old task title')).toBeNull();
    expect(screen.queryByText(/Old event title/)).toBeNull();

    const projectsRegion = screen.getByRole('region', { name: '最近项目' });
    expect(flat(projectsRegion)).toContain('最近提交');
    expect(flat(projectsRegion)).toContain('Fresh commit subject');
    expect(flat(projectsRegion)).toContain(localTimestamp(NOW_MS - 15 * MINUTE));
    const tasksRegion = screen.getByRole('region', { name: '今日 Task' });
    expect(within(tasksRegion).getByText('Fresh today task')).toBeTruthy();
    expect(flat(tasksRegion)).toContain('今日 1 个 · 全部未删除 Task 1 个');
    const activityRegion = screen.getByRole('region', { name: '最近活动' });
    expect(flat(activityRegion)).toContain('创建 Task「Fresh activity title」');
    expect(flat(activityRegion)).toContain('初始状态：TODO · 待办');
    expect(flat(activityRegion)).not.toContain('Old event title');
    const githubRegion = screen.getByRole('region', { name: 'GitHub' });
    expect(flat(githubRegion)).toContain('GitHub 已连接');
    expect(flat(githubRegion)).not.toContain('GitHub 尚未连接');

    expect(listProjects).toHaveBeenCalledTimes(2);
    expect(listTasks).toHaveBeenCalledTimes(2);
    expect(listActivityEvents).toHaveBeenCalledTimes(2);
    expect(getGitHubConnection).toHaveBeenCalledTimes(2);
  });

  it('surfaces a reauth-required GitHub status without hiding the real core data', async () => {
    const reauth: GitHubConnection = {
      ...disconnected,
      state: 'REAUTH_REQUIRED',
      lastError: { code: 'refresh-expired', message: 'GitHub reauthorization required' },
    };
    const api = makePopulatedApi({ getGitHubConnection: vi.fn().mockResolvedValue(reauth) });
    renderOverview(api);

    const githubRegion = screen.getByRole('region', { name: 'GitHub' });
    expect(await within(githubRegion).findByText('GitHub 需要重新授权')).toBeTruthy();
    expect(flat(githubRegion)).toContain('GitHub reauthorization required');
    expect(within(githubRegion).getByRole('link', { name: '前往 GitHub 重新授权' }).getAttribute('href')).toBe(
      '/github',
    );
    expect(await screen.findByRole('link', { name: 'Alpha' })).toBeTruthy();
    expect(within(screen.getByRole('region', { name: '今日 Task' })).getByText('Ship overview')).toBeTruthy();
    expect(
      within(screen.getByRole('region', { name: '最近活动' })).getByRole('list', {
        name: '已确认发生时间的最近活动',
      }),
    ).toBeTruthy();
  });
});
