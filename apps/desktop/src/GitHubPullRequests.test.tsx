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
  GitHubPullRequestsView,
  GitHubPullRequestSyncOutcome,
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
    ttlMs: 900_000,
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
    firstSeenAt: T0 - 100_000,
    lastSyncedAt: T0 - 20_000,
    lastConfirmedAt: T0 - 20_000,
    missingAt: null,
    freshness: 'FRESH',
    refreshedInLatest: true,
    ...overrides,
  };
}

function makeView(overrides: Partial<GitHubPullRequestsView> = {}): GitHubPullRequestsView {
  return { pullRequests: [], latestSync: null, ...overrides };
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
  if (!element) throw new Error(`PR card ${repositoryId}:${pullRequestId} is not rendered`);
  return element;
}

function cardField(card: HTMLElement, name: string): HTMLElement {
  const element = card.querySelector<HTMLElement>(`[data-field="${name}"]`);
  if (!element) throw new Error(`card field ${name} is not rendered`);
  return element;
}

function detailField(name: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(`[data-field="${name}"]`);
  if (!element) throw new Error(`detail field ${name} is not rendered`);
  return element;
}

function diagnostics(): HTMLElement {
  return screen.getByRole('region', { name: 'Pull Request 同步诊断' });
}

function forbiddenMutationControl(): void {
  for (const forbidden of [/评论/, /合并/, /评审/, /review/i, /修改/, /编辑/, /创建/]) {
    expect(screen.queryByRole('button', { name: forbidden })).toBeNull();
    expect(screen.queryByRole('link', { name: forbidden })).toBeNull();
  }
}

describe('GitHub Pull Request list', () => {
  it('shows loading first, then real PR fields, raw+Chinese states, freshness and detail links', async () => {
    const pending = deferred<GitHubPullRequestsView>();
    const listGithubPullRequests = vi.fn(() => pending.promise);
    const listSources = vi.fn().mockResolvedValue([makeSource()]);
    const api = makeApi({ listGithubPullRequests, listSources });
    renderAt('/github/pull-requests', api);

    expect(screen.getByText('正在读取 Pull Request…')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'Pull Requests' })).toBeTruthy();
    expect(screen.getByText('CONNECTIONS / GITHUB / PULL REQUESTS')).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: '同步 Pull Requests' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(screen.queryByRole('region', { name: 'Pull Request 同步诊断' })).toBeNull();

    const open = makePr();
    const closed = makePr({
      repositoryId: '43',
      repositoryFullName: 'acme/beta',
      pullRequestId: '9002',
      number: 7,
      title: 'Fix duplicate number in another repository',
      state: 'CLOSED',
      htmlUrl: 'https://github.com/acme/beta/pull/7',
      authorLogin: null,
      draft: null,
      freshness: 'STALE',
      lastConfirmedAt: T0 - 1_900_000,
      lastSyncedAt: T0 - 1_900_000,
      closedAt: T0 - 1_000_000,
    });
    const merged = makePr({
      pullRequestId: '9003',
      number: 8,
      title: 'Merge something read-only',
      state: 'MERGED',
      htmlUrl: 'https://github.com/acme/alpha/pull/8',
      draft: true,
      mergedAt: T0 - 30_000,
      closedAt: T0 - 30_000,
    });
    pending.resolve(
      makeView({ pullRequests: [open, closed, merged], latestSync: makePrSyncRecord() }),
    );

    expect(await screen.findByRole('heading', { level: 3, name: open.title })).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('正在读取 Pull Request…')).toBeNull());
    expect(
      (screen.getByRole('button', { name: '同步 Pull Requests' }) as HTMLButtonElement).disabled,
    ).toBe(false);

    const openCard = prCard('42', '9001');
    expect(within(openCard).getByRole('heading', { level: 3, name: open.title })).toBeTruthy();
    expect(within(openCard).getByText('#7')).toBeTruthy();
    expect(within(openCard).getByText('acme/alpha')).toBeTruthy();
    expect(within(openCard).getByText('OPEN')).toBeTruthy();
    expect(within(openCard).getByText('开放')).toBeTruthy();
    expect(within(openCard).getByText('octocat')).toBeTruthy();
    expect(within(openCard).getByText('FRESH')).toBeTruthy();
    expect(within(openCard).getByText('新鲜')).toBeTruthy();
    expect(within(openCard).queryByText('草稿')).toBeNull();
    expect(within(openCard).queryByText('最近一次同步未覆盖')).toBeNull();
    expect(within(openCard).queryByText('当前 GitHub 列表未返回 · 历史保留')).toBeNull();

    const confirmedAt = cardField(openCard, 'lastConfirmedAt').querySelector('time');
    expect(confirmedAt?.getAttribute('dateTime')).toBe(isoDateTime(open.lastConfirmedAt));
    expect(confirmedAt?.textContent).toBe(localTimestamp(open.lastConfirmedAt));
    const updatedAt = cardField(openCard, 'sourceUpdatedAt');
    expect(updatedAt.textContent).toContain('来源元数据');
    expect(updatedAt.textContent).toContain('不是事件时间');
    expect(updatedAt.querySelector('time')?.getAttribute('dateTime')).toBe(
      isoDateTime(open.sourceUpdatedAt as number),
    );

    expect(
      within(openCard).getByRole('link', { name: /查看 Pull Request 详情/ }).getAttribute('href'),
    ).toBe('/github/pull-requests/42/9001');
    const htmlLink = within(openCard).getByRole('link', { name: '在 GitHub 查看 Pull Request' });
    expect(htmlLink.getAttribute('href')).toBe('https://github.com/acme/alpha/pull/7');
    expect(htmlLink.getAttribute('target')).toBe('_blank');
    expect(htmlLink.getAttribute('rel')).toContain('noreferrer');

    const closedCard = prCard('43', '9002');
    expect(within(closedCard).getByText('#7')).toBeTruthy();
    expect(within(closedCard).getByText('acme/beta')).toBeTruthy();
    expect(within(closedCard).getByText('CLOSED')).toBeTruthy();
    expect(within(closedCard).getByText('已关闭')).toBeTruthy();
    expect(within(closedCard).getByText('未知作者')).toBeTruthy();
    expect(within(closedCard).queryByText('草稿')).toBeNull();
    expect(within(closedCard).getByText('STALE')).toBeTruthy();
    expect(within(closedCard).getByText('已过期')).toBeTruthy();
    expect(
      cardField(closedCard, 'lastConfirmedAt').querySelector('time')?.getAttribute('dateTime'),
    ).toBe(isoDateTime(closed.lastConfirmedAt));
    expect(
      within(closedCard).getByRole('link', { name: /查看 Pull Request 详情/ }).getAttribute('href'),
    ).toBe('/github/pull-requests/43/9002');

    const mergedCard = prCard('42', '9003');
    expect(within(mergedCard).getByText('#8')).toBeTruthy();
    expect(within(mergedCard).getByText('MERGED')).toBeTruthy();
    expect(within(mergedCard).getByText('已合并')).toBeTruthy();
    expect(within(mergedCard).getByText('草稿')).toBeTruthy();
    const mergedAt = cardField(mergedCard, 'mergedAt').querySelector('time');
    expect(mergedAt?.getAttribute('dateTime')).toBe(isoDateTime(merged.mergedAt as number));
    expect(mergedAt?.textContent).toBe(localTimestamp(merged.mergedAt as number));

    expect(screen.getByText('已同步的 Pull Request')).toBeTruthy();
    expect(screen.getByText('3 个（本地快照）')).toBeTruthy();
    expect(
      screen
        .getAllByRole('button')
        .filter((button) => !button.classList.contains('theme-toggle'))
        .map((button) => button.textContent),
    ).toEqual(['同步 Pull Requests']);
    forbiddenMutationControl();
    expect(listGithubPullRequests).toHaveBeenCalledOnce();
    expect(listSources).toHaveBeenCalledOnce();
  });

  it('honestly reports an empty list with a Settings path and no invented PR stats', async () => {
    const repoRecord = makePrSyncRecord({
      id: 'repo-only-sync',
      result: 'FAILED',
      error: { code: 'github-server-error', message: '仓库同步失败消息' },
      coverage: [
        makeCoverage({
          scopeKey: 'github_repo:42',
          scopeLabel: 'GitHub 仓库 · acme/alpha',
          refreshed: false,
          confirmedAt: null,
          reason: { code: 'github-server-error', message: '仓库同步失败消息' },
        }),
      ],
    });
    const source = makeSource({ latestSync: repoRecord, history: [repoRecord] });
    const listGithubPullRequests = vi.fn().mockResolvedValue(makeView());
    const api = makeApi({ listGithubPullRequests, listSources: vi.fn().mockResolvedValue([source]) });
    renderAt('/github/pull-requests', api);

    const emptyTitle = await screen.findByText('还没有同步的 Pull Request');
    const emptyPanel = emptyTitle.closest('section') as HTMLElement;
    const empty = within(emptyPanel);
    expect(empty.getByText(/Settings → “GitHub 连接 \/ 同步仓库范围”/)).toBeTruthy();
    expect(empty.getByText(/点击“同步 Pull Requests”/)).toBeTruthy();
    const settings = empty.getByRole('link', { name: '前往 Settings 选择同步仓库范围' });
    expect(settings.getAttribute('href')).toBe('/settings');
    expect(screen.queryByText(/个（本地快照）/)).toBeNull();
    expect(screen.queryByRole('heading', { name: '已同步的 Pull Request' })).toBeNull();

    const panel = diagnostics();
    expect(within(panel).getByText('尚无 Pull Request 同步记录。')).toBeTruthy();
    expect(within(panel).getByText('尚无 Pull Request 同步记录，暂无覆盖明细。')).toBeTruthy();
    // A repo-scoped GitHub sync record on the Source is not a Pull Request sync record.
    expect(within(panel).queryByText('仓库同步失败消息')).toBeNull();
    expect(within(panel).queryByText('GitHub 仓库 · acme/alpha')).toBeNull();
    expect(within(panel).getByText('AVAILABLE')).toBeTruthy();
    expect(within(panel).getByText('可用')).toBeTruthy();
    expect(listGithubPullRequests).toHaveBeenCalledOnce();
    expect(api.listSources).toHaveBeenCalledOnce();
  });

  it('shows PARTIAL PR sync gaps, source health and source freshness as separate facts', async () => {
    const gapReason = { code: 'github-server-error', message: GAP_MESSAGE };
    const latestSync = makePrSyncRecord({
      result: 'PARTIAL',
      coverage: [
        makeCoverage(),
        makeCoverage({ scopeKey: 'github_prs:42:page:2', scopeLabel: 'GitHub PR · acme/alpha · 第 2 页' }),
        makeCoverage({
          scopeKey: 'github_prs:43:page:1',
          scopeLabel: 'GitHub PR · acme/beta · 第 1 页',
          refreshed: false,
          confirmedAt: null,
          reason: gapReason,
        }),
      ],
    });
    const repoRecord = makePrSyncRecord({
      id: 'repo-only-sync',
      result: 'FAILED',
      error: { code: 'github-server-error', message: '仓库同步失败消息' },
      coverage: [
        makeCoverage({
          scopeKey: 'github_repo:43',
          scopeLabel: 'GitHub 仓库 · acme/beta',
          refreshed: false,
          confirmedAt: null,
          reason: { code: 'github-server-error', message: '仓库同步失败消息' },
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
      latestSync: repoRecord,
      history: [repoRecord],
    });
    const visible = makePr({ title: 'Still in latest' });
    const gapPr = makePr({
      repositoryId: '43',
      repositoryFullName: 'acme/beta',
      pullRequestId: '9100',
      number: 12,
      title: 'Uncovered PR keeps old confirmation',
      htmlUrl: 'https://github.com/acme/beta/pull/12',
      freshness: 'STALE',
      lastConfirmedAt: T0 - 1_900_000,
      lastSyncedAt: T0 - 1_900_000,
      refreshedInLatest: false,
      missingAt: T0 + 100,
    });
    const api = makeApi({
      listGithubPullRequests: vi
        .fn()
        .mockResolvedValue(makeView({ pullRequests: [visible, gapPr], latestSync })),
      listSources: vi.fn().mockResolvedValue([source]),
    });
    renderAt('/github/pull-requests', api);

    await screen.findByRole('heading', { level: 3, name: visible.title });
    const panel = diagnostics();
    expect(within(panel).getByText('PARTIAL')).toBeTruthy();
    expect(within(panel).getByText('部分完成')).toBeTruthy();
    expect(within(panel).getByText('共 3 页，已覆盖 2 页，未覆盖 1 页。')).toBeTruthy();

    expect(
      panel.querySelector(`time[dateTime="${isoDateTime(latestSync.startedAt)}"]`)?.textContent,
    ).toBe(localTimestamp(latestSync.startedAt));
    expect(
      panel.querySelector(`time[dateTime="${isoDateTime(latestSync.finishedAt)}"]`)?.textContent,
    ).toBe(localTimestamp(latestSync.finishedAt));

    // Source health is independent from the PR sync result and never overwritten by it.
    expect(within(panel).getByText('PERMISSION_DENIED')).toBeTruthy();
    expect(within(panel).getByText('权限被拒绝')).toBeTruthy();
    expect(within(panel).getByText('GitHub 健康检查确认授权不可用。')).toBeTruthy();
    expect(within(panel).getByText('github-authorization-revoked')).toBeTruthy();
    expect(within(panel).getByText('STALE')).toBeTruthy();
    expect(within(panel).getByText('已过期')).toBeTruthy();
    expect(within(panel).getByText(/内部 TTL：15 分钟/)).toBeTruthy();
    expect(
      within(panel).getByText(/最后成功确认/).querySelector('time')?.getAttribute('dateTime'),
    ).toBe(isoDateTime(T0 - 30_000));
    // A repo-scoped record (even with a FAILED result/error) is not shown as the PR sync.
    expect(within(panel).queryByText('FAILED')).toBeNull();
    expect(within(panel).queryByText('仓库同步失败消息')).toBeNull();
    expect(within(panel).queryByText('GitHub 仓库 · acme/beta')).toBeNull();

    const gaps = within(panel).getByRole('region', { name: '最近一次 PR 同步未覆盖的分页' });
    expect(within(gaps).getByText('未覆盖')).toBeTruthy();
    expect(within(gaps).getByText('GitHub PR · acme/beta · 第 1 页')).toBeTruthy();
    expect(within(gaps).getByText(GAP_MESSAGE)).toBeTruthy();
    expect(within(gaps).getByText('github-server-error')).toBeTruthy();
    expect(within(gaps).queryByText('GitHub PR · acme/alpha · 第 1 页')).toBeNull();
    expect(within(gaps).queryByText('GitHub PR · acme/alpha · 第 2 页')).toBeNull();

    const visibleCard = prCard('42', '9001');
    expect(within(visibleCard).queryByText('最近一次同步未覆盖')).toBeNull();
    expect(within(visibleCard).queryByText('当前 GitHub 列表未返回 · 历史保留')).toBeNull();

    const gapCard = prCard('43', '9100');
    expect(within(gapCard).getByRole('heading', { level: 3, name: gapPr.title })).toBeTruthy();
    expect(within(gapCard).getByText('最近一次同步未覆盖')).toBeTruthy();
    expect(within(gapCard).getByText('当前 GitHub 列表未返回 · 历史保留')).toBeTruthy();
    expect(within(gapCard).getByText('STALE')).toBeTruthy();
    expect(within(gapCard).getByText('已过期')).toBeTruthy();
    expect(
      cardField(gapCard, 'lastConfirmedAt').querySelector('time')?.getAttribute('dateTime'),
    ).toBe(isoDateTime(T0 - 1_900_000));
  });

  it('shows a FAILED PR sync error and refuses to imply full coverage when coverage is empty', async () => {
    const reason = { code: 'github-rate-limited', message: 'GitHub 请求被限流，请在 120 秒后重试。' };
    const latestSync = makePrSyncRecord({ result: 'FAILED', error: reason, coverage: [] });
    const api = makeApi({
      listGithubPullRequests: vi.fn().mockResolvedValue(makeView({ latestSync })),
      listSources: vi.fn().mockResolvedValue([makeSource()]),
    });
    renderAt('/github/pull-requests', api);

    await screen.findByText('还没有同步的 Pull Request');
    const panel = diagnostics();
    expect(within(panel).getByText('FAILED')).toBeTruthy();
    expect(within(panel).getByText('失败')).toBeTruthy();
    expect(within(panel).getByText(reason.message)).toBeTruthy();
    expect(within(panel).getByText(reason.code)).toBeTruthy();
    const gaps = within(panel).getByRole('region', { name: '最近一次 PR 同步未覆盖的分页' });
    expect(
      within(gaps).getByText('最近一次 PR 同步记录没有覆盖明细（未记录范围）。'),
    ).toBeTruthy();
    expect(within(gaps).queryByText('最近一次 PR 同步没有未覆盖的分页。')).toBeNull();
    expect(within(gaps).queryByRole('list')).toBeNull();
    expect(within(gaps).queryByText('未覆盖')).toBeNull();
  });

  it('says there are no uncovered pages only when coverage exists and every page refreshed', async () => {
    const latestSync = makePrSyncRecord();
    const api = makeApi({
      listGithubPullRequests: vi.fn().mockResolvedValue(
        makeView({ pullRequests: [makePr()], latestSync }),
      ),
      listSources: vi.fn().mockResolvedValue([makeSource()]),
    });
    renderAt('/github/pull-requests', api);

    await screen.findByRole('heading', { level: 3, name: 'Add read-only PR view' });
    const panel = diagnostics();
    expect(within(panel).getByText('共 2 页，已覆盖 2 页，未覆盖 0 页。')).toBeTruthy();
    const gaps = within(panel).getByRole('region', { name: '最近一次 PR 同步未覆盖的分页' });
    expect(within(gaps).getByText('最近一次 PR 同步没有未覆盖的分页。')).toBeTruthy();
    expect(within(gaps).queryByRole('list')).toBeNull();
    expect(within(gaps).queryByText('未覆盖')).toBeNull();
  });

  it('shows a real disabled-source notice while preserving the true stored diagnostics', async () => {
    const api = makeApi({
      listGithubPullRequests: vi.fn().mockResolvedValue(makeView()),
      listSources: vi.fn().mockResolvedValue([
        makeSource({
          enabled: false,
          health: { status: 'UNKNOWN', reason: null, checkedAt: null },
          freshness: 'UNVERIFIED',
          lastSuccessAt: null,
        }),
      ]),
    });
    renderAt('/github/pull-requests', api);

    expect(await screen.findByText(/GitHub 来源已停用/)).toBeTruthy();
    const panel = diagnostics();
    expect(within(panel).getByText('UNKNOWN')).toBeTruthy();
    expect(within(panel).getByText('未知')).toBeTruthy();
    expect(within(panel).getByText('UNVERIFIED')).toBeTruthy();
    expect(within(panel).getByText('尚未确认')).toBeTruthy();
    expect(within(panel).getByText('尚无成功确认')).toBeTruthy();
    expect(within(panel).getByText('尚未检查')).toBeTruthy();
  });
});

describe('GitHub Pull Request list errors', () => {
  it('shows the real list load error and recovers on explicit retry', async () => {
    const message = '本地数据库暂时不可用。';
    const listGithubPullRequests = vi
      .fn()
      .mockRejectedValueOnce(new Error(message))
      .mockResolvedValueOnce(makeView({ pullRequests: [makePr()], latestSync: makePrSyncRecord() }));
    const api = makeApi({
      listGithubPullRequests,
      listSources: vi.fn().mockResolvedValue([makeSource()]),
    });
    renderAt('/github/pull-requests', api);

    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain(message);
    expect(screen.getByText('无法读取 Pull Request')).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 3, name: 'Add read-only PR view' })).toBeNull();
    expect(listGithubPullRequests).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole('button', { name: '重试' }));

    expect(await screen.findByRole('heading', { level: 3, name: 'Add read-only PR view' })).toBeTruthy();
    expect(listGithubPullRequests).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(message)).toBeNull();
    expect(screen.queryByText('无法读取 Pull Request')).toBeNull();
    expect(within(prCard('42', '9001')).getByText('OPEN')).toBeTruthy();
  });

  it('keeps the PR list and PR sync diagnostics visible with an inline alert when source status fails', async () => {
    const message = '来源状态暂时不可用。';
    const gapReason = { code: 'github-server-error', message: GAP_MESSAGE };
    const latestSync = makePrSyncRecord({
      result: 'PARTIAL',
      coverage: [
        makeCoverage(),
        makeCoverage({
          scopeKey: 'github_prs:42:page:2',
          scopeLabel: 'GitHub PR · acme/alpha · 第 2 页',
          refreshed: false,
          confirmedAt: null,
          reason: gapReason,
        }),
      ],
    });
    const api = makeApi({
      listGithubPullRequests: vi
        .fn()
        .mockResolvedValue(makeView({ pullRequests: [makePr()], latestSync })),
      listSources: vi.fn().mockRejectedValue(new Error(message)),
    });
    renderAt('/github/pull-requests', api);

    expect(await screen.findByRole('heading', { level: 3, name: 'Add read-only PR view' })).toBeTruthy();
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('无法读取 GitHub 来源状态：');
    expect(alert.textContent).toContain(message);
    expect(within(prCard('42', '9001')).getByText('Add read-only PR view')).toBeTruthy();

    // The PR sync record is independent from the unreadable Source diagnostics.
    const panel = diagnostics();
    expect(within(panel).getByText('PARTIAL')).toBeTruthy();
    expect(within(panel).getByText('部分完成')).toBeTruthy();
    expect(within(panel).getByText('GitHub PR · acme/alpha · 第 2 页')).toBeTruthy();
    expect(within(panel).getByText(GAP_MESSAGE)).toBeTruthy();
    expect(within(panel).getByText('github-server-error')).toBeTruthy();
    expect(document.querySelector('[data-health]')).toBeNull();
    expect(document.querySelector('[data-freshness]')).toBeNull();
    expect(screen.queryByText('AVAILABLE')).toBeNull();
    expect(screen.getByRole('button', { name: '重试读取来源' })).toBeTruthy();
  });

  it('shows an honest missing-source notice without inventing health or freshness', async () => {
    const api = makeApi({
      listGithubPullRequests: vi.fn().mockResolvedValue(
        makeView({ pullRequests: [makePr({ freshness: 'UNVERIFIED' })], latestSync: makePrSyncRecord() }),
      ),
      listSources: vi.fn().mockResolvedValue([]),
    });
    renderAt('/github/pull-requests', api);

    await screen.findByRole('heading', { level: 3, name: 'Add read-only PR view' });
    expect(await screen.findByText(/GitHub 来源尚未初始化或尚未连接/)).toBeTruthy();
    expect(screen.getByText(/Settings → GitHub 连接并选择仓库/)).toBeTruthy();
    expect(document.querySelector('[data-health]')).toBeNull();
    expect(document.querySelector('[data-freshness]')).toBeNull();
    expect(screen.queryByText('AVAILABLE')).toBeNull();
    expect(screen.queryByText('FRESH')).toBeNull();
    expect(within(prCard('42', '9001')).getByText('UNVERIFIED')).toBeTruthy();
    expect(within(prCard('42', '9001')).getByText('尚未确认')).toBeTruthy();
  });
});

describe('GitHub Pull Request sync', () => {
  it('disables sync while busy, applies the returned view/source and reports zero failures', async () => {
    const before = makePr({ title: 'Before sync' });
    const after = makePr({ pullRequestId: '9002', number: 9, title: 'After sync' });
    const pending = deferred<GitHubPullRequestSyncOutcome>();
    const syncGithubPullRequests = vi.fn(() => pending.promise);
    const listGithubPullRequests = vi.fn().mockResolvedValue(
      makeView({ pullRequests: [before], latestSync: makePrSyncRecord() }),
    );
    const listSources = vi.fn().mockResolvedValue([makeSource()]);
    const api = makeApi({ listGithubPullRequests, listSources, syncGithubPullRequests });
    renderAt('/github/pull-requests', api);

    await screen.findByRole('heading', { level: 3, name: before.title });
    fireEvent.click(screen.getByRole('button', { name: '同步 Pull Requests' }));
    await waitFor(() => expect(syncGithubPullRequests).toHaveBeenCalledOnce());
    const busyButton = screen.getByRole('button', { name: '正在同步…' }) as HTMLButtonElement;
    expect(busyButton.disabled).toBe(true);
    fireEvent.click(busyButton);
    expect(syncGithubPullRequests).toHaveBeenCalledOnce();

    const sourceAfter = makeSource({
      health: { status: 'AVAILABLE', reason: null, checkedAt: T0 + 5_000 },
      freshness: 'FRESH',
      lastSuccessAt: T0 + 5_000,
    });
    pending.resolve({
      source: sourceAfter,
      view: makeView({
        pullRequests: [after],
        latestSync: makePrSyncRecord({ id: 'github-pr-sync-2' }),
      }),
      refreshedPages: 2,
      failedPages: 0,
    });

    const notice = await screen.findByText('已刷新 2 页 Pull Requests。');
    expect(notice.getAttribute('role')).toBe('status');
    expect(await screen.findByRole('heading', { level: 3, name: after.title })).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 3, name: before.title })).toBeNull();
    expect(within(prCard('42', '9002')).getByText('OPEN')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '正在同步…' })).toBeNull();
    expect(
      (screen.getByRole('button', { name: '同步 Pull Requests' }) as HTMLButtonElement).disabled,
    ).toBe(false);
    expect(within(diagnostics()).getByText('SUCCEEDED')).toBeTruthy();
    expect(within(diagnostics()).getByText('完整成功')).toBeTruthy();

    expect(syncGithubPullRequests).toHaveBeenCalledOnce();
    expect(listGithubPullRequests).toHaveBeenCalledOnce();
    expect(listSources).toHaveBeenCalledOnce();
  });

  it('reports a partial outcome with refreshed and failed page counts', async () => {
    const gapReason = { code: 'github-server-error', message: GAP_MESSAGE };
    const lastSyncAfter = makePrSyncRecord({
      id: 'github-pr-sync-2',
      result: 'PARTIAL',
      coverage: [
        makeCoverage(),
        makeCoverage({
          scopeKey: 'github_prs:42:page:2',
          scopeLabel: 'GitHub PR · acme/alpha · 第 2 页',
          refreshed: false,
          confirmedAt: null,
          reason: gapReason,
        }),
      ],
    });
    const syncGithubPullRequests = vi.fn().mockResolvedValue({
      source: makeSource({ latestSync: lastSyncAfter, history: [lastSyncAfter] }),
      view: makeView({
        pullRequests: [
          makePr({ title: 'Covered PR', refreshedInLatest: true }),
          makePr({
            pullRequestId: '9002',
            number: 9,
            title: 'Uncovered PR',
            refreshedInLatest: false,
            freshness: 'STALE',
          }),
        ],
        latestSync: lastSyncAfter,
      }),
      refreshedPages: 1,
      failedPages: 2,
    });
    const api = makeApi({
      listGithubPullRequests: vi.fn().mockResolvedValue(
        makeView({ pullRequests: [makePr({ title: 'Old PR' })], latestSync: makePrSyncRecord() }),
      ),
      listSources: vi.fn().mockResolvedValue([makeSource()]),
      syncGithubPullRequests,
    });
    renderAt('/github/pull-requests', api);

    await screen.findByRole('heading', { level: 3, name: 'Old PR' });
    fireEvent.click(screen.getByRole('button', { name: '同步 Pull Requests' }));

    expect(await screen.findByText('已刷新 1 页 Pull Requests，2 页未覆盖。')).toBeTruthy();
    await screen.findByRole('heading', { level: 3, name: 'Uncovered PR' });
    expect(screen.queryByRole('heading', { level: 3, name: 'Old PR' })).toBeNull();
    expect(within(prCard('42', '9001')).queryByText('最近一次同步未覆盖')).toBeNull();
    expect(within(prCard('42', '9002')).getByText('最近一次同步未覆盖')).toBeTruthy();
    expect(within(diagnostics()).getByText('PARTIAL')).toBeTruthy();
    expect(within(diagnostics()).getByText('部分完成')).toBeTruthy();
    expect(within(diagnostics()).getByText(GAP_MESSAGE)).toBeTruthy();
    expect(within(diagnostics()).getByText('github-server-error')).toBeTruthy();
    expect(screen.getByRole('button', { name: '同步 Pull Requests' })).toBeTruthy();
  });

  it('shows the real sync error, keeps old data and performs exactly one bounded reload of list and sources', async () => {
    const healthReason = {
      code: 'github-authorization-revoked',
      message: 'GitHub 健康检查确认授权不可用。',
    };
    const pr = makePr({ title: 'Old visible PR' });
    const listGithubPullRequests = vi.fn().mockResolvedValue(
      makeView({ pullRequests: [pr], latestSync: makePrSyncRecord() }),
    );
    const listSources = vi
      .fn()
      .mockResolvedValueOnce([makeSource()])
      .mockResolvedValueOnce([
        makeSource({
          health: { status: 'PERMISSION_DENIED', reason: healthReason, checkedAt: T0 + 5_000 },
          freshness: 'STALE',
        }),
      ]);
    const syncGithubPullRequests = vi.fn().mockRejectedValue(SYNC_ERROR);
    const api = makeApi({ listGithubPullRequests, listSources, syncGithubPullRequests });
    renderAt('/github/pull-requests', api);

    await screen.findByRole('heading', { level: 3, name: pr.title });
    fireEvent.click(screen.getByRole('button', { name: '同步 Pull Requests' }));

    expect(await screen.findByText(SYNC_ERROR.message)).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain(SYNC_ERROR.message);

    await waitFor(() => expect(listGithubPullRequests).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(listSources).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: '同步 Pull Requests' }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );

    expect(within(prCard('42', '9001')).getByRole('heading', { level: 3, name: pr.title })).toBeTruthy();
    const panel = diagnostics();
    expect(panel.getAttribute('data-health')).toBe('PERMISSION_DENIED');
    expect(within(panel).getByText('权限被拒绝')).toBeTruthy();
    expect(within(panel).getByText('GitHub 健康检查确认授权不可用。')).toBeTruthy();
    expect(panel.getAttribute('data-freshness')).toBe('STALE');

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(syncGithubPullRequests).toHaveBeenCalledOnce();
    expect(listGithubPullRequests).toHaveBeenCalledTimes(2);
    expect(listSources).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: '同步 Pull Requests' })).toBeTruthy();
  });
});

describe('GitHub Pull Request state guards', () => {
  it('keeps a newer sync outcome when an older pending list request resolves last', async () => {
    const pendingList = deferred<GitHubPullRequestsView>();
    const listGithubPullRequests = vi.fn(() => pendingList.promise);
    const listSources = vi.fn().mockResolvedValue([makeSource()]);
    const pendingSync = deferred<GitHubPullRequestSyncOutcome>();
    const syncGithubPullRequests = vi.fn(() => pendingSync.promise);
    const api = makeApi({ listGithubPullRequests, listSources, syncGithubPullRequests });
    const { result } = renderHook(() => useGithubPullRequests(api));

    expect(result.current.loading).toBe(true);
    expect(result.current.view).toBeNull();

    // The page disables sync while loading; the generation guard also protects programmatic callers.
    let syncing!: Promise<void>;
    act(() => {
      syncing = result.current.sync();
    });
    expect(result.current.busy).toBe(true);

    const syncedView = makeView({
      pullRequests: [makePr({ title: 'Synced winner' })],
      latestSync: makePrSyncRecord({ id: 'github-pr-sync-2' }),
    });
    await act(async () => {
      pendingSync.resolve({
        source: makeSource({ freshness: 'FRESH' }),
        view: syncedView,
        refreshedPages: 1,
        failedPages: 0,
      });
      await syncing;
    });
    expect(result.current.view).toEqual(syncedView);
    expect(result.current.notice).toBe('已刷新 1 页 Pull Requests。');
    expect(result.current.loading).toBe(false);
    expect(result.current.busy).toBe(false);

    // The older initial list resolves last and must never overwrite the sync outcome.
    await act(async () => {
      pendingList.resolve(
        makeView({
          pullRequests: [makePr({ pullRequestId: '1', title: 'Stale initial loser' })],
          latestSync: makePrSyncRecord({ id: 'stale-sync' }),
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(result.current.view).toEqual(syncedView);
    expect(result.current.notice).toBe('已刷新 1 页 Pull Requests。');
    expect(result.current.loadError).toBeNull();
    expect(result.current.loading).toBe(false);
  });

  it('ignores reloads while sync owns state and keeps the bounded error reload over a stale initial load', async () => {
    const pendingInitialList = deferred<GitHubPullRequestsView>();
    const reloadedView = makeView({
      pullRequests: [makePr({ title: 'Reloaded after error' })],
      latestSync: makePrSyncRecord({ id: 'github-pr-sync-reload' }),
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
    expect(result.current.loading).toBe(true);
    expect(listGithubPullRequests).toHaveBeenCalledOnce();
    expect(listSources).toHaveBeenCalledOnce();

    let syncing!: Promise<void>;
    act(() => {
      syncing = result.current.sync();
    });
    expect(result.current.busy).toBe(true);

    // An explicit reload cannot start a competing load while the sync is in flight.
    await act(async () => {
      await result.current.reload();
    });
    expect(listGithubPullRequests).toHaveBeenCalledOnce();
    expect(listSources).toHaveBeenCalledOnce();

    await act(async () => {
      pendingSync.reject(SYNC_ERROR);
      await syncing;
    });
    expect(result.current.actionError).toBe(SYNC_ERROR.message);
    expect(result.current.view).toEqual(reloadedView);
    expect(result.current.loading).toBe(false);
    expect(result.current.busy).toBe(false);
    expect(syncGithubPullRequests).toHaveBeenCalledOnce();
    expect(listGithubPullRequests).toHaveBeenCalledTimes(2);
    expect(listSources).toHaveBeenCalledTimes(2);

    // The initial list request from before the sync resolves last and must be ignored.
    await act(async () => {
      pendingInitialList.resolve(
        makeView({ pullRequests: [makePr({ title: 'Stale initial loser' })], latestSync: null }),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(result.current.view).toEqual(reloadedView);
    expect(result.current.actionError).toBe(SYNC_ERROR.message);
    expect(result.current.loading).toBe(false);

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(syncGithubPullRequests).toHaveBeenCalledOnce();
    expect(listGithubPullRequests).toHaveBeenCalledTimes(2);
    expect(listSources).toHaveBeenCalledTimes(2);
  });
});

describe('GitHub Pull Request detail', () => {
  it('shows loading first, then every real field, stable identity, labelled metadata times and read-only links', async () => {
    const pending = deferred<GitHubPullRequest>();
    const getGithubPullRequest = vi.fn(() => pending.promise);
    const listSources = vi.fn().mockResolvedValue([makeSource()]);
    const api = makeApi({ getGithubPullRequest, listSources });
    renderAt('/github/pull-requests/42/9001', api);

    expect(screen.getByText('正在读取 Pull Request 详情…')).toBeTruthy();
    expect(
      screen.getByRole('link', { name: '← 返回 Pull Request 列表' }).getAttribute('href'),
    ).toBe('/github/pull-requests');

    const pr = makePr({
      state: 'MERGED',
      draft: true,
      authorLogin: 'octocat',
      mergedAt: T0 - 30_000,
      closedAt: T0 - 30_000,
      missingAt: null,
      refreshedInLatest: true,
    });
    pending.resolve(pr);

    expect(await screen.findByRole('heading', { level: 1, name: pr.title })).toBeTruthy();
    expect(getGithubPullRequest).toHaveBeenCalledWith('42', '9001');

    expect(within(detailField('repositoryFullName')).getByRole('link', { name: 'acme/alpha' }).getAttribute('href')).toBe(
      '/github/42',
    );
    expect(within(detailField('repositoryId')).getByText('42')).toBeTruthy();
    expect(detailField('repositoryId').textContent).toContain('稳定身份');
    expect(within(detailField('pullRequestId')).getByText('9001')).toBeTruthy();
    expect(detailField('pullRequestId').textContent).toContain('稳定身份');
    expect(within(detailField('number')).getByText('#7')).toBeTruthy();
    expect(detailField('number').textContent).toContain('仅在所属仓库内唯一');
    expect(within(detailField('title')).getByText(pr.title)).toBeTruthy();
    expect(within(detailField('state')).getByText('MERGED')).toBeTruthy();
    expect(within(detailField('state')).getByText('已合并')).toBeTruthy();

    const htmlLink = within(detailField('htmlUrl')).getByRole('link', { name: pr.htmlUrl });
    expect(htmlLink.getAttribute('href')).toBe(pr.htmlUrl);
    expect(htmlLink.getAttribute('target')).toBe('_blank');
    expect(htmlLink.getAttribute('rel')).toContain('noreferrer');
    expect(within(detailField('authorLogin')).getByText('octocat')).toBeTruthy();
    expect(within(detailField('draft')).getByText('是（草稿）')).toBeTruthy();

    const times = [
      ['sourceCreatedAt', pr.sourceCreatedAt],
      ['sourceUpdatedAt', pr.sourceUpdatedAt],
      ['mergedAt', pr.mergedAt],
      ['closedAt', pr.closedAt],
      ['firstSeenAt', pr.firstSeenAt],
      ['lastSyncedAt', pr.lastSyncedAt],
      ['lastConfirmedAt', pr.lastConfirmedAt],
    ] as const;
    for (const [name, value] of times) {
      const time = detailField(name).querySelector('time');
      expect(time?.getAttribute('dateTime')).toBe(isoDateTime(value as number));
      expect(time?.textContent).toBe(localTimestamp(value as number));
    }
    expect(detailField('sourceUpdatedAt').textContent).toContain(
      '来源更新时间（元数据，不是事件时间）',
    );
    expect(detailField('sourceUpdatedAt').textContent).toContain('sourceUpdatedAt');

    expect(within(detailField('freshness')).getByText('FRESH')).toBeTruthy();
    expect(within(detailField('freshness')).getByText('新鲜')).toBeTruthy();
    expect(within(detailField('refreshedInLatest')).getByText('已确认')).toBeTruthy();
    expect(detailField('refreshedInLatest').textContent).toContain('最近一次 PR 同步');
    const notMissing = detailField('missingAt');
    expect(notMissing.textContent).toContain('未标记缺失');
    expect(notMissing.textContent).toContain('只有完整成功枚举未返回它时才会标记');
    expect(notMissing.textContent).toContain('未覆盖不能说明仍存在');
    expect(notMissing.textContent).not.toContain('仍返回');
    expect(notMissing.querySelector('time')).toBeNull();

    const sourceHealth = document.querySelector<HTMLElement>('.github-detail-source-health');
    expect(sourceHealth).not.toBeNull();
    expect(sourceHealth?.getAttribute('data-health')).toBe('AVAILABLE');
    expect(within(sourceHealth as HTMLElement).getByText('AVAILABLE')).toBeTruthy();
    expect(within(sourceHealth as HTMLElement).getByText('可用')).toBeTruthy();

    // Future/unsupported data is never invented or displayed as PR fields.
    for (const unsupported of ['headBranch', 'baseBranch', 'headRef', 'baseRef', 'reviewDecision', 'checks', 'labels']) {
      expect(document.querySelector(`[data-field="${unsupported}"]`)).toBeNull();
    }

    const detailPage = document.querySelector<HTMLElement>('.github-pr-detail-page');
    expect(detailPage).not.toBeNull();
    const detail = within(detailPage as HTMLElement);
    expect(
      detail.queryAllByRole('button').filter((button) => !button.classList.contains('theme-toggle')),
    ).toHaveLength(0);
    forbiddenMutationControl();
    expect(detail.getByRole('link', { name: '查看所属 GitHub 仓库' }).getAttribute('href')).toBe(
      '/github/42',
    );
    expect(detail.getByRole('link', { name: '在 GitHub 查看 Pull Request' }).getAttribute('href')).toBe(
      pr.htmlUrl,
    );
    expect(detail.getByRole('link', { name: '← 返回 Pull Request 列表' }).getAttribute('href')).toBe(
      '/github/pull-requests',
    );
  });

  it('keeps unknown optional fields honest, marks missing history and reports an uncovered latest sync', async () => {
    const pr = makePr({
      state: 'OPEN',
      authorLogin: null,
      draft: null,
      sourceCreatedAt: null,
      sourceUpdatedAt: null,
      mergedAt: null,
      closedAt: null,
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
    expect(within(detailField('authorLogin')).getByText('未提供')).toBeTruthy();
    expect(within(detailField('draft')).getByText('未提供')).toBeTruthy();
    for (const name of ['sourceCreatedAt', 'sourceUpdatedAt', 'mergedAt', 'closedAt']) {
      expect(within(detailField(name)).getByText('未提供')).toBeTruthy();
      expect(detailField(name).querySelector('time')).toBeNull();
    }
    expect(detailField('sourceUpdatedAt').textContent).toContain(
      '来源更新时间（元数据，不是事件时间）',
    );
    expect(within(detailField('freshness')).getByText('UNVERIFIED')).toBeTruthy();
    expect(within(detailField('freshness')).getByText('尚未确认')).toBeTruthy();
    expect(within(detailField('refreshedInLatest')).getByText('未覆盖')).toBeTruthy();
    expect(detailField('refreshedInLatest').textContent).toContain('保留旧的确认时间');

    const missing = detailField('missingAt');
    expect(missing.querySelector('time')?.getAttribute('dateTime')).toBe(isoDateTime(T0 + 100));
    expect(missing.textContent).toContain('当前 GitHub 列表未返回该 PR · 历史快照保留');

    // Only the real, non-null times become <time> elements.
    const realTimes = [
      ['firstSeenAt', pr.firstSeenAt],
      ['lastSyncedAt', pr.lastSyncedAt],
      ['lastConfirmedAt', pr.lastConfirmedAt],
    ] as const;
    for (const [name, value] of realTimes) {
      expect(detailField(name).querySelector('time')?.getAttribute('dateTime')).toBe(
        isoDateTime(value),
      );
    }
    expect(screen.queryByText('FRESH')).toBeNull();
    expect(screen.queryByText('STALE')).toBeNull();
    expect(screen.queryByText(/GitHub 来源尚未初始化或尚未连接/)).toBeTruthy();
    expect(document.querySelector('.github-detail-source-health')).toBeNull();
    forbiddenMutationControl();
  });

  it('does not claim a null missingAt means GitHub currently returns the PR when the latest sync did not cover it', async () => {
    const pr = makePr({
      missingAt: null,
      refreshedInLatest: false,
      freshness: 'STALE',
    });
    const api = makeApi({
      getGithubPullRequest: vi.fn().mockResolvedValue(pr),
      listSources: vi.fn().mockResolvedValue([]),
    });
    renderAt('/github/pull-requests/42/9001', api);

    expect(await screen.findByRole('heading', { level: 1, name: pr.title })).toBeTruthy();
    expect(within(detailField('refreshedInLatest')).getByText('未覆盖')).toBeTruthy();
    const missing = detailField('missingAt');
    expect(missing.textContent).toContain('未标记缺失');
    expect(missing.textContent).toContain('只有完整成功枚举未返回它时才会标记');
    expect(missing.textContent).toContain('未覆盖不能说明仍存在');
    expect(missing.textContent).not.toContain('仍返回');
    expect(missing.textContent).not.toContain('当前 GitHub 列表仍返回');
    expect(missing.querySelector('time')).toBeNull();
  });

  it('shows the real not-found error and recovers on explicit retry', async () => {
    const notFound = {
      code: 'github-pull-request-not-found',
      message: '找不到这个已同步的 GitHub Pull Request。',
    };
    const getGithubPullRequest = vi
      .fn()
      .mockRejectedValueOnce(notFound)
      .mockResolvedValueOnce(makePr({ title: 'Found after retry', pullRequestId: '9999' }));
    const listSources = vi.fn().mockResolvedValue([makeSource()]);
    const api = makeApi({ getGithubPullRequest, listSources });
    renderAt('/github/pull-requests/42/9999', api);

    expect(await screen.findByText(notFound.message)).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain(notFound.message);
    expect(screen.getByText('无法读取 Pull Request 详情')).toBeTruthy();
    expect(getGithubPullRequest).toHaveBeenCalledWith('42', '9999');
    expect(screen.queryByRole('heading', { level: 1, name: 'Found after retry' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '重试' }));

    expect(await screen.findByRole('heading', { level: 1, name: 'Found after retry' })).toBeTruthy();
    expect(getGithubPullRequest).toHaveBeenCalledTimes(2);
    expect(getGithubPullRequest).toHaveBeenLastCalledWith('42', '9999');
    expect(screen.queryByText(notFound.message)).toBeNull();
    expect(within(detailField('repositoryId')).getByText('42')).toBeTruthy();
    expect(within(detailField('pullRequestId')).getByText('9999')).toBeTruthy();
  });

  it('never renders a stale PR when pullRequestId changes while the first request is pending', async () => {
    const first = deferred<GitHubPullRequest>();
    const second = deferred<GitHubPullRequest>();
    const getGithubPullRequest = vi.fn((repositoryId: string, pullRequestId: string) =>
      pullRequestId === '9001' ? first.promise : second.promise,
    );
    const api = makeApi({
      getGithubPullRequest,
      listSources: vi.fn().mockResolvedValue([]),
    });
    const router = createMemoryRouter(
      [{ path: '/github/pull-requests/:repositoryId/:pullRequestId', element: <GitHubPullRequestDetailPage api={api} /> }],
      { initialEntries: ['/github/pull-requests/42/9001'] },
    );
    render(<RouterProvider router={router} />);

    expect(screen.getByText('正在读取 Pull Request 详情…')).toBeTruthy();
    expect(getGithubPullRequest).toHaveBeenCalledWith('42', '9001');

    await act(async () => {
      await router.navigate('/github/pull-requests/42/9002');
    });
    expect(getGithubPullRequest).toHaveBeenCalledWith('42', '9002');

    const beta = makePr({
      pullRequestId: '9002',
      number: 8,
      title: 'Second PR wins',
      repositoryFullName: 'acme/beta',
    });
    await act(async () => {
      second.resolve(beta);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(await screen.findByRole('heading', { level: 1, name: beta.title })).toBeTruthy();
    expect(within(detailField('pullRequestId')).getByText('9002')).toBeTruthy();
    expect(within(detailField('repositoryFullName')).getByText('acme/beta')).toBeTruthy();

    // The previous route's response resolves last and must never show its stale PR.
    await act(async () => {
      first.resolve(makePr({ title: 'First PR loser' }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.getByRole('heading', { level: 1, name: beta.title })).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 1, name: 'First PR loser' })).toBeNull();
    expect(screen.queryByText('acme/alpha')).toBeNull();
    expect(within(detailField('pullRequestId')).getByText('9002')).toBeTruthy();
    expect(getGithubPullRequest).toHaveBeenCalledTimes(2);
  });

  it('keeps the detail visible with an inline alert when GitHub source diagnostics fail', async () => {
    const message = '来源状态暂时不可用。';
    const api = makeApi({
      getGithubPullRequest: vi.fn().mockResolvedValue(makePr()),
      listSources: vi.fn().mockRejectedValue(new Error(message)),
    });
    renderAt('/github/pull-requests/42/9001', api);

    expect(await screen.findByRole('heading', { level: 1, name: 'Add read-only PR view' })).toBeTruthy();
    expect(within(detailField('repositoryId')).getByText('42')).toBeTruthy();
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('无法读取 GitHub 来源状态：');
    expect(alert.textContent).toContain(message);
    expect(within(detailField('title')).getByText('Add read-only PR view')).toBeTruthy();
    expect(document.querySelector('.github-detail-source-health')).toBeNull();
  });
});

describe('GitHub Pull Request routes and navigation', () => {
  it('routes /github/pull-requests to the PR list (not repo detail), keeps /github/:repositoryId working', async () => {
    const getGithubRepo = vi.fn().mockResolvedValue(makeRepo());
    const listGithubPullRequests = vi.fn().mockResolvedValue(
      makeView({ pullRequests: [makePr()], latestSync: makePrSyncRecord() }),
    );
    const api = makeApi({
      getGithubRepo,
      listGithubRepos: vi.fn().mockResolvedValue([]),
      listGithubPullRequests,
      listSources: vi.fn().mockResolvedValue([makeSource()]),
    });
    const first = renderAt('/github/pull-requests', api);

    expect(await screen.findByRole('heading', { level: 1, name: 'Pull Requests' })).toBeTruthy();
    expect(await screen.findByRole('heading', { level: 3, name: 'Add read-only PR view' })).toBeTruthy();
    expect(getGithubRepo).not.toHaveBeenCalled();
    expect(first.api.listGithubPullRequests).toHaveBeenCalledOnce();
    expect(screen.queryByRole('heading', { level: 1, name: 'GitHub 仓库详情' })).toBeNull();
    const nav = screen.getByRole('navigation', { name: '主导航' });
    expect(within(nav).getByRole('link', { name: 'GitHub' }).getAttribute('aria-current')).toBe('page');
    expect(within(nav).getByRole('link', { name: 'Settings' }).getAttribute('aria-current')).toBeNull();

    // Unmount before visiting the repository route so cards from the list do not collide.
    first.unmount();

    const repoApi = makeApi({
      getGithubRepo,
      listSources: vi.fn().mockResolvedValue([makeSource()]),
    });
    renderAt('/github/42', repoApi);
    expect(await screen.findByRole('heading', { level: 1, name: 'acme/alpha' })).toBeTruthy();
    expect(getGithubRepo).toHaveBeenCalledWith('42');
  });

  it('routes the PR detail path with stable IDs and keeps the GitHub navigation item active', async () => {
    const getGithubPullRequest = vi.fn().mockResolvedValue(makePr());
    const getGithubRepo = vi.fn();
    const api = makeApi({
      getGithubPullRequest,
      getGithubRepo,
      listSources: vi.fn().mockResolvedValue([makeSource()]),
    });
    renderAt('/github/pull-requests/42/9001', api);

    expect(await screen.findByRole('heading', { level: 1, name: 'Add read-only PR view' })).toBeTruthy();
    expect(getGithubPullRequest).toHaveBeenCalledWith('42', '9001');
    expect(getGithubRepo).not.toHaveBeenCalled();
    const nav = screen.getByRole('navigation', { name: '主导航' });
    expect(within(nav).getByRole('link', { name: 'GitHub' }).getAttribute('aria-current')).toBe('page');
    expect(within(nav).getByRole('link', { name: 'Projects' }).getAttribute('aria-current')).toBeNull();
    expect(within(nav).getByRole('link', { name: 'Settings' }).getAttribute('aria-current')).toBeNull();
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
    expect(link.className).toContain('quiet-link');
    // Existing GitHub page behaviour stays intact alongside the new link.
    expect(screen.getByRole('button', { name: '同步仓库' })).toBeTruthy();

    fireEvent.click(link);
    expect(await screen.findByRole('heading', { level: 1, name: 'Pull Requests' })).toBeTruthy();
    expect(await screen.findByRole('heading', { level: 3, name: 'Add read-only PR view' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'GitHub' }).getAttribute('aria-current')).toBe('page');
  });
});
