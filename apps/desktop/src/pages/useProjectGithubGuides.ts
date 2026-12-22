import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { DesktopApi, Project, ProjectRepoGithubMatch } from '../api';
import {
  githubGuideIssueFromUnknown,
  isGitHubProjectRepo,
  type GitHubCatalogState,
  type GitHubGuideIssue,
  type ProjectGitHubGuideData,
} from './projectGithubGuideModel';

export type ProjectGitHubGuidesState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'error'; error: GitHubGuideIssue }
  | { status: 'ready'; data: ProjectGitHubGuideData };

export type ProjectGitHubGuidePendingKind =
  | 'add-to-scope'
  | 'sync-repository'
  | 'confirm-candidates'
  | 'refresh-catalog'
  | 'reload';

export interface ProjectGitHubGuidePending {
  kind: ProjectGitHubGuidePendingKind;
  projectId: string;
  repoId: string;
}

export interface ProjectGitHubGuideController {
  state: ProjectGitHubGuidesState;
  pending: ProjectGitHubGuidePending | null;
  errorFor: (projectId: string, repoId: string) => GitHubGuideIssue | null;
  clearError: (projectId: string, repoId: string) => void;
  reload: () => Promise<void>;
  refreshCatalog: (projectId: string, repoId: string) => Promise<void>;
  recheck: (projectId: string, repoId: string) => Promise<void>;
  addToScope: (
    projectId: string,
    repoId: string,
    repositoryId: string,
  ) => Promise<boolean>;
  syncRepository: (
    projectId: string,
    repoId: string,
    repositoryId: string,
  ) => Promise<boolean>;
  confirmCandidate: (
    projectId: string,
    repoId: string,
    githubRepositoryId: string,
  ) => Promise<boolean>;
}

function keyFor(projectId: string, repoId: string): string {
  return `${projectId}:${repoId}`;
}

/**
 * Loads the existing read-only GitHub views once for the Projects page and performs only
 * the explicitly clicked mutations. It never chains one mutation after another.
 */
export function useProjectGitHubGuides(
  api: DesktopApi,
  projects: readonly Project[],
): ProjectGitHubGuideController {
  const targets = useMemo(
    () =>
      projects.flatMap((project) =>
        project.repos
          .filter(isGitHubProjectRepo)
          .map((repo) => ({
            projectId: project.id,
            repoId: repo.id,
            normalizedRepoUrl: repo.normalizedRepoUrl,
          })),
      ),
    [projects],
  );
  // A layout key keeps the effect tied to the set of eligible associations, not to every
  // new array identity or to unrelated Projects-page state.
  const layoutKey = targets
    .map((target) => `${target.projectId}\u0000${target.repoId}\u0000${target.normalizedRepoUrl}`)
    .join('\u0001');
  const targetsRef = useRef(targets);
  targetsRef.current = targets;
  const requestRef = useRef(0);
  const pendingRef = useRef<ProjectGitHubGuidePending | null>(null);
  const [state, setState] = useState<ProjectGitHubGuidesState>({ status: 'idle' });
  const [pending, setPending] = useState<ProjectGitHubGuidePending | null>(null);
  const [actionErrors, setActionErrors] = useState<Record<string, GitHubGuideIssue>>({});

  const clearError = useCallback((projectId: string, repoId: string) => {
    const key = keyFor(projectId, repoId);
    setActionErrors((current) => {
      if (!(key in current)) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
  }, []);

  const setError = useCallback(
    (projectId: string, repoId: string, issue: GitHubGuideIssue) => {
      setActionErrors((current) => ({
        ...current,
        [keyFor(projectId, repoId)]: issue,
      }));
    },
    [],
  );

  const load = useCallback(
    async (silent = false): Promise<void> => {
      const request = ++requestRef.current;
      if (!silent) setState({ status: 'loading' });
      const currentTargets = targetsRef.current;
      if (currentTargets.length === 0) {
        setState({ status: 'idle' });
        return;
      }

      try {
        const connection = await api.getGitHubConnection();
        if (request !== requestRef.current) return;
        const selected = await api.listGithubSyncRepositories();
        if (request !== requestRef.current) return;
        const synced = await api.listGithubRepos();
        if (request !== requestRef.current) return;
        const projectIds = [...new Set(currentTargets.map((target) => target.projectId))];
        const matchEntries = await Promise.all(
          projectIds.map(async (projectId) => {
            const matches: ProjectRepoGithubMatch[] =
              await api.listProjectRepoGithubMatches(projectId);
            return [projectId, matches] as const;
          }),
        );
        if (request !== requestRef.current) return;

        let catalog: GitHubCatalogState = { status: 'not-requested' };
        if (connection.state === 'CONNECTED') {
          try {
            const loadedCatalog = await api.listGithubAvailableRepositories();
            catalog = { status: 'ready', catalog: loadedCatalog };
          } catch (error) {
            catalog = { status: 'error', error: githubGuideIssueFromUnknown(error) };
          }
        }
        if (request !== requestRef.current) return;

        setState({
          status: 'ready',
          data: {
            connection,
            selected,
            synced,
            matchesByProject: Object.fromEntries(matchEntries),
            catalog,
          },
        });
      } catch (error) {
        if (request !== requestRef.current) return;
        setState({ status: 'error', error: githubGuideIssueFromUnknown(error) });
      }
    },
    [api, layoutKey],
  );

  useEffect(() => {
    if (pendingRef.current !== null) {
      pendingRef.current = null;
      setPending(null);
    }
    setActionErrors((current) => (Object.keys(current).length === 0 ? current : {}));
    void load();
    return () => {
      requestRef.current += 1;
    };
  }, [load]);

  function beginAction(next: ProjectGitHubGuidePending): boolean {
    if (pendingRef.current !== null) return false;
    pendingRef.current = next;
    setPending(next);
    clearError(next.projectId, next.repoId);
    return true;
  }

  function endAction(): void {
    pendingRef.current = null;
    setPending(null);
  }

  async function reload(): Promise<void> {
    await load();
  }

  async function recheck(projectId: string, repoId: string): Promise<void> {
    if (!beginAction({ kind: 'reload', projectId, repoId })) return;
    try {
      await load(true);
    } finally {
      endAction();
    }
  }

  async function refreshCatalog(projectId: string, repoId: string): Promise<void> {
    if (!beginAction({ kind: 'refresh-catalog', projectId, repoId })) return;
    const request = ++requestRef.current;
    try {
      const catalog = await api.listGithubAvailableRepositories();
      if (request !== requestRef.current) return;
      setState((current) =>
        current.status === 'ready'
          ? {
              ...current,
              data: {
                ...current.data,
                catalog: { status: 'ready', catalog },
              },
            }
          : current,
      );
    } catch (error) {
      if (request !== requestRef.current) return;
      const issue = githubGuideIssueFromUnknown(error);
      setState((current) =>
        current.status === 'ready'
          ? {
              ...current,
              data: {
                ...current.data,
                catalog: { status: 'error', error: issue },
              },
            }
          : current,
      );
    } finally {
      if (request === requestRef.current) endAction();
    }
  }

  async function addToScope(
    projectId: string,
    repoId: string,
    repositoryId: string,
  ): Promise<boolean> {
    if (!beginAction({ kind: 'add-to-scope', projectId, repoId })) return false;
    try {
      const result = await api.addGithubSyncRepositories([repositoryId]);
      if (!result.selected.some((repository) => repository.repositoryId === repositoryId)) {
        const problem = result.problems[0];
        setError(projectId, repoId, {
          code: problem?.code ?? null,
          message: problem?.message ?? '仓库没有加入同步范围，请重试。',
        });
      }
      await load(true);
      return result.selected.some((repository) => repository.repositoryId === repositoryId);
    } catch (error) {
      setError(projectId, repoId, githubGuideIssueFromUnknown(error));
      return false;
    } finally {
      endAction();
    }
  }

  async function syncRepository(
    projectId: string,
    repoId: string,
    repositoryId: string,
  ): Promise<boolean> {
    if (!beginAction({ kind: 'sync-repository', projectId, repoId })) return false;
    try {
      const outcome = await api.syncGithubRepos();
      const synced = outcome.repos.some((repository) => repository.repositoryId === repositoryId);
      if (!synced) {
        const reason = outcome.source.latestSync?.error ?? null;
        const prefix =
          outcome.failed > 0
            ? `同步未完成：${outcome.failed} 个仓库失败。`
            : '同步完成，但这个仓库还没有本地快照。';
        setError(projectId, repoId, {
          code: reason?.code ?? null,
          message: `${prefix}${reason ? ` ${reason.message}` : ''}`,
        });
      }
      await load(true);
      return synced;
    } catch (error) {
      setError(projectId, repoId, githubGuideIssueFromUnknown(error));
      return false;
    } finally {
      endAction();
    }
  }

  async function confirmCandidate(
    projectId: string,
    repoId: string,
    githubRepositoryId: string,
  ): Promise<boolean> {
    if (!beginAction({ kind: 'confirm-candidates', projectId, repoId })) return false;
    try {
      await api.linkProjectRepoGithubRepo(projectId, repoId, githubRepositoryId);
      await load(true);
      return true;
    } catch (error) {
      setError(projectId, repoId, githubGuideIssueFromUnknown(error));
      return false;
    } finally {
      endAction();
    }
  }

  return {
    state,
    pending,
    errorFor: (projectId, repoId) => actionErrors[keyFor(projectId, repoId)] ?? null,
    clearError,
    reload,
    refreshCatalog,
    recheck,
    addToScope,
    syncRepository,
    confirmCandidate,
  };
}
