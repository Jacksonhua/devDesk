import { describe, expect, it } from 'vitest';

import type {
  GitHubAvailableRepository,
  GitHubConnection,
  GitHubRepo,
  GitHubRepoMatchInfo,
  GitHubRepositoryCatalog,
  GitHubSyncRepository,
  ProjectRepo,
  ProjectRepoGithubMatch,
} from '../api';
import {
  deriveProjectGitHubGuide,
  githubFullNameKey,
  parseGitHubRepoRef,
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

  it('keeps a confirmed link and its detail entry even when disconnected', () => {
    const guide = deriveProjectGitHubGuide(
      projectRepo(),
      'project-demo',
      guideData({
        connection: connection('DISCONNECTED'),
        catalog: { status: 'not-requested' },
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
    expect(guide?.step).toMatchObject({
      kind: 'matched',
      linkedRepo: { repositoryId: '101', fullName: 'Acme/Alpha-Renamed' },
    });
  });

  it('asks to connect or reauthorize before touching a live catalog', () => {
    const disconnected = deriveProjectGitHubGuide(
      projectRepo(),
      'project-demo',
      guideData({
        connection: connection('DISCONNECTED'),
        catalog: { status: 'not-requested' },
      }),
    );
    expect(disconnected?.step).toEqual({ kind: 'connect' });

    const reauth = deriveProjectGitHubGuide(
      projectRepo(),
      'project-demo',
      guideData({
        connection: connection('REAUTH_REQUIRED'),
        catalog: { status: 'not-requested' },
      }),
    );
    expect(reauth?.step).toEqual({ kind: 'reauthorize' });
  });

  it('uses local candidate evidence without requiring a live catalog', () => {
    const guide = deriveProjectGitHubGuide(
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
    expect(guide?.step.kind).toBe('confirm-candidates');
    if (guide?.step.kind === 'confirm-candidates') {
      expect(guide.step.candidates.map((candidate) => candidate.repositoryId)).toEqual([
        '101',
        '202',
      ]);
    }
  });

  it('reports a real catalog read failure instead of claiming the App is missing', () => {
    const guide = deriveProjectGitHubGuide(
      projectRepo(),
      'project-demo',
      guideData({
        catalog: { status: 'error', error: { code: 'network', message: '读取失败' } },
      }),
    );
    expect(guide?.step).toEqual({
      kind: 'catalog-error',
      error: { code: 'network', message: '读取失败' },
    });
  });

  it('asks to install/configure when the connected App catalog lacks the repo and keeps problems', () => {
    const problem = {
      code: 'github-installation-error',
      message: 'GitHub App 访问失败',
      installationId: 'inst-1',
    };
    const guide = deriveProjectGitHubGuide(
      projectRepo(),
      'project-demo',
      guideData({ catalog: { status: 'ready', catalog: catalog([], [problem]) } }),
    );
    expect(guide?.step).toEqual({ kind: 'install-app' });
    expect(guide?.problems).toEqual([problem]);
  });

  it('moves only to the next explicit step: add scope, sync, then no candidate', () => {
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

  it('does not invent a match state when the match read is missing', () => {
    const guide = deriveProjectGitHubGuide(
      projectRepo(),
      'project-demo',
      guideData({ matchesByProject: {} }),
    );
    expect(guide?.step).toEqual({ kind: 'match-error' });
  });
});
