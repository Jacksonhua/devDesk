import type {
  Project,
  Source,
  SourceHealthStatus,
  SourceType,
  Task,
  TaskPriority,
  TaskStatus,
} from '../api';
import { resolveProjectAlias } from './projectAlias';

/**
 * Pure read model for 0013 Needs Attention.
 *
 * Only two deterministic, evidence-backed classes exist:
 * 1. enabled Sources with an abnormal health status, a PARTIAL latest sync, or STALE freshness;
 * 2. live, non-DONE/CANCELLED Tasks whose local calendar dueDate is strictly before todayKey.
 *
 * Nothing here reads SQLite, schedules work, sends notifications or mutates its inputs. Source
 * rules look only at generic `enabled` / `health` / `latestSync` / `freshness` fields, so every
 * present or future Source type enters the same rules with no provider special-casing.
 */

export type NeedsAttentionSourceCondition = 'health' | 'partial-sync' | 'stale';

export interface NeedsAttentionSourceItem {
  /** `source:${source.id}` — at most one item per Source. */
  id: string;
  entity: 'source';
  sourceId: string;
  sourceType: SourceType;
  sourceName: string;
  condition: NeedsAttentionSourceCondition;
  healthStatus: SourceHealthStatus;
  freshness: Source['freshness'];
  reason: string;
  reasonCode: string | null;
  /** health checkedAt | latestSync.finishedAt | lastSuccessAt; null when unknown. */
  at: number | null;
}

export interface NeedsAttentionTaskItem {
  /** `task:${task.id}` — at most one item per Task. */
  id: string;
  entity: 'task';
  taskId: string;
  title: string;
  status: TaskStatus;
  priority: TaskPriority | null;
  /** Local calendar date `YYYY-MM-DD`, kept verbatim. */
  dueDate: string;
  /** The local calendar date used for the comparison. */
  todayKey: string;
  projectId: string | null;
  /** Resolved root Project name; null when unassociated or unresolvable. */
  projectName: string | null;
  reason: string;
}

export type NeedsAttentionItem = NeedsAttentionSourceItem | NeedsAttentionTaskItem;

export interface NeedsAttentionView {
  sourceItems: NeedsAttentionSourceItem[];
  taskItems: NeedsAttentionTaskItem[];
  totalCount: number;
}

/** Only these confirmed health failures trigger the Source health condition. */
export const ATTENTION_HEALTH_STATUSES: readonly SourceHealthStatus[] = [
  'PERMISSION_DENIED',
  'UNSUPPORTED',
  'ERROR',
  'UNAVAILABLE',
];

const HEALTH_FALLBACK_REASON: Record<(typeof ATTENTION_HEALTH_STATUSES)[number], string> = {
  PERMISSION_DENIED: '权限被拒绝',
  UNSUPPORTED: '来源不受支持',
  ERROR: '来源健康检查失败',
  UNAVAILABLE: '来源不可用',
};

const CONDITION_RANK: Record<NeedsAttentionSourceCondition, number> = {
  health: 0,
  'partial-sync': 1,
  stale: 2,
};

/** Same priority order as the Tasks board: URGENT > HIGH > MEDIUM > LOW > unset. */
export const ATTENTION_PRIORITY_RANK: Record<TaskPriority, number> = {
  URGENT: 0,
  HIGH: 1,
  MEDIUM: 2,
  LOW: 3,
};

export const STALE_REASON = '数据已过期（STALE）：最近成功确认已超过内部 TTL。';
export const PARTIAL_WITHOUT_COVERAGE_REASON = '最近一次同步部分完成，但未记录未覆盖范围。';

const DATE_KEY_SHAPE = /^\d{4}-\d{2}-\d{2}$/;

/** Shape-only local calendar date check (no Date/timezone conversion). */
export function isAttentionDateKey(value: string | null | undefined): value is string {
  return typeof value === 'string' && DATE_KEY_SHAPE.test(value);
}

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function healthReason(status: SourceHealthStatus, reason: Source['health']['reason']): string {
  if (reason !== null) return reason.message;
  return (
    HEALTH_FALLBACK_REASON[status as keyof typeof HEALTH_FALLBACK_REASON] ??
    '来源健康检查失败'
  );
}

function partialSyncReason(latestSync: NonNullable<Source['latestSync']>): string {
  const gaps = latestSync.coverage.filter((coverage) => !coverage.refreshed);
  const prefix =
    latestSync.error !== null && latestSync.error.message.trim() !== ''
      ? `${latestSync.error.message}；`
      : '';
  if (gaps.length === 0) return `${prefix}${PARTIAL_WITHOUT_COVERAGE_REASON}`;
  const firstGap = gaps[0];
  const firstGapReason =
    firstGap.reason !== null && firstGap.reason.message.trim() !== ''
      ? firstGap.reason.message
      : firstGap.scopeLabel;
  return `${prefix}最近一次同步部分完成，${gaps.length} 个范围未覆盖：${firstGapReason}`;
}

function firstGapReasonCode(latestSync: NonNullable<Source['latestSync']>): string | null {
  for (const coverage of latestSync.coverage) {
    if (coverage.refreshed) continue;
    if (coverage.reason !== null && coverage.reason.code.trim() !== '') return coverage.reason.code;
  }
  return null;
}

function buildSourceItem(source: Source): NeedsAttentionSourceItem | null {
  if (source.enabled !== true) return null;

  const base = {
    id: `source:${source.id}`,
    entity: 'source' as const,
    sourceId: source.id,
    sourceType: source.sourceType,
    sourceName: source.displayName,
    healthStatus: source.health.status,
    freshness: source.freshness,
  };

  if (ATTENTION_HEALTH_STATUSES.includes(source.health.status)) {
    return {
      ...base,
      condition: 'health',
      reason: healthReason(source.health.status, source.health.reason),
      reasonCode: source.health.reason?.code ?? null,
      at: source.health.checkedAt ?? null,
    };
  }

  if (source.latestSync !== null && source.latestSync.result === 'PARTIAL') {
    return {
      ...base,
      condition: 'partial-sync',
      reason: partialSyncReason(source.latestSync),
      reasonCode: firstGapReasonCode(source.latestSync),
      at: source.latestSync.finishedAt ?? null,
    };
  }

  if (source.freshness === 'STALE') {
    return {
      ...base,
      condition: 'stale',
      reason: STALE_REASON,
      reasonCode: null,
      at: source.lastSuccessAt ?? null,
    };
  }

  return null;
}

function buildTaskItem(
  task: Task,
  projects: readonly Project[],
  todayKey: string,
): NeedsAttentionTaskItem | null {
  if (task.deletedAt !== null) return null;
  if (task.status === 'DONE' || task.status === 'CANCELLED') return null;
  if (!isAttentionDateKey(todayKey)) return null;
  if (!isAttentionDateKey(task.dueDate)) return null;
  if (!(task.dueDate < todayKey)) return null;

  let projectName: string | null = null;
  if (task.projectId !== null) {
    const resolved = resolveProjectAlias(projects, task.projectId);
    if (resolved.state === 'resolved') projectName = resolved.root.name;
  }

  const dueDate = task.dueDate;
  return {
    id: `task:${task.id}`,
    entity: 'task',
    taskId: task.id,
    title: task.title,
    status: task.status,
    priority: task.priority,
    dueDate,
    todayKey,
    projectId: task.projectId,
    projectName,
    reason: `已逾期：本机今天 ${todayKey}，截止日期 ${dueDate}（早于今天）。`,
  };
}

function priorityRank(priority: TaskPriority | null): number {
  if (priority === null) return 4;
  const rank = ATTENTION_PRIORITY_RANK[priority];
  return rank === undefined ? 4 : rank;
}

/**
 * Derives the deterministic Needs Attention view from real read-model inputs without mutating
 * them. Duplicate ids keep the first occurrence (Map semantics); sorting is by condition rank
 * then sourceId for Sources, and dueDate / priority / createdAt / id for Tasks.
 */
export function buildNeedsAttention(
  sources: readonly Source[],
  tasks: readonly Task[],
  projects: readonly Project[],
  todayKey: string,
): NeedsAttentionView {
  const sourceById = new Map<string, Source>();
  for (const source of sources) {
    if (!sourceById.has(source.id)) sourceById.set(source.id, source);
  }
  const taskById = new Map<string, Task>();
  for (const task of tasks) {
    if (!taskById.has(task.id)) taskById.set(task.id, task);
  }

  const sourceItems: NeedsAttentionSourceItem[] = [];
  for (const source of sourceById.values()) {
    const item = buildSourceItem(source);
    if (item !== null) sourceItems.push(item);
  }
  sourceItems.sort((a, b) => {
    const condition = CONDITION_RANK[a.condition] - CONDITION_RANK[b.condition];
    if (condition !== 0) return condition;
    return compareText(a.sourceId, b.sourceId);
  });

  const taskItems: NeedsAttentionTaskItem[] = [];
  for (const task of taskById.values()) {
    const item = buildTaskItem(task, projects, todayKey);
    if (item !== null) taskItems.push(item);
  }
  taskItems.sort((a, b) => {
    const due = compareText(a.dueDate, b.dueDate);
    if (due !== 0) return due;
    const priority = priorityRank(a.priority) - priorityRank(b.priority);
    if (priority !== 0) return priority;
    const originalA = taskById.get(a.taskId)?.createdAt;
    const originalB = taskById.get(b.taskId)?.createdAt;
    const createdA = typeof originalA === 'number' && Number.isFinite(originalA) ? originalA : Number.MAX_SAFE_INTEGER;
    const createdB = typeof originalB === 'number' && Number.isFinite(originalB) ? originalB : Number.MAX_SAFE_INTEGER;
    if (createdA !== createdB) return createdA - createdB;
    return compareText(a.taskId, b.taskId);
  });

  return { sourceItems, taskItems, totalCount: sourceItems.length + taskItems.length };
}
