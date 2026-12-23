import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type {
  AgentProvider,
  AgentSession,
  DesktopApi,
  TaskLink,
  TaskLinkAgentSession,
} from './api';
import { TaskLinksSection } from './pages/TaskLinksSection';

const T = 1_798_000_000_000;

function makeSession(overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    id: 'session-1',
    providerId: 'codex',
    externalSessionId: 'external-1',
    projectId: 'project-a',
    project: { id: 'project-a', name: 'Alpha', status: 'active' },
    projectAssociation: 'USER',
    candidateProjects: [],
    sourceGroupKey: null,
    sourceGroupLabel: null,
    title: 'Explicit session title',
    workingDirectory: 'C:\\work\\alpha',
    sourceReference: null,
    status: 'COMPLETED',
    statusNative: 'task_complete',
    statusObservedAt: T,
    startedAt: T - 1000,
    endedAt: null,
    lastActivityAt: null,
    collectedAt: T,
    createdAt: T,
    updatedAt: T,
    ...overrides,
  };
}

function makeProvider(sessions: AgentSession[] = [makeSession()]): AgentProvider {
  return {
    id: 'codex',
    providerKey: 'codex',
    displayName: 'Codex',
    adapterKey: 'codex',
    source: {} as AgentProvider['source'],
    sessions,
  };
}

function makeTarget(overrides: Partial<TaskLinkAgentSession> = {}): TaskLinkAgentSession {
  return {
    id: 'session-1',
    providerKey: 'codex',
    providerName: 'Codex',
    externalSessionId: 'external-1',
    title: 'Explicit session title',
    workingDirectory: 'C:\\work\\alpha',
    status: 'COMPLETED',
    startedAt: T - 1000,
    collectedAt: T,
    project: { id: 'project-a', name: 'Alpha', status: 'active' },
    ...overrides,
  };
}

function makeLink(overrides: Partial<TaskLink> = {}): TaskLink {
  return {
    id: 'link-1',
    taskId: 'task-1',
    targetType: 'AGENT_SESSION',
    targetId: 'session-1',
    createdAt: 1000,
    availability: 'available',
    unavailableCode: null,
    unavailableMessage: null,
    agentSession: makeTarget(),
    ...overrides,
  };
}

function makeApi(overrides: Partial<DesktopApi> = {}): DesktopApi {
  return {
    listTaskLinks: vi.fn().mockResolvedValue([makeLink()]),
    listAgents: vi.fn().mockResolvedValue([makeProvider()]),
    createTaskLink: vi.fn().mockResolvedValue([makeLink()]),
    unlinkTaskLink: vi.fn().mockResolvedValue([]),
    ...overrides,
  } as unknown as DesktopApi;
}

describe('TaskLinksSection', () => {
  it('shows linked session metadata, project context and status with an explicit link action', async () => {
    const api = makeApi();
    render(<TaskLinksSection api={api} taskId="task-1" />);

    expect(await screen.findByText('Explicit session title')).toBeTruthy();
    expect(screen.getByText('可用')).toBeTruthy();
    expect(screen.getByText('external-1')).toBeTruthy();
    expect(screen.getByText('目标项目：Alpha')).toBeTruthy();
    expect(screen.getByText('COMPLETED')).toBeTruthy();
    expect(screen.getByText('C:\\work\\alpha')).toBeTruthy();
    expect(api.listTaskLinks).toHaveBeenCalledWith('task-1');
    expect(api.listAgents).toHaveBeenCalledOnce();
    expect(
      screen.getByRole('button', { name: '解除与 Explicit session title 的关联' }),
    ).toBeTruthy();
  });

  it('creates a link with the internal session id then removes it explicitly', async () => {
    const sessionOne = makeSession();
    const sessionTwo = makeSession({
      id: 'session-2',
      externalSessionId: 'external-2',
      title: 'Second session title',
      projectId: null,
      project: null,
      projectAssociation: 'UNASSOCIATED',
    });
    const created = makeLink({
      targetId: 'session-2',
      agentSession: makeTarget({
        id: 'session-2',
        externalSessionId: 'external-2',
        title: 'Second session title',
        project: null,
      }),
    });
    const createTaskLink = vi.fn().mockResolvedValue([created]);
    const unlinkTaskLink = vi.fn().mockResolvedValue([]);
    const api = makeApi({
      listTaskLinks: vi.fn().mockResolvedValue([]),
      listAgents: vi.fn().mockResolvedValue([makeProvider([sessionOne, sessionTwo])]),
      createTaskLink,
      unlinkTaskLink,
    });
    render(<TaskLinksSection api={api} taskId="task-1" />);
    expect(await screen.findByText('还没有关联的 Agent 会话。')).toBeTruthy();
    const select = (await screen.findByLabelText('关联 Agent 会话')) as HTMLSelectElement;
    expect(within(select).getAllByRole('option')).toHaveLength(3);

    fireEvent.change(select, { target: { value: 'session-2' } });
    expect(screen.getByText(/目标：Codex · Second session title · 未关联项目/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '建立关联' }));
    await waitFor(() =>
      expect(createTaskLink).toHaveBeenCalledWith('task-1', 'AGENT_SESSION', 'session-2'),
    );
    expect(await screen.findByText('Second session title')).toBeTruthy();
    const afterSelect = screen.getByLabelText('关联 Agent 会话') as HTMLSelectElement;
    expect(within(afterSelect).queryByRole('option', { name: /external-2/ })).toBeNull();

    fireEvent.click(
      screen.getByRole('button', { name: '解除与 Second session title 的关联' }),
    );
    await waitFor(() => expect(unlinkTaskLink).toHaveBeenCalledWith('task-1', 'link-1'));
    expect(await screen.findByText('还没有关联的 Agent 会话。')).toBeTruthy();
  });

  it('keeps unavailable and missing targets visible with their reasons and unlink controls', async () => {
    const unavailable = makeLink({
      id: 'link-unavailable',
      availability: 'unavailable',
      unavailableCode: 'source-unavailable',
      unavailableMessage: 'Agent 来源当前不可用；关联仍保留。',
    });
    const missing = makeLink({
      id: 'link-missing',
      availability: 'missing',
      unavailableCode: 'target-missing',
      unavailableMessage: '关联的 Agent 会话已不存在于本地索引；链接仍保留。',
      agentSession: null,
      targetId: 'missing-session-id',
    });
    const unlinkTaskLink = vi.fn().mockResolvedValue([missing]);
    const api = makeApi({
      listTaskLinks: vi.fn().mockResolvedValue([unavailable, missing]),
      unlinkTaskLink,
    });
    render(<TaskLinksSection api={api} taskId="task-1" />);
    expect(await screen.findByText('不可用')).toBeTruthy();
    expect(screen.getByText('目标缺失')).toBeTruthy();
    expect(screen.getByText('Agent 来源当前不可用；关联仍保留。')).toBeTruthy();
    expect(screen.getByText('关联的 Agent 会话已不存在于本地索引；链接仍保留。')).toBeTruthy();
    expect(screen.getByText('missing-session-id')).toBeTruthy();
    expect(screen.getByRole('list', { name: '已关联的 Agent 会话' }).children).toHaveLength(2);
    fireEvent.click(
      screen.getByRole('button', { name: '解除与 Explicit session title 的关联' }),
    );
    await waitFor(() =>
      expect(unlinkTaskLink).toHaveBeenCalledWith('task-1', 'link-unavailable'),
    );
    expect(await screen.findByText('missing-session-id')).toBeTruthy();
    expect(screen.queryByText('目标项目：Alpha')).toBeNull();
  });

  it('shows list and action errors, keeps the last loaded links and allows a retry', async () => {
    const listTaskLinks = vi
      .fn()
      .mockRejectedValueOnce({ code: 'database-error', message: '读取失败，请重试。' })
      .mockResolvedValueOnce([makeLink()]);
    const api = makeApi({ listTaskLinks });
    const first = render(<TaskLinksSection api={api} taskId="task-1" />);
    expect(await screen.findByText(/读取 Task 关联失败：读取失败，请重试。/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '重试读取关联' }));
    expect(await screen.findByText('Explicit session title')).toBeTruthy();
    first.unmount();

    const unlinkTaskLink = vi
      .fn()
      .mockRejectedValueOnce({ code: 'database-error', message: '解除关联失败。' });
    render(
      <TaskLinksSection
        api={makeApi({ listTaskLinks: vi.fn().mockResolvedValue([makeLink()]), unlinkTaskLink })}
        taskId="task-1"
      />,
    );
    const unlinkButton = await screen.findByRole('button', {
      name: '解除与 Explicit session title 的关联',
    });
    fireEvent.click(unlinkButton);
    expect(await screen.findByText('解除关联失败。')).toBeTruthy();
    expect(unlinkTaskLink).toHaveBeenCalledWith('task-1', 'link-1');
    expect(screen.getAllByText('Explicit session title').length).toBeGreaterThan(0);
  });

  it('reports a candidate load error without hiding links and retries candidates', async () => {
    const listAgents = vi
      .fn()
      .mockRejectedValueOnce({ code: 'database-error', message: '会话读取失败。' })
      .mockResolvedValueOnce([makeProvider()]);
    render(
      <TaskLinksSection
        api={makeApi({
          listTaskLinks: vi.fn().mockResolvedValue([]),
          listAgents,
        })}
        taskId="task-1"
      />,
    );
    expect(await screen.findByText('读取可选会话失败：会话读取失败。')).toBeTruthy();
    expect(screen.getByText('还没有关联的 Agent 会话。')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '重试读取会话' }));
    expect(await screen.findByLabelText('关联 Agent 会话')).toBeTruthy();
    expect(listAgents).toHaveBeenCalledTimes(2);
  });
});
