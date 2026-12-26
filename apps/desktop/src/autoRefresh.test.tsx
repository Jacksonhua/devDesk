import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode, useState } from 'react';
import { Link, MemoryRouter, Navigate, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { DesktopApi, Source } from './api';
import {
  AUTO_REFRESH_INTERVAL_MS,
  AutoRefreshProvider,
  autoRefreshScopeForPath,
  PAGE_ENTRY_REUSE_WINDOW_MS,
  refreshDataForScope,
  sourceNeedsAutoRefresh,
  sourceNeedsPageEntryRefresh,
  useAfterAutoRefresh,
  useAutoRefreshRevision,
} from './autoRefresh';

const NOW = 1_798_000_000_000;

function makeSource(overrides: Partial<Source> = {}): Source {
  return {
    id: 'agent_codex',
    sourceType: 'AGENT',
    providerKey: 'codex',
    displayName: 'Codex',
    enabled: true,
    health: { status: 'AVAILABLE', reason: null, checkedAt: NOW },
    refreshIntervalMs: 300_000,
    ttlMs: 900_000,
    freshness: 'STALE',
    lastSuccessAt: NOW,
    latestSync: null,
    history: [],
    scopes: [],
    ...overrides,
  };
}

function makeApi(
  sources: Source[] = [],
  connectionState: 'CONNECTED' | 'DISCONNECTED' = 'DISCONNECTED',
): DesktopApi {
  return {
    listSources: vi.fn().mockResolvedValue(sources),
    getGitHubConnection: vi.fn().mockResolvedValue({ state: connectionState }),
    refreshSource: vi.fn().mockResolvedValue(undefined),
    syncGithubRepos: vi.fn().mockResolvedValue(undefined),
    syncGithubPullRequests: vi.fn().mockResolvedValue(undefined),
    syncGithubIssues: vi.fn().mockResolvedValue(undefined),
  } as unknown as DesktopApi;
}

/** The live backend serializes GitHub as GIT_HUB; fixtures must cover that real shape. */
function makeGithubSource(overrides: Partial<Source> = {}): Source {
  return makeSource({
    id: 'github',
    sourceType: 'GIT_HUB' as unknown as Source['sourceType'],
    providerKey: null,
    displayName: 'GitHub',
    ...overrides,
  });
}

function Probe() {
  const revision = useAutoRefreshRevision();
  const [afterCount, setAfterCount] = useState(0);
  useAfterAutoRefresh(() => setAfterCount((value) => value + 1));
  return (
    <p data-testid="auto-refresh-probe">
      {revision}:{afterCount}
    </p>
  );
}

function deferred() {
  let resolve!: (value: undefined) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<undefined>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('auto refresh scope and source refresh', () => {
  it('schedules from its own refresh cadence, not from freshness TTL', async () => {
    const now = Date.now();
    const source = makeSource({
      freshness: 'FRESH',
      refreshIntervalMs: 300_000,
      ttlMs: 900_000,
      lastSuccessAt: now - 300_000,
    });
    expect(sourceNeedsAutoRefresh(source, now)).toBe(true);
    expect(sourceNeedsAutoRefresh({ ...source, ttlMs: 3_600_000 }, now)).toBe(true);
    expect(sourceNeedsAutoRefresh({ ...source, lastSuccessAt: now - 299_999 }, now)).toBe(false);

    const api = makeApi([source]);
    await refreshDataForScope(api, 'agents');
    expect(api.refreshSource).toHaveBeenCalledWith('agent_codex');
  });

  it('checks every current scope so a recent confirmation cannot hide a due scope', () => {
    const now = Date.now();
    const source = makeSource({
      freshness: 'FRESH',
      refreshIntervalMs: 300_000,
      ttlMs: 900_000,
      lastSuccessAt: now - 1_000,
      scopes: [
        {
          scopeKey: 'codex_sessions',
          scopeLabel: 'Codex 会话目录',
          lastConfirmedAt: now - 1_000,
          freshness: 'FRESH',
          refreshedInLatest: true,
          reason: null,
        },
      ],
    });
    expect(sourceNeedsAutoRefresh(source, now)).toBe(false);
    source.scopes.push({
      ...source.scopes[0],
      scopeKey: 'older_scope',
      lastConfirmedAt: now - 300_000,
    });
    expect(sourceNeedsAutoRefresh(source, now)).toBe(true);
  });

  it('maps each page to the relevant refreshable data', () => {
    expect(autoRefreshScopeForPath('/overview')).toBe('all');
    expect(autoRefreshScopeForPath('/projects')).toBe('all');
    expect(autoRefreshScopeForPath('/projects/p1')).toBe('all');
    expect(autoRefreshScopeForPath('/activity/')).toBe('all');
    expect(autoRefreshScopeForPath('/agents')).toBe('agents');
    expect(autoRefreshScopeForPath('/github')).toBe('github-repos');
    expect(autoRefreshScopeForPath('/github/owner/repo')).toBe('github-repos');
    expect(autoRefreshScopeForPath('/github/pull-requests')).toBe('github-pull-requests');
    expect(autoRefreshScopeForPath('/github/issues/o/r/1')).toBe('github-issues');
    expect(autoRefreshScopeForPath('/tasks')).toBe('none');
    expect(autoRefreshScopeForPath('/')).toBe('none');
    expect(autoRefreshScopeForPath('/unknown')).toBe('none');
  });

  it('refreshes enabled sources, skips never-scanned scanner and GitHub source refreshSource, then syncs connected GitHub', async () => {
    const api = makeApi(
      [
        makeSource({ id: 'agent_codex' }),
        makeSource({ id: 'agent_off', enabled: false }),
        makeSource({ id: 'git', sourceType: 'GIT', providerKey: null, displayName: 'Git' }),
        makeSource({ id: 'scanner_ready', sourceType: 'PROJECT_SCANNER', providerKey: null }),
        makeSource({ id: 'scanner_never', sourceType: 'PROJECT_SCANNER', providerKey: null, lastSuccessAt: null }),
        makeGithubSource(),
      ],
      'CONNECTED',
    );

    await refreshDataForScope(api, 'all');

    expect(
      (api.refreshSource as ReturnType<typeof vi.fn>).mock.calls.map((call) => call[0]).sort(),
    ).toEqual(['agent_codex', 'git', 'scanner_ready']);
    expect(api.syncGithubRepos).toHaveBeenCalledOnce();
    expect(api.syncGithubPullRequests).toHaveBeenCalledOnce();
    expect(api.syncGithubIssues).toHaveBeenCalledOnce();
  });

  it('limits agents scope to enabled Agent sources and keeps GitHub syncs out of it', async () => {
    const api = makeApi([
      makeSource({ id: 'agent_codex' }),
      makeSource({ id: 'agent_claude', sourceType: 'AGENT', providerKey: 'claude_code', displayName: 'Claude Code' }),
      makeSource({ id: 'git', sourceType: 'GIT', providerKey: null, displayName: 'Git' }),
    ], 'CONNECTED');

    await refreshDataForScope(api, 'agents');

    expect((api.refreshSource as ReturnType<typeof vi.fn>).mock.calls.map((call) => call[0])).toEqual([
      'agent_codex',
      'agent_claude',
    ]);
    expect(api.syncGithubRepos).not.toHaveBeenCalled();
    expect(api.syncGithubPullRequests).not.toHaveBeenCalled();
    expect(api.syncGithubIssues).not.toHaveBeenCalled();
  });

  it('syncs only the relevant GitHub list and skips all syncs while disconnected', async () => {
    const connected = makeApi(
      [makeGithubSource()],
      'CONNECTED',
    );
    await refreshDataForScope(connected, 'github-issues');
    expect(connected.syncGithubIssues).toHaveBeenCalledOnce();
    expect(connected.syncGithubRepos).not.toHaveBeenCalled();
    expect(connected.syncGithubPullRequests).not.toHaveBeenCalled();
    expect(connected.refreshSource).not.toHaveBeenCalled();

    const disconnected = makeApi(
      [makeGithubSource()],
      'DISCONNECTED',
    );
    await refreshDataForScope(disconnected, 'all');
    expect(disconnected.syncGithubRepos).not.toHaveBeenCalled();
    expect(disconnected.syncGithubPullRequests).not.toHaveBeenCalled();
    expect(disconnected.syncGithubIssues).not.toHaveBeenCalled();
  });

  it('isolates a failed source/sync so the remaining refresh work still runs', async () => {
    const api = makeApi(
      [
        makeSource({ id: 'agent_codex' }),
        makeSource({ id: 'git', sourceType: 'GIT', providerKey: null, displayName: 'Git' }),
        makeGithubSource(),
      ],
      'CONNECTED',
    );
    (api.refreshSource as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('codex failed'));
    (api.syncGithubRepos as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('github failed'));
    await refreshDataForScope(api, 'all');
    expect(api.refreshSource).toHaveBeenCalledTimes(2);
    expect(api.syncGithubRepos).toHaveBeenCalledOnce();
    expect(api.syncGithubPullRequests).toHaveBeenCalledOnce();
    expect(api.syncGithubIssues).toHaveBeenCalledOnce();
  });

  it('runs independent refresh lanes concurrently while keeping the shared chains ordered', async () => {
    const pending = new Map<string, () => void>();
    const hold = (id: string) =>
      new Promise<void>((resolve) => {
        pending.set(id, resolve);
      });
    const api = makeApi(
      [
        makeSource({ id: 'scanner_ready', sourceType: 'PROJECT_SCANNER', providerKey: null }),
        makeSource({ id: 'git', sourceType: 'GIT', providerKey: null }),
        makeSource({ id: 'agent_codex' }),
        makeGithubSource(),
      ],
      'CONNECTED',
    );
    (api.refreshSource as ReturnType<typeof vi.fn>).mockImplementation((id: string) => hold(id));
    (api.syncGithubPullRequests as ReturnType<typeof vi.fn>).mockImplementation(() => hold('prs'));
    (api.syncGithubIssues as ReturnType<typeof vi.fn>).mockImplementation(() => hold('issues'));
    (api.syncGithubRepos as ReturnType<typeof vi.fn>).mockImplementation(() => hold('repos'));

    const done = refreshDataForScope(api, 'all');
    await waitFor(() => expect(pending.has('scanner_ready')).toBe(true));
    await waitFor(() => expect(pending.has('agent_codex')).toBe(true));
    await waitFor(() => expect(pending.has('prs')).toBe(true));
    expect(pending.has('git')).toBe(false);
    expect(pending.has('issues')).toBe(false);
    expect(pending.has('repos')).toBe(false);

    pending.get('scanner_ready')!();
    await waitFor(() => expect(pending.has('git')).toBe(true));
    pending.get('git')!();
    pending.get('prs')!();
    await waitFor(() => expect(pending.has('issues')).toBe(true));
    pending.get('issues')!();
    await waitFor(() => expect(pending.has('repos')).toBe(true));
    pending.get('repos')!();
    pending.get('agent_codex')!();
    await done;

    expect(api.syncGithubPullRequests).toHaveBeenCalledTimes(1);
    expect(api.syncGithubIssues).toHaveBeenCalledTimes(1);
    expect(api.syncGithubRepos).toHaveBeenCalledTimes(1);
  });

  it('skips fresh successfully synced sources but retries fresh sources whose last sync failed', async () => {
    const api = makeApi([
      makeSource({ id: 'agent_fresh', freshness: 'FRESH', lastSuccessAt: Date.now() }),
      makeSource({
        id: 'agent_fresh_failed',
        freshness: 'FRESH',
        latestSync: {
          id: 'sync-failed',
          sourceId: 'agent_fresh_failed',
          startedAt: NOW,
          finishedAt: NOW,
          result: 'FAILED',
          error: { code: 'failed', message: 'failed' },
          coverage: [],
        },
      }),
      makeSource({ id: 'agent_stale', freshness: 'STALE' }),
    ]);

    await refreshDataForScope(api, 'agents');

    expect(
      (api.refreshSource as ReturnType<typeof vi.fn>).mock.calls.map((call) => call[0]).sort(),
    ).toEqual(['agent_fresh_failed', 'agent_stale']);
  });

  it('skips GitHub syncs while the GitHub source is fresh and syncs again once it is stale', async () => {
    const api = makeApi(
      [makeGithubSource({ freshness: 'FRESH', refreshIntervalMs: 900_000, lastSuccessAt: Date.now() })],
      'CONNECTED',
    );
    await refreshDataForScope(api, 'github-issues');
    expect(api.syncGithubIssues).not.toHaveBeenCalled();
    expect(api.syncGithubRepos).not.toHaveBeenCalled();
    expect(api.syncGithubPullRequests).not.toHaveBeenCalled();

    const stale = makeApi([makeGithubSource({ freshness: 'STALE' })], 'CONNECTED');
    await refreshDataForScope(stale, 'github-issues');
    expect(stale.syncGithubIssues).toHaveBeenCalledOnce();
    expect(stale.syncGithubRepos).not.toHaveBeenCalled();
    expect(stale.syncGithubPullRequests).not.toHaveBeenCalled();
  });

  it('reuses data confirmed within 15 minutes on page entry and refreshes it at the boundary', async () => {
    const now = Date.now();
    const fresh = makeSource({
      id: 'agent_fresh_page',
      freshness: 'FRESH',
      lastSuccessAt: now - PAGE_ENTRY_REUSE_WINDOW_MS + 1_000,
    });
    expect(sourceNeedsPageEntryRefresh(fresh, now)).toBe(false);
    expect(
      sourceNeedsPageEntryRefresh(
        { ...fresh, lastSuccessAt: now - PAGE_ENTRY_REUSE_WINDOW_MS },
        now,
      ),
    ).toBe(true);
    expect(sourceNeedsPageEntryRefresh({ ...fresh, lastSuccessAt: null }, now)).toBe(true);

    const reuseApi = makeApi([fresh]);
    await refreshDataForScope(reuseApi, 'agents', 'page-entry');
    expect(reuseApi.refreshSource).not.toHaveBeenCalled();

    // Six minutes old is past the 5-minute background cadence but still reusable on
    // page entry; exactly 15 minutes old is due again.
    const backgroundDue = { ...fresh, lastSuccessAt: now - 6 * 60_000 };
    const reuseSixMinutes = makeApi([backgroundDue]);
    await refreshDataForScope(reuseSixMinutes, 'agents', 'page-entry');
    expect(reuseSixMinutes.refreshSource).not.toHaveBeenCalled();
    await refreshDataForScope(reuseSixMinutes, 'agents', 'background');
    expect(reuseSixMinutes.refreshSource).toHaveBeenCalledWith('agent_fresh_page');

    const boundaryApi = makeApi([
      { ...fresh, lastSuccessAt: now - PAGE_ENTRY_REUSE_WINDOW_MS },
    ]);
    await refreshDataForScope(boundaryApi, 'agents', 'page-entry');
    expect(boundaryApi.refreshSource).toHaveBeenCalledWith('agent_fresh_page');
  });

  it('still refreshes on page entry when a scope is unconfirmed or the latest sync did not succeed', () => {
    const now = Date.now();
    const scope = {
      scopeKey: 'codex_sessions',
      scopeLabel: 'Codex 会话目录',
      lastConfirmedAt: now - 60_000,
      freshness: 'FRESH' as const,
      refreshedInLatest: true,
      reason: null,
    };
    const scoped = makeSource({
      id: 'agent_scoped',
      freshness: 'FRESH',
      lastSuccessAt: now - 60_000,
      scopes: [scope],
    });
    expect(sourceNeedsPageEntryRefresh(scoped, now)).toBe(false);
    expect(
      sourceNeedsPageEntryRefresh(
        {
          ...scoped,
          scopes: [scope, { ...scope, scopeKey: 'older', lastConfirmedAt: now - PAGE_ENTRY_REUSE_WINDOW_MS }],
        },
        now,
      ),
    ).toBe(true);
    expect(
      sourceNeedsPageEntryRefresh(
        {
          ...scoped,
          scopes: [scope, { ...scope, scopeKey: 'never', lastConfirmedAt: null, freshness: 'UNVERIFIED' }],
        },
        now,
      ),
    ).toBe(true);

    for (const result of ['FAILED', 'PARTIAL'] as const) {
      expect(
        sourceNeedsPageEntryRefresh(
          {
            ...scoped,
            latestSync: {
              id: 'sync-latest',
              sourceId: 'agent_scoped',
              startedAt: now - 1_000,
              finishedAt: now,
              result,
              error: result === 'FAILED' ? { code: 'failed', message: 'failed' } : null,
              coverage: [],
            },
          },
          now,
        ),
      ).toBe(true);
    }
  });

  it('applies the page-entry reuse window to every scope, but only to page entry', async () => {
    const now = Date.now();
    const recent = now - 14 * 60_000;
    const freshAgent = makeSource({ id: 'agent_codex', freshness: 'FRESH', lastSuccessAt: recent });
    const freshGit = makeSource({
      id: 'git',
      sourceType: 'GIT',
      providerKey: null,
      displayName: 'Git',
      freshness: 'FRESH',
      lastSuccessAt: recent,
    });
    const freshGithub = makeGithubSource({ freshness: 'FRESH', lastSuccessAt: recent });

    const allScope = makeApi([freshAgent, freshGit, freshGithub], 'CONNECTED');
    await refreshDataForScope(allScope, 'all', 'page-entry');
    expect(allScope.refreshSource).not.toHaveBeenCalled();
    expect(allScope.syncGithubRepos).not.toHaveBeenCalled();
    expect(allScope.syncGithubPullRequests).not.toHaveBeenCalled();
    expect(allScope.syncGithubIssues).not.toHaveBeenCalled();

    for (const scope of ['github-repos', 'github-pull-requests', 'github-issues'] as const) {
      const githubApi = makeApi([freshGithub], 'CONNECTED');
      await refreshDataForScope(githubApi, scope, 'page-entry');
      expect(githubApi.syncGithubRepos).not.toHaveBeenCalled();
      expect(githubApi.syncGithubPullRequests).not.toHaveBeenCalled();
      expect(githubApi.syncGithubIssues).not.toHaveBeenCalled();
    }

    const boundary = now - PAGE_ENTRY_REUSE_WINDOW_MS;
    const due = makeApi(
      [
        { ...freshAgent, lastSuccessAt: boundary },
        { ...freshGit, lastSuccessAt: boundary },
        { ...freshGithub, lastSuccessAt: boundary },
      ],
      'CONNECTED',
    );
    await refreshDataForScope(due, 'all', 'page-entry');
    expect(
      (due.refreshSource as ReturnType<typeof vi.fn>).mock.calls.map((call) => call[0]).sort(),
    ).toEqual(['agent_codex', 'git']);
    expect(due.syncGithubRepos).toHaveBeenCalledOnce();
    expect(due.syncGithubPullRequests).toHaveBeenCalledOnce();
    expect(due.syncGithubIssues).toHaveBeenCalledOnce();

    const dueGithubIssues = makeApi(
      [makeGithubSource({ freshness: 'FRESH', lastSuccessAt: boundary })],
      'CONNECTED',
    );
    await refreshDataForScope(dueGithubIssues, 'github-issues', 'page-entry');
    expect(dueGithubIssues.syncGithubIssues).toHaveBeenCalledOnce();
    expect(dueGithubIssues.syncGithubRepos).not.toHaveBeenCalled();
    expect(dueGithubIssues.syncGithubPullRequests).not.toHaveBeenCalled();
  });

  it('reports whether a run actually attempted a fetch', async () => {
    const now = Date.now();
    const fresh = makeSource({ freshness: 'FRESH', lastSuccessAt: now - 10 * 60_000 });
    await expect(refreshDataForScope(makeApi([fresh]), 'agents', 'page-entry')).resolves.toBe(
      false,
    );
    await expect(refreshDataForScope(makeApi([fresh]), 'agents', 'background')).resolves.toBe(
      true,
    );

    const failedAttempt = makeApi([makeSource({ lastSuccessAt: now - 20 * 60_000 })]);
    (failedAttempt.refreshSource as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error('codex failed'),
    );
    await expect(refreshDataForScope(failedAttempt, 'agents', 'page-entry')).resolves.toBe(true);
  });
});

describe('AutoRefreshProvider', () => {
  it('opens the first page without fetching when the existing data is within 15 minutes', async () => {
    const api = makeApi([
      makeSource({
        id: 'agent_codex',
        freshness: 'FRESH',
        lastSuccessAt: Date.now() - 10 * 60_000,
      }),
    ]);
    render(
      <MemoryRouter initialEntries={['/agents']}>
        <AutoRefreshProvider api={api}>
          <Probe />
        </AutoRefreshProvider>
      </MemoryRouter>,
    );

    // Reusing the existing data fetches nothing, so it must not publish a revision
    // (which would immediately trigger a second, silent page read).
    expect((await screen.findByTestId('auto-refresh-probe')).textContent).toBe('0:0');
    expect(api.refreshSource).not.toHaveBeenCalled();
  });

  it('keeps the periodic timer on the Source cadence after a page-entry reuse', async () => {
    const intervalSpy = vi.spyOn(window, 'setInterval');
    const api = makeApi([
      makeSource({
        id: 'agent_codex',
        freshness: 'FRESH',
        lastSuccessAt: Date.now() - 6 * 60_000,
      }),
    ]);
    render(
      <MemoryRouter initialEntries={['/agents']}>
        <AutoRefreshProvider api={api}>
          <Probe />
        </AutoRefreshProvider>
      </MemoryRouter>,
    );

    expect((await screen.findByTestId('auto-refresh-probe')).textContent).toBe('0:0');
    expect(api.refreshSource).not.toHaveBeenCalled();

    const timer = intervalSpy.mock.calls.find((call) => call[1] === AUTO_REFRESH_INTERVAL_MS)?.[0];
    expect(timer).toBeTypeOf('function');
    await act(async () => {
      (timer as () => void)();
    });
    await waitFor(() => expect(api.refreshSource).toHaveBeenCalledWith('agent_codex'));
    await waitFor(() => expect(screen.getByTestId('auto-refresh-probe').textContent).toBe('1:1'));
  });

  it('holds the first page behind its startup refresh, then still refreshes on the interval', async () => {
    const pending = deferred();
    const intervalSpy = vi.spyOn(window, 'setInterval');
    const api = makeApi([makeSource({ id: 'agent_codex' })]);
    (api.refreshSource as ReturnType<typeof vi.fn>).mockReturnValueOnce(pending.promise);
    render(
      <MemoryRouter initialEntries={['/agents']}>
        <AutoRefreshProvider api={api}>
          <Probe />
        </AutoRefreshProvider>
      </MemoryRouter>,
    );

    expect(screen.queryByTestId('auto-refresh-probe')).toBeNull();
    expect(screen.getByText('正在刷新最新数据…')).toBeTruthy();
    await waitFor(() => expect(api.refreshSource).toHaveBeenCalledWith('agent_codex'));
    expect(screen.queryByTestId('auto-refresh-probe')).toBeNull();

    await act(async () => {
      pending.resolve(undefined);
    });
    await screen.findByTestId('auto-refresh-probe');
    expect(screen.getByTestId('auto-refresh-probe').textContent).toBe('1:0');

    const timer = intervalSpy.mock.calls.find((call) => call[1] === AUTO_REFRESH_INTERVAL_MS)?.[0];
    expect(timer).toBeTypeOf('function');
    await act(async () => {
      (timer as () => void)();
    });
    await waitFor(() => expect(api.refreshSource).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByTestId('auto-refresh-probe').textContent).toBe('2:1'));
  });

  it('waits for the startup refresh after the index route redirects to /overview', async () => {
    const pending = deferred();
    const api = makeApi([makeSource({ id: 'agent_codex' })]);
    (api.refreshSource as ReturnType<typeof vi.fn>).mockReturnValueOnce(pending.promise);
    render(
      <MemoryRouter initialEntries={['/']}>
        <AutoRefreshProvider api={api}>
          <Routes>
            <Route path="/" element={<Navigate to="/overview" replace />} />
            <Route path="/overview" element={<Probe />} />
          </Routes>
        </AutoRefreshProvider>
      </MemoryRouter>,
    );

    await waitFor(() => expect(api.refreshSource).toHaveBeenCalledWith('agent_codex'));
    expect(screen.queryByTestId('auto-refresh-probe')).toBeNull();
    expect(screen.getByText('正在刷新最新数据…')).toBeTruthy();

    await act(async () => {
      pending.resolve(undefined);
    });
    // A no-op route entry does not publish a revision; only the real refresh does.
    expect((await screen.findByTestId('auto-refresh-probe')).textContent).toBe('1:0');
  });

  it('does not hold a no-refresh route, then holds the first refreshable route it enters', async () => {
    const pending = deferred();
    const api = makeApi([makeSource({ id: 'agent_codex' })]);
    (api.refreshSource as ReturnType<typeof vi.fn>).mockReturnValueOnce(pending.promise);
    render(
      <MemoryRouter initialEntries={['/tasks']}>
        <AutoRefreshProvider api={api}>
          <Routes>
            <Route path="/tasks" element={<Link to="/overview">open-overview</Link>} />
            <Route path="/overview" element={<Probe />} />
          </Routes>
        </AutoRefreshProvider>
      </MemoryRouter>,
    );

    expect(screen.getByRole('link', { name: 'open-overview' })).toBeTruthy();
    expect(api.refreshSource).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('link', { name: 'open-overview' }));

    expect(screen.queryByTestId('auto-refresh-probe')).toBeNull();
    expect(screen.getByText('正在刷新最新数据…')).toBeTruthy();
    await waitFor(() => expect(api.refreshSource).toHaveBeenCalledWith('agent_codex'));

    await act(async () => {
      pending.resolve(undefined);
    });
    expect((await screen.findByTestId('auto-refresh-probe')).textContent).toBe('1:0');
  });

  it('keeps later route entries immediate and silent once the startup refresh settled', async () => {
    const pending = deferred();
    const api = makeApi([makeSource({ id: 'agent_codex' })]);
    (api.refreshSource as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(undefined)
      .mockReturnValueOnce(pending.promise);
    render(
      <MemoryRouter initialEntries={['/overview']}>
        <AutoRefreshProvider api={api}>
          <Routes>
            <Route path="/overview" element={<Link to="/agents">open-agents</Link>} />
            <Route path="/agents" element={<Probe />} />
          </Routes>
        </AutoRefreshProvider>
      </MemoryRouter>,
    );

    const link = await screen.findByRole('link', { name: 'open-agents' });
    expect(api.refreshSource).toHaveBeenCalledTimes(1);
    fireEvent.click(link);

    // The page mounts immediately; its refresh runs in the background.
    expect(screen.getByTestId('auto-refresh-probe').textContent).toBe('1:0');
    await waitFor(() => expect(api.refreshSource).toHaveBeenCalledTimes(2));

    await act(async () => {
      pending.resolve(undefined);
    });
    await waitFor(() => expect(screen.getByTestId('auto-refresh-probe').textContent).toBe('2:1'));
  });

  it('releases the gate when the startup refresh source rejects', async () => {
    const api = makeApi([makeSource({ id: 'agent_codex' })]);
    (api.refreshSource as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('codex failed'));
    render(
      <MemoryRouter initialEntries={['/agents']}>
        <AutoRefreshProvider api={api}>
          <Probe />
        </AutoRefreshProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByTestId('auto-refresh-probe')).toBeTruthy();
  });

  it('releases the gate when the startup source listing fails', async () => {
    const api = makeApi([makeSource({ id: 'agent_codex' })]);
    (api.listSources as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('database busy'));
    render(
      <MemoryRouter initialEntries={['/agents']}>
        <AutoRefreshProvider api={api}>
          <Probe />
        </AutoRefreshProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByTestId('auto-refresh-probe')).toBeTruthy();
    expect(api.refreshSource).not.toHaveBeenCalled();
  });

  it('refreshes once under StrictMode and again when the window becomes visible', async () => {
    const api = makeApi([makeSource({ id: 'agent_codex' })]);
    const visibility = vi
      .spyOn(document, 'visibilityState', 'get')
      .mockReturnValue('visible');
    try {
      render(
        <StrictMode>
          <MemoryRouter initialEntries={['/agents']}>
            <AutoRefreshProvider api={api}>
              <Probe />
            </AutoRefreshProvider>
          </MemoryRouter>
        </StrictMode>,
      );

      expect(await screen.findByTestId('auto-refresh-probe')).toBeTruthy();
      expect(api.refreshSource).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('auto-refresh-probe').textContent).toBe('1:0');

      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await waitFor(() => expect(api.refreshSource).toHaveBeenCalledTimes(2));
      await waitFor(() =>
        expect(screen.getByTestId('auto-refresh-probe').textContent).toBe('2:1'),
      );
    } finally {
      visibility.mockRestore();
    }
  });
});
