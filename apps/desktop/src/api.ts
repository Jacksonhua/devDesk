import { invoke } from '@tauri-apps/api/core';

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

export interface DesktopApi {
  /** In-memory startup status from the Rust app state; does not run a new DB init. */
  getStartupStatus(): Promise<StartupStatus>;
  /** Re-runs the real database initialization and returns the new status. */
  retryStartup(): Promise<StartupStatus>;
  getHealth(): Promise<HealthReport>;
  listPersistenceChecks(): Promise<PersistenceCheck[]>;
  createPersistenceCheck(note: string): Promise<PersistenceCheck>;
}

export const tauriApi: DesktopApi = {
  getStartupStatus: () => invoke<StartupStatus>('get_startup_status'),
  retryStartup: () => invoke<StartupStatus>('retry_startup'),
  getHealth: () => invoke<HealthReport>('get_database_health'),
  listPersistenceChecks: () => invoke<PersistenceCheck[]>('list_persistence_checks'),
  createPersistenceCheck: (note: string) => invoke<PersistenceCheck>('create_persistence_check', { note }),
};

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
