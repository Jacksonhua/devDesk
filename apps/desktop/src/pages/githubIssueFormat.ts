import type { GitHubIssueState } from '../api';
import type { BadgeTone } from '../ui';

/**
 * Shared display helpers for GitHub Issue state. Raw enum values stay visible next to
 * these Chinese labels; state never relies on color alone.
 */
export const GITHUB_ISSUE_STATE_LABEL: Record<GitHubIssueState, string> = {
  OPEN: '开放',
  CLOSED: '已关闭',
};

export function githubIssueStateTone(state: GitHubIssueState): BadgeTone {
  if (state === 'OPEN') return 'info';
  return 'neutral';
}
