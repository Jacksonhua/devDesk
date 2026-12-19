import { describe, expect, it } from 'vitest';

import type { ActivityEvent } from './api';
import {
  buildActivityView,
  describeActivityRange,
  formatActivityDateHeading,
  isKnownOccurrenceTime,
  localDateKey,
  parseLocalDate,
  resolveActivityRange,
  type ActivityRangeResult,
  type ActivityRangeWindow,
} from './pages/activityModel';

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

const T0 = at(2026, 11, 16, 9, 0);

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
    occurredAt: T0,
    collectedAt: T0,
    timeSource: 'user_operation',
    isBackfilled: false,
    dedupeKey: 'task:task-1:created',
    ...overrides,
  };
}

function requireRange(result: ActivityRangeResult): ActivityRangeWindow {
  if (!result.ok) throw new Error(`expected a valid range, got: ${result.error}`);
  return result.range;
}

describe('Activity local calendar helpers', () => {
  it('localDateKey uses local calendar fields rather than the UTC date', () => {
    // In UTC+8 this instant is 2026-01-01 locally but 2025-12-31 in UTC.
    const early = new Date(2026, 0, 1, 0, 30, 0, 0);
    // In UTC+8 this instant is 2025-12-31 locally and also 2025-12-31 in UTC; in UTC-5 it is
    // 2025-12-31 locally but 2026-01-01 in UTC.
    const late = new Date(2025, 11, 31, 23, 30, 0, 0);

    expect(localDateKey(early.getTime())).toBe('2026-01-01');
    expect(localDateKey(late.getTime())).toBe('2025-12-31');
    expect(localDateKey(at(2026, 11, 16, 0, 0, 0, 0))).toBe('2026-12-16');

    // Where the machine zone differs from UTC the UTC date really is on the other side.
    if (early.getTimezoneOffset() < 0) {
      expect(early.toISOString().slice(0, 10)).toBe('2025-12-31');
    }
    if (early.getTimezoneOffset() > 0) {
      expect(early.toISOString().slice(0, 10)).toBe('2026-01-01');
    }
    if (late.getTimezoneOffset() > 0) {
      expect(late.toISOString().slice(0, 10)).toBe('2026-01-01');
    }
  });

  it('parseLocalDate accepts only real YYYY-MM-DD calendar dates and returns local midnight', () => {
    const parsed = parseLocalDate('2026-12-16');
    expect(parsed).not.toBeNull();
    expect(parsed?.getFullYear()).toBe(2026);
    expect(parsed?.getMonth()).toBe(11);
    expect(parsed?.getDate()).toBe(16);
    expect(parsed?.getHours()).toBe(0);
    expect(parsed?.getMinutes()).toBe(0);
    expect(parsed?.getSeconds()).toBe(0);
    expect(parsed?.getMilliseconds()).toBe(0);
    expect(parsed?.getTime()).toBe(at(2026, 11, 16));

    // Leap-year rules and strict shape.
    expect(parseLocalDate('2024-02-29')?.getTime()).toBe(at(2024, 1, 29));
    for (const invalid of [
      '2026-02-29',
      '2026-02-30',
      '2026-13-01',
      '2026-00-10',
      '2026-12-00',
      '2026-1-1',
      '2026-12-16T00:00:00Z',
      '2026-12-16 ',
      ' 2026-12-16',
      'not-a-date',
      '',
    ]) {
      expect(parseLocalDate(invalid), invalid).toBeNull();
    }
  });

  it('treats only finite numbers that form a real Date as a known occurrence time', () => {
    expect(isKnownOccurrenceTime(T0)).toBe(true);
    expect(isKnownOccurrenceTime(0)).toBe(true);
    expect(isKnownOccurrenceTime(-1)).toBe(true);
    expect(isKnownOccurrenceTime(null)).toBe(false);
    expect(isKnownOccurrenceTime(undefined)).toBe(false);
    expect(isKnownOccurrenceTime(Number.NaN)).toBe(false);
    expect(isKnownOccurrenceTime(Number.POSITIVE_INFINITY)).toBe(false);
    expect(isKnownOccurrenceTime(8.64e15 + 1)).toBe(false);
  });
});

describe('resolveActivityRange local calendar semantics', () => {
  const nowMs = at(2026, 11, 16, 10, 30, 0, 0); // Wednesday

  it('Today is today’s local midnight up to (not including) tomorrow’s local midnight', () => {
    const today = requireRange(resolveActivityRange({ kind: 'today' }, nowMs));
    expect(today).toEqual({
      kind: 'today',
      fromKey: '2026-12-16',
      toKey: '2026-12-16',
      startMs: at(2026, 11, 16),
      endMs: at(2026, 11, 17),
    });
    // The same local date at any time of day resolves to the same full calendar day.
    expect(requireRange(resolveActivityRange({ kind: 'today' }, at(2026, 11, 16, 0, 0)))).toEqual(today);
    expect(
      requireRange(resolveActivityRange({ kind: 'today' }, at(2026, 11, 16, 23, 59, 59, 999))),
    ).toEqual(today);
  });

  it('Yesterday is the previous local calendar date only', () => {
    const yesterday = requireRange(resolveActivityRange({ kind: 'yesterday' }, nowMs));
    expect(yesterday).toEqual({
      kind: 'yesterday',
      fromKey: '2026-12-15',
      toKey: '2026-12-15',
      startMs: at(2026, 11, 15),
      endMs: at(2026, 11, 16),
    });
  });

  it('This Week is local Monday 00:00 through next Monday 00:00 (Monday start, whole week)', () => {
    const expected = {
      kind: 'thisWeek',
      fromKey: '2026-12-14',
      toKey: '2026-12-20',
      startMs: at(2026, 11, 14),
      endMs: at(2026, 11, 21),
    };
    // Sunday evening, Wednesday morning and Monday midnight all sit in the same week.
    for (const instant of [
      at(2026, 11, 20, 20, 0),
      nowMs,
      at(2026, 11, 14, 0, 0),
      at(2026, 11, 20, 23, 59, 59, 999),
    ]) {
      expect(requireRange(resolveActivityRange({ kind: 'thisWeek' }, instant))).toEqual(expected);
    }
  });

  it('This Week crosses year boundaries using local Monday-to-Monday calendars', () => {
    // 2027-01-01 is a Friday; its week starts on Monday 2026-12-28 and ends on Sunday 2027-01-03.
    const week = requireRange(resolveActivityRange({ kind: 'thisWeek' }, at(2027, 0, 1, 12, 0)));
    expect(week).toEqual({
      kind: 'thisWeek',
      fromKey: '2026-12-28',
      toKey: '2027-01-03',
      startMs: at(2026, 11, 28),
      endMs: at(2027, 0, 4),
    });
  });

  it('Custom Range includes both local calendar dates from 00:00 of from to 00:00 after to', () => {
    const range = requireRange(
      resolveActivityRange({ kind: 'custom', from: '2026-12-05', to: '2026-12-07' }, nowMs),
    );
    expect(range).toEqual({
      kind: 'custom',
      fromKey: '2026-12-05',
      toKey: '2026-12-07',
      startMs: at(2026, 11, 5),
      endMs: at(2026, 11, 8),
    });
    // A single-day custom range behaves like one local calendar day.
    expect(
      requireRange(resolveActivityRange({ kind: 'custom', from: '2026-12-16', to: '2026-12-16' }, nowMs)),
    ).toMatchObject({ startMs: at(2026, 11, 16), endMs: at(2026, 11, 17) });
  });

  it('rejects empty, malformed and reversed custom ranges with clear errors and no window', () => {
    const emptyFrom = resolveActivityRange({ kind: 'custom', from: '', to: '2026-12-16' }, nowMs);
    expect(emptyFrom).toEqual({ ok: false, error: '请选择开始日期和结束日期。' });
    const emptyTo = resolveActivityRange({ kind: 'custom', from: '2026-12-16', to: '' }, nowMs);
    expect(emptyTo).toEqual({ ok: false, error: '请选择开始日期和结束日期。' });

    const malformed = resolveActivityRange({ kind: 'custom', from: '2026-02-30', to: '2026-12-16' }, nowMs);
    expect(malformed.ok).toBe(false);
    if (!malformed.ok) expect(malformed.error).toContain('日期格式无效');

    const reversed = resolveActivityRange({ kind: 'custom', from: '2026-12-17', to: '2026-12-16' }, nowMs);
    expect(reversed).toEqual({ ok: false, error: '开始日期不能晚于结束日期。' });
    // from > to is about local calendar order, including across years.
    const reversedYear = resolveActivityRange(
      { kind: 'custom', from: '2027-01-01', to: '2026-12-31' },
      nowMs,
    );
    expect(reversedYear).toEqual({ ok: false, error: '开始日期不能晚于结束日期。' });
  });

  it('keeps local-day and local-week boundaries across a DST change when the zone observes one', () => {
    // 2026-03-08 is the US spring-forward date. In zones without DST these are ordinary local
    // midnights; the assertions below only use local wall-clock facts and hold everywhere.
    const noon = at(2026, 2, 8, 12, 0);
    const today = requireRange(resolveActivityRange({ kind: 'today' }, noon));
    expect(today.startMs).toBe(at(2026, 2, 8));
    expect(today.endMs).toBe(at(2026, 2, 9));
    expect(localDateKey(today.endMs - 1)).toBe('2026-03-08');
    expect(localDateKey(today.endMs)).toBe('2026-03-09');

    const week = requireRange(resolveActivityRange({ kind: 'thisWeek' }, noon));
    expect(week.fromKey).toBe('2026-03-02');
    expect(week.toKey).toBe('2026-03-08');
    expect(week.startMs).toBe(at(2026, 2, 2));
    expect(week.endMs).toBe(at(2026, 2, 9));
    expect(localDateKey(week.startMs - 1)).toBe('2026-03-01');
    expect(localDateKey(week.startMs)).toBe('2026-03-02');
    expect(localDateKey(week.endMs - 1)).toBe('2026-03-08');
    expect(localDateKey(week.endMs)).toBe('2026-03-09');

    const offsetOnStartDay = new Date(at(2026, 2, 8, 12, 0)).getTimezoneOffset();
    const offsetBeforeDst = new Date(at(2026, 2, 2, 12, 0)).getTimezoneOffset();
    if (offsetOnStartDay !== offsetBeforeDst) {
      // A DST week does not contain a whole number of 24-hour days, yet both bounds stay local
      // midnight and the boundary membership checks above still hold.
      expect(week.endMs - week.startMs).not.toBe(7 * 24 * 60 * 60 * 1000);
    }

    const events = [
      makeEvent({ id: 'before-week', occurredAt: week.startMs - 1, collectedAt: week.startMs - 1 }),
      makeEvent({ id: 'week-start', occurredAt: week.startMs, collectedAt: week.startMs }),
      makeEvent({
        id: 'dst-sunday-end',
        occurredAt: today.endMs - 1,
        collectedAt: today.endMs - 1,
      }),
      makeEvent({ id: 'at-end', occurredAt: week.endMs, collectedAt: week.endMs }),
    ];
    const view = buildActivityView(events, week);
    expect(view.buckets.flatMap((bucket) => bucket.events.map((event) => event.id))).toEqual([
      'dst-sunday-end',
      'week-start',
    ]);
    expect(view.buckets.map((bucket) => bucket.dateKey)).toEqual(['2026-03-08', '2026-03-02']);
    const sunday = buildActivityView(events, today);
    expect(sunday.buckets).toHaveLength(1);
    expect(sunday.buckets[0].events.map((event) => event.id)).toEqual(['dst-sunday-end']);
  });
});

describe('buildActivityView grouping, ordering and unknown occurrence times', () => {
  const nowMs = at(2026, 11, 16, 10, 0);
  const today = requireRange(resolveActivityRange({ kind: 'today' }, nowMs));

  it('buckets known events by local date, excludes out-of-range events and sorts deterministically', () => {
    const events: ActivityEvent[] = [
      makeEvent({
        id: 'older-occurrence',
        occurredAt: at(2026, 11, 16, 8, 0),
        collectedAt: at(2026, 11, 16, 23, 0), // a later confirmation never outranks occurrence
      }),
      makeEvent({
        id: 'tie-b',
        occurredAt: at(2026, 11, 16, 9, 0),
        collectedAt: at(2026, 11, 16, 9, 5),
      }),
      makeEvent({
        id: 'tie-a',
        occurredAt: at(2026, 11, 16, 9, 0),
        collectedAt: at(2026, 11, 16, 9, 5),
      }),
      makeEvent({
        id: 'later-collected',
        occurredAt: at(2026, 11, 16, 9, 0),
        collectedAt: at(2026, 11, 16, 9, 6),
      }),
      makeEvent({
        id: 'local-midnight-start',
        occurredAt: at(2026, 11, 16, 0, 0, 0, 0),
        collectedAt: at(2026, 11, 16, 0, 0),
      }),
      makeEvent({
        id: 'previous-day-last-ms',
        occurredAt: at(2026, 11, 15, 23, 59, 59, 999),
        collectedAt: at(2026, 11, 15, 23, 59, 59, 999),
      }),
      makeEvent({
        id: 'next-day-first-ms',
        occurredAt: at(2026, 11, 17, 0, 0, 0, 0),
        collectedAt: at(2026, 11, 16, 23, 59, 59, 999),
      }),
      makeEvent({
        id: 'unknown-kept',
        occurredAt: null,
        collectedAt: at(2026, 11, 16, 9, 30),
      }),
    ];

    const view = buildActivityView(events, today);
    expect(view.knownCount).toBe(5);
    expect(view.buckets).toHaveLength(1);
    expect(view.buckets[0].dateKey).toBe('2026-12-16');
    expect(view.buckets[0].events.map((event) => event.id)).toEqual([
      'later-collected',
      'tie-a',
      'tie-b',
      'older-occurrence',
      'local-midnight-start',
    ]);
    expect(view.buckets[0].events.map((event) => event.id)).not.toContain('next-day-first-ms');
    expect(view.buckets[0].events.map((event) => event.id)).not.toContain('previous-day-last-ms');
    expect(view.unknown.map((event) => event.id)).toEqual(['unknown-kept']);

    // Range end is exclusive: the instant that starts the next local date is outside Today.
    expect(today.endMs).toBe(at(2026, 11, 17));
    expect(today.startMs).toBe(at(2026, 11, 16));
  });

  it('orders date groups newest local date first and also sorts unsorted backend input', () => {
    const events = [
      makeEvent({ id: 'dec16', occurredAt: at(2026, 11, 16, 8, 0), collectedAt: at(2026, 11, 16, 8, 0) }),
      makeEvent({ id: 'dec14', occurredAt: at(2026, 11, 14, 8, 0), collectedAt: at(2026, 11, 14, 8, 0) }),
      makeEvent({ id: 'dec15', occurredAt: at(2026, 11, 15, 8, 0), collectedAt: at(2026, 11, 15, 8, 0) }),
    ];
    const week = requireRange(resolveActivityRange({ kind: 'thisWeek' }, nowMs));
    const view = buildActivityView(events, week);
    expect(view.buckets.map((bucket) => bucket.dateKey)).toEqual([
      '2026-12-16',
      '2026-12-15',
      '2026-12-14',
    ]);
    expect(view.buckets.flatMap((bucket) => bucket.events.map((event) => event.id))).toEqual([
      'dec16',
      'dec15',
      'dec14',
    ]);
  });

  it('never assigns unknown-occurrence observations to a bucket or fills occurredAt from collectedAt', () => {
    const unknownNew = makeEvent({
      id: 'unknown-b',
      occurredAt: null,
      collectedAt: at(2026, 11, 16, 12, 0),
    });
    const unknownOld = makeEvent({
      id: 'unknown-a',
      occurredAt: null,
      collectedAt: at(2026, 11, 1, 12, 0),
    });
    const unknownTieA = makeEvent({
      id: 'unknown-tie-a',
      occurredAt: null,
      collectedAt: at(2026, 11, 16, 12, 0),
    });
    const knownToday = makeEvent({
      id: 'known-today',
      occurredAt: at(2026, 11, 16, 9, 0),
      collectedAt: at(2026, 11, 16, 9, 0),
    });
    const events = [unknownOld, unknownTieA, knownToday, unknownNew];
    // Same collectedAt (12:00) sorts by id ascending: "unknown-b" < "unknown-tie-a".
    const unknownIds = ['unknown-b', 'unknown-tie-a', 'unknown-a'];

    const todayView = buildActivityView(events, today);
    expect(todayView.buckets.flatMap((bucket) => bucket.events.map((event) => event.id))).toEqual([
      'known-today',
    ]);
    expect(todayView.unknown.map((event) => event.id)).toEqual(unknownIds);
    expect(todayView.knownCount).toBe(1);
    for (const event of todayView.unknown) {
      expect(event.occurredAt).toBeNull();
      expect(event.collectedAt).not.toBeNull();
    }

    const yesterday = requireRange(resolveActivityRange({ kind: 'yesterday' }, nowMs));
    const yesterdayView = buildActivityView(events, yesterday);
    expect(yesterdayView.buckets).toEqual([]);
    expect(yesterdayView.knownCount).toBe(0);
    // Unknown observations stay discoverable outside the occurrence range, in their own list.
    expect(yesterdayView.unknown.map((event) => event.id)).toEqual(unknownIds);

    const farPast = requireRange(
      resolveActivityRange({ kind: 'custom', from: '2020-01-01', to: '2020-01-02' }, nowMs),
    );
    const farPastView = buildActivityView(events, farPast);
    expect(farPastView.buckets).toEqual([]);
    expect(farPastView.knownCount).toBe(0);
    expect(farPastView.unknown.map((event) => event.id)).toEqual(unknownIds);

    // The unknown list is sorted by collectedAt descending, then id ascending, independent of
    // the input order. Known events ignore unknown observations when counting.
    const unknownTieB = makeEvent({
      id: 'unknown-tie-b',
      occurredAt: null,
      collectedAt: at(2026, 11, 16, 12, 0),
    });
    expect(
      buildActivityView([unknownTieB, unknownTieA, unknownNew, unknownOld], today).unknown.map(
        (event) => event.id,
      ),
    ).toEqual(['unknown-b', 'unknown-tie-a', 'unknown-tie-b', 'unknown-a']);
  });

  it('does not mutate input events, and invalid occurrence numbers follow the unknown path', () => {
    const events = [
      makeEvent({ id: 'known', occurredAt: T0, collectedAt: T0 }),
      makeEvent({ id: 'invalid-time', occurredAt: Number.NaN as unknown as number, collectedAt: T0 }),
      makeEvent({ id: 'null-time', occurredAt: null, collectedAt: T0 }),
    ];
    const snapshot = events.map((event) => ({ ...event }));
    const view = buildActivityView(events, today);
    expect(view.buckets.flatMap((bucket) => bucket.events.map((event) => event.id))).toEqual(['known']);
    expect(view.unknown.map((event) => event.id)).toEqual(['invalid-time', 'null-time']);
    expect(events).toEqual(snapshot);
    expect(view.unknown.find((event) => event.id === 'null-time')?.occurredAt).toBeNull();
  });
});

describe('Activity date headings and range summaries', () => {
  const nowMs = at(2026, 11, 16, 10, 0); // Wednesday

  it('labels today and yesterday in local time and formats other local dates with a weekday', () => {
    expect(formatActivityDateHeading('2026-12-16', nowMs)).toBe('今天 · 2026-12-16');
    expect(formatActivityDateHeading('2026-12-15', nowMs)).toBe('昨天 · 2026-12-15');
    expect(formatActivityDateHeading('2026-12-14', nowMs)).toBe('2026-12-14 · 周一');
    expect(formatActivityDateHeading('2026-12-13', nowMs)).toBe('2026-12-13 · 周日');
    expect(formatActivityDateHeading('2026-12-18', nowMs)).toBe('2026-12-18 · 周五');
    // "Yesterday" is relative to local today, even across a month boundary.
    expect(formatActivityDateHeading('2026-11-30', at(2026, 11, 1, 8, 0))).toBe('昨天 · 2026-11-30');
  });

  it('describes the active range and local-calendar rules, including Monday week start', () => {
    const today = requireRange(resolveActivityRange({ kind: 'today' }, nowMs));
    const yesterday = requireRange(resolveActivityRange({ kind: 'yesterday' }, nowMs));
    const week = requireRange(resolveActivityRange({ kind: 'thisWeek' }, nowMs));
    const custom = requireRange(
      resolveActivityRange({ kind: 'custom', from: '2026-12-05', to: '2026-12-07' }, nowMs),
    );

    expect(describeActivityRange(today)).toContain('今天');
    expect(describeActivityRange(today)).toContain('2026-12-16');
    expect(describeActivityRange(yesterday)).toContain('昨天');
    expect(describeActivityRange(yesterday)).toContain('2026-12-15');
    expect(describeActivityRange(week)).toContain('本周');
    expect(describeActivityRange(week)).toContain('2026-12-14');
    expect(describeActivityRange(week)).toContain('2026-12-20');
    expect(describeActivityRange(week)).toContain('周一');
    expect(describeActivityRange(week)).toContain('起点');
    expect(describeActivityRange(custom)).toContain('2026-12-05');
    expect(describeActivityRange(custom)).toContain('2026-12-07');
    expect(describeActivityRange(custom)).toContain('含起止日期');
  });
});
