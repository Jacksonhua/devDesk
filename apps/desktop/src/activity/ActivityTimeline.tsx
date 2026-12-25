import { CircleHelp } from 'lucide-react';

import type { ActivityEvent, Project } from '../api';
import { describeActivityEvent } from '../pages/activityFormat';
import {
  formatActivityDateHeading,
  isKnownOccurrenceTime,
  type ActivityView,
} from '../pages/activityModel';
import { isoDateTime, localTimestamp } from '../pages/projectFormat';
import { activityDateLabel, clockTime } from '../overview/overviewFormat';
import { ActivityEventIcon } from './ActivityEventIcon';
import {
  activityCommitHash,
  activityProjectInfo,
  describeActivityChange,
  getActivityVisual,
} from './activityPresentation';

function ChangeText({ value, mono }: { value: string; mono: boolean }) {
  const parts = value.split(' → ');
  if (parts.length === 2) {
    return (
      <>
        <span className={mono ? 'activity-change-from is-mono' : 'activity-change-from'}>
          {parts[0]}
        </span>
        {' '}
        <span className="activity-change-arrow" aria-hidden="true">→</span>
        {' '}
        <span className={mono ? 'activity-change-to is-mono' : 'activity-change-to'}>
          {parts[1]}
        </span>
      </>
    );
  }
  return <span className="activity-change-literal">{value}</span>;
}

function ActivityEventRow({
  event,
  projects,
  onOpen,
}: {
  event: ActivityEvent;
  projects: readonly Project[];
  onOpen: (event: ActivityEvent) => void;
}) {
  const description = describeActivityEvent(event);
  const visual = getActivityVisual(event);
  const project = activityProjectInfo(event.projectId, projects);
  const change = describeActivityChange(event, description);
  const hash = activityCommitHash(event, description);
  const known = isKnownOccurrenceTime(event.occurredAt);
  const occurredAt = known ? event.occurredAt : null;
  const ariaTime =
    occurredAt !== null
      ? `发生于 ${localTimestamp(occurredAt)}`
      : `发生时间未知，检测于 ${localTimestamp(event.collectedAt)}`;
  const ariaChange = change !== null ? `，${change}` : '';
  const ariaLabel = `${description.headline}${ariaChange}；项目 ${project.label}；${ariaTime}；打开详情`;

  return (
    <li>
      <button
        type="button"
        className={`activity-event-row${known ? '' : ' is-unknown-time'}`}
        data-event-id={event.id}
        data-event-type={event.eventType}
        aria-haspopup="dialog"
        aria-label={ariaLabel}
        onClick={() => onOpen(event)}
      >
        {occurredAt !== null ? (
          <time className="activity-event-time" dateTime={isoDateTime(occurredAt)}>
            {clockTime(occurredAt)}
          </time>
        ) : (
          <span className="activity-event-time is-unknown">
            <span className="activity-event-detected-label">检测</span>
            <time dateTime={isoDateTime(event.collectedAt)}>{clockTime(event.collectedAt)}</time>
          </span>
        )}
        <span className="activity-event-rail" aria-hidden="true">
          <ActivityEventIcon icon={visual.icon} tone={visual.tone} />
        </span>
        <span className="activity-event-content">
          <span className="activity-event-title">{description.headline}</span>
          {change !== null && (
            <span className="activity-event-change">
              <ChangeText
                value={change}
                mono={event.sourceType === 'GIT' && event.eventType === 'GIT_CHECKOUT_CHANGED'}
              />
            </span>
          )}
        </span>
        <span className="activity-event-project">
          <span className="activity-event-project-name" title={project.label}>
            {project.label}
          </span>
          {event.isBackfilled && (
            <span className="activity-event-backfill">历史回填</span>
          )}
          {hash !== null && <span className="activity-event-hash">{hash}</span>}
        </span>
      </button>
    </li>
  );
}

function ActivityEmpty({
  filtersActive,
  unknownCount,
  onClearFilters,
}: {
  filtersActive: boolean;
  unknownCount: number;
  onClearFilters: () => void;
}) {
  const onlyUnknownMatches = filtersActive && unknownCount > 0;
  const title = filtersActive
    ? onlyUnknownMatches
      ? '所选范围内没有符合筛选的已确认活动'
      : '当前筛选下没有符合条件的活动'
    : '所选范围内没有已确认发生时间的记录';
  const description = filtersActive
    ? onlyUnknownMatches
      ? `这不代表没有发生；下方另有 ${unknownCount} 条发生时间未知、仅检测到的匹配观察，它们不计入本范围。`
      : '调整搜索或筛选条件后再试。'
    : unknownCount > 0
      ? `这不代表没有发生；下方另有 ${unknownCount} 条发生时间未知、仅检测到的观察，它们不计入本范围。`
      : '这不代表没有发生；也可能尚未采集或发生时间未知。';

  return (
    <div className="activity-empty" role="status">
      <strong>{title}</strong>
      <p>{description}</p>
      {filtersActive && (
        <button type="button" className="activity-text-button" onClick={onClearFilters}>
          清除筛选
        </button>
      )}
    </div>
  );
}

function DayHeading({ dateKey, nowMs }: { dateKey: string; nowMs: number }) {
  const label = activityDateLabel(dateKey, nowMs);
  const dateText =
    label.lead !== null ? label.full.replace(`${label.lead} · `, '') : label.full;
  return (
    <>
      {label.lead !== null && <span className="activity-day-lead">{label.lead}</span>}
      {label.lead !== null && ' '}
      <span className="activity-day-date">{dateText}</span>
    </>
  );
}

export function ActivityTimeline({
  view,
  projects,
  nowMs,
  onOpenEvent,
  filtersActive,
  unknownCount,
  onClearFilters,
  singleDayRange,
}: {
  view: ActivityView;
  projects: readonly Project[];
  nowMs: number;
  onOpenEvent: (event: ActivityEvent) => void;
  filtersActive: boolean;
  unknownCount: number;
  onClearFilters: () => void;
  singleDayRange: boolean;
}) {
  const renderList = (events: ActivityEvent[]) => (
    <ol className="activity-event-list">
      {events.map((event) => (
        <ActivityEventRow key={event.id} event={event} projects={projects} onOpen={onOpenEvent} />
      ))}
    </ol>
  );

  return (
    <div className="activity-timeline" role="region" aria-label="Activity 时间线">
      {view.knownCount === 0 && (
        <ActivityEmpty
          filtersActive={filtersActive}
          unknownCount={unknownCount}
          onClearFilters={onClearFilters}
        />
      )}
      {view.buckets.map((bucket) => {
        const headingId = `activity-day-${bucket.dateKey}`;
        // Keep the same accessible heading wording as the established page formatter while the
        // visual layout separates the short lead ("今天") and localized date into columns.
        const fullHeading = formatActivityDateHeading(bucket.dateKey, nowMs);
        // A single-day range already states its date and total in the page summary; keep only the
        // accessible heading so the section stays labelled without repeating the visible title.
        const hideSoleDayHeader = singleDayRange && view.buckets.length === 1;
        return (
          <section
            key={bucket.dateKey}
            className="activity-day"
            data-date={bucket.dateKey}
            aria-labelledby={headingId}
          >
            {hideSoleDayHeader ? (
              <h2 id={headingId} className="activity-sr-only" aria-label={fullHeading}>
                <DayHeading dateKey={bucket.dateKey} nowMs={nowMs} />
              </h2>
            ) : (
              <header className="activity-day-head">
                <h2 id={headingId} aria-label={fullHeading}>
                  <DayHeading dateKey={bucket.dateKey} nowMs={nowMs} />
                </h2>
                <span className="activity-day-rule" aria-hidden="true" />
                <span className="activity-day-count">{bucket.events.length} 条</span>
              </header>
            )}
            {renderList(bucket.events)}
          </section>
        );
      })}
      {view.unknown.length > 0 && (
        <section
          className="activity-day activity-unknown"
          aria-labelledby="activity-unknown-heading"
        >
          <header className="activity-day-head activity-unknown-head">
            <div className="activity-unknown-title">
              <CircleHelp size={15} strokeWidth={1.8} aria-hidden="true" />
              <h2 id="activity-unknown-heading">发生时间未知</h2>
            </div>
            <span className="activity-unknown-meta">
              {view.unknown.length} 条 · 仅检测到，不计入上方日期范围
            </span>
            <span className="activity-day-rule" aria-hidden="true" />
          </header>
          <p className="activity-unknown-note">
            未确认发生时间的记录不会放入任何日期分组；这里只显示 DevDesk 检测时间。
          </p>
          {renderList(view.unknown)}
        </section>
      )}
    </div>
  );
}
