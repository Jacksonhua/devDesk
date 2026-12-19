import { useEffect, useRef, useState } from 'react';

import {
  errorMessage,
  tauriApi,
  type ActivityEvent,
  type DesktopApi,
  type Project,
} from '../api';
import { Button, PageHeader, StatePanel, StatusBadge, TextField } from '../ui';
import { describeActivityEvent } from './activityFormat';
import {
  buildActivityView,
  describeActivityRange,
  formatActivityDateHeading,
  isKnownOccurrenceTime,
  localDateKey,
  resolveActivityRange,
  type ActivityRangeKey,
  type ActivityRangeSelection,
  type ActivityRangeWindow,
  type ActivityView,
} from './activityModel';
import { isoDateTime, localTimestamp } from './projectFormat';

const RANGE_OPTIONS: { key: ActivityRangeKey; label: string }[] = [
  { key: 'today', label: '今天' },
  { key: 'yesterday', label: '昨天' },
  { key: 'thisWeek', label: '本周' },
  { key: 'custom', label: '自定义范围' },
];

/** Display labels for the source types known today; unknown/future raw values stay visible. */
const SOURCE_LABELS: Record<string, string> = {
  TASK: 'Task',
  GIT: 'Git',
  GITHUB: 'GitHub',
  AGENT: 'Agent',
  SYSTEM: 'System',
};

function sourceDisplayLabel(sourceType: string): string {
  return SOURCE_LABELS[sourceType] ?? sourceType;
}

/** Resolves the stored `projectId` against the real Project list without hiding the event. */
function projectContext(projectId: string | null, projects: Project[]): string {
  if (projectId === null) return '未关联 Project';
  const project = projects.find((candidate) => candidate.id === projectId);
  if (!project) return '未知 Project（未在 Project 列表中找到）';
  return project.status === 'archived' ? `${project.name}（已归档）` : project.name;
}

function localTimeZoneLabel(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || '本机时区';
  } catch {
    return '本机时区';
  }
}

/** Chinese suffixes for known time sources; raw values stay displayed and unknown values get none. */
const TIME_SOURCE_SUFFIXES: Record<string, string> = {
  user_operation: '（用户操作）',
  github_pr_created_at: '（PR 创建时间）',
  github_pr_merged_at: '（PR 合并时间）',
  github_pr_closed_at: '（PR 关闭时间）',
  github_issue_closed_at: '（Issue 关闭时间）',
};

function timeSourceSuffix(timeSource: string): string {
  return Object.prototype.hasOwnProperty.call(TIME_SOURCE_SUFFIXES, timeSource)
    ? TIME_SOURCE_SUFFIXES[timeSource]
    : '';
}

function ActivityCard({ event, projects }: { event: ActivityEvent; projects: Project[] }) {
  const description = describeActivityEvent(event);
  const knownOccurredAt = isKnownOccurrenceTime(event.occurredAt) ? event.occurredAt : null;
  const source = sourceDisplayLabel(event.sourceType);
  const occurredText =
    knownOccurredAt !== null ? localTimestamp(knownOccurredAt) : '发生时间未知';
  const accessibleName = `${description.headline}；来源 ${source}；${
    knownOccurredAt !== null ? `发生时间 ${occurredText}` : '发生时间未知，仅检测到'
  }`;

  return (
    <article
      className={`activity-card${knownOccurredAt === null ? ' is-unknown-time' : ''}`}
      data-event-id={event.id}
      data-event-type={event.eventType}
      aria-label={accessibleName}
    >
      <div className="activity-card-head">
        <h3>{description.headline}</h3>
        <div className="activity-card-badges">
          {event.isBackfilled && <StatusBadge tone="attention">历史回填</StatusBadge>}
          {knownOccurredAt === null && (
            <StatusBadge tone="attention">发生时间未知 · 仅检测到</StatusBadge>
          )}
        </div>
      </div>
      {description.detail !== null && (
        <p className="activity-card-detail">{description.detail}</p>
      )}
      {event.description !== null && event.description !== '' && (
        <p className="activity-card-description">{event.description}</p>
      )}
      {event.isBackfilled && (
        <p className="activity-card-backfill-note">
          历史回填：发生时间来自来源提供的历史记录，不代表 DevDesk 刚刚观察到它；DevDesk
          确认时间见下方。
        </p>
      )}
      <dl className="activity-card-meta">
        <div>
          <dt>来源</dt>
          <dd>
            {source} <code>{event.sourceType}</code>
          </dd>
        </div>
        <div>
          <dt>Project</dt>
          <dd>{projectContext(event.projectId, projects)}</dd>
        </div>
        <div>
          <dt>事件类型</dt>
          <dd>
            <code>{event.eventType}</code>
          </dd>
        </div>
      </dl>
      <dl className="activity-card-times">
        <div data-time-field="occurred">
          <dt>发生时间</dt>
          <dd>
            {knownOccurredAt !== null ? (
              <time dateTime={isoDateTime(knownOccurredAt)}>{occurredText}</time>
            ) : (
              '发生时间未知'
            )}
          </dd>
        </div>
        <div data-time-field="collected">
          <dt>{knownOccurredAt !== null ? 'DevDesk 确认时间' : '检测到（DevDesk 确认时间）'}</dt>
          <dd>
            <time dateTime={isoDateTime(event.collectedAt)}>{localTimestamp(event.collectedAt)}</time>
          </dd>
        </div>
        {event.timeSource !== null && event.timeSource !== '' && (
          <div>
            <dt>时间来源</dt>
            <dd>
              <code>{event.timeSource}</code>
              {timeSourceSuffix(event.timeSource)}
            </dd>
          </div>
        )}
      </dl>
      <p className="activity-card-foot">
        <span>
          来源对象 <code>{event.sourceId}</code>
        </span>
      </p>
    </article>
  );
}

function ActivityDaySection({
  dateKey,
  events,
  nowMs,
  projects,
}: {
  dateKey: string;
  events: ActivityEvent[];
  nowMs: number;
  projects: Project[];
}) {
  const headingId = `activity-day-${dateKey}`;
  return (
    <section className="activity-day" data-date={dateKey} aria-labelledby={headingId}>
      <header className="activity-day-head">
        <h2 id={headingId}>{formatActivityDateHeading(dateKey, nowMs)}</h2>
        <p className="activity-day-count">已确认发生 {events.length} 条</p>
      </header>
      <ol className="activity-list">
        {events.map((event) => (
          <li key={event.id}>
            <ActivityCard event={event} projects={projects} />
          </li>
        ))}
      </ol>
    </section>
  );
}

function UnknownTimeSection({
  events,
  projects,
}: {
  events: ActivityEvent[];
  projects: Project[];
}) {
  return (
    <section className="activity-day activity-unknown" aria-labelledby="activity-unknown-heading">
      <header className="activity-day-head">
        <h2 id="activity-unknown-heading">发生时间未知 · 仅检测到</h2>
        <p className="activity-day-count">{events.length} 条观察，不计入所选日期范围</p>
      </header>
      <p className="activity-unknown-note">
        这些记录没有可确认的发生时间，不能归入任何“已确认发生”的日期。这里只显示 DevDesk
        检测到／确认的时间（collectedAt），并按它排序；它们不属于所选范围，也不代表发生在今天。
      </p>
      <ol className="activity-list">
        {events.map((event) => (
          <li key={event.id}>
            <ActivityCard event={event} projects={projects} />
          </li>
        ))}
      </ol>
    </section>
  );
}

function emptyDescription(range: ActivityRangeWindow, unknownCount: number): string {
  const rangeText = describeActivityRange(range);
  if (unknownCount > 0) {
    return `在「${rangeText}」内没有符合的证据记录。这不代表没有发生；下方另有 ${unknownCount} 条发生时间未知、仅检测到的观察，它们不计入本范围。`;
  }
  return `在「${rangeText}」内没有符合的证据记录。这不代表没有发生；也可能尚未采集或发生时间未知。`;
}

export default function ActivityPage({ api = tauriApi }: { api?: DesktopApi }) {
  const [events, setEvents] = useState<ActivityEvent[] | null>(null);
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [rangeKey, setRangeKey] = useState<ActivityRangeKey>('today');
  const [customFrom, setCustomFrom] = useState(() => localDateKey(Date.now()));
  const [customTo, setCustomTo] = useState(() => localDateKey(Date.now()));
  const requestRef = useRef(0);

  async function loadActivity() {
    const requestId = ++requestRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      // Events and the Projects used for attribution are read together. If either read fails
      // the page shows an honest error instead of events with silently missing context.
      const [nextEvents, nextProjects] = await Promise.all([
        api.listActivityEvents(),
        api.listProjects(),
      ]);
      if (requestId !== requestRef.current) return;
      setEvents(nextEvents);
      setProjects(nextProjects);
    } catch (error) {
      if (requestId !== requestRef.current) return;
      setEvents(null);
      setProjects(null);
      setLoadError(errorMessage(error));
    } finally {
      if (requestId === requestRef.current) setLoading(false);
    }
  }

  useEffect(() => {
    void loadActivity();
    // The API object is the IPC boundary for this mount; refresh/retry are explicit actions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    return () => {
      // Ignore a late response after unmount or after the api prop changes.
      requestRef.current += 1;
    };
  }, [api]);

  const ready = !loading && loadError === null && events !== null && projects !== null;
  const nowMs = Date.now();
  const selection: ActivityRangeSelection =
    rangeKey === 'custom' ? { kind: 'custom', from: customFrom, to: customTo } : { kind: rangeKey };
  const rangeResult = ready ? resolveActivityRange(selection, nowMs) : null;
  const view: ActivityView | null =
    rangeResult !== null && rangeResult.ok ? buildActivityView(events ?? [], rangeResult.range) : null;

  return (
    <div className="page-frame activity-page">
      <PageHeader
        eyebrow="WORKSPACE / ACTIVITY"
        title="Activity"
        description="由证据支撑的只读时间线。按本机日历日期浏览记录，分别查看事项发生时间与 DevDesk 采集／确认时间。"
        actions={
          <Button variant="ghost" onClick={() => void loadActivity()} disabled={loading}>
            刷新 Activity
          </Button>
        }
      />

      {loading && (
        <StatePanel
          kind="loading"
          title="正在读取 Activity…"
          description="正在从本地数据库读取可见的活动事件与 Project 上下文。"
        />
      )}

      {!loading && loadError !== null && (
        <StatePanel
          kind="error"
          title="无法读取 Activity"
          description={loadError}
          action={<Button onClick={() => void loadActivity()}>重试</Button>}
        />
      )}

      {ready && rangeResult !== null && (
        <>
          <section className="panel activity-range-panel" aria-labelledby="activity-range-heading">
            <div className="activity-range-head">
              <div>
                <p className="eyebrow">LOCAL CALENDAR</p>
                <h2 id="activity-range-heading">时间范围</h2>
              </div>
              <div className="activity-range-buttons" role="group" aria-label="选择时间范围">
                {RANGE_OPTIONS.map((option) => (
                  <Button
                    key={option.key}
                    variant={rangeKey === option.key ? 'primary' : 'ghost'}
                    aria-pressed={rangeKey === option.key}
                    onClick={() => setRangeKey(option.key)}
                  >
                    {option.label}
                  </Button>
                ))}
              </div>
            </div>

            {rangeKey === 'custom' && (
              <div className="activity-custom-range">
                <TextField
                  label="开始日期"
                  type="date"
                  value={customFrom}
                  hint="本地日历日期，包含当天。"
                  onChange={(event) => setCustomFrom(event.target.value)}
                />
                <TextField
                  label="结束日期"
                  type="date"
                  value={customTo}
                  hint="本地日历日期，包含当天。"
                  onChange={(event) => setCustomTo(event.target.value)}
                />
              </div>
            )}

            {rangeResult.ok ? (
              <div className="activity-range-summary">
                <p aria-live="polite">
                  <span className="activity-range-current">
                    当前范围：{describeActivityRange(rangeResult.range)}
                  </span>
                </p>
                <p className="activity-range-zone">
                  本地时区：{localTimeZoneLabel()}；已确认发生的记录按 occurredAt
                  的本地日历日期分桶。
                </p>
              </div>
            ) : (
              <p className="form-message is-error" role="alert">
                {rangeResult.error}
              </p>
            )}
          </section>

          {rangeResult.ok && view !== null && (
            <>
              <p className="activity-counts" role="status">
                所选范围已确认发生 {view.knownCount} 条
                {view.unknown.length > 0
                  ? ` · 另有 ${view.unknown.length} 条发生时间未知，仅检测到，不计入范围`
                  : ''}
              </p>
              <div className="activity-timeline" role="region" aria-label="Activity 时间线">
                {view.buckets.map((bucket) => (
                  <ActivityDaySection
                    key={bucket.dateKey}
                    dateKey={bucket.dateKey}
                    events={bucket.events}
                    nowMs={nowMs}
                    projects={projects ?? []}
                  />
                ))}
                {view.buckets.length === 0 && (
                  <StatePanel
                    kind="empty"
                    title="所选范围内没有已确认发生时间的记录"
                    description={emptyDescription(rangeResult.range, view.unknown.length)}
                  />
                )}
                {view.unknown.length > 0 && (
                  <UnknownTimeSection events={view.unknown} projects={projects ?? []} />
                )}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
