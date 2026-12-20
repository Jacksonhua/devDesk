import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, GitBranch } from 'lucide-react';

import type { ActivityEvent, Project, Task } from '../api';
import { TASK_STATUS_LABELS, describeActivityEvent } from '../pages/activityFormat';
import { isKnownOccurrenceTime } from '../pages/activityModel';
import {
  resolveActivityProjectLabel,
  type RecentProjectItem,
} from '../pages/overviewModel';
import { isoDateTime, localTimestamp, shortHash } from '../pages/projectFormat';
import { clockTime, compactTimestamp, dueDateSummary } from './overviewFormat';

export type StatusTone = 'neutral' | 'success' | 'attention' | 'danger' | 'accent';

export interface SectionLink {
  to: string;
  label: string;
}

export function SectionHeader({
  id,
  title,
  note,
  link,
}: {
  id: string;
  title: string;
  note?: ReactNode;
  link?: SectionLink;
}) {
  return (
    <header className="ov-section-header">
      <div className="ov-section-title">
        <h2 id={id}>{title}</h2>
        {note !== undefined && note !== null && (
          <span className="ov-section-note">{note}</span>
        )}
      </div>
      {link !== undefined && (
        <Link className="ov-text-link" to={link.to}>
          {link.label}
          <ArrowRight size={13} strokeWidth={1.8} aria-hidden="true" />
        </Link>
      )}
    </header>
  );
}

export function StatusIndicator({
  tone = 'neutral',
  children,
  className = '',
  title,
}: {
  tone?: StatusTone;
  children: ReactNode;
  className?: string;
  title?: string;
}) {
  return (
    <span className={`ov-status-indicator is-${tone} ${className}`.trim()} title={title}>
      <i aria-hidden="true" />
      {children}
    </span>
  );
}

export function EmptyState({
  title,
  description,
  action,
  className = '',
}: {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={`ov-empty ${className}`.trim()} role="status">
      <div className="ov-empty-copy">
        <strong>{title}</strong>
        {description !== undefined && <p>{description}</p>}
      </div>
      {action !== undefined && <div className="ov-empty-action">{action}</div>}
    </div>
  );
}

function workspaceDisplay(item: RecentProjectItem): { label: string; tone: StatusTone } {
  if (item.workspace.pathKind === 'nonGit') {
    return { label: '非 Git 项目', tone: 'neutral' };
  }
  if (item.workspace.branchLabel === null) {
    return { label: 'Git 状态未读取', tone: 'neutral' };
  }
  switch (item.workspace.workingTreeState) {
    case 'clean':
      return { label: item.workspace.workingTreeLabel ?? '干净', tone: 'success' };
    case 'changes':
      return { label: item.workspace.workingTreeLabel ?? '有未提交变更', tone: 'attention' };
    case 'conflicted':
      return { label: item.workspace.workingTreeLabel ?? '有冲突', tone: 'danger' };
    default:
      return { label: item.workspace.workingTreeLabel ?? '工作区状态待确认', tone: 'neutral' };
  }
}

export function ProjectItem({ item, nowMs }: { item: RecentProjectItem; nowMs: number }) {
  const { project, commit, workspace } = item;
  const nameId = `overview-project-${project.id}`;
  const state = workspaceDisplay(item);
  return (
    <li className="ov-project-item">
      <article className="ov-project" aria-labelledby={nameId}>
        <div className="ov-project-top">
          <div className="ov-project-title-line">
            <h3 id={nameId}>
              <Link to={`/projects/${project.id}`}>{project.name}</Link>
            </h3>
            {workspace.branchLabel !== null && (
              <span className="ov-branch">
                <GitBranch size={14} strokeWidth={1.7} aria-hidden="true" />
                <code>{workspace.branchLabel}</code>
              </span>
            )}
            <StatusIndicator
              tone={state.tone}
              className="ov-workspace-status"
              title={workspace.workingTreeDetail ?? undefined}
            >
              {state.label}
            </StatusIndicator>
          </div>
          <Link
            className="ov-project-arrow"
            to={`/projects/${project.id}`}
            aria-label={`查看项目 ${project.name}`}
          >
            <ArrowRight size={16} strokeWidth={1.7} aria-hidden="true" />
          </Link>
        </div>

        <div className="ov-project-commit">
          {commit !== null ? (
            <>
              <span
                className="ov-commit-subject"
                title={`${shortHash(commit.hash)} · ${commit.subject || '（无提交说明）'}`}
              >
                {commit.subject || '（无提交说明）'}
              </span>
              <time
                dateTime={isoDateTime(commit.committedAt)}
                title={localTimestamp(commit.committedAt)}
              >
                {compactTimestamp(commit.committedAt, nowMs)}
              </time>
            </>
          ) : (
            <span className="ov-commit-subject is-empty">最近提交：暂无记录</span>
          )}
        </div>
      </article>
    </li>
  );
}

export function TaskItem({ task, todayKey }: { task: Task; todayKey: string }) {
  const due = dueDateSummary(task.dueDate, todayKey);
  const statusLabel = TASK_STATUS_LABELS[task.status];
  const ringClass =
    task.status === 'IN_PROGRESS'
      ? 'is-progress'
      : task.status === 'REVIEW'
        ? 'is-review'
        : 'is-open';
  return (
    <li className="ov-task-item" data-task-id={task.id} data-status={task.status}>
      <span className={`ov-task-ring ${ringClass}`} aria-hidden="true">
        <i />
      </span>
      <div className="ov-task-copy">
        <div className="ov-task-title">
          {task.title.trim() === '' ? '（无标题）' : task.title}
        </div>
        <div className="ov-task-meta">
          <span title={`${task.status} · ${statusLabel}`}>{statusLabel}</span>
          <span className="ov-meta-sep" aria-hidden="true">·</span>
          <span className={due.overdue ? 'ov-due is-overdue' : 'ov-due'}>
            {due.hasDate ? (
              <time dateTime={task.dueDate as string}>{due.text}</time>
            ) : (
              due.text
            )}
          </span>
        </div>
      </div>
    </li>
  );
}

const ACTIVITY_SOURCE_LABELS: Record<string, string> = {
  TASK: 'Task',
  GIT: 'Git',
  GITHUB: 'GitHub',
  AGENT: 'Agent',
  SYSTEM: 'System',
  PROJECT_SCANNER: 'Project Scanner',
};

function activitySourceLabel(sourceType: string): string {
  return ACTIVITY_SOURCE_LABELS[sourceType] ?? sourceType;
}

export function ActivityItem({
  event,
  projects,
  unknown,
}: {
  event: ActivityEvent;
  projects: Project[];
  unknown: boolean;
}) {
  const description = describeActivityEvent(event);
  const known = isKnownOccurrenceTime(event.occurredAt);
  const occurredAt = known ? event.occurredAt : null;
  const projectLabel = resolveActivityProjectLabel(event.projectId, projects);
  const source = activitySourceLabel(event.sourceType);
  const occurredTitle =
    occurredAt !== null ? `发生时间 ${localTimestamp(occurredAt)}` : undefined;
  return (
    <li
      className={`ov-activity-item${unknown ? ' is-unknown' : ''}`}
      data-event-id={event.id}
      data-event-type={event.eventType}
    >
      {occurredAt !== null ? (
        <time
          className="ov-activity-time"
          dateTime={isoDateTime(occurredAt)}
          title={occurredTitle}
          aria-label={occurredTitle}
        >
          {clockTime(occurredAt)}
        </time>
      ) : (
        <span className="ov-activity-time" aria-label="发生时间未知">—</span>
      )}
      <span className="ov-activity-rail" aria-hidden="true"><i /></span>
      <span className="ov-activity-source">{source}</span>
      <div className="ov-activity-title" title={description.detail ?? undefined}>
        {description.headline}
        {description.detail !== null && (
          <span className="ov-sr-only">；{description.detail}</span>
        )}
      </div>
      <span className="ov-activity-project" title={projectLabel}>
        <span className="ov-activity-project-label">{projectLabel}</span>
        {event.isBackfilled && (
          <span
            className="ov-activity-backfill"
            title="历史回填：发生时间来自来源历史记录"
          >
            回填
          </span>
        )}
      </span>
      <span
        className="ov-activity-detected"
        title={`检测时间 ${localTimestamp(event.collectedAt)}`}
      >
        检测 <time dateTime={isoDateTime(event.collectedAt)}>{clockTime(event.collectedAt)}</time>
      </span>
    </li>
  );
}

export function SourceStatus({
  label,
  state,
  tone = 'neutral',
  href,
  title,
  className = '',
}: {
  label: string;
  state: string;
  tone?: StatusTone;
  href?: string;
  title?: string;
  className?: string;
}) {
  const indicator = (
    <StatusIndicator
      tone={tone}
      className={`ov-source-status ${className}`.trim()}
      title={title}
    >
      <span className="ov-source-name">{label}</span>{' '}
      <span className="ov-source-state">{state}</span>
    </StatusIndicator>
  );
  if (href !== undefined) {
    return (
      <Link className="ov-source-link" to={href} title={title}>
        {indicator}
      </Link>
    );
  }
  return indicator;
}
