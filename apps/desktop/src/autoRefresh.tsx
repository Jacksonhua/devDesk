import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useLocation } from 'react-router-dom';

import type { DesktopApi, Source } from './api';
import { StatePanel } from './ui';

/**
 * Scheduler tick. It matches the shortest persisted per-Source cadence; the
 * Source's own `refreshIntervalMs` decides when that Source is actually due.
 */
export const AUTO_REFRESH_INTERVAL_MS = 5 * 60 * 1000;

export type AutoRefreshScope =
  | 'all'
  | 'agents'
  | 'github-repos'
  | 'github-pull-requests'
  | 'github-issues'
  | 'none';

/** Choose only the refreshes relevant to the page being entered. */
export function autoRefreshScopeForPath(pathname: string): AutoRefreshScope {
  const path = pathname.replace(/\/+$/, '') || '/';
  if (path === '/agents') return 'agents';
  if (path === '/tasks') return 'none';
  if (path === '/github') return 'github-repos';
  if (path === '/github/pull-requests' || path.startsWith('/github/pull-requests/')) {
    return 'github-pull-requests';
  }
  if (path === '/github/issues' || path.startsWith('/github/issues/')) {
    return 'github-issues';
  }
  if (path.startsWith('/github/')) return 'github-repos';
  if (
    path === '/overview' ||
    path === '/projects' ||
    path.startsWith('/projects/') ||
    path === '/activity' ||
    path === '/settings'
  ) {
    return 'all';
  }
  // The index/wildcard routes redirect first; do not start a duplicate refresh for them.
  return 'none';
}

function isGithubSource(source: Source): boolean {
  // The backend currently serializes Rust's SCREAMING_SNAKE_CASE `GitHub` variant as
  // `GIT_HUB`; older TS fixtures and the type declaration use `GITHUB`. Recognize the
  // stable source id as well so the automatic refresh never sends a GitHub id to
  // refresh_source (which correctly rejects GitHub-managed sources).
  const sourceType: string = source.sourceType;
  return source.id === 'github' || sourceType === 'GITHUB' || sourceType === 'GIT_HUB';
}

/**
 * Automatic refresh is scheduled from the separately declared refresh cadence,
 * never from TTL. STALE / UNVERIFIED data and a recent failed or partial sync
 * still get an automatic retry; a FRESH Source becomes due when the oldest
 * current confirmation has reached its own `refreshIntervalMs`.
 */
export function sourceNeedsAutoRefresh(source: Source, now = Date.now()): boolean {
  if (source.freshness !== 'FRESH') return true;
  if (source.latestSync !== null && source.latestSync.result !== 'SUCCEEDED') return true;
  const intervalMs =
    source.refreshIntervalMs > 0 ? source.refreshIntervalMs : AUTO_REFRESH_INTERVAL_MS;
  const confirmedAt = source.scopes
    .map((scope) => scope.lastConfirmedAt)
    .filter((value): value is number => value !== null);
  if (confirmedAt.length === 0 && source.lastSuccessAt !== null) {
    confirmedAt.push(source.lastSuccessAt);
  }
  if (confirmedAt.length === 0) return true;
  return confirmedAt.some((value) => now - value >= intervalMs);
}

async function tryRefreshSource(api: DesktopApi, source: Source): Promise<void> {
  try {
    await api.refreshSource(source.id);
  } catch {
    // Automatic refresh is best-effort. The Source records its own real sync result/error,
    // and the next page reload shows that truth without interrupting the user with a modal.
  }
}

async function trySync(api: DesktopApi, action: () => Promise<unknown>): Promise<void> {
  try {
    await action();
  } catch {
    // Same as above: a background sync failure is persisted by the backend when applicable
    // and must never interrupt reading or editing the page.
  }
}

async function githubConnected(api: DesktopApi): Promise<boolean> {
  try {
    return (await api.getGitHubConnection()).state === 'CONNECTED';
  } catch {
    return false;
  }
}

async function syncGithubForScope(
  api: DesktopApi,
  sources: Source[],
  scope: AutoRefreshScope,
  now: number,
): Promise<void> {
  const github = sources.find(isGithubSource);
  if (github === undefined || !github.enabled || !sourceNeedsAutoRefresh(github, now)) return;
  if (!(await githubConnected(api))) return;
  if (scope === 'github-pull-requests' || scope === 'all') {
    await trySync(api, () => api.syncGithubPullRequests());
  }
  if (scope === 'github-issues' || scope === 'all') {
    await trySync(api, () => api.syncGithubIssues());
  }
  if (scope === 'github-repos' || scope === 'all') {
    await trySync(api, () => api.syncGithubRepos());
  }
}

/**
 * Refresh the external data behind one page scope before the page re-reads its local view.
 * Every failure is isolated so one unavailable source cannot block the remaining sources.
 * Fresh, successfully synced sources are skipped; explicit buttons still refresh unconditionally.
 * ProjectScanner is refreshed only after a previous successful scan: a brand-new install
 * without a chosen scan directory must not get a synthetic scan failure just by opening a page.
 *
 * Independent work runs concurrently so opening the app does not wait for every provider in
 * turn. Two chains stay ordered because they share persisted state: Project Scanner first
 * (it can also record a Git batch for the paths it re-validates), then Git; and GitHub
 * Pull Requests -> Issues -> Repositories (the same Source and token refresh path).
 */
export async function refreshDataForScope(
  api: DesktopApi,
  scope: AutoRefreshScope,
): Promise<void> {
  if (scope === 'none') return;
  let sources: Source[];
  try {
    sources = await api.listSources();
  } catch {
    return;
  }
  const now = Date.now();

  if (scope === 'github-repos' || scope === 'github-pull-requests' || scope === 'github-issues') {
    await syncGithubForScope(api, sources, scope, now);
    return;
  }

  const refreshable = sources.filter((source) => {
    if (!source.enabled || isGithubSource(source) || !sourceNeedsAutoRefresh(source, now)) {
      return false;
    }
    if (scope === 'agents' && source.sourceType !== 'AGENT') return false;
    if (source.sourceType === 'PROJECT_SCANNER' && source.lastSuccessAt === null) return false;
    return true;
  });

  if (scope === 'agents') {
    await Promise.all(refreshable.map((source) => tryRefreshSource(api, source)));
    return;
  }

  // scope === 'all'
  const localChain = refreshable.filter(
    (source) => source.sourceType === 'PROJECT_SCANNER' || source.sourceType === 'GIT',
  );
  const agentSources = refreshable.filter((source) => source.sourceType === 'AGENT');
  const remainingSources = refreshable.filter(
    (source) =>
      source.sourceType !== 'PROJECT_SCANNER' &&
      source.sourceType !== 'GIT' &&
      source.sourceType !== 'AGENT',
  );

  await Promise.all([
    (async () => {
      for (const source of localChain) {
        await tryRefreshSource(api, source);
      }
    })(),
    Promise.all(agentSources.map((source) => tryRefreshSource(api, source))),
    (async () => {
      for (const source of remainingSources) {
        await tryRefreshSource(api, source);
      }
    })(),
    syncGithubForScope(api, sources, 'all', now),
  ]);
}

const AutoRefreshRevisionContext = createContext(0);

export function useAutoRefreshRevision(): number {
  return useContext(AutoRefreshRevisionContext);
}

/**
 * Run a page's re-read after the app-level background refresh finishes. Standalone page
 * renders/tests without the provider have revision 0 and therefore never get an extra load.
 */
export function useAfterAutoRefresh(callback: () => void): void {
  const revision = useAutoRefreshRevision();
  const lastRevision = useRef(revision);
  const callbackRef = useRef(callback);
  callbackRef.current = callback;
  useEffect(() => {
    if (lastRevision.current === revision) return;
    lastRevision.current = revision;
    callbackRef.current();
  }, [revision]);
}

/**
 * App-level refresh coordinator. Mounted inside the router so it can react to page entry.
 * It refreshes only the active page's relevant sources, then publishes a revision so that the
 * page re-reads the updated records without showing manual-refresh busy/notice UI.
 *
 * The first refresh-capable route after startup is held behind a loading panel until its
 * refresh settles. Mounting the page first would read yesterday's persisted Source rows and
 * paint stale Needs Attention entries, only to jump to the refreshed state moments later.
 * Refresh failures still release the gate so the page can show the real error/stored state.
 * Later route entries keep the silent refresh: the page renders immediately and re-reads
 * once the revision is published.
 */
export function AutoRefreshProvider({
  api,
  children,
}: {
  api: DesktopApi;
  children: ReactNode;
}) {
  const location = useLocation();
  const [revision, setRevision] = useState(0);
  const [bootReady, setBootReady] = useState(false);
  const apiRef = useRef(api);
  apiRef.current = api;
  const pathRef = useRef(location.pathname);
  pathRef.current = location.pathname;
  const mountedRef = useRef(true);
  const bootReadyRef = useRef(false);
  const runningRef = useRef(false);
  const rerunRef = useRef(false);
  const lastRouteRef = useRef<string | null>(null);
  const startRef = useRef<() => void>(() => undefined);

  startRef.current = () => {
    if (runningRef.current) {
      rerunRef.current = true;
      return;
    }
    runningRef.current = true;
    const startedPath = pathRef.current;
    const startedScope = autoRefreshScopeForPath(startedPath);
    void (async () => {
      try {
        if (startedScope !== 'none') await refreshDataForScope(apiRef.current, startedScope);
      } catch {
        // Keep the app usable even if an unexpected refresh helper fails; the page's own
        // normal read/reload remains responsible for reporting real read errors.
      } finally {
        runningRef.current = false;
        const samePath = pathRef.current === startedPath;
        if (mountedRef.current && samePath) {
          setRevision((value) => value + 1);
        }
        if (
          mountedRef.current &&
          samePath &&
          startedScope !== 'none' &&
          !bootReadyRef.current
        ) {
          bootReadyRef.current = true;
          setBootReady(true);
        }
        if (mountedRef.current && rerunRef.current) {
          rerunRef.current = false;
          startRef.current();
        }
      }
    })();
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const routeKey = `${location.key}:${location.pathname}${location.search}`;
  useEffect(() => {
    if (lastRouteRef.current === routeKey) return;
    lastRouteRef.current = routeKey;
    startRef.current();
    // A new page entry always gets the latest source values. StrictMode re-running this
    // effect with the same route key intentionally does not start a second refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeKey]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'hidden') startRef.current();
    }, AUTO_REFRESH_INTERVAL_MS);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') startRef.current();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  // `/` and unknown paths render only the redirect so it can land on a real route; that
  // target is then gated by its own refresh scope. `/tasks` has no refresh scope and is
  // never held back. Once a refresh scope has settled, gate stays open for the session.
  const waitingForFirstRefresh =
    !bootReady && autoRefreshScopeForPath(location.pathname) !== 'none';

  return (
    <AutoRefreshRevisionContext.Provider value={revision}>
      {waitingForFirstRefresh ? (
        <div className="startup-gate">
          <StatePanel
            kind="loading"
            title="正在刷新最新数据…"
            description="正在确认各来源的状态，完成后显示页面。"
          />
        </div>
      ) : (
        children
      )}
    </AutoRefreshRevisionContext.Provider>
  );
}
