import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { invoke } from '@tauri-apps/api/core';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import {
  tauriApi,
  type DesktopApi,
  type GitHubRepoMatchInfo,
  type Project,
  type ProjectRepo,
  type ProjectRepoCandidate,
  type ProjectRepoGithubMatch,
  type ProjectRepoGithubMatchesView,
  type ProjectRepoGithubMatchState,
} from './api';
import { ProjectRepoAssociations } from './pages/ProjectRepoSection';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

const T0 = 1_797_610_000_000;

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: 'project-demo',
    name: 'demo',
    description: null,
    status: 'active',
    mergedIntoProjectId: null,
    createdAt: T0 - 10_000,
    updatedAt: T0,
    paths: [],
    repos: [],
    repoCandidates: [],
    ...overrides,
  };
}

function makeRepo(overrides: Partial<ProjectRepo> = {}): ProjectRepo {
  const repoUrl = 'https://github.com/acme/alpha.git';
  return {
    id: 'repo-a',
    projectId: 'project-demo',
    provider: 'local',
    externalRepoId: null,
    locatorKind: 'network',
    repoUrl,
    normalizedRepoUrl: 'github.com/acme/alpha',
    createdAt: T0 - 5_000,
    updatedAt: T0 - 1_000,
    ...overrides,
  };
}

function makeInfo(overrides: Partial<GitHubRepoMatchInfo> = {}): GitHubRepoMatchInfo {
  const repositoryId = overrides.repositoryId ?? '42';
  return {
    repositoryId,
    ownerLogin: 'acme',
    name: 'alpha',
    fullName: 'acme/alpha',
    htmlUrl: 'https://github.com/acme/alpha',
    private: false,
    archived: false,
    lastConfirmedAt: T0 - 2_000,
    ...overrides,
  };
}

function makeMatch(
  projectRepoId: string,
  state: ProjectRepoGithubMatchState,
  overrides: Partial<ProjectRepoGithubMatch> = {},
): ProjectRepoGithubMatch {
  return {
    projectRepoId,
    state,
    linkedRepo: null,
    candidates: [],
    ...overrides,
  };
}

function unlinkedMatch(projectRepoId: string): ProjectRepoGithubMatch {
  return makeMatch(projectRepoId, 'UNLINKED');
}

function candidatesMatch(
  projectRepoId: string,
  candidates: GitHubRepoMatchInfo[],
): ProjectRepoGithubMatch {
  return makeMatch(projectRepoId, 'CANDIDATES', { candidates });
}

function confirmedMatch(
  projectRepoId: string,
  linkedRepo: GitHubRepoMatchInfo,
  candidates: GitHubRepoMatchInfo[] = [linkedRepo],
): ProjectRepoGithubMatch {
  return makeMatch(projectRepoId, 'CONFIRMED', { linkedRepo, candidates });
}

function makeApi(overrides: Partial<DesktopApi> = {}): DesktopApi {
  return {
    // ProjectRepoAssociations only talks to these three IPC methods during matching;
    // the existing 0005 tests in Projects.test.tsx cover the older fixture surface.
    listProjectRepoGithubMatches: vi.fn().mockResolvedValue([]),
    linkProjectRepoGithubRepo: vi.fn(),
    unlinkProjectRepoGithubRepo: vi.fn(),
    listGithubPullRequests: vi.fn().mockResolvedValue({ pullRequests: [], latestSync: null }),
    getGithubPullRequest: vi.fn(),
    syncGithubPullRequests: vi.fn(),
    listGithubIssues: vi.fn().mockResolvedValue({ issues: [], latestSync: null }),
    getGithubIssue: vi.fn(),
    syncGithubIssues: vi.fn(),
    ...overrides,
  } as unknown as DesktopApi;
}

/**
 * Mirrors how ProjectDetailPage owns the Project: updates from the section replace the
 * prop, and the spy records the exact returned Project passed to onProjectUpdated.
 */
function renderSection(initialProject: Project, api: DesktopApi) {
  const onProjectUpdated = vi.fn();
  function Harness() {
    const [project, setProject] = useState(initialProject);
    return (
      <MemoryRouter>
        <ProjectRepoAssociations
          project={project}
          api={api}
          onProjectUpdated={(updated) => {
            onProjectUpdated(updated);
            setProject(updated);
          }}
        />
      </MemoryRouter>
    );
  }
  const result = render(<Harness />);
  return { ...result, onProjectUpdated };
}

/**
 * Same as renderSection, but exposes the harness Project setter so A→B→A tests can drive the
 * parent prop while still letting onProjectUpdated replace that prop.
 */
function renderControlledSection(initialProject: Project, api: DesktopApi) {
  const onProjectUpdated = vi.fn();
  let setProjectExternal: ((project: Project) => void) | null = null;
  function Harness() {
    const [project, setProject] = useState(initialProject);
    setProjectExternal = setProject;
    return (
      <MemoryRouter>
        <ProjectRepoAssociations
          project={project}
          api={api}
          onProjectUpdated={(updated) => {
            onProjectUpdated(updated);
            setProject(updated);
          }}
        />
      </MemoryRouter>
    );
  }
  const result = render(<Harness />);
  function setProject(project: Project) {
    act(() => {
      setProjectExternal?.(project);
    });
  }
  return { ...result, onProjectUpdated, setProject };
}

function sectionRegion(): HTMLElement {
  return screen.getByRole('region', { name: 'ProjectRepo 关联' });
}

function matchBlock(repoUrl: string): HTMLElement {
  return within(sectionRegion()).getByRole('region', {
    name: `GitHubRepo 匹配：${repoUrl}`,
  });
}

describe('ProjectRepo ↔ GitHubRepo matching', () => {
  it('loads matches on mount, shows loading without inventing a state, and displays UNLINKED only after loading', async () => {
    const repo = makeRepo();
    const project = makeProject({ repos: [repo] });
    const pending = deferred<ProjectRepoGithubMatch[]>();
    const listProjectRepoGithubMatches = vi.fn().mockReturnValue(pending.promise);
    const linkProjectRepoGithubRepo = vi.fn();
    const unlinkProjectRepoGithubRepo = vi.fn();
    const api = makeApi({
      listProjectRepoGithubMatches,
      linkProjectRepoGithubRepo,
      unlinkProjectRepoGithubRepo,
    });
    renderSection(project, api);

    expect(listProjectRepoGithubMatches).toHaveBeenCalledOnce();
    expect(listProjectRepoGithubMatches).toHaveBeenCalledWith('project-demo');
    expect(screen.getByText('正在读取 GitHubRepo 匹配…')).toBeTruthy();

    const section = sectionRegion();
    expect(within(section).queryByText('未匹配 GitHubRepo')).toBeNull();
    expect(within(section).queryByText('GitHub 候选待确认')).toBeNull();
    expect(within(section).queryByText('已匹配 GitHubRepo')).toBeNull();
    expect(section.querySelector('[data-match-state]')).toBeNull();
    expect(within(section).getByRole('listitem', { name: /^已确认 ProjectRepo 关联 / })).toBeTruthy();
    expect(linkProjectRepoGithubRepo).not.toHaveBeenCalled();
    expect(unlinkProjectRepoGithubRepo).not.toHaveBeenCalled();

    await act(async () => {
      pending.resolve([unlinkedMatch(repo.id)]);
    });

    expect(await screen.findByText('未匹配 GitHubRepo')).toBeTruthy();
    const block = matchBlock(repo.repoUrl);
    expect(block.getAttribute('data-match-state')).toBe('UNLINKED');
    expect(within(block).queryByRole('button', { name: /确认匹配 GitHubRepo/ })).toBeNull();
    expect(within(block).queryByRole('button', { name: /解除 GitHub 匹配/ })).toBeNull();
    expect(screen.queryByText('正在读取 GitHubRepo 匹配…')).toBeNull();
    expect(linkProjectRepoGithubRepo).not.toHaveBeenCalled();
    expect(unlinkProjectRepoGithubRepo).not.toHaveBeenCalled();
  });

  it('reloads matches when the Project identity changes and hides the previous Project match state', async () => {
    const repoA = makeRepo({ id: 'repo-a', projectId: 'project-a' });
    const projectA = makeProject({ id: 'project-a', name: 'alpha', repos: [repoA] });
    const projectB = makeProject({ id: 'project-b', name: 'beta' });
    const pendingB = deferred<ProjectRepoGithubMatch[]>();
    const listProjectRepoGithubMatches = vi
      .fn()
      .mockResolvedValueOnce([unlinkedMatch(repoA.id)])
      .mockReturnValueOnce(pendingB.promise);
    const api = makeApi({ listProjectRepoGithubMatches });
    const { rerender } = render(
      <MemoryRouter>
        <ProjectRepoAssociations project={projectA} api={api} onProjectUpdated={vi.fn()} />
      </MemoryRouter>,
    );

    expect(await screen.findByText('未匹配 GitHubRepo')).toBeTruthy();
    expect(listProjectRepoGithubMatches).toHaveBeenCalledWith('project-a');

    rerender(
      <MemoryRouter>
        <ProjectRepoAssociations project={projectB} api={api} onProjectUpdated={vi.fn()} />
      </MemoryRouter>,
    );
    await waitFor(() => expect(listProjectRepoGithubMatches).toHaveBeenCalledTimes(2));
    expect(listProjectRepoGithubMatches).toHaveBeenLastCalledWith('project-b');
    expect(screen.getByText('正在读取 GitHubRepo 匹配…')).toBeTruthy();
    expect(screen.queryByText('未匹配 GitHubRepo')).toBeNull();

    await act(async () => {
      pendingB.resolve([]);
    });
    await waitFor(() =>
      expect(screen.queryByText('正在读取 GitHubRepo 匹配…')).toBeNull(),
    );
    expect(screen.queryByText('未匹配 GitHubRepo')).toBeNull();
    expect(screen.queryByText('已匹配 GitHubRepo')).toBeNull();
  });

  it('shows one candidate and links only after an explicit click with the exact arguments', async () => {
    const repo = makeRepo();
    const project = makeProject({ repos: [repo] });
    const candidate = makeInfo({
      repositoryId: '42',
      fullName: 'acme/alpha',
      private: true,
      lastConfirmedAt: T0 - 7_000,
    });
    const listProjectRepoGithubMatches = vi
      .fn()
      .mockResolvedValue([candidatesMatch(repo.id, [candidate])]);
    const pending = deferred<ProjectRepoGithubMatchesView>();
    const linkProjectRepoGithubRepo = vi.fn().mockReturnValue(pending.promise);
    const api = makeApi({
      listProjectRepoGithubMatches,
      linkProjectRepoGithubRepo,
      unlinkProjectRepoGithubRepo: vi.fn(),
    });
    const { onProjectUpdated } = renderSection(project, api);

    expect(await screen.findByText('GitHub 候选待确认')).toBeTruthy();
    let block = matchBlock(repo.repoUrl);
    expect(block.getAttribute('data-match-state')).toBe('CANDIDATES');
    expect(within(block).getByText('acme/alpha')).toBeTruthy();
    expect(within(block).getByText('GitHubRepo ID: 42')).toBeTruthy();
    expect(within(block).getByText('私有')).toBeTruthy();
    const confirmedAt = within(block).getByText('最近确认').querySelector('time');
    expect(confirmedAt?.getAttribute('datetime')).toBe(
      new Date(candidate.lastConfirmedAt).toISOString(),
    );
    expect(linkProjectRepoGithubRepo).not.toHaveBeenCalled();
    expect(onProjectUpdated).not.toHaveBeenCalled();

    const confirmButton = within(block).getByRole('button', {
      name: '确认匹配 GitHubRepo acme/alpha（ID 42）',
    });
    fireEvent.click(confirmButton);
    expect(linkProjectRepoGithubRepo).toHaveBeenCalledOnce();
    expect(linkProjectRepoGithubRepo).toHaveBeenCalledWith('project-demo', 'repo-a', '42');
    expect(onProjectUpdated).not.toHaveBeenCalled();

    block = matchBlock(repo.repoUrl);
    const busyButton = within(block).getByRole('button', {
      name: '确认匹配 GitHubRepo acme/alpha（ID 42）',
    });
    expect((busyButton as HTMLButtonElement).disabled).toBe(true);
    expect(within(block).getByText('正在匹配…')).toBeTruthy();
    fireEvent.click(busyButton);
    expect(linkProjectRepoGithubRepo).toHaveBeenCalledOnce();

    const updatedRepo = {
      ...repo,
      provider: 'github',
      externalRepoId: '42',
      updatedAt: T0 + 5_000,
    };
    const updatedProject: Project = {
      ...project,
      updatedAt: T0 + 5_000,
      repos: [updatedRepo],
    };
    const view: ProjectRepoGithubMatchesView = {
      project: updatedProject,
      matches: [confirmedMatch(repo.id, candidate, [candidate])],
    };
    await act(async () => {
      pending.resolve(view);
    });

    expect(await screen.findByText('已匹配 GitHubRepo')).toBeTruthy();
    block = matchBlock(repo.repoUrl);
    expect(block.getAttribute('data-match-state')).toBe('CONFIRMED');
    expect(
      within(block).queryByRole('button', { name: '确认匹配 GitHubRepo acme/alpha（ID 42）' }),
    ).toBeNull();
    expect(onProjectUpdated).toHaveBeenCalledOnce();
    expect(onProjectUpdated).toHaveBeenCalledWith(updatedProject);
    await waitFor(() =>
      expect(document.activeElement).toBe(matchBlock(repo.repoUrl)),
    );
    expect(within(sectionRegion()).getByRole('status').textContent).toMatch(
      /已将 ProjectRepo「.*」匹配到 GitHubRepo acme\/alpha（ID 42）/,
    );
  });

  it('lists multiple candidates, says it will not guess, and links only the second candidate chosen', async () => {
    const repo = makeRepo();
    const project = makeProject({ repos: [repo] });
    const first = makeInfo({
      repositoryId: '100',
      fullName: 'acme/shared',
      lastConfirmedAt: T0 - 8_000,
    });
    const second = makeInfo({
      repositoryId: '101',
      ownerLogin: 'Acme',
      name: 'Shared',
      fullName: 'Acme/Shared',
      lastConfirmedAt: T0 - 6_000,
    });
    const listProjectRepoGithubMatches = vi
      .fn()
      .mockResolvedValue([candidatesMatch(repo.id, [first, second])]);
    const linkProjectRepoGithubRepo = vi.fn().mockResolvedValue({
      project,
      matches: [confirmedMatch(repo.id, second, [first, second])],
    });
    const api = makeApi({
      listProjectRepoGithubMatches,
      linkProjectRepoGithubRepo,
      unlinkProjectRepoGithubRepo: vi.fn(),
    });
    const { onProjectUpdated } = renderSection(project, api);

    expect(await screen.findByText('GitHub 候选待确认')).toBeTruthy();
    const block = matchBlock(repo.repoUrl);
    expect(within(block).getByText('GitHubRepo ID: 100')).toBeTruthy();
    expect(within(block).getByText('GitHubRepo ID: 101')).toBeTruthy();
    expect(within(block).getAllByRole('listitem')).toHaveLength(2);
    const warning = within(block).getByRole('status');
    expect(warning.textContent).toBe('有 2 个候选，请选择正确的一个；不会自动猜测');
    expect(linkProjectRepoGithubRepo).not.toHaveBeenCalled();
    expect(onProjectUpdated).not.toHaveBeenCalled();

    fireEvent.click(
      within(block).getByRole('button', {
        name: '确认匹配 GitHubRepo Acme/Shared（ID 101）',
      }),
    );
    expect(linkProjectRepoGithubRepo).toHaveBeenCalledOnce();
    expect(linkProjectRepoGithubRepo).toHaveBeenCalledWith('project-demo', 'repo-a', '101');
    expect(await screen.findByText('已匹配 GitHubRepo')).toBeTruthy();
    expect(onProjectUpdated).toHaveBeenCalledWith(project);
    expect(linkProjectRepoGithubRepo).toHaveBeenCalledOnce();
    expect(within(matchBlock(repo.repoUrl)).getByText('GitHubRepo ID: 101')).toBeTruthy();
  });

  it('shows a confirmed link and unlinks once, returning to CANDIDATES with a history-preserving notice', async () => {
    const repo = makeRepo();
    const project = makeProject({ repos: [repo] });
    const linked = makeInfo({
      repositoryId: '42',
      fullName: 'acme/alpha',
      lastConfirmedAt: T0 - 3_000,
    });
    const listProjectRepoGithubMatches = vi
      .fn()
      .mockResolvedValue([confirmedMatch(repo.id, linked, [linked])]);
    const pending = deferred<ProjectRepoGithubMatchesView>();
    const unlinkProjectRepoGithubRepo = vi.fn().mockReturnValue(pending.promise);
    const api = makeApi({
      listProjectRepoGithubMatches,
      linkProjectRepoGithubRepo: vi.fn(),
      unlinkProjectRepoGithubRepo,
    });
    const { onProjectUpdated } = renderSection(project, api);

    expect(await screen.findByText('已匹配 GitHubRepo')).toBeTruthy();
    let block = matchBlock(repo.repoUrl);
    expect(block.getAttribute('data-match-state')).toBe('CONFIRMED');
    const linkedGroup = within(block).getByRole('group', {
      name: '当前已匹配的 GitHubRepo：acme/alpha（ID 42）',
    });
    expect(within(linkedGroup).getByText('acme/alpha')).toBeTruthy();
    expect(within(linkedGroup).getByText('GitHubRepo ID: 42')).toBeTruthy();
    expect(
      within(linkedGroup).getByRole('link', { name: '查看 GitHubRepo 详情' }).getAttribute('href'),
    ).toBe('/github/42');
    expect(within(block).queryByText('其他候选 / 可改配')).toBeNull();
    expect(unlinkProjectRepoGithubRepo).not.toHaveBeenCalled();
    expect(onProjectUpdated).not.toHaveBeenCalled();

    fireEvent.click(
      within(block).getByRole('button', { name: `解除 GitHub 匹配：${repo.repoUrl}` }),
    );
    expect(unlinkProjectRepoGithubRepo).toHaveBeenCalledOnce();
    expect(unlinkProjectRepoGithubRepo).toHaveBeenCalledWith('project-demo', 'repo-a');
    expect(onProjectUpdated).not.toHaveBeenCalled();
    block = matchBlock(repo.repoUrl);
    expect(
      (
        within(block).getByRole('button', {
          name: `解除 GitHub 匹配：${repo.repoUrl}`,
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(within(block).getByText('正在解除…')).toBeTruthy();

    const updatedProject: Project = { ...project, updatedAt: T0 + 5_000 };
    await act(async () => {
      pending.resolve({
        project: updatedProject,
        matches: [candidatesMatch(repo.id, [linked])],
      });
    });

    expect(await screen.findByText('GitHub 候选待确认')).toBeTruthy();
    block = matchBlock(repo.repoUrl);
    expect(block.getAttribute('data-match-state')).toBe('CANDIDATES');
    expect(within(block).queryByText('已匹配 GitHubRepo')).toBeNull();
    expect(within(block).queryByRole('link', { name: '查看 GitHubRepo 详情' })).toBeNull();
    expect(
      within(block).getByRole('button', { name: '确认匹配 GitHubRepo acme/alpha（ID 42）' }),
    ).toBeTruthy();
    expect(within(sectionRegion()).getByRole('status').textContent).toMatch(
      /ProjectRepo 关联与 GitHubRepo 历史保留/,
    );
    expect(onProjectUpdated).toHaveBeenCalledOnce();
    expect(onProjectUpdated).toHaveBeenCalledWith(updatedProject);
    expect(unlinkProjectRepoGithubRepo).toHaveBeenCalledOnce();
    await waitFor(() =>
      expect(document.activeElement).toBe(matchBlock(repo.repoUrl)),
    );
  });

  it('renders UNLINKED when an unlink leaves no matching candidate', async () => {
    const repo = makeRepo();
    const project = makeProject({ repos: [repo] });
    const linked = makeInfo();
    const listProjectRepoGithubMatches = vi
      .fn()
      .mockResolvedValue([confirmedMatch(repo.id, linked)]);
    const unlinkProjectRepoGithubRepo = vi.fn().mockResolvedValue({
      project,
      matches: [unlinkedMatch(repo.id)],
    });
    const api = makeApi({
      listProjectRepoGithubMatches,
      linkProjectRepoGithubRepo: vi.fn(),
      unlinkProjectRepoGithubRepo,
    });
    renderSection(project, api);

    expect(await screen.findByText('已匹配 GitHubRepo')).toBeTruthy();
    fireEvent.click(
      within(matchBlock(repo.repoUrl)).getByRole('button', {
        name: `解除 GitHub 匹配：${repo.repoUrl}`,
      }),
    );

    expect(await screen.findByText('未匹配 GitHubRepo')).toBeTruthy();
    expect(matchBlock(repo.repoUrl).getAttribute('data-match-state')).toBe('UNLINKED');
    expect(screen.queryByRole('link', { name: '查看 GitHubRepo 详情' })).toBeNull();
    expect(unlinkProjectRepoGithubRepo).toHaveBeenCalledOnce();
    await waitFor(() =>
      expect(document.activeElement).toBe(matchBlock(repo.repoUrl)),
    );
  });

  it('keeps the confirmed match and shows the real unlink error', async () => {
    const repo = makeRepo();
    const project = makeProject({ repos: [repo] });
    const linked = makeInfo({ repositoryId: '42', fullName: 'acme/alpha' });
    const listProjectRepoGithubMatches = vi
      .fn()
      .mockResolvedValue([confirmedMatch(repo.id, linked)]);
    const unlinkProjectRepoGithubRepo = vi.fn().mockRejectedValue({
      code: 'database-error',
      message: '本地 GitHub 匹配读取或保存失败，请重试。',
    });
    const api = makeApi({
      listProjectRepoGithubMatches,
      linkProjectRepoGithubRepo: vi.fn(),
      unlinkProjectRepoGithubRepo,
    });
    const { onProjectUpdated } = renderSection(project, api);

    expect(await screen.findByText('已匹配 GitHubRepo')).toBeTruthy();
    fireEvent.click(
      within(matchBlock(repo.repoUrl)).getByRole('button', {
        name: `解除 GitHub 匹配：${repo.repoUrl}`,
      }),
    );
    const alert = await within(matchBlock(repo.repoUrl)).findByRole('alert');
    expect(alert.textContent).toBe('本地 GitHub 匹配读取或保存失败，请重试。');
    const block = matchBlock(repo.repoUrl);
    expect(block.getAttribute('data-match-state')).toBe('CONFIRMED');
    expect(
      within(block).getByRole('group', {
        name: '当前已匹配的 GitHubRepo：acme/alpha（ID 42）',
      }),
    ).toBeTruthy();
    const unlinkButton = within(block).getByRole('button', {
      name: `解除 GitHub 匹配：${repo.repoUrl}`,
    });
    expect((unlinkButton as HTMLButtonElement).disabled).toBe(false);
    expect(unlinkProjectRepoGithubRepo).toHaveBeenCalledOnce();
    expect(onProjectUpdated).not.toHaveBeenCalled();
  });

  it('offers an explicit re-match to another candidate and replaces the linked GitHubRepo', async () => {
    const repo = makeRepo();
    const project = makeProject({ repos: [repo] });
    const alpha = makeInfo({ repositoryId: '42', fullName: 'acme/alpha' });
    const beta = makeInfo({
      repositoryId: '43',
      name: 'beta',
      fullName: 'acme/beta',
      htmlUrl: 'https://github.com/acme/beta',
    });
    const listProjectRepoGithubMatches = vi
      .fn()
      .mockResolvedValue([confirmedMatch(repo.id, alpha, [alpha, beta])]);
    const updatedRepo = {
      ...repo,
      provider: 'github',
      externalRepoId: '43',
      updatedAt: T0 + 6_000,
    };
    const updatedProject: Project = {
      ...project,
      updatedAt: T0 + 6_000,
      repos: [updatedRepo],
    };
    const linkProjectRepoGithubRepo = vi.fn().mockResolvedValue({
      project: updatedProject,
      matches: [confirmedMatch(repo.id, beta, [alpha, beta])],
    });
    const api = makeApi({
      listProjectRepoGithubMatches,
      linkProjectRepoGithubRepo,
      unlinkProjectRepoGithubRepo: vi.fn(),
    });
    const { onProjectUpdated } = renderSection(project, api);

    expect(await screen.findByText('已匹配 GitHubRepo')).toBeTruthy();
    let block = matchBlock(repo.repoUrl);
    expect(within(block).getByText('其他候选 / 可改配')).toBeTruthy();
    expect(
      within(block).getByRole('group', {
        name: '当前已匹配的 GitHubRepo：acme/alpha（ID 42）',
      }),
    ).toBeTruthy();
    expect(
      within(block).queryByRole('button', { name: '改配到 GitHubRepo acme/alpha（ID 42）' }),
    ).toBeNull();
    expect(linkProjectRepoGithubRepo).not.toHaveBeenCalled();

    fireEvent.click(
      within(block).getByRole('button', { name: '改配到 GitHubRepo acme/beta（ID 43）' }),
    );
    expect(linkProjectRepoGithubRepo).toHaveBeenCalledOnce();
    expect(linkProjectRepoGithubRepo).toHaveBeenCalledWith('project-demo', 'repo-a', '43');

    await waitFor(() =>
      expect(
        within(matchBlock(repo.repoUrl)).getByRole('group', {
          name: '当前已匹配的 GitHubRepo：acme/beta（ID 43）',
        }),
      ).toBeTruthy(),
    );
    block = matchBlock(repo.repoUrl);
    expect(
      within(block).queryByRole('group', {
        name: '当前已匹配的 GitHubRepo：acme/alpha（ID 42）',
      }),
    ).toBeNull();
    expect(
      within(block).getByRole('link', { name: '查看 GitHubRepo 详情' }).getAttribute('href'),
    ).toBe('/github/43');
    expect(
      within(block).getByRole('button', { name: '改配到 GitHubRepo acme/alpha（ID 42）' }),
    ).toBeTruthy();
    expect(onProjectUpdated).toHaveBeenCalledOnce();
    expect(onProjectUpdated).toHaveBeenCalledWith(updatedProject);
    expect(within(sectionRegion()).getByRole('status').textContent).toMatch(
      /改配到 GitHubRepo acme\/beta（ID 43）/,
    );
  });

  it('shows the real load error with a retry that recovers, while keeping the ProjectRepo list visible', async () => {
    const repo = makeRepo();
    const project = makeProject({ repos: [repo] });
    const candidate = makeInfo({ repositoryId: '42', fullName: 'acme/alpha' });
    const listProjectRepoGithubMatches = vi
      .fn()
      .mockRejectedValueOnce({
        code: 'database-error',
        message: '本地 GitHub 匹配读取或保存失败，请重试。',
      })
      .mockResolvedValueOnce([candidatesMatch(repo.id, [candidate])]);
    const linkProjectRepoGithubRepo = vi.fn();
    const api = makeApi({
      listProjectRepoGithubMatches,
      linkProjectRepoGithubRepo,
      unlinkProjectRepoGithubRepo: vi.fn(),
    });
    renderSection(project, api);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('本地 GitHub 匹配读取或保存失败，请重试。');
    const section = sectionRegion();
    expect(within(section).getByRole('listitem', { name: /^已确认 ProjectRepo 关联 / })).toBeTruthy();
    expect(within(section).queryByText('未匹配 GitHubRepo')).toBeNull();
    expect(within(section).queryByText('GitHub 候选待确认')).toBeNull();
    expect(within(section).queryByText('已匹配 GitHubRepo')).toBeNull();
    expect(section.querySelector('[data-match-state]')).toBeNull();
    expect(listProjectRepoGithubMatches).toHaveBeenCalledOnce();
    expect(linkProjectRepoGithubRepo).not.toHaveBeenCalled();

    fireEvent.click(within(section).getByRole('button', { name: '重试加载 GitHub 匹配' }));

    expect(await screen.findByText('GitHub 候选待确认')).toBeTruthy();
    expect(listProjectRepoGithubMatches).toHaveBeenCalledTimes(2);
    expect(listProjectRepoGithubMatches).toHaveBeenLastCalledWith('project-demo');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(
      within(matchBlock(repo.repoUrl)).getByRole('button', {
        name: '确认匹配 GitHubRepo acme/alpha（ID 42）',
      }),
    ).toBeTruthy();
    expect(linkProjectRepoGithubRepo).not.toHaveBeenCalled();
  });

  it('reports the real link error, keeps the candidates, and allows an explicit retry', async () => {
    const repo = makeRepo();
    const project = makeProject({ repos: [repo] });
    const candidate = makeInfo({ repositoryId: '42', fullName: 'acme/alpha' });
    const listProjectRepoGithubMatches = vi
      .fn()
      .mockResolvedValue([candidatesMatch(repo.id, [candidate])]);
    const linkProjectRepoGithubRepo = vi
      .fn()
      .mockRejectedValueOnce({
        code: 'github-repo-not-found',
        message: '找不到这个已同步的 GitHubRepo；请先在 GitHub 页面同步该仓库。',
      })
      .mockResolvedValueOnce({
        project,
        matches: [confirmedMatch(repo.id, candidate, [candidate])],
      });
    const api = makeApi({
      listProjectRepoGithubMatches,
      linkProjectRepoGithubRepo,
      unlinkProjectRepoGithubRepo: vi.fn(),
    });
    const { onProjectUpdated } = renderSection(project, api);

    expect(await screen.findByText('GitHub 候选待确认')).toBeTruthy();
    fireEvent.click(
      within(matchBlock(repo.repoUrl)).getByRole('button', {
        name: '确认匹配 GitHubRepo acme/alpha（ID 42）',
      }),
    );
    expect(linkProjectRepoGithubRepo).toHaveBeenCalledOnce();

    const alert = await within(matchBlock(repo.repoUrl)).findByRole('alert');
    expect(alert.textContent).toBe('找不到这个已同步的 GitHubRepo；请先在 GitHub 页面同步该仓库。');
    let block = matchBlock(repo.repoUrl);
    expect(block.getAttribute('data-match-state')).toBe('CANDIDATES');
    expect(within(block).queryByText('已匹配 GitHubRepo')).toBeNull();
    const confirmButton = within(block).getByRole('button', {
      name: '确认匹配 GitHubRepo acme/alpha（ID 42）',
    });
    expect((confirmButton as HTMLButtonElement).disabled).toBe(false);
    expect(onProjectUpdated).not.toHaveBeenCalled();

    fireEvent.click(confirmButton);
    expect(linkProjectRepoGithubRepo).toHaveBeenCalledTimes(2);
    expect(await screen.findByText('已匹配 GitHubRepo')).toBeTruthy();
    expect(onProjectUpdated).toHaveBeenCalledOnce();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps the existing ProjectRepo unlink dialog working and reloads matches after removal', async () => {
    const repo = makeRepo();
    const project = makeProject({ repos: [repo] });
    const listProjectRepoGithubMatches = vi
      .fn()
      .mockResolvedValueOnce([unlinkedMatch(repo.id)])
      .mockResolvedValueOnce([]);
    const after: Project = { ...project, updatedAt: T0 + 9_000, repos: [] };
    const removeProjectRepo = vi.fn().mockResolvedValue(after);
    const api = makeApi({
      listProjectRepoGithubMatches,
      removeProjectRepo,
    });
    renderSection(project, api);

    expect(await screen.findByText('未匹配 GitHubRepo')).toBeTruthy();
    let section = sectionRegion();
    expect(
      within(section).getByRole('button', {
        name: `修正 ProjectRepo 关联：网络地址 ${repo.repoUrl}`,
      }),
    ).toBeTruthy();
    fireEvent.click(
      within(section).getByRole('button', {
        name: `解除 ProjectRepo 关联：网络地址 ${repo.repoUrl}`,
      }),
    );
    const dialog = screen.getByRole('dialog', { name: '解除 ProjectRepo 关联？' });
    fireEvent.click(within(dialog).getByRole('button', { name: '确认解除关联' }));
    expect(removeProjectRepo).toHaveBeenCalledWith('project-demo', 'repo-a');
    expect(
      await screen.findByText('已解除 ProjectRepo 关联。Project、ProjectPath、快照与其他关联仍保留。'),
    ).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(listProjectRepoGithubMatches).toHaveBeenCalledTimes(2));
    expect(listProjectRepoGithubMatches).toHaveBeenLastCalledWith('project-demo');
    section = sectionRegion();
    expect(within(section).getByText('尚未确认任何 ProjectRepo 关联。')).toBeTruthy();
  });

  it('reloads matches after confirming a remote candidate and after correcting the ProjectRepo', async () => {
    const remoteCandidate: ProjectRepoCandidate = {
      normalizedLocator: 'github.com/acme/alpha',
      locatorKind: 'network',
      confirmed: false,
      evidence: [
        {
          projectPathId: 'path-1',
          rootPath: 'C:\\work\\demo',
          remoteName: 'origin',
          observedUrl: 'https://github.com/acme/alpha.git',
          redacted: false,
          observedAt: T0,
          pathAvailable: true,
        },
      ],
    };
    const before = makeProject({ repoCandidates: [remoteCandidate] });
    const repo = makeRepo();
    const afterConfirm: Project = {
      ...before,
      updatedAt: T0 + 1_000,
      repos: [repo],
      repoCandidates: [{ ...remoteCandidate, confirmed: true }],
    };
    const candidate = makeInfo({ repositoryId: '42', fullName: 'acme/alpha' });
    const listProjectRepoGithubMatches = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([candidatesMatch(repo.id, [candidate])])
      .mockResolvedValueOnce([confirmedMatch(repo.id, candidate, [candidate])]);
    const confirmProjectRepo = vi.fn().mockResolvedValue({
      project: afterConfirm,
      repo,
      created: true,
    });
    const correctedRepo = {
      ...repo,
      repoUrl: 'https://github.com/acme/alpha-renamed.git',
      normalizedRepoUrl: 'github.com/acme/alpha-renamed',
      updatedAt: T0 + 2_000,
    };
    const afterCorrect: Project = {
      ...afterConfirm,
      updatedAt: T0 + 2_000,
      repos: [correctedRepo],
    };
    const updateProjectRepo = vi.fn().mockResolvedValue(afterCorrect);
    const api = makeApi({
      listProjectRepoGithubMatches,
      confirmProjectRepo,
      updateProjectRepo,
      linkProjectRepoGithubRepo: vi.fn(),
      unlinkProjectRepoGithubRepo: vi.fn(),
    });
    renderSection(before, api);

    await waitFor(() => expect(listProjectRepoGithubMatches).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect(screen.queryByText('正在读取 GitHubRepo 匹配…')).toBeNull(),
    );
    fireEvent.click(
      within(sectionRegion()).getByRole('button', {
        name: '确认 remote 候选 网络地址 github.com/acme/alpha',
      }),
    );
    let dialog = screen.getByRole('dialog', { name: '确认 ProjectRepo 关联？' });
    fireEvent.click(within(dialog).getByRole('button', { name: '确认 ProjectRepo 关联' }));
    expect(confirmProjectRepo).toHaveBeenCalledWith(
      'project-demo',
      'network',
      'github.com/acme/alpha',
    );
    expect(await screen.findByText(/已确认 ProjectRepo 关联/)).toBeTruthy();
    await waitFor(() => expect(listProjectRepoGithubMatches).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.queryByText('正在读取 GitHubRepo 匹配…')).toBeNull(),
    );
    expect(
      within(sectionRegion()).getByRole('button', {
        name: '确认匹配 GitHubRepo acme/alpha（ID 42）',
      }),
    ).toBeTruthy();
    // The 0005 success notice is kept while matches reload.
    expect(screen.getByRole('status').textContent).toMatch(/已确认 ProjectRepo 关联/);

    fireEvent.click(
      within(sectionRegion()).getByRole('button', {
        name: `修正 ProjectRepo 关联：网络地址 ${repo.repoUrl}`,
      }),
    );
    dialog = screen.getByRole('dialog', { name: '修正 ProjectRepo 关联' });
    const field = within(dialog).getByLabelText('ProjectRepo 当前显示地址') as HTMLInputElement;
    fireEvent.change(field, {
      target: { value: 'https://github.com/acme/alpha-renamed.git' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '保存修正' }));
    expect(updateProjectRepo).toHaveBeenCalledWith(
      'project-demo',
      'repo-a',
      'https://github.com/acme/alpha-renamed.git',
    );
    expect(await screen.findByText(/已修正 ProjectRepo 关联/)).toBeTruthy();
    await waitFor(() => expect(listProjectRepoGithubMatches).toHaveBeenCalledTimes(3));
    await waitFor(() =>
      expect(screen.queryByText('正在读取 GitHubRepo 匹配…')).toBeNull(),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(within(sectionRegion()).getByText('已匹配 GitHubRepo')).toBeTruthy();
  });
});

describe('ProjectRepo ↔ GitHubRepo matching race guards', () => {
  function makeRemoteCandidate(): ProjectRepoCandidate {
    return {
      normalizedLocator: 'github.com/acme/alpha',
      locatorKind: 'network',
      confirmed: false,
      evidence: [
        {
          projectPathId: 'path-1',
          rootPath: 'C:\\work\\demo',
          remoteName: 'origin',
          observedUrl: 'https://github.com/acme/alpha.git',
          redacted: false,
          observedAt: T0,
          pathAvailable: true,
        },
      ],
    };
  }

  it('disables every 0005 ProjectRepo mutation entry point while a GitHub match mutation is pending', async () => {
    const repo = makeRepo();
    const remoteCandidate = makeRemoteCandidate();
    const project = makeProject({ repos: [repo], repoCandidates: [remoteCandidate] });
    const candidate = makeInfo();
    const listProjectRepoGithubMatches = vi
      .fn()
      .mockResolvedValue([candidatesMatch(repo.id, [candidate])]);
    const pendingLink = deferred<ProjectRepoGithubMatchesView>();
    const linkProjectRepoGithubRepo = vi.fn().mockReturnValue(pendingLink.promise);
    const confirmProjectRepo = vi.fn();
    const updateProjectRepo = vi.fn();
    const removeProjectRepo = vi.fn();
    const api = makeApi({
      listProjectRepoGithubMatches,
      linkProjectRepoGithubRepo,
      confirmProjectRepo,
      updateProjectRepo,
      removeProjectRepo,
    });
    renderSection(project, api);

    expect(await screen.findByText('GitHub 候选待确认')).toBeTruthy();
    fireEvent.click(
      within(matchBlock(repo.repoUrl)).getByRole('button', {
        name: '确认匹配 GitHubRepo acme/alpha（ID 42）',
      }),
    );
    expect(linkProjectRepoGithubRepo).toHaveBeenCalledOnce();

    const correctButton = within(sectionRegion()).getByRole('button', {
      name: `修正 ProjectRepo 关联：网络地址 ${repo.repoUrl}`,
    });
    const unlinkButton = within(sectionRegion()).getByRole('button', {
      name: `解除 ProjectRepo 关联：网络地址 ${repo.repoUrl}`,
    });
    const confirmRemoteButton = within(sectionRegion()).getByRole('button', {
      name: '确认 remote 候选 网络地址 github.com/acme/alpha',
    });
    expect((correctButton as HTMLButtonElement).disabled).toBe(true);
    expect((unlinkButton as HTMLButtonElement).disabled).toBe(true);
    expect((confirmRemoteButton as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(correctButton);
    fireEvent.click(unlinkButton);
    fireEvent.click(confirmRemoteButton);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(confirmProjectRepo).not.toHaveBeenCalled();
    expect(updateProjectRepo).not.toHaveBeenCalled();
    expect(removeProjectRepo).not.toHaveBeenCalled();

    await act(async () => {
      pendingLink.resolve({
        project,
        matches: [confirmedMatch(repo.id, candidate, [candidate])],
      });
    });
    expect(await screen.findByText('已匹配 GitHubRepo')).toBeTruthy();
    expect(
      (
        within(sectionRegion()).getByRole('button', {
          name: `修正 ProjectRepo 关联：网络地址 ${repo.repoUrl}`,
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
    expect(
      (
        within(sectionRegion()).getByRole('button', {
          name: `解除 ProjectRepo 关联：网络地址 ${repo.repoUrl}`,
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
    expect(confirmProjectRepo).not.toHaveBeenCalled();
    expect(updateProjectRepo).not.toHaveBeenCalled();
    expect(removeProjectRepo).not.toHaveBeenCalled();
  });

  it('disables an already-open 0005 correction dialog while a match mutation is pending and guards its submit', async () => {
    const repo = makeRepo();
    const project = makeProject({ repos: [repo] });
    const candidate = makeInfo();
    const listProjectRepoGithubMatches = vi
      .fn()
      .mockResolvedValue([candidatesMatch(repo.id, [candidate])]);
    const pendingLink = deferred<ProjectRepoGithubMatchesView>();
    const linkProjectRepoGithubRepo = vi.fn().mockReturnValue(pendingLink.promise);
    const updateProjectRepo = vi.fn();
    const api = makeApi({
      listProjectRepoGithubMatches,
      linkProjectRepoGithubRepo,
      updateProjectRepo,
    });
    renderSection(project, api);

    expect(await screen.findByText('GitHub 候选待确认')).toBeTruthy();
    fireEvent.click(
      within(sectionRegion()).getByRole('button', {
        name: `修正 ProjectRepo 关联：网络地址 ${repo.repoUrl}`,
      }),
    );
    let dialog = screen.getByRole('dialog', { name: '修正 ProjectRepo 关联' });
    const field = within(dialog).getByLabelText('ProjectRepo 当前显示地址');
    fireEvent.change(field, { target: { value: 'https://github.com/acme/alpha-other.git' } });

    fireEvent.click(
      within(matchBlock(repo.repoUrl)).getByRole('button', {
        name: '确认匹配 GitHubRepo acme/alpha（ID 42）',
      }),
    );
    expect(linkProjectRepoGithubRepo).toHaveBeenCalledOnce();
    dialog = screen.getByRole('dialog', { name: '修正 ProjectRepo 关联' });
    expect(
      (within(dialog).getByRole('button', { name: '保存修正' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (within(dialog).getByLabelText('ProjectRepo 当前显示地址') as HTMLInputElement).disabled,
    ).toBe(true);
    const form = dialog.querySelector('form');
    expect(form).toBeTruthy();
    fireEvent.submit(form!);
    expect(updateProjectRepo).not.toHaveBeenCalled();
    expect(linkProjectRepoGithubRepo).toHaveBeenCalledOnce();

    await act(async () => {
      pendingLink.resolve({
        project,
        matches: [confirmedMatch(repo.id, candidate, [candidate])],
      });
    });
    expect(await screen.findByText('已匹配 GitHubRepo')).toBeTruthy();
    dialog = screen.getByRole('dialog', { name: '修正 ProjectRepo 关联' });
    expect(
      (within(dialog).getByRole('button', { name: '保存修正' }) as HTMLButtonElement).disabled,
    ).toBe(false);
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each(['link-first', 'correction-first'] as const)(
    'keeps the newest corrected locator, linked match and link notice when overlapping correction/link resolve %s',
    async (order) => {
      const repo = makeRepo();
      const project = makeProject({ repos: [repo] });
      const candidate = makeInfo({ repositoryId: '42', fullName: 'acme/alpha' });
      const correctedRepo = {
        ...repo,
        repoUrl: 'https://github.com/acme/alpha-renamed.git',
        normalizedRepoUrl: 'github.com/acme/alpha-renamed',
        updatedAt: T0 + 2_000,
      };
      const correctedProject: Project = {
        ...project,
        updatedAt: T0 + 2_000,
        repos: [correctedRepo],
      };
      const linkViewProject: Project = {
        ...project,
        updatedAt: T0 + 3_000,
        repos: [{ ...repo, provider: 'github', externalRepoId: '42', updatedAt: T0 + 3_000 }],
      };
      const finalProject: Project = {
        ...project,
        updatedAt: T0 + 4_000,
        repos: [
          {
            ...correctedRepo,
            provider: 'github',
            externalRepoId: '42',
            updatedAt: T0 + 4_000,
          },
        ],
      };
      const finalMatches = [confirmedMatch(repo.id, candidate, [candidate])];
      const correctionPending = deferred<Project>();
      const linkPending = deferred<ProjectRepoGithubMatchesView>();
      const listProjectRepoGithubMatches = vi
        .fn()
        .mockResolvedValueOnce([candidatesMatch(repo.id, [candidate])])
        .mockResolvedValue(finalMatches);
      const getProject = vi.fn().mockResolvedValue(finalProject);
      const updateProjectRepo = vi.fn().mockReturnValue(correctionPending.promise);
      const linkProjectRepoGithubRepo = vi.fn().mockReturnValue(linkPending.promise);
      const api = makeApi({
        listProjectRepoGithubMatches,
        linkProjectRepoGithubRepo,
        updateProjectRepo,
        getProject,
      });
      const { onProjectUpdated } = renderSection(project, api);

      expect(await screen.findByText('GitHub 候选待确认')).toBeTruthy();
      fireEvent.click(
        within(sectionRegion()).getByRole('button', {
          name: `修正 ProjectRepo 关联：网络地址 ${repo.repoUrl}`,
        }),
      );
      const dialog = screen.getByRole('dialog', { name: '修正 ProjectRepo 关联' });
      fireEvent.change(within(dialog).getByLabelText('ProjectRepo 当前显示地址'), {
        target: { value: correctedRepo.repoUrl },
      });
      fireEvent.click(within(dialog).getByRole('button', { name: '保存修正' }));
      expect(updateProjectRepo).toHaveBeenCalledWith(
        'project-demo',
        'repo-a',
        correctedRepo.repoUrl,
      );

      // The correction API is in flight first; starting the match mutation from behind the
      // modal yields a genuine overlap whose two promises can resolve in either order.
      fireEvent.click(
        within(matchBlock(repo.repoUrl)).getByRole('button', {
          name: '确认匹配 GitHubRepo acme/alpha（ID 42）',
        }),
      );
      expect(linkProjectRepoGithubRepo).toHaveBeenCalledOnce();
      expect(linkProjectRepoGithubRepo).toHaveBeenCalledWith('project-demo', 'repo-a', '42');

      if (order === 'link-first') {
        await act(async () => {
          linkPending.resolve({ project: linkViewProject, matches: finalMatches });
        });
        expect(await screen.findByText('已匹配 GitHubRepo')).toBeTruthy();
        expect(linkProjectRepoGithubRepo).toHaveBeenCalledOnce();
        await act(async () => {
          correctionPending.resolve(correctedProject);
        });
      } else {
        await act(async () => {
          correctionPending.resolve(correctedProject);
        });
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(getProject).not.toHaveBeenCalled();
        await act(async () => {
          linkPending.resolve({ project: linkViewProject, matches: finalMatches });
        });
      }

      await waitFor(() => expect(getProject).toHaveBeenCalledWith('project-demo'));
      await waitFor(() => expect(getProject).toHaveBeenCalledOnce());
      await waitFor(() =>
        expect(
          within(sectionRegion()).getByRole('listitem', {
            name: `已确认 ProjectRepo 关联 网络地址 ${correctedRepo.repoUrl}`,
          }),
        ).toBeTruthy(),
      );
      await waitFor(() => expect(onProjectUpdated).toHaveBeenLastCalledWith(finalProject));
      await waitFor(() =>
        expect(within(sectionRegion()).queryByText('正在读取 GitHubRepo 匹配…')).toBeNull(),
      );
      expect(
        within(sectionRegion()).queryByRole('listitem', {
          name: `已确认 ProjectRepo 关联 网络地址 ${repo.repoUrl}`,
        }),
      ).toBeNull();
      expect(within(sectionRegion()).getByText('已匹配 GitHubRepo')).toBeTruthy();
      expect(onProjectUpdated).not.toHaveBeenCalledWith(correctedProject);
      expect(updateProjectRepo).toHaveBeenCalledOnce();
      expect(linkProjectRepoGithubRepo).toHaveBeenCalledOnce();
      expect(screen.queryByRole('dialog')).toBeNull();
      const status = within(sectionRegion()).getByRole('status');
      expect(status.textContent).toMatch(
        /已将 ProjectRepo「.*」匹配到 GitHubRepo acme\/alpha（ID 42）/,
      );
      expect(status.textContent).not.toMatch(/已修正 ProjectRepo 关联/);
      expect(listProjectRepoGithubMatches).toHaveBeenCalledTimes(2);
    },
  );

  it.each(['link-first', 'removal-first'] as const)(
    'keeps the removed ProjectRepo removed and the link notice when overlapping removal/link resolve %s',
    async (order) => {
      const repo = makeRepo();
      const project = makeProject({ repos: [repo] });
      const candidate = makeInfo({ repositoryId: '42', fullName: 'acme/alpha' });
      const linkViewProject: Project = {
        ...project,
        updatedAt: T0 + 3_000,
        repos: [{ ...repo, provider: 'github', externalRepoId: '42', updatedAt: T0 + 3_000 }],
      };
      const finalProject: Project = { ...project, updatedAt: T0 + 4_000, repos: [] };
      const finalMatches: ProjectRepoGithubMatch[] = [];
      const removalPending = deferred<Project>();
      const linkPending = deferred<ProjectRepoGithubMatchesView>();
      const listProjectRepoGithubMatches = vi
        .fn()
        .mockResolvedValueOnce([candidatesMatch(repo.id, [candidate])])
        .mockResolvedValue(finalMatches);
      const getProject = vi.fn().mockResolvedValue(finalProject);
      const removeProjectRepo = vi.fn().mockReturnValue(removalPending.promise);
      const linkProjectRepoGithubRepo = vi.fn().mockReturnValue(linkPending.promise);
      const api = makeApi({
        listProjectRepoGithubMatches,
        linkProjectRepoGithubRepo,
        removeProjectRepo,
        getProject,
      });
      const { onProjectUpdated } = renderSection(project, api);

      expect(await screen.findByText('GitHub 候选待确认')).toBeTruthy();
      fireEvent.click(
        within(sectionRegion()).getByRole('button', {
          name: `解除 ProjectRepo 关联：网络地址 ${repo.repoUrl}`,
        }),
      );
      const dialog = screen.getByRole('dialog', { name: '解除 ProjectRepo 关联？' });
      fireEvent.click(within(dialog).getByRole('button', { name: '确认解除关联' }));
      expect(removeProjectRepo).toHaveBeenCalledWith('project-demo', 'repo-a');

      fireEvent.click(
        within(matchBlock(repo.repoUrl)).getByRole('button', {
          name: '确认匹配 GitHubRepo acme/alpha（ID 42）',
        }),
      );
      expect(linkProjectRepoGithubRepo).toHaveBeenCalledOnce();
      expect(linkProjectRepoGithubRepo).toHaveBeenCalledWith('project-demo', 'repo-a', '42');

      if (order === 'link-first') {
        await act(async () => {
          linkPending.resolve({ project: linkViewProject, matches: [confirmedMatch(repo.id, candidate)] });
        });
        expect(await screen.findByText('已匹配 GitHubRepo')).toBeTruthy();
        await act(async () => {
          removalPending.resolve(finalProject);
        });
      } else {
        await act(async () => {
          removalPending.resolve(finalProject);
        });
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(getProject).not.toHaveBeenCalled();
        await act(async () => {
          linkPending.resolve({ project: linkViewProject, matches: [confirmedMatch(repo.id, candidate)] });
        });
      }

      await waitFor(() => expect(getProject).toHaveBeenCalledWith('project-demo'));
      await waitFor(() => expect(getProject).toHaveBeenCalledOnce());
      await waitFor(() =>
        expect(
          within(sectionRegion()).queryByRole('listitem', {
            name: /^已确认 ProjectRepo 关联 /,
          }),
        ).toBeNull(),
      );
      await waitFor(() => expect(onProjectUpdated).toHaveBeenLastCalledWith(finalProject));
      await waitFor(() =>
        expect(within(sectionRegion()).queryByText('正在读取 GitHubRepo 匹配…')).toBeNull(),
      );
      expect(within(sectionRegion()).getByText('尚未确认任何 ProjectRepo 关联。')).toBeTruthy();
      expect(screen.queryByText('未匹配 GitHubRepo')).toBeNull();
      expect(screen.queryByText('已匹配 GitHubRepo')).toBeNull();
      expect(onProjectUpdated).not.toHaveBeenCalledWith(project);
      const status = within(sectionRegion()).getByRole('status');
      expect(status.textContent).toMatch(
        /已将 ProjectRepo「.*」匹配到 GitHubRepo acme\/alpha（ID 42）/,
      );
      expect(status.textContent).not.toMatch(/已解除 ProjectRepo 关联/);
      expect(removeProjectRepo).toHaveBeenCalledOnce();
      expect(linkProjectRepoGithubRepo).toHaveBeenCalledOnce();
      expect(listProjectRepoGithubMatches).toHaveBeenCalledTimes(2);
    },
  );

  it('ignores an older list response that arrives after a newer link result across an A→B→A project switch', async () => {
    const repo = makeRepo({ id: 'repo-a', projectId: 'project-a' });
    const projectA = makeProject({ id: 'project-a', name: 'alpha', repos: [repo] });
    const projectB = makeProject({ id: 'project-b', name: 'beta' });
    const candidate = makeInfo();
    const staleList = deferred<ProjectRepoGithubMatch[]>();
    const listProjectRepoGithubMatches = vi
      .fn()
      .mockReturnValueOnce(staleList.promise)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([candidatesMatch(repo.id, [candidate])]);
    const updatedProjectA: Project = {
      ...projectA,
      updatedAt: T0 + 5_000,
      repos: [{ ...repo, provider: 'github', externalRepoId: '42', updatedAt: T0 + 5_000 }],
    };
    const linkProjectRepoGithubRepo = vi.fn().mockResolvedValue({
      project: updatedProjectA,
      matches: [confirmedMatch(repo.id, candidate, [candidate])],
    });
    const api = makeApi({ listProjectRepoGithubMatches, linkProjectRepoGithubRepo });
    const onProjectUpdated = vi.fn();
    const tree = (project: Project) => (
      <MemoryRouter>
        <ProjectRepoAssociations
          project={project}
          api={api}
          onProjectUpdated={onProjectUpdated}
        />
      </MemoryRouter>
    );
    const { rerender } = render(tree(projectA));
    rerender(tree(projectB));
    rerender(tree(projectA));

    expect(await screen.findByText('GitHub 候选待确认')).toBeTruthy();
    expect(listProjectRepoGithubMatches).toHaveBeenCalledTimes(3);
    expect(listProjectRepoGithubMatches).toHaveBeenNthCalledWith(1, 'project-a');
    expect(listProjectRepoGithubMatches).toHaveBeenNthCalledWith(2, 'project-b');
    expect(listProjectRepoGithubMatches).toHaveBeenNthCalledWith(3, 'project-a');
    fireEvent.click(
      within(matchBlock(repo.repoUrl)).getByRole('button', {
        name: '确认匹配 GitHubRepo acme/alpha（ID 42）',
      }),
    );
    expect(await screen.findByText('已匹配 GitHubRepo')).toBeTruthy();
    expect(onProjectUpdated).toHaveBeenCalledOnce();
    expect(onProjectUpdated).toHaveBeenCalledWith(updatedProjectA);

    await act(async () => {
      staleList.resolve([unlinkedMatch(repo.id)]);
    });
    expect(matchBlock(repo.repoUrl).getAttribute('data-match-state')).toBe('CONFIRMED');
    expect(screen.queryByText('未匹配 GitHubRepo')).toBeNull();
    expect(onProjectUpdated).toHaveBeenCalledOnce();
    expect(listProjectRepoGithubMatches).toHaveBeenCalledTimes(3);
    expect(within(sectionRegion()).getByRole('status').textContent).toMatch(/已将 ProjectRepo/);
  });

  it('rejects a link response from an earlier A→B→A run and reads the fresh Project and matches', async () => {
    const repo = makeRepo({ id: 'repo-a', projectId: 'project-a' });
    const projectA = makeProject({ id: 'project-a', name: 'alpha', repos: [repo] });
    const projectB = makeProject({ id: 'project-b', name: 'beta' });
    const candidate = makeInfo();
    const linkPending = deferred<ProjectRepoGithubMatchesView>();
    const listProjectRepoGithubMatches = vi
      .fn()
      .mockResolvedValueOnce([candidatesMatch(repo.id, [candidate])])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([candidatesMatch(repo.id, [candidate])])
      .mockResolvedValueOnce([confirmedMatch(repo.id, candidate, [candidate])]);
    const finalProjectA: Project = {
      ...projectA,
      updatedAt: T0 + 6_000,
      repos: [{ ...repo, provider: 'github', externalRepoId: '42', updatedAt: T0 + 6_000 }],
    };
    const staleProjectA: Project = {
      ...projectA,
      updatedAt: T0 + 2_000,
      repos: [{ ...repo, provider: 'github', externalRepoId: '42', updatedAt: T0 + 2_000 }],
    };
    const getProject = vi.fn().mockResolvedValue(finalProjectA);
    const linkProjectRepoGithubRepo = vi.fn().mockReturnValue(linkPending.promise);
    const api = makeApi({
      listProjectRepoGithubMatches,
      linkProjectRepoGithubRepo,
      getProject,
    });
    const onProjectUpdated = vi.fn();
    const tree = (project: Project) => (
      <MemoryRouter>
        <ProjectRepoAssociations
          project={project}
          api={api}
          onProjectUpdated={onProjectUpdated}
        />
      </MemoryRouter>
    );
    const { rerender } = render(tree(projectA));
    expect(await screen.findByText('GitHub 候选待确认')).toBeTruthy();
    fireEvent.click(
      within(matchBlock(repo.repoUrl)).getByRole('button', {
        name: '确认匹配 GitHubRepo acme/alpha（ID 42）',
      }),
    );
    expect(linkProjectRepoGithubRepo).toHaveBeenCalledOnce();

    rerender(tree(projectB));
    rerender(tree(projectA));
    expect(await screen.findByText('GitHub 候选待确认')).toBeTruthy();
    expect(listProjectRepoGithubMatches).toHaveBeenCalledTimes(3);

    await act(async () => {
      linkPending.resolve({
        project: staleProjectA,
        matches: [confirmedMatch(repo.id, candidate, [candidate])],
      });
    });
    await waitFor(() => expect(getProject).toHaveBeenCalledWith('project-a'));
    await waitFor(() => expect(getProject).toHaveBeenCalledOnce());
    await waitFor(() => expect(listProjectRepoGithubMatches).toHaveBeenCalledTimes(4));
    await waitFor(() => expect(onProjectUpdated).toHaveBeenCalledWith(finalProjectA));
    expect(onProjectUpdated).toHaveBeenCalledOnce();
    expect(onProjectUpdated).not.toHaveBeenCalledWith(staleProjectA);
    expect(within(sectionRegion()).getByText('已匹配 GitHubRepo')).toBeTruthy();
    expect(screen.queryByText('未匹配 GitHubRepo')).toBeNull();
  });

  it('keeps an in-flight matches load alive when an overlapping 0005 mutation fails', async () => {
    const repo = makeRepo();
    const project = makeProject({ repos: [repo] });
    const candidate = makeInfo();
    const pendingList = deferred<ProjectRepoGithubMatch[]>();
    const listProjectRepoGithubMatches = vi.fn().mockReturnValue(pendingList.promise);
    const updateProjectRepo = vi.fn().mockRejectedValue({
      code: 'database-error',
      message: '本地 Project 数据读取或保存失败，请重试。',
    });
    const api = makeApi({
      listProjectRepoGithubMatches,
      updateProjectRepo,
    });
    renderSection(project, api);

    fireEvent.click(
      within(sectionRegion()).getByRole('button', {
        name: `修正 ProjectRepo 关联：网络地址 ${repo.repoUrl}`,
      }),
    );
    const dialog = screen.getByRole('dialog', { name: '修正 ProjectRepo 关联' });
    fireEvent.change(within(dialog).getByLabelText('ProjectRepo 当前显示地址'), {
      target: { value: 'https://github.com/acme/alpha-edit.git' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '保存修正' }));
    expect(await within(dialog).findByRole('alert')).toBeTruthy();
    expect(updateProjectRepo).toHaveBeenCalledOnce();
    expect(screen.getByText('正在读取 GitHubRepo 匹配…')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('dialog')).toBeNull();

    await act(async () => {
      pendingList.resolve([candidatesMatch(repo.id, [candidate])]);
    });
    expect(await screen.findByText('GitHub 候选待确认')).toBeTruthy();
    expect(screen.queryByText('正在读取 GitHubRepo 匹配…')).toBeNull();
    expect(within(sectionRegion()).queryByRole('alert')).toBeNull();
    expect(
      within(matchBlock(repo.repoUrl)).getByRole('button', {
        name: '确认匹配 GitHubRepo acme/alpha（ID 42）',
      }),
    ).toBeTruthy();
  });

  it('keeps a fresh resync when the current run initial list resolves first', async () => {
    const repo = makeRepo({ id: 'repo-a', projectId: 'project-a' });
    const projectA = makeProject({ id: 'project-a', name: 'alpha', repos: [repo] });
    const projectB = makeProject({ id: 'project-b', name: 'beta' });
    const candidate = makeInfo();
    const linkPending = deferred<ProjectRepoGithubMatchesView>();
    const currentListPending = deferred<ProjectRepoGithubMatch[]>();
    const resyncListPending = deferred<ProjectRepoGithubMatch[]>();
    const freshRepo = {
      ...repo,
      repoUrl: 'https://github.com/acme/alpha-fresh.git',
      normalizedRepoUrl: 'github.com/acme/alpha-fresh',
      provider: 'github',
      externalRepoId: '42',
      updatedAt: T0 + 7_000,
    };
    const finalProjectA: Project = {
      ...projectA,
      updatedAt: T0 + 7_000,
      repos: [freshRepo],
    };
    const staleProjectA: Project = {
      ...projectA,
      updatedAt: T0 + 1_000,
      repos: [
        {
          ...repo,
          repoUrl: 'https://github.com/acme/legacy.git',
          normalizedRepoUrl: 'github.com/acme/legacy',
          provider: 'github',
          externalRepoId: '42',
          updatedAt: T0 + 1_000,
        },
      ],
    };
    const listProjectRepoGithubMatches = vi
      .fn()
      .mockResolvedValueOnce([candidatesMatch(repo.id, [candidate])])
      .mockResolvedValueOnce([])
      .mockReturnValueOnce(currentListPending.promise)
      .mockReturnValueOnce(resyncListPending.promise);
    const getProject = vi.fn().mockResolvedValue(finalProjectA);
    const linkProjectRepoGithubRepo = vi.fn().mockReturnValue(linkPending.promise);
    const api = makeApi({
      listProjectRepoGithubMatches,
      linkProjectRepoGithubRepo,
      getProject,
    });
    const { onProjectUpdated, setProject } = renderControlledSection(projectA, api);

    expect(await screen.findByText('GitHub 候选待确认')).toBeTruthy();
    fireEvent.click(
      within(matchBlock(repo.repoUrl)).getByRole('button', {
        name: '确认匹配 GitHubRepo acme/alpha（ID 42）',
      }),
    );
    expect(linkProjectRepoGithubRepo).toHaveBeenCalledOnce();

    setProject(projectB);
    setProject(projectA);
    await waitFor(() => expect(listProjectRepoGithubMatches).toHaveBeenCalledTimes(3));
    expect(screen.getByText('正在读取 GitHubRepo 匹配…')).toBeTruthy();
    expect(screen.queryByText('GitHub 候选待确认')).toBeNull();

    await act(async () => {
      linkPending.resolve({
        project: staleProjectA,
        matches: [confirmedMatch(repo.id, candidate, [candidate])],
      });
    });
    await waitFor(() => expect(getProject).toHaveBeenCalledWith('project-a'));
    await waitFor(() => expect(listProjectRepoGithubMatches).toHaveBeenCalledTimes(4));
    expect(screen.getByText('正在读取 GitHubRepo 匹配…')).toBeTruthy();
    expect(onProjectUpdated).not.toHaveBeenCalled();

    // Resolving the older current-run list before the newer recovery read must not commit.
    await act(async () => {
      currentListPending.resolve([candidatesMatch(repo.id, [candidate])]);
    });
    expect(screen.queryByText('GitHub 候选待确认')).toBeNull();
    expect(screen.getByText('正在读取 GitHubRepo 匹配…')).toBeTruthy();
    expect(onProjectUpdated).not.toHaveBeenCalled();

    await act(async () => {
      resyncListPending.resolve([confirmedMatch(repo.id, candidate, [candidate])]);
    });
    await waitFor(() =>
      expect(within(sectionRegion()).getByText('已匹配 GitHubRepo')).toBeTruthy(),
    );
    await waitFor(() => expect(onProjectUpdated).toHaveBeenCalledWith(finalProjectA));
    await waitFor(() =>
      expect(screen.queryByText('正在读取 GitHubRepo 匹配…')).toBeNull(),
    );
    expect(onProjectUpdated).toHaveBeenCalledOnce();
    expect(
      within(sectionRegion()).getByRole('listitem', {
        name: `已确认 ProjectRepo 关联 网络地址 ${freshRepo.repoUrl}`,
      }),
    ).toBeTruthy();
    expect(
      within(sectionRegion()).queryByRole('listitem', {
        name: `已确认 ProjectRepo 关联 网络地址 ${staleProjectA.repos[0].repoUrl}`,
      }),
    ).toBeNull();
    expect(within(sectionRegion()).queryByRole('status')).toBeNull();
    expect(screen.queryByText(/已将 ProjectRepo/)).toBeNull();
  });

  it('reissues recovery after a newer mutation starts and fails while a resync is in flight', async () => {
    const repo = makeRepo({ id: 'repo-a', projectId: 'project-a' });
    const projectA = makeProject({ id: 'project-a', name: 'alpha', repos: [repo] });
    const projectB = makeProject({ id: 'project-b', name: 'beta' });
    const candidate = makeInfo();
    const linkPending = deferred<ProjectRepoGithubMatchesView>();
    const firstResyncProject = deferred<Project>();
    const firstResyncMatches = deferred<ProjectRepoGithubMatch[]>();
    const failingCorrection = deferred<Project>();
    const finalRepo = {
      ...repo,
      provider: 'github',
      externalRepoId: '42',
      updatedAt: T0 + 8_000,
    };
    const finalProjectA: Project = {
      ...projectA,
      updatedAt: T0 + 8_000,
      repos: [finalRepo],
    };
    const finalMatches = [confirmedMatch(repo.id, candidate, [candidate])];
    const listProjectRepoGithubMatches = vi
      .fn()
      .mockResolvedValueOnce([candidatesMatch(repo.id, [candidate])])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([candidatesMatch(repo.id, [candidate])])
      .mockReturnValueOnce(firstResyncMatches.promise)
      .mockResolvedValueOnce(finalMatches);
    const getProject = vi
      .fn()
      .mockReturnValueOnce(firstResyncProject.promise)
      .mockResolvedValueOnce(finalProjectA);
    const linkProjectRepoGithubRepo = vi.fn().mockReturnValue(linkPending.promise);
    const updateProjectRepo = vi.fn().mockReturnValue(failingCorrection.promise);
    const api = makeApi({
      listProjectRepoGithubMatches,
      linkProjectRepoGithubRepo,
      getProject,
      updateProjectRepo,
    });
    const { onProjectUpdated, setProject } = renderControlledSection(projectA, api);

    expect(await screen.findByText('GitHub 候选待确认')).toBeTruthy();
    fireEvent.click(
      within(matchBlock(repo.repoUrl)).getByRole('button', {
        name: '确认匹配 GitHubRepo acme/alpha（ID 42）',
      }),
    );
    setProject(projectB);
    setProject(projectA);
    await waitFor(() => expect(listProjectRepoGithubMatches).toHaveBeenCalledTimes(3));
    expect(await screen.findByText('GitHub 候选待确认')).toBeTruthy();

    await act(async () => {
      linkPending.resolve({
        project: projectA,
        matches: [confirmedMatch(repo.id, candidate, [candidate])],
      });
    });
    await waitFor(() => expect(getProject).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(listProjectRepoGithubMatches).toHaveBeenCalledTimes(4));
    expect(screen.getByText('正在读取 GitHubRepo 匹配…')).toBeTruthy();
    expect(onProjectUpdated).not.toHaveBeenCalled();

    // A newer 0005 mutation starts while the recovery read is in flight, then fails.
    fireEvent.click(
      within(sectionRegion()).getByRole('button', {
        name: `修正 ProjectRepo 关联：网络地址 ${repo.repoUrl}`,
      }),
    );
    const dialog = screen.getByRole('dialog', { name: '修正 ProjectRepo 关联' });
    fireEvent.change(within(dialog).getByLabelText('ProjectRepo 当前显示地址'), {
      target: { value: 'https://github.com/acme/never.git' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '保存修正' }));
    expect(updateProjectRepo).toHaveBeenCalledOnce();

    await act(async () => {
      firstResyncProject.resolve({ ...projectA, updatedAt: T0 + 1_000 });
      firstResyncMatches.resolve([candidatesMatch(repo.id, [candidate])]);
    });
    expect(getProject).toHaveBeenCalledTimes(1);
    expect(listProjectRepoGithubMatches).toHaveBeenCalledTimes(4);
    expect(screen.getByText('正在读取 GitHubRepo 匹配…')).toBeTruthy();
    expect(onProjectUpdated).not.toHaveBeenCalled();

    await act(async () => {
      failingCorrection.reject({
        code: 'database-error',
        message: '本地 Project 数据读取或保存失败，请重试。',
      });
    });
    const alert = await within(
      screen.getByRole('dialog', { name: '修正 ProjectRepo 关联' }),
    ).findByRole('alert');
    expect(alert.textContent).toBe('本地 Project 数据读取或保存失败，请重试。');
    await waitFor(() => expect(getProject).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(listProjectRepoGithubMatches).toHaveBeenCalledTimes(5));
    await waitFor(() => expect(onProjectUpdated).toHaveBeenCalledWith(finalProjectA));
    await waitFor(() =>
      expect(within(sectionRegion()).getByText('已匹配 GitHubRepo')).toBeTruthy(),
    );
    await waitFor(() =>
      expect(screen.queryByText('正在读取 GitHubRepo 匹配…')).toBeNull(),
    );
    expect(onProjectUpdated).toHaveBeenCalledOnce();
    expect(updateProjectRepo).toHaveBeenCalledOnce();
    expect(updateProjectRepo).toHaveBeenCalledWith(
      'project-a',
      'repo-a',
      'https://github.com/acme/never.git',
    );
    fireEvent.click(
      within(screen.getByRole('dialog', { name: '修正 ProjectRepo 关联' })).getByRole('button', {
        name: '取消',
      }),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(matchBlock(repo.repoUrl).getAttribute('data-match-state')).toBe('CONFIRMED');
    expect(within(sectionRegion()).queryByRole('status')).toBeNull();
  });

  it('retries both Project and matches after a resync failure', async () => {
    const repo = makeRepo({ id: 'repo-a', projectId: 'project-a' });
    const projectA = makeProject({ id: 'project-a', name: 'alpha', repos: [repo] });
    const projectB = makeProject({ id: 'project-b', name: 'beta' });
    const candidate = makeInfo();
    const linkPending = deferred<ProjectRepoGithubMatchesView>();
    const freshRepo = {
      ...repo,
      repoUrl: 'https://github.com/acme/alpha-retried.git',
      normalizedRepoUrl: 'github.com/acme/alpha-retried',
      provider: 'github',
      externalRepoId: '42',
      updatedAt: T0 + 9_000,
    };
    const finalProjectA: Project = {
      ...projectA,
      updatedAt: T0 + 9_000,
      repos: [freshRepo],
    };
    const finalMatches = [confirmedMatch(repo.id, candidate, [candidate])];
    const listProjectRepoGithubMatches = vi
      .fn()
      .mockResolvedValueOnce([candidatesMatch(repo.id, [candidate])])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([candidatesMatch(repo.id, [candidate])])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(finalMatches);
    const getProject = vi
      .fn()
      .mockRejectedValueOnce({
        code: 'database-error',
        message: '无法刷新 Project 与 GitHub 匹配，请重试。',
      })
      .mockResolvedValueOnce(finalProjectA);
    const linkProjectRepoGithubRepo = vi.fn().mockReturnValue(linkPending.promise);
    const api = makeApi({
      listProjectRepoGithubMatches,
      linkProjectRepoGithubRepo,
      getProject,
    });
    const { onProjectUpdated, setProject } = renderControlledSection(projectA, api);

    expect(await screen.findByText('GitHub 候选待确认')).toBeTruthy();
    fireEvent.click(
      within(matchBlock(repo.repoUrl)).getByRole('button', {
        name: '确认匹配 GitHubRepo acme/alpha（ID 42）',
      }),
    );
    setProject(projectB);
    setProject(projectA);
    await waitFor(() => expect(listProjectRepoGithubMatches).toHaveBeenCalledTimes(3));
    expect(await screen.findByText('GitHub 候选待确认')).toBeTruthy();

    await act(async () => {
      linkPending.resolve({
        project: projectA,
        matches: [confirmedMatch(repo.id, candidate, [candidate])],
      });
    });
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe(
      '无法刷新 Project 与 GitHub 匹配，请重试。',
    );
    expect(getProject).toHaveBeenCalledTimes(1);
    expect(listProjectRepoGithubMatches).toHaveBeenCalledTimes(4);
    expect(onProjectUpdated).not.toHaveBeenCalled();
    expect(screen.queryByText('正在读取 GitHubRepo 匹配…')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '重试加载 GitHub 匹配' }));
    await waitFor(() => expect(getProject).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(listProjectRepoGithubMatches).toHaveBeenCalledTimes(5));
    await waitFor(() => expect(onProjectUpdated).toHaveBeenCalledWith(finalProjectA));
    await waitFor(() =>
      expect(within(sectionRegion()).getByText('已匹配 GitHubRepo')).toBeTruthy(),
    );
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(onProjectUpdated).toHaveBeenCalledOnce();
    expect(getProject).toHaveBeenNthCalledWith(1, 'project-a');
    expect(getProject).toHaveBeenNthCalledWith(2, 'project-a');
    expect(
      within(sectionRegion()).getByRole('listitem', {
        name: `已确认 ProjectRepo 关联 网络地址 ${freshRepo.repoUrl}`,
      }),
    ).toBeTruthy();
  });

  it('ignores a link response that resolves after the section is unmounted', async () => {
    const repo = makeRepo();
    const project = makeProject({ repos: [repo] });
    const candidate = makeInfo();
    const linkPending = deferred<ProjectRepoGithubMatchesView>();
    const listProjectRepoGithubMatches = vi
      .fn()
      .mockResolvedValue([candidatesMatch(repo.id, [candidate])]);
    const linkProjectRepoGithubRepo = vi.fn().mockReturnValue(linkPending.promise);
    const getProject = vi.fn();
    const api = makeApi({
      listProjectRepoGithubMatches,
      linkProjectRepoGithubRepo,
      getProject,
    });
    const onProjectUpdated = vi.fn();
    const { unmount } = render(
      <MemoryRouter>
        <ProjectRepoAssociations
          project={project}
          api={api}
          onProjectUpdated={onProjectUpdated}
        />
      </MemoryRouter>,
    );
    expect(await screen.findByText('GitHub 候选待确认')).toBeTruthy();
    fireEvent.click(
      within(matchBlock(repo.repoUrl)).getByRole('button', {
        name: '确认匹配 GitHubRepo acme/alpha（ID 42）',
      }),
    );
    expect(linkProjectRepoGithubRepo).toHaveBeenCalledOnce();
    unmount();

    await act(async () => {
      linkPending.resolve({
        project: {
          ...project,
          updatedAt: T0 + 9_000,
          repos: [{ ...repo, provider: 'github', externalRepoId: '42', updatedAt: T0 + 9_000 }],
        },
        matches: [confirmedMatch(repo.id, candidate, [candidate])],
      });
    });
    expect(onProjectUpdated).not.toHaveBeenCalled();
    expect(getProject).not.toHaveBeenCalled();
    expect(listProjectRepoGithubMatches).toHaveBeenCalledOnce();
  });
});

describe('ProjectRepo ↔ GitHubRepo matching IPC contract', () => {
  it('uses the exact Tauri command names and camelCase arguments', async () => {
    const invokeMock = vi.mocked(invoke);
    invokeMock.mockClear();

    await tauriApi.listProjectRepoGithubMatches('project-demo');
    expect(invokeMock).toHaveBeenNthCalledWith(1, 'list_project_repo_github_matches', {
      projectId: 'project-demo',
    });

    await tauriApi.linkProjectRepoGithubRepo('project-demo', 'repo-a', '42');
    expect(invokeMock).toHaveBeenNthCalledWith(2, 'link_project_repo_github_repo', {
      projectId: 'project-demo',
      repoId: 'repo-a',
      githubRepositoryId: '42',
    });

    await tauriApi.unlinkProjectRepoGithubRepo('project-demo', 'repo-a');
    expect(invokeMock).toHaveBeenNthCalledWith(3, 'unlink_project_repo_github_repo', {
      projectId: 'project-demo',
      repoId: 'repo-a',
    });
    expect(invokeMock).toHaveBeenCalledTimes(3);
  });
});
