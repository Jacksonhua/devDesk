import {
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
  type SyntheticEvent,
} from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowRightLeft,
  ArrowUpDown,
  CalendarDays,
  Check,
  ChevronDown,
  Flag,
  Folder,
  History,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';

import {
  errorMessage,
  tauriApi,
  type DesktopApi,
  type Project,
  type Task,
  type TaskPriority,
  type TaskStatus,
} from '../api';
import { dueDateSummary } from '../overview/overviewFormat';
import { ThemeToggleButton } from '../ThemeToggleButton';
import {
  Button,
  Modal,
  SelectField,
  StatePanel,
  StatusBadge,
  TextAreaField,
  TextField,
  type BadgeTone,
} from '../ui';
import { localDateKey } from './activityModel';
import { isoDateTime, localTimestamp } from './projectFormat';
import {
  filterTasks,
  resolveDropStatus,
  sortTasks as sortTaskList,
  taskCounts,
  type TaskSortKey,
} from './taskViewModel';
import { TaskLinksSection } from './TaskLinksSection';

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

const STATUS_DOT_CLASS: Record<TaskStatus, string> = {
  BACKLOG: 'is-backlog',
  TODO: 'is-todo',
  IN_PROGRESS: 'is-progress',
  REVIEW: 'is-review',
  DONE: 'is-done',
  CANCELLED: 'is-cancelled',
};

const PRIORITY_LABEL: Record<TaskPriority, string> = {
  LOW: '低',
  MEDIUM: '中',
  HIGH: '高',
  URGENT: '紧急',
};

const PRIORITY_CLASS: Record<TaskPriority, string> = {
  LOW: 'is-low',
  MEDIUM: 'is-medium',
  HIGH: 'is-high',
  URGENT: 'is-urgent',
};

const SORT_OPTIONS: ReadonlyArray<{
  value: TaskSortKey;
  label: string;
  description: string;
}> = [
  {
    value: 'default',
    label: '默认排序',
    description: '优先级 → 截止日期 → 创建时间',
  },
  {
    value: 'dueDate',
    label: '截止日期优先',
    description: '近的在前，未设日期在后',
  },
  {
    value: 'createdAt',
    label: '最近创建',
    description: '新建的在前',
  },
];

function statusTone(status: TaskStatus): BadgeTone {
  if (status === 'DONE') return 'success';
  if (status === 'IN_PROGRESS') return 'info';
  if (status === 'REVIEW') return 'attention';
  return 'neutral';
}

function projectLabel(project: Project): string {
  return project.status === 'archived' ? `${project.name}（已归档）` : project.name;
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

interface MenuState {
  taskId: string;
  top: number;
  left: number;
}

function useTaskFormDraftState() {
  const [draft, setDraft] = useState<TaskDraft>(EMPTY_DRAFT);
  return {
    draft,
    updateDraft: (patch: Partial<TaskDraft>) =>
      setDraft((current) => ({ ...current, ...patch })),
    setDraft,
  };
}

function TaskFormFields({
  draft,
  updateDraft,
  projectList,
  projectHint,
  hasUnknownProject,
  formPending,
}: {
  draft: TaskDraft;
  updateDraft: (patch: Partial<TaskDraft>) => void;
  projectList: Project[];
  projectHint: string;
  hasUnknownProject: boolean;
  formPending: boolean;
}) {
  return (
    <>
      <TextField
        label="标题"
        value={draft.title}
        onChange={(event) => updateDraft({ title: event.target.value })}
        disabled={formPending}
        maxLength={200}
        hint="必填，最多 200 个字符。"
        autoFocus
      />
      <TextAreaField
        label="描述"
        value={draft.description}
        onChange={(event) => updateDraft({ description: event.target.value })}
        disabled={formPending}
        maxLength={10000}
        rows={5}
        hint="可选，最多 10000 个字符。"
      />
      <SelectField
        label="Project"
        value={draft.projectId}
        onChange={(event) => updateDraft({ projectId: event.target.value })}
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
            updateDraft({ priority: event.target.value as TaskPriority | '' })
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
            onChange={(event) => updateDraft({ dueDate: event.target.value })}
            disabled={formPending}
            hint="可选。本机日历日期 YYYY-MM-DD（0001–9999），不含时刻。"
          />
          <Button
            variant="ghost"
            onClick={() => updateDraft({ dueDate: '' })}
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
    </>
  );
}

function TaskCard({
  task,
  projectText,
  dueLabel,
  overdue,
  busy,
  controlsDisabled,
  actionError,
  selected,
  menuOpen,
  isDragging,
  canDrag,
  onOpen,
  onToggleMenu,
  onDragStart,
  onDragEnd,
}: {
  task: Task;
  projectText: string | null;
  dueLabel: string | null;
  overdue: boolean;
  busy: boolean;
  controlsDisabled: boolean;
  actionError: string | undefined;
  selected: boolean;
  menuOpen: boolean;
  isDragging: boolean;
  canDrag: boolean;
  onOpen: () => void;
  onToggleMenu: (button: HTMLButtonElement) => void;
  onDragStart: (event: DragEvent<HTMLElement>, task: Task) => void;
  onDragEnd: () => void;
}) {
  const titleId = `task-title-${task.id}`;
  const cardClass = [
    'task-card',
    task.status === 'DONE' ? 'is-done' : '',
    task.status === 'CANCELLED' ? 'is-cancelled' : '',
    selected ? 'is-selected' : '',
    isDragging ? 'is-dragging' : '',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <article
      className={cardClass}
      data-task-id={task.id}
      data-status={task.status}
      aria-labelledby={titleId}
      aria-busy={busy}
      draggable={canDrag}
      onDragStart={(event) => onDragStart(event, task)}
      onDragEnd={onDragEnd}
    >
      <div className="task-card-top">
        <h3 id={titleId} className="task-card-title" title={task.title}>{task.title}</h3>
        <button
          className="task-more-button"
          type="button"
          aria-label={`更多操作：${task.title}`}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          disabled={controlsDisabled || busy}
          draggable={false}
          onClick={(event) => onToggleMenu(event.currentTarget)}
        >
          <MoreHorizontal size={16} strokeWidth={1.7} aria-hidden="true" />
        </button>
      </div>
      {task.description && <p className="task-card-description">{task.description}</p>}
      <div className="task-card-meta">
        <span className={`task-card-project${projectText === null ? ' is-unlinked' : ''}`}>
          {projectText === null ? (
            '未关联'
          ) : (
            <>
              <Folder size={12} strokeWidth={1.7} aria-hidden="true" />
              <span>{projectText}</span>
            </>
          )}
        </span>
        {task.priority && (
          <span
            className={`task-priority ${PRIORITY_CLASS[task.priority]}`}
            title={`优先级：${task.priority} · ${PRIORITY_LABEL[task.priority]}`}
          >
            <Flag size={12} strokeWidth={1.7} aria-hidden="true" />
            {PRIORITY_LABEL[task.priority]}
          </span>
        )}
        {task.dueDate && dueLabel !== null && (
          <span
            className={`task-due${overdue ? ' is-overdue' : ''}`}
            title={`截止日期：${task.dueDate}`}
          >
            <CalendarDays size={12} strokeWidth={1.7} aria-hidden="true" />
            <time dateTime={task.dueDate}>{dueLabel}</time>
          </span>
        )}
      </div>
      {busy && (
        <p className="task-card-pending" role="status">正在保存状态…</p>
      )}
      {actionError && (
        <p className="task-card-error" role="alert">{actionError}</p>
      )}
      <button
        type="button"
        className="task-card-open"
        aria-label={`打开 Task 详情：${task.title}`}
        title="打开任务详情；拖到其他列可修改状态"
        disabled={controlsDisabled}
        draggable={canDrag}
        onClick={onOpen}
      />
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
  const { draft, updateDraft, setDraft } = useTaskFormDraftState();
  const [formError, setFormError] = useState<string | null>(null);
  const [formPending, setFormPending] = useState(false);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [moveTarget, setMoveTarget] = useState<Task | null>(null);
  const moveFocusTaskIdRef = useRef<string | null>(null);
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

  const [query, setQuery] = useState('');
  const [projectFilter, setProjectFilter] = useState('all');
  const [priorityFilter, setPriorityFilter] = useState<'all' | 'none' | TaskPriority>('all');
  const [sortKey, setSortKey] = useState<TaskSortKey>('default');
  const [sortOpen, setSortOpen] = useState(false);
  const [collapsedColumns, setCollapsedColumns] = useState<Record<'DONE' | 'CANCELLED', boolean>>({
    DONE: false,
    CANCELLED: false,
  });
  const [menuState, setMenuState] = useState<MenuState | null>(null);
  const draggingTaskRef = useRef<string | null>(null);
  const [draggingTaskId, setDraggingTaskId] = useState<string | null>(null);
  const [dragOverStatus, setDragOverStatus] = useState<TaskStatus | null>(null);
  const dragPointerXRef = useRef<number | null>(null);
  const drawerRef = useRef<HTMLElement | null>(null);

  async function loadBoard() {
    setLoading(true);
    setLoadError(null);
    try {
      // Tasks and the Projects used for attribution are read together. If either read fails
      // the board shows an honest error instead of rendering Tasks without Project labels.
      const [nextTasks, nextProjects] = await Promise.all([api.listTasks(), api.listProjects()]);
      // list_tasks is contractually active-only; never include a row carrying a deleted marker.
      setTasks(sortTaskList(nextTasks.filter((task) => task.deletedAt === null)));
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

  // Close the sort popover and card menu when interacting outside them.
  useEffect(() => {
    if (menuState === null && !sortOpen) return;
    function onPointerDown(event: PointerEvent) {
      const target = event.target instanceof Element ? event.target : null;
      if (
        menuState !== null &&
        !target?.closest('.task-more-menu') &&
        !target?.closest('.task-more-button')
      ) {
        setMenuState(null);
      }
      if (sortOpen && !target?.closest('.task-sort')) setSortOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      if (menuState !== null) setMenuState(null);
      if (sortOpen) setSortOpen(false);
    }
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuState, sortOpen]);

  // The "move" dialog is opened from a menu item that unmounts with the menu. Return focus
  // to the (possibly relocated) card's more button once the dialog closes.
  useEffect(() => {
    if (moveTarget !== null) return;
    const taskId = moveFocusTaskIdRef.current;
    if (taskId === null) return;
    moveFocusTaskIdRef.current = null;
    const focusFrame = window.requestAnimationFrame(() => {
      const card = Array.from(document.querySelectorAll<HTMLElement>('.task-card')).find(
        (item) => item.dataset.taskId === taskId,
      );
      const trigger = card?.querySelector<HTMLButtonElement>('.task-more-button');
      if (trigger && !trigger.disabled) trigger.focus();
    });
    return () => window.cancelAnimationFrame(focusFrame);
  }, [moveTarget]);

  // The right-hand detail drawer is a modal surface. Move focus inside on open and restore
  // the trigger on close; keep this separate from pending/dialog state so a nested confirm
  // dialog never steals or restores the drawer's focus.
  useEffect(() => {
    if (selectedTaskId === null) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusFrame = window.requestAnimationFrame(() => {
      const drawer = drawerRef.current;
      if (!drawer) return;
      const current = document.activeElement;
      if (current instanceof HTMLElement && current !== drawer && drawer.contains(current)) return;
      const initial =
        drawer.querySelector<HTMLElement>('[data-drawer-initial-focus]') ??
        drawer.querySelector<HTMLElement>(
          'button:not([disabled]), select:not([disabled]), input:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
        ) ??
        drawer;
      initial.focus();
    });
    return () => {
      window.cancelAnimationFrame(focusFrame);
      if (previous?.isConnected) previous.focus();
    };
  }, [selectedTaskId]);

  // While the drawer is the top layer, Tab stays inside it and Escape closes it.
  useEffect(() => {
    if (selectedTaskId === null) return;
    function onKeyDown(event: KeyboardEvent) {
      if (deleteTarget !== null) return;
      if (event.key === 'Tab') {
        const drawer = drawerRef.current;
        if (!drawer) return;
        const focusable = Array.from(
          drawer.querySelectorAll<HTMLElement>(
            'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        ).filter((element) => element.getClientRects().length > 0);
        if (focusable.length === 0) {
          event.preventDefault();
          drawer.focus();
          return;
        }
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement;
        if (!drawer.contains(active)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        } else if (event.shiftKey && active === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && active === last) {
          event.preventDefault();
          first.focus();
        }
        return;
      }
      if (event.key !== 'Escape' || formPending) return;
      setEditor((current) => (current?.mode === 'edit' ? null : current));
      setSelectedTaskId(null);
      setFormError(null);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedTaskId, formPending, deleteTarget]);

  const ready = !loading && loadError === null && tasks !== null && projects !== null;
  const lifecycleBusy = deletePending || restoringTaskId !== null;
  const selectedTask = tasks?.find((task) => task.id === selectedTaskId) ?? null;
  const drawerEditing =
    selectedTask !== null && editor?.mode === 'edit' && editor.taskId === selectedTask.id;
  const menuTask = menuState ? tasks?.find((task) => task.id === menuState.taskId) ?? null : null;
  const moveDialogDisabled = busyTaskId !== null || lifecycleBusy || formPending;
  const moveDialogPending = moveTarget !== null && busyTaskId === moveTarget.id;
  const moveDialogError = moveTarget === null ? undefined : taskErrors[moveTarget.id];
  const moveFirstEnabledStatus =
    moveTarget === null
      ? null
      : TASK_STATUSES.find((status) => status !== moveTarget.status) ?? null;

  const projectList = projects ?? [];
  const todayKey = localDateKey(Date.now());
  const filters = { query, project: projectFilter, priority: priorityFilter };
  const visibleTasks =
    tasks === null ? [] : sortTaskList(filterTasks(tasks, filters), sortKey);
  const counts = taskCounts(visibleTasks);
  const sortLabel = SORT_OPTIONS.find((option) => option.value === sortKey)?.label ?? '默认排序';
  const filtersActive = query.trim() !== '' || projectFilter !== 'all' || priorityFilter !== 'all';

  const dragDisabled =
    busyTaskId !== null ||
    lifecycleBusy ||
    formPending ||
    moveTarget !== null ||
    selectedTaskId !== null ||
    editor !== null;

  function openCreate() {
    if (!ready || busyTaskId !== null || lifecycleBusy || formPending) return;
    setMenuState(null);
    setSelectedTaskId(null);
    setDraft(EMPTY_DRAFT);
    setFormError(null);
    setEditor({ mode: 'create' });
  }

  function beginEdit(task: Task) {
    if (busyTaskId !== null || lifecycleBusy || formPending) return;
    setMenuState(null);
    setSelectedTaskId(task.id);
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
    if (formPending) return;
    if (editor?.mode === 'edit') {
      setSelectedTaskId(null);
    }
    setEditor(null);
    setFormError(null);
  }

  function closeDrawer() {
    if (formPending) return;
    if (editor?.mode === 'edit') {
      setEditor(null);
      setFormError(null);
    }
    setSelectedTaskId(null);
  }

  function openTaskView(task: Task) {
    if (busyTaskId !== null || lifecycleBusy || formPending) return;
    setMenuState(null);
    setEditor(null);
    setFormError(null);
    setSelectedTaskId(task.id);
  }

  function openMoveDialog(task: Task) {
    if (busyTaskId !== null || lifecycleBusy || formPending) return;
    setMenuState(null);
    setTaskErrors((current) => {
      const next = { ...current };
      delete next[task.id];
      return next;
    });
    moveFocusTaskIdRef.current = task.id;
    setMoveTarget(task);
  }

  function closeMoveDialog() {
    if (busyTaskId !== null || lifecycleBusy || formPending) return;
    setMoveTarget(null);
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
        return sortTaskList(
          editor.mode === 'create'
            ? [...list, saved]
            : list.map((task) => (task.id === saved.id ? saved : task)),
        );
      });
      setEditor(null);
      setSelectedTaskId(null);
      setNotice(editor.mode === 'create' ? '已创建 Task。' : '已保存 Task。');
    } catch (error) {
      // Keep the dialog/drawer, every field and the user's edits so the call can be retried.
      setFormError(errorMessage(error));
    } finally {
      setFormPending(false);
    }
  }

  async function moveTask(task: Task, target: TaskStatus): Promise<boolean> {
    if (busyTaskId !== null || lifecycleBusy || formPending || task.status === target) {
      return false;
    }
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
        sortTaskList((current ?? []).map((item) => (item.id === updated.id ? updated : item))),
      );
      setNotice(`状态已更新：${updated.status} · ${STATUS_LABEL[updated.status]}`);
      return true;
    } catch (error) {
      // No optimistic move: the card stays in the last persisted column and shows the error.
      setTaskErrors((current) => ({
        ...current,
        [task.id]: `移动失败：${errorMessage(error)}`,
      }));
      return false;
    } finally {
      setBusyTaskId(null);
    }
  }

  async function moveTaskFromDialog(target: TaskStatus) {
    const task = moveTarget;
    if (task === null) return;
    if (await moveTask(task, target)) setMoveTarget(null);
  }

  function openDeleteConfirm(task: Task) {
    if (busyTaskId !== null || lifecycleBusy || formPending) return;
    setMenuState(null);
    setDeleteError(null);
    setDeleteTarget(task);
    setNotice(null);
  }

  function closeDeleteConfirm() {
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
      // `changed: false` (already deleted) is still success: it leaves every live column.
      setTasks((current) => (current ?? []).filter((task) => task.id !== result.task.id));
      setSelectedTaskId((current) => (current === result.task.id ? null : current));
      setEditor((current) =>
        current?.mode === 'edit' && current.taskId === result.task.id ? null : current,
      );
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
      setTasks((current) => {
        const remaining = (current ?? []).filter((item) => item.id !== restored.id);
        return sortTaskList(restored.deletedAt === null ? [...remaining, restored] : remaining);
      });
      if (restored.deletedAt === null) {
        setDeletedTasks((current) => (current ?? []).filter((item) => item.id !== restored.id));
        setNotice(
          `已恢复 Task「${restored.title}」到 ${restored.status} · ${STATUS_LABEL[restored.status]}。`,
        );
      }
    } catch (error) {
      setRestoreErrors((current) => ({
        ...current,
        [task.id]: `恢复失败：${errorMessage(error)}`,
      }));
    } finally {
      setRestoringTaskId(null);
    }
  }

  function openTaskMenu(taskId: string, button: HTMLButtonElement) {
    if (busyTaskId !== null || lifecycleBusy || formPending) return;
    if (menuState?.taskId === taskId) {
      setMenuState(null);
      return;
    }
    const rect = button.getBoundingClientRect();
    const width = 158;
    const height = 86;
    const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8));
    const below = rect.bottom + 5;
    const top =
      below + height > window.innerHeight
        ? Math.max(8, rect.top - height - 5)
        : below;
    setMenuState({ taskId, top, left });
  }

  function clearDragState() {
    dragPointerXRef.current = null;
    draggingTaskRef.current = null;
    setDraggingTaskId(null);
    setDragOverStatus(null);
  }

  function handleCardDragStart(event: DragEvent<HTMLElement>, task: Task) {
    if (dragDisabled) {
      event.preventDefault();
      return;
    }
    setMenuState(null);
    const card = event.currentTarget;
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      try {
        event.dataTransfer.setData('text/plain', task.id);
      } catch {
        // Some test environments expose a minimal DataTransfer; the ref remains authoritative.
      }
      // The draggable click overlay is transparent; use the whole card (and the actual press
      // offset) so the pointer carries a real card instead of an almost-empty drag ghost.
      if (typeof event.dataTransfer.setDragImage === 'function') {
        const rect = card.getBoundingClientRect();
        const offsetX = Math.max(0, Math.min(rect.width, event.clientX - rect.left));
        const offsetY = Math.max(0, Math.min(rect.height, event.clientY - rect.top));
        try {
          event.dataTransfer.setDragImage(card, offsetX, offsetY);
        } catch {
          // Keep native drag working even if a host does not implement the drag image.
        }
      }
    }
    draggingTaskRef.current = task.id;
    setDraggingTaskId(task.id);
  }

  function handleCardDragEnd() {
    clearDragState();
  }

  function dropStatusAtPointer(board: HTMLElement, pointerX: number): TaskStatus | null {
    const spans = Array.from(
      board.querySelectorAll<HTMLElement>('.task-column[data-status]'),
    ).flatMap((item) => {
      const status = item.dataset.status as TaskStatus | undefined;
      if (status === undefined || !(TASK_STATUSES as string[]).includes(status)) return [];
      const rect = item.getBoundingClientRect();
      return [{ status, left: rect.left, right: rect.right }];
    });
    if (!spans.some((span) => span.right > span.left)) return null;
    return resolveDropStatus(spans, pointerX);
  }

  function dropStatusFor(event: DragEvent<HTMLDivElement>): TaskStatus | null {
    // Never trust event.target here: during native drag auto-scroll the pointer can end up
    // over a different column than the element Chromium previously accepted.
    const fromPointer = dropStatusAtPointer(event.currentTarget, event.clientX);
    if (fromPointer !== null) return fromPointer;
    const target = event.target instanceof Element ? event.target : null;
    const targetStatus = target?.closest<HTMLElement>('.task-column[data-status]')?.dataset.status;
    return targetStatus !== undefined && (TASK_STATUSES as string[]).includes(targetStatus)
      ? (targetStatus as TaskStatus)
      : null;
  }

  function handleBoardDragOver(event: DragEvent<HTMLDivElement>) {
    const taskId = draggingTaskRef.current;
    if (taskId === null || busyTaskId !== null || lifecycleBusy || formPending) return;
    const task = tasks?.find((item) => item.id === taskId);
    if (!task) return;
    dragPointerXRef.current = event.clientX;
    // Include gaps, blank board space and the full-height empty columns: the drop target
    // follows the pointer's X position across the whole board, not just short column boxes.
    const status = dropStatusFor(event);
    if (status === null) return;
    if (task.status === status) {
      if (dragOverStatus !== null) setDragOverStatus(null);
      return;
    }
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    if (dragOverStatus !== status) setDragOverStatus(status);
  }

  function handleBoardScroll(event: SyntheticEvent<HTMLDivElement>) {
    const taskId = draggingTaskRef.current;
    const pointerX = dragPointerXRef.current;
    if (taskId === null || pointerX === null) return;
    const task = tasks?.find((item) => item.id === taskId);
    const board = event.currentTarget.querySelector<HTMLElement>('.task-board');
    if (!task || !board) return;
    // Chromium's native drag auto-scroll moves the columns without moving the pointer.
    // Re-resolve the highlight from the current column rects and the saved pointer X.
    const status = dropStatusAtPointer(board, pointerX);
    if (status === null) return;
    if (task.status === status) {
      if (dragOverStatus !== null) setDragOverStatus(null);
      return;
    }
    if (dragOverStatus !== status) setDragOverStatus(status);
  }

  function handleBoardDragLeave(event: DragEvent<HTMLDivElement>) {
    if (draggingTaskRef.current === null) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const outside =
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom;
    if (!outside) return;
    dragPointerXRef.current = null;
    if (dragOverStatus !== null) setDragOverStatus(null);
  }

  function handleBoardDrop(event: DragEvent<HTMLDivElement>) {
    const transferId =
      typeof event.dataTransfer?.getData === 'function'
        ? event.dataTransfer.getData('text/plain')
        : '';
    const taskId = draggingTaskRef.current ?? (transferId || null);
    const status = dropStatusFor(event);
    clearDragState();
    if (taskId === null || status === null) return;
    const task = tasks?.find((item) => item.id === taskId);
    if (!task || task.status === status) return;
    event.preventDefault();
    void moveTask(task, status);
  }

  function dueFor(task: Task): { label: string | null; overdue: boolean } {
    if (task.dueDate === null) return { label: null, overdue: false };
    const summary = dueDateSummary(task.dueDate, todayKey);
    if (task.dueDate === todayKey) return { label: '今天截止', overdue: false };
    if (task.dueDate < todayKey) {
      return { label: `已逾期 · ${summary.shortDate ?? task.dueDate}`, overdue: true };
    }
    return { label: summary.shortDate ?? task.dueDate, overdue: false };
  }

  function projectTextFor(task: Task): string | null {
    const project = projectList.find((item) => item.id === task.projectId);
    if (project) return projectLabel(project);
    return task.projectId ? '未知 Project' : null;
  }

  const projectHint =
    projects !== null && projects.length === 0
      ? '还没有已确认的 Project；Task 可以先保持未关联。'
      : '可选。已归档的 Project 会标注“已归档”；Task 不会自动关联或猜测 Project。';
  const hasUnknownProject =
    draft.projectId !== '' && !projectList.some((project) => project.id === draft.projectId);

  return (
    <div className="page-frame tasks-page tasks-index-page">
      <header className="tasks-index-header">
        <div>
          <h1>Tasks</h1>
          <p className="tasks-index-description">管理你的个人任务。</p>
        </div>
        <div className="tasks-index-actions">
          <button
            className="task-icon-button"
            type="button"
            aria-label="已删除 Task…"
            title="已删除 Task…"
            disabled={!ready || busyTaskId !== null || lifecycleBusy}
            onClick={openDeletedList}
          >
            <History size={16} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <ThemeToggleButton />
          <Button
            onClick={openCreate}
            disabled={!ready || busyTaskId !== null || lifecycleBusy}
          >
            <Plus size={15} strokeWidth={1.8} aria-hidden="true" />
            新建 Task
          </Button>
        </div>
      </header>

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
            <p className="task-empty-note">
              <strong>还没有 Task</strong>。点击右上角「新建 Task」创建第一个。
            </p>
          )}

          <section className="tasks-toolbar" aria-label="任务筛选与排序">
            <div className="task-search">
              <Search size={14} strokeWidth={1.75} aria-hidden="true" />
              <input
                type="search"
                aria-label="搜索任务"
                placeholder="搜索任务…"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                autoComplete="off"
              />
            </div>
            <div className="task-filter is-project">
              <select
                aria-label="按项目筛选"
                value={projectFilter}
                onChange={(event) => setProjectFilter(event.target.value)}
              >
                <option value="all">全部项目</option>
                <option value="none">未关联</option>
                {projectList.map((project) => (
                  <option key={project.id} value={project.id}>
                    {projectLabel(project)}
                  </option>
                ))}
              </select>
              <ChevronDown size={13} strokeWidth={1.8} aria-hidden="true" />
            </div>
            <div className="task-filter is-priority">
              <select
                aria-label="按优先级筛选"
                value={priorityFilter}
                onChange={(event) =>
                  setPriorityFilter(event.target.value as 'all' | 'none' | TaskPriority)
                }
              >
                <option value="all">全部优先级</option>
                <option value="URGENT">紧急</option>
                <option value="HIGH">高</option>
                <option value="MEDIUM">中</option>
                <option value="LOW">低</option>
                <option value="none">未设置</option>
              </select>
              <ChevronDown size={13} strokeWidth={1.8} aria-hidden="true" />
            </div>
            <div className="task-sort">
              <button
                className="task-sort-trigger"
                type="button"
                aria-label={`排序方式：${sortLabel}`}
                aria-haspopup="listbox"
                aria-expanded={sortOpen}
                onClick={() => setSortOpen((current) => !current)}
              >
                <ArrowUpDown size={14} strokeWidth={1.75} aria-hidden="true" />
                <span>{sortLabel}</span>
                <ChevronDown size={14} strokeWidth={1.75} aria-hidden="true" />
              </button>
              {sortOpen && (
                <div className="sort-popover" role="listbox" aria-label="排序方式">
                  <p className="sort-popover-heading">排序方式</p>
                  {SORT_OPTIONS.map((option) => {
                    const selected = option.value === sortKey;
                    return (
                      <button
                        key={option.value}
                        className={`sort-option${selected ? ' is-selected' : ''}`}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        onClick={() => {
                          setSortKey(option.value);
                          setSortOpen(false);
                        }}
                      >
                        <span>
                          <strong>{option.label}</strong>
                          <small>{option.description}</small>
                        </span>
                        {selected && <Check size={14} strokeWidth={1.8} aria-hidden="true" />}
                      </button>
                    );
                  })}
                  <p className="sort-popover-note">
                    默认排序沿用原有规则；其余选项只改变当前视图顺序。
                  </p>
                </div>
              )}
            </div>
            {filtersActive && (
              <button
                className="task-clear-filters"
                type="button"
                onClick={() => {
                  setQuery('');
                  setProjectFilter('all');
                  setPriorityFilter('all');
                }}
              >
                清除筛选
              </button>
            )}
          </section>

          <dl className="task-overview" aria-label="任务数量概览">
            <div className="task-overview-item" data-metric="all">
              <dt>全部任务</dt>
              <dd>{counts.all}</dd>
            </div>
            <div className="task-overview-item" data-metric="unfinished">
              <dt>未完成任务</dt>
              <dd>{counts.unfinished}</dd>
            </div>
            <div className="task-overview-item" data-metric="completed">
              <dt>已完成任务</dt>
              <dd>{counts.completed}</dd>
            </div>
            <div className="task-overview-item is-cancelled" data-metric="cancelled">
              <dt>已取消</dt>
              <dd>{counts.cancelled}</dd>
            </div>
          </dl>

          <div
            className="task-board-scroll"
            role="region"
            aria-label="Task 看板，可横向滚动"
            tabIndex={0}
            onScroll={handleBoardScroll}
          >
            <div
              className="task-board"
              role="region"
              aria-label="Task 看板"
              aria-busy={busyTaskId !== null || formPending || lifecycleBusy}
              onDragEnter={handleBoardDragOver}
              onDragOver={handleBoardDragOver}
              onDragLeave={handleBoardDragLeave}
              onDrop={handleBoardDrop}
            >
              {TASK_STATUSES.map((status) => {
                const columnTasks = visibleTasks.filter((task) => task.status === status);
                const collapsible = status === 'DONE' || status === 'CANCELLED';
                const collapsed = collapsible && collapsedColumns[status];
                return (
                  <section
                    key={status}
                    className={`task-column${collapsed ? ' is-collapsed' : ''}${dragOverStatus === status ? ' is-drop-target' : ''}`}
                    data-status={status}
                    aria-labelledby={`task-column-${status}`}
                  >
                    <header className="task-column-head">
                      <h2
                        id={`task-column-${status}`}
                        className="task-column-title"
                        aria-label={`${STATUS_LABEL[status]} ${status}`}
                      >
                        <i
                          className={`task-status-dot ${STATUS_DOT_CLASS[status]}`}
                          aria-hidden="true"
                        />
                        <span>{STATUS_LABEL[status]}</span>
                        <span className="task-status-code">{status}</span>
                      </h2>
                      <div className="task-column-side">
                        <span
                          className="task-column-count"
                          aria-label={`${columnTasks.length} 个任务`}
                        >
                          {columnTasks.length}
                        </span>
                        {collapsible && (
                          <button
                            className="task-column-collapse"
                            type="button"
                            aria-label={`${collapsed ? '展开' : '收起'}${STATUS_LABEL[status]}列`}
                            aria-expanded={!collapsed}
                            onClick={() =>
                              setCollapsedColumns((current) => ({
                                ...current,
                                [status]: !current[status],
                              }))
                            }
                          >
                            <ChevronDown size={14} strokeWidth={1.75} aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </header>
                    {collapsed ? null : columnTasks.length === 0 ? (
                      <p className="task-column-empty">暂无任务</p>
                    ) : (
                      <ul className="task-list" aria-label={`${STATUS_LABEL[status]}任务`}>
                        {columnTasks.map((task) => {
                          const due = dueFor(task);
                          return (
                            <li key={task.id}>
                              <TaskCard
                                task={task}
                                projectText={projectTextFor(task)}
                                dueLabel={due.label}
                                overdue={due.overdue}
                                busy={busyTaskId === task.id}
                                controlsDisabled={
                                  busyTaskId !== null || lifecycleBusy || formPending
                                }
                                actionError={taskErrors[task.id]}
                                selected={selectedTaskId === task.id}
                                menuOpen={menuState?.taskId === task.id}
                                isDragging={draggingTaskId === task.id}
                                canDrag={!dragDisabled}
                                onOpen={() => openTaskView(task)}
                                onToggleMenu={(button) => openTaskMenu(task.id, button)}
                                onDragStart={handleCardDragStart}
                                onDragEnd={handleCardDragEnd}
                              />
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </section>
                );
              })}
            </div>
          </div>
        </>
      )}

      {menuState !== null &&
        menuTask !== null &&
        createPortal(
          <div
            className="task-more-menu"
            role="menu"
            aria-label="更多操作"
            style={{ top: menuState.top, left: menuState.left }}
          >
            <button
              type="button"
              role="menuitem"
              aria-label={`移动 Task「${menuTask.title}」`}
              disabled={moveDialogDisabled}
              onClick={() => openMoveDialog(menuTask)}
            >
              <ArrowRightLeft size={14} strokeWidth={1.75} aria-hidden="true" />
              移动到…
            </button>
            <button
              type="button"
              role="menuitem"
              aria-label={`编辑 Task「${menuTask.title}」`}
              onClick={() => beginEdit(menuTask)}
            >
              <Pencil size={14} strokeWidth={1.75} aria-hidden="true" />
              编辑
            </button>
            <hr />
            <button
              type="button"
              role="menuitem"
              className="is-danger"
              aria-label={`删除 Task「${menuTask.title}」`}
              onClick={() => {
                setMenuState(null);
                openDeleteConfirm(menuTask);
              }}
            >
              <Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />
              删除
            </button>
          </div>,
          document.body,
        )}

      {selectedTask !== null && (
        <div className="task-drawer-layer">
          <div className="task-drawer-scrim" onClick={closeDrawer} aria-hidden="true" />
          <aside
            ref={drawerRef}
            className="task-drawer"
            role="dialog"
            aria-modal="true"
            aria-label={drawerEditing ? '编辑 Task' : `任务详情：${selectedTask.title}`}
            tabIndex={-1}
          >
            <header className="task-drawer-head">
              <div className="drawer-status">
                <i
                  className={`task-status-dot ${STATUS_DOT_CLASS[selectedTask.status]}`}
                  aria-hidden="true"
                />
                <span>{STATUS_LABEL[selectedTask.status]}</span>
                <code>{selectedTask.status}</code>
              </div>
              <button
                type="button"
                className="task-icon-button"
                aria-label="关闭任务详情"
                title="关闭"
                data-drawer-initial-focus
                disabled={formPending}
                onClick={closeDrawer}
              >
                <X size={16} strokeWidth={1.8} aria-hidden="true" />
              </button>
            </header>

            <div className="task-drawer-body">
              {drawerEditing ? (
                <form
                  id="task-drawer-edit-form"
                  className="task-form task-drawer-form"
                  onSubmit={(event) => {
                    void submitEditor(event);
                  }}
                  noValidate
                >
                  <TaskFormFields
                    draft={draft}
                    updateDraft={updateDraft}
                    projectList={projectList}
                    projectHint={projectHint}
                    hasUnknownProject={hasUnknownProject}
                    formPending={formPending}
                  />
                  {formError && (
                    <p className="form-message is-error" role="alert">
                      {formError}
                    </p>
                  )}
                </form>
              ) : (
                <>
                  <h2 className="task-drawer-title">{selectedTask.title}</h2>
                  <p
                    className={`task-drawer-description${selectedTask.description ? '' : ' is-empty'}`}
                  >
                    {selectedTask.description ?? '暂无描述'}
                  </p>
                  <dl className="task-drawer-properties">
                    <div>
                      <dt>所属项目</dt>
                      <dd>
                        {projectTextFor(selectedTask) === null ? (
                          <span className="drawer-value-muted">未关联</span>
                        ) : (
                          <span className="drawer-inline-value">
                            <Folder size={13} strokeWidth={1.7} aria-hidden="true" />
                            {projectTextFor(selectedTask)}
                          </span>
                        )}
                      </dd>
                    </div>
                    <div>
                      <dt>优先级</dt>
                      <dd>
                        {selectedTask.priority ? (
                          <span
                            className={`drawer-inline-value task-priority ${PRIORITY_CLASS[selectedTask.priority]}`}
                          >
                            <Flag size={13} strokeWidth={1.7} aria-hidden="true" />
                            {selectedTask.priority} · {PRIORITY_LABEL[selectedTask.priority]}
                          </span>
                        ) : (
                          <span className="drawer-value-muted">未设置</span>
                        )}
                      </dd>
                    </div>
                    <div>
                      <dt>状态</dt>
                      <dd>
                        <span className="task-drawer-status-value">
                          <i
                            className={`task-status-dot ${STATUS_DOT_CLASS[selectedTask.status]}`}
                            aria-hidden="true"
                          />
                          {STATUS_LABEL[selectedTask.status]} · {selectedTask.status}
                        </span>
                      </dd>
                    </div>
                    <div>
                      <dt>截止日期</dt>
                      <dd>
                        {selectedTask.dueDate ? (
                          <time dateTime={selectedTask.dueDate}>{selectedTask.dueDate}</time>
                        ) : (
                          <span className="drawer-value-muted">未设置</span>
                        )}
                      </dd>
                    </div>
                    <div>
                      <dt>创建时间</dt>
                      <dd>
                        <time dateTime={isoDateTime(selectedTask.createdAt)}>
                          {localTimestamp(selectedTask.createdAt)}
                        </time>
                      </dd>
                    </div>
                    {selectedTask.status === 'DONE' && selectedTask.completedAt !== null && (
                      <div>
                        <dt>完成时间</dt>
                        <dd>
                          <time dateTime={isoDateTime(selectedTask.completedAt)}>
                            {localTimestamp(selectedTask.completedAt)}
                          </time>
                        </dd>
                      </div>
                    )}
                  </dl>
                  <TaskLinksSection api={api} taskId={selectedTask.id} />
                  {busyTaskId === selectedTask.id && (
                    <p className="task-drawer-pending" role="status">
                      正在保存状态…
                    </p>
                  )}
                  {taskErrors[selectedTask.id] && (
                    <p className="task-drawer-error" role="alert">
                      {taskErrors[selectedTask.id]}
                    </p>
                  )}
                </>
              )}
            </div>

            <footer className="task-drawer-footer">
              {drawerEditing ? (
                <>
                  <Button
                    variant="ghost"
                    onClick={closeEditor}
                    disabled={formPending}
                  >
                    取消
                  </Button>
                  <Button type="submit" form="task-drawer-edit-form" disabled={formPending}>
                    {formPending ? '正在保存…' : '保存修改'}
                  </Button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="drawer-danger-button"
                    aria-label={`删除 Task「${selectedTask.title}」`}
                    disabled={busyTaskId !== null || lifecycleBusy || formPending}
                    onClick={() => openDeleteConfirm(selectedTask)}
                  >
                    <Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />
                    删除
                  </button>
                  <Button
                    aria-label={`编辑 Task「${selectedTask.title}」`}
                    disabled={busyTaskId !== null || lifecycleBusy || formPending}
                    onClick={() => beginEdit(selectedTask)}
                  >
                    <Pencil size={14} strokeWidth={1.75} aria-hidden="true" />
                    编辑 Task
                  </Button>
                </>
              )}
            </footer>
          </aside>
        </div>
      )}

      <Modal
        open={moveTarget !== null}
        title="移动 Task"
        onClose={closeMoveDialog}
      >
        {moveTarget !== null && (
          <div className="task-move-dialog">
            <p className="task-move-intro">
              将「<strong>{moveTarget.title}</strong>」移动到新的状态。当前为{' '}
              {STATUS_LABEL[moveTarget.status]} · {moveTarget.status}。
            </p>
            <div className="task-move-options" role="group" aria-label="选择目标状态">
              {TASK_STATUSES.map((status) => {
                const current = status === moveTarget.status;
                return (
                  <button
                    key={status}
                    type="button"
                    className={`task-move-option${current ? ' is-current' : ''}`}
                    aria-label={`${STATUS_LABEL[status]} ${status}`}
                    aria-pressed={current}
                    disabled={moveDialogDisabled || current}
                    autoFocus={status === moveFirstEnabledStatus}
                    onClick={() => {
                      void moveTaskFromDialog(status);
                    }}
                  >
                    <i
                      className={`task-status-dot ${STATUS_DOT_CLASS[status]}`}
                      aria-hidden="true"
                    />
                    <span className="task-move-label">{STATUS_LABEL[status]}</span>
                    <span className="task-status-code">{status}</span>
                    {current && (
                      <span className="task-move-current-tag" aria-hidden="true">
                        <Check size={12} strokeWidth={2} aria-hidden="true" />
                        当前
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            {moveDialogPending && (
              <p className="task-move-pending" role="status">
                正在保存状态…
              </p>
            )}
            {moveDialogError && (
              <p className="task-move-error" role="alert">
                {moveDialogError}
              </p>
            )}
            <div className="ui-modal-actions">
              <Button
                variant="ghost"
                onClick={closeMoveDialog}
                disabled={moveDialogDisabled}
              >
                取消
              </Button>
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={editor?.mode === 'create'}
        title="新建 Task"
        onClose={closeEditor}
      >
        {editor?.mode === 'create' && (
          <form
            className="task-form"
            onSubmit={(event) => {
              void submitEditor(event);
            }}
            noValidate
          >
            <TaskFormFields
              draft={draft}
              updateDraft={updateDraft}
              projectList={projectList}
              projectHint={projectHint}
              hasUnknownProject={hasUnknownProject}
              formPending={formPending}
            />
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
                {formPending ? '正在创建…' : '创建 Task'}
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
                    const projectText = projectTextFor(task);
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
                            <span className="task-card-meta-value">
                              {projectText ?? '未关联'}
                            </span>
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
