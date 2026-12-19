import { useEffect, useRef, useState, type FormEvent } from 'react';

import {
  errorMessage,
  type AddProjectPathResult,
  type DesktopApi,
  type Project,
  type ProjectPath,
  type ProjectPathKind,
} from '../api';
import { Button, Modal, SelectField, StatePanel, TextField } from '../ui';

/**
 * Confirms the ACTIVE/ARCHIVED intent toggle. Archiving is only a default-list visibility
 * change: nothing is deleted and no path is re-validated or rewritten.
 */
export function ArchiveProjectModal({
  project,
  open,
  pending,
  error,
  onClose,
  onConfirm,
}: {
  project: Project;
  open: boolean;
  pending: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const archiving = project.status === 'active';
  return (
    <Modal
      open={open}
      title={archiving ? '归档 Project？' : '恢复为活跃 Project？'}
      onClose={() => {
        if (!pending) onClose();
      }}
    >
      {archiving ? (
        <>
          <p>
            归档只改变默认列表可见性，不会删除 Project、路径、Git 观察或任何历史，也不会修改路径可访问性。
          </p>
          <p>归档后可在“已归档”筛选中找到它，并随时恢复为活跃。</p>
        </>
      ) : (
        <p>恢复只把 Project 重新标为活跃并回到默认列表；不会修改路径可访问性、观察或任何历史。</p>
      )}
      {error && (
        <p className="form-message is-error" role="alert">
          {error}
        </p>
      )}
      <div className="ui-modal-actions">
        <Button variant="ghost" disabled={pending} onClick={onClose}>
          取消
        </Button>
        <Button disabled={pending} onClick={onConfirm}>
          {pending ? (archiving ? '正在归档…' : '正在恢复…') : archiving ? '确认归档' : '确认恢复'}
        </Button>
      </div>
    </Modal>
  );
}

/**
 * Confirms removal of one ProjectPath association. The removal is soft and non-destructive:
 * the Project, its other paths, snapshots and history are retained.
 */
export function RemovePathModal({
  project,
  path,
  pending,
  error,
  onClose,
  onConfirm,
}: {
  project: Project;
  path: ProjectPath | null;
  pending: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: () => void;
}) {
  if (!path) return null;
  const lastPath = project.paths.length === 1;
  const primaryWithOthers = path.isPrimary && project.paths.length > 1;
  return (
    <Modal
      open
      title="移除 ProjectPath 关联？"
      onClose={() => {
        if (!pending) onClose();
      }}
    >
      <p>
        只会解除这个 Project 与下面目录之间的关联。不会删除 Project、其他路径、已有观察快照或未来的任务／会话／活动历史，也不会触碰磁盘上的任何文件或 Git 仓库。
      </p>
      <code className="project-root">{path.rootPath}</code>
      {primaryWithOthers && (
        <p className="project-modal-note">
          这是当前主路径；移除后会把剩余路径中最早登记的一条自动设为主路径。
        </p>
      )}
      {lastPath && (
        <p className="project-modal-note">
          这是这个 Project 的最后一个路径。移除后 Project 仍保留，状态（活跃／已归档）不变，只会暂时没有关联路径。
        </p>
      )}
      {error && (
        <p className="form-message is-error" role="alert">
          {error}
        </p>
      )}
      <div className="ui-modal-actions">
        <Button variant="ghost" disabled={pending} onClick={onClose}>
          取消
        </Button>
        <Button disabled={pending} onClick={onConfirm}>
          {pending ? '正在移除…' : '确认移除关联'}
        </Button>
      </div>
    </Modal>
  );
}

const KIND_NOTE: Record<ProjectPathKind, string> = {
  git: 'Git 根：DevDesk 只读执行 git rev-parse --show-toplevel，登记工作树顶层。选择子目录或 monorepo 子目录时仍解析到其工作树顶层；每个 linked worktree 是独立根。',
  nonGit:
    '非 Git 根：只在明确确认后把所选目录本身登记为 ProjectPath，不会读取、显示也不编造分支、提交或 remote。位于任何 Git 工作副本内（例如 monorepo 子目录）的目录会被拒绝。',
};

/**
 * Explicit add-path flow. `git` resolves the real worktree top-level; `nonGit` confirms the
 * chosen directory itself and never guesses or creates Git evidence. The dialog only edits
 * DevDesk Project metadata — it never writes to the directory or its Git repository.
 */
export function AddPathModal({
  project,
  open,
  api,
  onClose,
  onDone,
}: {
  project: Project;
  open: boolean;
  api: DesktopApi;
  onClose: () => void;
  onDone: (result: AddProjectPathResult, kind: ProjectPathKind) => void;
}) {
  const [kind, setKind] = useState<ProjectPathKind>('git');
  const [root, setRoot] = useState('');
  const [picking, setPicking] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // Reset both when opening and when closing so a reopened dialog never flashes the
    // previous input/kind/error before its effect runs.
    setKind('git');
    setRoot('');
    setPicking(false);
    setPending(false);
    setError(null);
  }, [open]);

  async function pickDirectory() {
    if (picking || pending) return;
    setPicking(true);
    setError(null);
    try {
      const selected = await api.pickProjectDirectory('选择要添加的目录');
      if (selected) setRoot(selected);
    } catch (pickError) {
      setError(`无法打开目录选择器：${errorMessage(pickError)}`);
    } finally {
      setPicking(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || picking) return;
    const trimmed = root.trim();
    if (!trimmed) {
      setError('请输入要添加的目录路径。');
      return;
    }
    setPending(true);
    setError(null);
    try {
      const result =
        kind === 'git'
          ? await api.addGitRootToProject(project.id, trimmed)
          : await api.addNonGitRootToProject(project.id, trimmed);
      onDone(result, kind);
    } catch (submitError) {
      setError(errorMessage(submitError));
    } finally {
      setPending(false);
    }
  }

  return (
    <Modal
      open={open}
      title="添加路径"
      onClose={() => {
        if (!pending && !picking) onClose();
      }}
    >
      <form className="project-modal-form" onSubmit={(event) => { void submit(event); }} noValidate>
        <SelectField
          label="路径类型"
          id="add-path-kind"
          value={kind}
          onChange={(event) => {
            setKind(event.target.value as ProjectPathKind);
            setError(null);
          }}
          disabled={pending || picking}
          aria-describedby="add-path-kind-note"
        >
          <option value="git">Git 工作副本（登记工作树顶层）</option>
          <option value="nonGit">非 Git 根（当前目录本身作为根）</option>
        </SelectField>
        <p id="add-path-kind-note" className="project-modal-note" aria-live="polite">
          {KIND_NOTE[kind]}
        </p>
        <div className="project-modal-field-row">
          <TextField
            label="目录路径"
            id="add-path-root"
            placeholder="例如：D:\\Projects\\my-app"
            value={root}
            onChange={(event) => setRoot(event.target.value)}
            disabled={pending || picking}
            autoComplete="off"
            spellCheck={false}
          />
          <Button
            variant="ghost"
            className="project-modal-picker"
            disabled={pending || picking}
            onClick={() => { void pickDirectory(); }}
          >
            {picking ? '正在打开目录…' : '选择目录'}
          </Button>
        </div>
        <p className="project-modal-copy">
          只编辑 DevDesk 的 Project 元数据，不会修改目录、Git 仓库或其他外部数据。路径存在与类型验证会在确认时只读执行。
        </p>
        {error && (
          <p className="form-message is-error" role="alert">
            {error}
          </p>
        )}
        <div className="ui-modal-actions">
          <Button variant="ghost" disabled={pending || picking} onClick={onClose}>
            取消
          </Button>
          <Button type="submit" disabled={pending || picking}>
            {pending ? '正在添加…' : kind === 'git' ? '确认添加 Git 根' : '确认添加非 Git 根'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

interface ShareOption {
  path: ProjectPath;
  source: Project;
}

function kindLabel(kind: ProjectPathKind): string {
  return kind === 'git' ? 'Git 工作树' : '非 Git 根';
}

/**
 * Explicit sharing flow: lists already registered ProjectPath associations from other
 * Projects and adds the chosen root to this Project after confirmation. Nothing is moved,
 * merged, silently associated or written outside DevDesk's own metadata.
 */
export function SharePathModal({
  project,
  open,
  api,
  onClose,
  onDone,
}: {
  project: Project;
  open: boolean;
  api: DesktopApi;
  onClose: () => void;
  onDone: (result: AddProjectPathResult) => void;
}) {
  const [loadState, setLoadState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [projects, setProjects] = useState<Project[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedPathId, setSelectedPathId] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef(0);

  async function loadOptions() {
    const request = ++requestRef.current;
    setLoadState('loading');
    setLoadError(null);
    setProjects([]);
    setSelectedPathId('');
    setError(null);
    try {
      const loaded = await api.listProjects();
      if (request !== requestRef.current) return;
      setProjects(loaded);
      setLoadState('ready');
    } catch (loadFailure) {
      if (request !== requestRef.current) return;
      setLoadError(errorMessage(loadFailure));
      setLoadState('error');
    }
  }

  useEffect(() => {
    if (!open) {
      requestRef.current += 1;
      setLoadState('idle');
      setProjects([]);
      setLoadError(null);
      setSelectedPathId('');
      setError(null);
      setPending(false);
      return undefined;
    }
    setPending(false);
    setError(null);
    void loadOptions();
    return () => {
      requestRef.current += 1;
    };
    // Reload only when the dialog is opened; `api` is the fixed IPC boundary for this mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const options: ShareOption[] = projects
    .filter((source) => source.id !== project.id)
    .flatMap((source) => source.paths.map((path) => ({ path, source })));
  const selected = options.find((option) => option.path.id === selectedPathId) ?? null;

  async function submit() {
    if (!selected || pending) return;
    setPending(true);
    setError(null);
    try {
      const result = await api.shareProjectPath(selected.path.id, project.id);
      onDone(result);
    } catch (submitError) {
      setError(errorMessage(submitError));
    } finally {
      setPending(false);
    }
  }

  return (
    <Modal
      open={open}
      title="共享已登记的路径"
      width="wide"
      onClose={() => {
        if (!pending) onClose();
      }}
    >
      <p>
        选择一个已登记在其他 Project 的根路径，显式加入「{project.name}」。只会为这个 Project
        新增关联：不会移动原关联、不会合并 Project，也不会修改目录或 Git 仓库。
      </p>
      {loadState === 'loading' && (
        <StatePanel
          kind="loading"
          title="正在读取已登记的路径…"
          description="从本地数据库读取其他 Project 的 ProjectPath 关联。"
        />
      )}
      {loadState === 'error' && (
        <StatePanel
          kind="error"
          title="无法读取已登记的路径"
          description={loadError ?? '本次读取没有完成，请重试。'}
          action={(
            <Button variant="quiet" onClick={() => { void loadOptions(); }}>
              重试
            </Button>
          )}
        />
      )}
      {loadState === 'ready' && options.length === 0 && (
        <StatePanel
          kind="empty"
          title="没有其他 Project 的已登记路径"
          description="先创建另一个 Project 并登记路径，或使用“添加路径”明确确认一个新根。"
        />
      )}
      {loadState === 'ready' && options.length > 0 && (
        <>
          <SelectField
            label="已登记的路径"
            id="share-path-select"
            value={selectedPathId}
            onChange={(event) => {
              setSelectedPathId(event.target.value);
              setError(null);
            }}
            disabled={pending}
          >
            <option value="">请选择一条已登记的路径</option>
            {options.map(({ path, source }) => (
              <option key={path.id} value={path.id}>
                {path.rootPath} — {source.name} · {kindLabel(path.kind)}
                {source.status === 'archived' ? ' · 已归档' : ''}
              </option>
            ))}
          </SelectField>
          {selected && (
            <div className="project-share-preview">
              <code className="project-root">{selected.path.rootPath}</code>
              <p>来源 Project：{selected.source.name}</p>
              <p>类型：{kindLabel(selected.path.kind)}</p>
              <p>
                当前可访问性：{selected.path.availability === 'available' ? '可访问' : '暂不可访问'}
                {selected.path.availability === 'unavailable' &&
                  '（仍可显式共享；加入后会先显示为不可访问，待下次成功验证恢复）'}
              </p>
            </div>
          )}
          {error && (
            <p className="form-message is-error" role="alert">
              {error}
            </p>
          )}
          <div className="ui-modal-actions">
            <Button variant="ghost" disabled={pending} onClick={onClose}>
              取消
            </Button>
            <Button disabled={pending || !selected} onClick={() => { void submit(); }}>
              {pending ? '正在共享…' : '确认共享到此 Project'}
            </Button>
          </div>
        </>
      )}
      {(loadState !== 'ready' || options.length === 0) && (
        <div className="ui-modal-actions">
          <Button variant="ghost" disabled={pending} onClick={onClose}>
            取消
          </Button>
        </div>
      )}
    </Modal>
  );
}
