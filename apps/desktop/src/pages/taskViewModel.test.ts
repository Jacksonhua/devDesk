import { describe, expect, it } from 'vitest';

import type { Task } from '../api';
import {
  dragEdgeScrollStep,
  filterTasks,
  resolveDropStatus,
  sortTasks,
  taskCounts,
} from './taskViewModel';

const T0 = 1_797_610_000_000;

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 'task-1',
    title: 'Alpha task',
    description: null,
    status: 'BACKLOG',
    priority: null,
    dueDate: null,
    projectId: null,
    createdAt: T0,
    updatedAt: T0,
    completedAt: null,
    deletedAt: null,
    ...overrides,
  };
}

describe('task view model', () => {
  it('keeps the original default four-level ordering', () => {
    const tasks = [
      makeTask({ id: 'n-b', title: 'Unset B', createdAt: T0 }),
      makeTask({ id: 'l-late', title: 'Low late', priority: 'LOW', dueDate: '2025-01-01' }),
      makeTask({ id: 'l-no-date', title: 'Low no date', priority: 'LOW' }),
      makeTask({ id: 'h-early', title: 'High early', priority: 'HIGH', dueDate: '2024-01-01' }),
      makeTask({ id: 'h-no-date', title: 'High no date', priority: 'HIGH', createdAt: T0 + 1 }),
      makeTask({ id: 'u-old', title: 'Urgent old', priority: 'URGENT', createdAt: T0 }),
      makeTask({ id: 'u-new', title: 'Urgent new', priority: 'URGENT', createdAt: T0 + 1 }),
      makeTask({ id: 'n-a', title: 'Unset A', createdAt: T0 }),
    ];

    expect(sortTasks(tasks, 'default').map((task) => task.title)).toEqual([
      'Urgent old',
      'Urgent new',
      'High early',
      'High no date',
      'Low late',
      'Low no date',
      'Unset A',
      'Unset B',
    ]);
    expect(tasks.map((task) => task.id)).toEqual([
      'n-b',
      'l-late',
      'l-no-date',
      'h-early',
      'h-no-date',
      'u-old',
      'u-new',
      'n-a',
    ]);
  });

  it('offers due-date-first and newest-created views without mutating the input', () => {
    const tasks = [
      makeTask({ id: 'none', title: 'No due', priority: 'URGENT', createdAt: T0 }),
      makeTask({ id: 'later', title: 'Later low', priority: 'LOW', dueDate: '2026-02-01', createdAt: T0 + 1 }),
      makeTask({ id: 'earlier', title: 'Earlier low', priority: 'LOW', dueDate: '2026-01-01', createdAt: T0 + 2 }),
      makeTask({ id: 'tie', title: 'Tie urgent', priority: 'URGENT', dueDate: '2026-01-01', createdAt: T0 + 3 }),
    ];

    expect(sortTasks(tasks, 'dueDate').map((task) => task.title)).toEqual([
      'Tie urgent',
      'Earlier low',
      'Later low',
      'No due',
    ]);
    expect(sortTasks(tasks, 'createdAt').map((task) => task.title)).toEqual([
      'Tie urgent',
      'Earlier low',
      'Later low',
      'No due',
    ]);
    expect(tasks.map((task) => task.id)).toEqual(['none', 'later', 'earlier', 'tie']);
  });

  it('searches titles and descriptions case-insensitively and combines all filters', () => {
    const tasks = [
      makeTask({ id: 'a', title: 'Release checklist', description: 'Audit the installer', projectId: 'p-a', priority: 'HIGH' }),
      makeTask({ id: 'b', title: 'Tidy icons', description: 'Release notes', projectId: 'p-b', priority: 'LOW' }),
      makeTask({ id: 'c', title: 'Unlinked', description: null, projectId: null, priority: null }),
      makeTask({ id: 'd', title: 'Release no priority', projectId: 'p-a', priority: null }),
    ];

    expect(filterTasks(tasks, { query: '  RELEASE ', project: 'all', priority: 'all' }).map((t) => t.id)).toEqual([
      'a',
      'b',
      'd',
    ]);
    expect(filterTasks(tasks, { query: 'installer', project: 'all', priority: 'all' }).map((t) => t.id)).toEqual(['a']);
    expect(filterTasks(tasks, { query: '', project: 'p-a', priority: 'HIGH' }).map((t) => t.id)).toEqual(['a']);
    expect(filterTasks(tasks, { query: '', project: 'none', priority: 'none' }).map((t) => t.id)).toEqual(['c']);
    expect(filterTasks(tasks, { query: 'release', project: 'p-a', priority: 'none' }).map((t) => t.id)).toEqual(['d']);
    expect(filterTasks(tasks, { query: 'nothing', project: 'all', priority: 'all' })).toEqual([]);
  });

  it('counts unfinished as neither DONE nor CANCELLED', () => {
    const tasks = [
      makeTask({ id: '1', status: 'BACKLOG' }),
      makeTask({ id: '2', status: 'TODO' }),
      makeTask({ id: '3', status: 'IN_PROGRESS' }),
      makeTask({ id: '4', status: 'REVIEW' }),
      makeTask({ id: '5', status: 'DONE', completedAt: T0 + 1 }),
      makeTask({ id: '6', status: 'DONE', completedAt: T0 + 2 }),
      makeTask({ id: '7', status: 'CANCELLED' }),
    ];

    expect(taskCounts(tasks)).toEqual({ all: 7, unfinished: 4, completed: 2, cancelled: 1 });
    expect(taskCounts([])).toEqual({ all: 0, unfinished: 0, completed: 0, cancelled: 0 });
  });

  it('resolves a task drop to the column under the pointer, or the nearest column in a gap', () => {
    const spans = [
      { status: 'BACKLOG' as const, left: 0, right: 260 },
      { status: 'TODO' as const, left: 276, right: 536 },
      { status: 'IN_PROGRESS' as const, left: 552, right: 812 },
    ];

    expect(resolveDropStatus(spans, 120)).toBe('BACKLOG');
    expect(resolveDropStatus(spans, 400)).toBe('TODO');
    expect(resolveDropStatus(spans, 270)).toBe('TODO');
    expect(resolveDropStatus(spans, 545)).toBe('IN_PROGRESS');
    expect(resolveDropStatus(spans, 268)).toBe('BACKLOG');
    expect(resolveDropStatus(spans, -20)).toBe('BACKLOG');
    expect(resolveDropStatus(spans, 900)).toBe('IN_PROGRESS');
    expect(resolveDropStatus([], 120)).toBeNull();
  });

  it('computes a bounded horizontal scroll step only near the board viewport edges', () => {
    expect(dragEdgeScrollStep(200, 0, 400)).toBe(0);
    expect(dragEdgeScrollStep(30, 0, 400)).toBeLessThan(0);
    expect(dragEdgeScrollStep(0, 0, 400)).toBeLessThanOrEqual(-24);
    expect(dragEdgeScrollStep(390, 0, 400)).toBeGreaterThan(0);
    expect(dragEdgeScrollStep(420, 0, 400)).toBeGreaterThanOrEqual(24);
    expect(dragEdgeScrollStep(130, 100, 500)).toBe(dragEdgeScrollStep(30, 0, 400));
    expect(dragEdgeScrollStep(100, 0, 100)).toBe(0);
  });
});
