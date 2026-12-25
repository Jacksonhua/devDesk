import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import activityCss from './activity/activity.css?raw';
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

function makeApi(overrides: Partial<Pick<DesktopApi, 'listActivityEvents' | 'listProjects'>> = {}): DesktopApi {
  return {
    listActivityEvents: vi.fn().mockResolvedValue([]),
    listProjects: vi.fn().mockResolvedValue([]),
    createTask: vi.fn(),
    updateTask: vi.fn(),
    setTaskStatus: vi.fn(),
    deleteTask: vi.fn(),
    restoreTask: vi.fn(),
    ...overrides,
  } as unknown as DesktopApi;
}

function renderPage(api: DesktopApi) {
  return render(<ActivityPage api={api} />);
}

function flat(element: Element): string {
  return (element.textContent ?? '').replace(/\s+/g, ' ').trim();
}

function idsIn(container: Element): string[] {
  return Array.from(container.querySelectorAll<HTMLElement>('button.activity-event-row[data-event-id]')).map(
    (row) => row.dataset.eventId ?? '',
  );
}

function rowIn(container: Element, id: string): HTMLButtonElement {
  const row = container.querySelector<HTMLButtonElement>(
    `button.activity-event-row[data-event-id="${id}"]`,
  );
  if (!row) throw new Error(`activity row not found: ${id}`);
  return row;
}

function openEvent(timeline: Element, id: string): HTMLElement {
  const row = rowIn(timeline, id);
  row.focus();
  fireEvent.click(row);
  return screen.getByRole('dialog');
}

function closeDrawer(dialog: HTMLElement) {
  fireEvent.click(within(dialog).getByRole('button', { name: '关闭活动详情' }));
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

function timeField(dialog: HTMLElement, field: 'occurred' | 'collected'): HTMLElement {
  const element = dialog.querySelector<HTMLElement>(`[data-time-field="${field}"]`);
  if (!element) throw new Error(`time field missing: ${field}`);
  return element;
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

describe('Activity timeline page — layout, loading, empty and errors', () => {
  it('loads through the typed reads, defaults to Today and shows key changes plus full drawer metadata', async () => {
    const occurredAt = at(2026, 11, 16, 0, 30, 0, 0);
    const collectedAt = at(2026, 11, 16, 1, 0, 0, 0);
    const todayEvent = makeEvent({
      id: 'today-early',
      projectId: 'project-a',
      title: 'Early task',
      occurredAt,
      collectedAt,
      payloadJson: '{"status":"TODO"}',
    });
    const api = makeApi({
      listActivityEvents: vi.fn().mockResolvedValue([todayEvent]),
      listProjects: vi.fn().mockResolvedValue([makeProject()]),
    });
    renderPage(api);

    expect(screen.getByRole('heading', { level: 1, name: 'Activity' })).toBeTruthy();
    expect(screen.getByText('查看项目、任务与代码库最近发生的变化。')).toBeTruthy();
    expect(screen.getByText('正在读取 Activity…')).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: '刷新 Activity' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(document.querySelector('.activity-head-actions .theme-toggle')).not.toBeNull();

    const timeline = await screen.findByRole('region', { name: 'Activity 时间线' });
    expect(screen.queryByText('正在读取 Activity…')).toBeNull();
    expect(
      (screen.getByRole('button', { name: '刷新 Activity' }) as HTMLButtonElement).disabled,
    ).toBe(false);
    expect(flat(document.querySelector('.activity-updated') as HTMLElement)).toContain('10:00 更新');
    expect(document.querySelector('.activity-updated time')?.getAttribute('dateTime')).toBe(
      new Date(NOW_MS).toISOString(),
    );

    const todayButton = screen.getByRole('button', { name: '今天' });
    expect(todayButton.getAttribute('aria-pressed')).toBe('true');
    for (const other of ['昨天', '本周', '自定义范围']) {
      expect(screen.getByRole('button', { name: other }).getAttribute('aria-pressed')).toBe('false');
    }
    const rangeGroup = screen.getByRole('group', { name: '选择时间范围' });
    expect(within(rangeGroup).getByRole('button', { name: '自定义范围' }).textContent).toBe('自定义');
    expect(screen.getByRole('search', { name: '活动搜索与筛选' })).toBeTruthy();
    expect(screen.getByLabelText('搜索活动')).toBeTruthy();
    expect(screen.getByRole('combobox', { name: '按事件类型筛选' })).toBeTruthy();
    expect(screen.getByRole('combobox', { name: '按项目筛选' })).toBeTruthy();
    expect(flat(document.querySelector('.activity-summary') as HTMLElement)).toContain(
      '今天 12月16日',
    );
    expect(flat(document.querySelector('.activity-summary-count') as HTMLElement)).toBe('1 条活动');

    expect(idsIn(timeline)).toEqual(['today-early']);
    const todayHeading = within(timeline).getByRole('heading', {
      level: 2,
      name: '今天 · 2026-12-16',
    });
    expect(todayHeading).toBeTruthy();
    expect(todayHeading.classList.contains('activity-sr-only')).toBe(true);
    expect(timeline.querySelector('.activity-day-head')).toBeNull();
    expect(flat(todayHeading)).toBe('今天 12月16日 周三');

    const row = rowIn(timeline, 'today-early');
    expect(row.tagName).toBe('BUTTON');
    expect(row.getAttribute('aria-haspopup')).toBe('dialog');
    const rowText = flat(row);
    expect(rowText).toContain('创建 Task「Early task」');
    expect(rowText).toContain('初始状态：待办');
    expect(rowText).toContain('Alpha Project');
    expect(rowText).not.toContain('TASK_CREATED');
    expect(rowText).not.toContain('user_operation');
    expect(rowText).not.toContain('task-1');
    expect(rowText).not.toContain('fromStatus');
    expect(rowText).not.toContain('payload');
    expect(row.querySelector('.activity-event-time')?.getAttribute('dateTime')).toBe(
      new Date(occurredAt).toISOString(),
    );
    expect(row.querySelector('.activity-event-time')?.textContent).toBe('00:30');
    expect(row.getAttribute('aria-label')).toContain('发生于');
    expect(row.getAttribute('aria-label')).toContain(localTimestamp(occurredAt));

    const dialog = openEvent(timeline, 'today-early');
    expect(dialog.getAttribute('role')).toBe('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(
      within(dialog).getByRole('heading', { level: 2, name: '创建 Task「Early task」' }),
    ).toBeTruthy();

    const occurred = timeField(dialog, 'occurred');
    const collected = timeField(dialog, 'collected');
    expect(occurred.querySelector('time')?.getAttribute('dateTime')).toBe(
      new Date(occurredAt).toISOString(),
    );
    expect(occurred.querySelector('time')?.textContent).toBe(localTimestamp(occurredAt));
    expect(collected.querySelector('time')?.getAttribute('dateTime')).toBe(
      new Date(collectedAt).toISOString(),
    );
    expect(collected.querySelector('time')?.textContent).toBe(localTimestamp(collectedAt));
    expect(flat(occurred)).toContain('occurredAt');
    expect(flat(occurred)).toContain(new Date(occurredAt).toISOString());
    expect(flat(collected)).toContain('DevDesk 记录于');
    expect(flat(collected)).toContain('collectedAt');
    expect(flat(collected)).toContain(new Date(collectedAt).toISOString());
    expect(localTimestamp(occurredAt)).not.toBe(localTimestamp(collectedAt));

    const dialogText = flat(dialog);
    for (const expected of [
      '事件来源', 'Task', 'TASK',
      '项目', 'Alpha Project',
      '事件类型', 'Task · 创建', 'TASK_CREATED',
      '时间来源', 'user_operation', '用户操作',
      'Source Object ID', 'task-1',
      'Event ID', 'today-early',
      'Dedupe Key', 'task:task-1:created',
      '原始事件信息', '原始标题', 'Early task', '原始描述', '无（null）',
      'payload_json', '"status": "TODO"',
    ]) {
      expect(dialogText).toContain(expected);
    }
    expect(
      within(dialog).getAllByRole('button').map((button) => button.getAttribute('aria-label')),
    ).toEqual(['关闭活动详情']);
    closeDrawer(dialog);
    expect(screen.queryByRole('dialog')).toBeNull();

    expect(api.listActivityEvents).toHaveBeenCalledOnce();
    expect(api.listProjects).toHaveBeenCalledOnce();
    expect(calledApiNames(api)).toEqual(['listActivityEvents', 'listProjects']);
  });

  it('shows an honest empty state for a range without evidence, then real rows for another range', async () => {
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
    expect(timeline.querySelectorAll('section.activity-day[data-date]')).toHaveLength(0);
    expect(idsIn(timeline)).toEqual([]);
    expect(flat(document.querySelector('.activity-summary-count') as HTMLElement)).toBe('0 条活动');

    fireEvent.click(screen.getByRole('button', { name: '昨天' }));
    expect(idsIn(timeline)).toEqual(['yesterday-only']);
    const yesterdayHeading = within(timeline).getByRole('heading', {
      level: 2,
      name: '昨天 · 2026-12-15',
    });
    expect(yesterdayHeading).toBeTruthy();
    expect(yesterdayHeading.classList.contains('activity-sr-only')).toBe(true);
    expect(timeline.querySelector('.activity-day-head')).toBeNull();
    expect(within(timeline).queryByText('所选范围内没有已确认发生时间的记录')).toBeNull();
    expect(flat(document.querySelector('.activity-summary') as HTMLElement)).toContain('昨天 12月15日');
    expect(flat(document.querySelector('.activity-summary-count') as HTMLElement)).toBe('1 条活动');
  });

  it('surfaces a read error with retry, and retry reads both sources again into the real timeline', async () => {
    const todayEvent = makeEvent({ title: 'Retry target' });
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
    expect(screen.queryByRole('region', { name: 'Activity 时间线' })).toBeNull();
    expect(screen.queryByRole('search', { name: '活动搜索与筛选' })).toBeNull();
    expect(screen.queryByText('所选范围内没有已确认发生时间的记录')).toBeNull();

    fireEvent.click(within(alert).getByRole('button', { name: '重试' }));
    const timeline = await screen.findByRole('region', { name: 'Activity 时间线' });
    expect(idsIn(timeline)).toEqual(['event-1']);
    expect(screen.queryByText('无法读取 Activity')).toBeNull();
    expect(listActivityEvents).toHaveBeenCalledTimes(2);
    expect(listProjects).toHaveBeenCalledTimes(2);
  });

  it('shows an error instead of unlabeled events when Project context cannot be read, and retries both reads', async () => {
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
    expect(screen.queryByRole('region', { name: 'Activity 时间线' })).toBeNull();

    fireEvent.click(within(alert).getByRole('button', { name: '重试' }));
    const timeline = await screen.findByRole('region', { name: 'Activity 时间线' });
    expect(flat(rowIn(timeline, 'event-1'))).toContain('Alpha Project');
    expect(listActivityEvents).toHaveBeenCalledTimes(2);
    expect(listProjects).toHaveBeenCalledTimes(2);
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
    expect(flat(document.querySelector('.activity-summary-count') as HTMLElement)).toBe('1 条活动');
    expect(calledApiNames(api)).toEqual(['listActivityEvents', 'listProjects']);
  });
});

describe('Activity timeline page — local-calendar ranges and ordering', () => {
  it('runs Today and Yesterday from local midnight to local midnight, excluding exact next boundaries', async () => {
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

    expect(idsIn(timeline)).toEqual(['today-last-ms', 'today-early-local', 'today-start']);
    expect(
      within(timeline).getByRole('heading', { level: 2, name: '今天 · 2026-12-16' }),
    ).toBeTruthy();
    expect(timeline.querySelector('[data-date="2026-12-15"]')).toBeNull();
    expect(timeline.querySelector('[data-event-id="previous-day-last-ms"]')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '昨天' }));
    expect(idsIn(timeline)).toEqual(['previous-day-last-ms']);
    expect(
      within(timeline).getByRole('heading', { level: 2, name: '昨天 · 2026-12-15' }),
    ).toBeTruthy();
    expect(timeline.querySelector('[data-date="2026-12-16"]')).toBeNull();
  });

  it('runs This Week from local Monday 00:00 to next Monday 00:00 and groups a whole week newest first', async () => {
    const events = [
      makeEvent({ id: 'previous-week-last-ms', title: 'Previous week', occurredAt: at(2026, 11, 13, 23, 59, 59, 999), collectedAt: at(2026, 11, 13, 23, 59, 59, 999) }),
      makeEvent({ id: 'week-start-monday', title: 'Monday start', occurredAt: at(2026, 11, 14, 0, 0, 0, 0), collectedAt: at(2026, 11, 14, 0, 0, 0, 0) }),
      makeEvent({ id: 'tuesday-last-ms', title: 'Tuesday last', occurredAt: at(2026, 11, 15, 23, 59, 59, 999), collectedAt: at(2026, 11, 15, 23, 59, 59, 999) }),
      makeEvent({ id: 'wednesday-morning', title: 'Wednesday morning', occurredAt: at(2026, 11, 16, 9, 0, 0, 0), collectedAt: at(2026, 11, 16, 9, 0, 0, 0) }),
      makeEvent({ id: 'thursday-start', title: 'Thursday start', occurredAt: at(2026, 11, 17, 0, 0, 0, 0), collectedAt: at(2026, 11, 17, 0, 0, 0, 0) }),
      makeEvent({ id: 'sunday-last-ms', title: 'Sunday last', occurredAt: at(2026, 11, 20, 23, 59, 59, 999), collectedAt: at(2026, 11, 20, 23, 59, 59, 999) }),
      makeEvent({ id: 'next-monday-start', title: 'Next Monday', occurredAt: at(2026, 11, 21, 0, 0, 0, 0), collectedAt: at(2026, 11, 21, 0, 0, 0, 0) }),
    ];
    const api = makeApi({ listActivityEvents: vi.fn().mockResolvedValue(events) });
    renderPage(api);
    const timeline = await screen.findByRole('region', { name: 'Activity 时间线' });

    fireEvent.click(screen.getByRole('button', { name: '本周' }));
    expect(screen.getByRole('button', { name: '本周' }).getAttribute('aria-pressed')).toBe('true');
    expect(flat(document.querySelector('.activity-summary') as HTMLElement)).toContain(
      '本周 12月14日 – 12月20日',
    );
    expect(flat(document.querySelector('.activity-summary-count') as HTMLElement)).toBe('5 条活动');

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
      within(daySections[2]).getByRole('heading', { level: 2, name: '今天 · 2026-12-16' }),
    ).toBeTruthy();
    expect(
      within(daySections[3]).getByRole('heading', { level: 2, name: '昨天 · 2026-12-15' }),
    ).toBeTruthy();
    expect(
      within(daySections[4]).getByRole('heading', { level: 2, name: '2026-12-14 · 周一' }),
    ).toBeTruthy();
    expect(timeline.querySelectorAll('.activity-day-head')).toHaveLength(5);
    expect(daySections[2].querySelector('.activity-day-head')).not.toBeNull();
    expect(daySections[2].querySelector('h2')?.classList.contains('activity-sr-only')).toBe(false);
    expect(idsIn(timeline)).not.toContain('previous-week-last-ms');
    expect(idsIn(timeline)).not.toContain('next-monday-start');
  });

  it('includes both local custom dates, validates input and suppresses misleading results when invalid', async () => {
    const events = [
      makeEvent({ id: 'dec9-last-ms', title: 'Dec 9', occurredAt: at(2026, 11, 9, 23, 59, 59, 999), collectedAt: at(2026, 11, 9, 23, 59, 59, 999) }),
      makeEvent({ id: 'dec10-start', title: 'Dec 10', occurredAt: at(2026, 11, 10, 0, 0, 0, 0), collectedAt: at(2026, 11, 10, 0, 0, 0, 0) }),
      makeEvent({ id: 'dec11-last-ms', title: 'Dec 11', occurredAt: at(2026, 11, 11, 23, 59, 59, 999), collectedAt: at(2026, 11, 11, 23, 59, 59, 999) }),
      makeEvent({ id: 'dec12-start', title: 'Dec 12', occurredAt: at(2026, 11, 12, 0, 0, 0, 0), collectedAt: at(2026, 11, 12, 0, 0, 0, 0) }),
      makeEvent({ id: 'unknown-dec10', title: 'Unknown dec10', occurredAt: null, collectedAt: at(2026, 11, 10, 8, 0) }),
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
    expect(flat(document.querySelector('.activity-summary') as HTMLElement)).toContain(
      '自定义范围 12月10日 至 12月11日',
    );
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
      timeline.querySelectorAll('section.activity-day[data-date] .activity-day-head'),
    ).toHaveLength(2);
    expect(
      within(timeline)
        .getByRole('heading', { level: 2, name: '2026-12-11 · 周五' })
        .classList.contains('activity-sr-only'),
    ).toBe(false);
    expect(idsIn(timeline)).not.toContain('dec9-last-ms');
    expect(idsIn(timeline)).not.toContain('dec12-start');

    fireEvent.change(fromInput, { target: { value: '2026-12-12' } });
    expect(screen.getByRole('alert').textContent).toContain('开始日期不能晚于结束日期。');
    expect(screen.queryByRole('region', { name: 'Activity 时间线' })).toBeNull();
    expect(screen.queryByText('所选范围内没有已确认发生时间的记录')).toBeNull();
    expect(screen.queryByRole('heading', { name: '发生时间未知' })).toBeNull();
    expect(document.querySelector('.activity-summary')).toBeNull();

    fireEvent.change(fromInput, { target: { value: '' } });
    expect(screen.getByRole('alert').textContent).toContain('请选择开始日期和结束日期。');
    expect(screen.queryByRole('region', { name: 'Activity 时间线' })).toBeNull();

    fireEvent.change(fromInput, { target: { value: '2026-12-10' } });
    timeline = screen.getByRole('region', { name: 'Activity 时间线' });
    expect(idsIn(timeline)).toEqual(['dec11-last-ms', 'dec10-start', 'unknown-dec10']);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('collapses the visible sole day header for a single-day custom range while keeping the summary and accessible heading', async () => {
    const events = [
      makeEvent({
        id: 'dec16',
        title: 'Today event',
        occurredAt: at(2026, 11, 16, 9, 0),
        collectedAt: at(2026, 11, 16, 9, 0),
      }),
      makeEvent({
        id: 'dec15',
        title: 'Yesterday event',
        occurredAt: at(2026, 11, 15, 9, 0),
        collectedAt: at(2026, 11, 15, 9, 0),
      }),
    ];
    const api = makeApi({ listActivityEvents: vi.fn().mockResolvedValue(events) });
    renderPage(api);
    let timeline = await screen.findByRole('region', { name: 'Activity 时间线' });
    expect(idsIn(timeline)).toEqual(['dec16']);

    fireEvent.click(screen.getByRole('button', { name: '自定义范围' }));
    timeline = screen.getByRole('region', { name: 'Activity 时间线' });
    expect(flat(document.querySelector('.activity-summary') as HTMLElement)).toContain(
      '自定义范围 12月16日 至 12月16日',
    );
    expect(idsIn(timeline)).toEqual(['dec16']);
    const heading = within(timeline).getByRole('heading', {
      level: 2,
      name: '今天 · 2026-12-16',
    });
    expect(heading.classList.contains('activity-sr-only')).toBe(true);
    expect(timeline.querySelector('.activity-day-head')).toBeNull();
    expect(within(timeline).queryByText('1 条')).toBeNull();
  });

  it('orders known events by occurredAt/collectedAt/id, newest date first, and unknown events by collectedAt/id after them', async () => {
    const events = [
      makeEvent({ id: 'g1', title: 'G1', occurredAt: at(2026, 11, 16, 8, 0), collectedAt: at(2026, 11, 16, 23, 0) }),
      makeEvent({ id: 'g4', title: 'G4', occurredAt: at(2026, 11, 17, 12, 0), collectedAt: at(2026, 11, 17, 12, 5) }),
      makeEvent({ id: 'g5', title: 'G5', occurredAt: at(2026, 11, 18, 0, 0), collectedAt: at(2026, 11, 18, 0, 0) }),
      makeEvent({ id: 'g2', title: 'G2', occurredAt: at(2026, 11, 17, 12, 0), collectedAt: at(2026, 11, 17, 12, 0) }),
      makeEvent({ id: 'g3', title: 'G3', occurredAt: at(2026, 11, 17, 12, 0), collectedAt: at(2026, 11, 17, 12, 5) }),
      makeEvent({ id: 'u-old', title: 'U old', occurredAt: null, collectedAt: at(2026, 11, 16, 13, 0) }),
      makeEvent({ id: 'u-tie-b', title: 'U tie b', occurredAt: null, collectedAt: at(2026, 11, 17, 13, 0) }),
      makeEvent({ id: 'u-tie-a', title: 'U tie a', occurredAt: null, collectedAt: at(2026, 11, 17, 13, 0) }),
    ];
    const api = makeApi({ listActivityEvents: vi.fn().mockResolvedValue(events) });
    renderPage(api);
    const timeline = await screen.findByRole('region', { name: 'Activity 时间线' });

    fireEvent.click(screen.getByRole('button', { name: '自定义范围' }));
    fireEvent.change(screen.getByLabelText('开始日期'), { target: { value: '2026-12-16' } });
    fireEvent.change(screen.getByLabelText('结束日期'), { target: { value: '2026-12-18' } });

    expect(idsIn(timeline)).toEqual(['g5', 'g3', 'g4', 'g2', 'g1', 'u-tie-a', 'u-tie-b', 'u-old']);
    const sections = Array.from(timeline.querySelectorAll<HTMLElement>('section.activity-day[data-date]'));
    expect(sections.map((section) => section.dataset.date)).toEqual(['2026-12-18', '2026-12-17', '2026-12-16']);
    expect(idsIn(sections[1])).toEqual(['g3', 'g4', 'g2']);
    expect(flat(document.querySelector('.activity-summary-count') as HTMLElement)).toBe('5 条活动');
    expect(flat(within(timeline).getByRole('heading', { level: 2, name: '发生时间未知' }).parentElement as HTMLElement)).toContain('发生时间未知');
    expect(timeline.querySelector('.activity-unknown-meta')?.textContent).toContain('3 条');
    expect(timeline.lastElementChild?.classList.contains('activity-unknown')).toBe(true);
  });
});

describe('Activity timeline page — time truthfulness, event types and details', () => {
  it('keeps unknown-occurrence observations outside every confirmed date bucket for every valid range', async () => {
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
      listActivityEvents: vi.fn().mockResolvedValue([unknownOlder, unknownTodayCollected, knownYesterday]),
    });
    renderPage(api);
    const timeline = await screen.findByRole('region', { name: 'Activity 时间线' });

    expect(within(timeline).getByText('所选范围内没有已确认发生时间的记录')).toBeTruthy();
    expect(within(timeline).getByText(/下方另有 2 条发生时间未知、仅检测到的观察/)).toBeTruthy();
    expect(within(timeline).getByRole('heading', { level: 2, name: '发生时间未知' })).toBeTruthy();
    expect(idsIn(timeline)).toEqual(['unknown-a', 'unknown-b']);
    expect(timeline.querySelectorAll('section.activity-day[data-date] .activity-event-row')).toHaveLength(0);
    expect(flat(document.querySelector('.activity-summary-count') as HTMLElement)).toBe('0 条活动');

    const unknownRow = rowIn(timeline, 'unknown-a');
    expect(unknownRow.classList.contains('is-unknown-time')).toBe(true);
    expect(unknownRow.querySelector('.activity-event-time.is-unknown')).not.toBeNull();
    expect(flat(unknownRow.querySelector('.activity-event-time') as HTMLElement)).toContain('检测');
    expect(unknownRow.querySelector('.activity-event-time time')?.getAttribute('dateTime')).toBe(
      new Date(unknownTodayCollected.collectedAt).toISOString(),
    );
    expect(unknownRow.getAttribute('aria-label')).toContain('发生时间未知');
    expect(unknownRow.getAttribute('aria-label')).not.toContain('发生于');
    expect(unknownRow.textContent).toContain('未关联项目');
    expect(unknownRow.textContent).not.toContain('已确认发生');
    expect(timeline.querySelector('.activity-unknown-note')?.textContent).toContain('不会放入任何日期分组');

    // Yesterday adds one confirmed bucket but leaves the same unknown records outside it.
    fireEvent.click(screen.getByRole('button', { name: '昨天' }));
    expect(idsIn(timeline)).toEqual(['known-yesterday', 'unknown-a', 'unknown-b']);
    expect(within(timeline).getByRole('heading', { level: 2, name: '昨天 · 2026-12-15' })).toBeTruthy();
    expect(within(timeline).getByRole('heading', { level: 2, name: '发生时间未知' })).toBeTruthy();

    // This Week: still separate, never merged into confirmed date buckets.
    fireEvent.click(screen.getByRole('button', { name: '本周' }));
    const knownWeekRows = Array.from(
      timeline.querySelectorAll<HTMLElement>('section.activity-day[data-date] .activity-event-row'),
    ).map((row) => row.dataset.eventId);
    expect(knownWeekRows).toEqual(['known-yesterday']);

    // Custom range far in the past: no known events, unknown records still explicitly outside.
    fireEvent.click(screen.getByRole('button', { name: '自定义范围' }));
    fireEvent.change(screen.getByLabelText('开始日期'), { target: { value: '2020-01-01' } });
    fireEvent.change(screen.getByLabelText('结束日期'), { target: { value: '2020-01-02' } });
    expect(screen.getByText('所选范围内没有已确认发生时间的记录')).toBeTruthy();
    expect(within(timeline).getByRole('heading', { level: 2, name: '发生时间未知' })).toBeTruthy();
    expect(timeline.querySelectorAll('section.activity-day[data-date]')).toHaveLength(0);
    expect(idsIn(timeline)).toEqual(['unknown-a', 'unknown-b']);
  });

  it('renders every controlled TASK_* event type with localized status changes and preserves raw details in the drawer', async () => {
    const events = [
      makeEvent({ id: 'created', projectId: 'project-a', eventType: 'TASK_CREATED', title: 'Task A', payloadJson: '{"status":"BACKLOG"}' }),
      makeEvent({ id: 'changed', projectId: 'project-a', eventType: 'TASK_STATUS_CHANGED', title: 'Task A', payloadJson: '{"fromStatus":"TODO","toStatus":"REVIEW"}' }),
      makeEvent({ id: 'completed', projectId: 'project-a', eventType: 'TASK_COMPLETED', title: 'Task A', payloadJson: '{"fromStatus":"REVIEW","toStatus":"DONE"}' }),
      makeEvent({ id: 'deleted', projectId: 'project-a', eventType: 'TASK_DELETED', title: 'Task A', payloadJson: '{"status":"IN_PROGRESS"}' }),
      makeEvent({ id: 'restored', projectId: 'project-a', eventType: 'TASK_RESTORED', title: 'Task A', payloadJson: '{"status":"DONE"}' }),
    ];
    const api = makeApi({
      listActivityEvents: vi.fn().mockResolvedValue(events),
      listProjects: vi.fn().mockResolvedValue([makeProject({ id: 'project-a', name: 'Alpha Project' })]),
    });
    renderPage(api);
    const timeline = await screen.findByRole('region', { name: 'Activity 时间线' });
    const rows = Array.from(timeline.querySelectorAll<HTMLButtonElement>('button.activity-event-row'));
    expect(rows).toHaveLength(5);
    expect(new Set(rows.map((row) => row.getAttribute('aria-label'))).size).toBe(5);

    expect(flat(rowIn(timeline, 'created'))).toContain('创建 Task「Task A」');
    expect(flat(rowIn(timeline, 'created'))).toContain('初始状态：待整理');
    expect(flat(rowIn(timeline, 'changed'))).toContain('状态变更「Task A」');
    expect(flat(rowIn(timeline, 'changed'))).toContain('待办 → 待评审');
    expect(flat(rowIn(timeline, 'completed'))).toContain('完成 Task「Task A」');
    expect(flat(rowIn(timeline, 'completed'))).toContain('待评审 → 已完成');
    expect(flat(rowIn(timeline, 'deleted'))).toContain('删除 Task「Task A」（可恢复）');
    expect(flat(rowIn(timeline, 'deleted'))).toContain('删除时状态：进行中');
    expect(flat(rowIn(timeline, 'restored'))).toContain('恢复 Task「Task A」');
    expect(flat(rowIn(timeline, 'restored'))).toContain('恢复时状态：已完成');

    for (const row of rows) {
      expect(flat(row)).toContain('Alpha Project');
      expect(row.textContent).not.toContain('fromStatus');
      expect(row.textContent).not.toContain('toStatus');
      expect(row.textContent).not.toContain('payloadJson');
      expect(row.textContent).not.toContain('{');
      expect(row.textContent).not.toContain('TASK_');
    }

    for (const [id, rawType, payloadPart] of [
      ['created', 'TASK_CREATED', '"status": "BACKLOG"'],
      ['changed', 'TASK_STATUS_CHANGED', '"fromStatus": "TODO"'],
      ['completed', 'TASK_COMPLETED', '"toStatus": "DONE"'],
      ['deleted', 'TASK_DELETED', '"status": "IN_PROGRESS"'],
      ['restored', 'TASK_RESTORED', '"status": "DONE"'],
    ] as const) {
      const dialog = openEvent(timeline, id);
      const text = flat(dialog);
      expect(text).toContain('Task');
      expect(text).toContain('TASK');
      expect(text).toContain(rawType);
      expect(text).toContain('Alpha Project');
      expect(text).toContain(payloadPart);
      expect(within(dialog).getByText('事件信息')).toBeTruthy();
      closeDrawer(dialog);
    }
  });

  it('keeps malformed payloads honest on the timeline while the drawer retains the raw payload text', async () => {
    const events = [
      makeEvent({ id: 'null-payload', eventType: 'TASK_CREATED', title: 'Missing payload', payloadJson: null }),
      makeEvent({ id: 'broken-json', eventType: 'TASK_STATUS_CHANGED', title: 'Broken payload', payloadJson: '{broken' }),
      makeEvent({ id: 'bogus-status', eventType: 'TASK_STATUS_CHANGED', title: 'Bogus status', payloadJson: '{"fromStatus":"TODO","toStatus":"NOT_A_STATUS"}' }),
      makeEvent({ id: 'bad-types', eventType: 'TASK_COMPLETED', title: 'Bad types', payloadJson: '{"fromStatus":42,"toStatus":null}' }),
      makeEvent({ id: 'array-payload', eventType: 'TASK_DELETED', title: 'Array payload', payloadJson: '[]' }),
      makeEvent({ id: 'restored-ok', eventType: 'TASK_RESTORED', title: 'Restored OK', payloadJson: '{"status":"DONE"}' }),
      makeEvent({ id: 'future-task', eventType: 'TASK_ARCHIVED', title: 'Future task event', payloadJson: '{"status":"DONE"}' }),
    ];
    const api = makeApi({ listActivityEvents: vi.fn().mockResolvedValue(events) });
    renderPage(api);
    const timeline = await screen.findByRole('region', { name: 'Activity 时间线' });
    expect(timeline.querySelectorAll('button.activity-event-row')).toHaveLength(7);

    const text = timeline.textContent ?? '';
    expect(text).not.toContain('NOT_A_STATUS');
    expect(text).not.toContain('{broken');
    expect(text).not.toContain('"status"');
    expect(text).not.toContain('fromStatus');
    expect(text).not.toContain('toStatus');

    expect(flat(rowIn(timeline, 'null-payload'))).toContain('初始状态未知（事件数据不完整）。');
    expect(flat(rowIn(timeline, 'null-payload'))).not.toContain('待整理');
    expect(flat(rowIn(timeline, 'broken-json'))).toContain('变更前后的状态未知（事件数据不完整）。');
    expect(flat(rowIn(timeline, 'bogus-status'))).toContain('TODO · 待办');
    expect(flat(rowIn(timeline, 'bogus-status'))).toContain('变更后状态未知');
    const badTypesText = flat(rowIn(timeline, 'bad-types'));
    expect(badTypesText).toContain('事件数据不完整');
    expect(badTypesText).not.toContain('42');
    expect(badTypesText).not.toContain('null');
    expect(flat(rowIn(timeline, 'array-payload'))).toContain('删除 Task「Array payload」（可恢复）');
    expect(flat(rowIn(timeline, 'array-payload'))).toContain('删除时状态未知（事件数据不完整）。');
    expect(flat(rowIn(timeline, 'restored-ok'))).toContain('恢复时状态：已完成');

    const futureRow = rowIn(timeline, 'future-task');
    expect(futureRow.querySelector('.activity-event-title')?.textContent).toBe('Future task event');
    expect(flat(futureRow)).not.toContain('已归档');
    expect(flat(futureRow)).not.toContain('状态变更');
    expect(flat(futureRow)).not.toContain('TASK_ARCHIVED');

    const futureDialog = openEvent(timeline, 'future-task');
    expect(flat(futureDialog)).toContain('TASK_ARCHIVED');
    expect(flat(futureDialog)).toContain('原始标题');
    expect(flat(futureDialog)).toContain('Future task event');
    expect(flat(futureDialog)).toContain('"status": "DONE"');
    closeDrawer(futureDialog);

    const brokenDialog = openEvent(timeline, 'broken-json');
    expect(flat(brokenDialog)).toContain('TASK_STATUS_CHANGED');
    expect(flat(brokenDialog)).toContain('{broken');
    closeDrawer(brokenDialog);
  });

  it('shows future/unknown sources with stored titles, Project context and backfill honestly while raw fields stay in the drawer', async () => {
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
        timeSource: null,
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
    expect(idsIn(timeline)).toEqual(['no-project', 'missing-project', 'github-future', 'git-commit']);
    expect(timeline.textContent).not.toContain('fromStatus');
    expect(timeline.textContent).not.toContain('TODO · 待办');

    const git = rowIn(timeline, 'git-commit');
    expect(git.querySelector('.activity-event-title')?.textContent).toBe('提交「Fix parser crash」');
    expect(flat(git)).toContain('aaaaaaaa');
    expect(flat(git)).toContain('Alpha Project');
    expect(flat(git)).toContain('历史回填');
    expect(flat(git)).not.toContain('GIT_COMMIT_CREATED');
    expect(flat(git)).not.toContain('git_committer');
    expect(flat(git)).not.toContain('2 files changed');

    const github = rowIn(timeline, 'github-future');
    expect(github.querySelector('.activity-event-title')?.textContent).toBe('PR ready for review');
    expect(flat(github)).toContain('Old Project（已归档）');
    expect(flat(github)).not.toContain('历史回填');
    expect(flat(github)).not.toContain('GITHUB_PR_READY');

    const missing = rowIn(timeline, 'missing-project');
    expect(flat(missing)).toContain('Session started');
    expect(flat(missing)).toContain('未知项目');
    expect(flat(missing)).not.toContain('AGENT_SESSION_STARTED');

    const none = rowIn(timeline, 'no-project');
    expect(flat(none)).toContain('Local notice');
    expect(flat(none)).toContain('未关联项目');
    expect(flat(none)).not.toContain('SYSTEM_NOTICE');

    const gitDialog = openEvent(timeline, 'git-commit');
    const gitText = flat(gitDialog);
    for (const expected of [
      'GIT_COMMIT_CREATED', 'GIT', 'Alpha Project', 'git_committer', 'Git 提交时间',
      'a'.repeat(40), '2 files changed', '历史回填', '不代表 DevDesk 刚刚观察到它',
      'fromStatus', '"toStatus": "DONE"',
    ]) {
      expect(gitText).toContain(expected);
    }
    closeDrawer(gitDialog);

    const githubDialog = openEvent(timeline, 'github-future');
    const githubText = flat(githubDialog);
    expect(githubText).toContain('PR ready for review');
    expect(githubText).toContain('GitHub');
    expect(githubText).toContain('GITHUB_PR_READY');
    expect(githubText).toContain('Old Project（已归档）');
    expect(githubText).toContain('无（null）');
    expect(githubText).not.toContain('历史回填：');
    closeDrawer(githubDialog);

    const noneDialog = openEvent(timeline, 'no-project');
    expect(flat(noneDialog)).toContain('SYSTEM_NOTICE');
    expect(flat(noneDialog)).toContain('sys-1');
    expect(flat(noneDialog)).toContain('未关联项目');
    expect(flat(noneDialog)).toContain('未知（null）');
    closeDrawer(noneDialog);

    expect(calledApiNames(api)).toEqual(['listActivityEvents', 'listProjects']);
  });

  it('groups Git commits by committer occurredAt, marks backfilled history and keeps full source IDs in the drawer', async () => {
    const liveOccurredAt = at(2026, 11, 16, 8, 30);
    const liveCollectedAt = at(2026, 11, 16, 8, 45);
    const backfilledOccurredAt = at(2026, 11, 15, 9, 0);
    const backfilledCollectedAt = at(2026, 11, 16, 9, 30);
    const events = [
      makeEvent({ id: 'git-live', sourceType: 'GIT', sourceId: 'b'.repeat(40), eventType: 'GIT_COMMIT_CREATED', title: 'Live commit subject', description: null, payloadJson: null, occurredAt: liveOccurredAt, collectedAt: liveCollectedAt, projectId: 'project-a', timeSource: 'git_committer', isBackfilled: false }),
      makeEvent({ id: 'git-backfilled', sourceType: 'GIT', sourceId: 'a'.repeat(40), eventType: 'GIT_COMMIT_CREATED', title: 'Backfill parser fix', description: null, payloadJson: null, occurredAt: backfilledOccurredAt, collectedAt: backfilledCollectedAt, projectId: 'project-a', timeSource: 'git_committer', isBackfilled: true }),
      makeEvent({ id: 'git-older-sha256', sourceType: 'GIT', sourceId: 'c'.repeat(64), eventType: 'GIT_COMMIT_CREATED', title: 'SHA256 history commit', description: null, payloadJson: null, occurredAt: at(2026, 11, 14, 12, 0), collectedAt: at(2026, 11, 16, 9, 40), projectId: 'project-missing', timeSource: 'git_committer', isBackfilled: true }),
    ];
    const api = makeApi({
      listActivityEvents: vi.fn().mockResolvedValue(events),
      listProjects: vi.fn().mockResolvedValue([makeProject({ id: 'project-a', name: 'Alpha Project' })]),
    });
    renderPage(api);
    const timeline = await screen.findByRole('region', { name: 'Activity 时间线' });

    expect(idsIn(timeline)).toEqual(['git-live']);
    expect(timeline.querySelector('section.activity-day')?.getAttribute('data-date')).toBe('2026-12-16');
    const live = rowIn(timeline, 'git-live');
    expect(live.querySelector('.activity-event-title')?.textContent).toBe('提交「Live commit subject」');
    expect(flat(live)).toContain('bbbbbbbb');
    expect(flat(live)).not.toContain('历史回填');
    expect(flat(live)).toContain('Alpha Project');
    expect(flat(live)).not.toContain('git_committer');
    expect(flat(live)).not.toContain('GIT_COMMIT_CREATED');
    expect(live.textContent).not.toContain('b'.repeat(40));

    const liveDialog = openEvent(timeline, 'git-live');
    expect(timeField(liveDialog, 'occurred').querySelector('time')?.getAttribute('dateTime')).toBe(
      new Date(liveOccurredAt).toISOString(),
    );
    expect(timeField(liveDialog, 'collected').querySelector('time')?.getAttribute('dateTime')).toBe(
      new Date(liveCollectedAt).toISOString(),
    );
    expect(flat(timeField(liveDialog, 'occurred'))).toContain(localTimestamp(liveOccurredAt));
    expect(flat(timeField(liveDialog, 'collected'))).toContain(localTimestamp(liveCollectedAt));
    expect(flat(liveDialog)).toContain('GIT_COMMIT_CREATED');
    expect(flat(liveDialog)).toContain('git_committer');
    expect(flat(liveDialog)).toContain('b'.repeat(40));
    expect(flat(liveDialog)).toContain('无（null）');
    expect(flat(liveDialog)).not.toContain('历史回填：');
    closeDrawer(liveDialog);

    fireEvent.click(screen.getByRole('button', { name: '本周' }));
    expect(idsIn(timeline)).toEqual(['git-live', 'git-backfilled', 'git-older-sha256']);
    expect(
      Array.from(timeline.querySelectorAll('section.activity-day')).map((section) => section.getAttribute('data-date')),
    ).toEqual(['2026-12-16', '2026-12-15', '2026-12-14']);
    expect(within(timeline).getByRole('heading', { level: 2, name: '今天 · 2026-12-16' })).toBeTruthy();
    expect(within(timeline).getByRole('heading', { level: 2, name: '昨天 · 2026-12-15' })).toBeTruthy();
    expect(within(timeline).getByRole('heading', { level: 2, name: '2026-12-14 · 周一' })).toBeTruthy();

    const backfilled = rowIn(timeline, 'git-backfilled');
    expect(flat(backfilled)).toContain('aaaaaaaa');
    expect(flat(backfilled)).toContain('历史回填');
    expect(flat(backfilled)).toContain('Alpha Project');
    const backfilledDialog = openEvent(timeline, 'git-backfilled');
    expect(flat(backfilledDialog)).toContain('历史回填');
    expect(flat(backfilledDialog)).toContain('不代表 DevDesk 刚刚观察到它');
    expect(flat(backfilledDialog)).toContain('git_committer');
    expect(timeField(backfilledDialog, 'occurred').querySelector('time')?.getAttribute('dateTime')).toBe(
      new Date(backfilledOccurredAt).toISOString(),
    );
    expect(timeField(backfilledDialog, 'collected').querySelector('time')?.getAttribute('dateTime')).toBe(
      new Date(backfilledCollectedAt).toISOString(),
    );
    expect(flat(timeField(backfilledDialog, 'occurred'))).not.toBe(flat(timeField(backfilledDialog, 'collected')));
    expect(flat(backfilledDialog)).toContain('a'.repeat(40));
    closeDrawer(backfilledDialog);

    const older = rowIn(timeline, 'git-older-sha256');
    expect(flat(older)).toContain('cccccccc');
    expect(flat(older)).toContain('历史回填');
    expect(flat(older)).toContain('未知项目');
    expect(older.textContent).not.toContain('c'.repeat(64));
    const olderDialog = openEvent(timeline, 'git-older-sha256');
    expect(flat(olderDialog)).toContain('c'.repeat(64));
    expect(flat(olderDialog)).toContain('历史回填');
    closeDrawer(olderDialog);
    expect(calledApiNames(api)).toEqual(['listActivityEvents', 'listProjects']);
  });

  it('uses committer/closed/merged times for confirmed buckets and keeps unknown PR updates in the detection-only section', async () => {
    const occurredAt = at(2026, 11, 16, 8, 15);
    const collectedAt = at(2026, 11, 16, 9, 40);
    const merged = makeEvent({
      id: 'github-pr-merged', sourceType: 'GITHUB', sourceId: 'github:pr:1001:91', eventType: 'GITHUB_PR_MERGED',
      title: 'PR acme/widget #7 已合并：Fix bug',
      description: '观察到的变化：状态 OPEN → MERGED。发生时间取 GitHub merged_at。',
      payloadJson: '{"repositoryId":"1001","repositoryFullName":"acme/widget","number":7,"pullRequestId":"91","previousState":"OPEN","state":"MERGED","changed":["state"]}',
      occurredAt, collectedAt, timeSource: 'github_pr_merged_at', dedupeKey: `github:pr:1001:91:merged:${occurredAt}`,
    });
    const issueOccurred = at(2026, 11, 15, 17, 20);
    const issueCollected = at(2026, 11, 16, 9, 55);
    const closedIssue = makeEvent({
      id: 'github-issue-closed', sourceType: 'GITHUB', sourceId: 'github:issue:1001:55', eventType: 'GITHUB_ISSUE_UPDATED',
      title: 'Issue acme/widget #12 已更新：Crash on save',
      description: '观察到的变化：状态 OPEN → CLOSED。发生时间取 GitHub closed_at。',
      payloadJson: '{"repositoryId":"1001","repositoryFullName":"acme/widget","number":12,"issueId":"55","previousState":"OPEN","state":"CLOSED","changed":["state"]}',
      occurredAt: issueOccurred, collectedAt: issueCollected, timeSource: 'github_issue_closed_at', dedupeKey: `github:issue:1001:55:closed:${issueOccurred}`,
    });
    const unknownUpdated = makeEvent({
      id: 'github-pr-updated-detected', sourceType: 'GITHUB', sourceId: 'github:pr:1001:91', eventType: 'GITHUB_PR_UPDATED',
      title: 'PR acme/widget #7 已更新：New title',
      description: '观察到的变化：标题已更新。没有与这些变化严格对应的来源时间，发生时间未知，仅检测到。',
      payloadJson: '{"repositoryId":"1001","repositoryFullName":"acme/widget","number":7,"pullRequestId":"91","previousState":"OPEN","state":"OPEN","changed":["title"]}',
      occurredAt: null, collectedAt: at(2026, 11, 16, 9, 50), timeSource: null, dedupeKey: 'github:pr:1001:91:updated:test-detected',
    });
    const api = makeApi({ listActivityEvents: vi.fn().mockResolvedValue([closedIssue, unknownUpdated, merged]) });
    renderPage(api);
    const timeline = await screen.findByRole('region', { name: 'Activity 时间线' });

    expect(idsIn(timeline)).toEqual(['github-pr-merged', 'github-pr-updated-detected']);
    expect(timeline.querySelector('section.activity-day[data-date="2026-12-16"]')).not.toBeNull();
    expect(timeline.querySelector('section.activity-day[data-date="2026-12-15"]')).toBeNull();

    const mergedRow = rowIn(timeline, 'github-pr-merged');
    expect(mergedRow.getAttribute('data-event-type')).toBe('GITHUB_PR_MERGED');
    expect(mergedRow.querySelector('.activity-event-title')?.textContent).toBe('PR acme/widget #7 已合并：Fix bug');
    expect(flat(mergedRow)).toContain('状态 OPEN → MERGED');
    expect(flat(mergedRow)).toContain('未关联项目');
    expect(flat(mergedRow)).not.toContain('GITHUB_PR_MERGED');
    expect(flat(mergedRow)).not.toContain('github_pr_merged_at');
    const mergedDialog = openEvent(timeline, 'github-pr-merged');
    expect(mergedDialog.getAttribute('data-event-type')).toBe('GITHUB_PR_MERGED');
    const mergedDialogText = flat(mergedDialog);
    for (const expected of [
      'PR acme/widget #7 已合并：Fix bug', '观察到的变化：状态 OPEN → MERGED。发生时间取 GitHub merged_at。',
      'GITHUB_PR_MERGED', 'GitHub', 'GITHUB', 'github:pr:1001:91', 'github_pr_merged_at', 'PR 合并时间',
      'payload_json', '"changed": [', '"state": "MERGED"', 'Dedupe Key',
    ]) {
      expect(mergedDialogText).toContain(expected);
    }
    expect(timeField(mergedDialog, 'occurred').querySelector('time')?.getAttribute('dateTime')).toBe(new Date(occurredAt).toISOString());
    expect(timeField(mergedDialog, 'collected').querySelector('time')?.getAttribute('dateTime')).toBe(new Date(collectedAt).toISOString());
    expect(flat(timeField(mergedDialog, 'occurred'))).toContain(localTimestamp(occurredAt));
    expect(flat(timeField(mergedDialog, 'collected'))).toContain(localTimestamp(collectedAt));
    closeDrawer(mergedDialog);

    // The unknown PR update is shown with detection time only — never as a today occurrence.
    const unknownRow = rowIn(timeline, 'github-pr-updated-detected');
    expect(unknownRow.classList.contains('is-unknown-time')).toBe(true);
    expect(flat(unknownRow)).toContain('PR acme/widget #7 已更新：New title');
    expect(unknownRow.getAttribute('aria-label')).toContain('发生时间未知');
    expect(unknownRow.getAttribute('aria-label')).not.toContain('发生于');
    expect(flat(unknownRow)).toContain('检测');
    expect(unknownRow.querySelector('.activity-event-time time')?.getAttribute('dateTime')).toBe(
      new Date(unknownUpdated.collectedAt).toISOString(),
    );
    const unknownDialog = openEvent(timeline, 'github-pr-updated-detected');
    const unknownText = flat(unknownDialog);
    expect(unknownText).toContain('GITHUB_PR_UPDATED');
    expect(unknownText).toContain('发生时间未知');
    expect(unknownText).toContain('occurredAt = null');
    expect(unknownText).toContain('仅检测到');
    expect(unknownText).toContain('未知（null）');
    expect(timeField(unknownDialog, 'occurred').querySelector('time')).toBeNull();
    expect(timeField(unknownDialog, 'collected').querySelector('time')?.getAttribute('dateTime')).toBe(
      new Date(unknownUpdated.collectedAt).toISOString(),
    );
    closeDrawer(unknownDialog);

    // The known issue close is yesterday even though it was collected/detected today.
    fireEvent.click(screen.getByRole('button', { name: '昨天' }));
    expect(idsIn(timeline)).toEqual(['github-issue-closed', 'github-pr-updated-detected']);
    expect(within(timeline).getByRole('heading', { level: 2, name: '昨天 · 2026-12-15' })).toBeTruthy();
    const issueRow = rowIn(timeline, 'github-issue-closed');
    expect(flat(issueRow)).toContain('状态 OPEN → CLOSED');
    const issueDialog = openEvent(timeline, 'github-issue-closed');
    expect(flat(issueDialog)).toContain('GITHUB_ISSUE_UPDATED');
    expect(flat(issueDialog)).toContain('github_issue_closed_at');
    expect(flat(issueDialog)).toContain('Issue 关闭时间');
    expect(flat(timeField(issueDialog, 'occurred'))).toContain(localTimestamp(issueOccurred));
    expect(flat(timeField(issueDialog, 'collected'))).toContain(localTimestamp(issueCollected));
    closeDrawer(issueDialog);
  });

  it('keeps known time-source suffixes and future time sources raw in the drawer', async () => {
    const events = [
      makeEvent({ id: 'github-pr-opened', sourceType: 'GITHUB', sourceId: 'github:pr:1001:92', eventType: 'GITHUB_PR_OPENED', title: 'PR acme/widget #8 已开启：Add semantic timeline', description: '在最近一次完整 PR 枚举之后出现；发生时间取 GitHub created_at。', payloadJson: null, occurredAt: at(2026, 11, 16, 8, 0), collectedAt: at(2026, 11, 16, 8, 5), timeSource: 'github_pr_created_at', dedupeKey: 'github:pr:1001:92:opened:test' }),
      makeEvent({ id: 'github-pr-closed', sourceType: 'GITHUB', sourceId: 'github:pr:1001:93', eventType: 'GITHUB_PR_UPDATED', title: 'PR acme/widget #9 已更新：Drop old flag', description: '观察到的变化：状态 OPEN → CLOSED。发生时间取 GitHub closed_at。', payloadJson: null, occurredAt: at(2026, 11, 16, 8, 10), collectedAt: at(2026, 11, 16, 8, 15), timeSource: 'github_pr_closed_at', dedupeKey: 'github:pr:1001:93:closed:test' }),
      makeEvent({ id: 'github-future-time-source', sourceType: 'GITHUB', sourceId: 'github:pr:1001:94', eventType: 'GITHUB_PR_UPDATED', title: 'PR acme/widget #10 已更新：Future clock', description: '观察到的变化：标题已更新。', payloadJson: null, occurredAt: at(2026, 11, 16, 8, 20), collectedAt: at(2026, 11, 16, 8, 25), timeSource: 'github_pr_future_at', dedupeKey: 'github:pr:1001:94:updated:test' }),
    ];
    const api = makeApi({ listActivityEvents: vi.fn().mockResolvedValue(events) });
    renderPage(api);
    const timeline = await screen.findByRole('region', { name: 'Activity 时间线' });
    expect(idsIn(timeline)).toEqual(['github-future-time-source', 'github-pr-closed', 'github-pr-opened']);
    const expected: Record<string, string> = {
      'github-pr-opened': 'github_pr_created_at（PR 创建时间）',
      'github-pr-closed': 'github_pr_closed_at（PR 关闭时间）',
      'github-future-time-source': 'github_pr_future_at',
    };
    for (const [id, label] of Object.entries(expected)) {
      const dialog = openEvent(timeline, id);
      const timeSourceFact = within(dialog).getByText('时间来源').parentElement as HTMLElement;
      expect(flat(timeSourceFact)).toContain(label);
      if (id === 'github-future-time-source') expect(flat(timeSourceFact)).not.toContain('（');
      closeDrawer(dialog);
    }
  });

  it('shows Git checkout/worktree transitions only in the unknown section with detection time, never an invented occurred time', async () => {
    const collectedAt = at(2026, 11, 16, 9, 30);
    const checkout = makeEvent({
      id: 'git-checkout', projectId: 'project-a', sourceType: 'GIT', sourceId: 'path-1', eventType: 'GIT_CHECKOUT_CHANGED',
      title: '当前检出变化',
      payloadJson: '{"kind":"checkout","from":{"kind":"branch","name":"main"},"to":{"kind":"branch","name":"feature/x"}}',
      occurredAt: null, collectedAt, timeSource: null, isBackfilled: false,
      dedupeKey: 'git_change:project-a:path-1:1:GIT_CHECKOUT_CHANGED',
    });
    const worktree = makeEvent({
      id: 'git-worktree', projectId: 'project-a', sourceType: 'GIT', sourceId: 'path-1', eventType: 'GIT_WORKTREE_CHANGED',
      title: '工作区变化', payloadJson: '{"kind":"worktree","from":"CLEAN","to":"CHANGES"}',
      occurredAt: null, collectedAt: collectedAt + 1000, timeSource: null, isBackfilled: false,
      dedupeKey: 'git_change:project-a:path-1:1:GIT_WORKTREE_CHANGED',
    });
    const knownToday = makeEvent({ id: 'known-task', title: 'Known task today', occurredAt: at(2026, 11, 16, 8, 0), collectedAt: at(2026, 11, 16, 8, 0) });
    const api = makeApi({
      listActivityEvents: vi.fn().mockResolvedValue([knownToday, worktree, checkout]),
      listProjects: vi.fn().mockResolvedValue([makeProject({ id: 'project-a', name: 'Alpha Project' })]),
    });
    renderPage(api);
    const timeline = await screen.findByRole('region', { name: 'Activity 时间线' });

    const dateSections = Array.from(timeline.querySelectorAll<HTMLElement>('section.activity-day[data-date]'));
    expect(dateSections).toHaveLength(1);
    expect(idsIn(dateSections[0])).toEqual(['known-task']);
    const unknownSection = timeline.querySelector<HTMLElement>('section.activity-unknown');
    if (!unknownSection) throw new Error('unknown section missing');
    expect(idsIn(unknownSection)).toEqual(['git-worktree', 'git-checkout']);

    const checkoutRow = rowIn(timeline, 'git-checkout');
    expect(checkoutRow.querySelector('.activity-event-title')?.textContent).toBe('当前检出变化');
    expect(flat(checkoutRow)).toContain('main → feature/x');
    expect(flat(checkoutRow)).toContain('Alpha Project');
    expect(flat(checkoutRow)).not.toContain('历史回填');
    expect(flat(checkoutRow)).toContain('检测');
    expect(checkoutRow.getAttribute('aria-label')).toContain('发生时间未知');
    expect(checkoutRow.querySelectorAll('time')).toHaveLength(1);
    expect(checkoutRow.querySelector('time')?.getAttribute('dateTime')).toBe(new Date(collectedAt).toISOString());

    const checkoutDialog = openEvent(timeline, 'git-checkout');
    expect(timeField(checkoutDialog, 'occurred').textContent).toContain('发生时间未知');
    expect(timeField(checkoutDialog, 'occurred').querySelector('time')).toBeNull();
    expect(flat(timeField(checkoutDialog, 'occurred'))).toContain('occurredAt = null');
    expect(timeField(checkoutDialog, 'collected').querySelector('time')?.getAttribute('dateTime')).toBe(
      new Date(collectedAt).toISOString(),
    );
    expect(flat(checkoutDialog)).toContain('GIT_CHECKOUT_CHANGED');
    expect(flat(checkoutDialog)).toContain('"kind": "checkout"');
    closeDrawer(checkoutDialog);

    const worktreeRow = rowIn(timeline, 'git-worktree');
    expect(worktreeRow.querySelector('.activity-event-title')?.textContent).toBe('工作区变化');
    expect(flat(worktreeRow)).toContain('干净 → 有未提交变更');
    expect(worktreeRow.querySelector('.activity-event-time time')?.getAttribute('dateTime')).toBe(
      new Date(collectedAt + 1000).toISOString(),
    );

    // Changing the range never moves these detections into a dated bucket.
    fireEvent.click(screen.getByRole('button', { name: '昨天' }));
    expect(within(timeline).getByRole('heading', { level: 2, name: '发生时间未知' })).toBeTruthy();
    expect(timeline.querySelectorAll('section.activity-day[data-date] .activity-event-row')).toHaveLength(0);
    expect(idsIn(timeline)).toEqual(['git-worktree', 'git-checkout']);
  });
});

describe('Activity timeline page — search, type/project filters, accessibility and keyboard drawer', () => {
  const alpha = makeProject({ id: 'project-a', name: 'Alpha Project' });
  const beta = makeProject({ id: 'project-b', name: 'Beta Project' });

  function filterFixture(): ActivityEvent[] {
    return [
      makeEvent({ id: 'e-task', projectId: 'project-a', title: 'Alpha Task', eventType: 'TASK_CREATED', payloadJson: '{"status":"TODO"}', occurredAt: at(2026, 11, 16, 9, 0), collectedAt: at(2026, 11, 16, 9, 0) }),
      makeEvent({ id: 'e-git', projectId: 'project-a', title: 'Fix parser crash', sourceType: 'GIT', sourceId: 'a'.repeat(40), eventType: 'GIT_COMMIT_CREATED', payloadJson: null, occurredAt: at(2026, 11, 16, 8, 0), collectedAt: at(2026, 11, 16, 8, 5), timeSource: 'git_committer' }),
      makeEvent({ id: 'e-gh-known', projectId: 'project-b', title: 'PR beta #2 已合并：Ship API', sourceType: 'GITHUB', sourceId: 'github:pr:beta:2', eventType: 'GITHUB_PR_MERGED', description: '观察到的变化：状态 OPEN → MERGED。', payloadJson: null, occurredAt: at(2026, 11, 16, 7, 0), collectedAt: at(2026, 11, 16, 7, 2), timeSource: 'github_pr_merged_at' }),
      makeEvent({ id: 'e-gh-unknown', projectId: 'project-b', title: 'PR beta #2 已更新：WIP', sourceType: 'GITHUB', sourceId: 'github:pr:beta:2', eventType: 'GITHUB_PR_UPDATED', description: '观察到的变化：标题已更新。没有对应时间。', payloadJson: null, occurredAt: null, collectedAt: at(2026, 11, 15, 7, 0), timeSource: null }),
      makeEvent({ id: 'e-old', projectId: 'project-a', title: 'Old Alpha Task', eventType: 'TASK_CREATED', payloadJson: '{"status":"TODO"}', occurredAt: at(2026, 11, 15, 9, 0), collectedAt: at(2026, 11, 15, 9, 0) }),
    ];
  }

  it('filters display rows by query, exact type and project; filtered unknown rows remain outside date range', async () => {
    const api = makeApi({
      listActivityEvents: vi.fn().mockResolvedValue(filterFixture()),
      listProjects: vi.fn().mockResolvedValue([alpha, beta]),
    });
    renderPage(api);
    const timeline = await screen.findByRole('region', { name: 'Activity 时间线' });
    expect(idsIn(timeline)).toEqual(['e-task', 'e-git', 'e-gh-known', 'e-gh-unknown']);

    const search = screen.getByLabelText('搜索活动');
    const type = screen.getByRole('combobox', { name: '按事件类型筛选' });
    const project = screen.getByRole('combobox', { name: '按项目筛选' });
    expect(
      Array.from((type as HTMLSelectElement).options).map((option) => option.textContent),
    ).toEqual(['全部类型', 'Git', 'Task', 'GitHub', 'Agent', 'System']);
    expect(
      Array.from((project as HTMLSelectElement).options).map((option) => option.textContent),
    ).toEqual(['全部项目', 'Alpha Project', 'Beta Project']);

    fireEvent.change(search, { target: { value: 'PaRsEr' } }); // case-insensitive title match
    expect(idsIn(timeline)).toEqual(['e-git']);
    expect(timeline.querySelector('.activity-unknown')).toBeNull();
    expect(flat(document.querySelector('.activity-summary-count') as HTMLElement)).toBe('1 条活动');

    fireEvent.change(search, { target: { value: '' } });
    fireEvent.change(type, { target: { value: 'GIT' } });
    expect(idsIn(timeline)).toEqual(['e-git']);
    expect(timeline.querySelector('.activity-unknown')).toBeNull();

    fireEvent.change(type, { target: { value: 'GITHUB' } });
    expect(idsIn(timeline)).toEqual(['e-gh-known', 'e-gh-unknown']);
    expect(flat(document.querySelector('.activity-summary-count') as HTMLElement)).toBe('1 条活动');
    expect(idsIn(timeline.querySelector('section.activity-unknown') as HTMLElement)).toEqual([
      'e-gh-unknown',
    ]);

    fireEvent.change(type, { target: { value: 'all' } });
    fireEvent.change(project, { target: { value: 'project:project-b' } });
    expect(idsIn(timeline)).toEqual(['e-gh-known', 'e-gh-unknown']);
    expect(idsIn(timeline.querySelector('section.activity-unknown') as HTMLElement)).toEqual([
      'e-gh-unknown',
    ]);

    fireEvent.change(project, { target: { value: 'project:project-a' } });
    fireEvent.change(type, { target: { value: 'TASK' } });
    fireEvent.change(search, { target: { value: 'alpha' } });
    expect(idsIn(timeline)).toEqual(['e-task']);
    expect(flat(document.querySelector('.activity-summary-count') as HTMLElement)).toBe('1 条活动');

    // A filter can leave no rows; clear restores the display without changing the range.
    fireEvent.change(search, { target: { value: 'no-such-activity' } });
    expect(idsIn(timeline)).toEqual([]);
    expect(within(timeline).getByText('当前筛选下没有符合条件的活动')).toBeTruthy();
    expect(within(timeline).getByRole('button', { name: '清除筛选' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '今天' }).getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(within(timeline).getByRole('button', { name: '清除筛选' }));
    expect((search as HTMLInputElement).value).toBe('');
    expect((type as HTMLSelectElement).value).toBe('all');
    expect((project as HTMLSelectElement).value).toBe('all');
    expect(idsIn(timeline)).toEqual(['e-task', 'e-git', 'e-gh-known', 'e-gh-unknown']);
    expect(calledApiNames(api)).toEqual(['listActivityEvents', 'listProjects']);
  });

  it('moves focus into the drawer, traps Tab inside, closes on Escape and restores the trigger focus', async () => {
    const api = makeApi({ listActivityEvents: vi.fn().mockResolvedValue([makeEvent()]) });
    renderPage(api);
    const timeline = await screen.findByRole('region', { name: 'Activity 时间线' });
    const trigger = rowIn(timeline, 'event-1');
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog');
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(dialog).getByRole('button', { name: '关闭活动详情' }),
      ),
    );
    fireEvent.keyDown(window, { key: 'Tab', shiftKey: true });
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(trigger);
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(trigger);
  });

  it('closes the read-only drawer with its button or scrim and keeps the activity page read-only', async () => {
    const api = makeApi({ listActivityEvents: vi.fn().mockResolvedValue([makeEvent()]) });
    renderPage(api);
    const timeline = await screen.findByRole('region', { name: 'Activity 时间线' });
    let dialog = openEvent(timeline, 'event-1');
    expect(within(dialog).queryAllByRole('button')).toHaveLength(1);
    closeDrawer(dialog);
    expect(screen.queryByRole('dialog')).toBeNull();

    dialog = openEvent(timeline, 'event-1');
    fireEvent.click(dialog.previousElementSibling as HTMLElement);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(calledApiNames(api)).toEqual(['listActivityEvents', 'listProjects']);
  });

  it('uses tokenized Activity styles with a wrapping narrow layout and no hardcoded colors', () => {
    const css = activityCss.replace(/\s+/g, ' ');
    expect(activityCss.startsWith('/* Activity redesign')).toBe(true);
    expect(activityCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(activityCss).toContain('var(--ds-bg-canvas)');
    expect(activityCss).toContain('var(--ds-accent-soft)');
    expect(css).toMatch(/\.activity-event-row\s*\{[^}]*min-width:\s*0/);
    expect(css).toMatch(/\.activity-day-head\s*\{[^}]*min-width:\s*0/);
    expect(css).toMatch(/\.activity-event-title\s*\{[^}]*overflow-wrap:\s*anywhere/);
    expect(css).toMatch(/\.activity-search\s*\{[^}]*min-width:\s*120px/);
    expect(css).toMatch(/@media \(max-width: 760px\)/);
    expect(css).toMatch(/grid-template-areas:\s*"time rail content" "time rail project"/);
    expect(css).toMatch(/@media \(max-width: 520px\)[\s\S]*\.activity-drawer-facts\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
  });
});
