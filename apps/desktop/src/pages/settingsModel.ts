import type { GitHubRepo, HealthReport, Project, Source } from '../api';
import { buildNeedsAttention } from './needsAttention';
import { findGithubSource, SOURCE_HEALTH_LABEL } from './sourceFormat';

/**
 * Pure Settings read-model helpers. They only classify already-loaded facts;
 * they do not fetch, schedule, or persist anything.
 */

export type SettingsRepoAttentionKind = 'error' | 'stale';

export interface SettingsRepoAttention {
  repo: GitHubRepo;
  kind: SettingsRepoAttentionKind;
  /** Short category shown first, e.g. 采集异常 / 数据过期. */
  label: string;
  /** One-line factual qualifier; details stay on the existing GitHub pages. */
  detail: string;
}

export interface SettingsRepoAttentionView {
  items: SettingsRepoAttention[];
  total: number;
  hiddenCount: number;
  errorCount: number;
  staleCount: number;
}

export const SETTINGS_ATTENTION_REPO_LIMIT = 5;

/**
 * One repository's priority. A failed/partial collection is an actionable
 * collection problem even when the last successful snapshot is still fresh;
 * STALE is the secondary, freshness-only state. UNVERIFIED is ordinary
 * not-yet-collected state and is never an issue.
 */
export function repoAttention(repo: GitHubRepo): SettingsRepoAttention | null {
  if (repo.lastSyncResult === 'FAILED' || repo.lastSyncResult === 'PARTIAL') {
    return {
      repo,
      kind: 'error',
      label: '采集异常',
      detail:
        repo.lastSyncResult === 'FAILED' ? '最近同步失败' : '最近同步部分完成',
    };
  }
  if (repo.freshness === 'STALE') {
    return {
      repo,
      kind: 'stale',
      label: '数据过期',
      detail: '最近成功确认已超过内部 TTL',
    };
  }
  return null;
}

function compareRepos(a: GitHubRepo, b: GitHubRepo): number {
  const as = a.fullName.toLowerCase();
  const bs = b.fullName.toLowerCase();
  if (as !== bs) return as < bs ? -1 : 1;
  if (a.repositoryId === b.repositoryId) return 0;
  return a.repositoryId < b.repositoryId ? -1 : 1;
}

/**
 * Collection errors first, then stale data. The Settings default shows only
 * a bounded number of rows; callers link the remainder to the GitHub page.
 */
export function attentionRepositories(
  repos: readonly GitHubRepo[],
  limit = SETTINGS_ATTENTION_REPO_LIMIT,
): SettingsRepoAttentionView {
  const all = repos
    .map(repoAttention)
    .filter((item): item is SettingsRepoAttention => item !== null)
    .sort((left, right) => {
      if (left.kind !== right.kind) return left.kind === 'error' ? -1 : 1;
      return compareRepos(left.repo, right.repo);
    });
  const safeLimit = Math.max(0, Math.min(limit, SETTINGS_ATTENTION_REPO_LIMIT));
  return {
    items: all.slice(0, safeLimit),
    total: all.length,
    hiddenCount: Math.max(0, all.length - safeLimit),
    errorCount: all.filter((item) => item.kind === 'error').length,
    staleCount: all.filter((item) => item.kind === 'stale').length,
  };
}

/**
 * "已关联项目" counts distinct GitHub repositories explicitly linked to a
 * local Project. Archived projects still hold their associations. This is not
 * the App-authorized repository count and must never be substituted for it.
 */
export function countLinkedGithubRepositories(projects: readonly Project[]): number {
  const linked = new Set<string>();
  for (const project of projects) {
    for (const repo of project.repos) {
      if (repo.provider.toLowerCase() !== 'github') continue;
      const repositoryId = repo.externalRepoId?.trim();
      if (repositoryId) linked.add(repositoryId);
    }
  }
  return linked.size;
}

export type SettingsAlertArea = 'local' | 'github' | 'source';

export interface SettingsAlertItem {
  id: string;
  area: SettingsAlertArea;
  sourceId: string | null;
  title: string;
  targetId: string;
}

export interface SettingsAlertView {
  items: SettingsAlertItem[];
  total: number;
  top: SettingsAlertItem;
}

export interface SettingsAlertInput {
  health: HealthReport | null;
  sources: readonly Source[] | null;
  githubRepos: readonly GitHubRepo[] | null;
}

function repoAlertTitle(repoView: SettingsRepoAttentionView): string {
  if (repoView.errorCount > 0) return 'GitHub 仓库采集异常';
  return 'GitHub 数据已过期';
}

function sourceConditionTitle(sourceName: string, condition: string, health: string): string {
  if (condition === 'health') return `${sourceName} ${health}`;
  if (condition === 'partial-sync') return `${sourceName} 同步部分完成`;
  return `${sourceName} 数据已过期`;
}

/**
 * Settings only needs actionable problems. The canonical Needs Attention
 * source rules supply one highest-priority item per enabled Source (health,
 * PARTIAL sync, then STALE). GitHub's repository rows can add the same
 * actionable evidence when the Source-level freshness is still FRESH. A
 * disabled Source, UNKNOWN health, UNVERIFIED data and normal not-yet-collected
 * state do not produce an alert. Local runtime attention is also included.
 */
export function buildSettingsAlerts(input: SettingsAlertInput): SettingsAlertView | null {
  if (input.sources === null) return null;

  const sourceItems =
    input.sources.length === 0
      ? []
      : buildNeedsAttention(input.sources, [], [], '1970-01-01').sourceItems;
  const githubSource = findGithubSource([...input.sources]);
  const githubRepos = input.githubRepos;
  const githubAttention =
    githubSource !== null && githubSource.enabled && githubRepos !== null
      ? attentionRepositories(githubRepos)
      : null;

  const sourceAlerts: Array<SettingsAlertItem & { priority: number }> = [];
  for (const item of sourceItems) {
    const source = input.sources.find((candidate) => candidate.id === item.sourceId);
    if (!source) continue;
    if (source.sourceType === 'GITHUB') {
      const title =
        item.condition === 'health'
          ? `GitHub 来源${SOURCE_HEALTH_LABEL[source.health.status]}`
          : item.condition === 'partial-sync'
            ? 'GitHub 同步部分完成'
            : repoAlertTitle(
                githubAttention ?? {
                  items: [],
                  total: 0,
                  hiddenCount: 0,
                  errorCount: 0,
                  staleCount: 0,
                },
              );
      sourceAlerts.push({
        id: `source:${source.id}`,
        area: 'github',
        sourceId: source.id,
        title,
        targetId: 'settings-github-section',
        priority: item.condition === 'health' ? 1 : item.condition === 'partial-sync' ? 2 : 3,
      });
      continue;
    }
    sourceAlerts.push({
      id: `source:${source.id}`,
      area: 'source',
      sourceId: source.id,
      title: sourceConditionTitle(
        source.displayName,
        item.condition,
        SOURCE_HEALTH_LABEL[source.health.status],
      ),
      targetId: `settings-source-${source.id}`,
      priority: item.condition === 'health' ? 1 : item.condition === 'partial-sync' ? 2 : 3,
    });
  }

  if (
    githubSource !== null &&
    githubSource.enabled &&
    githubAttention !== null &&
    githubAttention.errorCount > 0 &&
    !sourceAlerts.some((item) => item.area === 'github')
  ) {
    sourceAlerts.push({
      id: `source:${githubSource.id}`,
      area: 'github',
      sourceId: githubSource.id,
      title: repoAlertTitle(githubAttention),
      targetId: 'settings-github-section',
      priority: 2,
    });
  } else if (
    githubSource !== null &&
    githubSource.enabled &&
    githubAttention !== null &&
    githubAttention.staleCount > 0 &&
    !sourceAlerts.some((item) => item.area === 'github')
  ) {
    sourceAlerts.push({
      id: `source:${githubSource.id}`,
      area: 'github',
      sourceId: githubSource.id,
      title: repoAlertTitle(githubAttention),
      targetId: 'settings-github-section',
      priority: 3,
    });
  }

  sourceAlerts.sort(
    (a, b) => a.priority - b.priority || a.id.localeCompare(b.id),
  );

  const items: SettingsAlertItem[] = [];
  if (input.health?.state === 'attention') {
    items.push({
      id: 'local:runtime',
      area: 'local',
      sourceId: null,
      title: '本地运行需要检查',
      targetId: 'settings-local-diagnostics',
    });
  }
  for (const item of sourceAlerts) {
    const { priority: _priority, ...alert } = item;
    items.push(alert);
  }

  if (items.length === 0) return null;
  return { items, total: items.length, top: items[0] };
}
