import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowUpRight,
  ChevronDown,
  CircleAlert,
  GitPullRequest,
  MoreHorizontal,
} from 'lucide-react';

import {
  errorMessage,
  type ConfirmProjectRepoResult,
  type DesktopApi,
  type GitHubRepoMatchInfo,
  type Project,
  type ProjectRepo,
  type ProjectRepoCandidate,
  type ProjectRepoGithubMatch,
} from '../api';
import { Button, StatusBadge } from '../ui';
import { isoDateTime, localTimestamp } from './projectFormat';
import type { ProjectGithubMatchesState } from './projectDetailModel';
import {
  ConfirmRepoModal,
  CorrectRepoModal,
  LOCATOR_KIND_LABEL,
  UnlinkRepoModal,
  type ProjectMutationTicket,
} from './ProjectRepoModals';
import type {
  ProjectGithubWorkItemsState,
  RepoWorkMetric,
  RepoWorkSummary,
} from './useProjectGithubWorkItems';

type MatchAction =
  | { kind: 'link'; repoId: string; githubRepositoryId: string }
  | { kind: 'unlink'; repoId: string };

function GitHubRepoMatchFacts({ repo }: { repo: GitHubRepoMatchInfo }) {
  return (
    <div className="project-repo-github-facts">
      <div className="project-repo-github-name">
        <code className="project-repo-github-fullname">{repo.fullName}</code>
        {repo.private && <StatusBadge tone="neutral">私有</StatusBadge>}
        {repo.archived && <StatusBadge tone="attention">已归档</StatusBadge>}
      </div>
      <p className="project-repo-github-meta">GitHubRepo ID: {repo.repositoryId}</p>
      <p className="project-repo-github-meta">
        最近确认{' '}
        <time dateTime={isoDateTime(repo.lastConfirmedAt)}>
          {localTimestamp(repo.lastConfirmedAt)}
        </time>
      </p>
    </div>
  );
}

function GitHubRepoCandidateRow({
  candidate,
  actionText,
  actionLabel,
  pending,
  disabled,
  onSelect,
}: {
  candidate: GitHubRepoMatchInfo;
  actionText: string;
  actionLabel: string;
  pending: boolean;
  disabled: boolean;
  onSelect: () => void;
}) {
  return (
    <li
      className="project-repo-github-candidate"
      aria-label={`GitHubRepo 候选 ${candidate.fullName}（ID ${candidate.repositoryId}）`}
    >
      <GitHubRepoMatchFacts repo={candidate} />
      <Button aria-label={actionLabel} disabled={disabled} onClick={onSelect}>
        {pending ? '正在匹配…' : actionText}
      </Button>
    </li>
  );
}

function ProjectRepoGithubMatchBlock({
  repo,
  match,
  pendingMatch,
  actionError,
  onLink,
  onUnlink,
}: {
  repo: ProjectRepo;
  match: ProjectRepoGithubMatch;
  pendingMatch: MatchAction | null;
  actionError: string | null;
  onLink: (candidate: GitHubRepoMatchInfo) => void;
  onUnlink: () => void;
}) {
  const linked = match.state === 'CONFIRMED' ? match.linkedRepo : null;
  const otherCandidates = linked
    ? match.candidates.filter(
        (candidate) => candidate.repositoryId !== linked.repositoryId,
      )
    : [];
  const busy = pendingMatch !== null;
  const pendingLinkId =
    pendingMatch?.kind === 'link' && pendingMatch.repoId === repo.id
      ? pendingMatch.githubRepositoryId
      : null;
  const unlinking =
    pendingMatch?.kind === 'unlink' && pendingMatch.repoId === repo.id;

  return (
    <section
      className="project-repo-match"
      id={`project-repo-match-${repo.id}`}
      data-match-state={match.state}
      aria-label={`GitHubRepo 匹配：${repo.repoUrl}`}
      tabIndex={-1}
    >
      {match.state === 'UNLINKED' && (
        <>
          <div className="project-repo-match-head">
            <StatusBadge tone="neutral">未匹配 GitHubRepo</StatusBadge>
          </div>
          <p className="project-repo-match-note">
            这个 ProjectRepo 尚未确认对应的 GitHubRepo。URL 相同只会产生候选，不会自动建立或猜测匹配。
          </p>
        </>
      )}

      {match.state === 'CANDIDATES' && (
        <>
          <div className="project-repo-match-head">
            <StatusBadge tone="attention">GitHub 候选待确认</StatusBadge>
          </div>
          {match.candidates.length > 1 && (
            <p className="project-repo-match-warning" role="status">
              有 {match.candidates.length} 个候选，请选择正确的一个；不会自动猜测
            </p>
          )}
          {match.candidates.length === 0 ? (
            <p className="project-repo-match-note">没有可确认的 GitHubRepo 候选。</p>
          ) : (
            <ul
              className="project-repo-github-candidates"
              aria-label={`GitHubRepo 候选：${repo.repoUrl}`}
            >
              {match.candidates.map((candidate) => (
                <GitHubRepoCandidateRow
                  key={candidate.repositoryId}
                  candidate={candidate}
                  actionText="确认匹配 GitHubRepo"
                  actionLabel={`确认匹配 GitHubRepo ${candidate.fullName}（ID ${candidate.repositoryId}）`}
                  pending={pendingLinkId === candidate.repositoryId}
                  disabled={busy}
                  onSelect={() => onLink(candidate)}
                />
              ))}
            </ul>
          )}
          <p className="project-repo-match-note">
            候选仅由本地 remote 地址与已同步的 GitHubRepo 规范化 URL 匹配得到；显式确认后才会保存
            DevDesk 内部匹配，不会访问或修改 GitHub。
          </p>
        </>
      )}

      {match.state === 'CONFIRMED' && linked && (
        <>
          <div className="project-repo-match-head">
            <StatusBadge tone="success">已匹配 GitHubRepo</StatusBadge>
          </div>
          <div
            className="project-repo-github-linked"
            role="group"
            aria-label={`当前已匹配的 GitHubRepo：${linked.fullName}（ID ${linked.repositoryId}）`}
          >
            <GitHubRepoMatchFacts repo={linked} />
            <Link
              className="quiet-link project-repo-github-detail-link"
              to={`/github/${linked.repositoryId}`}
            >
              查看 GitHubRepo 详情
            </Link>
          </div>
          {otherCandidates.length > 0 && (
            <details className="pd-match-extra">
              <summary>其他候选与改配</summary>
              <div className="project-repo-github-rematch">
                <h4>其他候选 / 可改配</h4>
                <p className="project-repo-match-note">
                  这些也是同一 remote 地址匹配到的已同步 GitHubRepo；选择后会显式改配，不会新建 ProjectRepo。
                </p>
                <ul
                  className="project-repo-github-candidates"
                  aria-label={`其他 GitHubRepo 候选：${repo.repoUrl}`}
                >
                  {otherCandidates.map((candidate) => (
                    <GitHubRepoCandidateRow
                      key={candidate.repositoryId}
                      candidate={candidate}
                      actionText="改配到此 GitHubRepo"
                      actionLabel={`改配到 GitHubRepo ${candidate.fullName}（ID ${candidate.repositoryId}）`}
                      pending={pendingLinkId === candidate.repositoryId}
                      disabled={busy}
                      onSelect={() => onLink(candidate)}
                    />
                  ))}
                </ul>
              </div>
            </details>
          )}
          <details className="pd-match-extra">
            <summary>匹配操作</summary>
            <div className="project-repo-match-actions">
              <Button
                variant="ghost"
                aria-label={`解除 GitHub 匹配：${repo.repoUrl}`}
                disabled={busy}
                onClick={onUnlink}
              >
                {unlinking ? '正在解除…' : '解除 GitHub 匹配'}
              </Button>
            </div>
          </details>
        </>
      )}

      {actionError && (
        <p className="form-message is-error project-repo-match-error" role="alert">
          {actionError}
        </p>
      )}
    </section>
  );
}

function RepoWorkItem({
  label,
  metric,
}: {
  label: string;
  metric: RepoWorkMetric;
}) {
  if (metric.kind === 'ready') {
    return (
      <span className="pd-repo-stat">
        {label} <strong>{metric.openCount}</strong> 开启
      </span>
    );
  }
  return (
    <span className={`pd-repo-stat${metric.kind === 'error' ? ' is-error' : ' is-muted'}`}>
      {label} {metric.kind === 'error' ? '读取失败' : '未同步'}
    </span>
  );
}

function RepoWorkItemsMeta({
  workItems,
  repositoryId,
}: {
  workItems: ProjectGithubWorkItemsState | undefined;
  repositoryId: string;
}) {
  if (workItems === undefined || workItems.status === 'idle') return null;
  if (workItems.status === 'loading') {
    return <span className="pd-repo-stat is-muted">Issues / Pull requests 读取中…</span>;
  }
  const summary: RepoWorkSummary | undefined = workItems.repositories[repositoryId];
  if (summary === undefined) return null;
  return (
    <>
      <RepoWorkItem label="Issues" metric={summary.issues} />
      <RepoWorkItem label="Pull requests" metric={summary.pullRequests} />
      {summary.syncedAt !== null && (
        <span className="pd-repo-sync">
          同步于{' '}
          <time dateTime={isoDateTime(summary.syncedAt)}>
            {localTimestamp(summary.syncedAt)}
          </time>
        </span>
      )}
    </>
  );
}

/**
 * 0005 — read-time candidate evidence + user-confirmed ProjectRepo associations.
 *
 * The section deliberately separates the two concepts:
 * * "remote 候选证据" is derived from local Git snapshots on every read and is never an
 *   association. Confirming one opens an explicit dialog.
 * * "已确认的 ProjectRepo 关联" is the persisted, user-confirmed metadata (UUID row). Only
 *   correction and unlink edit it, each after an explicit confirmation dialog.
 * * 0027 "GitHubRepo 匹配" is read-time candidate evidence for each confirmed ProjectRepo.
 *   Confirming, re-matching or unlinking through the explicit buttons only edits DevDesk
 *   internal metadata by stable GitHub Repository ID; nothing is selected automatically.
 *
 * Nothing here performs remote access or sync, and nothing is created automatically.
 */
export function ProjectRepoAssociations({
  project,
  api,
  onProjectUpdated,
  onMatchesStateChange,
  workItems,
  onRetryWorkItems,
}: {
  project: Project;
  api: DesktopApi;
  onProjectUpdated: (project: Project) => void;
  onMatchesStateChange?: (state: ProjectGithubMatchesState) => void;
  workItems?: ProjectGithubWorkItemsState;
  onRetryWorkItems?: () => void;
}) {
  const [notice, setNotice] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<ProjectRepoCandidate | null>(null);
  const [correcting, setCorrecting] = useState<ProjectRepo | null>(null);
  const [removing, setRemoving] = useState<ProjectRepo | null>(null);
  const [matches, setMatches] = useState<ProjectRepoGithubMatch[] | null>(null);
  const [matchesLoading, setMatchesLoading] = useState(true);
  const [matchesError, setMatchesError] = useState<string | null>(null);
  const [matchActionError, setMatchActionError] = useState<{
    repoId: string;
    message: string;
  } | null>(null);
  const [pendingMatch, setPendingMatch] = useState<MatchAction | null>(null);
  const [focusMatchRepoId, setFocusMatchRepoId] = useState<string | null>(null);
  const matchesRequestRef = useRef(0);
  // `mutationEpochRef` invalidates earlier in-flight mutations when a newer mutation starts
  // (or the project run changes); `dataEpochRef` records committed Project/matches state so
  // reads started before a newer commit cannot overwrite it. `matchesRequestRef` is the one
  // latest-started read generation shared by loadMatches and recovery reads: a read started
  // earlier can never commit after a newer read starts. Completion-time epochs never order
  // read-vs-read. A failed mutation never invalidates a healthy read.
  const mutationEpochRef = useRef(0);
  const dataEpochRef = useRef(0);
  const projectRunRef = useRef(0);
  const mutationInFlightRef = useRef(0);
  const matchActionTokenRef = useRef<ProjectMutationTicket | null>(null);
  // Project id for which a fresh getProject + matches recovery read is still needed. It stays
  // set while a recovery read is in flight and until a recovery read actually commits, so a
  // newer mutation invalidating an in-flight recovery cannot cancel recovery permanently.
  const resyncNeededRef = useRef<string | null>(null);
  const resyncInFlightRef = useRef(false);
  const projectIdRef = useRef(project.id);
  projectIdRef.current = project.id;
  const mountedRef = useRef(true);

  function isCurrentTicket(ticket: ProjectMutationTicket) {
    return (
      mountedRef.current &&
      projectRunRef.current === ticket.run &&
      projectIdRef.current === ticket.projectId &&
      mutationEpochRef.current === ticket.epoch
    );
  }

  function beginMutation(): ProjectMutationTicket {
    const epoch = ++mutationEpochRef.current;
    mutationInFlightRef.current += 1;
    return { run: projectRunRef.current, epoch, projectId: project.id };
  }

  function endMutation() {
    mutationInFlightRef.current = Math.max(0, mutationInFlightRef.current - 1);
    if (mountedRef.current && mutationInFlightRef.current === 0) {
      void flushResync();
    }
  }

  function requestResync(ticket: ProjectMutationTicket) {
    if (!mountedRef.current) return;
    if (projectIdRef.current !== ticket.projectId) return;
    resyncNeededRef.current = ticket.projectId;
    void flushResync();
  }

  async function flushResync() {
    if (!mountedRef.current || resyncInFlightRef.current) return;
    if (mutationInFlightRef.current > 0) return;
    const requestedProjectId = resyncNeededRef.current;
    if (requestedProjectId === null) return;
    if (projectIdRef.current !== requestedProjectId) return;
    const run = projectRunRef.current;
    const mutationEpoch = mutationEpochRef.current;
    const dataEpoch = dataEpochRef.current;
    const request = ++matchesRequestRef.current;
    resyncInFlightRef.current = true;
    setMatchesLoading(true);
    setMatchesError(null);
    setMatches(null);
    let retry = false;
    try {
      const [freshProject, freshMatches] = await Promise.all([
        api.getProject(requestedProjectId),
        api.listProjectRepoGithubMatches(requestedProjectId),
      ]);
      const stillCurrent =
        mountedRef.current &&
        projectRunRef.current === run &&
        projectIdRef.current === requestedProjectId &&
        mutationEpochRef.current === mutationEpoch &&
        dataEpochRef.current === dataEpoch &&
        request === matchesRequestRef.current;
      if (!stillCurrent) {
        // A newer read or a newer mutation/run superseded this recovery. Keep the recovery
        // need and reissue it when allowed; flushResync waits for in-flight mutations.
        retry = true;
        return;
      }
      resyncNeededRef.current = null;
      onProjectUpdated(freshProject);
      setMatches(freshMatches);
      setMatchesLoading(false);
      setMatchesError(null);
    } catch (resyncError) {
      const stillCurrent =
        mountedRef.current &&
        projectRunRef.current === run &&
        projectIdRef.current === requestedProjectId &&
        mutationEpochRef.current === mutationEpoch &&
        dataEpochRef.current === dataEpoch &&
        request === matchesRequestRef.current;
      if (!stillCurrent) {
        retry = true;
        return;
      }
      // Keep resyncNeededRef set: the retry button must repeat BOTH reads so the Project prop
      // does not remain stale. A failed read is not auto-retried (persistent errors would loop).
      setMatches(null);
      setMatchesLoading(false);
      setMatchesError(errorMessage(resyncError));
    } finally {
      resyncInFlightRef.current = false;
      if (retry && mountedRef.current && resyncNeededRef.current !== null) {
        void flushResync();
      }
    }
  }

  function projectRepoMutationsLocked() {
    return pendingMatch !== null || matchActionTokenRef.current !== null;
  }

  async function loadMatches() {
    const request = ++matchesRequestRef.current;
    const run = projectRunRef.current;
    const dataEpoch = dataEpochRef.current;
    const loadProjectId = project.id;
    setMatchesLoading(true);
    setMatchesError(null);
    setMatchActionError(null);
    setMatches(null);
    try {
      const loaded = await api.listProjectRepoGithubMatches(project.id);
      if (
        !mountedRef.current ||
        projectRunRef.current !== run ||
        projectIdRef.current !== loadProjectId ||
        dataEpochRef.current !== dataEpoch ||
        request !== matchesRequestRef.current
      ) {
        return;
      }
      setMatches(loaded);
    } catch (loadError) {
      if (
        !mountedRef.current ||
        projectRunRef.current !== run ||
        projectIdRef.current !== loadProjectId ||
        dataEpochRef.current !== dataEpoch ||
        request !== matchesRequestRef.current
      ) {
        return;
      }
      setMatchesError(errorMessage(loadError));
    } finally {
      if (
        mountedRef.current &&
        projectRunRef.current === run &&
        projectIdRef.current === loadProjectId &&
        request === matchesRequestRef.current
      ) {
        setMatchesLoading(false);
      }
    }
  }

  function retryMatchesRead() {
    if (resyncNeededRef.current === projectIdRef.current) {
      void flushResync();
    } else {
      void loadMatches();
    }
  }

  useEffect(() => {
    mountedRef.current = true;
    projectRunRef.current += 1;
    mutationEpochRef.current += 1;
    dataEpochRef.current += 1;
    matchesRequestRef.current += 1;
    matchActionTokenRef.current = null;
    resyncNeededRef.current = null;
    setPendingMatch(null);
    setMatchActionError(null);
    setFocusMatchRepoId(null);
    void loadMatches();
    return () => {
      mountedRef.current = false;
      projectRunRef.current += 1;
      mutationEpochRef.current += 1;
      dataEpochRef.current += 1;
      matchesRequestRef.current += 1;
      matchActionTokenRef.current = null;
      resyncNeededRef.current = null;
    };
    // Reload only when the Project identity changes; `api` is the fixed IPC boundary.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id]);

  useEffect(() => {
    if (!onMatchesStateChange) return;
    if (matchesLoading) {
      onMatchesStateChange({ kind: 'loading' });
    } else if (matchesError !== null) {
      onMatchesStateChange({ kind: 'error', message: matchesError });
    } else if (matches !== null) {
      onMatchesStateChange({ kind: 'ready', matches });
    } else {
      onMatchesStateChange({ kind: 'loading' });
    }
  }, [matches, matchesLoading, matchesError, onMatchesStateChange]);

  useEffect(() => {
    if (!focusMatchRepoId) return;
    const target = document.getElementById(`project-repo-match-${focusMatchRepoId}`);
    if (!target) return;
    target.focus();
    setFocusMatchRepoId(null);
  }, [focusMatchRepoId, matches]);

  async function linkMatch(repo: ProjectRepo, target: GitHubRepoMatchInfo) {
    if (matchActionTokenRef.current !== null) return;
    const ticket = beginMutation();
    matchActionTokenRef.current = ticket;
    const previousState = matches?.find(
      (match) => match.projectRepoId === repo.id,
    )?.state;
    setPendingMatch({
      kind: 'link',
      repoId: repo.id,
      githubRepositoryId: target.repositoryId,
    });
    setMatchActionError(null);
    setNotice(null);
    try {
      const view = await api.linkProjectRepoGithubRepo(
        ticket.projectId,
        repo.id,
        target.repositoryId,
      );
      if (!isCurrentTicket(ticket)) {
        requestResync(ticket);
        return;
      }
      dataEpochRef.current += 1;
      setMatchesLoading(false);
      setMatchesError(null);
      onProjectUpdated(view.project);
      setMatches(view.matches);
      setFocusMatchRepoId(repo.id);
      setNotice(
        previousState === 'CONFIRMED'
          ? `已把 ProjectRepo「${repo.repoUrl}」改配到 GitHubRepo ${target.fullName}（ID ${target.repositoryId}）。原匹配已被替换，仅更新了 DevDesk 内部关联，未访问或修改 GitHub。`
          : `已将 ProjectRepo「${repo.repoUrl}」匹配到 GitHubRepo ${target.fullName}（ID ${target.repositoryId}）。仅更新了 DevDesk 内部关联，未访问或修改 GitHub。`,
      );
    } catch (linkError) {
      if (!isCurrentTicket(ticket)) return;
      setMatchActionError({ repoId: repo.id, message: errorMessage(linkError) });
    } finally {
      if (matchActionTokenRef.current === ticket) matchActionTokenRef.current = null;
      if (mountedRef.current && projectRunRef.current === ticket.run) {
        setPendingMatch(null);
      }
      endMutation();
    }
  }

  async function unlinkMatch(repo: ProjectRepo) {
    if (matchActionTokenRef.current !== null) return;
    const ticket = beginMutation();
    matchActionTokenRef.current = ticket;
    const linked = matches?.find(
      (match) => match.projectRepoId === repo.id,
    )?.linkedRepo;
    setPendingMatch({ kind: 'unlink', repoId: repo.id });
    setMatchActionError(null);
    setNotice(null);
    try {
      const view = await api.unlinkProjectRepoGithubRepo(ticket.projectId, repo.id);
      if (!isCurrentTicket(ticket)) {
        requestResync(ticket);
        return;
      }
      dataEpochRef.current += 1;
      setMatchesLoading(false);
      setMatchesError(null);
      onProjectUpdated(view.project);
      setMatches(view.matches);
      setFocusMatchRepoId(repo.id);
      const linkedLabel = linked
        ? `与 GitHubRepo「${linked.fullName}」（ID ${linked.repositoryId}）`
        : '';
      setNotice(
        `已解除 ProjectRepo「${repo.repoUrl}」${linkedLabel}的匹配。ProjectRepo 关联与 GitHubRepo 历史保留，未删除任何记录；若地址仍匹配，会重新列为候选，需再次显式确认。`,
      );
    } catch (unlinkError) {
      if (!isCurrentTicket(ticket)) return;
      setMatchActionError({ repoId: repo.id, message: errorMessage(unlinkError) });
    } finally {
      if (matchActionTokenRef.current === ticket) matchActionTokenRef.current = null;
      if (mountedRef.current && projectRunRef.current === ticket.run) {
        setPendingMatch(null);
      }
      endMutation();
    }
  }

  function handleConfirmed(
    result: ConfirmProjectRepoResult,
    ticket: ProjectMutationTicket,
  ) {
    setConfirming(null);
    if (!isCurrentTicket(ticket)) {
      requestResync(ticket);
      return;
    }
    dataEpochRef.current += 1;
    onProjectUpdated(result.project);
    setNotice(
      result.created
        ? '已确认 ProjectRepo 关联。只保存了 DevDesk 内部关联，未访问或同步任何远程仓库。'
        : '这个 Project 已经确认过相同的规范化地址；未重复创建关联。',
    );
    void loadMatches();
  }

  function handleCorrected(updated: Project, ticket: ProjectMutationTicket) {
    setCorrecting(null);
    if (!isCurrentTicket(ticket)) {
      requestResync(ticket);
      return;
    }
    dataEpochRef.current += 1;
    onProjectUpdated(updated);
    setNotice(
      '已修正 ProjectRepo 关联。关联 ID 与创建时间保持不变；Project 名称／状态、路径、Git 配置与远程未改动；仅关联地址／类别、关联与 Project 的 updated_at 时间记录按实际变化更新。',
    );
    void loadMatches();
  }

  function handleRemoved(updated: Project, ticket: ProjectMutationTicket) {
    setRemoving(null);
    if (!isCurrentTicket(ticket)) {
      requestResync(ticket);
      return;
    }
    dataEpochRef.current += 1;
    onProjectUpdated(updated);
    setNotice('已解除 ProjectRepo 关联。Project、ProjectPath、快照与其他关联仍保留。');
    void loadMatches();
  }

  return (
    <section
      id="project-github-section"
      className="panel project-repo-panel pd-section pd-github-section"
      aria-label="ProjectRepo 关联"
    >
      <div className="pd-section-head">
        <div className="pd-section-title">
          <h2 id="project-repo-title">GitHub 仓库</h2>
          {project.repos.length > 0 && (
            <span className="pd-count">{project.repos.length}</span>
          )}
        </div>
      </div>

      {notice && (
        <p className="form-message is-saved project-repo-notice" role="status">
          {notice}
        </p>
      )}

      {workItems !== undefined &&
        workItems.status === 'loaded' &&
        workItems.error !== null && (
          <div className="pd-repo-work-error">
            <span>仓库数据读取不完整：{workItems.error}</span>
            {onRetryWorkItems && (
              <button type="button" className="pd-inline-link" onClick={onRetryWorkItems}>
                重试读取仓库数据
              </button>
            )}
          </div>
        )}

      <div className="project-repo-match-load" aria-live="polite">
        {matchesLoading && (
          <p className="project-repo-match-loading" role="status">
            正在读取 GitHubRepo 匹配…
          </p>
        )}
        {matchesError && (
          <div className="project-repo-match-load-error">
            <p className="form-message is-error" role="alert">
              {matchesError}
            </p>
            <Button
              variant="ghost"
              disabled={matchesLoading}
              onClick={() => {
                retryMatchesRead();
              }}
            >
              重试加载 GitHub 匹配
            </Button>
          </div>
        )}
      </div>

      {project.repos.length === 0 ? (
        <p className="project-empty-line pd-empty-line">尚未确认任何 ProjectRepo 关联。</p>
      ) : (
        <ul className="project-repo-list pd-github-list">
          {project.repos.map((repo) => {
            const match = matches?.find(
              (candidate) => candidate.projectRepoId === repo.id,
            );
            const linkedRepo = match?.state === 'CONFIRMED' ? match.linkedRepo : null;
            const matchStatusLabel =
              linkedRepo !== null
                ? '已关联'
                : match?.state === 'CANDIDATES'
                  ? '待确认'
                  : match?.state === 'UNLINKED'
                    ? '未关联'
                    : matchesLoading
                      ? '核对中…'
                      : matchesError !== null
                        ? '状态未知'
                        : '未核对';
            const matchStatusTone =
              linkedRepo !== null
                ? 'sage'
                : match?.state === 'CANDIDATES' || matchesError !== null
                  ? 'amber'
                  : 'muted';
            const repoTitle = linkedRepo !== null ? linkedRepo.fullName : repo.repoUrl;
            return (
              <li
                key={repo.id}
                className="project-repo-item"
                aria-label={`已确认 ProjectRepo 关联 ${LOCATOR_KIND_LABEL[repo.locatorKind]} ${repo.repoUrl}`}
              >
                <div className="pd-repo-top">
                  <span className="pd-entity-icon is-accent" aria-hidden="true">
                    <GitPullRequest size={16} strokeWidth={1.75} />
                  </span>
                  <div className="pd-repo-main">
                    <div className="pd-repo-title-row">
                      <h3>{repoTitle}</h3>
                      {linkedRepo !== null && (
                        <span className="pd-chip plain">
                          {linkedRepo.private ? 'Private' : 'Public'}
                        </span>
                      )}
                      {linkedRepo?.archived && <span className="pd-chip">已归档</span>}
                      <span className={`pd-status-line is-${matchStatusTone}`}>
                        <i className="pd-status-dot" aria-hidden="true" />
                        {matchStatusLabel}
                      </span>
                    </div>
                    <div className="pd-repo-meta">
                      <span className="pd-repo-stat is-muted">ProjectRepo 已确认</span>
                      <span className="pd-repo-stat is-muted">
                        {LOCATOR_KIND_LABEL[repo.locatorKind]}
                      </span>
                      {linkedRepo !== null && (
                        <RepoWorkItemsMeta
                          workItems={workItems}
                          repositoryId={linkedRepo.repositoryId}
                        />
                      )}
                    </div>
                  </div>
                  <div className="pd-repo-side">
                    {linkedRepo !== null && (
                      <Link
                        className="pd-repo-link"
                        to={`/github/${linkedRepo.repositoryId}`}
                      >
                        仓库详情
                        <ArrowUpRight size={13} strokeWidth={1.75} aria-hidden="true" />
                      </Link>
                    )}
                    <details className="pd-row-menu">
                      <summary className="pd-icon-button" aria-label={`更多操作：${repoTitle}`}>
                        <MoreHorizontal size={16} strokeWidth={1.75} aria-hidden="true" />
                      </summary>
                      <div className="pd-row-menu-body">
                        <Button
                          variant="ghost"
                          aria-label={`修正 ProjectRepo 关联：${LOCATOR_KIND_LABEL[repo.locatorKind]} ${repo.repoUrl}`}
                          disabled={pendingMatch !== null}
                          onClick={() => {
                            if (projectRepoMutationsLocked()) return;
                            setNotice(null);
                            setCorrecting(repo);
                          }}
                        >
                          修改关联…
                        </Button>
                        <Button
                          variant="ghost"
                          aria-label={`解除 ProjectRepo 关联：${LOCATOR_KIND_LABEL[repo.locatorKind]} ${repo.repoUrl}`}
                          disabled={pendingMatch !== null}
                          onClick={() => {
                            if (projectRepoMutationsLocked()) return;
                            setNotice(null);
                            setRemoving(repo);
                          }}
                        >
                          解除关联…
                        </Button>
                      </div>
                    </details>
                  </div>
                </div>

                <details className="pd-repo-details">
                  <summary className="pd-details-toggle">
                    <ChevronDown
                      className="pd-details-chevron"
                      size={14}
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                    <span>关联详情</span>
                    <span className="pd-details-hint">ProjectRepo · GitHubRepo 证据</span>
                  </summary>
                  <div className="pd-details-body">
                    <div className="pd-repo-details-status">
                      <StatusBadge tone="success">已确认</StatusBadge>
                      <StatusBadge tone="neutral">本地确认</StatusBadge>
                      <StatusBadge tone="neutral">
                        {LOCATOR_KIND_LABEL[repo.locatorKind]}
                      </StatusBadge>
                    </div>
                    <dl className="pd-repo-facts">
                      {linkedRepo !== null && (
                        <div>
                          <dt>ProjectRepo 地址</dt>
                          <dd>
                            <code>{repo.repoUrl}</code>
                          </dd>
                        </div>
                      )}
                      {repo.normalizedRepoUrl !== repo.repoUrl && (
                        <div>
                          <dt>规范化地址（比较用）</dt>
                          <dd>
                            <code>{repo.normalizedRepoUrl}</code>
                          </dd>
                        </div>
                      )}
                      <div>
                        <dt>首次确认</dt>
                        <dd>
                          <time dateTime={isoDateTime(repo.createdAt)}>
                            {localTimestamp(repo.createdAt)}
                          </time>
                        </dd>
                      </div>
                      <div>
                        <dt>最近更新</dt>
                        <dd>
                          <time dateTime={isoDateTime(repo.updatedAt)}>
                            {localTimestamp(repo.updatedAt)}
                          </time>
                        </dd>
                      </div>
                      <div>
                        <dt>关联类别</dt>
                        <dd>{LOCATOR_KIND_LABEL[repo.locatorKind]}</dd>
                      </div>
                    </dl>
                    <p className="project-repo-note">
                      {match?.state === 'CONFIRMED'
                        ? '用户确认的当前显示地址，仅保存在本地 SQLite；地址本身不是稳定的远程仓库身份，已确认的匹配以上方 GitHubRepo ID 为准。'
                        : '用户确认的当前显示地址，仅保存在本地 SQLite；地址本身不是稳定的远程仓库身份，也不代表远端已验证或已同步。'}
                    </p>
                    {match && (
                      <ProjectRepoGithubMatchBlock
                        repo={repo}
                        match={match}
                        pendingMatch={pendingMatch}
                        actionError={
                          matchActionError?.repoId === repo.id
                            ? matchActionError.message
                            : null
                        }
                        onLink={(candidate) => {
                          void linkMatch(repo, candidate);
                        }}
                        onUnlink={() => {
                          void unlinkMatch(repo);
                        }}
                      />
                    )}
                  </div>
                </details>
              </li>
            );
          })}
        </ul>
      )}

      <details className="project-repo-candidates pd-candidate-details">
        <summary className="pd-candidate-trigger">
          <CircleAlert size={13} strokeWidth={1.75} aria-hidden="true" />
          <span>remote 候选证据</span>
          <span className="pd-candidate-trigger-count">
            {project.repoCandidates.filter((candidate) => !candidate.confirmed).length} 待确认
          </span>
          <ChevronDown
            className="pd-details-chevron"
            size={14}
            strokeWidth={1.75}
            aria-hidden="true"
          />
        </summary>
        <div className="pd-candidate-body">
          <div className="project-repo-group">
            <p className="panel-copy">
              候选只来自这个 Project 的 Git 工作副本最近一次成功快照里的 remote，按规范化地址分组并保留每条证据。确认前它们不是
              ProjectRepo 关联；非 Git 根目录永远不会产生候选。匹配操作只更新 DevDesk 内部元数据，不访问网络、不修改
              GitHub。
            </p>
            {project.repoCandidates.length === 0 ? (
              <p className="project-empty-line">
                没有 remote 候选。无 remote、没有成功观察或非 Git 根目录不会产生候选，也不会编造关联。
              </p>
            ) : (
              <ul className="project-repo-list">
                {project.repoCandidates.map((candidate) => (
                  <li
                    key={`${candidate.locatorKind}:${candidate.normalizedLocator}`}
                    className="project-repo-candidate"
                    aria-label={`remote 候选 ${LOCATOR_KIND_LABEL[candidate.locatorKind]} ${candidate.normalizedLocator}`}
                  >
                    <div className="project-repo-candidate-head">
                      <div className="project-repo-badges">
                        {candidate.confirmed ? (
                          <StatusBadge tone="success">已确认关联</StatusBadge>
                        ) : (
                          <StatusBadge tone="attention">候选 · 未确认</StatusBadge>
                        )}
                        <StatusBadge tone="neutral">
                          {LOCATOR_KIND_LABEL[candidate.locatorKind]}
                        </StatusBadge>
                      </div>
                      {!candidate.confirmed && (
                        <Button
                          aria-label={`确认 remote 候选 ${LOCATOR_KIND_LABEL[candidate.locatorKind]} ${candidate.normalizedLocator}`}
                          disabled={pendingMatch !== null}
                          onClick={() => {
                            if (projectRepoMutationsLocked()) return;
                            setNotice(null);
                            setConfirming(candidate);
                          }}
                        >
                          确认关联…
                        </Button>
                      )}
                    </div>
                    <p className="project-repo-normalized">
                      规范化候选地址（仅用于分组和比较，不代表已核实的外部仓库身份）：
                    </p>
                    <code className="project-repo-url">{candidate.normalizedLocator}</code>
                    <details className="project-repo-evidence pd-evidence-details">
                      <summary>观察证据（{candidate.evidence.length}）</summary>
                      <div className="pd-evidence-body">
                        <ul className="project-repo-evidence-list">
                          {candidate.evidence.map((evidence) => (
                            <li
                              key={`${evidence.projectPathId}:${evidence.remoteName}:${evidence.observedUrl}`}
                            >
                              <div className="project-repo-evidence-row">
                                <span className="project-repo-remote-name">
                                  remote {evidence.remoteName}
                                </span>
                                <code>{evidence.observedUrl}</code>
                                {evidence.redacted && (
                                  <span className="project-redacted-note">
                                    （已移除 URL 中的凭据）
                                  </span>
                                )}
                              </div>
                              <div className="project-repo-evidence-meta">
                                <span>
                                  来源路径 <code>{evidence.rootPath}</code>
                                </span>
                                <span>
                                  最后成功观察{' '}
                                  <time
                                    data-testid="repo-evidence-observed-at"
                                    dateTime={isoDateTime(evidence.observedAt)}
                                  >
                                    {localTimestamp(evidence.observedAt)}
                                  </time>
                                </span>
                                {!evidence.pathAvailable && (
                                  <StatusBadge tone="attention">
                                    上次成功观察 · 路径当前不可访问
                                  </StatusBadge>
                                )}
                              </div>
                            </li>
                          ))}
                        </ul>
                      </div>
                    </details>
                    {candidate.confirmed && (
                      <p className="project-repo-note">
                        已匹配本 Project 的某个已确认关联（按规范化地址匹配仅作提示，不是全局仓库身份）。
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </details>

      <ConfirmRepoModal
        project={project}
        candidate={confirming}
        api={api}
        onClose={() => setConfirming(null)}
        onDone={handleConfirmed}
        onMutationStart={beginMutation}
        onMutationEnd={endMutation}
        disabled={pendingMatch !== null}
      />
      <CorrectRepoModal
        project={project}
        repo={correcting}
        api={api}
        onClose={() => setCorrecting(null)}
        onDone={handleCorrected}
        onMutationStart={beginMutation}
        onMutationEnd={endMutation}
        disabled={pendingMatch !== null}
      />
      <UnlinkRepoModal
        project={project}
        repo={removing}
        api={api}
        onClose={() => setRemoving(null)}
        onDone={handleRemoved}
        onMutationStart={beginMutation}
        onMutationEnd={endMutation}
        disabled={pendingMatch !== null}
      />
    </section>
  );
}
