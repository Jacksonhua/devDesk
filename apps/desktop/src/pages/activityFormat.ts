import type { ActivityEvent, TaskStatus } from '../api';

/** Localized Task status labels; mirrors the kanban labels used by TasksPage. */
export const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
  BACKLOG: '待整理',
  TODO: '待办',
  IN_PROGRESS: '进行中',
  REVIEW: '待评审',
  DONE: '已完成',
  CANCELLED: '已取消',
};

export interface ActivityEventDescription {
  /** Readable action sentence (with the Task title snapshot) or the stored generic title. */
  headline: string;
  /** Optional supporting sentence built only from validated controlled payload fields. */
  detail: string | null;
  /** True when a known TASK_* event has missing / malformed controlled payload data. */
  payloadIncomplete: boolean;
}

/** Number of leading full-OID hex characters shown as the display short hash. */
export const COMMIT_SHORT_OID_CHARS = 8;

function shortCommitOid(sourceId: string): string | null {
  if (sourceId.length !== 40 && sourceId.length !== 64) return null;
  if (!/^[0-9a-fA-F]+$/.test(sourceId)) return null;
  return sourceId.slice(0, COMMIT_SHORT_OID_CHARS).toLowerCase();
}

const GIT_WORKTREE_LABELS: Record<string, string> = {
  CLEAN: '干净',
  CHANGES: '有未提交变更',
  CONFLICTED: '有冲突',
};

/** Reads only the controlled coarse checkout identity from the stored payload. */
function describeGitCheckoutState(value: unknown): string | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const state = value as Record<string, unknown>;
  if (state.kind === 'detached') return '分离 HEAD';
  if (state.kind === 'branch' && typeof state.name === 'string' && state.name.trim() !== '') {
    return state.name;
  }
  return null;
}

/** Reads only the three controlled coarse worktree classes. */
function describeGitWorktreeClass(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return Object.prototype.hasOwnProperty.call(GIT_WORKTREE_LABELS, value)
    ? GIT_WORKTREE_LABELS[value]
    : null;
}

/**
 * Describes one controlled Task status (`RAW · 中文`), or null when the value is not one of
 * the six known statuses. Unknown payload values are never displayed as a status.
 */
export function describeTaskStatus(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  if (!Object.prototype.hasOwnProperty.call(TASK_STATUS_LABELS, value)) return null;
  return `${value} · ${TASK_STATUS_LABELS[value as TaskStatus]}`;
}

const AGENT_STATUS_LABELS: Record<string, string> = {
  ACTIVE: 'ACTIVE · 运行中',
  COMPLETED: 'COMPLETED · 已完成',
  FAILED: 'FAILED · 失败',
  UNKNOWN: 'UNKNOWN · 未知',
};

function describeAgentStatus(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return Object.prototype.hasOwnProperty.call(AGENT_STATUS_LABELS, value)
    ? AGENT_STATUS_LABELS[value]
    : null;
}

function parsePayload(payloadJson: string | null): Record<string, unknown> | null {
  if (payloadJson === null || payloadJson.trim() === '') return null;
  try {
    const parsed: unknown = JSON.parse(payloadJson);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function transitionDetail(fromValue: unknown, toValue: unknown): { detail: string; incomplete: boolean } {
  const from = describeTaskStatus(fromValue);
  const to = describeTaskStatus(toValue);
  if (from !== null && to !== null) return { detail: `${from} → ${to}`, incomplete: false };
  if (from !== null || to !== null) {
    return {
      detail: `状态数据不完整：${from ?? '变更前状态未知'} → ${to ?? '变更后状态未知'}`,
      incomplete: true,
    };
  }
  return { detail: '变更前后的状态未知（事件数据不完整）。', incomplete: true };
}

/**
 * Maps one ActivityEvent to readable user-facing text.
 *
 * - `GIT` + `GIT_COMMIT_CREATED` gets one focused, evidence-only presentation: the stored
 *   subject title and a short prefix of the validated full commit OID from `sourceId`.
 * - Only `source_type = 'TASK'` events with a known controlled `TASK_*` event type receive
 *   Task-specific meaning. Every other source/event pair (GITHUB / AGENT / SYSTEM and other
 *   GIT types) keeps exactly its stored title; the UI shows source, raw event type and
 *   description alongside it and never invents an interpretation.
 * - `payload_json` is parsed defensively and never shown raw. Only the controlled status
 *   fields are read, and only the six known Task statuses are accepted. Missing / malformed
 *   payloads degrade to the Task title snapshot + event type action with an honest
 *   "unknown / incomplete data" note instead of guessing a status.
 * - Unknown / future `TASK_*` event types are also rendered from their title only.
 */
export function describeActivityEvent(event: ActivityEvent): ActivityEventDescription {
  const title = event.title.trim() === '' ? '（无标题）' : event.title;
  const quoted = `「${title}」`;

  if (event.sourceType === 'GIT' && event.eventType === 'GIT_COMMIT_CREATED') {
    const shortOid = shortCommitOid(event.sourceId);
    return {
      headline: `提交${quoted}`,
      detail: shortOid !== null ? `提交哈希 ${shortOid}` : null,
      payloadIncomplete: false,
    };
  }

  if (event.sourceType === 'GIT' && event.eventType === 'GIT_CHECKOUT_CHANGED') {
    const payload = parsePayload(event.payloadJson);
    const from = describeGitCheckoutState(payload?.from);
    const to = describeGitCheckoutState(payload?.to);
    if (payload?.kind === 'checkout' && from !== null && to !== null) {
      return { headline: title, detail: `${from} → ${to}`, payloadIncomplete: false };
    }
    return {
      headline: title,
      detail: '转换前后的检出状态未知（事件数据不完整）。',
      payloadIncomplete: true,
    };
  }

  if (event.sourceType === 'GIT' && event.eventType === 'GIT_WORKTREE_CHANGED') {
    const payload = parsePayload(event.payloadJson);
    const from = describeGitWorktreeClass(payload?.from);
    const to = describeGitWorktreeClass(payload?.to);
    if (payload?.kind === 'worktree' && from !== null && to !== null) {
      return { headline: title, detail: `${from} → ${to}`, payloadIncomplete: false };
    }
    return {
      headline: title,
      detail: '转换前后的工作区类别未知（事件数据不完整）。',
      payloadIncomplete: true,
    };
  }

  if (
    event.sourceType === 'AGENT' &&
    (event.eventType === 'AGENT_SESSION_STARTED' ||
      event.eventType === 'AGENT_SESSION_COMPLETED' ||
      event.eventType === 'AGENT_SESSION_FAILED' ||
      event.eventType === 'AGENT_SESSION_INTERRUPTED')
  ) {
    const payload = parsePayload(event.payloadJson);
    const from = describeAgentStatus(payload?.fromStatus);
    const to = describeAgentStatus(payload?.toStatus);
    if (to !== null) {
      return {
        headline: title,
        detail: from !== null ? `${from} → ${to}` : `→ ${to}`,
        payloadIncomplete: false,
      };
    }
    return {
      headline: title,
      detail: '状态转换数据不完整。',
      payloadIncomplete: true,
    };
  }

  if (event.sourceType !== 'TASK') {
    return { headline: title, detail: null, payloadIncomplete: false };
  }

  const payload = parsePayload(event.payloadJson);

  switch (event.eventType) {
    case 'TASK_CREATED': {
      const status = describeTaskStatus(payload?.status);
      return {
        headline: `创建 Task${quoted}`,
        detail: status !== null ? `初始状态：${status}` : '初始状态未知（事件数据不完整）。',
        payloadIncomplete: status === null,
      };
    }
    case 'TASK_STATUS_CHANGED': {
      const { detail, incomplete } = transitionDetail(payload?.fromStatus, payload?.toStatus);
      return { headline: `状态变更${quoted}`, detail, payloadIncomplete: incomplete };
    }
    case 'TASK_COMPLETED': {
      const { detail, incomplete } = transitionDetail(payload?.fromStatus, payload?.toStatus);
      return { headline: `完成 Task${quoted}`, detail, payloadIncomplete: incomplete };
    }
    case 'TASK_DELETED': {
      const status = describeTaskStatus(payload?.status);
      return {
        headline: `删除 Task${quoted}（可恢复）`,
        detail: status !== null ? `删除时状态：${status}` : '删除时状态未知（事件数据不完整）。',
        payloadIncomplete: status === null,
      };
    }
    case 'TASK_RESTORED': {
      const status = describeTaskStatus(payload?.status);
      return {
        headline: `恢复 Task${quoted}`,
        detail: status !== null ? `恢复时状态：${status}` : '恢复时状态未知（事件数据不完整）。',
        payloadIncomplete: status === null,
      };
    }
    default:
      // Unknown / future TASK_* event types: stored title only, never a fabricated action.
      return { headline: title, detail: null, payloadIncomplete: false };
  }
}
