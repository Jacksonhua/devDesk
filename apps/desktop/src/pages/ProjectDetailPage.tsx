import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ChevronLeft,
  Clock3,
  GitPullRequest,
  MoreHorizontal,
  RefreshCw,
} from 'lucide-react';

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
import { Button, StatePanel, StatusBadge } from '../ui';
import { useAfterAutoRefresh } from '../autoRefresh';
import { isReusableForPageEntry } from '../pageEntryReuse';
import {
  githubAssociationLabel,
  latestLocalObservation,
  observationLabel,
  summarizeGithub,
  type ProjectActivityState,
  type ProjectGithubMatchesState,
} from './projectDetailModel';
import { localTimestamp } from './projectFormat';
import {
  AddPathModal,
  ArchiveProjectModal,
  RemovePathModal,
  SharePathModal,
} from './ProjectLifecycleModals';
import { ProjectDetailOverview } from './ProjectDetailOverview';
import { ProjectWorkspaces } from './ProjectWorkspaces';
import { ProjectRepoAssociations } from './ProjectRepoSection';
import { ProjectActivityHistory } from './ProjectActivityHistory';
import { ProjectAgentSessions } from './ProjectAgentSessions';
import { MergeProjectModal, SplitProjectModal } from './ProjectGroupingModals';
import { resolveProjectAlias } from './projectAlias';
import { useProjectGithubWorkItems } from './useProjectGithubWorkItems';
import './projectDetail.css';

interface ProjectDetailPageProps {
  api?: DesktopApi;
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
  const [githubMatchesState, setGithubMatchesState] = useState<ProjectGithubMatchesState>({
    kind: 'loading',
  });
  const [activityState, setActivityState] = useState<ProjectActivityState>({ kind: 'loading' });
  const requestRef = useRef(0);
  const refreshAttemptRef = useRef(0);
  const activeRouteProjectIdRef = useRef(projectId);
  activeRouteProjectIdRef.current = projectId;
  const displayedProjectIdRef = useRef<string | null>(null);
  displayedProjectIdRef.current = project?.id ?? null;
  const moreMenuRef = useRef<HTMLDetailsElement>(null);

  const linkedRepositoryIdsKey =
    project !== null && githubMatchesState.kind === 'ready'
      ? summarizeGithub(project, githubMatchesState.matches).linkedRepositoryIds.join('|')
      : '';
  const { state: repoWorkItems, reload: reloadRepoWorkItems } = useProjectGithubWorkItems(
    api,
    project?.id ?? '',
    linkedRepositoryIdsKey,
  );

  async function loadProject() {
    const request = ++requestRef.current;
    // Entering (or switching) a Project starts one automatic local observation. Any older
    // observation attempt must not update this newer page.
    refreshAttemptRef.current += 1;
    setLoading(true);
    setRefreshing(false);
    setRefreshError(null);
    setLoadError(null);
    setAliasProjects([]);
    setGithubMatchesState({ kind: 'loading' });
    setActivityState({ kind: 'loading' });
    try {
      const loaded = await api.getProject(projectId);
      if (request !== requestRef.current) return;
      let observed = loaded;
      let observationError: string | null = null;
      const reuseEntryObservation = isReusableForPageEntry(
        loaded.paths.map((path) => path.lastVerifiedAt),
      );
      if (!reuseEntryObservation) {
        try {
          // Same local-only read as the manual "刷新观察" action: re-observes this Project's
          // local Git paths. It does not sync GitHub data or re-run repository matching.
          // Data verified within the page-entry reuse window is shown as-is instead.
          observed = await api.refreshProject(projectId);
        } catch (error) {
          if (request !== requestRef.current) return;
          observationError = errorMessage(error);
        }
      }
      if (request !== requestRef.current) return;
      setProject(observed);
      setRefreshError(observationError);
      setNotice(null);
      setArchiveOpen(false);
      setRemovingPath(null);
      setAddOpen(false);
      setShareOpen(false);
      setMergeOpen(false);
      setSplitOpen(false);
    } catch (error) {
      if (request !== requestRef.current) return;
      setProject(null);
      setLoadError(errorMessage(error));
    } finally {
      if (request === requestRef.current) setLoading(false);
    }
  }

  async function reloadProjectSilently() {
    if (loading) return;
    const request = requestRef.current;
    try {
      const loaded = await api.getProject(projectId);
      if (request !== requestRef.current) return;
      setProject(loaded);
      setLoadError(null);
    } catch {
      // Keep the last successful detail visible; an explicit retry is still available.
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

  useAfterAutoRefresh(() => {
    void reloadProjectSilently();
  });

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

  useEffect(() => {
    const closeOutside = (event: PointerEvent) => {
      const menu = moreMenuRef.current;
      if (menu?.open && event.target instanceof Node && !menu.contains(event.target)) {
        menu.open = false;
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && moreMenuRef.current?.open) {
        moreMenuRef.current.open = false;
      }
    };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, []);

  function closeMoreMenu() {
    if (moreMenuRef.current) moreMenuRef.current.open = false;
  }

  async function refresh() {
    if (refreshing || loading) return;
    const request = requestRef.current;
    const attempt = ++refreshAttemptRef.current;
    setRefreshing(true);
    setRefreshError(null);
    setNotice(null);
    try {
      const updated = await api.refreshProject(projectId);
      if (request !== requestRef.current || attempt !== refreshAttemptRef.current) return;
      setProject(updated);
      setNotice('已刷新 Git 观察。');
    } catch (error) {
      if (request !== requestRef.current || attempt !== refreshAttemptRef.current) return;
      // Keep the previously loaded confirmed details visible and report the failed refresh.
      setRefreshError(errorMessage(error));
    } finally {
      if (request === requestRef.current && attempt === refreshAttemptRef.current) {
        setRefreshing(false);
      }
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

  function openArchiveDialog() {
    closeMoreMenu();
    setArchiveError(null);
    setArchiveOpen(true);
  }

  const backLink = (
    <Link className="pd-back-link" to="/projects" aria-label="返回 Projects">
      <ChevronLeft size={15} strokeWidth={1.75} aria-hidden="true" />
      <span>Projects</span>
    </Link>
  );

  if (loading) {
    return (
      <div className="page-frame projects-page project-detail-page pd-page">
        {backLink}
        <StatePanel
          kind="loading"
          title="正在读取 Project…"
          description="正在读取 Project 和本地 Git 观察与路径状态。"
        />
      </div>
    );
  }

  if (loadError || !project) {
    return (
      <div className="page-frame projects-page project-detail-page pd-page">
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
  const observation = latestLocalObservation(project);
  const hasDescription = project.description !== null && project.description.trim() !== '';
  const githubLabel = githubAssociationLabel(project, githubMatchesState);
  const githubTone =
    githubMatchesState.kind === 'error'
      ? 'is-amber'
      : project.repos.length > 0 && githubMatchesState.kind === 'ready'
        ? summarizeGithub(project, githubMatchesState.matches).linkedRepositoryCount > 0
          ? 'is-sage'
          : 'is-amber'
        : githubLabel.includes('候选') || githubLabel.includes('核对') || githubLabel.includes('未知')
          ? 'is-amber'
          : 'is-muted';

  return (
    <div className="page-frame projects-page project-detail-page pd-page">
      {backLink}
      <header className="pd-header">
        <div className="pd-header-main">
          <div className="pd-title-row">
            <h1>{project.name}</h1>
            <span className="pd-status-inline">
              <span
                className={`pd-status-visible${project.status === 'active' ? ' is-sage' : ''}`}
                aria-hidden="true"
              >
                <i className="pd-status-dot" aria-hidden="true" />
                {project.status === 'active' ? '活跃' : '已归档'}
              </span>
              <span className="pd-sr-only">
                {project.status === 'active' ? '已确认 · ACTIVE' : '已确认 · ARCHIVED'}
              </span>
            </span>
          </div>
          <p className={`pd-description${hasDescription ? '' : ' is-empty'}`}>
            {hasDescription ? project.description : '暂无项目描述'}
          </p>
          <div className="pd-header-meta">
            <span className="pd-meta-item">
              <Clock3 size={13} strokeWidth={1.75} aria-hidden="true" />
              <span>{observationLabel(observation.kind)}</span>
              {observation.at !== null && (
                <span className="pd-mono-time">{localTimestamp(observation.at)}</span>
              )}
            </span>
            <a
              className="pd-meta-item pd-meta-link"
              href="#project-github-section"
              onClick={(event) => {
                // HashRouter owns the location hash for routes; a bare hash anchor
                // would replace the current route and hit the catch-all redirect.
                event.preventDefault();
                document
                  .getElementById('project-github-section')
                  ?.scrollIntoView?.({ block: 'start' });
              }}
            >
              <GitPullRequest size={13} strokeWidth={1.75} aria-hidden="true" />
              <span className={`pd-status-line ${githubTone}`}>
                <i className="pd-status-dot" aria-hidden="true" />
                {githubLabel}
              </span>
            </a>
          </div>
        </div>
        <div className="pd-header-side">
          <div className="pd-actions">
            <Button
              variant="primary"
              className="pd-primary-button"
              disabled={refreshing}
              onClick={() => { void refresh(); }}
            >
              <RefreshCw
                className={refreshing ? 'pd-spin' : undefined}
                size={14}
                strokeWidth={1.75}
                aria-hidden="true"
              />
              {refreshing ? '正在刷新…' : '刷新观察'}
            </Button>
            {!isAlias && (
              <details className="pd-more-menu" ref={moreMenuRef}>
                <summary className="pd-icon-button pd-more-trigger" aria-label="更多操作">
                  <MoreHorizontal size={17} strokeWidth={1.75} aria-hidden="true" />
                </summary>
                <div className="pd-more-menu-body">
                  {isActiveRoot && (
                    <>
                      <button
                        type="button"
                        className="pd-menu-item"
                        onClick={() => {
                          closeMoreMenu();
                          setMergeOpen(true);
                        }}
                      >
                        合并 Project…
                      </button>
                      <button
                        type="button"
                        className="pd-menu-item"
                        onClick={() => {
                          closeMoreMenu();
                          setSplitOpen(true);
                        }}
                      >
                        拆分…
                      </button>
                      <div className="pd-menu-separator" />
                    </>
                  )}
                  {project.status === 'active' ? (
                    <button
                      type="button"
                      className="pd-menu-item"
                      aria-label="归档 Project"
                      onClick={openArchiveDialog}
                    >
                      归档 Project…
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="pd-menu-item"
                      onClick={openArchiveDialog}
                    >
                      恢复为活跃 Project
                    </button>
                  )}
                </div>
              </details>
            )}
          </div>
          <div className="pd-actions-note">仅读取本地 Git · 不请求 GitHub</div>
        </div>
      </header>

      {isAlias ? (
        <div className="pd-notice pd-alias-note" role="note">
          <StatusBadge tone="attention">归档别名</StatusBadge>
          <p>
            此 Project 已合并至「{aliasTargetName}」；它作为归档别名保留，关联与当前工作项已转入保留者，历史归因仍保留。
          </p>
          {aliasRoot !== null ? (
            <Link className="pd-alias-keeper-link" to={`/projects/${aliasRoot.id}`}>
              前往保留者「{aliasRoot.name}」
            </Link>
          ) : (
            <span className="pd-alias-fallback">
              无法解析保留者链接（合并指向：{project.mergedIntoProjectId}）
            </span>
          )}
        </div>
      ) : project.status === 'archived' ? (
        <p className="pd-notice pd-archived-note" role="note">
          此 Project 已归档：默认列表隐藏，路径、观察与历史仍完整保留。可在上方恢复为活跃。
        </p>
      ) : null}

      {notice && <p className="form-message is-saved pd-flash" role="status">{notice}</p>}
      {refreshing && (
        <p className="pd-refresh-progress" role="status">
          正在刷新本地观察… 页面当前显示的是上次成功观察。
        </p>
      )}
      {refreshError && (
        <div className="form-message is-error pd-flash pd-refresh-error" role="alert">
          <span>{refreshError}</span>
          <button
            type="button"
            className="pd-refresh-retry"
            aria-label="重试刷新观察"
            onClick={() => { void refresh(); }}
          >
            重试
          </button>
        </div>
      )}

      <ProjectDetailOverview
        project={project}
        githubState={githubMatchesState}
        activityState={activityState}
      />

      <ProjectWorkspaces
        api={api}
        project={project}
        onAdd={() => setAddOpen(true)}
        onShare={() => setShareOpen(true)}
        onRemove={(path) => {
          setRemoveError(null);
          setRemovingPath(path);
        }}
      />

      <ProjectAgentSessions api={api} projectId={project.id} />

      <ProjectRepoAssociations
        project={project}
        api={api}
        onProjectUpdated={setProject}
        onMatchesStateChange={setGithubMatchesState}
        workItems={repoWorkItems}
        onRetryWorkItems={reloadRepoWorkItems}
      />

      <ProjectActivityHistory
        project={project}
        api={api}
        refreshKey={historyReload}
        onStateChange={setActivityState}
      />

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
