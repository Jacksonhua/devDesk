import { useEffect, useRef, useState } from 'react';

import {
  errorMessage,
  type DesktopApi,
  type GitHubConnection,
  type GitHubPullRequestsView,
  type Source,
} from '../api';
import { findGithubSource } from './sourceFormat';
import { useAfterAutoRefresh } from '../autoRefresh';

export interface GitHubPullRequestsState {
  view: GitHubPullRequestsView | null;
  source: Source | null;
  /** Non-secret connection state for honest first-run / disconnected empty states. */
  connection: GitHubConnection | null;
  loading: boolean;
  loadError: string | null;
  sourceError: string | null;
  busy: boolean;
  actionError: string | null;
  notice: string | null;
  /** Explicit retry/reload; ignored while a sync owns the state. */
  reload: () => Promise<void>;
  /** Syncs PRs, or performs one bounded reload after a sync error. */
  sync: () => Promise<void>;
}

/**
 * State for the GitHub Pull Request list. Every async operation claims a generation:
 * only the newest operation may commit state, so a slow earlier load can never overwrite
 * a newer sync outcome, retry result or error reload.
 */
export function useGithubPullRequests(api: DesktopApi): GitHubPullRequestsState {
  const [view, setView] = useState<GitHubPullRequestsView | null>(null);
  const [source, setSource] = useState<Source | null>(null);
  const [connection, setConnection] = useState<GitHubConnection | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const generationRef = useRef(0);
  const mountedRef = useRef(true);
  const syncInFlightRef = useRef(false);

  async function runLoad(silent = false) {
    const token = ++generationRef.current;
    if (!silent) {
      setLoading(true);
      setLoadError(null);
      setSourceError(null);
    }
    const [viewResult, sourcesResult, connectionResult] = await Promise.allSettled([
      api.listGithubPullRequests(),
      api.listSources(),
      Promise.resolve().then(() => api.getGitHubConnection()),
    ]);
    if (!mountedRef.current || token !== generationRef.current) return;
    if (viewResult.status === 'fulfilled') {
      setView(viewResult.value);
    } else {
      setLoadError(errorMessage(viewResult.reason));
    }
    if (sourcesResult.status === 'fulfilled') {
      setSource(findGithubSource(sourcesResult.value));
    } else {
      setSourceError(errorMessage(sourcesResult.reason));
    }
    setConnection(connectionResult.status === 'fulfilled' ? connectionResult.value : null);
    setLoading(false);
  }

  async function reload() {
    // A sync owns the state while it is in flight, including its bounded error reload.
    if (syncInFlightRef.current) return;
    await runLoad();
  }

  async function sync() {
    // Guard with a ref so rapid clicks before the next render cannot start two syncs.
    if (syncInFlightRef.current) return;
    syncInFlightRef.current = true;
    // A sync outcome is newer than any earlier pending load; invalidate those loads.
    const token = ++generationRef.current;
    setBusy(true);
    setLoading(false);
    setActionError(null);
    setNotice(null);
    try {
      const outcome = await api.syncGithubPullRequests();
      if (!mountedRef.current || token !== generationRef.current) return;
      setView(outcome.view);
      setSource(outcome.source);
      setLoadError(null);
      setSourceError(null);
      setLoading(false);
      setNotice(
        outcome.failedPages > 0
          ? `已刷新 ${outcome.refreshedPages} 页 Pull Requests，${outcome.failedPages} 页未覆盖。`
          : `已刷新 ${outcome.refreshedPages} 页 Pull Requests。`,
      );
    } catch (error) {
      if (!mountedRef.current || token !== generationRef.current) return;
      setActionError(errorMessage(error));
      // Exactly one bounded reload after a failed sync (for example 401 or no active
      // targets); never an automatic retry loop. runLoad() claims a new generation, so
      // an older pending load can never overwrite these diagnostics or the reload result.
      // Existing data stays visible while reloading.
      await runLoad();
    } finally {
      syncInFlightRef.current = false;
      if (mountedRef.current) setBusy(false);
    }
  }

  useEffect(() => {
    mountedRef.current = true;
    void runLoad();
    return () => {
      mountedRef.current = false;
      // Invalidate any pending result from this mount / API instance.
      generationRef.current += 1;
    };
    // The API object is the IPC boundary for this mount; explicit retries call reload().
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);

  useAfterAutoRefresh(() => {
    void runLoad(true);
  });

  return {
    view,
    source,
    connection,
    loading,
    loadError,
    sourceError,
    busy,
    actionError,
    notice,
    reload,
    sync,
  };
}
