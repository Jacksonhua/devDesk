import { describe, expect, it } from 'vitest';

import type { ActivityEvent, GitSnapshot, Project, ProjectPath } from '../api';
import { buildProjectCardModel } from './projectCardModel';

const T0 = 1_797_610_000_000;
const HASH_A = 'a'.repeat(40);
const HASH_B = 'b'.repeat(40);

function snapshot(overrides: Partial<GitSnapshot> = {}): GitSnapshot {
  return {
    head: { kind: 'branch', name: 'main', unborn: false, oid: HASH_A },
    workingTree: { clean: true, staged: 0, modified: 0, untracked: 0, conflicted: 0 },
    recentCommit: {
      hash: HASH_A,
      subject: 'initial commit',
      committedAt: T0 - 60_000,
    },
    remotes: [],
    observedAt: T0,
    ...overrides,
  };
}

function makePath(name = 'demo', overrides: Partial<ProjectPath> = {}): ProjectPath {
  return {
    id: `path-${name}`,
    rootPath: `C:\\work\\${name}`,
    canonicalPathHash: `hash-${name}`,
    kind: 'git',
    isPrimary: true,
    lastScannedAt: T0 + 5_000,
    lastVerifiedAt: T0 + 4_000,
    availability: 'available',
    availabilityIssue: null,
    snapshot: snapshot(),
    ...overrides,
  };
}

function makeProject(name = 'demo', overrides: Partial<Project> = {}): Project {
  return {
    id: `project-${name}`,
    name,
    description: null,
    status: 'active',
    mergedIntoProjectId: null,
    createdAt: T0 - 20_000,
    updatedAt: T0 + 9_000,
    paths: [makePath(name)],
    repos: [],
    repoCandidates: [],
    ...overrides,
  };
}

function makeEvent(
  id: string,
  projectId: string | null,
  occurredAt: number | null,
  overrides: Partial<ActivityEvent> = {},
): ActivityEvent {
  return {
    id,
    projectId,
    sourceType: 'GIT',
    sourceId: 'source-git',
    eventType: 'GIT_COMMIT_CREATED',
    title: 'commit',
    description: null,
    payloadJson: null,
    occurredAt,
    collectedAt: T0 + 10_000,
    timeSource: null,
    isBackfilled: false,
    dedupeKey: null,
    ...overrides,
  };
}

describe('project card model', () => {
  it('summarizes the primary available Git worktree and trims an optional description', () => {
    const primary = makePath('demo', { id: 'path-primary', isPrimary: true });
    const other = makePath('demo', {
      id: 'path-other',
      isPrimary: false,
      snapshot: snapshot({
        head: { kind: 'branch', name: 'feature/other', unborn: false, oid: HASH_B },
      }),
    });
    const project = makeProject('demo', {
      description: '  本地开发工作台。  ',
      paths: [other, primary],
    });

    const model = buildProjectCardModel(project, [project], []);

    expect(model).toMatchObject({
      description: '本地开发工作台。',
      branchLabel: 'main',
      workspaceState: 'clean',
      workspaceLabel: '干净',
      activityAt: T0 - 60_000,
      archived: false,
      alias: false,
      aliasRootName: null,
    });
  });

  it('treats an empty description as absent', () => {
    const project = makeProject('demo', { description: '   ' });
    expect(buildProjectCardModel(project, [project], []).description).toBeNull();
  });

  it('reports unavailable instead of claiming a stale snapshot is currently clean', () => {
    const project = makeProject('demo', {
      paths: [
        makePath('demo', {
          availability: 'unavailable',
          availabilityIssue: { code: 'missing', message: '路径不存在' },
        }),
      ],
    });

    const model = buildProjectCardModel(project, [project], []);

    expect(model).toMatchObject({
      branchLabel: 'main',
      workspaceState: 'unavailable',
      workspaceLabel: '暂不可访问',
      activityAt: T0 - 60_000,
    });
  });

  it('prefers an available worktree over an unavailable primary path', () => {
    const unavailablePrimary = makePath('demo', {
      id: 'path-primary',
      isPrimary: true,
      availability: 'unavailable',
    });
    const availableSecondary = makePath('demo', {
      id: 'path-secondary',
      isPrimary: false,
      snapshot: snapshot({
        head: { kind: 'branch', name: 'live-branch', unborn: false, oid: HASH_B },
      }),
    });
    const project = makeProject('demo', { paths: [unavailablePrimary, availableSecondary] });

    expect(buildProjectCardModel(project, [project], [])).toMatchObject({
      branchLabel: 'live-branch',
      workspaceState: 'clean',
      workspaceLabel: '干净',
    });
  });

  it('distinguishes conflict, changes, no snapshot and non-Git projects without inventing a branch', () => {
    const conflicted = makeProject('conflicted', {
      paths: [
        makePath('conflicted', {
          snapshot: snapshot({
            workingTree: { clean: false, staged: 0, modified: 1, untracked: 0, conflicted: 2 },
          }),
        }),
      ],
    });
    const changed = makeProject('changed', {
      paths: [
        makePath('changed', {
          snapshot: snapshot({
            workingTree: { clean: false, staged: 1, modified: 0, untracked: 2, conflicted: 0 },
          }),
        }),
      ],
    });
    const noSnapshot = makeProject('no-snapshot', {
      paths: [makePath('no-snapshot', { snapshot: null })],
    });
    const nonGit = makeProject('notes', {
      paths: [makePath('notes', { kind: 'nonGit', snapshot: null })],
    });
    const noPath = makeProject('empty', { paths: [] });

    expect(buildProjectCardModel(conflicted, [conflicted], [])).toMatchObject({
      branchLabel: 'main',
      workspaceState: 'conflict',
      workspaceLabel: '有冲突',
    });
    expect(buildProjectCardModel(changed, [changed], [])).toMatchObject({
      branchLabel: 'main',
      workspaceState: 'changes',
      workspaceLabel: '有未提交变更',
    });
    expect(buildProjectCardModel(noSnapshot, [noSnapshot], [])).toMatchObject({
      branchLabel: null,
      workspaceState: 'no-snapshot',
      workspaceLabel: '尚无 Git 观察',
      activityAt: null,
    });
    expect(buildProjectCardModel(nonGit, [nonGit], [])).toMatchObject({
      branchLabel: null,
      workspaceState: 'non-git',
      workspaceLabel: '非 Git 目录',
      activityAt: null,
    });
    expect(buildProjectCardModel(noPath, [noPath], [])).toMatchObject({
      branchLabel: null,
      workspaceState: 'no-snapshot',
      workspaceLabel: '尚无 Git 观察',
      activityAt: null,
    });
  });

  it('shows the detached HEAD label from real snapshot evidence', () => {
    const project = makeProject('detached', {
      paths: [
        makePath('detached', {
          snapshot: snapshot({ head: { kind: 'detached', oid: HASH_B } }),
        }),
      ],
    });
    expect(buildProjectCardModel(project, [project], []).branchLabel).toBe(`分离 HEAD @ ${HASH_B.slice(0, 7)}`);
  });

  it('uses the newer of known activity occurrence and commit time, ignoring unknown occurrence and metadata times', () => {
    const project = makeProject('demo', {
      updatedAt: T0 + 50_000,
      createdAt: T0 - 50_000,
      paths: [
        makePath('demo', {
          lastScannedAt: T0 + 40_000,
          lastVerifiedAt: T0 + 30_000,
          snapshot: snapshot({
            observedAt: T0 + 20_000,
            recentCommit: {
              hash: HASH_A,
              subject: 'commit',
              committedAt: T0 - 1_000,
            },
          }),
        }),
      ],
    });
    const known = makeEvent('known', project.id, T0 - 2_000);
    const unknownOccurrence = makeEvent('unknown', project.id, null, { collectedAt: T0 + 60_000 });
    const otherProject = makeEvent('other', 'project-other', T0 + 70_000);
    const laterCommit = makeEvent('old', project.id, T0 - 3_000);

    const events = [known, unknownOccurrence, otherProject, laterCommit];
    expect(buildProjectCardModel(project, [project], events).activityAt).toBe(T0 - 1_000);

    const newerEvent = makeEvent('newer', project.id, T0 + 500);
    expect(buildProjectCardModel(project, [project], [...events, newerEvent]).activityAt).toBe(T0 + 500);
  });

  it('reports no activity when only unknown occurrence, observation or metadata times exist', () => {
    const project = makeProject('demo', {
      updatedAt: T0 + 50_000,
      paths: [
        makePath('demo', {
          snapshot: snapshot({
            observedAt: T0 + 20_000,
            recentCommit: null,
          }),
        }),
      ],
    });
    const unknownOccurrence = makeEvent('unknown', project.id, null, { collectedAt: T0 + 60_000 });

    expect(buildProjectCardModel(project, [project], [unknownOccurrence]).activityAt).toBeNull();
  });

  it('aggregates alias-tree activity for the keeper but shows an alias only its own evidence', () => {
    const keeper = makeProject('keeper', { id: 'project-keeper' });
    const alias = makeProject('alias', {
      id: 'project-alias',
      status: 'archived',
      mergedIntoProjectId: keeper.id,
    });
    const projects = [keeper, alias];
    const keeperEvent = makeEvent('keeper-event', keeper.id, T0 + 10_000);
    const aliasEvent = makeEvent('alias-event', alias.id, T0 - 500);

    expect(buildProjectCardModel(keeper, projects, [keeperEvent, aliasEvent]).activityAt).toBe(T0 + 10_000);

    const aliasWithoutOwnEvent = buildProjectCardModel(alias, projects, [keeperEvent]);
    expect(aliasWithoutOwnEvent).toMatchObject({
      archived: true,
      alias: true,
      aliasRootName: 'keeper',
      activityAt: T0 - 60_000,
    });

    const aliasWithOwnEvent = buildProjectCardModel(alias, projects, [keeperEvent, aliasEvent]);
    expect(aliasWithOwnEvent.activityAt).toBe(T0 - 500);
  });
});
