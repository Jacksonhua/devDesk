import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';

import { errorMessage, tauriApi, type DesktopApi, type Project, type ProjectPath } from '../api';
import { Button, PageHeader, StatePanel, StatusBadge } from '../ui';
import { CommitValue, HeadValue, RemotesValue, WorkingTreeBadge } from './ProjectEvidence';
import { isoDateTime, localTimestamp } from './projectFormat';

interface ProjectDetailPageProps {
  api?: DesktopApi;
}

function ProjectPathDetail({ path }: { path: ProjectPath }) {
  const titleId = `project-path-title-${path.id}`;
  const unavailable = path.availability !== 'available';
  return (
    <section
      className={`panel project-path-detail${unavailable ? ' is-unavailable' : ''}`}
      aria-labelledby={titleId}
    >
      <header className="project-path-head">
        <div>
          <p className="eyebrow">PROJECT PATH</p>
          <h2 id={titleId}>工作副本根</h2>
        </div>
        <StatusBadge tone={unavailable ? 'attention' : 'success'}>
          {unavailable ? '暂不可访问' : '可访问'}
        </StatusBadge>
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
          当前无法读取此工作副本：
          {path.availabilityIssue
            ? `${path.availabilityIssue.message}（${path.availabilityIssue.code}）`
            : '未提供具体原因。'}
          {path.snapshot
            ? ' 以下是上一次成功读取的观察，不代表当前状态。'
            : ' 还没有成功读取过的 Git 观察。'}
        </p>
      )}

      {path.snapshot ? (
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
              remote URL 只是本地观察证据；本版本不会据此创建 ProjectRepo 关联，也不会连接或同步
              GitHub。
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
  const [refreshNotice, setRefreshNotice] = useState<string | null>(null);
  const requestRef = useRef(0);

  async function loadProject() {
    const request = ++requestRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const loaded = await api.getProject(projectId);
      if (request === requestRef.current) {
        setProject(loaded);
        setRefreshError(null);
        setRefreshNotice(null);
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

  async function refresh() {
    if (refreshing) return;
    setRefreshing(true);
    setRefreshError(null);
    setRefreshNotice(null);
    try {
      const updated = await api.refreshProject(projectId);
      setProject(updated);
      setRefreshNotice('已刷新 Git 观察。');
    } catch (error) {
      // Keep the previously loaded confirmed details visible and report the failed refresh.
      setRefreshError(errorMessage(error));
    } finally {
      setRefreshing(false);
    }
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

  return (
    <div className="page-frame projects-page project-detail-page">
      {backLink}
      <PageHeader
        eyebrow="WORKSPACE / PROJECTS / PROJECT"
        title={project.name}
        description="用户已确认的工作流容器。下面的 Git 字段来自最近一次真实的本地只读观察。"
        actions={(
          <Button variant="quiet" disabled={refreshing} onClick={() => { void refresh(); }}>
            {refreshing ? '正在刷新…' : '刷新观察'}
          </Button>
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
      {refreshNotice && <p className="form-message is-saved" role="status">{refreshNotice}</p>}
      {refreshError && <p className="form-message is-error" role="alert">{refreshError}</p>}
      <div className="project-paths">
        {project.paths.map((path) => (
          <ProjectPathDetail key={path.id} path={path} />
        ))}
      </div>
      <p className="project-boundary-note">
        这些字段来自本机 Git 的只读命令；无法读取时只显示原因，不会编造、也不会用猜测覆盖上一次成功观察。
        DevDesk 不会修改你的仓库。
      </p>
    </div>
  );
}
