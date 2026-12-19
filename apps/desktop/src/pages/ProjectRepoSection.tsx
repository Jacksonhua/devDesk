import { useState } from 'react';

import type {
  ConfirmProjectRepoResult,
  DesktopApi,
  Project,
  ProjectRepo,
  ProjectRepoCandidate,
} from '../api';
import { Button, StatusBadge } from '../ui';
import { isoDateTime, localTimestamp } from './projectFormat';
import {
  ConfirmRepoModal,
  CorrectRepoModal,
  LOCATOR_KIND_LABEL,
  UnlinkRepoModal,
} from './ProjectRepoModals';

/**
 * 0005 — read-time candidate evidence + user-confirmed ProjectRepo associations.
 *
 * The section deliberately separates the two concepts:
 * * "remote 候选证据" is derived from local Git snapshots on every read and is never an
 *   association. Confirming one opens an explicit dialog.
 * * "已确认的 ProjectRepo 关联" is the persisted, user-confirmed metadata (UUID row). Only
 *   correction and unlink edit it, each after an explicit confirmation dialog.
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

  function handleConfirmed(result: ConfirmProjectRepoResult) {
    onProjectUpdated(result.project);
    setConfirming(null);
    setNotice(
      result.created
        ? '已确认 ProjectRepo 关联。只保存了 DevDesk 内部关联，未访问或同步任何远程仓库。'
        : '这个 Project 已经确认过相同的规范化地址；未重复创建关联。',
    );
  }

  function handleCorrected(updated: Project) {
    onProjectUpdated(updated);
    setCorrecting(null);
    setNotice(
      '已修正 ProjectRepo 关联。关联 ID 与创建时间保持不变；Project 名称／状态、路径、Git 配置与远程未改动；仅关联地址／类别、关联与 Project 的 updated_at 时间记录按实际变化更新。',
    );
  }

  function handleRemoved(updated: Project) {
    onProjectUpdated(updated);
    setRemoving(null);
    setNotice('已解除 ProjectRepo 关联。Project、ProjectPath、快照与其他关联仍保留。');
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
        {project.repos.length === 0 ? (
          <p className="project-empty-line">尚未确认任何 ProjectRepo 关联。</p>
        ) : (
          <ul className="project-repo-list">
            {project.repos.map((repo) => (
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
                  用户确认的当前显示地址，仅保存在本地 SQLite；它不是稳定的远程仓库身份（没有外部
                  Repository ID），也不代表远端已验证或已同步。
                </p>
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
            ))}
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
