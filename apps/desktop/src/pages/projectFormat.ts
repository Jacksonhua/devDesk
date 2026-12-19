import type { ObservedHead, WorkingTreeStatus } from '../api';

const TIMESTAMP_FORMAT = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

/** Local display time; storage and `<time dateTime>` always use UTC ISO-8601. */
export function localTimestamp(milliseconds: number): string {
  return TIMESTAMP_FORMAT.format(new Date(milliseconds));
}

export function isoDateTime(milliseconds: number): string {
  return new Date(milliseconds).toISOString();
}

export function shortHash(hash: string): string {
  return hash.slice(0, 7);
}

/** A branch name is shown only when Git reports one; detached HEAD never invents a branch. */
export function describeHead(head: ObservedHead): string {
  if (head.kind === 'detached') return '分离 HEAD';
  return head.unborn ? `${head.name}（尚无提交）` : head.name;
}

export function detachedHash(head: ObservedHead): string | null {
  return head.kind === 'detached' ? shortHash(head.oid) : null;
}

/** Text evidence for the porcelain v2 counts; a clean flag is never inferred from a subset. */
export function describeWorkingTree(status: WorkingTreeStatus): string {
  if (status.clean) return '干净';
  const parts: string[] = [];
  if (status.staged > 0) parts.push(`已暂存 ${status.staged}`);
  if (status.modified > 0) parts.push(`已修改 ${status.modified}`);
  if (status.untracked > 0) parts.push(`未跟踪 ${status.untracked}`);
  if (status.conflicted > 0) parts.push(`冲突 ${status.conflicted}`);
  return parts.length > 0 ? parts.join(' · ') : '状态待确认';
}
