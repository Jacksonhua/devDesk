import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type {
  DesktopApi,
  GitHubRepo,
  GitHubRepositoryCatalog,
  GitHubSyncRepository,
  Project,
  ProjectRepo,
  ProjectRepoGithubMatch,
} from '../api';
import {
  deriveProjectGitHubGuide,
  githubGuideIssueFromUnknown,
  isGitHubAuthInvalidIssue,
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
  | 'reload'
  | 'recheck'
  | 'confirm-candidates'
  | 'auto-add'
  | 'auto-sync'
  | 'auto-link';

export interface ProjectGitHubGuidePending {
  kind: ProjectGitHubGuidePendingKind;
  projectId: string;
  repoId: string;
}

export interface ProjectGitHubGuideController {
  state: ProjectGitHubGuidesState;
  pending: ProjectGitHubGuidePending | null;
  /** Transient failure of an automatic read, keyed by ProjectRepo id. */
  readFailures: Readonly<Record<string, GitHubGuideIssue>>;
  errorFor: (projectId: string, repoId: string) => GitHubGuideIssue | null;
  clearError: (projectId: string, repoId: string) => void;
  reload: () => Promise<void>;
  recheck: (projectId: string, repoId: string) => Promise<void>;
  confirmCandidate: (
    projectId: string,
    repoId: string,
    githubRepositoryId: string,
  ) => Promise<boolean>;
}

interface GuideTarget {
  projectId: string;
  repoId: string;
  repo: ProjectRepo;
}

function errorKey(projectId: string, repoId: string): string {
  return `${projectId}:${repoId}`;
}

function sameFailures(
  left: Readonly<Record<string, GitHubGuideIssue>>,
  right: Readonly<Record<string, GitHubGuideIssue>>,
): boolean {
  const leftKeys = Object.keys(left);
  if (leftKeys.length !== Object.keys(right).length) return false;
  return leftKeys.every((key) => left[key] === right[key]);
}

/**
 * Loads existing read-only GitHub views once for the Projects page and automatically
 * continues only the steps that are already authorized: add the repository to DevDesk's
 * local reading list, read its metadata, then link a single candidate. It never expands
 * GitHub App access and never calls a GitHub write API. Failures stop the chain and wait
 * for one explicit retry; a window focus return performs a read-only re-check.
 */
export function useProjectGitHubGuides(
  api: DesktopApi,
  projects: readonly Project[],
): ProjectGitHubGuideController {
  const targets = useMemo<GuideTarget[]>(
    () =>
      projects.flatMap((project) =>
        project.repos
          .filter(isGitHubProjectRepo)
          .map((repo) => ({ projectId: project.id, repoId: repo.id, repo })),
      ),
    [projects],
  );
  // A layout key keeps the effect tied to the set of eligible associations, not to every
  // new array identity or unrelated Projects-page state.
  const layoutKey = targets
    .map((target) => `${target.projectId}\u0000${target.repoId}\u0000${target.repo.normalizedRepoUrl}`)
    .join('\u0001');
  const targetsRef = useRef(targets);
  targetsRef.current = targets;
  const requestRef = useRef(0);
  const pendingRef = useRef<ProjectGitHubGuidePending | null>(null);
  const readFailuresRef = useRef<Readonly<Record<string, GitHubGuideIssue>>>({});
  const lastFocusRecheckRef = useRef(0);
  const allLinkedSnapshotRef = useRef<{
    layoutKey: string;
    data: ProjectGitHubGuideData;
  } | null>(null);
  const [state, setState] = useState<ProjectGitHubGuidesState>({ status: 'idle' });
  const [pending, setPending] = useState<ProjectGitHubGuidePending | null>(null);
  const [actionErrors, setActionErrors] = useState<Record<string, GitHubGuideIssue>>({});
  const [readFailures, setReadFailures] = useState<Readonly<Record<string, GitHubGuideIssue>>>({});

  const clearError = useCallback((projectId: string, repoId: string) => {
    const key = errorKey(projectId, repoId);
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
        [errorKey(projectId, repoId)]: issue,
      }));
    },
    [],
  );

  function setReadFailure(repoId: string, issue: GitHubGuideIssue) {
    const next = { ...readFailuresRef.current, [repoId]: issue };
    readFailuresRef.current = next;
    setReadFailures(next);
  }

  function clearReadFailure(repoId: string): void {
    if (!(repoId in readFailuresRef.current)) return;
    const next = { ...readFailuresRef.current };
    delete next[repoId];
    readFailuresRef.current = next;
    setReadFailures(next);
  }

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
        if (connection.state === 'CONNECTED') {
          // A re-authorization completed: auth-invalid failures from the previous
          // permission are stale and must not keep this target on the login step.
          const current = readFailuresRef.current;
          const next = Object.fromEntries(
            Object.entries(current).filter(([, issue]) => !isGitHubAuthInvalidIssue(issue)),
          );
          if (!sameFailures(current, next)) {
            readFailuresRef.current = next;
            setReadFailures(next);
          }
        }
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
            const loadedCatalog: GitHubRepositoryCatalog =
              await api.listGithubAvailableRepositories();
            catalog = { status: 'ready', catalog: loadedCatalog };
          } catch (error) {
            catalog = { status: 'error', error: githubGuideIssueFromUnknown(error) };
          }
        }
        if (request !== requestRef.current) return;

        const data: ProjectGitHubGuideData = {
          connection,
          selected: selected as GitHubSyncRepository[],
          synced: synced as GitHubRepo[],
          matchesByProject: Object.fromEntries(matchEntries),
          catalog,
        };
        const everyTargetLinked =
          currentTargets.length > 0 &&
          currentTargets.every((target) =>
            (data.matchesByProject[target.projectId] ?? []).some(
              (match) =>
                match.projectRepoId === target.repoId && match.state === 'CONFIRMED',
            ),
          );
        // A confirmed external link is durable. Keep the last known link-only view so a
        // failed GitHub recheck never replaces it with a permission/reading state.
        allLinkedSnapshotRef.current = everyTargetLinked ? { layoutKey, data } : null;
        setState({ status: 'ready', data });
      } catch (error) {
        if (request !== requestRef.current) return;
        const linked = allLinkedSnapshotRef.current;
        if (linked !== null && linked.layoutKey === layoutKey) {
          setState({ status: 'ready', data: linked.data });
        } else {
          setState({ status: 'error', error: githubGuideIssueFromUnknown(error) });
        }
      }
    },
    [api, layoutKey],
  );

  function beginAction(next: ProjectGitHubGuidePending): boolean {
    if (pendingRef.current !== null) return false;
    pendingRef.current = next;
    setPending(next);
    return true;
  }

  function endAction(): void {
    pendingRef.current = null;
    setPending(null);
  }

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

  useEffect(() => {
    const recheckWhenVisible = () => {
      if (document.visibilityState === 'hidden') return;
      if (pendingRef.current !== null) return;
      // WebView2 may report focus and visibility together; one return to DevDesk is one
      // read-only check, not two back-to-back network calls.
      const now = Date.now();
      if (now - lastFocusRecheckRef.current < 300) return;
      lastFocusRecheckRef.current = now;
      void load(true);
    };
    window.addEventListener('focus', recheckWhenVisible);
    document.addEventListener('visibilitychange', recheckWhenVisible);
    return () => {
      window.removeEventListener('focus', recheckWhenVisible);
      document.removeEventListener('visibilitychange', recheckWhenVisible);
    };
  }, [load]);

  async function reload(): Promise<void> {
    if (pendingRef.current !== null) return;
    await load();
  }

  async function recheck(projectId: string, repoId: string): Promise<void> {
    if (!beginAction({ kind: 'recheck', projectId, repoId })) return;
    clearError(projectId, repoId);
    clearReadFailure(repoId);
    try {
      await load(true);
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
      clearReadFailure(repoId);
      await load(true);
      return true;
    } catch (error) {
      setError(projectId, repoId, githubGuideIssueFromUnknown(error));
      return false;
    } finally {
      endAction();
    }
  }

  async function autoAddToScope(target: GuideTarget, repositoryId: string): Promise<void> {
    if (!beginAction({ kind: 'auto-add', projectId: target.projectId, repoId: target.repoId })) {
      return;
    }
    const repoId = target.repoId;
    try {
      const result = await api.addGithubSyncRepositories([repositoryId]);
      if (!result.selected.some((repository) => repository.repositoryId === repositoryId)) {
        const problem = result.problems[0];
        setReadFailure(repoId, {
          code: problem?.code ?? null,
          message: problem?.message ?? 'DevDesk 还没有把这个 GitHub 仓库加入读取列表，请重试。',
        });
      } else {
        clearReadFailure(repoId);
      }
      await load(true);
    } catch (error) {
      setReadFailure(repoId, githubGuideIssueFromUnknown(error));
    } finally {
      endAction();
    }
  }

  async function autoSyncRepository(target: GuideTarget, repositoryId: string): Promise<void> {
    if (!beginAction({ kind: 'auto-sync', projectId: target.projectId, repoId: target.repoId })) {
      return;
    }
    const repoId = target.repoId;
    try {
      const outcome = await api.syncGithubRepos();
      const synced = outcome.repos.some((repository) => repository.repositoryId === repositoryId);
      if (!synced) {
        const reason = outcome.source.latestSync?.error ?? null;
        const prefix =
          outcome.failed > 0
            ? `读取未完成：${outcome.failed} 个仓库失败。`
            : '读取完成，但这个 GitHub 仓库还没有本地资料。';
        setReadFailure(repoId, {
          code: reason?.code ?? null,
          message: `${prefix}${reason ? ` ${reason.message}` : ''}`,
        });
      } else {
        clearReadFailure(repoId);
      }
      await load(true);
    } catch (error) {
      setReadFailure(repoId, githubGuideIssueFromUnknown(error));
    } finally {
      endAction();
    }
  }

  async function autoLinkSingleCandidate(
    target: GuideTarget,
    githubRepositoryId: string,
  ): Promise<void> {
    if (!beginAction({ kind: 'auto-link', projectId: target.projectId, repoId: target.repoId })) {
      return;
    }
    const repoId = target.repoId;
    try {
      await api.linkProjectRepoGithubRepo(
        target.projectId,
        target.repoId,
        githubRepositoryId,
      );
      clearReadFailure(repoId);
      await load(true);
    } catch (error) {
      setReadFailure(repoId, githubGuideIssueFromUnknown(error));
    } finally {
      endAction();
    }
  }

  // Automatic continuation only advances the already-authorized local steps. It never
  // uses a link to change GitHub App access. A failed read becomes an explicit retry
  // state on the next render and therefore cannot loop.
  useEffect(() => {
    if (state.status !== 'ready' || pendingRef.current !== null) return;
    for (const target of targetsRef.current) {
      if (readFailuresRef.current[target.repoId]) continue;
      const guide = deriveProjectGitHubGuide(target.repo, target.projectId, {
        ...state.data,
        readFailures: readFailuresRef.current,
      });
      if (!guide) continue;
      const step = guide.step;
      if (step.kind === 'add-to-scope') {
        void autoAddToScope(target, step.repositoryId);
        return;
      }
      if (step.kind === 'sync-repository') {
        void autoSyncRepository(target, step.repositoryId);
        return;
      }
      if (step.kind === 'confirm-candidates' && step.candidates.length === 1) {
        void autoLinkSingleCandidate(target, step.candidates[0]!.repositoryId);
        return;
      }
    }
    // Action helpers read the latest refs and state; this effect is intentionally tied to
    // the loaded view, pending action and failure map.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, pending, readFailures]);

  const errorFor = useCallback(
    (projectId: string, repoId: string) =>
      actionErrors[errorKey(projectId, repoId)] ?? null,
    [actionErrors],
  );

  return {
    state,
    pending,
    readFailures,
    errorFor,
    clearError,
    reload,
    recheck,
    confirmCandidate,
  };
}
