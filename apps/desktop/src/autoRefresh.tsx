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

/** Background refresh cadence for data that also has a manual refresh action. */
export const AUTO_REFRESH_INTERVAL_MS = 10 * 60 * 1000;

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

function githubEnabled(sources: Source[]): boolean {
  return sources.some((source) => isGithubSource(source) && source.enabled);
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
): Promise<void> {
  if (!githubEnabled(sources) || !(await githubConnected(api))) return;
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
 * ProjectScanner is refreshed only after a previous successful scan: a brand-new install
 * without a chosen scan directory must not get a synthetic scan failure just by opening a page.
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

  if (scope === 'github-repos' || scope === 'github-pull-requests' || scope === 'github-issues') {
    await syncGithubForScope(api, sources, scope);
    return;
  }

  for (const source of sources) {
    if (!source.enabled || isGithubSource(source)) continue;
    if (scope === 'agents' && source.sourceType !== 'AGENT') continue;
    if (source.sourceType === 'PROJECT_SCANNER' && source.lastSuccessAt === null) continue;
    await tryRefreshSource(api, source);
  }

  if (scope === 'all') {
    await syncGithubForScope(api, sources, 'all');
  }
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
  const apiRef = useRef(api);
  apiRef.current = api;
  const pathRef = useRef(location.pathname);
  pathRef.current = location.pathname;
  const mountedRef = useRef(true);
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
    void (async () => {
      try {
        const scope = autoRefreshScopeForPath(startedPath);
        if (scope !== 'none') await refreshDataForScope(apiRef.current, scope);
      } catch {
        // Keep the app usable even if an unexpected refresh helper fails; the page's own
        // normal read/reload remains responsible for reporting real read errors.
      } finally {
        runningRef.current = false;
        if (mountedRef.current && pathRef.current === startedPath) {
          setRevision((value) => value + 1);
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

  return (
    <AutoRefreshRevisionContext.Provider value={revision}>
      {children}
    </AutoRefreshRevisionContext.Provider>
  );
}
