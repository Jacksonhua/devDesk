import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import {
  type BackupApi,
  type BackupInfo,
  type BackupOverview,
  type RestoreResult,
} from './api';
import { DatabaseBackupPanel } from './pages/DatabaseBackupPanel';

const overview: BackupOverview = {
  backupDirectory: 'C:\\Users\\developer\\AppData\\Roaming\\com.devdesk.desktop\\backups',
  databaseBytes: 2_097_152,
  walBytes: 131_072,
  backupCount: 2,
  backupBytes: 4_194_304,
  anomalies: [],
  currentSchemaVersion: 23,
  latestSupportedSchemaVersion: 23,
};

const backup: BackupInfo = {
  path: `${overview.backupDirectory}\\devdesk-backup-20261225-150900.db`,
  fileName: 'devdesk-backup-20261225-150900.db',
  sizeBytes: 1_048_576,
  checkedAt: 1_797_610_140_000,
  integrityCheck: 'ok',
  schemaVersion: 23,
  latestSupportedSchemaVersion: 23,
  requiresMigration: false,
  sha256: 'a'.repeat(64),
};

const restored: RestoreResult = {
  backup,
  migrationVersion: 23,
  checkedAt: 1_797_610_200_000,
};

function makeApi(overrides: Partial<BackupApi> = {}): BackupApi {
  return {
    getOverview: vi.fn().mockResolvedValue(overview),
    pickDirectory: vi.fn().mockResolvedValue(null),
    pickBackupFile: vi.fn().mockResolvedValue(null),
    createBackup: vi.fn().mockResolvedValue(backup),
    validateBackup: vi.fn().mockResolvedValue(backup),
    restoreBackup: vi.fn().mockResolvedValue(restored),
    ...overrides,
  };
}

describe('local database backup and restore panel', () => {
  it('shows the default destination, storage diagnostics and no-automatic-cleanup boundary', async () => {
    const api = makeApi();
    render(<DatabaseBackupPanel api={api} />);

    expect(await screen.findByText(overview.backupDirectory)).toBeTruthy();
    expect(screen.getByText('2.00 MB')).toBeTruthy();
    expect(screen.getByText('128.0 KB')).toBeTruthy();
    expect(screen.getByText('2 个 · 4.00 MB')).toBeTruthy();
    expect(screen.getByText(/不会自动删除旧备份/)).toBeTruthy();
    expect(screen.getByText(/不会上传/)).toBeTruthy();
    expect(screen.getByText(/体积仅用于诊断/)).toBeTruthy();
    expect(api.getOverview).toHaveBeenCalledOnce();
  });

  it('uses a chosen directory and only reports a backup as usable after creation returns validation', async () => {
    let resolveBackup: ((value: BackupInfo) => void) | undefined;
    const pending = new Promise<BackupInfo>((resolve) => {
      resolveBackup = resolve;
    });
    const createBackup = vi.fn().mockReturnValue(pending);
    const pickDirectory = vi.fn().mockResolvedValue('D:\\DevDesk Backups');
    const api = makeApi({ createBackup, pickDirectory });
    render(<DatabaseBackupPanel api={api} />);
    await screen.findByText(overview.backupDirectory);

    fireEvent.click(screen.getByRole('button', { name: '选择备份目录' }));
    await waitFor(() =>
      expect((screen.getByLabelText('备份目的地') as HTMLInputElement).value).toBe(
        'D:\\DevDesk Backups',
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: '创建并校验备份' }));

    expect(await screen.findByText('正在写入并校验备份…')).toBeTruthy();
    expect(screen.queryByText('备份已通过校验，可恢复')).toBeNull();
    expect(createBackup).toHaveBeenCalledWith('D:\\DevDesk Backups');

    resolveBackup?.(backup);
    expect(await screen.findByText('备份已通过校验，可恢复')).toBeTruthy();
    expect(screen.getByText(backup.fileName)).toBeTruthy();
    expect(screen.getByText('SQLite integrity_check: ok')).toBeTruthy();
    expect(screen.getByText(backup.sha256)).toBeTruthy();
    expect(screen.getByText(/^备份 Schema v23/)).toBeTruthy();
  });

  it('records a failed backup attempt as failed and never labels it restorable', async () => {
    const api = makeApi({
      createBackup: vi.fn().mockRejectedValue({ code: 'backup-validation-failed', message: '新备份未通过完整性校验。' }),
    });
    render(<DatabaseBackupPanel api={api} />);
    await screen.findByText(overview.backupDirectory);

    fireEvent.click(screen.getByRole('button', { name: '创建并校验备份' }));
    expect(await screen.findByText('上次备份失败')).toBeTruthy();
    expect(screen.getByText('新备份未通过完整性校验。')).toBeTruthy();
    expect(screen.queryByText('备份已通过校验，可恢复')).toBeNull();
  });

  it('rejects a corrupt selected backup without offering the restore confirmation', async () => {
    const api = makeApi({
      pickBackupFile: vi.fn().mockResolvedValue('C:\\temp\\broken.db'),
      validateBackup: vi.fn().mockRejectedValue({
        code: 'backup-corrupt',
        message: '备份文件已损坏或不是有效的 SQLite 数据库。',
      }),
    });
    render(<DatabaseBackupPanel api={api} />);
    await screen.findByText(overview.backupDirectory);

    fireEvent.click(screen.getByRole('button', { name: '选择备份并检查' }));
    expect(
      await screen.findByText('备份文件已损坏或不是有效的 SQLite 数据库。'),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: '恢复到这份备份…' })).toBeNull();
    expect(api.validateBackup).toHaveBeenCalledWith('C:\\temp\\broken.db');
    expect(api.restoreBackup).not.toHaveBeenCalled();
  });

  it('requires explicit confirmation, explains replacement, cancels safely, then restores', async () => {
    const onRestored = vi.fn().mockResolvedValue(undefined);
    const api = makeApi({
      pickBackupFile: vi.fn().mockResolvedValue(backup.path),
    });
    render(<DatabaseBackupPanel api={api} onRestored={onRestored} />);
    await screen.findByText(overview.backupDirectory);

    fireEvent.click(screen.getByRole('button', { name: '选择备份并检查' }));
    expect(await screen.findByText('备份文件已通过校验')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '恢复到这份备份…' }));

    const dialog = screen.getByRole('dialog', { name: '确认替换当前本地数据？' });
    expect(within(dialog).getByText(/将用备份.*替换当前本地数据/)).toBeTruthy();
    expect(within(dialog).getByText(/备份之后新增或修改的内容将不再出现在恢复后的数据库中/)).toBeTruthy();
    expect(within(dialog).getByText(/关闭当前数据库连接.*WAL\/SHM.*失败时还原原数据库/)).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.restoreBackup).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '恢复到这份备份…' }));
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: '确认替换并恢复' }),
    );

    expect(await screen.findByText(/已从备份恢复.*Migration v23/)).toBeTruthy();
    expect(api.restoreBackup).toHaveBeenCalledWith(backup.path);
    expect(onRestored).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('keeps the panel usable and reports a failed restore without a success notice', async () => {
    const onRestored = vi.fn();
    const api = makeApi({
      pickBackupFile: vi.fn().mockResolvedValue(backup.path),
      restoreBackup: vi.fn().mockRejectedValue({
        code: 'restore-failed',
        message: '恢复失败，当前本地数据库未被替换。',
      }),
    });
    render(<DatabaseBackupPanel api={api} onRestored={onRestored} />);
    await screen.findByText(overview.backupDirectory);
    fireEvent.click(screen.getByRole('button', { name: '选择备份并检查' }));
    await screen.findByText('备份文件已通过校验');
    fireEvent.click(screen.getByRole('button', { name: '恢复到这份备份…' }));
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: '确认替换并恢复' }),
    );

    expect(await screen.findByText('恢复失败，当前本地数据库未被替换。')).toBeTruthy();
    expect(screen.queryByText(/已从备份恢复/)).toBeNull();
    expect(onRestored).not.toHaveBeenCalled();
    expect(
      (screen.getByRole('button', { name: '选择备份并检查' }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });
});
