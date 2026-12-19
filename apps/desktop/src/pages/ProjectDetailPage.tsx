import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';

import {
  errorMessage,
  tauriApi,
  type AddProjectPathResult,
  type DesktopApi,
  type Project,
  type ProjectMergeOutcome,
  type ProjectPath,
  type ProjectPathKind,
  type ProjectSplitOutcome,
} from '../api';
import { Button, PageHeader, StatePanel, StatusBadge } from '../ui';
import { CommitValue, HeadValue, RemotesValue, WorkingTreeBadge } from './ProjectEvidence';
import { isoDateTime, localTimestamp } from './projectFormat';
import {
  AddPathModal,
  ArchiveProjectModal,
  RemovePathModal,
  SharePathModal,
} from './ProjectLifecycleModals';
import { ProjectRepoAssociations } from './ProjectRepoSection';
import { ProjectActivityHistory } from './ProjectActivityHistory';
import { MergeProjectModal, SplitProjectModal } from './ProjectGroupingModals';
import { resolveProjectAlias } from './projectAlias';

interface ProjectDetailPageProps {
  api?: DesktopApi;
}

function ProjectPathDetail({ path, onRemove }: { path: ProjectPath; onRemove: () => void }) {
  const titleId = `project-path-title-${path.id}`;
  const unavailable = path.availability !== 'available';
  const isGit = path.kind === 'git';
  return (
    <section
      className={`panel project-path-detail${unavailable ? ' is-unavailable' : ''}`}
      aria-labelledby={titleId}
    >
      <header className="project-path-head">
        <div>
          <p className="eyebrow">PROJECT PATH</p>
          <h2 id={titleId}>{isGit ? '工作副本根' : '非 Git 根目录'}</h2>
        </div>
        <div className="project-path-badges">
          <StatusBadge tone={isGit ? 'info' : 'neutral'}>
            {isGit ? 'Git 工作树' : '非 Git 根'}
          </StatusBadge>
          {path.isPrimary && <StatusBadge tone="neutral">主路径</StatusBadge>}
          <StatusBadge tone={unavailable ? 'attention' : 'success'}>
            {unavailable ? '暂不可访问' : '可访问'}
          </StatusBadge>
        </div>
      </header>
      <code className="project-root project-root-large">{path.rootPath}</code>
      <dl className="project-times">
        <div>
          <dt>最近扫描</dt>
          <dd>
            {path.lastScannedAt === null ? (
              '尚未扫描'
            ) : (
              <time data-testid="path-last-scanned" dateTime={isoDateTime(path.lastScannedAt)}>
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
              <time data-testid="path-last-verified" dateTime={isoDateTime(path.lastVerifiedAt)}>
                {localTimestamp(path.lastVerifiedAt)}
              </time>
            )}
          </dd>
        </div>
      </dl>

      {unavailable && (
        <p className="path-unavailable-note" role="note">
          当前无法访问此路径：
          {path.availabilityIssue
            ? `${path.availabilityIssue.message}（${path.availabilityIssue.code}）`
            : '未提供具体原因。'}
          {isGit
            ? path.snapshot
              ? ' 以下是上一次成功读取的观察，不代表当前状态。'
              : ' 还没有成功读取过的 Git 观察。'
            : ' 这只是路径可访问性观察，不会改变 Project 的活跃／归档状态。'}
        </p>
      )}

      {!isGit ? (
        <p className="project-non-git-note">
          这是一个非 Git 根目录：DevDesk 只验证它是否存在并可访问，不读取、不显示也不编造分支、提交或 remote。
        </p>
      ) : path.snapshot ? (
        <>
          <dl className="project-evidence">
            <div>
              <dt>当前分支</dt>
              <dd><HeadValue head={path.snapshot.head} /></dd>
            </div>
            <div>
              <dt>工作区状态</dt>
              <dd><WorkingTreeBadge status={path.snapshot.workingTree} /></dd>
            </div>
            <div>
              <dt>最近提交</dt>
              <dd><CommitValue commit={path.snapshot.recentCommit} timeTestId="commit-time" /></dd>
            </div>
            <div>
              <dt>观察时间</dt>
              <dd>
                <time data-testid="observed-at" dateTime={isoDateTime(path.snapshot.observedAt)}>
                  {localTimestamp(path.snapshot.observedAt)}
                </time>
              </dd>
            </div>
          </dl>
          <div className="project-remotes">
            <h3>观察到的 Git remotes</h3>
            <RemotesValue remotes={path.snapshot.remotes} />
            <p className="project-boundary-note">
              remote URL 只是本地观察证据；不会自动创建 ProjectRepo 关联，也不会连接或同步
              GitHub。可在本页下方显式确认 remote 候选。
            </p>
          </div>
        </>
      ) : (
        <StatePanel
          kind="unavailable"
          title="没有可显示的 Git 观察"
          description="当前无法读取此工作副本，因此不会显示或编造分支、提交或 remote。"
        />
      )}
      <footer className="project-path-footer">
        <span className="project-card-note">
          移除只解除关联，不会删除 Project 或已有记录，也不会触碰磁盘上的目录。
        </span>
        <Button
          variant="ghost"
          aria-label={`移除 ${path.rootPath} 的关联`}
          onClick={onRemove}
        >
          移除关联…
        </Button>
      </footer>
    </section>
  );
}

export default function ProjectDetailPage({ api = tauriApi }: ProjectDetailPageProps) {
  const params = useParams<{ projectId: string }>();
  const projectId = params.projectId ?? '';
  const [project, setProject] = useState<Project | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [archivePending, setArchivePending] = useState(false);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [removingPath, setRemovingPath] = useState<ProjectPath | null>(null);
  const [removePending, setRemovePending] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [splitOpen, setSplitOpen] = useState(false);
  const [historyReload, setHistoryReload] = useState(0);
  const [aliasProjects, setAliasProjects] = useState<Project[]>([]);
  const requestRef = useRef(0);
  const activeRouteProjectIdRef = useRef(projectId);
  activeRouteProjectIdRef.current = projectId;
  const displayedProjectIdRef = useRef<string | null>(null);
  displayedProjectIdRef.current = project?.id ?? null;

  async function loadProject() {
    const request = ++requestRef.current;
    setLoading(true);
    setLoadError(null);
    setAliasProjects([]);
    try {
      const loaded = await api.getProject(projectId);
      if (request === requestRef.current) {
        setProject(loaded);
        setRefreshError(null);
        setNotice(null);
        setArchiveOpen(false);
        setRemovingPath(null);
        setAddOpen(false);
        setShareOpen(false);
        setMergeOpen(false);
        setSplitOpen(false);
      }
    } catch (error) {
      if (request === requestRef.current) {
        setProject(null);
        setLoadError(errorMessage(error));
      }
    } finally {
      if (request === requestRef.current) setLoading(false);
    }
  }

  useEffect(() => {
    void loadProject();
    return () => {
      requestRef.current += 1;
    };
    // Re-run only when the route's Project id changes; `api` is the fixed IPC boundary.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  useEffect(() => {
    if (!project || project.mergedIntoProjectId === null) {
      setAliasProjects([]);
      return undefined;
    }
    let active = true;
    void api
      .listProjects()
      .then((loaded) => {
        if (!active) return;
        const resolved = resolveProjectAlias(loaded, project.id);
        if (resolved.state === 'resolved' && resolved.rootId !== project.id) {
          setAliasProjects(loaded);
          return;
        }
        // Keep a freshly returned merge outcome visible if a re-read is stale, but still show
        // a resolvable chain whenever the real Project list has caught up.
        setAliasProjects((current) => {
          const currentResolved = resolveProjectAlias(current, project.id);
          return currentResolved.state === 'resolved' && currentResolved.rootId !== project.id
            ? current
            : loaded;
        });
      })
      .catch(() => {
        if (!active) return;
        setAliasProjects((current) => {
          const currentResolved = resolveProjectAlias(current, project.id);
          return currentResolved.state === 'resolved' && currentResolved.rootId !== project.id
            ? current
            : [];
        });
      });
    return () => {
      active = false;
    };
  }, [project?.id, project?.mergedIntoProjectId, api]);

  async function refresh() {
    if (refreshing) return;
    setRefreshing(true);
    setRefreshError(null);
    setNotice(null);
    try {
      const updated = await api.refreshProject(projectId);
      setProject(updated);
      setNotice('已刷新 Git 观察。');
    } catch (error) {
      // Keep the previously loaded confirmed details visible and report the failed refresh.
      setRefreshError(errorMessage(error));
    } finally {
      setRefreshing(false);
    }
  }

  async function confirmArchiveToggle() {
    if (!project || archivePending) return;
    const archiving = project.status === 'active';
    setArchivePending(true);
    setArchiveError(null);
    try {
      const updated = await api.setProjectArchived(project.id, archiving);
      setProject(updated);
      setArchiveOpen(false);
      setNotice(
        archiving
          ? `已归档 Project「${updated.name}」。默认列表已隐藏，可在“已归档”筛选中查看并恢复。`
          : `已恢复 Project「${updated.name}」为活跃。`,
      );
    } catch (error) {
      setArchiveError(errorMessage(error));
    } finally {
      setArchivePending(false);
    }
  }

  async function confirmRemovePath() {
    if (!project || !removingPath || removePending) return;
    setRemovePending(true);
    setRemoveError(null);
    try {
      const updated = await api.removeProjectPath(project.id, removingPath.id);
      setProject(updated);
      setRemovingPath(null);
      setNotice('已移除 ProjectPath 关联。Project、其他路径与已有记录仍保留。');
    } catch (error) {
      setRemoveError(errorMessage(error));
    } finally {
      setRemovePending(false);
    }
  }

  function handlePathAdded(result: AddProjectPathResult, kind: ProjectPathKind) {
    setProject(result.project);
    setAddOpen(false);
    setNotice(
      result.added
        ? `已添加并确认路径（${kind === 'git' ? 'Git 根' : '非 Git 根'}）。Project「${result.project.name}」已更新。`
        : `这个根路径已属于 Project「${result.project.name}」，未重复添加；已更新观察。`,
    );
  }

  function handleShared(result: AddProjectPathResult) {
    setProject(result.project);
    setShareOpen(false);
    setNotice(
      result.added
        ? `已把已登记的路径共享到 Project「${result.project.name}」。`
        : `Project「${result.project.name}」已经登记了这个根路径，未重复添加。`,
    );
  }

  function handleMerged(outcome: ProjectMergeOutcome) {
    // Defense in depth against a stale modal callback: only the currently routed and loaded
    // Project may accept a grouping outcome.
    if (
      outcome.source.id !== activeRouteProjectIdRef.current ||
      displayedProjectIdRef.current !== outcome.source.id
    ) {
      return;
    }
    setAliasProjects((current) => [
      outcome.source,
      outcome.keeper,
      ...current.filter(
        (candidate) => candidate.id !== outcome.source.id && candidate.id !== outcome.keeper.id,
      ),
    ]);
    setProject(outcome.source);
    setMergeOpen(false);
    setNotice(
      `已合并到「${outcome.keeper.name}」；被合并 Project 保留为归档别名。` +
        `移动 ${outcome.movedPaths} 个路径、去重 ${outcome.deduplicatedPaths} 个路径；` +
        `移动 ${outcome.movedRepos} 个仓库关联、去重 ${outcome.deduplicatedRepos} 个仓库关联；` +
        `迁移 ${outcome.movedTasks} 个 Task。`,
    );
    setHistoryReload((value) => value + 1);
  }

  function handleSplit(outcome: ProjectSplitOutcome, restoredAlias: boolean) {
    if (
      outcome.source.id !== activeRouteProjectIdRef.current ||
      displayedProjectIdRef.current !== outcome.source.id
    ) {
      return;
    }
    setProject(outcome.source);
    setSplitOpen(false);
    setNotice(
      `已移动 ${outcome.movedPaths} 个路径、${outcome.movedRepos} 个仓库关联、` +
        `${outcome.movedTasks} 个 Task 到「${outcome.target.name}」` +
        `${restoredAlias ? '；别名已恢复为活跃 Project。' : '。'}`,
    );
    setHistoryReload((value) => value + 1);
  }

  const backLink = (
    <Link className="ui-link-button project-back-link" to="/projects">
      ← 返回 Projects
    </Link>
  );

  if (loading) {
    return (
      <div className="page-frame projects-page project-detail-page">
        {backLink}
        <StatePanel
          kind="loading"
          title="正在读取 Project…"
          description="从本地数据库读取已确认的 Project 与最近一次 Git 观察。"
        />
      </div>
    );
  }

  if (loadError || !project) {
    return (
      <div className="page-frame projects-page project-detail-page">
        {backLink}
        <StatePanel
          kind="error"
          title="无法读取 Project"
          description={loadError ?? '找不到这个已确认的 Project。'}
          action={<Button onClick={() => { void loadProject(); }}>重试</Button>}
        />
      </div>
    );
  }

  const isAlias = project.mergedIntoProjectId !== null;
  const isActiveRoot = project.status === 'active' && !isAlias;
  const aliasResolution = isAlias ? resolveProjectAlias(aliasProjects, project.id) : null;
  const aliasRoot = aliasResolution?.state === 'resolved' ? aliasResolution.root : null;
  const aliasTargetName = aliasRoot?.name ?? project.mergedIntoProjectId ?? project.id;

  return (
    <div className="page-frame projects-page project-detail-page">
      {backLink}
      <PageHeader
        eyebrow="WORKSPACE / PROJECTS / PROJECT"
        title={project.name}
        description="用户已确认的工作流容器。下面的 Git 字段来自最近一次真实的本地只读观察。"
        actions={(
          <>
            <Button variant="quiet" disabled={refreshing} onClick={() => { void refresh(); }}>
              {refreshing ? '正在刷新…' : '刷新观察'}
            </Button>
            {isActiveRoot && (
              <>
                <Button
                  variant="quiet"
                  onClick={() => setMergeOpen(true)}
                >
                  合并 Project…
                </Button>
                <Button
                  variant="quiet"
                  onClick={() => setSplitOpen(true)}
                >
                  拆分…
                </Button>
              </>
            )}
            {!isAlias && (
              <Button
                variant="ghost"
                onClick={() => {
                  setArchiveError(null);
                  setArchiveOpen(true);
                }}
              >
                {project.status === 'active' ? '归档 Project' : '恢复为活跃 Project'}
              </Button>
            )}
          </>
        )}
      />
      <div className="project-detail-meta">
        <StatusBadge tone={project.status === 'active' ? 'success' : 'neutral'}>
          {project.status === 'active' ? '已确认 · ACTIVE' : '已确认 · ARCHIVED'}
        </StatusBadge>
        <span>
          确认时间{' '}
          <time dateTime={isoDateTime(project.createdAt)}>{localTimestamp(project.createdAt)}</time>
        </span>
      </div>
      {isAlias ? (
        <div className="project-alias-banner" role="note">
          <StatusBadge tone="attention">归档别名</StatusBadge>
          <p>
            此 Project 已合并至「{aliasTargetName}」；它作为归档别名保留，关联与当前工作项已转入保留者，历史归因仍保留。
          </p>
          {aliasRoot !== null ? (
            <Link className="project-alias-keeper-link" to={`/projects/${aliasRoot.id}`}>
              前往保留者「{aliasRoot.name}」
            </Link>
          ) : (
            <span className="project-alias-fallback">
              无法解析保留者链接（合并指向：{project.mergedIntoProjectId}）
            </span>
          )}
        </div>
      ) : project.status === 'archived' && (
        <p className="project-archived-note" role="note">
          此 Project 已归档：默认列表隐藏，路径、观察与历史仍完整保留。可在上方恢复为活跃。
        </p>
      )}
      {notice && <p className="form-message is-saved" role="status">{notice}</p>}
      {refreshError && <p className="form-message is-error" role="alert">{refreshError}</p>}
      <section className="panel project-path-actions" aria-labelledby="project-path-actions-title">
        <div className="panel-heading">
          <div>
            <p className="eyebrow">PATHS &amp; SHARING</p>
            <h2 id="project-path-actions-title">管理路径</h2>
          </div>
        </div>
        <p className="panel-copy">
          路径是这个 Project 的显式关联。Git 根只读解析并登记工作树顶层；非 Git
          根只在你明确确认后登记。共享只新增这个 Project 的关联，不会移动原关联或修改磁盘上的目录。
        </p>
        <div className="project-detail-actions">
          <Button onClick={() => setAddOpen(true)}>添加路径…</Button>
          <Button variant="ghost" onClick={() => setShareOpen(true)}>共享已登记的路径…</Button>
        </div>
      </section>
      <div className="project-paths">
        {project.paths.length === 0 ? (
          <StatePanel
            kind="empty"
            title="这个 Project 暂无关联路径"
            description="Project 与已有历史仍然保留，状态不会被自动修改。可以添加 Git 工作副本根、明确确认一个非 Git 根，或共享其他 Project 已登记的路径。"
          />
        ) : (
          project.paths.map((path) => (
            <ProjectPathDetail
              key={path.id}
              path={path}
              onRemove={() => {
                setRemoveError(null);
                setRemovingPath(path);
              }}
            />
          ))
        )}
      </div>
      <p className="project-boundary-note">
        Git 字段来自本机 Git 的只读命令；非 Git 根只验证目录可访问性，不读取也不编造 Git
        数据。无法读取时只显示原因，不会用猜测覆盖上一次成功观察。DevDesk 不会修改你的仓库。
      </p>

      <ProjectRepoAssociations project={project} api={api} onProjectUpdated={setProject} />

      <ProjectActivityHistory project={project} api={api} refreshKey={historyReload} />

      <MergeProjectModal
        project={project}
        open={mergeOpen && isActiveRoot}
        api={api}
        onClose={() => setMergeOpen(false)}
        onMerged={handleMerged}
      />
      <SplitProjectModal
        project={project}
        open={splitOpen && isActiveRoot}
        api={api}
        onClose={() => setSplitOpen(false)}
        onSplit={handleSplit}
      />

      <ArchiveProjectModal
        project={project}
        open={archiveOpen}
        pending={archivePending}
        error={archiveError}
        onClose={() => {
          if (archivePending) return;
          setArchiveOpen(false);
          setArchiveError(null);
        }}
        onConfirm={() => { void confirmArchiveToggle(); }}
      />
      <RemovePathModal
        project={project}
        path={removingPath}
        pending={removePending}
        error={removeError}
        onClose={() => {
          if (removePending) return;
          setRemovingPath(null);
          setRemoveError(null);
        }}
        onConfirm={() => { void confirmRemovePath(); }}
      />
      <AddPathModal
        project={project}
        open={addOpen}
        api={api}
        onClose={() => setAddOpen(false)}
        onDone={handlePathAdded}
      />
      <SharePathModal
        project={project}
        open={shareOpen}
        api={api}
        onClose={() => setShareOpen(false)}
        onDone={handleShared}
      />
    </div>
  );
}
