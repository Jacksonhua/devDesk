import type { ObservedHead, ObservedRemote, RecentCommit, WorkingTreeStatus } from '../api';
import { StatusBadge } from '../ui';
import {
  describeHead,
  describeWorkingTree,
  detachedHash,
  isoDateTime,
  localTimestamp,
  shortHash,
} from './projectFormat';

/** Branch/detached HEAD evidence shared by candidates and confirmed project detail. */
export function HeadValue({ head }: { head: ObservedHead }) {
  const hash = detachedHash(head);
  return (
    <span className="project-head">
      <span>{describeHead(head)}</span>
      {hash && <code className="project-short-hash">{hash}</code>}
    </span>
  );
}

export function WorkingTreeBadge({ status }: { status: WorkingTreeStatus }) {
  return (
    <span className="project-working-tree">
      <StatusBadge tone={status.clean ? 'success' : 'attention'}>
        {status.clean ? '干净' : '有未提交变更'}
      </StatusBadge>
      {!status.clean && (
        <span className="project-dirty-detail">{describeWorkingTree(status)}</span>
      )}
    </span>
  );
}

/**
 * Latest commit summary. `null` means Git proved there is no commit (unborn HEAD); the UI
 * says so and never fills in a hash, subject or time from another source.
 */
export function CommitValue({
  commit,
  timeTestId,
}: {
  commit: RecentCommit | null;
  timeTestId?: string;
}) {
  if (!commit) return <span>尚无提交</span>;
  return (
    <span className="project-commit">
      <code title={commit.hash}>{shortHash(commit.hash)}</code>
      <span className="project-commit-subject">{commit.subject}</span>
      <time
        data-testid={timeTestId}
        dateTime={isoDateTime(commit.committedAt)}
        title={localTimestamp(commit.committedAt)}
      >
        {localTimestamp(commit.committedAt)}
      </time>
    </span>
  );
}

/**
 * Observed remote URLs are local Git evidence only. This component never links them to a
 * GitHub page, syncs them, or labels them as confirmed ProjectRepo associations.
 */
export function RemotesValue({ remotes }: { remotes: ObservedRemote[] }) {
  if (remotes.length === 0) {
    return <p className="project-empty-line">未观察到 Git remote。</p>;
  }
  return (
    <ul className="project-remote-list">
      {remotes.map((remote) => (
        <li key={`${remote.name}-${remote.url}`}>
          <code>{remote.name}</code>
          <span className="project-remote-url">{remote.url}</span>
          {remote.redacted && (
            <span className="project-redacted-note">（已移除 URL 中的凭据）</span>
          )}
        </li>
      ))}
    </ul>
  );
}
