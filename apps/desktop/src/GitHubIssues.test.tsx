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
  GitHubIssue,
  GitHubIssuesView,
  GitHubIssueSyncOutcome,
  GitHubPullRequest,
  GitHubRepo,
  Source,
  SourceCoverage,
  SourceSyncRecord,
} from './api';
import GitHubIssueDetailPage from './pages/GitHubIssueDetailPage';
import { isoDateTime, localTimestamp } from './pages/projectFormat';
import { useGithubIssues } from './pages/useGithubIssues';

const T0 = 1_797_610_000_000;
const GAP_MESSAGE = 'GitHub 服务器请求失败，请稍后重试。';
const SYNC_ERROR = {
  code: 'github-authorization-revoked',
  message: 'GitHub 授权已失效或已被撤销，请重新连接 GitHub 后再同步。',
};

function makeCoverage(overrides: Partial<SourceCoverage> = {}): SourceCoverage {
  return {
    scopeKey: 'github_issues:42:page:1',
    scopeLabel: 'GitHub Issue · acme/alpha · 第 1 页',
    refreshed: true,
    confirmedAt: T0,
    reason: null,
    ...overrides,
  };
}

function makeIssueSyncRecord(overrides: Partial<SourceSyncRecord> = {}): SourceSyncRecord {
  return {
    id: 'github-issue-sync-1',
    sourceId: 'github',
    startedAt: T0,
    finishedAt: T0 + 20,
    result: 'SUCCEEDED',
    error: null,
    coverage: [
      makeCoverage(),
      makeCoverage({
        scopeKey: 'github_issues:42:page:2',
        scopeLabel: 'GitHub Issue · acme/alpha · 第 2 页',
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

function makeIssue(overrides: Partial<GitHubIssue> = {}): GitHubIssue {
  return {
    repositoryId: '42',
    repositoryFullName: 'acme/alpha',
    issueId: '9001',
    number: 7,
    title: 'Add read-only Issue view',
    state: 'OPEN',
    htmlUrl: 'https://github.com/acme/alpha/issues/7',
    authorLogin: 'octocat',
    sourceCreatedAt: T0 - 80_000,
    sourceUpdatedAt: T0 - 70_000,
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

function makeView(overrides: Partial<GitHubIssuesView> = {}): GitHubIssuesView {
  return { issues: [], latestSync: null, ...overrides };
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

function makePr(overrides: Partial<GitHubPullRequest> = {}): GitHubPullRequest {
  return {
    repositoryId: '42',
    repositoryFullName: 'acme/alpha',
    pullRequestId: '9001',
    number: 7,
    title: 'Existing PR still routes',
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

function makeApi(overrides: Partial<DesktopApi> = {}): DesktopApi {
  return {
    listGithubIssues: vi.fn().mockResolvedValue(makeView()),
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

function issueCard(repositoryId: string, issueId: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(
    `[data-issue-key="${repositoryId}:${issueId}"]`,
  );
  if (!element) throw new Error(`Issue card ${repositoryId}:${issueId} is not rendered`);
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
  return screen.getByRole('region', { name: 'Issue 同步诊断' });
}

function forbiddenMutationControl(): void {
  for (const forbidden of [/评论/, /关闭/, /标签/, /指派/, /评审/, /review/i, /修改/, /编辑/, /创建/, /合并/]) {
    expect(screen.queryByRole('button', { name: forbidden })).toBeNull();
    expect(screen.queryByRole('link', { name: forbidden })).toBeNull();
  }
}

describe('GitHub Issue list', () => {
  it('shows loading first, then real Issue fields, raw+Chinese states, freshness and detail links', async () => {
    const pending = deferred<GitHubIssuesView>();
    const listGithubIssues = vi.fn(() => pending.promise);
    const listSources = vi.fn().mockResolvedValue([makeSource()]);
    const api = makeApi({ listGithubIssues, listSources });
    renderAt('/github/issues', api);

    expect(screen.getByText('正在读取 Issue…')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'Issues' })).toBeTruthy();
    expect(screen.getByText('CONNECTIONS / GITHUB / ISSUES')).toBeTruthy();
    expect(screen.getByRole('link', { name: '← 返回 GitHub 仓库列表' }).getAttribute('href')).toBe(
      '/github',
    );
    expect(
      (screen.getByRole('button', { name: '同步 Issues' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(screen.queryByRole('region', { name: 'Issue 同步诊断' })).toBeNull();

    const open = makeIssue();
    const closed = makeIssue({
      repositoryId: '43',
      repositoryFullName: 'acme/beta',
      issueId: '9002',
      number: 7,
      title: 'Closed issue in another repository',
      state: 'CLOSED',
      htmlUrl: 'https://github.com/acme/beta/issues/7',
      authorLogin: null,
      sourceUpdatedAt: null,
      closedAt: T0 - 1_000_000,
      freshness: 'STALE',
      lastConfirmedAt: T0 - 1_900_000,
      lastSyncedAt: T0 - 1_900_000,
    });
    const uncovered = makeIssue({
      issueId: '9003',
      number: 8,
      title: 'Issue not in latest enumeration',
      htmlUrl: 'https://github.com/acme/alpha/issues/8',
      sourceUpdatedAt: T0 - 65_000,
      freshness: 'STALE',
      refreshedInLatest: false,
      lastConfirmedAt: T0 - 1_900_000,
      lastSyncedAt: T0 - 1_900_000,
      missingAt: T0 + 100,
    });
    pending.resolve(
      makeView({
        issues: [open, closed, uncovered],
        latestSync: makeIssueSyncRecord(),
      }),
    );

    expect(await screen.findByRole('heading', { level: 3, name: open.title })).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('正在读取 Issue…')).toBeNull());
    expect(
      (screen.getByRole('button', { name: '同步 Issues' }) as HTMLButtonElement).disabled,
    ).toBe(false);

    const openCard = issueCard('42', '9001');
    const openHeading = within(openCard).getByRole('heading', { level: 3, name: open.title });
    expect(openHeading.querySelector('a')).toBeNull();
    expect(openCard.getAttribute('data-state')).toBe('OPEN');
    expect(within(openCard).getByText('#7')).toBeTruthy();
    expect(within(openCard).getByText('acme/alpha')).toBeTruthy();
    expect(within(openCard).getByText('OPEN')).toBeTruthy();
    expect(within(openCard).getByText('开放')).toBeTruthy();
    expect(within(openCard).getByText('octocat')).toBeTruthy();
    expect(within(openCard).getByText('FRESH')).toBeTruthy();
    expect(within(openCard).getByText('新鲜')).toBeTruthy();
    expect(within(openCard).queryByText('草稿')).toBeNull();
    expect(within(openCard).queryByText('已合并')).toBeNull();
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
    expect(openCard.querySelector('[data-field="closedAt"]')).toBeNull();
    expect(openCard.querySelector('[data-field="draft"]')).toBeNull();
    expect(openCard.querySelector('[data-field="mergedAt"]')).toBeNull();

    expect(
      within(openCard).getByRole('link', { name: /查看 Issue 详情/ }).getAttribute('href'),
    ).toBe('/github/issues/42/9001');
    expect(
      within(openCard).getByRole('link', { name: new RegExp(`查看 Issue 详情：${open.title}.*#7`) }),
    ).toBeTruthy();
    const htmlLink = within(openCard).getByRole('link', { name: '在 GitHub 查看 Issue' });
    expect(htmlLink.getAttribute('href')).toBe('https://github.com/acme/alpha/issues/7');
    expect(htmlLink.getAttribute('target')).toBe('_blank');
    expect(htmlLink.getAttribute('rel')).toContain('noreferrer');

    const closedCard = issueCard('43', '9002');
    expect(closedCard.getAttribute('data-state')).toBe('CLOSED');
    expect(within(closedCard).getByText('#7')).toBeTruthy();
    expect(within(closedCard).getByText('acme/beta')).toBeTruthy();
    expect(within(closedCard).getByText('CLOSED')).toBeTruthy();
    expect(within(closedCard).getByText('已关闭')).toBeTruthy();
    expect(within(closedCard).getByText('未知作者')).toBeTruthy();
    expect(within(closedCard).getByText('STALE')).toBeTruthy();
    expect(within(closedCard).getByText('已过期')).toBeTruthy();
    expect(
      cardField(closedCard, 'lastConfirmedAt').querySelector('time')?.getAttribute('dateTime'),
    ).toBe(isoDateTime(closed.lastConfirmedAt));
    expect(closedCard.querySelector('[data-field="sourceUpdatedAt"]')).toBeNull();
    expect(
      cardField(closedCard, 'closedAt').querySelector('time')?.getAttribute('dateTime'),
    ).toBe(isoDateTime(closed.closedAt as number));
    expect(
      within(closedCard).getByRole('link', { name: /查看 Issue 详情/ }).getAttribute('href'),
    ).toBe('/github/issues/43/9002');

    const uncoveredCard = issueCard('42', '9003');
    expect(uncoveredCard.getAttribute('data-issue-id')).toBe('9003');
    expect(within(uncoveredCard).getByText('#8')).toBeTruthy();
    expect(within(uncoveredCard).getByText('最近一次同步未覆盖')).toBeTruthy();
    expect(
      within(uncoveredCard).getByText('当前 GitHub 列表未返回 · 历史保留'),
    ).toBeTruthy();
    expect(
      cardField(uncoveredCard, 'sourceUpdatedAt').querySelector('time')?.getAttribute('dateTime'),
    ).toBe(isoDateTime(uncovered.sourceUpdatedAt as number));
    expect(uncoveredCard.querySelector('[data-field="closedAt"]')).toBeNull();

    expect(screen.getByText('已同步的 Issue')).toBeTruthy();
    expect(screen.getByText('3 个（本地快照）')).toBeTruthy();
    expect(
      screen
        .getAllByRole('button')
        .filter((button) => !button.classList.contains('theme-toggle'))
        .map((button) => button.textContent),
    ).toEqual(['同步 Issues']);
    forbiddenMutationControl();
    expect(listGithubIssues).toHaveBeenCalledOnce();
    expect(listSources).toHaveBeenCalledOnce();
  });

  it('honestly reports an empty list with a Settings path and no invented Issue stats', async () => {
    const repoRecord = makeIssueSyncRecord({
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
    const listGithubIssues = vi.fn().mockResolvedValue(makeView());
    const api = makeApi({ listGithubIssues, listSources: vi.fn().mockResolvedValue([source]) });
    renderAt('/github/issues', api);

    const emptyTitle = await screen.findByText('还没有同步的 Issue');
    const emptyPanel = emptyTitle.closest('section') as HTMLElement;
    const empty = within(emptyPanel);
    expect(empty.getByText(/Settings → “GitHub 连接 \/ 同步仓库范围”/)).toBeTruthy();
    expect(empty.getByText(/点击“同步 Issues”/)).toBeTruthy();
    const settings = empty.getByRole('link', { name: '前往 Settings 选择同步仓库范围' });
    expect(settings.getAttribute('href')).toBe('/settings');
    expect(screen.queryByText(/个（本地快照）/)).toBeNull();
    expect(screen.queryByRole('heading', { name: '已同步的 Issue' })).toBeNull();

    const panel = diagnostics();
    expect(within(panel).getByText('尚无 Issue 同步记录。')).toBeTruthy();
    expect(within(panel).getByText('尚无 Issue 同步记录，暂无覆盖明细。')).toBeTruthy();
    // A repo-scoped GitHub sync record on the Source is not an Issue sync record.
    expect(within(panel).queryByText('仓库同步失败消息')).toBeNull();
    expect(within(panel).queryByText('GitHub 仓库 · acme/alpha')).toBeNull();
    expect(within(panel).queryByText('FAILED')).toBeNull();
    expect(within(panel).getByText('AVAILABLE')).toBeTruthy();
    expect(within(panel).getByText('可用')).toBeTruthy();
    expect(listGithubIssues).toHaveBeenCalledOnce();
    expect(api.listSources).toHaveBeenCalledOnce();
  });

  it('shows PARTIAL Issue sync gaps, source health and source freshness as separate facts', async () => {
    const gapReason = { code: 'github-server-error', message: GAP_MESSAGE };
    const latestSync = makeIssueSyncRecord({
      result: 'PARTIAL',
      coverage: [
        makeCoverage(),
        makeCoverage({
          scopeKey: 'github_issues:42:page:2',
          scopeLabel: 'GitHub Issue · acme/alpha · 第 2 页',
        }),
        makeCoverage({
          scopeKey: 'github_issues:43:page:1',
          scopeLabel: 'GitHub Issue · acme/beta · 第 1 页',
          refreshed: false,
          confirmedAt: null,
          reason: gapReason,
        }),
      ],
    });
    const repoRecord = makeIssueSyncRecord({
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
    const visible = makeIssue({ title: 'Still in latest' });
    const gapIssue = makeIssue({
      repositoryId: '43',
      repositoryFullName: 'acme/beta',
      issueId: '9100',
      number: 12,
      title: 'Uncovered Issue keeps old confirmation',
      htmlUrl: 'https://github.com/acme/beta/issues/12',
      freshness: 'STALE',
      lastConfirmedAt: T0 - 1_900_000,
      lastSyncedAt: T0 - 1_900_000,
      refreshedInLatest: false,
      missingAt: T0 + 100,
    });
    const api = makeApi({
      listGithubIssues: vi
        .fn()
        .mockResolvedValue(makeView({ issues: [visible, gapIssue], latestSync })),
      listSources: vi.fn().mockResolvedValue([source]),
    });
    renderAt('/github/issues', api);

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

    // Source health is independent from the Issue sync result and never overwritten by it.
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
    // A repo-scoped record (even with a FAILED result/error) is not shown as the Issue sync.
    expect(within(panel).queryByText('FAILED')).toBeNull();
    expect(within(panel).queryByText('仓库同步失败消息')).toBeNull();
    expect(within(panel).queryByText('GitHub 仓库 · acme/beta')).toBeNull();

    const gaps = within(panel).getByRole('region', { name: '最近一次 Issue 同步未覆盖的分页' });
    expect(within(gaps).getByText('未覆盖')).toBeTruthy();
    expect(within(gaps).getByText('GitHub Issue · acme/beta · 第 1 页')).toBeTruthy();
    expect(within(gaps).getByText(GAP_MESSAGE)).toBeTruthy();
    expect(within(gaps).getByText('github-server-error')).toBeTruthy();
    expect(within(gaps).queryByText('GitHub Issue · acme/alpha · 第 1 页')).toBeNull();
    expect(within(gaps).queryByText('GitHub Issue · acme/alpha · 第 2 页')).toBeNull();

    const visibleCard = issueCard('42', '9001');
    expect(within(visibleCard).queryByText('最近一次同步未覆盖')).toBeNull();
    expect(within(visibleCard).queryByText('当前 GitHub 列表未返回 · 历史保留')).toBeNull();

    const gapCard = issueCard('43', '9100');
    expect(within(gapCard).getByRole('heading', { level: 3, name: gapIssue.title })).toBeTruthy();
    expect(within(gapCard).getByText('最近一次同步未覆盖')).toBeTruthy();
    expect(within(gapCard).getByText('当前 GitHub 列表未返回 · 历史保留')).toBeTruthy();
    expect(within(gapCard).getByText('STALE')).toBeTruthy();
    expect(within(gapCard).getByText('已过期')).toBeTruthy();
    expect(
      cardField(gapCard, 'lastConfirmedAt').querySelector('time')?.getAttribute('dateTime'),
    ).toBe(isoDateTime(T0 - 1_900_000));
  });

  it('shows a FAILED Issue sync error and refuses to imply full coverage when coverage is empty', async () => {
    const reason = { code: 'github-rate-limited', message: 'GitHub 请求被限流，请在 120 秒后重试。' };
    const latestSync = makeIssueSyncRecord({ result: 'FAILED', error: reason, coverage: [] });
    const api = makeApi({
      listGithubIssues: vi.fn().mockResolvedValue(makeView({ latestSync })),
      listSources: vi.fn().mockResolvedValue([makeSource()]),
    });
    renderAt('/github/issues', api);

    await screen.findByText('还没有同步的 Issue');
    const panel = diagnostics();
    expect(within(panel).getByText('FAILED')).toBeTruthy();
    expect(within(panel).getByText('失败')).toBeTruthy();
    expect(within(panel).getByText(reason.message)).toBeTruthy();
    expect(within(panel).getByText(reason.code)).toBeTruthy();
    const gaps = within(panel).getByRole('region', { name: '最近一次 Issue 同步未覆盖的分页' });
    expect(
      within(gaps).getByText('最近一次 Issue 同步记录没有覆盖明细（未记录范围）。'),
    ).toBeTruthy();
    expect(within(gaps).queryByText('最近一次 Issue 同步没有未覆盖的分页。')).toBeNull();
    expect(within(gaps).queryByRole('list')).toBeNull();
    expect(within(gaps).queryByText('未覆盖')).toBeNull();
  });

  it('says there are no uncovered pages only when coverage exists and every page refreshed', async () => {
    const latestSync = makeIssueSyncRecord();
    const api = makeApi({
      listGithubIssues: vi
        .fn()
        .mockResolvedValue(makeView({ issues: [makeIssue()], latestSync })),
      listSources: vi.fn().mockResolvedValue([makeSource()]),
    });
    renderAt('/github/issues', api);

    await screen.findByRole('heading', { level: 3, name: 'Add read-only Issue view' });
    const panel = diagnostics();
    expect(within(panel).getByText('共 2 页，已覆盖 2 页，未覆盖 0 页。')).toBeTruthy();
    const gaps = within(panel).getByRole('region', { name: '最近一次 Issue 同步未覆盖的分页' });
    expect(within(gaps).getByText('最近一次 Issue 同步没有未覆盖的分页。')).toBeTruthy();
    expect(within(gaps).queryByRole('list')).toBeNull();
    expect(within(gaps).queryByText('未覆盖')).toBeNull();
  });

  it('shows a real disabled-source notice while preserving the true stored diagnostics', async () => {
    const api = makeApi({
      listGithubIssues: vi.fn().mockResolvedValue(
        makeView({
          issues: [makeIssue({ freshness: 'UNVERIFIED' })],
          latestSync: makeIssueSyncRecord({ id: 'github-issue-sync-disabled' }),
        }),
      ),
      listSources: vi.fn().mockResolvedValue([
        makeSource({
          enabled: false,
          health: { status: 'UNKNOWN', reason: null, checkedAt: null },
          freshness: 'UNVERIFIED',
          lastSuccessAt: null,
        }),
      ]),
    });
    renderAt('/github/issues', api);

    expect(await screen.findByText(/GitHub 来源已停用/)).toBeTruthy();
    const panel = diagnostics();
    expect(within(panel).getByText('UNKNOWN')).toBeTruthy();
    expect(within(panel).getByText('未知')).toBeTruthy();
    expect(within(panel).getByText('UNVERIFIED')).toBeTruthy();
    expect(within(panel).getByText('尚未确认')).toBeTruthy();
    expect(within(panel).getByText('尚无成功确认')).toBeTruthy();
    expect(within(panel).getByText('尚未检查')).toBeTruthy();
    expect(within(panel).getByText('SUCCEEDED')).toBeTruthy();
    expect(within(issueCard('42', '9001')).getByText('UNVERIFIED')).toBeTruthy();
  });

  it('does not show the coverage-gap badge when there is no Issue sync record', async () => {
    const api = makeApi({
      listGithubIssues: vi.fn().mockResolvedValue(
        makeView({ issues: [makeIssue({ refreshedInLatest: false })], latestSync: null }),
      ),
      listSources: vi.fn().mockResolvedValue([makeSource()]),
    });
    renderAt('/github/issues', api);

    await screen.findByRole('heading', { level: 3, name: 'Add read-only Issue view' });
    expect(within(issueCard('42', '9001')).queryByText('最近一次同步未覆盖')).toBeNull();
    const panel = diagnostics();
    expect(within(panel).getByText('尚无 Issue 同步记录。')).toBeTruthy();
    expect(within(panel).getByText('尚无 Issue 同步记录，暂无覆盖明细。')).toBeTruthy();
  });
});

describe('GitHub Issue list errors', () => {
  it('shows the real list load error and recovers on explicit retry', async () => {
    const message = '本地数据库暂时不可用。';
    const listGithubIssues = vi
      .fn()
      .mockRejectedValueOnce(new Error(message))
      .mockResolvedValueOnce(
        makeView({ issues: [makeIssue()], latestSync: makeIssueSyncRecord() }),
      );
    const api = makeApi({
      listGithubIssues,
      listSources: vi.fn().mockResolvedValue([makeSource()]),
    });
    renderAt('/github/issues', api);

    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain(message);
    expect(screen.getByText('无法读取 Issue')).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 3, name: 'Add read-only Issue view' })).toBeNull();
    expect(listGithubIssues).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole('button', { name: '重试' }));

    expect(await screen.findByRole('heading', { level: 3, name: 'Add read-only Issue view' })).toBeTruthy();
    expect(listGithubIssues).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(message)).toBeNull();
    expect(screen.queryByText('无法读取 Issue')).toBeNull();
    expect(within(issueCard('42', '9001')).getByText('OPEN')).toBeTruthy();
  });

  it('keeps the Issue list and Issue sync diagnostics visible with an inline alert when source status fails', async () => {
    const message = '来源状态暂时不可用。';
    const gapReason = { code: 'github-server-error', message: GAP_MESSAGE };
    const latestSync = makeIssueSyncRecord({
      result: 'PARTIAL',
      coverage: [
        makeCoverage(),
        makeCoverage({
          scopeKey: 'github_issues:42:page:2',
          scopeLabel: 'GitHub Issue · acme/alpha · 第 2 页',
          refreshed: false,
          confirmedAt: null,
          reason: gapReason,
        }),
      ],
    });
    const api = makeApi({
      listGithubIssues: vi
        .fn()
        .mockResolvedValue(makeView({ issues: [makeIssue()], latestSync })),
      listSources: vi.fn().mockRejectedValue(new Error(message)),
    });
    renderAt('/github/issues', api);

    expect(await screen.findByRole('heading', { level: 3, name: 'Add read-only Issue view' })).toBeTruthy();
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('无法读取 GitHub 来源状态：');
    expect(alert.textContent).toContain(message);
    expect(within(issueCard('42', '9001')).getByText('Add read-only Issue view')).toBeTruthy();

    // The Issue sync record is independent from the unreadable Source diagnostics.
    const panel = diagnostics();
    expect(within(panel).getByText('PARTIAL')).toBeTruthy();
    expect(within(panel).getByText('部分完成')).toBeTruthy();
    expect(within(panel).getByText('GitHub Issue · acme/alpha · 第 2 页')).toBeTruthy();
    expect(within(panel).getByText(GAP_MESSAGE)).toBeTruthy();
    expect(within(panel).getByText('github-server-error')).toBeTruthy();
    expect(document.querySelector('[data-health]')).toBeNull();
    expect(document.querySelector('[data-freshness]')).toBeNull();
    expect(screen.queryByText('AVAILABLE')).toBeNull();
    expect(screen.getByRole('button', { name: '重试读取来源' })).toBeTruthy();
  });

  it('shows an honest missing-source notice without inventing health or freshness', async () => {
    const api = makeApi({
      listGithubIssues: vi.fn().mockResolvedValue(
        makeView({
          issues: [makeIssue({ freshness: 'UNVERIFIED' })],
          latestSync: makeIssueSyncRecord(),
        }),
      ),
      listSources: vi.fn().mockResolvedValue([]),
    });
    renderAt('/github/issues', api);

    await screen.findByRole('heading', { level: 3, name: 'Add read-only Issue view' });
    expect(await screen.findByText(/GitHub 来源尚未初始化或尚未连接/)).toBeTruthy();
    expect(screen.getByText(/Settings → GitHub 连接并选择仓库/)).toBeTruthy();
    expect(document.querySelector('[data-health]')).toBeNull();
    expect(document.querySelector('[data-freshness]')).toBeNull();
    expect(screen.queryByText('AVAILABLE')).toBeNull();
    expect(screen.queryByText('FRESH')).toBeNull();
    expect(within(issueCard('42', '9001')).getByText('UNVERIFIED')).toBeTruthy();
    expect(within(issueCard('42', '9001')).getByText('尚未确认')).toBeTruthy();
  });
});

describe('GitHub Issue sync', () => {
  it('disables sync while busy, applies the returned view/source and reports zero failures', async () => {
    const before = makeIssue({ title: 'Before sync' });
    const after = makeIssue({ issueId: '9002', number: 9, title: 'After sync' });
    const pending = deferred<GitHubIssueSyncOutcome>();
    const syncGithubIssues = vi.fn(() => pending.promise);
    const listGithubIssues = vi.fn().mockResolvedValue(
      makeView({ issues: [before], latestSync: makeIssueSyncRecord() }),
    );
    const listSources = vi.fn().mockResolvedValue([makeSource()]);
    const api = makeApi({ listGithubIssues, listSources, syncGithubIssues });
    renderAt('/github/issues', api);

    await screen.findByRole('heading', { level: 3, name: before.title });
    fireEvent.click(screen.getByRole('button', { name: '同步 Issues' }));
    await waitFor(() => expect(syncGithubIssues).toHaveBeenCalledOnce());
    const busyButton = screen.getByRole('button', { name: '正在同步…' }) as HTMLButtonElement;
    expect(busyButton.disabled).toBe(true);
    fireEvent.click(busyButton);
    expect(syncGithubIssues).toHaveBeenCalledOnce();

    const sourceAfter = makeSource({
      health: { status: 'AVAILABLE', reason: null, checkedAt: T0 + 5_000 },
      freshness: 'FRESH',
      lastSuccessAt: T0 + 5_000,
    });
    pending.resolve({
      source: sourceAfter,
      view: makeView({
        issues: [after],
        latestSync: makeIssueSyncRecord({ id: 'github-issue-sync-2' }),
      }),
      refreshedPages: 2,
      failedPages: 0,
    });

    const notice = await screen.findByText('已刷新 2 页 Issues。');
    expect(notice.getAttribute('role')).toBe('status');
    expect(await screen.findByRole('heading', { level: 3, name: after.title })).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 3, name: before.title })).toBeNull();
    expect(within(issueCard('42', '9002')).getByText('OPEN')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '正在同步…' })).toBeNull();
    expect(
      (screen.getByRole('button', { name: '同步 Issues' }) as HTMLButtonElement).disabled,
    ).toBe(false);
    expect(within(diagnostics()).getByText('SUCCEEDED')).toBeTruthy();
    expect(within(diagnostics()).getByText('完整成功')).toBeTruthy();

    expect(syncGithubIssues).toHaveBeenCalledOnce();
    expect(listGithubIssues).toHaveBeenCalledOnce();
    expect(listSources).toHaveBeenCalledOnce();
  });

  it('reports a partial outcome with refreshed and failed page counts', async () => {
    const gapReason = { code: 'github-server-error', message: GAP_MESSAGE };
    const lastSyncAfter = makeIssueSyncRecord({
      id: 'github-issue-sync-2',
      result: 'PARTIAL',
      coverage: [
        makeCoverage(),
        makeCoverage({
          scopeKey: 'github_issues:42:page:2',
          scopeLabel: 'GitHub Issue · acme/alpha · 第 2 页',
          refreshed: false,
          confirmedAt: null,
          reason: gapReason,
        }),
      ],
    });
    const syncGithubIssues = vi.fn().mockResolvedValue({
      source: makeSource({ latestSync: lastSyncAfter, history: [lastSyncAfter] }),
      view: makeView({
        issues: [
          makeIssue({ title: 'Covered Issue', refreshedInLatest: true }),
          makeIssue({
            issueId: '9002',
            number: 9,
            title: 'Uncovered Issue',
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
      listGithubIssues: vi.fn().mockResolvedValue(
        makeView({ issues: [makeIssue({ title: 'Old Issue' })], latestSync: makeIssueSyncRecord() }),
      ),
      listSources: vi.fn().mockResolvedValue([makeSource()]),
      syncGithubIssues,
    });
    renderAt('/github/issues', api);

    await screen.findByRole('heading', { level: 3, name: 'Old Issue' });
    fireEvent.click(screen.getByRole('button', { name: '同步 Issues' }));

    expect(await screen.findByText('已刷新 1 页 Issues，2 页未覆盖。')).toBeTruthy();
    await screen.findByRole('heading', { level: 3, name: 'Uncovered Issue' });
    expect(screen.queryByRole('heading', { level: 3, name: 'Old Issue' })).toBeNull();
    expect(within(issueCard('42', '9001')).queryByText('最近一次同步未覆盖')).toBeNull();
    expect(within(issueCard('42', '9002')).getByText('最近一次同步未覆盖')).toBeTruthy();
    expect(within(diagnostics()).getByText('PARTIAL')).toBeTruthy();
    expect(within(diagnostics()).getByText('部分完成')).toBeTruthy();
    expect(within(diagnostics()).getByText(GAP_MESSAGE)).toBeTruthy();
    expect(within(diagnostics()).getByText('github-server-error')).toBeTruthy();
    expect(screen.getByRole('button', { name: '同步 Issues' })).toBeTruthy();
  });

  it('shows the real sync error, keeps old data and performs exactly one bounded reload of list and sources', async () => {
    const healthReason = {
      code: 'github-authorization-revoked',
      message: 'GitHub 健康检查确认授权不可用。',
    };
    const issue = makeIssue({ title: 'Old visible Issue' });
    const listGithubIssues = vi.fn().mockResolvedValue(
      makeView({ issues: [issue], latestSync: makeIssueSyncRecord() }),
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
    const syncGithubIssues = vi.fn().mockRejectedValue(SYNC_ERROR);
    const api = makeApi({ listGithubIssues, listSources, syncGithubIssues });
    renderAt('/github/issues', api);

    await screen.findByRole('heading', { level: 3, name: issue.title });
    fireEvent.click(screen.getByRole('button', { name: '同步 Issues' }));

    expect(await screen.findByText(SYNC_ERROR.message)).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain(SYNC_ERROR.message);

    await waitFor(() => expect(listGithubIssues).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(listSources).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: '同步 Issues' }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );

    expect(within(issueCard('42', '9001')).getByRole('heading', { level: 3, name: issue.title })).toBeTruthy();
    const panel = diagnostics();
    expect(panel.getAttribute('data-health')).toBe('PERMISSION_DENIED');
    expect(within(panel).getByText('权限被拒绝')).toBeTruthy();
    expect(within(panel).getByText('GitHub 健康检查确认授权不可用。')).toBeTruthy();
    expect(panel.getAttribute('data-freshness')).toBe('STALE');

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(syncGithubIssues).toHaveBeenCalledOnce();
    expect(listGithubIssues).toHaveBeenCalledTimes(2);
    expect(listSources).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: '同步 Issues' })).toBeTruthy();
  });
});

describe('GitHub Issue state guards', () => {
  it('keeps a newer sync outcome when an older pending list request resolves last', async () => {
    const pendingList = deferred<GitHubIssuesView>();
    const listGithubIssues = vi.fn(() => pendingList.promise);
    const listSources = vi.fn().mockResolvedValue([makeSource()]);
    const pendingSync = deferred<GitHubIssueSyncOutcome>();
    const syncGithubIssues = vi.fn(() => pendingSync.promise);
    const api = makeApi({ listGithubIssues, listSources, syncGithubIssues });
    const { result } = renderHook(() => useGithubIssues(api));

    expect(result.current.loading).toBe(true);
    expect(result.current.view).toBeNull();

    // The page disables sync while loading; the generation guard also protects programmatic callers.
    let syncing!: Promise<void>;
    act(() => {
      syncing = result.current.sync();
    });
    expect(result.current.busy).toBe(true);

    const syncedView = makeView({
      issues: [makeIssue({ title: 'Synced winner' })],
      latestSync: makeIssueSyncRecord({ id: 'github-issue-sync-2' }),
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
    expect(result.current.notice).toBe('已刷新 1 页 Issues。');
    expect(result.current.loading).toBe(false);
    expect(result.current.busy).toBe(false);

    // The older initial list resolves last and must never overwrite the sync outcome.
    await act(async () => {
      pendingList.resolve(
        makeView({
          issues: [makeIssue({ issueId: '1', title: 'Stale initial loser' })],
          latestSync: makeIssueSyncRecord({ id: 'stale-sync' }),
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(result.current.view).toEqual(syncedView);
    expect(result.current.notice).toBe('已刷新 1 页 Issues。');
    expect(result.current.loadError).toBeNull();
    expect(result.current.loading).toBe(false);
  });

  it('ignores reloads while sync owns state and keeps the bounded error reload over a stale initial load', async () => {
    const pendingInitialList = deferred<GitHubIssuesView>();
    const reloadedView = makeView({
      issues: [makeIssue({ title: 'Reloaded after error' })],
      latestSync: makeIssueSyncRecord({ id: 'github-issue-sync-reload' }),
    });
    const listGithubIssues = vi
      .fn()
      .mockReturnValueOnce(pendingInitialList.promise)
      .mockResolvedValueOnce(reloadedView);
    const listSources = vi.fn().mockResolvedValue([makeSource()]);
    const pendingSync = deferred<GitHubIssueSyncOutcome>();
    const syncGithubIssues = vi.fn(() => pendingSync.promise);
    const api = makeApi({ listGithubIssues, listSources, syncGithubIssues });
    const { result } = renderHook(() => useGithubIssues(api));
    expect(result.current.loading).toBe(true);
    expect(listGithubIssues).toHaveBeenCalledOnce();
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
    expect(listGithubIssues).toHaveBeenCalledOnce();
    expect(listSources).toHaveBeenCalledOnce();

    await act(async () => {
      pendingSync.reject(SYNC_ERROR);
      await syncing;
    });
    expect(result.current.actionError).toBe(SYNC_ERROR.message);
    expect(result.current.view).toEqual(reloadedView);
    expect(result.current.loading).toBe(false);
    expect(result.current.busy).toBe(false);
    expect(syncGithubIssues).toHaveBeenCalledOnce();
    expect(listGithubIssues).toHaveBeenCalledTimes(2);
    expect(listSources).toHaveBeenCalledTimes(2);

    // The initial list request from before the sync resolves last and must be ignored.
    await act(async () => {
      pendingInitialList.resolve(
        makeView({ issues: [makeIssue({ title: 'Stale initial loser' })], latestSync: null }),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(result.current.view).toEqual(reloadedView);
    expect(result.current.actionError).toBe(SYNC_ERROR.message);
    expect(result.current.loading).toBe(false);

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(syncGithubIssues).toHaveBeenCalledOnce();
    expect(listGithubIssues).toHaveBeenCalledTimes(2);
    expect(listSources).toHaveBeenCalledTimes(2);
  });
});

describe('GitHub Issue detail', () => {
  it('shows loading first, then every real field, stable identity, labelled metadata times and read-only links', async () => {
    const pending = deferred<GitHubIssue>();
    const getGithubIssue = vi.fn(() => pending.promise);
    const listSources = vi.fn().mockResolvedValue([makeSource()]);
    const api = makeApi({ getGithubIssue, listSources });
    renderAt('/github/issues/42/9001', api);

    expect(screen.getByText('正在读取 Issue 详情…')).toBeTruthy();
    expect(
      screen.getByRole('link', { name: '← 返回 Issue 列表' }).getAttribute('href'),
    ).toBe('/github/issues');

    const issue = makeIssue({
      state: 'OPEN',
      authorLogin: 'octocat',
      sourceCreatedAt: T0 - 80_000,
      sourceUpdatedAt: T0 - 70_000,
      closedAt: null,
      missingAt: null,
      refreshedInLatest: true,
    });
    pending.resolve(issue);

    expect(await screen.findByRole('heading', { level: 1, name: issue.title })).toBeTruthy();
    expect(getGithubIssue).toHaveBeenCalledWith('42', '9001');

    expect(
      within(detailField('repositoryFullName')).getByRole('link', { name: 'acme/alpha' }).getAttribute('href'),
    ).toBe('/github/42');
    expect(within(detailField('repositoryId')).getByText('42')).toBeTruthy();
    expect(detailField('repositoryId').textContent).toContain('稳定身份');
    expect(within(detailField('issueId')).getByText('9001')).toBeTruthy();
    expect(detailField('issueId').textContent).toContain('稳定身份');
    expect(within(detailField('number')).getByText('#7')).toBeTruthy();
    expect(detailField('number').textContent).toContain('仅在所属仓库内唯一');
    expect(within(detailField('title')).getByText(issue.title)).toBeTruthy();
    expect(within(detailField('state')).getByText('OPEN')).toBeTruthy();
    expect(within(detailField('state')).getByText('开放')).toBeTruthy();

    const htmlLink = within(detailField('htmlUrl')).getByRole('link', { name: issue.htmlUrl });
    expect(htmlLink.getAttribute('href')).toBe(issue.htmlUrl);
    expect(htmlLink.getAttribute('target')).toBe('_blank');
    expect(htmlLink.getAttribute('rel')).toContain('noreferrer');
    expect(within(detailField('authorLogin')).getByText('octocat')).toBeTruthy();

    const times = [
      ['sourceCreatedAt', issue.sourceCreatedAt],
      ['sourceUpdatedAt', issue.sourceUpdatedAt],
      ['firstSeenAt', issue.firstSeenAt],
      ['lastSyncedAt', issue.lastSyncedAt],
      ['lastConfirmedAt', issue.lastConfirmedAt],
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

    // closedAt is nullable: null is shown honestly as 未提供, never as an invented time.
    expect(within(detailField('closedAt')).getByText('未提供')).toBeTruthy();
    expect(detailField('closedAt').querySelector('time')).toBeNull();

    expect(within(detailField('freshness')).getByText('FRESH')).toBeTruthy();
    expect(within(detailField('freshness')).getByText('新鲜')).toBeTruthy();
    expect(within(detailField('refreshedInLatest')).getByText('已确认')).toBeTruthy();
    expect(detailField('refreshedInLatest').textContent).toContain('最近一次 Issue 同步');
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

    // PR-specific and unsupported data is never invented or displayed as Issue fields.
    for (const unsupported of [
      'draft',
      'mergedAt',
      'pullRequestId',
      'headBranch',
      'baseBranch',
      'headRef',
      'baseRef',
      'reviewDecision',
      'checks',
      'labels',
    ]) {
      expect(document.querySelector(`[data-field="${unsupported}"]`)).toBeNull();
    }

    const detailPage = document.querySelector<HTMLElement>('.github-issue-detail-page');
    expect(detailPage).not.toBeNull();
    const detail = within(detailPage as HTMLElement);
    expect(
      detail.queryAllByRole('button').filter((button) => !button.classList.contains('theme-toggle')),
    ).toHaveLength(0);
    forbiddenMutationControl();
    expect(detail.getByRole('link', { name: '查看所属 GitHub 仓库' }).getAttribute('href')).toBe(
      '/github/42',
    );
    expect(detail.getByRole('link', { name: '在 GitHub 查看 Issue' }).getAttribute('href')).toBe(
      issue.htmlUrl,
    );
    expect(detail.getByRole('link', { name: '← 返回 Issue 列表' }).getAttribute('href')).toBe(
      '/github/issues',
    );
  });

  it('keeps unknown optional fields honest, marks missing history and reports an uncovered latest sync', async () => {
    const issue = makeIssue({
      state: 'CLOSED',
      authorLogin: null,
      sourceCreatedAt: null,
      sourceUpdatedAt: null,
      closedAt: null,
      freshness: 'UNVERIFIED',
      refreshedInLatest: false,
      missingAt: T0 + 100,
    });
    const api = makeApi({
      getGithubIssue: vi.fn().mockResolvedValue(issue),
      listSources: vi.fn().mockResolvedValue([]),
    });
    renderAt('/github/issues/42/9001', api);

    expect(await screen.findByRole('heading', { level: 1, name: issue.title })).toBeTruthy();
    expect(within(detailField('state')).getByText('CLOSED')).toBeTruthy();
    expect(within(detailField('state')).getByText('已关闭')).toBeTruthy();
    expect(within(detailField('authorLogin')).getByText('未提供')).toBeTruthy();
    for (const name of ['sourceCreatedAt', 'sourceUpdatedAt', 'closedAt']) {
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
    expect(missing.textContent).toContain('当前 GitHub 列表未返回该 Issue · 历史快照保留');
    expect(missing.textContent).not.toContain('未标记缺失');

    // Only the real, non-null times become <time> elements.
    const realTimes = [
      ['firstSeenAt', issue.firstSeenAt],
      ['lastSyncedAt', issue.lastSyncedAt],
      ['lastConfirmedAt', issue.lastConfirmedAt],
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

  it('does not claim a null missingAt means GitHub currently returns the Issue when the latest sync did not cover it', async () => {
    const issue = makeIssue({
      missingAt: null,
      refreshedInLatest: false,
      freshness: 'STALE',
    });
    const api = makeApi({
      getGithubIssue: vi.fn().mockResolvedValue(issue),
      listSources: vi.fn().mockResolvedValue([]),
    });
    renderAt('/github/issues/42/9001', api);

    expect(await screen.findByRole('heading', { level: 1, name: issue.title })).toBeTruthy();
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
      code: 'github-issue-not-found',
      message: '找不到这个已同步的 GitHub Issue。',
    };
    const getGithubIssue = vi
      .fn()
      .mockRejectedValueOnce(notFound)
      .mockResolvedValueOnce(makeIssue({ title: 'Found after retry', issueId: '9999' }));
    const listSources = vi.fn().mockResolvedValue([makeSource()]);
    const api = makeApi({ getGithubIssue, listSources });
    renderAt('/github/issues/42/9999', api);

    expect(await screen.findByText(notFound.message)).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain(notFound.message);
    expect(screen.getByText('无法读取 Issue 详情')).toBeTruthy();
    expect(getGithubIssue).toHaveBeenCalledWith('42', '9999');
    expect(screen.queryByRole('heading', { level: 1, name: 'Found after retry' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '重试' }));

    expect(await screen.findByRole('heading', { level: 1, name: 'Found after retry' })).toBeTruthy();
    expect(getGithubIssue).toHaveBeenCalledTimes(2);
    expect(getGithubIssue).toHaveBeenLastCalledWith('42', '9999');
    expect(screen.queryByText(notFound.message)).toBeNull();
    expect(within(detailField('repositoryId')).getByText('42')).toBeTruthy();
    expect(within(detailField('issueId')).getByText('9999')).toBeTruthy();
  });

  it('never renders a stale Issue when the route ids change while the first request is pending', async () => {
    const first = deferred<GitHubIssue>();
    const second = deferred<GitHubIssue>();
    const getGithubIssue = vi.fn((repositoryId: string, issueId: string) =>
      repositoryId === '42' && issueId === '9001' ? first.promise : second.promise,
    );
    const api = makeApi({
      getGithubIssue,
      listSources: vi.fn().mockResolvedValue([]),
    });
    const router = createMemoryRouter(
      [{ path: '/github/issues/:repositoryId/:issueId', element: <GitHubIssueDetailPage api={api} /> }],
      { initialEntries: ['/github/issues/42/9001'] },
    );
    render(<RouterProvider router={router} />);

    expect(screen.getByText('正在读取 Issue 详情…')).toBeTruthy();
    expect(getGithubIssue).toHaveBeenCalledWith('42', '9001');

    await act(async () => {
      await router.navigate('/github/issues/43/9002');
    });
    expect(getGithubIssue).toHaveBeenCalledWith('43', '9002');

    const beta = makeIssue({
      repositoryId: '43',
      repositoryFullName: 'acme/beta',
      issueId: '9002',
      number: 8,
      title: 'Second Issue wins',
      htmlUrl: 'https://github.com/acme/beta/issues/8',
    });
    await act(async () => {
      second.resolve(beta);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(await screen.findByRole('heading', { level: 1, name: beta.title })).toBeTruthy();
    expect(within(detailField('issueId')).getByText('9002')).toBeTruthy();
    expect(within(detailField('repositoryFullName')).getByText('acme/beta')).toBeTruthy();

    // The previous route's response resolves last and must never show its stale Issue.
    await act(async () => {
      first.resolve(makeIssue({ title: 'First Issue loser' }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.getByRole('heading', { level: 1, name: beta.title })).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 1, name: 'First Issue loser' })).toBeNull();
    expect(screen.queryByText('acme/alpha')).toBeNull();
    expect(within(detailField('issueId')).getByText('9002')).toBeTruthy();
    expect(getGithubIssue).toHaveBeenCalledTimes(2);
  });

  it('keeps the detail visible with an inline alert when GitHub source diagnostics fail', async () => {
    const message = '来源状态暂时不可用。';
    const api = makeApi({
      getGithubIssue: vi.fn().mockResolvedValue(makeIssue()),
      listSources: vi.fn().mockRejectedValue(new Error(message)),
    });
    renderAt('/github/issues/42/9001', api);

    expect(await screen.findByRole('heading', { level: 1, name: 'Add read-only Issue view' })).toBeTruthy();
    expect(within(detailField('repositoryId')).getByText('42')).toBeTruthy();
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('无法读取 GitHub 来源状态：');
    expect(alert.textContent).toContain(message);
    expect(within(detailField('title')).getByText('Add read-only Issue view')).toBeTruthy();
    expect(document.querySelector('.github-detail-source-health')).toBeNull();
  });
});

describe('GitHub Issue routes and navigation', () => {
  it('routes /github/issues to the Issue list (not repo detail), keeps /github/:repositoryId working', async () => {
    const getGithubRepo = vi.fn().mockResolvedValue(makeRepo());
    const listGithubIssues = vi.fn().mockResolvedValue(
      makeView({ issues: [makeIssue()], latestSync: makeIssueSyncRecord() }),
    );
    const api = makeApi({
      getGithubRepo,
      listGithubRepos: vi.fn().mockResolvedValue([]),
      listGithubIssues,
      listSources: vi.fn().mockResolvedValue([makeSource()]),
    });
    const first = renderAt('/github/issues', api);

    expect(await screen.findByRole('heading', { level: 1, name: 'Issues' })).toBeTruthy();
    expect(await screen.findByRole('heading', { level: 3, name: 'Add read-only Issue view' })).toBeTruthy();
    expect(getGithubRepo).not.toHaveBeenCalled();
    expect(first.api.listGithubIssues).toHaveBeenCalledOnce();
    expect(screen.queryByRole('heading', { level: 1, name: 'GitHub 仓库详情' })).toBeNull();
    const nav = screen.getByRole('navigation', { name: '主导航' });
    expect(within(nav).getByRole('link', { name: 'GitHub' }).getAttribute('aria-current')).toBe('page');
    expect(within(nav).getByRole('link', { name: 'Settings' }).getAttribute('aria-current')).toBeNull();

    // Unmount before visiting the repository route so links from the list do not collide.
    first.unmount();

    const repoApi = makeApi({
      getGithubRepo,
      listSources: vi.fn().mockResolvedValue([makeSource()]),
    });
    renderAt('/github/42', repoApi);
    expect(await screen.findByRole('heading', { level: 1, name: 'acme/alpha' })).toBeTruthy();
    expect(getGithubRepo).toHaveBeenCalledWith('42');
  });

  it('routes the Issue detail path with stable IDs and keeps the GitHub navigation item active', async () => {
    const getGithubIssue = vi.fn().mockResolvedValue(makeIssue());
    const getGithubRepo = vi.fn();
    const api = makeApi({
      getGithubIssue,
      getGithubRepo,
      listSources: vi.fn().mockResolvedValue([makeSource()]),
    });
    renderAt('/github/issues/42/9001', api);

    expect(await screen.findByRole('heading', { level: 1, name: 'Add read-only Issue view' })).toBeTruthy();
    expect(getGithubIssue).toHaveBeenCalledWith('42', '9001');
    expect(getGithubRepo).not.toHaveBeenCalled();
    const nav = screen.getByRole('navigation', { name: '主导航' });
    expect(within(nav).getByRole('link', { name: 'GitHub' }).getAttribute('aria-current')).toBe('page');
    expect(within(nav).getByRole('link', { name: 'Projects' }).getAttribute('aria-current')).toBeNull();
    expect(within(nav).getByRole('link', { name: 'Settings' }).getAttribute('aria-current')).toBeNull();
  });

  it('offers both 全部 Pull Requests and 全部 Issues links on the GitHub page, preserving existing behavior', async () => {
    const api = makeApi({
      listGithubRepos: vi.fn().mockResolvedValue([]),
      listGithubIssues: vi.fn().mockResolvedValue(
        makeView({ issues: [makeIssue()], latestSync: makeIssueSyncRecord() }),
      ),
      listSources: vi.fn().mockResolvedValue([makeSource()]),
    });
    renderAt('/github', api);

    expect(await screen.findByRole('heading', { level: 1, name: 'GitHub' })).toBeTruthy();
    const prLink = await screen.findByRole('link', { name: '全部 Pull Requests' });
    expect(prLink.getAttribute('href')).toBe('/github/pull-requests');
    expect(prLink.className).toContain('quiet-link');
    const issueLink = screen.getByRole('link', { name: '全部 Issues' });
    expect(issueLink.getAttribute('href')).toBe('/github/issues');
    expect(issueLink.className).toContain('quiet-link');
    // Existing GitHub page behaviour stays intact alongside the new link.
    expect(screen.getByRole('button', { name: '同步仓库' })).toBeTruthy();

    fireEvent.click(issueLink);
    expect(await screen.findByRole('heading', { level: 1, name: 'Issues' })).toBeTruthy();
    expect(await screen.findByRole('heading', { level: 3, name: 'Add read-only Issue view' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'GitHub' }).getAttribute('aria-current')).toBe('page');
  });

  it('keeps the existing PR list and detail routes working next to Issue routes', async () => {
    const pr = makePr();
    const getGithubPullRequest = vi.fn().mockResolvedValue(pr);
    const api = makeApi({
      listGithubPullRequests: vi.fn().mockResolvedValue({ pullRequests: [], latestSync: null }),
      getGithubPullRequest,
      listSources: vi.fn().mockResolvedValue([makeSource()]),
    });
    const first = renderAt('/github/pull-requests', api);
    expect(await screen.findByRole('heading', { level: 1, name: 'Pull Requests' })).toBeTruthy();
    first.unmount();

    renderAt('/github/pull-requests/42/9001', api);
    expect(await screen.findByRole('heading', { level: 1, name: pr.title })).toBeTruthy();
    expect(getGithubPullRequest).toHaveBeenCalledWith('42', '9001');
    expect(screen.getByRole('link', { name: '← 返回 Pull Request 列表' }).getAttribute('href')).toBe(
      '/github/pull-requests',
    );
  });
});
