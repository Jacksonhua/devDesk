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
import { isReusableForPageEntry, PAGE_ENTRY_REUSE_WINDOW_MS } from './pageEntryReuse';
import { StatePanel } from './ui';

/**
 * Scheduler tick. It matches the shortest persisted per-Source cadence; the
 * Source's own `refreshIntervalMs` decides when that Source is actually due.
 */
export const AUTO_REFRESH_INTERVAL_MS = 5 * 60 * 1000;

export { PAGE_ENTRY_REUSE_WINDOW_MS };

/**
 * `page-entry` refreshes happen when a route is entered and may reuse data confirmed
 * within the 15-minute page-entry window. `background` covers the periodic timer and
 * a return to the window; it keeps the Source's own refresh cadence and retries.
 */
export type AutoRefreshTrigger = 'page-entry' | 'background';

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
 * Background automatic refresh (the 10-minute timer and a return to the window) is
 * scheduled from the separately declared refresh cadence, never from TTL. A recent
 * failed or partial sync still gets an automatic retry; otherwise the Source becomes
 * due when its oldest current confirmation has reached its own `refreshIntervalMs`
 * (or when it has no confirmation). Page entries use the 15-minute reuse window in
 * `sourceNeedsPageEntryRefresh` instead.
 */
export function sourceNeedsAutoRefresh(source: Source, now = Date.now()): boolean {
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

/**
 * Decide whether entering a page should fetch this Source again.
 *
 * Existing data is reused only when every current scope has a successful
 * confirmation younger than 15 minutes and the latest sync succeeded (or there is
 * no sync yet). A failed or partial latest sync still retries, like the background
 * rule. Missing/unconfirmed scopes and data that has reached 15 minutes refresh.
 * This intentionally does not consult `refreshIntervalMs` or `ttlMs`: the shorter
 * 5-minute cadence is for background refreshes, and TTL is only a freshness label.
 */
export function sourceNeedsPageEntryRefresh(source: Source, now = Date.now()): boolean {
  if (source.latestSync !== null && source.latestSync.result !== 'SUCCEEDED') return true;
  const confirmedAt =
    source.scopes.length > 0
      ? source.scopes.map((scope) => scope.lastConfirmedAt)
      : [source.lastSuccessAt];
  return !isReusableForPageEntry(confirmedAt, now);
}

function sourceNeedsRefresh(
  source: Source,
  trigger: AutoRefreshTrigger,
  now: number,
): boolean {
  return trigger === 'page-entry'
    ? sourceNeedsPageEntryRefresh(source, now)
    : sourceNeedsAutoRefresh(source, now);
}

/** Returns true when a refresh was actually attempted (its success is recorded by the Source). */
async function tryRefreshSource(api: DesktopApi, source: Source): Promise<boolean> {
  try {
    await api.refreshSource(source.id);
  } catch {
    // Automatic refresh is best-effort. The Source records its own real sync result/error,
    // and the next page reload shows that truth without interrupting the user with a modal.
  }
  return true;
}

/** Returns true when a sync was actually attempted. */
async function trySync(api: DesktopApi, action: () => Promise<unknown>): Promise<boolean> {
  try {
    await action();
  } catch {
    // Same as above: a background sync failure is persisted by the backend when applicable
    // and must never interrupt reading or editing the page.
  }
  return true;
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
  trigger: AutoRefreshTrigger,
): Promise<boolean> {
  const github = sources.find(isGithubSource);
  if (github === undefined || !github.enabled || !sourceNeedsRefresh(github, trigger, now)) {
    return false;
  }
  if (!(await githubConnected(api))) return false;
  let refreshed = false;
  if (scope === 'github-pull-requests' || scope === 'all') {
    refreshed = (await trySync(api, () => api.syncGithubPullRequests())) || refreshed;
  }
  if (scope === 'github-issues' || scope === 'all') {
    refreshed = (await trySync(api, () => api.syncGithubIssues())) || refreshed;
  }
  if (scope === 'github-repos' || scope === 'all') {
    refreshed = (await trySync(api, () => api.syncGithubRepos())) || refreshed;
  }
  return refreshed;
}

/**
 * Refresh the external data behind one page scope before the page re-reads its local view.
 * Every failure is isolated so one unavailable source cannot block the remaining sources.
 * Fresh, successfully synced sources are skipped; explicit buttons still refresh unconditionally.
 * ProjectScanner is refreshed only after a previous successful scan: a brand-new install
 * without a chosen scan directory must not get a synthetic scan failure just by opening a page.
 *
 * A `page-entry` refresh reuses data confirmed within `PAGE_ENTRY_REUSE_WINDOW_MS`
 * (15 minutes). The default `background` trigger keeps the per-Source
 * `refreshIntervalMs` cadence for the timer and visibility return.
 *
 * Independent work runs concurrently so opening the app does not wait for every provider in
 * turn. Two chains stay ordered because they share persisted state: Project Scanner first
 * (it can also record a Git batch for the paths it re-validates), then Git; and GitHub
 * Pull Requests -> Issues -> Repositories (the same Source and token refresh path).
 *
 * Returns whether at least one refresh or sync was actually attempted in this run. The
 * provider only publishes a revision (and thus the page's silent re-read) in that case;
 * a page entry that reused existing data must not reload the page a second time.
 */
export async function refreshDataForScope(
  api: DesktopApi,
  scope: AutoRefreshScope,
  trigger: AutoRefreshTrigger = 'background',
): Promise<boolean> {
  if (scope === 'none') return false;
  let sources: Source[];
  try {
    sources = await api.listSources();
  } catch {
    return false;
  }
  const now = Date.now();

  if (scope === 'github-repos' || scope === 'github-pull-requests' || scope === 'github-issues') {
    return syncGithubForScope(api, sources, scope, now, trigger);
  }

  const refreshable = sources.filter((source) => {
    if (
      !source.enabled ||
      isGithubSource(source) ||
      !sourceNeedsRefresh(source, trigger, now)
    ) {
      return false;
    }
    if (scope === 'agents' && source.sourceType !== 'AGENT') return false;
    if (source.sourceType === 'PROJECT_SCANNER' && source.lastSuccessAt === null) return false;
    return true;
  });

  if (scope === 'agents') {
    const results = await Promise.all(refreshable.map((source) => tryRefreshSource(api, source)));
    return results.some(Boolean);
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

  const results = await Promise.all([
    (async () => {
      let refreshed = false;
      for (const source of localChain) {
        refreshed = (await tryRefreshSource(api, source)) || refreshed;
      }
      return refreshed;
    })(),
    Promise.all(agentSources.map((source) => tryRefreshSource(api, source))).then((flags) =>
      flags.some(Boolean),
    ),
    (async () => {
      let refreshed = false;
      for (const source of remainingSources) {
        refreshed = (await tryRefreshSource(api, source)) || refreshed;
      }
      return refreshed;
    })(),
    syncGithubForScope(api, sources, 'all', now, trigger),
  ]);
  return results.some(Boolean);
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
  const rerunTriggerRef = useRef<AutoRefreshTrigger | null>(null);
  const lastRouteRef = useRef<string | null>(null);
  const startRef = useRef<(trigger?: AutoRefreshTrigger) => void>(() => undefined);

  startRef.current = (trigger: AutoRefreshTrigger = 'background') => {
    if (runningRef.current) {
      rerunRef.current = true;
      // A page entry that arrived during a running refresh must not silently fall back
      // to the background rule when the queued run finally starts. Otherwise the last
      // requested trigger wins.
      rerunTriggerRef.current =
        rerunTriggerRef.current === 'page-entry' || trigger === 'page-entry'
          ? 'page-entry'
          : trigger;
      return;
    }
    runningRef.current = true;
    const startedPath = pathRef.current;
    const startedScope = autoRefreshScopeForPath(startedPath);
    void (async () => {
      let didRefresh = false;
      try {
        if (startedScope !== 'none') {
          didRefresh = await refreshDataForScope(apiRef.current, startedScope, trigger);
        }
      } catch {
        // Keep the app usable even if an unexpected refresh helper fails; the page's own
        // normal read/reload remains responsible for reporting real read errors.
      } finally {
        runningRef.current = false;
        const samePath = pathRef.current === startedPath;
        // Only a run that actually fetched something changes what the page would read.
        // Reusing existing data must not immediately supersede the page's own initial load.
        if (mountedRef.current && samePath && didRefresh) {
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
          const nextTrigger = rerunTriggerRef.current ?? 'background';
          rerunTriggerRef.current = null;
          startRef.current(nextTrigger);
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
    startRef.current('page-entry');
    // A new page entry always gets the latest source values. StrictMode re-running this
    // effect with the same route key intentionally does not start a second refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeKey]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'hidden') startRef.current('background');
    }, AUTO_REFRESH_INTERVAL_MS);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') startRef.current('background');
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
