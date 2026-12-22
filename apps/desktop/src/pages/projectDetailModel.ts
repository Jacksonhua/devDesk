import type {
  ActivityEvent,
  GitHubRepoMatchInfo,
  Project,
  ProjectPath,
  ProjectRepoGithubMatch,
  RecentCommit,
} from '../api';
import { getActivityVisual } from '../activity/activityPresentation';
import { describeActivityEvent } from './activityFormat';
import { isKnownOccurrenceTime } from './activityModel';
import { describeHead, describeWorkingTree, localTimestamp } from './projectFormat';

/** Result of the asynchronous ProjectRepo → GitHubRepo matching read. */
export type ProjectGithubMatchesState =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; matches: ProjectRepoGithubMatch[] };

/** Result of the asynchronous project ActivityEvent read, already scoped to the alias tree. */
export type ProjectActivityState =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; events: ActivityEvent[] };

export type LocalObservationKind = 'available' | 'last-success' | 'attempt' | 'none';

export interface LocalObservation {
  at: number | null;
  kind: LocalObservationKind;
}

export interface WorkspaceOverview {
  totalPaths: number;
  gitWorktrees: number;
  nonGitRoots: number;
  availablePaths: number;
  unavailablePaths: number;
}

export interface GitOverview {
  totalGitWorktrees: number;
  availableGitWorktrees: number;
  selectedPath: ProjectPath | null;
  branchLabel: string | null;
  clean: boolean | null;
  workingTreeSummary: string | null;
  recentCommit: RecentCommit | null;
}

export interface GithubOverview {
  linkedRepositoryCount: number;
  publicCount: number;
  privateCount: number;
  linkedRepositoryIds: string[];
  pendingProjectRepoCount: number;
  pendingGithubMatchCount: number;
  remoteCandidateCount: number;
}

export interface ActivityOverview {
  latest: ActivityEvent | null;
  kindLabel: string;
  headline: string | null;
  timeLabel: string | null;
  timeKnown: boolean;
  count: number;
}

function maxFinite(values: Array<number | null | undefined>): number | null {
  let best: number | null = null;
  for (const value of values) {
    if (typeof value !== 'number' || !Number.isFinite(value)) continue;
    if (best === null || value > best) best = value;
  }
  return best;
}

/** The last path segment is only a display label; the full canonical path stays authoritative. */
export function projectPathDisplayName(rootPath: string): string {
  const trimmed = rootPath.replace(/[\\/]+$/, '');
  const parts = trimmed.split(/[\\/]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : rootPath;
}

/**
 * A readable "latest observation" without equating an access attempt with a successful
 * observation. Available paths win; retained unavailable snapshots are labelled separately.
 */
export function latestLocalObservation(project: Project): LocalObservation {
  let available: number | null = null;
  let lastSuccess: number | null = null;
  let attempt: number | null = null;
  for (const path of project.paths) {
    const times = [path.lastScannedAt, path.lastVerifiedAt, path.snapshot?.observedAt ?? null];
    attempt = maxFinite([attempt, ...times]);
    if (path.snapshot !== null) {
      lastSuccess = maxFinite([lastSuccess, path.snapshot.observedAt]);
    }
    if (path.availability === 'available') {
      available = maxFinite([available, ...times]);
    }
  }
  if (available !== null) return { at: available, kind: 'available' };
  if (lastSuccess !== null) return { at: lastSuccess, kind: 'last-success' };
  if (attempt !== null) return { at: attempt, kind: 'attempt' };
  return { at: null, kind: 'none' };
}

/** Prefer the configured primary path; tie-break deterministically by newest observation. */
export function choosePrimaryGitWorktree(project: Project): ProjectPath | null {
  const candidates = project.paths.filter(
    (path) =>
      path.kind === 'git' && path.availability === 'available' && path.snapshot !== null,
  );
  candidates.sort((left, right) => {
    const primary = Number(right.isPrimary) - Number(left.isPrimary);
    if (primary !== 0) return primary;
    const observed =
      (right.snapshot?.observedAt ?? 0) - (left.snapshot?.observedAt ?? 0);
    if (observed !== 0) return observed;
    return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
  });
  return candidates[0] ?? null;
}

export function summarizeWorkspaces(project: Project): WorkspaceOverview {
  const gitWorktrees = project.paths.filter((path) => path.kind === 'git').length;
  const availablePaths = project.paths.filter(
    (path) => path.availability === 'available',
  ).length;
  return {
    totalPaths: project.paths.length,
    gitWorktrees,
    nonGitRoots: project.paths.length - gitWorktrees,
    availablePaths,
    unavailablePaths: project.paths.length - availablePaths,
  };
}

export function summarizeGit(project: Project): GitOverview {
  const gitPaths = project.paths.filter((path) => path.kind === 'git');
  const availableGitWorktrees = gitPaths.filter(
    (path) => path.availability === 'available' && path.snapshot !== null,
  ).length;
  const selectedPath = choosePrimaryGitWorktree(project);
  const snapshot = selectedPath?.snapshot ?? null;
  return {
    totalGitWorktrees: gitPaths.length,
    availableGitWorktrees,
    selectedPath,
    branchLabel: snapshot === null ? null : describeHead(snapshot.head),
    clean: snapshot === null ? null : snapshot.workingTree.clean,
    workingTreeSummary:
      snapshot === null ? null : describeWorkingTree(snapshot.workingTree),
    recentCommit: snapshot?.recentCommit ?? null,
  };
}

/**
 * GitHubRepo matches are confirmed per ProjectRepo. The overview counts distinct stable
 * GitHub repository IDs, while pending ProjectRepo associations are reported separately.
 */
export function summarizeGithub(
  project: Project,
  matches: ProjectRepoGithubMatch[],
): GithubOverview {
  const linked = new Map<string, GitHubRepoMatchInfo>();
  const confirmedProjectRepoIds = new Set<string>();
  let pendingGithubMatchCount = 0;
  for (const match of matches) {
    if (match.state === 'CONFIRMED' && match.linkedRepo) {
      confirmedProjectRepoIds.add(match.projectRepoId);
      if (!linked.has(match.linkedRepo.repositoryId)) {
        linked.set(match.linkedRepo.repositoryId, match.linkedRepo);
      }
    } else if (match.state === 'CANDIDATES') {
      pendingGithubMatchCount += 1;
    }
  }
  const repos = [...linked.values()];
  return {
    linkedRepositoryCount: repos.length,
    publicCount: repos.filter((repo) => !repo.private).length,
    privateCount: repos.filter((repo) => repo.private).length,
    linkedRepositoryIds: [...linked.keys()].sort(),
    pendingProjectRepoCount: project.repos.filter(
      (repo) => !confirmedProjectRepoIds.has(repo.id),
    ).length,
    pendingGithubMatchCount,
    remoteCandidateCount: project.repoCandidates.filter((candidate) => !candidate.confirmed)
      .length,
  };
}

/** Pick the newest known occurrence; only when none exists fall back to the newest detection. */
export function summarizeActivity(events: ActivityEvent[]): ActivityOverview {
  let latestKnown: ActivityEvent | null = null;
  let latestUnknown: ActivityEvent | null = null;
  for (const event of events) {
    if (isKnownOccurrenceTime(event.occurredAt)) {
      if (
        latestKnown === null ||
        event.occurredAt > (latestKnown.occurredAt as number) ||
        (event.occurredAt === latestKnown.occurredAt && event.collectedAt > latestKnown.collectedAt)
      ) {
        latestKnown = event;
      }
    } else if (latestUnknown === null || event.collectedAt > latestUnknown.collectedAt) {
      latestUnknown = event;
    }
  }
  const latest = latestKnown ?? latestUnknown;
  if (latest === null) {
    return { latest: null, kindLabel: '', headline: null, timeLabel: null, timeKnown: false, count: 0 };
  }
  const known = latestKnown !== null;
  const visual = getActivityVisual(latest);
  return {
    latest,
    kindLabel: visual.kindLabel,
    headline: describeActivityEvent(latest).headline,
    timeLabel: known ? localTimestamp(latest.occurredAt as number) : '发生时间未知',
    timeKnown: known,
    count: events.length,
  };
}

/** Compact GitHub association wording for the Header and Overview card. */
export function githubAssociationLabel(
  project: Project,
  state: ProjectGithubMatchesState,
): string {
  const remoteCandidateCount = project.repoCandidates.filter(
    (candidate) => !candidate.confirmed,
  ).length;
  if (project.repos.length === 0) {
    return remoteCandidateCount > 0
      ? `GitHub ${remoteCandidateCount} 个 remote 候选待确认`
      : 'GitHub 尚未关联';
  }
  if (state.kind === 'loading') return 'GitHub 关联核对中…';
  if (state.kind === 'error') return 'GitHub 关联状态未知';
  const summary = summarizeGithub(project, state.matches);
  if (summary.linkedRepositoryCount > 0) {
    return `GitHub 已关联 ${summary.linkedRepositoryCount} 个仓库`;
  }
  if (summary.pendingProjectRepoCount > 0 || summary.pendingGithubMatchCount > 0) {
    return `GitHub ${Math.max(summary.pendingProjectRepoCount, summary.pendingGithubMatchCount)} 个关联待确认`;
  }
  if (summary.remoteCandidateCount > 0) {
    return `GitHub ${summary.remoteCandidateCount} 个 remote 候选待确认`;
  }
  return 'GitHub 尚未关联';
}

export function observationLabel(kind: LocalObservationKind): string {
  switch (kind) {
    case 'available':
      return '最近本地观察';
    case 'last-success':
      return '上次成功观察';
    case 'attempt':
      return '最近验证尝试';
    case 'none':
      return '尚未观察';
  }
}
