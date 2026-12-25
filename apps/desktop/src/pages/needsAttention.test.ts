import { describe, expect, it } from 'vitest';

import type {
  Project,
  Source,
  SourceHealthStatus,
  SourceSyncRecord,
  Task,
  TaskStatus,
} from '../api';
import { localDateKey } from './activityModel';
import { buildNeedsAttention } from './needsAttention';

const TODAY = '2026-12-20';
const YESTERDAY = '2026-12-19';

function makeSync(overrides: Partial<SourceSyncRecord> = {}): SourceSyncRecord {
  return {
    id: 'sync-1',
    sourceId: 'git',
    startedAt: 1_000,
    finishedAt: 2_000,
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
    health: { status: 'AVAILABLE', reason: null, checkedAt: 1_500 },
    refreshIntervalMs: 300_000,
    ttlMs: 900_000,
    freshness: 'FRESH',
    lastSuccessAt: 1_400,
    latestSync: null,
    history: [],
    scopes: [],
    ...overrides,
  };
}

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 't1',
    title: 'Ship it',
    description: null,
    status: 'TODO',
    priority: null,
    dueDate: YESTERDAY,
    projectId: null,
    createdAt: 100,
    updatedAt: 100,
    completedAt: null,
    deletedAt: null,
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
    createdAt: 1,
    updatedAt: 1,
    paths: [],
    repos: [],
    repoCandidates: [],
    ...overrides,
  };
}

const build = (sources: Source[], tasks: Task[] = [], projects: Project[] = [], today = TODAY) =>
  buildNeedsAttention(sources, tasks, projects, today);

describe('buildNeedsAttention — source health', () => {
  it.each(['PERMISSION_DENIED', 'UNSUPPORTED', 'ERROR', 'UNAVAILABLE'] as SourceHealthStatus[])(
    'enabled %s yields exactly one health item with reason, code and checkedAt',
    (status) => {
      const source = makeSource({
        id: `src-${status}`,
        sourceType: 'AGENT',
        displayName: `Agent ${status}`,
        health: {
          status,
          reason: { code: `code-${status}`, message: `原因 ${status}` },
          checkedAt: 1_234_567,
        },
        freshness: 'STALE',
        latestSync: makeSync({ result: 'PARTIAL' }),
      });
      const view = build([source]);
      expect(view.sourceItems).toHaveLength(1);
      expect(view.taskItems).toEqual([]);
      expect(view.totalCount).toBe(1);
      expect(view.sourceItems[0]).toEqual({
        id: `source:src-${status}`,
        entity: 'source',
        sourceId: `src-${status}`,
        sourceType: 'AGENT',
        sourceName: `Agent ${status}`,
        condition: 'health',
        healthStatus: status,
        freshness: 'STALE',
        reason: `原因 ${status}`,
        reasonCode: `code-${status}`,
        at: 1_234_567,
      });
    },
  );

  it.each([
    ['PERMISSION_DENIED', '权限被拒绝'],
    ['UNSUPPORTED', '来源不受支持'],
    ['ERROR', '来源健康检查失败'],
    ['UNAVAILABLE', '来源不可用'],
  ] as const)('%s without a reason uses the fixed fallback and keeps at null', (status, fallback) => {
    const source = makeSource({
      health: { status, reason: null, checkedAt: null },
    });
    const [item] = build([source]).sourceItems;
    expect(item.condition).toBe('health');
    expect(item.reason).toBe(fallback);
    expect(item.reasonCode).toBeNull();
    expect(item.at).toBeNull();
  });

  it('does not trigger for UNKNOWN or AVAILABLE with fresh data', () => {
    const sources = [
      makeSource({ id: 'unknown', health: { status: 'UNKNOWN', reason: null, checkedAt: null }, freshness: 'UNVERIFIED' }),
      makeSource({ id: 'available', health: { status: 'AVAILABLE', reason: null, checkedAt: 5 }, freshness: 'FRESH' }),
    ];
    expect(build(sources).sourceItems).toEqual([]);
  });

  it('skips disabled sources even when every condition is abnormal', () => {
    const source = makeSource({
      enabled: false,
      health: { status: 'ERROR', reason: { code: 'x', message: 'boom' }, checkedAt: 5 },
      latestSync: makeSync({ result: 'PARTIAL' }),
      freshness: 'STALE',
    });
    expect(build([source])).toEqual({ sourceItems: [], taskItems: [], totalCount: 0 });
  });

  it('applies the same rules to a generic future source type without provider branches', () => {
    const source = makeSource({
      id: 'future',
      sourceType: 'FUTURE_SOURCE' as Source['sourceType'],
      providerKey: 'whatever',
      displayName: 'Future',
      health: { status: 'ERROR', reason: null, checkedAt: 9 },
    });
    const view = build([source]);
    expect(view.sourceItems.map((item) => [item.sourceId, item.sourceType, item.condition])).toEqual([
      ['future', 'FUTURE_SOURCE', 'health'],
    ]);
  });
});

describe('buildNeedsAttention — partial sync', () => {
  it('reports PARTIAL with gap count, first gap message, code and finishedAt', () => {
    const source = makeSource({
      health: { status: 'AVAILABLE', reason: null, checkedAt: 1_500 },
      freshness: 'FRESH',
      latestSync: makeSync({
        finishedAt: 9_999,
        coverage: [
          { scopeKey: 'a', scopeLabel: 'Alpha', refreshed: true, confirmedAt: 9_000, reason: null },
          {
            scopeKey: 'b',
            scopeLabel: 'Beta',
            refreshed: false,
            confirmedAt: null,
            reason: { code: 'worktree-unavailable', message: '目录不可访问' },
          },
          {
            scopeKey: 'c',
            scopeLabel: 'Gamma',
            refreshed: false,
            confirmedAt: null,
            reason: { code: 'second-code', message: '另一个原因' },
          },
        ],
      }),
    });
    const [item] = build([source]).sourceItems;
    expect(item.id).toBe('source:git');
    expect(item.condition).toBe('partial-sync');
    expect(item.healthStatus).toBe('AVAILABLE');
    expect(item.freshness).toBe('FRESH');
    expect(item.reason).toBe('最近一次同步部分完成，2 个范围未覆盖：目录不可访问');
    expect(item.reasonCode).toBe('worktree-unavailable');
    expect(item.at).toBe(9_999);
  });

  it('falls back to scopeLabel for the reason and to the first non-empty code', () => {
    const source = makeSource({
      latestSync: makeSync({
        finishedAt: 42,
        error: { code: 'sync-partial', message: '部分范围失败' },
        coverage: [
          { scopeKey: 'a', scopeLabel: 'Alpha', refreshed: false, confirmedAt: null, reason: null },
          {
            scopeKey: 'b',
            scopeLabel: 'Beta',
            refreshed: false,
            confirmedAt: null,
            reason: { code: 'later-code', message: '后面才有的原因' },
          },
        ],
      }),
    });
    const [item] = build([source]).sourceItems;
    expect(item.reason).toContain('2 个范围未覆盖');
    expect(item.reason).toContain('Alpha');
    expect(item.reason).toContain('部分范围失败');
    expect(item.reasonCode).toBe('later-code');
    expect(item.at).toBe(42);
  });

  it('explains a PARTIAL sync with no coverage gaps without inventing a gap', () => {
    const source = makeSource({
      latestSync: makeSync({ finishedAt: 7, coverage: [] }),
    });
    const [item] = build([source]).sourceItems;
    expect(item.condition).toBe('partial-sync');
    expect(item.reason).toBe('最近一次同步部分完成，但未记录未覆盖范围。');
    expect(item.reasonCode).toBeNull();
    expect(item.at).toBe(7);
  });

  it('ignores SUCCEEDED, CANCELLED and a single FAILED while health is available and fresh', () => {
    const sources = (['SUCCEEDED', 'CANCELLED', 'FAILED'] as const).map((result, index) =>
      makeSource({
        id: `s-${index}`,
        latestSync: makeSync({ result }),
        freshness: 'FRESH',
        health: { status: 'AVAILABLE', reason: null, checkedAt: 10 },
      }),
    );
    expect(build(sources).sourceItems).toEqual([]);
  });
});

describe('buildNeedsAttention — stale freshness', () => {
  it('reports STALE with the fixed reason and lastSuccessAt', () => {
    const source = makeSource({ freshness: 'STALE', lastSuccessAt: 777 });
    const [item] = build([source]).sourceItems;
    expect(item.condition).toBe('stale');
    expect(item.reason).toBe('数据已过期（STALE）：最近成功确认已超过内部 TTL。');
    expect(item.reasonCode).toBeNull();
    expect(item.at).toBe(777);
    expect(item.freshness).toBe('STALE');
  });

  it('keeps at null when lastSuccessAt is unknown and still triggers on STALE + UNKNOWN health', () => {
    const source = makeSource({
      freshness: 'STALE',
      lastSuccessAt: null,
      health: { status: 'UNKNOWN', reason: null, checkedAt: null },
      latestSync: makeSync({ result: 'SUCCEEDED' }),
    });
    const [item] = build([source]).sourceItems;
    expect(item.condition).toBe('stale');
    expect(item.at).toBeNull();
    expect(item.reasonCode).toBeNull();
  });

  it('does not trigger for FRESH or UNVERIFIED with UNKNOWN health', () => {
    const sources = (['FRESH', 'UNVERIFIED'] as const).map((freshness) =>
      makeSource({
        freshness,
        health: { status: 'UNKNOWN', reason: null, checkedAt: null },
      }),
    );
    expect(build(sources).sourceItems).toEqual([]);
  });
});

describe('buildNeedsAttention — source priority and dedupe', () => {
  it('keeps a single health item when health, PARTIAL and STALE all apply', () => {
    const source = makeSource({
      health: { status: 'UNAVAILABLE', reason: { code: 'gone', message: '路径不存在' }, checkedAt: 50 },
      latestSync: makeSync({ result: 'PARTIAL' }),
      freshness: 'STALE',
    });
    const view = build([source]);
    expect(view.sourceItems).toHaveLength(1);
    expect(view.sourceItems[0].condition).toBe('health');
    expect(view.sourceItems[0].reason).toBe('路径不存在');
    expect(view.sourceItems[0].reasonCode).toBe('gone');
    expect(view.sourceItems[0].at).toBe(50);
  });

  it('prefers partial-sync over stale when health is available', () => {
    const source = makeSource({
      health: { status: 'AVAILABLE', reason: null, checkedAt: 50 },
      latestSync: makeSync({ result: 'PARTIAL', finishedAt: 60 }),
      freshness: 'STALE',
    });
    const [item] = build([source]).sourceItems;
    expect(item.condition).toBe('partial-sync');
    expect(item.at).toBe(60);
  });

  it('dedupes repeated source ids (first occurrence wins)', () => {
    const first = makeSource({
      id: 'same',
      displayName: 'First',
      health: { status: 'ERROR', reason: { code: 'first', message: '第一次' }, checkedAt: 1 },
    });
    const second = makeSource({
      id: 'same',
      displayName: 'Second',
      freshness: 'STALE',
    });
    const view = build([first, second]);
    expect(view.sourceItems).toHaveLength(1);
    expect(view.sourceItems[0].sourceName).toBe('First');
    expect(view.sourceItems[0].condition).toBe('health');
  });
});

describe('buildNeedsAttention — overdue tasks', () => {
  it.each(['BACKLOG', 'TODO', 'IN_PROGRESS', 'REVIEW'] as TaskStatus[])(
    'includes an overdue %s task with traceable fields and a local-calendar reason',
    (status) => {
      const task = makeTask({ id: `t-${status}`, status, priority: 'HIGH', dueDate: YESTERDAY });
      const view = build([], [task], [], TODAY);
      expect(view.sourceItems).toEqual([]);
      expect(view.taskItems).toHaveLength(1);
      expect(view.totalCount).toBe(1);
      expect(view.taskItems[0]).toEqual({
        id: `task:t-${status}`,
        entity: 'task',
        taskId: `t-${status}`,
        title: 'Ship it',
        status,
        priority: 'HIGH',
        dueDate: YESTERDAY,
        todayKey: TODAY,
        projectId: null,
        projectName: null,
        reason: `已逾期：本机今天 ${TODAY}，截止日期 ${YESTERDAY}（早于今天）。`,
      });
    },
  );

  it('excludes tasks due today, in the future, or with no due date', () => {
    const tasks = [
      makeTask({ id: 'today', dueDate: TODAY }),
      makeTask({ id: 'future', dueDate: '2026-12-21' }),
      makeTask({ id: 'none', dueDate: null }),
    ];
    expect(build([], tasks).taskItems).toEqual([]);
  });

  it('excludes DONE, CANCELLED and soft-deleted tasks even when overdue', () => {
    const tasks = [
      makeTask({ id: 'done', status: 'DONE', completedAt: 5 }),
      makeTask({ id: 'cancelled', status: 'CANCELLED' }),
      makeTask({ id: 'deleted', deletedAt: 99 }),
    ];
    expect(build([], tasks).taskItems).toEqual([]);
  });

  it('resolves the Project name through alias chains, and fails honestly to null', () => {
    const projects = [
      makeProject({ id: 'root', name: 'Root name' }),
      makeProject({ id: 'alias', name: 'Alias name', mergedIntoProjectId: 'root', status: 'archived' }),
      makeProject({ id: 'archived-root', name: 'Archived project', status: 'archived' }),
    ];
    const tasks = [
      makeTask({ id: 'alias-task', projectId: 'alias' }),
      makeTask({ id: 'archived-task', projectId: 'archived-root' }),
      makeTask({ id: 'missing-task', projectId: 'missing' }),
      makeTask({ id: 'none-task', projectId: null }),
    ];
    const byId = new Map(build([], tasks, projects).taskItems.map((item) => [item.taskId, item]));
    expect(byId.get('alias-task')?.projectId).toBe('alias');
    expect(byId.get('alias-task')?.projectName).toBe('Root name');
    // Archived Projects do not hide their overdue Tasks.
    expect(byId.get('archived-task')?.projectName).toBe('Archived project');
    expect(byId.get('missing-task')?.projectName).toBeNull();
    expect(byId.get('missing-task')?.projectId).toBe('missing');
    expect(byId.get('none-task')?.projectName).toBeNull();
    expect(byId.get('none-task')?.projectId).toBeNull();
  });
});

describe('buildNeedsAttention — calendar date boundaries', () => {
  it('changes the result with todayKey for the same dueDate string', () => {
    const task = makeTask({ dueDate: '2026-12-19' });
    expect(build([], [task], [], '2026-12-18').taskItems).toHaveLength(0);
    expect(build([], [task], [], '2026-12-19').taskItems).toHaveLength(0);
    expect(build([], [task], [], '2026-12-20').taskItems).toHaveLength(1);
    expect(build([], [task], [], '2027-01-01').taskItems).toHaveLength(1);
  });

  it('does not accept an invalid todayKey or a timestamp-shaped dueDate', () => {
    const validDue = makeTask({ id: 'valid', dueDate: '2026-12-19' });
    for (const badToday of ['', '2026-12-1', '2026-02-30x', '2026/12/20', 'not-a-date']) {
      expect(build([], [validDue], [], badToday).taskItems).toEqual([]);
    }
    for (const badDue of ['2026-12-19T00:00:00Z', '2026-12-19 ', '2026-12-1', 'yesterday']) {
      expect(build([], [makeTask({ dueDate: badDue })], [], TODAY).taskItems).toEqual([]);
    }
  });

  it('uses localDateKey local calendar days, never a UTC timestamp conversion', () => {
    const lateYesterdayLocal = new Date(2026, 11, 19, 23, 55, 0, 0).getTime();
    const earlyTodayLocal = new Date(2026, 11, 20, 0, 5, 0, 0).getTime();
    expect(localDateKey(lateYesterdayLocal)).toBe('2026-12-19');
    expect(localDateKey(earlyTodayLocal)).toBe('2026-12-20');
    const task = makeTask({ dueDate: '2026-12-19' });
    expect(build([], [task], [], localDateKey(lateYesterdayLocal)).taskItems).toEqual([]);
    expect(build([], [task], [], localDateKey(earlyTodayLocal)).taskItems).toHaveLength(1);
    // The dueDate stays the exact local calendar string, never an ISO instant.
    expect(build([], [task], [], localDateKey(earlyTodayLocal)).taskItems[0].dueDate).toBe('2026-12-19');
  });
});

describe('buildNeedsAttention — sorting, dedupe, totals and purity', () => {
  it('sorts sources by condition priority then sourceId', () => {
    const sources = [
      makeSource({ id: 'z-stale', freshness: 'STALE' }),
      makeSource({ id: 'b-stale', freshness: 'STALE' }),
      makeSource({ id: 'b-partial', latestSync: makeSync({ result: 'PARTIAL' }) }),
      makeSource({ id: 'a-partial', latestSync: makeSync({ result: 'PARTIAL' }) }),
      makeSource({ id: 'b-health', health: { status: 'ERROR', reason: null, checkedAt: 1 } }),
      makeSource({ id: 'a-health', health: { status: 'UNAVAILABLE', reason: null, checkedAt: 1 } }),
    ];
    expect(build(sources).sourceItems.map((item) => item.sourceId)).toEqual([
      'a-health',
      'b-health',
      'a-partial',
      'b-partial',
      'b-stale',
      'z-stale',
    ]);
  });

  it('sorts tasks by dueDate, priority, createdAt then id', () => {
    const tasks = [
      makeTask({ id: 'late', dueDate: '2026-12-18', priority: 'URGENT', createdAt: 1 }),
      makeTask({ id: 'due-a-none', dueDate: '2026-12-19', priority: null, createdAt: 1 }),
      makeTask({ id: 'due-a-low', dueDate: '2026-12-19', priority: 'LOW', createdAt: 1 }),
      makeTask({ id: 'due-a-medium', dueDate: '2026-12-19', priority: 'MEDIUM', createdAt: 1 }),
      makeTask({ id: 'due-a-high', dueDate: '2026-12-19', priority: 'HIGH', createdAt: 1 }),
      makeTask({ id: 'due-a-urgent-late', dueDate: '2026-12-19', priority: 'URGENT', createdAt: 20 }),
      makeTask({ id: 'due-a-urgent-early-b', dueDate: '2026-12-19', priority: 'URGENT', createdAt: 10 }),
      makeTask({ id: 'due-a-urgent-early-a', dueDate: '2026-12-19', priority: 'URGENT', createdAt: 10 }),
    ];
    expect(build([], tasks).taskItems.map((item) => item.taskId)).toEqual([
      'late',
      'due-a-urgent-early-a',
      'due-a-urgent-early-b',
      'due-a-urgent-late',
      'due-a-high',
      'due-a-medium',
      'due-a-low',
      'due-a-none',
    ]);
  });

  it('dedupes task ids, sums totalCount and leaves inputs untouched', () => {
    const source = makeSource({
      id: 's1',
      health: { status: 'ERROR', reason: { code: 'e', message: 'bad' }, checkedAt: 3 },
      history: [makeSync({ coverage: [], id: 'h1' })],
    });
    const firstTask = makeTask({ id: 'dup', title: 'First title', dueDate: '2026-12-18' });
    const secondTask = makeTask({ id: 'dup', title: 'Second title', dueDate: '2026-12-19' });
    const otherTask = makeTask({ id: 'other', title: 'Other', dueDate: '2026-12-17' });
    const sources = Object.freeze([source, source]) as unknown as Source[];
    const tasks = Object.freeze([firstTask, secondTask, otherTask]) as unknown as Task[];
    const projects = Object.freeze([makeProject({ id: 'p1', name: 'Alpha' })]) as unknown as Project[];
    const before = JSON.stringify({ sources, tasks, projects });

    const view = buildNeedsAttention(sources, tasks, projects, TODAY);

    expect(view.sourceItems).toHaveLength(1);
    expect(view.taskItems.map((item) => item.taskId)).toEqual(['other', 'dup']);
    expect(view.taskItems.find((item) => item.taskId === 'dup')?.title).toBe('First title');
    expect(view.totalCount).toBe(3);
    expect(JSON.stringify({ sources, tasks, projects })).toBe(before);
    expect(sources).toHaveLength(2);
    expect(tasks).toHaveLength(3);
    expect(view.sourceItems[0]).not.toBe(source);
    expect(view.taskItems[0]).not.toBe(otherTask);
  });
});
