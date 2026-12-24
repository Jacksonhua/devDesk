import { useEffect, useRef, useState } from 'react';

import {
  errorMessage,
  type DesktopApi,
  type GitHubConnection,
  type GitHubRepo,
  type GitHubSyncRepository,
  type Source,
} from '../api';
import { findGithubSource } from './sourceFormat';
import { useAfterAutoRefresh } from '../autoRefresh';

export interface GitHubReposState {
  repos: GitHubRepo[] | null;
  source: Source | null;
  /** Non-secret connection metadata (state/expiry); null while loading or unreadable. */
  connection: GitHubConnection | null;
  connectionError: string | null;
  /** Repositories in the user's sync scope; drives honest "selected but not synced" states. */
  selectedRepos: GitHubSyncRepository[] | null;
  selectedReposError: string | null;
  loading: boolean;
  loadError: string | null;
  sourceError: string | null;
  busy: boolean;
  actionError: string | null;
  notice: string | null;
  /** Explicit retry/reload; ignored while a sync owns the state. */
  reload: () => Promise<void>;
  /** Syncs the selected scope, or performs one bounded reload after a sync error. */
  sync: () => Promise<void>;
}

/**
 * State for the GitHub repository list. Every async operation claims a generation:
 * only the newest operation may commit state, so a slow earlier load can never
 * overwrite a newer sync outcome, retry result or error reload.
 */
export function useGithubRepos(api: DesktopApi): GitHubReposState {
  const [repos, setRepos] = useState<GitHubRepo[] | null>(null);
  const [source, setSource] = useState<Source | null>(null);
  const [connection, setConnection] = useState<GitHubConnection | null>(null);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [selectedRepos, setSelectedRepos] = useState<GitHubSyncRepository[] | null>(null);
  const [selectedReposError, setSelectedReposError] = useState<string | null>(null);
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
      setConnectionError(null);
      setSelectedReposError(null);
    }
    const [reposResult, sourcesResult, connectionResult, selectedResult] = await Promise.allSettled([
      api.listGithubRepos(),
      api.listSources(),
      api.getGitHubConnection(),
      api.listGithubSyncRepositories(),
    ]);
    if (!mountedRef.current || token !== generationRef.current) return;
    if (reposResult.status === 'fulfilled') {
      setRepos(reposResult.value);
    } else {
      setLoadError(errorMessage(reposResult.reason));
    }
    if (sourcesResult.status === 'fulfilled') {
      setSource(findGithubSource(sourcesResult.value));
    } else {
      setSourceError(errorMessage(sourcesResult.reason));
    }
    if (connectionResult.status === 'fulfilled') {
      setConnection(connectionResult.value);
    } else {
      setConnectionError(errorMessage(connectionResult.reason));
    }
    if (selectedResult.status === 'fulfilled') {
      setSelectedRepos(selectedResult.value);
    } else {
      setSelectedReposError(errorMessage(selectedResult.reason));
    }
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
      const outcome = await api.syncGithubRepos();
      if (!mountedRef.current || token !== generationRef.current) return;
      setRepos(outcome.repos);
      setSource(outcome.source);
      setLoadError(null);
      setSourceError(null);
      setLoading(false);
      setNotice(
        outcome.failed > 0
          ? `已同步 ${outcome.refreshed} 个仓库，${outcome.failed} 个失败。`
          : `已同步 ${outcome.refreshed} 个仓库。`,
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
    repos,
    source,
    connection,
    connectionError,
    selectedRepos,
    selectedReposError,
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
