import { describe, expect, it } from 'vitest';

import type {
  ActivityEvent,
  GitHubRepoMatchInfo,
  Project,
  ProjectPath,
  ProjectRepoGithubMatch,
} from '../api';
import {
  choosePrimaryGitWorktree,
  githubAssociationLabel,
  latestLocalObservation,
  projectPathDisplayName,
  summarizeActivity,
  summarizeGit,
  summarizeGithub,
  summarizeWorkspaces,
} from './projectDetailModel';

const T0 = 1_797_610_000_000;
const HASH = 'a'.repeat(40);

function makePath(id: string, overrides: Partial<ProjectPath> = {}): ProjectPath {
  return {
    id,
    rootPath: `C:\\work\\${id}`,
    canonicalPathHash: `hash-${id}`,
    kind: 'git',
    isPrimary: false,
    lastScannedAt: T0,
    lastVerifiedAt: T0,
    availability: 'available',
    availabilityIssue: null,
    snapshot: {
      head: { kind: 'branch', name: 'main', unborn: false, oid: HASH },
      workingTree: { clean: true, staged: 0, modified: 0, untracked: 0, conflicted: 0 },
      recentCommit: { hash: HASH, subject: 'initial commit', committedAt: T0 - 60_000 },
      remotes: [],
      observedAt: T0,
    },
    ...overrides,
  };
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

function linkedRepo(id: string, isPrivate = false): GitHubRepoMatchInfo {
  return {
    repositoryId: id,
    ownerLogin: 'acme',
    name: `repo-${id}`,
    fullName: `acme/repo-${id}`,
    htmlUrl: `https://github.com/acme/repo-${id}`,
    private: isPrivate,
    archived: false,
    lastConfirmedAt: T0,
  };
}

function match(
  projectRepoId: string,
  state: ProjectRepoGithubMatch['state'],
  repo: GitHubRepoMatchInfo | null = null,
): ProjectRepoGithubMatch {
  return {
    projectRepoId,
    state,
    linkedRepo: repo,
    candidates: repo === null ? [] : [repo],
  };
}

function makeEvent(overrides: Partial<ActivityEvent> = {}): ActivityEvent {
  return {
    id: 'event-1',
    projectId: 'project-demo',
    sourceType: 'GIT',
    sourceId: HASH,
    eventType: 'GIT_COMMIT_CREATED',
    title: 'commit',
    description: null,
    payloadJson: null,
    occurredAt: T0,
    collectedAt: T0 + 500,
    timeSource: null,
    isBackfilled: false,
    dedupeKey: null,
    ...overrides,
  };
}

describe('projectDetailModel', () => {
  it('labels a path with its last segment while keeping the full path authoritative', () => {
    expect(projectPathDisplayName('C:\\work\\devdesk')).toBe('devdesk');
    expect(projectPathDisplayName('C:\\work\\devdesk\\')).toBe('devdesk');
    expect(projectPathDisplayName('C:\\')).toBe('C:');
  });

  it('prefers an available path observation before a retained snapshot or attempt', () => {
    const available = makeProject({
      paths: [
        makePath('available', {
          lastScannedAt: T0 + 300,
          lastVerifiedAt: T0 + 200,
          snapshot: {
            ...makePath('base').snapshot!,
            observedAt: T0 + 100,
          },
        }),
      ],
    });
    expect(latestLocalObservation(available)).toEqual({ at: T0 + 300, kind: 'available' });

    const unavailable = makeProject({
      paths: [
        makePath('unavailable', {
          availability: 'unavailable',
          lastScannedAt: T0 + 1_200,
          lastVerifiedAt: T0 + 1_100,
          snapshot: { ...makePath('base').snapshot!, observedAt: T0 + 900 },
        }),
      ],
    });
    expect(latestLocalObservation(unavailable)).toEqual({ at: T0 + 900, kind: 'last-success' });

    const attemptedOnly = makeProject({
      paths: [
        makePath('attempt', {
          availability: 'unavailable',
          lastScannedAt: T0 + 500,
          snapshot: null,
        }),
      ],
    });
    expect(latestLocalObservation(attemptedOnly)).toEqual({ at: T0 + 500, kind: 'attempt' });
  });

  it('selects the primary available Git worktree and never treats a non-Git root as Git', () => {
    const secondary = makePath('secondary', { lastScannedAt: T0 + 900 });
    const primary = makePath('primary', { isPrimary: true });
    const project = makeProject({
      paths: [
        makePath('plain', { kind: 'nonGit', snapshot: null }),
        secondary,
        makePath('offline', {
          isPrimary: true,
          availability: 'unavailable',
        }),
        primary,
      ],
    });
    expect(choosePrimaryGitWorktree(project)?.id).toBe('primary');
    expect(summarizeWorkspaces(project)).toEqual({
      totalPaths: 4,
      gitWorktrees: 3,
      nonGitRoots: 1,
      availablePaths: 3,
      unavailablePaths: 1,
    });
    expect(summarizeGit(project).branchLabel).toBe('main');
    expect(summarizeGit(project).recentCommit?.subject).toBe('initial commit');
  });

  it('counts distinct confirmed GitHub repos and reports pending associations separately', () => {
    const alpha = linkedRepo('10');
    const beta = linkedRepo('20', true);
    const project = makeProject({
      repos: [
        { id: 'repo-a' },
        { id: 'repo-b' },
        { id: 'repo-c' },
      ] as Project['repos'],
      repoCandidates: [
        { normalizedLocator: 'github.com/acme/candidate', confirmed: false },
        { normalizedLocator: 'github.com/acme/confirmed', confirmed: true },
      ] as Project['repoCandidates'],
    });
    const summary = summarizeGithub(project, [
      match('repo-a', 'CONFIRMED', alpha),
      match('repo-b', 'CONFIRMED', alpha),
      match('repo-c', 'CANDIDATES', beta),
      match('repo-a', 'CONFIRMED', alpha),
    ]);
    expect(summary.linkedRepositoryCount).toBe(1);
    expect(summary.publicCount).toBe(1);
    expect(summary.privateCount).toBe(0);
    expect(summary.pendingProjectRepoCount).toBe(1);
    expect(summary.pendingGithubMatchCount).toBe(1);
    expect(summary.remoteCandidateCount).toBe(1);
    expect(summary.linkedRepositoryIds).toEqual(['10']);
  });

  it('uses the newest known activity for the overview and keeps unknown occurrence time honest', () => {
    const knownOlder = makeEvent({
      id: 'known-older',
      occurredAt: T0 - 10_000,
      title: 'older commit',
    });
    const knownNewer = makeEvent({
      id: 'known-newer',
      occurredAt: T0,
      title: 'newer commit',
    });
    const unknown = makeEvent({
      id: 'unknown',
      occurredAt: null,
      collectedAt: T0 + 99_000,
      title: 'detected only',
    });
    const summary = summarizeActivity([unknown, knownOlder, knownNewer]);
    expect(summary.latest?.id).toBe('known-newer');
    expect(summary.timeKnown).toBe(true);
    expect(summary.count).toBe(3);

    const unknownOnly = summarizeActivity([unknown]);
    expect(unknownOnly.latest?.id).toBe('unknown');
    expect(unknownOnly.timeKnown).toBe(false);
    expect(unknownOnly.timeLabel).toBe('发生时间未知');
  });

  it('keeps header GitHub wording grounded in the real match state', () => {
    const project = makeProject({
      repos: [{ id: 'repo-a' }] as Project['repos'],
      repoCandidates: [{ normalizedLocator: 'x', confirmed: false }] as Project['repoCandidates'],
    });
    expect(githubAssociationLabel(project, { kind: 'loading' })).toBe('GitHub 关联核对中…');
    expect(githubAssociationLabel(project, { kind: 'error', message: 'failed' })).toBe(
      'GitHub 关联状态未知',
    );
    expect(
      githubAssociationLabel(project, {
        kind: 'ready',
        matches: [match('repo-a', 'CONFIRMED', linkedRepo('10'))],
      }),
    ).toBe('GitHub 已关联 1 个仓库');
  });
});
