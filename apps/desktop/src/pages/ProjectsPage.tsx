import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { FolderOpen } from 'lucide-react';

import {
  errorMessage,
  tauriApi,
  type DesktopApi,
  type Project,
  type ProjectCandidate,
  type ScanLimitHit,
  type ScanLimitKind,
  type ScanResult,
} from '../api';
import { Button, PageHeader, SelectField, StatePanel, StatusBadge, TextField } from '../ui';
import { CommitValue, HeadValue, RemotesValue } from './ProjectEvidence';
import {
  describeHead,
  describeWorkingTree,
  isoDateTime,
  localTimestamp,
} from './projectFormat';
import { resolveProjectAlias } from './projectAlias';

interface ProjectsPageProps {
  api?: DesktopApi;
}

type ProjectListFilter = 'active' | 'archived' | 'all';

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
  project,
  projects,
}: {
  project: Project;
  projects: readonly Project[];
}) {
  const archived = project.status === 'archived';
  const alias = project.mergedIntoProjectId !== null;
  const aliasResolution = alias ? resolveProjectAlias(projects, project.id) : null;
  const aliasRootName =
    aliasResolution?.state === 'resolved' ? aliasResolution.root.name : null;
  return (
    <div className="project-card project-confirmed-card">
      <header className="project-card-head">
        <div>
          <p className="eyebrow">CONFIRMED PROJECT</p>
          <h3>
            <Link className="project-name-link" to={`/projects/${project.id}`}>
              {project.name}
            </Link>
          </h3>
        </div>
        <StatusBadge tone={alias ? 'attention' : archived ? 'neutral' : 'success'}>
          {alias ? '归档别名' : archived ? '已归档' : '已确认'}
        </StatusBadge>
      </header>
      {alias && (
        <p className="project-alias-summary">
          {aliasRootName !== null
            ? `已合并至「${aliasRootName}」`
            : '已合并的归档别名'}
        </p>
      )}
      {project.paths.map((path) => (
        <div className="project-path-summary" key={path.id}>
          <code className="project-root">{path.rootPath}</code>
          <div className="project-path-meta">
            <StatusBadge tone={path.kind === 'git' ? 'info' : 'neutral'}>
              {path.kind === 'git' ? 'Git 工作树' : '非 Git 根'}
            </StatusBadge>
            <StatusBadge tone={path.availability === 'available' ? 'success' : 'attention'}>
              {path.availability === 'available' ? '可访问' : '暂不可访问'}
            </StatusBadge>
            {path.kind === 'nonGit' ? (
              <span>非 Git 根目录 · 无 Git 观察</span>
            ) : path.snapshot ? (
              <span>
                {describeHead(path.snapshot.head)}
                {path.snapshot.workingTree.clean ? ' · 干净' : ' · 有未提交变更'}
              </span>
            ) : (
              <span>尚无 Git 观察</span>
            )}
            {path.lastScannedAt !== null && (
              <span>
                最近扫描{' '}
                <time dateTime={isoDateTime(path.lastScannedAt)}>
                  {localTimestamp(path.lastScannedAt)}
                </time>
              </span>
            )}
          </div>
        </div>
      ))}
      <footer className="project-card-footer">
        <span className="project-card-note">
          {alias
            ? '此 Project 作为归档别名保留；原始历史归因仍保留。 '
            : archived && '已归档项目默认隐藏；打开详情可恢复。 '}
          已确认于{' '}
          <time dateTime={isoDateTime(project.createdAt)}>{localTimestamp(project.createdAt)}</time>
        </span>
        <Link
          className="quiet-link"
          to={`/projects/${project.id}`}
          aria-label={`查看 ${project.name} 的详情`}
        >
          查看详情 →
        </Link>
      </footer>
    </div>
  );
}

export default function ProjectsPage({ api = tauriApi }: ProjectsPageProps) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(true);
  const [projectsError, setProjectsError] = useState<string | null>(null);
  const [root, setRoot] = useState('');
  const [scanning, setScanning] = useState(false);
  const [pickingDirectory, setPickingDirectory] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [scanResult, setScanResult] = useState<ScanResult | null>(null);
  const [confirmingRoot, setConfirmingRoot] = useState<string | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [filter, setFilter] = useState<ProjectListFilter>('active');
  const projectsRequest = useRef(0);

  async function loadProjects() {
    const request = ++projectsRequest.current;
    setProjectsLoading(true);
    setProjectsError(null);
    try {
      const loaded = await api.listProjects();
      if (request === projectsRequest.current) setProjects(sortProjects(loaded));
    } catch (error) {
      if (request === projectsRequest.current) setProjectsError(errorMessage(error));
    } finally {
      if (request === projectsRequest.current) setProjectsLoading(false);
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
    setScanning(true);
    setScanResult(null);
    try {
      const result = await api.scanProjectDirectory(trimmed);
      setScanResult(result);
      await refreshConfirmedAfterScan();
    } catch (error) {
      setScanError(errorMessage(error));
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

  return (
    <div className="page-frame projects-page">
      <PageHeader
        eyebrow="WORKSPACE / PROJECTS"
        title="Projects"
        description="管理已确认的本地工作流容器。先扫描目录查看候选，再由你明确确认要添加的 Git 工作副本。"
      />

      <section className="panel project-scan-panel" aria-labelledby="project-scan-title">
        <div className="panel-heading">
          <div>
            <p className="eyebrow">LOCAL DISCOVERY</p>
            <h2 id="project-scan-title">扫描本地工作副本</h2>
          </div>
        </div>
        <p className="panel-copy">
          DevDesk 递归查找实际包含 <code>.git</code> 的工作副本，并跳过{' '}
          <code>node_modules</code>、<code>build</code>、<code>dist</code>、<code>target</code>{' '}
          等常见依赖／构建目录和符号链接。只读取 Git 元数据；扫描不会创建 Project，也不会修改仓库。
        </p>
        <form
          className="project-scan-form"
          onSubmit={(event) => { void handleScan(event); }}
          aria-describedby="project-scan-hint"
          noValidate
        >
          <TextField
            label="扫描目录"
            id="project-scan-root"
            placeholder="例如：D:\\Projects"
            value={root}
            onChange={(event) => { setRoot(event.target.value); }}
            disabled={scanning || pickingDirectory}
            autoComplete="off"
            spellCheck={false}
            aria-describedby="project-scan-hint"
          />
          <div className="project-scan-actions">
            <Button
              variant="ghost"
              className="project-picker-button"
              onClick={() => { void handlePickDirectory(); }}
              disabled={scanning || pickingDirectory}
            >
              <FolderOpen size={15} strokeWidth={1.8} aria-hidden="true" />
              {pickingDirectory ? '正在打开目录…' : '选择目录'}
            </Button>
            <Button type="submit" disabled={scanning || pickingDirectory}>
              {scanning ? '正在扫描…' : '扫描工作副本'}
            </Button>
          </div>
        </form>
        <p id="project-scan-hint" className="project-scan-hint">
          输入本机目录的完整路径，或点击“选择目录”打开资源管理器。DevDesk 只读其中的 Git
          元数据，不会修改仓库，也不会自动确认候选；默认跳过常见依赖／构建目录和符号链接。
        </p>
        {scanError && <p className="form-message is-error" role="alert">{scanError}</p>}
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
      </section>

      <section className="project-confirmed" aria-labelledby="confirmed-projects-title">
        <div className="project-section-heading project-list-heading">
          <div>
            <p className="eyebrow">CONFIRMED</p>
            <h2 id="confirmed-projects-title">已确认项目</h2>
          </div>
          <SelectField
            label="显示项目"
            id="project-list-filter"
            className="project-list-filter"
            value={filter}
            onChange={(event) => setFilter(event.target.value as ProjectListFilter)}
          >
            <option value="active">活跃项目（{activeProjects.length}）</option>
            <option value="archived">已归档（{archivedProjects.length}）</option>
            <option value="all">全部（{projects.length}）</option>
          </SelectField>
        </div>
        <p className="project-list-hint">
          默认仅显示活跃（ACTIVE）项目。已归档项目保留全部数据，可在“显示项目”中查看并恢复。
        </p>
        {projectsError && projects.length > 0 && (
          <p className="form-message is-error" role="alert">{projectsError}</p>
        )}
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
                ? '归档只改变默认列表可见性，不会删除 Project 或任何数据。可在“显示项目”中切换回活跃项目。'
                : `已归档的 ${archivedProjects.length} 个 Project 仍完整保留；在“显示项目”中选择“已归档”即可查看并恢复。`
            }
          />
        ) : (
          <ul className="project-list">
            {visibleProjects.map((project) => (
              <li key={project.id} className="project-list-item">
                <ConfirmedProjectCard project={project} projects={projects} />
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
