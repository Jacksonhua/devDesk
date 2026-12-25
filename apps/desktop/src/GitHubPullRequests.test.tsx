import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { MemoryRouter, RouterProvider, createMemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import { ApplicationRoutes } from './App';
import type {
  DesktopApi,
  GitHubPullRequest,
  GitHubPullRequestSyncOutcome,
  GitHubPullRequestsView,
  GitHubRepo,
  Source,
  SourceCoverage,
  SourceSyncRecord,
} from './api';
import GitHubPullRequestDetailPage from './pages/GitHubPullRequestDetailPage';
import { isoDateTime, localTimestamp } from './pages/projectFormat';
import { useGithubPullRequests } from './pages/useGithubPullRequests';

const T0 = 1_797_610_000_000;
const GAP_MESSAGE = 'GitHub 服务器请求失败，请稍后重试。';
const SYNC_ERROR = {
  code: 'github-authorization-revoked',
  message: 'GitHub 授权已失效或已被撤销，请重新连接 GitHub 后再同步。',
};

function makeCoverage(overrides: Partial<SourceCoverage> = {}): SourceCoverage {
  return {
    scopeKey: 'github_prs:42:page:1',
    scopeLabel: 'GitHub PR · acme/alpha · 第 1 页',
    refreshed: true,
    confirmedAt: T0,
    reason: null,
    ...overrides,
  };
}

function makePrSyncRecord(overrides: Partial<SourceSyncRecord> = {}): SourceSyncRecord {
  return {
    id: 'github-pr-sync-1',
    sourceId: 'github',
    startedAt: T0,
    finishedAt: T0 + 20,
    result: 'SUCCEEDED',
    error: null,
    coverage: [
      makeCoverage(),
      makeCoverage({
        scopeKey: 'github_prs:42:page:2',
        scopeLabel: 'GitHub PR · acme/alpha · 第 2 页',
      }),
    ],
    ...overrides,
  };
}

function makeSource(overrides: Partial<Source> = {}): Source {
  return {
    id: 'github',
    sourceType: 'GITHUB',
    providerKey: null,
    displayName: 'GitHub',
    enabled: true,
    health: { status: 'AVAILABLE', reason: null, checkedAt: T0 },
    refreshIntervalMs: 900_000,
    ttlMs: 1_800_000,
    freshness: 'FRESH',
    lastSuccessAt: T0,
    latestSync: null,
    history: [],
    scopes: [],
    ...overrides,
  };
}

function makePr(overrides: Partial<GitHubPullRequest> = {}): GitHubPullRequest {
  return {
    repositoryId: '42',
    repositoryFullName: 'acme/alpha',
    pullRequestId: '9001',
    number: 7,
    title: 'Add read-only PR view',
    state: 'OPEN',
    htmlUrl: 'https://github.com/acme/alpha/pull/7',
    authorLogin: 'octocat',
    draft: false,
    sourceCreatedAt: T0 - 80_000,
    sourceUpdatedAt: T0 - 70_000,
    mergedAt: null,
    closedAt: null,
    body: 'PR body from GitHub',
    sourceBranch: 'feature/pr-view',
    targetBranch: 'main',
    mergeable: true,
    commentsCount: 2,
    detailsSyncedAt: T0 - 20_000,
    reviews: null,
    reviewComments: null,
    comments: null,
    commits: null,
    files: null,
    checks: null,
    reviewSummary: null,
    ciSummary: null,
    detailStatuses: [],
    firstSeenAt: T0 - 100_000,
    lastSyncedAt: T0 - 20_000,
    lastConfirmedAt: T0 - 20_000,
    missingAt: null,
    freshness: 'FRESH',
    refreshedInLatest: true,
    ...overrides,
  };
}

function makeRepo(overrides: Partial<GitHubRepo> = {}): GitHubRepo {
  return {
    repositoryId: '42',
    installationId: '9001',
    ownerLogin: 'acme',
    name: 'alpha',
    fullName: 'acme/alpha',
    htmlUrl: 'https://github.com/acme/alpha',
    description: 'Alpha repo description',
    private: false,
    fork: false,
    archived: false,
    visibility: 'public',
    defaultBranch: 'main',
    sourceCreatedAt: T0 - 70_000,
    sourceUpdatedAt: T0 - 60_000,
    sourcePushedAt: T0 - 50_000,
    firstSeenAt: T0 - 100_000,
    lastSyncedAt: T0 - 10_000,
    lastConfirmedAt: T0 - 10_000,
    freshness: 'FRESH',
    lastSyncResult: 'SUCCEEDED',
    lastSyncError: null,
    openPullRequestCount: 2,
    openIssueCount: 1,
    lastActivityAt: T0 - 30_000,
    ...overrides,
  };
}

function makeIssueForRoutes() {
  return {
    repositoryId: '42',
    repositoryFullName: 'acme/alpha',
    issueId: '7001',
    number: 1,
    title: 'Issue route still works',
    state: 'OPEN',
    htmlUrl: 'https://github.com/acme/alpha/issues/1',
    authorLogin: 'octocat',
    sourceCreatedAt: T0,
    sourceUpdatedAt: T0,
    closedAt: null,
    labels: null,
    assignees: null,
    milestoneTitle: null,
    commentsCount: null,
    body: null,
    detailsSyncedAt: null,
    firstSeenAt: T0,
    lastSyncedAt: T0,
    lastConfirmedAt: T0,
    missingAt: null,
    freshness: 'FRESH',
    refreshedInLatest: true,
  };
}

function makeView(overrides: Partial<GitHubPullRequestsView> = {}): GitHubPullRequestsView {
  return { pullRequests: [], latestSync: null, ...overrides };
}

function makeApi(overrides: Partial<DesktopApi> = {}): DesktopApi {
  return {
    listGithubPullRequests: vi.fn().mockResolvedValue(makeView()),
    getGithubPullRequest: vi.fn(),
    syncGithubPullRequests: vi.fn(),
    listGithubIssues: vi.fn().mockResolvedValue({ issues: [], latestSync: null }),
    getGithubIssue: vi.fn(),
    syncGithubIssues: vi.fn(),
    listSources: vi.fn().mockResolvedValue([]),
    getGitHubConnection: vi.fn().mockResolvedValue({
      state: 'CONNECTED',
      connectedAt: T0,
      accessExpiresAt: null,
      refreshExpiresAt: null,
      lastRefreshedAt: null,
      lastError: null,
      needsRefresh: false,
    }),
    listGithubSyncRepositories: vi.fn().mockResolvedValue([]),
    ...overrides,
  } as unknown as DesktopApi;
}

function renderAt(path: string, api: DesktopApi) {
  const rendered = render(
    <MemoryRouter initialEntries={[path]}>
      <ApplicationRoutes api={api} />
    </MemoryRouter>,
  );
  return { api, unmount: rendered.unmount };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function prCard(repositoryId: string, pullRequestId: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(
    `[data-pr-key="${repositoryId}:${pullRequestId}"]`,
  );
  if (!element) throw new Error(`PR row ${repositoryId}:${pullRequestId} is not rendered`);
  return element;
}

function detailField(name: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(`[data-field="${name}"]`);
  if (!element) throw new Error(`detail field ${name} is not rendered`);
  return element;
}

function diagnostics(): HTMLElement {
  fireEvent.click(screen.getByRole('button', { name: '同步记录与诊断' }));
  const dialog = screen.getByRole('dialog', { name: 'Pull Request 同步记录与诊断' });
  const panel = within(dialog).getByRole('region', { name: 'Pull Request 同步诊断' });
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  return panel;
}

function forbiddenMutationControl(): void {
  for (const forbidden of [/评论/, /合并/, /评审/, /review/i, /修改/, /编辑/, /创建/]) {
    expect(screen.queryByRole('button', { name: forbidden })).toBeNull();
    expect(screen.queryByRole('link', { name: forbidden })).toBeNull();
  }
}

describe('GitHub Pull Request list', () => {
  it('shows compact PR rows with branches, author and honest Review/CI/Mergeable states', async () => {
    const pending = deferred<GitHubPullRequestsView>();
    const listGithubPullRequests = vi.fn(() => pending.promise);
    const listSources = vi.fn().mockResolvedValue([makeSource()]);
    const api = makeApi({ listGithubPullRequests, listSources });
    renderAt('/github/pull-requests', api);

    expect(screen.getByText('正在读取 Pull Request…')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'Pull Requests' })).toBeTruthy();
    expect(screen.getByRole('link', { name: '← 返回 GitHub 仓库列表' }).getAttribute('href')).toBe('/github');
    expect((screen.getByRole('button', { name: '同步 Pull Requests' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('button', { name: '同步记录与诊断' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Pull Request 同步诊断' })).toBeNull();

    const open = makePr();
    const merged = makePr({
      repositoryId: '43',
      repositoryFullName: 'acme/beta',
      pullRequestId: '9002',
      number: 8,
      title: 'Merged PR in another repository',
      state: 'MERGED',
      sourceUpdatedAt: null,
      mergedAt: T0 - 1_000_000,
      closedAt: T0 - 1_000_000,
      draft: true,
      mergeable: null,
      sourceBranch: null,
      targetBranch: null,
    });
    const missing = makePr({
      pullRequestId: '9003',
      number: 9,
      title: 'PR missing from latest enumeration',
      sourceUpdatedAt: T0 - 65_000,
      refreshedInLatest: false,
      missingAt: T0 + 100,
    });
    pending.resolve(makeView({ pullRequests: [open, merged, missing], latestSync: makePrSyncRecord() }));

    expect(await screen.findByRole('heading', { level: 3, name: open.title })).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('正在读取 Pull Request…')).toBeNull());

    const openRow = prCard('42', '9001');
    expect(openRow.getAttribute('data-state')).toBe('OPEN');
    expect(within(openRow).getByText('Open')).toBeTruthy();
    expect(within(openRow).getByText('feature/pr-view')).toBeTruthy();
    expect(within(openRow).getByText('main')).toBeTruthy();
    expect(within(openRow).getByText('@octocat')).toBeTruthy();
    expect(within(openRow).getByText('Review 未获取')).toBeTruthy();
    expect(within(openRow).getByText('CI 未获取')).toBeTruthy();
    expect(within(openRow).getByText('可合并')).toBeTruthy();
    expect(within(openRow).getByText('acme/alpha')).toBeTruthy();
    expect(within(openRow).getByRole('link', { name: 'Pull Request #7' }).getAttribute('href')).toBe(
      '/github/pull-requests/42/9001',
    );
    expect(within(openRow).getByRole('link', { name: open.title }).getAttribute('href')).toBe(
      '/github/pull-requests/42/9001',
    );
    expect(openRow.querySelector('time')?.getAttribute('dateTime')).toBe(isoDateTime(open.sourceUpdatedAt as number));

    const mergedRow = prCard('43', '9002');
    expect(mergedRow.getAttribute('data-state')).toBe('MERGED');
    expect(within(mergedRow).getByText('Merged')).toBeTruthy();
    expect(within(mergedRow).getByText('草稿')).toBeTruthy();
    expect(within(mergedRow).getByText('分支未获取')).toBeTruthy();
    expect(within(mergedRow).getByText('Mergeable 未获取')).toBeTruthy();
    expect(within(mergedRow).getByText('更新时间未提供')).toBeTruthy();
    expect(within(mergedRow).getByText('acme/beta')).toBeTruthy();

    const missingRow = prCard('42', '9003');
    expect(within(missingRow).getByText('最近一次同步未覆盖')).toBeTruthy();
    expect(within(missingRow).getByText('当前 GitHub 列表未返回 · 历史保留')).toBeTruthy();

    expect(screen.getByText('已同步的 Pull Request')).toBeTruthy();
    expect(screen.getByText('3 个（本地快照）')).toBeTruthy();
    const stats = document.querySelector<HTMLElement>('[aria-label="Pull Request 状态统计"]');
    expect(within(stats as HTMLElement).getByText('Open')).toBeTruthy();
    expect(within(stats as HTMLElement).getByText('Merged')).toBeTruthy();
    expect(within(stats as HTMLElement).getByText('Closed')).toBeTruthy();

    const strip = document.querySelector<HTMLElement>('.github-sync-strip');
    expect(strip?.getAttribute('data-result')).toBe('SUCCEEDED');
    expect(strip?.textContent).toContain('完整成功');
    expect(strip?.textContent).toContain('本次覆盖 2 条');
    forbiddenMutationControl();
    expect(
      screen
        .getAllByRole('button')
        .filter((button) => !button.classList.contains('theme-toggle'))
        .map((button) => button.textContent),
    ).toEqual(['同步 Pull Requests', '同步记录与诊断']);
  });

  it('reports an empty list honestly and keeps network-free diagnostics in the drawer', async () => {
    const repoRecord = makePrSyncRecord({
      id: 'repo-only-sync',
      coverage: [makeCoverage({ scopeKey: 'github_repo:42', scopeLabel: 'GitHub 仓库 · acme/alpha' })],
    });
    const source = makeSource({ latestSync: repoRecord, history: [repoRecord] });
    const api = makeApi({
      listGithubPullRequests: vi.fn().mockResolvedValue(makeView()),
      listSources: vi.fn().mockResolvedValue([source]),
    });
    renderAt('/github/pull-requests', api);
    const emptyTitle = await screen.findByText('还没有同步的 Pull Request');
    const empty = within(emptyTitle.closest('section') as HTMLElement);
    expect(empty.getByText(/Settings → “GitHub 连接 \/ 同步仓库范围”/)).toBeTruthy();
    expect(empty.getByText(/点击“同步 Pull Requests”/)).toBeTruthy();
    expect(empty.getByRole('link', { name: '前往 Settings 选择同步仓库范围' }).getAttribute('href')).toBe('/settings');
    expect(screen.queryByText(/个（本地快照）/)).toBeNull();

    const panel = diagnostics();
    expect(within(panel).getByText('尚无 Pull Request 同步记录。')).toBeTruthy();
    expect(within(panel).queryByText('GitHub 仓库 · acme/alpha')).toBeNull();
    expect(within(panel).getByText('AVAILABLE')).toBeTruthy();
  });

  it('shows PARTIAL PR gaps and source health/freshness in the drawer with scoped history only', async () => {
    const gapReason = { code: 'github-server-error', message: GAP_MESSAGE };
    const latestSync = makePrSyncRecord({
      result: 'PARTIAL',
      coverage: [
        makeCoverage(),
        makeCoverage({
          scopeKey: 'github_prs:43:page:1',
          scopeLabel: 'GitHub PR · acme/beta · 第 1 页',
          refreshed: false,
          confirmedAt: null,
          reason: gapReason,
        }),
      ],
    });
    const source = makeSource({
      health: {
        status: 'PERMISSION_DENIED',
        reason: { code: 'github-authorization-revoked', message: 'GitHub 健康检查确认授权不可用。' },
        checkedAt: T0 + 5_000,
      },
      freshness: 'STALE',
      lastSuccessAt: T0 - 30_000,
      history: [latestSync, makePrSyncRecord({ id: 'repo-only', coverage: [] })],
    });
    const visible = makePr({ title: 'Still in latest' });
    const gapPr = makePr({
      repositoryId: '43',
      repositoryFullName: 'acme/beta',
      pullRequestId: '9100',
      number: 12,
      title: 'Uncovered PR keeps old confirmation',
      freshness: 'STALE',
      lastConfirmedAt: T0 - 1_900_000,
      lastSyncedAt: T0 - 1_900_000,
      refreshedInLatest: false,
      missingAt: T0 + 100,
    });
    const api = makeApi({
      listGithubPullRequests: vi.fn().mockResolvedValue(makeView({ pullRequests: [visible, gapPr], latestSync })),
      listSources: vi.fn().mockResolvedValue([source]),
    });
    renderAt('/github/pull-requests', api);

    await screen.findByRole('heading', { level: 3, name: visible.title });
    const strip = document.querySelector<HTMLElement>('.github-sync-strip');
    expect(strip?.getAttribute('data-result')).toBe('PARTIAL');
    expect(strip?.textContent).toContain('部分完成');
    const panel = diagnostics();
    expect(within(panel).getByText('PARTIAL')).toBeTruthy();
    expect(within(panel).getByText('部分完成')).toBeTruthy();
    expect(within(panel).getByText('共 2 页，已覆盖 1 页，未覆盖 1 页。')).toBeTruthy();
    expect(within(panel).getByText('PERMISSION_DENIED')).toBeTruthy();
    expect(within(panel).getByText('权限被拒绝')).toBeTruthy();
    expect(within(panel).getByText('STALE')).toBeTruthy();
    expect(within(panel).getByText(/内部 TTL：30 分钟/)).toBeTruthy();
    expect(panel.querySelectorAll('.source-history-list li')).toHaveLength(1);

    const gaps = within(panel).getByRole('region', { name: '最近一次 Pull Request 同步未覆盖的分页' });
    expect(within(gaps).getByText('GitHub PR · acme/beta · 第 1 页')).toBeTruthy();
    expect(within(gaps).getByText(GAP_MESSAGE)).toBeTruthy();
    expect(within(gaps).getByText('github-server-error')).toBeTruthy();

    const gapRow = prCard('43', '9100');
    expect(within(gapRow).getByText('最近一次同步未覆盖')).toBeTruthy();
    expect(within(gapRow).getByText('当前 GitHub 列表未返回 · 历史保留')).toBeTruthy();
  });

  it('keeps full diagnostics behind an accessible drawer and restores focus on close', async () => {
    const api = makeApi({
      listGithubPullRequests: vi.fn().mockResolvedValue(
        makeView({ pullRequests: [makePr()], latestSync: makePrSyncRecord() }),
      ),
      listSources: vi.fn().mockResolvedValue([makeSource()]),
    });
    renderAt('/github/pull-requests', api);
    await screen.findByRole('heading', { level: 3, name: 'Add read-only PR view' });
    const trigger = screen.getByRole('button', { name: '同步记录与诊断' });
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Pull Request 同步记录与诊断' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(within(dialog).getByRole('region', { name: 'Pull Request 同步诊断' })).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('filters by search, status, draft and sort, plus explicit 加载更多 pagination', async () => {
    const prs = [
      makePr({ title: 'Alpha open ready', pullRequestId: '1', number: 1, sourceUpdatedAt: T0 - 1000 }),
      makePr({ title: 'Beta closed draft', pullRequestId: '2', number: 2, state: 'CLOSED', draft: true, sourceUpdatedAt: T0 - 2000 }),
      makePr({ title: 'Gamma merged unknown draft', pullRequestId: '3', number: 3, state: 'MERGED', draft: null, sourceUpdatedAt: T0 - 3000 }),
      ...Array.from({ length: 22 }, (_, index) => {
        const n = index + 4;
        return makePr({
          title: `Extra PR ${n}`,
          pullRequestId: String(1000 + n),
          number: n,
          sourceUpdatedAt: T0 - 5000 - n,
        });
      }),
    ];
    const api = makeApi({
      listGithubPullRequests: vi.fn().mockResolvedValue(makeView({ pullRequests: prs, latestSync: makePrSyncRecord() })),
      listSources: vi.fn().mockResolvedValue([makeSource()]),
    });
    renderAt('/github/pull-requests', api);
    await screen.findByRole('heading', { level: 3, name: 'Alpha open ready' });
    expect(screen.getByText('显示 20 / 25')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '加载更多' }));
    expect(screen.getByText('显示 25 / 25')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '加载更多' })).toBeNull();

    fireEvent.change(screen.getByLabelText('搜索 Pull Requests'), { target: { value: 'Beta closed' } });
    expect(screen.getByRole('heading', { level: 3, name: 'Beta closed draft' })).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 3, name: 'Alpha open ready' })).toBeNull();
    expect(screen.getByText('显示 1 / 1')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('搜索 Pull Requests'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('状态筛选'), { target: { value: 'MERGED' } });
    expect(screen.getByRole('heading', { level: 3, name: 'Gamma merged unknown draft' })).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 3, name: 'Alpha open ready' })).toBeNull();
    fireEvent.change(screen.getByLabelText('状态筛选'), { target: { value: 'all' } });

    fireEvent.change(screen.getByLabelText('草稿筛选'), { target: { value: 'draft' } });
    expect(screen.getByRole('heading', { level: 3, name: 'Beta closed draft' })).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 3, name: 'Alpha open ready' })).toBeNull();
    fireEvent.change(screen.getByLabelText('草稿筛选'), { target: { value: 'unknown' } });
    expect(screen.getByRole('heading', { level: 3, name: 'Gamma merged unknown draft' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('草稿筛选'), { target: { value: 'all' } });

    fireEvent.change(screen.getByLabelText('排序方式'), { target: { value: 'number' } });
    expect(screen.getAllByRole('heading', { level: 3 })[0].textContent).toBe('Extra PR 25');

    fireEvent.change(screen.getByLabelText('搜索 Pull Requests'), { target: { value: 'no such PR' } });
    expect(await screen.findByText('没有匹配的 Pull Request')).toBeTruthy();
  });

  it('never renders unknown Mergeable as failure and keeps the list visible when source diagnostics fail', async () => {
    const mergeableUnknown = makePr({ mergeable: null });
    const message = '来源状态暂时不可用。';
    const api = makeApi({
      listGithubPullRequests: vi.fn().mockResolvedValue(
        makeView({ pullRequests: [mergeableUnknown], latestSync: makePrSyncRecord() }),
      ),
      listSources: vi.fn().mockRejectedValue(new Error(message)),
    });
    renderAt('/github/pull-requests', api);
    await screen.findByRole('heading', { level: 3, name: mergeableUnknown.title });
    const row = prCard('42', '9001');
    expect(within(row).getByText('Mergeable 未获取')).toBeTruthy();
    expect(within(row).queryByText('不可自动合并')).toBeNull();
    expect(within(row).queryByText(/失败/)).toBeNull();
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('无法读取 GitHub 来源状态：');
    expect(alert.textContent).toContain(message);
    const panel = diagnostics();
    expect(within(panel).getByRole('button', { name: '重试读取来源' })).toBeTruthy();
  });
});

describe('GitHub Pull Request list errors', () => {
  it('shows the real list load error and recovers on explicit retry', async () => {
    const message = '本地数据库暂时不可用。';
    const listGithubPullRequests = vi
      .fn()
      .mockRejectedValueOnce(new Error(message))
      .mockResolvedValueOnce(makeView({ pullRequests: [makePr()], latestSync: makePrSyncRecord() }));
    const api = makeApi({ listGithubPullRequests, listSources: vi.fn().mockResolvedValue([makeSource()]) });
    renderAt('/github/pull-requests', api);
    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.getByText('无法读取 Pull Request')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByRole('heading', { level: 3, name: 'Add read-only PR view' })).toBeTruthy();
    expect(screen.queryByText('无法读取 Pull Request')).toBeNull();
  });

  it('shows an honest missing-source notice in diagnostics without inventing health or freshness', async () => {
    const api = makeApi({
      listGithubPullRequests: vi.fn().mockResolvedValue(
        makeView({ pullRequests: [makePr()], latestSync: makePrSyncRecord() }),
      ),
      listSources: vi.fn().mockResolvedValue([]),
    });
    renderAt('/github/pull-requests', api);
    await screen.findByRole('heading', { level: 3, name: 'Add read-only PR view' });
    const panel = diagnostics();
    expect(within(panel).getByText(/GitHub 来源尚未初始化或尚未连接/)).toBeTruthy();
    expect(document.querySelector('[data-health]')).toBeNull();
    expect(document.querySelector('.github-sync-strip')?.getAttribute('data-freshness')).toBeNull();
  });
});

describe('GitHub Pull Request sync', () => {
  it('disables sync while busy, applies the returned view/source and reports zero failures', async () => {
    const pending = deferred<GitHubPullRequestSyncOutcome>();
    const syncGithubPullRequests = vi.fn(() => pending.promise);
    const api = makeApi({
      listGithubPullRequests: vi.fn().mockResolvedValue(
        makeView({ pullRequests: [makePr()], latestSync: makePrSyncRecord() }),
      ),
      listSources: vi.fn().mockResolvedValue([makeSource()]),
      syncGithubPullRequests,
    });
    renderAt('/github/pull-requests', api);
    await screen.findByRole('heading', { level: 3, name: 'Add read-only PR view' });
    fireEvent.click(screen.getByRole('button', { name: '同步 Pull Requests' }));
    await waitFor(() => expect(syncGithubPullRequests).toHaveBeenCalledOnce());
    expect((screen.getByRole('button', { name: '正在同步…' }) as HTMLButtonElement).disabled).toBe(true);
    pending.resolve({
      source: makeSource(),
      view: makeView({
        pullRequests: [makePr({ title: 'Updated PR' })],
        latestSync: makePrSyncRecord({ id: 'sync-2' }),
      }),
      refreshedPages: 1,
      failedPages: 0,
    });
    expect(await screen.findByText('已刷新 1 页 Pull Requests。')).toBeTruthy();
    expect(await screen.findByRole('heading', { level: 3, name: 'Updated PR' })).toBeTruthy();
  });

  it('shows a sync error while preserving data and performs exactly one bounded reload', async () => {
    const syncGithubPullRequests = vi.fn().mockRejectedValue(SYNC_ERROR);
    const listGithubPullRequests = vi.fn().mockResolvedValue(
      makeView({ pullRequests: [makePr()], latestSync: makePrSyncRecord() }),
    );
    const listSources = vi.fn().mockResolvedValue([makeSource()]);
    const api = makeApi({ listGithubPullRequests, listSources, syncGithubPullRequests });
    renderAt('/github/pull-requests', api);
    await screen.findByRole('heading', { level: 3, name: 'Add read-only PR view' });
    fireEvent.click(screen.getByRole('button', { name: '同步 Pull Requests' }));
    expect(await screen.findByText(SYNC_ERROR.message)).toBeTruthy();
    await waitFor(() => expect(listGithubPullRequests).toHaveBeenCalledTimes(2));
    expect(listSources).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('heading', { level: 3, name: 'Add read-only PR view' })).toBeTruthy();
    expect(syncGithubPullRequests).toHaveBeenCalledOnce();
  });
});

describe('GitHub Pull Request state guards', () => {
  it('keeps a newer sync outcome when an older pending list request resolves last', async () => {
    const pendingList = deferred<GitHubPullRequestsView>();
    const pendingSync = deferred<GitHubPullRequestSyncOutcome>();
    const api = makeApi({
      listGithubPullRequests: vi.fn(() => pendingList.promise),
      listSources: vi.fn().mockResolvedValue([makeSource()]),
      syncGithubPullRequests: vi.fn(() => pendingSync.promise),
    });
    const { result } = renderHook(() => useGithubPullRequests(api));
    expect(result.current.loading).toBe(true);
    let syncing!: Promise<void>;
    act(() => { syncing = result.current.sync(); });
    const syncedView = makeView({ pullRequests: [makePr({ title: 'Synced winner' })], latestSync: makePrSyncRecord({ id: 'pr-2' }) });
    await act(async () => {
      pendingSync.resolve({ source: makeSource(), view: syncedView, refreshedPages: 1, failedPages: 0 });
      await syncing;
    });
    expect(result.current.view).toEqual(syncedView);
    expect(result.current.notice).toBe('已刷新 1 页 Pull Requests。');
    await act(async () => {
      pendingList.resolve(makeView({ pullRequests: [makePr({ title: 'Stale loser' })], latestSync: null }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(result.current.view).toEqual(syncedView);
  });

  it('ignores reloads while sync owns state and keeps the bounded error reload over a stale initial load', async () => {
    const pendingInitialList = deferred<GitHubPullRequestsView>();
    const reloadedView = makeView({
      pullRequests: [makePr({ title: 'Reloaded after error' })],
      latestSync: makePrSyncRecord({ id: 'pr-reload' }),
    });
    const listGithubPullRequests = vi
      .fn()
      .mockReturnValueOnce(pendingInitialList.promise)
      .mockResolvedValueOnce(reloadedView);
    const listSources = vi.fn().mockResolvedValue([makeSource()]);
    const pendingSync = deferred<GitHubPullRequestSyncOutcome>();
    const syncGithubPullRequests = vi.fn(() => pendingSync.promise);
    const api = makeApi({ listGithubPullRequests, listSources, syncGithubPullRequests });
    const { result } = renderHook(() => useGithubPullRequests(api));
    let syncing!: Promise<void>;
    act(() => { syncing = result.current.sync(); });
    await act(async () => { await result.current.reload(); });
    expect(listGithubPullRequests).toHaveBeenCalledOnce();
    await act(async () => {
      pendingSync.reject(SYNC_ERROR);
      await syncing;
    });
    expect(result.current.view).toEqual(reloadedView);
    expect(result.current.actionError).toBe(SYNC_ERROR.message);
    expect(listGithubPullRequests).toHaveBeenCalledTimes(2);
    await act(async () => {
      pendingInitialList.resolve(makeView({ pullRequests: [makePr({ title: 'Stale loser' })] }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(result.current.view).toEqual(reloadedView);
  });
});

describe('GitHub Pull Request detail', () => {
  it('shows branches, body, mergeable, snapshot source and read-only links in a main + aside layout', async () => {
    const pending = deferred<GitHubPullRequest>();
    const getGithubPullRequest = vi.fn(() => pending.promise);
    const api = makeApi({ getGithubPullRequest, listSources: vi.fn().mockResolvedValue([makeSource()]) });
    renderAt('/github/pull-requests/42/9001', api);
    expect(screen.getByText('正在读取 Pull Request 详情…')).toBeTruthy();
    expect(screen.getByRole('link', { name: '← 返回 Pull Request 列表' }).getAttribute('href')).toBe('/github/pull-requests');
    const pr = makePr({ state: 'OPEN' });
    pending.resolve(pr);

    expect(await screen.findByRole('heading', { level: 1, name: pr.title })).toBeTruthy();
    expect(getGithubPullRequest).toHaveBeenCalledWith('42', '9001');
    expect(detailField('title').textContent).toContain(pr.title);
    expect(within(detailField('repositoryFullName')).getByRole('link', { name: 'acme/alpha' }).getAttribute('href')).toBe('/github/42');
    expect(within(detailField('authorLogin')).getByText('@octocat')).toBeTruthy();
    expect(within(detailField('state')).getByText('开放')).toBeTruthy();
    expect(within(detailField('draft')).getByText('否')).toBeTruthy();
    expect(within(detailField('sourceBranch')).getByText('feature/pr-view')).toBeTruthy();
    expect(within(detailField('targetBranch')).getByText('main')).toBeTruthy();
    expect(detailField('body').textContent).toContain('PR body from GitHub');
    expect(within(detailField('mergeable')).getByText('可合并')).toBeTruthy();
    expect(screen.getByText('Review 状态')).toBeTruthy();
    expect(screen.getByText('Review 未获取')).toBeTruthy();
    expect(screen.getByText('CI 未获取')).toBeTruthy();
    expect(screen.getByText(/未获取状态不是失败，也不会显示为红叉/)).toBeTruthy();
    expect(screen.getByText('Commits 尚未同步。')).toBeTruthy();
    expect(screen.getByText('Files Changed 尚未同步。')).toBeTruthy();
    expect(screen.getByText('Review 尚未同步。')).toBeTruthy();
    expect(screen.getByText('Review 评论尚未同步。')).toBeTruthy();
    expect(screen.getByText('评论尚未同步。')).toBeTruthy();

    for (const [name, value] of [
      ['sourceCreatedAt', pr.sourceCreatedAt],
      ['sourceUpdatedAt', pr.sourceUpdatedAt],
      ['firstSeenAt', pr.firstSeenAt],
      ['lastSyncedAt', pr.lastSyncedAt],
      ['lastConfirmedAt', pr.lastConfirmedAt],
    ] as const) {
      expect(detailField(name).querySelector('time')?.getAttribute('dateTime')).toBe(isoDateTime(value as number));
    }
    expect(within(detailField('freshness')).getByText('新鲜')).toBeTruthy();
    expect(detailField('freshness').getAttribute('data-freshness')).toBe('FRESH');
    expect(detailField('refreshedInLatest').textContent).toContain('已确认');
    expect(detailField('missingAt').textContent).toContain('未标记缺失');
    expect(detailField('missingAt').textContent).toContain('只有完整成功枚举未返回它时才会标记');

    const htmlLink = document.querySelector<HTMLAnchorElement>('a[data-field="htmlUrl"]');
    expect(htmlLink?.getAttribute('href')).toBe(pr.htmlUrl);
    expect(htmlLink?.getAttribute('target')).toBe('_blank');
    expect(htmlLink?.getAttribute('rel')).toContain('noreferrer');
    expect(screen.getByText(/数据来源：本地只读快照/)).toBeTruthy();
    expect(detailField('repositoryId').textContent).toContain('42');
    expect(detailField('pullRequestId').textContent).toContain('9001');
    const detailPage = document.querySelector<HTMLElement>('.github-pr-detail-page');
    expect(detailPage).not.toBeNull();
    expect(
      within(detailPage as HTMLElement)
        .queryAllByRole('button')
        .filter((button) => !button.classList.contains('theme-toggle')),
    ).toHaveLength(0);
    forbiddenMutationControl();
  });

  it('keeps unknown optional fields honest and never renders missing mergeable/branches as failure', async () => {
    const pr = makePr({
      state: 'CLOSED',
      authorLogin: null,
      draft: null,
      sourceCreatedAt: null,
      sourceUpdatedAt: null,
      closedAt: null,
      body: null,
      detailsSyncedAt: null,
      sourceBranch: null,
      targetBranch: null,
      mergeable: null,
      commentsCount: null,
      freshness: 'UNVERIFIED',
      refreshedInLatest: false,
      missingAt: T0 + 100,
    });
    const api = makeApi({
      getGithubPullRequest: vi.fn().mockResolvedValue(pr),
      listSources: vi.fn().mockResolvedValue([]),
    });
    renderAt('/github/pull-requests/42/9001', api);
    expect(await screen.findByRole('heading', { level: 1, name: pr.title })).toBeTruthy();
    expect(within(detailField('state')).getByText('已关闭')).toBeTruthy();
    expect(within(detailField('authorLogin')).getByText('未提供')).toBeTruthy();
    expect(within(detailField('draft')).getByText('未提供')).toBeTruthy();
    expect(detailField('body').textContent).toContain('描述尚未同步');
    expect(detailField('sourceBranch').textContent).toContain('源分支未获取');
    expect(detailField('targetBranch').textContent).toContain('目标分支未获取');
    expect(within(detailField('mergeable')).getByText('未获取')).toBeTruthy();
    expect(within(detailField('mergeable')).queryByText(/不可自动合并/)).toBeNull();
    expect(screen.getByText('评论尚未同步。')).toBeTruthy();
    expect(within(detailField('freshness')).getByText('尚未确认')).toBeTruthy();
    expect(detailField('refreshedInLatest').textContent).toContain('未覆盖');
    expect(detailField('missingAt').textContent).toContain('当前 GitHub 列表未返回');
    expect(detailField('missingAt').querySelector('time')?.getAttribute('dateTime')).toBe(isoDateTime(T0 + 100));
  });

  it('renders real reviews, CI checks, discussion, commits and files without patch source', async () => {
    const pr = makePr({
      reviews: [{
        id: '5001',
        authorLogin: 'alice',
        state: 'APPROVED',
        body: 'Looks good',
        submittedAt: T0,
        commitId: 'abc1234',
        htmlUrl: 'https://github.com/acme/alpha/pull/7#pullrequestreview-5001',
      }],
      reviewComments: [{
        id: '7001',
        reviewId: '5001',
        inReplyToId: null,
        authorLogin: 'carol',
        body: 'Nit: rename this variable',
        path: 'src/lib.rs',
        line: 10,
        createdAt: T0,
        updatedAt: null,
        htmlUrl: null,
      }],
      comments: [{
        id: '6001',
        authorLogin: 'bob',
        body: 'Thanks for the fix',
        createdAt: T0,
        updatedAt: null,
        htmlUrl: null,
      }],
      commits: [{
        sha: 'abc1234def',
        message: 'Fix bug\n\nLonger body',
        authorLogin: 'alice',
        authorName: 'Alice',
        committedAt: T0,
        htmlUrl: null,
      }],
      files: [{
        filename: 'src/lib.rs',
        previousFilename: null,
        status: 'modified',
        additions: 3,
        deletions: 1,
        changes: 4,
      }],
      checks: [{
        id: 'check-run:1',
        kind: 'CHECK_RUN',
        name: 'build',
        status: 'completed',
        conclusion: 'success',
        detailsUrl: 'https://ci.example/1',
        appName: 'GitHub Actions',
        startedAt: T0,
        completedAt: T0,
      }],
      reviewSummary: { total: 1, approved: 1, changesRequested: 0, commented: 0, dismissed: 0, pending: 0 },
      ciSummary: { state: 'SUCCESS', total: 1, success: 1, failure: 0, pending: 0, neutral: 0, unknown: 0 },
      detailStatuses: ['REVIEWS', 'CHECKS', 'COMMENTS', 'REVIEW_COMMENTS', 'COMMITS', 'FILES', 'MERGEABLE'].map((area) => ({
        area, syncedAt: T0, result: 'SUCCEEDED' as const, error: null,
      })),
    });
    const api = makeApi({
      getGithubPullRequest: vi.fn().mockResolvedValue(pr),
      listSources: vi.fn().mockResolvedValue([]),
    });
    renderAt('/github/pull-requests/42/9001', api);

    expect(await screen.findByRole('heading', { level: 1, name: pr.title })).toBeTruthy();
    expect(screen.getByText('Review 1 批准')).toBeTruthy();
    expect(screen.getByText('CI 通过 1')).toBeTruthy();
    expect(screen.getByText('已批准')).toBeTruthy();
    expect(screen.getByText('Looks good')).toBeTruthy();
    expect(screen.getByText('Nit: rename this variable')).toBeTruthy();
    expect(screen.getByText('Thanks for the fix')).toBeTruthy();
    expect(screen.getByText('Fix bug')).toBeTruthy();
    expect(screen.getByText('src/lib.rs:10')).toBeTruthy();
    expect(screen.getByText('src/lib.rs')).toBeTruthy();
    expect(screen.getByText('+3')).toBeTruthy();
    expect(screen.getByText('−1')).toBeTruthy();
    expect(screen.getByText('build')).toBeTruthy();
    expect(screen.getByText('completed · success')).toBeTruthy();
    expect(screen.getByText(/仅展示文件名、状态与增删统计，不展示 patch 源码/)).toBeTruthy();
  });

  it('renders an actionable CI permission reason instead of silently showing unknown', async () => {
    const message = '读取 CI 状态需要 GitHub App 的 Checks: Read 与 Commit statuses: Read 只读权限；请让 GitHub App 所有者补充权限并重新批准后重试。';
    const pr = makePr({
      detailStatuses: [{
        area: 'CHECKS',
        syncedAt: T0,
        result: 'FAILED',
        error: { code: 'github-ci-permission-denied', message },
      }],
      ciSummary: null,
    });
    const api = makeApi({
      getGithubPullRequest: vi.fn().mockResolvedValue(pr),
      listSources: vi.fn().mockResolvedValue([]),
    });
    renderAt('/github/pull-requests/42/9001', api);
    expect(await screen.findByRole('heading', { level: 1, name: pr.title })).toBeTruthy();
    expect(screen.getByText(message)).toBeTruthy();
    expect(screen.getByText('CI 未获取')).toBeTruthy();
    expect(screen.queryByText(/CI 失败/)).toBeNull();
  });

  it('shows the not-found error, recovers on retry and never renders a stale route response', async () => {
    const notFound = { code: 'github-pull-request-not-found', message: '找不到这个已同步的 GitHub Pull Request。' };
    const getGithubPullRequest = vi
      .fn()
      .mockRejectedValueOnce(notFound)
      .mockResolvedValueOnce(makePr({ title: 'Found after retry', pullRequestId: '9999' }));
    const api = makeApi({ getGithubPullRequest, listSources: vi.fn().mockResolvedValue([makeSource()]) });
    renderAt('/github/pull-requests/42/9999', api);
    expect(await screen.findByText(notFound.message)).toBeTruthy();
    expect(screen.getByText('无法读取 Pull Request 详情')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Found after retry' })).toBeTruthy();
    expect(getGithubPullRequest).toHaveBeenCalledTimes(2);
  });

  it('never renders a stale PR when pullRequestId changes while the first request is pending', async () => {
    const first = deferred<GitHubPullRequest>();
    const second = deferred<GitHubPullRequest>();
    const getGithubPullRequest = vi.fn((repositoryId: string, pullRequestId: string) =>
      repositoryId === '42' && pullRequestId === '9001' ? first.promise : second.promise,
    );
    const api = makeApi({ getGithubPullRequest, listSources: vi.fn().mockResolvedValue([]) });
    const router = createMemoryRouter(
      [{ path: '/github/pull-requests/:repositoryId/:pullRequestId', element: <GitHubPullRequestDetailPage api={api} /> }],
      { initialEntries: ['/github/pull-requests/42/9001'] },
    );
    render(<RouterProvider router={router} />);
    await act(async () => { await router.navigate('/github/pull-requests/43/9002'); });
    const beta = makePr({
      repositoryId: '43',
      repositoryFullName: 'acme/beta',
      pullRequestId: '9002',
      number: 8,
      title: 'Second PR wins',
    });
    await act(async () => {
      second.resolve(beta);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(await screen.findByRole('heading', { level: 1, name: beta.title })).toBeTruthy();
    await act(async () => {
      first.resolve(makePr({ title: 'First PR loser' }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.getByRole('heading', { level: 1, name: beta.title })).toBeTruthy();
    expect(screen.queryByText('acme/alpha')).toBeNull();
  });

  it('keeps the detail visible with an inline alert when GitHub source diagnostics fail', async () => {
    const message = '来源状态暂时不可用。';
    const api = makeApi({
      getGithubPullRequest: vi.fn().mockResolvedValue(makePr()),
      listSources: vi.fn().mockRejectedValue(new Error(message)),
    });
    renderAt('/github/pull-requests/42/9001', api);
    expect(await screen.findByRole('heading', { level: 1, name: 'Add read-only PR view' })).toBeTruthy();
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('无法读取 GitHub 来源状态：');
    expect(alert.textContent).toContain(message);
    expect(detailField('title').textContent).toContain('Add read-only PR view');
  });
});

describe('GitHub Pull Request routes and navigation', () => {
  it('routes /github/pull-requests to the PR list (not repo detail), keeps /github/:repositoryId working', async () => {
    const getGithubRepo = vi.fn().mockResolvedValue(makeRepo());
    const api = makeApi({
      getGithubRepo,
      listGithubRepos: vi.fn().mockResolvedValue([]),
      listGithubPullRequests: vi.fn().mockResolvedValue(
        makeView({ pullRequests: [makePr()], latestSync: makePrSyncRecord() }),
      ),
      listSources: vi.fn().mockResolvedValue([makeSource()]),
    });
    const first = renderAt('/github/pull-requests', api);
    expect(await screen.findByRole('heading', { level: 1, name: 'Pull Requests' })).toBeTruthy();
    expect(await screen.findByRole('heading', { level: 3, name: 'Add read-only PR view' })).toBeTruthy();
    expect(getGithubRepo).not.toHaveBeenCalled();
    first.unmount();
    renderAt('/github/42', makeApi({ getGithubRepo, listSources: vi.fn().mockResolvedValue([makeSource()]) }));
    expect(await screen.findByRole('heading', { level: 1, name: 'acme/alpha' })).toBeTruthy();
    expect(getGithubRepo).toHaveBeenCalledWith('42');
  });

  it('routes the PR detail path with stable IDs and keeps the GitHub navigation item active', async () => {
    const getGithubPullRequest = vi.fn().mockResolvedValue(makePr());
    const api = makeApi({
      getGithubPullRequest,
      getGithubIssue: vi.fn(),
      listSources: vi.fn().mockResolvedValue([makeSource()]),
    });
    renderAt('/github/pull-requests/42/9001', api);
    expect(await screen.findByRole('heading', { level: 1, name: 'Add read-only PR view' })).toBeTruthy();
    expect(getGithubPullRequest).toHaveBeenCalledWith('42', '9001');
    const nav = screen.getByRole('navigation', { name: '主导航' });
    expect(within(nav).getByRole('link', { name: 'GitHub' }).getAttribute('aria-current')).toBe('page');
  });

  it('offers an accessible 全部 Pull Requests link on the GitHub page and navigates to the real list', async () => {
    const api = makeApi({
      listGithubRepos: vi.fn().mockResolvedValue([]),
      listGithubPullRequests: vi.fn().mockResolvedValue(
        makeView({ pullRequests: [makePr()], latestSync: makePrSyncRecord() }),
      ),
      listSources: vi.fn().mockResolvedValue([makeSource()]),
    });
    renderAt('/github', api);
    expect(await screen.findByRole('heading', { level: 1, name: 'GitHub' })).toBeTruthy();
    const link = await screen.findByRole('link', { name: '全部 Pull Requests' });
    expect(link.getAttribute('href')).toBe('/github/pull-requests');
    fireEvent.click(link);
    expect(await screen.findByRole('heading', { level: 1, name: 'Pull Requests' })).toBeTruthy();
    expect(await screen.findByRole('heading', { level: 3, name: 'Add read-only PR view' })).toBeTruthy();
  });

  it('keeps existing Issue routes working next to Pull Request routes', async () => {
    const api = makeApi({
      listGithubIssues: vi.fn().mockResolvedValue({ issues: [], latestSync: null }),
      getGithubPullRequest: vi.fn().mockResolvedValue(makePr()),
      listSources: vi.fn().mockResolvedValue([makeSource()]),
    });
    const first = renderAt('/github/issues', api);
    expect(await screen.findByRole('heading', { level: 1, name: 'Issues' })).toBeTruthy();
    first.unmount();
    renderAt('/github/pull-requests/42/9001', api);
    expect(await screen.findByRole('heading', { level: 1, name: 'Add read-only PR view' })).toBeTruthy();
  });
});

describe('GitHub Pull Request depth summaries', () => {
  it('renders real Review/CI summaries and an actionable CI permission label', async () => {
    const first = makePr({
      reviewSummary: { total: 1, approved: 1, changesRequested: 0, commented: 0, dismissed: 0, pending: 0 },
      ciSummary: { state: 'SUCCESS', total: 1, success: 1, failure: 0, pending: 0, neutral: 0, unknown: 0 },
      detailStatuses: [
        { area: 'REVIEWS', syncedAt: T0, result: 'SUCCEEDED', error: null },
        { area: 'CHECKS', syncedAt: T0, result: 'SUCCEEDED', error: null },
      ],
    });
    const second = makePr({
      pullRequestId: '9002',
      number: 8,
      title: 'CI permission unavailable',
      mergeable: null,
      ciSummary: null,
      reviewSummary: null,
      detailStatuses: [{
        area: 'CHECKS',
        syncedAt: T0,
        result: 'FAILED',
        error: {
          code: 'github-ci-permission-denied',
          message: '读取 CI 状态需要 Checks: Read 与 Commit statuses: Read 只读权限。',
        },
      }],
    });
    const api = makeApi({
      listGithubPullRequests: vi.fn().mockResolvedValue(
        makeView({ pullRequests: [first, second], latestSync: makePrSyncRecord() }),
      ),
      listSources: vi.fn().mockResolvedValue([makeSource()]),
    });
    renderAt('/github/pull-requests', api);
    await screen.findByRole('heading', { level: 3, name: first.title });
    const firstRow = prCard('42', '9001');
    expect(within(firstRow).getByText('Review 1 批准')).toBeTruthy();
    expect(within(firstRow).getByText('CI 通过 1')).toBeTruthy();
    const secondRow = prCard('42', '9002');
    expect(within(secondRow).getByText('CI 需要授权')).toBeTruthy();
    expect(within(secondRow).getByText('Review 未获取')).toBeTruthy();
    expect(within(secondRow).queryByText(/CI 失败/)).toBeNull();
  });
});
