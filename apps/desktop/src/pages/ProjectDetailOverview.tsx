import type { ReactNode } from 'react';
import { Activity, CircleAlert, Clock3, FolderGit2, GitBranch, GitPullRequest } from 'lucide-react';

import type { Project } from '../api';
import {
  summarizeActivity,
  summarizeGit,
  summarizeGithub,
  summarizeWorkspaces,
  type ProjectActivityState,
  type ProjectGithubMatchesState,
} from './projectDetailModel';
function StatusLine({
  tone,
  children,
}: {
  tone: 'sage' | 'amber' | 'muted';
  children: ReactNode;
}) {
  return (
    <span className={`pd-status-line is-${tone}`}>
      <i className="pd-status-dot" aria-hidden="true" />
      {children}
    </span>
  );
}

export function ProjectDetailOverview({
  project,
  githubState,
  activityState,
}: {
  project: Project;
  githubState: ProjectGithubMatchesState;
  activityState: ProjectActivityState;
}) {
  const workspaces = summarizeWorkspaces(project);
  const git = summarizeGit(project);
  const activity =
    activityState.kind === 'ready' ? summarizeActivity(activityState.events) : null;
  const github =
    githubState.kind === 'ready' ? summarizeGithub(project, githubState.matches) : null;
  const remoteCandidateCount = project.repoCandidates.filter(
    (candidate) => !candidate.confirmed,
  ).length;

  const workspaceMain =
    workspaces.gitWorktrees > 0
      ? `${workspaces.gitWorktrees} 个工作副本`
      : workspaces.nonGitRoots > 0
        ? `${workspaces.nonGitRoots} 个非 Git 根`
        : '尚未添加路径';
  const workspaceSide =
    workspaces.totalPaths > 0 ? `${workspaces.totalPaths} 个路径` : '暂无路径';

  let githubSide = '未关联';
  let githubMain = '尚未关联 GitHub 仓库';
  let githubTone: 'sage' | 'amber' | 'muted' = 'muted';
  const githubSubs: ReactNode[] = [];
  if (project.repos.length === 0) {
    if (remoteCandidateCount > 0) {
      githubSubs.push(
        <StatusLine tone="amber" key="remote-candidate">
          {remoteCandidateCount} 个 remote 候选待确认
        </StatusLine>,
      );
    } else {
      githubSubs.push(<span key="no-repos">尚无 ProjectRepo 关联</span>);
    }
  } else if (githubState.kind === 'loading') {
    githubSide = '读取中…';
    githubMain = '正在核对 GitHub 关联…';
    githubSubs.push(<span key="loading">已登记 {project.repos.length} 个 ProjectRepo</span>);
  } else if (githubState.kind === 'error') {
    githubSide = '状态未知';
    githubMain = 'GitHub 关联状态未知';
    githubTone = 'amber';
    githubSubs.push(<span key="error">GitHubRepo 匹配读取失败</span>);
  } else if (github && github.linkedRepositoryCount > 0) {
    githubSide = '已确认';
    githubTone = 'sage';
    githubMain = `${github.linkedRepositoryCount} 个已关联仓库`;
    if (github.publicCount > 0) githubSubs.push(<span key="public">Public {github.publicCount}</span>);
    if (github.privateCount > 0) {
      githubSubs.push(<span key="private">Private {github.privateCount}</span>);
    }
    if (github.pendingProjectRepoCount > 0) {
      githubSubs.push(
        <StatusLine tone="amber" key="pending-repo">
          {github.pendingProjectRepoCount} 个 ProjectRepo 待确认
        </StatusLine>,
      );
    }
    if (github.remoteCandidateCount > 0) {
      githubSubs.push(
        <StatusLine tone="amber" key="remote">
          {github.remoteCandidateCount} 个 remote 候选待确认
        </StatusLine>,
      );
    }
  } else if (github) {
    githubMain = '尚未匹配 GitHubRepo';
    githubSubs.push(<span key="registered">已登记 {project.repos.length} 个 ProjectRepo</span>);
    if (github.pendingGithubMatchCount > 0) {
      githubSubs.push(
        <StatusLine tone="amber" key="match-candidate">
          {github.pendingGithubMatchCount} 个 GitHub 候选待确认
        </StatusLine>,
      );
    }
    if (github.remoteCandidateCount > 0) {
      githubSubs.push(
        <StatusLine tone="amber" key="pending-remote">
          {github.remoteCandidateCount} 个 remote 候选待确认
        </StatusLine>,
      );
    }
  }

  let activitySide = '读取中…';
  let activityMain: ReactNode = '正在读取活动…';
  let activityEmpty = false;
  const activitySubs: ReactNode[] = [];
  if (activityState.kind === 'error') {
    activitySide = '读取失败';
    activityMain = '活动暂不可用';
    activitySubs.push(<span key="activity-error">下方活动动态可重试</span>);
  } else if (activityState.kind === 'ready' && activity) {
    if (activity.count === 0) {
      activitySide = '0 条';
      activityMain = '暂无活动';
      activityEmpty = true;
      activitySubs.push(<span key="activity-empty">当前 Project 及其别名暂无事件</span>);
    } else {
      activitySide = `共 ${activity.count} 条`;
      activityMain = activity.kindLabel || '最近活动';
      if (activity.headline !== null) {
        activitySubs.push(
          <div className="pd-ov-commit" key="activity-headline">
            <span className="pd-ov-subject" title={activity.headline}>{activity.headline}</span>
          </div>,
        );
      }
      activitySubs.push(
        <div className="pd-ov-sub" key="activity-time">
          {activity.timeKnown ? (
            <span className="pd-mono-time">{activity.timeLabel}</span>
          ) : (
            <StatusLine tone="amber">{activity.timeLabel}</StatusLine>
          )}
        </div>,
      );
    }
  }

  return (
    <section className="pd-section pd-overview" aria-labelledby="project-overview-title" data-testid="project-overview">
      <div className="pd-section-head">
        <div className="pd-section-title">
          <h2 id="project-overview-title">项目概览</h2>
        </div>
      </div>
      <div className="pd-overview-grid">
        <article className="pd-overview-card" data-overview="workspace">
          <div className="pd-ov-head">
            <span className="pd-ov-label">
              <span className="pd-ov-icon"><FolderGit2 size={14} strokeWidth={1.75} aria-hidden="true" /></span>
              本地工作区
            </span>
            <span className="pd-ov-side">{workspaceSide}</span>
          </div>
          <div className={`pd-ov-main${workspaces.totalPaths === 0 ? ' is-muted' : ''}`}>{workspaceMain}</div>
          {workspaces.totalPaths === 0 ? (
            <div className="pd-ov-sub">添加路径后开始观察本地工作区</div>
          ) : workspaces.unavailablePaths > 0 ? (
            <div className="pd-ov-sub">
              <StatusLine tone="amber">
                {workspaces.availablePaths} 个可访问 · {workspaces.unavailablePaths} 个暂不可访问
              </StatusLine>
            </div>
          ) : (
            <div className="pd-ov-sub">
              <StatusLine tone="sage">全部可访问</StatusLine>
              {workspaces.gitWorktrees > 0 && workspaces.nonGitRoots > 0 && (
                <>
                  <span className="pd-ov-sep">·</span>
                  <span>另有 {workspaces.nonGitRoots} 个非 Git 根</span>
                </>
              )}
            </div>
          )}
        </article>

        <article className="pd-overview-card" data-overview="git">
          <div className="pd-ov-head">
            <span className="pd-ov-label">
              <span className="pd-ov-icon"><GitBranch size={14} strokeWidth={1.75} aria-hidden="true" /></span>
              Git
            </span>
            <span className="pd-ov-side">
              {git.selectedPath !== null
                ? '主工作副本'
                : git.totalGitWorktrees > 0
                  ? `${git.totalGitWorktrees} 个 Git 路径`
                  : '无 Git 路径'}
            </span>
          </div>
          {git.selectedPath !== null && git.branchLabel !== null ? (
            <>
              <div className="pd-ov-main is-branch">
                <GitBranch size={16} strokeWidth={1.75} aria-hidden="true" />
                {git.branchLabel}
              </div>
              <div className="pd-ov-sub">
                {git.clean ? (
                  <StatusLine tone="sage">干净</StatusLine>
                ) : (
                  <>
                    <StatusLine tone="amber">有未提交变更</StatusLine>
                    {git.workingTreeSummary && git.workingTreeSummary !== '状态待确认' && (
                      <>
                        <span className="pd-ov-sep">·</span>
                        <span>{git.workingTreeSummary}</span>
                      </>
                    )}
                  </>
                )}
              </div>
              {git.recentCommit !== null ? (
                <div className="pd-ov-commit">
                  <code>{git.recentCommit.hash.slice(0, 7)}</code>
                  <span className="pd-ov-subject" title={git.recentCommit.subject}>
                    {git.recentCommit.subject}
                  </span>
                </div>
              ) : (
                <div className="pd-ov-commit">
                  <span className="pd-ov-muted">尚无提交</span>
                </div>
              )}
            </>
          ) : (
            <>
              <div className="pd-ov-main is-muted">
                {git.totalGitWorktrees > 0 ? '暂无可用 Git 观察' : '暂无 Git 工作副本'}
              </div>
              <div className="pd-ov-sub">
                {git.totalGitWorktrees > 0
                  ? `${git.totalGitWorktrees} 个 Git 路径暂不可访问或尚无成功观察`
                  : workspaces.nonGitRoots > 0
                    ? '仅登记了非 Git 根目录'
                    : '添加 Git 工作副本后显示分支与提交'}
              </div>
            </>
          )}
        </article>

        <article className="pd-overview-card" data-overview="github">
          <div className="pd-ov-head">
            <span className="pd-ov-label">
              <span className="pd-ov-icon"><GitPullRequest size={14} strokeWidth={1.75} aria-hidden="true" /></span>
              GitHub
            </span>
            <span className={`pd-ov-side${githubTone === 'sage' ? ' is-sage' : githubTone === 'amber' ? ' is-amber' : ''}`}>
              {githubTone !== 'muted' && <i className="pd-status-dot" aria-hidden="true" />}
              {githubSide}
            </span>
          </div>
          <div className={`pd-ov-main${githubState.kind === 'loading' && project.repos.length > 0 ? ' is-muted' : ''}${githubState.kind === 'error' ? ' is-amber' : ''}`}>
            {githubMain}
          </div>
          <div className="pd-ov-sub pd-ov-multiline">
            {githubSubs.map((item, index) => (
              <span className="pd-ov-subitem" key={index}>
                {index > 0 && <span className="pd-ov-sep">·</span>}
                {item}
              </span>
            ))}
          </div>
        </article>

        <article className="pd-overview-card" data-overview="activity">
          <div className="pd-ov-head">
            <span className="pd-ov-label">
              <span className="pd-ov-icon"><Activity size={14} strokeWidth={1.75} aria-hidden="true" /></span>
              最近活动
            </span>
            <span className="pd-ov-side">{activitySide}</span>
          </div>
          <div className={`pd-ov-main${activityEmpty || activityState.kind !== 'ready' ? ' is-muted' : ''}`}>
            {activityState.kind === 'loading' && <Clock3 size={16} strokeWidth={1.75} aria-hidden="true" />}
            {activityState.kind === 'error' && <CircleAlert size={16} strokeWidth={1.75} aria-hidden="true" />}
            {activityMain}
          </div>
          {activitySubs.length > 0 && <div className="pd-ov-sub pd-ov-multiline">{activitySubs}</div>}
        </article>
      </div>
    </section>
  );
}
