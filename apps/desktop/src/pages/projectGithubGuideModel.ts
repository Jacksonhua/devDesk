import type {
  GitHubConnection,
  GitHubRepo,
  GitHubRepoMatchInfo,
  GitHubRepositoryCatalog,
  GitHubRepositoryProblem,
  GitHubSyncRepository,
  ProjectRepo,
  ProjectRepoGithubMatch,
} from '../api';

/** Public installer page; never an owner-only `settings/apps/...` management page. */
export const GITHUB_APP_INSTALL_URL =
  'https://github.com/apps/devdesk-jacksonhua/installations/new';

/** Specific, human-readable link label used in Settings and on Projects cards. */
export const GITHUB_APP_INSTALL_LABEL = '安装 / 配置 DevDesk GitHub App';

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
 * their existing stores.
 */
export interface ProjectGitHubGuideData {
  connection: GitHubConnection;
  selected: GitHubSyncRepository[];
  synced: GitHubRepo[];
  matchesByProject: Readonly<Record<string, ProjectRepoGithubMatch[] | undefined>>;
  catalog: GitHubCatalogState;
}

export type ProjectGitHubGuideStep =
  | { kind: 'connect' }
  | { kind: 'reauthorize' }
  | { kind: 'install-app' }
  | { kind: 'add-to-scope'; repositoryId: string }
  | { kind: 'sync-repository'; repositoryId: string }
  | { kind: 'no-candidate' }
  | { kind: 'confirm-candidates'; candidates: GitHubRepoMatchInfo[] }
  | { kind: 'matched'; linkedRepo: GitHubRepoMatchInfo }
  | { kind: 'catalog-error'; error: GitHubGuideIssue }
  | { kind: 'match-error' };

export interface ProjectGitHubGuide {
  projectRepoId: string;
  ref: GitHubRepoRef;
  displayFullName: string;
  step: ProjectGitHubGuideStep;
  problems: GitHubRepositoryProblem[];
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
 * Derives exactly one next step for a GitHub ProjectRepo from existing facts.
 * Confirmed links are checked first and survive disconnection/sync failure. A connected
 * account's candidate matches are local evidence, so they do not depend on the live
 * catalog; a missing/failed catalog only blocks the steps that need it.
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
  const catalog =
    data.catalog.status === 'ready' ? data.catalog.catalog : null;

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
      step: {
        kind: data.connection.state === 'REAUTH_REQUIRED' ? 'reauthorize' : 'connect',
      },
    };
  }

  // Candidate evidence comes from already-synced local snapshots. It stays valid even
  // if the live App catalog is unavailable, and never auto-confirms anything.
  if (match && match.candidates.length > 0) {
    return {
      ...base,
      displayFullName: ref.fullName,
      step: { kind: 'confirm-candidates', candidates: match.candidates },
    };
  }

  if (data.catalog.status === 'error') {
    return {
      ...base,
      displayFullName: ref.fullName,
      step: { kind: 'catalog-error', error: data.catalog.error },
    };
  }

  if (!catalog) {
    return {
      ...base,
      displayFullName: ref.fullName,
      step: {
        kind: 'catalog-error',
        error: { code: null, message: '可用仓库目录尚未读取，请重试。' },
      },
    };
  }

  if (!match) {
    return {
      ...base,
      displayFullName: ref.fullName,
      step: { kind: 'match-error' },
    };
  }

  const target = catalog.available.find(
    (candidate) => githubFullNameKey(candidate.fullName) === ref.key,
  );
  if (!target) {
    // Absence can mean the App is not installed, has no access, or approval is pending.
    // The action therefore asks the user to check/configure access; it never claims a
    // single inferred cause.
    return {
      ...base,
      displayFullName: ref.fullName,
      step: { kind: 'install-app' },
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
