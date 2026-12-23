import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Bot, Check, CircleDot, GitPullRequest, Link2, RefreshCw, Unlink } from 'lucide-react';

import {
  errorMessage,
  githubTaskLinkTargetId,
  type DesktopApi,
  type GitHubIssue,
  type GitHubPullRequest,
  type TaskLink,
  type TaskLinkAvailability,
  type TaskLinkProjectRef,
  type TaskLinkTargetType,
} from '../api';
import { Button, StatusBadge } from '../ui';
import { isoDateTime, localTimestamp } from './projectFormat';
import './taskLinks.css';

const AVAILABILITY_LABEL: Record<TaskLinkAvailability, string> = {
  available: '可用',
  unavailable: '不可用',
  missing: '目标缺失',
};

type GithubCandidateKind = 'pullRequest' | 'issue';

interface LinkCandidate {
  key: string;
  targetType: TaskLinkTargetType;
  targetId: string;
  label: string;
  hint: string;
}

function sessionLabel(link: TaskLink): string {
  const session = link.agentSession;
  if (!session) return `缺失目标 ${link.targetId}`;
  return session.title?.trim() || session.externalSessionId;
}

function githubKindLabel(link: Pick<TaskLink, 'targetType'>): string {
  if (link.targetType === 'GITHUB_PULL_REQUEST') return 'GitHub PR';
  if (link.targetType === 'GITHUB_ISSUE') return 'GitHub Issue';
  return 'GitHub 对象';
}

function linkLabel(link: TaskLink): string {
  if (link.targetType === 'AGENT_SESSION') return sessionLabel(link);
  if (link.githubTarget) {
    return `${githubKindLabel(link)} ${link.githubTarget.repositoryFullName} #${link.githubTarget.number}`;
  }
  return `缺失目标 ${link.targetId}`;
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

function githubCandidateLabel(kind: GithubCandidateKind, target: GitHubPullRequest | GitHubIssue): string {
  const title = kind === 'pullRequest' ? (target as GitHubPullRequest).title : (target as GitHubIssue).title;
  const prefix = kind === 'pullRequest' ? 'GitHub PR' : 'GitHub Issue';
  return `${prefix} · ${target.repositoryFullName} #${target.number} · ${title}`;
}

function projectContextText(projects: TaskLinkProjectRef[]): string {
  if (projects.length === 0) return '未关联 Project';
  return projects
    .map((project) => (project.status === 'archived' ? `${project.name}（已归档）` : project.name))
    .join(' / ');
}

function isGithubLink(link: TaskLink): boolean {
  return link.targetType === 'GITHUB_PULL_REQUEST' || link.targetType === 'GITHUB_ISSUE';
}

/**
 * Task-side TaskLink management. Reads/writes stable internal target identities
 * (AgentSession, GitHub Pull Request, GitHub Issue) and never changes Task
 * status, writes Activity, modifies a Project, or touches an external system.
 * Unavailable/missing links stay visible with unlink controls.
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
  const [githubTargets, setGithubTargets] = useState<{
    pullRequests: GitHubPullRequest[];
    issues: GitHubIssue[];
  } | null>(null);
  const [githubLoading, setGithubLoading] = useState(true);
  const [githubError, setGithubError] = useState<string | null>(null);
  const [githubReload, setGithubReload] = useState(0);
  const [selectedKey, setSelectedKey] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const activeTaskId = useRef(taskId);
  activeTaskId.current = taskId;

  useEffect(() => {
    let active = true;
    setLinks(null);
    setLinksError(null);
    setLinksLoading(true);
    setSelectedKey('');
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

  useEffect(() => {
    let active = true;
    setGithubLoading(true);
    setGithubError(null);
    Promise.allSettled([
      Promise.resolve().then(() => api.listGithubPullRequests()),
      Promise.resolve().then(() => api.listGithubIssues()),
    ]).then(([pullRequestResult, issueResult]) => {
      if (!active) return;
      const errors: string[] = [];
      let pullRequests: GitHubPullRequest[] = [];
      let issues: GitHubIssue[] = [];
      if (pullRequestResult.status === 'fulfilled') {
        pullRequests = pullRequestResult.value.pullRequests;
      } else {
        errors.push(`Pull Request：${errorMessage(pullRequestResult.reason)}`);
      }
      if (issueResult.status === 'fulfilled') {
        issues = issueResult.value.issues;
      } else {
        errors.push(`Issue：${errorMessage(issueResult.reason)}`);
      }
      setGithubTargets({ pullRequests, issues });
      setGithubError(errors.length > 0 ? errors.join('；') : null);
    }).finally(() => {
      if (active) setGithubLoading(false);
    });
    return () => {
      active = false;
    };
  }, [api, githubReload]);

  const candidates = useMemo<LinkCandidate[]>(() => {
    if (!links) return [];
    const linkedAgents = new Set(
      links.filter((link) => link.targetType === 'AGENT_SESSION').map((link) => link.targetId),
    );
    const linkedGithub = new Set(
      links
        .filter(isGithubLink)
        .map((link) => `${link.targetType}:${link.targetId}`),
    );
    const result: LinkCandidate[] = [];
    if (providers) {
      const agentCandidates = providers
        .flatMap((provider) =>
          provider.sessions.map((session) => ({
            session,
            providerName: provider.displayName,
            key: `${provider.id}:${session.id}`,
          })),
        )
        .filter((candidate) => !linkedAgents.has(candidate.session.id))
        .sort((left, right) => {
          const byTime =
            (right.session.startedAt ?? Number.NEGATIVE_INFINITY) -
            (left.session.startedAt ?? Number.NEGATIVE_INFINITY);
          return byTime !== 0 ? byTime : left.session.id.localeCompare(right.session.id);
        });
      for (const candidate of agentCandidates) {
        result.push({
          key: `AGENT_SESSION:${candidate.session.id}`,
          targetType: 'AGENT_SESSION',
          targetId: candidate.session.id,
          label: candidateLabel(
            candidate.providerName,
            candidate.session.title,
            candidate.session.externalSessionId,
            candidate.session.project?.name ?? null,
          ),
          hint: `目标：${candidate.providerName} · ${
            candidate.session.title?.trim() || '未提供显式标题'
          } · ${candidate.session.project?.name ?? '未关联项目'}`,
        });
      }
    }
    if (githubTargets) {
      for (const pullRequest of githubTargets.pullRequests) {
        const targetId = githubTaskLinkTargetId(
          pullRequest.repositoryId,
          pullRequest.pullRequestId,
        );
        if (
          pullRequest.missingAt !== null ||
          linkedGithub.has(`GITHUB_PULL_REQUEST:${targetId}`)
        ) {
          continue;
        }
        result.push({
          key: `GITHUB_PULL_REQUEST:${targetId}`,
          targetType: 'GITHUB_PULL_REQUEST',
          targetId,
          label: githubCandidateLabel('pullRequest', pullRequest),
          hint: `目标：GitHub Pull Request · ${pullRequest.repositoryFullName} #${pullRequest.number} · ${pullRequest.title}`,
        });
      }
      for (const issue of githubTargets.issues) {
        const targetId = githubTaskLinkTargetId(issue.repositoryId, issue.issueId);
        if (issue.missingAt !== null || linkedGithub.has(`GITHUB_ISSUE:${targetId}`)) continue;
        result.push({
          key: `GITHUB_ISSUE:${targetId}`,
          targetType: 'GITHUB_ISSUE',
          targetId,
          label: githubCandidateLabel('issue', issue),
          hint: `目标：GitHub Issue · ${issue.repositoryFullName} #${issue.number} · ${issue.title}`,
        });
      }
    }
    return result;
  }, [links, providers, githubTargets]);

  const selectedCandidate = candidates.find((candidate) => candidate.key === selectedKey);
  const agentCandidates = candidates.filter((candidate) => candidate.targetType === 'AGENT_SESSION');
  const pullRequestCandidates = candidates.filter(
    (candidate) => candidate.targetType === 'GITHUB_PULL_REQUEST',
  );
  const issueCandidates = candidates.filter((candidate) => candidate.targetType === 'GITHUB_ISSUE');

  async function createLink(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedCandidate || busy !== null) return;
    const requestTaskId = taskId;
    setBusy('create');
    setActionError(null);
    try {
      const updated = await api.createTaskLink(
        requestTaskId,
        selectedCandidate.targetType,
        selectedCandidate.targetId,
      );
      if (activeTaskId.current !== requestTaskId) return;
      setLinks(updated);
      setSelectedKey('');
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

  const candidatesLoading = providers === null || githubLoading;
  const candidateLoadFailed =
    Boolean(agentsError) || Boolean(githubError);

  return (
    <section
      className="task-links-section"
      aria-labelledby={`task-links-heading-${taskId}`}
    >
      <div className="task-links-heading-row">
        <h3 id={`task-links-heading-${taskId}`} className="task-links-heading">
          <Link2 size={14} strokeWidth={1.8} aria-hidden="true" />
          关联对象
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
        <p className="task-links-empty">还没有关联的 Agent 会话或 GitHub 对象。</p>
      )}

      {links !== null && links.length > 0 && (
        <ul className="task-links-list" aria-label="已关联对象">
          {links.map((link) => {
            const session = link.agentSession;
            const github = link.githubTarget;
            const githubLink = isGithubLink(link);
            const label = linkLabel(link);
            const project = session?.project ?? null;
            return (
              <li
                key={link.id}
                className={`task-link-row is-${link.availability}${githubLink ? ' is-github' : ''}`}
                data-availability={link.availability}
                data-target-type={link.targetType}
              >
                <div className="task-link-main">
                  <div className="task-link-title-row">
                    {githubLink ? (
                      link.targetType === 'GITHUB_PULL_REQUEST' ? (
                        <GitPullRequest size={14} strokeWidth={1.8} aria-hidden="true" />
                      ) : (
                        <CircleDot size={14} strokeWidth={1.8} aria-hidden="true" />
                      )
                    ) : (
                      <Bot size={14} strokeWidth={1.8} aria-hidden="true" />
                    )}
                    <span className="task-link-title">
                      {githubLink
                        ? github
                          ? github.title
                          : 'GitHub 目标缺失'
                        : session
                          ? session.title?.trim() || '未提供显式标题'
                          : 'Agent 会话目标缺失'}
                    </span>
                    <span className={`task-link-availability is-${link.availability}`}>
                      {AVAILABILITY_LABEL[link.availability]}
                    </span>
                  </div>
                  {githubLink ? (
                    github ? (
                      <>
                        <p className="task-link-meta">
                          <span>{githubKindLabel(link)}</span>
                          <span aria-hidden="true">·</span>
                          <code>{github.repositoryFullName}</code>
                          <span>#{github.number}</span>
                          <span className="task-link-github-state">{github.state}</span>
                        </p>
                        <p className="task-link-meta">
                          <span className="task-link-project">
                            目标 Project：{projectContextText(github.projects)}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{github.authorLogin ? `@${github.authorLogin}` : '作者未知'}</span>
                        </p>
                        <p className="task-link-facts">
                          <span>最近确认 {localTimestamp(github.lastConfirmedAt)}</span>
                          {github.freshness === 'STALE' && (
                            <span className="task-link-freshness is-stale">GitHub 数据可能已过期</span>
                          )}
                          {github.missingAt !== null && <span>最后同步 {localTimestamp(github.missingAt)}</span>}
                        </p>
                      </>
                    ) : (
                      <p className="task-link-meta">
                        <code>{link.targetId}</code>
                      </p>
                    )
                  ) : session ? (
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

      {(agentsError || githubError) && (
        <div className="task-links-error" role="alert">
          {agentsError && (
            <>
              <p>读取可选会话失败：{agentsError}</p>
              <Button variant="ghost" onClick={() => setAgentsReload((value) => value + 1)}>
                <RefreshCw size={12} strokeWidth={1.8} aria-hidden="true" />
                重试读取会话
              </Button>
            </>
          )}
          {githubError && (
            <>
              <p>读取可选 GitHub 目标失败：{githubError}</p>
              <Button variant="ghost" onClick={() => setGithubReload((value) => value + 1)}>
                <RefreshCw size={12} strokeWidth={1.8} aria-hidden="true" />
                重试读取 GitHub 目标
              </Button>
            </>
          )}
        </div>
      )}

      {!linksError && links !== null && (
        <form className="task-link-form" onSubmit={(event) => { void createLink(event); }}>
          <label className="task-link-label" htmlFor={`task-link-target-${taskId}`}>
            选择要关联的对象
          </label>
          {candidatesLoading ? (
            <p className="task-links-state" role="status">正在读取可关联的对象…</p>
          ) : candidates.length === 0 ? (
            <p className="task-links-empty">
              {candidateLoadFailed
                ? '当前没有可读取的候选对象。'
                : '没有可关联的已同步 Agent 会话或 GitHub 对象。'}
            </p>
          ) : (
            <>
              <div className="task-link-controls">
                <select
                  id={`task-link-target-${taskId}`}
                  className="task-link-select"
                  value={selectedKey}
                  disabled={busy !== null}
                  onChange={(event) => setSelectedKey(event.target.value)}
                >
                  <option value="">选择一个已同步对象…</option>
                  {agentCandidates.length > 0 && (
                    <optgroup label="Agent 会话">
                      {agentCandidates.map((candidate) => (
                        <option key={candidate.key} value={candidate.key}>
                          {candidate.label}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {pullRequestCandidates.length > 0 && (
                    <optgroup label="GitHub Pull Request">
                      {pullRequestCandidates.map((candidate) => (
                        <option key={candidate.key} value={candidate.key}>
                          {candidate.label}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {issueCandidates.length > 0 && (
                    <optgroup label="GitHub Issue">
                      {issueCandidates.map((candidate) => (
                        <option key={candidate.key} value={candidate.key}>
                          {candidate.label}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
                <Button type="submit" disabled={!selectedCandidate || busy !== null}>
                  {busy === 'create' ? '正在关联…' : '建立关联'}
                </Button>
              </div>
              {selectedCandidate && (
                <p className="task-link-selection-hint">
                  <Check size={12} strokeWidth={1.8} aria-hidden="true" />
                  {selectedCandidate.hint}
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
        只记录 Task 与 Agent 会话、GitHub PR／Issue 的内部身份关联；不改写 Task 状态或 Activity，也不会启动 Agent、修改项目或读取正文。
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
