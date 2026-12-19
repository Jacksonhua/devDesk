import { useEffect, useRef, useState, type FormEvent } from 'react';

import {
  errorMessage,
  tauriApi,
  type DesktopApi,
  type Project,
  type Task,
  type TaskPriority,
  type TaskStatus,
} from '../api';
import {
  Button,
  Modal,
  PageHeader,
  SelectField,
  StatePanel,
  StatusBadge,
  TextAreaField,
  TextField,
  type BadgeTone,
} from '../ui';
import { isoDateTime, localTimestamp } from './projectFormat';

/** Fixed board order. It is a suggested reading order, never a transition restriction. */
export const TASK_STATUSES: TaskStatus[] = [
  'BACKLOG',
  'TODO',
  'IN_PROGRESS',
  'REVIEW',
  'DONE',
  'CANCELLED',
];

/** Allowed priority values in ascending weight order; the empty form value means unset. */
export const TASK_PRIORITIES: TaskPriority[] = ['LOW', 'MEDIUM', 'HIGH', 'URGENT'];

const STATUS_LABEL: Record<TaskStatus, string> = {
  BACKLOG: '待整理',
  TODO: '待办',
  IN_PROGRESS: '进行中',
  REVIEW: '待评审',
  DONE: '已完成',
  CANCELLED: '已取消',
};

const PRIORITY_LABEL: Record<TaskPriority, string> = {
  LOW: '低',
  MEDIUM: '中',
  HIGH: '高',
  URGENT: '紧急',
};

/** Mirrors the server's documented weights; `null` (unset) is rank 0, below LOW. */
const PRIORITY_RANK: Record<TaskPriority, number> = {
  LOW: 1,
  MEDIUM: 2,
  HIGH: 3,
  URGENT: 4,
};

function statusTone(status: TaskStatus): BadgeTone {
  if (status === 'DONE') return 'success';
  if (status === 'IN_PROGRESS') return 'info';
  if (status === 'REVIEW') return 'attention';
  return 'neutral';
}

function projectLabel(project: Project): string {
  return project.status === 'archived' ? `${project.name}（已归档）` : project.name;
}

function sortTasks(tasks: Task[]): Task[] {
  return [...tasks].sort((a, b) => {
    const rankA = a.priority === null ? 0 : PRIORITY_RANK[a.priority] ?? 0;
    const rankB = b.priority === null ? 0 : PRIORITY_RANK[b.priority] ?? 0;
    if (rankA !== rankB) return rankB - rankA;
    // ISO YYYY-MM-DD strings sort chronologically as plain text; never construct a Date.
    if (a.dueDate !== b.dueDate) {
      if (a.dueDate === null) return 1;
      if (b.dueDate === null) return -1;
      if (a.dueDate < b.dueDate) return -1;
      if (a.dueDate > b.dueDate) return 1;
    }
    if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
    if (a.id < b.id) return -1;
    if (a.id > b.id) return 1;
    return 0;
  });
}

/** Deleted Tasks: most recently deleted first, then UUID ascending (mirrors list_deleted_tasks). */
function sortDeletedTasks(tasks: Task[]): Task[] {
  return [...tasks].sort((a, b) => {
    const deletedDiff = (b.deletedAt ?? 0) - (a.deletedAt ?? 0);
    if (deletedDiff !== 0) return deletedDiff;
    if (a.id < b.id) return -1;
    if (a.id > b.id) return 1;
    return 0;
  });
}

type EditorState = { mode: 'create' } | { mode: 'edit'; taskId: string };

interface TaskDraft {
  title: string;
  description: string;
  projectId: string;
  priority: TaskPriority | '';
  dueDate: string;
}

const EMPTY_DRAFT: TaskDraft = {
  title: '',
  description: '',
  projectId: '',
  priority: '',
  dueDate: '',
};

function TaskCard({
  task,
  project,
  busy,
  controlsDisabled,
  actionError,
  onEdit,
  onDelete,
  onMove,
}: {
  task: Task;
  project: Project | undefined;
  busy: boolean;
  controlsDisabled: boolean;
  actionError: string | undefined;
  onEdit: (task: Task) => void;
  onDelete: (task: Task) => void;
  onMove: (task: Task, target: TaskStatus) => void;
}) {
  const titleId = `task-title-${task.id}`;
  const projectText = project
    ? projectLabel(project)
    : task.projectId
      ? '未知 Project'
      : '未关联';
  return (
    <article
      className={`task-card${task.status === 'DONE' ? ' is-done' : ''}${task.status === 'CANCELLED' ? ' is-cancelled' : ''}`}
      data-task-id={task.id}
      data-status={task.status}
      aria-labelledby={titleId}
      aria-busy={busy}
    >
      <div className="task-card-top">
        <h3 id={titleId}>{task.title}</h3>
        <StatusBadge tone={statusTone(task.status)}>
          {task.status} · {STATUS_LABEL[task.status]}
        </StatusBadge>
      </div>
      {task.description && <p className="task-card-description">{task.description}</p>}
      <p className="task-card-meta-row">
        <span className="task-meta-label">Project</span>
        <span className="task-card-meta-value">{projectText}</span>
      </p>
      <p className="task-card-meta-row">
        <span className="task-meta-label">优先级</span>
        <span className="task-card-meta-value">
          {task.priority ? `${task.priority} · ${PRIORITY_LABEL[task.priority]}` : '未设置'}
        </span>
      </p>
      <p className="task-card-meta-row">
        <span className="task-meta-label">截止日期</span>
        {task.dueDate ? (
          // Calendar date only: the stored YYYY-MM-DD text is displayed verbatim.
          <time className="task-card-meta-value task-card-due-date" dateTime={task.dueDate}>
            {task.dueDate}
          </time>
        ) : (
          <span className="task-card-meta-value">未设置</span>
        )}
      </p>
      {task.status === 'DONE' && task.completedAt !== null && (
        <p className="task-card-completed">
          完成于{' '}
          <time dateTime={isoDateTime(task.completedAt)}>{localTimestamp(task.completedAt)}</time>
        </p>
      )}
      {busy && (
        <p className="task-card-pending" role="status">
          正在保存状态…
        </p>
      )}
      <SelectField
        label={`移动 Task「${task.title}」`}
        value={task.status}
        disabled={busy || controlsDisabled}
        onChange={(event) => onMove(task, event.target.value as TaskStatus)}
      >
        {TASK_STATUSES.map((status) => (
          <option key={status} value={status}>
            {status}
          </option>
        ))}
      </SelectField>
      {actionError && (
        <p className="form-message is-error" role="alert">
          {actionError}
        </p>
      )}
      <div className="task-card-actions">
        <Button
          variant="ghost"
          aria-label={`编辑 Task「${task.title}」`}
          disabled={busy || controlsDisabled}
          onClick={() => onEdit(task)}
        >
          编辑
        </Button>
        <Button
          variant="ghost"
          aria-label={`删除 Task「${task.title}」`}
          disabled={busy || controlsDisabled}
          onClick={() => onDelete(task)}
        >
          删除
        </Button>
      </div>
    </article>
  );
}

export default function TasksPage({ api = tauriApi }: { api?: DesktopApi }) {
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const [taskErrors, setTaskErrors] = useState<Record<string, string>>({});
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [draft, setDraft] = useState<TaskDraft>(EMPTY_DRAFT);
  const [formError, setFormError] = useState<string | null>(null);
  const [formPending, setFormPending] = useState(false);
  // 0008 — reversible soft delete confirmation.
  const [deleteTarget, setDeleteTarget] = useState<Task | null>(null);
  const [deletePending, setDeletePending] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  // 0008 — explicit deleted-Task / restore panel. It is loaded only when opened.
  const [deletedOpen, setDeletedOpen] = useState(false);
  const [deletedTasks, setDeletedTasks] = useState<Task[] | null>(null);
  const [deletedLoading, setDeletedLoading] = useState(false);
  const [deletedError, setDeletedError] = useState<string | null>(null);
  const [restoringTaskId, setRestoringTaskId] = useState<string | null>(null);
  const [restoreErrors, setRestoreErrors] = useState<Record<string, string>>({});
  const deletedRequestRef = useRef(0);

  async function loadBoard() {
    setLoading(true);
    setLoadError(null);
    try {
      // Tasks and the Projects used for attribution are read together. If either read fails
      // the board shows an honest error instead of rendering Tasks without their Project
      // labels (which would silently misrepresent attribution).
      const [nextTasks, nextProjects] = await Promise.all([api.listTasks(), api.listProjects()]);
      // Defensive: list_tasks is contractually active-only, but the board, its six columns
      // and every count must never include a row carrying a deleted marker.
      setTasks(sortTasks(nextTasks.filter((task) => task.deletedAt === null)));
      setProjects(nextProjects);
    } catch (error) {
      setTasks(null);
      setProjects(null);
      setLoadError(errorMessage(error));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadBoard();
    // The API object is the IPC boundary for this mount; retry is an explicit action.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);

  const ready = !loading && loadError === null && tasks !== null && projects !== null;
  const completedTotal = tasks?.filter((task) => task.status === 'DONE').length ?? 0;
  const lifecycleBusy = deletePending || restoringTaskId !== null;

  function openCreate() {
    if (!ready || busyTaskId !== null || lifecycleBusy) return;
    setDraft(EMPTY_DRAFT);
    setFormError(null);
    setEditor({ mode: 'create' });
  }

  function openEdit(task: Task) {
    if (busyTaskId !== null || lifecycleBusy) return;
    setDraft({
      title: task.title,
      description: task.description ?? '',
      projectId: task.projectId ?? '',
      priority: task.priority ?? '',
      // The date string is copied verbatim: no Date parsing or timezone conversion.
      dueDate: task.dueDate ?? '',
    });
    setFormError(null);
    setEditor({ mode: 'edit', taskId: task.id });
  }

  function closeEditor() {
    // While a create/update is in flight the dialog cannot be dismissed: otherwise the
    // user's entered draft could disappear before the authoritative server result arrives.
    if (formPending) return;
    setEditor(null);
    setFormError(null);
  }

  async function submitEditor(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (formPending || editor === null) return;
    const title = draft.title.trim();
    if (!title) {
      setFormError('请输入 Task 标题。');
      return;
    }
    const description = draft.description.trim() === '' ? null : draft.description;
    const projectId = draft.projectId === '' ? null : draft.projectId;
    const priority = draft.priority === '' ? null : draft.priority;
    const dueDate = draft.dueDate === '' ? null : draft.dueDate;
    setFormPending(true);
    setFormError(null);
    setNotice(null);
    try {
      const saved =
        editor.mode === 'create'
          ? await api.createTask(title, description, projectId, priority, dueDate)
          : await api.updateTask(
              editor.taskId,
              title,
              description,
              projectId,
              priority,
              dueDate,
            );
      setTasks((current) => {
        const list = current ?? [];
        return sortTasks(
          editor.mode === 'create'
            ? [...list, saved]
            : list.map((task) => (task.id === saved.id ? saved : task)),
        );
      });
      setEditor(null);
      setNotice(editor.mode === 'create' ? '已创建 Task。' : '已保存 Task。');
    } catch (error) {
      // Keep the dialog, every field and the user's edits so the call can be retried.
      setFormError(errorMessage(error));
    } finally {
      setFormPending(false);
    }
  }

  async function moveTask(task: Task, target: TaskStatus) {
    if (busyTaskId !== null || lifecycleBusy || task.status === target) return;
    setBusyTaskId(task.id);
    setNotice(null);
    setTaskErrors((current) => {
      const next = { ...current };
      delete next[task.id];
      return next;
    });
    try {
      const updated = await api.setTaskStatus(task.id, target);
      setTasks((current) =>
        sortTasks((current ?? []).map((item) => (item.id === updated.id ? updated : item))),
      );
      setNotice(`状态已更新：${updated.status} · ${STATUS_LABEL[updated.status]}`);
    } catch (error) {
      // No optimistic move: the card stays in the last persisted column and shows the error.
      setTaskErrors((current) => ({
        ...current,
        [task.id]: `移动失败：${errorMessage(error)}`,
      }));
    } finally {
      setBusyTaskId(null);
    }
  }

  function openDeleteConfirm(task: Task) {
    if (busyTaskId !== null || lifecycleBusy) return;
    setDeleteError(null);
    setDeleteTarget(task);
    setNotice(null);
  }

  function closeDeleteConfirm() {
    // While the delete is in flight the dialog cannot be dismissed: the user must see the
    // authoritative result (removed card or retained card + retryable error).
    if (deletePending) return;
    setDeleteTarget(null);
    setDeleteError(null);
  }

  async function confirmDelete() {
    if (deleteTarget === null || deletePending) return;
    setDeletePending(true);
    setDeleteError(null);
    setNotice(null);
    try {
      const result = await api.deleteTask(deleteTarget.id);
      // `changed: false` (already deleted, e.g. another click won) is still success: the
      // persisted Task is deleted, so it must leave every live column and count.
      setTasks((current) => (current ?? []).filter((task) => task.id !== result.task.id));
      setDeleteTarget(null);
      setNotice(
        `已删除 Task「${result.task.title}」：已从看板隐藏，可在「已删除 Task…」中恢复。`,
      );
    } catch (error) {
      // Keep the dialog and the Task row; the same button retries the same operation.
      setDeleteError(errorMessage(error));
    } finally {
      setDeletePending(false);
    }
  }

  function openDeletedList() {
    if (!ready || busyTaskId !== null || lifecycleBusy) return;
    setDeletedOpen(true);
    setNotice(null);
    void loadDeletedTasks();
  }

  async function loadDeletedTasks() {
    const requestId = ++deletedRequestRef.current;
    setDeletedLoading(true);
    setDeletedError(null);
    setDeletedTasks(null);
    setRestoreErrors({});
    try {
      const next = await api.listDeletedTasks();
      if (deletedRequestRef.current !== requestId) return;
      // Defensive: the deleted panel only ever lists rows carrying a deleted marker, and
      // mirrors the server's deleted_at DESC, id ASC order.
      setDeletedTasks(sortDeletedTasks(next.filter((task) => task.deletedAt !== null)));
    } catch (error) {
      if (deletedRequestRef.current !== requestId) return;
      setDeletedTasks(null);
      setDeletedError(errorMessage(error));
    } finally {
      if (deletedRequestRef.current === requestId) setDeletedLoading(false);
    }
  }

  function closeDeletedList() {
    // A pending restore keeps the panel open so its success/error result stays visible.
    if (restoringTaskId !== null) return;
    deletedRequestRef.current += 1;
    setDeletedOpen(false);
    setDeletedTasks(null);
    setDeletedError(null);
    setDeletedLoading(false);
    setRestoreErrors({});
  }

  async function restoreDeletedTask(task: Task) {
    if (restoringTaskId !== null) return;
    setRestoringTaskId(task.id);
    setNotice(null);
    setRestoreErrors((current) => {
      const next = { ...current };
      delete next[task.id];
      return next;
    });
    try {
      const result = await api.restoreTask(task.id);
      const restored = result.task;
      // Restore puts the SAME Task row back into the active list; the shared sorter places
      // it in its original status column, priority / due-date / created order. `changed:false`
      // (already live) is still success and still puts the persisted Task on the board.
      setTasks((current) => {
        const remaining = (current ?? []).filter((item) => item.id !== restored.id);
        return sortTasks(restored.deletedAt === null ? [...remaining, restored] : remaining);
      });
      if (restored.deletedAt === null) {
        setDeletedTasks((current) => (current ?? []).filter((item) => item.id !== restored.id));
        setNotice(
          `已恢复 Task「${restored.title}」到 ${restored.status} · ${STATUS_LABEL[restored.status]}。`,
        );
      }
    } catch (error) {
      // Keep the item in the deleted list and its error; the same button retries.
      setRestoreErrors((current) => ({
        ...current,
        [task.id]: `恢复失败：${errorMessage(error)}`,
      }));
    } finally {
      setRestoringTaskId(null);
    }
  }

  const projectList = projects ?? [];
  const projectHint =
    projects !== null && projects.length === 0
      ? '还没有已确认的 Project；Task 可以先保持未关联。'
      : '可选。已归档的 Project 会标注“已归档”；Task 不会自动关联或猜测 Project。';
  const hasUnknownProject =
    draft.projectId !== '' && !projectList.some((project) => project.id === draft.projectId);

  return (
    <div className="page-frame tasks-page">
      <PageHeader
        eyebrow="WORKSPACE / TASKS"
        title="Tasks"
        description="个人 Task 看板：六个状态固定展示、可自由流转，列内按优先级与截止日期稳定排序。进入 DONE 记录完成时间，CANCELLED 不视为完成。"
        actions={
          <>
            <Button
              variant="quiet"
              onClick={openDeletedList}
              disabled={!ready || busyTaskId !== null || lifecycleBusy}
            >
              已删除 Task…
            </Button>
            <Button
              onClick={openCreate}
              disabled={!ready || busyTaskId !== null || lifecycleBusy}
            >
              新建 Task
            </Button>
          </>
        }
      />

      {notice && (
        <p className="form-message is-saved task-notice" role="status">
          {notice}
        </p>
      )}

      {loading && tasks === null && (
        <StatePanel
          kind="loading"
          title="正在读取 Task 看板…"
          description="通过 Tauri IPC 读取本地 Task 与 Project 列表。"
        />
      )}

      {!loading && loadError !== null && (
        <StatePanel
          kind="error"
          title="无法读取 Task 看板"
          description={loadError}
          action={
            <Button
              onClick={() => {
                void loadBoard();
              }}
            >
              重试
            </Button>
          }
        />
      )}

      {ready && tasks !== null && projects !== null && (
        <>
          {tasks.length === 0 && (
            <StatePanel
              kind="empty"
              title="还没有 Task"
              description="创建第一个 Task 开始使用看板；它可以不关联任何 Project。"
              action={<Button onClick={openCreate}>创建第一个 Task</Button>}
            />
          )}
          <div className="task-board-toolbar">
            <p className="task-board-count">
              共 {tasks.length} 个 Task · 已完成 {completedTotal}
            </p>
            <p className="task-board-order">
              列内按 优先级（URGENT &gt; HIGH &gt; MEDIUM &gt; LOW &gt; 未设置）→ 截止日期（早→晚，未设置在后）→
              创建时间 → ID 排序。列顺序只是建议：任何 Task 都可以通过卡片上的状态选择移动到任意状态，不依赖拖拽。
            </p>
          </div>
          <div
            className="task-board"
            role="region"
            aria-label="Task 看板"
            aria-busy={busyTaskId !== null || formPending || lifecycleBusy}
          >
            {TASK_STATUSES.map((status) => {
              const columnTasks = tasks.filter((task) => task.status === status);
              return (
                <section
                  key={status}
                  className="task-column"
                  data-status={status}
                  aria-labelledby={`task-column-${status}`}
                >
                  <header className="task-column-head">
                    <h2 id={`task-column-${status}`}>
                      {status} {STATUS_LABEL[status]}
                    </h2>
                    <span className="task-column-count" aria-label={`${columnTasks.length} 个 Task`}>
                      {columnTasks.length}
                    </span>
                  </header>
                  {columnTasks.length === 0 ? (
                    <p className="task-column-empty">暂无 Task</p>
                  ) : (
                    <ul className="task-list" aria-label={`${status} Task`}>
                      {columnTasks.map((task) => (
                        <li key={task.id}>
                          <TaskCard
                            task={task}
                            project={projectList.find((project) => project.id === task.projectId)}
                            busy={busyTaskId === task.id}
                            controlsDisabled={busyTaskId !== null || lifecycleBusy}
                            actionError={taskErrors[task.id]}
                            onEdit={openEdit}
                            onDelete={openDeleteConfirm}
                            onMove={(current, target) => {
                              void moveTask(current, target);
                            }}
                          />
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              );
            })}
          </div>
        </>
      )}

      <Modal
        open={editor !== null}
        title={editor?.mode === 'edit' ? '编辑 Task' : '新建 Task'}
        onClose={closeEditor}
      >
        {editor !== null && (
          <form
            className="task-form"
            onSubmit={(event) => {
              void submitEditor(event);
            }}
            noValidate
          >
            <TextField
              label="标题"
              value={draft.title}
              onChange={(event) =>
                setDraft((current) => ({ ...current, title: event.target.value }))
              }
              disabled={formPending}
              maxLength={200}
              hint="必填，最多 200 个字符。"
              autoFocus
            />
            <TextAreaField
              label="描述"
              value={draft.description}
              onChange={(event) =>
                setDraft((current) => ({ ...current, description: event.target.value }))
              }
              disabled={formPending}
              maxLength={10000}
              rows={5}
              hint="可选，最多 10000 个字符。"
            />
            <SelectField
              label="Project"
              value={draft.projectId}
              onChange={(event) =>
                setDraft((current) => ({ ...current, projectId: event.target.value }))
              }
              disabled={formPending}
              hint={projectHint}
            >
              <option value="">未关联</option>
              {projectList.map((project) => (
                <option key={project.id} value={project.id}>
                  {projectLabel(project)}
                </option>
              ))}
              {hasUnknownProject && (
                <option value={draft.projectId}>未知 Project（保留当前关联）</option>
              )}
            </SelectField>
            <div className="task-form-optional-grid">
              <SelectField
                label="优先级"
                value={draft.priority}
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    priority: event.target.value as TaskPriority | '',
                  }))
                }
                disabled={formPending}
                hint="可选。排序权重：URGENT > HIGH > MEDIUM > LOW > 未设置。"
              >
                <option value="">未设置</option>
                {TASK_PRIORITIES.map((priority) => (
                  <option key={priority} value={priority}>
                    {priority} · {PRIORITY_LABEL[priority]}
                  </option>
                ))}
              </SelectField>
              <div className="task-form-date">
                <TextField
                  label="截止日期"
                  type="date"
                  value={draft.dueDate}
                  onChange={(event) =>
                    setDraft((current) => ({ ...current, dueDate: event.target.value }))
                  }
                  disabled={formPending}
                  hint="可选。本机日历日期 YYYY-MM-DD（0001–9999），不含时刻。"
                />
                <Button
                  variant="ghost"
                  onClick={() =>
                    setDraft((current) => ({ ...current, dueDate: '' }))
                  }
                  disabled={formPending || draft.dueDate === ''}
                >
                  清空日期
                </Button>
              </div>
            </div>
            <p className="task-form-note">
              一个 Task 最多直接归属一个 Project，可不关联。优先级与截止日期可选且可清空；截止日期只表示本机日历日期，
              不含时刻、不做时区换算，也不会发送提醒。Task 是 DevDesk 本地工作项，不会根据 Session 或 PR
              状态自动改变。
            </p>
            {formError && (
              <p className="form-message is-error" role="alert">
                {formError}
              </p>
            )}
            <div className="ui-modal-actions">
              <Button variant="ghost" onClick={closeEditor} disabled={formPending}>
                取消
              </Button>
              <Button type="submit" disabled={formPending}>
                {formPending
                  ? editor.mode === 'edit'
                    ? '正在保存…'
                    : '正在创建…'
                  : editor.mode === 'edit'
                    ? '保存修改'
                    : '创建 Task'}
              </Button>
            </div>
          </form>
        )}
      </Modal>

      <Modal
        open={deleteTarget !== null}
        title="删除 Task？"
        onClose={closeDeleteConfirm}
      >
        {deleteTarget !== null && (
          <div className="task-lifecycle-dialog">
            <p>
              将把 Task「<strong>{deleteTarget.title}</strong>」从看板、列计数与待办统计中隐藏。
              它的状态、完成时间、内容、Project 归属与原有 Activity 历史都会保留。
            </p>
            <p>
              这是可恢复的逻辑删除：Task 记录仍保留在本地 SQLite 中，可随时在「已删除
              Task…」中恢复。DevDesk 不提供物理删除或历史清理入口。
            </p>
            {deletePending && (
              <p className="task-lifecycle-pending" role="status">
                正在删除…，请稍候。
              </p>
            )}
            {deleteError && (
              <p className="form-message is-error" role="alert">
                {deleteError}
              </p>
            )}
            <div className="ui-modal-actions">
              <Button variant="ghost" onClick={closeDeleteConfirm} disabled={deletePending}>
                取消
              </Button>
              <Button
                onClick={() => {
                  void confirmDelete();
                }}
                disabled={deletePending}
              >
                {deletePending ? '正在删除…' : '删除 Task'}
              </Button>
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={deletedOpen}
        title="已删除 Task"
        onClose={closeDeletedList}
        width="wide"
      >
        <div className="task-deleted-panel">
          <p className="task-deleted-note">
            删除是逻辑删除：Task 的内容、原状态、优先级、截止日期、Project 归属与 Activity
            历史都保留在本地 SQLite 中。恢复后它会回到原状态列与原排序位置；DevDesk
            不提供物理删除 Task 或清理历史的入口。
          </p>
          {deletedLoading && (
            <StatePanel
              kind="loading"
              title="正在读取已删除的 Task…"
              description="通过 Tauri IPC 读取本地已逻辑删除的 Task。"
            />
          )}
          {!deletedLoading && deletedError !== null && (
            <StatePanel
              kind="error"
              title="无法读取已删除的 Task"
              description={deletedError}
              action={
                <Button
                  onClick={() => {
                    void loadDeletedTasks();
                  }}
                >
                  重试
                </Button>
              }
            />
          )}
          {!deletedLoading &&
            deletedError === null &&
            deletedTasks !== null &&
            deletedTasks.length === 0 && (
              <StatePanel
                kind="empty"
                title="没有已删除的 Task"
                description="从看板删除的 Task 会保留在这里，可随时恢复；记录与 Activity 历史仍保留，没有物理删除或历史清理入口。"
              />
            )}
          {!deletedLoading &&
            deletedError === null &&
            deletedTasks !== null &&
            deletedTasks.length > 0 && (
              <>
                <p className="task-deleted-order">
                  共 {deletedTasks.length} 个已删除的 Task · 按删除时间从新到旧排列，同一时间按 ID。
                </p>
                <ul className="task-deleted-list" aria-label="已删除的 Task">
                  {deletedTasks.map((task) => {
                    const restoring = restoringTaskId === task.id;
                    const restoringAny = restoringTaskId !== null;
                    const project = projectList.find((item) => item.id === task.projectId);
                    const projectText = project
                      ? projectLabel(project)
                      : task.projectId
                        ? '未知 Project'
                        : '未关联';
                    const deletedAt = task.deletedAt ?? 0;
                    return (
                      <li key={task.id}>
                        <article
                          className="task-deleted-item"
                          aria-label={`已删除的 Task「${task.title}」`}
                          aria-busy={restoring}
                        >
                          <div className="task-deleted-item-head">
                            <h3>{task.title}</h3>
                            <StatusBadge tone={statusTone(task.status)}>
                              {task.status} · {STATUS_LABEL[task.status]}
                            </StatusBadge>
                          </div>
                          {task.description && (
                            <p className="task-deleted-description">{task.description}</p>
                          )}
                          <p className="task-card-meta-row">
                            <span className="task-meta-label">优先级</span>
                            <span className="task-card-meta-value">
                              {task.priority
                                ? `${task.priority} · ${PRIORITY_LABEL[task.priority]}`
                                : '未设置'}
                            </span>
                          </p>
                          <p className="task-card-meta-row">
                            <span className="task-meta-label">截止日期</span>
                            {task.dueDate ? (
                              <time
                                className="task-card-meta-value task-card-due-date"
                                dateTime={task.dueDate}
                              >
                                {task.dueDate}
                              </time>
                            ) : (
                              <span className="task-card-meta-value">未设置</span>
                            )}
                          </p>
                          <p className="task-card-meta-row">
                            <span className="task-meta-label">Project</span>
                            <span className="task-card-meta-value">{projectText}</span>
                          </p>
                          <p className="task-deleted-time">
                            删除于{' '}
                            <time dateTime={isoDateTime(deletedAt)}>
                              {localTimestamp(deletedAt)}
                            </time>
                          </p>
                          {restoreErrors[task.id] && (
                            <p className="form-message is-error" role="alert">
                              {restoreErrors[task.id]}
                            </p>
                          )}
                          <div className="task-deleted-item-actions">
                            <Button
                              variant="quiet"
                              aria-label={
                                restoring
                                  ? `正在恢复 Task「${task.title}」`
                                  : `恢复 Task「${task.title}」`
                              }
                              disabled={restoringAny}
                              onClick={() => {
                                void restoreDeletedTask(task);
                              }}
                            >
                              {restoring ? '正在恢复…' : '恢复'}
                            </Button>
                          </div>
                        </article>
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
        </div>
      </Modal>
    </div>
  );
}
