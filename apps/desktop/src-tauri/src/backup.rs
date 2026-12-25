//! Manual, local-only SQLite backup validation and guarded restore.
//!
//! Backups use `VACUUM INTO`, which produces a transactionally consistent, self-contained
//! database snapshot using SQLite's online backup-equivalent mechanism and includes committed
//! WAL content. A candidate is published only after a complete write and SQLite integrity +
//! application migration-history validation. Restore copies (never consumes) the backup,
//! validates the copy, closes the caller's pool, moves the current database and every WAL/SHM
//! sidecar aside, then reopens/migrates the copy. Any failure after the swap restores the old
//! files. Neither operation uploads data or automatically deletes user backups/history.

use std::ffi::OsString;
use std::fs::{self, File, OpenOptions};
use std::future::Future;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::Serialize;
use sha2::{Digest, Sha256};
use sqlx::sqlite::{SqliteConnectOptions, SqlitePool, SqlitePoolOptions};
use sqlx::Row;
use uuid::Uuid;

use crate::database::{self, Database, MIGRATOR};
use crate::logging::{format_utc_timestamp, Logger};

pub const DEFAULT_BACKUP_DIRECTORY: &str = "backups";

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BackupOverview {
    pub backup_directory: String,
    pub database_bytes: u64,
    pub wal_bytes: u64,
    pub backup_count: usize,
    pub backup_bytes: u64,
    pub anomalies: Vec<String>,
    pub current_schema_version: i64,
    pub latest_supported_schema_version: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BackupInfo {
    pub path: String,
    pub file_name: String,
    pub size_bytes: u64,
    pub checked_at: i64,
    pub integrity_check: String,
    pub schema_version: i64,
    pub latest_supported_schema_version: i64,
    pub requires_migration: bool,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RestoreResult {
    pub backup: BackupInfo,
    pub migration_version: i64,
    pub checked_at: i64,
}

/// User-facing failure with a stable machine-readable code and a deliberately path-free message.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BackupError {
    pub code: String,
    pub message: String,
}

impl BackupError {
    fn new(code: &str, message: &str) -> Self {
        Self {
            code: code.to_string(),
            message: message.to_string(),
        }
    }

    fn backup_not_found() -> Self {
        Self::new(
            "backup-not-found",
            "找不到所选的备份文件，或它不是普通文件。",
        )
    }

    fn backup_corrupt() -> Self {
        Self::new(
            "backup-corrupt",
            "备份文件已损坏或不是有效的 SQLite 数据库。",
        )
    }

    fn backup_not_devdesk() -> Self {
        Self::new(
            "backup-not-devdesk",
            "这不是 DevDesk 备份：缺少本应用的数据库结构。",
        )
    }

    fn backup_incompatible() -> Self {
        Self::new(
            "backup-incompatible",
            "备份来自不兼容或更新的 DevDesk 版本，当前版本无法恢复。",
        )
    }

    fn backup_unreadable() -> Self {
        Self::new(
            "backup-unreadable",
            "备份文件无法打开，请检查读取权限后重试。",
        )
    }

    fn backup_destination_unavailable() -> Self {
        Self::new(
            "backup-destination-unavailable",
            "无法访问所选备份目录，请检查权限和磁盘空间。",
        )
    }

    fn backup_failed() -> Self {
        Self::new(
            "backup-failed",
            "无法创建一致性备份。当前数据库未被修改；请检查目标磁盘空间后重试。",
        )
    }

    fn backup_validation_failed() -> Self {
        Self::new(
            "backup-validation-failed",
            "新备份未通过完整性校验，未标记为可恢复。",
        )
    }

    fn restore_staging_failed() -> Self {
        Self::new(
            "restore-staging-failed",
            "无法在数据库目录准备恢复暂存文件；当前数据库未被修改。",
        )
    }

    fn restore_failed() -> Self {
        Self::new("restore-failed", "恢复失败，当前本地数据库未被替换。")
    }

    fn restore_rollback_failed() -> Self {
        Self::new(
            "restore-rollback-failed",
            "恢复失败，并且未能完整还原原数据库文件。请保留数据目录并停止继续写入。",
        )
    }
}

impl std::fmt::Display for BackupError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for BackupError {}

pub struct RestoreOutcome {
    pub database: Database,
    pub backup: BackupInfo,
    pub migration_version: i64,
}

pub(crate) struct PreparedRestore {
    staging: Option<PathBuf>,
    info: BackupInfo,
}

impl Drop for PreparedRestore {
    fn drop(&mut self) {
        if let Some(staging) = self.staging.take() {
            let _ = fs::remove_file(staging);
        }
    }
}

/// Read-only local sizes and anomaly facts. No size threshold is a health failure.
pub fn overview(app_data_root: &Path) -> BackupOverview {
    let database = database::database_file(app_data_root);
    let wal = sidecar(&database, "-wal");
    let backup_directory = app_data_root.join(DEFAULT_BACKUP_DIRECTORY);
    let mut anomalies = Vec::new();

    let database_bytes = file_size(&database, "无法读取数据库文件体积。", &mut anomalies);
    let wal_bytes = file_size(&wal, "无法读取 WAL 文件体积。", &mut anomalies);
    let mut backup_count = 0usize;
    let mut backup_bytes = 0u64;
    match fs::read_dir(&backup_directory) {
        Ok(entries) => {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
                if !(name.starts_with("devdesk-backup-") && name.ends_with(".db")) {
                    continue;
                }
                if let Ok(metadata) = entry.metadata() {
                    if metadata.is_file() {
                        backup_count += 1;
                        backup_bytes = backup_bytes.saturating_add(metadata.len());
                    }
                }
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => anomalies.push("无法读取默认备份目录。".to_string()),
    }
    let (version, _) = database::migration_summary();
    BackupOverview {
        backup_directory: backup_directory.to_string_lossy().into_owned(),
        database_bytes,
        wal_bytes,
        backup_count,
        backup_bytes,
        anomalies,
        current_schema_version: version,
        latest_supported_schema_version: version,
    }
}

fn file_size(path: &Path, message: &str, anomalies: &mut Vec<String>) -> u64 {
    match fs::metadata(path) {
        Ok(metadata) => metadata.len(),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => 0,
        Err(_) => {
            anomalies.push(message.to_string());
            0
        }
    }
}

/// Create a consistent backup in `destination_dir`. The final path appears only after the
/// complete temporary output passed validation and SHA-256 was computed.
pub async fn create_backup(
    database: &Database,
    destination_dir: &Path,
    now: i64,
) -> Result<BackupInfo, BackupError> {
    if destination_dir.as_os_str().is_empty() {
        return Err(BackupError::backup_destination_unavailable());
    }
    fs::create_dir_all(destination_dir)
        .map_err(|_| BackupError::backup_destination_unavailable())?;
    if !destination_dir.is_dir() {
        return Err(BackupError::backup_destination_unavailable());
    }
    let final_path = destination_dir.join(backup_file_name(now));
    let temporary_path = destination_dir.join(format!(
        ".restore-candidate-{}.tmp",
        Uuid::new_v4().simple()
    ));
    let temporary = temporary_path
        .to_str()
        .ok_or_else(BackupError::backup_destination_unavailable)?;

    let vacuum = sqlx::query("VACUUM INTO ?")
        .bind(temporary)
        .execute(database.pool())
        .await;
    if vacuum.is_err() {
        let _ = fs::remove_file(&temporary_path);
        return Err(BackupError::backup_failed());
    }
    if sync_file(&temporary_path).is_err() {
        let _ = fs::remove_file(&temporary_path);
        return Err(BackupError::backup_failed());
    }
    finalize_backup_file(&temporary_path, &final_path, now).await
}

/// Publish a complete temporary SQLite output only if validation succeeds.
async fn finalize_backup_file(
    temporary_path: &Path,
    final_path: &Path,
    checked_at: i64,
) -> Result<BackupInfo, BackupError> {
    if final_path.exists() {
        let _ = fs::remove_file(temporary_path);
        return Err(BackupError::backup_destination_unavailable());
    }
    let mut info = match validate_backup_at(temporary_path, checked_at).await {
        Ok(info) => info,
        Err(_) => {
            let _ = fs::remove_file(temporary_path);
            return Err(BackupError::backup_validation_failed());
        }
    };
    if fs::rename(temporary_path, final_path).is_err() {
        let _ = fs::remove_file(temporary_path);
        return Err(BackupError::backup_destination_unavailable());
    }
    info.path = final_path.to_string_lossy().into_owned();
    info.file_name = final_path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    Ok(info)
}

fn backup_file_name(now: i64) -> String {
    let timestamp = format_utc_timestamp(now);
    let digits = timestamp
        .chars()
        .filter(|character| character.is_ascii_digit())
        .collect::<String>();
    let date = digits.get(0..8).unwrap_or("00000000");
    let time = digits.get(8..17).unwrap_or("000000000");
    let suffix = Uuid::new_v4().simple().to_string()[..6].to_string();
    format!("devdesk-backup-{date}-{time}-{suffix}.db")
}

fn sync_file(path: &Path) -> std::io::Result<()> {
    OpenOptions::new().write(true).open(path)?.sync_all()
}

/// Validate a user-selected SQLite file without writing beside or inside it.
pub async fn validate_backup(path: &Path) -> Result<BackupInfo, BackupError> {
    validate_backup_at(path, crate::application::unix_time_ms()).await
}

async fn validate_backup_at(path: &Path, checked_at: i64) -> Result<BackupInfo, BackupError> {
    let metadata = fs::metadata(path).map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            BackupError::backup_not_found()
        } else {
            BackupError::backup_unreadable()
        }
    })?;
    if !metadata.is_file() {
        return Err(BackupError::backup_not_found());
    }
    if metadata.len() == 0 {
        return Err(BackupError::backup_corrupt());
    }
    let options = SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(false)
        .read_only(true)
        .immutable(true)
        .foreign_keys(true)
        .busy_timeout(Duration::from_secs(5));
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await
        .map_err(classify_validation_error)?;
    let result = validate_open_backup(&pool, checked_at).await;
    pool.close().await;
    let mut info = result?;
    info.path = path.to_string_lossy().into_owned();
    info.file_name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    info.size_bytes = metadata.len();
    info.sha256 = hash_file(path).map_err(|_| BackupError::backup_unreadable())?;
    Ok(info)
}

fn classify_validation_error(error: sqlx::Error) -> BackupError {
    let lower = error.to_string().to_ascii_lowercase();
    if lower.contains("unable to open") || lower.contains("permission") {
        BackupError::backup_unreadable()
    } else {
        BackupError::backup_corrupt()
    }
}

async fn validate_open_backup(
    pool: &SqlitePool,
    checked_at: i64,
) -> Result<BackupInfo, BackupError> {
    let integrity: Vec<String> = sqlx::query_scalar("PRAGMA integrity_check")
        .fetch_all(pool)
        .await
        .map_err(classify_validation_error)?;
    if integrity.len() != 1 || !integrity[0].eq_ignore_ascii_case("ok") {
        return Err(BackupError::backup_corrupt());
    }
    let foreign_key_rows = sqlx::query("PRAGMA foreign_key_check")
        .fetch_all(pool)
        .await
        .map_err(classify_validation_error)?;
    if !foreign_key_rows.is_empty() {
        return Err(BackupError::backup_corrupt());
    }

    let tables: Vec<String> =
        sqlx::query_scalar("SELECT name FROM sqlite_master WHERE type = 'table'")
            .fetch_all(pool)
            .await
            .map_err(classify_validation_error)?;
    if !tables.iter().any(|table| table == "_sqlx_migrations") {
        return Err(BackupError::backup_not_devdesk());
    }

    let rows =
        sqlx::query("SELECT version, success, checksum FROM _sqlx_migrations ORDER BY version")
            .fetch_all(pool)
            .await
            .map_err(|_| BackupError::backup_not_devdesk())?;
    let embedded = MIGRATOR.iter().collect::<Vec<_>>();
    if rows.is_empty() {
        return Err(BackupError::backup_not_devdesk());
    }
    if rows.len() > embedded.len() {
        return Err(BackupError::backup_incompatible());
    }
    for (index, row) in rows.iter().enumerate() {
        let expected = embedded[index];
        let version: i64 = row
            .try_get("version")
            .map_err(|_| BackupError::backup_not_devdesk())?;
        let success: bool = row
            .try_get("success")
            .map_err(|_| BackupError::backup_not_devdesk())?;
        let checksum: Vec<u8> = row
            .try_get("checksum")
            .map_err(|_| BackupError::backup_not_devdesk())?;
        if version != expected.version
            || !success
            || checksum.as_slice() != expected.checksum.as_ref()
        {
            return Err(BackupError::backup_incompatible());
        }
    }
    let schema_version = rows
        .last()
        .and_then(|row| row.try_get::<i64, _>("version").ok())
        .unwrap_or(0);
    let latest_supported_schema_version = embedded
        .last()
        .map(|migration| migration.version)
        .unwrap_or(0);
    if schema_version > latest_supported_schema_version {
        return Err(BackupError::backup_incompatible());
    }
    // Check only tables that existed at the backup's schema version, so an honest
    // older DevDesk backup remains a valid migration candidate while a current-version
    // database with missing core tables is rejected as damaged.
    let mut required_tables = vec!["persistence_checks"];
    if schema_version >= 2 {
        required_tables.push("projects");
    }
    if schema_version >= 7 {
        required_tables.extend(["tasks", "activity_events"]);
    }
    for required in required_tables {
        if !tables.iter().any(|table| table == required) {
            return Err(BackupError::backup_corrupt());
        }
    }

    Ok(BackupInfo {
        path: String::new(),
        file_name: String::new(),
        size_bytes: 0,
        checked_at,
        integrity_check: "ok".to_string(),
        schema_version,
        latest_supported_schema_version,
        requires_migration: schema_version < latest_supported_schema_version,
        sha256: String::new(),
    })
}

fn hash_file(path: &Path) -> std::io::Result<String> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let count = file.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        hasher.update(&buffer[..count]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

fn sidecar(database: &Path, suffix: &str) -> PathBuf {
    let mut name = OsString::from(database.as_os_str());
    name.push(suffix);
    PathBuf::from(name)
}

/// Copy and validate the user's backup before the currently open pool is closed.
pub(crate) async fn prepare_restore(
    app_data_root: &Path,
    backup_path: &Path,
) -> Result<PreparedRestore, BackupError> {
    let source = validate_backup(backup_path).await?;
    let data_dir = app_data_root.join("data");
    fs::create_dir_all(&data_dir).map_err(|_| BackupError::restore_staging_failed())?;
    let staging = data_dir.join(format!(".restore-{}.tmp", Uuid::new_v4().simple()));
    if fs::copy(backup_path, &staging).is_err() {
        let _ = fs::remove_file(&staging);
        return Err(BackupError::restore_staging_failed());
    }
    if sync_file(&staging).is_err() {
        let _ = fs::remove_file(&staging);
        return Err(BackupError::restore_staging_failed());
    }
    let staged_info = match validate_backup_at(&staging, source.checked_at).await {
        Ok(info) => info,
        Err(_) => {
            let _ = fs::remove_file(&staging);
            return Err(BackupError::new(
                "backup-changed",
                "备份在准备恢复期间发生变化或已无法完整读取；当前数据库未被修改。",
            ));
        }
    };
    if staged_info.sha256 != source.sha256 {
        let _ = fs::remove_file(&staging);
        return Err(BackupError::new(
            "backup-changed",
            "备份在准备恢复期间发生变化；当前数据库未被修改。",
        ));
    }
    Ok(PreparedRestore {
        staging: Some(staging),
        info: source,
    })
}

/// Commit a prepared restore. The caller must have closed every pool handle to the current
/// database first. If opening/migrating the replacement fails, the original files are moved
/// back before this function returns the error.
pub(crate) async fn commit_prepared_restore(
    app_data_root: &Path,
    prepared: PreparedRestore,
) -> Result<RestoreOutcome, BackupError> {
    commit_prepared_restore_with(app_data_root, prepared, |root| async move {
        database::initialize_database(&root)
            .await
            .map_err(|_| BackupError::restore_failed())
    })
    .await
}

async fn commit_prepared_restore_with<F, Fut>(
    app_data_root: &Path,
    mut prepared: PreparedRestore,
    initialize: F,
) -> Result<RestoreOutcome, BackupError>
where
    F: FnOnce(PathBuf) -> Fut,
    Fut: Future<Output = Result<Database, BackupError>>,
{
    let data_dir = app_data_root.join("data");
    let current = database::database_file(app_data_root);
    let staging = prepared
        .staging
        .take()
        .ok_or_else(BackupError::restore_failed)?;
    let nonce = Uuid::new_v4().simple().to_string();
    let old_base = data_dir.join(format!(".pre-restore-{nonce}"));
    let originals = [
        current.clone(),
        sidecar(&current, "-wal"),
        sidecar(&current, "-shm"),
        sidecar(&current, "-journal"),
    ];
    let old_paths = [
        old_base.clone(),
        sidecar(&old_base, "-wal"),
        sidecar(&old_base, "-shm"),
        sidecar(&old_base, "-journal"),
    ];
    let mut moved: Vec<(PathBuf, PathBuf)> = Vec::new();
    for (original, old) in originals.iter().zip(old_paths.iter()) {
        if fs::symlink_metadata(original).is_err() {
            continue;
        }
        if fs::rename(original, old).is_err() {
            let _ = fs::remove_file(&staging);
            let rollback_ok = restore_moved_files(&mut moved);
            return Err(if rollback_ok {
                BackupError::restore_failed()
            } else {
                BackupError::restore_rollback_failed()
            });
        }
        moved.push((original.clone(), old.clone()));
    }
    if fs::rename(&staging, &current).is_err() {
        let _ = fs::remove_file(&staging);
        let rollback_ok = restore_moved_files(&mut moved);
        return Err(if rollback_ok {
            BackupError::restore_failed()
        } else {
            BackupError::restore_rollback_failed()
        });
    }

    match initialize(app_data_root.to_path_buf()).await {
        Ok(database) => {
            for (_, old) in &moved {
                let _ = fs::remove_file(old);
            }
            let migration_version = database::migration_summary().0;
            Ok(RestoreOutcome {
                database,
                backup: prepared.info.clone(),
                migration_version,
            })
        }
        Err(error) => {
            for original in &originals {
                let _ = fs::remove_file(original);
            }
            let rollback_ok = restore_moved_files(&mut moved);
            Err(if rollback_ok {
                error
            } else {
                BackupError::restore_rollback_failed()
            })
        }
    }
}

fn restore_moved_files(moved: &mut Vec<(PathBuf, PathBuf)>) -> bool {
    let mut restored = true;
    for (original, old) in moved.drain(..).rev() {
        let _ = fs::remove_file(&original);
        if fs::rename(&old, &original).is_err() {
            restored = false;
        }
    }
    restored
}

pub fn log_backup_success(logger: &Logger, info: &BackupInfo, duration_ms: i64) {
    let size = info.size_bytes.to_string();
    let schema = info.schema_version.to_string();
    let duration = duration_ms.max(0).to_string();
    logger.info(
        "backup.created",
        &[
            ("sizeBytes", size.as_str()),
            ("schemaVersion", schema.as_str()),
            ("durationMs", duration.as_str()),
        ],
    );
}

pub fn log_backup_failure(logger: &Logger, error: &BackupError, duration_ms: i64) {
    let duration = duration_ms.max(0).to_string();
    logger.error(
        "backup.failed",
        &[
            ("reasonCode", error.code.as_str()),
            ("durationMs", duration.as_str()),
        ],
    );
}

pub fn log_restore_success(logger: &Logger, result: &RestoreResult, duration_ms: i64) {
    let schema = result.backup.schema_version.to_string();
    let migration = result.migration_version.to_string();
    let size = result.backup.size_bytes.to_string();
    let duration = duration_ms.max(0).to_string();
    logger.info(
        "restore.succeeded",
        &[
            ("backupSchemaVersion", schema.as_str()),
            ("migrationVersion", migration.as_str()),
            ("sizeBytes", size.as_str()),
            ("durationMs", duration.as_str()),
        ],
    );
}

pub fn log_restore_failure(logger: &Logger, error: &BackupError, duration_ms: i64) {
    let duration = duration_ms.max(0).to_string();
    logger.error(
        "restore.failed",
        &[
            ("reasonCode", error.code.as_str()),
            ("durationMs", duration.as_str()),
        ],
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::application::list_persistence_checks;
    use std::borrow::Cow;
    use std::io::Write;
    use tempfile::tempdir;

    #[tokio::test]
    async fn invalid_temporary_output_is_removed_and_never_published() {
        let directory = tempdir().unwrap();
        let temporary = directory.path().join(".restore-candidate-invalid.tmp");
        let final_path = directory.path().join("devdesk-backup-invalid.db");
        let mut file = File::create(&temporary).unwrap();
        file.write_all(b"not a SQLite database").unwrap();
        drop(file);

        let error = finalize_backup_file(&temporary, &final_path, 42)
            .await
            .unwrap_err();
        assert_eq!(error.code, "backup-validation-failed");
        assert!(!final_path.exists());
        assert!(!temporary.exists());
    }

    #[tokio::test]
    async fn failed_post_swap_initialization_restores_old_database_and_all_sidecars() {
        let app_data = tempdir().unwrap();
        let data_dir = app_data.path().join("data");
        fs::create_dir_all(&data_dir).unwrap();
        let current = database::database_file(app_data.path());
        let old_wal = sidecar(&current, "-wal");
        let old_shm = sidecar(&current, "-shm");
        let old_journal = sidecar(&current, "-journal");
        fs::write(&current, b"old-main").unwrap();
        fs::write(&old_wal, b"old-wal").unwrap();
        fs::write(&old_shm, b"old-shm").unwrap();
        fs::write(&old_journal, b"old-journal").unwrap();
        let staging = data_dir.join(".restore-test.tmp");
        fs::write(&staging, b"replacement").unwrap();
        let prepared = PreparedRestore {
            staging: Some(staging.clone()),
            info: BackupInfo {
                path: "unused".to_string(),
                file_name: "unused".to_string(),
                size_bytes: 0,
                checked_at: 0,
                integrity_check: "ok".to_string(),
                schema_version: 24,
                latest_supported_schema_version: 24,
                requires_migration: false,
                sha256: String::new(),
            },
        };

        let error = commit_prepared_restore_with(app_data.path(), prepared, |_| async {
            Err::<Database, BackupError>(BackupError::restore_failed())
        })
        .await
        .err()
        .unwrap();
        assert_eq!(error.code, "restore-failed");
        assert_eq!(fs::read(&current).unwrap(), b"old-main");
        assert_eq!(fs::read(&old_wal).unwrap(), b"old-wal");
        assert_eq!(fs::read(&old_shm).unwrap(), b"old-shm");
        assert_eq!(fs::read(&old_journal).unwrap(), b"old-journal");
        assert!(!staging.exists());
        let leftovers = fs::read_dir(&data_dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|name| name.starts_with(".pre-restore-"))
            .collect::<Vec<_>>();
        assert!(leftovers.is_empty(), "rollback files leaked: {leftovers:?}");
    }

    #[tokio::test]
    async fn compatible_older_backup_is_validated_then_migrated_on_restore() {
        let backup_dir = tempdir().unwrap();
        let old_path = backup_dir.path().join("devdesk-backup-v6.db");
        let options = SqliteConnectOptions::new()
            .filename(&old_path)
            .create_if_missing(true)
            .foreign_keys(true);
        let old_pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options)
            .await
            .unwrap();
        let old_migrator = sqlx::migrate::Migrator {
            migrations: Cow::Owned(MIGRATOR.iter().take(6).cloned().collect()),
            ignore_missing: false,
            locking: true,
            no_tx: false,
        };
        old_migrator.run(&old_pool).await.unwrap();
        sqlx::query(
            "INSERT INTO persistence_checks (id, note, created_at) VALUES ('old', 'old-note', 7)",
        )
        .execute(&old_pool)
        .await
        .unwrap();
        old_pool.close().await;

        let info = validate_backup(&old_path).await.unwrap();
        assert_eq!(info.schema_version, 6);
        assert_eq!(info.latest_supported_schema_version, 24);
        assert!(info.requires_migration);
        assert_eq!(info.integrity_check, "ok");

        let app_data = tempdir().unwrap();
        let current = database::initialize_database(app_data.path())
            .await
            .unwrap();
        current.close().await;
        let prepared = prepare_restore(app_data.path(), &old_path).await.unwrap();
        let outcome = commit_prepared_restore(app_data.path(), prepared)
            .await
            .unwrap();
        assert_eq!(outcome.backup.schema_version, 6);
        assert_eq!(outcome.migration_version, 24);
        let checks = list_persistence_checks(&outcome.database).await.unwrap();
        assert_eq!(checks.len(), 1);
        assert_eq!(checks[0].note, "old-note");
        outcome.database.close().await;
    }
}
