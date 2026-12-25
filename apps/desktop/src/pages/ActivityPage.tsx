import { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  FolderKanban,
  RefreshCw,
  Search,
  SlidersHorizontal,
} from 'lucide-react';

import {
  errorMessage,
  tauriApi,
  type ActivityEvent,
  type DesktopApi,
  type Project,
} from '../api';
import { Button, StatePanel } from '../ui';
import { ThemeToggleButton } from '../ThemeToggleButton';
import { useAfterAutoRefresh } from '../autoRefresh';
import { ActivityDetailDrawer } from '../activity/ActivityDetailDrawer';
import { ActivityTimeline } from '../activity/ActivityTimeline';
import {
  activityProjectOptions,
  activityRangeSummary,
  activityTypeOptions,
  filterActivityView,
  hasActiveActivityFilters,
  type ActivityDisplayFilters,
} from '../activity/activityPresentation';
import '../activity/activity.css';
import {
  buildActivityView,
  localDateKey,
  resolveActivityRange,
  type ActivityRangeKey,
  type ActivityRangeSelection,
} from './activityModel';
import { isoDateTime } from './projectFormat';
import { clockTime } from '../overview/overviewFormat';

const RANGE_OPTIONS: { key: ActivityRangeKey; label: string; shortLabel: string }[] = [
  { key: 'today', label: '今天', shortLabel: '今天' },
  { key: 'yesterday', label: '昨天', shortLabel: '昨天' },
  { key: 'thisWeek', label: '本周', shortLabel: '本周' },
  { key: 'custom', label: '自定义范围', shortLabel: '自定义' },
];

/**
 * Activity page: a read-only, date-grouped work timeline over the existing ActivityEvent read
 * model. Range boundaries, occurrence-time attribution, bucket ordering and unknown-occurrence
 * handling remain in activityModel.ts; search/type/project filters are display-only.
 */
export default function ActivityPage({ api = tauriApi }: { api?: DesktopApi }) {
  const [events, setEvents] = useState<ActivityEvent[] | null>(null);
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [lastLoadedAt, setLastLoadedAt] = useState<number | null>(null);
  const [rangeKey, setRangeKey] = useState<ActivityRangeKey>('today');
  const [customFrom, setCustomFrom] = useState(() => localDateKey(Date.now()));
  const [customTo, setCustomTo] = useState(() => localDateKey(Date.now()));
  const [query, setQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState('all');
  const [projectFilter, setProjectFilter] = useState('all');
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const requestRef = useRef(0);

  async function loadActivity(silent = false) {
    const requestId = ++requestRef.current;
    if (!silent) {
      setLoading(true);
      setLoadError(null);
    }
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
      setLastLoadedAt(Date.now());
      setLoadError(null);
    } catch (error) {
      if (requestId !== requestRef.current) return;
      if (!silent) {
        setEvents(null);
        setProjects(null);
        setLoadError(errorMessage(error));
      }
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

  useAfterAutoRefresh(() => {
    void loadActivity(true);
  });

  // Close the drawer if a refresh removes the selected event; never show stale details for an
  // event that is no longer part of the real read result.
  useEffect(() => {
    if (
      selectedEventId !== null &&
      events !== null &&
      !events.some((event) => event.id === selectedEventId)
    ) {
      setSelectedEventId(null);
    }
  }, [events, selectedEventId]);

  // Keep a project/type filter from silently sticking on an option no longer present after a
  // refresh. Range and other filters are untouched by this normalization.
  useEffect(() => {
    if (projectFilter === 'all' || events === null || projects === null) return;
    if (!activityProjectOptions(events, projects).some((option) => option.value === projectFilter)) {
      setProjectFilter('all');
    }
  }, [projectFilter, events, projects]);
  useEffect(() => {
    if (typeFilter === 'all' || events === null) return;
    if (!activityTypeOptions(events).some((option) => option.value === typeFilter)) {
      setTypeFilter('all');
    }
  }, [typeFilter, events]);

  const ready = !loading && loadError === null && events !== null && projects !== null;
  const projectList = projects ?? [];
  const typeOptions = activityTypeOptions(events ?? []);
  const projectOptions = activityProjectOptions(events ?? [], projectList);
  const nowMs = Date.now();
  const selection: ActivityRangeSelection =
    rangeKey === 'custom' ? { kind: 'custom', from: customFrom, to: customTo } : { kind: rangeKey };
  const rangeResult = ready ? resolveActivityRange(selection, nowMs) : null;
  const view =
    ready && rangeResult !== null && rangeResult.ok
      ? buildActivityView(events ?? [], rangeResult.range)
      : null;
  const filters: ActivityDisplayFilters = {
    query,
    sourceType: typeFilter,
    projectKey: projectFilter,
  };
  const filtersActive = hasActiveActivityFilters(filters);
  const filteredView = view !== null ? filterActivityView(view, projectList, filters) : null;
  const selectedEvent =
    selectedEventId !== null && events !== null
      ? events.find((event) => event.id === selectedEventId) ?? null
      : null;

  function clearFilters() {
    setQuery('');
    setTypeFilter('all');
    setProjectFilter('all');
  }

  return (
    <div className="activity-page">
      <header className="activity-head">
        <div>
          <h1>Activity</h1>
          <p className="activity-description">查看项目、任务与代码库最近发生的变化。</p>
        </div>
        <div className="activity-head-actions">
          <p className="activity-updated" role="status" aria-live="polite">
            {loading ? (
              lastLoadedAt === null ? '正在读取…' : '正在刷新…'
            ) : lastLoadedAt !== null ? (
              <>
                <time dateTime={isoDateTime(lastLoadedAt)}>{clockTime(lastLoadedAt)}</time> 更新
              </>
            ) : null}
          </p>
          <ThemeToggleButton />
          <Button
            variant="ghost"
            className="activity-refresh"
            onClick={() => void loadActivity()}
            disabled={loading}
            aria-label="刷新 Activity"
          >
            <RefreshCw size={14} strokeWidth={1.9} aria-hidden="true" />
            刷新
          </Button>
        </div>
      </header>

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
          <div className="activity-toolbar" role="search" aria-label="活动搜索与筛选">
            <div className="activity-range-buttons" role="group" aria-label="选择时间范围">
              {RANGE_OPTIONS.map((option) => (
                <button
                  key={option.key}
                  type="button"
                  aria-label={option.label}
                  aria-pressed={rangeKey === option.key}
                  onClick={() => setRangeKey(option.key)}
                >
                  {option.shortLabel}
                </button>
              ))}
            </div>
            <span className="activity-toolbar-rule" aria-hidden="true" />

            <label className="activity-search" htmlFor="activity-search">
              <Search size={15} strokeWidth={1.8} aria-hidden="true" />
              <span className="activity-sr-only">搜索活动</span>
              <input
                id="activity-search"
                type="search"
                autoComplete="off"
                placeholder="搜索活动…"
                value={query}
                onChange={(changeEvent) => setQuery(changeEvent.target.value)}
              />
            </label>

            <label className="activity-select" title="按事件类型筛选">
              <SlidersHorizontal size={14} strokeWidth={1.8} aria-hidden="true" />
              <span className="activity-sr-only">事件类型</span>
              <select
                aria-label="按事件类型筛选"
                value={typeFilter}
                onChange={(changeEvent) => setTypeFilter(changeEvent.target.value)}
              >
                {typeOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              <ChevronDown size={13} strokeWidth={1.8} aria-hidden="true" />
            </label>

            <label className="activity-select" title="按项目筛选">
              <FolderKanban size={14} strokeWidth={1.8} aria-hidden="true" />
              <span className="activity-sr-only">项目</span>
              <select
                aria-label="按项目筛选"
                value={projectFilter}
                onChange={(changeEvent) => setProjectFilter(changeEvent.target.value)}
              >
                {projectOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              <ChevronDown size={13} strokeWidth={1.8} aria-hidden="true" />
            </label>
          </div>

          {rangeKey === 'custom' && (
            <div className="activity-custom-range">
              <label className="activity-date-field">
                开始日期
                <input
                  type="date"
                  value={customFrom}
                  onChange={(changeEvent) => setCustomFrom(changeEvent.target.value)}
                />
              </label>
              <label className="activity-date-field">
                结束日期
                <input
                  type="date"
                  value={customTo}
                  onChange={(changeEvent) => setCustomTo(changeEvent.target.value)}
                />
              </label>
              <span className="activity-range-hint">含起止日期，按本机日历日筛选</span>
            </div>
          )}

          {rangeResult.ok ? (
            <>
              <div className="activity-summary">
                <span className="activity-summary-range">
                  <span className="activity-summary-name">
                    {activityRangeSummary(rangeResult.range).name}
                  </span>{' '}
                  <span>{activityRangeSummary(rangeResult.range).dates}</span>
                </span>
                <span className="activity-summary-count" role="status" aria-live="polite">
                  {filteredView?.knownCount ?? 0} 条活动
                </span>
              </div>
              {filteredView !== null && view !== null && (
                <ActivityTimeline
                  view={filteredView}
                  projects={projectList}
                  nowMs={nowMs}
                  onOpenEvent={(event) => setSelectedEventId(event.id)}
                  filtersActive={filtersActive}
                  unknownCount={filteredView.unknown.length}
                  onClearFilters={clearFilters}
                  singleDayRange={
                    rangeResult.range.kind === 'today' ||
                    rangeResult.range.kind === 'yesterday' ||
                    (rangeResult.range.kind === 'custom' &&
                      rangeResult.range.fromKey === rangeResult.range.toKey)
                  }
                />
              )}
            </>
          ) : (
            <p className="form-message is-error activity-range-error" role="alert">
              {rangeResult.error}
            </p>
          )}
        </>
      )}

      {selectedEvent !== null && (
        <ActivityDetailDrawer
          key={selectedEvent.id}
          event={selectedEvent}
          projects={projectList}
          onClose={() => setSelectedEventId(null)}
        />
      )}
    </div>
  );
}
