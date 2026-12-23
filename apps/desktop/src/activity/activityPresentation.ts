import type { ActivityEvent, Project } from '../api';
import {
  TASK_STATUS_LABELS,
  describeActivityEvent,
  type ActivityEventDescription,
} from '../pages/activityFormat';
import type { ActivityView } from '../pages/activityModel';
import { parseLocalDate } from '../pages/activityModel';

/**
 * Display-only helpers for the Activity page. These functions never mutate events, change
 * time attribution, or alter the existing range/bucket model in activityModel.ts.
 */

export const ACTIVITY_SOURCE_LABELS: Record<string, string> = {
  TASK: 'Task',
  GIT: 'Git',
  GITHUB: 'GitHub',
  AGENT: 'Agent',
  SYSTEM: 'System',
};

export type ActivityTone = 'indigo' | 'sage' | 'neutral';

export type ActivityIconName =
  | 'git-commit'
  | 'git-branch'
  | 'folder-git'
  | 'git-pull-request'
  | 'git-merge'
  | 'check-circle'
  | 'circle-plus'
  | 'circle-dot'
  | 'circle-check'
  | 'rotate-ccw'
  | 'trash'
  | 'folder'
  | 'bot'
  | 'activity'
  | 'circle-help'
  | 'circle-x';

export interface ActivityVisual {
  /** Human-readable event category + meaning shown in the row and drawer header. */
  kindLabel: string;
  icon: ActivityIconName;
  tone: ActivityTone;
}

export function activitySourceLabel(sourceType: string): string {
  return ACTIVITY_SOURCE_LABELS[sourceType] ?? sourceType;
}

export function activityTypeOptions(
  events: readonly ActivityEvent[],
): { value: string; label: string }[] {
  const known = ['GIT', 'TASK', 'GITHUB', 'AGENT', 'SYSTEM'];
  const extra = [...new Set(events.map((event) => event.sourceType))]
    .filter((type) => !known.includes(type))
    .sort();
  return [
    { value: 'all', label: '全部类型' },
    ...known.map((value) => ({ value, label: activitySourceLabel(value) })),
    ...extra.map((value) => ({ value, label: activitySourceLabel(value) })),
  ];
}

export interface ActivityProjectInfo {
  /** Stable filter key; never used as a persisted identity. */
  key: string;
  label: string;
}

export const UNASSOCIATED_PROJECT_KEY = '__unassociated__';
export const UNKNOWN_PROJECT_KEY = '__unknown__';

/** Mirrors the existing Activity page attribution rules, without rewriting stored projectId. */
export function activityProjectInfo(
  projectId: string | null,
  projects: readonly Project[],
): ActivityProjectInfo {
  if (projectId === null) return { key: UNASSOCIATED_PROJECT_KEY, label: '未关联项目' };
  const project = projects.find((candidate) => candidate.id === projectId);
  if (project === undefined) return { key: UNKNOWN_PROJECT_KEY, label: '未知项目' };
  return {
    key: `project:${project.id}`,
    label: project.status === 'archived' ? `${project.name}（已归档）` : project.name,
  };
}

export function activityProjectOptions(
  events: readonly ActivityEvent[],
  projects: readonly Project[],
): { value: string; label: string }[] {
  const seen = new Set<string>();
  const options: { value: string; label: string }[] = [{ value: 'all', label: '全部项目' }];
  for (const project of projects) {
    if (!events.some((event) => event.projectId === project.id)) continue;
    const info = activityProjectInfo(project.id, projects);
    if (seen.has(info.key)) continue;
    seen.add(info.key);
    options.push({ value: info.key, label: info.label });
  }
  if (events.some((event) => event.projectId === null) && !seen.has(UNASSOCIATED_PROJECT_KEY)) {
    options.push({ value: UNASSOCIATED_PROJECT_KEY, label: '未关联项目' });
  }
  if (
    events.some(
      (event) =>
        event.projectId !== null &&
        !projects.some((project) => project.id === event.projectId),
    ) &&
    !seen.has(UNKNOWN_PROJECT_KEY)
  ) {
    options.push({ value: UNKNOWN_PROJECT_KEY, label: '未知项目' });
  }
  return options;
}

function taskStatusLabel(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  if (!Object.prototype.hasOwnProperty.call(TASK_STATUS_LABELS, value)) return null;
  return TASK_STATUS_LABELS[value as keyof typeof TASK_STATUS_LABELS];
}

function parseControlledPayload(payloadJson: string | null): Record<string, unknown> | null {
  if (payloadJson === null || payloadJson.trim() === '') return null;
  try {
    const value: unknown = JSON.parse(payloadJson);
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
    return value as Record<string, unknown>;
  } catch {
    return null;
  }
}

function taskChange(event: ActivityEvent, description: ActivityEventDescription): string | null {
  if (description.detail === null) return null;
  // Missing/malformed Task payloads already have honest fallback text in describeActivityEvent;
  // preserve it instead of trying to reconstruct a cleaner status.
  if (description.payloadIncomplete) return description.detail;
  const payload = parseControlledPayload(event.payloadJson);
  switch (event.eventType) {
    case 'TASK_CREATED': {
      const status = taskStatusLabel(payload?.status);
      return status !== null ? `初始状态：${status}` : description.detail;
    }
    case 'TASK_STATUS_CHANGED':
    case 'TASK_COMPLETED': {
      const from = taskStatusLabel(payload?.fromStatus);
      const to = taskStatusLabel(payload?.toStatus);
      return from !== null && to !== null ? `${from} → ${to}` : description.detail;
    }
    case 'TASK_DELETED': {
      const status = taskStatusLabel(payload?.status);
      return status !== null ? `删除时状态：${status}` : description.detail;
    }
    case 'TASK_RESTORED': {
      const status = taskStatusLabel(payload?.status);
      return status !== null ? `恢复时状态：${status}` : description.detail;
    }
    default:
      return description.detail;
  }
}

function githubChange(description: string | null): string | null {
  if (description === null || description.trim() === '') return null;
  const match = /^观察到的变化：(.*?)(?:。|$)/.exec(description.trim());
  if (!match || match[1].trim() === '') return null;
  return match[1].trim();
}

/**
 * Key change shown beneath the headline. For Git commits the short hash is shown separately;
 * for Task events compact Chinese state labels are enough in the timeline (drawer retains raw
 * payload and the full event description); for GitHub events only the producer's explicit
 * "观察到的变化：" summary is lifted out. Nothing is inferred when the description is absent.
 */
export function describeActivityChange(
  event: ActivityEvent,
  description: ActivityEventDescription = describeActivityEvent(event),
): string | null {
  if (event.sourceType === 'TASK') return taskChange(event, description);
  if (event.eventType === 'GIT_COMMIT_CREATED') return null;
  if (event.sourceType === 'GIT') return description.detail;
  if (event.sourceType === 'GITHUB') return githubChange(event.description);
  return description.detail;
}

/** Short commit prefix already validated by describeActivityEvent; otherwise null. */
export function activityCommitHash(
  event: ActivityEvent,
  description: ActivityEventDescription = describeActivityEvent(event),
): string | null {
  if (event.sourceType !== 'GIT' || event.eventType !== 'GIT_COMMIT_CREATED') return null;
  const match = /^提交哈希 ([0-9a-f]+)$/.exec(description.detail ?? '');
  return match?.[1] ?? null;
}

/** Icon + restrained tone mapping. Unknown/future types get an honest neutral fallback. */
export function getActivityVisual(event: ActivityEvent): ActivityVisual {
  switch (event.eventType) {
    case 'TASK_CREATED':
      return { kindLabel: 'Task · 创建', icon: 'circle-plus', tone: 'sage' };
    case 'TASK_STATUS_CHANGED':
      return { kindLabel: 'Task · 状态变更', icon: 'circle-dot', tone: 'sage' };
    case 'TASK_COMPLETED':
      return { kindLabel: 'Task · 已完成', icon: 'check-circle', tone: 'sage' };
    case 'TASK_DELETED':
      return { kindLabel: 'Task · 已删除', icon: 'trash', tone: 'neutral' };
    case 'TASK_RESTORED':
      return { kindLabel: 'Task · 已恢复', icon: 'rotate-ccw', tone: 'sage' };
    case 'GIT_COMMIT_CREATED':
      return { kindLabel: 'Git · 提交', icon: 'git-commit', tone: 'indigo' };
    case 'GIT_CHECKOUT_CHANGED':
      return { kindLabel: 'Git · 检出变化', icon: 'git-branch', tone: 'indigo' };
    case 'GIT_WORKTREE_CHANGED':
      return { kindLabel: 'Git · 工作区变化', icon: 'folder-git', tone: 'indigo' };
    case 'AGENT_SESSION_STARTED':
      return { kindLabel: 'Agent · 会话开始', icon: 'circle-dot', tone: 'indigo' };
    case 'AGENT_SESSION_COMPLETED':
      return { kindLabel: 'Agent · 会话完成', icon: 'check-circle', tone: 'sage' };
    case 'AGENT_SESSION_FAILED':
      return { kindLabel: 'Agent · 会话失败', icon: 'circle-x', tone: 'neutral' };
    case 'AGENT_SESSION_INTERRUPTED':
      return { kindLabel: 'Agent · 会话中断（状态未知）', icon: 'circle-help', tone: 'neutral' };
    case 'GITHUB_PR_OPENED':
    case 'GITHUB_PR_UPDATED':
      return { kindLabel: 'GitHub · Pull Request', icon: 'git-pull-request', tone: 'neutral' };
    case 'GITHUB_PR_MERGED':
      return { kindLabel: 'GitHub · Pull Request', icon: 'git-merge', tone: 'sage' };
    case 'GITHUB_ISSUE_UPDATED':
      return {
        kindLabel: 'GitHub · Issue',
        icon: event.description?.includes('OPEN → CLOSED') ? 'circle-check' : 'circle-dot',
        tone: 'neutral',
      };
    default:
      break;
  }
  if (event.sourceType === 'GIT') {
    return { kindLabel: 'Git', icon: 'circle-help', tone: 'neutral' };
  }
  if (event.sourceType === 'TASK') {
    return { kindLabel: 'Task', icon: 'circle-help', tone: 'neutral' };
  }
  if (event.sourceType === 'GITHUB') {
    return { kindLabel: 'GitHub', icon: 'circle-help', tone: 'neutral' };
  }
  if (event.sourceType === 'AGENT') {
    return { kindLabel: 'Agent', icon: 'bot', tone: 'neutral' };
  }
  if (event.sourceType === 'SYSTEM') {
    return { kindLabel: 'System', icon: 'activity', tone: 'neutral' };
  }
  if (event.sourceType.startsWith('PROJECT')) {
    return { kindLabel: '项目', icon: 'folder', tone: 'neutral' };
  }
  return { kindLabel: activitySourceLabel(event.sourceType), icon: 'circle-help', tone: 'neutral' };
}

export interface ActivityDisplayFilters {
  query: string;
  sourceType: string;
  projectKey: string;
}

export function hasActiveActivityFilters(filters: ActivityDisplayFilters): boolean {
  return (
    filters.query.trim() !== '' ||
    filters.sourceType !== 'all' ||
    filters.projectKey !== 'all'
  );
}

export function matchesActivityFilters(
  event: ActivityEvent,
  projects: readonly Project[],
  filters: ActivityDisplayFilters,
): boolean {
  if (filters.sourceType !== 'all' && event.sourceType !== filters.sourceType) return false;
  const project = activityProjectInfo(event.projectId, projects);
  if (filters.projectKey !== 'all' && project.key !== filters.projectKey) return false;
  const query = filters.query.trim().toLocaleLowerCase();
  if (query === '') return true;
  const description = describeActivityEvent(event);
  const change = describeActivityChange(event, description);
  const hash = activityCommitHash(event, description);
  const haystack = [
    event.title,
    event.description ?? '',
    description.headline,
    description.detail ?? '',
    change ?? '',
    project.label,
    event.eventType,
    event.sourceType,
    hash ?? '',
  ]
    .join(' ')
    .toLocaleLowerCase();
  return haystack.includes(query);
}

/**
 * Filters the already-built ActivityView without touching its date buckets/order or the
 * special unknown list. Returns fresh arrays only; input view is never mutated.
 */
export function filterActivityView(
  view: ActivityView,
  projects: readonly Project[],
  filters: ActivityDisplayFilters,
): ActivityView {
  if (!hasActiveActivityFilters(filters)) return view;
  const buckets = view.buckets
    .map((bucket) => ({
      dateKey: bucket.dateKey,
      events: bucket.events.filter((event) => matchesActivityFilters(event, projects, filters)),
    }))
    .filter((bucket) => bucket.events.length > 0);
  const unknown = view.unknown.filter((event) =>
    matchesActivityFilters(event, projects, filters),
  );
  return {
    buckets,
    unknown,
    knownCount: buckets.reduce((total, bucket) => total + bucket.events.length, 0),
  };
}

export interface ActivityRangeLabels {
  name: string;
  dates: string;
}

function shortLocalDate(dateKey: string): string {
  const parsed = parseLocalDate(dateKey);
  return parsed === null ? dateKey : `${parsed.getMonth() + 1}月${parsed.getDate()}日`;
}

/** Compact local-calendar summary used beside the filters (display only). */
export function activityRangeSummary(range: {
  kind: 'today' | 'yesterday' | 'thisWeek' | 'custom';
  fromKey: string;
  toKey: string;
}): ActivityRangeLabels {
  const from = shortLocalDate(range.fromKey);
  const to = shortLocalDate(range.toKey);
  switch (range.kind) {
    case 'today':
      return { name: '今天', dates: from };
    case 'yesterday':
      return { name: '昨天', dates: from };
    case 'thisWeek':
      return { name: '本周', dates: `${from} – ${to}` };
    case 'custom':
      return { name: '自定义范围', dates: `${from} 至 ${to}` };
  }
}

const TIME_SOURCE_SUFFIXES: Record<string, string> = {
  user_operation: '用户操作',
  git_committer: 'Git 提交时间',
  github_pr_created_at: 'PR 创建时间',
  github_pr_merged_at: 'PR 合并时间',
  github_pr_closed_at: 'PR 关闭时间',
  github_issue_closed_at: 'Issue 关闭时间',
  codex_turn_started_at: 'Codex 回合开始时间',
  codex_turn_completed_at: 'Codex 回合结束时间',
  opencode_time_busy: 'OpenCode 忙碌开始时间',
  opencode_time_idle: 'OpenCode 空闲时间',
};

export function activityTimeSourceLabel(timeSource: string): string | null {
  return TIME_SOURCE_SUFFIXES[timeSource] ?? null;
}

/** Pretty-print valid controlled JSON for the read-only drawer; never hides invalid raw text. */
export function formatActivityPayload(payloadJson: string | null): string | null {
  if (payloadJson === null || payloadJson.trim() === '') return null;
  try {
    return JSON.stringify(JSON.parse(payloadJson), null, 2);
  } catch {
    return payloadJson;
  }
}
