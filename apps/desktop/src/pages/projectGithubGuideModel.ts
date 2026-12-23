import type {
  GitHubConnection,
  GitHubRepo,
  GitHubRepoMatchInfo,
  GitHubRepositoryCatalog,
  GitHubRepositoryProblem,
  GitHubSyncRepository,
  Project,
  ProjectRepo,
  ProjectRepoCandidate,
  ProjectRepoGithubMatch,
} from '../api';

/** Public installer page; it lets the user allow DevDesk's GitHub App and choose repositories. */
export const GITHUB_APP_INSTALL_URL =
  'https://github.com/apps/devdesk-jacksonhua/installations/new';

/** User-facing actions for the two GitHub-side permission steps. */
export const GITHUB_CHOOSE_REPOS_LABEL = '去 GitHub 选择仓库';
export const GITHUB_ALLOW_REPO_LABEL = '去 GitHub 允许读取这个 GitHub 仓库';
export const GITHUB_LOGIN_LABEL = '登录 GitHub 并允许 DevDesk';

/** Short results, written from the user's point of view and never as internal states. */
export const GITHUB_ACCOUNT_NOT_ALLOWED = 'DevDesk 还没有得到你的允许，不能读取你的 GitHub 仓库';
export const GITHUB_REPO_UNREADABLE = 'DevDesk 现在读不到这个 GitHub 仓库';
export const GITHUB_NO_CANDIDATE = '没找到能和这个项目对上的 GitHub 仓库';
export const GITHUB_REMOTE_UNCONFIRMED = '发现了一个 GitHub 地址，还没确认';

/** Device-flow errors that mean the GitHub account permission is no longer valid. */
export const GITHUB_AUTH_INVALID_CODES: ReadonlySet<string> = new Set([
  'github-authorization-revoked',
  'github-reauth-required',
  'github-credential-missing',
  'github-credential-expired',
]);

/**
 * Problem codes that mean the GitHub App's repository access must be changed on GitHub.
 * Catalog problems with any other code are check failures (network/rate/API), not proof
 * that the user needs to grant repository access.
 */
const GITHUB_ACCESS_PROBLEM_CODES: ReadonlySet<string> = new Set([
  'github-installation-access-blocked',
  'github-installation-not-found',
  'github-installation-suspended',
  'github-repository-not-available',
]);

export interface GitHubRepoRef {
  /** Lowercase comparison-only key, matching the backend candidate rule. */
  key: string;
  owner: string;
  repository: string;
  fullName: string;
}

export interface GitHubGuideIssue {
  code: string | null;
  message: string;
}

export type GitHubCatalogState =
  | { status: 'not-requested' }
  | { status: 'ready'; catalog: GitHubRepositoryCatalog }
  | { status: 'error'; error: GitHubGuideIssue };

/**
 * Everything derived from existing read-only API calls. There is no guide-specific
 * persistence here: confirmed links still live on ProjectRepo and snapshots stay in
 * their existing stores. `readFailures` is transient UI state for an automatic read
 * that has stopped and needs an explicit retry.
 */
export interface ProjectGitHubGuideData {
  connection: GitHubConnection;
  selected: GitHubSyncRepository[];
  synced: GitHubRepo[];
  matchesByProject: Readonly<Record<string, ProjectRepoGithubMatch[] | undefined>>;
  catalog: GitHubCatalogState;
  readFailures?: Readonly<Record<string, GitHubGuideIssue>>;
}

export type ProjectGitHubGuideStep =
  | { kind: 'login' }
  | { kind: 'needs-access' }
  | { kind: 'check-failed'; error: GitHubGuideIssue }
  | { kind: 'read-failed'; error: GitHubGuideIssue }
  | { kind: 'add-to-scope'; repositoryId: string }
  | { kind: 'sync-repository'; repositoryId: string }
  | { kind: 'no-candidate' }
  | { kind: 'confirm-candidates'; candidates: GitHubRepoMatchInfo[] }
  | { kind: 'matched'; linkedRepo: GitHubRepoMatchInfo };

export interface ProjectGitHubGuide {
  projectRepoId: string;
  ref: GitHubRepoRef;
  displayFullName: string;
  step: ProjectGitHubGuideStep;
  problems: GitHubRepositoryProblem[];
}

export function isGitHubAuthInvalidIssue(issue: GitHubGuideIssue | null): boolean {
  return issue?.code != null && GITHUB_AUTH_INVALID_CODES.has(issue.code);
}

/**
 * Reduces an already-normalized locator to a GitHub `owner/repo` key. This deliberately
 * mirrors `normalized_github_match_key` in Rust: only the exact host and exactly two
 * non-empty path segments participate. The key is a comparison hint, never an identity.
 */
export function parseGitHubRepoRef(normalizedRepoUrl: string): GitHubRepoRef | null {
  const lowered = normalizedRepoUrl.toLowerCase();
  const prefix = 'github.com/';
  if (!lowered.startsWith(prefix)) return null;
  const segments = lowered.slice(prefix.length).split('/');
  if (segments.length !== 2 || !segments[0] || !segments[1]) return null;
  const original = normalizedRepoUrl.slice(prefix.length).split('/');
  const owner = original[0];
  const repository = original[1];
  if (!owner || !repository) return null;
  return {
    key: `github.com/${segments[0]}/${segments[1]}`,
    owner,
    repository,
    fullName: `${owner}/${repository}`,
  };
}

/** Comparison key for an available/selected/synced GitHubRepo's `owner/name` field. */
export function githubFullNameKey(fullName: string): string | null {
  return parseGitHubRepoRef(`github.com/${fullName}`)?.key ?? null;
}

export function isGitHubProjectRepo(repo: ProjectRepo): boolean {
  return parseGitHubRepoRef(repo.normalizedRepoUrl) !== null;
}

/**
 * Unconfirmed remote candidates that are unambiguously github.com URLs. Other locators
 * never produce a GitHub guide. The original observed evidence stays on the candidate.
 */
export function unconfirmedGitHubRemoteCandidates(
  project: Pick<Project, 'repoCandidates'>,
): ProjectRepoCandidate[] {
  return project.repoCandidates.filter(
    (candidate) =>
      !candidate.confirmed &&
      candidate.locatorKind === 'network' &&
      parseGitHubRepoRef(candidate.normalizedLocator) !== null,
  );
}

function issueFromProblem(problem: GitHubRepositoryProblem): GitHubGuideIssue {
  return { code: problem.code, message: problem.message };
}

/**
 * Derives exactly one user result for a confirmed github.com ProjectRepo from existing
 * facts. A confirmed link always wins. An automatic read that stopped and needs a click
 * becomes `read-failed`; it is cleared only by the retry path. Transient catalog failures
 * keep the same short unreadable result but point the single action at re-checking.
 */
export function deriveProjectGitHubGuide(
  repo: ProjectRepo,
  projectId: string,
  data: ProjectGitHubGuideData,
): ProjectGitHubGuide | null {
  const ref = parseGitHubRepoRef(repo.normalizedRepoUrl);
  if (!ref) return null;

  const matches = data.matchesByProject[projectId];
  const match = matches?.find((item) => item.projectRepoId === repo.id);
  const catalog = data.catalog.status === 'ready' ? data.catalog.catalog : null;

  const base = {
    projectRepoId: repo.id,
    ref,
    problems: catalog?.problems ?? [],
  };

  if (match?.state === 'CONFIRMED' && match.linkedRepo) {
    return {
      ...base,
      displayFullName: match.linkedRepo.fullName,
      step: { kind: 'matched', linkedRepo: match.linkedRepo },
    };
  }

  if (data.connection.state !== 'CONNECTED') {
    return {
      ...base,
      displayFullName: ref.fullName,
      step: { kind: 'login' },
    };
  }

  const readFailure = data.readFailures?.[repo.id] ?? null;
  if (readFailure) {
    return {
      ...base,
      displayFullName: ref.fullName,
      step: isGitHubAuthInvalidIssue(readFailure)
        ? { kind: 'login' }
        : { kind: 'read-failed', error: readFailure },
    };
  }

  // Matching only happens against already-synced GitHubRepo snapshots. Existing local
  // candidate evidence can be acted on without another live catalog request; one
  // candidate is auto-linked by the controller, multiple candidates still need a choice.
  if (match?.state === 'CANDIDATES' && match.candidates.length > 0) {
    return {
      ...base,
      displayFullName: ref.fullName,
      step: { kind: 'confirm-candidates', candidates: match.candidates },
    };
  }

  if (data.catalog.status === 'error') {
    const error = data.catalog.error;
    if (isGitHubAuthInvalidIssue(error)) {
      return {
        ...base,
        displayFullName: ref.fullName,
        step: { kind: 'login' },
      };
    }
    if (error.code !== null && GITHUB_ACCESS_PROBLEM_CODES.has(error.code)) {
      return {
        ...base,
        displayFullName: ref.fullName,
        step: { kind: 'needs-access' },
      };
    }
    return {
      ...base,
      displayFullName: ref.fullName,
      step: { kind: 'check-failed', error },
    };
  }

  if (!catalog) {
    return {
      ...base,
      displayFullName: ref.fullName,
      step: {
        kind: 'check-failed',
        error: { code: null, message: '还没有完成检查，请重新检查。' },
      },
    };
  }

  const target = catalog.available.find(
    (candidate) => githubFullNameKey(candidate.fullName) === ref.key,
  );
  if (!target) {
    const authProblem = catalog.problems.find((problem) =>
      GITHUB_AUTH_INVALID_CODES.has(problem.code),
    );
    if (authProblem) {
      return { ...base, displayFullName: ref.fullName, step: { kind: 'login' } };
    }
    const checkProblem = catalog.problems.find(
      (problem) => !GITHUB_ACCESS_PROBLEM_CODES.has(problem.code),
    );
    if (checkProblem) {
      return {
        ...base,
        displayFullName: ref.fullName,
        step: { kind: 'check-failed', error: issueFromProblem(checkProblem) },
      };
    }
    return {
      ...base,
      displayFullName: ref.fullName,
      step: { kind: 'needs-access' },
    };
  }

  if (!data.selected.some((item) => item.repositoryId === target.repositoryId)) {
    return {
      ...base,
      displayFullName: target.fullName,
      step: { kind: 'add-to-scope', repositoryId: target.repositoryId },
    };
  }

  if (!data.synced.some((item) => item.repositoryId === target.repositoryId)) {
    return {
      ...base,
      displayFullName: target.fullName,
      step: { kind: 'sync-repository', repositoryId: target.repositoryId },
    };
  }

  if (!match) {
    return {
      ...base,
      displayFullName: target.fullName,
      step: {
        kind: 'check-failed',
        error: { code: null, message: '还没有读到匹配结果，请重新检查。' },
      },
    };
  }

  return {
    ...base,
    displayFullName: target.fullName,
    step: { kind: 'no-candidate' },
  };
}

export function githubGuideIssueFromUnknown(error: unknown): GitHubGuideIssue {
  if (error instanceof Error) {
    return { code: null, message: error.message };
  }
  if (typeof error === 'object' && error !== null) {
    const value = error as { code?: unknown; message?: unknown };
    if (typeof value.message === 'string') {
      return {
        code: typeof value.code === 'string' ? value.code : null,
        message: value.message,
      };
    }
  }
  return { code: null, message: String(error) };
}
