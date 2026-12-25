use std::fs;
use std::path::Path;

use devdesk_lib::application::{create_persistence_check, inspect_health, list_persistence_checks};
use devdesk_lib::database::{database_file, initialize_database};
use devdesk_lib::domain::HealthState;
use tempfile::tempdir;

async fn open(root: &Path) -> devdesk_lib::database::Database {
    initialize_database(root)
        .await
        .expect("database initializes")
}

#[tokio::test]
async fn fresh_app_data_creates_migrated_wal_database_with_enabled_foreign_keys() {
    let app_data = tempdir().unwrap();
    let expected_path = app_data.path().join("data").join("devdesk.db");
    assert_eq!(database_file(app_data.path()), expected_path);
    assert!(!expected_path.exists());

    let database = open(app_data.path()).await;

    assert!(expected_path.is_file());
    let health = inspect_health(&database).await.unwrap();
    assert_eq!(health.state, HealthState::Ready);
    assert_eq!(health.database_path, expected_path.to_string_lossy());
    assert_eq!(health.journal_mode.to_lowercase(), "wal");
    assert!(health.foreign_keys);
    assert!(!health.sqlite_version.is_empty());
    assert_eq!(health.migration_version, 24);
    assert_eq!(health.migrations.len(), 24);
    assert_eq!(health.migrations[0].version, 1);
    assert!(health.migrations[0].success);
    assert_eq!(health.migrations[1].version, 2);
    assert!(health.migrations[1].success);
    assert_eq!(health.migrations[2].version, 3);
    assert!(health.migrations[2].success);
    assert_eq!(health.migrations[3].version, 4);
    assert!(health.migrations[3].success);
    assert_eq!(health.migrations[4].version, 5);
    assert!(health.migrations[4].success);
    assert_eq!(health.migrations[5].version, 6);
    assert!(health.migrations[5].success);
    assert_eq!(health.migrations[6].version, 7);
    assert!(health.migrations[6].success);
    assert_eq!(health.migrations[7].version, 8);
    assert!(health.migrations[7].success);
    assert_eq!(health.migrations[8].version, 9);
    assert!(health.migrations[8].success);
    assert_eq!(health.migrations[9].version, 10);
    assert!(health.migrations[9].success);
    assert_eq!(health.migrations[10].version, 11);
    assert!(health.migrations[10].success);
    assert_eq!(health.migrations[11].version, 12);
    assert!(health.migrations[11].success);
    assert_eq!(health.migrations[12].version, 13);
    assert_eq!(health.migrations[13].version, 14);
    assert!(health.migrations[12].success);
    assert!(health.migrations[13].success);
    assert!(health.checked_at > 0);
}

#[tokio::test]
async fn saved_probe_survives_closing_and_reopening_database() {
    let app_data = tempdir().unwrap();
    let first = open(app_data.path()).await;
    let saved = create_persistence_check(&first, "  survives restart  ", 1_797_610_000_000)
        .await
        .unwrap();
    assert_eq!(saved.note, "survives restart");
    assert_eq!(saved.created_at, 1_797_610_000_000);
    drop(first);

    let reopened = open(app_data.path()).await;
    let checks = list_persistence_checks(&reopened).await.unwrap();
    assert_eq!(checks.len(), 1);
    assert_eq!(checks[0].id, saved.id);
    assert_eq!(checks[0].note, "survives restart");
    assert_eq!(checks[0].created_at, 1_797_610_000_000);
    let health = inspect_health(&reopened).await.unwrap();
    assert_eq!(health.migration_version, 24);
    assert_eq!(health.migrations.len(), 24);
    assert_eq!(
        health
            .migrations
            .iter()
            .map(|migration| migration.version)
            .collect::<Vec<_>>(),
        vec![1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24]
    );
}

#[tokio::test]
async fn probe_validation_rejects_blank_and_oversized_notes_without_writing() {
    let app_data = tempdir().unwrap();
    let database = open(app_data.path()).await;
    assert!(create_persistence_check(&database, "   \t\n ", 1)
        .await
        .is_err());
    assert!(create_persistence_check(&database, &"x".repeat(281), 1)
        .await
        .is_err());
    assert!(list_persistence_checks(&database).await.unwrap().is_empty());

    create_persistence_check(&database, &"x".repeat(280), 1)
        .await
        .unwrap();
    assert_eq!(list_persistence_checks(&database).await.unwrap().len(), 1);
}

#[tokio::test]
async fn health_report_serializes_stable_camel_case_contract() {
    let app_data = tempdir().unwrap();
    let database = open(app_data.path()).await;
    let value = serde_json::to_value(inspect_health(&database).await.unwrap()).unwrap();
    assert_eq!(value["state"], "ready");
    assert!(value.get("databasePath").is_some());
    assert_eq!(value["journalMode"], "wal");
    assert_eq!(value["foreignKeys"], true);
    assert_eq!(value["migrationVersion"], 24);
    assert!(value["migrations"].is_array());
    assert!(value.get("checkedAt").is_some());
}

#[test]
fn database_file_is_below_the_supplied_app_data_directory() {
    let root = Path::new(r"C:\example-root");
    let file = database_file(root);
    assert_eq!(file, root.join("data").join("devdesk.db"));
    assert!(file.starts_with(root));
    assert!(!file.exists());
}

#[tokio::test]
async fn initialization_recovers_directory_created_by_caller() {
    let app_data = tempdir().unwrap();
    fs::create_dir_all(app_data.path().join("data")).unwrap();
    let database = open(app_data.path()).await;
    assert!(database_file(app_data.path()).is_file());
    assert_eq!(
        inspect_health(&database).await.unwrap().state,
        HealthState::Ready
    );
}
