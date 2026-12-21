import type { Task, TaskPriority, TaskStatus } from '../api';

export type TaskSortKey = 'default' | 'dueDate' | 'createdAt';

export interface TaskFilters {
  query: string;
  /** `'all'`, `'none'` (unassociated), or a Project id. */
  project: string;
  /** `'all'`, `'none'` (unset), or a TaskPriority. */
  priority: 'all' | 'none' | TaskPriority;
}

export interface TaskCountSummary {
  all: number;
  unfinished: number;
  completed: number;
  cancelled: number;
}

export interface TaskColumnSpan {
  status: TaskStatus;
  left: number;
  right: number;
}

/**
 * Resolve a board-level drag event to a status column by pointer X. A column under the
 * pointer wins; in a gap or blank board area the horizontally nearest column wins (ties
 * keep the earlier board column). Returns null only when the board has no columns.
 */
export function resolveDropStatus(
  columns: readonly TaskColumnSpan[],
  pointerX: number,
): TaskStatus | null {
  let nearest: TaskStatus | null = null;
  let nearestDistance = Number.POSITIVE_INFINITY;
  for (const column of columns) {
    if (pointerX >= column.left && pointerX <= column.right) return column.status;
    const distance = Math.abs(pointerX - (column.left + column.right) / 2);
    if (distance < nearestDistance) {
      nearestDistance = distance;
      nearest = column.status;
    }
  }
  return nearest;
}

/**
 * Per-dragover horizontal scroll step when the pointer is within a small edge band of the
 * board's visible viewport. Faster toward the edge, zero in the middle, and no-op for a
 * viewport too narrow for two edge bands. The caller clamps scrollLeft to its valid range.
 */
export function dragEdgeScrollStep(
  pointerX: number,
  viewportLeft: number,
  viewportRight: number,
  edge = 56,
  maxStep = 24,
): number {
  const viewportWidth = viewportRight - viewportLeft;
  if (viewportWidth <= edge * 2) return 0;
  if (pointerX < viewportLeft + edge) {
    const depth = Math.min(1, (viewportLeft + edge - pointerX) / edge);
    return -Math.ceil(maxStep * depth);
  }
  if (pointerX > viewportRight - edge) {
    const depth = Math.min(1, (pointerX - (viewportRight - edge)) / edge);
    return Math.ceil(maxStep * depth);
  }
  return 0;
}

/** Mirrors the server's documented weights; `null` (unset) is rank 0, below LOW. */
const PRIORITY_RANK: Record<TaskPriority, number> = {
  LOW: 1,
  MEDIUM: 2,
  HIGH: 3,
  URGENT: 4,
};

/**
 * The original deterministic per-column order: priority weight DESC, local calendar
 * due date ASC (unset last), created time ASC, id ASC. String dates are never parsed.
 */
export function compareTasksDefault(a: Task, b: Task): number {
  const rankA = a.priority === null ? 0 : PRIORITY_RANK[a.priority] ?? 0;
  const rankB = b.priority === null ? 0 : PRIORITY_RANK[b.priority] ?? 0;
  if (rankA !== rankB) return rankB - rankA;
  if (a.dueDate !== b.dueDate) {
    if (a.dueDate === null) return 1;
    if (b.dueDate === null) return -1;
    if (a.dueDate < b.dueDate) return -1;
    if (a.dueDate > b.dueDate) return 1;
  }
  if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

function compareTasksByDueDate(a: Task, b: Task): number {
  if (a.dueDate !== b.dueDate) {
    if (a.dueDate === null) return 1;
    if (b.dueDate === null) return -1;
    return a.dueDate < b.dueDate ? -1 : 1;
  }
  return compareTasksDefault(a, b);
}

function compareTasksByCreatedAt(a: Task, b: Task): number {
  if (a.createdAt !== b.createdAt) return b.createdAt - a.createdAt;
  return compareTasksDefault(a, b);
}

export function sortTasks(tasks: readonly Task[], key: TaskSortKey = 'default'): Task[] {
  const comparator =
    key === 'dueDate'
      ? compareTasksByDueDate
      : key === 'createdAt'
        ? compareTasksByCreatedAt
        : compareTasksDefault;
  return [...tasks].sort(comparator);
}

/** Client-side view filter over the real listTasks() snapshot. Inputs are never mutated. */
export function filterTasks(tasks: readonly Task[], filters: TaskFilters): Task[] {
  const query = filters.query.trim().toLocaleLowerCase();
  return tasks.filter((task) => {
    if (query !== '') {
      const haystack = `${task.title} ${task.description ?? ''}`.toLocaleLowerCase();
      if (!haystack.includes(query)) return false;
    }
    if (filters.project === 'none') {
      if (task.projectId !== null) return false;
    } else if (filters.project !== 'all' && task.projectId !== filters.project) {
      return false;
    }
    if (filters.priority === 'none') {
      if (task.priority !== null) return false;
    } else if (filters.priority !== 'all' && task.priority !== filters.priority) {
      return false;
    }
    return true;
  });
}

/** DONE is completed; CANCELLED is neither completed nor unfinished. */
export function taskCounts(tasks: readonly Task[]): TaskCountSummary {
  let completed = 0;
  let cancelled = 0;
  for (const task of tasks) {
    if (task.status === 'DONE') completed += 1;
    else if (task.status === 'CANCELLED') cancelled += 1;
  }
  return {
    all: tasks.length,
    unfinished: tasks.length - completed - cancelled,
    completed,
    cancelled,
  };
}
