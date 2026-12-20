import type { ActivityEvent, Project, ProjectPath } from '../api';
import { isKnownOccurrenceTime } from './activityModel';
import { resolveProjectAlias } from './projectAlias';
import { describeHead, shortHash } from './projectFormat';

export type ProjectCardWorkspaceState =
  | 'clean'
  | 'changes'
  | 'conflict'
  | 'unavailable'
  | 'non-git'
  | 'no-snapshot'
  | 'unknown';

export interface ProjectCardModel {
  description: string | null;
  branchLabel: string | null;
  workspaceState: ProjectCardWorkspaceState;
  workspaceLabel: string;
  /** Latest known content evidence: ActivityEvent.occurredAt or recentCommit.committedAt. */
  activityAt: number | null;
  archived: boolean;
  alias: boolean;
  aliasRootName: string | null;
}

function compareSummaryPaths(a: ProjectPath, b: ProjectPath): number {
  const primary = Number(b.isPrimary) - Number(a.isPrimary);
  if (primary !== 0) return primary;

  const observedA = a.snapshot?.observedAt ?? Number.NEGATIVE_INFINITY;
  const observedB = b.snapshot?.observedAt ?? Number.NEGATIVE_INFINITY;
  if (observedA !== observedB) return observedB - observedA;
  return a.id.localeCompare(b.id);
}

/**
 * Pick the worktree whose evidence best represents the Project:
 * 1. an available Git worktree with a snapshot (primary first),
 * 2. otherwise a Git snapshot retained from a now-unavailable path,
 * 3. otherwise an available non-Git path, then any remaining path.
 */
function chooseSummaryPath(project: Project): ProjectPath | null {
  const paths = [...project.paths];
  const availableGit = paths
    .filter((path) => path.kind === 'git' && path.snapshot !== null && path.availability === 'available')
    .sort(compareSummaryPaths);
  if (availableGit.length > 0) return availableGit[0];

  const observedGit = paths
    .filter((path) => path.kind === 'git' && path.snapshot !== null)
    .sort(compareSummaryPaths);
  if (observedGit.length > 0) return observedGit[0];

  const availableNonGit = paths
    .filter((path) => path.kind === 'nonGit' && path.availability === 'available')
    .sort(compareSummaryPaths);
  if (availableNonGit.length > 0) return availableNonGit[0];

  return paths.sort(compareSummaryPaths)[0] ?? null;
}

function branchLabelFor(path: ProjectPath | null): string | null {
  if (path === null || path.kind !== 'git' || path.snapshot === null) return null;
  const { head } = path.snapshot;
  if (head.kind === 'detached') return `分离 HEAD @ ${shortHash(head.oid)}`;
  return describeHead(head);
}

function workspaceFor(path: ProjectPath | null): {
  state: ProjectCardWorkspaceState;
  label: string;
} {
  if (path === null) return { state: 'no-snapshot', label: '尚无 Git 观察' };
  if (path.availability === 'unavailable') return { state: 'unavailable', label: '暂不可访问' };
  if (path.kind === 'nonGit') return { state: 'non-git', label: '非 Git 目录' };
  if (path.snapshot === null) return { state: 'no-snapshot', label: '尚无 Git 观察' };

  const tree = path.snapshot.workingTree;
  if (tree.conflicted > 0) return { state: 'conflict', label: '有冲突' };
  if (tree.clean) return { state: 'clean', label: '干净' };
  if (tree.staged > 0 || tree.modified > 0 || tree.untracked > 0) {
    return { state: 'changes', label: '有未提交变更' };
  }
  return { state: 'unknown', label: '状态待确认' };
}

/**
 * Activity activity events roll up the alias tree for a keeper. An archived alias itself
 * shows only its own attributed events so a keeper's unrelated activity is not mislabeled.
 */
function activityScopeIds(project: Project, projects: readonly Project[]): Set<string> {
  if (project.mergedIntoProjectId !== null) return new Set([project.id]);
  const own = resolveProjectAlias(projects, project.id);
  if (own.state !== 'resolved') return new Set([project.id]);

  const ids = new Set<string>([project.id]);
  for (const candidate of projects) {
    const resolved = resolveProjectAlias(projects, candidate.id);
    if (resolved.state === 'resolved' && resolved.rootId === own.rootId) ids.add(candidate.id);
  }
  return ids;
}

function latestActivityAt(
  project: Project,
  projects: readonly Project[],
  events: readonly ActivityEvent[],
): number | null {
  const scopeIds = activityScopeIds(project, projects);
  let latest: number | null = null;

  for (const event of events) {
    if (event.projectId === null || !scopeIds.has(event.projectId)) continue;
    if (!isKnownOccurrenceTime(event.occurredAt)) continue;
    if (latest === null || event.occurredAt > latest) latest = event.occurredAt;
  }

  for (const path of project.paths) {
    const committedAt = path.snapshot?.recentCommit?.committedAt;
    if (!isKnownOccurrenceTime(committedAt)) continue;
    if (latest === null || committedAt > latest) latest = committedAt;
  }

  return latest;
}

export function buildProjectCardModel(
  project: Project,
  projects: readonly Project[],
  events: readonly ActivityEvent[],
): ProjectCardModel {
  const path = chooseSummaryPath(project);
  const workspace = workspaceFor(path);
  const alias = project.mergedIntoProjectId !== null;
  const aliasResolution = alias ? resolveProjectAlias(projects, project.id) : null;
  const description = project.description?.trim() ?? '';

  return {
    description: description.length > 0 ? description : null,
    branchLabel: branchLabelFor(path),
    workspaceState: workspace.state,
    workspaceLabel: workspace.label,
    activityAt: latestActivityAt(project, projects, events),
    archived: project.status === 'archived',
    alias,
    aliasRootName: aliasResolution?.state === 'resolved' ? aliasResolution.root.name : null,
  };
}
