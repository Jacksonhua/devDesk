import { fireEvent, render as rtlRender, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

import type { AgentProvider, AgentSession, DesktopApi, Project, Source } from './api';
import AgentsPage from './pages/AgentsPage';

const T = 1_798_000_000_000;

function render(ui: ReactElement) {
  return rtlRender(<MemoryRouter>{ui}</MemoryRouter>);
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
    title: null,
    workingDirectory: 'C:\\work\\demo',
    sourceReference: 'sessions/2026/12/23/rollout-1.jsonl.zst',
    status: 'UNKNOWN',
    statusNative: null,
    statusObservedAt: null,
    startedAt: T - 2_000,
    endedAt: null,
    lastActivityAt: null,
    collectedAt: T,
    createdAt: T - 2_000,
    updatedAt: T - 2_000,
    ...overrides,
  };
}

function makeSource(overrides: Partial<Source> = {}): Source {
  return {
    id: 'agent_codex',
    sourceType: 'AGENT',
    providerKey: 'codex',
    displayName: 'Codex',
    enabled: true,
    health: { status: 'AVAILABLE', reason: null, checkedAt: T - 1000 },
    ttlMs: 300_000,
    freshness: 'FRESH',
    lastSuccessAt: T,
    latestSync: {
      id: 'sync-1',
      sourceId: 'agent_codex',
      startedAt: T - 1000,
      finishedAt: T,
      result: 'SUCCEEDED',
      error: null,
      coverage: [],
    },
    history: [],
    scopes: [],
    ...overrides,
  };
}

function makeProvider(overrides: Partial<AgentProvider> = {}): AgentProvider {
  return {
    id: 'codex',
    providerKey: 'codex',
    displayName: 'Codex',
    adapterKey: 'codex',
    source: makeSource(),
    sessions: [makeSession()],
    ...overrides,
  };
}

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: 'project-1',
    name: 'Alpha',
    description: null,
    status: 'active',
    mergedIntoProjectId: null,
    createdAt: 1,
    updatedAt: 1,
    paths: [],
    repos: [],
    repoCandidates: [],
    ...overrides,
  };
}

function makeApi(overrides: Partial<DesktopApi> = {}): DesktopApi {
  return {
    listAgents: vi.fn().mockResolvedValue([makeProvider()]),
    listProjects: vi.fn().mockResolvedValue([]),
    assignAgentSessionProject: vi.fn(),
    getCodexOpenReadiness: vi.fn().mockResolvedValue({ app: { available: true, code: null, message: null }, sessions: {} }),
    openCodexApp: vi.fn().mockResolvedValue(undefined),
    openCodexSession: vi.fn().mockResolvedValue(undefined),
    openCodexSessionDirectory: vi.fn().mockResolvedValue(undefined),
    setSourceEnabled: vi.fn(),
    refreshSource: vi.fn(),
    ...overrides,
  } as unknown as DesktopApi;
}

describe('AgentsPage', () => {
  it('shows loading, then real provider facts and explicit session metadata separately', async () => {
    let resolve!: (providers: AgentProvider[]) => void;
    const load = new Promise<AgentProvider[]>((accept) => { resolve = accept; });
    const api = makeApi({ listAgents: vi.fn().mockReturnValue(load) });
    render(<AgentsPage api={api} />);

    expect(screen.getByText('正在读取 Agents…')).toBeTruthy();
    resolve([makeProvider()]);

    expect(await screen.findByRole('heading', { level: 2, name: 'Codex' })).toBeTruthy();
    expect(screen.getByText('来源健康')).toBeTruthy();
    expect(screen.getByText('AVAILABLE')).toBeTruthy();
    expect(screen.getByText('FRESH')).toBeTruthy();
    expect(screen.getByText('SUCCEEDED')).toBeTruthy();
    expect(screen.getByText('最近成功确认')).toBeTruthy();
    expect(screen.getByText('1 个会话已确认')).toBeTruthy();
    expect(screen.getByText('session-1')).toBeTruthy();
    expect(screen.getByText('未提供显式标题')).toBeTruthy();
    expect(screen.getAllByText('UNKNOWN').length).toBeGreaterThan(0);
    expect(screen.getByText('C:\\work\\demo')).toBeTruthy();
    expect(screen.getByText('只读来源 · 仅元数据')).toBeTruthy();
    expect(screen.getByText('不读取对话正文、推理或工具输出')).toBeTruthy();
    expect(api.listAgents).toHaveBeenCalledOnce();
  });

  it('distinguishes an empty healthy source from an unavailable source', async () => {
    const api = makeApi({
      listAgents: vi.fn().mockResolvedValue([
        makeProvider({
          source: makeSource({
            health: { status: 'UNAVAILABLE', reason: { code: 'codex-cli-missing', message: '未找到随桌面应用安装的 Codex CLI。' }, checkedAt: T },
            freshness: 'UNVERIFIED',
            lastSuccessAt: null,
            latestSync: null,
          }),
          sessions: [],
        }),
      ]),
    });
    const { rerender } = render(<AgentsPage api={api} />);
    expect(await screen.findByText('来源当前不可用')).toBeTruthy();
    expect(screen.getAllByText('未找到随桌面应用安装的 Codex CLI。').length).toBeGreaterThan(0);
    expect(screen.queryByText('尚无已同步会话')).toBeNull();

    const emptyApi = makeApi({
      listAgents: vi.fn().mockResolvedValue([makeProvider({ sessions: [] })]),
    });
    rerender(<AgentsPage api={emptyApi} />);
    expect(await screen.findByText('尚无已同步会话')).toBeTruthy();
    expect(screen.queryByText('来源当前不可用')).toBeNull();
  });

  it('toggles the unique Source and shows the real updated state', async () => {
    const source = makeSource();
    const disabled = makeSource({ enabled: false });
    const api = makeApi({
      setSourceEnabled: vi.fn().mockResolvedValue(disabled),
      listAgents: vi.fn().mockResolvedValue([makeProvider({ source })]),
    });
    render(<AgentsPage api={api} />);
    const checkbox = await screen.findByRole('checkbox', { name: '启用 Codex' });
    expect((checkbox as HTMLInputElement).checked).toBe(true);

    fireEvent.click(checkbox);
    expect(api.setSourceEnabled).toHaveBeenCalledWith('agent_codex', false);
    await waitFor(() => expect(screen.getByText('已停用')).toBeTruthy());
    expect((screen.getByRole('button', { name: '刷新来源' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('session-1')).toBeTruthy();
  });

  it('refreshes the source, reloads the real session view and keeps data on failure', async () => {
    const first = makeProvider();
    const refreshedSession = makeSession({ externalSessionId: 'session-2', id: 'internal-2' });
    const refreshed = makeProvider({ sessions: [makeSession(), refreshedSession] });
    const refreshSource = vi.fn().mockResolvedValue(makeSource());
    const listAgents = vi.fn().mockResolvedValueOnce([first]).mockResolvedValueOnce([refreshed]);
    const api = makeApi({ refreshSource, listAgents });
    const { unmount } = render(<AgentsPage api={api} />);
    await screen.findByText('session-1');
    fireEvent.click(screen.getByRole('button', { name: '刷新来源' }));
    expect(refreshSource).toHaveBeenCalledWith('agent_codex');
    expect(await screen.findByText('session-2')).toBeTruthy();
    expect(listAgents).toHaveBeenCalledTimes(2);
    unmount();

    const failingApi = makeApi({
      refreshSource: vi.fn().mockRejectedValue({ code: 'source-disabled', message: '来源刷新失败。' }),
      listAgents: vi.fn().mockResolvedValue([first]),
    });
    render(<AgentsPage api={failingApi} />);
    await screen.findByText('session-1');
    fireEvent.click(screen.getByRole('button', { name: '刷新来源' }));
    expect((await screen.findByRole('alert')).textContent).toContain('来源刷新失败。');
    expect(screen.getByText('session-1')).toBeTruthy();
  });

  it('shows an honest load error and retries through the real API', async () => {
    const api = makeApi({
      listAgents: vi.fn()
        .mockRejectedValueOnce({ code: 'database-error', message: '读取失败。' })
        .mockResolvedValueOnce([makeProvider()]),
    });
    render(<AgentsPage api={api} />);
    expect(await screen.findByText('无法读取 Agents')).toBeTruthy();
    expect(screen.getByText('读取失败。')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Codex' })).toBeTruthy();
  });

  it('groups sessions by Codex native projects and puts unclassified sessions last', async () => {
    const sessions = [
      makeSession({ id: 'external-1', externalSessionId: 'unclassified-session' }),
      makeSession({
        id: 'alpha-1',
        externalSessionId: 'alpha-session',
        sourceGroupKey: 'p-alpha',
        sourceGroupLabel: 'Alpha',
      }),
      makeSession({
        id: 'alpha-2',
        externalSessionId: 'alpha-session-2',
        sourceGroupKey: 'p-alpha',
        sourceGroupLabel: 'Alpha',
      }),
    ];
    render(
      <AgentsPage
        api={makeApi({ listAgents: vi.fn().mockResolvedValue([makeProvider({ sessions })]) })}
      />,
    );
    const headings = await screen.findAllByRole('heading', { level: 3 });
    expect(headings.map((heading) => heading.textContent)).toEqual(['Alpha', '未归类']);
    expect(screen.getByText('2 个会话')).toBeTruthy();
    expect(screen.getByText('1 个会话')).toBeTruthy();
    expect(
      screen.getByRole('list', { name: 'Codex · Alpha 会话' }).textContent,
    ).toContain('alpha-session');
    expect(
      screen.getByRole('list', { name: 'Codex · 未归类 会话' }).textContent,
    ).toContain('unclassified-session');

    const alphaToggle = screen.getByRole('button', { name: 'Alpha' });
    const unclassifiedToggle = screen.getByRole('button', { name: '未归类' });
    expect(alphaToggle.getAttribute('aria-expanded')).toBe('true');
    expect(unclassifiedToggle.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(alphaToggle);
    expect(alphaToggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('list', { name: 'Codex · Alpha 会话' })).toBeNull();
    expect(screen.getByRole('list', { name: 'Codex · 未归类 会话' })).toBeTruthy();
    fireEvent.click(alphaToggle);
    expect(alphaToggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('list', { name: 'Codex · Alpha 会话' })).toBeTruthy();
    fireEvent.click(unclassifiedToggle);
    expect(screen.queryByRole('list', { name: 'Codex · 未归类 会话' })).toBeNull();
    expect(screen.getByRole('list', { name: 'Codex · Alpha 会话' })).toBeTruthy();
  });

  it('distinguishes auto, user, candidate and unassociated states and persists a user choice', async () => {
    const projectAlpha = makeProject({ id: 'p-alpha', name: 'Alpha' });
    const projectBeta = makeProject({ id: 'p-beta', name: 'Beta' });
    const auto = makeSession({
      id: 'auto',
      externalSessionId: 'auto-session',
      projectId: 'p-alpha',
      project: { id: 'p-alpha', name: 'Alpha', status: 'active' },
      projectAssociation: 'AUTO',
    });
    const candidate = makeSession({
      id: 'candidate',
      externalSessionId: 'candidate-session',
      projectAssociation: 'CANDIDATE',
      candidateProjects: [
        { id: 'p-alpha', name: 'Alpha' },
        { id: 'p-beta', name: 'Beta' },
      ],
    });
    const assigned = {
      ...candidate,
      projectId: 'p-beta',
      project: { id: 'p-beta', name: 'Beta', status: 'active' as const },
      projectAssociation: 'USER' as const,
      candidateProjects: [],
    };
    const providers = [makeProvider({ sessions: [auto, candidate] })];
    const updatedProviders = [makeProvider({ sessions: [auto, assigned] })];
    const assignAgentSessionProject = vi.fn().mockResolvedValue(updatedProviders);
    render(
      <AgentsPage
        api={makeApi({
          listAgents: vi.fn().mockResolvedValue(providers),
          listProjects: vi.fn().mockResolvedValue([projectAlpha, projectBeta]),
          assignAgentSessionProject,
        })}
      />,
    );
    expect(await screen.findByText('自动关联')).toBeTruthy();
    expect(screen.getAllByText('候选待确认').length).toBeGreaterThan(0);
    expect(screen.getAllByText('候选：Alpha / Beta').length).toBeGreaterThan(0);

    const select = screen.getByRole('combobox', {
      name: '设置会话 candidate-session 的项目',
    });
    fireEvent.change(select, { target: { value: 'p-beta' } });
    await waitFor(() =>
      expect(assignAgentSessionProject).toHaveBeenCalledWith('candidate', 'p-beta'),
    );
    expect(await screen.findByText('用户确认')).toBeTruthy();
    expect(screen.getAllByText('Beta').length).toBeGreaterThan(0);
  });

  it('lets the user keep an ambiguous session unassociated and shows assignment errors in place', async () => {
    const project = makeProject();
    const candidate = makeSession({
      id: 'candidate',
      externalSessionId: 'candidate-session',
      projectAssociation: 'CANDIDATE',
      candidateProjects: [{ id: 'project-1', name: 'Alpha' }],
    });
    const unlinked = {
      ...candidate,
      projectAssociation: 'UNASSOCIATED' as const,
      candidateProjects: [],
    };
    const assignAgentSessionProject = vi
      .fn()
      .mockRejectedValueOnce({ code: 'database-error', message: '关联失败，请重试。' })
      .mockResolvedValueOnce([makeProvider({ sessions: [unlinked] })]);
    render(
      <AgentsPage
        api={makeApi({
          listAgents: vi.fn().mockResolvedValue([makeProvider({ sessions: [candidate] })]),
          listProjects: vi.fn().mockResolvedValue([project]),
          assignAgentSessionProject,
        })}
      />,
    );
    const keepUnlinked = await screen.findByRole('button', { name: '保持未关联' });
    fireEvent.click(keepUnlinked);
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', '关联失败，请重试。');
    expect(assignAgentSessionProject).toHaveBeenCalledWith('candidate', null);
    fireEvent.click(screen.getByRole('button', { name: '保持未关联' }));
    await waitFor(() => expect(screen.getByText('未关联')).toBeTruthy());
    expect(screen.queryByRole('button', { name: '保持未关联' })).toBeNull();
  });

  it('shows normalized session status with its native evidence, observation time and an honest unknown state', async () => {
    const sessions = [
      makeSession({
        id: 's-active',
        externalSessionId: 'active-session',
        status: 'ACTIVE',
        statusNative: 'task_started',
        statusObservedAt: T - 1000,
      }),
      makeSession({
        id: 's-completed',
        externalSessionId: 'completed-session',
        status: 'COMPLETED',
        statusNative: 'task_complete',
        statusObservedAt: T - 2000,
      }),
      makeSession({
        id: 's-failed',
        externalSessionId: 'failed-session',
        status: 'FAILED',
        statusNative: 'task_complete:error',
        statusObservedAt: T - 3000,
      }),
      makeSession({
        id: 's-aborted',
        externalSessionId: 'aborted-session',
        status: 'UNKNOWN',
        statusNative: 'turn_aborted',
        statusObservedAt: T - 4000,
      }),
      makeSession({
        id: 's-unknown',
        externalSessionId: 'unknown-session',
        status: 'UNKNOWN',
        statusNative: null,
        statusObservedAt: null,
      }),
    ];
    render(
      <AgentsPage
        api={makeApi({ listAgents: vi.fn().mockResolvedValue([makeProvider({ sessions })]) })}
      />,
    );
    expect(await screen.findByText('ACTIVE')).toBeTruthy();
    expect(screen.getByText('COMPLETED')).toBeTruthy();
    expect(screen.getByText('FAILED')).toBeTruthy();
    expect(screen.getAllByText('UNKNOWN').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('来源 task_started · 开始')).toBeTruthy();
    expect(screen.getByText('来源 task_complete · 完成')).toBeTruthy();
    expect(screen.getByText('来源 task_complete · 错误')).toBeTruthy();
    expect(screen.getByText('来源 turn_aborted · 中断')).toBeTruthy();
    expect(screen.getByText('尚无状态证据')).toBeTruthy();
    expect(screen.getAllByText(/最近观察/)).toHaveLength(4);
    expect(
      screen.getAllByText(/最近观察/).some((element) => element.tagName === 'TIME'),
    ).toBe(true);
  });

  it('uses the same generic Agents view for OpenCode lifecycle labels and source grouping', async () => {
    const sessions = [
      makeSession({
        id: 'oc-busy',
        providerId: 'opencode',
        externalSessionId: 'oc-busy-session',
        status: 'ACTIVE',
        statusNative: 'busy',
        statusObservedAt: T,
        sourceGroupKey: 'opencode-project-1',
        sourceGroupLabel: 'alpha',
      }),
      makeSession({
        id: 'oc-failed',
        providerId: 'opencode',
        externalSessionId: 'oc-failed-session',
        status: 'FAILED',
        statusNative: 'idle:failed',
        statusObservedAt: T,
        sourceGroupKey: 'opencode-project-1',
        sourceGroupLabel: 'alpha',
      }),
      makeSession({
        id: 'oc-interrupted',
        providerId: 'opencode',
        externalSessionId: 'oc-interrupted-session',
        status: 'UNKNOWN',
        statusNative: 'idle:interrupted',
        statusObservedAt: T,
        sourceGroupKey: 'opencode-project-2',
        sourceGroupLabel: 'beta',
      }),
    ];
    render(
      <AgentsPage
        api={makeApi({
          listAgents: vi.fn().mockResolvedValue([
            makeProvider({
              id: 'opencode',
              providerKey: 'opencode',
              displayName: 'OpenCode',
              adapterKey: 'opencode',
              source: makeSource({
                id: 'agent_opencode',
                providerKey: 'opencode',
                displayName: 'OpenCode',
              }),
              sessions,
            }),
          ]),
        })}
      />,
    );
    expect(await screen.findByRole('heading', { level: 2, name: 'OpenCode' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '打开 Codex 应用' })).toBeNull();
    expect(screen.queryByRole('button', { name: '在 Codex 中打开会话' })).toBeNull();
    expect(screen.queryByRole('button', { name: '用 Codex 打开目录' })).toBeNull();
    expect(screen.getByText('来源 busy · 运行中')).toBeTruthy();
    expect(screen.getByText('来源 idle:failed · 失败')).toBeTruthy();
    expect(screen.getByText('来源 idle:interrupted · 中断')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'alpha' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'beta' })).toBeTruthy();
    expect(
      screen.getByText('按来源自带项目分组 · 组内按来源时间排序 · 未命中项目时归入未归类'),
    ).toBeTruthy();
  });

  it('opens the Codex app only after an explicit click and shows busy and failure states', async () => {
    const available = { available: true, code: null, message: null };
    const readiness = {
      app: available,
      sessions: { 'internal-1': { session: available, directory: available } },
    };
    const openCodexApp = vi.fn().mockReturnValue(new Promise<void>(() => {}));
    const api = makeApi({
      openCodexApp,
      getCodexOpenReadiness: vi.fn().mockResolvedValue(readiness),
    });
    const first = render(<AgentsPage api={api} />);
    await screen.findByRole('heading', { level: 2, name: 'Codex' });
    const appButton = await screen.findByRole('button', { name: '打开 Codex 应用' });
    await waitFor(() => expect((appButton as HTMLButtonElement).disabled).toBe(false));
    expect(openCodexApp).not.toHaveBeenCalled();
    fireEvent.click(appButton);
    await waitFor(() => expect(openCodexApp).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect((screen.getByRole('button', { name: '打开 Codex 应用' }) as HTMLButtonElement).disabled).toBe(true),
    );
    expect(screen.getByRole('button', { name: '打开 Codex 应用' }).textContent).toContain('正在打开');
    first.unmount();

    const failingApi = makeApi({
      openCodexApp: vi.fn().mockRejectedValue({
        code: 'codex-open-failed',
        message: '无法启动 Codex，请确认安装与权限后重试。',
      }),
      getCodexOpenReadiness: vi.fn().mockResolvedValue(readiness),
    });
    render(<AgentsPage api={failingApi} />);
    await screen.findByRole('heading', { level: 2, name: 'Codex' });
    const failingButton = await screen.findByRole('button', { name: '打开 Codex 应用' });
    await waitFor(() => expect((failingButton as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(failingButton);
    expect(await screen.findByText('无法启动 Codex，请确认安装与权限后重试。')).toBeTruthy();
    expect(screen.getByText('session-1')).toBeTruthy();
    expect(failingApi.listAgents).toHaveBeenCalledOnce();
  });

  it('opens a validated Codex session and directory through explicit row controls', async () => {
    const available = { available: true, code: null, message: null };
    const readiness = {
      app: available,
      sessions: { 'internal-1': { session: available, directory: available } },
    };
    const openCodexSession = vi.fn().mockResolvedValue(undefined);
    const openCodexSessionDirectory = vi.fn().mockResolvedValue(undefined);
    render(
      <AgentsPage
        api={makeApi({
          openCodexSession,
          openCodexSessionDirectory,
          getCodexOpenReadiness: vi.fn().mockResolvedValue(readiness),
        })}
      />,
    );
    await screen.findByRole('heading', { level: 2, name: 'Codex' });
    const sessionButton = await screen.findByRole('button', { name: '在 Codex 中打开会话' });
    const directoryButton = screen.getByRole('button', { name: '用 Codex 打开目录' });
    await waitFor(() => expect((sessionButton as HTMLButtonElement).disabled).toBe(false));
    expect((directoryButton as HTMLButtonElement).disabled).toBe(false);
    expect(openCodexSession).not.toHaveBeenCalled();
    expect(openCodexSessionDirectory).not.toHaveBeenCalled();
    fireEvent.click(sessionButton);
    await waitFor(() => expect(openCodexSession).toHaveBeenCalledWith('internal-1'));
    await waitFor(() => expect((directoryButton as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(directoryButton);
    await waitFor(() => expect(openCodexSessionDirectory).toHaveBeenCalledWith('internal-1'));
    expect(screen.getByText('session-1').className).toContain('is-secondary');
    expect(screen.getByText('session-1').getAttribute('title')).toBe('Session ID');
  });

  it('disables Codex opening with concrete readiness reasons instead of guessing', async () => {
    const unavailableApp = {
      available: false,
      code: 'codex-version-unsupported',
      message: 'Codex CLI 版本 9.9.9 尚未通过验证。',
    };
    const unavailableSession = {
      available: false,
      code: 'codex-session-id-invalid',
      message: '该 Codex 会话 ID 不符合已验证的参数格式，未启动 Codex。',
    };
    const unavailableDirectory = {
      available: false,
      code: 'codex-directory-unavailable',
      message: '工作目录不存在或当前不可访问，无法用 Codex 打开。',
    };
    const openCodexSession = vi.fn();
    const openCodexSessionDirectory = vi.fn();
    render(
      <AgentsPage
        api={makeApi({
          openCodexSession,
          openCodexSessionDirectory,
          getCodexOpenReadiness: vi.fn().mockResolvedValue({
            app: unavailableApp,
            sessions: {
              'internal-1': {
                session: unavailableSession,
                directory: unavailableDirectory,
              },
            },
          }),
        })}
      />,
    );
    await screen.findByRole('heading', { level: 2, name: 'Codex' });
    expect(await screen.findByText(unavailableApp.message)).toBeTruthy();
    expect(screen.getByText(unavailableSession.message)).toBeTruthy();
    expect(screen.getByText(unavailableDirectory.message)).toBeTruthy();
    const appButton = screen.getByRole('button', { name: '打开 Codex 应用' }) as HTMLButtonElement;
    const sessionButton = screen.getByRole('button', { name: '在 Codex 中打开会话' }) as HTMLButtonElement;
    const directoryButton = screen.getByRole('button', { name: '用 Codex 打开目录' }) as HTMLButtonElement;
    expect(appButton.disabled).toBe(true);
    expect(sessionButton.disabled).toBe(true);
    expect(directoryButton.disabled).toBe(true);
    expect(appButton.title).toBe(unavailableApp.message);
    expect(sessionButton.title).toBe(unavailableSession.message);
    expect(directoryButton.title).toBe(unavailableDirectory.message);
    fireEvent.click(sessionButton);
    fireEvent.click(directoryButton);
    expect(openCodexSession).not.toHaveBeenCalled();
    expect(openCodexSessionDirectory).not.toHaveBeenCalled();
  });

  it('links only confirmed active direct Projects from the working directory cell', async () => {
    const active = { id: 'p-alpha', name: 'Alpha', status: 'active' as const };
    const archived = { id: 'p-old', name: 'Old', status: 'archived' as const };
    const sessions = [
      makeSession({
        id: 'auto',
        externalSessionId: 'auto-session',
        projectId: 'p-alpha',
        project: active,
        projectAssociation: 'AUTO',
      }),
      makeSession({
        id: 'user',
        externalSessionId: 'user-session',
        projectId: 'p-alpha',
        project: active,
        projectAssociation: 'USER',
      }),
      makeSession({
        id: 'candidate',
        externalSessionId: 'candidate-session',
        projectAssociation: 'CANDIDATE',
        candidateProjects: [{ id: 'p-alpha', name: 'Alpha' }],
      }),
      makeSession({
        id: 'unlinked',
        externalSessionId: 'unlinked-session',
        projectAssociation: 'UNASSOCIATED',
      }),
      makeSession({
        id: 'archived',
        externalSessionId: 'archived-session',
        projectId: 'p-old',
        project: archived,
        projectAssociation: 'USER',
      }),
    ];
    render(
      <AgentsPage
        api={makeApi({
          listAgents: vi.fn().mockResolvedValue([makeProvider({ sessions })]),
        })}
      />,
    );
    await screen.findByRole('heading', { level: 2, name: 'Codex' });
    const links = await screen.findAllByRole('link', { name: '查看 Project 详情：Alpha' });
    expect(links).toHaveLength(2);
    for (const link of links) expect(link.getAttribute('href')).toBe('/projects/p-alpha');
    expect(screen.queryByRole('link', { name: '查看 Project 详情：Old' })).toBeNull();
    const rowFor = (sessionId: string) =>
      screen.getByText(sessionId).closest('article') as HTMLElement | null;
    expect(rowFor('candidate-session')?.querySelector('a.agents-project-detail-link')).toBeNull();
    expect(rowFor('unlinked-session')?.querySelector('a.agents-project-detail-link')).toBeNull();
    expect(rowFor('archived-session')?.querySelector('a.agents-project-detail-link')).toBeNull();
    expect(rowFor('auto-session')?.querySelector('a.agents-project-detail-link')).not.toBeNull();
  });

  it('never launches Codex while loading or refreshing a source', async () => {
    const available = { available: true, code: null, message: null };
    const openCodexApp = vi.fn();
    const openCodexSession = vi.fn();
    const openCodexSessionDirectory = vi.fn();
    const refreshSource = vi.fn().mockResolvedValue(makeSource());
    const getCodexOpenReadiness = vi.fn().mockResolvedValue({
      app: available,
      sessions: { 'internal-1': { session: available, directory: available } },
    });
    const api = makeApi({
      refreshSource,
      openCodexApp,
      openCodexSession,
      openCodexSessionDirectory,
      getCodexOpenReadiness,
    });
    render(<AgentsPage api={api} />);
    await screen.findByRole('heading', { level: 2, name: 'Codex' });
    fireEvent.click(screen.getByRole('button', { name: '刷新来源' }));
    await waitFor(() => expect(refreshSource).toHaveBeenCalledWith('agent_codex'));
    await waitFor(() => expect(api.listAgents).toHaveBeenCalledTimes(2));
    expect(getCodexOpenReadiness).toHaveBeenCalledTimes(2);
    expect(openCodexApp).not.toHaveBeenCalled();
    expect(openCodexSession).not.toHaveBeenCalled();
    expect(openCodexSessionDirectory).not.toHaveBeenCalled();
  });
});
