import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';

import type { ActivityEvent, Project } from '../api';
import { describeActivityEvent } from '../pages/activityFormat';
import { isKnownOccurrenceTime } from '../pages/activityModel';
import { isoDateTime, localTimestamp } from '../pages/projectFormat';
import { ActivityEventIcon } from './ActivityEventIcon';
import {
  activityProjectInfo,
  activitySourceLabel,
  activityTimeSourceLabel,
  formatActivityPayload,
  getActivityVisual,
} from './activityPresentation';

/**
 * Read-only Activity detail drawer. It renders every stored ActivityEvent field (including
 * raw description/payload) and keeps occurredAt/collectedAt visually distinct. It performs no
 * API call and exposes no mutation controls.
 */
export function ActivityDetailDrawer({
  event,
  projects,
  onClose,
}: {
  event: ActivityEvent;
  projects: readonly Project[];
  onClose: () => void;
}) {
  const drawerRef = useRef<HTMLElement | null>(null);
  const description = describeActivityEvent(event);
  const visual = getActivityVisual(event);
  const project = activityProjectInfo(event.projectId, projects);
  const known = isKnownOccurrenceTime(event.occurredAt);
  const occurredAt = known ? event.occurredAt : null;
  const sourceLabel = activitySourceLabel(event.sourceType);
  const timeSourceHint =
    event.timeSource !== null && event.timeSource !== ''
      ? activityTimeSourceLabel(event.timeSource)
      : null;
  const payload = formatActivityPayload(event.payloadJson);
  const rawTitle = event.title === '' ? '（空字符串）' : event.title;
  const rawDescription =
    event.description === null
      ? '无（null）'
      : event.description === ''
        ? '（空字符串）'
        : event.description;

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusFrame = window.requestAnimationFrame(() => {
      const drawer = drawerRef.current;
      if (!drawer) return;
      const initial =
        drawer.querySelector<HTMLElement>('[data-drawer-initial-focus]') ??
        drawer.querySelector<HTMLElement>(
          'button:not([disabled]), select:not([disabled]), input:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
        ) ??
        drawer;
      initial.focus();
    });
    return () => {
      window.cancelAnimationFrame(focusFrame);
      if (previous?.isConnected) previous.focus();
    };
  }, [event.id]);

  useEffect(() => {
    function onKeyDown(keyboardEvent: KeyboardEvent) {
      if (keyboardEvent.key === 'Escape') {
        keyboardEvent.preventDefault();
        onClose();
        return;
      }
      if (keyboardEvent.key !== 'Tab') return;
      const drawer = drawerRef.current;
      if (!drawer) return;
      const focusable = Array.from(
        drawer.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => element.getClientRects().length > 0);
      if (focusable.length === 0) {
        keyboardEvent.preventDefault();
        drawer.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (!drawer.contains(active)) {
        keyboardEvent.preventDefault();
        (keyboardEvent.shiftKey ? last : first).focus();
      } else if (keyboardEvent.shiftKey && active === first) {
        keyboardEvent.preventDefault();
        last.focus();
      } else if (!keyboardEvent.shiftKey && active === last) {
        keyboardEvent.preventDefault();
        first.focus();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [event.id, onClose]);

  return (
    <div className="activity-drawer-layer">
      <div className="activity-drawer-scrim" onClick={onClose} aria-hidden="true" />
      <aside
        ref={drawerRef}
        className="activity-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="activity-drawer-title"
        tabIndex={-1}
        data-event-id={event.id}
        data-event-type={event.eventType}
      >
        <header className="activity-drawer-head">
          <div className="activity-drawer-kind">
            <ActivityEventIcon icon={visual.icon} tone={visual.tone} size={14} />
            <span>{visual.kindLabel}</span>
          </div>
          <button
            type="button"
            className="activity-drawer-close"
            aria-label="关闭活动详情"
            title="关闭"
            data-drawer-initial-focus
            onClick={onClose}
          >
            <X size={16} strokeWidth={1.8} aria-hidden="true" />
          </button>
        </header>

        <div className="activity-drawer-scroll">
          <h2 id="activity-drawer-title" className="activity-drawer-title">
            {description.headline}
          </h2>
          <div className="activity-drawer-context">
            <span className="activity-drawer-project">{project.label}</span>
            <span aria-hidden="true">·</span>
            <span>{visual.kindLabel}</span>
            {event.isBackfilled && (
              <>
                <span aria-hidden="true">·</span>
                <span className="activity-drawer-backfill">历史回填</span>
              </>
            )}
          </div>

          {event.isBackfilled && (
            <p className="activity-drawer-note is-backfill" role="note">
              历史回填：发生时间来自来源提供的历史记录，不代表 DevDesk 刚刚观察到它。
            </p>
          )}
          {!known && (
            <p className="activity-drawer-note is-unknown" role="note">
              仅检测到：该记录没有可确认的发生时间，不能归入日期分组；collectedAt 仅表示 DevDesk
              记录时间。
            </p>
          )}

          <dl className="activity-drawer-times">
            <div className="activity-drawer-time-entry" data-time-field="occurred">
              <dt>发生于</dt>
              <dd>
                {occurredAt !== null ? (
                  <>
                    <time
                      className="activity-drawer-time-primary"
                      dateTime={isoDateTime(occurredAt)}
                    >
                      {localTimestamp(occurredAt)}
                    </time>
                    <span className="activity-drawer-time-meta">
                      occurredAt <code>{isoDateTime(occurredAt)}</code>
                    </span>
                  </>
                ) : (
                  <>
                    <span className="activity-drawer-time-primary is-unknown">发生时间未知</span>
                    <span className="activity-drawer-time-meta">
                      occurredAt = null；不能归入日期分组
                    </span>
                  </>
                )}
              </dd>
            </div>
            <div className="activity-drawer-time-entry" data-time-field="collected">
              <dt>DevDesk 记录于</dt>
              <dd>
                <time
                  className="activity-drawer-time-primary"
                  dateTime={isoDateTime(event.collectedAt)}
                >
                  {localTimestamp(event.collectedAt)}
                </time>
                <span className="activity-drawer-time-meta">
                  collectedAt <code>{isoDateTime(event.collectedAt)}</code>
                </span>
              </dd>
            </div>
          </dl>

          <section
            className="activity-drawer-section"
            aria-labelledby="activity-drawer-facts-heading"
          >
            <h3 id="activity-drawer-facts-heading">事件信息</h3>
            <dl className="activity-drawer-facts">
              <div>
                <dt>事件来源</dt>
                <dd>
                  <span className="activity-drawer-value">{sourceLabel}</span>{' '}
                  <code>{event.sourceType}</code>
                </dd>
              </div>
              <div>
                <dt>项目</dt>
                <dd>
                  <span className="activity-drawer-value">{project.label}</span>
                </dd>
              </div>
              <div>
                <dt>事件类型</dt>
                <dd>
                  <span className="activity-drawer-value">{visual.kindLabel}</span>
                  <br />
                  <code>{event.eventType}</code>
                </dd>
              </div>
              <div>
                <dt>时间来源</dt>
                <dd>
                  {event.timeSource !== null && event.timeSource !== '' ? (
                    <>
                      <code>{event.timeSource}</code>
                      {timeSourceHint !== null && (
                        <span className="activity-drawer-value">（{timeSourceHint}）</span>
                      )}
                    </>
                  ) : (
                    <span className="activity-drawer-muted">未知（null）</span>
                  )}
                </dd>
              </div>
              <div className="is-wide">
                <dt>Source Object ID</dt>
                <dd>
                  <code>{event.sourceId}</code>
                </dd>
              </div>
              <div className="is-wide">
                <dt>Event ID</dt>
                <dd>
                  <code>{event.id}</code>
                </dd>
              </div>
              <div className="is-wide">
                <dt>Dedupe Key</dt>
                <dd>
                  {event.dedupeKey !== null && event.dedupeKey !== '' ? (
                    <code>{event.dedupeKey}</code>
                  ) : (
                    <span className="activity-drawer-muted">无（null）</span>
                  )}
                </dd>
              </div>
            </dl>
          </section>

          <section
            className="activity-drawer-section"
            aria-labelledby="activity-drawer-raw-heading"
          >
            <h3 id="activity-drawer-raw-heading">原始事件信息</h3>
            <dl className="activity-drawer-raw-list">
              <div>
                <dt>原始标题</dt>
                <dd>{rawTitle}</dd>
              </div>
              <div>
                <dt>原始描述</dt>
                <dd className={event.description === null ? 'activity-drawer-muted' : undefined}>
                  {rawDescription}
                </dd>
              </div>
            </dl>
            <div
              className={`activity-drawer-payload${payload === null ? ' is-empty' : ''}`}
            >
              <div className="activity-drawer-payload-head">
                <span>payload_json</span>
                <span>只读原始数据</span>
              </div>
              {payload === null ? (
                <p className="activity-drawer-payload-empty">无（null）</p>
              ) : (
                <pre>{payload}</pre>
              )}
            </div>
          </section>
        </div>
      </aside>
    </div>
  );
}
