import type { Project } from '../api';

export type ProjectAliasResolution =
  | { state: 'resolved'; rootId: string; root: Project; chain: Project[] }
  | { state: 'missing'; rootId: string; root: null; chain: Project[]; missingId: string }
  | { state: 'cycle'; rootId: string; root: null; chain: Project[]; cycleAt: string };

/**
 * Follows the raw `mergedIntoProjectId` pointers to the final root. Missing links and cycles
 * are reported conservatively (never throw) so a damaged alias chain cannot crash the UI.
 */
export function resolveProjectAlias(
  projects: readonly Project[],
  projectId: string,
): ProjectAliasResolution {
  const byId = new Map(projects.map((project) => [project.id, project]));
  const chain: Project[] = [];
  const visited = new Set<string>();
  let currentId = projectId;

  while (true) {
    if (visited.has(currentId)) {
      return { state: 'cycle', rootId: currentId, root: null, chain, cycleAt: currentId };
    }
    const current = byId.get(currentId);
    if (!current) {
      return { state: 'missing', rootId: currentId, root: null, chain, missingId: currentId };
    }
    visited.add(currentId);
    chain.push(current);
    if (current.mergedIntoProjectId === null) {
      return { state: 'resolved', rootId: current.id, root: current, chain };
    }
    currentId = current.mergedIntoProjectId;
  }
}

/**
 * The ids that make up the current Project's alias tree: its resolved root plus every Project
 * whose resolved root is that same root. An unresolved chain falls back to only itself.
 */
export function projectAliasTreeIds(projects: readonly Project[], projectId: string): Set<string> {
  const own = resolveProjectAlias(projects, projectId);
  if (own.state !== 'resolved') return new Set([projectId]);
  const ids = new Set<string>([own.rootId]);
  for (const project of projects) {
    const resolved = resolveProjectAlias(projects, project.id);
    if (resolved.state === 'resolved' && resolved.rootId === own.rootId) ids.add(project.id);
  }
  return ids;
}

/** Link target for an alias banner: only a fully resolved root may be linked. */
export function projectAliasLinkTarget(
  projects: readonly Project[],
  project: Project,
): Project | null {
  if (project.mergedIntoProjectId === null) return null;
  const resolved = resolveProjectAlias(projects, project.id);
  return resolved.state === 'resolved' ? resolved.root : null;
}
