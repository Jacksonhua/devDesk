import { useEffect, useRef, useState } from 'react';
import { ChevronDown, CircleHelp } from 'lucide-react';

import {
  errorMessage,
  type ActivityEvent,
  type DesktopApi,
  type Project,
} from '../api';
import { Button, StatePanel, StatusBadge } from '../ui';
import { ActivityEventIcon } from '../activity/ActivityEventIcon';
import {
  activityCommitHash,
  activitySourceLabel,
  describeActivityChange,
  getActivityVisual,
} from '../activity/activityPresentation';
import { describeActivityEvent } from './activityFormat';
import {
  addLocalDays,
  isKnownOccurrenceTime,
  localDateKey,
  parseLocalDate,
} from './activityModel';
import type { ProjectActivityState } from './projectDetailModel';
import { projectAliasTreeIds, resolveProjectAlias } from './projectAlias';
import { isoDateTime, localTimestamp } from './projectFormat';

/** Default number of compact rows before the "show all" control. */
export const DEFAULT_ACTIVITY_PREVIEW = 6;

interface HistoryView {
  events: ActivityEvent[];
  projects: Project[];
}

function sourceLabel(sourceType: string): string {
  return activitySourceLabel(sourceType);
}

function clockLabel(milliseconds: number): string {
  return localTimestamp(milliseconds).slice(11, 16);
}

function dateHeading(dateKey: string, nowMs: number): { lead: string | null; date: string } {
  const parsed = parseLocalDate(dateKey);
  const date = parsed
    ? `${parsed.getMonth() + 1}月${parsed.getDate()}日`
    : dateKey;
  const today = parseLocalDate(localDateKey(nowMs));
  if (today === null) return { lead: null, date };
  const todayKey = localDateKey(today.getTime());
  if (dateKey === todayKey) return { lead: '今天', date };
  const yesterdayKey = localDateKey(addLocalDays(today, -1).getTime());
  if (dateKey === yesterdayKey) return { lead: '昨天', date };
  return { lead: null, date };
}

function groupKnownEvents(events: ActivityEvent[]): { dateKey: string; events: ActivityEvent[] }[] {
  const groups: { dateKey: string; events: ActivityEvent[] }[] = [];
  const byDate = new Map<string, ActivityEvent[]>();
  for (const event of events) {
    if (!isKnownOccurrenceTime(event.occurredAt)) continue;
    const key = localDateKey(event.occurredAt);
    let bucket = byDate.get(key);
    if (bucket === undefined) {
      bucket = [];
      byDate.set(key, bucket);
      groups.push({ dateKey: key, events: bucket });
    }
    bucket.push(event);
  }
  return groups;
}

function ChangeText({ value, mono }: { value: string; mono: boolean }) {
  const parts = value.split(' → ');
  if (parts.length === 2) {
    return (
      <>
        <span className={mono ? 'pd-change-from is-mono' : 'pd-change-from'}>{parts[0]}</span>
        {' '}
        <span className="pd-change-arrow" aria-hidden="true">→</span>
        {' '}
        <span className={mono ? 'pd-change-to is-mono' : 'pd-change-to'}>{parts[1]}</span>
      </>
    );
  }
  return <span className="pd-change-literal">{value}</span>;
}

function ActivityRow({
  event,
  rootId,
  projectNames,
}: {
  event: ActivityEvent;
  rootId: string;
  projectNames: Map<string, string>;
}) {
  const description = describeActivityEvent(event);
  const visual = getActivityVisual(event);
  const change = describeActivityChange(event, description);
  const hash = activityCommitHash(event, description);
  const knownOccurredAt = isKnownOccurrenceTime(event.occurredAt) ? event.occurredAt : null;
  const sourceName = sourceLabel(event.sourceType);
  const attributedProjectId = event.projectId as string;
  const attribution = projectNames.get(attributedProjectId) ?? attributedProjectId;
  const isAliasAttribution = attributedProjectId !== rootId;
  const monoChange = event.sourceType === 'GIT' && event.eventType === 'GIT_CHECKOUT_CHANGED';
  const showExpandedDetail = description.detail !== null && description.detail !== change;
  const resolvedAt = knownOccurredAt !== null ? localTimestamp(knownOccurredAt) : null;

  return (
    <li
      className={`project-activity-history-item pd-activity-item${knownOccurredAt === null ? ' is-unknown-time' : ''}`}
      data-event-id={event.id}
      data-event-type={event.eventType}
    >
      <article>
        <details className="pd-activity-details">
          <summary className="pd-activity-row">
            <span className="pd-activity-axis" aria-hidden="true">
              <ActivityEventIcon icon={visual.icon} tone={visual.tone} size={14} />
            </span>
            <span className="pd-activity-main">
              <span className="pd-activity-title">{description.headline}</span>
              {(hash !== null || change !== null || event.isBackfilled) && (
                <span className="pd-activity-change">
                  {hash !== null && <code className="pd-activity-hash">{hash}</code>}
                  {change !== null && <ChangeText value={change} mono={monoChange} />}
                  {event.isBackfilled && <span className="pd-activity-backfill">历史回填</span>}
                </span>
              )}
            </span>
            <span className="pd-activity-summary-meta">
              <span className={`pd-activity-clock${knownOccurredAt === null ? ' is-unknown' : ''}`}>
                {knownOccurredAt !== null ? clockLabel(knownOccurredAt) : '时间未知'}
              </span>
              <span className={`pd-activity-source is-${visual.tone}`}>{sourceName}</span>
              <ChevronDown
                className="pd-details-chevron"
                size={14}
                strokeWidth={1.75}
                aria-hidden="true"
              />
            </span>
          </summary>
          <div className="pd-activity-expanded">
            <p className="project-activity-history-attribution">
              原归因：{attribution}
              {isAliasAttribution && '（已合并别名）'}
            </p>
            <div className="project-activity-history-meta">
              <span>
                来源 {sourceName} <code>{event.sourceType}</code>
              </span>
              <span>
                事件类型 <code>{event.eventType}</code>
              </span>
            </div>
            {showExpandedDetail && description.detail !== null && (
              <p className="project-activity-history-detail">{description.detail}</p>
            )}
            {event.description !== null && event.description !== '' && (
              <p className="project-activity-history-detail">{event.description}</p>
            )}
            <div className="project-activity-history-times">
              {knownOccurredAt === null ? (
                <StatusBadge tone="attention">发生时间未知 · 仅检测到</StatusBadge>
              ) : (
                <span>
                  发生时间{' '}
                  <time dateTime={isoDateTime(knownOccurredAt)}>
                    {localTimestamp(knownOccurredAt)}
                  </time>
                </span>
              )}
              <span>
                确认时间{' '}
                <time dateTime={isoDateTime(event.collectedAt)}>
                  {localTimestamp(event.collectedAt)}
                </time>
              </span>
            </div>
            {event.payloadJson !== null && (
              <div className="pd-activity-payload">
                <span className="pd-activity-payload-label">payload_json</span>
                <code>{event.payloadJson}</code>
              </div>
            )}
            {resolvedAt === null && (
              <span className="pd-activity-unknown-detected">
                仅检测于 {localTimestamp(event.collectedAt)}
              </span>
            )}
          </div>
        </details>
      </article>
    </li>
  );
}

/**
 * Read-only history for the whole current alias tree. Event attribution is shown from the
 * stored projectId; aliases are resolved only for visibility, never used to rename origins.
 *
 * `listProjects()` is requested only when there are events to attribute. This keeps an empty
 * Project history a single IPC read and lets a failed Project list stay a local error.
 */
export function ProjectActivityHistory({
  project,
  api,
  refreshKey = 0,
  onStateChange,
}: {
  project: Project;
  api: DesktopApi;
  refreshKey?: number;
  onStateChange?: (state: ProjectActivityState) => void;
}) {
  const [view, setView] = useState<HistoryView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const requestRef = useRef(0);

  async function load() {
    const request = ++requestRef.current;
    setLoading(true);
    setError(null);
    onStateChange?.({ kind: 'loading' });
    try {
      const events = await api.listActivityEvents();
      if (request !== requestRef.current) return;
      if (events.length === 0) {
        setView({ events: [], projects: [] });
        onStateChange?.({ kind: 'ready', events: [] });
        return;
      }
      const [eventsResult, projectsResult] = await Promise.allSettled([
        Promise.resolve(events),
        api.listProjects(),
      ]);
      if (request !== requestRef.current) return;
      if (eventsResult.status === 'rejected') throw eventsResult.reason;
      if (projectsResult.status === 'rejected') throw projectsResult.reason;
      setView({ events: eventsResult.value, projects: projectsResult.value });
      const treeIds = projectAliasTreeIds(projectsResult.value, project.id);
      onStateChange?.({
        kind: 'ready',
        events: eventsResult.value.filter(
          (event) => event.projectId !== null && treeIds.has(event.projectId),
        ),
      });
    } catch (loadError) {
      if (request === requestRef.current) {
        const message = errorMessage(loadError);
        setError(message);
        onStateChange?.({ kind: 'error', message });
      }
    } finally {
      if (request === requestRef.current) setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    return () => {
      requestRef.current += 1;
    };
    // Explicit reloads happen through refreshKey/route id changes; `api` is the fixed boundary.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id, refreshKey]);

  useEffect(() => {
    setShowAll(false);
  }, [project.id, refreshKey]);

  const events = view?.events ?? [];
  const projects = view?.projects ?? [];
  const resolution = resolveProjectAlias(projects, project.id);
  const rootId = resolution.state === 'resolved' ? resolution.rootId : project.id;
  const treeIds = projectAliasTreeIds(projects, project.id);
  const projectNames = new Map(projects.map((item) => [item.id, item.name]));
  const visibleEvents = events.filter(
    (event) => event.projectId !== null && treeIds.has(event.projectId),
  );
  const previewEvents = showAll
    ? visibleEvents
    : visibleEvents.slice(0, DEFAULT_ACTIVITY_PREVIEW);
  const grouped = groupKnownEvents(previewEvents);
  const unknownEvents = previewEvents.filter(
    (event) => !isKnownOccurrenceTime(event.occurredAt),
  );
  const nowMs = Date.now();

  return (
    <section
      className="panel project-activity-history pd-section pd-activity-section"
      aria-labelledby="project-activity-title"
    >
      <div className="pd-section-head">
        <div className="pd-section-title">
          <h2 id="project-activity-title">活动动态</h2>
          {visibleEvents.length > 0 && (
            <span className="pd-count">{visibleEvents.length}</span>
          )}
        </div>
      </div>

      {loading && view === null && (
        <StatePanel
          kind="loading"
          title="正在读取活动历史…"
          description="从本地数据库读取可见的 ActivityEvent。"
        />
      )}
      {error !== null && (
        <div className="project-activity-history-error">
          <p className="form-message is-error" role="alert">
            {error}
          </p>
          <Button variant="quiet" onClick={() => { void load(); }}>
            重试
          </Button>
        </div>
      )}
      {view !== null && !error && visibleEvents.length === 0 && !loading && (
        <StatePanel
          kind="empty"
          title="尚无活动历史"
          description="当前 Project 及其归档别名还没有可显示的 ActivityEvent。"
        />
      )}
      {view !== null && visibleEvents.length > 0 && (
        <>
          {grouped.map((group) => {
            const heading = dateHeading(group.dateKey, nowMs);
            return (
              <div className="pd-activity-day" key={group.dateKey}>
                <div className="pd-activity-day-head">
                  <h3>
                    {heading.lead !== null && <span>{heading.lead}</span>}
                    <span className="pd-activity-day-date">{heading.date}</span>
                  </h3>
                  <span className="pd-activity-day-rule" aria-hidden="true" />
                  <span className="pd-activity-day-count">{group.events.length} 条</span>
                </div>
                <ol className="pd-activity-list">
                  {group.events.map((event) => (
                    <ActivityRow
                      key={event.id}
                      event={event}
                      rootId={rootId}
                      projectNames={projectNames}
                    />
                  ))}
                </ol>
              </div>
            );
          })}
          {unknownEvents.length > 0 && (
            <div className="pd-activity-day pd-activity-unknown">
              <div className="pd-activity-day-head">
                <h3>
                  <CircleHelp size={15} strokeWidth={1.8} aria-hidden="true" />
                  <span>发生时间未知</span>
                </h3>
                <span className="pd-activity-day-rule" aria-hidden="true" />
                <span className="pd-activity-day-count">{unknownEvents.length} 条</span>
              </div>
              <ol className="pd-activity-list">
                {unknownEvents.map((event) => (
                  <ActivityRow
                    key={event.id}
                    event={event}
                    rootId={rootId}
                    projectNames={projectNames}
                  />
                ))}
              </ol>
            </div>
          )}
          {visibleEvents.length > DEFAULT_ACTIVITY_PREVIEW && (
            <button
              type="button"
              className="pd-activity-more"
              aria-expanded={showAll}
              onClick={() => setShowAll((value) => !value)}
            >
              <span>
                {showAll
                  ? `收起，仅显示最近 ${DEFAULT_ACTIVITY_PREVIEW} 条`
                  : `显示全部 ${visibleEvents.length} 条`}
              </span>
              <ChevronDown
                className={`pd-details-chevron${showAll ? ' is-open' : ''}`}
                size={13}
                strokeWidth={1.75}
                aria-hidden="true"
              />
            </button>
          )}
        </>
      )}
    </section>
  );
}
