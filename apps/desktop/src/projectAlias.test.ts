import { describe, expect, it } from 'vitest';

import type { Project } from './api';
import {
  projectAliasLinkTarget,
  projectAliasTreeIds,
  resolveProjectAlias,
} from './pages/projectAlias';

function makeProject(id: string, mergedIntoProjectId: string | null = null): Project {
  return {
    id,
    name: `Project ${id}`,
    description: null,
    status: mergedIntoProjectId === null ? 'active' : 'archived',
    mergedIntoProjectId,
    createdAt: 1,
    updatedAt: 1,
    paths: [],
    repos: [],
    repoCandidates: [],
  };
}

describe('project alias resolution helpers', () => {
  it('resolves a multi-level chain to its final root and builds the whole tree', () => {
    const root = makeProject('root');
    const middle = makeProject('middle', root.id);
    const leaf = makeProject('leaf', middle.id);
    const otherRoot = makeProject('other');
    const otherAlias = makeProject('other-alias', otherRoot.id);
    const projects = [root, middle, leaf, otherRoot, otherAlias];

    const resolved = resolveProjectAlias(projects, leaf.id);
    expect(resolved.state).toBe('resolved');
    if (resolved.state === 'resolved') {
      expect(resolved.rootId).toBe(root.id);
      expect(resolved.root).toBe(root);
      expect(resolved.chain.map((project) => project.id)).toEqual([leaf.id, middle.id, root.id]);
    }
    expect([...projectAliasTreeIds(projects, leaf.id)].sort()).toEqual(
      [root.id, middle.id, leaf.id].sort(),
    );
    expect([...projectAliasTreeIds(projects, root.id)].sort()).toEqual(
      [root.id, middle.id, leaf.id].sort(),
    );
    expect(projectAliasLinkTarget(projects, leaf)).toBe(root);
    expect(projectAliasLinkTarget(projects, root)).toBeNull();
  });

  it('reports a cycle without looping, keeps only the requested id as fallback and offers no link', () => {
    const root = makeProject('root');
    const first = makeProject('first', 'second');
    const second = makeProject('second', 'first');
    const child = makeProject('child', 'first');
    const projects = [root, first, second, child];

    const firstResolution = resolveProjectAlias(projects, first.id);
    expect(firstResolution.state).toBe('cycle');
    expect(firstResolution.root).toBeNull();
    if (firstResolution.state === 'cycle') {
      expect(firstResolution.rootId).toBe(first.id);
      expect(firstResolution.cycleAt).toBe(first.id);
      expect(firstResolution.chain.map((project) => project.id)).toEqual([first.id, second.id]);
    }

    const childResolution = resolveProjectAlias(projects, child.id);
    expect(childResolution.state).toBe('cycle');
    if (childResolution.state === 'cycle') {
      expect(childResolution.rootId).toBe(first.id);
      expect(childResolution.cycleAt).toBe(first.id);
      expect(childResolution.chain.map((project) => project.id)).toEqual([
        child.id,
        first.id,
        second.id,
      ]);
    }
    expect([...projectAliasTreeIds(projects, first.id)]).toEqual([first.id]);
    expect([...projectAliasTreeIds(projects, child.id)]).toEqual([child.id]);
    expect(projectAliasLinkTarget(projects, first)).toBeNull();
    expect(projectAliasLinkTarget(projects, child)).toBeNull();
    expect(resolveProjectAlias(projects, root.id).state).toBe('resolved');
  });

  it('reports missing targets without throwing and falls back conservatively', () => {
    const root = makeProject('root');
    const first = makeProject('first', 'gone');
    const child = makeProject('child', first.id);
    const projects = [root, first, child];

    const firstResolution = resolveProjectAlias(projects, first.id);
    expect(firstResolution.state).toBe('missing');
    expect(firstResolution.root).toBeNull();
    if (firstResolution.state === 'missing') {
      expect(firstResolution.rootId).toBe('gone');
      expect(firstResolution.missingId).toBe('gone');
      expect(firstResolution.chain.map((project) => project.id)).toEqual([first.id]);
    }

    const childResolution = resolveProjectAlias(projects, child.id);
    expect(childResolution.state).toBe('missing');
    if (childResolution.state === 'missing') {
      expect(childResolution.rootId).toBe('gone');
      expect(childResolution.chain.map((project) => project.id)).toEqual([child.id, first.id]);
    }

    const directMissing = resolveProjectAlias(projects, 'never-loaded');
    expect(directMissing.state).toBe('missing');
    if (directMissing.state === 'missing') {
      expect(directMissing.chain).toEqual([]);
      expect(directMissing.missingId).toBe('never-loaded');
    }
    expect([...projectAliasTreeIds(projects, child.id)]).toEqual([child.id]);
    expect([...projectAliasTreeIds(projects, 'never-loaded')]).toEqual(['never-loaded']);
    expect(projectAliasLinkTarget(projects, first)).toBeNull();
    expect(projectAliasLinkTarget(projects, child)).toBeNull();
  });
});
