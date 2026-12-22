import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, ChevronDown, ExternalLink } from 'lucide-react';

import type { GitHubRepositoryProblem, Project, ProjectRepo } from '../api';
import { Button, Modal } from '../ui';
import {
  GITHUB_APP_INSTALL_LABEL,
  GITHUB_APP_INSTALL_URL,
  deriveProjectGitHubGuide,
  isGitHubProjectRepo,
  type GitHubGuideIssue,
  type ProjectGitHubGuide,
} from './projectGithubGuideModel';
import type { ProjectGitHubGuideController } from './useProjectGithubGuides';

/** Small brand glyph; lucide no longer ships brand marks, so this stays a local inline icon. */
export function GitHubMarkIcon({ className = '' }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
    </svg>
  );
}

function GitHubProblemDetails({ problems }: { problems: GitHubRepositoryProblem[] }) {
  if (problems.length === 0) return null;
  return (
    <details className="project-github-problem-details">
      <summary>{problems.length} 条访问问题</summary>
      <ul>
        {problems.map((problem, index) => (
          <li key={`${problem.code}-${problem.installationId ?? 'global'}-${index}`}>
            <span>{problem.message}</span>
            <code>{problem.code}</code>
          </li>
        ))}
      </ul>
    </details>
  );
}

function GitHubIssueDetails({ issue }: { issue: GitHubGuideIssue }) {
  return (
    <details className="project-github-issue-details">
      <summary>查看错误</summary>
      <p>
        {issue.message}
        {issue.code && <code>{issue.code}</code>}
      </p>
    </details>
  );
}

function GitHubGuideIdentity({ fullName }: { fullName: string }) {
  return (
    <div className="project-github-identity">
      <GitHubMarkIcon className="project-github-mark" />
      <span className="project-github-word">GitHub</span>
      <code
        className="project-github-repo"
        title={`github.com/${fullName}`}
      >
        {fullName}
      </code>
    </div>
  );
}

function CandidateSelectionDialog({
  repoId,
  candidates,
  busy,
  error,
  onConfirm,
  onClose,
}: {
  repoId: string;
  candidates: Extract<ProjectGitHubGuide['step'], { kind: 'confirm-candidates' }>['candidates'];
  busy: boolean;
  error: GitHubGuideIssue | null;
  onConfirm: (githubRepositoryId: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const dialogBusy = busy || submitting;

  async function confirm() {
    if (!selectedId || dialogBusy) return;
    setSubmitting(true);
    try {
      const ok = await onConfirm(selectedId);
      if (ok) onClose();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      open
      title="确认匹配 GitHubRepo"
      onClose={() => {
        if (!dialogBusy) onClose();
      }}
    >
      <p className="project-github-dialog-copy">
        remote 与多个已同步的 GitHubRepo 匹配。请选择要确认的一个；确认前不会保存匹配，也不会修改 GitHub。
      </p>
      <fieldset className="project-github-candidates">
        <legend>选择 GitHubRepo</legend>
        {candidates.map((candidate) => (
          <label
            key={candidate.repositoryId}
            className={`project-github-candidate${selectedId === candidate.repositoryId ? ' is-selected' : ''}`}
          >
            <input
              type="radio"
              name={`github-candidate-${repoId}`}
              value={candidate.repositoryId}
              checked={selectedId === candidate.repositoryId}
              disabled={dialogBusy}
              onChange={(event) => { setSelectedId(event.target.value); }}
            />
            <span className="project-github-candidate-body">
              <strong>{candidate.fullName}</strong>
              <span>
                Repository ID {candidate.repositoryId}
                {candidate.private ? ' · 私有' : ''}
                {candidate.archived ? ' · 已归档' : ''}
              </span>
            </span>
          </label>
        ))}
      </fieldset>
      {error && (
        <p className="form-message is-error" role="alert">
          {error.message}
          {error.code && <code>{error.code}</code>}
        </p>
      )}
      <div className="ui-modal-actions">
        <Button variant="ghost" disabled={dialogBusy} onClick={onClose}>
          取消
        </Button>
        <Button disabled={!selectedId || dialogBusy} onClick={() => { void confirm(); }}>
          {dialogBusy ? '正在确认…' : '确认匹配'}
        </Button>
      </div>
    </Modal>
  );
}

function ProjectGitHubGuideRow({
  project,
  guide,
  controller,
}: {
  project: Project;
  guide: ProjectGitHubGuide;
  controller: ProjectGitHubGuideController;
}) {
  const [chooserOpen, setChooserOpen] = useState(false);
  const pending = controller.pending;
  const thisPending =
    pending?.projectId === project.id && pending.repoId === guide.projectRepoId
      ? pending.kind
      : null;
  const busy = pending !== null;
  const error = controller.errorFor(project.id, guide.projectRepoId);
  const step = guide.step;

  const pendingLabel = (normal: string, active: string):
    string => (thisPending ? active : normal);

  let actions;
  switch (step.kind) {
    case 'connect':
    case 'reauthorize':
      actions = (
        <Link
          className="ghost-button project-github-next"
          to="/settings"
          state={{ scrollTo: 'github-connection' }}
        >
          {step.kind === 'reauthorize' ? '重新授权' : '连接 GitHub'}
          <ArrowRight size={12} strokeWidth={1.8} aria-hidden="true" />
        </Link>
      );
      break;
    case 'install-app':
      actions = (
        <>
          <a
            className="ghost-button project-github-next"
            href={GITHUB_APP_INSTALL_URL}
            target="_blank"
            rel="noreferrer"
          >
            {GITHUB_APP_INSTALL_LABEL}
            <ExternalLink size={12} strokeWidth={1.9} aria-hidden="true" />
          </a>
          <Button
            variant="quiet"
            className="project-github-quiet"
            aria-label={
              thisPending === 'refresh-catalog' ? '正在刷新可用仓库' : '刷新可用仓库'
            }
            disabled={busy}
            onClick={() => { void controller.refreshCatalog(project.id, guide.projectRepoId); }}
          >
            {pendingLabel('刷新', '正在刷新…')}
          </Button>
        </>
      );
      break;
    case 'add-to-scope':
      actions = (
        <Button
          variant="ghost"
          className="project-github-next"
          disabled={busy}
          onClick={() => {
            void controller.addToScope(project.id, guide.projectRepoId, step.repositoryId);
          }}
        >
          {pendingLabel('加入同步范围', '正在加入…')}
        </Button>
      );
      break;
    case 'sync-repository':
      actions = (
        <Button
          variant="ghost"
          className="project-github-next"
          disabled={busy}
          onClick={() => {
            void controller.syncRepository(project.id, guide.projectRepoId, step.repositoryId);
          }}
        >
          {pendingLabel('同步仓库信息', '正在同步…')}
        </Button>
      );
      break;
    case 'confirm-candidates':
      actions = (
        <Button
          variant="ghost"
          className="project-github-next"
          disabled={busy}
          onClick={() => {
            if (step.candidates.length === 1) {
              void controller.confirmCandidate(
                project.id,
                guide.projectRepoId,
                step.candidates[0]!.repositoryId,
              );
              return;
            }
            controller.clearError(project.id, guide.projectRepoId);
            setChooserOpen(true);
          }}
        >
          {pendingLabel('确认匹配 GitHubRepo', '正在确认…')}
        </Button>
      );
      break;
    case 'no-candidate':
      actions = (
        <>
          <span className="project-github-short-state">没有匹配的已同步仓库</span>
          <Button
            variant="quiet"
            className="project-github-quiet"
            disabled={busy}
            onClick={() => { void controller.recheck(project.id, guide.projectRepoId); }}
          >
            {pendingLabel('重新检查', '正在检查…')}
          </Button>
        </>
      );
      break;
    case 'matched':
      actions = (
        <Link
          className="quiet-link project-github-detail-link"
          to={`/github/${step.linkedRepo.repositoryId}`}
        >
          查看 GitHubRepo 详情
          <ArrowRight size={12} strokeWidth={1.8} aria-hidden="true" />
        </Link>
      );
      break;
    case 'catalog-error':
      actions = (
        <>
          <span className="project-github-short-state">读取失败</span>
          <Button
            variant="quiet"
            className="project-github-quiet"
            disabled={busy}
            onClick={() => { void controller.refreshCatalog(project.id, guide.projectRepoId); }}
          >
            {pendingLabel('重试', '正在刷新…')}
          </Button>
        </>
      );
      break;
    case 'match-error':
      actions = (
        <>
          <span className="project-github-short-state">匹配状态读取失败</span>
          <Button
            variant="quiet"
            className="project-github-quiet"
            disabled={busy}
            onClick={() => { void controller.recheck(project.id, guide.projectRepoId); }}
          >
            {pendingLabel('重试', '正在检查…')}
          </Button>
        </>
      );
      break;
    default:
      actions = null;
  }

  return (
    <div
      className="project-github-guide"
      role="group"
      data-project-repo-id={guide.projectRepoId}
      data-github-step={step.kind}
      aria-label={`GitHub：${guide.displayFullName}`}
      aria-busy={busy || undefined}
    >
      <GitHubGuideIdentity fullName={guide.displayFullName} />
      <div className="project-github-actions">{actions}</div>
      {step.kind === 'catalog-error' && <GitHubIssueDetails issue={step.error} />}
      {step.kind === 'install-app' && guide.problems.length > 0 && (
        <GitHubProblemDetails problems={guide.problems} />
      )}
      {error && !chooserOpen && (
        <p className="project-github-action-error" role="alert">
          <span>{error.message}</span>
          {error.code && <code>{error.code}</code>}
        </p>
      )}
      {chooserOpen && step.kind === 'confirm-candidates' && step.candidates.length > 1 && (
        <CandidateSelectionDialog
          repoId={guide.projectRepoId}
          candidates={step.candidates}
          busy={busy}
          error={error}
          onConfirm={(githubRepositoryId) =>
            controller.confirmCandidate(
              project.id,
              guide.projectRepoId,
              githubRepositoryId,
            )
          }
          onClose={() => { setChooserOpen(false); }}
        />
      )}
    </div>
  );
}

function GitHubStateRow({
  label,
  issue,
  onRetry,
  retrying,
}: {
  label: string;
  issue?: GitHubGuideIssue | null;
  onRetry?: () => void;
  retrying?: boolean;
}) {
  return (
    <div className="project-github-guide is-state" data-github-step="state">
      <div className="project-github-identity">
        <GitHubMarkIcon className="project-github-mark" />
        <span className="project-github-word">GitHub</span>
      </div>
      <div className="project-github-actions">
        <span className="project-github-short-state">{label}</span>
        {onRetry && (
          <Button
            variant="quiet"
            className="project-github-quiet"
            disabled={retrying}
            onClick={onRetry}
          >
            {retrying ? '正在重试…' : '重试'}
          </Button>
        )}
      </div>
      {issue && <GitHubIssueDetails issue={issue} />}
    </div>
  );
}

/** Renders the Projects-card GitHub footer (nothing at all when no eligible repo exists). */
export function ProjectGitHubGuides({
  project,
  controller,
}: {
  project: Project;
  controller: ProjectGitHubGuideController;
}) {
  const githubRepos: ProjectRepo[] = project.repos.filter(isGitHubProjectRepo);
  if (githubRepos.length === 0) return null;
  const state = controller.state;

  if (state.status === 'idle' || state.status === 'loading') {
    return <GitHubStateRow label="检查中…" />;
  }
  if (state.status === 'error') {
    return (
      <GitHubStateRow
        label="检查失败"
        issue={state.error}
        onRetry={() => { void controller.reload(); }}
      />
    );
  }

  const guides = githubRepos
    .map((repo) => deriveProjectGitHubGuide(repo, project.id, state.data))
    .filter((guide): guide is ProjectGitHubGuide => guide !== null);

  if (guides.length === 0) return null;
  if (guides.length === 1) {
    return (
      <ProjectGitHubGuideRow
        project={project}
        guide={guides[0]!}
        controller={controller}
      />
    );
  }

  const unresolved = guides.filter((guide) => guide.step.kind !== 'matched').length;
  return (
    <details className="project-github-multi">
      <summary>
        <GitHubMarkIcon className="project-github-mark" />
        <span className="project-github-word">GitHub</span>
        <span className="project-github-multi-count">{guides.length} 个仓库</span>
        {unresolved > 0 && (
          <span className="project-github-multi-pending">{unresolved} 个待处理</span>
        )}
        <ChevronDown className="project-github-multi-chevron" size={14} aria-hidden="true" />
      </summary>
      <div className="project-github-multi-body">
        {guides.map((guide) => (
          <ProjectGitHubGuideRow
            key={guide.projectRepoId}
            project={project}
            guide={guide}
            controller={controller}
          />
        ))}
      </div>
    </details>
  );
}
