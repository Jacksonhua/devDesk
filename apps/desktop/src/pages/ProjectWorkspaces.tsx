import { useState } from 'react';
import {
  ChevronDown,
  Clock3,
  Folder,
  FolderGit2,
  FolderOpen,
  LoaderCircle,
  Plus,
  Share2,
} from 'lucide-react';

import { errorMessage, type DesktopApi, type Project, type ProjectPath } from '../api';
import { Button, StatePanel } from '../ui';
import { CommitValue, HeadValue, RemotesValue, WorkingTreeBadge } from './ProjectEvidence';
import { projectPathDisplayName } from './projectDetailModel';
import { isoDateTime, localTimestamp } from './projectFormat';

function ProjectPathDetail({
  api,
  projectId,
  path,
  onRemove,
}: {
  api: DesktopApi;
  projectId: string;
  path: ProjectPath;
  onRemove: () => void;
}) {
  const titleId = `project-workspace-title-${path.id}`;
  const warningId = `project-workspace-warning-${path.id}`;
  const unavailable = path.availability !== 'available';
  const isGit = path.kind === 'git';
  const snapshot = path.snapshot;
  const hasGitObservation = isGit && snapshot !== null;
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);

  async function openInExplorer() {
    if (unavailable || opening) return;
    setOpening(true);
    setOpenError(null);
    try {
      await api.openProjectPathInExplorer(projectId, path.id);
    } catch (error) {
      setOpenError(errorMessage(error));
    } finally {
      setOpening(false);
    }
  }

  return (
    <section
      className={`pd-workspace-row project-path-detail${unavailable ? ' is-unavailable' : ''}`}
      aria-labelledby={titleId}
    >
      <div className="pd-workspace-head">
        <span className={`pd-entity-icon${isGit ? ' is-accent' : ''}`} aria-hidden="true">
          {isGit
            ? <FolderGit2 size={16} strokeWidth={1.75} />
            : <Folder size={16} strokeWidth={1.75} />}
        </span>
        <div className="pd-workspace-heading">
          <div className="pd-workspace-title-row">
            <h3 id={titleId}>{projectPathDisplayName(path.rootPath)}</h3>
            {path.isPrimary && <span className="pd-chip">主路径</span>}
            <span className="pd-kind-tag">{isGit ? 'Git 工作树' : '非 Git 根'}</span>
          </div>
          <code className="pd-workspace-path">{path.rootPath}</code>
        </div>
        <div className="pd-workspace-side">
          <span className={`pd-status-line ${unavailable ? 'is-amber' : 'is-sage'}`}>
            <i className="pd-status-dot" aria-hidden="true" />
            {unavailable ? '暂不可访问' : '可访问'}
          </span>
          <button
            type="button"
            className="pd-explorer-button"
            aria-label={`在资源管理器中打开 ${path.rootPath}`}
            aria-describedby={unavailable ? warningId : undefined}
            aria-busy={opening || undefined}
            title={unavailable ? '暂不可访问，无法打开资源管理器' : '在资源管理器中打开'}
            disabled={unavailable || opening}
            onClick={() => { void openInExplorer(); }}
          >
            {opening ? (
              <LoaderCircle className="pd-spin" size={14} strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <FolderOpen size={14} strokeWidth={1.75} aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {unavailable && (
        <p className="pd-warning" id={warningId} role="note">
          当前无法访问此路径：
          {path.availabilityIssue
            ? `${path.availabilityIssue.message}（${path.availabilityIssue.code}）`
            : '未提供具体原因。'}
          {isGit
            ? snapshot
              ? ' 以下是上一次成功读取的观察，不代表当前状态。'
              : ' 还没有成功读取过的 Git 观察。'
            : ' 这只是路径可访问性观察，不会改变 Project 的活跃／归档状态。'}
        </p>
      )}

      {openError && (
        <p className="form-message is-error pd-open-error" role="alert">
          {openError}
        </p>
      )}

      {hasGitObservation && snapshot ? (
        <div className="pd-workspace-meta">
          <span className="pd-meta-item">
            <span className="pd-meta-label">当前分支</span>
            <HeadValue head={snapshot.head} />
          </span>
          <span className="pd-meta-item">
            <span className="pd-meta-label">工作区</span>
            <WorkingTreeBadge status={snapshot.workingTree} />
          </span>
          <span className="pd-meta-item">
            <span className="pd-meta-label">最近提交</span>
            <CommitValue commit={snapshot.recentCommit} timeTestId="commit-time" />
          </span>
          <span className="pd-meta-item pd-meta-observed">
            <Clock3 size={13} strokeWidth={1.75} aria-hidden="true" />
            <span>观察于</span>
            <time data-testid="observed-at" dateTime={isoDateTime(snapshot.observedAt)}>
              {localTimestamp(snapshot.observedAt)}
            </time>
          </span>
        </div>
      ) : isGit ? (
        <div className="pd-workspace-meta">
          <span className="pd-meta-note">没有可显示的 Git 观察</span>
          <span className="pd-meta-note">
            当前无法读取此工作副本，因此不会显示或编造分支、提交或 remote。
          </span>
        </div>
      ) : (
        <div className="pd-workspace-meta">
          <span className="pd-meta-note">仅验证目录可访问</span>
          <span className="pd-meta-note">不读取也不编造 Git 数据</span>
        </div>
      )}

      <details className="pd-workspace-details">
        <summary className="pd-details-toggle">
          <ChevronDown className="pd-details-chevron" size={14} strokeWidth={1.75} aria-hidden="true" />
          <span>技术详情</span>
          <span className="pd-details-hint">remote · 路径验证</span>
        </summary>
        <div className="pd-details-body">
          {isGit && snapshot ? (
            <>
              <div className="pd-detail-block">
                <span className="pd-detail-label">观察到的 Git remotes</span>
                <RemotesValue remotes={snapshot.remotes} />
                <p className="pd-boundary-note">
                  remote URL 只是本地观察证据；不会自动创建 ProjectRepo 关联，也不会连接或同步
                  GitHub。可在本页下方显式确认 remote 候选。
                </p>
              </div>
              <p className="pd-boundary-note">
                Git 字段来自本机 Git 的只读命令。无法读取时只显示原因，不会用猜测覆盖上一次成功观察。
              </p>
            </>
          ) : !isGit ? (
            <p className="pd-boundary-note">
              这是一个非 Git 根目录：DevDesk 只验证它是否存在并可访问，不读取、不显示也不编造分支、提交或 remote。
            </p>
          ) : null}

          <dl className="pd-details-times">
            <div>
              <dt>最近扫描</dt>
              <dd>
                {path.lastScannedAt === null ? (
                  '尚未扫描'
                ) : (
                  <time
                    data-testid="path-last-scanned"
                    dateTime={isoDateTime(path.lastScannedAt)}
                  >
                    {localTimestamp(path.lastScannedAt)}
                  </time>
                )}
              </dd>
            </div>
            <div>
              <dt>最近成功验证</dt>
              <dd>
                {path.lastVerifiedAt === null ? (
                  '尚未成功验证'
                ) : (
                  <time
                    data-testid="path-last-verified"
                    dateTime={isoDateTime(path.lastVerifiedAt)}
                  >
                    {localTimestamp(path.lastVerifiedAt)}
                  </time>
                )}
              </dd>
            </div>
          </dl>

          <div className="pd-details-footer">
            <span className="pd-boundary-note">
              移除只解除关联，不会删除 Project 或已有记录，也不会触碰磁盘上的目录。
            </span>
            <Button
              variant="ghost"
              className="pd-danger-quiet"
              aria-label={`移除 ${path.rootPath} 的关联`}
              onClick={onRemove}
            >
              移除关联…
            </Button>
          </div>
        </div>
      </details>
    </section>
  );
}

export function ProjectWorkspaces({
  api,
  project,
  onAdd,
  onShare,
  onRemove,
}: {
  api: DesktopApi;
  project: Project;
  onAdd: () => void;
  onShare: () => void;
  onRemove: (path: ProjectPath) => void;
}) {
  return (
    <section
      className="pd-section pd-workspaces"
      aria-labelledby="project-workspaces-title"
    >
      <div className="pd-section-head">
        <div className="pd-section-title">
          <h2 id="project-workspaces-title">本地工作区</h2>
          {project.paths.length > 0 && (
            <span className="pd-count">{project.paths.length}</span>
          )}
        </div>
        <div className="pd-section-actions">
          <Button
            variant="quiet"
            className="pd-compact-button"
            aria-label="添加路径…"
            onClick={onAdd}
          >
            <Plus size={13} strokeWidth={1.75} aria-hidden="true" />
            添加路径
          </Button>
          <Button
            variant="ghost"
            className="pd-text-button"
            aria-label="共享已登记的路径…"
            onClick={onShare}
          >
            <Share2 size={13} strokeWidth={1.75} aria-hidden="true" />
            共享已登记路径…
          </Button>
        </div>
      </div>
      {project.paths.length === 0 ? (
        <StatePanel
          kind="empty"
          title="这个 Project 暂无关联路径"
          description="Project 与已有历史仍然保留，状态不会被自动修改。可以添加 Git 工作副本根、明确确认一个非 Git 根，或共享其他 Project 已登记的路径。"
        />
      ) : (
        <div className="pd-list-card">
          {project.paths.map((path) => (
            <ProjectPathDetail
              key={path.id}
              api={api}
              projectId={project.id}
              path={path}
              onRemove={() => onRemove(path)}
            />
          ))}
        </div>
      )}
    </section>
  );
}
