import { fireEvent, render as rtlRender, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

import type {
  AgentProvider,
  AgentProjectCandidate,
  AgentSession,
  CodexOpenReadiness,
  DesktopApi,
  Project,
  Source,
  SourceHealthStatus,
} from './api';
import AgentsPage from './pages/AgentsPage';

const T = 1_798_000_000_000;

function render(ui: ReactElement) {
  return rtlRender(<MemoryRouter>{ui}</MemoryRouter>);
}

function makeSource(overrides: Partial<Source> = {}): Source {
  const health: SourceHealthStatus = 'AVAILABLE';
  return {
    id: 'agent_codex',
    sourceType: 'AGENT',
    providerKey: 'codex',
    displayName: 'Codex',
    enabled: true,
    health: { status: health, reason: null, checkedAt: T },
    ttlMs: 300_000,
    freshness: 'FRESH',
    lastSuccessAt: T,
    latestSync: null,
    history: [],
    scopes: [],
    ...overrides,
  } as Source;
}

function makeSession(overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    id: 'internal-1',
    providerId: 'codex',
    externalSessionId: 'session-1',
    projectId: null,
    project: null,
    projectAssociation: 'UNASSOCIATED',
    candidateProjects: [],
    sourceGroupKey: null,
    sourceGroupLabel: null,
    title: 'Fix the failing build',
    workingDirectory: 'F:\\work\\alpha',
    sourceReference: null,
    status: 'UNKNOWN',
    statusNative: null,
    statusObservedAt: null,
    startedAt: T - 60_000,
    endedAt: null,
    lastActivityAt: T - 1_000,
    collectedAt: T,
    createdAt: T,
    updatedAt: T,
    ...overrides,
  };
}

function makeCandidate(overrides: Partial<AgentProjectCandidate> = {}): AgentProjectCandidate {
  return {
    id: 'project-a',
    name: 'Alpha',
    basis: 'PATH_ROOT',
    matchedPath: 'F:\\work\\alpha',
    ...overrides,
  };
}

function makeProvider(sessions: AgentSession[], overrides: Partial<AgentProvider> = {}): AgentProvider {
  return {
    id: 'codex',
    providerKey: 'codex',
    displayName: 'Codex',
    adapterKey: 'codex',
    source: makeSource(),
    sessions,
    ...overrides,
  };
}

function readinessFor(
  sessions: Record<string, { session: boolean; directory: boolean }>,
  app = true,
): CodexOpenReadiness {
  const map: CodexOpenReadiness['sessions'] = {};
  for (const [id, value] of Object.entries(sessions)) {
    map[id] = {
      session: {
        available: value.session,
        code: value.session ? null : 'codex-version-unsupported',
        message: value.session ? null : 'Codex CLI 版本 9.9.9 尚未通过验证。',
      },
      directory: {
        available: value.directory,
        code: value.directory ? null : 'codex-directory-missing',
        message: value.directory ? null : '未提供工作目录，无法用 Codex 打开。',
      },
    };
  }
  return {
    app: {
      available: app,
      code: app ? null : 'codex-version-unsupported',
      message: app ? null : 'Codex CLI 版本 9.9.9 尚未通过验证。',
    },
    sessions: map,
  };
}

function makeApi(overrides: Partial<DesktopApi> = {}): DesktopApi {
  return {
    listAgents: vi.fn().mockResolvedValue([makeProvider([makeSession()])]),
    listProjects: vi.fn().mockResolvedValue([]),
    assignAgentSessionProject: vi.fn(),
    setSourceEnabled: vi.fn(),
    refreshSource: vi.fn(),
    getCodexOpenReadiness: vi
      .fn()
      .mockResolvedValue(readinessFor({ 'internal-1': { session: true, directory: true } })),
    openCodexApp: vi.fn().mockResolvedValue(undefined),
    openCodexSession: vi.fn().mockResolvedValue(undefined),
    openCodexSessionDirectory: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  } as unknown as DesktopApi;
}

function rowFor(title: string): HTMLElement {
  const rows = Array.from(document.querySelectorAll<HTMLElement>('.agents-row'));
  const row = rows.find((element) => element.textContent?.includes(title));
  if (!row) throw new Error(`row not found for ${title}`);
  return row;
}

function associationBadge(row: HTMLElement): string {
  return row.querySelector('.agents-association-badge')?.textContent?.trim() ?? '';
}

function statsRegion(): HTMLElement {
  return screen.getByRole('region', { name: 'Agent 会话概览' });
}

function statValue(label: string): string {
  const card = within(statsRegion()).getByText(label).closest('.agents-stat');
  if (!(card instanceof HTMLElement)) throw new Error(`stat not found for ${label}`);
  const value = card.querySelector('.agents-stat-value');
  return String(Number.parseInt(value?.textContent?.trim() ?? '', 10));
}

describe('AgentsPage', () => {
  it('shows exclusive association totals that add up to the session count', async () => {
    const sessions = [
      makeSession({ id: 's-auto', externalSessionId: 'auto', projectId: 'p1', project: { id: 'p1', name: 'Alpha', status: 'active' }, projectAssociation: 'AUTO', title: 'Auto session' }),
      makeSession({ id: 's-user', externalSessionId: 'user', projectId: 'p1', project: { id: 'p1', name: 'Alpha', status: 'active' }, projectAssociation: 'USER', title: 'User session' }),
      makeSession({ id: 's-candidate', externalSessionId: 'candidate', projectAssociation: 'CANDIDATE', candidateProjects: [makeCandidate()], title: 'Candidate session' }),
      makeSession({ id: 's-none', externalSessionId: 'none', projectAssociation: 'UNASSOCIATED', title: 'Free session' }),
    ];
    const api = makeApi({ listAgents: vi.fn().mockResolvedValue([makeProvider(sessions)]) });
    render(<AgentsPage api={api} />);

    await screen.findByRole('heading', { level: 2, name: 'Codex' });
    expect(statValue('自动关联')).toBe('1');
    expect(statValue('用户确认')).toBe('1');
    expect(statValue('候选待确认')).toBe('1');
    expect(statValue('未关联')).toBe('1');
    expect(statValue('已采集 SESSION')).toBe('4');

    // Every row carries exactly one association badge, so the four buckets are exclusive.
    expect(associationBadge(rowFor('Auto session'))).toBe('自动关联');
    expect(associationBadge(rowFor('User session'))).toBe('用户确认');
    expect(associationBadge(rowFor('Candidate session'))).toBe('候选待确认');
    expect(associationBadge(rowFor('Free session'))).toBe('未关联');
    expect(document.querySelectorAll('.agents-association-badge')).toHaveLength(4);
    expect(api.assignAgentSessionProject).not.toHaveBeenCalled();
  });

  it('keeps session lifecycle status separate from association and never invents a status', async () => {
    const sessions = [
      makeSession({ id: 's-unknown', externalSessionId: 'u1', title: 'Unknown status', status: 'UNKNOWN', statusNative: null, projectAssociation: 'UNASSOCIATED' }),
      makeSession({
        id: 's-failed',
        externalSessionId: 'f1',
        title: 'Failed status',
        status: 'FAILED',
        statusNative: 'task_complete:error',
        statusObservedAt: T,
        projectId: 'p1',
        project: { id: 'p1', name: 'Alpha', status: 'active' },
        projectAssociation: 'AUTO',
      }),
    ];
    render(<AgentsPage api={makeApi({ listAgents: vi.fn().mockResolvedValue([makeProvider(sessions)]) })} />);
    await screen.findByRole('heading', { level: 2, name: 'Codex' });

    const unknownRow = rowFor('Unknown status');
    expect(within(unknownRow).getByText('UNKNOWN')).toBeTruthy();
    expect(within(unknownRow).queryByText('COMPLETED')).toBeNull();
    expect(associationBadge(unknownRow)).toBe('未关联');

    const failedRow = rowFor('Failed status');
    expect(within(failedRow).getByText('FAILED')).toBeTruthy();
    expect(within(failedRow).getByText('自动关联')).toBeTruthy();

    fireEvent.click(within(unknownRow).getByRole('button', { name: /更多操作/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: '查看详情' }));
    const drawer = await screen.findByRole('dialog');
    expect(within(drawer).getByText('来源未提供会话级状态，保持 UNKNOWN')).toBeTruthy();
  });

  it('shows deterministic and weak candidate evidence with confirm and keep actions', async () => {
    const weakSession = makeSession({
      id: 's-weak',
      externalSessionId: 'weak-1',
      title: 'Ambiguous session',
      projectAssociation: 'CANDIDATE',
      candidateProjects: [
        makeCandidate({ id: 'project-git', name: 'Shared', basis: 'GIT_COMMON', matchedPath: 'F:\\work\\.git' }),
      ],
    });
    const strongSession = makeSession({
      id: 's-strong',
      externalSessionId: 'strong-1',
      title: 'Path matched session',
      projectAssociation: 'CANDIDATE',
      candidateProjects: [makeCandidate({ id: 'project-a', name: 'Alpha', basis: 'PATH_ANCESTOR' })],
    });
    const assign = vi.fn().mockResolvedValue([makeProvider([weakSession, strongSession])]);
    const api = makeApi({
      listAgents: vi.fn().mockResolvedValue([makeProvider([weakSession, strongSession])]),
      assignAgentSessionProject: assign,
    });
    render(<AgentsPage api={api} />);
    await screen.findByRole('heading', { level: 2, name: 'Codex' });

    const pending = screen.getByRole('region', { name: /待确认项目关联/ });
    expect(within(pending).getByText('弱证据 · 同一 Git 仓库')).toBeTruthy();
    expect(within(pending).getByText('路径匹配 · 工作目录位于 Project 路径内')).toBeTruthy();
    expect(within(rowFor('Ambiguous session')).getByText('弱证据')).toBeTruthy();
    expect(within(rowFor('Path matched session')).getByText('路径匹配')).toBeTruthy();
    expect(assign).not.toHaveBeenCalled();

    const weakItem = within(pending).getByText('Ambiguous session').closest('.agents-pending-item') as HTMLElement;
    fireEvent.click(within(weakItem).getByRole('button', { name: '确认关联' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('s-weak', 'project-git'));

    const strongItem = within(pending).getByText('Path matched session').closest('.agents-pending-item') as HTMLElement;
    fireEvent.click(within(strongItem).getByRole('button', { name: '保持未关联' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('s-strong', null));
  });

  it('opens the exact session only when the provider supports it and degrades honestly otherwise', async () => {
    const codexSession = makeSession({ id: 's-codex', externalSessionId: 'codex-1', title: 'Codex ready' });
    const blocked = makeSession({ id: 's-blocked', externalSessionId: 'codex-2', title: 'Codex blocked' });
    const openSession = vi.fn().mockResolvedValue(undefined);
    const api = makeApi({
      listAgents: vi.fn().mockResolvedValue([makeProvider([codexSession, blocked])]),
      getCodexOpenReadiness: vi.fn().mockResolvedValue(
        readinessFor({
          's-codex': { session: true, directory: true },
          's-blocked': { session: false, directory: false },
        }),
      ),
      openCodexSession: openSession,
    });
    render(<AgentsPage api={api} />);
    await screen.findByRole('heading', { level: 2, name: 'Codex' });

    const readyRow = rowFor('Codex ready');
    const openButton = await within(readyRow).findByRole('button', { name: /在 Codex 中打开会话/ });
    await waitFor(() => expect((openButton as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(openButton);
    await waitFor(() => expect(openSession).toHaveBeenCalledWith('s-codex'));

    const blockedRow = rowFor('Codex blocked');
    const blockedButton = within(blockedRow).getByRole('button', { name: /在 Codex 中打开会话/ });
    expect((blockedButton as HTMLButtonElement).disabled).toBe(true);
    expect(blockedButton.getAttribute('title')).toBe('Codex CLI 版本 9.9.9 尚未通过验证。');

    // A provider without precise session wake shows details instead of a fake open action.
    const opencode = makeProvider(
      [makeSession({ id: 's-oc', providerId: 'opencode', externalSessionId: 'oc-1', title: 'OpenCode session' })],
      { id: 'opencode', providerKey: 'opencode', displayName: 'OpenCode', source: makeSource({ id: 'agent_opencode', providerKey: 'opencode', displayName: 'OpenCode' }) },
    );
    render(<AgentsPage api={makeApi({ listAgents: vi.fn().mockResolvedValue([opencode]) })} />);
    await screen.findByRole('heading', { level: 2, name: 'OpenCode' });
    const opencodeRow = rowFor('OpenCode session');
    expect(within(opencodeRow).queryByRole('button', { name: /在 Codex 中打开会话/ })).toBeNull();
    expect(within(opencodeRow).getByRole('button', { name: /查看会话/ })).toBeTruthy();
  });

  it('exposes details, project change and unlink from the row menu', async () => {
    const session = makeSession({
      id: 's-auto',
      externalSessionId: 'auto-1',
      title: 'Linked session',
      projectId: 'p1',
      project: { id: 'p1', name: 'Alpha', status: 'active' },
      projectAssociation: 'AUTO',
      status: 'COMPLETED',
      statusNative: 'idle:succeeded',
      statusObservedAt: T,
    });
    const assign = vi.fn().mockResolvedValue([makeProvider([session])]);
    const api = makeApi({
      listAgents: vi.fn().mockResolvedValue([makeProvider([session])]),
      listProjects: vi.fn().mockResolvedValue([{ id: 'p1', name: 'Alpha', status: 'active', description: null, createdAt: 1, updatedAt: 1 } as Project]),
      assignAgentSessionProject: assign,
    });
    render(<AgentsPage api={api} />);
    await screen.findByRole('heading', { level: 2, name: 'Codex' });

    const row = rowFor('Linked session');
    expect(within(row).getByRole('link', { name: 'Project 详情' })).toBeTruthy();

    fireEvent.click(within(row).getByRole('button', { name: /更多操作/ }));
    expect(screen.getByRole('menu')).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: '查看详情' }));
    const drawer = await screen.findByRole('dialog');
    expect(within(drawer).getByText('auto-1')).toBeTruthy();
    expect(within(drawer).getByText('F:\\work\\alpha')).toBeTruthy();
    expect(within(drawer).getByText(/idle:succeeded/)).toBeTruthy();
    expect(drawer.querySelector('.agents-drawer-project')?.textContent).toContain('Alpha');

    fireEvent.click(within(drawer).getByRole('button', { name: '解除关联' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('s-auto', null));

    fireEvent.click(within(drawer).getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('filters by association and search, and pages long session lists', async () => {
    const sessions = Array.from({ length: 30 }, (_, index) =>
      makeSession({
        id: `s-${index}`,
        externalSessionId: `ext-${index}`,
        title: `Session ${index}`,
        projectAssociation: index < 3 ? 'CANDIDATE' : 'UNASSOCIATED',
        candidateProjects: index < 3 ? [makeCandidate()] : [],
        lastActivityAt: T - index * 1000,
      }),
    );
    render(<AgentsPage api={makeApi({ listAgents: vi.fn().mockResolvedValue([makeProvider(sessions)]) })} />);
    await screen.findByRole('heading', { level: 2, name: 'Codex' });

    expect(document.querySelectorAll('.agents-row')).toHaveLength(25);
    expect(screen.getByText('显示 1–25 / 30')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    expect(await screen.findByText('显示 26–30 / 30')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('筛选关联状态'), { target: { value: 'CANDIDATE' } });
    expect(document.querySelectorAll('.agents-row')).toHaveLength(3);
    expect(screen.getByText('显示 1–3 / 3')).toBeTruthy();
    expect(screen.queryByText('Session 9')).toBeNull();

    fireEvent.change(screen.getByLabelText('搜索会话'), { target: { value: 'Session 1' } });
    // Candidate rows are Session 0..2, so the search keeps only Session 1.
    expect(document.querySelectorAll('.agents-row')).toHaveLength(1);
    expect(rowFor('Session 1')).toBeTruthy();
  });

  it('does not launch anything while loading or refreshing and keeps data when refresh fails', async () => {
    const refreshSource = vi.fn().mockRejectedValue({ code: 'refresh-failed', message: '刷新失败，请重试。' });
    const api = makeApi({ refreshSource });
    render(<AgentsPage api={api} />);
    await screen.findByRole('heading', { level: 2, name: 'Codex' });
    expect(api.getCodexOpenReadiness).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole('button', { name: '刷新' }));
    await waitFor(() => expect(refreshSource).toHaveBeenCalledWith('agent_codex'));
    expect(await screen.findByText('刷新失败，请重试。')).toBeTruthy();
    expect(screen.getByText('Fix the failing build')).toBeTruthy();
    expect(api.openCodexSession).not.toHaveBeenCalled();
    expect(api.openCodexApp).not.toHaveBeenCalled();
  });

  it('shows an honest load error and retries through the API', async () => {
    const listAgents = vi
      .fn()
      .mockRejectedValueOnce({ code: 'database-error', message: '读取失败，请重试。' })
      .mockResolvedValueOnce([makeProvider([makeSession()])]);
    render(<AgentsPage api={makeApi({ listAgents })} />);
    expect(await screen.findByText('读取失败，请重试。')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('Fix the failing build')).toBeTruthy();
  });

  it('keeps the four association states distinct for an empty provider and an unavailable source', async () => {
    const unavailable = makeProvider([], {
      id: 'claude_code',
      providerKey: 'claude_code',
      displayName: 'Claude Code',
      source: makeSource({
        id: 'agent_claude_code',
        providerKey: 'claude_code',
        displayName: 'Claude Code',
        health: {
          status: 'UNAVAILABLE',
          reason: { code: 'claude-projects-missing', message: '未找到 Claude Code 会话记录目录。' },
          checkedAt: T,
        },
      }),
    });
    render(<AgentsPage api={makeApi({ listAgents: vi.fn().mockResolvedValue([unavailable]) })} />);
    await screen.findByRole('heading', { level: 2, name: 'Claude Code' });
    expect(screen.getByText(/0 个会话/)).toBeTruthy();
    expect(screen.getByText('未找到 Claude Code 会话记录目录。')).toBeTruthy();
    expect(statValue('已采集 SESSION')).toBe('0');
  });
});
