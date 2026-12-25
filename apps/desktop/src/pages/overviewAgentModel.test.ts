import { describe, expect, it } from 'vitest';

import type { AgentProvider, AgentSession } from '../api';
import { buildRecentAgentSessions, RECENT_AGENT_SESSION_LIMIT } from './overviewModel';

const NOW = 1_798_000_000_000;

function session(id: string, title: string | null, patches: Partial<AgentSession> = {}): AgentSession {
  return {
    id,
    providerId: 'codex',
    externalSessionId: `ext-${id}`,
    projectId: null,
    project: null,
    projectAssociation: 'UNASSOCIATED',
    candidateProjects: [],
    sourceGroupKey: null,
    sourceGroupLabel: null,
    title,
    workingDirectory: 'C:\\work\\alpha',
    sourceReference: null,
    status: 'UNKNOWN',
    statusNative: null,
    statusObservedAt: null,
    startedAt: NOW - 60_000,
    endedAt: null,
    lastActivityAt: NOW - 60_000,
    collectedAt: NOW - 60_000,
    createdAt: NOW - 60_000,
    updatedAt: NOW - 60_000,
    ...patches,
  };
}

function provider(
  key: string,
  displayName: string,
  sessions: AgentSession[],
  enabled = true,
): AgentProvider {
  return {
    id: key,
    providerKey: key,
    displayName,
    adapterKey: key,
    source: {
      id: `agent_${key}`,
      sourceType: 'AGENT',
      providerKey: key,
      displayName,
      enabled,
      health: { status: 'AVAILABLE', reason: null, checkedAt: NOW },
      refreshIntervalMs: 300_000,
      ttlMs: 900_000,
      freshness: 'FRESH',
      lastSuccessAt: NOW,
      latestSync: null,
      history: [],
      scopes: [],
    },
    sessions,
  };
}

describe('buildRecentAgentSessions', () => {
  it('orders enabled providers by source recency, falls back to start/collected time, and caps at the compact limit', () => {
    const providers = [
      provider('codex', 'Codex', [
        session('newest', 'Newest', { lastActivityAt: NOW - 1_000 }),
        session('no-activity', 'Started recently', { lastActivityAt: null, startedAt: NOW - 2_000 }),
        session('fallback-collected', 'Only collected', { lastActivityAt: null, startedAt: null, collectedAt: NOW - 3_000 }),
        session('old', 'Oldest', { lastActivityAt: NOW - 90_000 }),
      ]),
      provider('claude_code', 'Claude Code', [
        session('claude', 'Claude newest', {
          providerId: 'claude_code',
          lastActivityAt: NOW - 1_500,
        }),
      ]),
      provider('disabled', 'Disabled', [session('hidden', 'Should not appear', { lastActivityAt: NOW })], false),
    ];
    const before = providers.map((item) => [...item.sessions]);
    const view = buildRecentAgentSessions(providers);
    expect(RECENT_AGENT_SESSION_LIMIT).toBe(3);
    expect(view.totalCount).toBe(5);
    expect(view.providerCount).toBe(2);
    expect(view.items.map((item) => item.session.id)).toEqual(['newest', 'claude', 'no-activity']);
    expect(view.items[1]).toMatchObject({ providerKey: 'claude_code', providerName: 'Claude Code' });
    expect(view.items[0].activityAt).toBe(NOW - 1_000);
    expect(providers.map((item) => [...item.sessions])).toEqual(before);
  });

  it('keeps missing titles missing and honours an explicit limit/empty provider list', () => {
    const providers = [provider('codex', 'Codex', [session('untitled', null)])];
    const view = buildRecentAgentSessions(providers, 0);
    expect(view.items).toEqual([]);
    expect(view.totalCount).toBe(1);
    expect(view.providerCount).toBe(1);

    const one = buildRecentAgentSessions(providers);
    expect(one.items[0].session.title).toBeNull();
    expect(buildRecentAgentSessions([])).toEqual({ items: [], totalCount: 0, providerCount: 0 });
    expect(buildRecentAgentSessions([provider('empty', 'Empty', [])])).toEqual({
      items: [],
      totalCount: 0,
      providerCount: 1,
    });
  });
});
