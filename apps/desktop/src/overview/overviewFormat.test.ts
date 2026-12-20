import { describe, expect, it } from 'vitest';

import {
  activityDateLabel,
  clockTime,
  compactTimestamp,
  dueDateSummary,
  greetingForHour,
  overviewDateLabel,
} from './overviewFormat';

const NOW_MS = new Date(2026, 11, 19, 12, 0, 0, 0).getTime();
const TODAY_KEY = '2026-12-19';

describe('overviewFormat — local display-only formatting', () => {
  it('uses a calm local greeting at the correct hour boundaries', () => {
    expect(greetingForHour(0)).toBe('晚上好。');
    expect(greetingForHour(4)).toBe('晚上好。');
    expect(greetingForHour(5)).toBe('早上好。');
    expect(greetingForHour(10)).toBe('早上好。');
    expect(greetingForHour(11)).toBe('中午好。');
    expect(greetingForHour(12)).toBe('中午好。');
    expect(greetingForHour(13)).toBe('下午好。');
    expect(greetingForHour(17)).toBe('下午好。');
    expect(greetingForHour(18)).toBe('晚上好。');
    expect(greetingForHour(23)).toBe('晚上好。');
  });

  it('formats the header date, clock and local compact timestamps around local midnight', () => {
    expect(overviewDateLabel(NOW_MS)).toBe('2026年12月19日 周六');
    expect(clockTime(new Date(2026, 11, 19, 9, 5, 0).getTime())).toBe('09:05');
    expect(compactTimestamp(NOW_MS - 3 * 3_600_000, NOW_MS)).toBe('今天 09:00');
    expect(compactTimestamp(new Date(2026, 11, 18, 23, 30, 0).getTime(), NOW_MS)).toBe(
      '昨天 23:30',
    );
    expect(compactTimestamp(new Date(2026, 11, 17, 16, 10, 0).getTime(), NOW_MS)).toBe(
      '12月17日 16:10',
    );
    expect(compactTimestamp(new Date(2025, 11, 31, 23, 59, 0).getTime(), NOW_MS)).toBe(
      '2025年12月31日 23:59',
    );
    expect(compactTimestamp(Number.NaN, NOW_MS)).toBe('时间未知');
  });

  it('labels today/yesterday/other Activity date groups in the local calendar', () => {
    expect(activityDateLabel('2026-12-19', NOW_MS)).toEqual({
      lead: '今天',
      date: '12月19日',
      full: '今天 · 12月19日 周六',
    });
    expect(activityDateLabel('2026-12-18', NOW_MS)).toEqual({
      lead: '昨天',
      date: '12月18日',
      full: '昨天 · 12月18日 周五',
    });
    expect(activityDateLabel('2026-11-20', NOW_MS)).toEqual({
      lead: null,
      date: '11月20日 周五',
      full: '11月20日 周五',
    });
    expect(activityDateLabel('not-a-date', NOW_MS)).toEqual({
      lead: null,
      date: 'not-a-date',
      full: 'not-a-date',
    });
  });

  it('keeps due dates as local calendar dates and labels them without timezone conversion', () => {
    expect(dueDateSummary(null, TODAY_KEY)).toEqual({
      text: '未设截止',
      overdue: false,
      hasDate: false,
      shortDate: null,
    });
    expect(dueDateSummary(TODAY_KEY, TODAY_KEY)).toEqual({
      text: '今天截止',
      overdue: false,
      hasDate: true,
      shortDate: '12月19日',
    });
    expect(dueDateSummary('2026-12-18', TODAY_KEY)).toEqual({
      text: '已逾期 · 12月18日',
      overdue: true,
      hasDate: true,
      shortDate: '12月18日',
    });
    expect(dueDateSummary('2026-12-21', TODAY_KEY)).toEqual({
      text: '12月21日截止',
      overdue: false,
      hasDate: true,
      shortDate: '12月21日',
    });
    expect(dueDateSummary('weird', TODAY_KEY)).toEqual({
      text: 'weird截止',
      overdue: false,
      hasDate: true,
      shortDate: null,
    });
  });
});
