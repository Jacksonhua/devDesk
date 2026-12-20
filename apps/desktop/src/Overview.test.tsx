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
  Source,
  SourceSyncRecord,
  Task,
} from './api';
import { localDateKey } from './pages/activityModel';
import OverviewPage from './pages/OverviewPage';
import { isoDateTime, localTimestamp, shortHash } from './pages/projectFormat';

const NOW_MS = new Date(2026, 11, 19, 12, 0, 0, 0).getTime();
const TODAY_KEY = localDateKey(NOW_MS);
const HOUR = 3_600_000;
const MINUTE = 60_000;

type OverviewReads = Pick<
  DesktopApi,
  'listProjects' | 'listTasks' | 'listActivityEvents' | 'getGitHubConnection' | 'listSources'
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
    listSources: vi.fn().mockResolvedValue([]),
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

function snapshot(
  committedAt: number | null,
  observedAt: number,
  subject = 'commit subject',
  overrides: Partial<GitSnapshot> = {},
): GitSnapshot {
  return {
    head: { kind: 'branch', name: 'main', unborn: false, oid: 'a'.repeat(40) },
    workingTree: { clean: true, staged: 0, modified: 0, untracked: 0, conflicted: 0 },
    recentCommit:
      committedAt === null
        ? null
        : { hash: 'a'.repeat(40), subject, committedAt },
    remotes: [],
    observedAt,
    ...overrides,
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

function makeSync(overrides: Partial<SourceSyncRecord> = {}): SourceSyncRecord {
  return {
    id: 'sync-1',
    sourceId: 'git',
    startedAt: NOW_MS - 2 * MINUTE,
    finishedAt: NOW_MS - MINUTE,
    result: 'PARTIAL',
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
    health: { status: 'AVAILABLE', reason: null, checkedAt: NOW_MS - 5 * MINUTE },
    ttlMs: 300_000,
    freshness: 'FRESH',
    lastSuccessAt: NOW_MS - 5 * MINUTE,
    latestSync: null,
    history: [],
    scopes: [],
    ...overrides,
  };
}

const COMMIT_AT = NOW_MS - 2 * HOUR;
const BETA_COMMIT_AT = NOW_MS - 5 * HOUR;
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
          snapshot: snapshot(COMMIT_AT, NOW_MS - HOUR, 'Add overview model', {
            head: {
              kind: 'branch',
              name: 'feature/overview-v2',
              unborn: false,
              oid: 'a'.repeat(40),
            },
            workingTree: {
              clean: false,
              staged: 1,
              modified: 1,
              untracked: 0,
              conflicted: 0,
            },
          }),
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
          snapshot: snapshot(BETA_COMMIT_AT, NOW_MS - 3 * HOUR, 'Refresh project cards'),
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
    makeTask({
      id: 't5',
      title: 'Finished today',
      status: 'DONE',
      dueDate: TODAY_KEY,
      createdAt: NOW_MS - 2 * HOUR,
      completedAt: NOW_MS - 30 * MINUTE,
    }),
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
      projectId: 'p1',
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
      id: 'e5',
      projectId: 'p1',
      sourceType: 'AGENT',
      sourceId: 'session-1',
      eventType: 'AGENT_SESSION_STARTED',
      title: 'Agent session started',
      payloadJson: null,
      occurredAt: NOW_MS - HOUR,
      collectedAt: NOW_MS - 59 * MINUTE,
      timeSource: null,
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
    // A duplicate id must not produce another row or replace the first occurrence.
    makeEvent({
      id: 'e1',
      projectId: 'p2',
      title: 'Duplicate must not appear',
      occurredAt: NOW_MS - 1 * MINUTE,
      collectedAt: NOW_MS - 1 * MINUTE,
    }),
  ];
}

function populatedSources(): Source[] {
  const sync = (id: string) =>
    makeSync({
      id: `sync-${id}`,
      sourceId: id,
      startedAt: NOW_MS - 6 * MINUTE,
      finishedAt: NOW_MS - 5 * MINUTE,
      result: 'SUCCEEDED',
    });
  return [
    makeSource({ id: 'git', sourceType: 'GIT', displayName: 'Git', latestSync: sync('git') }),
    makeSource({
      id: 'project-scanner',
      sourceType: 'PROJECT_SCANNER',
      displayName: 'Project Scanner',
      latestSync: sync('project-scanner'),
    }),
    makeSource({
      id: 'github',
      sourceType: 'GITHUB',
      displayName: 'GitHub',
      latestSync: sync('github'),
    }),
  ];
}

function makePopulatedApi(overrides: Partial<OverviewReads> = {}): DesktopApi {
  return makeApi({
    listProjects: vi.fn().mockResolvedValue(populatedProjects()),
    listTasks: vi.fn().mockResolvedValue(populatedTasks()),
    listActivityEvents: vi.fn().mockResolvedValue(populatedEvents()),
    getGitHubConnection: vi.fn().mockResolvedValue(connected),
    listSources: vi.fn().mockResolvedValue(populatedSources()),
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

describe('Overview page — compact real-data workbench', () => {
  it('loads five typed reads once and renders clear Attention, projects, work, tasks, Agent and source states', async () => {
    const api = makePopulatedApi();
    const { container } = renderOverview(api);

    expect(screen.getByRole('heading', { level: 1, name: 'Overview' })).toBeTruthy();
    const refresh = screen.getByRole('button', { name: '刷新 Overview' }) as HTMLButtonElement;
    expect(refresh.disabled).toBe(true);
    for (const title of ['正在读取 Projects…', '正在读取 Activity…']) {
      expect(screen.getByText(title)).toBeTruthy();
    }
    const attentionWhileLoading = screen.getByRole('region', { name: 'Needs Attention' });
    expect(within(attentionWhileLoading).getByText('正在读取来源状态…')).toBeTruthy();
    expect(within(attentionWhileLoading).getByText('正在读取 Tasks…')).toBeTruthy();
    expect(within(attentionWhileLoading).queryByText('0 项')).toBeNull();
    expect(within(attentionWhileLoading).queryByText('当前没有需要关注的事项。')).toBeNull();
    expect(screen.getByText('正在读取本地数据…')).toBeTruthy();

    await screen.findByRole('link', { name: 'Alpha' });

    expect(screen.queryAllByText(/正在读取/)).toHaveLength(0);
    expect(refresh.disabled).toBe(false);
    expect(flat(screen.getByText(/本次读取完成于/))).toContain(localTimestamp(NOW_MS));
    expect(api.listProjects).toHaveBeenCalledOnce();
    expect(api.listTasks).toHaveBeenCalledOnce();
    expect(api.listActivityEvents).toHaveBeenCalledOnce();
    expect(api.getGitHubConnection).toHaveBeenCalledOnce();
    expect(api.listSources).toHaveBeenCalledOnce();

    // A complete, issue-free read collapses Needs Attention to one compact truthful line.
    const attention = screen.getByRole('region', { name: 'Needs Attention' });
    expect(attention.classList.contains('is-clear')).toBe(true);
    expect(within(attention).getByRole('heading', { level: 2, name: 'Needs Attention' })).toBeTruthy();
    expect(within(attention).getByText('0 项')).toBeTruthy();
    expect(within(attention).getByText('当前没有需要关注的事项。')).toBeTruthy();
    expect(within(attention).getByRole('link', { name: '查看来源状态' }).getAttribute('href')).toBe(
      '/settings',
    );
    expect(within(attention).queryAllByRole('listitem')).toHaveLength(0);
    expect(flat(attention)).not.toContain('被动规则摘要');

    // My Projects is the main region and keeps the existing evidence ranking, capped at 5.
    const projectsRegion = screen.getByRole('region', { name: '我的项目' });
    const projectList = within(projectsRegion).getByRole('list', { name: '最近项目' });
    const projectItems = within(projectList).getAllByRole('listitem');
    expect(projectItems).toHaveLength(3);
    expect(projectItems.map((item) => item.querySelector('h3')?.textContent)).toEqual([
      'Alpha',
      'Beta',
      'Gamma',
    ]);
    const alphaText = flat(projectItems[0]);
    expect(alphaText).toContain('feature/overview-v2');
    expect(alphaText).toContain('有未提交变更');
    expect(alphaText).toContain('Add overview model');
    expect(alphaText).toContain(shortHash('a'.repeat(40)));
    expect(alphaText).toContain(localTimestamp(COMMIT_AT));
    expect(alphaText).toContain(`最近活动 ${localTimestamp(NOW_MS - 30 * MINUTE)}`);
    expect(within(projectItems[0]).getByRole('link', { name: 'Alpha' }).getAttribute('href')).toBe(
      '/projects/p1',
    );
    expect(
      within(projectItems[0]).getByRole('link', { name: '查看项目 Alpha' }).getAttribute('href'),
    ).toBe('/projects/p1');

    const betaText = flat(projectItems[1]);
    expect(betaText).toContain('main');
    expect(betaText).toContain('干净');
    expect(betaText).toContain('Refresh project cards');
    expect(betaText).toContain(localTimestamp(BETA_COMMIT_AT));
    expect(betaText).toContain(`最近活动 ${localTimestamp(BETA_EVENT_AT)}`);

    const gammaText = flat(projectItems[2]);
    expect(gammaText).toContain('非 Git 项目');
    expect(gammaText).toContain('最近提交：暂无记录');
    expect(gammaText).toContain(`最近确认 ${localTimestamp(GAMMA_VERIFIED_AT)}`);
    expect(within(projectItems[2]).getByRole('link', { name: 'Gamma' }).getAttribute('href')).toBe(
      '/projects/p3',
    );

    expect(within(projectsRegion).getByRole('link', { name: /全部项目/ }).getAttribute('href')).toBe(
      '/projects',
    );
    expect(flat(projectsRegion)).toContain('已确认 Project 6 个 · 符合条件 3 个 · 显示 3 个');
    expect(flat(projectsRegion)).toContain('已排除：已归档 1 · 无可访问路径 1 · 暂无活动证据 1');
    for (const hidden of ['Old project', 'Lost project', 'Fresh project', 'Retained old snapshot']) {
      expect(projectsRegion.textContent).not.toContain(hidden);
    }

    // Today's Tasks: real counts, unfinished rows only, cap semantics, no full status distribution.
    const tasksRegion = screen.getByRole('region', { name: '今日任务' });
    expect(flat(tasksRegion)).toContain('今日 3 个 · 未完成 2 个');
    const todayList = within(tasksRegion).getByRole('list', { name: '今日未完成的 Task' });
    const todayItems = within(todayList).getAllByRole('listitem');
    expect(todayItems).toHaveLength(2);
    expect(todayItems.map((item) => item.getAttribute('data-task-id'))).toEqual(['t1', 't2']);
    expect(flat(todayItems[0])).toContain('Ship overview');
    expect(flat(todayItems[0])).toContain('IN_PROGRESS · 进行中');
    expect(flat(todayItems[0])).toContain('今天截止 · 2026-12-19');
    expect(flat(todayItems[0])).toContain('HIGH · 高');
    expect(flat(todayItems[1])).toContain('Review copy');
    expect(flat(todayItems[1])).toContain('TODO · 待办');
    expect(flat(todayItems[1])).toContain('未设截止');
    expect(todayRegionText(tasksRegion)).not.toContain('Finished today');
    expect(todayRegionText(tasksRegion)).not.toContain('Old backlog');
    expect(tasksRegion.querySelector('.overview-distribution')).toBeNull();
    expect(within(tasksRegion).queryByText(/状态分布/)).toBeNull();
    expect(
      within(tasksRegion).getByRole('link', { name: /打开 Tasks 看板/ }).getAttribute('href'),
    ).toBe('/tasks');

    // Recent Work: date groups, descending order inside each day, four real source labels,
    // project names, happened vs detected times, backfill and an undated observation section.
    const activityRegion = screen.getByRole('region', { name: '最近工作' });
    expect(flat(activityRegion)).not.toContain('Duplicate must not appear');
    expect(activityRegion.querySelectorAll('[data-event-id="e1"]')).toHaveLength(1);
    expect(within(activityRegion).getByRole('link', { name: /完整 Activity/ }).getAttribute('href')).toBe(
      '/activity',
    );

    const todayDay = activityRegion.querySelector<HTMLElement>(`[data-date="${TODAY_KEY}"]`);
    expect(todayDay).not.toBeNull();
    expect(
      within(todayDay as HTMLElement).getByRole('heading', {
        level: 3,
        name: `今天 · ${TODAY_KEY}`,
      }),
    ).toBeTruthy();
    const todayWork = within(todayDay as HTMLElement).getAllByRole('listitem');
    expect(todayWork.map((item) => item.getAttribute('data-event-id'))).toEqual([
      'e1',
      'e4',
      'e5',
    ]);
    const e1Text = flat(todayWork[0]);
    expect(e1Text).toContain('创建 Task「Ship overview」');
    expect(e1Text).toContain('初始状态：IN_PROGRESS · 进行中');
    expect(e1Text).toContain('Task');
    expect(e1Text).toContain('Alpha');
    expect(e1Text).toContain(`检测于 ${localTimestamp(NOW_MS - 29 * MINUTE)}`);
    expect(
      todayWork[0].querySelector(`time[datetime="${isoDateTime(NOW_MS - 30 * MINUTE)}"]`),
    ).toBeTruthy();
    expect(
      todayWork[0].querySelector(`time[datetime="${isoDateTime(NOW_MS - 29 * MINUTE)}"]`),
    ).toBeTruthy();

    const e4Text = flat(todayWork[1]);
    expect(e4Text).toContain('状态变更「Beta task」');
    expect(e4Text).toContain('TODO · 待办 → DONE · 已完成');
    expect(e4Text).toContain('Task');
    expect(e4Text).toContain('Beta');
    expect(e4Text).toContain(`检测于 ${localTimestamp(NOW_MS - 39 * MINUTE)}`);

    const e5Text = flat(todayWork[2]);
    expect(e5Text).toContain('Agent session started');
    expect(e5Text).toContain('Agent');
    expect(e5Text).toContain('Alpha');

    const backfillDay = activityRegion.querySelector<HTMLElement>(
      `[data-date="${localDateKey(BACKFILL_AT)}"]`,
    );
    expect(backfillDay).not.toBeNull();
    expect(
      flat(within(backfillDay as HTMLElement).getByRole('heading', { level: 3 })),
    ).toContain('2026-11-20');
    const backfillItems = within(backfillDay as HTMLElement).getAllByRole('listitem');
    expect(backfillItems).toHaveLength(1);
    const backfillText = flat(backfillItems[0]);
    expect(backfillText).toContain('历史回填');
    expect(backfillText).toContain('提交「Initial commit」');
    expect(backfillText).toContain('Git');
    expect(backfillText).toContain('未关联项目');
    expect(backfillText).toContain(`检测于 ${localTimestamp(BACKFILL_COLLECTED)}`);
    expect(
      backfillItems[0].querySelector(`time[datetime="${isoDateTime(BACKFILL_AT)}"]`),
    ).toBeTruthy();
    expect(
      backfillItems[0].querySelector(`time[datetime="${isoDateTime(BACKFILL_COLLECTED)}"]`),
    ).toBeTruthy();

    const unknownSection = activityRegion.querySelector<HTMLElement>('.overview-work-unknown');
    expect(unknownSection).not.toBeNull();
    expect(
      within(unknownSection as HTMLElement).getByRole('heading', {
        level: 3,
        name: '发生时间未知 · 仅检测到',
      }),
    ).toBeTruthy();
    expect(flat(unknownSection as HTMLElement)).toContain('未计入上面的日期分组');
    const unknownItems = within(
      within(unknownSection as HTMLElement).getByRole('list', {
        name: '发生时间未知的 Activity',
      }),
    ).getAllByRole('listitem');
    expect(unknownItems.map((item) => item.getAttribute('data-event-id'))).toEqual(['e3']);
    const unknownText = flat(unknownItems[0]);
    expect(unknownText).toContain('Issue detected without time');
    expect(unknownText).toContain('GitHub');
    expect(unknownText).toContain(`仅检测到 ${localTimestamp(UNKNOWN_COLLECTED)}`);
    expect(unknownText).not.toContain('检测于');
    expect(
      unknownItems[0].querySelector(`time[datetime="${isoDateTime(UNKNOWN_COLLECTED)}"]`),
    ).toBeTruthy();
    expect(within(todayDay as HTMLElement).queryByText(/Issue detected without time/)).toBeNull();

    // Agent Sessions is an honest, compact empty state with a real Agents entry.
    const agentRegion = screen.getByRole('region', { name: 'Agent 会话' });
    expect(within(agentRegion).getByText('尚未接入 Agent 数据')).toBeTruthy();
    expect(flat(agentRegion)).toContain('最近 2–3 条会话与状态');
    expect(agentRegion.querySelector('.ui-state-unavailable')).toBeNull();
    expect(within(agentRegion).getByRole('link', { name: '查看 Agents' }).getAttribute('href')).toBe(
      '/agents',
    );

    // GitHub connection and every real Source live in the compact bottom source strip.
    const sourcesRegion = screen.getByRole('region', { name: '数据源状态' });
    expect(within(sourcesRegion).getByRole('link', { name: 'GitHub 已连接' }).getAttribute('href')).toBe(
      '/github',
    );
    const sourceList = within(sourcesRegion).getByRole('list', { name: '已配置来源' });
    for (const linkName of [
      'Git 可用 · 新鲜',
      'Project Scanner 可用 · 新鲜',
      'GitHub 可用 · 新鲜',
    ]) {
      expect(within(sourceList).getByRole('link', { name: linkName }).getAttribute('href')).toBe(
        '/settings',
      );
    }
    expect(within(sourcesRegion).getByRole('link', { name: '来源设置' }).getAttribute('href')).toBe(
      '/settings',
    );
    expect(container.querySelectorAll('.overview-panel')).toHaveLength(4);
  });

  it('uses actionable compact empty states for no projects, tasks, activity, sources and Agent data', async () => {
    renderOverview(makeApi());

    await screen.findByText('还没有 Task');

    const tasksRegion = screen.getByRole('region', { name: '今日任务' });
    expect(within(tasksRegion).getByText('还没有 Task')).toBeTruthy();
    expect(within(tasksRegion).getByRole('link', { name: '前往 Tasks 创建' }).getAttribute('href')).toBe(
      '/tasks',
    );
    expect(flat(tasksRegion)).toContain('今日 0 个 · 未完成 0 个');
    expect(tasksRegion.querySelector('.overview-distribution')).toBeNull();

    const projectsRegion = screen.getByRole('region', { name: '我的项目' });
    expect(within(projectsRegion).getByText('还没有已确认的 Project')).toBeTruthy();
    expect(within(projectsRegion).getByRole('link', { name: '前往 Projects' }).getAttribute('href')).toBe(
      '/projects',
    );

    const activityRegion = screen.getByRole('region', { name: '最近工作' });
    expect(within(activityRegion).getByText('还没有 Activity 记录')).toBeTruthy();
    expect(within(activityRegion).getByRole('link', { name: '打开 Activity' }).getAttribute('href')).toBe(
      '/activity',
    );

    const agentRegion = screen.getByRole('region', { name: 'Agent 会话' });
    expect(within(agentRegion).getByText('尚未接入 Agent 数据')).toBeTruthy();

    const attention = screen.getByRole('region', { name: 'Needs Attention' });
    expect(within(attention).getByText('0 项')).toBeTruthy();
    expect(within(attention).getByText('当前没有需要关注的事项。')).toBeTruthy();
    expect(within(attention).queryAllByRole('listitem')).toHaveLength(0);

    const sourcesRegion = screen.getByRole('region', { name: '数据源状态' });
    expect(within(sourcesRegion).getByRole('link', { name: 'GitHub 尚未连接' }).getAttribute('href')).toBe(
      '/github',
    );
    expect(within(sourcesRegion).getByText('尚无来源')).toBeTruthy();
  });

  it('shows compact distinct states when no Task is today or all today Tasks are finished', async () => {
    const oldDone = makeTask({
      id: 'old-done',
      title: 'Finished earlier',
      status: 'DONE',
      createdAt: NOW_MS - 72 * HOUR,
      completedAt: NOW_MS - 24 * HOUR,
    });
    const first = renderOverview(makeApi({ listTasks: vi.fn().mockResolvedValue([oldDone]) }));
    let tasksRegion = screen.getByRole('region', { name: '今日任务' });
    expect(await within(tasksRegion).findByText('今天没有到期或新建的 Task')).toBeTruthy();
    expect(flat(tasksRegion)).toContain('今日 0 个 · 未完成 0 个');
    expect(within(tasksRegion).getByRole('link', { name: '查看全部 Tasks' }).getAttribute('href')).toBe(
      '/tasks',
    );
    expect(within(tasksRegion).queryByRole('list', { name: '今日未完成的 Task' })).toBeNull();
    first.unmount();

    renderOverview(
      makeApi({
        listTasks: vi.fn().mockResolvedValue([
          makeTask({
            id: 'done-today',
            title: 'Completed earlier today',
            status: 'DONE',
            dueDate: TODAY_KEY,
            completedAt: NOW_MS - 10 * MINUTE,
          }),
        ]),
      }),
    );
    tasksRegion = screen.getByRole('region', { name: '今日任务' });
    expect(await within(tasksRegion).findByText('今天的 Task 都已完成或取消')).toBeTruthy();
    expect(flat(tasksRegion)).toContain('今日 1 个 · 未完成 0 个');
    expect(within(tasksRegion).getByRole('link', { name: '查看全部 Tasks' }).getAttribute('href')).toBe(
      '/tasks',
    );
    expect(within(tasksRegion).queryByRole('list', { name: '今日未完成的 Task' })).toBeNull();
  });

  it('caps unfinished Today Task rows at three and discloses the remaining count', async () => {
    const tasks = Array.from({ length: 5 }, (_, index) =>
      makeTask({
        id: `today-${index}`,
        title: `Today task ${index}`,
        dueDate: TODAY_KEY,
        priority: 'MEDIUM',
        createdAt: NOW_MS - (5 - index) * MINUTE,
      }),
    );
    renderOverview(makeApi({ listTasks: vi.fn().mockResolvedValue(tasks) }));

    const tasksRegion = screen.getByRole('region', { name: '今日任务' });
    expect(await within(tasksRegion).findByText('Today task 0')).toBeTruthy();
    const items = within(within(tasksRegion).getByRole('list', { name: '今日未完成的 Task' })).getAllByRole(
      'listitem',
    );
    expect(items).toHaveLength(3);
    expect(flat(tasksRegion)).toContain('今日 5 个 · 未完成 5 个');
    expect(flat(tasksRegion)).toContain('另有 2 个未完成 Task');
  });

  it('is semantic and keyboard-focusable: one h1, named regions, real links, text-backed state', async () => {
    renderOverview(makePopulatedApi());
    await screen.findByRole('link', { name: 'Alpha' });

    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    for (const name of ['Needs Attention', '我的项目', 'Agent 会话', '最近工作', '今日任务', '数据源状态']) {
      expect(screen.getByRole('region', { name })).toBeTruthy();
    }
    const refresh = screen.getByRole('button', { name: '刷新 Overview' });
    refresh.focus();
    expect(document.activeElement).toBe(refresh);
    for (const link of screen.getAllByRole('link')) {
      expect(link.getAttribute('href')).toBeTruthy();
    }
    expect(screen.getAllByText('历史回填').length).toBeGreaterThan(0);
    expect(screen.getAllByText('发生时间未知 · 仅检测到').length).toBeGreaterThan(0);
    expect(screen.getAllByText('有未提交变更').length).toBeGreaterThan(0);
    expect(screen.queryByText(/状态分布/)).toBeNull();
  });
});

function todayRegionText(tasksRegion: HTMLElement): string {
  return flat(tasksRegion);
}

describe('Overview page — errors, retry, freshness and reload', () => {
  it('shows real initial errors with retry, while independently loaded activity stays visible', async () => {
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

    const activityRegion = screen.getByRole('region', { name: '最近工作' });
    expect(await within(activityRegion).findByText(/创建 Task「Ship overview」/)).toBeTruthy();

    const tasksRegion = screen.getByRole('region', { name: '今日任务' });
    expect(within(tasksRegion).getByRole('alert')).toBeTruthy();
    expect(within(tasksRegion).getByText('无法读取 Tasks')).toBeTruthy();
    expect(within(tasksRegion).getByText('tasks read failed')).toBeTruthy();
    expect(within(tasksRegion).queryByText('还没有 Task')).toBeNull();
    expect(flat(tasksRegion)).not.toMatch(/今日\s*0\s*个/);

    const projectsRegion = screen.getByRole('region', { name: '我的项目' });
    expect(within(projectsRegion).getByText('无法读取 Projects')).toBeTruthy();
    expect(within(projectsRegion).getByText('projects read failed')).toBeTruthy();
    expect(within(projectsRegion).queryByText('还没有已确认的 Project')).toBeNull();

    const attention = screen.getByRole('region', { name: 'Needs Attention' });
    expect(within(attention).getByText('部分数据不可用')).toBeTruthy();
    expect(within(attention).getByRole('alert')).toBeTruthy();
    expect(within(attention).queryByText('0 项')).toBeNull();

    const sourcesRegion = screen.getByRole('region', { name: '数据源状态' });
    expect(within(sourcesRegion).getByRole('alert').textContent).toContain('github status failed');
    expect(within(agentRegion()).getByText('尚未接入 Agent 数据')).toBeTruthy();

    fireEvent.click(within(tasksRegion).getByRole('button', { name: '重试' }));
    await waitFor(() => expect(within(tasksRegion).getByText('Ship overview')).toBeTruthy());

    expect(within(tasksRegion).queryByText('无法读取 Tasks')).toBeNull();
    expect(within(tasksRegion).getByText('IN_PROGRESS · 进行中')).toBeTruthy();
    expect(listTasks).toHaveBeenCalledTimes(2);
    expect(listProjects).toHaveBeenCalledTimes(2);
    expect(within(projectsRegion).getByText('无法读取 Projects')).toBeTruthy();
    expect(within(sourcesRegion).getByRole('alert').textContent).toContain('github status failed');
    expect(flat(activityRegion)).toContain('Ship overview');
  });

  it('keeps last good data on a partial refresh failure, marks it stale, and recovers on retry', async () => {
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
    const oldEvent = makeEvent({ id: 'e1', title: 'Old event title', projectId: 'p1' });
    const listProjects = vi.fn().mockResolvedValue([alpha]);
    const listTasks = vi.fn().mockResolvedValue([oldTask]);
    const listActivityEvents = vi.fn().mockResolvedValue([oldEvent]);
    const getGitHubConnection = vi.fn().mockResolvedValue(connected);
    renderOverview(
      makeApi({ listProjects, listTasks, listActivityEvents, getGitHubConnection }),
    );
    await screen.findByRole('link', { name: 'Alpha' });
    expect(screen.getByText('Old task title')).toBeTruthy();
    expect(flat(screen.getByRole('region', { name: '最近工作' }))).toContain('Old event title');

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
    expect(flat(partialAlert)).toContain('以下保留上次成功读取的数据');

    const projectsRegion = screen.getByRole('region', { name: '我的项目' });
    const activityRegion = screen.getByRole('region', { name: '最近工作' });
    const tasksRegion = screen.getByRole('region', { name: '今日任务' });

    expect(within(projectsRegion).getByRole('link', { name: 'Alpha' })).toBeTruthy();
    expect(within(projectsRegion).queryByText('还没有已确认的 Project')).toBeNull();
    expect(within(projectsRegion).getByText(/本次刷新失败：projects refresh failed/)).toBeTruthy();
    expect(within(projectsRegion).getByText(/下面仍是上次成功读取的数据/)).toBeTruthy();
    expect(flat(activityRegion)).toContain('创建 Task「Old event title」');
    expect(within(activityRegion).queryByText('还没有 Activity 记录')).toBeNull();
    expect(within(activityRegion).getByText(/本次刷新失败：activity refresh failed/)).toBeTruthy();

    await waitFor(() => expect(within(tasksRegion).getByText('New task after refresh')).toBeTruthy());
    expect(within(tasksRegion).queryByText('Old task title')).toBeNull();
    expect(screen.getByRole('button', { name: '刷新 Overview' })).toBeTruthy();

    listProjects.mockResolvedValue([alpha]);
    listTasks.mockResolvedValue([oldTask]);
    listActivityEvents.mockResolvedValue([oldEvent]);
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
    renderOverview(
      makeApi({ listProjects, listTasks, listActivityEvents, getGitHubConnection }),
    );

    await screen.findByRole('link', { name: 'Old project name' });
    expect(
      within(screen.getByRole('region', { name: '数据源状态' })).getByRole('link', {
        name: 'GitHub 尚未连接',
      }),
    ).toBeTruthy();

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
        projectId: 'p-new',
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

    const projectsRegion = screen.getByRole('region', { name: '我的项目' });
    expect(flat(projectsRegion)).toContain('Fresh commit subject');
    expect(flat(projectsRegion)).toContain('main');
    expect(flat(projectsRegion)).toContain(localTimestamp(NOW_MS - 15 * MINUTE));
    const tasksRegion = screen.getByRole('region', { name: '今日任务' });
    expect(within(tasksRegion).getByText('Fresh today task')).toBeTruthy();
    expect(flat(tasksRegion)).toContain('今日 1 个 · 未完成 1 个');
    const activityRegion = screen.getByRole('region', { name: '最近工作' });
    expect(flat(activityRegion)).toContain('创建 Task「Fresh activity title」');
    expect(flat(activityRegion)).toContain('初始状态：TODO · 待办');
    expect(flat(activityRegion)).toContain('New project name');
    expect(flat(activityRegion)).not.toContain('Old event title');
    const sourcesRegion = screen.getByRole('region', { name: '数据源状态' });
    expect(within(sourcesRegion).getByRole('link', { name: 'GitHub 已连接' })).toBeTruthy();
    expect(within(sourcesRegion).queryByRole('link', { name: 'GitHub 尚未连接' })).toBeNull();

    expect(listProjects).toHaveBeenCalledTimes(2);
    expect(listTasks).toHaveBeenCalledTimes(2);
    expect(listActivityEvents).toHaveBeenCalledTimes(2);
    expect(getGitHubConnection).toHaveBeenCalledTimes(2);
  });

  it('surfaces a reauth-required GitHub status and real error in the source strip without hiding core data', async () => {
    const reauth: GitHubConnection = {
      ...disconnected,
      state: 'REAUTH_REQUIRED',
      lastError: { code: 'refresh-expired', message: 'GitHub reauthorization required' },
    };
    const api = makePopulatedApi({ getGitHubConnection: vi.fn().mockResolvedValue(reauth) });
    renderOverview(api);

    const sourcesRegion = screen.getByRole('region', { name: '数据源状态' });
    const link = await within(sourcesRegion).findByRole('link', {
      name: 'GitHub 需要重新授权',
    });
    expect(link.getAttribute('href')).toBe('/github');
    expect(flat(sourcesRegion)).toContain('GitHub reauthorization required');
    expect(await screen.findByRole('link', { name: 'Alpha' })).toBeTruthy();
    expect(
      within(screen.getByRole('region', { name: '今日任务' })).getByText('Ship overview'),
    ).toBeTruthy();
    expect(
      within(screen.getByRole('region', { name: '最近工作' })).getByRole('list', {
        name: `今天 · ${TODAY_KEY}的已确认活动`,
      }),
    ).toBeTruthy();
  });
});

function agentRegion(): HTMLElement {
  return screen.getByRole('region', { name: 'Agent 会话' });
}

describe('Overview page — Needs Attention rules and compact failure semantics', () => {
  const HEALTH_AT = NOW_MS - 20 * MINUTE;
  const PARTIAL_AT = NOW_MS - 10 * MINUTE;
  const STALE_AT = NOW_MS - 2 * HOUR;
  const OVERDUE_DUE = '2026-12-18';

  function attentionSources(): Source[] {
    return [
      makeSource({
        id: 'git-error',
        sourceType: 'GIT',
        displayName: 'Work Git',
        health: {
          status: 'ERROR',
          reason: { code: 'git-failed', message: '凭据已失效' },
          checkedAt: HEALTH_AT,
        },
      }),
      makeSource({
        id: 'agent-partial',
        sourceType: 'AGENT',
        providerKey: 'codex',
        displayName: 'Agent Sync',
        health: { status: 'AVAILABLE', reason: null, checkedAt: NOW_MS - 4 * MINUTE },
        latestSync: makeSync({
          id: 'sync-agent',
          sourceId: 'agent-partial',
          finishedAt: PARTIAL_AT,
          coverage: [
            { scopeKey: 'a', scopeLabel: 'Alpha', refreshed: true, confirmedAt: PARTIAL_AT, reason: null },
            {
              scopeKey: 'b',
              scopeLabel: 'Beta',
              refreshed: false,
              confirmedAt: null,
              reason: { code: 'scope-missing', message: '仓库未访问' },
            },
          ],
        }),
      }),
      makeSource({
        id: 'github-stale',
        sourceType: 'GITHUB',
        displayName: 'GitHub Sync',
        freshness: 'STALE',
        lastSuccessAt: STALE_AT,
      }),
      makeSource({ id: 'healthy-scanner', sourceType: 'PROJECT_SCANNER', displayName: 'Healthy Scanner' }),
      makeSource({
        id: 'unknown-source',
        sourceType: 'AGENT',
        displayName: 'Unknown Agent',
        health: { status: 'UNKNOWN', reason: null, checkedAt: null },
        freshness: 'UNVERIFIED',
      }),
      makeSource({
        id: 'failed-once',
        sourceType: 'GITHUB',
        displayName: 'Failed Once',
        latestSync: makeSync({
          result: 'FAILED',
          error: { code: 'rate-limit', message: '限流' },
        }),
      }),
      makeSource({
        id: 'disabled-bad',
        sourceType: 'GIT',
        displayName: 'Disabled Bad',
        enabled: false,
        health: {
          status: 'PERMISSION_DENIED',
          reason: { code: 'disabled-code', message: '停用来源的权限原因' },
          checkedAt: HEALTH_AT,
        },
        latestSync: makeSync({ result: 'PARTIAL' }),
        freshness: 'STALE',
      }),
    ];
  }

  function attentionTasks(): Task[] {
    return [
      makeTask({
        id: 'overdue-main',
        title: 'Fix overdue docs',
        status: 'IN_PROGRESS',
        priority: 'HIGH',
        dueDate: '2026-12-18',
        projectId: 'p1',
        createdAt: NOW_MS - 10 * HOUR,
      }),
      makeTask({
        id: 'overdue-orphan',
        title: 'Orphan overdue',
        status: 'BACKLOG',
        priority: 'LOW',
        dueDate: '2026-12-17',
        projectId: 'p-missing',
        createdAt: NOW_MS - 11 * HOUR,
      }),
      makeTask({ id: 'due-today', title: 'Due today task', dueDate: TODAY_KEY }),
      makeTask({ id: 'due-future', title: 'Future task', dueDate: '2026-12-20' }),
      makeTask({
        id: 'overdue-done',
        title: 'Done overdue',
        status: 'DONE',
        dueDate: '2026-12-18',
        completedAt: NOW_MS - HOUR,
      }),
      makeTask({ id: 'overdue-cancelled', title: 'Cancelled overdue', status: 'CANCELLED', dueDate: '2026-12-18' }),
      makeTask({ id: 'overdue-deleted', title: 'Deleted overdue', dueDate: '2026-12-18', deletedAt: NOW_MS - HOUR }),
      makeTask({ id: 'no-due', title: 'No due task', dueDate: null }),
    ];
  }

  it('renders real enabled Source problems and overdue Tasks with traceable facts, links and no extra rules', async () => {
    const api = makeApi({
      listSources: vi.fn().mockResolvedValue(attentionSources()),
      listTasks: vi.fn().mockResolvedValue(attentionTasks()),
      listProjects: vi.fn().mockResolvedValue(populatedProjects()),
    });
    renderOverview(api);

    const attention = screen.getByRole('region', { name: 'Needs Attention' });
    const sourceList = await within(attention).findByRole('list', { name: '需要关注的来源' });
    const sourceItems = within(sourceList).getAllByRole('listitem');
    expect(sourceItems.map((item) => item.getAttribute('data-source-id'))).toEqual([
      'git-error',
      'agent-partial',
      'github-stale',
    ]);
    for (const item of sourceItems) {
      expect(item.getAttribute('data-entity')).toBe('source');
    }
    expect(sourceItems[0].getAttribute('data-condition')).toBe('health');
    const healthText = flat(sourceItems[0]);
    expect(healthText).toContain('来源异常');
    expect(healthText).toContain('ERROR · 错误');
    expect(healthText).toContain('Work Git');
    expect(healthText).toContain('GIT');
    expect(healthText).toContain('凭据已失效');
    expect(healthText).toContain('健康检查于');
    expect(healthText).toContain(localTimestamp(HEALTH_AT));
    expect(sourceItems[0].querySelector(`time[datetime="${isoDateTime(HEALTH_AT)}"]`)).toBeTruthy();
    expect(
      within(sourceItems[0]).getByRole('link', { name: '查看 Work Git 的来源详情' }).getAttribute('href'),
    ).toBe('/settings');

    expect(sourceItems[1].getAttribute('data-condition')).toBe('partial-sync');
    const partialText = flat(sourceItems[1]);
    expect(partialText).toContain('同步部分完成');
    expect(partialText).toContain('Agent Sync');
    expect(partialText).toContain('AGENT');
    expect(partialText).toContain('PARTIAL');
    expect(partialText).toContain('1 个范围未覆盖');
    expect(partialText).toContain('仓库未访问');
    expect(partialText).toContain('同步结束于');
    expect(sourceItems[1].querySelector(`time[datetime="${isoDateTime(PARTIAL_AT)}"]`)).toBeTruthy();

    expect(sourceItems[2].getAttribute('data-condition')).toBe('stale');
    const staleText = flat(sourceItems[2]);
    expect(staleText).toContain('数据已过期');
    expect(staleText).toContain('GitHub Sync');
    expect(staleText).toContain('GITHUB');
    expect(staleText).toContain('STALE');
    expect(staleText).toContain('数据已过期（STALE）：最近成功确认已超过内部 TTL。');
    expect(staleText).toContain('最近成功确认于');
    expect(staleText).toContain(localTimestamp(STALE_AT));
    expect(sourceItems[2].querySelector(`time[datetime="${isoDateTime(STALE_AT)}"]`)).toBeTruthy();

    const taskList = within(attention).getByRole('list', { name: '需要关注的 Task' });
    const taskItems = within(taskList).getAllByRole('listitem');
    expect(taskItems.map((item) => item.getAttribute('data-task-id'))).toEqual([
      'overdue-orphan',
      'overdue-main',
    ]);
    expect(taskItems[0].getAttribute('data-entity')).toBe('task');
    expect(taskItems[0].getAttribute('data-condition')).toBe('overdue');
    const orphanText = flat(taskItems[0]);
    expect(orphanText).toContain('Orphan overdue');
    expect(orphanText).toContain('BACKLOG · 待整理');
    expect(orphanText).toContain('LOW · 低');
    expect(orphanText).toContain('未知 Project');
    expect(orphanText).toContain('p-missing');
    expect(orphanText).toContain('2026-12-17');
    expect(orphanText).toContain('已逾期：本机今天 2026-12-19，截止日期 2026-12-17（早于今天）。');
    expect(taskItems[0].querySelector('time[datetime="2026-12-17"]')).toBeTruthy();
    expect(
      within(taskItems[0]).getByRole('link', { name: 'Orphan overdue' }).getAttribute('href'),
    ).toBe('/tasks');
    expect(
      within(taskItems[0]).getByRole('link', { name: '打开 Tasks 看板：Orphan overdue' }).getAttribute('href'),
    ).toBe('/tasks');

    const mainText = flat(taskItems[1]);
    expect(mainText).toContain('Fix overdue docs');
    expect(mainText).toContain('IN_PROGRESS · 进行中');
    expect(mainText).toContain('HIGH · 高');
    expect(mainText).toContain('Alpha');
    expect(mainText).toContain('2026-12-18');
    expect(mainText).toContain('已逾期：本机今天 2026-12-19，截止日期 2026-12-18（早于今天）。');
    expect(within(taskItems[1]).getByRole('link', { name: 'Fix overdue docs' }).getAttribute('href')).toBe(
      '/tasks',
    );
    expect(within(taskItems[1]).getByRole('link', { name: 'Alpha' }).getAttribute('href')).toBe(
      '/projects/p1',
    );
    expect(taskItems[1].querySelector('time[datetime="2026-12-18"]')).toBeTruthy();

    expect(within(attention).getByText('5 项')).toBeTruthy();
    expect(within(attention).queryByText('当前没有需要关注的事项。')).toBeNull();
    const attentionText = flat(attention);
    for (const hidden of [
      'Healthy Scanner',
      'Unknown Agent',
      'Failed Once',
      'Disabled Bad',
      'Due today task',
      'Future task',
      'Done overdue',
      'Cancelled overdue',
      'Deleted overdue',
      'No due task',
    ]) {
      expect(attentionText).not.toContain(hidden);
    }
    for (const hiddenId of [
      'healthy-scanner',
      'unknown-source',
      'failed-once',
      'disabled-bad',
      'due-today',
      'due-future',
      'overdue-done',
      'overdue-cancelled',
      'overdue-deleted',
      'no-due',
    ]) {
      expect(
        attention.querySelector(`[data-source-id="${hiddenId}"], [data-task-id="${hiddenId}"]`),
      ).toBeNull();
    }
  });

  it('shows an honest no-confirmation-time note for stale data without lastSuccessAt', async () => {
    const api = makeApi({
      listSources: vi.fn().mockResolvedValue([
        makeSource({
          id: 'stale-unknown',
          sourceType: 'AGENT',
          displayName: 'Offline Cache',
          freshness: 'STALE',
          lastSuccessAt: null,
          health: { status: 'UNKNOWN', reason: null, checkedAt: null },
        }),
      ]),
    });
    renderOverview(api);

    const attention = screen.getByRole('region', { name: 'Needs Attention' });
    const sourceList = await within(attention).findByRole('list', { name: '需要关注的来源' });
    const item = within(sourceList).getByRole('listitem');
    expect(item.getAttribute('data-condition')).toBe('stale');
    const text = flat(item);
    expect(text).toContain('Offline Cache');
    expect(text).toContain('STALE · 已过期');
    expect(text).toContain('尚无成功确认时间');
    expect(text).toContain('最近成功确认已超过内部 TTL');
    expect(item.querySelector('time')).toBeNull();
    expect(within(attention).getByText('1 项')).toBeTruthy();
  });

  it('keeps old items on a Sources refresh failure, then clears truthfully after recovery', async () => {
    const errorSource = makeSource({
      id: 'git-error',
      sourceType: 'GIT',
      displayName: 'Work Git',
      health: {
        status: 'ERROR',
        reason: { code: 'git-failed', message: '凭据已失效' },
        checkedAt: HEALTH_AT,
      },
    });
    const listSources = vi.fn().mockResolvedValueOnce([errorSource]);
    const listTasks = vi
      .fn()
      .mockResolvedValueOnce([makeTask({ id: 't-overdue', title: 'Fix overdue docs', dueDate: OVERDUE_DUE })]);
    renderOverview(makeApi({ listSources, listTasks }));

    const attention = screen.getByRole('region', { name: 'Needs Attention' });
    await within(attention).findByRole('list', { name: '需要关注的来源' });
    expect(within(attention).getByText('2 项')).toBeTruthy();
    expect(flat(attention)).toContain('Work Git');
    expect(flat(attention)).toContain('Fix overdue docs');

    listSources.mockRejectedValueOnce(new Error('sources refresh failed'));
    listTasks.mockResolvedValueOnce([
      makeTask({
        id: 't-overdue',
        title: 'Fix overdue docs',
        status: 'DONE',
        dueDate: OVERDUE_DUE,
        completedAt: NOW_MS - MINUTE,
      }),
    ]);
    fireEvent.click(screen.getByRole('button', { name: '刷新 Overview' }));

    const partialAlert = await screen.findByText(/本次刷新有 1 个来源失败/);
    expect(partialAlert.getAttribute('role')).toBe('alert');
    expect(flat(partialAlert)).toContain('Sources');
    const localAlert = await within(attention).findByText(/来源状态本次刷新失败/);
    expect(localAlert.closest('[role="alert"]')).toBeTruthy();
    const staleText = flat(attention);
    expect(staleText).toContain('sources refresh failed');
    expect(staleText).toContain('以下仍保留上次成功读取的结果');
    expect(staleText).toContain('Work Git');
    expect(staleText).not.toContain('Fix overdue docs');
    expect(within(attention).getByText('1 项')).toBeTruthy();
    expect(within(attention).queryByText('当前没有需要关注的事项。')).toBeNull();

    listSources.mockResolvedValueOnce([makeSource({ id: 'git-ok', displayName: 'Healthy Git' })]);
    listTasks.mockResolvedValueOnce([]);
    fireEvent.click(screen.getByRole('button', { name: '刷新 Overview' }));

    await waitFor(() =>
      expect(within(attention).getByText('当前没有需要关注的事项。')).toBeTruthy(),
    );
    expect(within(attention).getByText('0 项')).toBeTruthy();
    expect(flat(attention)).not.toContain('Work Git');
    expect(within(attention).queryByText(/来源状态本次刷新失败/)).toBeNull();
    expect(screen.queryByText(/本次刷新有/)).toBeNull();
    expect(within(attention).queryAllByRole('listitem')).toHaveLength(0);
  });

  it('never shows a false all-clear when Sources fail initially, and still shows overdue Tasks', async () => {
    const api = makeApi({
      listSources: vi.fn().mockRejectedValue(new Error('sources read failed')),
      listTasks: vi
        .fn()
        .mockResolvedValue([
          makeTask({ id: 't-overdue', title: 'Fix overdue docs', dueDate: OVERDUE_DUE, projectId: 'p1' }),
        ]),
      listProjects: vi.fn().mockResolvedValue([makeProject({ id: 'p1', name: 'Alpha' })]),
    });
    renderOverview(api);

    const attention = screen.getByRole('region', { name: 'Needs Attention' });
    const alert = await within(attention).findByText(/无法读取来源状态/);
    expect(alert.closest('[role="alert"]')).toBeTruthy();
    const text = flat(attention);
    expect(text).toContain('sources read failed');
    expect(text).toContain('来源提醒可能不完整');
    expect(within(attention).getByText('部分数据不可用')).toBeTruthy();
    expect(within(attention).queryByText('0 项')).toBeNull();
    expect(within(attention).queryByText('当前没有需要关注的事项。')).toBeNull();
    expect(attention.querySelector('[data-entity="source"]')).toBeNull();

    const taskList = await within(attention).findByRole('list', { name: '需要关注的 Task' });
    expect(flat(taskList)).toContain('Fix overdue docs');
    expect(flat(taskList)).toContain('Alpha');
  });

  it('shows loaded Source items and an error without an empty state when Tasks fail initially', async () => {
    const api = makeApi({
      listTasks: vi.fn().mockRejectedValue(new Error('tasks read failed')),
      listSources: vi.fn().mockResolvedValue([
        makeSource({
          id: 'git-error',
          sourceType: 'GIT',
          displayName: 'Work Git',
          health: { status: 'ERROR', reason: null, checkedAt: HEALTH_AT },
        }),
      ]),
    });
    renderOverview(api);

    const attention = screen.getByRole('region', { name: 'Needs Attention' });
    const sourceList = await within(attention).findByRole('list', { name: '需要关注的来源' });
    expect(flat(sourceList)).toContain('Work Git');
    expect(flat(sourceList)).toContain('来源健康检查失败');
    const alert = await within(attention).findByText(/无法读取 Tasks/);
    expect(alert.closest('[role="alert"]')).toBeTruthy();
    const text = flat(attention);
    expect(text).toContain('tasks read failed');
    expect(text).toContain('逾期 Task 可能不完整');
    expect(within(attention).getByText('部分数据不可用')).toBeTruthy();
    expect(within(attention).queryByText('0 项')).toBeNull();
    expect(within(attention).queryByText('当前没有需要关注的事项。')).toBeNull();
  });

  it('does not show an all-clear line when a refresh fails with previously empty last-good data', async () => {
    const listSources = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('sources refresh failed'));
    renderOverview(makeApi({ listSources }));

    const attention = screen.getByRole('region', { name: 'Needs Attention' });
    await within(attention).findByText('当前没有需要关注的事项。');
    expect(within(attention).getByText('0 项')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '刷新 Overview' }));
    await waitFor(() =>
      expect(within(attention).getByText('部分数据不可用')).toBeTruthy(),
    );
    expect(within(attention).getByRole('alert').textContent).toContain('sources refresh failed');
    expect(within(attention).queryByText('当前没有需要关注的事项。')).toBeNull();
  });
});
