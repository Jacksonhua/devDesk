import { describe, expect, it } from 'vitest';

import type {
  GitHubAvailableRepository,
  GitHubConnection,
  GitHubRepo,
  GitHubRepoMatchInfo,
  GitHubRepositoryCatalog,
  GitHubSyncRepository,
  ProjectRepo,
  ProjectRepoCandidate,
  ProjectRepoGithubMatch,
} from '../api';
import {
  deriveProjectGitHubGuide,
  githubFullNameKey,
  parseGitHubRepoRef,
  unconfirmedGitHubRemoteCandidates,
  type ProjectGitHubGuideData,
} from './projectGithubGuideModel';

const T0 = 1_797_610_000_000;

function projectRepo(overrides: Partial<ProjectRepo> = {}): ProjectRepo {
  return {
    id: 'repo-alpha',
    projectId: 'project-demo',
    provider: 'github',
    externalRepoId: '101',
    locatorKind: 'network',
    repoUrl: 'https://github.com/Acme/Alpha.git',
    normalizedRepoUrl: 'github.com/Acme/Alpha',
    createdAt: T0 - 10_000,
    updatedAt: T0,
    ...overrides,
  };
}

function connection(state: GitHubConnection['state']): GitHubConnection {
  return {
    state,
    connectedAt: state === 'CONNECTED' ? T0 : null,
    accessExpiresAt: null,
    refreshExpiresAt: null,
    lastRefreshedAt: null,
    lastError: null,
    needsRefresh: false,
  };
}

function availableRepo(
  repositoryId = '101',
  fullName = 'Acme/Alpha',
): GitHubAvailableRepository {
  return {
    repositoryId,
    installationId: 'inst-1',
    ownerLogin: fullName.split('/')[0]!,
    name: fullName.split('/')[1]!,
    fullName,
    htmlUrl: `https://github.com/${fullName}`,
    private: false,
  };
}

function selectedRepo(
  repositoryId = '101',
  fullName = 'Acme/Alpha',
): GitHubSyncRepository {
  return {
    repositoryId,
    installationId: 'inst-1',
    ownerLogin: fullName.split('/')[0]!,
    name: fullName.split('/')[1]!,
    fullName,
    htmlUrl: `https://github.com/${fullName}`,
    private: false,
    selectedAt: T0 - 1000,
  };
}

function syncedRepo(repositoryId = '101', fullName = 'Acme/Alpha'): GitHubRepo {
  return {
    repositoryId,
    installationId: 'inst-1',
    ownerLogin: fullName.split('/')[0]!,
    name: fullName.split('/')[1]!,
    fullName,
    htmlUrl: `https://github.com/${fullName}`,
    description: null,
    private: false,
    fork: false,
    archived: false,
    visibility: 'public',
    defaultBranch: 'main',
    sourceCreatedAt: null,
    sourceUpdatedAt: null,
    sourcePushedAt: null,
    firstSeenAt: T0,
    lastSyncedAt: T0,
    lastConfirmedAt: T0,
    freshness: 'FRESH',
    lastSyncResult: null,
    lastSyncError: null,
    openPullRequestCount: null,
    openIssueCount: null,
    lastActivityAt: null,
  };
}

function matchInfo(
  repositoryId = '101',
  fullName = 'Acme/Alpha',
): GitHubRepoMatchInfo {
  return {
    repositoryId,
    ownerLogin: fullName.split('/')[0]!,
    name: fullName.split('/')[1]!,
    fullName,
    htmlUrl: `https://github.com/${fullName}`,
    private: false,
    archived: false,
    lastConfirmedAt: T0,
  };
}

function match(
  state: ProjectRepoGithubMatch['state'] = 'UNLINKED',
  overrides: Partial<ProjectRepoGithubMatch> = {},
): ProjectRepoGithubMatch {
  return {
    projectRepoId: 'repo-alpha',
    state,
    linkedRepo: state === 'CONFIRMED' ? matchInfo() : null,
    candidates: state === 'CANDIDATES' ? [matchInfo()] : [],
    ...overrides,
  };
}

function catalog(
  available: GitHubAvailableRepository[] = [availableRepo()],
  problems: GitHubRepositoryCatalog['problems'] = [],
): GitHubRepositoryCatalog {
  return { available, problems, fetchedAt: T0 };
}

function guideData(
  overrides: Partial<ProjectGitHubGuideData> = {},
): ProjectGitHubGuideData {
  return {
    connection: connection('CONNECTED'),
    selected: [],
    synced: [],
    matchesByProject: { 'project-demo': [match()] },
    catalog: { status: 'ready', catalog: catalog() },
    ...overrides,
  };
}

describe('GitHub ProjectRepo URL parsing', () => {
  it('keeps display case while reducing the comparison key to lowercase', () => {
    expect(parseGitHubRepoRef('github.com/Acme/Alpha')).toEqual({
      key: 'github.com/acme/alpha',
      owner: 'Acme',
      repository: 'Alpha',
      fullName: 'Acme/Alpha',
    });
    expect(githubFullNameKey('Acme/Alpha')).toBe('github.com/acme/alpha');
  });

  it('accepts only the exact github.com host with exactly two non-empty segments', () => {
    for (const invalid of [
      'gitlab.com/acme/alpha',
      'local:C:\\work\\alpha',
      'raw:github.com/acme/alpha',
      'github.com/acme',
      'github.com/acme/alpha/extra',
      'github.com//alpha',
      'github.com/acme/',
      'github.com.evil/acme/alpha',
      'github.com/acme/alpha/',
    ]) {
      expect(parseGitHubRepoRef(invalid), invalid).toBeNull();
    }
    expect(parseGitHubRepoRef('github.com/acme/alpha')).not.toBeNull();
    expect(githubFullNameKey('acme/alpha/extra')).toBeNull();
  });
});

describe('unconfirmedGitHubRemoteCandidates', () => {
  function candidate(overrides: Partial<ProjectRepoCandidate> = {}): ProjectRepoCandidate {
    return {
      normalizedLocator: 'github.com/Acme/Alpha',
      locatorKind: 'network',
      evidence: [],
      confirmed: false,
      ...overrides,
    };
  }

  it('offers only unconfirmed exact github.com remotes', () => {
    const candidates = unconfirmedGitHubRemoteCandidates({
      repoCandidates: [
        candidate(),
        candidate({ normalizedLocator: 'gitlab.com/acme/alpha' }),
        candidate({ normalizedLocator: 'local:C:\\work\\alpha' }),
        candidate({ normalizedLocator: 'github.com/acme/gamma', locatorKind: 'local' }),
        candidate({ normalizedLocator: 'github.com/acme/beta', confirmed: true }),
      ],
    });
    expect(candidates.map((item) => item.normalizedLocator)).toEqual([
      'github.com/Acme/Alpha',
    ]);
  });

  it('finds nothing when there are no remote candidates', () => {
    expect(unconfirmedGitHubRemoteCandidates({ repoCandidates: [] })).toEqual([]);
  });
});

describe('deriveProjectGitHubGuide', () => {
  it('shows nothing for a non-GitHub ProjectRepo', () => {
    expect(
      deriveProjectGitHubGuide(
        projectRepo({ normalizedRepoUrl: 'gitlab.com/acme/alpha' }),
        'project-demo',
        guideData(),
      ),
    ).toBeNull();
  });

  it('keeps a confirmed link and its detail entry even when disconnected or a read failed', () => {
    const guide = deriveProjectGitHubGuide(
      projectRepo(),
      'project-demo',
      guideData({
        connection: connection('DISCONNECTED'),
        catalog: { status: 'not-requested' },
        readFailures: { 'repo-alpha': { code: null, message: '旧错误' } },
        matchesByProject: {
          'project-demo': [
            match('CONFIRMED', {
              linkedRepo: matchInfo('101', 'Acme/Alpha-Renamed'),
            }),
          ],
        },
      }),
    );
    expect(guide?.displayFullName).toBe('Acme/Alpha-Renamed');
    expect(guide?.step).toEqual({
      kind: 'matched',
      linkedRepo: expect.objectContaining({
        repositoryId: '101',
        fullName: 'Acme/Alpha-Renamed',
      }),
    });
  });

  it('asks the user to log in when the account permission is missing or expired', () => {
    for (const state of ['DISCONNECTED', 'REAUTH_REQUIRED'] as const) {
      const guide = deriveProjectGitHubGuide(
        projectRepo(),
        'project-demo',
        guideData({
          connection: connection(state),
          catalog: { status: 'not-requested' },
        }),
      );
      expect(guide?.step, state).toEqual({ kind: 'login' });
    }
  });

  it('uses local candidate evidence and leaves a single candidate to automatic confirmation', () => {
    const single = deriveProjectGitHubGuide(
      projectRepo(),
      'project-demo',
      guideData({
        matchesByProject: {
          'project-demo': [match('CANDIDATES', { candidates: [matchInfo()] })],
        },
        catalog: { status: 'error', error: { code: 'network', message: 'offline' } },
      }),
    );
    expect(single?.step).toEqual({
      kind: 'confirm-candidates',
      candidates: [expect.objectContaining({ repositoryId: '101' })],
    });

    const multiple = deriveProjectGitHubGuide(
      projectRepo(),
      'project-demo',
      guideData({
        matchesByProject: {
          'project-demo': [
            match('CANDIDATES', {
              candidates: [matchInfo('101'), matchInfo('202', 'Acme/Alpha-Fork')],
            }),
          ],
        },
        catalog: { status: 'error', error: { code: 'network', message: 'offline' } },
      }),
    );
    expect(multiple?.step.kind).toBe('confirm-candidates');
    if (multiple?.step.kind === 'confirm-candidates') {
      expect(multiple.step.candidates.map((candidate) => candidate.repositoryId)).toEqual([
        '101',
        '202',
      ]);
    }
  });

  it('keeps a real transient check failure distinct from a missing repository permission', () => {
    const rateLimited = deriveProjectGitHubGuide(
      projectRepo(),
      'project-demo',
      guideData({
        catalog: { status: 'error', error: { code: 'github-rate-limited', message: '慢一点' } },
      }),
    );
    expect(rateLimited?.step).toEqual({
      kind: 'check-failed',
      error: { code: 'github-rate-limited', message: '慢一点' },
    });

    const partial = deriveProjectGitHubGuide(
      projectRepo(),
      'project-demo',
      guideData({
        catalog: {
          status: 'ready',
          catalog: catalog([], [
            {
              code: 'github-network-error',
              message: 'GitHub 网络请求失败，请稍后重试。',
              installationId: 'inst-1',
            },
          ]),
        },
      }),
    );
    expect(partial?.step).toEqual({
      kind: 'check-failed',
      error: { code: 'github-network-error', message: 'GitHub 网络请求失败，请稍后重试。' },
    });
  });

  it('treats a missing catalog repository without transient problems as missing access', () => {
    const noProblems = deriveProjectGitHubGuide(
      projectRepo(),
      'project-demo',
      guideData({ catalog: { status: 'ready', catalog: catalog([]) } }),
    );
    expect(noProblems?.step).toEqual({ kind: 'needs-access' });

    const blocked = deriveProjectGitHubGuide(
      projectRepo(),
      'project-demo',
      guideData({
        catalog: {
          status: 'ready',
          catalog: catalog([], [
            {
              code: 'github-installation-access-blocked',
              message: '等待组织批准。',
              installationId: 'inst-1',
            },
          ]),
        },
      }),
    );
    expect(blocked?.step).toEqual({ kind: 'needs-access' });
    expect(blocked?.problems).toHaveLength(1);
  });

  it('maps auth-invalid catalog errors to the login action instead of a generic retry', () => {
    const guide = deriveProjectGitHubGuide(
      projectRepo(),
      'project-demo',
      guideData({
        catalog: {
          status: 'error',
          error: { code: 'github-authorization-revoked', message: 'GitHub 授权已失效' },
        },
      }),
    );
    expect(guide?.step).toEqual({ kind: 'login' });
  });

  it('maps a catalogue-level access-blocked error to the GitHub access action', () => {
    const guide = deriveProjectGitHubGuide(
      projectRepo(),
      'project-demo',
      guideData({
        catalog: {
          status: 'error',
          error: {
            code: 'github-installation-access-blocked',
            message: 'GitHub 拒绝访问，可能在等待组织批准。',
          },
        },
      }),
    );
    expect(guide?.step).toEqual({ kind: 'needs-access' });
  });

  it('derives the private automatic steps from read state without inventing a match', () => {
    const add = deriveProjectGitHubGuide(projectRepo(), 'project-demo', guideData());
    expect(add?.step).toEqual({ kind: 'add-to-scope', repositoryId: '101' });

    const sync = deriveProjectGitHubGuide(
      projectRepo(),
      'project-demo',
      guideData({ selected: [selectedRepo()] }),
    );
    expect(sync?.step).toEqual({ kind: 'sync-repository', repositoryId: '101' });

    const noCandidate = deriveProjectGitHubGuide(
      projectRepo(),
      'project-demo',
      guideData({ selected: [selectedRepo()], synced: [syncedRepo()] }),
    );
    expect(noCandidate?.step).toEqual({ kind: 'no-candidate' });
  });

  it('returns read-failed for a stopped automatic read and login for an auth-invalid failure', () => {
    const failed = deriveProjectGitHubGuide(
      projectRepo(),
      'project-demo',
      guideData({
        readFailures: { 'repo-alpha': { code: 'github-network-error', message: '网络错误' } },
      }),
    );
    expect(failed?.step).toEqual({
      kind: 'read-failed',
      error: { code: 'github-network-error', message: '网络错误' },
    });

    const reauth = deriveProjectGitHubGuide(
      projectRepo(),
      'project-demo',
      guideData({
        readFailures: {
          'repo-alpha': { code: 'github-authorization-revoked', message: 'GitHub 授权已失效' },
        },
      }),
    );
    expect(reauth?.step).toEqual({ kind: 'login' });
  });

  it('does not invent a match state when the match read is missing', () => {
    const guide = deriveProjectGitHubGuide(
      projectRepo(),
      'project-demo',
      guideData({
        selected: [selectedRepo()],
        synced: [syncedRepo()],
        matchesByProject: {},
      }),
    );
    expect(guide?.step.kind).toBe('check-failed');
  });
});
