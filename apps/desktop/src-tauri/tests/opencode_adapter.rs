use std::fs;
use std::path::{Path, PathBuf};

use devdesk_lib::agent_repository::AgentSessionStatus;
use devdesk_lib::agents::AgentAdapter;
use devdesk_lib::opencode::OpenCodeAdapter;
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode};
use sqlx::{Connection, SqliteConnection};
use tempfile::tempdir;

async fn wal_writer(path: &Path) -> SqliteConnection {
    let options = SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(true)
        .journal_mode(SqliteJournalMode::Wal);
    let mut connection = SqliteConnection::connect_with(&options).await.unwrap();
    sqlx::query("PRAGMA wal_autocheckpoint = 0")
        .execute(&mut connection)
        .await
        .unwrap();
    connection
}

async fn create_minimal_opencode_schema(connection: &mut SqliteConnection) {
    for statement in [
        "CREATE TABLE project (id TEXT PRIMARY KEY NOT NULL, name TEXT, worktree TEXT NOT NULL)",
        "CREATE TABLE session_v2 (\
            id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, title TEXT, \
            directory TEXT NOT NULL, version TEXT NOT NULL, time_created INTEGER NOT NULL, \
            time_updated INTEGER NOT NULL, time_busy INTEGER, time_idle INTEGER, \
            idle_outcome TEXT, body_probe TEXT)",
    ] {
        sqlx::query(statement)
            .execute(&mut *connection)
            .await
            .unwrap();
    }
}

#[allow(clippy::too_many_arguments)]
async fn insert_session(
    connection: &mut SqliteConnection,
    id: &str,
    title: Option<&str>,
    directory: &str,
    created: i64,
    updated: i64,
    busy: Option<i64>,
    idle: Option<i64>,
    outcome: Option<&str>,
) {
    sqlx::query(
        "INSERT INTO session_v2 \
         (id, project_id, title, directory, version, time_created, time_updated, \
          time_busy, time_idle, idle_outcome, body_probe) \
         VALUES (?, 'project-1', ?, ?, '2.4.1', ?, ?, ?, ?, ?, 'BODY-PROBE')",
    )
    .bind(id)
    .bind(title)
    .bind(directory)
    .bind(created)
    .bind(updated)
    .bind(busy)
    .bind(idle)
    .bind(outcome)
    .execute(&mut *connection)
    .await
    .unwrap();
}

#[tokio::test]
async fn reads_verified_opencode_lifecycle_metadata_from_live_wal_without_touching_source() {
    let root = tempdir().unwrap();
    let home = root.path().join("opencode-home");
    fs::create_dir_all(&home).unwrap();
    let database_path = home.join("opencode.db");
    let mut writer = wal_writer(&database_path).await;
    create_minimal_opencode_schema(&mut writer).await;
    sqlx::query("INSERT INTO project (id, name, worktree) VALUES ('project-1', NULL, ?)")
        .bind(r"C:\work\alpha")
        .execute(&mut writer)
        .await
        .unwrap();
    let base = 1_798_000_000_000_i64;
    insert_session(
        &mut writer,
        "s-busy",
        Some("  Explicit title  "),
        r"C:\work\alpha",
        base + 1,
        base + 50,
        Some(base + 20),
        Some(base + 10),
        Some("succeeded"),
    )
    .await;
    insert_session(
        &mut writer,
        "s-succeeded",
        Some("Succeeded title"),
        r"C:\work\alpha",
        base + 2,
        base + 40,
        Some(base + 20),
        Some(base + 30),
        Some("succeeded"),
    )
    .await;
    insert_session(
        &mut writer,
        "s-failed",
        Some("Failed title"),
        r"C:\work\alpha",
        base + 3,
        base + 41,
        Some(base + 20),
        Some(base + 31),
        Some("failed"),
    )
    .await;
    insert_session(
        &mut writer,
        "s-interrupted",
        Some("Interrupted title"),
        r"C:\work\alpha",
        base + 4,
        base + 42,
        Some(base + 20),
        Some(base + 32),
        Some("interrupted"),
    )
    .await;
    insert_session(
        &mut writer,
        "s-unknown",
        Some("   "),
        r"C:\work\alpha",
        base + 5,
        base + 43,
        None,
        None,
        None,
    )
    .await;

    // Keep the writer open and the WAL uncheckpointed: the rows exist only in
    // the live WAL when the adapter opens its own read-only connection.
    let wal_path = home.join("opencode.db-wal");
    assert!(wal_path.is_file());
    assert!(fs::metadata(&wal_path).unwrap().len() > 0);
    let main_before = fs::read(&database_path).unwrap();
    let wal_before = fs::read(&wal_path).unwrap();

    let adapter = OpenCodeAdapter::with_paths(home.clone(), PathBuf::from("unused-opencode.exe"));
    let scan = adapter.scan().await.unwrap();
    assert_eq!(scan.failed_files, 0);
    assert_eq!(scan.sessions.len(), 5);
    assert!(scan.grouping_available);
    let by_id = |id: &str| {
        scan.sessions
            .iter()
            .find(|session| session.external_session_id == id)
            .unwrap()
    };

    let busy = by_id("s-busy");
    assert_eq!(busy.title.as_deref(), Some("Explicit title"));
    assert_eq!(busy.working_directory.as_deref(), Some(r"C:\work\alpha"));
    assert_eq!(busy.started_at, Some(base + 1));
    assert_eq!(busy.ended_at, None);
    assert_eq!(busy.last_activity_at, Some(base + 50));
    assert_eq!(busy.source_group_key.as_deref(), Some("project-1"));
    assert_eq!(busy.source_group_label.as_deref(), Some("alpha"));
    assert!(busy.status_is_snapshot);
    assert!(busy.status_scan_complete);
    assert_eq!(
        busy.status_observations.last().map(|o| o.status),
        Some(AgentSessionStatus::Active)
    );
    assert_eq!(
        busy.status_observations.last().unwrap().native_status,
        "busy"
    );
    assert_eq!(
        busy.status_observations.last().unwrap().occurred_at,
        Some(base + 20)
    );
    assert_eq!(
        busy.status_observations
            .last()
            .unwrap()
            .time_source
            .as_deref(),
        Some("opencode_time_busy")
    );

    let succeeded = by_id("s-succeeded");
    assert_eq!(
        succeeded.status_observations.last().unwrap().status,
        AgentSessionStatus::Completed
    );
    assert_eq!(succeeded.ended_at, Some(base + 30));
    assert_eq!(
        succeeded.status_observations.last().unwrap().native_status,
        "idle:succeeded"
    );
    assert_eq!(
        by_id("s-failed").status_observations.last().unwrap().status,
        AgentSessionStatus::Failed
    );
    assert_eq!(by_id("s-failed").ended_at, Some(base + 31));
    let interrupted = by_id("s-interrupted");
    assert_eq!(
        interrupted.status_observations.last().unwrap().status,
        AgentSessionStatus::Unknown
    );
    assert_eq!(
        interrupted
            .status_observations
            .last()
            .unwrap()
            .native_status,
        "idle:interrupted"
    );
    assert_eq!(interrupted.ended_at, Some(base + 32));
    let unknown = by_id("s-unknown");
    assert!(unknown.status_observations.is_empty());
    assert_eq!(unknown.title, None);
    assert_eq!(unknown.ended_at, None);
    assert!(unknown.status_scan_complete);
    assert!(!format!("{scan:?}").contains("BODY-PROBE"));

    let main_after = fs::read(&database_path).unwrap();
    let wal_after = fs::read(&wal_path).unwrap();
    assert_eq!(
        main_before, main_after,
        "adapter never writes the main database"
    );
    assert_eq!(
        wal_before, wal_after,
        "adapter never checkpoints or writes the live WAL"
    );
    let wal_mode: String = sqlx::query_scalar("PRAGMA journal_mode")
        .fetch_one(&mut writer)
        .await
        .unwrap();
    assert_eq!(wal_mode.to_ascii_lowercase(), "wal");
    let _ = writer.close().await;

    let detection = adapter.detect();
    assert_eq!(
        detection.health,
        devdesk_lib::sources::SourceHealthStatus::Unavailable
    );
    assert_eq!(detection.reason.unwrap().code, "opencode-cli-missing");
}

#[tokio::test]
async fn unverified_opencode_schema_is_reported_without_creating_tables_or_rows() {
    let root = tempdir().unwrap();
    let home = root.path().join("opencode-home");
    fs::create_dir_all(&home).unwrap();
    let path = home.join("opencode.db");
    {
        let mut writer = wal_writer(&path).await;
        sqlx::query("CREATE TABLE unrelated (id INTEGER)")
            .execute(&mut writer)
            .await
            .unwrap();
        let _ = writer.close().await;
    }
    let adapter = OpenCodeAdapter::with_paths(home, PathBuf::from("unused-opencode.exe"));
    let error = adapter.scan().await.unwrap_err();
    assert_eq!(error.code, "opencode-database-unreadable");
    let mut connection = SqliteConnection::connect_with(
        &SqliteConnectOptions::new().filename(&path).read_only(true),
    )
    .await
    .unwrap();
    let tables: Vec<String> =
        sqlx::query_scalar("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
            .fetch_all(&mut connection)
            .await
            .unwrap();
    assert_eq!(tables, vec!["unrelated"]);
    let _ = connection.close().await;
}

#[tokio::test]
async fn a_locked_opencode_database_fails_cleanly_then_reads_after_unlock() {
    let root = tempdir().unwrap();
    let home = root.path().join("opencode-home");
    fs::create_dir_all(&home).unwrap();
    let path = home.join("opencode.db");
    let options = SqliteConnectOptions::new()
        .filename(&path)
        .create_if_missing(true);
    let mut writer = SqliteConnection::connect_with(&options).await.unwrap();
    create_minimal_opencode_schema(&mut writer).await;
    sqlx::query("INSERT INTO project (id, name, worktree) VALUES ('project-1', 'Alpha', ?)")
        .bind(r"C:\work\alpha")
        .execute(&mut writer)
        .await
        .unwrap();
    insert_session(
        &mut writer,
        "s-lock",
        Some("Locked session title"),
        r"C:\work\alpha",
        1_798_000_000_000,
        1_798_000_000_100,
        Some(1_798_000_000_050),
        Some(1_798_000_000_060),
        Some("succeeded"),
    )
    .await;
    sqlx::query("BEGIN EXCLUSIVE")
        .execute(&mut writer)
        .await
        .unwrap();
    let adapter = OpenCodeAdapter::with_paths(home, PathBuf::from("unused-opencode.exe"));
    let locked = adapter.scan().await;
    assert!(locked.is_err());
    assert_eq!(locked.unwrap_err().code, "opencode-database-unreadable");
    sqlx::query("ROLLBACK").execute(&mut writer).await.unwrap();
    let recovered = adapter.scan().await.unwrap();
    assert_eq!(recovered.sessions.len(), 1);
    assert_eq!(recovered.sessions[0].external_session_id, "s-lock");
    let _ = writer.close().await;
}

#[tokio::test]
async fn reads_multiple_session_versions_and_bounds_large_explicit_fields() {
    let root = tempdir().unwrap();
    let home = root.path().join("opencode-home");
    fs::create_dir_all(&home).unwrap();
    let path = home.join("opencode.db");
    let options = SqliteConnectOptions::new()
        .filename(&path)
        .create_if_missing(true);
    let mut writer = SqliteConnection::connect_with(&options).await.unwrap();
    create_minimal_opencode_schema(&mut writer).await;
    sqlx::query(
        "INSERT INTO project (id, name, worktree) VALUES ('project-1', 'Named Project', ?)",
    )
    .bind(r"C:\work\alpha")
    .execute(&mut writer)
    .await
    .unwrap();
    let long_title = "T".repeat(5_000);
    insert_session(
        &mut writer,
        "s-old-version",
        Some(&long_title),
        r"C:\work\alpha",
        1_798_000_000_000,
        1_798_000_000_100,
        Some(1_798_000_000_050),
        Some(1_798_000_000_060),
        Some("succeeded"),
    )
    .await;
    sqlx::query(
        "UPDATE session_v2 SET version = '2.3.0', body_probe = ? WHERE id = 's-old-version'",
    )
    .bind("B".repeat(1_000_000))
    .execute(&mut writer)
    .await
    .unwrap();
    insert_session(
        &mut writer,
        "s-current-version",
        Some("Current row"),
        r"C:\work\alpha",
        1_798_000_000_010,
        1_798_000_000_110,
        Some(1_798_000_000_070),
        Some(1_798_000_000_080),
        Some("failed"),
    )
    .await;
    let adapter = OpenCodeAdapter::with_paths(home, PathBuf::from("unused-opencode.exe"));
    let scan = adapter.scan().await.unwrap();
    assert_eq!(scan.sessions.len(), 2);
    let by_id = |id: &str| {
        scan.sessions
            .iter()
            .find(|session| session.external_session_id == id)
            .unwrap()
    };
    let old = by_id("s-old-version");
    assert_eq!(
        old.title, None,
        "an oversized explicit title is not truncated or inferred"
    );
    assert_eq!(old.source_group_label.as_deref(), Some("Named Project"));
    assert_eq!(
        old.status_observations.last().unwrap().status,
        AgentSessionStatus::Completed
    );
    assert_eq!(
        by_id("s-current-version")
            .status_observations
            .last()
            .unwrap()
            .status,
        AgentSessionStatus::Failed
    );
    assert!(!format!("{scan:?}").contains("TTTT"));
}

#[tokio::test]
async fn corrupted_or_truncated_opencode_database_bytes_are_rejected_without_creating_tables() {
    let root = tempdir().unwrap();
    let home = root.path().join("opencode-home");
    fs::create_dir_all(&home).unwrap();
    let path = home.join("opencode.db");
    fs::write(&path, b"not a sqlite database; truncated").unwrap();
    let adapter = OpenCodeAdapter::with_paths(home, PathBuf::from("unused-opencode.exe"));
    let error = adapter.scan().await.unwrap_err();
    assert_eq!(error.code, "opencode-database-unreadable");
    assert_eq!(
        fs::read(&path).unwrap(),
        b"not a sqlite database; truncated"
    );
}
