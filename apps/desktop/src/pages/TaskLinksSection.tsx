import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Bot, Check, Link2, RefreshCw, Unlink } from 'lucide-react';

import {
  errorMessage,
  type DesktopApi,
  type TaskLink,
  type TaskLinkAvailability,
} from '../api';
import { Button, StatusBadge } from '../ui';
import { isoDateTime, localTimestamp } from './projectFormat';
import './taskLinks.css';

const AVAILABILITY_LABEL: Record<TaskLinkAvailability, string> = {
  available: '可用',
  unavailable: '不可用',
  missing: '目标缺失',
};

function sessionLabel(link: TaskLink): string {
  const session = link.agentSession;
  if (!session) return `缺失目标 ${link.targetId}`;
  return session.title?.trim() || session.externalSessionId;
}

function candidateLabel(
  providerName: string,
  title: string | null,
  externalSessionId: string,
  projectName: string | null,
): string {
  const name = title?.trim() || '未提供显式标题';
  return `${providerName} · ${name} · ${externalSessionId} · ${projectName ? projectName : '未关联项目'}`;
}

/**
 * Task-side TaskLink management. Reads/writes only the linked internal session
 * identity; nothing here changes Task status, writes Activity or touches the
 * external Agent. Unavailable/missing links stay visible with unlink controls.
 */
export function TaskLinksSection({ api, taskId }: { api: DesktopApi; taskId: string }) {
  const [links, setLinks] = useState<TaskLink[] | null>(null);
  const [linksError, setLinksError] = useState<string | null>(null);
  const [linksLoading, setLinksLoading] = useState(true);
  const [linksReload, setLinksReload] = useState(0);
  const [providers, setProviders] = useState<Awaited<ReturnType<DesktopApi['listAgents']>> | null>(
    null,
  );
  const [agentsError, setAgentsError] = useState<string | null>(null);
  const [agentsReload, setAgentsReload] = useState(0);
  const [selectedId, setSelectedId] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const activeTaskId = useRef(taskId);
  activeTaskId.current = taskId;

  useEffect(() => {
    let active = true;
    setLinks(null);
    setLinksError(null);
    setLinksLoading(true);
    setSelectedId('');
    setActionError(null);
    setBusy(null);
    api
      .listTaskLinks(taskId)
      .then((loaded) => {
        if (!active) return;
        setLinks(loaded);
      })
      .catch((error) => {
        if (!active) return;
        setLinksError(errorMessage(error));
      })
      .finally(() => {
        if (active) setLinksLoading(false);
      });
    return () => {
      active = false;
    };
  }, [api, taskId, linksReload]);

  useEffect(() => {
    let active = true;
    setAgentsError(null);
    api
      .listAgents()
      .then((loaded) => {
        if (active) setProviders(loaded);
      })
      .catch((error) => {
        if (active) setAgentsError(errorMessage(error));
      });
    return () => {
      active = false;
    };
  }, [api, agentsReload]);

  const candidates = useMemo(() => {
    if (!providers || !links) return [];
    const linkedIds = new Set(
      links.filter((link) => link.targetType === 'AGENT_SESSION').map((link) => link.targetId),
    );
    return providers
      .flatMap((provider) =>
        provider.sessions.map((session) => ({
          session,
          providerName: provider.displayName,
          key: `${provider.id}:${session.id}`,
        })),
      )
      .filter((candidate) => !linkedIds.has(candidate.session.id))
      .sort((left, right) => {
        const byTime =
          (right.session.startedAt ?? Number.NEGATIVE_INFINITY) -
          (left.session.startedAt ?? Number.NEGATIVE_INFINITY);
        return byTime !== 0 ? byTime : left.session.id.localeCompare(right.session.id);
      });
  }, [links, providers]);

  const selectedCandidate = candidates.find((candidate) => candidate.session.id === selectedId);

  async function createLink(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedId || busy !== null) return;
    const requestTaskId = taskId;
    setBusy('create');
    setActionError(null);
    try {
      const updated = await api.createTaskLink(requestTaskId, 'AGENT_SESSION', selectedId);
      if (activeTaskId.current !== requestTaskId) return;
      setLinks(updated);
      setSelectedId('');
    } catch (error) {
      if (activeTaskId.current === requestTaskId) setActionError(errorMessage(error));
    } finally {
      if (activeTaskId.current === requestTaskId) setBusy(null);
    }
  }

  async function unlink(link: TaskLink) {
    if (busy !== null) return;
    const requestTaskId = taskId;
    setBusy(link.id);
    setActionError(null);
    try {
      const updated = await api.unlinkTaskLink(requestTaskId, link.id);
      if (activeTaskId.current !== requestTaskId) return;
      setLinks(updated);
    } catch (error) {
      if (activeTaskId.current === requestTaskId) setActionError(errorMessage(error));
    } finally {
      if (activeTaskId.current === requestTaskId) setBusy(null);
    }
  }

  return (
    <section
      className="task-links-section"
      aria-labelledby={`task-links-heading-${taskId}`}
    >
      <div className="task-links-heading-row">
        <h3 id={`task-links-heading-${taskId}`} className="task-links-heading">
          <Link2 size={14} strokeWidth={1.8} aria-hidden="true" />
          关联的 Agent 会话
        </h3>
        {links !== null && <span className="task-links-count">{links.length}</span>}
      </div>

      {linksLoading && (
        <p className="task-links-state" role="status">
          正在读取关联…
        </p>
      )}
      {linksError && (
        <div className="task-links-error" role="alert">
          <p>读取 Task 关联失败：{linksError}</p>
          <Button variant="ghost" onClick={() => setLinksReload((value) => value + 1)}>
            重试读取关联
          </Button>
        </div>
      )}

      {!linksLoading && !linksError && links !== null && links.length === 0 && (
        <p className="task-links-empty">还没有关联的 Agent 会话。</p>
      )}

      {links !== null && links.length > 0 && (
        <ul className="task-links-list" aria-label="已关联的 Agent 会话">
          {links.map((link) => {
            const session = link.agentSession;
            const label = sessionLabel(link);
            const project = session?.project ?? null;
            return (
              <li
                key={link.id}
                className={`task-link-row is-${link.availability}`}
                data-availability={link.availability}
              >
                <div className="task-link-main">
                  <div className="task-link-title-row">
                    <Bot size={14} strokeWidth={1.8} aria-hidden="true" />
                    <span className="task-link-title">
                      {session ? session.title?.trim() || '未提供显式标题' : 'Agent 会话目标缺失'}
                    </span>
                    <span className={`task-link-availability is-${link.availability}`}>
                      {AVAILABILITY_LABEL[link.availability]}
                    </span>
                  </div>
                  {session ? (
                    <>
                      <p className="task-link-meta">
                        <span>{session.providerName}</span>
                        <span aria-hidden="true">·</span>
                        <code title={session.externalSessionId}>{session.externalSessionId}</code>
                        <span aria-hidden="true">·</span>
                        <span className="task-link-project">
                          {project
                            ? `目标项目：${project.name}${project.status === 'archived' ? '（已归档）' : ''}`
                            : '未关联项目'}
                        </span>
                      </p>
                      {session.workingDirectory && (
                        <p className="task-link-path">{session.workingDirectory}</p>
                      )}
                      <p className="task-link-facts">
                        <StatusBadge tone={sessionBadgeTone(session.status)}>
                          {session.status}
                        </StatusBadge>
                        {session.startedAt !== null && (
                          <time dateTime={isoDateTime(session.startedAt)}>
                            来源时间 {localTimestamp(session.startedAt)}
                          </time>
                        )}
                        <span>最近确认 {localTimestamp(session.collectedAt)}</span>
                      </p>
                    </>
                  ) : (
                    <p className="task-link-meta">
                      <code>{link.targetId}</code>
                    </p>
                  )}
                  {link.availability !== 'available' && (
                    <p className="task-link-unavailable" role="note">
                      {link.unavailableMessage ?? '目标当前不可用，关联仍保留。'}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  className="task-link-unlink"
                  aria-label={`解除与 ${label} 的关联`}
                  disabled={busy !== null}
                  onClick={() => { void unlink(link); }}
                >
                  {busy === link.id ? (
                    '正在解除…'
                  ) : (
                    <>
                      <Unlink size={12} strokeWidth={1.8} aria-hidden="true" />
                      解除关联
                    </>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {!linksError && links !== null && (
        <form className="task-link-form" onSubmit={(event) => { void createLink(event); }}>
          <label className="task-link-label" htmlFor={`task-link-session-${taskId}`}>
            关联 Agent 会话
          </label>
          {agentsError ? (
            <div className="task-links-error" role="alert">
              <p>读取可选会话失败：{agentsError}</p>
              <Button variant="ghost" onClick={() => setAgentsReload((value) => value + 1)}>
                <RefreshCw size={12} strokeWidth={1.8} aria-hidden="true" />
                重试读取会话
              </Button>
            </div>
          ) : providers === null ? (
            <p className="task-links-state" role="status">正在读取可关联的 Agent 会话…</p>
          ) : candidates.length === 0 ? (
            <p className="task-links-empty">
              没有可关联的已同步 Agent 会话。
            </p>
          ) : (
            <>
              <div className="task-link-controls">
                <select
                  id={`task-link-session-${taskId}`}
                  className="task-link-select"
                  value={selectedId}
                  disabled={busy !== null}
                  onChange={(event) => setSelectedId(event.target.value)}
                >
                  <option value="">选择一个已同步会话…</option>
                  {candidates.map((candidate) => (
                    <option key={candidate.key} value={candidate.session.id}>
                      {candidateLabel(
                        candidate.providerName,
                        candidate.session.title,
                        candidate.session.externalSessionId,
                        candidate.session.project?.name ?? null,
                      )}
                    </option>
                  ))}
                </select>
                <Button type="submit" disabled={!selectedId || busy !== null}>
                  {busy === 'create' ? '正在关联…' : '建立关联'}
                </Button>
              </div>
              {selectedCandidate && (
                <p className="task-link-selection-hint">
                  <Check size={12} strokeWidth={1.8} aria-hidden="true" />
                  目标：{selectedCandidate.providerName} ·{' '}
                  {selectedCandidate.session.title?.trim() || '未提供显式标题'} ·{' '}
                  {selectedCandidate.session.project?.name ?? '未关联项目'}
                </p>
              )}
            </>
          )}
        </form>
      )}
      {actionError && (
        <p className="task-links-action-error" role="alert">
          {actionError}
        </p>
      )}
      <p className="task-links-note">
        只记录 Task 与会话的内部身份关联；不改写 Task 状态或 Activity，也不会启动 Agent、修改项目或读取正文。
      </p>
    </section>
  );
}

function sessionBadgeTone(status: string): 'neutral' | 'success' | 'attention' | 'info' {
  if (status === 'ACTIVE') return 'info';
  if (status === 'COMPLETED') return 'success';
  if (status === 'FAILED') return 'attention';
  return 'neutral';
}
