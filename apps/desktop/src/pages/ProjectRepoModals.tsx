import { useEffect, useState, type FormEvent } from 'react';

import {
  errorMessage,
  type ConfirmProjectRepoResult,
  type DesktopApi,
  type Project,
  type ProjectRepo,
  type ProjectRepoCandidate,
  type RemoteLocatorKind,
} from '../api';
import { Button, Modal, SelectField, StatusBadge, TextField } from '../ui';
import { isoDateTime, localTimestamp } from './projectFormat';

const EMPTY_LOCATOR_ERROR = '请输入或选择一个 remote 地址。';

/**
 * Identity of one ProjectRepo mutation started by the section. The section captures a
 * monotonic epoch at start; responses carrying an older epoch are stale and are not allowed
 * to overwrite newer Project/matches state.
 */
export interface ProjectMutationTicket {
  run: number;
  epoch: number;
  projectId: string;
}

/** Display label for the candidate family; also part of distinguishing UI labels. */
export const LOCATOR_KIND_LABEL: Record<RemoteLocatorKind, string> = {
  network: '网络地址',
  local: '本地路径',
  generic: '原始地址',
};

interface ObservedOption {
  url: string;
  label: string;
}

/**
 * Every distinct raw remote URL observed in the Project's current Git snapshots. These
 * are evidence only: choosing one just fills the editable locator field. Unavailable
 * paths keep their last successful snapshot and are labelled as such.
 */
function observedLocatorOptions(project: Project): ObservedOption[] {
  const options: ObservedOption[] = [];
  for (const path of project.paths) {
    if (path.kind !== 'git' || !path.snapshot) continue;
    for (const remote of path.snapshot.remotes) {
      if (options.some((option) => option.url === remote.url)) continue;
      const stale =
        path.availability !== 'available' ? '（上次成功观察 · 路径当前不可访问）' : '';
      options.push({
        url: remote.url,
        label: `${remote.url} · remote ${remote.name} · ${path.rootPath}${stale}`,
      });
    }
  }
  return options;
}

function EvidenceSummary({ candidate }: { candidate: ProjectRepoCandidate }) {
  return (
    <ul className="project-repo-evidence-list project-modal-evidence">
      {candidate.evidence.map((evidence) => (
        <li key={`${evidence.projectPathId}:${evidence.remoteName}:${evidence.observedUrl}`}>
          <div className="project-repo-evidence-row">
            <span className="project-repo-remote-name">remote {evidence.remoteName}</span>
            <code>{evidence.observedUrl}</code>
            {evidence.redacted && (
              <span className="project-redacted-note">（已移除 URL 中的凭据）</span>
            )}
          </div>
          <div className="project-repo-evidence-meta">
            <span>
              来源路径 <code>{evidence.rootPath}</code>
            </span>
            <span>
              最后成功观察{' '}
              <time dateTime={isoDateTime(evidence.observedAt)}>
                {localTimestamp(evidence.observedAt)}
              </time>
            </span>
            {!evidence.pathAvailable && (
              <StatusBadge tone="attention">上次成功观察 · 路径当前不可访问</StatusBadge>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

/**
 * Explicit confirmation of ONE observed candidate. Nothing is written before the user
 * presses the confirm button; the only write is the internal ProjectRepo association.
 */
export function ConfirmRepoModal({
  project,
  candidate,
  api,
  onClose,
  onDone,
  onMutationStart,
  onMutationEnd,
  disabled = false,
  guide = false,
}: {
  project: Project;
  candidate: ProjectRepoCandidate | null;
  api: DesktopApi;
  onClose: () => void;
  onDone: (result: ConfirmProjectRepoResult, ticket: ProjectMutationTicket) => void;
  onMutationStart: () => ProjectMutationTicket;
  onMutationEnd: () => void;
  disabled?: boolean;
  /** Projects-card guide copy: the same evidence and internal write, in user language. */
  guide?: boolean;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const candidateKey = candidate
    ? `${candidate.locatorKind}:${candidate.normalizedLocator}`
    : null;

  useEffect(() => {
    setPending(false);
    setError(null);
  }, [candidateKey]);

  if (!candidate) return null;

  async function confirm() {
    if (pending || disabled || !candidate) return;
    setPending(true);
    setError(null);
    const ticket = onMutationStart();
    try {
      const result = await api.confirmProjectRepo(
        project.id,
        candidate.locatorKind,
        candidate.normalizedLocator,
      );
      onDone(result, ticket);
    } catch (confirmError) {
      setError(errorMessage(confirmError));
    } finally {
      setPending(false);
      onMutationEnd();
    }
  }

  return (
    <Modal
      open
      title={guide ? '确认关联这个 GitHub 地址？' : '确认 ProjectRepo 关联？'}
      onClose={() => {
        if (!pending) onClose();
      }}
    >
      {guide ? (
        <>
          <p>
            这是 DevDesk 从本地 Git remote 读到的 GitHub 地址。确认后只会在 DevDesk 中把项目和这个
            GitHub 地址关联起来，不会访问、同步或修改 GitHub。
          </p>
          <p>确认前它只是一个候选；请核对以下 remote 证据：</p>
        </>
      ) : (
        <>
          <p>
            本地观察到的 remote URL 只是证据。确认只会创建 DevDesk 内部的 ProjectRepo 关联，不会访问、同步或修改任何远程仓库，也不会修改
            Project 的名称、状态、ProjectPath 或 Git remote 配置；只会写入这条关联并更新关联与 Project 的 updated_at 时间记录。
          </p>
          <p>
            将确认以下规范化候选地址（它是用户确认的当前显示地址，不是稳定的外部仓库身份）：
          </p>
        </>
      )}
      <div className="project-repo-badges">
        <StatusBadge tone="neutral">{LOCATOR_KIND_LABEL[candidate.locatorKind]}</StatusBadge>
      </div>
      <code className="project-root">{candidate.normalizedLocator}</code>
      <EvidenceSummary candidate={candidate} />
      {error && (
        <p className="form-message is-error" role="alert">
          {error}
        </p>
      )}
      <div className="ui-modal-actions">
        <Button variant="ghost" disabled={pending} onClick={onClose}>
          取消
        </Button>
        <Button disabled={pending || disabled} onClick={() => { void confirm(); }}>
          {pending ? '正在确认…' : guide ? '确认关联' : '确认 ProjectRepo 关联'}
        </Button>
      </div>
    </Modal>
  );
}

/**
 * Explicit correction of one association's confirmed locator. The row id (and created_at)
 * is kept. The user may pick an observed raw remote URL or edit the locator by hand; the
 * backend sanitizes it and uses normalization only for the per-Project duplicate check.
 */
export function CorrectRepoModal({
  project,
  repo,
  api,
  onClose,
  onDone,
  onMutationStart,
  onMutationEnd,
  disabled = false,
}: {
  project: Project;
  repo: ProjectRepo | null;
  api: DesktopApi;
  onClose: () => void;
  onDone: (project: Project, ticket: ProjectMutationTicket) => void;
  onMutationStart: () => ProjectMutationTicket;
  onMutationEnd: () => void;
  disabled?: boolean;
}) {
  const [locator, setLocator] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLocator(repo?.repoUrl ?? '');
    setPending(false);
    setError(null);
  }, [repo?.id, repo?.repoUrl]);

  if (!repo) return null;
  const options = observedLocatorOptions(project);
  const selectedValue = options.some((option) => option.url === locator) ? locator : '';

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || disabled || !repo) return;
    const trimmed = locator.trim();
    if (!trimmed) {
      setError(EMPTY_LOCATOR_ERROR);
      return;
    }
    setPending(true);
    setError(null);
    const ticket = onMutationStart();
    try {
      const updated = await api.updateProjectRepo(project.id, repo.id, trimmed);
      onDone(updated, ticket);
    } catch (correctError) {
      setError(errorMessage(correctError));
    } finally {
      setPending(false);
      onMutationEnd();
    }
  }

  return (
    <Modal
      open
      title="修正 ProjectRepo 关联"
      onClose={() => {
        if (!pending) onClose();
      }}
    >
      <form className="project-modal-form" onSubmit={(event) => { void submit(event); }} noValidate>
        <p className="project-modal-copy">
          只修改这一条 ProjectRepo 关联的当前显示地址，保留关联的 UUID 与创建时间。不会修改
          Project 的名称、状态、ProjectPath、Git 快照或 remote
          配置，也不会访问网络或同步远程仓库；仅更新这条关联的地址／类别／updated_at 与所属 Project 的
          updated_at 时间记录（无变化时不更新时间）。
        </p>
        <SelectField
          label="从已观察到的 remote 地址中选择"
          id="correct-repo-evidence"
          value={selectedValue}
          onChange={(event) => {
            setLocator(event.target.value);
            setError(null);
          }}
          disabled={pending || disabled}
        >
          <option value="">（保留当前地址，或手动编辑下面的输入框）</option>
          {options.map((option) => (
            <option key={option.url} value={option.url}>
              {option.label}
            </option>
          ))}
        </SelectField>
        <TextField
          label="ProjectRepo 当前显示地址"
          id="correct-repo-locator"
          value={locator}
          onChange={(event) => {
            setLocator(event.target.value);
            setError(null);
          }}
          disabled={pending || disabled}
          autoComplete="off"
          spellCheck={false}
          hint="保存时会移除 URL 中的凭据与用户信息、query 和 fragment。保存的地址只是用户确认的显示元数据，不是稳定的仓库身份。"
        />
        <p className="project-modal-copy">
          规范化结果仅用于这个 Project 内的查重（按类别＋规范化地址），不会访问网络验证地址，也不会推断远程仓库身份。若与另一条已确认关联的类别和规范化地址都相同，会提示冲突并保留两条记录不变。
        </p>
        {error && (
          <p className="form-message is-error" role="alert">
            {error}
          </p>
        )}
        <div className="ui-modal-actions">
          <Button variant="ghost" disabled={pending} onClick={onClose}>
            取消
          </Button>
          <Button type="submit" disabled={pending || disabled}>
            {pending ? '正在保存…' : '保存修正'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * Explicit unlink confirmation. Only the internal association is soft-removed; nothing
 * else (Project, paths, snapshots, other associations, other Projects, future history) is
 * deleted or modified.
 */
export function UnlinkRepoModal({
  project,
  repo,
  api,
  onClose,
  onDone,
  onMutationStart,
  onMutationEnd,
  disabled = false,
}: {
  project: Project;
  repo: ProjectRepo | null;
  api: DesktopApi;
  onClose: () => void;
  onDone: (project: Project, ticket: ProjectMutationTicket) => void;
  onMutationStart: () => ProjectMutationTicket;
  onMutationEnd: () => void;
  disabled?: boolean;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setPending(false);
    setError(null);
  }, [repo?.id]);

  if (!repo) return null;

  async function confirm() {
    if (pending || disabled || !repo) return;
    setPending(true);
    setError(null);
    const ticket = onMutationStart();
    try {
      const updated = await api.removeProjectRepo(project.id, repo.id);
      onDone(updated, ticket);
    } catch (unlinkError) {
      setError(errorMessage(unlinkError));
    } finally {
      setPending(false);
      onMutationEnd();
    }
  }

  return (
    <Modal
      open
      title="解除 ProjectRepo 关联？"
      onClose={() => {
        if (!pending) onClose();
      }}
    >
      <p>
        只解除这个 Project 与下面地址之间的内部关联。不会删除 Project、ProjectPath、Git
        快照或其他 ProjectRepo 关联，也不会删除未来的任务／会话／活动历史，也不会触碰磁盘上的目录、Git
        配置或任何远程仓库。只会更新这条关联的解除时间与所属 Project 的 updated_at 时间记录。
      </p>
      <code className="project-root">{repo.repoUrl}</code>
      <p className="project-modal-note">
        内部关联以软移除保留记录；以后再次确认同一规范化地址会复用原关联，不会创建重复记录。重复解除不会产生额外改动。
      </p>
      {error && (
        <p className="form-message is-error" role="alert">
          {error}
        </p>
      )}
      <div className="ui-modal-actions">
        <Button variant="ghost" disabled={pending} onClick={onClose}>
          取消
        </Button>
        <Button disabled={pending || disabled} onClick={() => { void confirm(); }}>
          {pending ? '正在解除…' : '确认解除关联'}
        </Button>
      </div>
    </Modal>
  );
}
