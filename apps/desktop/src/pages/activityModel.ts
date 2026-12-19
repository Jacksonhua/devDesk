import type { ActivityEvent } from '../api';

/**
 * Pure local-calendar model for the 0009 Activity timeline.
 *
 * All boundaries are computed with local `Date` constructors and local calendar fields
 * (`getFullYear` / `getMonth` / `getDate`), never with UTC parsing or `toISOString()`.
 * Calendar arithmetic uses `new Date(year, month, day ± n)` (via `setFullYear`), so adding one
 * local day keeps local midnight even across DST transitions and month/year boundaries.
 *
 * Ranges are half-open `[startMs, endMs)` in UTC Unix milliseconds; `fromKey` / `toKey` are
 * the first and last local calendar dates that belong to the range (both inclusive for people
 * reading the UI).
 */

export type ActivityRangeKey = 'today' | 'yesterday' | 'thisWeek' | 'custom';

export type ActivityRangeSelection =
  | { kind: 'today' }
  | { kind: 'yesterday' }
  | { kind: 'thisWeek' }
  | { kind: 'custom'; from: string; to: string };

export interface ActivityRangeWindow {
  kind: ActivityRangeKey;
  /** First local calendar date in the range (`YYYY-MM-DD`), inclusive. */
  fromKey: string;
  /** Last local calendar date in the range (`YYYY-MM-DD`), inclusive. */
  toKey: string;
  /** Inclusive lower bound: local midnight at the start of `fromKey`. UTC Unix ms. */
  startMs: number;
  /** Exclusive upper bound: local midnight after `toKey`. UTC Unix ms. */
  endMs: number;
}

export type ActivityRangeResult =
  | { ok: true; range: ActivityRangeWindow }
  | { ok: false; error: string };

export interface ActivityDateBucket {
  /** Local calendar date (`YYYY-MM-DD`) the events are confirmed to have occurred on. */
  dateKey: string;
  events: ActivityEvent[];
}

export interface ActivityView {
  /** Known-occurrence events inside the selected range, grouped newest local date first. */
  buckets: ActivityDateBucket[];
  /**
   * Events without an evidence-backed occurrence time, sorted by collectedAt desc then id asc.
   * Always returned regardless of the selected occurrence range and never part of `buckets`.
   */
  unknown: ActivityEvent[];
  /** Count of confirmed-occurrence events inside the selected range (excludes unknown). */
  knownCount: number;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** Local calendar date key (`YYYY-MM-DD`) for a UTC Unix millisecond instant. */
export function localDateKey(milliseconds: number): string {
  const date = new Date(milliseconds);
  if (Number.isNaN(date.getTime())) return '';
  return `${String(date.getFullYear()).padStart(4, '0')}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/**
 * Strict local calendar date parser for native `<input type="date">` values. Accepts only the
 * canonical `YYYY-MM-DD` shape and rejects dates that do not exist (for example 2026-02-30).
 * The returned Date is local midnight on that calendar date — never a UTC instant.
 */
export function parseLocalDate(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  // Start from a safe four-digit year so `setFullYear` (unlike the `Date` constructor) does not
  // remap years 0001–0099 to 1901–1999.
  const date = new Date(2000, 0, 1, 0, 0, 0, 0);
  date.setFullYear(year, month - 1, day);
  date.setHours(0, 0, 0, 0);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return null;
  }
  return date;
}

/** A local-calendar Date advanced by whole local days (keeps local midnight across DST). */
export function addLocalDays(date: Date, days: number): Date {
  const next = new Date(2000, 0, 1, 0, 0, 0, 0);
  next.setFullYear(date.getFullYear(), date.getMonth(), date.getDate() + days);
  next.setHours(0, 0, 0, 0);
  return next;
}

function startOfLocalDay(milliseconds: number): Date {
  const date = new Date(milliseconds);
  const start = new Date(2000, 0, 1, 0, 0, 0, 0);
  start.setFullYear(date.getFullYear(), date.getMonth(), date.getDate());
  start.setHours(0, 0, 0, 0);
  return start;
}

function windowFromDates(kind: ActivityRangeKey, start: Date, endExclusive: Date): ActivityRangeWindow {
  const lastDay = addLocalDays(endExclusive, -1);
  return {
    kind,
    fromKey: localDateKey(start.getTime()),
    toKey: localDateKey(lastDay.getTime()),
    startMs: start.getTime(),
    endMs: endExclusive.getTime(),
  };
}

/**
 * Resolves one of Today / Yesterday / This Week / custom into a local-calendar window.
 *
 * - Today: today's local 00:00 through tomorrow's local 00:00.
 * - Yesterday: yesterday's local 00:00 through today's local 00:00.
 * - This Week: Monday 00:00 local of the current week through next Monday 00:00 local
 *   (Monday start; the whole local calendar week, including today).
 * - Custom: 00:00 local of `from` through 00:00 local of the day after `to`, both dates
 *   inclusive. Invalid (empty, malformed, reversed) input returns `{ ok: false, error }` and
 *   no window, so the caller cannot show misleading results.
 */
export function resolveActivityRange(
  selection: ActivityRangeSelection,
  nowMs: number,
): ActivityRangeResult {
  const today = startOfLocalDay(nowMs);
  switch (selection.kind) {
    case 'today':
      return { ok: true, range: windowFromDates('today', today, addLocalDays(today, 1)) };
    case 'yesterday': {
      const start = addLocalDays(today, -1);
      return { ok: true, range: windowFromDates('yesterday', start, today) };
    }
    case 'thisWeek': {
      const mondayOffset = (today.getDay() + 6) % 7;
      const start = addLocalDays(today, -mondayOffset);
      return { ok: true, range: windowFromDates('thisWeek', start, addLocalDays(start, 7)) };
    }
    case 'custom': {
      if (selection.from.trim() === '' || selection.to.trim() === '') {
        return { ok: false, error: '请选择开始日期和结束日期。' };
      }
      const from = parseLocalDate(selection.from);
      const to = parseLocalDate(selection.to);
      if (from === null || to === null) {
        return { ok: false, error: '日期格式无效，请使用 YYYY-MM-DD 格式的本地日历日期。' };
      }
      if (from.getTime() > to.getTime()) {
        return { ok: false, error: '开始日期不能晚于结束日期。' };
      }
      return {
        ok: true,
        range: {
          kind: 'custom',
          fromKey: localDateKey(from.getTime()),
          toKey: localDateKey(to.getTime()),
          startMs: from.getTime(),
          endMs: addLocalDays(to, 1).getTime(),
        },
      };
    }
  }
}

/** Whether a stored `occurredAt` is a usable occurrence time. Null / non-finite stays unknown. */
export function isKnownOccurrenceTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && !Number.isNaN(new Date(value).getTime());
}

function compareIds(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function collectedTime(event: ActivityEvent): number {
  return Number.isFinite(event.collectedAt) ? event.collectedAt : 0;
}

/**
 * Same deterministic "newest operation first" rule as the 0008 visible-event read:
 * occurredAt descending, then collectedAt descending, then id ascending.
 */
export function compareKnownActivityEvents(a: ActivityEvent, b: ActivityEvent): number {
  const occurredA = a.occurredAt ?? 0;
  const occurredB = b.occurredAt ?? 0;
  if (occurredA !== occurredB) return occurredB - occurredA;
  const collectedA = collectedTime(a);
  const collectedB = collectedTime(b);
  if (collectedA !== collectedB) return collectedB - collectedA;
  return compareIds(a.id, b.id);
}

/** Unknown-occurrence events have no occurredAt; order by collectedAt desc then id asc. */
export function compareUnknownActivityEvents(a: ActivityEvent, b: ActivityEvent): number {
  const collectedA = collectedTime(a);
  const collectedB = collectedTime(b);
  if (collectedA !== collectedB) return collectedB - collectedA;
  return compareIds(a.id, b.id);
}

/**
 * Splits visible events into confirmed-occurrence local-date buckets inside `range` and a
 * separate unknown-occurrence list. An event is confirmed in a bucket only when
 * `occurredAt` is a real number inside `[startMs, endMs)`; `collectedAt` is never substituted
 * for a missing occurrence time. Unknown-occurrence observations are always returned in
 * `unknown`, independent of the range, and are excluded from `knownCount` and every bucket.
 * The input array and its events are not mutated; sorting happens on new arrays.
 */
export function buildActivityView(events: ActivityEvent[], range: ActivityRangeWindow): ActivityView {
  const known: ActivityEvent[] = [];
  const unknown: ActivityEvent[] = [];
  for (const event of events) {
    if (!isKnownOccurrenceTime(event.occurredAt)) {
      unknown.push(event);
      continue;
    }
    if (event.occurredAt >= range.startMs && event.occurredAt < range.endMs) {
      known.push(event);
    }
  }
  known.sort(compareKnownActivityEvents);
  unknown.sort(compareUnknownActivityEvents);

  const grouped = new Map<string, ActivityEvent[]>();
  for (const event of known) {
    const key = localDateKey(event.occurredAt as number);
    const bucket = grouped.get(key);
    if (bucket) bucket.push(event);
    else grouped.set(key, [event]);
  }
  const buckets: ActivityDateBucket[] = [...grouped.keys()]
    .sort()
    .reverse()
    .map((dateKey) => ({ dateKey, events: grouped.get(dateKey) ?? [] }));

  return { buckets, unknown, knownCount: known.length };
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

/**
 * Visible heading for one confirmed local-date bucket: "今天 · YYYY-MM-DD" / "昨天 · YYYY-MM-DD"
 * when the date is today / yesterday in local time, otherwise "YYYY-MM-DD · 周X".
 */
export function formatActivityDateHeading(dateKey: string, nowMs: number): string {
  const todayKey = localDateKey(nowMs);
  if (dateKey === todayKey) return `今天 · ${dateKey}`;
  const today = startOfLocalDay(nowMs);
  const yesterdayKey = localDateKey(addLocalDays(today, -1).getTime());
  if (dateKey === yesterdayKey) return `昨天 · ${dateKey}`;
  const date = parseLocalDate(dateKey);
  if (date === null) return dateKey;
  return `${dateKey} · ${WEEKDAYS[date.getDay()]}`;
}

/** Clear statement of the active range and its local-calendar semantics, shown in the UI. */
export function describeActivityRange(range: ActivityRangeWindow): string {
  switch (range.kind) {
    case 'today':
      return `今天 · ${range.fromKey}（本地日历日，00:00 至次日 00:00）`;
    case 'yesterday':
      return `昨天 · ${range.fromKey}（本地日历日，00:00 至次日 00:00）`;
    case 'thisWeek':
      return `本周 · ${range.fromKey}（周一）至 ${range.toKey}（周日），按本地日历；周一为一周起点，至下周一 00:00 结束`;
    case 'custom':
      return `自定义 · ${range.fromKey} 至 ${range.toKey}（含起止日期，按本地日历）`;
  }
}
