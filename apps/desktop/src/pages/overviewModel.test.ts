import { describe, expect, it } from 'vitest';

import type {
  ActivityEvent,
  GitHubConnection,
  GitSnapshot,
  Project,
  ProjectPath,
  Task,
} from '../api';
import { localDateKey } from './activityModel';
import {
  RECENT_ACTIVITY_LIMIT,
  RECENT_PROJECT_LIMIT,
  TODAY_TASK_LIMIT,
  UNKNOWN_ACTIVITY_LIMIT,
  buildRecentActivity,
  buildRecentProjects,
  buildTodayTasks,
  summarizeGitHubConnection,
} from './overviewModel';

const NOW_MS = new Date(2026, 11, 19, 12, 0, 0, 0).getTime();
const TODAY_KEY = localDateKey(NOW_MS);
const HOUR = 3_600_000;

function snapshot(committedAt: number | null, observedAt = NOW_MS - HOUR): GitSnapshot {
  return {
    head: { kind: 'branch', name: 'main', unborn: false, oid: 'a'.repeat(40) },
    workingTree: { clean: true, staged: 0, modified: 0, untracked: 0, conflicted: 0 },
    recentCommit:
      committedAt === null
        ? null
        : { hash: 'a'.repeat(40), subject: 'commit subject', committedAt },
    remotes: [],
    observedAt,
  };
}

function makePath(overrides: Partial<ProjectPath> = {}): ProjectPath {
  return {
    id: 'path-' + Math.random().toString(36).slice(2, 8),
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
    id: 'p-' + Math.random().toString(36).slice(2, 8),
    name: 'Project',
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

function makeEvent(overrides: Partial<ActivityEvent> = {}): ActivityEvent {
  return {
    id: 'e-' + Math.random().toString(36).slice(2, 8),
    projectId: null,
    sourceType: 'TASK',
    sourceId: 'task-1',
    eventType: 'TASK_CREATED',
    title: 'Task title',
    description: null,
    payloadJson: '{"status":"BACKLOG"}',
    occurredAt: NOW_MS - HOUR,
    collectedAt: NOW_MS - HOUR,
    timeSource: 'user_operation',
    isBackfilled: false,
    dedupeKey: null,
    ...overrides,
  };
}

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 't-' + Math.random().toString(36).slice(2, 8),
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

describe('buildRecentProjects - eligibility, evidence and ranking', () => {
  it('only shows active + available confirmed Projects and counts excluded archived/unavailable/no-evidence', () => {
    const commitAt = NOW_MS - 3 * HOUR;
    const active = makeProject({
      id: 'active',
      name: 'Active',
      paths: [makePath({ snapshot: snapshot(commitAt, NOW_MS - HOUR), lastScannedAt: NOW_MS - HOUR })],
    });
    const archived = makeProject({
      id: 'archived',
      name: 'Archived',
      status: 'archived',
      paths: [makePath({ snapshot: snapshot(NOW_MS - HOUR) })],
    });
    const unavailable = makeProject({
      id: 'unavailable',
      name: 'Unavailable',
      paths: [
        makePath({
          availability: 'unavailable',
          snapshot: snapshot(NOW_MS - HOUR),
          lastScannedAt: NOW_MS - HOUR,
        }),
      ],
    });
    const noPath = makeProject({ id: 'no-path', name: 'No path', paths: [] });
    const noEvidence = makeProject({ id: 'no-evidence', name: 'No evidence', paths: [makePath()] });

    const view = buildRecentProjects([active, archived, unavailable, noPath, noEvidence], []);

    expect(view.totalCount).toBe(5);
    expect(view.items.map((item) => item.project.id)).toEqual(['active']);
    expect(view.archivedCount).toBe(1);
    expect(view.unavailableCount).toBe(2);
    expect(view.withoutEvidenceCount).toBe(1);
    expect(view.eligibleCount).toBe(1);
    expect(view.moreCount).toBe(0);
    // The archived project's activity/commit never leaks into the list.
    const withArchivedEvent = buildRecentProjects(
      [active, archived, noEvidence],
      [makeEvent({ projectId: 'archived', occurredAt: NOW_MS - 1000 })],
    );
    expect(withArchivedEvent.items.map((item) => item.project.id)).toEqual(['active']);
    expect(withArchivedEvent.archivedCount).toBe(1);
  });

  it('ranks by latest commit/activity content time, not by a fresher scan observation', () => {
    const newerCommit = makeProject({
      id: 'newer-commit',
      name: 'Z-newer',
      paths: [makePath({ snapshot: snapshot(NOW_MS - 20 * 60_000, NOW_MS - 20 * 60_000) })],
    });
    const olderCommitWithLaterScan = makeProject({
      id: 'older-commit-scan',
      name: 'A-older',
      paths: [
        makePath({
          snapshot: snapshot(NOW_MS - 5 * HOUR, NOW_MS - 60_000),
          lastScannedAt: NOW_MS - 60_000,
          lastVerifiedAt: NOW_MS - 60_000,
        }),
      ],
    });
    const activityOnly = makeProject({
      id: 'activity-only',
      name: 'M-activity',
      paths: [makePath({ snapshot: snapshot(null, NOW_MS - 120_000) })],
    });
    const observationOnly = makeProject({
      id: 'observation-only',
      name: 'Observation',
      paths: [
        makePath({
          kind: 'nonGit',
          snapshot: null,
          lastVerifiedAt: NOW_MS - 7 * HOUR,
        }),
      ],
    });

    const view = buildRecentProjects(
      [observationOnly, olderCommitWithLaterScan, activityOnly, newerCommit],
      [makeEvent({ projectId: 'activity-only', occurredAt: NOW_MS - 30 * 60_000 })],
    );

    expect(view.items.map((item) => item.project.id)).toEqual([
      'newer-commit',
      'activity-only',
      'older-commit-scan',
      'observation-only',
    ]);
    expect(view.items.map((item) => item.evidenceKind)).toEqual([
      'commit',
      'activity',
      'commit',
      'observation',
    ]);
    expect(view.items[2].evidenceAt).toBe(NOW_MS - 5 * HOUR);
  });

  it('uses only available paths for commit and observation evidence (never retained stale snapshots)', () => {
    const project = makeProject({
      id: 'mixed-paths',
      name: 'Mixed',
      paths: [
        makePath({
          id: 'available-no-snapshot',
          availability: 'available',
          snapshot: null,
          lastScannedAt: NOW_MS - 6 * HOUR,
        }),
        makePath({
          id: 'unavailable-with-old-commit',
          availability: 'unavailable',
          snapshot: snapshot(NOW_MS - 60_000, NOW_MS - 60_000),
          lastScannedAt: NOW_MS - 60_000,
        }),
      ],
    });

    const view = buildRecentProjects([project], []);
    expect(view.items).toHaveLength(1);
    expect(view.items[0].evidenceKind).toBe('observation');
    expect(view.items[0].evidenceAt).toBe(NOW_MS - 6 * HOUR);
    expect(view.items[0].commit).toBeNull();
    expect(view.items[0].availablePathCount).toBe(1);
  });

  it('chooses the latest commit across available paths and the latest known project event', () => {
    const project = makeProject({
      id: 'multi',
      name: 'Multi',
      paths: [
        makePath({ snapshot: snapshot(NOW_MS - 4 * HOUR, NOW_MS - 60_000) }),
        makePath({ snapshot: snapshot(NOW_MS - HOUR, NOW_MS - 60_000) }),
      ],
    });
    const view = buildRecentProjects([project], [makeEvent({ projectId: 'multi' })]);
    expect(view.items[0].evidenceKind).toBe('commit');
    expect(view.items[0].evidenceAt).toBe(NOW_MS - HOUR);
    expect(view.items[0].commit?.committedAt).toBe(NOW_MS - HOUR);

    const withNewerEvent = buildRecentProjects(
      [project],
      [
        makeEvent({ projectId: 'multi', occurredAt: NOW_MS - 10 * 60_000 }),
        makeEvent({ projectId: 'multi', occurredAt: NOW_MS - 2 * HOUR }),
        makeEvent({ projectId: 'other', occurredAt: NOW_MS - 1000 }),
      ],
    );
    expect(withNewerEvent.items[0].evidenceKind).toBe('activity');
    expect(withNewerEvent.items[0].evidenceAt).toBe(NOW_MS - 10 * 60_000);
    expect(withNewerEvent.items[0].activity?.occurredAt).toBe(NOW_MS - 10 * 60_000);
  });

  it('ignores unknown-occurrence events as project evidence and treats such a Project as without evidence', () => {
    const project = makeProject({ id: 'unknown-only', name: 'Unknown only', paths: [makePath()] });
    const view = buildRecentProjects(
      [project],
      [makeEvent({ projectId: 'unknown-only', occurredAt: null, collectedAt: NOW_MS - 1000 })],
    );
    expect(view.items).toHaveLength(0);
    expect(view.withoutEvidenceCount).toBe(1);
  });

  it('treats events originally attributed to archived aliases as the active keeper evidence, preserving attribution', () => {
    const keeper = makeProject({
      id: 'keeper',
      name: 'Keeper',
      paths: [makePath({ lastScannedAt: NOW_MS - 5 * HOUR })],
    });
    const alias = makeProject({
      id: 'alias',
      name: 'Old Alias',
      status: 'archived',
      mergedIntoProjectId: 'keeper',
    });
    const nestedAlias = makeProject({
      id: 'nested-alias',
      name: 'Nested Alias',
      status: 'archived',
      mergedIntoProjectId: 'alias',
    });
    const unrelated = makeProject({ id: 'other', name: 'Other', paths: [] });

    const view = buildRecentProjects(
      [keeper, alias, nestedAlias, unrelated],
      [
        makeEvent({ projectId: 'alias', occurredAt: NOW_MS - HOUR }),
        makeEvent({ projectId: 'nested-alias', occurredAt: NOW_MS - 30 * 60_000 }),
        makeEvent({ projectId: 'other', occurredAt: NOW_MS - 1000 }),
      ],
    );

    expect(view.items.map((item) => item.project.id)).toEqual(['keeper']);
    expect(view.items[0].evidenceKind).toBe('activity');
    expect(view.items[0].evidenceAt).toBe(NOW_MS - 30 * 60_000);
    // Aggregation resolves the alias tree; the event's original attribution is never rewritten.
    expect(view.items[0].activity?.projectId).toBe('nested-alias');
    expect(view.archivedCount).toBe(2);

    const unknownOnly = buildRecentProjects(
      [keeper, alias],
      [makeEvent({ projectId: 'alias', occurredAt: null, collectedAt: NOW_MS })],
    );
    expect(unknownOnly.items[0].evidenceKind).toBe('observation');
  });

  it('tie-breaks deterministically by kind, name then id, independent of input order', () => {
    const at = NOW_MS - HOUR;
    const commit = makeProject({
      id: 'commit',
      name: 'Z',
      paths: [makePath({ snapshot: snapshot(at, at) })],
    });
    const activity = makeProject({
      id: 'activity',
      name: 'A',
      paths: [makePath({ lastScannedAt: at })],
    });
    const observationB = makeProject({
      id: 'obs-b',
      name: 'B',
      paths: [makeNonGitPath(at)],
    });
    const observationA = makeProject({
      id: 'obs-a',
      name: 'A',
      paths: [makeNonGitPath(at)],
    });
    const nameTieB = makeProject({
      id: 'b',
      name: 'Same',
      paths: [makeNonGitPath(at)],
    });
    const nameTieA = makeProject({
      id: 'a',
      name: 'Same',
      paths: [makeNonGitPath(at)],
    });

    const forward = buildRecentProjects(
      [commit, activity, observationB, observationA, nameTieB, nameTieA],
      [makeEvent({ projectId: 'activity', occurredAt: at })],
    );
    const reversed = buildRecentProjects(
      [nameTieA, nameTieB, observationA, observationB, activity, commit],
      [makeEvent({ projectId: 'activity', occurredAt: at })],
    );

    expect(forward.items.map((item) => item.project.id)).toEqual([
      'commit',
      'activity',
      'obs-a',
      'obs-b',
      'a',
    ]);
    expect(reversed.items.map((item) => item.project.id)).toEqual(
      forward.items.map((item) => item.project.id),
    );
    expect(forward.eligibleCount).toBe(6);
    expect(forward.moreCount).toBe(1);
  });

  it('caps the list at RECENT_PROJECT_LIMIT and reports moreCount', () => {
    const projects = Array.from({ length: RECENT_PROJECT_LIMIT + 2 }, (_, index) =>
      makeProject({
        id: `p-${index}`,
        name: `P${index}`,
        paths: [
          makePath({
            snapshot: snapshot(NOW_MS - (index + 1) * HOUR, NOW_MS - (index + 1) * HOUR),
          }),
        ],
      }),
    );
    const view = buildRecentProjects(projects, []);
    expect(view.items).toHaveLength(RECENT_PROJECT_LIMIT);
    expect(view.items.map((item) => item.project.id)).toEqual(['p-0', 'p-1', 'p-2', 'p-3', 'p-4']);
    expect(view.moreCount).toBe(2);
    expect(view.eligibleCount).toBe(RECENT_PROJECT_LIMIT + 2);
  });
});

function makeNonGitPath(at: number): ProjectPath {
  return makePath({ kind: 'nonGit', snapshot: null, lastVerifiedAt: at });
}

describe('buildTodayTasks - today rule, soft delete, status distribution, ordering', () => {
  it('defines today as local due date today or created today, counting both conditions once', () => {
    const dueToday = makeTask({ id: 'due-today', dueDate: TODAY_KEY, createdAt: NOW_MS - 40 * HOUR });
    const createdToday = makeTask({ id: 'created-today', createdAt: NOW_MS - HOUR });
    const both = makeTask({ id: 'both', dueDate: TODAY_KEY, createdAt: NOW_MS - HOUR });
    const yesterday = makeTask({ id: 'yesterday', dueDate: localDateKey(NOW_MS - 24 * HOUR), createdAt: NOW_MS - 30 * HOUR });
    const tomorrow = makeTask({ id: 'tomorrow', dueDate: localDateKey(NOW_MS + 24 * HOUR), createdAt: NOW_MS - 30 * HOUR });

    const view = buildTodayTasks([dueToday, createdToday, both, yesterday, tomorrow], NOW_MS);
    const ids = view.todayItems.map((task) => task.id);
    expect(ids).toContain('due-today');
    expect(ids).toContain('created-today');
    expect(ids).toContain('both');
    expect(ids).not.toContain('yesterday');
    expect(ids).not.toContain('tomorrow');
    expect(view.todayTotal).toBe(3);
    expect(new Set(ids).size).toBe(ids.length);
    expect(view.liveTotal).toBe(5);
  });

  it('uses local calendar day boundaries, not UTC boundaries', () => {
    const todayStart = new Date(2026, 11, 19, 0, 0, 0, 0).getTime();
    const todayEnd = new Date(2026, 11, 19, 23, 59, 59, 999).getTime();
    const justBeforeToday = new Date(2026, 11, 18, 23, 59, 59, 999).getTime();
    const justAfterToday = new Date(2026, 11, 20, 0, 0, 0, 0).getTime();
    const now = new Date(2026, 11, 19, 12, 0, 0, 0).getTime();

    const view = buildTodayTasks(
      [
        makeTask({ id: 'start', createdAt: todayStart }),
        makeTask({ id: 'end', createdAt: todayEnd }),
        makeTask({ id: 'before', createdAt: justBeforeToday }),
        makeTask({ id: 'after', createdAt: justAfterToday }),
      ],
      now,
    );
    expect(view.todayItems.map((task) => task.id)).toEqual(['start', 'end']);
    expect(view.todayKey).toBe('2026-12-19');
  });

  it('excludes logically deleted Tasks from every total, row and distribution count', () => {
    const live = makeTask({ id: 'live', status: 'IN_PROGRESS', dueDate: TODAY_KEY });
    const deletedToday = makeTask({
      id: 'deleted-today',
      status: 'DONE',
      dueDate: TODAY_KEY,
      createdAt: NOW_MS - HOUR,
      deletedAt: NOW_MS - 1000,
    });
    const deletedOther = makeTask({
      id: 'deleted-other',
      status: 'TODO',
      deletedAt: NOW_MS - 1000,
    });

    const view = buildTodayTasks([live, deletedToday, deletedOther], NOW_MS);
    expect(view.liveTotal).toBe(1);
    expect(view.todayTotal).toBe(1);
    expect(view.todayItems.map((task) => task.id)).toEqual(['live']);
    expect(view.distribution.find((entry) => entry.status === 'DONE')?.count).toBe(0);
    expect(view.distribution.find((entry) => entry.status === 'TODO')?.count).toBe(0);
    expect(view.distribution.find((entry) => entry.status === 'IN_PROGRESS')?.count).toBe(1);
    expect(view.distribution.reduce((sum, entry) => sum + entry.count, 0)).toBe(view.liveTotal);
  });

  it('reports a real six-status distribution over all live Tasks with raw + Chinese labels', () => {
    const old = NOW_MS - 72 * HOUR;
    const tasks = [
      makeTask({ status: 'BACKLOG', createdAt: NOW_MS - HOUR }),
      makeTask({ status: 'BACKLOG', createdAt: old }),
      makeTask({ status: 'TODO', createdAt: NOW_MS - HOUR }),
      makeTask({ status: 'IN_PROGRESS', dueDate: TODAY_KEY, createdAt: old }),
      makeTask({ status: 'REVIEW', createdAt: old }),
      makeTask({ status: 'DONE', completedAt: NOW_MS - 1000, createdAt: old }),
      makeTask({ status: 'CANCELLED', createdAt: old }),
    ];
    const view = buildTodayTasks(tasks, NOW_MS);
    expect(view.distribution.map((entry) => entry.status)).toEqual([
      'BACKLOG',
      'TODO',
      'IN_PROGRESS',
      'REVIEW',
      'DONE',
      'CANCELLED',
    ]);
    expect(view.distribution.map((entry) => entry.count)).toEqual([2, 1, 1, 1, 1, 1]);
    expect(view.distribution.map((entry) => entry.label)).toEqual([
      '待整理',
      '待办',
      '进行中',
      '待评审',
      '已完成',
      '已取消',
    ]);
    expect(view.liveTotal).toBe(7);
    // The distribution covers every live Task, while today's list only includes matching ones.
    expect(view.todayTotal).toBe(3); // two created today + the due-today IN_PROGRESS one
  });

  it('orders today: open before finished, due today first, priority, createdAt, id', () => {
    const created = NOW_MS - HOUR;
    const tasks = [
      makeTask({ id: 'done-due', status: 'DONE', dueDate: TODAY_KEY, createdAt: created }),
      makeTask({ id: 'created-low', status: 'TODO', priority: 'LOW', createdAt: created }),
      makeTask({ id: 'created-unset', status: 'TODO', priority: null, createdAt: created }),
      makeTask({ id: 'due-urgent', status: 'TODO', priority: 'URGENT', dueDate: TODAY_KEY, createdAt: created }),
      makeTask({ id: 'due-high', status: 'TODO', priority: 'HIGH', dueDate: TODAY_KEY, createdAt: created }),
      makeTask({ id: 'created-high-early', status: 'TODO', priority: 'HIGH', createdAt: created - 1000 }),
      makeTask({ id: 'created-high-a', status: 'TODO', priority: 'HIGH', createdAt: created }),
      makeTask({ id: 'created-high-b', status: 'TODO', priority: 'HIGH', createdAt: created }),
    ];
    const view = buildTodayTasks(tasks, NOW_MS);
    expect(view.todayItems.map((task) => task.id)).toEqual([
      'due-urgent',
      'due-high',
      'created-high-early',
      'created-high-a',
      'created-high-b',
      'created-low',
    ]);
    expect(view.moreTodayCount).toBe(2);
    expect(view.todayTotal).toBe(8);
    expect(TODAY_TASK_LIMIT).toBe(6);
  });

  it('returns empty today state while still reporting the live distribution', () => {
    const view = buildTodayTasks([makeTask({ status: 'DONE', createdAt: NOW_MS - 72 * HOUR })], NOW_MS);
    expect(view.hasLiveTasks).toBe(true);
    expect(view.hasTodayTasks).toBe(false);
    expect(view.todayItems).toEqual([]);
    expect(view.distribution.find((entry) => entry.status === 'DONE')?.count).toBe(1);
    const empty = buildTodayTasks([], NOW_MS);
    expect(empty.hasLiveTasks).toBe(false);
    expect(empty.liveTotal).toBe(0);
    expect(empty.distribution.every((entry) => entry.count === 0)).toBe(true);
  });
});

describe('buildRecentActivity - known/unknown split, ordering, dedupe, cap, backfill', () => {
  it('keeps unknown-occurrence events separate, never converts collectedAt into occurredAt, and caps both lists', () => {
    const known = Array.from({ length: RECENT_ACTIVITY_LIMIT + 2 }, (_, index) =>
      makeEvent({ id: `known-${index}`, occurredAt: NOW_MS - (index + 1) * HOUR }),
    );
    const unknown = Array.from({ length: UNKNOWN_ACTIVITY_LIMIT + 1 }, (_, index) =>
      makeEvent({ id: `unknown-${index}`, occurredAt: null, collectedAt: NOW_MS - index * 1000 }),
    );
    const view = buildRecentActivity([...unknown, ...known]);
    expect(view.known).toHaveLength(RECENT_ACTIVITY_LIMIT);
    expect(view.unknown).toHaveLength(UNKNOWN_ACTIVITY_LIMIT);
    expect(view.knownTotal).toBe(RECENT_ACTIVITY_LIMIT + 2);
    expect(view.unknownTotal).toBe(UNKNOWN_ACTIVITY_LIMIT + 1);
    expect(view.hiddenKnownCount).toBe(2);
    expect(view.hiddenUnknownCount).toBe(1);
    expect(view.known.map((event) => event.id)).toEqual([
      'known-0',
      'known-1',
      'known-2',
      'known-3',
      'known-4',
    ]);
    expect(view.unknown.map((event) => event.id)).toEqual(['unknown-0', 'unknown-1', 'unknown-2']);
    expect(view.known.every((event) => event.id.startsWith('known'))).toBe(true);
    expect(view.unknown.every((event) => event.occurredAt === null)).toBe(true);
  });

  it('orders known events by occurredAt DESC, collectedAt DESC, id ASC and unknown by collectedAt DESC, id ASC', () => {
    const events = [
      makeEvent({ id: 'b', occurredAt: NOW_MS - HOUR, collectedAt: NOW_MS - 100 }),
      makeEvent({ id: 'a', occurredAt: NOW_MS - HOUR, collectedAt: NOW_MS - 100 }),
      makeEvent({ id: 'later-collected', occurredAt: NOW_MS - HOUR, collectedAt: NOW_MS - 50 }),
      makeEvent({ id: 'older', occurredAt: NOW_MS - 2 * HOUR, collectedAt: NOW_MS - 10 }),
      makeEvent({ id: 'newest', occurredAt: NOW_MS - 1000, collectedAt: NOW_MS - 5000 }),
      makeEvent({ id: 'u-b', occurredAt: null, collectedAt: NOW_MS - 100 }),
      makeEvent({ id: 'u-a', occurredAt: null, collectedAt: NOW_MS - 100 }),
      makeEvent({ id: 'u-new', occurredAt: null, collectedAt: NOW_MS - 50 }),
    ];
    const view = buildRecentActivity(events);
    expect(view.known.map((event) => event.id)).toEqual([
      'newest',
      'later-collected',
      'a',
      'b',
      'older',
    ]);
    expect(view.unknown.map((event) => event.id)).toEqual(['u-new', 'u-a', 'u-b']);
  });

  it('deduplicates duplicate ids before counting and slicing (first occurrence wins)', () => {
    const first = makeEvent({ id: 'dup', occurredAt: NOW_MS - HOUR, title: 'first' });
    const second = makeEvent({ id: 'dup', occurredAt: NOW_MS - 2 * HOUR, title: 'second' });
    const other = makeEvent({ id: 'other', occurredAt: NOW_MS - 3 * HOUR });
    const view = buildRecentActivity([first, second, other, first]);
    expect(view.knownTotal).toBe(2);
    expect(view.known.map((event) => event.id)).toEqual(['dup', 'other']);
    expect(view.known[0].title).toBe('first');

    const atCap = buildRecentActivity(
      [
        ...Array.from({ length: RECENT_ACTIVITY_LIMIT }, (_, index) =>
          makeEvent({ id: `k-${index}`, occurredAt: NOW_MS - (index + 1) * HOUR }),
        ),
        makeEvent({ id: 'k-0', occurredAt: NOW_MS - 1000, title: 'duplicate newer copy must not add' }),
      ],
    );
    expect(atCap.knownTotal).toBe(RECENT_ACTIVITY_LIMIT);
    expect(atCap.known).toHaveLength(RECENT_ACTIVITY_LIMIT);
    expect(atCap.hiddenKnownCount).toBe(0);
    expect(atCap.known[0].id).toBe('k-0');
    expect(atCap.known[0].occurredAt).toBe(NOW_MS - HOUR);
  });

  it('preserves the backfill flag and ranks an old backfilled commit by its real occurredAt, not just-now', () => {
    const backfilled = makeEvent({
      id: 'backfill',
      sourceType: 'GIT',
      sourceId: 'b'.repeat(40),
      eventType: 'GIT_COMMIT_CREATED',
      title: 'old commit',
      occurredAt: NOW_MS - 30 * 24 * HOUR,
      collectedAt: NOW_MS - 1000,
      isBackfilled: true,
    });
    const fresh = makeEvent({
      id: 'fresh',
      sourceType: 'GIT',
      sourceId: 'c'.repeat(40),
      eventType: 'GIT_COMMIT_CREATED',
      title: 'fresh commit',
      occurredAt: NOW_MS - HOUR,
      collectedAt: NOW_MS - HOUR,
      isBackfilled: false,
    });
    const view = buildRecentActivity([backfilled, fresh]);
    expect(view.known.map((event) => event.id)).toEqual(['fresh', 'backfill']);
    const preserved = view.known.find((event) => event.id === 'backfill');
    expect(preserved?.isBackfilled).toBe(true);
    expect(preserved?.occurredAt).toBe(NOW_MS - 30 * 24 * HOUR);
    expect(preserved?.collectedAt).toBe(NOW_MS - 1000);
    expect(view.known.find((event) => event.id === 'fresh')?.isBackfilled).toBe(false);
  });

  it('does not mutate inputs and returns empty totals for no events or zero limits', () => {
    const events = [
      makeEvent({ id: 'one', occurredAt: null }),
      makeEvent({ id: 'two', occurredAt: NOW_MS - HOUR }),
    ];
    const snapshotOrder = events.map((event) => event.id);
    const view = buildRecentActivity(events);
    expect(events.map((event) => event.id)).toEqual(snapshotOrder);
    expect(view.knownTotal).toBe(1);
    expect(view.unknownTotal).toBe(1);

    const zero = buildRecentActivity(events, 0, 0);
    expect(zero.known).toEqual([]);
    expect(zero.unknown).toEqual([]);
    expect(zero.knownTotal).toBe(1);
    expect(zero.unknownTotal).toBe(1);
    expect(zero.hiddenKnownCount).toBe(1);
    expect(zero.hiddenUnknownCount).toBe(1);

    const empty = buildRecentActivity([]);
    expect(empty.knownTotal).toBe(0);
    expect(empty.unknownTotal).toBe(0);
  });
});

describe('summarizeGitHubConnection - honest real metadata only', () => {
  const base: GitHubConnection = {
    state: 'DISCONNECTED',
    connectedAt: null,
    accessExpiresAt: null,
    refreshExpiresAt: null,
    lastRefreshedAt: null,
    lastError: null,
    needsRefresh: false,
  };
  it('maps connected / reauth-required / disconnected and surfaces the real last error text', () => {
    const connected = summarizeGitHubConnection({ ...base, state: 'CONNECTED', connectedAt: NOW_MS });
    expect(connected.state).toBe('CONNECTED');
    expect(connected.headline).toBe('GitHub 已连接');
    expect(connected.tone).toBe('success');

    const reauth = summarizeGitHubConnection({
      ...base,
      state: 'REAUTH_REQUIRED',
      lastError: { code: 'refresh-token-expired', message: 'refresh token expired' },
    });
    expect(reauth.headline).toBe('GitHub 需要重新授权');
    expect(reauth.detail).toBe('refresh token expired');
    expect(reauth.tone).toBe('attention');

    const disconnected = summarizeGitHubConnection(base);
    expect(disconnected.badgeLabel).toBe('未连接');
    expect(disconnected.headline).toBe('GitHub 尚未连接');
    expect(disconnected.actionLabel).toContain('连接');
  });

  it('falls back honestly for an unknown connection state instead of claiming disconnected', () => {
    const unknown = summarizeGitHubConnection({
      ...base,
      state: 'SOMETHING_NEW' as GitHubConnection['state'],
    });
    expect(unknown.state).toBe('UNKNOWN');
    expect(unknown.badgeLabel).toBe('状态未知');
  });
});
