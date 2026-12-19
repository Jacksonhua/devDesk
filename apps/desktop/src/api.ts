import { invoke } from '@tauri-apps/api/core';
import { open as openDialog } from '@tauri-apps/plugin-dialog';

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

export interface ScanResult {
  scanRoot: string;
  scannedAt: number;
  candidates: ProjectCandidate[];
  alreadyConfirmed: AlreadyConfirmedPath[];
  warnings: ScanWarning[];
  truncated: boolean;
}

export interface PathIssue {
  code: string;
  message: string;
}

export type PathAvailability = 'available' | 'unavailable';
export type ProjectStatus = 'active' | 'archived';

export interface ProjectPath {
  id: string;
  rootPath: string;
  canonicalPathHash: string;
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
  createdAt: number;
  updatedAt: number;
  paths: ProjectPath[];
}

export interface DesktopApi {
  /** In-memory startup status from the Rust app state; does not run a new DB init. */
  getStartupStatus(): Promise<StartupStatus>;
  /** Re-runs the real database initialization and returns the new status. */
  retryStartup(): Promise<StartupStatus>;
  getHealth(): Promise<HealthReport>;
  listPersistenceChecks(): Promise<PersistenceCheck[]>;
  createPersistenceCheck(note: string): Promise<PersistenceCheck>;
  /** Confirmed Projects only; candidates live only in the scan result. */
  listProjects(): Promise<Project[]>;
  /** Opens the OS-native directory chooser. Returns null when cancelled. */
  pickProjectDirectory(): Promise<string | null>;
  /** Read-only Git discovery. Never creates a Project or deletes existing data. */
  scanProjectDirectory(root: string): Promise<ScanResult>;
  /** Explicit user confirmation of a real Git worktree candidate. */
  confirmProjectCandidate(rootPath: string): Promise<Project>;
  getProject(projectId: string): Promise<Project>;
  /** Re-reads Git for a confirmed Project; failures keep the last good snapshot. */
  refreshProject(projectId: string): Promise<Project>;
}

export const tauriApi: DesktopApi = {
  getStartupStatus: () => invoke<StartupStatus>('get_startup_status'),
  retryStartup: () => invoke<StartupStatus>('retry_startup'),
  getHealth: () => invoke<HealthReport>('get_database_health'),
  listPersistenceChecks: () => invoke<PersistenceCheck[]>('list_persistence_checks'),
  createPersistenceCheck: (note: string) => invoke<PersistenceCheck>('create_persistence_check', { note }),
  listProjects: () => invoke<Project[]>('list_projects'),
  pickProjectDirectory: async () => {
    const selected = await openDialog({
      directory: true,
      multiple: false,
      title: '选择要扫描的目录',
    });
    return selected ?? null;
  },
  scanProjectDirectory: (root: string) => invoke<ScanResult>('scan_project_directory', { root }),
  confirmProjectCandidate: (rootPath: string) =>
    invoke<Project>('confirm_project_candidate', { rootPath }),
  getProject: (projectId: string) => invoke<Project>('get_project', { projectId }),
  refreshProject: (projectId: string) => invoke<Project>('refresh_project', { projectId }),
};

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
