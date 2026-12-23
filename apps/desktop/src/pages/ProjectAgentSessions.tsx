import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bot, Folder } from 'lucide-react';

import {
  errorMessage,
  type AgentProvider,
  type AgentSession,
  type DesktopApi,
} from '../api';
import { Button, StatePanel, StatusBadge } from '../ui';
import { isoDateTime, localTimestamp } from './projectFormat';
import './projectAgentSessions.css';

function linkedSessionsFrom(providers: AgentProvider[], projectId: string): AgentSession[] {
  return providers
    .flatMap((provider) =>
      provider.sessions.filter(
        (session) =>
          session.projectId === projectId &&
          (session.projectAssociation === 'AUTO' || session.projectAssociation === 'USER'),
      ),
    )
    .sort((left, right) => {
      const byTime = (right.startedAt ?? -1) - (left.startedAt ?? -1);
      return byTime !== 0 ? byTime : left.id.localeCompare(right.id);
    });
}

/**
 * Project-side view of AgentSessions with a persisted direct association.
 * Candidate/ambiguous Sessions are never treated as associated here.
 */
export function ProjectAgentSessions({
  api,
  projectId,
}: {
  api: DesktopApi;
  projectId: string;
}) {
  const [sessions, setSessions] = useState<AgentSession[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    api.listAgents()
      .then((providers) => {
        if (!active) return;
        setSessions(linkedSessionsFrom(providers, projectId));
      })
      .catch((cause) => {
        if (!active) return;
        setSessions(null);
        setError(errorMessage(cause));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [api, projectId, attempt]);

  return (
    <section
      className="pd-section project-agent-sessions"
      aria-labelledby="project-agent-sessions-title"
    >
      <div className="pd-section-head">
        <div className="pd-section-title">
          <h2 id="project-agent-sessions-title">Agent 会话</h2>
          {sessions !== null && <span className="pd-count">{sessions.length}</span>}
        </div>
        <div className="pd-section-actions">
          <Link className="project-agent-sessions-link" to="/agents">
            在 Agents 中管理
          </Link>
        </div>
      </div>

      {loading && (
        <StatePanel
          kind="loading"
          title="正在读取 Agent 会话…"
          description="读取已确认关联到当前 Project 的本地会话。"
        />
      )}

      {error && (
        <StatePanel
          kind="error"
          title="无法读取 Agent 会话"
          description={error}
          action={<Button onClick={() => setAttempt((value) => value + 1)}>重试</Button>}
        />
      )}

      {!loading && !error && sessions !== null && sessions.length === 0 && (
        <StatePanel
          kind="empty"
          title="还没有关联的 Agent 会话"
          description="在 Agents 页为会话选择这个 Project 后，这里会显示已确认关联的会话；候选待确认与未关联的会话不会算作已关联。"
          action={
            <Link className="ui-link-button" to="/agents">
              前往 Agents
            </Link>
          }
        />
      )}

      {!loading && !error && sessions !== null && sessions.length > 0 && (
        <div
          className="project-agent-sessions-list"
          role="list"
          aria-label="已关联的 Agent 会话"
        >
          <div className="project-agent-sessions-columns" aria-hidden="true">
            <span>会话</span>
            <span>工作目录</span>
            <span>来源时间</span>
            <span>状态</span>
          </div>
          {sessions.map((session) => (
            <article
              key={session.id}
              className="project-agent-sessions-row"
              role="listitem"
            >
              <div className="project-agent-session-identity">
                {session.title ? (
                  <span className="project-agent-session-title">{session.title}</span>
                ) : (
                  <span className="project-agent-session-title is-empty">
                    未提供显式标题
                  </span>
                )}
                <span className="project-agent-session-id">{session.externalSessionId}</span>
              </div>
              <div className="project-agent-session-dir">
                <Folder size={13} strokeWidth={1.8} aria-hidden="true" />
                {session.workingDirectory ? (
                  <span>{session.workingDirectory}</span>
                ) : (
                  <span className="is-empty">未提供</span>
                )}
              </div>
              {session.startedAt !== null ? (
                <time
                  className="project-agent-session-time"
                  dateTime={isoDateTime(session.startedAt)}
                >
                  {localTimestamp(session.startedAt)}
                </time>
              ) : (
                <span className="project-agent-session-time is-empty">未提供</span>
              )}
              <div className="project-agent-session-status">
                <StatusBadge tone="neutral">{session.status}</StatusBadge>
              </div>
            </article>
          ))}
        </div>
      )}

      <p className="project-agent-sessions-note">
        <Bot size={13} strokeWidth={1.8} aria-hidden="true" />
        <span>
          仅显示自动关联或用户已确认的项目关联；候选待确认和未关联的会话不在 Project
          侧计入，也不读取对话正文、推理或工具输出。
        </span>
      </p>
    </section>
  );
}
