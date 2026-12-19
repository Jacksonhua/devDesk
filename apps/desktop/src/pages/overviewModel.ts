import type {
  ActivityEvent,
  GitHubConnection,
  Project,
  RecentCommit,
  Task,
  TaskPriority,
  TaskStatus,
} from '../api';
import { TASK_STATUS_LABELS } from './activityFormat';
import { resolveProjectAlias } from './projectAlias';
import {
  compareKnownActivityEvents,
  compareUnknownActivityEvents,
  isKnownOccurrenceTime,
  localDateKey,
} from './activityModel';

/**
 * Pure read model for the 0012 Overview (Dashboard).
 *
 * Nothing here reads SQLite or invents data: every input is the exact typed result of an
 * existing read-only desktop API (`listProjects` / `listTasks` / `listActivityEvents` /
 * `getGitHubConnection`). All functions are pure and never mutate their inputs.
 */

/** Fixed UI order of the six real Task statuses (same as the Tasks kanban). */
export const TASK_STATUS_ORDER: TaskStatus[] = [
  'BACKLOG',
  'TODO',
  'IN_PROGRESS',
  'REVIEW',
  'DONE',
  'CANCELLED',
];

/** At most this many active + available confirmed Projects with real evidence are shown. */
export const RECENT_PROJECT_LIMIT = 5;
/** At most this many “today” Tasks are listed; the counts/distribution still cover all. */
export const TODAY_TASK_LIMIT = 6;
/** At most this many known-occurrence Activity events are shown in the compact summary. */
export const RECENT_ACTIVITY_LIMIT = 5;
/** Unknown-occurrence observations are kept separate and capped independently. */
export const UNKNOWN_ACTIVITY_LIMIT = 3;
/** Tie order for equal evidence timestamps: content evidence before plain observation. */
const EVIDENCE_KIND_ORDER: ProjectEvidenceKind[] = ['commit', 'activity', 'observation'];

const PRIORITY_RANK: Record<TaskPriority, number> = {
  URGENT: 0,
  HIGH: 1,
  MEDIUM: 2,
  LOW: 3,
};

function isFiniteTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function maxTimestamp(values: (number | null | undefined)[]): number | null {
  let best: number | null = null;
  for (const value of values) {
    if (!isFiniteTimestamp(value)) continue;
    if (best === null || value > best) best = value;
  }
  return best;
}

// ---------------------------------------------------------------------------------------------
// Recent Projects
// ---------------------------------------------------------------------------------------------

export type ProjectEvidenceKind = 'commit' | 'activity' | 'observation';

export interface RecentProjectItem {
  project: Project;
  evidenceKind: ProjectEvidenceKind;
  /** Latest evidence-backed content time, or observation time when there is no content. */
  evidenceAt: number;
  /** Latest real commit from an available Git path (only when evidenceKind allows it). */
  commit: RecentCommit | null;
  /** Latest known-occurrence Activity event attributed to this Project. */
  activity: ActivityEvent | null;
  availablePathCount: number;
}

export interface RecentProjectsView {
  /** Capped, deterministically sorted active + available Projects with real evidence. */
  items: RecentProjectItem[];
  /** How many confirmed Projects were eligible before the cap. */
  eligibleCount: number;
  /** Eligible Projects not shown because of RECENT_PROJECT_LIMIT. */
  moreCount: number;
  archivedCount: number;
  /** Active Projects with no available ProjectPath (including Projects with no path). */
  unavailableCount: number;
  /** Active + available Projects that have no real evidence timestamp at all. */
  withoutEvidenceCount: number;
  totalCount: number;
}

function latestCommitFromAvailablePaths(project: Project): RecentCommit | null {
  let best: RecentCommit | null = null;
  for (const path of project.paths) {
    if (path.availability !== 'available') continue;
    const commit = path.snapshot?.recentCommit ?? null;
    if (commit === null || !isFiniteTimestamp(commit.committedAt)) continue;
    if (
      best === null ||
      commit.committedAt > best.committedAt ||
      (commit.committedAt === best.committedAt && compareText(commit.hash, best.hash) < 0)
    ) {
      best = commit;
    }
  }
  return best;
}

function latestObservationFromAvailablePaths(project: Project): number | null {
  const times: (number | null)[] = [];
  for (const path of project.paths) {
    if (path.availability !== 'available') continue;
    times.push(path.lastScannedAt, path.lastVerifiedAt, path.snapshot?.observedAt ?? null);
  }
  return maxTimestamp(times);
}

/**
 * 0014: a Project's activity evidence includes events whose original attribution is any
 * archived alias whose resolved root is this Project. The event rows themselves are never
 * rewritten; only the aggregation treats the alias tree as the keeper's access scope.
 */
function latestKnownActivityForProject(
  projects: Project[],
  projectId: string,
  events: ActivityEvent[],
): ActivityEvent | null {
  let best: ActivityEvent | null = null;
  for (const event of events) {
    if (event.projectId === null) continue;
    let belongsToProject = event.projectId === projectId;
    if (!belongsToProject) {
      const resolved = resolveProjectAlias(projects, event.projectId);
      belongsToProject = resolved.state === 'resolved' && resolved.rootId === projectId;
    }
    if (!belongsToProject) continue;
    if (!isKnownOccurrenceTime(event.occurredAt)) continue;
    if (best === null || compareKnownActivityEvents(event, best) < 0) best = event;
  }
  return best;
}

/**
 * Recent Projects ranking (documented in docs/design/overview-0012.md):
 *
 * 1. Only confirmed Projects with `status === 'active'` and at least one ProjectPath whose
 *    availability is `available` are eligible. Archived Projects, active Projects whose paths
 *    are all unavailable (or that have no path) and Projects without any evidence are
 *    excluded and counted separately — they are never dressed up as active/healthy.
 * 2. Evidence time prefers content evidence: the latest Git `recentCommit.committedAt` from an
 *    available path, or the latest visible Activity `occurredAt` attributed to the Project.
 *    A scan/observation timestamp (`lastScannedAt` / `lastVerifiedAt` / `snapshot.observedAt`)
 *    is used only as a fallback when there is no commit/activity evidence, so a fresh scan
 *    cannot outrank more recent real activity.
 * 3. Sort: evidenceAt descending; then kind (commit before activity before observation);
 *    then Project name ascending by code unit; then id ascending. Capped at
 *    RECENT_PROJECT_LIMIT.
 */
export function buildRecentProjects(
  projects: Project[],
  events: ActivityEvent[],
  limit: number = RECENT_PROJECT_LIMIT,
): RecentProjectsView {
  const candidates: RecentProjectItem[] = [];
  let archivedCount = 0;
  let unavailableCount = 0;
  let withoutEvidenceCount = 0;

  for (const project of projects) {
    if (project.status === 'archived' || project.mergedIntoProjectId !== null) {
      archivedCount += 1;
      continue;
    }
    const availablePaths = project.paths.filter((path) => path.availability === 'available');
    if (availablePaths.length === 0) {
      unavailableCount += 1;
      continue;
    }

    const commit = latestCommitFromAvailablePaths(project);
    const activity = latestKnownActivityForProject(projects, project.id, events);
    const observationAt = latestObservationFromAvailablePaths(project);

    let evidenceKind: ProjectEvidenceKind | null = null;
    let evidenceAt: number | null = null;
    if (commit !== null && (activity === null || commit.committedAt >= (activity.occurredAt as number))) {
      evidenceKind = 'commit';
      evidenceAt = commit.committedAt;
    } else if (activity !== null) {
      evidenceKind = 'activity';
      evidenceAt = activity.occurredAt as number;
    } else if (observationAt !== null) {
      evidenceKind = 'observation';
      evidenceAt = observationAt;
    }

    if (evidenceKind === null || evidenceAt === null) {
      withoutEvidenceCount += 1;
      continue;
    }

    candidates.push({
      project,
      evidenceKind,
      evidenceAt,
      commit,
      activity,
      availablePathCount: availablePaths.length,
    });
  }

  const kindRank = (kind: ProjectEvidenceKind): number => EVIDENCE_KIND_ORDER.indexOf(kind);
  candidates.sort((a, b) => {
    if (a.evidenceAt !== b.evidenceAt) return b.evidenceAt - a.evidenceAt;
    const kind = kindRank(a.evidenceKind) - kindRank(b.evidenceKind);
    if (kind !== 0) return kind;
    const name = compareText(a.project.name, b.project.name);
    if (name !== 0) return name;
    return compareText(a.project.id, b.project.id);
  });

  const cap = Number.isFinite(limit) ? Math.max(0, Math.trunc(limit)) : 0;
  const items = candidates.slice(0, cap);
  return {
    items,
    eligibleCount: candidates.length,
    moreCount: candidates.length - items.length,
    archivedCount,
    unavailableCount,
    withoutEvidenceCount,
    totalCount: projects.length,
  };
}

// ---------------------------------------------------------------------------------------------
// Today Tasks + status distribution
// ---------------------------------------------------------------------------------------------

export interface TaskStatusCount {
  status: TaskStatus;
  label: string;
  count: number;
}

export interface TodayTasksView {
  /** Local calendar date key of `nowMs` (`YYYY-MM-DD`). */
  todayKey: string;
  /** Live (not soft-deleted) Tasks — the only Tasks counted anywhere in this view. */
  liveTotal: number;
  todayTotal: number;
  /** Deterministically sorted, capped list of today's Tasks. */
  todayItems: Task[];
  moreTodayCount: number;
  /** Status distribution over ALL live Tasks, fixed six-status order. */
  distribution: TaskStatusCount[];
  hasLiveTasks: boolean;
  hasTodayTasks: boolean;
}

function isOpenTask(task: Task): boolean {
  return task.status !== 'DONE' && task.status !== 'CANCELLED';
}

function priorityRank(task: Task): number {
  if (task.priority === null) return 4;
  const rank = PRIORITY_RANK[task.priority];
  return rank === undefined ? 4 : rank;
}

/** “今日 Task” rule: a live Task that is due today in local calendar terms or was created today. */
export function matchesTodayTask(task: Task, todayKey: string): boolean {
  if (todayKey === '' || task.deletedAt !== null) return false;
  if (task.dueDate === todayKey) return true;
  return isFiniteTimestamp(task.createdAt) && localDateKey(task.createdAt) === todayKey;
}

/**
 * Today Tasks:
 * - Soft-deleted Tasks (`deletedAt !== null`) are excluded from every count and row, even if
 *   a caller hands one in (the real `listTasks()` API already hides them).
 * - `todayKey` is the LOCAL calendar date of `nowMs` (`localDateKey`, never UTC).
 * - “今日 Task” = dueDate === todayKey (local calendar date TEXT) OR createdAt falls on
 *   todayKey in local time. A Task matching both is counted once.
 * - The status distribution covers ALL live Tasks, not just today's, and every one of the six
 *   statuses is present with its raw value + Chinese label + real count.
 * - Today's list order: open (not DONE/CANCELLED) first; due today first; priority
 *   URGENT > HIGH > MEDIUM > LOW > unset; createdAt ascending; id ascending (code unit).
 *   Capped at TODAY_TASK_LIMIT.
 */
export function buildTodayTasks(tasks: Task[], nowMs: number): TodayTasksView {
  const todayKey = localDateKey(nowMs);
  const live = tasks.filter((task) => task.deletedAt === null);
  const distribution: TaskStatusCount[] = TASK_STATUS_ORDER.map((status) => ({
    status,
    label: TASK_STATUS_LABELS[status],
    count: live.filter((task) => task.status === status).length,
  }));
  const today = live.filter((task) => matchesTodayTask(task, todayKey));
  today.sort((a, b) => {
    const open = Number(isOpenTask(b)) - Number(isOpenTask(a));
    if (open !== 0) return open;
    const due = Number(b.dueDate === todayKey) - Number(a.dueDate === todayKey);
    if (due !== 0) return due;
    const priority = priorityRank(a) - priorityRank(b);
    if (priority !== 0) return priority;
    const createdA = isFiniteTimestamp(a.createdAt) ? a.createdAt : Number.MAX_SAFE_INTEGER;
    const createdB = isFiniteTimestamp(b.createdAt) ? b.createdAt : Number.MAX_SAFE_INTEGER;
    if (createdA !== createdB) return createdA - createdB;
    return compareText(a.id, b.id);
  });
  const cap = Math.max(0, Math.trunc(TODAY_TASK_LIMIT));
  const todayItems = today.slice(0, cap);
  return {
    todayKey,
    liveTotal: live.length,
    todayTotal: today.length,
    todayItems,
    moreTodayCount: today.length - todayItems.length,
    distribution,
    hasLiveTasks: live.length > 0,
    hasTodayTasks: today.length > 0,
  };
}

// ---------------------------------------------------------------------------------------------
// Recent Activity summary
// ---------------------------------------------------------------------------------------------

export interface RecentActivityView {
  known: ActivityEvent[];
  unknown: ActivityEvent[];
  knownTotal: number;
  unknownTotal: number;
  hiddenKnownCount: number;
  hiddenUnknownCount: number;
}

/**
 * Compact Activity summary over the already default-visible events from `listActivityEvents()`.
 *
 * - Duplicate ids are counted once (first occurrence wins) before any slicing, so the cap
 *   never double-counts and never hides a distinct event behind a repeated row.
 * - Known occurrence time (`isKnownOccurrenceTime(event.occurredAt)`) and unknown occurrence
 *   time are split exactly like the 0009 timeline. Unknown events never enter `known`, are
 *   never given an invented date, and are never counted in `knownTotal`.
 * - Known order reuses 0009's `compareKnownActivityEvents` (occurredAt DESC, collectedAt
 *   DESC, id ASC). Unknown order reuses `compareUnknownActivityEvents` (collectedAt DESC,
 *   id ASC).
 * - `isBackfilled` is passed through untouched on every event.
 */
export function buildRecentActivity(
  events: ActivityEvent[],
  knownLimit: number = RECENT_ACTIVITY_LIMIT,
  unknownLimit: number = UNKNOWN_ACTIVITY_LIMIT,
): RecentActivityView {
  const seen = new Set<string>();
  const unique: ActivityEvent[] = [];
  for (const event of events) {
    if (seen.has(event.id)) continue;
    seen.add(event.id);
    unique.push(event);
  }
  const known: ActivityEvent[] = [];
  const unknown: ActivityEvent[] = [];
  for (const event of unique) {
    if (isKnownOccurrenceTime(event.occurredAt)) known.push(event);
    else unknown.push(event);
  }
  known.sort(compareKnownActivityEvents);
  unknown.sort(compareUnknownActivityEvents);
  const normalize = (limit: number): number =>
    Number.isFinite(limit) ? Math.max(0, Math.trunc(limit)) : 0;
  const knownCap = normalize(knownLimit);
  const unknownCap = normalize(unknownLimit);
  return {
    known: known.slice(0, knownCap),
    unknown: unknown.slice(0, unknownCap),
    knownTotal: known.length,
    unknownTotal: unknown.length,
    hiddenKnownCount: known.length - Math.min(known.length, knownCap),
    hiddenUnknownCount: unknown.length - Math.min(unknown.length, unknownCap),
  };
}

// ---------------------------------------------------------------------------------------------
// GitHub connection status (read-only metadata; never a fake count)
// ---------------------------------------------------------------------------------------------

export interface GitHubStatusView {
  state: GitHubConnection['state'] | 'UNKNOWN';
  /** Short badge text. */
  badgeLabel: string;
  /** Main status sentence. */
  headline: string;
  detail: string;
  actionLabel: string;
  tone: 'success' | 'attention' | 'neutral';
}

/**
 * Honest GitHub status derived only from the real non-secret connection metadata. No PR /
 * Issue counts are invented; the GitHub page remains the place for synced data.
 */
export function summarizeGitHubConnection(connection: GitHubConnection): GitHubStatusView {
  switch (connection.state) {
    case 'CONNECTED':
      return {
        state: 'CONNECTED',
        badgeLabel: '已连接',
        headline: 'GitHub 已连接',
        detail: '可在 GitHub 页面查看只读同步的仓库、Pull Request 与 Issue。',
        actionLabel: '查看 GitHub',
        tone: 'success',
      };
    case 'REAUTH_REQUIRED':
      return {
        state: 'REAUTH_REQUIRED',
        badgeLabel: '需要重新授权',
        headline: 'GitHub 需要重新授权',
        detail: connection.lastError?.message ?? 'GitHub 授权已失效；已有历史快照不会删除。',
        actionLabel: '前往 GitHub 重新授权',
        tone: 'attention',
      };
    case 'DISCONNECTED':
      return {
        state: 'DISCONNECTED',
        badgeLabel: '未连接',
        headline: 'GitHub 尚未连接',
        detail: '连接后可只读同步所选仓库、Pull Request 与 Issue。',
        actionLabel: '前往 GitHub 连接',
        tone: 'neutral',
      };
    default:
      return {
        state: 'UNKNOWN',
        badgeLabel: '状态未知',
        headline: 'GitHub 连接状态未知',
        detail: '无法识别当前连接状态；请前往 GitHub 页面查看真实状态。',
        actionLabel: '查看 GitHub',
        tone: 'neutral',
      };
  }
}
