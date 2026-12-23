use std::fs;
use std::path::Path;

use devdesk_lib::application::inspect_health;
use devdesk_lib::database::{database_file, DatabaseInitPhase};
use devdesk_lib::domain::HealthState;
use devdesk_lib::logging::LOG_FILE_NAME;
use devdesk_lib::startup::{recovery_for, StartupFailure, StartupPaths, StartupStatus};
use devdesk_lib::AppState;
use serde_json::Value;
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use tempfile::tempdir;

fn paths(app_data: &Path, log_dir: &Path) -> StartupPaths {
    StartupPaths::new(app_data.to_path_buf(), log_dir.to_path_buf(), "0.1.0-test")
}

fn expect_failure(status: StartupStatus) -> StartupFailure {
    match status {
        StartupStatus::Failed { failure } => failure,
        StartupStatus::Ready => {
            panic!("startup must not report ready after a real database failure")
        }
    }
}

fn log_records(log_dir: &Path) -> Vec<Value> {
    let raw = fs::read_to_string(log_dir.join(LOG_FILE_NAME)).expect("the diagnostic log exists");
    raw.lines()
        .map(|line| serde_json::from_str::<Value>(line).expect("every log line is valid JSON"))
        .collect()
}

fn event_names(records: &[Value]) -> Vec<String> {
    records
        .iter()
        .map(|record| record["event"].as_str().unwrap().to_string())
        .collect()
}

fn raw_log(log_dir: &Path) -> String {
    fs::read_to_string(log_dir.join(LOG_FILE_NAME)).unwrap()
}

fn assert_no_personal_paths(raw: &str) {
    if let Ok(username) = std::env::var("USERNAME") {
        if username.len() > 2 {
            assert!(
                !raw.contains(&username),
                "user name leaked into log or diagnostic: {raw}"
            );
        }
    }
    assert!(
        !raw.contains("AppData\\\\Local\\\\Temp"),
        "temp root leaked: {raw}"
    );
    assert!(
        !raw.contains("AppData\\Local\\Temp"),
        "temp root leaked: {raw}"
    );
}

#[tokio::test]
async fn fresh_startup_is_ready_and_writes_structured_logs_with_placeholders() {
    let app_data = tempdir().unwrap();
    let log_dir = tempdir().unwrap();
    let outcome = devdesk_lib::startup::initialize(&paths(app_data.path(), log_dir.path())).await;

    let database = match outcome.database {
        Some(database) => database,
        None => panic!(
            "fresh startup should produce a database, got {:?}",
            outcome.status
        ),
    };
    assert!(matches!(outcome.status, StartupStatus::Ready));
    let health = inspect_health(&database).await.unwrap();
    assert_eq!(health.state, HealthState::Ready);
    assert_eq!(health.migration_version, 18);

    let raw = raw_log(log_dir.path());
    let records = log_records(log_dir.path());
    let events = event_names(&records);
    assert!(
        events.contains(&"startup.started".to_string()),
        "events: {events:?}"
    );
    assert!(
        events.contains(&"database.ready".to_string()),
        "events: {events:?}"
    );
    assert!(
        events.contains(&"startup.ready".to_string()),
        "events: {events:?}"
    );

    let started = records
        .iter()
        .find(|record| record["event"] == "startup.started")
        .unwrap();
    assert_eq!(started["app"], "devdesk");
    assert_eq!(started["appVersion"], "0.1.0-test");
    assert_eq!(started["context"]["dataFile"], "<APP_DATA>/data/devdesk.db");
    assert_eq!(started["context"]["logFile"], "<APP_LOG>/devdesk.log");

    let ready = records
        .iter()
        .find(|record| record["event"] == "database.ready")
        .unwrap();
    assert_eq!(ready["context"]["phase"], "ready");
    assert_eq!(ready["context"]["migrationVersion"], "18");
    assert_eq!(ready["context"]["migrationsApplied"], "18");

    assert_no_personal_paths(&raw);
}

#[tokio::test]
async fn blocked_data_directory_reports_failure_not_ready_logs_it_and_recovers_on_retry() {
    let app_data = tempdir().unwrap();
    let log_dir = tempdir().unwrap();
    // A regular file where the data directory must be makes directory creation fail for real.
    fs::write(app_data.path().join("data"), b"blocking file").unwrap();
    let startup_paths = paths(app_data.path(), log_dir.path());

    let outcome = devdesk_lib::startup::initialize(&startup_paths).await;
    assert!(outcome.database.is_none());
    let failure = expect_failure(outcome.status.clone());

    assert_eq!(failure.stage, "directory");
    assert_eq!(failure.code, "data-directory-unavailable");
    assert!(failure.title.contains("数据目录"));
    assert!(!failure.summary.is_empty());
    assert!(!failure.reason.is_empty());
    assert!(
        failure.advice.iter().any(|tip| tip.contains("重试初始化")),
        "advice: {:?}",
        failure.advice
    );
    assert!(
        failure.advice.iter().any(|tip| tip.contains("data")),
        "advice should name the data location: {:?}",
        failure.advice
    );
    assert_eq!(failure.log_location, "<APP_LOG>/devdesk.log");
    assert_eq!(failure.app_version, "0.1.0-test");
    assert!(failure.occurred_at > 0);
    assert!(
        failure
            .diagnostic
            .contains("code: data-directory-unavailable"),
        "{}",
        failure.diagnostic
    );
    assert!(
        failure.diagnostic.contains("stage: directory"),
        "{}",
        failure.diagnostic
    );
    assert!(
        failure.diagnostic.contains("<APP_DATA>/data/devdesk.db"),
        "{}",
        failure.diagnostic
    );
    assert!(
        failure.diagnostic.contains("<APP_LOG>/devdesk.log"),
        "{}",
        failure.diagnostic
    );
    assert!(!failure
        .diagnostic
        .contains(&app_data.path().display().to_string()));
    assert_no_personal_paths(&failure.diagnostic);

    let raw = raw_log(log_dir.path());
    let records = log_records(log_dir.path());
    let events = event_names(&records);
    assert!(events.contains(&"startup.started".to_string()));
    assert!(
        events.contains(&"database.initialization_failed".to_string()),
        "events: {events:?}"
    );
    assert!(
        events.contains(&"startup.failed".to_string()),
        "events: {events:?}"
    );
    assert!(!events.contains(&"startup.ready".to_string()));
    let db_failed = records
        .iter()
        .find(|record| record["event"] == "database.initialization_failed")
        .unwrap();
    assert_eq!(db_failed["level"], "error");
    assert_eq!(db_failed["context"]["phase"], "directory");
    assert_eq!(
        db_failed["context"]["reasonCode"],
        "data-directory-unavailable"
    );
    assert!(db_failed["context"]["reason"].as_str().unwrap().len() > 3);
    assert_no_personal_paths(&raw);
    // One physical line per record: no error text can forge another record.
    assert_eq!(raw.lines().count(), records.len());

    // The app state exposes the real failure and never hands out a database or health report.
    let state = AppState::new(startup_paths, outcome);
    assert!(matches!(
        state.startup_status(),
        StartupStatus::Failed { .. }
    ));
    assert!(state.database().is_err());

    // Repair the real problem, then retry the startup path through the app state.
    fs::remove_file(app_data.path().join("data")).unwrap();
    let retried = state.retry_startup().await;
    assert!(
        matches!(retried, StartupStatus::Ready),
        "retry should become ready: {retried:?}"
    );
    assert!(matches!(state.startup_status(), StartupStatus::Ready));
    let database = state
        .database()
        .expect("database exists after a successful retry");
    let health = inspect_health(&database).await.unwrap();
    assert_eq!(health.state, HealthState::Ready);
    assert!(database_file(app_data.path()).is_file());

    let records = log_records(log_dir.path());
    let events = event_names(&records);
    assert_eq!(
        events
            .iter()
            .filter(|event| *event == "startup.started")
            .count(),
        2
    );
    assert!(events.contains(&"database.ready".to_string()));
    assert!(events.contains(&"startup.ready".to_string()));
    assert_no_personal_paths(&raw_log(log_dir.path()));
}

#[tokio::test]
async fn corrupt_database_file_is_reported_as_not_ready_and_left_untouched_for_backup() {
    let app_data = tempdir().unwrap();
    let log_dir = tempdir().unwrap();
    let db_path = database_file(app_data.path());
    fs::create_dir_all(db_path.parent().unwrap()).unwrap();
    let garbage: &[u8] = b"this is definitely not a sqlite database file";
    fs::write(&db_path, garbage).unwrap();
    let startup_paths = paths(app_data.path(), log_dir.path());

    let outcome = devdesk_lib::startup::initialize(&startup_paths).await;
    assert!(outcome.database.is_none());
    let failure = expect_failure(outcome.status);
    assert_eq!(failure.code, "corrupt-database");
    assert!(
        failure.stage == "migrate" || failure.stage == "open",
        "unexpected stage: {}",
        failure.stage
    );
    assert!(
        failure.advice.iter().any(|tip| tip.contains("备份")),
        "advice must tell the user to back up first"
    );
    assert!(
        failure.advice.iter().any(|tip| tip.contains("不要删除")),
        "advice must say not to delete the file"
    );
    assert!(!failure
        .diagnostic
        .contains(&app_data.path().display().to_string()));
    assert_no_personal_paths(&failure.diagnostic);

    // The only record of the user's data must still be there, byte for byte. No silent reset/delete.
    assert_eq!(fs::read(&db_path).unwrap(), garbage);

    let records = log_records(log_dir.path());
    assert!(records.iter().any(|record| {
        record["event"] == "database.initialization_failed"
            && record["context"]["reasonCode"] == "corrupt-database"
            && record["context"]["phase"].as_str().is_some()
    }));
    assert_no_personal_paths(&raw_log(log_dir.path()));
}

#[tokio::test]
async fn migration_failure_on_conflicting_schema_is_classified_and_preserves_existing_rows() {
    let app_data = tempdir().unwrap();
    let log_dir = tempdir().unwrap();
    let db_path = database_file(app_data.path());
    fs::create_dir_all(db_path.parent().unwrap()).unwrap();

    // A valid SQLite database that already has an unrelated `persistence_checks` table.
    let setup = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(
            SqliteConnectOptions::new()
                .filename(&db_path)
                .create_if_missing(true),
        )
        .await
        .unwrap();
    sqlx::query(
        "CREATE TABLE persistence_checks (id TEXT PRIMARY KEY NOT NULL, legacy_column TEXT)",
    )
    .execute(&setup)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO persistence_checks (id, legacy_column) VALUES ('keep-me', 'original-data')",
    )
    .execute(&setup)
    .await
    .unwrap();
    setup.close().await;

    let outcome = devdesk_lib::startup::initialize(&paths(app_data.path(), log_dir.path())).await;
    assert!(outcome.database.is_none());
    let failure = expect_failure(outcome.status);
    assert_eq!(failure.stage, "migrate");
    assert_eq!(failure.code, "migration-failed");
    assert!(failure.summary.contains("Migration") || failure.summary.contains("迁移"));
    assert!(failure.advice.iter().any(|tip| tip.contains("备份")));
    assert!(failure.diagnostic.contains("migration-failed"));
    assert_no_personal_paths(&failure.diagnostic);

    let records = log_records(log_dir.path());
    let failed = records
        .iter()
        .find(|record| record["event"] == "database.initialization_failed")
        .unwrap();
    assert_eq!(failed["context"]["phase"], "migrate");
    assert_eq!(failed["context"]["reasonCode"], "migration-failed");
    assert!(!event_names(&records).contains(&"startup.ready".to_string()));

    // Existing schema and row are untouched after the failed migration.
    let check = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(SqliteConnectOptions::new().filename(&db_path))
        .await
        .unwrap();
    let value: String =
        sqlx::query_scalar("SELECT legacy_column FROM persistence_checks WHERE id = 'keep-me'")
            .fetch_one(&check)
            .await
            .unwrap();
    assert_eq!(value, "original-data");
    let column_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM pragma_table_info('persistence_checks') WHERE name = 'legacy_column'",
    )
    .fetch_one(&check)
    .await
    .unwrap();
    assert_eq!(column_count, 1);
    check.close().await;
}

#[tokio::test]
async fn failure_is_still_reported_safely_when_the_log_file_cannot_be_opened() {
    let app_data = tempdir().unwrap();
    let blocker = tempdir().unwrap();
    let log_blocker = blocker.path().join("not-a-directory");
    fs::write(&log_blocker, b"regular file").unwrap();
    fs::write(app_data.path().join("data"), b"blocking file").unwrap();

    let outcome =
        devdesk_lib::startup::initialize(&paths(app_data.path(), &log_blocker.join("logs"))).await;
    let failure = expect_failure(outcome.status);
    assert_eq!(failure.code, "data-directory-unavailable");
    assert!(
        failure.log_location.starts_with("<unavailable"),
        "{}",
        failure.log_location
    );
    assert!(
        failure.diagnostic.contains("<unavailable"),
        "{}",
        failure.diagnostic
    );
    // The in-app diagnostic text is still available even though no log file was possible.
    assert!(failure.diagnostic.contains("data-directory-unavailable"));
    assert_no_personal_paths(&failure.diagnostic);
}

#[test]
fn recovery_classification_maps_common_sqlite_and_io_failures_to_actionable_plans() {
    let cases = [
        (
            DatabaseInitPhase::Directory,
            "Access is denied. (os error 5)",
            "permission-denied",
        ),
        (
            DatabaseInitPhase::Open,
            "unable to open database file: Permission denied",
            "permission-denied",
        ),
        (
            DatabaseInitPhase::Open,
            "database or disk is full",
            "disk-full",
        ),
        (
            DatabaseInitPhase::Open,
            "database is locked",
            "database-locked",
        ),
        (
            DatabaseInitPhase::Open,
            "error returned from database: (code: 26) file is not a database",
            "corrupt-database",
        ),
        (
            DatabaseInitPhase::Migrate,
            "error returned from database: (code: 11) database disk image is malformed",
            "corrupt-database",
        ),
        (
            DatabaseInitPhase::Migrate,
            "error returned from database: (code: 1) table persistence_checks already exists",
            "migration-failed",
        ),
        (
            DatabaseInitPhase::Migrate,
            "migration 2 was previously applied but has been modified",
            "migration-failed",
        ),
        (
            DatabaseInitPhase::Directory,
            "Cannot create a file when that file already exists. (os error 183)",
            "data-directory-unavailable",
        ),
        (
            DatabaseInitPhase::Open,
            "something unexpected happened",
            "database-open-failed",
        ),
        (
            DatabaseInitPhase::Migrate,
            "something unexpected happened",
            "migration-failed",
        ),
    ];

    for (phase, reason, expected) in cases {
        let plan = recovery_for(phase, reason);
        assert_eq!(
            plan.code, expected,
            "classification for {reason:?} at {phase:?}"
        );
        assert!(!plan.title.is_empty());
        assert!(!plan.summary.is_empty());
        assert!(
            !plan.advice.is_empty(),
            "every classification has actionable advice"
        );
        assert!(plan.advice.iter().all(|tip| tip.chars().count() >= 8));
    }
}
