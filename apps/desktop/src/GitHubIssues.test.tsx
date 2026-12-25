import {
  act,
  cleanup,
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
  GitHubIssueSyncOutcome,
  GitHubIssuesView,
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
    labels: ['bug', 'docs'],
    assignees: ['alice'],
    milestoneTitle: 'v1.0',
    commentsCount: 3,
    body: 'Issue body from GitHub',
    detailsSyncedAt: T0 - 20_000,
    comments: null,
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
  if (!element) throw new Error(`Issue row ${repositoryId}:${issueId} is not rendered`);
  return element;
}

function detailField(name: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(`[data-field="${name}"]`);
  if (!element) throw new Error(`detail field ${name} is not rendered`);
  return element;
}

/** Opens the diagnostics drawer, grabs its content, then closes via Escape. */
function diagnostics(): HTMLElement {
  fireEvent.click(screen.getByRole('button', { name: '同步记录与诊断' }));
  const dialog = screen.getByRole('dialog', { name: 'Issue 同步记录与诊断' });
  const panel = within(dialog).getByRole('region', { name: 'Issue 同步诊断' });
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  return panel;
}

function forbiddenMutationControl(): void {
  for (const forbidden of [/评论/, /关闭/, /标签/, /指派/, /评审/, /review/i, /修改/, /编辑/, /创建/, /合并/]) {
    expect(screen.queryByRole('button', { name: forbidden })).toBeNull();
    expect(screen.queryByRole('link', { name: forbidden })).toBeNull();
  }
}

describe('GitHub Issue list', () => {
  it('shows compact Issue rows with business fields, no invented data and no write controls', async () => {
    const pending = deferred<GitHubIssuesView>();
    const listGithubIssues = vi.fn(() => pending.promise);
    const listSources = vi.fn().mockResolvedValue([makeSource()]);
    const api = makeApi({ listGithubIssues, listSources });
    renderAt('/github/issues', api);

    expect(screen.getByText('正在读取 Issue…')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'Issues' })).toBeTruthy();
    expect(screen.getByRole('link', { name: '← 返回 GitHub 仓库列表' }).getAttribute('href')).toBe('/github');
    expect((screen.getByRole('button', { name: '同步 Issues' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('button', { name: '同步记录与诊断' })).toBeTruthy();
    // Full diagnostics are not part of the list body until the drawer is opened.
    expect(screen.queryByRole('region', { name: 'Issue 同步诊断' })).toBeNull();

    const open = makeIssue();
    const closed = makeIssue({
      repositoryId: '43',
      repositoryFullName: 'acme/beta',
      issueId: '9002',
      number: 8,
      title: 'Closed issue in another repository',
      state: 'CLOSED',
      htmlUrl: 'https://github.com/acme/beta/issues/8',
      authorLogin: null,
      sourceUpdatedAt: null,
      closedAt: T0 - 1_000_000,
      freshness: 'STALE',
      lastConfirmedAt: T0 - 1_900_000,
      lastSyncedAt: T0 - 1_900_000,
    });
    const uncovered = makeIssue({
      issueId: '9003',
      number: 9,
      title: 'Issue not in latest enumeration',
      htmlUrl: 'https://github.com/acme/alpha/issues/9',
      sourceUpdatedAt: T0 - 65_000,
      freshness: 'STALE',
      refreshedInLatest: false,
      lastConfirmedAt: T0 - 1_900_000,
      lastSyncedAt: T0 - 1_900_000,
      missingAt: T0 + 100,
    });
    pending.resolve(makeView({ issues: [open, closed, uncovered], latestSync: makeIssueSyncRecord() }));

    expect(await screen.findByRole('heading', { level: 3, name: open.title })).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('正在读取 Issue…')).toBeNull());
    expect((screen.getByRole('button', { name: '同步 Issues' }) as HTMLButtonElement).disabled).toBe(false);

    const openRow = issueCard('42', '9001');
    expect(openRow.getAttribute('data-state')).toBe('OPEN');
    expect(within(openRow).getByText('Open')).toBeTruthy();
    expect(within(openRow).getByText('#7')).toBeTruthy();
    expect(within(openRow).getByText('bug')).toBeTruthy();
    expect(within(openRow).getByText('docs')).toBeTruthy();
    expect(within(openRow).getByText('@octocat')).toBeTruthy();
    expect(within(openRow).getByText('Assignee @alice')).toBeTruthy();
    expect(within(openRow).getByText('评论 3')).toBeTruthy();
    expect(within(openRow).getByText('acme/alpha')).toBeTruthy();
    expect(within(openRow).queryByText('最近一次同步未覆盖')).toBeNull();
    expect(within(openRow).queryByText('当前 GitHub 列表未返回 · 历史保留')).toBeNull();
    expect(within(openRow).getByRole('link', { name: 'Issue #7' }).getAttribute('href')).toBe(
      '/github/issues/42/9001',
    );
    expect(within(openRow).getByRole('link', { name: open.title }).getAttribute('href')).toBe(
      '/github/issues/42/9001',
    );
    const updated = openRow.querySelector('time');
    expect(updated?.getAttribute('dateTime')).toBe(isoDateTime(open.sourceUpdatedAt as number));

    const closedRow = issueCard('43', '9002');
    expect(closedRow.getAttribute('data-state')).toBe('CLOSED');
    expect(within(closedRow).getByText('Closed')).toBeTruthy();
    expect(within(closedRow).getByText('作者未提供')).toBeTruthy();
    expect(within(closedRow).getByText('更新时间未提供')).toBeTruthy();
    expect(within(closedRow).getByText('acme/beta')).toBeTruthy();

    const uncoveredRow = issueCard('42', '9003');
    expect(within(uncoveredRow).getByText('最近一次同步未覆盖')).toBeTruthy();
    expect(within(uncoveredRow).getByText('当前 GitHub 列表未返回 · 历史保留')).toBeTruthy();
    expect(within(uncoveredRow).queryByText('评论 3')).toBeTruthy();

    expect(screen.getByText('已同步的 Issue')).toBeTruthy();
    expect(screen.getByText('3 个（本地快照）')).toBeTruthy();
    const stats = document.querySelector<HTMLElement>('[aria-label="Issue 状态统计"]');
    expect(within(stats as HTMLElement).getByText('Open')).toBeTruthy();
    expect(within(stats as HTMLElement).getByText('Closed')).toBeTruthy();
    expect(screen.getByText('按本地同步快照统计，不代表 GitHub 全量')).toBeTruthy();

    const strip = document.querySelector<HTMLElement>('.github-sync-strip');
    expect(strip?.getAttribute('data-result')).toBe('SUCCEEDED');
    expect(strip?.textContent).toContain('完整成功');
    expect(strip?.textContent).toContain('本次覆盖 2 条');
    expect(strip?.textContent).toContain('分页 2/2');
    expect(strip?.getAttribute('data-freshness')).toBe('FRESH');

    expect(
      screen
        .getAllByRole('button')
        .filter((button) => !button.classList.contains('theme-toggle'))
        .map((button) => button.textContent),
    ).toEqual(['同步 Issues', '同步记录与诊断']);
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
    // A repo-scoped GitHub sync record is not an Issue sync and never leaks into Issue history.
    expect(within(panel).queryByText('仓库同步失败消息')).toBeNull();
    expect(within(panel).queryByText('GitHub 仓库 · acme/alpha')).toBeNull();
    expect(within(panel).getByText('AVAILABLE')).toBeTruthy();
    expect(listGithubIssues).toHaveBeenCalledOnce();
    expect(api.listSources).toHaveBeenCalledOnce();
  });

  it('shows PARTIAL Issue coverage gaps and source health/freshness as separate facts in the drawer', async () => {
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
    const repoRecord = makeIssueSyncRecord({ id: 'repo-only-sync', coverage: [] });
    const source = makeSource({
      health: {
        status: 'PERMISSION_DENIED',
        reason: { code: 'github-authorization-revoked', message: 'GitHub 健康检查确认授权不可用。' },
        checkedAt: T0 + 5_000,
      },
      freshness: 'STALE',
      lastSuccessAt: T0 - 30_000,
      latestSync: repoRecord,
      history: [latestSync, repoRecord],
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
      listGithubIssues: vi.fn().mockResolvedValue(makeView({ issues: [visible, gapIssue], latestSync })),
      listSources: vi.fn().mockResolvedValue([source]),
    });
    renderAt('/github/issues', api);

    await screen.findByRole('heading', { level: 3, name: visible.title });
    const strip = document.querySelector<HTMLElement>('.github-sync-strip');
    expect(strip?.getAttribute('data-result')).toBe('PARTIAL');
    expect(strip?.textContent).toContain('部分完成');
    const panel = diagnostics();
    expect(within(panel).getByText('PARTIAL')).toBeTruthy();
    expect(within(panel).getByText('部分完成')).toBeTruthy();
    expect(within(panel).getByText('共 3 页，已覆盖 2 页，未覆盖 1 页。')).toBeTruthy();
    expect(panel.querySelector(`time[dateTime="${isoDateTime(latestSync.startedAt)}"]`)?.textContent).toBe(
      localTimestamp(latestSync.startedAt),
    );
    expect(panel.querySelector(`time[dateTime="${isoDateTime(latestSync.finishedAt)}"]`)?.textContent).toBe(
      localTimestamp(latestSync.finishedAt),
    );

    expect(within(panel).getByText('PERMISSION_DENIED')).toBeTruthy();
    expect(within(panel).getByText('权限被拒绝')).toBeTruthy();
    expect(within(panel).getByText('GitHub 健康检查确认授权不可用。')).toBeTruthy();
    expect(within(panel).getByText('STALE')).toBeTruthy();
    expect(within(panel).getByText('已过期')).toBeTruthy();
    expect(within(panel).getByText(/内部 TTL：30 分钟/)).toBeTruthy();
    expect(within(panel).getByText(/最后成功确认/).querySelector('time')?.getAttribute('dateTime')).toBe(
      isoDateTime(T0 - 30_000),
    );
    // History is filtered to Issue-scope sync records only.
    expect(panel.querySelectorAll('.source-history-list li')).toHaveLength(1);

    const gaps = within(panel).getByRole('region', { name: '最近一次 Issue 同步未覆盖的分页' });
    expect(within(gaps).getByText('未覆盖')).toBeTruthy();
    expect(within(gaps).getByText('GitHub Issue · acme/beta · 第 1 页')).toBeTruthy();
    expect(within(gaps).getByText(GAP_MESSAGE)).toBeTruthy();
    expect(within(gaps).getByText('github-server-error')).toBeTruthy();
    expect(within(gaps).queryByText('GitHub Issue · acme/alpha · 第 1 页')).toBeNull();

    expect(within(issueCard('42', '9001')).queryByText('最近一次同步未覆盖')).toBeNull();
    const gapRow = issueCard('43', '9100');
    expect(within(gapRow).getByText('最近一次同步未覆盖')).toBeTruthy();
    expect(within(gapRow).getByText('当前 GitHub 列表未返回 · 历史保留')).toBeTruthy();
  });

  it('blames no coverage and reports the real error for a FAILED sync with empty coverage', async () => {
    const reason = { code: 'github-rate-limited', message: 'GitHub 请求被限流，请在 120 秒后重试。' };
    const latestSync = makeIssueSyncRecord({ result: 'FAILED', error: reason, coverage: [] });
    const api = makeApi({
      listGithubIssues: vi.fn().mockResolvedValue(makeView({ latestSync })),
      listSources: vi.fn().mockResolvedValue([makeSource()]),
    });
    renderAt('/github/issues', api);

    await screen.findByText('还没有同步的 Issue');
    const strip = document.querySelector<HTMLElement>('.github-sync-strip');
    expect(strip?.getAttribute('data-result')).toBe('FAILED');
    expect(strip?.textContent).toContain('同步失败');
    const panel = diagnostics();
    expect(within(panel).getByText('FAILED')).toBeTruthy();
    expect(within(panel).getByText('失败')).toBeTruthy();
    expect(within(panel).getByText(reason.message)).toBeTruthy();
    expect(within(panel).getByText(reason.code)).toBeTruthy();
    const gaps = within(panel).getByRole('region', { name: '最近一次 Issue 同步未覆盖的分页' });
    expect(within(gaps).getByText('最近一次 Issue 同步记录没有覆盖明细（未记录范围）。')).toBeTruthy();
    expect(within(gaps).queryByText('最近一次 Issue 同步没有未覆盖的分页。')).toBeNull();
  });

  it('keeps full diagnostics behind an accessible drawer and restores focus on close', async () => {
    const api = makeApi({
      listGithubIssues: vi.fn().mockResolvedValue(
        makeView({ issues: [makeIssue()], latestSync: makeIssueSyncRecord() }),
      ),
      listSources: vi.fn().mockResolvedValue([makeSource()]),
    });
    renderAt('/github/issues', api);
    await screen.findByRole('heading', { level: 3, name: 'Add read-only Issue view' });

    const trigger = screen.getByRole('button', { name: '同步记录与诊断' });
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Issue 同步记录与诊断' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(within(dialog).getByRole('region', { name: 'Issue 同步诊断' })).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('filters by search, status, Label and sort, plus explicit 加载更多 pagination', async () => {
    const issues = [
      makeIssue({ title: 'Alpha open bug', issueId: '1', number: 1, labels: ['bug'], sourceUpdatedAt: T0 - 1000 }),
      makeIssue({ title: 'Beta closed docs', issueId: '2', number: 2, state: 'CLOSED', labels: ['docs'], sourceUpdatedAt: T0 - 2000 }),
      makeIssue({ title: 'Gamma open no label', issueId: '3', number: 3, labels: [], sourceUpdatedAt: T0 - 3000 }),
      ...Array.from({ length: 22 }, (_, index) => {
        const n = index + 4;
        return makeIssue({
          title: `Extra issue ${n}`,
          issueId: String(1000 + n),
          number: n,
          labels: ['extra'],
          sourceUpdatedAt: T0 - 5000 - n,
        });
      }),
    ];
    const api = makeApi({
      listGithubIssues: vi.fn().mockResolvedValue(makeView({ issues, latestSync: makeIssueSyncRecord() })),
      listSources: vi.fn().mockResolvedValue([makeSource()]),
    });
    renderAt('/github/issues', api);

    await screen.findByRole('heading', { level: 3, name: 'Alpha open bug' });
    expect(screen.getByText('显示 20 / 25')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '加载更多' }));
    expect(screen.getByText('显示 25 / 25')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '加载更多' })).toBeNull();

    fireEvent.change(screen.getByLabelText('搜索 Issues'), { target: { value: 'Beta closed' } });
    expect(screen.getByRole('heading', { level: 3, name: 'Beta closed docs' })).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 3, name: 'Alpha open bug' })).toBeNull();
    expect(screen.getByText('显示 1 / 1')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('搜索 Issues'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('状态筛选'), { target: { value: 'OPEN' } });
    expect(screen.queryByRole('heading', { level: 3, name: 'Beta closed docs' })).toBeNull();
    fireEvent.change(screen.getByLabelText('状态筛选'), { target: { value: 'all' } });

    fireEvent.change(screen.getByLabelText('筛选 Label'), { target: { value: 'label:docs' } });
    expect(screen.getByRole('heading', { level: 3, name: 'Beta closed docs' })).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 3, name: 'Alpha open bug' })).toBeNull();
    fireEvent.change(screen.getByLabelText('筛选 Label'), { target: { value: 'all' } });

    fireEvent.change(screen.getByLabelText('排序方式'), { target: { value: 'number' } });
    const headings = screen.getAllByRole('heading', { level: 3 });
    expect(headings[0].textContent).toBe('Extra issue 25');

    fireEvent.change(screen.getByLabelText('搜索 Issues'), { target: { value: 'no such issue' } });
    expect(await screen.findByText('没有匹配的 Issue')).toBeTruthy();
  });

  it('renders honest unknown states for Labels, Assignee and comment counts and disables Label filter', async () => {
    const api = makeApi({
      listGithubIssues: vi.fn().mockResolvedValue(
        makeView({
          issues: [
            makeIssue({ labels: null, assignees: null, commentsCount: null }),
            makeIssue({
              issueId: '9002',
              number: 8,
              title: 'Real zero and empty labels',
              labels: [],
              assignees: [],
              commentsCount: 0,
            }),
          ],
          latestSync: makeIssueSyncRecord(),
        }),
      ),
      listSources: vi.fn().mockResolvedValue([makeSource()]),
    });
    renderAt('/github/issues', api);
    await screen.findByRole('heading', { level: 3, name: 'Add read-only Issue view' });

    const first = issueCard('42', '9001');
    expect(within(first).getByText('Labels 未获取')).toBeTruthy();
    expect(within(first).getByText('Assignee 未获取')).toBeTruthy();
    expect(within(first).getByText('评论未获取')).toBeTruthy();
    const second = issueCard('42', '9002');
    expect(within(second).getByText('无标签')).toBeTruthy();
    expect(within(second).getByText('未分配')).toBeTruthy();
    expect(within(second).getByText('评论 0')).toBeTruthy();

    const labelFilter = screen.getByLabelText('筛选 Label') as HTMLSelectElement;
    // One real empty Label list is enough to enable the filter (and offer 无标签);
    // it must never be described as "未获取" just because it is empty.
    expect(labelFilter.disabled).toBe(false);
    expect(labelFilter.textContent).toContain('无标签');
    expect(labelFilter.textContent).not.toContain('Label：未获取');
  });

  it('disables Label filtering only when no Issue has fetched Label data', async () => {
    const api = makeApi({
      listGithubIssues: vi.fn().mockResolvedValue(
        makeView({
          issues: [makeIssue({ labels: null }), makeIssue({ issueId: '9002', number: 8, title: 'Second', labels: null })],
          latestSync: makeIssueSyncRecord(),
        }),
      ),
      listSources: vi.fn().mockResolvedValue([makeSource()]),
    });
    renderAt('/github/issues', api);
    await screen.findByRole('heading', { level: 3, name: 'Add read-only Issue view' });
    const labelFilter = screen.getByLabelText('筛选 Label') as HTMLSelectElement;
    expect(labelFilter.disabled).toBe(true);
    expect(labelFilter.textContent).toContain('Label：未获取');
  });

  it('keeps the list visible with an inline alert when source diagnostics fail', async () => {
    const message = '来源状态暂时不可用。';
    const api = makeApi({
      listGithubIssues: vi.fn().mockResolvedValue(
        makeView({ issues: [makeIssue()], latestSync: makeIssueSyncRecord() }),
      ),
      listSources: vi.fn().mockRejectedValue(new Error(message)),
    });
    renderAt('/github/issues', api);

    expect(await screen.findByRole('heading', { level: 3, name: 'Add read-only Issue view' })).toBeTruthy();
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('无法读取 GitHub 来源状态：');
    expect(alert.textContent).toContain(message);
    expect(screen.queryByText(/GitHub 来源尚未初始化或尚未连接/)).toBeNull();
    expect(document.querySelector('.github-sync-strip')?.getAttribute('data-freshness')).toBeNull();
    const panel = diagnostics();
    expect(within(panel).getByText(new RegExp(message))).toBeTruthy();
    expect(within(panel).getByRole('button', { name: '重试读取来源' })).toBeTruthy();
  });
});

describe('GitHub Issue list errors', () => {
  it('shows the real list load error and recovers on explicit retry', async () => {
    const message = '本地数据库暂时不可用。';
    const listGithubIssues = vi
      .fn()
      .mockRejectedValueOnce(new Error(message))
      .mockResolvedValueOnce(makeView({ issues: [makeIssue()], latestSync: makeIssueSyncRecord() }));
    const api = makeApi({ listGithubIssues, listSources: vi.fn().mockResolvedValue([makeSource()]) });
    renderAt('/github/issues', api);

    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.getByText('无法读取 Issue')).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 3, name: 'Add read-only Issue view' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByRole('heading', { level: 3, name: 'Add read-only Issue view' })).toBeTruthy();
    expect(screen.queryByText('无法读取 Issue')).toBeNull();
  });

  it('shows an honest missing-source notice in diagnostics without inventing health or freshness', async () => {
    const api = makeApi({
      listGithubIssues: vi.fn().mockResolvedValue(
        makeView({ issues: [makeIssue()], latestSync: makeIssueSyncRecord() }),
      ),
      listSources: vi.fn().mockResolvedValue([]),
    });
    renderAt('/github/issues', api);
    await screen.findByRole('heading', { level: 3, name: 'Add read-only Issue view' });
    const panel = diagnostics();
    expect(within(panel).getByText(/GitHub 来源尚未初始化或尚未连接/)).toBeTruthy();
    expect(within(panel).queryByText('AVAILABLE')).toBeNull();
    expect(document.querySelector('[data-health]')).toBeNull();
    expect(document.querySelector('.github-sync-strip')?.getAttribute('data-freshness')).toBeNull();
  });
});

describe('GitHub Issue sync', () => {
  it('disables sync while busy, applies the returned view/source and reports zero failures', async () => {
    const pending = deferred<GitHubIssueSyncOutcome>();
    const syncGithubIssues = vi.fn(() => pending.promise);
    const api = makeApi({
      listGithubIssues: vi.fn().mockResolvedValue(
        makeView({ issues: [makeIssue()], latestSync: makeIssueSyncRecord() }),
      ),
      listSources: vi.fn().mockResolvedValue([makeSource()]),
      syncGithubIssues,
    });
    renderAt('/github/issues', api);
    await screen.findByRole('heading', { level: 3, name: 'Add read-only Issue view' });

    fireEvent.click(screen.getByRole('button', { name: '同步 Issues' }));
    await waitFor(() => expect(syncGithubIssues).toHaveBeenCalledOnce());
    expect((screen.getByRole('button', { name: '正在同步…' }) as HTMLButtonElement).disabled).toBe(true);

    const updated = makeIssue({ title: 'Updated issue' });
    pending.resolve({
      source: makeSource(),
      view: makeView({ issues: [updated], latestSync: makeIssueSyncRecord({ id: 'sync-2' }) }),
      refreshedPages: 1,
      failedPages: 0,
    });
    expect(await screen.findByText('已刷新 1 页 Issues。')).toBeTruthy();
    expect(await screen.findByRole('heading', { level: 3, name: 'Updated issue' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '正在同步…' })).toBeNull();
  });

  it('reports a partial outcome and shows a sync error while preserving loaded data and bounded reload', async () => {
    const syncGithubIssues = vi.fn().mockRejectedValue(SYNC_ERROR);
    const listGithubIssues = vi.fn().mockResolvedValue(
      makeView({ issues: [makeIssue()], latestSync: makeIssueSyncRecord() }),
    );
    const listSources = vi.fn().mockResolvedValue([makeSource()]);
    const api = makeApi({ listGithubIssues, listSources, syncGithubIssues });
    renderAt('/github/issues', api);
    await screen.findByRole('heading', { level: 3, name: 'Add read-only Issue view' });

    fireEvent.click(screen.getByRole('button', { name: '同步 Issues' }));
    expect(await screen.findByText(SYNC_ERROR.message)).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain(SYNC_ERROR.message);
    await waitFor(() => expect(listGithubIssues).toHaveBeenCalledTimes(2));
    expect(listSources).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('heading', { level: 3, name: 'Add read-only Issue view' })).toBeTruthy();
    expect(syncGithubIssues).toHaveBeenCalledOnce();
  });

  it('reports partial pages in the notice after a partial sync result', async () => {
    const syncGithubIssues = vi.fn().mockResolvedValue({
      source: makeSource(),
      view: makeView({ issues: [makeIssue()], latestSync: makeIssueSyncRecord({ result: 'PARTIAL' }) }),
      refreshedPages: 1,
      failedPages: 2,
    });
    const api = makeApi({
      listGithubIssues: vi.fn().mockResolvedValue(
        makeView({ issues: [makeIssue()], latestSync: makeIssueSyncRecord() }),
      ),
      listSources: vi.fn().mockResolvedValue([makeSource()]),
      syncGithubIssues,
    });
    renderAt('/github/issues', api);
    await screen.findByRole('heading', { level: 3, name: 'Add read-only Issue view' });
    fireEvent.click(screen.getByRole('button', { name: '同步 Issues' }));
    expect(await screen.findByText('已刷新 1 页 Issues，2 页未覆盖。')).toBeTruthy();
    expect(document.querySelector('.github-sync-strip')?.getAttribute('data-result')).toBe('PARTIAL');
  });
});

describe('GitHub Issue state guards', () => {
  it('keeps a newer sync outcome when an older pending list request resolves last', async () => {
    const pendingList = deferred<GitHubIssuesView>();
    const pendingSync = deferred<GitHubIssueSyncOutcome>();
    const api = makeApi({
      listGithubIssues: vi.fn(() => pendingList.promise),
      listSources: vi.fn().mockResolvedValue([makeSource()]),
      syncGithubIssues: vi.fn(() => pendingSync.promise),
    });
    const { result } = renderHook(() => useGithubIssues(api));

    expect(result.current.loading).toBe(true);
    let syncing!: Promise<void>;
    act(() => { syncing = result.current.sync(); });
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

    await act(async () => {
      pendingList.resolve(makeView({ issues: [makeIssue({ title: 'Stale loser' })], latestSync: null }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(result.current.view).toEqual(syncedView);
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

    let syncing!: Promise<void>;
    act(() => { syncing = result.current.sync(); });
    await act(async () => { await result.current.reload(); });
    expect(listGithubIssues).toHaveBeenCalledOnce();
    await act(async () => {
      pendingSync.reject(SYNC_ERROR);
      await syncing;
    });
    expect(result.current.actionError).toBe(SYNC_ERROR.message);
    expect(result.current.view).toEqual(reloadedView);
    expect(listGithubIssues).toHaveBeenCalledTimes(2);
    expect(listSources).toHaveBeenCalledTimes(2);

    await act(async () => {
      pendingInitialList.resolve(makeView({ issues: [makeIssue({ title: 'Stale loser' })] }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(result.current.view).toEqual(reloadedView);
    expect(result.current.actionError).toBe(SYNC_ERROR.message);
    expect(result.current.loading).toBe(false);
  });
});

describe('GitHub Issue detail', () => {
  it('shows a business-first Issue detail with body, labels, assignee, milestone, comments and snapshot source', async () => {
    const pending = deferred<GitHubIssue>();
    const getGithubIssue = vi.fn(() => pending.promise);
    const api = makeApi({ getGithubIssue, listSources: vi.fn().mockResolvedValue([makeSource()]) });
    renderAt('/github/issues/42/9001', api);

    expect(screen.getByText('正在读取 Issue 详情…')).toBeTruthy();
    expect(screen.getByRole('link', { name: '← 返回 Issue 列表' }).getAttribute('href')).toBe('/github/issues');

    const issue = makeIssue({ state: 'OPEN' });
    pending.resolve(issue);

    expect(await screen.findByRole('heading', { level: 1, name: issue.title })).toBeTruthy();
    expect(getGithubIssue).toHaveBeenCalledWith('42', '9001');
    expect(within(detailField('repositoryFullName')).getByRole('link', { name: 'acme/alpha' }).getAttribute('href')).toBe('/github/42');
    expect(detailField('title').textContent).toContain(issue.title);
    expect(within(detailField('state')).getByText('开放')).toBeTruthy();
    expect(within(detailField('authorLogin')).getByText('@octocat')).toBeTruthy();
    expect(within(detailField('labels')).getByText('bug')).toBeTruthy();
    expect(within(detailField('labels')).getByText('docs')).toBeTruthy();
    expect(within(detailField('assignees')).getByText('@alice')).toBeTruthy();
    expect(within(detailField('milestoneTitle')).getByText('v1.0')).toBeTruthy();
    expect(within(detailField('commentsCount')).getByText('3 条')).toBeTruthy();
    expect(detailField('body').textContent).toContain('Issue body from GitHub');
    expect(within(detailField('freshness')).getByText('新鲜')).toBeTruthy();
    expect(detailField('freshness').getAttribute('data-freshness')).toBe('FRESH');

    for (const [name, value] of [
      ['sourceCreatedAt', issue.sourceCreatedAt],
      ['sourceUpdatedAt', issue.sourceUpdatedAt],
      ['firstSeenAt', issue.firstSeenAt],
      ['lastSyncedAt', issue.lastSyncedAt],
      ['lastConfirmedAt', issue.lastConfirmedAt],
    ] as const) {
      expect(detailField(name).querySelector('time')?.getAttribute('dateTime')).toBe(isoDateTime(value as number));
    }
    expect(detailField('refreshedInLatest').textContent).toContain('已确认');
    expect(detailField('missingAt').textContent).toContain('未标记缺失');
    expect(detailField('missingAt').textContent).toContain('只有完整成功枚举未返回它时才会标记');
    expect(detailField('missingAt').textContent).toContain('未覆盖不能说明仍存在');

    const htmlLink = document.querySelector<HTMLAnchorElement>('a[data-field="htmlUrl"]');
    expect(htmlLink?.getAttribute('href')).toBe(issue.htmlUrl);
    expect(htmlLink?.getAttribute('target')).toBe('_blank');
    expect(htmlLink?.getAttribute('rel')).toContain('noreferrer');
    expect(screen.getByText(/数据来源：本地只读快照/)).toBeTruthy();
    expect(detailField('repositoryId').textContent).toContain('42');
    expect(detailField('issueId').textContent).toContain('9001');

    const detailPage = document.querySelector<HTMLElement>('.github-issue-detail-page');
    expect(detailPage).not.toBeNull();
    expect(
      within(detailPage as HTMLElement)
        .queryAllByRole('button')
        .filter((button) => !button.classList.contains('theme-toggle')),
    ).toHaveLength(0);
    forbiddenMutationControl();
    expect(document.querySelector('.github-detail-source-health')).toBeNull();
  });

  it('keeps unknown optional fields honest, marks missing history and reports an uncovered refresh', async () => {
    const issue = makeIssue({
      state: 'CLOSED',
      authorLogin: null,
      sourceCreatedAt: null,
      sourceUpdatedAt: null,
      closedAt: null,
      labels: null,
      assignees: null,
      milestoneTitle: null,
      commentsCount: null,
      body: null,
      detailsSyncedAt: null,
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
    expect(within(detailField('state')).getByText('已关闭')).toBeTruthy();
    expect(within(detailField('authorLogin')).getByText('未提供')).toBeTruthy();
    expect(within(detailField('labels')).getByText('未获取')).toBeTruthy();
    expect(within(detailField('assignees')).getByText('未获取')).toBeTruthy();
    expect(within(detailField('milestoneTitle')).getByText('未获取')).toBeTruthy();
    expect(within(detailField('commentsCount')).getByText('未获取')).toBeTruthy();
    expect(detailField('body').textContent).toContain('正文尚未同步');
    for (const name of ['sourceCreatedAt', 'sourceUpdatedAt']) {
      expect(within(detailField(name)).getByText('未提供')).toBeTruthy();
    }
    expect(within(detailField('freshness')).getByText('尚未确认')).toBeTruthy();
    expect(detailField('refreshedInLatest').textContent).toContain('未覆盖');
    expect(detailField('missingAt').querySelector('time')?.getAttribute('dateTime')).toBe(isoDateTime(T0 + 100));
    expect(detailField('missingAt').textContent).toContain('当前 GitHub 列表未返回');
    expect(detailField('missingAt').textContent).toContain('历史快照保留');
    expect(screen.getByText(/评论内容尚未同步/)).toBeTruthy();
    forbiddenMutationControl();
  });

  it('renders real Issue comments and keeps old comments visible with the refresh error', async () => {
    const comment = {
      id: '8001',
      authorLogin: 'alice',
      body: 'First **markdown** comment\nsecond line',
      createdAt: T0,
      updatedAt: null,
      htmlUrl: 'https://github.com/acme/alpha/issues/7#issuecomment-8001',
    };
    const api = makeApi({
      getGithubIssue: vi.fn().mockResolvedValue(makeIssue({
        comments: [comment],
        detailStatuses: [{ area: 'COMMENTS', syncedAt: T0, result: 'SUCCEEDED', error: null }],
      })),
      listSources: vi.fn().mockResolvedValue([]),
    });
    renderAt('/github/issues/42/9001', api);
    const commentList = await screen.findByRole('list', { name: 'Issue 评论' });
    expect(within(commentList).getByText('@alice')).toBeTruthy();
    expect(screen.getByText(/First \*\*markdown\*\* comment/)).toBeTruthy();
    expect(screen.getByRole('link', { name: '在 GitHub 查看 ↗' })).toBeTruthy();

    const failed = makeApi({
      getGithubIssue: vi.fn().mockResolvedValue(makeIssue({
        comments: [comment],
        detailStatuses: [{
          area: 'COMMENTS',
          syncedAt: T0,
          result: 'FAILED',
          error: { code: 'github-detail-permission-denied', message: '评论权限不足' },
        }],
      })),
      listSources: vi.fn().mockResolvedValue([]),
    });
    cleanup();
    renderAt('/github/issues/42/9001', failed);
    expect(await screen.findByText(/First \*\*markdown\*\* comment/)).toBeTruthy();
    expect(screen.getByText(/最近一次评论刷新失败：评论权限不足/)).toBeTruthy();
  });

  it('shows the real not-found error, recovers on retry, never renders a stale route response', async () => {
    const first = deferred<GitHubIssue>();
    const second = deferred<GitHubIssue>();
    const getGithubIssue = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const api = makeApi({ getGithubIssue, listSources: vi.fn().mockResolvedValue([]) });
    const router = createMemoryRouter(
      [{ path: '/github/issues/:repositoryId/:issueId', element: <GitHubIssueDetailPage api={api} /> }],
      { initialEntries: ['/github/issues/42/9001'] },
    );
    render(<RouterProvider router={router} />);

    expect(screen.getByText('正在读取 Issue 详情…')).toBeTruthy();
    await act(async () => { await router.navigate('/github/issues/43/9002'); });
    const beta = makeIssue({
      repositoryId: '43',
      repositoryFullName: 'acme/beta',
      issueId: '9002',
      number: 9,
      title: 'Second Issue wins',
    });
    await act(async () => {
      second.resolve(beta);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(await screen.findByRole('heading', { level: 1, name: beta.title })).toBeTruthy();
    await act(async () => {
      first.resolve(makeIssue({ title: 'First Issue loser' }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.getByRole('heading', { level: 1, name: beta.title })).toBeTruthy();
    expect(screen.queryByText('acme/alpha')).toBeNull();
  });

  it('shows the not-found error and recovers on explicit retry', async () => {
    const notFound = { code: 'github-issue-not-found', message: '找不到这个已同步的 GitHub Issue。' };
    const getGithubIssue = vi
      .fn()
      .mockRejectedValueOnce(notFound)
      .mockResolvedValueOnce(makeIssue({ title: 'Found after retry', issueId: '9999' }));
    const api = makeApi({ getGithubIssue, listSources: vi.fn().mockResolvedValue([makeSource()]) });
    renderAt('/github/issues/42/9999', api);
    expect(await screen.findByText(notFound.message)).toBeTruthy();
    expect(screen.getByText('无法读取 Issue 详情')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Found after retry' })).toBeTruthy();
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
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('无法读取 GitHub 来源状态：');
    expect(alert.textContent).toContain(message);
    expect(detailField('title').textContent).toContain('Add read-only Issue view');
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
    expect(screen.queryByRole('heading', { level: 1, name: 'GitHub 仓库详情' })).toBeNull();
    const nav = screen.getByRole('navigation', { name: '主导航' });
    expect(within(nav).getByRole('link', { name: 'GitHub' }).getAttribute('aria-current')).toBe('page');
    first.unmount();
    renderAt('/github/42', makeApi({ getGithubRepo, listSources: vi.fn().mockResolvedValue([makeSource()]) }));
    expect(await screen.findByRole('heading', { level: 1, name: 'acme/alpha' })).toBeTruthy();
    expect(getGithubRepo).toHaveBeenCalledWith('42');
  });

  it('routes the Issue detail path with stable IDs and keeps the GitHub navigation item active', async () => {
    const getGithubIssue = vi.fn().mockResolvedValue(makeIssue());
    const api = makeApi({
      getGithubIssue,
      getGithubRepo: vi.fn(),
      listSources: vi.fn().mockResolvedValue([makeSource()]),
    });
    renderAt('/github/issues/42/9001', api);
    expect(await screen.findByRole('heading', { level: 1, name: 'Add read-only Issue view' })).toBeTruthy();
    expect(getGithubIssue).toHaveBeenCalledWith('42', '9001');
    const nav = screen.getByRole('navigation', { name: '主导航' });
    expect(within(nav).getByRole('link', { name: 'GitHub' }).getAttribute('aria-current')).toBe('page');
  });

  it('offers both 全部 Pull Requests and 全部 Issues links on the GitHub page', async () => {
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
    const issueLink = screen.getByRole('link', { name: '全部 Issues' });
    expect(issueLink.getAttribute('href')).toBe('/github/issues');
    fireEvent.click(issueLink);
    expect(await screen.findByRole('heading', { level: 1, name: 'Issues' })).toBeTruthy();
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
