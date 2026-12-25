use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use devdesk_lib::application::{create_persistence_check, inspect_health, list_persistence_checks};
use devdesk_lib::backup::validate_backup;
use devdesk_lib::database::database_file;
use devdesk_lib::domain::HealthState;
use devdesk_lib::logging::LOG_FILE_NAME;
use devdesk_lib::startup::{initialize, StartupPaths, StartupStatus};
use devdesk_lib::AppState;
use sqlx::sqlite::SqlitePool;
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use tempfile::{tempdir, TempDir};
use tokio::sync::Barrier;

struct TestApp {
    app_data: TempDir,
    logs: TempDir,
    paths: StartupPaths,
    state: AppState,
}

impl TestApp {
    async fn new() -> Self {
        let app_data = tempdir().unwrap();
        let logs = tempdir().unwrap();
        let paths = StartupPaths::new(
            app_data.path().to_path_buf(),
            logs.path().to_path_buf(),
            "0.1.0-test",
        );
        let outcome = initialize(&paths).await;
        assert!(matches!(outcome.status, StartupStatus::Ready));
        let state = AppState::new(paths.clone(), outcome);
        Self {
            app_data,
            logs,
            paths,
            state,
        }
    }

    async fn add_note(&self, note: &str, created_at: i64) {
        create_persistence_check(&self.state.database().unwrap(), note, created_at)
            .await
            .unwrap();
    }

    async fn notes(&self) -> Vec<String> {
        sorted_notes(&self.state).await
    }

    async fn restart(&self) -> AppState {
        let database = self.state.database().unwrap();
        database.close().await;
        let outcome = initialize(&self.paths).await;
        assert!(matches!(outcome.status, StartupStatus::Ready));
        AppState::new(self.paths.clone(), outcome)
    }

    fn database_path(&self) -> PathBuf {
        database_file(self.app_data.path())
    }

    fn wal_path(&self) -> PathBuf {
        sidecar(&self.database_path(), "-wal")
    }

    fn raw_log(&self) -> String {
        fs::read_to_string(self.logs.path().join(LOG_FILE_NAME)).unwrap()
    }
}

fn sidecar(database: &Path, suffix: &str) -> PathBuf {
    PathBuf::from(format!("{}{}", database.to_string_lossy(), suffix))
}

async fn sorted_notes(state: &AppState) -> Vec<String> {
    let database = state.database().unwrap();
    let mut notes = list_persistence_checks(&database)
        .await
        .unwrap()
        .into_iter()
        .map(|check| check.note)
        .collect::<Vec<_>>();
    notes.sort();
    notes
}

async fn notes_in_backup(path: &Path) -> Vec<String> {
    let options = SqliteConnectOptions::new()
        .filename(path)
        .read_only(true)
        .create_if_missing(false);
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await
        .unwrap();
    let mut notes: Vec<String> = sqlx::query_scalar("SELECT note FROM persistence_checks")
        .fetch_all(&pool)
        .await
        .unwrap();
    pool.close().await;
    notes.sort();
    notes
}

async fn writable_pool(path: &Path, create: bool) -> SqlitePool {
    let options = SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(create);
    SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await
        .unwrap()
}

#[tokio::test]
async fn backup_during_active_wal_writes_is_self_contained_and_restores_in_an_isolated_instance() {
    let app = TestApp::new().await;
    for index in 0..24 {
        app.add_note(&format!("before-{index:03}"), 1_000 + index)
            .await;
    }
    assert!(
        app.wal_path().metadata().unwrap().len() > 0,
        "the committed rows must still live in the active WAL before backup"
    );

    let destination = tempdir().unwrap();
    let writer_database = app.state.database().unwrap();
    let barrier = Arc::new(Barrier::new(2));
    let writer_barrier = Arc::clone(&barrier);
    let writer = tokio::spawn(async move {
        for index in 0..8 {
            create_persistence_check(
                &writer_database,
                &format!("during-{index:03}"),
                2_000 + index,
            )
            .await
            .unwrap();
        }
        writer_barrier.wait().await;
        for index in 8..80 {
            create_persistence_check(
                &writer_database,
                &format!("during-{index:03}"),
                2_000 + index,
            )
            .await
            .unwrap();
            if index % 4 == 0 {
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
        }
    });

    barrier.wait().await;
    let info = app.state.create_backup(destination.path()).await.unwrap();
    writer.await.unwrap();

    assert_eq!(info.integrity_check, "ok");
    assert_eq!(info.schema_version, 24);
    assert_eq!(info.latest_supported_schema_version, 24);
    assert!(!info.requires_migration);
    assert_eq!(info.sha256.len(), 64);
    assert!(info.size_bytes > 0);
    assert_eq!(Path::new(&info.path).parent(), Some(destination.path()));
    assert!(Path::new(&info.path).is_file());
    assert!(!sidecar(Path::new(&info.path), "-wal").exists());

    let snapshot_notes = notes_in_backup(Path::new(&info.path)).await;
    for index in 0..24 {
        assert!(snapshot_notes.contains(&format!("before-{index:03}")));
    }
    for index in 0..8 {
        assert!(
            snapshot_notes.contains(&format!("during-{index:03}")),
            "a row committed to WAL before the concurrent backup must be present"
        );
    }
    assert!(
        snapshot_notes.len() >= 32,
        "the backup must include committed WAL rows, not only the main file"
    );

    let isolated = TestApp::new().await;
    isolated.add_note("isolated-current-only", 9_000).await;
    let restore = isolated
        .state
        .restore_backup(Path::new(&info.path))
        .await
        .unwrap();
    assert_eq!(restore.migration_version, 24);
    assert_eq!(restore.backup.sha256, info.sha256);
    assert_eq!(isolated.notes().await, snapshot_notes);
    let health = inspect_health(&isolated.state.database().unwrap())
        .await
        .unwrap();
    assert_eq!(health.state, HealthState::Ready);
    assert_eq!(health.migration_version, 24);
    assert_eq!(health.migrations.len(), 24);

    let reopened = isolated.restart().await;
    assert_eq!(sorted_notes(&reopened).await, snapshot_notes);
}

#[tokio::test]
async fn corrupt_non_app_and_incompatible_backups_are_rejected_without_touching_current_data() {
    let app = TestApp::new().await;
    app.add_note("keep-current", 123).await;
    let destination = tempdir().unwrap();
    let valid = app.state.create_backup(destination.path()).await.unwrap();

    let corrupt = destination.path().join("corrupt.db");
    fs::write(&corrupt, b"this is not a SQLite database").unwrap();
    let corrupt_error = validate_backup(&corrupt).await.unwrap_err();
    assert_eq!(corrupt_error.code, "backup-corrupt");
    let restore_corrupt = app.state.restore_backup(&corrupt).await.unwrap_err();
    assert_eq!(restore_corrupt.code, "backup-corrupt");
    assert_eq!(app.notes().await, vec!["keep-current"]);
    assert!(corrupt.exists(), "rejected user files are never deleted");

    let unrelated = destination.path().join("unrelated.db");
    let unrelated_pool = writable_pool(&unrelated, true).await;
    sqlx::query("CREATE TABLE harmless (id INTEGER PRIMARY KEY)")
        .execute(&unrelated_pool)
        .await
        .unwrap();
    unrelated_pool.close().await;
    let unrelated_error = validate_backup(&unrelated).await.unwrap_err();
    assert_eq!(unrelated_error.code, "backup-not-devdesk");
    let restore_unrelated = app.state.restore_backup(&unrelated).await.unwrap_err();
    assert_eq!(restore_unrelated.code, "backup-not-devdesk");
    assert_eq!(app.notes().await, vec!["keep-current"]);

    let future = destination.path().join("future.db");
    fs::copy(&valid.path, &future).unwrap();
    let future_pool = writable_pool(&future, false).await;
    sqlx::query("UPDATE _sqlx_migrations SET version = 999 WHERE version = 24")
        .execute(&future_pool)
        .await
        .unwrap();
    future_pool.close().await;
    let future_error = validate_backup(&future).await.unwrap_err();
    assert_eq!(future_error.code, "backup-incompatible");
    let restore_future = app.state.restore_backup(&future).await.unwrap_err();
    assert_eq!(restore_future.code, "backup-incompatible");

    let tampered = destination.path().join("tampered-checksum.db");
    fs::copy(&valid.path, &tampered).unwrap();
    let tampered_pool = writable_pool(&tampered, false).await;
    sqlx::query("UPDATE _sqlx_migrations SET checksum = X'00' WHERE version = 24")
        .execute(&tampered_pool)
        .await
        .unwrap();
    tampered_pool.close().await;
    let tampered_error = validate_backup(&tampered).await.unwrap_err();
    assert_eq!(tampered_error.code, "backup-incompatible");
    let restore_tampered = app.state.restore_backup(&tampered).await.unwrap_err();
    assert_eq!(restore_tampered.code, "backup-incompatible");

    assert_eq!(app.notes().await, vec!["keep-current"]);
    let health = inspect_health(&app.state.database().unwrap())
        .await
        .unwrap();
    assert_eq!(health.state, HealthState::Ready);
    assert_eq!(health.migration_version, 24);
    assert!(Path::new(&valid.path).exists());

    let raw_log = app.raw_log();
    assert!(
        raw_log.contains("backup.created") || raw_log.contains("\"event\":\"backup.created\""),
        "backup operations must leave a redacted diagnostic event"
    );
    assert!(!raw_log.contains(&valid.file_name));
    assert!(!raw_log.contains(destination.path().file_name().unwrap().to_str().unwrap()));
    assert!(!raw_log.contains(
        &app.app_data
            .path()
            .file_name()
            .unwrap()
            .to_string_lossy()
            .to_string()
    ));
}

#[tokio::test]
async fn restore_replaces_current_wal_state_without_applying_old_wal_or_shm_remnants() {
    let app = TestApp::new().await;
    app.add_note("backup-only", 100).await;
    let destination = tempdir().unwrap();
    let backup = app.state.create_backup(destination.path()).await.unwrap();

    app.add_note("after-backup-must-disappear", 200).await;
    assert!(
        app.wal_path().metadata().unwrap().len() > 0,
        "the replacement test must start with live WAL content"
    );
    let restore = app
        .state
        .restore_backup(Path::new(&backup.path))
        .await
        .unwrap();
    assert_eq!(restore.migration_version, 24);
    assert_eq!(app.notes().await, vec!["backup-only"]);
    assert!(
        Path::new(&backup.path).exists(),
        "restore copies, never consumes, a backup"
    );

    let health = inspect_health(&app.state.database().unwrap())
        .await
        .unwrap();
    assert_eq!(health.state, HealthState::Ready);
    assert_eq!(health.journal_mode.to_lowercase(), "wal");
    assert_eq!(health.migration_version, 24);
    let data_dir = app.database_path().parent().unwrap().to_path_buf();
    let leftovers = fs::read_dir(data_dir)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|name| name.contains(".restore-") || name.contains(".pre-restore-"))
        .collect::<Vec<_>>();
    assert!(
        leftovers.is_empty(),
        "temporary swap files leaked: {leftovers:?}"
    );

    let reopened = app.restart().await;
    assert_eq!(sorted_notes(&reopened).await, vec!["backup-only"]);
}
