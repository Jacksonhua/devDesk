import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  Bot,
  CircleHelp,
  Clock3,
  Folder,
  FolderGit2,
  FolderOpen,
  GitBranch,
  ShieldCheck,
} from 'lucide-react';

import {
  errorMessage,
  tauriApi,
  type ActivityEvent,
  type DesktopApi,
  type Project,
  type ProjectCandidate,
  type ScanLimitHit,
  type ScanLimitKind,
  type ScanResult,
} from '../api';
import { compactTimestamp } from '../overview/overviewFormat';
import { ThemeToggleButton } from '../ThemeToggleButton';
import { useAfterAutoRefresh } from '../autoRefresh';
import { Button, StatePanel, StatusBadge } from '../ui';
import { CommitValue, HeadValue, RemotesValue } from './ProjectEvidence';
import {
  describeWorkingTree,
  isoDateTime,
  localTimestamp,
} from './projectFormat';
import {
  buildProjectCardModel,
  type ProjectCardModel,
  type ProjectCardWorkspaceState,
} from './projectCardModel';
import { ProjectGitHubGuides } from './ProjectGithubGuides';
import {
  useProjectGitHubGuides,
  type ProjectGitHubGuideController,
} from './useProjectGithubGuides';

interface ProjectsPageProps {
  api?: DesktopApi;
}

type ProjectListFilter = 'active' | 'archived' | 'all';

const PROJECT_FILTERS: ReadonlyArray<{ value: ProjectListFilter; label: string }> = [
  { value: 'all', label: '全部项目' },
  { value: 'active', label: '活跃项目' },
  { value: 'archived', label: '已归档' },
];

const WORKSPACE_STATE_CLASS: Record<ProjectCardWorkspaceState, string> = {
  clean: 'is-clean',
  changes: 'is-changes',
  conflict: 'is-conflict',
  unavailable: 'is-unavailable',
  'non-git': 'is-muted',
  'no-snapshot': 'is-muted',
  unknown: 'is-muted',
};

function sortProjects(projects: Project[]): Project[] {
  return [...projects].sort((left, right) => {
    const byName = left.name.localeCompare(right.name, 'en', { sensitivity: 'base' });
    if (byName !== 0) return byName;
    if (left.createdAt !== right.createdAt) return left.createdAt - right.createdAt;
    return left.id.localeCompare(right.id);
  });
}

const SCAN_LIMIT_TITLES: Record<ScanLimitKind, string> = {
  'directory-limit': '达到目录数上限',
  'depth-limit': '达到递归深度上限',
  'worktree-limit': '达到工作副本数量上限',
};

function scanLimitTitle(kind: ScanLimitKind): string {
  return SCAN_LIMIT_TITLES[kind] ?? '扫描范围受限';
}

function scanLimitDetail(hit: ScanLimitHit): string {
  const kind: string = hit.kind;
  switch (kind) {
    case 'directory-limit':
      return `已检查 ${hit.observed} 个目录，达到目录数上限（${hit.limit}）。后面的目录没有继续扫描。可以把扫描目录改得更具体，或分成几个项目文件夹分别扫描。`;
    case 'depth-limit':
      return `扫描到“${hit.directory}”时达到 ${hit.limit} 层递归上限，更深的内容没有继续扫描。可以直接选择更深处的项目文件夹再扫。`;
    case 'worktree-limit':
      return `已找到 ${hit.observed} 个工作副本，达到数量上限（${hit.limit}）。其余目录没有继续扫描。可以把扫描目录拆成几个更具体的文件夹再扫。`;
    default:
      return `已检查 ${hit.observed}，上限为 ${hit.limit}。更具体的范围需要缩小后再扫描。`;
  }
}

const SCAN_WARNING_LABELS: Record<string, string> = {
  'not-a-worktree': '不是有效的 Git 工作副本',
  'worktree-unavailable': '工作副本当前不可访问',
  'directory-unreadable': '目录无法读取',
  'directory-partially-unreadable': '目录中的部分条目无法读取',
  'git-timeout': 'Git 读取超时',
  'git-output-too-large': 'Git 输出过大',
  'git-command-failed': 'Git 读取命令无法运行',
};

function scanWarningLabel(code: string): string {
  return SCAN_WARNING_LABELS[code] ?? '其他扫描提示';
}

type ScanFeedbackTone = 'success' | 'partial' | 'error';

interface ScanFeedback {
  tone: ScanFeedbackTone;
  title: string;
  detail: string;
  at: number;
}

const SCAN_FEEDBACK_STORAGE_KEY = 'devdesk.projects.scanFeedback.v1';

function readStoredScanFeedback(): ScanFeedback | null {
  try {
    const raw = window.localStorage.getItem(SCAN_FEEDBACK_STORAGE_KEY);
    if (raw === null) return null;
    const value = JSON.parse(raw) as Partial<ScanFeedback>;
    if (
      (value.tone === 'success' || value.tone === 'partial' || value.tone === 'error') &&
      typeof value.title === 'string' &&
      typeof value.detail === 'string' &&
      typeof value.at === 'number' &&
      Number.isFinite(value.at)
    ) {
      return {
        tone: value.tone,
        title: value.title,
        detail: value.detail,
        at: value.at,
      };
    }
  } catch {
    // A missing/corrupt/unavailable local store must not block the Projects page.
  }
  return null;
}

function writeStoredScanFeedback(feedback: ScanFeedback | null): void {
  try {
    if (feedback === null) {
      window.localStorage.removeItem(SCAN_FEEDBACK_STORAGE_KEY);
    } else {
      window.localStorage.setItem(SCAN_FEEDBACK_STORAGE_KEY, JSON.stringify(feedback));
    }
  } catch {
    // Persistence is best-effort; the current page still shows the feedback from state.
  }
}

function scanFeedbackFromResult(result: ScanResult): ScanFeedback {
  const warnings = result.warnings.length + result.coverage.warningsOmitted;
  const partial = warnings > 0 || result.coverage.limitHits.length > 0;
  return {
    tone: partial ? 'partial' : 'success',
    title: partial ? '扫描完成，但有提示' : '扫描完成',
    detail: `检查 ${result.coverage.visitedDirectories} 个目录，发现 ${result.candidates.length} 个候选、${result.alreadyConfirmed.length} 个已确认项目；${warnings} 条提示${result.coverage.limitHits.length > 0 ? `，${result.coverage.limitHits.length} 类扫描上限` : ''}。`,
    at: Date.now(),
  };
}

function CandidateCard({
  candidate,
  busy,
  confirming,
  onConfirm,
}: {
  candidate: ProjectCandidate;
  busy: boolean;
  confirming: boolean;
  onConfirm: (candidate: ProjectCandidate) => void;
}) {
  const titleId = `project-candidate-title-${candidate.canonicalPathHash}`;
  return (
    <article className="project-card project-candidate" aria-labelledby={titleId}>
      <header className="project-card-head">
        <div>
          <p className="eyebrow">CANDIDATE PROJECT</p>
          <h3 id={titleId}>{candidate.suggestedName}</h3>
        </div>
        <StatusBadge tone="attention">候选 · 未确认</StatusBadge>
      </header>
      <code className="project-root">{candidate.rootPath}</code>
      <dl className="project-evidence">
        <div>
          <dt>当前分支</dt>
          <dd><HeadValue head={candidate.git.head} /></dd>
        </div>
        <div>
          <dt>工作区状态</dt>
          <dd>{describeWorkingTree(candidate.git.workingTree)}</dd>
        </div>
        <div>
          <dt>最近提交</dt>
          <dd>
            <CommitValue commit={candidate.git.recentCommit} timeTestId="candidate-commit-time" />
          </dd>
        </div>
        <div>
          <dt>最近观察</dt>
          <dd>
            <time
              data-testid="candidate-observed-at"
              dateTime={isoDateTime(candidate.git.observedAt)}
            >
              {localTimestamp(candidate.git.observedAt)}
            </time>
          </dd>
        </div>
      </dl>
      <div className="project-remotes">
        <h4>观察到的 Git remotes</h4>
        <RemotesValue remotes={candidate.git.remotes} />
      </div>
      {candidate.sharedRemoteHints.map((hint) => (
        <p
          key={`${hint.remoteName}-${hint.normalizedUrl}`}
          className="project-hint"
        >
          共享 remote 提示：remote <code>{hint.remoteName}</code> 与其他候选用相同的远端地址（
          <code>{hint.normalizedUrl}</code>）。仅作提示，不会自动合并或关联。
        </p>
      ))}
      <footer className="project-card-footer">
        <p className="project-card-note">
          点击确认前，它只是候选，不会进入已确认项目列表。
        </p>
        <Button disabled={busy} onClick={() => onConfirm(candidate)}>
          {confirming ? '正在确认…' : '确认为 Project'}
        </Button>
      </footer>
    </article>
  );
}

function ConfirmedProjectCard({
  api,
  project,
  projects,
  activityEvents,
  nowMs,
  githubGuides,
  onProjectUpdated,
  agentSessionCount,
}: {
  api: DesktopApi;
  project: Project;
  projects: readonly Project[];
  activityEvents: readonly ActivityEvent[];
  nowMs: number;
  githubGuides: ProjectGitHubGuideController;
  onProjectUpdated: (project: Project) => void;
  agentSessionCount: number | null;
}) {
  const summary: ProjectCardModel = buildProjectCardModel(project, projects, activityEvents);
  const branchTitle =
    summary.workspaceState === 'unavailable'
      ? `上次观察的分支：${summary.branchLabel ?? ''}`
      : `分支：${summary.branchLabel ?? ''}`;

  return (
    <li className="project-tile-item">
      <div className="project-tile">
        <Link
          className="project-tile-link"
          to={`/projects/${project.id}`}
          aria-label={project.name}
          title={`查看 ${project.name} 的详情`}
        >
          <div className="project-tile-top">
            <span className="project-tile-icon" aria-hidden="true">
              {summary.workspaceState === 'non-git' ? (
                <Folder size={19} strokeWidth={1.75} />
              ) : (
                <FolderGit2 size={19} strokeWidth={1.75} />
              )}
            </span>
            <div className="project-tile-body">
              <div className="project-tile-title-row">
                <h2 className="project-tile-title">{project.name}</h2>
                <ArrowRight
                  className="project-tile-arrow"
                  size={15}
                  strokeWidth={1.7}
                  aria-hidden="true"
                />
              </div>
              {summary.description !== null && (
                <p className="project-tile-description">{summary.description}</p>
              )}
              {summary.alias ? (
                <p className="project-tile-note">
                  <span>归档别名</span>
                  <span aria-hidden="true"> · </span>
                  {summary.aliasRootName !== null ? (
                    <span>已合并至「{summary.aliasRootName}」</span>
                  ) : (
                    <span>已合并的归档别名</span>
                  )}
                </p>
              ) : summary.archived ? (
                <p className="project-tile-note">
                  <span>已归档</span>
                  <span aria-hidden="true"> · </span>
                  <span>打开详情可恢复</span>
                </p>
              ) : null}
            </div>
          </div>

          <div className="project-tile-meta">
            {summary.branchLabel !== null && (
              <span className="project-tile-branch" title={branchTitle}>
                <GitBranch size={13} strokeWidth={1.7} aria-hidden="true" />
                <code>{summary.branchLabel}</code>
              </span>
            )}
            <span
              className={`project-tile-workspace ${WORKSPACE_STATE_CLASS[summary.workspaceState]}`}
            >
              <i aria-hidden="true" />
              {summary.workspaceLabel}
            </span>
            {summary.activityAt !== null ? (
              <span
                className="project-tile-activity"
                title={`最近活动：${localTimestamp(summary.activityAt)}`}
              >
                <Clock3 size={12} strokeWidth={1.7} aria-hidden="true" />
                <time
                  dateTime={isoDateTime(summary.activityAt)}
                  aria-label={`最近活动：${localTimestamp(summary.activityAt)}`}
                >
                  {compactTimestamp(summary.activityAt, nowMs)}
                </time>
              </span>
            ) : (
              <span className="project-tile-activity is-empty">暂无活动</span>
            )}
            {agentSessionCount !== null && agentSessionCount > 0 && (
              <span
                className="project-tile-agents"
                title={`已关联 ${agentSessionCount} 个 Agent 会话`}
              >
                <Bot size={12} strokeWidth={1.7} aria-hidden="true" />
                <span>{agentSessionCount} 个会话</span>
              </span>
            )}
          </div>
        </Link>
        <ProjectGitHubGuides
          project={project}
          controller={githubGuides}
          api={api}
          onProjectUpdated={onProjectUpdated}
        />
      </div>
    </li>
  );
}

export default function ProjectsPage({ api = tauriApi }: ProjectsPageProps) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(true);
  const [projectsError, setProjectsError] = useState<string | null>(null);
  const [activityEvents, setActivityEvents] = useState<ActivityEvent[]>([]);
  const [activityError, setActivityError] = useState<string | null>(null);
  const [agentSessionCounts, setAgentSessionCounts] = useState<Record<string, number> | null>(
    null,
  );
  const [agentSessionError, setAgentSessionError] = useState<string | null>(null);
  const [root, setRoot] = useState('');
  const [scanning, setScanning] = useState(false);
  const [pickingDirectory, setPickingDirectory] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [scanResult, setScanResult] = useState<ScanResult | null>(null);
  const [confirmingRoot, setConfirmingRoot] = useState<string | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [scanFeedback, setScanFeedback] = useState<ScanFeedback | null>(() =>
    readStoredScanFeedback(),
  );
  const [filter, setFilter] = useState<ProjectListFilter>('active');
  const projectsRequest = useRef(0);

  async function loadProjects(silent = false) {
    const request = ++projectsRequest.current;
    if (!silent) {
      setProjectsLoading(true);
      setProjectsError(null);
      setActivityError(null);
    }
    void loadAgentSessionCounts();
    void Promise.resolve()
      .then(() => api.listActivityEvents())
      .then(
        (loaded) => {
          if (request === projectsRequest.current) setActivityEvents(loaded);
        },
        (error) => {
          if (request === projectsRequest.current) setActivityError(errorMessage(error));
        },
      );
    try {
      const loaded = await api.listProjects();
      if (request === projectsRequest.current) setProjects(sortProjects(loaded));
    } catch (error) {
      if (request === projectsRequest.current) setProjectsError(errorMessage(error));
    } finally {
      if (request === projectsRequest.current) setProjectsLoading(false);
    }
  }

  async function loadAgentSessionCounts() {
    const request = projectsRequest.current;
    setAgentSessionError(null);
    try {
      const providers = await api.listAgents();
      if (request !== projectsRequest.current) return;
      const counts: Record<string, number> = {};
      for (const provider of providers) {
        for (const session of provider.sessions) {
          if (
            session.projectId !== null &&
            (session.projectAssociation === 'AUTO' || session.projectAssociation === 'USER')
          ) {
            counts[session.projectId] = (counts[session.projectId] ?? 0) + 1;
          }
        }
      }
      setAgentSessionCounts(counts);
    } catch (error) {
      if (request !== projectsRequest.current) return;
      setAgentSessionCounts(null);
      setAgentSessionError(errorMessage(error));
    }
  }

  async function retryActivityRead() {
    const request = projectsRequest.current;
    setActivityError(null);
    try {
      const loaded = await api.listActivityEvents();
      if (request === projectsRequest.current) setActivityEvents(loaded);
    } catch (error) {
      if (request === projectsRequest.current) setActivityError(errorMessage(error));
    }
  }

  useEffect(() => {
    void loadProjects();
    return () => {
      projectsRequest.current += 1;
    };
    // The API object is the IPC boundary for this mount; explicit retry/rescan is available.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    writeStoredScanFeedback(scanFeedback);
  }, [scanFeedback]);

  useAfterAutoRefresh(() => {
    void loadProjects(true);
  });

  async function refreshConfirmedAfterScan() {
    try {
      const loaded = await api.listProjects();
      setProjects(sortProjects(loaded));
      setProjectsError(null);
    } catch (error) {
      // Keep the last confirmed list visible; report that it could not be refreshed.
      setProjectsError(errorMessage(error));
    }
  }

  async function handleScan(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (scanning || pickingDirectory) return;
    const trimmed = root.trim();
    setScanError(null);
    setConfirmError(null);
    setNotice(null);
    if (!trimmed) {
      setScanError('请输入要扫描的目录路径。');
      return;
    }
    setScanFeedback(null);
    setScanning(true);
    setScanResult(null);
    try {
      const result = await api.scanProjectDirectory(trimmed);
      setScanResult(result);
      setScanFeedback(scanFeedbackFromResult(result));
      await refreshConfirmedAfterScan();
    } catch (error) {
      setScanFeedback({
        tone: 'error',
        title: '扫描失败',
        detail: errorMessage(error),
        at: Date.now(),
      });
    } finally {
      setScanning(false);
    }
  }

  async function handleConfirm(candidate: ProjectCandidate) {
    if (confirmingRoot !== null || scanning || pickingDirectory) return;
    setConfirmError(null);
    setNotice(null);
    setConfirmingRoot(candidate.rootPath);
    try {
      const project = await api.confirmProjectCandidate(candidate.rootPath);
      setScanResult((current) =>
        current
          ? {
              ...current,
              candidates: current.candidates
                .filter((item) => item.rootPath !== candidate.rootPath)
                .map((item) => ({ ...item, sharedRemoteHints: [] })),
              alreadyConfirmed: current.alreadyConfirmed.some(
                (item) => item.rootPath === candidate.rootPath,
              )
                ? current.alreadyConfirmed
                : [
                    ...current.alreadyConfirmed,
                    {
                      projectId: project.id,
                      projectName: project.name,
                      rootPath: candidate.rootPath,
                    },
                  ].sort((left, right) => left.rootPath.localeCompare(right.rootPath)),
            }
          : current,
      );
      setProjects((current) =>
        sortProjects([...current.filter((item) => item.id !== project.id), project]),
      );
      setNotice(`已确认 Project「${project.name}」。它已移入已确认项目列表。`);
    } catch (error) {
      setConfirmError(errorMessage(error));
    } finally {
      setConfirmingRoot(null);
    }
  }

  async function handlePickDirectory() {
    if (pickingDirectory || scanning) return;
    setPickingDirectory(true);
    setScanError(null);
    try {
      const selected = await api.pickProjectDirectory();
      if (selected) {
        setRoot(selected);
        setConfirmError(null);
        setNotice(null);
      }
    } catch (error) {
      setScanError(`无法打开目录选择器：${errorMessage(error)}`);
    } finally {
      setPickingDirectory(false);
    }
  }

  function handleFilterKeyDown(
    event: KeyboardEvent<HTMLButtonElement>,
    currentIndex: number,
  ) {
    let targetIndex: number | null = null;
    if (event.key === 'ArrowRight') {
      targetIndex = (currentIndex + 1) % PROJECT_FILTERS.length;
    } else if (event.key === 'ArrowLeft') {
      targetIndex = (currentIndex - 1 + PROJECT_FILTERS.length) % PROJECT_FILTERS.length;
    } else if (event.key === 'Home') {
      targetIndex = 0;
    } else if (event.key === 'End') {
      targetIndex = PROJECT_FILTERS.length - 1;
    }
    if (targetIndex === null) return;
    event.preventDefault();
    const next = PROJECT_FILTERS[targetIndex];
    if (next === undefined) return;
    setFilter(next.value);
    const tabs = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    tabs?.[targetIndex]?.focus();
  }

  const candidates = scanResult?.candidates ?? [];
  const alreadyConfirmed = scanResult?.alreadyConfirmed ?? [];
  const warnings = scanResult?.warnings ?? [];
  const confirmBusy = scanning || pickingDirectory || confirmingRoot !== null;
  const activeProjects = projects.filter((project) => project.status === 'active');
  const archivedProjects = projects.filter((project) => project.status === 'archived');
  const visibleProjects =
    filter === 'active'
      ? activeProjects
      : filter === 'archived'
        ? archivedProjects
        : projects;
  const nowMs = Date.now();
  const githubGuides = useProjectGitHubGuides(api, projects);

  function handleProjectUpdated(updated: Project) {
    setProjects((current) =>
      sortProjects(current.map((project) => (project.id === updated.id ? updated : project))),
    );
  }

  return (
    <div className="page-frame projects-page projects-index-page">
      <header className="projects-index-header">
        <div>
          <h1>Projects</h1>
          <p className="projects-index-description">管理你的本地开发项目。</p>
        </div>
        <div className="projects-index-actions">
          <ThemeToggleButton />
        </div>
      </header>

      <section className="project-discovery" aria-label="发现本地项目">
        <form
          className="project-discovery-form"
          onSubmit={(event) => { void handleScan(event); }}
          aria-describedby="project-scan-hint"
          noValidate
        >
          <label className="project-scan-label" htmlFor="project-scan-root">扫描目录</label>
          <div className="project-scan-field">
            <FolderOpen size={15} strokeWidth={1.75} aria-hidden="true" />
            <input
              id="project-scan-root"
              className="project-scan-input"
              type="text"
              placeholder="例如：D:\\Projects"
              value={root}
              onChange={(event) => { setRoot(event.target.value); }}
              disabled={scanning || pickingDirectory}
              autoComplete="off"
              spellCheck={false}
              aria-describedby="project-scan-hint"
            />
          </div>
          <div className="project-discovery-actions">
            <Button
              variant="ghost"
              className="project-picker-button"
              onClick={() => { void handlePickDirectory(); }}
              disabled={scanning || pickingDirectory}
            >
              <FolderOpen size={15} strokeWidth={1.8} aria-hidden="true" />
              {pickingDirectory ? '正在打开目录…' : '选择目录'}
            </Button>
            <Button
              type="submit"
              className="project-scan-submit"
              disabled={scanning || pickingDirectory}
              aria-label={scanning ? '正在扫描…' : '扫描工作副本'}
            >
              {scanning ? '正在扫描…' : '扫描'}
            </Button>
          </div>
        </form>
        <div className="project-discovery-footer">
          <p id="project-scan-hint" className="project-scan-hint">
            <ShieldCheck size={14} strokeWidth={1.7} aria-hidden="true" />
            <span>只读扫描 Git 元数据，不会修改仓库；候选需由你确认后才会加入项目。</span>
          </p>
          <details className="project-scan-help">
            <summary>
              <CircleHelp size={14} strokeWidth={1.7} aria-hidden="true" />
              扫描说明
            </summary>
            <div className="project-scan-help-panel">
              <strong>关于本地扫描</strong>
              <p>
                DevDesk 会递归查找包含 <code>.git</code> 的工作副本，默认跳过{' '}
                <code>node_modules</code>、<code>build</code>、<code>dist</code>、<code>target</code>{' '}
                等目录和符号链接。只读取 Git 元数据，不修改仓库，也不会自动确认候选。
              </p>
            </div>
          </details>
        </div>
        {scanError && <p className="form-message is-error" role="alert">{scanError}</p>}
      </section>

      {scanFeedback && (
        <section
          className={`project-scan-feedback is-${scanFeedback.tone}`}
          role={scanFeedback.tone === 'error' ? 'alert' : 'status'}
          aria-label="最近扫描结果"
        >
          <div className="project-scan-feedback-copy">
            <strong>{scanFeedback.title}</strong>
            <p>{scanFeedback.detail}</p>
          </div>
          <time dateTime={new Date(scanFeedback.at).toISOString()}>
            {localTimestamp(scanFeedback.at)}
          </time>
        </section>
      )}

      {scanning && (
        <StatePanel
          kind="loading"
          title="正在扫描本地工作副本…"
          description="正在只读检查 Git 工作树、分支、工作区状态、最近提交与 remote。"
        />
      )}

      {scanResult && !scanning && (
          <div className="scan-result">
            <p className="scan-summary">
              扫描完成：检查了 {scanResult.coverage.visitedDirectories} 个目录，发现{' '}
              {candidates.length} 个候选、{alreadyConfirmed.length} 个已确认项目，
              {warnings.length + scanResult.coverage.warningsOmitted} 条提示；按名称跳过{' '}
              {scanResult.coverage.filteredDirectories} 个目录，跳过{' '}
              {scanResult.coverage.skippedLinks} 个符号链接／重解析点。
            </p>
            {scanResult.coverage.limitHits.length > 0 && (
              <section className="scan-limits" aria-labelledby="scan-limits-title">
                <h2 id="scan-limits-title">扫描范围未覆盖全部目录</h2>
                <ul>
                  {scanResult.coverage.limitHits.map((hit) => (
                    <li key={`${hit.kind}:${hit.directory}`}>
                      <strong>{scanLimitTitle(hit.kind)}</strong>
                      <p>{scanLimitDetail(hit)}</p>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {alreadyConfirmed.length > 0 && (
              <p className="scan-existing">
                已有 {alreadyConfirmed.length} 个已确认项目未重复列出：
                {alreadyConfirmed
                  .map((item) => `${item.projectName}（${item.rootPath}）`)
                  .join('、')}
              </p>
            )}
            {(warnings.length > 0 || scanResult.coverage.warningsOmitted > 0) && (
              <section className="scan-warnings" aria-labelledby="scan-warnings-title">
                <h2 id="scan-warnings-title">扫描提示</h2>
                {warnings.length > 0 && (
                  <ul className="scan-warning-list">
                    {warnings.map((warning, index) => (
                      <li key={`${warning.directory}-${warning.code}-${index}`}>
                        <div className="scan-warning-heading">
                          <strong>{scanWarningLabel(warning.code)}</strong>
                          <span className="scan-warning-directory">{warning.directory}</span>
                        </div>
                        <p>{warning.message}</p>
                        <details className="scan-warning-technical">
                          <summary>技术详情</summary>
                          <code>{warning.code}</code>
                        </details>
                      </li>
                    ))}
                  </ul>
                )}
                {scanResult.coverage.warningsOmitted > 0 && (
                  <p className="scan-warnings-more">
                    另有 {scanResult.coverage.warningsOmitted} 条提示未列出（已达到提示记录上限）。
                    目录扫描仍已继续。
                  </p>
                )}
              </section>
            )}

            <section className="project-candidates" aria-labelledby="project-candidates-title">
              <div className="project-section-heading">
                <div>
                  <p className="eyebrow">CANDIDATES</p>
                  <h2 id="project-candidates-title">候选（未确认）</h2>
                </div>
                <span className="project-count">{candidates.length} 个候选</span>
              </div>
              {confirmError && <p className="form-message is-error" role="alert">{confirmError}</p>}
              {notice && <p className="form-message is-saved" role="status">{notice}</p>}
              {candidates.length === 0 ? (
                <StatePanel
                  kind="empty"
                  title="没有待确认的候选"
                  description={
                    alreadyConfirmed.length > 0
                      ? `已确认的 ${alreadyConfirmed.length} 个工作副本没有重复列出；本次扫描没有发现新的 Git 工作副本。`
                      : '这个目录下没有发现包含 .git 的实际 Git 工作副本。可以换一个包含仓库的父目录再扫描。'
                  }
                />
              ) : (
                <div className="project-candidate-list">
                  {candidates.map((candidate) => (
                    <CandidateCard
                      key={candidate.canonicalPathHash}
                      candidate={candidate}
                      busy={confirmBusy}
                      confirming={confirmingRoot === candidate.rootPath}
                      onConfirm={(item) => { void handleConfirm(item); }}
                    />
                  ))}
                </div>
              )}
            </section>
          </div>
      )}

      <section className="project-list-section" aria-labelledby="confirmed-projects-title">
        <h2 id="confirmed-projects-title" className="projects-sr-only">已确认项目</h2>

        <div className="project-tablist" role="tablist" aria-label="筛选项目">
          {PROJECT_FILTERS.map((entry, index) => {
            const count =
              entry.value === 'all'
                ? projects.length
                : entry.value === 'active'
                  ? activeProjects.length
                  : archivedProjects.length;
            const selected = filter === entry.value;
            return (
              <button
                key={entry.value}
                id={`project-filter-${entry.value}`}
                type="button"
                role="tab"
                className="project-filter-tab"
                aria-selected={selected}
                aria-controls="project-filter-panel"
                tabIndex={selected ? 0 : -1}
                onClick={() => setFilter(entry.value)}
                onKeyDown={(event) => handleFilterKeyDown(event, index)}
              >
                {entry.label}{' '}
                <span className="project-filter-count">{count}</span>
              </button>
            );
          })}
        </div>

        {activityError && (
          <div className="project-activity-error" role="alert">
            <p>活动记录读取失败，最近活动暂按最近提交显示：{activityError}</p>
            <Button variant="ghost" onClick={() => { void retryActivityRead(); }}>
              重试活动记录
            </Button>
          </div>
        )}
        {agentSessionError && (
          <div className="project-activity-error" role="alert">
            <p>Agent 会话关联读取失败，项目卡片暂不显示会话标记：{agentSessionError}</p>
            <Button variant="ghost" onClick={() => { void loadAgentSessionCounts(); }}>
              重试会话关联
            </Button>
          </div>
        )}
        {projectsError && projects.length > 0 && (
          <p className="form-message is-error" role="alert">{projectsError}</p>
        )}

        <div
          id="project-filter-panel"
          className="project-filter-panel"
          role="tabpanel"
          aria-labelledby={`project-filter-${filter}`}
        >
          {projectsLoading && projects.length === 0 ? (
            <StatePanel
              kind="loading"
              title="正在读取已确认项目…"
              description="从本地数据库读取已确认的 Project。"
            />
          ) : projectsError && projects.length === 0 ? (
            <StatePanel
              kind="error"
              title="无法读取已确认项目"
              description={projectsError}
              action={<Button variant="quiet" onClick={() => { void loadProjects(); }}>重试</Button>}
            />
          ) : projects.length === 0 ? (
            <StatePanel
              kind="empty"
              title="还没有已确认的 Project"
              description="扫描一个目录查看候选，然后明确确认要添加的工作副本。候选不会自动成为 Project。"
            />
          ) : visibleProjects.length === 0 ? (
            <StatePanel
              kind="empty"
              title={filter === 'archived' ? '没有已归档的 Project' : '还没有活跃的 Project'}
              description={
                filter === 'archived'
                  ? '归档只改变默认列表可见性，不会删除 Project 或任何数据。可切换到“活跃项目”查看现有项目。'
                  : `已归档的 ${archivedProjects.length} 个 Project 仍完整保留；选择“已归档”即可查看并恢复。`
              }
            />
          ) : (
            <ul className="project-tile-grid">
              {visibleProjects.map((project) => (
                <ConfirmedProjectCard
                  key={project.id}
                  api={api}
                  project={project}
                  projects={projects}
                  activityEvents={activityEvents}
                  nowMs={nowMs}
                  githubGuides={githubGuides}
                  onProjectUpdated={handleProjectUpdated}
                  agentSessionCount={agentSessionCounts?.[project.id] ?? null}
                />
              ))}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}
