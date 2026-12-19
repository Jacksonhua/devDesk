import { useEffect, useRef, useState } from 'react';

import {
  errorMessage,
  type ActivityEvent,
  type DesktopApi,
  type Project,
} from '../api';
import { Button, StatePanel, StatusBadge } from '../ui';
import { describeActivityEvent } from './activityFormat';
import { isKnownOccurrenceTime } from './activityModel';
import { projectAliasTreeIds, resolveProjectAlias } from './projectAlias';
import { isoDateTime, localTimestamp } from './projectFormat';

const SOURCE_LABELS: Record<string, string> = {
  TASK: 'Task',
  GIT: 'Git',
  GITHUB: 'GitHub',
  AGENT: 'Agent',
  SYSTEM: 'System',
};

function sourceLabel(sourceType: string): string {
  return SOURCE_LABELS[sourceType] ?? sourceType;
}

interface HistoryView {
  events: ActivityEvent[];
  projects: Project[];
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
}: {
  project: Project;
  api: DesktopApi;
  refreshKey?: number;
}) {
  const [view, setView] = useState<HistoryView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef(0);

  async function load() {
    const request = ++requestRef.current;
    setLoading(true);
    setError(null);
    try {
      const events = await api.listActivityEvents();
      if (request !== requestRef.current) return;
      if (events.length === 0) {
        setView({ events: [], projects: [] });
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
    } catch (loadError) {
      if (request === requestRef.current) setError(errorMessage(loadError));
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

  const events = view?.events ?? [];
  const projects = view?.projects ?? [];
  const resolution = resolveProjectAlias(projects, project.id);
  const rootId = resolution.state === 'resolved' ? resolution.rootId : project.id;
  const treeIds = projectAliasTreeIds(projects, project.id);
  const projectNames = new Map(projects.map((item) => [item.id, item.name]));
  const visibleEvents = events.filter(
    (event) => event.projectId !== null && treeIds.has(event.projectId),
  );

  return (
    <section
      className="panel project-activity-history"
      aria-labelledby="project-activity-history-title"
    >
      <div className="panel-heading">
        <div>
          <p className="eyebrow">EVIDENCE / HISTORY</p>
          <h2 id="project-activity-history-title">活动历史</h2>
        </div>
      </div>
      <p className="panel-copy">
        当前 Project 与其归档别名树下的全部历史；逐条保留原始归因，不会把旧事件改写为保留者的记录。
      </p>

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
        <ol className="project-activity-history-list">
          {visibleEvents.map((event) => {
            const description = describeActivityEvent(event);
            const knownOccurredAt = isKnownOccurrenceTime(event.occurredAt)
              ? event.occurredAt
              : null;
            const sourceName = sourceLabel(event.sourceType);
            const attributedProjectId = event.projectId as string;
            const attribution =
              projectNames.get(attributedProjectId) ?? attributedProjectId;
            const isAliasAttribution = attributedProjectId !== rootId;
            return (
              <li
                key={event.id}
                className={`project-activity-history-item${knownOccurredAt === null ? ' is-unknown-time' : ''}`}
                data-event-id={event.id}
                data-event-type={event.eventType}
              >
                <article>
                  <div className="project-activity-history-head">
                    <h3>{description.headline}</h3>
                    {event.isBackfilled && (
                      <StatusBadge tone="attention">历史回填</StatusBadge>
                    )}
                  </div>
                  {description.detail !== null && (
                    <p className="project-activity-history-detail">{description.detail}</p>
                  )}
                  {event.description !== null && event.description !== '' && (
                    <p className="project-activity-history-detail">{event.description}</p>
                  )}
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
                </article>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
