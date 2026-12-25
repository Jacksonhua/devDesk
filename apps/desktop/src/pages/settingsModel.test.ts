import { describe, expect, it } from 'vitest';

import type {
  GitHubRepo,
  HealthReport,
  Project,
  ProjectRepo,
  Source,
  SourceSyncRecord,
} from '../api';
import {
  attentionRepositories,
  buildSettingsAlerts,
  countLinkedGithubRepositories,
  repoAttention,
} from './settingsModel';

const T0 = 1_797_610_000_000;

function makeRepo(repositoryId: string, fullName: string, overrides: Partial<GitHubRepo> = {}): GitHubRepo {
  return {
    repositoryId,
    installationId: '101',
    ownerLogin: fullName.split('/')[0] ?? 'acme',
    name: fullName.split('/')[1] ?? 'repo',
    fullName,
    htmlUrl: `https://github.com/${fullName}`,
    description: null,
    private: false,
    fork: false,
    archived: false,
    visibility: 'public',
    defaultBranch: 'main',
    sourceCreatedAt: T0,
    sourceUpdatedAt: T0,
    sourcePushedAt: T0,
    firstSeenAt: T0,
    lastSyncedAt: T0,
    lastConfirmedAt: T0,
    freshness: 'FRESH',
    lastSyncResult: 'SUCCEEDED',
    lastSyncError: null,
    openPullRequestCount: 0,
    openIssueCount: 0,
    lastActivityAt: null,
    ...overrides,
  };
}

function makeRecord(overrides: Partial<SourceSyncRecord> = {}): SourceSyncRecord {
  return {
    id: 'sync-1',
    sourceId: 'source',
    startedAt: T0,
    finishedAt: T0 + 20,
    result: 'SUCCEEDED',
    error: null,
    coverage: [],
    ...overrides,
  };
}

function makeSource(overrides: Partial<Source> = {}): Source {
  return {
    id: 'git',
    sourceType: 'GIT',
    providerKey: null,
    displayName: 'Git',
    enabled: true,
    health: { status: 'AVAILABLE', reason: null, checkedAt: T0 },
    refreshIntervalMs: 300_000,
    ttlMs: 900_000,
    freshness: 'FRESH',
    lastSuccessAt: T0,
    latestSync: makeRecord({ sourceId: 'git' }),
    history: [],
    scopes: [],
    ...overrides,
  };
}

function makeGithubSource(overrides: Partial<Source> = {}): Source {
  return makeSource({
    id: 'github',
    sourceType: 'GITHUB',
    displayName: 'GitHub',
    ...overrides,
  });
}

function makeProjectRepo(overrides: Partial<ProjectRepo> = {}): ProjectRepo {
  return {
    id: 'repo-link-1',
    projectId: 'project-1',
    provider: 'github',
    externalRepoId: '1001',
    locatorKind: 'network',
    repoUrl: 'https://github.com/acme/alpha',
    normalizedRepoUrl: 'github.com/acme/alpha',
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

function makeProject(id: string, repos: ProjectRepo[]): Project {
  return {
    id,
    name: `Project ${id}`,
    description: null,
    status: 'active',
    mergedIntoProjectId: null,
    createdAt: T0,
    updatedAt: T0,
    paths: [],
    repos,
    repoCandidates: [],
  };
}

const healthyHealth: HealthReport = {
  state: 'ready',
  databasePath: 'C:\\data\\devdesk.db',
  sqliteVersion: '3.46.0',
  journalMode: 'wal',
  foreignKeys: true,
  migrationVersion: 24,
  migrations: [],
  checkedAt: T0,
};

describe('Settings repository attention', () => {
  it('treats collection error as higher priority than stale and excludes unverified state', () => {
    const repos = [
      makeRepo('1', 'acme/unverified', { freshness: 'UNVERIFIED', lastSyncResult: null }),
      makeRepo('2', 'acme/stale-z', { freshness: 'STALE' }),
      makeRepo('3', 'acme/error-z', { lastSyncResult: 'FAILED' }),
      makeRepo('4', 'acme/stale-a', { freshness: 'STALE' }),
      makeRepo('5', 'acme/partial-a', { lastSyncResult: 'PARTIAL' }),
      makeRepo('6', 'acme/healthy'),
      makeRepo('7', 'acme/error-a', { lastSyncResult: 'FAILED' }),
      makeRepo('8', 'acme/stale-b', { freshness: 'STALE' }),
    ];

    const view = attentionRepositories(repos);
    expect(view.items.map((item) => item.repo.fullName)).toEqual([
      'acme/error-a',
      'acme/error-z',
      'acme/partial-a',
      'acme/stale-a',
      'acme/stale-b',
    ]);
    expect(view.items.map((item) => item.label)).toEqual([
      '采集异常',
      '采集异常',
      '采集异常',
      '数据过期',
      '数据过期',
    ]);
    expect(view.total).toBe(6);
    expect(view.hiddenCount).toBe(1);
    expect(view.errorCount).toBe(3);
    expect(view.staleCount).toBe(3);
    expect(repoAttention(repos[0])).toBeNull();
    expect(repoAttention(repos[5])).toBeNull();
  });

  it('keeps a failed sync visible even while the last successful snapshot is still fresh', () => {
    const failed = repoAttention(
      makeRepo('1', 'acme/alpha', { freshness: 'FRESH', lastSyncResult: 'FAILED' }),
    );
    expect(failed?.kind).toBe('error');
    expect(failed?.detail).toBe('最近同步失败');
  });
});

describe('Settings linked GitHub repository count', () => {
  it('counts distinct explicitly linked GitHub repositories, not associations or authorized repositories', () => {
    const projects = [
      makeProject('p1', [
        makeProjectRepo({ id: 'a', externalRepoId: '1001' }),
        makeProjectRepo({ id: 'b', externalRepoId: '1002' }),
        makeProjectRepo({ id: 'c', externalRepoId: '1002' }),
        makeProjectRepo({ id: 'd', provider: 'gitlab', externalRepoId: '2001' }),
        makeProjectRepo({ id: 'e', externalRepoId: null }),
        makeProjectRepo({ id: 'f', externalRepoId: '   ' }),
      ]),
      makeProject('p2', [
        makeProjectRepo({ id: 'g', externalRepoId: '1001' }),
        makeProjectRepo({ id: 'h', externalRepoId: '1003' }),
      ]),
    ];

    expect(countLinkedGithubRepositories(projects)).toBe(3);
    expect(countLinkedGithubRepositories([])).toBe(0);
  });
});

describe('Settings actionable alert view', () => {
  it('returns no alert view for empty, unverified, unknown, or disabled sources', () => {
    expect(buildSettingsAlerts({ health: healthyHealth, sources: [], githubRepos: [] })).toBeNull();
    expect(buildSettingsAlerts({ health: healthyHealth, sources: null, githubRepos: [] })).toBeNull();

    const unverified = makeSource({
      id: 'scanner',
      sourceType: 'PROJECT_SCANNER',
      displayName: 'Project Scanner',
      health: { status: 'UNKNOWN', reason: null, checkedAt: null },
      freshness: 'UNVERIFIED',
      latestSync: null,
      lastSuccessAt: null,
    });
    expect(
      buildSettingsAlerts({ health: healthyHealth, sources: [unverified], githubRepos: [] }),
    ).toBeNull();

    const disabled = makeSource({
      id: 'git',
      health: { status: 'UNAVAILABLE', reason: null, checkedAt: T0 },
      enabled: false,
    });
    expect(
      buildSettingsAlerts({ health: healthyHealth, sources: [disabled], githubRepos: [] }),
    ).toBeNull();

    expect(
      buildSettingsAlerts({
        health: healthyHealth,
        sources: [makeGithubSource({ enabled: false })],
        githubRepos: [makeRepo('1', 'acme/alpha', { lastSyncResult: 'FAILED' })],
      }),
    ).toBeNull();
  });

  it('aggregates local and multiple source problems with the highest priority first', () => {
    const needsLocalAttention: HealthReport = { ...healthyHealth, state: 'attention', foreignKeys: false };
    const git = makeSource({
      id: 'git',
      displayName: 'Git',
      health: { status: 'UNAVAILABLE', reason: null, checkedAt: T0 },
    });
    const github = makeGithubSource({
      freshness: 'STALE',
      latestSync: makeRecord({ sourceId: 'github', result: 'PARTIAL' }),
    });

    const view = buildSettingsAlerts({
      health: needsLocalAttention,
      sources: [git, github],
      githubRepos: [makeRepo('1', 'acme/alpha', { lastSyncResult: 'FAILED' })],
    });

    expect(view?.total).toBe(3);
    expect(view?.top.id).toBe('local:runtime');
    expect(view?.items.map((item) => item.title)).toEqual([
      '本地运行需要检查',
      'Git 不可用',
      'GitHub 同步部分完成',
    ]);
    expect(view?.items.map((item) => item.targetId)).toEqual([
      'settings-local-diagnostics',
      'settings-source-git',
      'settings-github-section',
    ]);
  });

  it('maps source conditions to concise text without inventing issues for ordinary state', () => {
    const staleAgent = makeSource({
      id: 'agent:codex',
      sourceType: 'AGENT',
      providerKey: 'codex',
      displayName: 'Codex',
      freshness: 'STALE',
    });
    const partialGit = makeSource({
      id: 'git',
      displayName: 'Git',
      latestSync: makeRecord({
        sourceId: 'git',
        result: 'PARTIAL',
        coverage: [
          { scopeKey: 'p', scopeLabel: 'Alpha', refreshed: false, confirmedAt: null, reason: null },
        ],
      }),
    });

    const view = buildSettingsAlerts({
      health: healthyHealth,
      sources: [partialGit, staleAgent],
      githubRepos: [],
    });
    expect(view?.items.map((item) => item.title)).toEqual([
      'Git 同步部分完成',
      'Codex 数据已过期',
    ]);
    expect(view?.top.targetId).toBe('settings-source-git');
  });

  it('surfaces GitHub repository evidence even when Source freshness is still fresh', () => {
    const github = makeGithubSource();
    const errorView = buildSettingsAlerts({
      health: healthyHealth,
      sources: [github],
      githubRepos: [makeRepo('1', 'acme/alpha', { lastSyncResult: 'FAILED' })],
    });
    expect(errorView?.total).toBe(1);
    expect(errorView?.top.title).toBe('GitHub 仓库采集异常');

    const staleView = buildSettingsAlerts({
      health: healthyHealth,
      sources: [github],
      githubRepos: [makeRepo('2', 'acme/beta', { freshness: 'STALE' })],
    });
    expect(staleView?.top.title).toBe('GitHub 数据已过期');
    expect(staleView?.top.targetId).toBe('settings-github-section');
  });
});
