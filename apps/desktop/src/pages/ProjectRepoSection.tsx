import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';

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
import {
  ConfirmRepoModal,
  CorrectRepoModal,
  LOCATOR_KIND_LABEL,
  UnlinkRepoModal,
} from './ProjectRepoModals';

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
      data-match-state={match.state}
      aria-label={`GitHubRepo 匹配：${repo.repoUrl}`}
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
          )}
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
}: {
  project: Project;
  api: DesktopApi;
  onProjectUpdated: (project: Project) => void;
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
  const matchesRequestRef = useRef(0);
  const matchActionInFlightRef = useRef(false);
  const projectIdRef = useRef(project.id);
  projectIdRef.current = project.id;
  const mountedRef = useRef(true);

  async function loadMatches() {
    const request = ++matchesRequestRef.current;
    setMatchesLoading(true);
    setMatchesError(null);
    setMatchActionError(null);
    setMatches(null);
    try {
      const loaded = await api.listProjectRepoGithubMatches(project.id);
      if (request !== matchesRequestRef.current) return;
      setMatches(loaded);
    } catch (loadError) {
      if (request !== matchesRequestRef.current) return;
      setMatchesError(errorMessage(loadError));
    } finally {
      if (request === matchesRequestRef.current) setMatchesLoading(false);
    }
  }

  useEffect(() => {
    mountedRef.current = true;
    matchActionInFlightRef.current = false;
    setPendingMatch(null);
    setMatchActionError(null);
    void loadMatches();
    return () => {
      mountedRef.current = false;
      matchesRequestRef.current += 1;
    };
    // Reload only when the Project identity changes; `api` is the fixed IPC boundary.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id]);

  async function linkMatch(repo: ProjectRepo, target: GitHubRepoMatchInfo) {
    if (matchActionInFlightRef.current) return;
    matchActionInFlightRef.current = true;
    const projectId = project.id;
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
        projectId,
        repo.id,
        target.repositoryId,
      );
      if (!mountedRef.current || projectIdRef.current !== projectId) return;
      onProjectUpdated(view.project);
      setMatches(view.matches);
      setNotice(
        previousState === 'CONFIRMED'
          ? `已把 ProjectRepo「${repo.repoUrl}」改配到 GitHubRepo ${target.fullName}（ID ${target.repositoryId}）。原匹配已被替换，仅更新了 DevDesk 内部关联，未访问或修改 GitHub。`
          : `已将 ProjectRepo「${repo.repoUrl}」匹配到 GitHubRepo ${target.fullName}（ID ${target.repositoryId}）。仅更新了 DevDesk 内部关联，未访问或修改 GitHub。`,
      );
    } catch (linkError) {
      if (!mountedRef.current || projectIdRef.current !== projectId) return;
      setMatchActionError({ repoId: repo.id, message: errorMessage(linkError) });
    } finally {
      if (mountedRef.current && projectIdRef.current === projectId) {
        matchActionInFlightRef.current = false;
        setPendingMatch(null);
      }
    }
  }

  async function unlinkMatch(repo: ProjectRepo) {
    if (matchActionInFlightRef.current) return;
    matchActionInFlightRef.current = true;
    const projectId = project.id;
    const linked = matches?.find(
      (match) => match.projectRepoId === repo.id,
    )?.linkedRepo;
    setPendingMatch({ kind: 'unlink', repoId: repo.id });
    setMatchActionError(null);
    setNotice(null);
    try {
      const view = await api.unlinkProjectRepoGithubRepo(projectId, repo.id);
      if (!mountedRef.current || projectIdRef.current !== projectId) return;
      onProjectUpdated(view.project);
      setMatches(view.matches);
      const linkedLabel = linked
        ? `与 GitHubRepo「${linked.fullName}」（ID ${linked.repositoryId}）`
        : '';
      setNotice(
        `已解除 ProjectRepo「${repo.repoUrl}」${linkedLabel}的匹配。ProjectRepo 关联与 GitHubRepo 历史保留，未删除任何记录；若地址仍匹配，会重新列为候选，需再次显式确认。`,
      );
    } catch (unlinkError) {
      if (!mountedRef.current || projectIdRef.current !== projectId) return;
      setMatchActionError({ repoId: repo.id, message: errorMessage(unlinkError) });
    } finally {
      if (mountedRef.current && projectIdRef.current === projectId) {
        matchActionInFlightRef.current = false;
        setPendingMatch(null);
      }
    }
  }

  function handleConfirmed(result: ConfirmProjectRepoResult) {
    onProjectUpdated(result.project);
    setConfirming(null);
    setNotice(
      result.created
        ? '已确认 ProjectRepo 关联。只保存了 DevDesk 内部关联，未访问或同步任何远程仓库。'
        : '这个 Project 已经确认过相同的规范化地址；未重复创建关联。',
    );
    void loadMatches();
  }

  function handleCorrected(updated: Project) {
    onProjectUpdated(updated);
    setCorrecting(null);
    setNotice(
      '已修正 ProjectRepo 关联。关联 ID 与创建时间保持不变；Project 名称／状态、路径、Git 配置与远程未改动；仅关联地址／类别、关联与 Project 的 updated_at 时间记录按实际变化更新。',
    );
    void loadMatches();
  }

  function handleRemoved(updated: Project) {
    onProjectUpdated(updated);
    setRemoving(null);
    setNotice('已解除 ProjectRepo 关联。Project、ProjectPath、快照与其他关联仍保留。');
    void loadMatches();
  }

  return (
    <section className="panel project-repo-panel" aria-labelledby="project-repo-title">
      <header className="panel-heading">
        <div>
          <p className="eyebrow">PROJECT REPOS</p>
          <h2 id="project-repo-title">ProjectRepo 关联</h2>
        </div>
        <StatusBadge tone="attention">远程同步未实现</StatusBadge>
      </header>
      <p className="panel-copy">
        本地 Git 快照中的 remote URL 只是观察证据，确认后才会成为用户确认的 ProjectRepo
        关联。远程同步（包括 GitHub API）尚未实现：DevDesk 只读取本地已存的观察与本地 SQLite，不访问网络、不运行 fetch 或
        ls-remote，也没有后台任务或通知。
      </p>
      <p className="project-boundary-note">
        规范化只用于把等价的 URL 形式归为同一个候选，绝不当作稳定的远程仓库身份，也不会据此合并 Project 或自动关联另一个
        Project。远端地址没有被访问或核实。
      </p>
      {notice && (
        <p className="form-message is-saved project-repo-notice" role="status">
          {notice}
        </p>
      )}

      <div className="project-repo-group">
        <h3>已确认的 ProjectRepo 关联</h3>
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
                  void loadMatches();
                }}
              >
                重试加载 GitHub 匹配
              </Button>
            </div>
          )}
        </div>
        {project.repos.length === 0 ? (
          <p className="project-empty-line">尚未确认任何 ProjectRepo 关联。</p>
        ) : (
          <ul className="project-repo-list">
            {project.repos.map((repo) => {
              const match = matches?.find(
                (candidate) => candidate.projectRepoId === repo.id,
              );
              return (
                <li
                  key={repo.id}
                  className="project-repo-item"
                  aria-label={`已确认 ProjectRepo 关联 ${LOCATOR_KIND_LABEL[repo.locatorKind]} ${repo.repoUrl}`}
                >
                  <div className="project-repo-item-head">
                    <code className="project-repo-url">{repo.repoUrl}</code>
                    <div className="project-repo-badges">
                      <StatusBadge tone="success">已确认</StatusBadge>
                      <StatusBadge tone="neutral">本地确认</StatusBadge>
                      <StatusBadge tone="neutral">
                        {LOCATOR_KIND_LABEL[repo.locatorKind]}
                      </StatusBadge>
                    </div>
                  </div>
                  {repo.normalizedRepoUrl !== repo.repoUrl && (
                    <p className="project-repo-normalized">
                      规范化地址（仅比较用）：<code>{repo.normalizedRepoUrl}</code>
                    </p>
                  )}
                  <dl className="project-times">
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
                  <div className="project-repo-actions">
                    <Button
                      variant="ghost"
                      aria-label={`修正 ProjectRepo 关联：${LOCATOR_KIND_LABEL[repo.locatorKind]} ${repo.repoUrl}`}
                      onClick={() => {
                        setNotice(null);
                        setCorrecting(repo);
                      }}
                    >
                      修正关联…
                    </Button>
                    <Button
                      variant="ghost"
                      aria-label={`解除 ProjectRepo 关联：${LOCATOR_KIND_LABEL[repo.locatorKind]} ${repo.repoUrl}`}
                      onClick={() => {
                        setNotice(null);
                        setRemoving(repo);
                      }}
                    >
                      解除关联…
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="project-repo-group">
        <h3>remote 候选证据</h3>
        <p className="panel-copy">
          候选只来自这个 Project 的 Git 工作副本最近一次成功快照里的 remote，按规范化地址分组并保留每条证据。确认前它们不是
          ProjectRepo 关联；非 Git 根目录永远不会产生候选。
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
                      onClick={() => {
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
                <div className="project-repo-evidence">
                  <p className="project-repo-evidence-title">观察证据</p>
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

      <ConfirmRepoModal
        project={project}
        candidate={confirming}
        api={api}
        onClose={() => setConfirming(null)}
        onDone={handleConfirmed}
      />
      <CorrectRepoModal
        project={project}
        repo={correcting}
        api={api}
        onClose={() => setCorrecting(null)}
        onDone={handleCorrected}
      />
      <UnlinkRepoModal
        project={project}
        repo={removing}
        api={api}
        onClose={() => setRemoving(null)}
        onDone={handleRemoved}
      />
    </section>
  );
}
