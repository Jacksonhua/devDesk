import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import stylesCss from './styles.css?raw';
import type { ActivityEvent, DesktopApi, Project } from './api';
import ActivityPage from './pages/ActivityPage';
import { localTimestamp } from './pages/projectFormat';

/** Local wall-clock time constructor (month is 0-based, exactly like `Date`). */
function at(
  year: number,
  monthIndex: number,
  day: number,
  hours = 0,
  minutes = 0,
  seconds = 0,
  milliseconds = 0,
): number {
  return new Date(year, monthIndex, day, hours, minutes, seconds, milliseconds).getTime();
}

// Wednesday 2026-12-16 10:00 local. Its Monday-start week is 2026-12-14 … 2026-12-20.
const NOW_MS = at(2026, 11, 16, 10, 0, 0, 0);

function makeEvent(overrides: Partial<ActivityEvent> = {}): ActivityEvent {
  return {
    id: 'event-1',
    projectId: null,
    sourceType: 'TASK',
    sourceId: 'task-1',
    eventType: 'TASK_CREATED',
    title: 'Timeline task',
    description: null,
    payloadJson: '{"status":"BACKLOG"}',
    occurredAt: at(2026, 11, 16, 9, 0, 0, 0),
    collectedAt: at(2026, 11, 16, 9, 0, 0, 0),
    timeSource: 'user_operation',
    isBackfilled: false,
    dedupeKey: 'task:task-1:created',
    ...overrides,
  };
}

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: 'project-a',
    name: 'Alpha Project',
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

function makeApi(overrides: Partial<DesktopApi> = {}): DesktopApi {
  return {
    getStartupStatus: vi.fn().mockResolvedValue({ state: 'ready' }),
    retryStartup: vi.fn(),
    getHealth: vi.fn().mockResolvedValue(null),
    listPersistenceChecks: vi.fn().mockResolvedValue([]),
    createPersistenceCheck: vi.fn(),
    listProjects: vi.fn().mockResolvedValue([]),
    pickProjectDirectory: vi.fn().mockResolvedValue(null),
    scanProjectDirectory: vi.fn(),
    confirmProjectCandidate: vi.fn(),
    getProject: vi.fn(),
    refreshProject: vi.fn(),
    setProjectArchived: vi.fn(),
    mergeProjects: vi.fn(),
    splitProject: vi.fn(),
    addGitRootToProject: vi.fn(),
    addNonGitRootToProject: vi.fn(),
    shareProjectPath: vi.fn(),
    removeProjectPath: vi.fn(),
    listSources: vi.fn().mockResolvedValue([]),
    setSourceEnabled: vi.fn(),
    refreshSource: vi.fn(),
    confirmProjectRepo: vi.fn(),
    updateProjectRepo: vi.fn(),
    removeProjectRepo: vi.fn(),
    getGitHubConnection: vi.fn(),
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

function renderPage(api: DesktopApi) {
  return render(<ActivityPage api={api} />);
}

function idsIn(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll<HTMLElement>('article[data-event-id]')).map(
    (article) => article.dataset.eventId ?? '',
  );
}

function cardIn(container: HTMLElement, id: string): HTMLElement {
  const card = container.querySelector<HTMLElement>(`article[data-event-id="${id}"]`);
  if (!card) throw new Error(`activity card not found: ${id}`);
  return card;
}

function calledApiNames(api: DesktopApi): string[] {
  return Object.entries(api)
    .filter(
      (entry) =>
        vi.isMockFunction(entry[1]) &&
        (entry[1] as unknown as { mock: { calls: unknown[] } }).mock.calls.length > 0,
    )
    .map(([name]) => name)
    .sort();
}

let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  // Fake only Date: async React Testing Library helpers keep using real timers.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW_MS);
  // React logs duplicate-key warnings through console.error; fail the test if any appears.
  consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  expect(consoleErrorSpy).not.toHaveBeenCalled();
  consoleErrorSpy.mockRestore();
  vi.useRealTimers();
});

describe('Activity timeline page', () => {
  it('loads through the typed API, defaults to Today and shows occurrence and confirmation time separately', async () => {
    const occurredAt = at(2026, 11, 16, 0, 30, 0, 0);
    const collectedAt = at(2026, 11, 16, 1, 0, 0, 0);
    const todayEvent = makeEvent({
      id: 'today-early',
      title: 'Early task',
      occurredAt,
      collectedAt,
      payloadJson: '{"status":"TODO"}',
    });
    const yesterdayEvent = makeEvent({
      id: 'yesterday-late',
      title: 'Yesterday task',
      occurredAt: at(2026, 11, 15, 23, 30),
      collectedAt: at(2026, 11, 15, 23, 30),
    });
    const api = makeApi({
      listActivityEvents: vi.fn().mockResolvedValue([todayEvent, yesterdayEvent]),
      listProjects: vi.fn().mockResolvedValue([makeProject()]),
    });
    renderPage(api);

    expect(screen.getByRole('heading', { level: 1, name: 'Activity' })).toBeTruthy();
    expect(screen.getByText('正在读取 Activity…')).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: '刷新 Activity' }) as HTMLButtonElement).disabled,
    ).toBe(true);

    const timeline = await screen.findByRole('region', { name: 'Activity 时间线' });
    expect(screen.queryByText('正在读取 Activity…')).toBeNull();
    expect(
      (screen.getByRole('button', { name: '刷新 Activity' }) as HTMLButtonElement).disabled,
    ).toBe(false);

    const todayButton = screen.getByRole('button', { name: '今天' });
    expect(todayButton.getAttribute('aria-pressed')).toBe('true');
    for (const other of ['昨天', '本周', '自定义范围']) {
      expect(screen.getByRole('button', { name: other }).getAttribute('aria-pressed')).toBe('false');
    }
    expect(screen.getByText(/当前范围：今天 · 2026-12-16/)).toBeTruthy();
    expect(screen.getByText(/本地时区：/)).toBeTruthy();

    expect(idsIn(timeline)).toEqual(['today-early']);
    expect(within(timeline).getByRole('heading', { level: 2, name: '今天 · 2026-12-16' })).toBeTruthy();
    expect(timeline.querySelector('[data-event-id="yesterday-late"]')).toBeNull();

    const article = cardIn(timeline, 'today-early');
    expect(within(article).getByRole('heading', { level: 3, name: '创建 Task「Early task」' })).toBeTruthy();
    expect(article.textContent).toContain('初始状态：TODO · 待办');
    expect(within(article).getByText('发生时间')).toBeTruthy();
    expect(within(article).getByText('DevDesk 确认时间')).toBeTruthy();

    const occurredTime = article.querySelector('[data-time-field="occurred"] time');
    const collectedTime = article.querySelector('[data-time-field="collected"] time');
    expect(occurredTime?.getAttribute('dateTime')).toBe(new Date(occurredAt).toISOString());
    expect(collectedTime?.getAttribute('dateTime')).toBe(new Date(collectedAt).toISOString());
    expect(occurredTime?.textContent).toBe(localTimestamp(occurredAt));
    expect(collectedTime?.textContent).toBe(localTimestamp(collectedAt));
    expect(occurredTime?.textContent).not.toBe(collectedTime?.textContent);

    expect(article.textContent).toContain('Task');
    expect(article.textContent).toContain('TASK');
    expect(article.textContent).toContain('TASK_CREATED');
    expect(article.textContent).toContain('未关联 Project');
    expect(article.textContent).toContain('user_operation');

    expect(api.listActivityEvents).toHaveBeenCalledOnce();
    expect(api.listProjects).toHaveBeenCalledOnce();
    expect(calledApiNames(api)).toEqual(['listActivityEvents', 'listProjects']);
    // Timeline cards contain no mutation controls at all.
    expect(within(timeline).queryAllByRole('button')).toHaveLength(0);
  });

  it('shows an honest empty state for a range without evidence and keeps the range controls usable', async () => {
    const yesterdayOnly = makeEvent({
      id: 'yesterday-only',
      title: 'Only yesterday',
      occurredAt: at(2026, 11, 15, 12, 0),
      collectedAt: at(2026, 11, 15, 12, 0),
    });
    const api = makeApi({ listActivityEvents: vi.fn().mockResolvedValue([yesterdayOnly]) });
    renderPage(api);

    const timeline = await screen.findByRole('region', { name: 'Activity 时间线' });
    expect(within(timeline).getByText('所选范围内没有已确认发生时间的记录')).toBeTruthy();
    expect(within(timeline).getByText(/这不代表没有发生/)).toBeTruthy();
    expect(timeline.querySelector('[data-state="empty"]')).not.toBeNull();
    expect(within(timeline).queryAllByRole('article')).toHaveLength(0);
    expect(within(timeline).queryByRole('heading', { name: '发生时间未知 · 仅检测到' })).toBeNull();
    expect(screen.getByText(/所选范围已确认发生 0 条/)).toBeTruthy();
    expect(timeline.querySelector('[data-event-id="yesterday-only"]')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '昨天' }));
    expect(await within(timeline).findByRole('article')).toBeTruthy();
    expect(
      within(timeline).getByRole('heading', { level: 2, name: '昨天 · 2026-12-15' }),
    ).toBeTruthy();
    expect(within(timeline).queryByText('所选范围内没有已确认发生时间的记录')).toBeNull();
    expect(idsIn(timeline)).toEqual(['yesterday-only']);
  });

  it('surfaces an Activity read error with retry, and retry reads again into the real timeline', async () => {
    const todayEvent = makeEvent();
    const listActivityEvents = vi
      .fn()
      .mockRejectedValueOnce(new Error('IPC 读取失败：database busy'))
      .mockResolvedValue([todayEvent]);
    const listProjects = vi.fn().mockResolvedValue([]);
    const api = makeApi({ listActivityEvents, listProjects });
    renderPage(api);

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('无法读取 Activity')).toBeTruthy();
    expect(within(alert).getByText('IPC 读取失败：database busy')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: '时间范围' })).toBeNull();
    expect(screen.queryByText('所选范围内没有已确认发生时间的记录')).toBeNull();
    expect(screen.queryByRole('article')).toBeNull();

    fireEvent.click(within(alert).getByRole('button', { name: '重试' }));
    const timeline = await screen.findByRole('region', { name: 'Activity 时间线' });
    expect(idsIn(timeline)).toEqual(['event-1']);
    expect(screen.queryByText('无法读取 Activity')).toBeNull();
    expect(listActivityEvents).toHaveBeenCalledTimes(2);
    expect(listProjects).toHaveBeenCalledTimes(2);
  });

  it('shows an honest error instead of unlabeled events when Project context cannot be read, and retries both reads', async () => {
    const todayEvent = makeEvent({ projectId: 'project-a' });
    const listActivityEvents = vi.fn().mockResolvedValue([todayEvent]);
    const listProjects = vi
      .fn()
      .mockRejectedValueOnce(new Error('Project 列表读取失败'))
      .mockResolvedValue([makeProject({ id: 'project-a', name: 'Alpha Project' })]);
    const api = makeApi({ listActivityEvents, listProjects });
    renderPage(api);

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('无法读取 Activity')).toBeTruthy();
    expect(within(alert).getByText('Project 列表读取失败')).toBeTruthy();
    // Events are not rendered with missing project attribution.
    expect(screen.queryByRole('article')).toBeNull();

    fireEvent.click(within(alert).getByRole('button', { name: '重试' }));
    const timeline = await screen.findByRole('region', { name: 'Activity 时间线' });
    expect(cardIn(timeline, 'event-1').textContent).toContain('Alpha Project');
    expect(listActivityEvents).toHaveBeenCalledTimes(2);
    expect(listProjects).toHaveBeenCalledTimes(2);
  });

  it('Today and Yesterday run from local midnight to local midnight, excluding the exact next boundary', async () => {
    const events: ActivityEvent[] = [
      makeEvent({
        id: 'previous-day-last-ms',
        title: 'Previous day last millisecond',
        occurredAt: at(2026, 11, 15, 23, 59, 59, 999),
        collectedAt: at(2026, 11, 15, 23, 59, 59, 999),
      }),
      makeEvent({
        id: 'today-start',
        title: 'Today exact start',
        occurredAt: at(2026, 11, 16, 0, 0, 0, 0),
        collectedAt: at(2026, 11, 16, 0, 0, 0, 0),
      }),
      makeEvent({
        id: 'today-early-local',
        title: 'Today early local',
        occurredAt: at(2026, 11, 16, 0, 30, 0, 0),
        collectedAt: at(2026, 11, 16, 0, 30, 0, 0),
      }),
      makeEvent({
        id: 'today-last-ms',
        title: 'Today last millisecond',
        occurredAt: at(2026, 11, 16, 23, 59, 59, 999),
        collectedAt: at(2026, 11, 16, 23, 59, 59, 999),
      }),
      makeEvent({
        id: 'tomorrow-start',
        title: 'Tomorrow exact start',
        occurredAt: at(2026, 11, 17, 0, 0, 0, 0),
        collectedAt: at(2026, 11, 17, 0, 0, 0, 0),
      }),
    ];
    const api = makeApi({ listActivityEvents: vi.fn().mockResolvedValue(events) });
    renderPage(api);
    const timeline = await screen.findByRole('region', { name: 'Activity 时间线' });

    // Occurrence desc inside the local Today bucket. The 00:30 local instant sits on the
    // previous UTC date in UTC+8 and must still be bucketed under local 2026-12-16.
    expect(idsIn(timeline)).toEqual(['today-last-ms', 'today-early-local', 'today-start']);
    expect(
      within(timeline).getByRole('heading', { level: 2, name: '今天 · 2026-12-16' }),
    ).toBeTruthy();
    expect(timeline.querySelector('[data-date="2026-12-15"]')).toBeNull();
    expect(timeline.querySelector('[data-event-id="previous-day-last-ms"]')).toBeNull();
    expect(timeline.querySelector('[data-event-id="tomorrow-start"]')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '昨天' }));
    expect(idsIn(timeline)).toEqual(['previous-day-last-ms']);
    expect(
      within(timeline).getByRole('heading', { level: 2, name: '昨天 · 2026-12-15' }),
    ).toBeTruthy();
    expect(timeline.querySelector('[data-date="2026-12-16"]')).toBeNull();
  });

  it('This Week runs local Monday 00:00 to next Monday 00:00 and groups a whole local week newest date first', async () => {
    const events = [
      makeEvent({
        id: 'previous-week-last-ms',
        title: 'Previous week',
        occurredAt: at(2026, 11, 13, 23, 59, 59, 999),
        collectedAt: at(2026, 11, 13, 23, 59, 59, 999),
      }),
      makeEvent({
        id: 'week-start-monday',
        title: 'Monday start',
        occurredAt: at(2026, 11, 14, 0, 0, 0, 0),
        collectedAt: at(2026, 11, 14, 0, 0, 0, 0),
      }),
      makeEvent({
        id: 'tuesday-last-ms',
        title: 'Tuesday last',
        occurredAt: at(2026, 11, 15, 23, 59, 59, 999),
        collectedAt: at(2026, 11, 15, 23, 59, 59, 999),
      }),
      makeEvent({
        id: 'wednesday-morning',
        title: 'Wednesday morning',
        occurredAt: at(2026, 11, 16, 9, 0, 0, 0),
        collectedAt: at(2026, 11, 16, 9, 0, 0, 0),
      }),
      makeEvent({
        id: 'thursday-start',
        title: 'Thursday start',
        occurredAt: at(2026, 11, 17, 0, 0, 0, 0),
        collectedAt: at(2026, 11, 17, 0, 0, 0, 0),
      }),
      makeEvent({
        id: 'sunday-last-ms',
        title: 'Sunday last',
        occurredAt: at(2026, 11, 20, 23, 59, 59, 999),
        collectedAt: at(2026, 11, 20, 23, 59, 59, 999),
      }),
      makeEvent({
        id: 'next-monday-start',
        title: 'Next Monday',
        occurredAt: at(2026, 11, 21, 0, 0, 0, 0),
        collectedAt: at(2026, 11, 21, 0, 0, 0, 0),
      }),
    ];
    const api = makeApi({ listActivityEvents: vi.fn().mockResolvedValue(events) });
    renderPage(api);
    const timeline = await screen.findByRole('region', { name: 'Activity 时间线' });

    fireEvent.click(screen.getByRole('button', { name: '本周' }));
    expect(screen.getByRole('button', { name: '本周' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText(/当前范围：本周 · 2026-12-14（周一）至 2026-12-20（周日）/)).toBeTruthy();
    expect(screen.getByText(/周一为一周起点/)).toBeTruthy();

    expect(idsIn(timeline)).toEqual([
      'sunday-last-ms',
      'thursday-start',
      'wednesday-morning',
      'tuesday-last-ms',
      'week-start-monday',
    ]);
    const daySections = Array.from(
      timeline.querySelectorAll<HTMLElement>('section.activity-day[data-date]'),
    );
    expect(daySections.map((section) => section.dataset.date)).toEqual([
      '2026-12-20',
      '2026-12-17',
      '2026-12-16',
      '2026-12-15',
      '2026-12-14',
    ]);
    expect(
      within(daySections[0]).getByRole('heading', { level: 2, name: '2026-12-20 · 周日' }),
    ).toBeTruthy();
    expect(
      within(daySections[1]).getByRole('heading', { level: 2, name: '2026-12-17 · 周四' }),
    ).toBeTruthy();
    expect(
      within(daySections[2]).getByRole('heading', { level: 2, name: '今天 · 2026-12-16' }),
    ).toBeTruthy();
    expect(
      within(daySections[3]).getByRole('heading', { level: 2, name: '昨天 · 2026-12-15' }),
    ).toBeTruthy();
    expect(
      within(daySections[4]).getByRole('heading', { level: 2, name: '2026-12-14 · 周一' }),
    ).toBeTruthy();

    const shown = idsIn(timeline);
    expect(shown).not.toContain('previous-week-last-ms');
    expect(shown).not.toContain('next-monday-start');
  });

  it('Custom Range includes both local dates, validates input and suppresses misleading results when invalid', async () => {
    const events = [
      makeEvent({
        id: 'dec9-last-ms',
        title: 'Dec 9',
        occurredAt: at(2026, 11, 9, 23, 59, 59, 999),
        collectedAt: at(2026, 11, 9, 23, 59, 59, 999),
      }),
      makeEvent({
        id: 'dec10-start',
        title: 'Dec 10',
        occurredAt: at(2026, 11, 10, 0, 0, 0, 0),
        collectedAt: at(2026, 11, 10, 0, 0, 0, 0),
      }),
      makeEvent({
        id: 'dec11-last-ms',
        title: 'Dec 11',
        occurredAt: at(2026, 11, 11, 23, 59, 59, 999),
        collectedAt: at(2026, 11, 11, 23, 59, 59, 999),
      }),
      makeEvent({
        id: 'dec12-start',
        title: 'Dec 12',
        occurredAt: at(2026, 11, 12, 0, 0, 0, 0),
        collectedAt: at(2026, 11, 12, 0, 0, 0, 0),
      }),
      makeEvent({
        id: 'unknown-dec10',
        title: 'Unknown dec10',
        occurredAt: null,
        collectedAt: at(2026, 11, 10, 8, 0),
      }),
    ];
    const api = makeApi({ listActivityEvents: vi.fn().mockResolvedValue(events) });
    renderPage(api);
    await screen.findByRole('region', { name: 'Activity 时间线' });

    fireEvent.click(screen.getByRole('button', { name: '自定义范围' }));
    const fromInput = screen.getByLabelText('开始日期') as HTMLInputElement;
    const toInput = screen.getByLabelText('结束日期') as HTMLInputElement;
    expect(fromInput.type).toBe('date');
    expect(toInput.type).toBe('date');
    expect(fromInput.value).toBe('2026-12-16');
    expect(toInput.value).toBe('2026-12-16');

    fireEvent.change(fromInput, { target: { value: '2026-12-10' } });
    fireEvent.change(toInput, { target: { value: '2026-12-11' } });
    let timeline = screen.getByRole('region', { name: 'Activity 时间线' });
    expect(
      screen.getByText(/当前范围：自定义 · 2026-12-10 至 2026-12-11（含起止日期/),
    ).toBeTruthy();
    expect(idsIn(timeline)).toEqual(['dec11-last-ms', 'dec10-start', 'unknown-dec10']);
    expect(
      Array.from(timeline.querySelectorAll<HTMLElement>('section.activity-day[data-date]')).map(
        (section) => section.dataset.date,
      ),
    ).toEqual(['2026-12-11', '2026-12-10']);
    expect(
      within(timeline).getByRole('heading', { level: 2, name: '2026-12-11 · 周五' }),
    ).toBeTruthy();
    expect(
      within(timeline).getByRole('heading', { level: 2, name: '2026-12-10 · 周四' }),
    ).toBeTruthy();
    expect(idsIn(timeline)).not.toContain('dec9-last-ms');
    expect(idsIn(timeline)).not.toContain('dec12-start');

    // Reversed range: clear error and no results / empty-state claim / unknown section.
    fireEvent.change(fromInput, { target: { value: '2026-12-12' } });
    expect(screen.getByRole('alert').textContent).toContain('开始日期不能晚于结束日期。');
    expect(screen.queryByRole('region', { name: 'Activity 时间线' })).toBeNull();
    expect(screen.queryByRole('article')).toBeNull();
    expect(screen.queryByText('所选范围内没有已确认发生时间的记录')).toBeNull();
    expect(screen.queryByRole('heading', { name: '发生时间未知 · 仅检测到' })).toBeNull();
    expect(screen.queryByText(/所选范围已确认发生/)).toBeNull();

    // Empty date: validation error, no results.
    fireEvent.change(fromInput, { target: { value: '' } });
    expect(screen.getByRole('alert').textContent).toContain('请选择开始日期和结束日期。');
    expect(screen.queryByRole('article')).toBeNull();

    // Fixing the range restores real results and removes the error.
    fireEvent.change(fromInput, { target: { value: '2026-12-10' } });
    timeline = screen.getByRole('region', { name: 'Activity 时间线' });
    expect(idsIn(timeline)).toEqual(['dec11-last-ms', 'dec10-start', 'unknown-dec10']);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('orders known events by occurredAt desc, collectedAt desc, id asc; groups newest date first; orders unknown by collectedAt desc then id asc', async () => {
    const events = [
      makeEvent({
        id: 'g1',
        title: 'G1',
        occurredAt: at(2026, 11, 16, 8, 0),
        collectedAt: at(2026, 11, 16, 23, 0),
      }),
      makeEvent({
        id: 'g4',
        title: 'G4',
        occurredAt: at(2026, 11, 17, 12, 0),
        collectedAt: at(2026, 11, 17, 12, 5),
      }),
      makeEvent({
        id: 'g5',
        title: 'G5',
        occurredAt: at(2026, 11, 18, 0, 0),
        collectedAt: at(2026, 11, 18, 0, 0),
      }),
      makeEvent({
        id: 'g2',
        title: 'G2',
        occurredAt: at(2026, 11, 17, 12, 0),
        collectedAt: at(2026, 11, 17, 12, 0),
      }),
      makeEvent({
        id: 'g3',
        title: 'G3',
        occurredAt: at(2026, 11, 17, 12, 0),
        collectedAt: at(2026, 11, 17, 12, 5),
      }),
      makeEvent({
        id: 'u-old',
        title: 'U old',
        occurredAt: null,
        collectedAt: at(2026, 11, 16, 13, 0),
      }),
      makeEvent({
        id: 'u-tie-b',
        title: 'U tie b',
        occurredAt: null,
        collectedAt: at(2026, 11, 17, 13, 0),
      }),
      makeEvent({
        id: 'u-tie-a',
        title: 'U tie a',
        occurredAt: null,
        collectedAt: at(2026, 11, 17, 13, 0),
      }),
    ];
    const api = makeApi({ listActivityEvents: vi.fn().mockResolvedValue(events) });
    renderPage(api);
    const timeline = await screen.findByRole('region', { name: 'Activity 时间线' });

    fireEvent.click(screen.getByRole('button', { name: '自定义范围' }));
    fireEvent.change(screen.getByLabelText('开始日期'), { target: { value: '2026-12-16' } });
    fireEvent.change(screen.getByLabelText('结束日期'), { target: { value: '2026-12-18' } });

    expect(idsIn(timeline)).toEqual([
      'g5',
      'g3',
      'g4',
      'g2',
      'g1',
      'u-tie-a',
      'u-tie-b',
      'u-old',
    ]);
    const sections = Array.from(
      timeline.querySelectorAll<HTMLElement>('section.activity-day[data-date]'),
    );
    expect(sections.map((section) => section.dataset.date)).toEqual([
      '2026-12-18',
      '2026-12-17',
      '2026-12-16',
    ]);
    expect(
      Array.from(sections[1].querySelectorAll<HTMLElement>('article[data-event-id]')).map(
        (article) => article.dataset.eventId,
      ),
    ).toEqual(['g3', 'g4', 'g2']);
    expect(
      screen.getByText(
        /所选范围已确认发生 5 条 · 另有 3 条发生时间未知，仅检测到，不计入范围/,
      ),
    ).toBeTruthy();
    // The unknown section is rendered after every confirmed date section.
    expect(timeline.lastElementChild?.classList.contains('activity-unknown')).toBe(true);
  });

  it('keeps unknown-occurrence observations only in the separate “发生时间未知 · 仅检测到” section for every valid range', async () => {
    const unknownTodayCollected = makeEvent({
      id: 'unknown-a',
      title: 'Detected only A',
      occurredAt: null,
      collectedAt: at(2026, 11, 16, 9, 15),
    });
    const unknownOlder = makeEvent({
      id: 'unknown-b',
      title: 'Detected only B',
      occurredAt: null,
      collectedAt: at(2026, 11, 10, 9, 15),
    });
    const knownYesterday = makeEvent({
      id: 'known-yesterday',
      title: 'Known yesterday',
      occurredAt: at(2026, 11, 15, 9, 0),
      collectedAt: at(2026, 11, 15, 9, 0),
    });
    const api = makeApi({
      listActivityEvents: vi
        .fn()
        .mockResolvedValue([unknownOlder, unknownTodayCollected, knownYesterday]),
    });
    renderPage(api);
    const timeline = await screen.findByRole('region', { name: 'Activity 时间线' });

    // Today has no confirmed occurrence, yet the unknown observations stay discoverable.
    expect(within(timeline).getByText('所选范围内没有已确认发生时间的记录')).toBeTruthy();
    expect(
      within(timeline).getByText(/下方另有 2 条发生时间未知、仅检测到的观察/),
    ).toBeTruthy();
    const unknownHeading = within(timeline).getByRole('heading', {
      level: 2,
      name: '发生时间未知 · 仅检测到',
    });
    const unknownSection = unknownHeading.closest('section');
    if (!unknownSection) throw new Error('unknown section missing');
    expect(unknownSection.querySelectorAll('article[data-event-id]')).toHaveLength(2);
    expect(
      Array.from(unknownSection.querySelectorAll<HTMLElement>('article[data-event-id]')).map(
        (article) => article.dataset.eventId,
      ),
    ).toEqual(['unknown-a', 'unknown-b']);
    expect(timeline.querySelectorAll('section.activity-day[data-date] article')).toHaveLength(0);
    expect(
      screen.getByText(/所选范围已确认发生 0 条 · 另有 2 条发生时间未知，仅检测到，不计入范围/),
    ).toBeTruthy();

    const unknownCard = cardIn(timeline, 'unknown-a');
    const occurredField = unknownCard.querySelector('[data-time-field="occurred"]');
    expect(occurredField?.textContent).toContain('发生时间未知');
    expect(occurredField?.querySelector('time')).toBeNull();
    expect(occurredField?.textContent).not.toContain('2026');
    const collectedField = unknownCard.querySelector('[data-time-field="collected"]');
    expect(collectedField?.textContent).toContain('检测到');
    expect(collectedField?.querySelector('time')?.getAttribute('dateTime')).toBe(
      new Date(unknownTodayCollected.collectedAt).toISOString(),
    );
    expect(collectedField?.querySelector('time')?.textContent).toBe(
      localTimestamp(unknownTodayCollected.collectedAt),
    );
    expect(unknownCard.textContent).not.toContain('已确认发生');
    expect(unknownCard.textContent).toContain('未关联 Project');
    expect(unknownCard.getAttribute('aria-label')).toContain('发生时间未知');

    // Yesterday: one confirmed bucket plus the same separate unknown section.
    fireEvent.click(screen.getByRole('button', { name: '昨天' }));
    expect(idsIn(timeline)).toEqual(['known-yesterday', 'unknown-a', 'unknown-b']);
    expect(
      within(timeline).getByRole('heading', { level: 2, name: '昨天 · 2026-12-15' }),
    ).toBeTruthy();
    expect(
      within(timeline).getByRole('heading', { level: 2, name: '发生时间未知 · 仅检测到' }),
    ).toBeTruthy();

    // This Week: still separate, never merged into the confirmed date buckets.
    fireEvent.click(screen.getByRole('button', { name: '本周' }));
    expect(
      within(timeline).getByRole('heading', { level: 2, name: '发生时间未知 · 仅检测到' }),
    ).toBeTruthy();
    const knownIdsInWeek = Array.from(
      timeline.querySelectorAll<HTMLElement>('section.activity-day[data-date] article[data-event-id]'),
    ).map((article) => article.dataset.eventId);
    expect(knownIdsInWeek).toEqual(['known-yesterday']);

    // Custom valid range far in the past: no known events, unknown section still explicitly
    // outside the selected range.
    fireEvent.click(screen.getByRole('button', { name: '自定义范围' }));
    fireEvent.change(screen.getByLabelText('开始日期'), { target: { value: '2020-01-01' } });
    fireEvent.change(screen.getByLabelText('结束日期'), { target: { value: '2020-01-02' } });
    expect(screen.getByText('所选范围内没有已确认发生时间的记录')).toBeTruthy();
    expect(
      within(timeline).getByRole('heading', { level: 2, name: '发生时间未知 · 仅检测到' }),
    ).toBeTruthy();
    expect(
      screen.getByText(/所选范围已确认发生 0 条 · 另有 2 条发生时间未知/),
    ).toBeTruthy();
    expect(timeline.querySelectorAll('section.activity-day[data-date]')).toHaveLength(0);
  });

  it('renders every controlled TASK_* event type readably with localized before → after states and a source/project context', async () => {
    const events = [
      makeEvent({
        id: 'created',
        projectId: 'project-a',
        eventType: 'TASK_CREATED',
        title: 'Task A',
        payloadJson: '{"status":"BACKLOG"}',
      }),
      makeEvent({
        id: 'changed',
        projectId: 'project-a',
        eventType: 'TASK_STATUS_CHANGED',
        title: 'Task A',
        payloadJson: '{"fromStatus":"TODO","toStatus":"REVIEW"}',
      }),
      makeEvent({
        id: 'completed',
        projectId: 'project-a',
        eventType: 'TASK_COMPLETED',
        title: 'Task A',
        payloadJson: '{"fromStatus":"REVIEW","toStatus":"DONE"}',
      }),
      makeEvent({
        id: 'deleted',
        projectId: 'project-a',
        eventType: 'TASK_DELETED',
        title: 'Task A',
        payloadJson: '{"status":"IN_PROGRESS"}',
      }),
      makeEvent({
        id: 'restored',
        projectId: 'project-a',
        eventType: 'TASK_RESTORED',
        title: 'Task A',
        payloadJson: '{"status":"DONE"}',
      }),
    ];
    const api = makeApi({
      listActivityEvents: vi.fn().mockResolvedValue(events),
      listProjects: vi.fn().mockResolvedValue([makeProject({ id: 'project-a', name: 'Alpha Project' })]),
    });
    renderPage(api);
    const timeline = await screen.findByRole('region', { name: 'Activity 时间线' });
    const cards = Array.from(timeline.querySelectorAll<HTMLElement>('article[data-event-id]'));
    expect(cards).toHaveLength(5);
    // Same Task title snapshot, but every card exposes a distinct accessible name.
    expect(new Set(cards.map((card) => card.getAttribute('aria-label'))).size).toBe(5);

    const created = cardIn(timeline, 'created');
    expect(
      within(created).getByRole('heading', { level: 3, name: '创建 Task「Task A」' }),
    ).toBeTruthy();
    expect(created.textContent).toContain('初始状态：BACKLOG · 待整理');

    const changed = cardIn(timeline, 'changed');
    expect(changed.textContent).toContain('状态变更「Task A」');
    expect(changed.textContent).toContain('TODO · 待办 → REVIEW · 待评审');

    const completed = cardIn(timeline, 'completed');
    expect(completed.textContent).toContain('完成 Task「Task A」');
    expect(completed.textContent).toContain('REVIEW · 待评审 → DONE · 已完成');

    const deleted = cardIn(timeline, 'deleted');
    expect(deleted.textContent).toContain('删除 Task「Task A」（可恢复）');
    expect(deleted.textContent).toContain('删除时状态：IN_PROGRESS · 进行中');

    const restored = cardIn(timeline, 'restored');
    expect(restored.textContent).toContain('恢复 Task「Task A」');
    expect(restored.textContent).toContain('恢复时状态：DONE · 已完成');

    for (const card of cards) {
      expect(card.textContent).toContain('Task');
      expect(card.textContent).toContain('TASK');
      expect(card.textContent).toContain('Alpha Project');
      expect(card.textContent).not.toContain('fromStatus');
      expect(card.textContent).not.toContain('toStatus');
      expect(card.textContent).not.toContain('payloadJson');
      expect(card.textContent).not.toContain('{');
    }
    expect(cardIn(timeline, 'created').textContent).toContain('TASK_CREATED');
    expect(cardIn(timeline, 'changed').textContent).toContain('TASK_STATUS_CHANGED');
    expect(cardIn(timeline, 'completed').textContent).toContain('TASK_COMPLETED');
    expect(cardIn(timeline, 'deleted').textContent).toContain('TASK_DELETED');
    expect(cardIn(timeline, 'restored').textContent).toContain('TASK_RESTORED');
  });

  it('renders title + raw event type without crashing or inventing statuses when Task payloads are malformed or types are unknown', async () => {
    const events = [
      makeEvent({
        id: 'null-payload',
        eventType: 'TASK_CREATED',
        title: 'Missing payload',
        payloadJson: null,
      }),
      makeEvent({
        id: 'broken-json',
        eventType: 'TASK_STATUS_CHANGED',
        title: 'Broken payload',
        payloadJson: '{broken',
      }),
      makeEvent({
        id: 'bogus-status',
        eventType: 'TASK_STATUS_CHANGED',
        title: 'Bogus status',
        payloadJson: '{"fromStatus":"TODO","toStatus":"NOT_A_STATUS"}',
      }),
      makeEvent({
        id: 'bad-types',
        eventType: 'TASK_COMPLETED',
        title: 'Bad types',
        payloadJson: '{"fromStatus":42,"toStatus":null}',
      }),
      makeEvent({
        id: 'array-payload',
        eventType: 'TASK_DELETED',
        title: 'Array payload',
        payloadJson: '[]',
      }),
      makeEvent({
        id: 'restored-ok',
        eventType: 'TASK_RESTORED',
        title: 'Restored OK',
        payloadJson: '{"status":"DONE"}',
      }),
      makeEvent({
        id: 'future-task',
        eventType: 'TASK_ARCHIVED',
        title: 'Future task event',
        payloadJson: '{"status":"DONE"}',
      }),
    ];
    const api = makeApi({ listActivityEvents: vi.fn().mockResolvedValue(events) });
    renderPage(api);
    const timeline = await screen.findByRole('region', { name: 'Activity 时间线' });
    expect(timeline.querySelectorAll('article[data-event-id]')).toHaveLength(7);

    const text = timeline.textContent ?? '';
    expect(text).not.toContain('NOT_A_STATUS');
    expect(text).not.toContain('{broken');
    expect(text).not.toContain('"status"');
    expect(text).not.toContain('fromStatus');
    expect(text).not.toContain('toStatus');

    const nullPayload = cardIn(timeline, 'null-payload');
    expect(nullPayload.textContent).toContain('创建 Task「Missing payload」');
    expect(nullPayload.textContent).toContain('初始状态未知（事件数据不完整）。');
    expect(nullPayload.textContent).not.toContain('BACKLOG');

    const broken = cardIn(timeline, 'broken-json');
    expect(broken.textContent).toContain('状态变更「Broken payload」');
    expect(broken.textContent).toContain('变更前后的状态未知（事件数据不完整）。');

    const bogus = cardIn(timeline, 'bogus-status');
    expect(bogus.textContent).toContain('TODO · 待办');
    expect(bogus.textContent).toContain('变更后状态未知');
    expect(bogus.textContent).not.toContain('NOT_A_STATUS');

    const badTypes = cardIn(timeline, 'bad-types');
    expect(badTypes.textContent).toContain('事件数据不完整');
    expect(badTypes.textContent).not.toContain('42');
    expect(badTypes.textContent).not.toContain('null');

    const arrayPayload = cardIn(timeline, 'array-payload');
    expect(arrayPayload.textContent).toContain('删除 Task「Array payload」（可恢复）');
    expect(arrayPayload.textContent).toContain('删除时状态未知（事件数据不完整）。');

    expect(cardIn(timeline, 'restored-ok').textContent).toContain('恢复时状态：DONE · 已完成');

    const futureTask = cardIn(timeline, 'future-task');
    expect(futureTask.querySelector('h3')?.textContent).toBe('Future task event');
    expect(futureTask.textContent).toContain('TASK_ARCHIVED');
    expect(futureTask.textContent).toContain('Task');
    // No fabricated Chinese meaning for a Task event type the UI does not know.
    expect(futureTask.textContent).not.toContain('已归档');
    expect(futureTask.textContent).not.toContain('状态变更');
  });

  it('renders future/unknown sources from stored title, source and raw type without inventing meaning; resolves Project context and backfill honestly', async () => {
    const events = [
      makeEvent({
        id: 'git-commit',
        sourceType: 'GIT',
        sourceId: 'a'.repeat(40),
        eventType: 'GIT_COMMIT_CREATED',
        title: 'Fix parser crash',
        description: '2 files changed',
        payloadJson: '{"fromStatus":"TODO","toStatus":"DONE"}',
        occurredAt: at(2026, 11, 16, 8, 0),
        collectedAt: at(2026, 11, 16, 8, 5),
        projectId: 'project-a',
        timeSource: 'git_committer',
        isBackfilled: true,
      }),
      makeEvent({
        id: 'github-future',
        sourceType: 'GITHUB',
        sourceId: 'PR-42',
        eventType: 'GITHUB_PR_READY',
        title: 'PR ready for review',
        payloadJson: null,
        occurredAt: at(2026, 11, 16, 8, 1),
        collectedAt: at(2026, 11, 16, 8, 1),
        projectId: 'project-archived',
        timeSource: null,
      }),
      makeEvent({
        id: 'missing-project',
        sourceType: 'AGENT',
        sourceId: 'session-1',
        eventType: 'AGENT_SESSION_STARTED',
        title: 'Session started',
        payloadJson: null,
        occurredAt: at(2026, 11, 16, 8, 2),
        collectedAt: at(2026, 11, 16, 8, 2),
        projectId: 'project-missing',
      }),
      makeEvent({
        id: 'no-project',
        sourceType: 'SYSTEM',
        sourceId: 'sys-1',
        eventType: 'SYSTEM_NOTICE',
        title: 'Local notice',
        payloadJson: null,
        occurredAt: at(2026, 11, 16, 8, 3),
        collectedAt: at(2026, 11, 16, 8, 3),
        projectId: null,
      }),
    ];
    const projects = [
      makeProject({ id: 'project-a', name: 'Alpha Project' }),
      makeProject({ id: 'project-archived', name: 'Old Project', status: 'archived' }),
    ];
    const api = makeApi({
      listActivityEvents: vi.fn().mockResolvedValue(events),
      listProjects: vi.fn().mockResolvedValue(projects),
    });
    renderPage(api);
    const timeline = await screen.findByRole('region', { name: 'Activity 时间线' });
    expect(timeline.querySelectorAll('article[data-event-id]')).toHaveLength(4);
    expect(timeline.textContent).not.toContain('fromStatus');
    expect(timeline.textContent).not.toContain('TODO · 待办');

    const git = cardIn(timeline, 'git-commit');
    expect(git.querySelector('h3')?.textContent).toBe('提交「Fix parser crash」');
    expect(git.textContent).toContain('提交哈希 aaaaaaaa');
    expect(git.textContent).toContain('Git');
    expect(git.textContent).toContain('GIT');
    expect(git.textContent).toContain('GIT_COMMIT_CREATED');
    expect(git.textContent).toContain('2 files changed');
    expect(git.textContent).toContain('Alpha Project');
    expect(git.textContent).toContain('历史回填');
    expect(git.textContent).toContain('git_committer');
    expect(git.textContent).not.toContain('状态变更');
    expect(git.textContent).not.toContain('已完成');

    const github = cardIn(timeline, 'github-future');
    expect(github.querySelector('h3')?.textContent).toBe('PR ready for review');
    expect(github.textContent).toContain('GitHub');
    expect(github.textContent).toContain('GITHUB');
    expect(github.textContent).toContain('GITHUB_PR_READY');
    expect(github.textContent).toContain('Old Project（已归档）');
    expect(github.textContent).not.toContain('历史回填');

    const missing = cardIn(timeline, 'missing-project');
    expect(missing.textContent).toContain('Session started');
    expect(missing.textContent).toContain('AGENT');
    expect(missing.textContent).toContain('AGENT_SESSION_STARTED');
    expect(missing.textContent).toContain('未知 Project');

    const none = cardIn(timeline, 'no-project');
    expect(none.textContent).toContain('Local notice');
    expect(none.textContent).toContain('SYSTEM');
    expect(none.textContent).toContain('SYSTEM_NOTICE');
    expect(none.textContent).toContain('未关联 Project');
    expect(none.textContent).toContain('sys-1');
    expect(timeline.textContent).not.toContain('GIT_COMMIT_CREATED'.repeat(2));
  });

  it('renders Git commit creation events by committer occurredAt local date and distinguishes backfilled history from live commits', async () => {
    const liveOccurredAt = at(2026, 11, 16, 8, 30);
    const liveCollectedAt = at(2026, 11, 16, 8, 45);
    const backfilledOccurredAt = at(2026, 11, 15, 9, 0);
    const backfilledCollectedAt = at(2026, 11, 16, 9, 30);
    const olderOccurredAt = at(2026, 11, 14, 12, 0);
    const events = [
      makeEvent({
        id: 'git-live',
        sourceType: 'GIT',
        sourceId: 'b'.repeat(40),
        eventType: 'GIT_COMMIT_CREATED',
        title: 'Live commit subject',
        description: null,
        payloadJson: null,
        occurredAt: liveOccurredAt,
        collectedAt: liveCollectedAt,
        projectId: 'project-a',
        timeSource: 'git_committer',
        isBackfilled: false,
      }),
      makeEvent({
        id: 'git-backfilled',
        sourceType: 'GIT',
        sourceId: 'a'.repeat(40),
        eventType: 'GIT_COMMIT_CREATED',
        title: 'Backfill parser fix',
        description: null,
        payloadJson: null,
        occurredAt: backfilledOccurredAt,
        collectedAt: backfilledCollectedAt,
        projectId: 'project-a',
        timeSource: 'git_committer',
        isBackfilled: true,
      }),
      makeEvent({
        id: 'git-older-sha256',
        sourceType: 'GIT',
        sourceId: 'c'.repeat(64),
        eventType: 'GIT_COMMIT_CREATED',
        title: 'SHA256 history commit',
        description: null,
        payloadJson: null,
        occurredAt: olderOccurredAt,
        collectedAt: at(2026, 11, 16, 9, 40),
        projectId: 'project-missing',
        timeSource: 'git_committer',
        isBackfilled: true,
      }),
    ];
    const api = makeApi({
      listActivityEvents: vi.fn().mockResolvedValue(events),
      listProjects: vi.fn().mockResolvedValue([makeProject({ id: 'project-a', name: 'Alpha Project' })]),
    });
    renderPage(api);
    const timeline = await screen.findByRole('region', { name: 'Activity 时间线' });

    // Default Today contains the live commit only; the two backfilled historical commits
    // stay in their committer-local dates and do not appear as "today" events.
    expect(idsIn(timeline)).toEqual(['git-live']);
    expect(timeline.querySelectorAll('section.activity-day')[0]?.getAttribute('data-date')).toBe(
      '2026-12-16',
    );
    const live = cardIn(timeline, 'git-live');
    expect(within(live).getByRole('heading', { level: 3, name: '提交「Live commit subject」' })).toBeTruthy();
    expect(live.textContent).toContain('提交哈希 bbbbbbbb');
    expect(live.textContent).not.toContain('历史回填');
    expect(live.textContent).not.toContain('发生时间来自来源提供的历史记录');
    expect(live.textContent).toContain('Alpha Project');
    expect(live.textContent).toContain('git_committer');
    expect(live.textContent).toContain('GIT_COMMIT_CREATED');
    expect(live.querySelector('[data-time-field="occurred"] time')?.getAttribute('dateTime')).toBe(
      new Date(liveOccurredAt).toISOString(),
    );
    expect(live.querySelector('[data-time-field="collected"] time')?.getAttribute('dateTime')).toBe(
      new Date(liveCollectedAt).toISOString(),
    );
    expect(live.querySelector('[data-time-field="occurred"] time')?.textContent).toBe(
      localTimestamp(liveOccurredAt),
    );
    expect(live.querySelector('[data-time-field="collected"] time')?.textContent).toBe(
      localTimestamp(liveCollectedAt),
    );

    fireEvent.click(screen.getByRole('button', { name: '本周' }));
    expect(idsIn(timeline)).toEqual(['git-live', 'git-backfilled', 'git-older-sha256']);
    expect(
      Array.from(timeline.querySelectorAll('section.activity-day')).map((section) =>
        section.getAttribute('data-date'),
      ),
    ).toEqual(['2026-12-16', '2026-12-15', '2026-12-14']);
    expect(within(timeline).getByRole('heading', { level: 2, name: '今天 · 2026-12-16' })).toBeTruthy();
    expect(within(timeline).getByRole('heading', { level: 2, name: '昨天 · 2026-12-15' })).toBeTruthy();
    expect(within(timeline).getByRole('heading', { level: 2, name: '2026-12-14 · 周一' })).toBeTruthy();

    const backfilled = cardIn(timeline, 'git-backfilled');
    expect(within(backfilled).getByRole('heading', { level: 3, name: '提交「Backfill parser fix」' })).toBeTruthy();
    expect(backfilled.textContent).toContain('提交哈希 aaaaaaaa');
    expect(backfilled.textContent).toContain('历史回填');
    expect(backfilled.textContent).toContain('发生时间来自来源提供的历史记录');
    expect(backfilled.textContent).toContain('git_committer');
    expect(backfilled.querySelector('[data-time-field="occurred"] time')?.getAttribute('dateTime')).toBe(
      new Date(backfilledOccurredAt).toISOString(),
    );
    expect(backfilled.querySelector('[data-time-field="collected"] time')?.getAttribute('dateTime')).toBe(
      new Date(backfilledCollectedAt).toISOString(),
    );
    expect(backfilled.querySelector('[data-time-field="occurred"] time')?.textContent).not.toBe(
      backfilled.querySelector('[data-time-field="collected"] time')?.textContent,
    );

    const older = cardIn(timeline, 'git-older-sha256');
    expect(within(older).getByRole('heading', { level: 3, name: '提交「SHA256 history commit」' })).toBeTruthy();
    expect(older.textContent).toContain('提交哈希 cccccccc');
    expect(older.textContent).toContain('历史回填');
    expect(older.textContent).toContain('未知 Project（未在 Project 列表中找到）');
    expect(older.textContent).toContain('c'.repeat(64));
    expect(calledApiNames(api)).toEqual(['listActivityEvents', 'listProjects']);
  });

  it('never duplicates rows and never calls a write API across range switches and repeated refreshes', async () => {
    const events = [
      makeEvent({
        id: 'today-a',
        title: 'Today A',
        occurredAt: at(2026, 11, 16, 9, 0),
        collectedAt: at(2026, 11, 16, 9, 0),
      }),
      makeEvent({
        id: 'yesterday-a',
        title: 'Yesterday A',
        occurredAt: at(2026, 11, 15, 9, 0),
        collectedAt: at(2026, 11, 15, 9, 0),
      }),
      makeEvent({
        id: 'unknown-a',
        title: 'Unknown A',
        occurredAt: null,
        collectedAt: at(2026, 11, 14, 9, 0),
      }),
    ];
    const listActivityEvents = vi.fn().mockResolvedValue(events);
    const api = makeApi({ listActivityEvents });
    renderPage(api);
    let timeline = await screen.findByRole('region', { name: 'Activity 时间线' });
    expect(idsIn(timeline)).toEqual(['today-a', 'unknown-a']);

    for (const label of ['昨天', '本周', '今天', '昨天', '本周', '今天']) {
      fireEvent.click(screen.getByRole('button', { name: label }));
      const ids = idsIn(timeline);
      expect(ids).toHaveLength(label === '本周' ? 3 : 2);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids).toContain('unknown-a');
      expect(listActivityEvents).toHaveBeenCalledOnce();
    }

    const refresh = screen.getByRole('button', { name: '刷新 Activity' });
    for (let attempt = 0; attempt < 3; attempt += 1) {
      fireEvent.click(refresh);
      await waitFor(() =>
        expect(
          (screen.getByRole('button', { name: '刷新 Activity' }) as HTMLButtonElement).disabled,
        ).toBe(false),
      );
      timeline = await screen.findByRole('region', { name: 'Activity 时间线' });
      expect(idsIn(timeline)).toEqual(['today-a', 'unknown-a']);
    }
    expect(listActivityEvents).toHaveBeenCalledTimes(4);
    expect(screen.getByText(/所选范围已确认发生 1 条 · 另有 1 条发生时间未知/)).toBeTruthy();
    // The page has only the two typed reads; no mutation/refresh-style API is ever called.
    expect(calledApiNames(api)).toEqual(['listActivityEvents', 'listProjects']);
  });

  it('keeps range controls keyboard-operable and the timeline layout wrapped for narrow widths', async () => {
    const api = makeApi({ listActivityEvents: vi.fn().mockResolvedValue([makeEvent()]) });
    renderPage(api);
    const timeline = await screen.findByRole('region', { name: 'Activity 时间线' });
    expect(within(timeline).queryAllByRole('button')).toHaveLength(0);
    expect(screen.getByRole('group', { name: '选择时间范围' })).toBeTruthy();

    for (const label of ['今天', '昨天', '本周', '自定义范围']) {
      const button = screen.getByRole('button', { name: label });
      expect(button.tagName).toBe('BUTTON');
      expect(button.hasAttribute('aria-pressed')).toBe(true);
    }
    expect(screen.getByRole('button', { name: '今天' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: '自定义范围' }).getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(screen.getByRole('button', { name: '自定义范围' }));
    const fromInput = screen.getByLabelText('开始日期');
    const toInput = screen.getByLabelText('结束日期');
    expect(fromInput.tagName).toBe('INPUT');
    expect((fromInput as HTMLInputElement).type).toBe('date');
    expect((toInput as HTMLInputElement).type).toBe('date');
    expect(screen.getByText(/含起止日期/)).toBeTruthy();

    // CSS guards for the 500px-width review: flexible wrapping, breakable long values and a
    // single-column custom range instead of any fixed-width overflow.
    const css = stylesCss.replace(/\s+/g, ' ');
    expect(css).toMatch(/\.activity-card\s*\{[^}]*min-width:\s*0/);
    expect(css).toMatch(/\.activity-card-meta[^{]*\{[^}]*flex-wrap:\s*wrap/);
    expect(css).toMatch(/\.activity-range-buttons\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(css).toMatch(/\.activity-card-head h3\s*\{[^}]*overflow-wrap:\s*anywhere/);
    expect(css).toMatch(
      /@media \(max-width: 560px\)\s*\{\s*\.activity-custom-range\s*\{[^}]*grid-template-columns:\s*(?:minmax\(0,\s*1fr\)|1fr)/,
    );
  });

  it('shows a confirmed GitHub PR merge in Today with source, raw event type, both times and its semantic time source', async () => {
    const occurredAt = at(2026, 11, 16, 8, 15);
    const collectedAt = at(2026, 11, 16, 9, 40);
    const merged = makeEvent({
      id: 'github-pr-merged',
      sourceType: 'GITHUB',
      sourceId: 'github:pr:1001:91',
      eventType: 'GITHUB_PR_MERGED',
      title: 'PR acme/widget #7 已合并：Fix bug',
      description: '观察到的变化：状态 OPEN → MERGED。发生时间取 GitHub merged_at。',
      payloadJson:
        '{"repositoryId":"1001","repositoryFullName":"acme/widget","number":7,"pullRequestId":"91","previousState":"OPEN","state":"MERGED","changed":["state"]}',
      occurredAt,
      collectedAt,
      timeSource: 'github_pr_merged_at',
      dedupeKey: `github:pr:1001:91:merged:${occurredAt}`,
    });
    const api = makeApi({ listActivityEvents: vi.fn().mockResolvedValue([merged]) });
    renderPage(api);
    const timeline = await screen.findByRole('region', { name: 'Activity 时间线' });

    expect(idsIn(timeline)).toEqual(['github-pr-merged']);
    const todaySection = timeline.querySelector<HTMLElement>(
      'section.activity-day[data-date="2026-12-16"]',
    );
    expect(todaySection).not.toBeNull();
    if (!todaySection) throw new Error('Today section missing');
    expect(
      within(todaySection).getByRole('heading', { level: 2, name: '今天 · 2026-12-16' }),
    ).toBeTruthy();
    expect(todaySection.textContent).toContain('已确认发生 1 条');
    expect(timeline.querySelector('section.activity-unknown')).toBeNull();

    const card = cardIn(timeline, 'github-pr-merged');
    expect(card.getAttribute('data-event-type')).toBe('GITHUB_PR_MERGED');
    expect(
      within(card).getByRole('heading', {
        level: 3,
        name: 'PR acme/widget #7 已合并：Fix bug',
      }),
    ).toBeTruthy();
    expect(card.textContent).toContain(
      '观察到的变化：状态 OPEN → MERGED。发生时间取 GitHub merged_at。',
    );
    expect(card.textContent).toContain('github:pr:1001:91');

    const metaCodes = Array.from(card.querySelectorAll<HTMLElement>('.activity-card-meta code'));
    const sourceCode = metaCodes.find((code) => code.textContent === 'GITHUB');
    const eventTypeCode = metaCodes.find((code) => code.textContent === 'GITHUB_PR_MERGED');
    expect(sourceCode?.parentElement?.textContent).toBe('GitHub GITHUB');
    expect(eventTypeCode?.textContent).toBe('GITHUB_PR_MERGED');
    // A non-TASK source keeps its stored title verbatim and gets no fabricated Task wording.
    expect(card.textContent).not.toContain('TASK');
    expect(card.textContent).not.toContain('创建 Task');
    expect(card.textContent).not.toContain('状态变更「');

    const occurredTime = card.querySelector('[data-time-field="occurred"] time');
    const collectedTime = card.querySelector('[data-time-field="collected"] time');
    expect(occurredTime?.getAttribute('dateTime')).toBe(new Date(occurredAt).toISOString());
    expect(collectedTime?.getAttribute('dateTime')).toBe(new Date(collectedAt).toISOString());
    expect(occurredTime?.textContent).toBe(localTimestamp(occurredAt));
    expect(collectedTime?.textContent).toBe(localTimestamp(collectedAt));
    expect(occurredTime?.textContent).not.toBe(collectedTime?.textContent);

    const timeSourceCodes = Array.from(
      card.querySelectorAll<HTMLElement>('.activity-card-times code'),
    );
    expect(timeSourceCodes).toHaveLength(1);
    expect(timeSourceCodes[0].textContent).toBe('github_pr_merged_at');
    expect(timeSourceCodes[0].parentElement?.textContent).toBe(
      'github_pr_merged_at（PR 合并时间）',
    );
  });

  it('places an occurrence-unknown GitHub PR update only in the unknown-time section even when detected today', async () => {
    const collectedAt = at(2026, 11, 16, 9, 50);
    const detected = makeEvent({
      id: 'github-pr-updated-detected',
      sourceType: 'GITHUB',
      sourceId: 'github:pr:1001:91',
      eventType: 'GITHUB_PR_UPDATED',
      title: 'PR acme/widget #7 已更新：New title',
      description:
        '观察到的变化：标题已更新。没有与这些变化严格对应的来源时间，发生时间未知，仅检测到。',
      payloadJson:
        '{"repositoryId":"1001","repositoryFullName":"acme/widget","number":7,"pullRequestId":"91","previousState":"OPEN","state":"OPEN","changed":["title"]}',
      occurredAt: null,
      collectedAt,
      timeSource: null,
      dedupeKey: 'github:pr:1001:91:updated:test-detected',
    });
    const api = makeApi({ listActivityEvents: vi.fn().mockResolvedValue([detected]) });
    renderPage(api);
    const timeline = await screen.findByRole('region', { name: 'Activity 时间线' });

    // Collected today is not an occurrence time: there is no Today date bucket at all.
    expect(timeline.querySelectorAll('section.activity-day[data-date]')).toHaveLength(0);
    expect(timeline.querySelectorAll('section.activity-day[data-date] article')).toHaveLength(0);
    expect(screen.getByText('所选范围内没有已确认发生时间的记录')).toBeTruthy();
    expect(
      screen.getByText(/所选范围已确认发生 0 条 · 另有 1 条发生时间未知，仅检测到，不计入范围/),
    ).toBeTruthy();

    const unknownHeading = within(timeline).getByRole('heading', {
      level: 2,
      name: '发生时间未知 · 仅检测到',
    });
    const unknownSection = unknownHeading.closest('section');
    if (!unknownSection) throw new Error('unknown section missing');
    expect(unknownSection.classList.contains('activity-unknown')).toBe(true);
    expect(
      Array.from(unknownSection.querySelectorAll<HTMLElement>('article[data-event-id]')).map(
        (article) => article.dataset.eventId,
      ),
    ).toEqual(['github-pr-updated-detected']);
    expect(idsIn(timeline)).toEqual(['github-pr-updated-detected']);

    const card = cardIn(timeline, 'github-pr-updated-detected');
    expect(card.classList.contains('is-unknown-time')).toBe(true);
    expect(card.getAttribute('data-event-type')).toBe('GITHUB_PR_UPDATED');
    expect(
      within(card).getByRole('heading', { level: 3, name: 'PR acme/widget #7 已更新：New title' }),
    ).toBeTruthy();
    expect(card.textContent).toContain(
      '观察到的变化：标题已更新。没有与这些变化严格对应的来源时间，发生时间未知，仅检测到。',
    );
    expect(card.textContent).toContain('GitHub');
    expect(card.textContent).toContain('GITHUB_PR_UPDATED');
    expect(card.textContent).not.toContain('TASK');
    expect(within(card).getByText('发生时间未知 · 仅检测到')).toBeTruthy();
    expect(card.getAttribute('aria-label')).toContain('发生时间未知，仅检测到');

    const occurredField = card.querySelector('[data-time-field="occurred"]');
    expect(occurredField?.textContent).toContain('发生时间未知');
    expect(occurredField?.querySelector('time')).toBeNull();
    expect(occurredField?.textContent).not.toContain('2026');
    const collectedField = card.querySelector('[data-time-field="collected"]');
    expect(collectedField?.textContent).toContain('检测到（DevDesk 确认时间）');
    const collectedTime = collectedField?.querySelector('time');
    expect(collectedTime?.getAttribute('dateTime')).toBe(new Date(collectedAt).toISOString());
    expect(collectedTime?.textContent).toBe(localTimestamp(collectedAt));

    // With no timeSource the card shows no time-source row at all.
    expect(card.textContent).not.toContain('时间来源');
    expect(card.querySelector('.activity-card-times code')).toBeNull();
  });

  it('buckets a known GitHub issue close by occurredAt, not collectedAt, and labels its time source', async () => {
    const occurredAt = at(2026, 11, 15, 17, 20);
    const collectedAt = at(2026, 11, 16, 9, 55);
    const closedIssue = makeEvent({
      id: 'github-issue-closed',
      sourceType: 'GITHUB',
      sourceId: 'github:issue:1001:55',
      eventType: 'GITHUB_ISSUE_UPDATED',
      title: 'Issue acme/widget #12 已更新：Crash on save',
      description: '观察到的变化：状态 OPEN → CLOSED。发生时间取 GitHub closed_at。',
      payloadJson:
        '{"repositoryId":"1001","repositoryFullName":"acme/widget","number":12,"issueId":"55","previousState":"OPEN","state":"CLOSED","changed":["state"]}',
      occurredAt,
      collectedAt,
      timeSource: 'github_issue_closed_at',
      dedupeKey: `github:issue:1001:55:closed:${occurredAt}`,
    });
    const api = makeApi({ listActivityEvents: vi.fn().mockResolvedValue([closedIssue]) });
    renderPage(api);
    const timeline = await screen.findByRole('region', { name: 'Activity 时间线' });

    // It happened yesterday even though DevDesk detected it today, so Today excludes it.
    expect(idsIn(timeline)).toEqual([]);
    expect(timeline.querySelector('section.activity-day[data-date]')).toBeNull();
    expect(screen.getByText('所选范围内没有已确认发生时间的记录')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '昨天' }));
    expect(idsIn(timeline)).toEqual(['github-issue-closed']);
    const yesterdaySection = timeline.querySelector<HTMLElement>(
      'section.activity-day[data-date="2026-12-15"]',
    );
    expect(yesterdaySection).not.toBeNull();
    if (!yesterdaySection) throw new Error('Yesterday section missing');
    expect(
      within(yesterdaySection).getByRole('heading', { level: 2, name: '昨天 · 2026-12-15' }),
    ).toBeTruthy();
    expect(timeline.querySelector('section.activity-unknown')).toBeNull();

    const card = cardIn(timeline, 'github-issue-closed');
    expect(card.getAttribute('data-event-type')).toBe('GITHUB_ISSUE_UPDATED');
    expect(
      within(card).getByRole('heading', {
        level: 3,
        name: 'Issue acme/widget #12 已更新：Crash on save',
      }),
    ).toBeTruthy();
    expect(card.textContent).toContain('GitHub');
    expect(card.textContent).toContain('GITHUB_ISSUE_UPDATED');
    expect(card.textContent).not.toContain('发生时间未知 · 仅检测到');

    const occurredTime = card.querySelector('[data-time-field="occurred"] time');
    const collectedTime = card.querySelector('[data-time-field="collected"] time');
    expect(occurredTime?.getAttribute('dateTime')).toBe(new Date(occurredAt).toISOString());
    expect(collectedTime?.getAttribute('dateTime')).toBe(new Date(collectedAt).toISOString());
    expect(occurredTime?.textContent).toBe(localTimestamp(occurredAt));
    expect(collectedTime?.textContent).toBe(localTimestamp(collectedAt));

    const timeSourceCode = card.querySelector<HTMLElement>('.activity-card-times code');
    expect(timeSourceCode?.textContent).toBe('github_issue_closed_at');
    expect(timeSourceCode?.parentElement?.textContent).toBe(
      'github_issue_closed_at（Issue 关闭时间）',
    );
  });

  it('labels PR created_at and closed_at time sources and leaves unknown sources raw with no suffix', async () => {
    const events = [
      makeEvent({
        id: 'github-pr-opened',
        sourceType: 'GITHUB',
        sourceId: 'github:pr:1001:92',
        eventType: 'GITHUB_PR_OPENED',
        title: 'PR acme/widget #8 已开启：Add semantic timeline',
        description: '在最近一次完整 PR 枚举之后出现；发生时间取 GitHub created_at。',
        payloadJson: null,
        occurredAt: at(2026, 11, 16, 8, 0),
        collectedAt: at(2026, 11, 16, 8, 5),
        timeSource: 'github_pr_created_at',
        dedupeKey: 'github:pr:1001:92:opened:test',
      }),
      makeEvent({
        id: 'github-pr-closed',
        sourceType: 'GITHUB',
        sourceId: 'github:pr:1001:93',
        eventType: 'GITHUB_PR_UPDATED',
        title: 'PR acme/widget #9 已更新：Drop old flag',
        description: '观察到的变化：状态 OPEN → CLOSED。发生时间取 GitHub closed_at。',
        payloadJson: null,
        occurredAt: at(2026, 11, 16, 8, 10),
        collectedAt: at(2026, 11, 16, 8, 15),
        timeSource: 'github_pr_closed_at',
        dedupeKey: 'github:pr:1001:93:closed:test',
      }),
      makeEvent({
        id: 'github-future-time-source',
        sourceType: 'GITHUB',
        sourceId: 'github:pr:1001:94',
        eventType: 'GITHUB_PR_UPDATED',
        title: 'PR acme/widget #10 已更新：Future clock',
        description: '观察到的变化：标题已更新。',
        payloadJson: null,
        occurredAt: at(2026, 11, 16, 8, 20),
        collectedAt: at(2026, 11, 16, 8, 25),
        timeSource: 'github_pr_future_at',
        dedupeKey: 'github:pr:1001:94:updated:test',
      }),
    ];
    const api = makeApi({ listActivityEvents: vi.fn().mockResolvedValue(events) });
    renderPage(api);
    const timeline = await screen.findByRole('region', { name: 'Activity 时间线' });

    expect(idsIn(timeline)).toEqual([
      'github-future-time-source',
      'github-pr-closed',
      'github-pr-opened',
    ]);
    const expectedTimeSources: Record<string, { raw: string; display: string }> = {
      'github-pr-opened': {
        raw: 'github_pr_created_at',
        display: 'github_pr_created_at（PR 创建时间）',
      },
      'github-pr-closed': {
        raw: 'github_pr_closed_at',
        display: 'github_pr_closed_at（PR 关闭时间）',
      },
      'github-future-time-source': {
        raw: 'github_pr_future_at',
        display: 'github_pr_future_at',
      },
    };
    for (const [id, expected] of Object.entries(expectedTimeSources)) {
      const card = cardIn(timeline, id);
      const timeSourceCode = card.querySelector<HTMLElement>('.activity-card-times code');
      expect(timeSourceCode?.textContent).toBe(expected.raw);
      expect(timeSourceCode?.parentElement?.textContent).toBe(expected.display);
    }
    expect(cardIn(timeline, 'github-future-time-source').textContent).not.toContain('（');
  });

  it('keeps mixed TASK and GitHub events ordered by occurrence time with unknown observations last', async () => {
    const events = [
      makeEvent({
        id: 'mixed-task-known',
        title: 'Mixed task older',
        occurredAt: at(2026, 11, 16, 8, 5),
        collectedAt: at(2026, 11, 16, 9, 0),
      }),
      makeEvent({
        id: 'mixed-github-known',
        sourceType: 'GITHUB',
        sourceId: 'github:pr:1001:95',
        eventType: 'GITHUB_PR_OPENED',
        title: 'PR acme/widget #11 已开启：Mixed timeline',
        description: '在最近一次完整 PR 枚举之后出现；发生时间取 GitHub created_at。',
        payloadJson: null,
        occurredAt: at(2026, 11, 16, 8, 25),
        collectedAt: at(2026, 11, 16, 8, 30),
        timeSource: 'github_pr_created_at',
        dedupeKey: 'github:pr:1001:95:opened:test',
      }),
      makeEvent({
        id: 'mixed-github-unknown',
        sourceType: 'GITHUB',
        sourceId: 'github:pr:1001:95',
        eventType: 'GITHUB_PR_UPDATED',
        title: 'PR acme/widget #11 已更新：Adjust labels',
        description:
          '观察到的变化：标题已更新。没有与这些变化严格对应的来源时间，发生时间未知，仅检测到。',
        payloadJson: null,
        occurredAt: null,
        collectedAt: at(2026, 11, 16, 9, 20),
        timeSource: null,
        dedupeKey: 'github:pr:1001:95:updated:test',
      }),
      makeEvent({
        id: 'mixed-task-unknown',
        eventType: 'TASK_STATUS_CHANGED',
        title: 'Mixed task detected only',
        payloadJson: '{"fromStatus":"TODO","toStatus":"REVIEW"}',
        occurredAt: null,
        collectedAt: at(2026, 11, 16, 9, 40),
        timeSource: null,
        dedupeKey: 'task:task-1:status-changed:test',
      }),
    ];
    const api = makeApi({ listActivityEvents: vi.fn().mockResolvedValue(events) });
    renderPage(api);
    const timeline = await screen.findByRole('region', { name: 'Activity 时间线' });

    expect(idsIn(timeline)).toEqual([
      'mixed-github-known',
      'mixed-task-known',
      'mixed-task-unknown',
      'mixed-github-unknown',
    ]);
    const todaySections = Array.from(
      timeline.querySelectorAll<HTMLElement>('section.activity-day[data-date]'),
    );
    expect(todaySections.map((section) => section.dataset.date)).toEqual(['2026-12-16']);
    expect(
      Array.from(todaySections[0].querySelectorAll<HTMLElement>('article[data-event-id]')).map(
        (article) => article.dataset.eventId,
      ),
    ).toEqual(['mixed-github-known', 'mixed-task-known']);
    expect(timeline.lastElementChild?.classList.contains('activity-unknown')).toBe(true);
    const unknownSection = timeline.querySelector('section.activity-unknown');
    expect(
      Array.from(unknownSection?.querySelectorAll<HTMLElement>('article[data-event-id]') ?? []).map(
        (article) => article.dataset.eventId,
      ),
    ).toEqual(['mixed-task-unknown', 'mixed-github-unknown']);

    // Existing TASK wording and its user-operation suffix remain unchanged beside GitHub rows.
    const taskCard = cardIn(timeline, 'mixed-task-known');
    expect(
      within(taskCard).getByRole('heading', { level: 3, name: '创建 Task「Mixed task older」' }),
    ).toBeTruthy();
    const taskTimeSource = taskCard.querySelector<HTMLElement>('.activity-card-times code');
    expect(taskTimeSource?.textContent).toBe('user_operation');
    expect(taskTimeSource?.parentElement?.textContent).toBe('user_operation（用户操作）');
    expect(cardIn(timeline, 'mixed-github-known').textContent).toContain('GitHub');
    expect(cardIn(timeline, 'mixed-github-known').textContent).toContain(
      'PR acme/widget #11 已开启：Mixed timeline',
    );
    expect(cardIn(timeline, 'mixed-task-unknown').textContent).toContain(
      '状态变更「Mixed task detected only」',
    );
  });
});

describe('Git checkout / worktree detected-only activity', () => {
  it('shows both coarse transitions only in the unknown-occurrence section with detection time and no invented occurred time', async () => {
    const collectedAt = at(2026, 11, 16, 9, 30);
    const checkout = makeEvent({
      id: 'git-checkout',
      projectId: 'project-a',
      sourceType: 'GIT',
      sourceId: 'path-1',
      eventType: 'GIT_CHECKOUT_CHANGED',
      title: '当前检出变化',
      payloadJson:
        '{"kind":"checkout","from":{"kind":"branch","name":"main"},"to":{"kind":"branch","name":"feature/x"}}',
      occurredAt: null,
      collectedAt,
      timeSource: null,
      isBackfilled: false,
      dedupeKey: 'git_change:project-a:path-1:1:GIT_CHECKOUT_CHANGED',
    });
    const worktree = makeEvent({
      id: 'git-worktree',
      projectId: 'project-a',
      sourceType: 'GIT',
      sourceId: 'path-1',
      eventType: 'GIT_WORKTREE_CHANGED',
      title: '工作区变化',
      payloadJson: '{"kind":"worktree","from":"CLEAN","to":"CHANGES"}',
      occurredAt: null,
      collectedAt: collectedAt + 1000,
      timeSource: null,
      isBackfilled: false,
      dedupeKey: 'git_change:project-a:path-1:1:GIT_WORKTREE_CHANGED',
    });
    const knownToday = makeEvent({
      id: 'known-task',
      title: 'Known task today',
      occurredAt: at(2026, 11, 16, 8, 0),
      collectedAt: at(2026, 11, 16, 8, 0),
    });
    const api = makeApi({
      listActivityEvents: vi.fn().mockResolvedValue([knownToday, worktree, checkout]),
      listProjects: vi.fn().mockResolvedValue([makeProject()]),
    });
    renderPage(api);
    const timeline = await screen.findByRole('region', { name: 'Activity 时间线' });

    const dateSections = Array.from(
      timeline.querySelectorAll<HTMLElement>('section.activity-day[data-date]'),
    );
    expect(dateSections).toHaveLength(1);
    expect(idsIn(dateSections[0])).toEqual(['known-task']);

    const unknownSection = timeline.querySelector<HTMLElement>('section.activity-unknown');
    if (!unknownSection) throw new Error('unknown section missing');
    expect(idsIn(unknownSection)).toEqual(['git-worktree', 'git-checkout']);

    const checkoutCard = cardIn(timeline, 'git-checkout');
    expect(within(checkoutCard).getByRole('heading', { level: 3, name: '当前检出变化' })).toBeTruthy();
    expect(checkoutCard.textContent).toContain('main → feature/x');
    expect(checkoutCard.textContent).toContain('发生时间未知 · 仅检测到');
    expect(checkoutCard.textContent).toContain('Git');
    expect(checkoutCard.textContent).toContain('Alpha Project');
    expect(checkoutCard.textContent).not.toContain('历史回填');
    expect(checkoutCard.getAttribute('aria-label')).toContain('发生时间未知，仅检测到');
    const occurredField = checkoutCard.querySelector('[data-time-field="occurred"]');
    expect(occurredField?.textContent).toContain('发生时间未知');
    expect(occurredField?.querySelector('time')).toBeNull();
    const collectedField = checkoutCard.querySelector('[data-time-field="collected"]');
    expect(collectedField?.textContent).toContain('检测到');
    expect(collectedField?.querySelector('time')?.getAttribute('dateTime')).toBe(
      new Date(collectedAt).toISOString(),
    );

    const worktreeCard = cardIn(timeline, 'git-worktree');
    expect(within(worktreeCard).getByRole('heading', { level: 3, name: '工作区变化' })).toBeTruthy();
    expect(worktreeCard.textContent).toContain('干净 → 有未提交变更');
    expect(worktreeCard.querySelector('[data-time-field="occurred"] time')).toBeNull();
    expect(worktreeCard.textContent).not.toContain('已确认发生');

    // Even when another range is selected the unknown observations stay outside date buckets.
    fireEvent.click(screen.getByRole('button', { name: '昨天' }));
    expect(
      within(timeline).getByRole('heading', { level: 2, name: '发生时间未知 · 仅检测到' }),
    ).toBeTruthy();
    expect(
      timeline.querySelectorAll('section.activity-day[data-date] article[data-event-id]'),
    ).toHaveLength(0);
    expect(idsIn(timeline)).toEqual(['git-worktree', 'git-checkout']);
  });
});
