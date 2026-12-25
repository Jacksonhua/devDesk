import { fireEvent, render as rtlRender, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

import type {
  AgentProvider,
  AgentProjectCandidate,
  AgentSession,
  AgentOpenReadiness,
  DesktopApi,
  Project,
  Source,
  SourceHealthStatus,
} from './api';
import agentsPageCss from './pages/agentsPage.css?raw';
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
    refreshIntervalMs: 300_000,
    ttlMs: 900_000,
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

function availability(available: boolean, code: string, message: string) {
  return { available, code: available ? null : code, message: available ? null : message };
}

interface SessionReadinessSpec {
  desktop?: boolean;
  cli?: boolean;
  directory?: boolean;
}

interface ProviderReadinessSpec {
  defaultMethod?: 'desktop' | 'cli';
  desktop?: boolean;
  desktopMessage?: string;
  sessions?: Record<string, SessionReadinessSpec>;
}

function readinessFor(providers: Record<string, ProviderReadinessSpec>): AgentOpenReadiness {
  const mapped: AgentOpenReadiness['providers'] = {};
  for (const [providerKey, spec] of Object.entries(providers)) {
    const defaultMethod = spec.defaultMethod ?? 'desktop';
    const desktop = availability(
      spec.desktop ?? defaultMethod === 'desktop',
      defaultMethod === 'cli' ? 'desktop-app-not-offered' : 'desktop-app-not-found',
      defaultMethod === 'cli'
        ? spec.desktopMessage ?? '该 Provider 未提供桌面应用，请使用 CLI。'
        : '未找到已安装的桌面应用。',
    );
    const sessions: AgentOpenReadiness['providers'][string]['sessions'] = {};
    for (const [id, value] of Object.entries(spec.sessions ?? {})) {
      const sessionDesktop =
        value.desktop === false
          ? availability(false, 'desktop-app-not-found', '未找到已安装的桌面应用。')
          : desktop;
      sessions[id] = {
        defaultMethod,
        desktop: sessionDesktop,
        cli: availability(value.cli ?? true, 'agent-cli-not-found', '未找到 CLI。'),
        directory: availability(
          value.directory ?? true,
          'agent-directory-missing',
          '该会话未提供可验证的工作目录，无法打开。',
        ),
      };
    }
    mapped[providerKey] = {
      app:
        defaultMethod === 'desktop'
          ? desktop
          : availability(true, 'agent-cli-not-found', '未找到 CLI。'),
      defaultMethod,
      desktop,
      sessions,
    };
  }
  return { providers: mapped };
}
function makeApi(overrides: Partial<DesktopApi> = {}): DesktopApi {
  return {
    listAgents: vi.fn().mockResolvedValue([makeProvider([makeSession()])]),
    listProjects: vi.fn().mockResolvedValue([]),
    assignAgentSessionProject: vi.fn(),
    setSourceEnabled: vi.fn(),
    refreshSource: vi.fn(),
    getAgentOpenReadiness: vi
      .fn()
      .mockResolvedValue(readinessFor({ codex: { sessions: { 'internal-1': {} } } })),
    openAgentApp: vi.fn().mockResolvedValue(undefined),
    openAgentSession: vi.fn().mockResolvedValue(undefined),
    openAgentSessionDirectory: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  } as unknown as DesktopApi;
}

function rowFor(title: string): HTMLElement {
  const rows = Array.from(document.querySelectorAll<HTMLElement>('.agents-row'));
  const row = rows.find((element) => element.textContent?.includes(title));
  if (!row) throw new Error(`row not found for ${title}`);
  return row;
}

/** Workspace groups start folded; most tests explicitly open every group to reach their rows. */
function expandAllWorkspaces() {
  for (const toggle of Array.from(
    document.querySelectorAll<HTMLButtonElement>(
      '.agents-workspace-toggle[aria-expanded="false"]',
    ),
  )) {
    fireEvent.click(toggle);
  }
}

function associationBadge(row: HTMLElement): string {
  return row.querySelector('.agents-association-badge')?.textContent?.trim() ?? '';
}

describe('AgentsPage', () => {
  it('keeps association badges exclusive without rendering the removed overview cards', async () => {
    const sessions = [
      makeSession({ id: 's-auto', externalSessionId: 'auto', projectId: 'p1', project: { id: 'p1', name: 'Alpha', status: 'active' }, projectAssociation: 'AUTO', title: 'Auto session' }),
      makeSession({ id: 's-user', externalSessionId: 'user', projectId: 'p1', project: { id: 'p1', name: 'Alpha', status: 'active' }, projectAssociation: 'USER', title: 'User session' }),
      makeSession({ id: 's-candidate', externalSessionId: 'candidate', projectAssociation: 'CANDIDATE', candidateProjects: [makeCandidate()], title: 'Candidate session' }),
      makeSession({ id: 's-none', externalSessionId: 'none', projectAssociation: 'UNASSOCIATED', title: 'Free session' }),
    ];
    const api = makeApi({ listAgents: vi.fn().mockResolvedValue([makeProvider(sessions)]) });
    render(<AgentsPage api={api} />);

    await screen.findByRole('heading', { level: 2, name: 'Codex' });
    expandAllWorkspaces();
    expect(document.querySelector('.agents-stats')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Agent 会话概览' })).toBeNull();
    expect(screen.queryByText('已连接 PROVIDER')).toBeNull();
    expect(screen.queryByText('已采集 SESSION')).toBeNull();
    expect(screen.queryByText('四类互斥 · 合计 4 = 全部会话')).toBeNull();
    expect(document.querySelector('.agents-provider-card')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: '会话' })).toBeTruthy();

    // Every row carries exactly one association badge, so the four buckets are exclusive.
    expect(associationBadge(rowFor('Auto session'))).toBe('自动关联');
    expect(associationBadge(rowFor('User session'))).toBe('用户确认');
    expect(associationBadge(rowFor('Candidate session'))).toBe('候选待确认');
    expect(associationBadge(rowFor('Free session'))).toBe('未关联');
    expect(document.querySelectorAll('.agents-association-badge')).toHaveLength(4);
    expect(api.assignAgentSessionProject).not.toHaveBeenCalled();
  });

  it('does not display provider-derived lifecycle status on rows or in the drawer', async () => {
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
    expandAllWorkspaces();

    const unknownRow = rowFor('Unknown status');
    expect(within(unknownRow).queryByText('UNKNOWN')).toBeNull();
    expect(within(unknownRow).queryByText('FAILED')).toBeNull();
    expect(associationBadge(unknownRow)).toBe('未关联');
    const failedRow = rowFor('Failed status');
    expect(within(failedRow).queryByText('FAILED')).toBeNull();
    expect(within(failedRow).queryByText('COMPLETED')).toBeNull();
    expect(associationBadge(failedRow)).toBe('自动关联');
    expect(document.querySelector('.agents-table-head')?.textContent).not.toContain('状态');

    fireEvent.click(within(unknownRow).getByRole('button', { name: /更多操作/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: '查看详情' }));
    const drawer = await screen.findByRole('dialog');
    expect(within(drawer).queryByText('状态证据')).toBeNull();
    expect(within(drawer).queryByText('UNKNOWN')).toBeNull();
    expect(within(drawer).queryByText('FAILED')).toBeNull();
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
    expandAllWorkspaces();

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

  it('uses desktop by default and offers desktop and CLI choices in the session drawer', async () => {
    const codexSession = makeSession({ id: 's-codex', externalSessionId: 'codex-1', title: 'Codex ready' });
    const blocked = makeSession({ id: 's-blocked', externalSessionId: 'codex-2', title: 'Codex blocked' });
    const opencodeSession = makeSession({ id: 's-oc', providerId: 'opencode', externalSessionId: 'oc-1', title: 'OpenCode ready' });
    const claudeSession = makeSession({ id: 's-cl', providerId: 'claude_code', externalSessionId: 'cl-1', title: 'Claude ready' });
    const openSession = vi.fn().mockResolvedValue(undefined);
    const openApp = vi.fn().mockResolvedValue(undefined);
    const api = makeApi({
      listAgents: vi.fn().mockResolvedValue([
        makeProvider([codexSession, blocked]),
        makeProvider([opencodeSession], {
          id: 'opencode', providerKey: 'opencode', displayName: 'OpenCode',
          source: makeSource({ id: 'agent_opencode', providerKey: 'opencode', displayName: 'OpenCode' }),
        }),
        makeProvider([claudeSession], {
          id: 'claude_code', providerKey: 'claude_code', displayName: 'Claude Code',
          source: makeSource({ id: 'agent_claude_code', providerKey: 'claude_code', displayName: 'Claude Code' }),
        }),
      ]),
      getAgentOpenReadiness: vi.fn().mockResolvedValue(
        readinessFor({
          codex: {
            sessions: {
              's-codex': {},
              's-blocked': { desktop: false, cli: false, directory: false },
            },
          },
          opencode: { sessions: { 's-oc': {} } },
          claude_code: { defaultMethod: 'cli', desktop: false, desktopMessage: 'Claude Code 未提供桌面应用，请使用 CLI。', sessions: { 's-cl': {} } },
        }),
      ),
      openAgentSession: openSession,
      openAgentApp: openApp,
    });
    render(<AgentsPage api={api} />);
    await screen.findByRole('heading', { level: 2, name: 'Claude Code' });
    expandAllWorkspaces();

    for (const [providerName, key] of [
      ['Codex', 'codex'],
      ['OpenCode', 'opencode'],
      ['Claude Code', 'claude_code'],
    ]) {
      const button = screen.getByRole('button', { name: `打开 ${providerName} 应用` });
      await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(button);
      await waitFor(() => expect(openApp).toHaveBeenCalledWith(key));
      await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
    }

    for (const [title, sessionId, methodHint] of [
      ['Codex ready', 's-codex', '打开 Codex 桌面应用（桌面应用不会定位到具体会话）'],
      ['OpenCode ready', 's-oc', '打开 OpenCode 桌面应用（桌面应用不会定位到具体会话）'],
      ['Claude ready', 's-cl', '在终端中继续会话（Claude Code CLI）'],
    ]) {
      const button = within(rowFor(title)).getByRole('button', { name: `打开 ${title}` }) as HTMLButtonElement;
      await waitFor(() => expect(button.disabled).toBe(false));
      expect(button.getAttribute('title')).toBe(methodHint);
      fireEvent.click(button);
      await waitFor(() => expect(openSession).toHaveBeenLastCalledWith(sessionId));
      await waitFor(() => expect(button.disabled).toBe(false));
    }
    expect(openSession).toHaveBeenCalledTimes(3);

    fireEvent.click(within(rowFor('OpenCode ready')).getByRole('button', { name: 'OpenCode ready' }));
    let drawer = await screen.findByRole('dialog');
    expect(within(drawer).getByRole('button', { name: '打开 OpenCode 桌面应用' })).toBeTruthy();
    expect(within(drawer).getByRole('button', { name: '在终端中继续会话（CLI）' })).toBeTruthy();
    expect(within(drawer).getAllByText('默认')).toHaveLength(1);
    const desktopChoice = within(drawer).getByRole('button', { name: '打开 OpenCode 桌面应用' }) as HTMLButtonElement;
    await waitFor(() => expect(desktopChoice.disabled).toBe(false));
    fireEvent.click(desktopChoice);
    await waitFor(() => expect(openSession).toHaveBeenLastCalledWith('s-oc', 'desktop'));
    await waitFor(() => expect(desktopChoice.disabled).toBe(false));
    const cliChoice = within(drawer).getByRole('button', { name: '在终端中继续会话（CLI）' }) as HTMLButtonElement;
    fireEvent.click(cliChoice);
    await waitFor(() => expect(openSession).toHaveBeenLastCalledWith('s-oc', 'cli'));
    await waitFor(() => expect(cliChoice.disabled).toBe(false));
    fireEvent.click(within(drawer).getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    fireEvent.click(within(rowFor('Claude ready')).getByRole('button', { name: 'Claude ready' }));
    drawer = await screen.findByRole('dialog');
    const claudeDesktop = within(drawer).getByRole('button', { name: '打开 Claude Code 桌面应用' }) as HTMLButtonElement;
    expect(claudeDesktop.disabled).toBe(true);
    expect(claudeDesktop.getAttribute('title')).toBe('Claude Code 未提供桌面应用，请使用 CLI。');
    expect(within(drawer).getByText('Claude Code 未提供桌面应用，请使用 CLI。')).toBeTruthy();
    const claudeCli = within(drawer).getByRole('button', { name: '在终端中继续会话（CLI）' }) as HTMLButtonElement;
    expect(claudeCli.disabled).toBe(false);
    expect(within(drawer).getAllByText('默认')).toHaveLength(1);
    fireEvent.click(claudeCli);
    await waitFor(() => expect(openSession).toHaveBeenLastCalledWith('s-cl', 'cli'));
    fireEvent.click(within(drawer).getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    const blockedButton = within(rowFor('Codex blocked')).getByRole('button', { name: '打开 Codex blocked' }) as HTMLButtonElement;
    expect(blockedButton.disabled).toBe(true);
    expect(blockedButton.getAttribute('title')).toBe('未找到已安装的桌面应用。');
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
    expandAllWorkspaces();

    const row = rowFor('Linked session');
    const projectLink = within(row).getByRole('link', { name: '查看 Project 详情：Alpha' });
    expect(projectLink.getAttribute('href')).toBe('/projects/p1');

    fireEvent.click(within(row).getByRole('button', { name: /更多操作/ }));
    expect(screen.getByRole('menu')).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: '查看详情' }));
    const drawer = await screen.findByRole('dialog');
    expect(within(drawer).getByText('auto-1')).toBeTruthy();
    expect(within(drawer).getByText('F:\\work\\alpha')).toBeTruthy();
    expect(within(drawer).queryByText(/idle:succeeded/)).toBeNull();
    expect(drawer.querySelector('.agents-drawer-project')?.textContent).toContain('Alpha');

    fireEvent.click(within(drawer).getByRole('button', { name: '解除关联' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('s-auto', null));

    fireEvent.click(within(drawer).getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('groups sessions into collapsible per-provider workspace blocks', async () => {
    const codex = makeProvider([
      makeSession({
        id: 'c-a1', title: 'Codex Alpha one', sourceGroupKey: 'codex-a', sourceGroupLabel: 'Codex Alpha',
        lastActivityAt: T - 1000,
      }),
      makeSession({
        id: 'c-a2', title: 'Codex Alpha two', sourceGroupKey: 'codex-a', sourceGroupLabel: 'Codex Alpha',
        lastActivityAt: T - 2000,
      }),
      makeSession({
        id: 'c-b1', title: 'Codex Beta one', sourceGroupKey: 'codex-b', sourceGroupLabel: 'Codex Beta',
        lastActivityAt: T - 3000,
      }),
      makeSession({
        id: 'c-unc', title: 'Codex uncategorized', sourceGroupKey: null, sourceGroupLabel: null,
        lastActivityAt: T - 4000,
      }),
    ]);
    const opencode = makeProvider(
      [
        makeSession({
          id: 'o-a1', providerId: 'opencode', title: 'OpenCode Alpha one',
          sourceGroupKey: 'oc-a', sourceGroupLabel: 'OpenCode Alpha', lastActivityAt: T - 5000,
        }),
      ],
      {
        id: 'opencode', providerKey: 'opencode', displayName: 'OpenCode',
        source: makeSource({ id: 'agent_opencode', providerKey: 'opencode', displayName: 'OpenCode' }),
      },
    );
    render(<AgentsPage api={makeApi({ listAgents: vi.fn().mockResolvedValue([codex, opencode]) })} />);
    await screen.findByRole('heading', { level: 2, name: 'OpenCode' });

    const alphaToggle = screen.getByRole('button', { name: 'Codex · Codex Alpha 工作区，2 个会话' }) as HTMLButtonElement;
    const betaToggle = screen.getByRole('button', { name: 'Codex · Codex Beta 工作区，1 个会话' }) as HTMLButtonElement;
    const opencodeToggle = screen.getByRole('button', { name: 'OpenCode · OpenCode Alpha 工作区，1 个会话' }) as HTMLButtonElement;
    expect(screen.getByRole('button', { name: 'Codex · 未归类 工作区，1 个会话' })).toBeTruthy();

    // All workspace blocks start folded: group headers stay visible but no session row is.
    expect(document.querySelectorAll('.agents-row')).toHaveLength(0);
    expect(alphaToggle.getAttribute('aria-expanded')).toBe('false');
    expect(betaToggle.getAttribute('aria-expanded')).toBe('false');
    expect(opencodeToggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Codex Alpha one')).toBeNull();
    expect(screen.queryByText('Codex Alpha two')).toBeNull();

    // Opening one group reveals only its own rows; other folded groups stay folded.
    fireEvent.click(alphaToggle);
    expect(alphaToggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Codex Alpha one')).toBeTruthy();
    expect(screen.getByText('Codex Alpha two')).toBeTruthy();
    expect(screen.queryByText('Codex Beta one')).toBeNull();
    expect(screen.queryByText('OpenCode Alpha one')).toBeNull();
    expect(screen.queryByText('Codex uncategorized')).toBeNull();

    fireEvent.click(betaToggle);
    expect(betaToggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Codex Beta one')).toBeTruthy();
    expect(opencodeToggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('OpenCode Alpha one')).toBeNull();

    fireEvent.click(alphaToggle);
    expect(alphaToggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Codex Alpha one')).toBeNull();
    expect(screen.getByText('Codex Beta one')).toBeTruthy();

    fireEvent.click(alphaToggle);
    expect(alphaToggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Codex Alpha one')).toBeTruthy();

    fireEvent.click(opencodeToggle);
    expect(opencodeToggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('OpenCode Alpha one')).toBeTruthy();
  });

  it('filters by association and search, and pages long session lists', async () => {
    const sessions = Array.from({ length: 30 }, (_, index) =>
      makeSession({
        id: `s-${index}`,
        externalSessionId: `ext-${index}`,
        title: `Session ${index}`,
        projectAssociation: index < 3 ? 'CANDIDATE' : 'UNASSOCIATED',
        candidateProjects: index < 3 ? [makeCandidate()] : [],
        sourceGroupKey: index < 10 ? 'group-a' : index < 20 ? 'group-b' : 'group-c',
        sourceGroupLabel: index < 10 ? 'Workspace A' : index < 20 ? 'Workspace B' : 'Workspace C',
        lastActivityAt: T - index * 1000,
      }),
    );
    render(<AgentsPage api={makeApi({ listAgents: vi.fn().mockResolvedValue([makeProvider(sessions)]) })} />);
    await screen.findByRole('heading', { level: 2, name: 'Codex' });

    // Folded by default: all three group headers are visible without expanding any session.
    expect(document.querySelectorAll('.agents-row')).toHaveLength(0);
    expect(document.querySelectorAll('.agents-workspace-toggle')).toHaveLength(3);
    expect(screen.getByText('本页 30 个会话 · 共 30 个')).toBeTruthy();
    expandAllWorkspaces();

    // Workspace groups stay whole on a page; two groups fit on page one, the third moves alone.
    expect(document.querySelectorAll('.agents-row')).toHaveLength(20);
    expect(screen.getByText('本页 20 个会话 · 共 30 个')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    expect(await screen.findByText('本页 10 个会话 · 共 30 个')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('筛选关联状态'), { target: { value: 'CANDIDATE' } });
    expect(document.querySelectorAll('.agents-row')).toHaveLength(3);
    expect(screen.getByText('本页 3 个会话 · 共 3 个')).toBeTruthy();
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
    expandAllWorkspaces();
    expect(api.getAgentOpenReadiness).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole('button', { name: '刷新' }));
    await waitFor(() => expect(refreshSource).toHaveBeenCalledWith('agent_codex'));
    expect(await screen.findByText('刷新失败，请重试。')).toBeTruthy();
    expect(screen.getByText('Fix the failing build')).toBeTruthy();
    expect(api.openAgentSession).not.toHaveBeenCalled();
    expect(api.openAgentApp).not.toHaveBeenCalled();
  });

  it('shows an honest load error and retries through the API', async () => {
    const listAgents = vi
      .fn()
      .mockRejectedValueOnce({ code: 'database-error', message: '读取失败，请重试。' })
      .mockResolvedValueOnce([makeProvider([makeSession()])]);
    render(<AgentsPage api={makeApi({ listAgents })} />);
    expect(await screen.findByText('读取失败，请重试。')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await screen.findByRole('heading', { level: 2, name: 'Codex' });
    expandAllWorkspaces();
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
    expect(screen.getByLabelText('Claude Code 摘要').textContent).toContain('会话0');
    // Detailed health stays collapsed in the diagnostics area until asked for.
    expect(screen.queryByText('未找到 Claude Code 会话记录目录。')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Claude Code 诊断与来源详情' }));
    expect(screen.getByText('未找到 Claude Code 会话记录目录。')).toBeTruthy();
  });

  it('filters sessions by Provider and Project, combines filters and clears them', async () => {
    const alpha = { id: 'p1', name: 'Alpha', status: 'active' } as const;
    const beta = { id: 'p2', name: 'Beta', status: 'active' } as const;
    const codexProvider = makeProvider([
      makeSession({
        id: 'c-auto', externalSessionId: 'c1', title: 'Codex Alpha',
        projectId: 'p1', project: alpha, projectAssociation: 'AUTO',
      }),
      makeSession({ id: 'c-none', externalSessionId: 'c2', title: 'Codex free', projectAssociation: 'UNASSOCIATED' }),
    ]);
    const opencodeProvider = makeProvider(
      [
        makeSession({
          id: 'o-auto', providerId: 'opencode', externalSessionId: 'o1', title: 'OpenCode Beta',
          projectId: 'p2', project: beta, projectAssociation: 'AUTO',
        }),
        makeSession({
          id: 'o-none', providerId: 'opencode', externalSessionId: 'o2', title: 'OpenCode free',
          projectAssociation: 'UNASSOCIATED',
        }),
        makeSession({
          id: 'o-cand', providerId: 'opencode', externalSessionId: 'o3', title: 'OpenCode candidate',
          projectAssociation: 'CANDIDATE', candidateProjects: [makeCandidate()],
        }),
      ],
      {
        id: 'opencode', providerKey: 'opencode', displayName: 'OpenCode',
        source: makeSource({ id: 'agent_opencode', providerKey: 'opencode', displayName: 'OpenCode' }),
      },
    );
    render(
      <AgentsPage
        api={makeApi({
          listAgents: vi.fn().mockResolvedValue([codexProvider, opencodeProvider]),
          listProjects: vi.fn().mockResolvedValue([
            { ...alpha, description: null, createdAt: 1, updatedAt: 1 } as Project,
            { ...beta, description: null, createdAt: 1, updatedAt: 1 } as Project,
          ]),
        })}
      />,
    );
    await screen.findByRole('heading', { level: 2, name: 'OpenCode' });
    expandAllWorkspaces();
    expect(document.querySelectorAll('.agents-row')).toHaveLength(5);
    const providerFilter = screen.getByLabelText('筛选 Provider') as HTMLSelectElement;
    const projectFilter = screen.getByLabelText('筛选 Project') as HTMLSelectElement;
    expect(Array.from(providerFilter.options).map((option) => option.textContent)).toEqual([
      '全部', 'Codex', 'OpenCode',
    ]);
    expect(Array.from(projectFilter.options).map((option) => option.textContent)).toEqual([
      '全部', '未关联 Project', 'Alpha', 'Beta',
    ]);

    fireEvent.change(providerFilter, { target: { value: 'opencode' } });
    expect(document.querySelectorAll('.agents-row')).toHaveLength(3);
    expect(screen.queryByText('Codex Alpha')).toBeNull();
    fireEvent.change(projectFilter, { target: { value: 'p2' } });
    expect(document.querySelectorAll('.agents-row')).toHaveLength(1);
    expect(rowFor('OpenCode Beta')).toBeTruthy();
    expect(screen.getByText('1 / 5')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('筛选关联状态'), { target: { value: 'CANDIDATE' } });
    expect(document.querySelectorAll('.agents-row')).toHaveLength(0);
    expect(screen.getByText('没有符合当前筛选的会话。')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
    expect(document.querySelectorAll('.agents-row')).toHaveLength(5);
    fireEvent.change(projectFilter, { target: { value: 'UNASSOCIATED' } });
    // Sessions without an assigned Project include both explicit unassociated and pending candidates.
    expect(
      Array.from(document.querySelectorAll('.agents-row .agents-session-open'))
        .map((el) => el.textContent)
        .sort(),
    ).toEqual(['Codex free', 'OpenCode candidate', 'OpenCode free']);
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));

    fireEvent.change(providerFilter, { target: { value: 'codex' } });
    fireEvent.click(screen.getByRole('button', { name: '只看待确认' }));
    expect(document.querySelectorAll('.agents-row')).toHaveLength(1);
    expect(rowFor('OpenCode candidate')).toBeTruthy();
    expect(screen.getByText('1 / 5')).toBeTruthy();
  });

  it('sorts sessions by recent activity or source time', async () => {
    const sessions = [
      makeSession({ id: 'a', externalSessionId: 'a', title: 'Session A', startedAt: T - 3000, lastActivityAt: T - 1000 }),
      makeSession({ id: 'b', externalSessionId: 'b', title: 'Session B', startedAt: T - 2000, lastActivityAt: T - 3000 }),
      makeSession({ id: 'c', externalSessionId: 'c', title: 'Session C', startedAt: T - 1000, lastActivityAt: T - 2000 }),
    ];
    render(<AgentsPage api={makeApi({ listAgents: vi.fn().mockResolvedValue([makeProvider(sessions)]) })} />);
    await screen.findByRole('heading', { level: 2, name: 'Codex' });
    expandAllWorkspaces();
    const order = () =>
      Array.from(document.querySelectorAll('.agents-row .agents-session-open')).map((el) => el.textContent);
    expect(order()).toEqual(['Session A', 'Session C', 'Session B']);

    const sort = screen.getByLabelText('排序会话') as HTMLSelectElement;
    expect(Array.from(sort.options).map((option) => option.textContent)).toEqual([
      '最近活动', '最早活动', '来源时间',
    ]);
    fireEvent.change(sort, { target: { value: 'started_desc' } });
    expect(order()).toEqual(['Session C', 'Session B', 'Session A']);
    fireEvent.change(sort, { target: { value: 'activity_asc' } });
    expect(order()).toEqual(['Session B', 'Session C', 'Session A']);
  });

  it('refreshes every enabled provider from the header and reports a partial failure', async () => {
    const codexProvider = makeProvider([
      makeSession({ id: 'c1', externalSessionId: 'c1', title: 'Codex session' }),
    ]);
    const opencodeProvider = makeProvider(
      [makeSession({ id: 'o1', providerId: 'opencode', externalSessionId: 'o1', title: 'OpenCode session' })],
      {
        id: 'opencode', providerKey: 'opencode', displayName: 'OpenCode',
        source: makeSource({ id: 'agent_opencode', providerKey: 'opencode', displayName: 'OpenCode' }),
      },
    );
    const disabledProvider = makeProvider(
      [makeSession({ id: 'd1', providerId: 'claude_code', externalSessionId: 'd1', title: 'Claude session' })],
      {
        id: 'claude_code', providerKey: 'claude_code', displayName: 'Claude Code',
        source: makeSource({
          id: 'agent_claude_code', providerKey: 'claude_code', displayName: 'Claude Code', enabled: false,
        }),
      },
    );
    const refreshSource = vi
      .fn()
      .mockResolvedValueOnce(makeSource())
      .mockRejectedValueOnce({ code: 'agent-opencode-sync-failed', message: 'OpenCode 同步失败，请重试。' });
    const listAgents = vi.fn().mockResolvedValue([codexProvider, opencodeProvider, disabledProvider]);
    render(
      <AgentsPage
        api={makeApi({
          listAgents,
          refreshSource,
        })}
      />,
    );
    await screen.findByRole('heading', { level: 2, name: 'OpenCode' });
    expandAllWorkspaces();
    fireEvent.click(screen.getByRole('button', { name: '刷新来源' }));
    await waitFor(() => expect(refreshSource).toHaveBeenCalledTimes(2));
    expect(refreshSource).toHaveBeenNthCalledWith(1, 'agent_codex');
    expect(refreshSource).toHaveBeenNthCalledWith(2, 'agent_opencode');
    expect(await screen.findByText('OpenCode 同步失败，请重试。')).toBeTruthy();
    await waitFor(() => expect(listAgents).toHaveBeenCalledTimes(2));
    expect(screen.getByText('Codex session')).toBeTruthy();
    expect(screen.getByText('OpenCode session')).toBeTruthy();
    expect(screen.getByRole('button', { name: '刷新来源' })).toBeTruthy();
  });

  it('toggles a provider source and expands its diagnostics on demand', async () => {
    const source = makeSource();
    const setSourceEnabled = vi.fn().mockResolvedValue(makeSource({ enabled: false }));
    render(
      <AgentsPage
        api={makeApi({
          setSourceEnabled,
          listAgents: vi.fn().mockResolvedValue([makeProvider([makeSession()], { source })]),
        })}
      />,
    );
    await screen.findByRole('heading', { level: 2, name: 'Codex' });
    expect(screen.queryByText('来源健康')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Codex 诊断与来源详情' }));
    expect(screen.getByText('来源健康')).toBeTruthy();
    expect(screen.getByText('数据鲜度')).toBeTruthy();
    expect(document.querySelectorAll('.agents-diagnostics-status')).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: 'Codex 诊断与来源详情' }));
    expect(screen.queryByText('来源健康')).toBeNull();

    const toggle = screen.getByLabelText('启用 Codex') as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    fireEvent.click(toggle);
    await waitFor(() => expect(setSourceEnabled).toHaveBeenCalledWith('agent_codex', false));
    await waitFor(() => expect((screen.getByLabelText('启用 Codex') as HTMLInputElement).checked).toBe(false));
    expect(screen.getByText('已停用')).toBeTruthy();
  });

  it('lets diagnostics columns size by the provider card and keeps only the status labels unbroken', () => {
    const css = agentsPageCss.replace(/\s+/g, ' ');
    expect(css).toMatch(
      /\.agents-diagnostics-grid\s*\{[^}]*grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(min\(100%,\s*210px\),\s*1fr\)\)/,
    );
    expect(css).toMatch(/\.agents-diagnostics-status\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(css).toMatch(
      /\.agents-diagnostics-status\s*>\s*span:not\(\.ui-badge\)\s*\{[^}]*white-space:\s*nowrap/,
    );
    expect(css).not.toMatch(/\.agents-diagnostics-grid dd\s*\{[^}]*white-space:\s*nowrap/);
    expect(css).toMatch(/\.agents-diagnostics-reason\s*\{[^}]*line-height:\s*1\.5/);
  });

  it('opens the Codex app only after an explicit click and shows the real failure', async () => {
    const openAgentApp = vi.fn().mockRejectedValue({
      code: 'codex-open-failed',
      message: '无法启动 Codex，请确认安装与权限后重试。',
    });
    render(<AgentsPage api={makeApi({ openAgentApp })} />);
    await screen.findByRole('heading', { level: 2, name: 'Codex' });
    expandAllWorkspaces();
    const appButton = await screen.findByRole('button', { name: '打开 Codex 应用' });
    await waitFor(() => expect((appButton as HTMLButtonElement).disabled).toBe(false));
    expect(openAgentApp).not.toHaveBeenCalled();
    fireEvent.click(appButton);
    expect(await screen.findByText('无法启动 Codex，请确认安装与权限后重试。')).toBeTruthy();
    expect(openAgentApp).toHaveBeenCalledWith('codex');
    expect(screen.getByText('Fix the failing build')).toBeTruthy();
  });

  it('links a Project only for a confirmed active direct association', async () => {
    const active = { id: 'p1', name: 'Alpha', status: 'active' } as const;
    const archived = { id: 'p2', name: 'Old', status: 'archived' } as const;
    const sessions = [
      makeSession({ id: 'auto', externalSessionId: 'auto', title: 'Auto project', projectId: 'p1', project: active, projectAssociation: 'AUTO' }),
      makeSession({ id: 'user', externalSessionId: 'user', title: 'User project', projectId: 'p1', project: active, projectAssociation: 'USER' }),
      makeSession({ id: 'candidate', externalSessionId: 'cand', title: 'Candidate project', projectAssociation: 'CANDIDATE', candidateProjects: [makeCandidate()] }),
      makeSession({ id: 'free', externalSessionId: 'free', title: 'Free project', projectAssociation: 'UNASSOCIATED' }),
      makeSession({ id: 'archived', externalSessionId: 'arch', title: 'Archived project', projectId: 'p2', project: archived, projectAssociation: 'USER' }),
    ];
    render(<AgentsPage api={makeApi({ listAgents: vi.fn().mockResolvedValue([makeProvider(sessions)]) })} />);
    await screen.findByRole('heading', { level: 2, name: 'Codex' });
    expandAllWorkspaces();
    for (const title of ['Auto project', 'User project']) {
      const link = within(rowFor(title)).getByRole('link', { name: '查看 Project 详情：Alpha' });
      expect(link.getAttribute('href')).toBe('/projects/p1');
    }
    for (const title of ['Candidate project', 'Free project', 'Archived project']) {
      expect(within(rowFor(title)).queryByRole('link', { name: /查看 Project 详情/ })).toBeNull();
    }
  });
});
