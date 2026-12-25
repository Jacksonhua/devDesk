import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type {
  AgentProvider,
  AgentSession,
  DesktopApi,
  GitHubIssue,
  GitHubPullRequest,
  TaskLink,
  TaskLinkAgentSession,
  TaskLinkGithubTarget,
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
    githubTarget: null,
    ...overrides,
  };
}

function makePullRequest(overrides: Partial<GitHubPullRequest> = {}): GitHubPullRequest {
  return {
    repositoryId: '1001',
    repositoryFullName: 'acme/alpha',
    pullRequestId: '9001',
    number: 42,
    title: 'Fix the bug',
    state: 'OPEN',
    htmlUrl: 'https://github.com/acme/alpha/pull/42',
    authorLogin: 'octocat',
    draft: false,
    sourceCreatedAt: T - 10_000,
    sourceUpdatedAt: T - 2000,
    mergedAt: null,
    closedAt: null,
    body: 'PR body from GitHub',
    sourceBranch: 'feature/pr-view',
    targetBranch: 'main',
    mergeable: true,
    commentsCount: 2,
    detailsSyncedAt: T,
    reviews: null,
    reviewComments: null,
    comments: null,
    commits: null,
    files: null,
    checks: null,
    reviewSummary: null,
    ciSummary: null,
    detailStatuses: [],
    firstSeenAt: T - 10_000,
    lastSyncedAt: T,
    lastConfirmedAt: T,
    missingAt: null,
    freshness: 'FRESH',
    refreshedInLatest: true,
    ...overrides,
  };
}

function makeIssue(overrides: Partial<GitHubIssue> = {}): GitHubIssue {
  return {
    repositoryId: '1001',
    repositoryFullName: 'acme/alpha',
    issueId: '7001',
    number: 77,
    title: 'Document the workflow',
    state: 'OPEN',
    htmlUrl: 'https://github.com/acme/alpha/issues/77',
    authorLogin: 'octocat',
    sourceCreatedAt: T - 10_000,
    sourceUpdatedAt: T - 2000,
    closedAt: null,
    labels: ['bug'],
    assignees: ['alice'],
    milestoneTitle: 'v1.0',
    commentsCount: 2,
    body: 'Issue body from GitHub',
    detailsSyncedAt: T,
    comments: null,
    detailStatuses: [],
    firstSeenAt: T - 10_000,
    lastSyncedAt: T,
    lastConfirmedAt: T,
    missingAt: null,
    freshness: 'FRESH',
    refreshedInLatest: true,
    ...overrides,
  };
}

function makeGithubTarget(overrides: Partial<TaskLinkGithubTarget> = {}): TaskLinkGithubTarget {
  return {
    repositoryId: '1001',
    repositoryFullName: 'acme/alpha',
    objectId: '9001',
    number: 42,
    title: 'Fix the bug',
    state: 'OPEN',
    htmlUrl: 'https://github.com/acme/alpha/pull/42',
    authorLogin: 'octocat',
    draft: false,
    sourceUpdatedAt: T - 2000,
    lastSyncedAt: T,
    lastConfirmedAt: T,
    missingAt: null,
    freshness: 'FRESH',
    refreshedInLatest: true,
    projects: [
      { id: 'project-b', name: 'Beta', status: 'active' },
      { id: 'project-c', name: 'Gamma', status: 'archived' },
    ],
    ...overrides,
  };
}

function makeGithubLink(overrides: Partial<TaskLink> = {}): TaskLink {
  return makeLink({
    id: 'github-link-1',
    targetType: 'GITHUB_PULL_REQUEST',
    targetId: '1001:9001',
    agentSession: null,
    githubTarget: makeGithubTarget(),
    ...overrides,
  });
}

function makeApi(overrides: Partial<DesktopApi> = {}): DesktopApi {
  return {
    listTaskLinks: vi.fn().mockResolvedValue([makeLink()]),
    listAgents: vi.fn().mockResolvedValue([makeProvider()]),
    listGithubPullRequests: vi.fn().mockResolvedValue({ pullRequests: [], latestSync: null }),
    listGithubIssues: vi.fn().mockResolvedValue({ issues: [], latestSync: null }),
    createTaskLink: vi.fn().mockResolvedValue([makeLink()]),
    unlinkTaskLink: vi.fn().mockResolvedValue([]),
    ...overrides,
  } as unknown as DesktopApi;
}

describe('TaskLinksSection', () => {
  it('shows linked session metadata and project context without a lifecycle status', async () => {
    const api = makeApi();
    render(<TaskLinksSection api={api} taskId="task-1" />);

    expect(await screen.findByText('Explicit session title')).toBeTruthy();
    expect(screen.getByText('可用')).toBeTruthy();
    expect(screen.getByText('external-1')).toBeTruthy();
    expect(screen.getByText('目标项目：Alpha')).toBeTruthy();
    expect(screen.queryByText('COMPLETED')).toBeNull();
    expect(screen.getByText('C:\\work\\alpha')).toBeTruthy();
    expect(api.listTaskLinks).toHaveBeenCalledWith('task-1');
    expect(api.listAgents).toHaveBeenCalledOnce();
    expect(
      screen.getByRole('button', { name: '解除与 Explicit session title 的关联' }),
    ).toBeTruthy();
  });

  it('describes linking in user-facing words without internal entity or boundary jargon', async () => {
    render(<TaskLinksSection api={makeApi()} taskId="task-1" />);
    await screen.findByText('Explicit session title');

    const note = document.querySelector('.task-links-note') as HTMLElement | null;
    expect(note).not.toBeNull();
    expect((note?.textContent ?? '').replace(/\s+/g, ' ').trim()).toBe(
      '关联只用于在任务中查看相关会话与 GitHub 内容；不会更改任务状态或活动记录，也不会修改项目文件或读取对话内容。',
    );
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
    expect(await screen.findByText('还没有关联的 Agent 会话或 GitHub 对象。')).toBeTruthy();
    const select = (await screen.findByLabelText('选择要关联的对象')) as HTMLSelectElement;
    expect(within(select).getAllByRole('option')).toHaveLength(3);

    fireEvent.change(select, { target: { value: 'AGENT_SESSION:session-2' } });
    expect(screen.getByText(/目标：Codex · Second session title · 未关联项目/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '建立关联' }));
    await waitFor(() =>
      expect(createTaskLink).toHaveBeenCalledWith('task-1', 'AGENT_SESSION', 'session-2'),
    );
    expect(await screen.findByText('Second session title')).toBeTruthy();
    const afterSelect = screen.getByLabelText('选择要关联的对象') as HTMLSelectElement;
    expect(within(afterSelect).queryByRole('option', { name: /external-2/ })).toBeNull();

    fireEvent.click(
      screen.getByRole('button', { name: '解除与 Second session title 的关联' }),
    );
    await waitFor(() => expect(unlinkTaskLink).toHaveBeenCalledWith('task-1', 'link-1'));
    expect(await screen.findByText('还没有关联的 Agent 会话或 GitHub 对象。')).toBeTruthy();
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
    expect(screen.getByRole('list', { name: '已关联对象' }).children).toHaveLength(2);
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
    expect(screen.getByText('还没有关联的 Agent 会话或 GitHub 对象。')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '重试读取会话' }));
    expect(await screen.findByLabelText('选择要关联的对象')).toBeTruthy();
    expect(listAgents).toHaveBeenCalledTimes(2);
  });

  it('creates a GitHub PR link from the stable repository and object id composite', async () => {
    const pullRequest = makePullRequest();
    const duplicateNumber = makePullRequest({
      repositoryId: '2002',
      repositoryFullName: 'acme/beta',
      pullRequestId: '9002',
      title: 'Other repo PR',
    });
    const missingPullRequest = makePullRequest({
      pullRequestId: '9999',
      number: 99,
      title: 'Gone PR',
      missingAt: T,
    });
    const issue = makeIssue();
    const created = makeGithubLink();
    const createTaskLink = vi.fn().mockResolvedValue([created]);
    render(
      <TaskLinksSection
        api={makeApi({
          listTaskLinks: vi.fn().mockResolvedValue([]),
          listAgents: vi.fn().mockResolvedValue([]),
          listGithubPullRequests: vi.fn().mockResolvedValue({
            pullRequests: [pullRequest, duplicateNumber, missingPullRequest],
            latestSync: null,
          }),
          listGithubIssues: vi.fn().mockResolvedValue({
            issues: [issue],
            latestSync: null,
          }),
          createTaskLink,
        })}
        taskId="task-1"
      />,
    );
    const select = (await screen.findByLabelText('选择要关联的对象')) as HTMLSelectElement;
    const options = Array.from(select.options).map((option) => option.textContent ?? '');
    expect(options.some((label) => label.includes('acme/alpha #42 · Fix the bug'))).toBe(true);
    expect(options.some((label) => label.includes('acme/beta #42 · Other repo PR'))).toBe(true);
    expect(options.some((label) => label.includes('Gone PR'))).toBe(false);
    expect(options.some((label) => label.includes('Document the workflow'))).toBe(true);

    fireEvent.change(select, { target: { value: 'GITHUB_PULL_REQUEST:1001:9001' } });
    expect(screen.getByText(/目标：GitHub Pull Request · acme\/alpha #42 · Fix the bug/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '建立关联' }));
    await waitFor(() =>
      expect(createTaskLink).toHaveBeenCalledWith(
        'task-1',
        'GITHUB_PULL_REQUEST',
        '1001:9001',
      ),
    );
    expect(await screen.findByText('Fix the bug')).toBeTruthy();
    expect(screen.getByText('GitHub PR')).toBeTruthy();
    expect(screen.getByText('acme/alpha')).toBeTruthy();
    expect(screen.getByText('#42')).toBeTruthy();
    expect(screen.getByText('OPEN')).toBeTruthy();
    expect(screen.getByText('目标 Project：Beta / Gamma（已归档）')).toBeTruthy();
    const after = screen.getByLabelText('选择要关联的对象') as HTMLSelectElement;
    expect(Array.from(after.options).some((option) => option.textContent?.includes('Fix the bug'))).toBe(
      false,
    );
  });

  it('shows GitHub Issue links with unavailable and missing context while keeping unlink available', async () => {
    const unavailable = makeGithubLink({
      id: 'github-unavailable',
      targetType: 'GITHUB_ISSUE',
      targetId: '1001:7001',
      availability: 'unavailable',
      unavailableCode: 'source-sync-failed',
      unavailableMessage: 'GitHub 来源最近一次同步失败；关联仍保留。',
      githubTarget: makeGithubTarget({
        objectId: '7001',
        number: 77,
        title: 'Document the workflow',
        state: 'CLOSED',
        htmlUrl: 'https://github.com/acme/alpha/issues/77',
        freshness: 'STALE',
        projects: [],
      }),
    });
    const missing = makeGithubLink({
      id: 'github-missing',
      availability: 'missing',
      unavailableCode: 'target-missing',
      unavailableMessage: '最近一次成功的 GitHub 同步未再返回这个目标；最后快照仍保留。',
      githubTarget: makeGithubTarget({
        title: 'Former PR title',
        missingAt: T,
      }),
    });
    const unlinkTaskLink = vi.fn().mockResolvedValue([missing]);
    render(
      <TaskLinksSection
        api={makeApi({
          listTaskLinks: vi.fn().mockResolvedValue([unavailable, missing]),
          unlinkTaskLink,
        })}
        taskId="task-1"
      />,
    );
    expect(await screen.findByText('Document the workflow')).toBeTruthy();
    expect(screen.getByText('Former PR title')).toBeTruthy();
    expect(screen.getByText('GitHub Issue')).toBeTruthy();
    expect(screen.getByText('CLOSED')).toBeTruthy();
    expect(screen.getByText('#77')).toBeTruthy();
    expect(screen.getAllByText('目标缺失').length).toBeGreaterThan(0);
    expect(screen.getByText('目标 Project：未关联 Project')).toBeTruthy();
    expect(screen.getByText('GitHub 数据可能已过期')).toBeTruthy();
    expect(screen.getByText('GitHub 来源最近一次同步失败；关联仍保留。')).toBeTruthy();
    expect(screen.getByText('最近一次成功的 GitHub 同步未再返回这个目标；最后快照仍保留。')).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: '解除与 GitHub Issue acme/alpha #77 的关联' }),
    );
    await waitFor(() =>
      expect(unlinkTaskLink).toHaveBeenCalledWith('task-1', 'github-unavailable'),
    );
    expect(await screen.findByText('Former PR title')).toBeTruthy();
    expect(screen.queryByText('Document the workflow')).toBeNull();
  });

  it('shows a GitHub candidate-load error and retries without hiding the loaded links', async () => {
    const listGithubPullRequests = vi
      .fn()
      .mockRejectedValueOnce({ code: 'database-error', message: 'PR 读取失败。' })
      .mockResolvedValueOnce({ pullRequests: [makePullRequest()], latestSync: null });
    const listGithubIssues = vi
      .fn()
      .mockRejectedValueOnce({ code: 'database-error', message: 'Issue 读取失败。' })
      .mockResolvedValueOnce({ issues: [makeIssue()], latestSync: null });
    render(
      <TaskLinksSection
        api={makeApi({ listGithubPullRequests, listGithubIssues })}
        taskId="task-1"
      />,
    );
    expect(await screen.findByText(/读取可选 GitHub 目标失败：Pull Request：PR 读取失败。/)).toBeTruthy();
    expect(screen.getByText('Explicit session title')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '重试读取 GitHub 目标' }));
    expect(await screen.findByRole('option', { name: /acme\/alpha #42 · Fix the bug/ })).toBeTruthy();
    expect(screen.getByRole('option', { name: /Document the workflow/ })).toBeTruthy();
    expect(listGithubPullRequests).toHaveBeenCalledTimes(2);
    expect(listGithubIssues).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/读取可选 GitHub 目标失败/)).toBeNull();
  });
});
