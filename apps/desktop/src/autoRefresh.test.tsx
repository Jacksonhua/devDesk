import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { DesktopApi, Source } from './api';
import {
  AUTO_REFRESH_INTERVAL_MS,
  AutoRefreshProvider,
  autoRefreshScopeForPath,
  refreshDataForScope,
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
    ttlMs: 300_000,
    freshness: 'FRESH',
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
function makeGithubSource(): Source {
  return makeSource({
    id: 'github',
    sourceType: 'GIT_HUB' as unknown as Source['sourceType'],
    providerKey: null,
    displayName: 'GitHub',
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

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('auto refresh scope and source refresh', () => {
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

    expect((api.refreshSource as ReturnType<typeof vi.fn>).mock.calls.map((call) => call[0])).toEqual([
      'agent_codex',
      'git',
      'scanner_ready',
    ]);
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
});

describe('AutoRefreshProvider', () => {
  it('refreshes the entered page on mount and again on the ten-minute interval, then notifies pages', async () => {
    const intervalSpy = vi.spyOn(window, 'setInterval');
    const api = makeApi([makeSource({ id: 'agent_codex' })]);
    render(
      <MemoryRouter initialEntries={['/agents']}>
        <AutoRefreshProvider api={api}>
          <Probe />
        </AutoRefreshProvider>
      </MemoryRouter>,
    );

    expect(screen.getByTestId('auto-refresh-probe').textContent).toBe('0:0');
    await waitFor(() => expect(api.refreshSource).toHaveBeenCalledWith('agent_codex'));
    await waitFor(() => expect(screen.getByTestId('auto-refresh-probe').textContent).toBe('1:1'));

    const timer = intervalSpy.mock.calls.find((call) => call[1] === AUTO_REFRESH_INTERVAL_MS)?.[0];
    expect(timer).toBeTypeOf('function');
    await act(async () => {
      (timer as () => void)();
    });
    await waitFor(() => expect(api.refreshSource).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByTestId('auto-refresh-probe').textContent).toBe('2:2'));
  });
});
