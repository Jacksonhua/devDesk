import { describe, expect, it } from 'vitest';

import type { ActivityEvent, Project } from '../api';
import { describeActivityEvent } from '../pages/activityFormat';
import { localDateKey, resolveActivityRange, buildActivityView } from '../pages/activityModel';
import {
  activityCommitHash,
  activityProjectInfo,
  activityProjectOptions,
  activityRangeSummary,
  activitySourceLabel,
  activityTimeSourceLabel,
  activityTypeOptions,
  describeActivityChange,
  filterActivityView,
  formatActivityPayload,
  getActivityVisual,
  hasActiveActivityFilters,
  matchesActivityFilters,
  UNASSOCIATED_PROJECT_KEY,
  UNKNOWN_PROJECT_KEY,
} from './activityPresentation';

const NOW_MS = new Date(2026, 11, 16, 10, 0, 0, 0).getTime();

function makeEvent(overrides: Partial<ActivityEvent> = {}): ActivityEvent {
  return {
    id: 'event-1',
    projectId: null,
    sourceType: 'TASK',
    sourceId: 'task-1',
    eventType: 'TASK_CREATED',
    title: 'Timeline task',
    description: null,
    payloadJson: '{"status":"BACKLOG"}',
    occurredAt: NOW_MS - 60_000,
    collectedAt: NOW_MS - 60_000,
    timeSource: 'user_operation',
    isBackfilled: false,
    dedupeKey: 'task:task-1:created',
    ...overrides,
  };
}

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: 'project-a',
    name: 'Alpha Project',
    description: null,
    status: 'active',
    mergedIntoProjectId: null,
    createdAt: 1,
    updatedAt: 1,
    paths: [],
    repos: [],
    repoCandidates: [],
    ...overrides,
  };
}

describe('activityPresentation — event visuals and key changes', () => {
  it('maps known event types to restrained icons/tones and falls back honestly for unknown types', () => {
    expect(getActivityVisual(makeEvent({ eventType: 'GIT_COMMIT_CREATED', sourceType: 'GIT' }))).toEqual({
      kindLabel: 'Git · 提交',
      icon: 'git-commit',
      tone: 'indigo',
    });
    expect(getActivityVisual(makeEvent({ eventType: 'GIT_CHECKOUT_CHANGED', sourceType: 'GIT' }))).toEqual({
      kindLabel: 'Git · 检出变化',
      icon: 'git-branch',
      tone: 'indigo',
    });
    expect(getActivityVisual(makeEvent({ eventType: 'TASK_COMPLETED' }))).toEqual({
      kindLabel: 'Task · 已完成',
      icon: 'check-circle',
      tone: 'sage',
    });
    expect(getActivityVisual(makeEvent({ eventType: 'GITHUB_PR_MERGED', sourceType: 'GITHUB' }))).toEqual({
      kindLabel: 'GitHub · Pull Request',
      icon: 'git-merge',
      tone: 'sage',
    });
    expect(
      getActivityVisual(
        makeEvent({
          eventType: 'GITHUB_ISSUE_UPDATED',
          sourceType: 'GITHUB',
          description: '观察到的变化：状态 OPEN → CLOSED。',
        }),
      ),
    ).toMatchObject({ icon: 'circle-check', tone: 'neutral' });
    expect(
      getActivityVisual(makeEvent({ eventType: 'GITHUB_ISSUE_UPDATED', sourceType: 'GITHUB', description: null })),
    ).toMatchObject({ icon: 'circle-dot', tone: 'neutral' });
    expect(getActivityVisual(makeEvent({ sourceType: 'GITHUB', eventType: 'GITHUB_PR_READY' }))).toEqual({
      kindLabel: 'GitHub',
      icon: 'circle-help',
      tone: 'neutral',
    });
    expect(getActivityVisual(makeEvent({ sourceType: 'AGENT', eventType: 'AGENT_FUTURE' }))).toEqual({
      kindLabel: 'Agent',
      icon: 'bot',
      tone: 'neutral',
    });
    expect(getActivityVisual(makeEvent({ sourceType: 'AUDIT', eventType: 'AUDIT_FUTURE' }))).toEqual({
      kindLabel: 'AUDIT',
      icon: 'circle-help',
      tone: 'neutral',
    });
  });

  it('compacts controlled Task statuses without inventing meaning for malformed or future payloads', () => {
    const created = makeEvent({ payloadJson: '{"status":"BACKLOG"}' });
    expect(describeActivityChange(created)).toBe('初始状态：待整理');
    const changed = makeEvent({
      eventType: 'TASK_STATUS_CHANGED',
      payloadJson: '{"fromStatus":"TODO","toStatus":"REVIEW"}',
    });
    expect(describeActivityChange(changed)).toBe('待办 → 待评审');
    const completed = makeEvent({
      eventType: 'TASK_COMPLETED',
      payloadJson: '{"fromStatus":"REVIEW","toStatus":"DONE"}',
    });
    expect(describeActivityChange(completed)).toBe('待评审 → 已完成');
    expect(
      describeActivityChange(
        makeEvent({ eventType: 'TASK_DELETED', payloadJson: '{"status":"IN_PROGRESS"}' }),
      ),
    ).toBe('删除时状态：进行中');
    expect(
      describeActivityChange(
        makeEvent({ eventType: 'TASK_RESTORED', payloadJson: '{"status":"DONE"}' }),
      ),
    ).toBe('恢复时状态：已完成');

    const broken = makeEvent({ eventType: 'TASK_STATUS_CHANGED', payloadJson: '{"fromStatus":"TODO","toStatus":"NOPE"}' });
    const brokenDescription = describeActivityEvent(broken);
    expect(describeActivityChange(broken, brokenDescription)).toBe(brokenDescription.detail);
    expect(describeActivityChange(broken, brokenDescription)).toContain('变更后状态未知');

    const future = makeEvent({ eventType: 'TASK_ARCHIVED', payloadJson: '{"status":"DONE"}' });
    expect(describeActivityChange(future)).toBeNull();
  });

  it('uses Git detail, explicit GitHub change summaries, and no invented change for commits', () => {
    const commit = makeEvent({
      sourceType: 'GIT',
      sourceId: 'a'.repeat(40),
      eventType: 'GIT_COMMIT_CREATED',
      title: 'Fix parser',
    });
    const commitDescription = describeActivityEvent(commit);
    expect(describeActivityChange(commit, commitDescription)).toBeNull();
    expect(activityCommitHash(commit, commitDescription)).toBe('aaaaaaaa');
    expect(activityCommitHash(makeEvent({ sourceType: 'TASK' }))).toBeNull();

    const checkout = makeEvent({
      sourceType: 'GIT',
      eventType: 'GIT_CHECKOUT_CHANGED',
      payloadJson:
        '{"kind":"checkout","from":{"kind":"branch","name":"main"},"to":{"kind":"branch","name":"feature/x"}}',
    });
    expect(describeActivityChange(checkout, describeActivityEvent(checkout))).toBe('main → feature/x');

    const github = makeEvent({
      sourceType: 'GITHUB',
      eventType: 'GITHUB_PR_MERGED',
      title: 'PR acme/widget #7 已合并：Fix bug',
      description: '观察到的变化：状态 OPEN → MERGED。发生时间取 GitHub merged_at。',
    });
    expect(describeActivityChange(github, describeActivityEvent(github))).toBe('状态 OPEN → MERGED');
    const githubNoSummary = makeEvent({
      sourceType: 'GITHUB',
      eventType: 'GITHUB_PR_OPENED',
      description: '在最近一次完整 PR 枚举之后出现；发生时间取 GitHub created_at。',
    });
    expect(describeActivityChange(githubNoSummary, describeActivityEvent(githubNoSummary))).toBeNull();
  });

  it('keeps source and time-source labels honest for unknown values', () => {
    expect(activitySourceLabel('GIT')).toBe('Git');
    expect(activitySourceLabel('AUDIT')).toBe('AUDIT');
    expect(activityTimeSourceLabel('github_pr_merged_at')).toBe('PR 合并时间');
    expect(activityTimeSourceLabel('git_committer')).toBe('Git 提交时间');
    expect(activityTimeSourceLabel('future_clock')).toBeNull();
  });
});

describe('activityPresentation — project context, options and display-only filters', () => {
  const alpha = makeProject({ id: 'p-a', name: 'Alpha' });
  const beta = makeProject({ id: 'p-b', name: 'Beta' });
  const archived = makeProject({ id: 'p-old', name: 'Old', status: 'archived' });

  it('resolves attribution labels and filter keys without rewriting the event', () => {
    expect(activityProjectInfo(null, [alpha])).toEqual({
      key: UNASSOCIATED_PROJECT_KEY,
      label: '未关联项目',
    });
    expect(activityProjectInfo('missing', [alpha])).toEqual({
      key: UNKNOWN_PROJECT_KEY,
      label: '未知项目',
    });
    expect(activityProjectInfo('p-a', [alpha])).toEqual({ key: 'project:p-a', label: 'Alpha' });
    expect(activityProjectInfo('p-old', [archived])).toEqual({
      key: 'project:p-old',
      label: 'Old（已归档）',
    });
    const event = makeEvent({ projectId: 'p-old' });
    activityProjectInfo(event.projectId, [archived]);
    expect(event.projectId).toBe('p-old');
  });

  it('builds type/project options from real read results in stable order', () => {
    const events = [
      makeEvent({ id: 'a', sourceType: 'AUDIT', projectId: 'p-a' }),
      makeEvent({ id: 'b', sourceType: 'GIT', projectId: null }),
      makeEvent({ id: 'c', sourceType: 'GITHUB', projectId: 'missing' }),
      makeEvent({ id: 'd', sourceType: 'TASK', projectId: 'p-b' }),
      makeEvent({ id: 'e', sourceType: 'TASK', projectId: 'p-a' }),
    ];
    expect(activityTypeOptions(events).map((option) => option.value)).toEqual([
      'all',
      'GIT',
      'TASK',
      'GITHUB',
      'AGENT',
      'SYSTEM',
      'AUDIT',
    ]);
    expect(activityProjectOptions(events, [alpha, archived, beta])).toEqual([
      { value: 'all', label: '全部项目' },
      { value: 'project:p-a', label: 'Alpha' },
      { value: 'project:p-b', label: 'Beta' },
      { value: UNASSOCIATED_PROJECT_KEY, label: '未关联项目' },
      { value: UNKNOWN_PROJECT_KEY, label: '未知项目' },
    ]);
  });

  it('filters display rows by project/type/query without mutating the base ActivityView', () => {
    const knownToday = makeEvent({
      id: 'known-alpha',
      projectId: 'p-a',
      title: 'Parser commit',
      occurredAt: new Date(2026, 11, 16, 9, 0).getTime(),
      collectedAt: new Date(2026, 11, 16, 9, 0).getTime(),
    });
    const knownYesterday = makeEvent({
      id: 'known-beta',
      projectId: 'p-b',
      eventType: 'GIT_COMMIT_CREATED',
      sourceType: 'GIT',
      sourceId: 'a'.repeat(40),
      title: 'Commit parser',
      occurredAt: new Date(2026, 11, 15, 9, 0).getTime(),
      collectedAt: new Date(2026, 11, 15, 9, 0).getTime(),
    });
    const unknown = makeEvent({
      id: 'unknown-alpha',
      projectId: 'p-a',
      title: 'Alpha observation',
      occurredAt: null,
      collectedAt: new Date(2026, 11, 10, 9, 0).getTime(),
    });
    const range = resolveActivityRange({ kind: 'today' }, NOW_MS);
    if (!range.ok) throw new Error('range should be valid');
    const base = buildActivityView([knownToday, knownYesterday, unknown], range.range);
    const snapshot = JSON.stringify(base);

    const all = filterActivityView(base, [alpha, beta], {
      query: '',
      sourceType: 'all',
      projectKey: 'all',
    });
    expect(all).toBe(base);
    expect(hasActiveActivityFilters({ query: '  ', sourceType: 'all', projectKey: 'all' })).toBe(false);

    const alphaOnly = filterActivityView(base, [alpha, beta], {
      query: 'alpha',
      sourceType: 'all',
      projectKey: 'all',
    });
    expect(alphaOnly.buckets.map((bucket) => bucket.events.map((event) => event.id))).toEqual([
      ['known-alpha'],
    ]);
    expect(alphaOnly.unknown.map((event) => event.id)).toEqual(['unknown-alpha']);
    expect(alphaOnly.knownCount).toBe(1);
    expect(JSON.stringify(base)).toBe(snapshot);

    const gitOnly = filterActivityView(base, [alpha, beta], {
      query: '',
      sourceType: 'GIT',
      projectKey: 'all',
    });
    expect(gitOnly.buckets).toHaveLength(0);
    expect(gitOnly.knownCount).toBe(0);
    expect(gitOnly.unknown).toHaveLength(0);

    const commitQuery = filterActivityView(base, [alpha, beta], {
      query: 'GIT_COMMIT_CREATED',
      sourceType: 'all',
      projectKey: 'all',
    });
    expect(commitQuery.knownCount).toBe(0);
    const betaProject = filterActivityView(base, [alpha, beta], {
      query: 'aaaa',
      sourceType: 'all',
      projectKey: 'project:p-b',
    });
    expect(betaProject.knownCount).toBe(0);
    expect(
      matchesActivityFilters(knownYesterday, [alpha, beta], {
        query: 'aaaa',
        sourceType: 'all',
        projectKey: 'all',
      }),
    ).toBe(true);
  });

  it('formats compact local range summaries and raw payload honestly', () => {
    const week = resolveActivityRange({ kind: 'thisWeek' }, NOW_MS);
    if (!week.ok) throw new Error('range should be valid');
    expect(activityRangeSummary(week.range)).toEqual({
      name: '本周',
      dates: '12月14日 – 12月20日',
    });
    const custom = resolveActivityRange({ kind: 'custom', from: '2026-12-10', to: '2026-12-11' }, NOW_MS);
    if (!custom.ok) throw new Error('range should be valid');
    expect(activityRangeSummary(custom.range)).toEqual({
      name: '自定义范围',
      dates: '12月10日 至 12月11日',
    });
    expect(localDateKey(week.range.startMs)).toBe('2026-12-14');
    expect(formatActivityPayload(null)).toBeNull();
    expect(formatActivityPayload('   ')).toBeNull();
    expect(formatActivityPayload('{"fromStatus":"TODO","toStatus":"DONE"}')).toBe(
      '{\n  "fromStatus": "TODO",\n  "toStatus": "DONE"\n}',
    );
    expect(formatActivityPayload('{broken')).toBe('{broken');
  });
});
