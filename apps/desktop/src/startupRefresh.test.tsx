import { act, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import type { DesktopApi, GitHubConnection, Source } from './api';
import { AUTO_REFRESH_INTERVAL_MS, AutoRefreshProvider } from './autoRefresh';
import OverviewPage from './pages/OverviewPage';

const NOW = 1_798_000_000_000;

const disconnected: GitHubConnection = {
  state: 'DISCONNECTED',
  connectedAt: null,
  accessExpiresAt: null,
  refreshExpiresAt: null,
  lastRefreshedAt: null,
  lastError: null,
  needsRefresh: false,
};

function makeSource(overrides: Partial<Source> = {}): Source {
  return {
    id: 'agent_claude_code',
    sourceType: 'AGENT',
    providerKey: 'claude_code',
    displayName: 'Claude Code',
    enabled: true,
    health: { status: 'AVAILABLE', reason: null, checkedAt: NOW },
    refreshIntervalMs: 300_000,
    ttlMs: 900_000,
    freshness: 'STALE',
    lastSuccessAt: NOW - 60 * 60_000,
    latestSync: null,
    history: [],
    scopes: [],
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('cold start with persisted stale sources', () => {
  it('does not paint stale Needs Attention data while the startup refresh is in flight', async () => {
    let refreshed = false;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const listSources = vi.fn().mockImplementation(async () => [
      refreshed
        ? makeSource({ freshness: 'FRESH', lastSuccessAt: NOW })
        : makeSource(),
    ]);
    const refreshSource = vi.fn().mockImplementation(async () => {
      await pending;
      refreshed = true;
    });
    const listProjects = vi.fn().mockResolvedValue([]);
    const api = {
      listProjects,
      listTasks: vi.fn().mockResolvedValue([]),
      listActivityEvents: vi.fn().mockResolvedValue([]),
      getGitHubConnection: vi.fn().mockResolvedValue(disconnected),
      listAgents: vi.fn().mockResolvedValue([]),
      listSources,
      refreshSource,
    } as unknown as DesktopApi;

    render(
      <MemoryRouter initialEntries={['/overview']}>
        <AutoRefreshProvider api={api}>
          <OverviewPage api={api} />
        </AutoRefreshProvider>
      </MemoryRouter>,
    );

    // The gate shows an honest loading state and the page has neither read nor painted
    // yesterday's persisted Sources (the old "数据已过期「Claude Code」" banner).
    expect(screen.getByText('正在刷新最新数据…')).toBeTruthy();
    expect(screen.queryByRole('region', { name: '需要关注' })).toBeNull();
    expect(screen.queryByText(/数据已过期/)).toBeNull();
    expect(listSources).toHaveBeenCalledTimes(1);
    expect(listProjects).not.toHaveBeenCalled();
    await waitFor(() => expect(refreshSource).toHaveBeenCalledWith('agent_claude_code'));

    await act(async () => {
      release();
    });

    // Overview mounts only after the refresh settled, so its first read is already fresh.
    const attention = await screen.findByRole('region', { name: '需要关注' });
    expect(within(attention).getByText('当前没有需要关注的事项')).toBeTruthy();
    expect(screen.queryByText(/数据已过期/)).toBeNull();
    expect(listSources).toHaveBeenCalledTimes(2);
    expect(listProjects).toHaveBeenCalledTimes(1);
  });

  it('clears refreshing when a silent reload supersedes the in-flight initial Overview read', async () => {
    const firstAgents = deferred<never[]>();
    const secondAgents = deferred<never[]>();
    let agentReads = 0;
    const listAgents = vi.fn().mockImplementation(() => {
      agentReads += 1;
      return agentReads === 1 ? firstAgents.promise : secondAgents.promise;
    });
    const intervalSpy = vi.spyOn(window, 'setInterval');
    const refreshSource = vi.fn().mockResolvedValue(undefined);
    const api = {
      listProjects: vi.fn().mockResolvedValue([]),
      listTasks: vi.fn().mockResolvedValue([]),
      listActivityEvents: vi.fn().mockResolvedValue([]),
      getGitHubConnection: vi.fn().mockResolvedValue(disconnected),
      listAgents,
      // 6 minutes is reused on page entry (less than 15 minutes) but is due for the
      // background 5-minute Source cadence, so the timer can publish a real revision.
      listSources: vi
        .fn()
        .mockResolvedValue([
          makeSource({ freshness: 'FRESH', lastSuccessAt: Date.now() - 6 * 60_000 }),
        ]),
      refreshSource,
    } as unknown as DesktopApi;

    render(
      <MemoryRouter initialEntries={['/overview']}>
        <AutoRefreshProvider api={api}>
          <OverviewPage api={api} />
        </AutoRefreshProvider>
      </MemoryRouter>,
    );

    // Page entry reuses the recent data: no fetch, no revision, therefore exactly one
    // initial read. That read stays pending while the timer starts a background refresh.
    await waitFor(() => expect(listAgents).toHaveBeenCalledTimes(1));
    expect(refreshSource).not.toHaveBeenCalled();
    const refreshButton = screen.getByRole('button', { name: '刷新 Overview' });
    expect((refreshButton as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getAllByText('正在读取…').length).toBeGreaterThan(0);

    const timer = intervalSpy.mock.calls.find((call) => call[1] === AUTO_REFRESH_INTERVAL_MS)?.[0];
    expect(timer).toBeTypeOf('function');
    await act(async () => {
      (timer as () => void)();
    });
    await waitFor(() => expect(refreshSource).toHaveBeenCalledWith('agent_claude_code'));
    // The refresh's revision publishes a silent reload, superseding the first read.
    await waitFor(() => expect(listAgents).toHaveBeenCalledTimes(2));

    await act(async () => {
      secondAgents.resolve([]);
    });
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: '刷新 Overview' }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    expect(screen.queryByText('正在刷新…')).toBeNull();

    // The superseded initial response must not bring the stale refreshing state back.
    await act(async () => {
      firstAgents.resolve([]);
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(
      (screen.getByRole('button', { name: '刷新 Overview' }) as HTMLButtonElement).disabled,
    ).toBe(false);
    expect(screen.queryByText('正在刷新…')).toBeNull();
  });
});
