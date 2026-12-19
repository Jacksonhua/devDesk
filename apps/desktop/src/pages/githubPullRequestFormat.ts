import type { GitHubPullRequestState } from '../api';
import type { BadgeTone } from '../ui';

/**
 * Shared display helpers for GitHub Pull Request state. Raw enum values stay visible next
 * to these Chinese labels; state never relies on color alone.
 */
export const GITHUB_PR_STATE_LABEL: Record<GitHubPullRequestState, string> = {
  OPEN: '开放',
  CLOSED: '已关闭',
  MERGED: '已合并',
};

export function githubPrStateTone(state: GitHubPullRequestState): BadgeTone {
  if (state === 'MERGED') return 'success';
  if (state === 'OPEN') return 'info';
  return 'neutral';
}
