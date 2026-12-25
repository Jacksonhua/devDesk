import { useEffect, useState } from 'react';
import { CheckCircle2, Database, ShieldCheck } from 'lucide-react';

import {
  errorMessage,
  tauriApi,
  type BackupApi,
  type BackupInfo,
  type BackupOverview,
  type RestoreResult,
} from '../api';
import { Button, Modal } from '../ui';

interface DatabaseBackupPanelProps {
  api?: BackupApi;
  onRestored?: () => void | Promise<void>;
}

type LastBackupResult =
  | { kind: 'success'; info: BackupInfo }
  | { kind: 'error'; message: string };

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function formatCheckedAt(milliseconds: number): string {
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(new Date(milliseconds));
}

function BackupDetails({ info }: { info: BackupInfo }) {
  return (
    <dl className="backup-details">
      <div>
        <dt>备份文件</dt>
        <dd><code>{info.fileName}</code></dd>
      </div>
      <div>
        <dt>完整性</dt>
        <dd>SQLite integrity_check: {info.integrityCheck}</dd>
      </div>
      <div>
        <dt>结构版本</dt>
        <dd>
          备份 Schema v{info.schemaVersion}
          {info.requiresMigration
            ? `，恢复时升级到当前 v${info.latestSupportedSchemaVersion}`
            : '，与当前版本兼容'}
        </dd>
      </div>
      <div>
        <dt>文件体积 / 校验时间</dt>
        <dd>{formatBytes(info.sizeBytes)} · {formatCheckedAt(info.checkedAt)}</dd>
      </div>
      <div className="backup-detail-wide">
        <dt>SHA-256</dt>
        <dd><code className="backup-sha">{info.sha256}</code></dd>
      </div>
    </dl>
  );
}

export function DatabaseBackupPanel({
  api = tauriApi.backup!,
  onRestored,
}: DatabaseBackupPanelProps) {
  const [overview, setOverview] = useState<BackupOverview | null>(null);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(true);
  const [destinationDir, setDestinationDir] = useState('');
  const [busy, setBusy] = useState<'create' | 'validate' | 'restore' | null>(null);
  const [lastBackup, setLastBackup] = useState<LastBackupResult | null>(null);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [validated, setValidated] = useState<BackupInfo | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [restoreOutcome, setRestoreOutcome] = useState<RestoreResult | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  async function refreshOverview(initial = false): Promise<void> {
    if (initial) setLoadingOverview(true);
    try {
      const next = await api.getOverview();
      setOverview(next);
      setDestinationDir((current) => current || next.backupDirectory);
      setOverviewError(null);
    } catch (error) {
      setOverviewError(errorMessage(error));
    } finally {
      if (initial) setLoadingOverview(false);
    }
  }

  useEffect(() => {
    void refreshOverview(true);
    // The API object is the boundary for this mount; a failed overview has an explicit retry.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function chooseDirectory() {
    try {
      const selected = await api.pickDirectory();
      if (selected) setDestinationDir(selected);
    } catch (error) {
      setLastBackup({ kind: 'error', message: errorMessage(error) });
    }
  }

  async function createBackup() {
    const destination = destinationDir.trim();
    if (!destination || busy) {
      if (!destination) {
        setLastBackup({ kind: 'error', message: '请先选择备份目的地。' });
      }
      return;
    }
    setBusy('create');
    setLastBackup(null);
    try {
      const info = await api.createBackup(destination);
      setLastBackup({ kind: 'success', info });
      await refreshOverview();
    } catch (error) {
      setLastBackup({ kind: 'error', message: errorMessage(error) });
    } finally {
      setBusy(null);
    }
  }

  async function chooseBackup() {
    if (busy) return;
    setValidationError(null);
    setRestoreError(null);
    setRestoreOutcome(null);
    setValidated(null);
    setSelectedPath(null);
    try {
      const selected = await api.pickBackupFile();
      if (!selected) return;
      setSelectedPath(selected);
      setBusy('validate');
      const info = await api.validateBackup(selected);
      setValidated(info);
    } catch (error) {
      setValidationError(errorMessage(error));
    } finally {
      setBusy(null);
    }
  }

  async function confirmRestore() {
    if (!selectedPath || !validated || busy === 'restore') return;
    setBusy('restore');
    setRestoreError(null);
    try {
      const outcome = await api.restoreBackup(selectedPath);
      setConfirmOpen(false);
      setValidated(null);
      setSelectedPath(null);
      setRestoreOutcome(outcome);
      try {
        await onRestored?.();
      } catch {
        // The restore itself succeeded; a later projection refresh failure must not hide it.
      }
      await refreshOverview();
    } catch (error) {
      setConfirmOpen(false);
      setRestoreError(errorMessage(error));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="panel backup-panel" aria-labelledby="backup-title">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">LOCAL DATA SAFETY</p>
          <h2 id="backup-title">本地备份与恢复</h2>
        </div>
        <Database size={22} strokeWidth={1.6} aria-hidden="true" />
      </div>
      <p className="panel-copy">
        备份只写入本机，不会上传到云端，也不会自动删除旧备份。需要腾出空间时由你明确管理备份文件。
        一致性快照包含主库与 WAL 中已经提交的内容；临时产出或未通过校验的文件不会显示为可恢复备份。
      </p>

      {loadingOverview ? (
        <p className="backup-muted" role="status">正在读取本地存储信息…</p>
      ) : overviewError && !overview ? (
        <div className="backup-inline-state">
          <p className="form-message is-error" role="alert">{overviewError}</p>
          <Button variant="quiet" onClick={() => { void refreshOverview(true); }}>
            重试读取
          </Button>
        </div>
      ) : overview ? (
        <>
          <div className="backup-storage-grid" aria-label="本地存储诊断">
            <article className="backup-storage-card backup-storage-wide">
              <span>默认备份目录</span>
              <code>{overview.backupDirectory}</code>
            </article>
            <article className="backup-storage-card">
              <span>数据库文件体积</span>
              <strong>{formatBytes(overview.databaseBytes)}</strong>
            </article>
            <article className="backup-storage-card">
              <span>WAL 文件体积</span>
              <strong>{formatBytes(overview.walBytes)}</strong>
            </article>
            <article className="backup-storage-card">
              <span>默认目录已有备份</span>
              <strong>{overview.backupCount} 个 · {formatBytes(overview.backupBytes)}</strong>
            </article>
          </div>
          <p className="backup-diagnostic-note">
            以上体积仅用于诊断，不会单独把数据库健康状态判为异常。WAL 与备份文件保留在本地，
            DevDesk 没有自动保留期或清空历史入口。
          </p>
          {overview.anomalies.length > 0 && (
            <p className="form-message is-warning" role="status">
              存储诊断：{overview.anomalies.join('；')}
            </p>
          )}
        </>
      ) : null}

      <div className="backup-section">
        <h3>创建一致性备份</h3>
        <p>
          备份使用 SQLite 一致性快照，在活跃 WAL 写入时仍只捕获一个完整事务视图。
          只有临时文件完整写入并通过 SQLite 完整性校验后，才会把它发布为可恢复备份。
        </p>
        <label htmlFor="backup-destination">备份目的地</label>
        <div className="backup-directory-row">
          <input
            id="backup-destination"
            type="text"
            value={destinationDir}
            onChange={(event) => { setDestinationDir(event.target.value); }}
            placeholder="选择一个用于保存备份的本机目录"
            disabled={busy !== null}
          />
          <Button variant="quiet" onClick={() => { void chooseDirectory(); }} disabled={busy !== null}>
            选择备份目录
          </Button>
        </div>
        <div className="backup-action-row">
          <Button
            onClick={() => { void createBackup(); }}
            disabled={busy !== null || !destinationDir.trim()}
          >
            {busy === 'create' ? '正在写入并校验备份…' : '创建并校验备份'}
          </Button>
          {busy === 'create' && <span className="backup-muted" role="status">完整写入与完整性校验完成前不会报告成功。</span>}
        </div>
        {lastBackup && (
          <div className="backup-result" aria-label="上次备份结果">
            {lastBackup.kind === 'success' ? (
              <div role="status">
                <p className="backup-result-title is-success">
                  <CheckCircle2 size={17} strokeWidth={1.8} aria-hidden="true" />
                  备份已通过校验，可恢复
                </p>
                <code className="backup-result-path">{lastBackup.info.path}</code>
                <BackupDetails info={lastBackup.info} />
              </div>
            ) : (
              <div>
                <p className="backup-result-title is-error">上次备份失败</p>
                <p className="form-message is-error" role="alert">{lastBackup.message}</p>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="backup-section">
        <h3>从备份恢复</h3>
        <p>
          恢复会用备份替换当前本地数据。候选备份先完整校验；确认后 DevDesk
          会关闭当前数据库连接、停用旧 WAL/SHM，并把备份重新初始化为本机数据库。
          恢复失败会还原原数据库，不会把未完成的文件当作当前数据。
        </p>
        <Button
          variant="quiet"
          onClick={() => { void chooseBackup(); }}
          disabled={busy !== null}
        >
          {busy === 'validate' ? '正在校验备份…' : '选择备份并检查'}
        </Button>
        {validationError && (
          <p className="form-message is-error" role="alert">{validationError}</p>
        )}
        {validated && (
          <div className="backup-validated">
            <p className="backup-result-title is-success">
              <ShieldCheck size={17} strokeWidth={1.8} aria-hidden="true" />
              备份文件已通过校验
            </p>
            <BackupDetails info={validated} />
            <div className="backup-action-row">
              <Button
                variant="quiet"
                onClick={() => { setConfirmOpen(true); }}
                disabled={busy !== null}
              >
                恢复到这份备份…
              </Button>
              <span className="backup-muted">下一步会先要求确认，不会立即覆盖当前数据。</span>
            </div>
          </div>
        )}
        {restoreError && (
          <p className="form-message is-error" role="alert">{restoreError}</p>
        )}
        {restoreOutcome && (
          <p className="form-message is-saved" role="status">
            已从备份恢复。当前 Migration v{restoreOutcome.migrationVersion}，数据库连接已重新初始化。
          </p>
        )}
      </div>

      <Modal
        open={confirmOpen}
        title="确认替换当前本地数据？"
        onClose={() => {
          if (busy !== 'restore') setConfirmOpen(false);
        }}
      >
        {validated && (
          <>
            <p>
              将用备份「{validated.fileName}」替换当前本地数据。备份之后新增或修改的内容将不再出现在恢复后的数据库中。
            </p>
            <p>
              恢复会关闭当前数据库连接、移走旧 WAL/SHM 并重新初始化；失败时还原原数据库。
            </p>
            <p>
              该备份的完整性校验为 {validated.integrityCheck}，结构版本为 v{validated.schemaVersion}
              {validated.requiresMigration
                ? `，恢复时会先升级到当前 v${validated.latestSupportedSchemaVersion}。`
                : '，与当前 DevDesk 版本兼容。'}
            </p>
            <p>原始备份文件会保留，不会被恢复操作删除或改写。</p>
            <div className="ui-modal-actions">
              <Button
                variant="quiet"
                onClick={() => { setConfirmOpen(false); }}
                disabled={busy === 'restore'}
              >
                取消
              </Button>
              <Button
                onClick={() => { void confirmRestore(); }}
                disabled={busy === 'restore'}
              >
                {busy === 'restore' ? '正在恢复…' : '确认替换并恢复'}
              </Button>
            </div>
          </>
        )}
      </Modal>
    </section>
  );
}
