import { cleanup, render, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { ActivityEvent, DesktopApi, Task, TaskPriority, TaskStatus } from './api';
import ActivityPage from './pages/ActivityPage';
import TasksPage from './pages/TasksPage';

const RUN_PROBE = import.meta.env.VITE_DEV_DESK_PERF_PROBE === '1';
const TASK_COUNT = 1_000;
const ACTIVITY_COUNT = 10_000;
const ITERATIONS = 3;
const STATUSES: TaskStatus[] = [
  'BACKLOG',
  'TODO',
  'IN_PROGRESS',
  'REVIEW',
  'DONE',
  'CANCELLED',
];
const PRIORITIES: TaskPriority[] = ['URGENT', 'HIGH', 'MEDIUM', 'LOW'];

function median(values: number[]): number {
  const ordered = [...values].sort((left, right) => left - right);
  return ordered[Math.floor(ordered.length / 2)];
}

function syntheticTasks(now: number): Task[] {
  return Array.from({ length: TASK_COUNT }, (_, index) => ({
    id: `probe-task-${String(index).padStart(4, '0')}`,
    title: `Synthetic calibration task ${String(index).padStart(4, '0')}`,
    description: null,
    status: STATUSES[index % STATUSES.length],
    priority: PRIORITIES[index % PRIORITIES.length],
    dueDate: null,
    projectId: null,
    createdAt: now - index * 1_000,
    updatedAt: now - index * 1_000,
    completedAt: index % STATUSES.length === 4 ? now - index * 1_000 : null,
    deletedAt: null,
  }));
}

function syntheticActivity(now: number): ActivityEvent[] {
  return Array.from({ length: ACTIVITY_COUNT }, (_, index) => ({
    id: `probe-event-${String(index).padStart(5, '0')}`,
    projectId: null,
    sourceType: 'GIT',
    sourceId: 'performance-probe',
    eventType: 'GIT_WORKTREE_CHANGED',
    title: `Synthetic observed change ${String(index).padStart(5, '0')}`,
    description: null,
    payloadJson: '{"kind":"synthetic-probe"}',
    occurredAt: now - index,
    collectedAt: now - index,
    timeSource: null,
    isBackfilled: false,
    dedupeKey: `probe:event:${index}`,
  }));
}

describe.runIf(RUN_PROBE)('DevDesk 0034 synthetic UI response probe', () => {
  it('measures full list-to-DOM rendering for 1000 Tasks and 10000 Activity rows', async () => {
    const now = Date.now();
    const tasks = syntheticTasks(now);
    const activity = syntheticActivity(now);
    const taskTimings: number[] = [];
    const activityTimings: number[] = [];

    for (let iteration = 0; iteration < ITERATIONS; iteration += 1) {
      const tasksApi = {
        listTasks: vi.fn().mockResolvedValue(tasks),
        listProjects: vi.fn().mockResolvedValue([]),
      } as unknown as DesktopApi;
      const started = performance.now();
      render(<TasksPage api={tasksApi} />);
      await waitFor(
        () => expect(document.querySelectorAll('article').length).toBe(TASK_COUNT),
        { timeout: 30_000 },
      );
      taskTimings.push(performance.now() - started);
      cleanup();

      const activityApi = {
        listActivityEvents: vi.fn().mockResolvedValue(activity),
        listProjects: vi.fn().mockResolvedValue([]),
      } as unknown as DesktopApi;
      const activityStarted = performance.now();
      render(<ActivityPage api={activityApi} />);
      await waitFor(
        () =>
          expect(document.querySelectorAll('button.activity-event-row').length).toBe(
            ACTIVITY_COUNT,
          ),
        { timeout: 30_000 },
      );
      activityTimings.push(performance.now() - activityStarted);
      cleanup();
    }

    const result = {
      probe: 'devdesk-0034-ui',
      environment: 'vitest/jsdom, not a real browser paint',
      tasks: {
        rows: TASK_COUNT,
        iterations: taskTimings.map((value) => Math.round(value * 10) / 10),
        medianMs: Math.round(median(taskTimings) * 10) / 10,
      },
      activity: {
        rows: ACTIVITY_COUNT,
        iterations: activityTimings.map((value) => Math.round(value * 10) / 10),
        medianMs: Math.round(median(activityTimings) * 10) / 10,
      },
    };
    console.log(`DEV_DESK_UI_PROBE ${JSON.stringify(result)}`);
    expect(taskTimings).toHaveLength(ITERATIONS);
    expect(activityTimings).toHaveLength(ITERATIONS);
  }, 180_000);
});
