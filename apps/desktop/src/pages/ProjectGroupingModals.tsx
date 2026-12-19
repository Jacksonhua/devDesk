import { useEffect, useRef, useState } from 'react';

import {
  errorMessage,
  type DesktopApi,
  type Project,
  type ProjectMergeOutcome,
  type ProjectPath,
  type ProjectRepo,
  type ProjectSplitOutcome,
  type Task,
} from '../api';
import { Button, Modal, SelectField, StatePanel, StatusBadge } from '../ui';
import { describeTaskStatus } from './activityFormat';
import { resolveProjectAlias } from './projectAlias';

interface GroupingData {
  projects: Project[];
  tasks: Task[];
}

function samePath(left: ProjectPath, right: ProjectPath): boolean {
  return left.canonicalPathHash === right.canonicalPathHash;
}

function sameRepo(left: ProjectRepo, right: ProjectRepo): boolean {
  return left.locatorKind === right.locatorKind && left.normalizedRepoUrl === right.normalizedRepoUrl;
}

function pathKindLabel(path: ProjectPath): string {
  return path.kind === 'git' ? 'Git 工作树' : '非 Git 根';
}

function TaskFacts({ task }: { task: Task }) {
  const status = describeTaskStatus(task.status) ?? task.status;
  return (
    <span className="project-grouping-item-main">
      <span>{task.title}</span>
      <StatusBadge tone="neutral">{status}</StatusBadge>
      {task.deletedAt !== null && <StatusBadge tone="attention">已删除</StatusBadge>}
    </span>
  );
}

function GroupingLoadError({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  return (
    <>
      <p className="form-message is-error" role="alert">
        {message}
      </p>
      <Button variant="quiet" onClick={onRetry}>
        重试读取
      </Button>
    </>
  );
}

/** Explicit keeper choice + destructive-looking (but non-destructive) merge confirmation. */
export function MergeProjectModal({
  project,
  open,
  api,
  onClose,
  onMerged,
}: {
  project: Project;
  open: boolean;
  api: DesktopApi;
  onClose: () => void;
  onMerged: (outcome: ProjectMergeOutcome) => void;
}) {
  const [keeperId, setKeeperId] = useState('');
  const [data, setData] = useState<GroupingData>({ projects: [], tasks: [] });
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submitting = useRef(false);
  const submitToken = useRef(0);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      submitToken.current += 1;
    };
  }, []);

  useEffect(() => {
    submitToken.current += 1;
    setKeeperId('');
    setData({ projects: [], tasks: [] });
    setLoaded(false);
    setLoadError(null);
    setError(null);
    setPending(false);
    submitting.current = false;
  }, [open, project.id]);

  useEffect(() => {
    if (!open) return undefined;
    let active = true;
    setLoaded(false);
    setLoadError(null);
    void (async () => {
      const [projectsResult, tasksResult, deletedResult] = await Promise.allSettled([
        api.listProjects(),
        api.listTasks(),
        api.listDeletedTasks(),
      ]);
      if (!active) return;
      if (projectsResult.status === 'rejected') {
        setLoadError(`无法读取 Project 列表：${errorMessage(projectsResult.reason)}`);
        return;
      }
      if (tasksResult.status === 'rejected') {
        setLoadError(`无法读取 Task 列表：${errorMessage(tasksResult.reason)}`);
        return;
      }
      if (deletedResult.status === 'rejected') {
        setLoadError(`无法读取已删除 Task 列表：${errorMessage(deletedResult.reason)}`);
        return;
      }
      setData({
        projects: projectsResult.value,
        tasks: [...tasksResult.value, ...deletedResult.value].filter(
          (task) => task.projectId === project.id,
        ),
      });
      setLoaded(true);
    })();
    return () => {
      active = false;
    };
  }, [open, project.id, reload, api]);

  const keepers = data.projects.filter(
    (candidate) =>
      candidate.id !== project.id &&
      candidate.status === 'active' &&
      candidate.mergedIntoProjectId === null,
  );
  const keeper = keepers.find((candidate) => candidate.id === keeperId) ?? null;

  async function submit() {
    if (submitting.current || pending || !loaded || loadError !== null || keeper === null) return;
    const token = ++submitToken.current;
    submitting.current = true;
    setPending(true);
    setError(null);
    try {
      const outcome = await api.mergeProjects(project.id, keeper.id);
      if (!mounted.current || token !== submitToken.current) return;
      onMerged(outcome);
    } catch (submitError) {
      if (!mounted.current || token !== submitToken.current) return;
      setError(errorMessage(submitError));
    } finally {
      if (mounted.current && token === submitToken.current) {
        submitting.current = false;
        setPending(false);
      }
    }
  }

  return (
    <Modal
      open={open}
      title={`合并 Project「${project.name}」`}
      width="wide"
      onClose={() => {
        if (!pending) onClose();
      }}
    >
      <p>
        合并是非破坏性的重分组：被合并的 Project「{project.name}」将成为归档别名，保留者会接续当前关联与
        Task。不会删除 Project、Task 或已有历史，也不会修改磁盘上的目录或 Git 仓库。
      </p>
      {!loaded && loadError === null && (
        <StatePanel
          kind="loading"
          title="正在读取可迁移的关联…"
          description="读取 Project、当前 Task 与已删除 Task，用于确认本次合并范围。"
        />
      )}
      {loadError !== null && (
        <GroupingLoadError
          message={loadError}
          onRetry={() => setReload((value) => value + 1)}
        />
      )}
      {loaded && (
        <>
          <SelectField
            label="保留者 Project"
            id="project-merge-keeper"
            value={keeperId}
            onChange={(event) => setKeeperId(event.target.value)}
            disabled={pending}
            hint="必须明确选择一个其他活跃且未合并的 Project；不会默认保留当前 Project。"
          >
            <option value="">请选择保留者…</option>
            {keepers.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {candidate.name}
              </option>
            ))}
          </SelectField>
          {keepers.length === 0 && (
            <p className="project-modal-note">没有其他可选的活跃非别名 Project，无法合并。</p>
          )}
          <p className="project-grouping-note" role="note">
            {keeper === null
              ? `被合并的 Project「${project.name}」将成为归档别名；请选择保留者以确认迁移目标。`
              : `被合并的 Project「${project.name}」将成为归档别名，保留者为「${keeper.name}」；以下当前关联将转入保留者。`}
          </p>
          <p className="project-grouping-note" role="note">
            已有 Activity 历史保留原始 Project 归因；合并后可从保留者的活动历史中查看全部记录，不会把旧历史改写为保留者的记录。
          </p>
          <p className="project-modal-note">
            路径去重提示仅基于保留者当前活跃关联；保留者已移除的历史路径也可能使后端去重，最终以后端结果为准。
          </p>

          <section className="project-grouping-section" aria-labelledby="merge-paths-title">
            <h3 id="merge-paths-title">将迁移的路径（{project.paths.length}）</h3>
            {project.paths.length === 0 ? (
              <p className="project-modal-note">当前没有可迁移的活跃路径关联。</p>
            ) : (
              <ul className="project-grouping-list">
                {project.paths.map((path) => {
                  const duplicate = keeper !== null && keeper.paths.some((item) => samePath(item, path));
                  return (
                    <li key={path.id} className="project-grouping-item">
                      <span className="project-grouping-item-main">
                        <code className="project-root">{path.rootPath}</code>
                        <StatusBadge tone={path.kind === 'git' ? 'info' : 'neutral'}>
                          {pathKindLabel(path)}
                        </StatusBadge>
                      </span>
                      {duplicate && (
                        <span className="project-grouping-hint">重复，合并时去重（不新增）</span>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section className="project-grouping-section" aria-labelledby="merge-repos-title">
            <h3 id="merge-repos-title">将迁移的仓库关联（{project.repos.length}）</h3>
            {project.repos.length === 0 ? (
              <p className="project-modal-note">当前没有可迁移的活跃仓库关联。</p>
            ) : (
              <ul className="project-grouping-list">
                {project.repos.map((repo) => {
                  const duplicate = keeper !== null && keeper.repos.some((item) => sameRepo(item, repo));
                  return (
                    <li key={repo.id} className="project-grouping-item">
                      <span className="project-grouping-item-main">
                        <code className="project-root">{repo.repoUrl}</code>
                        <StatusBadge tone={repo.provider === 'github' ? 'info' : 'neutral'}>
                          {repo.provider === 'github' ? 'GitHub' : repo.provider}
                        </StatusBadge>
                        {repo.externalRepoId !== null && (
                          <span>GitHubRepo ID {repo.externalRepoId}</span>
                        )}
                      </span>
                      {duplicate && (
                        <span className="project-grouping-hint">重复，合并时去重（不新增）</span>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section className="project-grouping-section" aria-labelledby="merge-tasks-title">
            <h3 id="merge-tasks-title">将迁移的 Task（{data.tasks.length}）</h3>
            <p className="project-modal-note">
              Task 的状态、优先级、日期、完成与删除标记在合并后保持不变；已删除的 Task 也按原样保留。
            </p>
            {data.tasks.length === 0 ? (
              <p className="project-modal-note">当前没有归属于此 Project 的 Task。</p>
            ) : (
              <ul className="project-grouping-list">
                {data.tasks.map((task) => (
                  <li key={task.id} className="project-grouping-item">
                    <TaskFacts task={task} />
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
      {error !== null && (
        <p className="form-message is-error" role="alert">
          {error}
        </p>
      )}
      <div className="ui-modal-actions">
        <Button variant="ghost" disabled={pending} onClick={onClose}>
          取消
        </Button>
        <Button
          disabled={pending || !loaded || loadError !== null || keeper === null}
          onClick={() => { void submit(); }}
        >
          {pending ? '正在合并…' : '确认合并'}
        </Button>
      </div>
    </Modal>
  );
}

/** Explicit checkbox selection for moving only chosen associations into a target Project. */
export function SplitProjectModal({
  project,
  open,
  api,
  onClose,
  onSplit,
}: {
  project: Project;
  open: boolean;
  api: DesktopApi;
  onClose: () => void;
  onSplit: (outcome: ProjectSplitOutcome, restoredAlias: boolean) => void;
}) {
  const [targetId, setTargetId] = useState('');
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [selectedRepos, setSelectedRepos] = useState<Set<string>>(new Set());
  const [selectedTasks, setSelectedTasks] = useState<Set<string>>(new Set());
  const [data, setData] = useState<GroupingData>({ projects: [], tasks: [] });
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submitting = useRef(false);
  const submitToken = useRef(0);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      submitToken.current += 1;
    };
  }, []);

  useEffect(() => {
    submitToken.current += 1;
    setTargetId('');
    setSelectedPaths(new Set());
    setSelectedRepos(new Set());
    setSelectedTasks(new Set());
    setData({ projects: [], tasks: [] });
    setLoaded(false);
    setLoadError(null);
    setError(null);
    setPending(false);
    submitting.current = false;
  }, [open, project.id]);

  useEffect(() => {
    if (!open) return undefined;
    let active = true;
    setLoaded(false);
    setLoadError(null);
    void (async () => {
      const [projectsResult, tasksResult, deletedResult] = await Promise.allSettled([
        api.listProjects(),
        api.listTasks(),
        api.listDeletedTasks(),
      ]);
      if (!active) return;
      if (projectsResult.status === 'rejected') {
        setLoadError(`无法读取 Project 列表：${errorMessage(projectsResult.reason)}`);
        return;
      }
      if (tasksResult.status === 'rejected') {
        setLoadError(`无法读取 Task 列表：${errorMessage(tasksResult.reason)}`);
        return;
      }
      if (deletedResult.status === 'rejected') {
        setLoadError(`无法读取已删除 Task 列表：${errorMessage(deletedResult.reason)}`);
        return;
      }
      setData({
        projects: projectsResult.value,
        tasks: [...tasksResult.value, ...deletedResult.value].filter(
          (task) => task.projectId === project.id,
        ),
      });
      setLoaded(true);
    })();
    return () => {
      active = false;
    };
  }, [open, project.id, reload, api]);

  const activeTargets = data.projects.filter(
    (candidate) =>
      candidate.id !== project.id &&
      candidate.status === 'active' &&
      candidate.mergedIntoProjectId === null,
  );
  const aliasTargets = data.projects.filter((candidate) => {
    if (
      candidate.id === project.id ||
      candidate.status !== 'archived' ||
      candidate.mergedIntoProjectId === null
    ) {
      return false;
    }
    const resolved = resolveProjectAlias(data.projects, candidate.id);
    return resolved.state === 'resolved' && resolved.rootId === project.id;
  });
  const targets = [...activeTargets, ...aliasTargets];
  const target = targets.find((candidate) => candidate.id === targetId) ?? null;

  const pathIds = project.paths.filter((path) => selectedPaths.has(path.id)).map((path) => path.id);
  const repoIds = project.repos.filter((repo) => selectedRepos.has(repo.id)).map((repo) => repo.id);
  const taskIds = data.tasks.filter((task) => selectedTasks.has(task.id)).map((task) => task.id);
  const noneSelected = pathIds.length === 0 && repoIds.length === 0 && taskIds.length === 0;

  function toggle(
    setter: React.Dispatch<React.SetStateAction<Set<string>>>,
    id: string,
  ) {
    setter((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function submit() {
    if (
      submitting.current ||
      pending ||
      !loaded ||
      loadError !== null ||
      target === null ||
      noneSelected
    ) {
      return;
    }
    const token = ++submitToken.current;
    submitting.current = true;
    setPending(true);
    setError(null);
    const targetWasAlias = target.mergedIntoProjectId !== null;
    try {
      const outcome = await api.splitProject(project.id, target.id, {
        pathIds,
        repoIds,
        taskIds,
      });
      if (!mounted.current || token !== submitToken.current) return;
      const restoredAlias =
        targetWasAlias &&
        outcome.target.status === 'active' &&
        outcome.target.mergedIntoProjectId === null;
      onSplit(outcome, restoredAlias);
    } catch (submitError) {
      if (!mounted.current || token !== submitToken.current) return;
      setError(errorMessage(submitError));
    } finally {
      if (mounted.current && token === submitToken.current) {
        submitting.current = false;
        setPending(false);
      }
    }
  }

  return (
    <Modal
      open={open}
      title={`拆分 Project「${project.name}」`}
      width="wide"
      onClose={() => {
        if (!pending) onClose();
      }}
    >
      <p>
        拆分只移动下面明确勾选的路径、仓库关联或 Task；未勾选项保持原归属，不会删除任何 Project、Task
        或历史，也不会修改磁盘上的目录或 Git 仓库。
      </p>
      {!loaded && loadError === null && (
        <StatePanel
          kind="loading"
          title="正在读取可拆分的关联…"
          description="读取可选目标 Project、当前路径／仓库关联、Task 与已删除 Task。"
        />
      )}
      {loadError !== null && (
        <GroupingLoadError
          message={loadError}
          onRetry={() => setReload((value) => value + 1)}
        />
      )}
      {loaded && (
        <>
          <SelectField
            label="目标 Project"
            id="project-split-target"
            value={targetId}
            onChange={(event) => setTargetId(event.target.value)}
            disabled={pending}
            hint="可选其他活跃且未合并的 Project，或当前合并树的归档别名（拆分后恢复为活跃）。"
          >
            <option value="">请选择目标…</option>
            {activeTargets.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {candidate.name}
              </option>
            ))}
            {aliasTargets.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {candidate.name}（别名 · 拆分后恢复为活跃）
              </option>
            ))}
          </SelectField>
          {targets.length === 0 && (
            <p className="project-modal-note">
              没有可选的目标 Project（需要其他活跃非别名 Project，或当前树的归档别名）。
            </p>
          )}
          {target !== null && target.mergedIntoProjectId !== null && (
            <p className="project-grouping-note" role="note">
              目标「{target.name}」是当前合并树的归档别名；拆分成功后它会恢复为活跃 Project，并接回所选关联与
              Task。
            </p>
          )}

          <fieldset className="project-grouping-fieldset">
            <legend>选择要移动的路径（{project.paths.length}）</legend>
            {project.paths.length === 0 ? (
              <p className="project-modal-note">当前没有可拆分的活跃路径关联。</p>
            ) : (
              <ul className="project-grouping-list">
                {project.paths.map((path) => {
                  const conflict =
                    target !== null && target.paths.some((item) => samePath(item, path));
                  return (
                    <li key={path.id} className="project-grouping-item">
                      <label className="project-grouping-choice">
                        <input
                          type="checkbox"
                          checked={selectedPaths.has(path.id)}
                          disabled={pending}
                          onChange={() => toggle(setSelectedPaths, path.id)}
                        />
                        <span className="project-grouping-item-main">
                          <code className="project-root">{path.rootPath}</code>
                          <StatusBadge tone={path.kind === 'git' ? 'info' : 'neutral'}>
                            {pathKindLabel(path)}
                          </StatusBadge>
                        </span>
                      </label>
                      {conflict && (
                        <span className="project-grouping-hint">目标已有相同关联</span>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </fieldset>

          <fieldset className="project-grouping-fieldset">
            <legend>选择要移动的仓库关联（{project.repos.length}）</legend>
            {project.repos.length === 0 ? (
              <p className="project-modal-note">当前没有可拆分的活跃仓库关联。</p>
            ) : (
              <ul className="project-grouping-list">
                {project.repos.map((repo) => {
                  const conflict =
                    target !== null && target.repos.some((item) => sameRepo(item, repo));
                  return (
                    <li key={repo.id} className="project-grouping-item">
                      <label className="project-grouping-choice">
                        <input
                          type="checkbox"
                          checked={selectedRepos.has(repo.id)}
                          disabled={pending}
                          onChange={() => toggle(setSelectedRepos, repo.id)}
                        />
                        <span className="project-grouping-item-main">
                          <code className="project-root">{repo.repoUrl}</code>
                          <StatusBadge tone={repo.provider === 'github' ? 'info' : 'neutral'}>
                            {repo.provider === 'github' ? 'GitHub' : repo.provider}
                          </StatusBadge>
                          {repo.externalRepoId !== null && (
                            <span>GitHubRepo ID {repo.externalRepoId}</span>
                          )}
                        </span>
                      </label>
                      {conflict && (
                        <span className="project-grouping-hint">目标已有相同关联</span>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </fieldset>

          <fieldset className="project-grouping-fieldset">
            <legend>选择要移动的 Task（{data.tasks.length}）</legend>
            <p className="project-modal-note">
              Task 的状态、优先级、日期、完成与删除标记在拆分后保持不变；已删除的 Task 也按原样保留。
            </p>
            {data.tasks.length === 0 ? (
              <p className="project-modal-note">当前没有归属于此 Project 的 Task。</p>
            ) : (
              <ul className="project-grouping-list">
                {data.tasks.map((task) => (
                  <li key={task.id} className="project-grouping-item">
                    <label className="project-grouping-choice">
                      <input
                        type="checkbox"
                        checked={selectedTasks.has(task.id)}
                        disabled={pending}
                        onChange={() => toggle(setSelectedTasks, task.id)}
                      />
                      <TaskFacts task={task} />
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </fieldset>
          {noneSelected && (
            <p className="project-modal-note" role="note">
              请至少勾选一个路径、仓库关联或 Task 后才能拆分。
            </p>
          )}
        </>
      )}
      {error !== null && (
        <p className="form-message is-error" role="alert">
          {error}
        </p>
      )}
      <div className="ui-modal-actions">
        <Button variant="ghost" disabled={pending} onClick={onClose}>
          取消
        </Button>
        <Button
          disabled={pending || !loaded || loadError !== null || target === null || noneSelected}
          onClick={() => { void submit(); }}
        >
          {pending ? '正在拆分…' : '确认拆分'}
        </Button>
      </div>
    </Modal>
  );
}
