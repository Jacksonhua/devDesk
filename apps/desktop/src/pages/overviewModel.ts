import type {
  ActivityEvent,
  AgentProvider,
  AgentSession,
  GitHubConnection,
  ProjectPath,
  Project,
  RecentCommit,
  Task,
  TaskPriority,
} from '../api';
import { resolveProjectAlias } from './projectAlias';
import {
  compareKnownActivityEvents,
  compareUnknownActivityEvents,
  isKnownOccurrenceTime,
  localDateKey,
} from './activityModel';
import { describeHead, describeWorkingTree, shortHash } from './projectFormat';

/**
 * Pure read model for the 0012 Overview (Dashboard).
 *
 * Nothing here reads SQLite or invents data: every input is the exact typed result of an
 * existing read-only desktop API (`listProjects` / `listTasks` / `listActivityEvents` /
 * `getGitHubConnection`). All functions are pure and never mutate their inputs.
 */

/** At most this many active + available confirmed Projects with real evidence are shown. */
export const RECENT_PROJECT_LIMIT = 4;
/** At most this many unfinished “today” Tasks are listed. */
export const TODAY_TASK_LIMIT = 3;
/** At most this many known-occurrence Activity events are shown in the compact summary. */
export const RECENT_ACTIVITY_LIMIT = 5;
/** Unknown-occurrence observations are kept separate and capped independently. */
export const UNKNOWN_ACTIVITY_LIMIT = 3;
/** Tie order for equal evidence timestamps: content evidence before plain observation. */
const EVIDENCE_KIND_ORDER: ProjectEvidenceKind[] = ['commit', 'activity', 'observation'];

/** At most this many recent Agent sessions are shown in the compact Overview AI Coding block. */
export const RECENT_AGENT_SESSION_LIMIT = 3;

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

export interface ProjectWorkspaceSummary {
  /** Whether the selected available path is a Git worktree or a confirmed non-Git folder. */
  pathKind: ProjectPath['kind'];
  /** Real branch label for the selected Git worktree; null for non-Git or no snapshot. */
  branchLabel: string | null;
  /** Human-readable coarse working-tree state; null for non-Git or no snapshot. */
  workingTreeLabel: string | null;
  workingTreeState: 'clean' | 'changes' | 'conflicted' | 'unknown' | null;
  /** More detailed porcelain counts, kept for a tooltip rather than repeated in the row. */
  workingTreeDetail: string | null;
  /** Observation time of the selected worktree snapshot, if any. */
  observedAt: number | null;
  /** Number of available Git worktrees belonging to this Project. */
  gitWorktreeCount: number;
}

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
  /** Branch and working-tree evidence from the selected available worktree. */
  workspace: ProjectWorkspaceSummary;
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

function chooseWorkspacePath(project: Project): ProjectPath | null {
  const candidates = project.paths.filter(
    (path) => path.availability === 'available' && path.kind === 'git' && path.snapshot !== null,
  );
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => {
    const primary = Number(b.isPrimary) - Number(a.isPrimary);
    if (primary !== 0) return primary;
    const observed =
      (b.snapshot?.observedAt ?? 0) - (a.snapshot?.observedAt ?? 0);
    if (observed !== 0) return observed;
    return compareText(a.id, b.id);
  });
  return candidates[0];
}

function buildWorkspaceSummary(project: Project): ProjectWorkspaceSummary {
  const availablePaths = project.paths.filter((path) => path.availability === 'available');
  const gitWorktreeCount = availablePaths.filter((path) => path.kind === 'git').length;
  const path = chooseWorkspacePath(project);
  if (path === null || path.snapshot === null) {
    return {
      pathKind: gitWorktreeCount > 0 ? 'git' : 'nonGit',
      branchLabel: null,
      workingTreeLabel: null,
      workingTreeState: null,
      workingTreeDetail: null,
      observedAt: null,
      gitWorktreeCount,
    };
  }

  const { head, workingTree, observedAt } = path.snapshot;
  let branchLabel = describeHead(head);
  if (head.kind === 'detached') {
    branchLabel = `分离 HEAD @ ${shortHash(head.oid)}`;
  }
  const conflicted = workingTree.conflicted > 0;
  const changes =
    workingTree.staged > 0 || workingTree.modified > 0 || workingTree.untracked > 0;
  const workingTreeState = conflicted
    ? 'conflicted'
    : workingTree.clean
      ? 'clean'
      : changes
        ? 'changes'
        : 'unknown';
  const workingTreeLabel =
    workingTreeState === 'clean'
      ? '干净'
      : workingTreeState === 'conflicted'
        ? '有冲突'
        : workingTreeState === 'changes'
          ? '有未提交变更'
          : '状态待确认';
  return {
    pathKind: 'git',
    branchLabel,
    workingTreeLabel,
    workingTreeState,
    workingTreeDetail: describeWorkingTree(workingTree),
    observedAt,
    gitWorktreeCount,
  };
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
  const seenEventIds = new Set<string>();
  const uniqueEvents: ActivityEvent[] = [];
  for (const event of events) {
    if (seenEventIds.has(event.id)) continue;
    seenEventIds.add(event.id);
    uniqueEvents.push(event);
  }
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
    const activity = latestKnownActivityForProject(projects, project.id, uniqueEvents);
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
      workspace: buildWorkspaceSummary(project),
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
// Today Tasks
// ---------------------------------------------------------------------------------------------

export interface TodayTasksView {
  /** Local calendar date key of `nowMs` (`YYYY-MM-DD`). */
  todayKey: string;
  /** Live (not soft-deleted) Tasks — the only Tasks counted anywhere in this view. */
  liveTotal: number;
  /** All live Tasks due today or created today, including finished ones. */
  todayTotal: number;
  /** Unfinished live Tasks due today or created today. */
  openTodayTotal: number;
  /** Deterministically sorted, capped list of today's unfinished Tasks. */
  todayItems: Task[];
  /** Further unfinished today Tasks beyond the cap. */
  moreTodayCount: number;
  hasLiveTasks: boolean;
  hasTodayTasks: boolean;
  hasOpenTodayTasks: boolean;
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
 * - The compact Overview list contains only unfinished (not DONE/CANCELLED) today Tasks.
 *   `todayTotal` still counts finished today Tasks so the visible total is complete and
 *   `openTodayTotal` is the honest unfinished count. There is no all-Task distribution.
 * - Today's list order: due today first; priority URGENT > HIGH > MEDIUM > LOW > unset;
 *   createdAt ascending; id ascending (code unit). Capped at TODAY_TASK_LIMIT (3).
 */
export function buildTodayTasks(tasks: Task[], nowMs: number): TodayTasksView {
  const todayKey = localDateKey(nowMs);
  const live = tasks.filter((task) => task.deletedAt === null);
  const today = live.filter((task) => matchesTodayTask(task, todayKey));
  const openToday = today.filter(isOpenTask);
  openToday.sort((a, b) => {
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
  const todayItems = openToday.slice(0, cap);
  return {
    todayKey,
    liveTotal: live.length,
    todayTotal: today.length,
    openTodayTotal: openToday.length,
    todayItems,
    moreTodayCount: openToday.length - todayItems.length,
    hasLiveTasks: live.length > 0,
    hasTodayTasks: today.length > 0,
    hasOpenTodayTasks: openToday.length > 0,
  };
}

// ---------------------------------------------------------------------------------------------
// Recent Activity summary
// ---------------------------------------------------------------------------------------------

export interface RecentActivityView {
  known: ActivityEvent[];
  unknown: ActivityEvent[];
  /** Known-occurrence rows grouped by local occurrence date, newest date first. */
  days: RecentActivityDay[];
  knownTotal: number;
  unknownTotal: number;
  hiddenKnownCount: number;
  hiddenUnknownCount: number;
}

export interface RecentActivityDay {
  /** Local occurrence date (`YYYY-MM-DD`) for every event in this group. */
  dateKey: string;
  events: ActivityEvent[];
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
  const shownKnown = known.slice(0, knownCap);
  const grouped = new Map<string, ActivityEvent[]>();
  for (const event of shownKnown) {
    const dateKey = localDateKey(event.occurredAt as number);
    const bucket = grouped.get(dateKey);
    if (bucket) bucket.push(event);
    else grouped.set(dateKey, [event]);
  }
  const days: RecentActivityDay[] = [...grouped.keys()]
    .sort()
    .reverse()
    .map((dateKey) => ({ dateKey, events: grouped.get(dateKey) ?? [] }));
  return {
    known: shownKnown,
    unknown: unknown.slice(0, unknownCap),
    days,
    knownTotal: known.length,
    unknownTotal: unknown.length,
    hiddenKnownCount: known.length - Math.min(known.length, knownCap),
    hiddenUnknownCount: unknown.length - Math.min(unknown.length, unknownCap),
  };
}

/**
 * Project attribution shown beside an Activity row. The stored event keeps its original
 * projectId; this only resolves the display name, including 0014 archived-alias chains.
 */
export function resolveActivityProjectLabel(
  projectId: string | null,
  projects: readonly Project[],
): string {
  if (projectId === null) return '未关联项目';
  const direct = projects.find((project) => project.id === projectId);
  if (direct === undefined) return '未知项目';
  if (direct.mergedIntoProjectId !== null) {
    const resolved = resolveProjectAlias([...projects], projectId);
    if (resolved.state === 'resolved') return resolved.root.name;
  }
  return direct.status === 'archived' ? `${direct.name}（已归档）` : direct.name;
}

// ---------------------------------------------------------------------------------------------
// GitHub connection status (read-only metadata; never a fake count)
// ---------------------------------------------------------------------------------------------

export interface RecentAgentSessionItem {
  session: AgentSession;
  providerKey: string;
  providerName: string;
  /** Latest evidence the source supplied for this session's recency. */
  activityAt: number;
}

export interface RecentAgentSessionsView {
  /** Enabled providers' sessions, newest activity first and capped for the compact Overview block. */
  items: RecentAgentSessionItem[];
  /** All sessions from enabled providers before the compact cap. */
  totalCount: number;
  /** Enabled providers represented by the source list, including providers with zero sessions. */
  providerCount: number;
}

/**
 * Build the Overview AI Coding block from the real `listAgents()` read. Disabled providers are
 * excluded; their historical sessions stay available on the Agents page but are not presented as
 * current activity. No title or metric is invented: missing titles are left for the renderer's
 * existing untitled label and recency uses only `lastActivityAt / startedAt / collectedAt`.
 */
export function buildRecentAgentSessions(
  providers: AgentProvider[],
  limit: number = RECENT_AGENT_SESSION_LIMIT,
): RecentAgentSessionsView {
  const enabled = providers.filter((provider) => provider.source.enabled);
  const candidates: RecentAgentSessionItem[] = enabled.flatMap((provider) =>
    provider.sessions.map((session) => ({
      session,
      providerKey: provider.providerKey,
      providerName: provider.displayName,
      activityAt: session.lastActivityAt ?? session.startedAt ?? session.collectedAt,
    })),
  );
  candidates.sort((left, right) => {
    const byTime = right.activityAt - left.activityAt;
    if (byTime !== 0) return byTime;
    const byId = compareText(left.session.id, right.session.id);
    if (byId !== 0) return byId;
    return compareText(left.providerKey, right.providerKey);
  });
  const cap = Number.isFinite(limit) ? Math.max(0, Math.trunc(limit)) : 0;
  return {
    items: candidates.slice(0, cap),
    totalCount: candidates.length,
    providerCount: enabled.length,
  };
}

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
