import { useCallback, useEffect, useRef, useState } from 'react';

import {
  errorMessage,
  type DesktopApi,
  type GitHubIssuesView,
  type GitHubPullRequestsView,
} from '../api';

export type RepoWorkMetric =
  | { kind: 'ready'; openCount: number }
  | { kind: 'unsynced' }
  | { kind: 'error' };

export interface RepoWorkSummary {
  issues: RepoWorkMetric;
  pullRequests: RepoWorkMetric;
  syncedAt: number | null;
}

export type ProjectGithubWorkItemsState =
  | { status: 'idle' }
  | { status: 'loading' }
  | {
      status: 'loaded';
      repositories: Record<string, RepoWorkSummary>;
      error: string | null;
    };

const EMPTY_SUMMARY: RepoWorkSummary = {
  issues: { kind: 'unsynced' },
  pullRequests: { kind: 'unsynced' },
  syncedAt: null,
};

function issueMetric(
  view: GitHubIssuesView | null,
  repositoryId: string,
): RepoWorkMetric {
  if (view === null || view.latestSync === null) return { kind: 'unsynced' };
  return {
    kind: 'ready',
    openCount: view.issues.filter(
      (issue) =>
        issue.repositoryId === repositoryId &&
        issue.state === 'OPEN' &&
        issue.missingAt === null,
    ).length,
  };
}

function pullRequestMetric(
  view: GitHubPullRequestsView | null,
  repositoryId: string,
): RepoWorkMetric {
  if (view === null || view.latestSync === null) return { kind: 'unsynced' };
  return {
    kind: 'ready',
    openCount: view.pullRequests.filter(
      (pullRequest) =>
        pullRequest.repositoryId === repositoryId &&
        pullRequest.state === 'OPEN' &&
        pullRequest.missingAt === null,
    ).length,
  };
}

function latestSyncTime(
  issues: GitHubIssuesView | null,
  pullRequests: GitHubPullRequestsView | null,
): number | null {
  const values = [
    issues?.latestSync?.finishedAt ?? null,
    pullRequests?.latestSync?.finishedAt ?? null,
  ].filter((value): value is number => typeof value === 'number');
  return values.length > 0 ? Math.max(...values) : null;
}

/**
 * Read-only, project-local summary of already synced GitHub Issues / Pull Requests.
 *
 * The existing IPC still exposes global lists. We only read them when there are confirmed
 * repository IDs, filter by stable repositoryId, and never claim that an empty list is
 * synced data unless a latestSync record proves coverage. Missing methods on a reduced test
 * double degrade to "未同步" rather than inventing zeros.
 */
export function useProjectGithubWorkItems(
  api: DesktopApi,
  projectId: string,
  repositoryIdsKey: string,
): {
  state: ProjectGithubWorkItemsState;
  reload: () => void;
} {
  const [state, setState] = useState<ProjectGithubWorkItemsState>({ status: 'idle' });
  const [retryNonce, setRetryNonce] = useState(0);
  const requestRef = useRef(0);

  useEffect(() => {
    const request = ++requestRef.current;
    const repositoryIds = repositoryIdsKey === '' ? [] : repositoryIdsKey.split('|');
    if (repositoryIds.length === 0) {
      setState({ status: 'idle' });
      return undefined;
    }
    const listIssues = (api as Partial<DesktopApi>).listGithubIssues;
    const listPullRequests = (api as Partial<DesktopApi>).listGithubPullRequests;
    if (typeof listIssues !== 'function' || typeof listPullRequests !== 'function') {
      const repositories: Record<string, RepoWorkSummary> = {};
      for (const repositoryId of repositoryIds) {
        repositories[repositoryId] = EMPTY_SUMMARY;
      }
      setState({ status: 'loaded', repositories, error: null });
      return undefined;
    }

    void (async () => {
      setState({ status: 'loading' });
      const [issuesResult, pullRequestsResult] = await Promise.allSettled([
        listIssues.call(api),
        listPullRequests.call(api),
      ]);
      if (request !== requestRef.current) return;
      const issues = issuesResult.status === 'fulfilled' ? issuesResult.value : null;
      const pullRequests =
        pullRequestsResult.status === 'fulfilled' ? pullRequestsResult.value : null;
      const repositories: Record<string, RepoWorkSummary> = {};
      for (const repositoryId of repositoryIds) {
        repositories[repositoryId] = {
          issues:
            issuesResult.status === 'fulfilled'
              ? issueMetric(issues, repositoryId)
              : { kind: 'error' },
          pullRequests:
            pullRequestsResult.status === 'fulfilled'
              ? pullRequestMetric(pullRequests, repositoryId)
              : { kind: 'error' },
          syncedAt: latestSyncTime(issues, pullRequests),
        };
      }
      const errors = [
        issuesResult.status === 'rejected' ? errorMessage(issuesResult.reason) : null,
        pullRequestsResult.status === 'rejected'
          ? errorMessage(pullRequestsResult.reason)
          : null,
      ].filter((message): message is string => message !== null);
      setState({
        status: 'loaded',
        repositories,
        error: errors.length > 0 ? errors.join(' ') : null,
      });
    })();
    return () => {
      requestRef.current += 1;
    };
  }, [api, projectId, repositoryIdsKey, retryNonce]);

  const reload = useCallback(() => {
    setRetryNonce((value) => value + 1);
  }, []);

  return { state, reload };
}
