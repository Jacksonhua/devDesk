import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import type { AgentProvider, AgentSession, DesktopApi } from './api';
import { ProjectAgentSessions } from './pages/ProjectAgentSessions';

const T = 1_798_000_000_000;

function session(overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    id: 'session-internal',
    providerId: 'codex',
    externalSessionId: 'external-session',
    projectId: 'project-demo',
    project: { id: 'project-demo', name: 'demo', status: 'active' },
    projectAssociation: 'AUTO',
    candidateProjects: [],
    sourceGroupKey: null,
    sourceGroupLabel: null,
    title: null,
    workingDirectory: 'C:\\work\\demo',
    sourceReference: null,
    status: 'UNKNOWN',
    statusNative: null,
    statusObservedAt: null,
    startedAt: T,
    endedAt: null,
    lastActivityAt: null,
    collectedAt: T,
    createdAt: T,
    updatedAt: T,
    ...overrides,
  };
}

function provider(sessions: AgentSession[]): AgentProvider {
  return {
    id: 'codex',
    providerKey: 'codex',
    displayName: 'Codex',
    adapterKey: 'codex',
    source: {} as AgentProvider['source'],
    sessions,
  };
}

function mockApi(listAgents: ReturnType<typeof vi.fn>): DesktopApi {
  return { listAgents } as unknown as DesktopApi;
}

function renderSection(api: DesktopApi, projectId = 'project-demo') {
  return render(
    <MemoryRouter>
      <ProjectAgentSessions api={api} projectId={projectId} />
    </MemoryRouter>,
  );
}

describe('ProjectAgentSessions', () => {
  it('shows linked sessions and excludes candidate or other-project sessions', async () => {
    const visible = session({
      id: 'visible',
      externalSessionId: 'visible-session',
      projectAssociation: 'USER',
    });
    const candidate = session({
      id: 'candidate',
      externalSessionId: 'candidate-session',
      projectId: null,
      project: null,
      projectAssociation: 'CANDIDATE',
      candidateProjects: [{ id: 'project-demo', name: 'demo', basis: 'PATH_ROOT', matchedPath: 'C:\\work\\demo' }],
    });
    const other = session({
      id: 'other',
      externalSessionId: 'other-session',
      projectId: 'project-other',
    });
    const api = mockApi(
      vi.fn().mockResolvedValue([provider([visible, candidate, other])]),
    );
    renderSection(api);
    expect(await screen.findByText('visible-session')).toBeTruthy();
    expect(screen.getByText('未提供显式标题')).toBeTruthy();
    expect(screen.queryByText('candidate-session')).toBeNull();
    expect(screen.queryByText('other-session')).toBeNull();
    expect(screen.getByRole('heading', { level: 2, name: 'Agent 会话' })).toBeTruthy();
    expect(screen.getByText('1')).toBeTruthy();
  });

  it('shows an empty state when only candidates or no sessions exist', async () => {
    const candidate = session({
      id: 'candidate',
      projectId: null,
      project: null,
      projectAssociation: 'CANDIDATE',
      candidateProjects: [{ id: 'project-demo', name: 'demo', basis: 'PATH_ROOT', matchedPath: 'C:\\work\\demo' }],
    });
    const api = mockApi(vi.fn().mockResolvedValue([provider([candidate])]));
    renderSection(api);
    expect(await screen.findByText('还没有关联的 Agent 会话')).toBeTruthy();
    expect(screen.getByRole('link', { name: '前往 Agents' })).toBeTruthy();
  });

  it('shows a real load error and retries', async () => {
    const listAgents = vi
      .fn()
      .mockRejectedValueOnce({ code: 'database-error', message: '读取会话失败。' })
      .mockResolvedValueOnce([provider([session({ id: 'fresh', externalSessionId: 'fresh-session' })])]);
    renderSection(mockApi(listAgents));
    expect(await screen.findByText('无法读取 Agent 会话')).toBeTruthy();
    expect(screen.getByText('读取会话失败。')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('fresh-session')).toBeTruthy();
    expect(listAgents).toHaveBeenCalledTimes(2);
  });
});
