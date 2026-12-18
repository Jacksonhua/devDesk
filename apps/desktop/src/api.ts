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

export interface DesktopApi {
  getHealth(): Promise<HealthReport>;
  listPersistenceChecks(): Promise<PersistenceCheck[]>;
  createPersistenceCheck(note: string): Promise<PersistenceCheck>;
}

export const tauriApi: DesktopApi = {
  getHealth: () => invoke<HealthReport>('get_database_health'),
  listPersistenceChecks: () => invoke<PersistenceCheck[]>('list_persistence_checks'),
  createPersistenceCheck: (note: string) => invoke<PersistenceCheck>('create_persistence_check', { note }),
};

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
