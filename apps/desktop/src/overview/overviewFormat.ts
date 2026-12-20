import { addLocalDays, localDateKey, parseLocalDate } from '../pages/activityModel';

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** Local-time greeting; the caller supplies the hour from the existing Date clock. */
export function greetingForHour(hour: number): string {
  if (hour >= 5 && hour < 11) return '早上好。';
  if (hour >= 11 && hour < 13) return '中午好。';
  if (hour >= 13 && hour < 18) return '下午好。';
  return '晚上好。';
}

/** Compact local calendar line for the Overview header. */
export function overviewDateLabel(milliseconds: number): string {
  const date = new Date(milliseconds);
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${WEEKDAYS[date.getDay()]}`;
}

export interface ActivityDateLabel {
  lead: string | null;
  date: string;
  full: string;
}

/** Local-date heading parts for the Activity ledger (today / yesterday / calendar date). */
export function activityDateLabel(dateKey: string, nowMs: number): ActivityDateLabel {
  const date = parseLocalDate(dateKey);
  if (date === null) return { lead: null, date: dateKey, full: dateKey };
  const shortDate = `${date.getMonth() + 1}月${date.getDate()}日`;
  const yearPrefix =
    date.getFullYear() === new Date(nowMs).getFullYear() ? '' : `${date.getFullYear()}年`;
  const full = `${yearPrefix}${shortDate} ${WEEKDAYS[date.getDay()]}`;
  const todayKey = localDateKey(nowMs);
  const yesterdayKey = localDateKey(addLocalDays(new Date(nowMs), -1).getTime());
  if (dateKey === todayKey) return { lead: '今天', date: shortDate, full: `今天 · ${full}` };
  if (dateKey === yesterdayKey) return { lead: '昨天', date: shortDate, full: `昨天 · ${full}` };
  return { lead: null, date: full, full };
}

/** Local wall-clock time (`HH:mm`) for event and refresh timestamps. */
export function clockTime(milliseconds: number): string {
  const date = new Date(milliseconds);
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/**
 * Human-friendly local timestamp used in the Overview rows. It deliberately keeps local
 * calendar boundaries: `collectedAt` is never used to replace a missing occurrence time.
 */
export function compactTimestamp(milliseconds: number, nowMs: number): string {
  const date = new Date(milliseconds);
  if (Number.isNaN(date.getTime())) return '时间未知';
  const dateKey = localDateKey(milliseconds);
  const todayKey = localDateKey(nowMs);
  if (dateKey === todayKey) return `今天 ${clockTime(milliseconds)}`;
  const yesterdayKey = localDateKey(addLocalDays(new Date(nowMs), -1).getTime());
  if (dateKey === yesterdayKey) return `昨天 ${clockTime(milliseconds)}`;
  const now = new Date(nowMs);
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1}月${date.getDate()}日 ${clockTime(milliseconds)}`;
  }
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${clockTime(milliseconds)}`;
}

export interface DueDateSummary {
  text: string;
  overdue: boolean;
  hasDate: boolean;
  shortDate: string | null;
}

/** Display-only label for a local calendar due date; `dueDate` itself remains untouched. */
export function dueDateSummary(dueDate: string | null, todayKey: string): DueDateSummary {
  if (dueDate === null || dueDate.trim() === '') {
    return { text: '未设截止', overdue: false, hasDate: false, shortDate: null };
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dueDate);
  const shortDate = match
    ? `${Number(match[2])}月${Number(match[3])}日`
    : null;
  if (dueDate === todayKey) {
    return { text: '今天截止', overdue: false, hasDate: true, shortDate };
  }
  if (dueDate < todayKey) {
    return { text: `已逾期 · ${shortDate ?? dueDate}`, overdue: true, hasDate: true, shortDate };
  }
  return { text: `${shortDate ?? dueDate}截止`, overdue: false, hasDate: true, shortDate };
}
