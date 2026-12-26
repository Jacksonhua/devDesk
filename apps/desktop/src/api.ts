import { invoke } from '@tauri-apps/api/core';
import { open as openDialog } from '@tauri-apps/plugin-dialog';

import { dedupeInFlightRead } from './readDedupe';

export type HealthState = 'ready' | 'attention';

export interface MigrationRecord {
  version: number;
  description: string;
  success: boolean;
}

export interface HealthReport {
  state: HealthState;
  databasePath: string;
  sqliteVersion: string;
  journalMode: string;
  foreignKeys: boolean;
  migrationVersion: number;
  migrations: MigrationRecord[];
  checkedAt: number;
}

export interface PersistenceCheck {
  id: string;
  note: string;
  createdAt: number;
}

/** Local-only database storage facts for Settings. Sizes are diagnostics, not health failures. */
export interface BackupOverview {
  backupDirectory: string;
  databaseBytes: number;
  walBytes: number;
  backupCount: number;
  backupBytes: number;
  anomalies: string[];
  currentSchemaVersion: number;
  latestSupportedSchemaVersion: number;
}

/**
 * Result of a completed, integrity-checked SQLite backup (or validation of an existing one).
 * `integrityCheck: "ok"` is returned by the backend only after SQLite accepted the file as a
 * DevDesk database with a known migration history.
 */
export interface BackupInfo {
  path: string;
  fileName: string;
  sizeBytes: number;
  checkedAt: number;
  integrityCheck: string;
  schemaVersion: number;
  latestSupportedSchemaVersion: number;
  requiresMigration: boolean;
  sha256: string;
}

/** Result of replacing the current database with a validated backup. */
export interface RestoreResult {
  backup: BackupInfo;
  migrationVersion: number;
  checkedAt: number;
}

/** Explicit manual backup/restore surface. It never uploads data or deletes old backups. */
export interface BackupApi {
  getOverview(): Promise<BackupOverview>;
  pickDirectory(): Promise<string | null>;
  pickBackupFile(): Promise<string | null>;
  createBackup(destinationDir: string): Promise<BackupInfo>;
  validateBackup(backupPath: string): Promise<BackupInfo>;
  restoreBackup(backupPath: string): Promise<RestoreResult>;
}

/** A real database open/migration failure produced by the Rust startup layer. */
export interface StartupFailure {
  /** Stable reason code used for support: e.g. migration-failed, corrupt-database, permission-denied. */
  code: string;
  /** database init phase: directory, open or migrate. */
  stage: string;
  title: string;
  summary: string;
  /** Redacted technical detail; never contains a full local path or credential shape. */
  reason: string;
  advice: string[];
  /** Redacted, copyable multi-line diagnostic text. Never recomputed in the UI. */
  diagnostic: string;
  /** `<APP_LOG>/devdesk.log` or an explicit unavailable placeholder. */
  logLocation: string;
  occurredAt: number;
  appVersion: string;
}

export type StartupStatus =
  | { state: 'ready' }
  | { state: 'failed'; failure: StartupFailure };

/** Structured error returned by project IPC commands; messages never contain local paths. */
export interface ApiError {
  code: string;
  message: string;
}

export type ObservedHead =
  | { kind: 'branch'; name: string; unborn: boolean; oid: string | null }
  | { kind: 'detached'; oid: string };

export interface WorkingTreeStatus {
  clean: boolean;
  staged: number;
  modified: number;
  untracked: number;
  conflicted: number;
}

export interface RecentCommit {
  hash: string;
  subject: string;
  /** UTC Unix milliseconds from Git's committer timestamp. */
  committedAt: number;
}

export interface ObservedRemote {
  name: string;
  /** Observed URL; userinfo/query/fragment removed when `redacted` is true. */
  url: string;
  redacted: boolean;
}

export interface GitSnapshot {
  head: ObservedHead;
  workingTree: WorkingTreeStatus;
  recentCommit: RecentCommit | null;
  remotes: ObservedRemote[];
  observedAt: number;
}

export interface SharedRemoteHint {
  remoteName: string;
  /** Hint-only normalized key; never an association or merge decision. */
  normalizedUrl: string;
  sharedWithCandidates: number;
}

export interface ProjectCandidate {
  rootPath: string;
  canonicalPathHash: string;
  suggestedName: string;
  git: GitSnapshot;
  sharedRemoteHints: SharedRemoteHint[];
}

export interface ScanWarning {
  /** Directory relative to the scan root; `.` means the root itself. */
  directory: string;
  code: string;
  message: string;
}

export interface AlreadyConfirmedPath {
  projectId: string;
  projectName: string;
  rootPath: string;
}

export type ScanLimitKind = 'directory-limit' | 'depth-limit' | 'worktree-limit';

export interface ScanLimitHit {
  kind: ScanLimitKind;
  limit: number;
  observed: number;
  /** Directory relative to the scan root where the limit was reached. */
  directory: string;
}

export interface ScanCoverage {
  visitedDirectories: number;
  filteredDirectories: number;
  skippedLinks: number;
  limitHits: ScanLimitHit[];
  warningsOmitted: number;
}

export interface ScanResult {
  scanRoot: string;
  scannedAt: number;
  candidates: ProjectCandidate[];
  alreadyConfirmed: AlreadyConfirmedPath[];
  warnings: ScanWarning[];
  coverage: ScanCoverage;
}

export interface PathIssue {
  code: string;
  message: string;
}

export type PathAvailability = 'available' | 'unavailable';
export type ProjectStatus = 'active' | 'archived';
export type ProjectPathKind = 'git' | 'nonGit';

export interface ProjectPath {
  id: string;
  rootPath: string;
  canonicalPathHash: string;
  /**
   * `git` = a real Git worktree top-level (linked worktrees are separate roots);
   * `nonGit` = an explicitly confirmed non-Git directory root. A non-Git root never
   * carries Git evidence, so its snapshot is always null.
   */
  kind: ProjectPathKind;
  isPrimary: boolean;
  lastScannedAt: number | null;
  lastVerifiedAt: number | null;
  availability: PathAvailability;
  availabilityIssue: PathIssue | null;
  /** Last successful observation; retained when availability is `unavailable`. */
  snapshot: GitSnapshot | null;
}

export interface Project {
  id: string;
  name: string;
  description: string | null;
  status: ProjectStatus;
  /** Direct merge pointer; kept raw so callers can resolve chains with a cycle guard. */
  mergedIntoProjectId: string | null;
  createdAt: number;
  updatedAt: number;
  paths: ProjectPath[];
  /** Active user-confirmed ProjectRepo associations (never created by observation). */
  repos: ProjectRepo[];
  /** Candidate suggestions derived on read from local Git snapshot remotes. */
  repoCandidates: ProjectRepoCandidate[];
}

/** Result of a non-destructive Project merge; counts describe the source's active data. */
export interface ProjectMergeOutcome {
  source: Project;
  keeper: Project;
  movedPaths: number;
  deduplicatedPaths: number;
  movedRepos: number;
  deduplicatedRepos: number;
  movedTasks: number;
}

/** Result of explicitly moving selected associations and Tasks between Projects. */
export interface ProjectSplitOutcome {
  source: Project;
  target: Project;
  movedPaths: number;
  movedRepos: number;
  movedTasks: number;
}

/** How a normalized remote locator was classified for candidate grouping only. */
export type RemoteLocatorKind = 'network' | 'local' | 'generic';

/**
 * A user-confirmed ProjectRepo association. `id` is the association identity; `repoUrl` /
 * `normalizedRepoUrl` are user-confirmed locator metadata (display + per-Project dedupe),
 * never a stable external-repository identity. `provider='github'` with `externalRepoId`
 * set to a synced GitHubRepo's external Repository ID records the user-confirmed match.
 */
export interface ProjectRepo {
  id: string;
  projectId: string;
  provider: string;
  externalRepoId: string | null;
  /** Candidate family this association was confirmed from; part of candidate identity. */
  locatorKind: RemoteLocatorKind;
  repoUrl: string;
  normalizedRepoUrl: string;
  createdAt: number;
  updatedAt: number;
}

/** One observed remote occurrence backing a candidate (local Git snapshot evidence only). */
export interface RepoEvidence {
  projectPathId: string;
  rootPath: string;
  remoteName: string;
  observedUrl: string;
  redacted: boolean;
  observedAt: number;
  /** False means "last successful observation; path currently unavailable" (stale). */
  pathAvailable: boolean;
}

export interface ProjectRepoCandidate {
  normalizedLocator: string;
  locatorKind: RemoteLocatorKind;
  evidence: RepoEvidence[];
  confirmed: boolean;
}

/** Result of explicitly confirming one ProjectRepo candidate. */
export interface ConfirmProjectRepoResult {
  project: Project;
  repo: ProjectRepo;
  /** False when the identical active association already existed (no duplicate was made). */
  created: boolean;
}

/** User-confirmed match state for one ProjectRepo against locally synced GitHub repos. */
export type ProjectRepoGithubMatchState = 'UNLINKED' | 'CANDIDATES' | 'CONFIRMED';

/** Non-secret metadata of a synced GitHubRepo; `repositoryId` is its stable identity. */
export interface GitHubRepoMatchInfo {
  repositoryId: string;
  ownerLogin: string;
  name: string;
  fullName: string;
  htmlUrl: string;
  private: boolean;
  archived: boolean;
  lastConfirmedAt: number;
}

/** Read-time matching view for one active ProjectRepo (URL equality only proposes candidates). */
export interface ProjectRepoGithubMatch {
  projectRepoId: string;
  state: ProjectRepoGithubMatchState;
  linkedRepo: GitHubRepoMatchInfo | null;
  candidates: GitHubRepoMatchInfo[];
}

/** Result of an explicit GitHubRepo link/unlink: the refreshed Project and all matches. */
export interface ProjectRepoGithubMatchesView {
  project: Project;
  matches: ProjectRepoGithubMatch[];
}

/** Result of explicitly adding or sharing a root on an existing Project. */
export interface AddProjectPathResult {
  project: Project;
  /** False when the root was already active on that Project (no duplicate was added). */
  added: boolean;
}

export type TaskStatus = 'BACKLOG' | 'TODO' | 'IN_PROGRESS' | 'REVIEW' | 'DONE' | 'CANCELLED';
export type TaskPriority = 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';

/**
 * A DevDesk personal Task (DATA_MODEL §2.6). It belongs directly to at most one Project;
 * `projectId: null` is a valid unassociated Task. `priority: null` means unset and is never
 * LOW; the only non-null values are `LOW | MEDIUM | HIGH | URGENT`. `dueDate` is an optional
 * local calendar date (`YYYY-MM-DD`) stored and displayed as text verbatim, never a UTC
 * instant and never converted through a timezone. `completedAt` (UTC Unix milliseconds) is
 * set only while the status is DONE; CANCELLED is never complete.
 * `deletedAt` (UTC Unix milliseconds) is null for live Tasks. A non-null value marks a
 * soft-deleted Task: it is absent from `listTasks()` and only appears in
 * `listDeletedTasks()`, with all other fields and its Activity history preserved.
 */
export interface Task {
  id: string;
  title: string;
  description: string | null;
  status: TaskStatus;
  priority: TaskPriority | null;
  /** Local calendar date (`YYYY-MM-DD`, years 0001–9999); never a UTC instant. */
  dueDate: string | null;
  projectId: string | null;
  createdAt: number;
  updatedAt: number;
  completedAt: number | null;
  deletedAt: number | null;
}

/**
 * Result of the idempotent Task lifecycle commands. `changed: true` means this call
 * actually wrote the deleted marker and one lifecycle ActivityEvent; `changed: false` means
 * the requested state already held and nothing (including timestamps) changed. `task` is
 * always the persisted Task in the requested state.
 */
export interface TaskLifecycleResult {
  task: Task;
  changed: boolean;
}

export type TaskLinkAvailability = 'available' | 'unavailable' | 'missing';
export type TaskLinkTargetType = 'AGENT_SESSION' | 'GITHUB_PULL_REQUEST' | 'GITHUB_ISSUE';

/** Current metadata for a linked AgentSession; never message or tool content. */
export interface TaskLinkAgentSession {
  id: string;
  providerKey: string;
  providerName: string;
  externalSessionId: string;
  title: string | null;
  workingDirectory: string | null;
  status: AgentSessionStatus;
  startedAt: number | null;
  collectedAt: number;
  project: AgentProjectRef | null;
}

export interface TaskLinkProjectRef {
  id: string;
  name: string;
  status: ProjectStatus;
}

/** Current synced GitHub object metadata; identity stays repositoryId + objectId. */
export interface TaskLinkGithubTarget {
  repositoryId: string;
  repositoryFullName: string;
  objectId: string;
  number: number;
  title: string;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  htmlUrl: string;
  authorLogin: string | null;
  draft: boolean | null;
  sourceUpdatedAt: number | null;
  lastSyncedAt: number;
  lastConfirmedAt: number;
  missingAt: number | null;
  freshness: DataFreshness;
  refreshedInLatest: boolean;
  /** Explicit active ProjectRepo links to this GitHub repository; never guessed. */
  projects: TaskLinkProjectRef[];
}

/** Stable composite TaskLink target_id for GitHub PR/Issue identities. */
export function githubTaskLinkTargetId(repositoryId: string, objectId: string): string {
  return `${repositoryId}:${objectId}`;
}

/**
 * A link to a stable internal target identity: AGENT_SESSION, GITHUB_PULL_REQUEST
 * or GITHUB_ISSUE. Links survive task deletion (hidden with the task and
 * restored), unavailable sources, and missing targets; unavailable/missing
 * links remain visible with an explicit reason and an unlink control.
 */
export interface TaskLink {
  id: string;
  taskId: string;
  targetType: string;
  targetId: string;
  createdAt: number;
  availability: TaskLinkAvailability;
  unavailableCode: string | null;
  unavailableMessage: string | null;
  agentSession: TaskLinkAgentSession | null;
  githubTarget: TaskLinkGithubTarget | null;
}

/**
 * Generic read model for one ActivityEvent row (ADR-0008 / ADR-0017). `sourceType` and
 * `eventType` stay raw strings so future sources render honestly without a client-side
 * allow-list. `occurredAt` is the evidence-backed occurrence time (UTC Unix ms) and is
 * `null` when unknown — `collectedAt` is only when DevDesk observed / confirmed the event
 * and is never a substitute for a missing occurrence time. `payloadJson` is the controlled
 * JSON text exactly as stored (0009 parses only known TASK_* status fields and never shows
 * it raw). `isBackfilled` marks explicit historical backfill rows (for example future Git
 * commit history) and must not be presented as a live observation.
 */
export interface ActivityEvent {
  id: string;
  projectId: string | null;
  sourceType: string;
  sourceId: string;
  eventType: string;
  /** Task title snapshot for TASK events; stored source title for every other source. */
  title: string;
  description: string | null;
  payloadJson: string | null;
  occurredAt: number | null;
  collectedAt: number;
  timeSource: string | null;
  isBackfilled: boolean;
  dedupeKey: string | null;
}

export type SourceType = 'PROJECT_SCANNER' | 'GIT' | 'AGENT' | 'GITHUB';
export type SourceHealthStatus =
  | 'AVAILABLE'
  | 'UNAVAILABLE'
  | 'PERMISSION_DENIED'
  | 'UNSUPPORTED'
  | 'ERROR'
  | 'UNKNOWN';
export type DataFreshness = 'UNVERIFIED' | 'FRESH' | 'STALE';
export type SyncResult = 'SUCCEEDED' | 'PARTIAL' | 'FAILED' | 'CANCELLED';

export interface SourceReason {
  code: string;
  message: string;
}

export interface SourceHealth {
  status: SourceHealthStatus;
  reason: SourceReason | null;
  checkedAt: number | null;
}

export interface SourceCoverage {
  scopeKey: string;
  scopeLabel: string;
  refreshed: boolean;
  confirmedAt: number | null;
  reason: SourceReason | null;
}

export interface SourceSyncRecord {
  id: string;
  sourceId: string;
  startedAt: number;
  finishedAt: number;
  result: SyncResult;
  error: SourceReason | null;
  coverage: SourceCoverage[];
}

export interface SourceScope {
  scopeKey: string;
  scopeLabel: string;
  lastConfirmedAt: number | null;
  freshness: DataFreshness;
  refreshedInLatest: boolean;
  reason: SourceReason | null;
}

export interface Source {
  id: string;
  sourceType: SourceType;
  providerKey: string | null;
  displayName: string;
  enabled: boolean;
  health: SourceHealth;
  /** Internal fixed refresh cadence; read-only in V1, never an editable setting. */
  refreshIntervalMs: number;
  /** Internal fixed threshold; read-only in V1, never an editable setting. */
  ttlMs: number;
  /** Weakest current scope freshness; never replaces Health. */
  freshness: DataFreshness;
  lastSuccessAt: number | null;
  latestSync: SourceSyncRecord | null;
  history: SourceSyncRecord[];
  scopes: SourceScope[];
}

export type AgentSessionStatus = 'ACTIVE' | 'COMPLETED' | 'FAILED' | 'UNKNOWN';
export type AgentProjectAssociation = 'AUTO' | 'CANDIDATE' | 'USER' | 'UNASSOCIATED';

export interface AgentProjectRef {
  id: string;
  name: string;
  status: ProjectStatus;
}

/** Why a Project was surfaced as a candidate for one Session. */
export type AgentProjectBasis = 'PATH_ROOT' | 'PATH_ANCESTOR' | 'GIT_COMMON';

export interface AgentProjectCandidate {
  id: string;
  name: string;
  /** Deterministic path evidence, or weak shared-Git-repository evidence. */
  basis: AgentProjectBasis;
  /** Project path that produced the match; display evidence only. */
  matchedPath: string | null;
}

export interface AgentSession {
  id: string;
  providerId: string;
  externalSessionId: string;
  projectId: string | null;
  project: AgentProjectRef | null;
  projectAssociation: AgentProjectAssociation;
  candidateProjects: AgentProjectCandidate[];
  sourceGroupKey: string | null;
  sourceGroupLabel: string | null;
  title: string | null;
  workingDirectory: string | null;
  sourceReference: string | null;
  status: AgentSessionStatus;
  /** Native source lifecycle marker that justified the normalized status. */
  statusNative: string | null;
  /** Last successful confirmation of the status evidence by DevDesk. */
  statusObservedAt: number | null;
  startedAt: number | null;
  endedAt: number | null;
  lastActivityAt: number | null;
  collectedAt: number;
  createdAt: number;
  updatedAt: number;
}

export interface AgentProvider {
  id: string;
  providerKey: string;
  displayName: string;
  adapterKey: string;
  source: Source;
  sessions: AgentSession[];
}

export interface OpenAvailability {
  available: boolean;
  code: string | null;
  message: string | null;
}

/** The two explicit opening channels; `defaultMethod` decides the primary Open button. */
export type AgentOpenChannel = 'desktop' | 'cli';

export interface AgentSessionOpenReadiness {
  /** Desktop when the Provider offers a desktop app, otherwise CLI. */
  defaultMethod: AgentOpenChannel | null;
  /** Opens the desktop app itself; it does not target this exact session. */
  desktop: OpenAvailability;
  /** Resumes exactly this session in the Provider CLI (a terminal). */
  cli: OpenAvailability;
  directory: OpenAvailability;
}

/** Read-only opening readiness for one Provider; sessions are keyed by internal session id. */
export interface ProviderOpenReadiness {
  /** Availability of the primary app action (desktop when offered, otherwise CLI). */
  app: OpenAvailability;
  defaultMethod: AgentOpenChannel | null;
  desktop: OpenAvailability;
  sessions: Record<string, AgentSessionOpenReadiness>;
}

/** Read-only preflight for explicit, user-triggered opening, keyed by Provider key. */
export interface AgentOpenReadiness {
  providers: Record<string, ProviderOpenReadiness>;
}

export type GitHubConnectionState = 'DISCONNECTED' | 'CONNECTED' | 'REAUTH_REQUIRED';

/** Non-secret connection view. Tokens never cross the IPC boundary. */
export interface GitHubConnection {
  state: GitHubConnectionState;
  connectedAt: number | null;
  accessExpiresAt: number | null;
  refreshExpiresAt: number | null;
  lastRefreshedAt: number | null;
  lastError: SourceReason | null;
  needsRefresh: boolean;
}

/** One-time device-flow data shown to the user. The device_code stays in Rust memory. */
export interface GitHubDeviceFlow {
  flowId: string;
  userCode: string;
  verificationUri: string;
  expiresAt: number;
  intervalSeconds: number;
}

export type GitHubDeviceFlowStatus =
  | 'PENDING'
  | 'SLOW_DOWN'
  | 'CONNECTED'
  | 'EXPIRED'
  | 'DENIED'
  | 'ERROR';

export interface GitHubDeviceFlowPoll {
  status: GitHubDeviceFlowStatus;
  intervalSeconds: number | null;
  reason: SourceReason | null;
  connection: GitHubConnection | null;
}

/** Installed App repository currently accessible to the connected GitHub user. */
export interface GitHubAvailableRepository {
  /** GitHub external repository id as decimal text (never a JS number). */
  repositoryId: string;
  installationId: string;
  ownerLogin: string;
  name: string;
  fullName: string;
  htmlUrl: string;
  private: boolean;
}

export interface GitHubRepositoryProblem {
  code: string;
  message: string;
  installationId: string | null;
}

export interface GitHubRepositoryCatalog {
  available: GitHubAvailableRepository[];
  problems: GitHubRepositoryProblem[];
  fetchedAt: number;
  /** Authenticated GitHub user's login; read-only GET /user when available. */
  viewerLogin?: string | null;
}

/** An explicit, persistent sync-scope selection. Soft removal keeps the row. */
export interface GitHubSyncRepository {
  repositoryId: string;
  installationId: string;
  ownerLogin: string;
  name: string;
  fullName: string;
  htmlUrl: string;
  private: boolean;
  selectedAt: number;
}

export interface GitHubRepositorySelectionResult {
  selected: GitHubSyncRepository[];
  problems: GitHubRepositoryProblem[];
}

/**
 * A synced GitHub repository snapshot (0026). `repositoryId` is the GitHub external
 * Repository ID and the stable identity: renames, transfers and different remote URL
 * forms never create a new object. `sourceUpdatedAt` is source metadata only and is
 * never an event time. Nullable source fields are honestly unknown, never invented.
 */
export interface GitHubRepo {
  repositoryId: string;
  installationId: string;
  ownerLogin: string;
  name: string;
  fullName: string;
  htmlUrl: string;
  description: string | null;
  private: boolean;
  fork: boolean;
  archived: boolean;
  visibility: string;
  defaultBranch: string | null;
  sourceCreatedAt: number | null;
  sourceUpdatedAt: number | null;
  sourcePushedAt: number | null;
  firstSeenAt: number;
  lastSyncedAt: number;
  lastConfirmedAt: number;
  freshness: DataFreshness;
  lastSyncResult: SyncResult | null;
  lastSyncError: SourceReason | null;
  /**
   * Open Pull Requests among locally synced, currently returned snapshots.
   * `null` means Pull Request data has never been synced for this repository
   * (no page coverage exists); a number — including 0 — comes from real synced
   * data. Never invented on the client.
   */
  openPullRequestCount: number | null;
  /** Same semantics as `openPullRequestCount`, for Issues. */
  openIssueCount: number | null;
  /**
   * Latest evidence-backed semantic event time (created/merged/closed) among
   * synced PR/Issue snapshots that GitHub still returns; `null` when no
   * PR/Issue activity has been synced. `updated_at` is never used.
   */
  lastActivityAt: number | null;
}

/** Result of one explicit sync of the selected GitHub sync scope. */
export interface GitHubRepoSyncOutcome {
  source: Source;
  repos: GitHubRepo[];
  refreshed: number;
  failed: number;
}

export type GitHubPullRequestState = 'OPEN' | 'CLOSED' | 'MERGED';

export interface GitHubIssueComment {
  id: string;
  authorLogin: string | null;
  body: string;
  createdAt: number | null;
  updatedAt: number | null;
  htmlUrl: string | null;
}

export interface GitHubPullRequestReview {
  id: string;
  authorLogin: string | null;
  /** Raw GitHub state: APPROVED, CHANGES_REQUESTED, COMMENTED, DISMISSED or PENDING. */
  state: string;
  body: string | null;
  submittedAt: number | null;
  commitId: string | null;
  htmlUrl: string | null;
}

export interface GitHubPullRequestReviewComment {
  id: string;
  reviewId: string | null;
  inReplyToId: string | null;
  authorLogin: string | null;
  body: string;
  path: string | null;
  line: number | null;
  createdAt: number | null;
  updatedAt: number | null;
  htmlUrl: string | null;
}

export interface GitHubPullRequestCommit {
  sha: string;
  message: string;
  authorLogin: string | null;
  authorName: string | null;
  committedAt: number | null;
  htmlUrl: string | null;
}

export interface GitHubPullRequestFile {
  filename: string;
  previousFilename: string | null;
  status: string;
  additions: number;
  deletions: number;
  changes: number;
}

export interface GitHubPullRequestCheck {
  id: string;
  /** CHECK_RUN or COMMIT_STATUS. */
  kind: string;
  name: string;
  status: string | null;
  conclusion: string | null;
  detailsUrl: string | null;
  appName: string | null;
  startedAt: number | null;
  completedAt: number | null;
}

export interface GitHubReviewSummary {
  total: number;
  approved: number;
  changesRequested: number;
  commented: number;
  dismissed: number;
  pending: number;
}

export interface GitHubCiSummary {
  /** SUCCESS, FAILURE, PENDING, NONE, NEUTRAL or UNKNOWN. */
  state: string;
  total: number;
  success: number;
  failure: number;
  pending: number;
  neutral: number;
  unknown: number;
}

/** Per-area result of the separate deep-detail enrichment pass. */
export interface GitHubDetailStatus {
  area: string;
  syncedAt: number;
  result: SyncResult;
  error: SourceReason | null;
}

/**
 * A synced GitHub Pull Request snapshot (0028). `(repositoryId, pullRequestId)` is the
 * stable identity; `number` is unique only within its repository. `sourceUpdatedAt` is
 * source metadata only and is never an event time. Nullable fields are honestly unknown
 * and are never invented.
 */
export interface GitHubPullRequest {
  /** GitHub external repository id as decimal text (never a JS number). */
  repositoryId: string;
  /** Current repository full name; renames/transfers keep the same repositoryId. */
  repositoryFullName: string;
  /** GitHub external Pull Request id as decimal text; part of the stable identity. */
  pullRequestId: string;
  /** Repository-local number only; never a cross-repository identity. */
  number: number;
  title: string;
  state: GitHubPullRequestState;
  htmlUrl: string;
  authorLogin: string | null;
  draft: boolean | null;
  sourceCreatedAt: number | null;
  /** Source metadata (GitHub updated_at) only; never an event time. */
  sourceUpdatedAt: number | null;
  mergedAt: number | null;
  closedAt: number | null;
  /** PR description from the existing list response; null when not supplied. */
  body: string | null;
  /** Source branch (`head.ref`) from the existing list response. */
  sourceBranch: string | null;
  /** Target branch (`base.ref`) from the existing list response. */
  targetBranch: string | null;
  /** NULL means GitHub did not supply mergeability (never render as failure). */
  mergeable: boolean | null;
  /** Issue-style comment count when the response supplied it. */
  commentsCount: number | null;
  /** First time richer detail fields were persisted; null = old snapshot. */
  detailsSyncedAt: number | null;
  /** Deep details are loaded only on the single-object view; null on list views. */
  reviews: GitHubPullRequestReview[] | null;
  reviewComments: GitHubPullRequestReviewComment[] | null;
  comments: GitHubIssueComment[] | null;
  commits: GitHubPullRequestCommit[] | null;
  files: GitHubPullRequestFile[] | null;
  checks: GitHubPullRequestCheck[] | null;
  reviewSummary: GitHubReviewSummary | null;
  ciSummary: GitHubCiSummary | null;
  detailStatuses: GitHubDetailStatus[];
  firstSeenAt: number;
  lastSyncedAt: number;
  lastConfirmedAt: number;
  missingAt: number | null;
  freshness: DataFreshness;
  refreshedInLatest: boolean;
}

/**
 * Locally saved Pull Request snapshots plus the latest GitHub sync record that carried
 * Pull Request coverage scopes (`github_prs:`). `latestSync` is independent from later
 * repo/auth-only sync records on the GitHub Source.
 */
export interface GitHubPullRequestsView {
  pullRequests: GitHubPullRequest[];
  latestSync: SourceSyncRecord | null;
}

/** Result of one explicit read-only sync of selected repositories' Pull Requests. */
export interface GitHubPullRequestSyncOutcome {
  source: Source;
  view: GitHubPullRequestsView;
  refreshedPages: number;
  failedPages: number;
}

export type GitHubIssueState = 'OPEN' | 'CLOSED';

/**
 * A synced GitHub Issue snapshot (0029). `(repositoryId, issueId)` is the stable
 * identity; `number` is unique only within its repository. `sourceUpdatedAt` is source
 * metadata only and is never an event time. Nullable fields are honestly unknown and
 * are never invented.
 */
export interface GitHubIssue {
  /** GitHub external repository id as decimal text (never a JS number). */
  repositoryId: string;
  /** Current repository full name; renames/transfers keep the same repositoryId. */
  repositoryFullName: string;
  /** GitHub external Issue id as decimal text; part of the stable identity (not number). */
  issueId: string;
  /** Repository-local number only; never a cross-repository identity. */
  number: number;
  title: string;
  state: GitHubIssueState;
  htmlUrl: string;
  authorLogin: string | null;
  sourceCreatedAt: number | null;
  /** Source metadata (GitHub updated_at) only; never an event time. */
  sourceUpdatedAt: number | null;
  closedAt: number | null;
  /** Labels; null means the field was not fetched for this snapshot (not "none"). */
  labels: string[] | null;
  /** Assignee logins; null means unknown, [] means GitHub returned none. */
  assignees: string[] | null;
  milestoneTitle: string | null;
  /** Real zero when supplied; null when unknown. */
  commentsCount: number | null;
  /** Issue body (Markdown text kept verbatim; never injected as HTML). */
  body: string | null;
  /** First time richer detail fields were persisted; null = old snapshot. */
  detailsSyncedAt: number | null;
  /** Loaded only on the single-object detail view; null on list views. */
  comments: GitHubIssueComment[] | null;
  detailStatuses: GitHubDetailStatus[];
  firstSeenAt: number;
  lastSyncedAt: number;
  lastConfirmedAt: number;
  missingAt: number | null;
  freshness: DataFreshness;
  refreshedInLatest: boolean;
}

/**
 * Locally saved Issue snapshots plus the latest GitHub sync record that carried Issue
 * coverage scopes (`github_issues:`). `latestSync` is independent from later
 * repo/PR/auth-only sync records on the GitHub Source.
 */
export interface GitHubIssuesView {
  issues: GitHubIssue[];
  latestSync: SourceSyncRecord | null;
}

/** Result of one explicit read-only sync of selected repositories' Issues. */
export interface GitHubIssueSyncOutcome {
  source: Source;
  view: GitHubIssuesView;
  refreshedPages: number;
  failedPages: number;
}

export interface DesktopApi {
  /** In-memory startup status from the Rust app state; does not run a new DB init. */
  getStartupStatus(): Promise<StartupStatus>;
  /** Re-runs the real database initialization and returns the new status. */
  retryStartup(): Promise<StartupStatus>;
  getHealth(): Promise<HealthReport>;
  /**
   * Optional domain-specific injection for Settings tests. The production Tauri API always
   * supplies it; older test factories may omit it.
   */
  backup?: BackupApi;
  listPersistenceChecks(): Promise<PersistenceCheck[]>;
  createPersistenceCheck(note: string): Promise<PersistenceCheck>;
  /** Confirmed Projects only; candidates live only in the scan result. */
  listProjects(): Promise<Project[]>;
  /** Opens the OS-native directory chooser. Returns null when cancelled. */
  pickProjectDirectory(title?: string): Promise<string | null>;
  /** Read-only Git discovery. Never creates a Project or deletes existing data. */
  scanProjectDirectory(root: string): Promise<ScanResult>;
  /** Explicit user confirmation of a real Git worktree candidate. */
  confirmProjectCandidate(rootPath: string): Promise<Project>;
  getProject(projectId: string): Promise<Project>;
  /** Re-reads Git for a confirmed Project; failures keep the last good snapshot. */
  refreshProject(projectId: string): Promise<Project>;
  /**
   * Opens one confirmed ProjectPath in Windows Explorer only after the backend re-validates
   * that the registered root still exists and is a directory. Never changes Git or GitHub.
   */
  openProjectPathInExplorer(projectId: string, pathId: string): Promise<void>;
  /** Flips only the user's ACTIVE/ARCHIVED intent; retains every path and snapshot. */
  setProjectArchived(projectId: string, archived: boolean): Promise<Project>;
  /** Non-destructively merges one active Project into another and keeps an archived alias. */
  mergeProjects(sourceProjectId: string, keeperProjectId: string): Promise<ProjectMergeOutcome>;
  /** Moves only the explicitly selected paths, repos and Tasks to the target Project. */
  splitProject(
    sourceProjectId: string,
    targetProjectId: string,
    selection: { pathIds: string[]; repoIds: string[]; taskIds: string[] },
  ): Promise<ProjectSplitOutcome>;
  /** Explicitly adds a Git worktree top-level (never a subdirectory) to an existing Project. */
  addGitRootToProject(projectId: string, rootPath: string): Promise<AddProjectPathResult>;
  /** Explicitly confirms a non-Git directory itself as a root on an existing Project. */
  addNonGitRootToProject(projectId: string, rootPath: string): Promise<AddProjectPathResult>;
  /** Explicitly adds a root already registered on another Project to the target Project. */
  shareProjectPath(pathId: string, targetProjectId: string): Promise<AddProjectPathResult>;
  /** Non-destructively removes one ProjectPath association from a Project. */
  removeProjectPath(projectId: string, pathId: string): Promise<Project>;
  /** Unique Source instances with health, freshness, coverage and recent history. */
  listSources(): Promise<Source[]>;
  /** Changes only the enabled configuration overlay; health and history stay intact. */
  setSourceEnabled(sourceId: string, enabled: boolean): Promise<Source>;
  /** Health-checks the source, then collects it when healthy. */
  refreshSource(sourceId: string): Promise<Source>;
  /** Verified local Agent providers, their unique Source and real session metadata. */
  listAgents(): Promise<AgentProvider[]>;
  /** Explicitly associate (or keep unassociated) one AgentSession; returns the updated provider view. */
  assignAgentSessionProject(sessionId: string, projectId: string | null): Promise<AgentProvider[]>;
  /** Read-only readiness for explicit external opening; never launches an application. */
  getAgentOpenReadiness(): Promise<AgentOpenReadiness>;
  /** Explicit user-triggered launch of one Provider's app (no version gate, no prompt). */
  openAgentApp(providerKey: string): Promise<void>;
  /**
   * Explicit user-triggered open of one indexed session. Without `method` the
   * Provider's default is used (desktop when offered, otherwise CLI); the session
   * drawer may explicitly choose `desktop` (open the app) or `cli` (resume exactly).
   */
  openAgentSession(sessionId: string, method?: AgentOpenChannel): Promise<void>;
  /** Explicit user-triggered opening of one session's validated directory in its Provider. */
  openAgentSessionDirectory(sessionId: string): Promise<void>;
  /**
   * Explicitly confirms one exact observed remote candidate identified by
   * `(locatorKind, normalizedLocator)` as a ProjectRepo (no remote access).
   */
  confirmProjectRepo(
    projectId: string,
    locatorKind: RemoteLocatorKind,
    normalizedLocator: string,
  ): Promise<ConfirmProjectRepoResult>;
  /** Corrects the confirmed locator of one ProjectRepo in place; keeps the row id. */
  updateProjectRepo(projectId: string, repoId: string, locator: string): Promise<Project>;
  /** Non-destructively unlinks one ProjectRepo association (never deletes other data). */
  removeProjectRepo(projectId: string, repoId: string): Promise<Project>;
  /** Read-time GitHubRepo candidates for every active ProjectRepo; never links automatically. */
  listProjectRepoGithubMatches(projectId: string): Promise<ProjectRepoGithubMatch[]>;
  /**
   * Explicitly confirms (or changes) the GitHubRepo match for one active ProjectRepo.
   * Only accepts a synced GitHubRepo's external Repository ID and never accesses GitHub.
   */
  linkProjectRepoGithubRepo(
    projectId: string,
    repoId: string,
    githubRepositoryId: string,
  ): Promise<ProjectRepoGithubMatchesView>;
  /** Clears only the match; the ProjectRepo, GitHubRepo snapshot and history are retained. */
  unlinkProjectRepoGithubRepo(
    projectId: string,
    repoId: string,
  ): Promise<ProjectRepoGithubMatchesView>;
  /** Non-secret GitHub connection metadata; never returns a token. */
  getGitHubConnection(): Promise<GitHubConnection>;
  /** Begin GitHub App device flow; returns the one-time user code, not device_code. */
  beginGitHubDeviceFlow(): Promise<GitHubDeviceFlow>;
  /** Poll once for the given flow; the caller schedules the next poll by intervalSeconds. */
  pollGitHubDeviceFlow(flowId: string): Promise<GitHubDeviceFlowPoll>;
  /** Cancel only a matching pending flow. */
  cancelGitHubDeviceFlow(flowId: string): Promise<boolean>;
  /** Refresh an expired access token using the stored refresh token; returns metadata only. */
  refreshGitHubCredentials(): Promise<GitHubConnection>;
  /** Clear local credential and metadata; Source history stays. Never calls GitHub. */
  clearGitHubCredentials(): Promise<GitHubConnection>;
  /** Local selected sync scope; works even while the account is disconnected. */
  listGithubSyncRepositories(): Promise<GitHubSyncRepository[]>;
  /** Read-only App-installed/accessible catalog; never auto-selects anything. */
  listGithubAvailableRepositories(): Promise<GitHubRepositoryCatalog>;
  /** Explicit single or batch add; ids are re-validated against the read-only catalog. */
  addGithubSyncRepositories(repositoryIds: string[]): Promise<GitHubRepositorySelectionResult>;
  /** Soft-remove local sync scope; saved history is retained and reselect is idempotent. */
  removeGithubSyncRepositories(repositoryIds: string[]): Promise<GitHubSyncRepository[]>;
  /** Locally saved GitHub repo snapshots; never reads the network. */
  listGithubRepos(): Promise<GitHubRepo[]>;
  /** One locally saved GitHub repo snapshot by stable GitHub Repository ID. */
  getGithubRepo(repositoryId: string): Promise<GitHubRepo>;
  /** Read-only sync of the currently selected GitHub sync scope; never writes to GitHub. */
  syncGithubRepos(): Promise<GitHubRepoSyncOutcome>;
  /** Locally saved Pull Request snapshots plus the latest PR-scoped sync record. */
  listGithubPullRequests(): Promise<GitHubPullRequestsView>;
  /** One locally saved Pull Request snapshot by stable (repositoryId, pullRequestId). */
  getGithubPullRequest(repositoryId: string, pullRequestId: string): Promise<GitHubPullRequest>;
  /** Read-only paged Pull Request sync; never writes comments, reviews or merges on GitHub. */
  syncGithubPullRequests(): Promise<GitHubPullRequestSyncOutcome>;
  /** Locally saved Issue snapshots plus the latest Issue-scoped sync record. */
  listGithubIssues(): Promise<GitHubIssuesView>;
  /** One locally saved Issue snapshot by stable (repositoryId, issueId). */
  getGithubIssue(repositoryId: string, issueId: string): Promise<GitHubIssue>;
  /** Read-only paged Issue sync; never writes, comments, closes or labels on GitHub. */
  syncGithubIssues(): Promise<GitHubIssueSyncOutcome>;
  /**
   * All live personal Tasks, ordered by priority weight descending
   * (URGENT > HIGH > MEDIUM > LOW > unset), due date ascending with unset last,
   * creation time ascending, then UUID.
   */
  listTasks(): Promise<Task[]>;
  /**
   * Creates a BACKLOG Task plus its TASK_CREATED ActivityEvent in the same database
   * transaction. `priority` / `dueDate` are nullable; null (or an empty date) means unset.
   * A blank description or Project id is sent as null (unassociated). Invalid priority or
   * due-date values are rejected by the server with a structured TaskError and no write.
   */
  createTask(
    title: string,
    description: string | null,
    projectId: string | null,
    priority: TaskPriority | null,
    dueDate: string | null,
  ): Promise<Task>;
  /**
   * Replaces the editable fields: title, description, Project, priority and due date.
   * Null priority clears it and null dueDate clears the date. Status / completedAt stay
   * put and no ActivityEvent is written. Validation is all-or-nothing.
   */
  updateTask(
    taskId: string,
    title: string,
    description: string | null,
    projectId: string | null,
    priority: TaskPriority | null,
    dueDate: string | null,
  ): Promise<Task>;
  /** Moves a Task to any of the six statuses; the Task row and TASK_* event commit together. */
  setTaskStatus(taskId: string, status: TaskStatus): Promise<Task>;
  /**
   * Soft-deleted Tasks only, for the explicit restore entry. Ordered by `deletedAt`
   * descending, then id ascending. Disjoint from `listTasks()`; pure read.
   */
  listDeletedTasks(): Promise<Task[]>;
  /**
   * Logically deletes a Task: writes `deletedAt` / `updatedAt` and one TASK_DELETED event
   * atomically, preserving the row, every other field and all history. Deleting an already
   * deleted Task is an idempotent success with `changed: false` and no new event.
   */
  deleteTask(taskId: string): Promise<TaskLifecycleResult>;
  /**
   * Restores a soft-deleted Task with the same identity, fields, status, completion time
   * and sort position. Restoring an already live Task is an idempotent success with
   * `changed: false` and no new event.
   */
  restoreTask(taskId: string): Promise<TaskLifecycleResult>;
  /** Explicit TaskLinks for one live Task; hidden when the Task is logically deleted. */
  listTaskLinks(taskId: string): Promise<TaskLink[]>;
  /** Idempotently links one known internal AgentSession; POST-like, but only internal state. */
  createTaskLink(
    taskId: string,
    targetType: TaskLinkTargetType,
    targetId: string,
  ): Promise<TaskLink[]>;
  /** Explicitly removes one TaskLink; repeated unlink is a benign no-op. */
  unlinkTaskLink(taskId: string, linkId: string): Promise<TaskLink[]>;
  /**
   * Read-only timeline source: default-visible ActivityEvents for every source, ordered by
   * known `occurredAt` descending (then `collectedAt` descending, then id ascending) with
   * unknown occurrence times last. Reuses the 0008 visibility boundary: all TASK_* events
   * of logically deleted Tasks (and orphan TASK rows) are hidden, every non-TASK source
   * stays visible. Pure read: never writes, rewrites or synthesizes an event. Range and
   * local-date bucketing happen in the page from this single snapshot.
   */
  listActivityEvents(): Promise<ActivityEvent[]>;
}

const rawTauriApi: DesktopApi = {
  getStartupStatus: () => invoke<StartupStatus>('get_startup_status'),
  retryStartup: () => invoke<StartupStatus>('retry_startup'),
  getHealth: () => invoke<HealthReport>('get_database_health'),
  backup: {
    getOverview: () => invoke<BackupOverview>('get_backup_overview'),
    pickDirectory: async () => {
      const selected = await openDialog({
        directory: true,
        multiple: false,
        title: '选择备份目录',
      });
      return selected ?? null;
    },
    pickBackupFile: async () => {
      const selected = await openDialog({
        directory: false,
        multiple: false,
        title: '选择 DevDesk 备份文件',
      });
      return selected ?? null;
    },
    createBackup: (destinationDir: string) =>
      invoke<BackupInfo>('create_database_backup', { destinationDir }),
    validateBackup: (backupPath: string) =>
      invoke<BackupInfo>('validate_database_backup', { backupPath }),
    restoreBackup: (backupPath: string) =>
      invoke<RestoreResult>('restore_database_backup', { backupPath }),
  },
  listPersistenceChecks: () => invoke<PersistenceCheck[]>('list_persistence_checks'),
  createPersistenceCheck: (note: string) => invoke<PersistenceCheck>('create_persistence_check', { note }),
  listProjects: () => invoke<Project[]>('list_projects'),
  pickProjectDirectory: async (title?: string) => {
    const selected = await openDialog({
      directory: true,
      multiple: false,
      title: title ?? '选择要扫描的目录',
    });
    return selected ?? null;
  },
  scanProjectDirectory: (root: string) => invoke<ScanResult>('scan_project_directory', { root }),
  confirmProjectCandidate: (rootPath: string) =>
    invoke<Project>('confirm_project_candidate', { rootPath }),
  getProject: (projectId: string) => invoke<Project>('get_project', { projectId }),
  refreshProject: (projectId: string) => invoke<Project>('refresh_project', { projectId }),
  openProjectPathInExplorer: (projectId: string, pathId: string) =>
    invoke<void>('open_project_path_in_explorer', { projectId, pathId }),
  setProjectArchived: (projectId: string, archived: boolean) =>
    invoke<Project>('set_project_archived', { projectId, archived }),
  mergeProjects: (sourceProjectId: string, keeperProjectId: string) =>
    invoke<ProjectMergeOutcome>('merge_projects', { sourceProjectId, keeperProjectId }),
  splitProject: (
    sourceProjectId: string,
    targetProjectId: string,
    selection: { pathIds: string[]; repoIds: string[]; taskIds: string[] },
  ) =>
    invoke<ProjectSplitOutcome>('split_project', {
      sourceProjectId,
      targetProjectId,
      pathIds: selection.pathIds,
      repoIds: selection.repoIds,
      taskIds: selection.taskIds,
    }),
  addGitRootToProject: (projectId: string, rootPath: string) =>
    invoke<AddProjectPathResult>('add_git_project_root', { projectId, rootPath }),
  addNonGitRootToProject: (projectId: string, rootPath: string) =>
    invoke<AddProjectPathResult>('add_non_git_project_root', { projectId, rootPath }),
  shareProjectPath: (pathId: string, targetProjectId: string) =>
    invoke<AddProjectPathResult>('share_project_path', { pathId, targetProjectId }),
  removeProjectPath: (projectId: string, pathId: string) =>
    invoke<Project>('remove_project_path', { projectId, pathId }),
  listSources: () => invoke<Source[]>('list_sources'),
  setSourceEnabled: (sourceId: string, enabled: boolean) =>
    invoke<Source>('set_source_enabled', { sourceId, enabled }),
  refreshSource: (sourceId: string) => invoke<Source>('refresh_source', { sourceId }),
  listAgents: () => invoke<AgentProvider[]>('list_agents'),
  assignAgentSessionProject: (sessionId: string, projectId: string | null) =>
    invoke<AgentProvider[]>('assign_agent_session_project', { sessionId, projectId }),
  getAgentOpenReadiness: () => invoke<AgentOpenReadiness>('get_agent_open_readiness'),
  openAgentApp: (providerKey: string) => invoke<void>('open_agent_app', { providerKey }),
  openAgentSession: (sessionId: string, method?: AgentOpenChannel) =>
    invoke<void>('open_agent_session', method ? { sessionId, method } : { sessionId }),
  openAgentSessionDirectory: (sessionId: string) =>
    invoke<void>('open_agent_session_directory', { sessionId }),
  confirmProjectRepo: (
    projectId: string,
    locatorKind: RemoteLocatorKind,
    normalizedLocator: string,
  ) =>
    invoke<ConfirmProjectRepoResult>('confirm_project_repo', {
      projectId,
      locatorKind,
      normalizedLocator,
    }),
  updateProjectRepo: (projectId: string, repoId: string, locator: string) =>
    invoke<Project>('update_project_repo', { projectId, repoId, locator }),
  removeProjectRepo: (projectId: string, repoId: string) =>
    invoke<Project>('remove_project_repo', { projectId, repoId }),
  listProjectRepoGithubMatches: (projectId: string) =>
    invoke<ProjectRepoGithubMatch[]>('list_project_repo_github_matches', { projectId }),
  linkProjectRepoGithubRepo: (
    projectId: string,
    repoId: string,
    githubRepositoryId: string,
  ) =>
    invoke<ProjectRepoGithubMatchesView>('link_project_repo_github_repo', {
      projectId,
      repoId,
      githubRepositoryId,
    }),
  unlinkProjectRepoGithubRepo: (projectId: string, repoId: string) =>
    invoke<ProjectRepoGithubMatchesView>('unlink_project_repo_github_repo', { projectId, repoId }),
  getGitHubConnection: () => invoke<GitHubConnection>('get_github_connection'),
  beginGitHubDeviceFlow: () => invoke<GitHubDeviceFlow>('begin_github_device_flow'),
  pollGitHubDeviceFlow: (flowId: string) =>
    invoke<GitHubDeviceFlowPoll>('poll_github_device_flow', { flowId }),
  cancelGitHubDeviceFlow: (flowId: string) =>
    invoke<boolean>('cancel_github_device_flow', { flowId }),
  refreshGitHubCredentials: () => invoke<GitHubConnection>('refresh_github_credentials'),
  clearGitHubCredentials: () => invoke<GitHubConnection>('clear_github_credentials'),
  listGithubSyncRepositories: () =>
    invoke<GitHubSyncRepository[]>('list_github_sync_repositories'),
  listGithubAvailableRepositories: () =>
    invoke<GitHubRepositoryCatalog>('list_github_available_repositories'),
  addGithubSyncRepositories: (repositoryIds: string[]) =>
    invoke<GitHubRepositorySelectionResult>('add_github_sync_repositories', { repositoryIds }),
  removeGithubSyncRepositories: (repositoryIds: string[]) =>
    invoke<GitHubSyncRepository[]>('remove_github_sync_repositories', { repositoryIds }),
  listGithubRepos: () => invoke<GitHubRepo[]>('list_github_repos'),
  getGithubRepo: (repositoryId: string) =>
    invoke<GitHubRepo>('get_github_repo', { repositoryId }),
  syncGithubRepos: () => invoke<GitHubRepoSyncOutcome>('sync_github_repos'),
  listGithubPullRequests: () =>
    invoke<GitHubPullRequestsView>('list_github_pull_requests'),
  getGithubPullRequest: (repositoryId: string, pullRequestId: string) =>
    invoke<GitHubPullRequest>('get_github_pull_request', { repositoryId, pullRequestId }),
  syncGithubPullRequests: () =>
    invoke<GitHubPullRequestSyncOutcome>('sync_github_pull_requests'),
  listGithubIssues: () => invoke<GitHubIssuesView>('list_github_issues'),
  getGithubIssue: (repositoryId: string, issueId: string) =>
    invoke<GitHubIssue>('get_github_issue', { repositoryId, issueId }),
  syncGithubIssues: () => invoke<GitHubIssueSyncOutcome>('sync_github_issues'),
  listTasks: () => invoke<Task[]>('list_tasks'),
  createTask: (
    title: string,
    description: string | null,
    projectId: string | null,
    priority: TaskPriority | null,
    dueDate: string | null,
  ) => invoke<Task>('create_task', { title, description, projectId, priority, dueDate }),
  updateTask: (
    taskId: string,
    title: string,
    description: string | null,
    projectId: string | null,
    priority: TaskPriority | null,
    dueDate: string | null,
  ) =>
    invoke<Task>('update_task', {
      taskId,
      title,
      description,
      projectId,
      priority,
      dueDate,
    }),
  setTaskStatus: (taskId: string, status: TaskStatus) =>
    invoke<Task>('set_task_status', { taskId, status }),
  listDeletedTasks: () => invoke<Task[]>('list_deleted_tasks'),
  deleteTask: (taskId: string) => invoke<TaskLifecycleResult>('delete_task', { taskId }),
  restoreTask: (taskId: string) => invoke<TaskLifecycleResult>('restore_task', { taskId }),
  listTaskLinks: (taskId: string) => invoke<TaskLink[]>('list_task_links', { taskId }),
  createTaskLink: (
    taskId: string,
    targetType: TaskLinkTargetType,
    targetId: string,
  ) => invoke<TaskLink[]>('create_task_link', { taskId, targetType, targetId }),
  unlinkTaskLink: (taskId: string, linkId: string) =>
    invoke<TaskLink[]>('unlink_task_link', { taskId, linkId }),
  listActivityEvents: () => invoke<ActivityEvent[]>('list_activity_events'),
};

/**
 * Read-only IPC calls join an identical in-flight request. React StrictMode mounts
 * page effects twice in development, and page loads plus their follow-up reads can
 * overlap; sharing the pending promise avoids doing the same DB/filesystem read
 * twice. Entries vanish on settle, so this never serves stale data to a later call.
 * Mutations and dialog/picker commands stay untouched.
 */
const IN_FLIGHT_DEDUPED_READS = new Set<string>([
  'getStartupStatus',
  'getHealth',
  'listPersistenceChecks',
  'listProjects',
  'getProject',
  'listSources',
  'listAgents',
  'getAgentOpenReadiness',
  'listProjectRepoGithubMatches',
  'getGitHubConnection',
  'listGithubSyncRepositories',
  'listGithubAvailableRepositories',
  'listGithubRepos',
  'getGithubRepo',
  'listGithubPullRequests',
  'getGithubPullRequest',
  'listGithubIssues',
  'getGithubIssue',
  'listTasks',
  'listDeletedTasks',
  'listTaskLinks',
  'listActivityEvents',
]);

export const tauriApi: DesktopApi = new Proxy(rawTauriApi, {
  get(target, property, receiver) {
    const value = Reflect.get(target, property, receiver) as unknown;
    if (
      typeof property !== 'string' ||
      !IN_FLIGHT_DEDUPED_READS.has(property) ||
      typeof value !== 'function'
    ) {
      return value;
    }
    return (...args: unknown[]) =>
      dedupeInFlightRead(`${property}:${JSON.stringify(args)}`, () =>
        (value as (...inner: unknown[]) => Promise<unknown>).apply(target, args),
      );
  },
});

export function isApiError(error: unknown): error is ApiError {
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as { code?: unknown; message?: unknown };
  return typeof candidate.code === 'string' && typeof candidate.message === 'string';
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (isApiError(error)) return error.message;
  return String(error);
}
