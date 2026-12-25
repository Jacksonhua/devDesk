import { act, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import type { DesktopApi, GitHubConnection, Source } from './api';
import { AutoRefreshProvider } from './autoRefresh';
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
});
