//! Task 0033: system-level failure, upgrade and recovery drills.
//!
//! These tests deliberately sit above a single collector slice. A realistic set of rows
//! from every Source is written into a real SQLite database, then the database is upgraded,
//! backed up/restored, or has one Source fail while the other Sources keep working.
//! All fixture data is synthetic; no real tokens, session content or user paths are used.

use std::borrow::Cow;
use std::collections::BTreeMap;
use std::fs;
use std::future::pending;
use std::path::Path;
use std::process::{Command, Output};
use std::time::Duration;

use devdesk_lib::application::inspect_health;
use devdesk_lib::database::{database_file, initialize_database};
use devdesk_lib::domain::HealthState;
use devdesk_lib::sources::{
    refresh_source, DataFreshness, SourceHealthStatus, SyncResult, GIT_SOURCE_ID,
    PROJECT_SCANNER_SOURCE_ID,
};
use devdesk_lib::startup::{initialize, StartupPaths, StartupStatus};
use devdesk_lib::{projects, task_links, tasks, AppState};
use sqlx::migrate::Migrator;
use sqlx::sqlite::{SqliteConnectOptions, SqlitePool, SqlitePoolOptions};
use sqlx::Row;
use tempfile::{tempdir, TempDir};
use tokio::sync::oneshot;

const CURRENT_SCHEMA: i64 = 24;
const PREVIOUS_SCHEMA: i64 = 23;
const GITHUB_REPOSITORY_ID: &str = "1001";
const GITHUB_ISSUE_ID: &str = "7001";
const GITHUB_PULL_REQUEST_ID: &str = "9001";
const AGENT_SESSION_ID: &str = "session-agent-1";

struct TestApp {
    _app_data: TempDir,
    _logs: TempDir,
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
            "0.1.0-drill-0033",
        );
        let outcome = initialize(&paths).await;
        assert!(matches!(outcome.status, StartupStatus::Ready));
        let state = AppState::new(paths.clone(), outcome);
        Self {
            _app_data: app_data,
            _logs: logs,
            paths,
            state,
        }
    }

    async fn restart(&self) -> AppState {
        self.state.database().unwrap().close().await;
        let outcome = initialize(&self.paths).await;
        assert!(matches!(outcome.status, StartupStatus::Ready));
        AppState::new(self.paths.clone(), outcome)
    }
}

fn quote_ident(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

/// Canonical representation of every application table, not just a per-slice projection.
///
/// `quote()` turns every value (including NULL and BLOB) into SQL text so the comparison
/// does not depend on SQLx's type mapping. Rows are sorted, making the map independent of
/// physical row order. `_sqlx_migrations` is checked separately through `inspect_health`.
async fn fingerprint(pool: &SqlitePool) -> BTreeMap<String, Vec<Vec<Option<String>>>> {
    let tables: Vec<String> = sqlx::query_scalar(
        "SELECT name FROM sqlite_master \
         WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> '_sqlx_migrations' \
         ORDER BY name",
    )
    .fetch_all(pool)
    .await
    .unwrap();
    let mut state = BTreeMap::new();
    for table in tables {
        let pragma = format!("PRAGMA table_info({})", quote_ident(&table));
        let columns: Vec<String> = sqlx::query(&pragma)
            .fetch_all(pool)
            .await
            .unwrap()
            .iter()
            .map(|row| row.get::<String, _>("name"))
            .collect();
        assert!(!columns.is_empty(), "{table} must have columns");
        let projection = columns
            .iter()
            .map(|column| format!("quote({})", quote_ident(column)))
            .collect::<Vec<_>>()
            .join(", ");
        let sql = format!("SELECT {projection} FROM {}", quote_ident(&table));
        let mut rows: Vec<Vec<Option<String>>> = sqlx::query(&sql)
            .fetch_all(pool)
            .await
            .unwrap()
            .iter()
            .map(|row| {
                (0..columns.len())
                    .map(|index| row.get::<Option<String>, _>(index))
                    .collect()
            })
            .collect();
        rows.sort();
        state.insert(table, rows);
    }
    state
}

async fn quoted_rows(pool: &SqlitePool, sql: &str) -> Vec<Vec<Option<String>>> {
    sqlx::query(sql)
        .fetch_all(pool)
        .await
        .unwrap()
        .iter()
        .map(|row| {
            (0..row.len())
                .map(|index| row.get::<Option<String>, _>(index))
                .collect()
        })
        .collect()
}

async fn source_identity_rows(pool: &SqlitePool) -> Vec<Vec<Option<String>>> {
    quoted_rows(
        pool,
        "SELECT quote(id), quote(source_type), quote(provider_key), quote(display_name), \
                quote(enabled), quote(health), quote(health_reason_code), \
                quote(health_reason_message), quote(health_checked_at), quote(config_json), \
                quote(created_at), quote(updated_at) \
         FROM sources ORDER BY id",
    )
    .await
}

async fn row_count(pool: &SqlitePool, table: &str) -> i64 {
    sqlx::query_scalar(&format!("SELECT COUNT(*) FROM {}", quote_ident(table)))
        .fetch_one(pool)
        .await
        .unwrap()
}

async fn raw_pool(path: &Path) -> SqlitePool {
    let options = SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(false)
        .foreign_keys(true);
    SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await
        .unwrap()
}

/// Build a database at an older migration version without going through the current app.
async fn build_previous_version(path: &Path, up_to: i64) -> SqlitePool {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let all = sqlx::migrate!("./migrations");
    assert!(
        all.migrations
            .iter()
            .any(|migration| migration.version == up_to),
        "fixture schema version {up_to} must exist"
    );
    let selected: Vec<_> = all
        .migrations
        .iter()
        .filter(|migration| migration.version <= up_to)
        .cloned()
        .collect();
    assert_eq!(selected.len(), up_to as usize);
    let migrator = Migrator {
        migrations: Cow::Owned(selected),
        ignore_missing: false,
        locking: true,
        no_tx: false,
    };
    let options = SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(true)
        .foreign_keys(true);
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await
        .unwrap();
    migrator.run(&pool).await.unwrap();
    pool
}

async fn exec(pool: &SqlitePool, sql: &str) {
    if let Err(error) = sqlx::query(sql).execute(pool).await {
        panic!(
            "fixture SQL failed ({error}): {}",
            &sql[..sql.len().min(240)]
        );
    }
}

/// Persisted data from all V1 Sources without depending on a GUI or a network.
///
/// The same fixture is used at the previous schema (v23) and current schema (v24): v24 only
/// adds `sources.refresh_interval_ms` and recalibrates TTL/interval values, so every other
/// table and column is identical and can be compared byte-for-value across the upgrade.
async fn seed_full_state(pool: &SqlitePool, legacy_v23: bool) {
    exec(
        pool,
        "INSERT INTO persistence_checks (id, note, created_at) \
         VALUES ('drill-note-0033', 'Synthetic fixture for task 0033', 1600)",
    )
    .await;
    exec(
        pool,
        "INSERT INTO projects (id, name, description, status, merged_into_project_id, created_at, updated_at) VALUES \
         ('project-alpha', 'Fixture Alpha', 'Synthetic project for the V1 drill', 'ACTIVE', NULL, 1000, 1500), \
         ('project-archived', 'Fixture Archived', 'Synthetic archived project', 'ARCHIVED', 'project-alpha', 1000, 1500)",
    )
    .await;
    exec(
        pool,
        r#"INSERT INTO project_paths
             (id, project_id, root_path, canonical_path_hash, is_primary, last_scanned_at,
              last_verified_at, availability_state, availability_reason_code,
              availability_reason_message, created_at, path_kind, removed_at)
           VALUES ('path-alpha', 'project-alpha', 'C:\fixture\project-alpha', 'hash-alpha-0033',
                   1, 1500, 1500, 'AVAILABLE', NULL, NULL, 1100, 'GIT', NULL)"#,
    )
    .await;
    exec(
        pool,
        r#"INSERT INTO project_path_git_snapshots
             (project_path_id, observed_at, head_json, status_json, recent_commit_json, remotes_json)
           VALUES ('path-alpha', 1500,
                   '{"kind":"detached","oid":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}',
                   '{"clean":true,"staged":0,"modified":0,"untracked":0,"conflicted":0}',
                   NULL, '[]')"#,
    )
    .await;
    exec(
        pool,
        "INSERT INTO project_repos \
         (id, project_id, provider, external_repo_id, locator_kind, repo_url, \
          normalized_repo_url, created_at, updated_at, removed_at) VALUES \
         ('project-repo-alpha', 'project-alpha', 'github', '1001', 'NETWORK', \
          'https://github.com/fixture-owner/fixture-repo', \
          'https://github.com/fixture-owner/fixture-repo', 1200, 1500, NULL)",
    )
    .await;
    exec(
        pool,
        "INSERT INTO tasks \
         (id, title, description, status, priority, due_date, project_id, created_at, \
          updated_at, completed_at, deleted_at) VALUES \
         ('task-active', 'Fixture active task', 'Synthetic task', 'IN_PROGRESS', 'HIGH', \
          '2026-12-25', 'project-alpha', 1300, 1500, NULL, NULL), \
         ('task-done', 'Fixture done task', NULL, 'DONE', NULL, NULL, 'project-alpha', \
          1300, 1400, 1400, NULL), \
         ('task-deleted', 'Fixture deleted task', NULL, 'TODO', NULL, NULL, \
          'project-alpha', 1300, 1450, NULL, 1450)",
    )
    .await;
    exec(
        pool,
        r#"INSERT INTO agent_sessions
             (id, provider_id, external_session_id, project_id, title, working_directory,
              source_reference, status, started_at, ended_at, last_activity_at, collected_at,
              created_at, updated_at, working_directory_canonical,
              project_association_source, project_association_updated_at, source_group_key,
              source_group_label, status_native, status_observed_at, status_cursor,
              status_processed_count)
           VALUES ('session-agent-1', 'codex', 'fixture-session-1', 'project-alpha',
                   'Fixture metadata-only session', 'C:\fixture\project-alpha',
                   'fixture://codex/fixture-session-1', 'ACTIVE', 1200, NULL, 1400, 1500,
                   1200, 1500, 'c:\fixture\project-alpha', 'USER', 1300, 'fixture-group',
                   'Fixture group', 'active', 1400, 'fixture-cursor', 3)"#,
    )
    .await;
    exec(
        pool,
        "INSERT INTO github_repos \
         (repository_id, installation_id, owner_login, name, full_name, html_url, \
          description, private, fork, archived, visibility, default_branch, \
          source_created_at, source_updated_at, source_pushed_at, etag, first_seen_at, \
          last_synced_at, last_confirmed_at) VALUES \
         ('1001', 'installation-fixture', 'fixture-owner', 'fixture-repo', \
          'fixture-owner/fixture-repo', 'https://github.com/fixture-owner/fixture-repo', \
          'Synthetic repository', 0, 0, 0, 'public', 'main', 1000, 1500, 1400, \
          '\"repo-etag\"', 1600, 1700, 1700)",
    )
    .await;
    exec(
        pool,
        "INSERT INTO github_sync_repositories \
         (repository_id, installation_id, owner_login, name, full_name, html_url, private, \
          selected_at, removed_at, updated_at) VALUES \
         ('1001', 'installation-fixture', 'fixture-owner', 'fixture-repo', \
          'fixture-owner/fixture-repo', 'https://github.com/fixture-owner/fixture-repo', \
          0, 1600, NULL, 1700)",
    )
    .await;
    exec(
        pool,
        "INSERT INTO github_issues \
         (repository_id, issue_id, number, title, state, html_url, author_login, \
          source_created_at, source_updated_at, closed_at, first_seen_at, last_synced_at, \
          last_confirmed_at, last_confirmed_sync_id, missing_at, body, labels_json, \
          assignees_json, milestone_title, comments_count, details_synced_at) VALUES \
         ('1001', '7001', 7, 'Fixture issue', 'OPEN', \
          'https://github.com/fixture-owner/fixture-repo/issues/7', 'fixture-user', \
          1300, 1400, NULL, 1600, 1700, 1700, 'sync-github-1', NULL, NULL, '[]', '[]', \
          NULL, 2, 1700)",
    )
    .await;
    exec(
        pool,
        "INSERT INTO github_pull_requests \
         (repository_id, pull_request_id, number, title, state, html_url, author_login, \
          draft, source_created_at, source_updated_at, merged_at, closed_at, first_seen_at, \
          last_synced_at, last_confirmed_at, last_confirmed_sync_id, missing_at, body, \
          source_branch, target_branch, mergeable, comments_count, details_synced_at) VALUES \
         ('1001', '9001', 9, 'Fixture pull request', 'OPEN', \
          'https://github.com/fixture-owner/fixture-repo/pull/9', 'fixture-user', 0, \
          1350, 1450, NULL, NULL, 1600, 1700, 1700, 'sync-github-1', NULL, NULL, \
          'fixture-feature', 'main', 1, 1, 1700)",
    )
    .await;
    exec(
        pool,
        "INSERT INTO github_issue_pages \
         (repository_id, page, etag, issue_ids, has_next, last_confirmed_at) VALUES \
         ('1001', 1, '\"issue-page-etag\"', '[\"7001\"]', 0, 1700)",
    )
    .await;
    exec(
        pool,
        "INSERT INTO github_pull_request_pages \
         (repository_id, page, etag, pull_request_ids, has_next, last_confirmed_at) VALUES \
         ('1001', 1, '\"pr-page-etag\"', '[\"9001\"]', 0, 1700)",
    )
    .await;
    exec(
        pool,
        "INSERT INTO github_pull_request_baselines (repository_id, completed_at) \
         VALUES ('1001', 1700)",
    )
    .await;
    exec(
        pool,
        "INSERT INTO github_detail_cache \
         (subject_type, repository_id, subject_id, area, data_json, synced_at, result, \
          error_code, error_message) VALUES \
         ('ISSUE', '1001', '7001', 'COMMENTS', '[]', 1700, 'SUCCEEDED', NULL, NULL), \
         ('PR', '1001', '9001', 'FILES', '[]', 1700, 'SUCCEEDED', NULL, NULL)",
    )
    .await;
    exec(
        pool,
        "INSERT INTO github_connection \
         (id, credential_ref, status, connected_at, access_expires_at, refresh_expires_at, \
          last_refreshed_at, last_error_code, last_error_message, updated_at) VALUES \
         ('primary', 'fixture-credential-reference-not-a-secret', 'CONNECTED', 1000, \
          9999, 19999, 1500, NULL, NULL, 1700)",
    )
    .await;
    exec(
        pool,
        "INSERT INTO task_links (id, task_id, target_type, target_id, created_at) VALUES \
         ('link-agent', 'task-active', 'AGENT_SESSION', 'session-agent-1', 1400), \
         ('link-issue', 'task-active', 'GITHUB_ISSUE', '1001:7001', 1401), \
         ('link-pr', 'task-active', 'GITHUB_PULL_REQUEST', '1001:9001', 1402), \
         ('link-deleted', 'task-deleted', 'GITHUB_ISSUE', '1001:7001', 1403)",
    )
    .await;
    exec(
        pool,
        "INSERT INTO activity_events \
         (id, project_id, source_type, source_id, event_type, title, description, payload_json, \
          occurred_at, collected_at, time_source, is_backfilled, dedupe_key) VALUES \
         ('event-task', 'project-alpha', 'TASK', 'task-active', 'TASK_STATUS_CHANGED', \
          'Fixture task moved', NULL, '{\"from\":\"TODO\",\"to\":\"IN_PROGRESS\"}', \
          1400, 1400, 'OBSERVED', 0, 'task:task-active:status:1400'), \
         ('event-git', 'project-alpha', 'GIT', 'git', 'GIT_COMMIT_OBSERVED', \
          'Fixture commit', NULL, '{\"commit\":\"aaaaaaaa\"}', 1200, 1500, \
          'COMMITTER', 1, 'git:fixture:commit:aaaaaaaa'), \
         ('event-github', 'project-alpha', 'GITHUB', 'github', 'GITHUB_ISSUE_OPENED', \
          'Fixture issue opened', NULL, '{\"issueId\":\"7001\"}', 1300, 1700, \
          'CREATED_AT', 0, 'github:issue:7001:opened'), \
         ('event-agent', 'project-alpha', 'AGENT', 'agent_codex', 'AGENT_SESSION_STARTED', \
          'Fixture session observed', NULL, '{\"sessionId\":\"session-agent-1\"}', \
          1200, 1500, 'SOURCE', 0, 'agent:session-agent-1:started')",
    )
    .await;
    let github_ttl = if legacy_v23 { 900_000 } else { 1_800_000 };
    sqlx::query(
        "INSERT INTO sources \
         (id, source_type, provider_key, display_name, enabled, health, health_reason_code, \
          health_reason_message, health_checked_at, config_json, refresh_ttl_ms, created_at, \
          updated_at) VALUES \
         ('github', 'GITHUB', NULL, 'GitHub', 1, 'PERMISSION_DENIED', 'github-reauth-required', \
          'Fixture authorization expired', 1700, '{}', ?, 1600, 1710)",
    )
    .bind(github_ttl)
    .execute(pool)
    .await
    .unwrap();
    exec(
        pool,
        "INSERT INTO source_sync_records \
         (id, source_id, started_at, finished_at, result, error_code, error_message) VALUES \
         ('sync-git-1', 'git', 1400, 1500, 'SUCCEEDED', NULL, NULL), \
         ('sync-github-1', 'github', 1600, 1700, 'PARTIAL', 'github-rate-limited', \
          'Fixture rate limit'), \
         ('sync-agent-1', 'agent_codex', 1550, 1600, 'FAILED', 'codex-not-installed', \
          'Fixture provider is unavailable')",
    )
    .await;
    exec(
        pool,
        "INSERT INTO source_sync_coverage \
         (id, sync_id, position, scope_key, scope_label, refreshed, confirmed_at, \
          reason_code, reason_message) VALUES \
         ('cov-git', 'sync-git-1', 0, 'git:path-alpha', 'Fixture project alpha', 1, 1500, \
          NULL, NULL), \
         ('cov-github', 'sync-github-1', 0, 'github:1001', 'fixture-owner/fixture-repo', \
          1, 1700, NULL, NULL), \
         ('cov-github-partial', 'sync-github-1', 1, 'github:1001:pulls', \
          'fixture-owner/fixture-repo pulls', 0, NULL, 'github-rate-limited', \
          'Fixture rate limit'), \
         ('cov-agent', 'sync-agent-1', 0, 'codex:sessions', 'Fixture Codex sessions', \
          0, NULL, 'codex-not-installed', 'Fixture provider is unavailable')",
    )
    .await;
    exec(
        pool,
        "INSERT INTO project_path_git_commit_cursors \
         (project_path_id, last_observed_head_oid, backfill_completed_at, last_success_at, \
          generation, created_at, updated_at) VALUES \
         ('path-alpha', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 1300, 1500, 1, 1300, 1500)",
    )
    .await;
    exec(
        pool,
        "INSERT INTO project_path_git_commit_baseline_anchors (project_path_id, anchor_oid) \
         VALUES ('path-alpha', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb')",
    )
    .await;
    exec(
        pool,
        "INSERT INTO project_path_git_change_baselines \
         (project_id, project_path_id, baseline_valid, checkout_kind, checkout_name, \
          worktree_class, transition_sequence, generation, last_success_at, created_at, \
          updated_at) VALUES \
         ('project-alpha', 'path-alpha', 1, 'BRANCH', 'main', 'CLEAN', 1, 1, 1500, 1300, 1500)",
    )
    .await;

    if legacy_v23 {
        exec(
            pool,
            "UPDATE sources SET refresh_ttl_ms = 900000 WHERE id = 'project_scanner'",
        )
        .await;
        exec(
            pool,
            "UPDATE sources SET refresh_ttl_ms = 300000 WHERE source_type IN ('GIT', 'AGENT')",
        )
        .await;
    }
    exec(
        pool,
        "UPDATE sources SET health = 'AVAILABLE', health_reason_code = NULL, \
             health_reason_message = NULL, health_checked_at = 1400, updated_at = 1400 \
         WHERE id = 'git'",
    )
    .await;
    exec(
        pool,
        "UPDATE sources SET health = 'UNAVAILABLE', health_reason_code = 'codex-not-installed', \
             health_reason_message = 'Fixture provider is unavailable', \
             health_checked_at = 1600, updated_at = 1600 WHERE id = 'agent_codex'",
    )
    .await;
    exec(
        pool,
        "UPDATE sources SET health = 'AVAILABLE', health_checked_at = 1600, updated_at = 1600 \
         WHERE id IN ('agent_opencode', 'agent_claude_code', 'agent_dsh')",
    )
    .await;
}

#[tokio::test]
async fn v23_database_upgrades_to_v24_with_every_source_entity_and_history_preserved() {
    let app_data = tempdir().unwrap();
    let pool = build_previous_version(&database_file(app_data.path()), PREVIOUS_SCHEMA).await;
    seed_full_state(&pool, true).await;
    let before = fingerprint(&pool).await;
    let source_identities_before = source_identity_rows(&pool).await;
    for table in [
        "projects",
        "tasks",
        "agent_sessions",
        "github_repos",
        "github_issues",
        "github_pull_requests",
        "activity_events",
        "task_links",
        "source_sync_records",
        "source_sync_coverage",
    ] {
        assert!(
            !before.get(table).unwrap().is_empty(),
            "fixture must include persisted rows for {table}"
        );
    }
    pool.close().await;

    let upgraded = initialize_database(app_data.path())
        .await
        .expect("a v23 database upgrades in place to v24");
    let health = inspect_health(&upgraded).await.unwrap();
    assert_eq!(health.state, HealthState::Ready);
    assert_eq!(health.migration_version, CURRENT_SCHEMA);
    assert_eq!(health.migrations.len(), CURRENT_SCHEMA as usize);
    assert_eq!(
        health
            .migrations
            .iter()
            .map(|migration| migration.version)
            .collect::<Vec<_>>(),
        (1..=CURRENT_SCHEMA).collect::<Vec<_>>()
    );
    assert!(health.migrations.iter().all(|migration| migration.success));

    let after = fingerprint(upgraded.pool()).await;
    let mut expected_without_sources = before.clone();
    expected_without_sources.remove("sources").unwrap();
    let mut actual_without_sources = after.clone();
    actual_without_sources.remove("sources").unwrap();
    assert_eq!(
        actual_without_sources, expected_without_sources,
        "v24 must not change any project, task, agent, GitHub, activity, link, history or coverage row"
    );
    assert_eq!(
        source_identity_rows(upgraded.pool()).await,
        source_identities_before,
        "health, enabled, config and identity of each Source must survive recalibration"
    );

    let policies: Vec<(String, i64, i64)> =
        sqlx::query_as("SELECT id, refresh_ttl_ms, refresh_interval_ms FROM sources ORDER BY id")
            .fetch_all(upgraded.pool())
            .await
            .unwrap();
    assert_eq!(
        policies.len(),
        7,
        "six default Sources plus the GitHub Source"
    );
    for (id, ttl_ms, interval_ms) in &policies {
        if id == "project_scanner" || id == "github" {
            assert_eq!(*ttl_ms, 1_800_000, "{id} TTL");
            assert_eq!(*interval_ms, 900_000, "{id} interval");
        } else {
            assert!(
                id == "git" || id.starts_with("agent_"),
                "unexpected seeded Source {id}"
            );
            assert_eq!(*ttl_ms, 900_000, "{id} TTL");
            assert_eq!(*interval_ms, 300_000, "{id} interval");
        }
    }
    upgraded.close().await;

    let reopened = initialize_database(app_data.path()).await.unwrap();
    assert_eq!(
        fingerprint(reopened.pool()).await,
        after,
        "a second start must be a no-op with the upgraded data still intact"
    );
    let reopened_health = inspect_health(&reopened).await.unwrap();
    assert_eq!(reopened_health.migrations.len(), CURRENT_SCHEMA as usize);
    assert!(reopened_health
        .migrations
        .iter()
        .all(|migration| migration.success));
    reopened.close().await;
}

#[tokio::test]
async fn failed_v24_upgrade_rolls_back_completely_and_retry_preserves_the_v23_database() {
    let app_data = tempdir().unwrap();
    let pool = build_previous_version(&database_file(app_data.path()), PREVIOUS_SCHEMA).await;
    seed_full_state(&pool, true).await;
    // v24 first adds a column, then updates Sources. Make the UPDATE fail after the ALTER
    // has been executed: if the migration were not transactional this would leave a
    // half-upgraded schema that cannot be restarted.
    exec(
        &pool,
        "CREATE TRIGGER inject_v24_upgrade_failure BEFORE UPDATE ON sources \
         BEGIN SELECT RAISE(ABORT, 'injected-v24-upgrade-failure'); END",
    )
    .await;
    let before = fingerprint(&pool).await;
    let sources_before = source_identity_rows(&pool).await;
    pool.close().await;

    let logs = tempdir().unwrap();
    let paths = StartupPaths::new(
        app_data.path().to_path_buf(),
        logs.path().to_path_buf(),
        "0.1.0-drill-0033",
    );
    let outcome = initialize(&paths).await;
    match &outcome.status {
        StartupStatus::Failed { failure } => {
            assert_eq!(failure.code, "migration-failed");
            assert_eq!(failure.stage, "migrate");
        }
        other => panic!("a failing v24 migration must not report ready: {other:?}"),
    }
    assert!(outcome.database.is_none());
    let state = AppState::new(paths.clone(), outcome);
    assert!(
        state.database().is_err(),
        "a failed upgrade must not hand out a database handle"
    );

    let raw = raw_pool(&database_file(app_data.path())).await;
    let versions: Vec<i64> =
        sqlx::query_scalar("SELECT version FROM _sqlx_migrations ORDER BY version")
            .fetch_all(&raw)
            .await
            .unwrap();
    assert_eq!(
        versions,
        (1..=PREVIOUS_SCHEMA).collect::<Vec<_>>(),
        "the failed migration must not be recorded"
    );
    let interval_columns: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM pragma_table_info('sources') WHERE name = 'refresh_interval_ms'",
    )
    .fetch_one(&raw)
    .await
    .unwrap();
    assert_eq!(
        interval_columns, 0,
        "the ADD COLUMN executed before the injected failure must be rolled back"
    );
    let integrity: String = sqlx::query_scalar("PRAGMA integrity_check")
        .fetch_one(&raw)
        .await
        .unwrap();
    assert_eq!(integrity, "ok");
    assert_eq!(
        fingerprint(&raw).await,
        before,
        "a failed upgrade must leave every v23 row intact and no half-upgraded table"
    );
    assert_eq!(source_identity_rows(&raw).await, sources_before);
    // Remove only the injected failure. The real v24 migration then runs unmodified.
    exec(&raw, "DROP TRIGGER inject_v24_upgrade_failure").await;
    raw.close().await;

    let status = state.retry_startup().await;
    assert_eq!(status, StartupStatus::Ready);
    let recovered = state.database().unwrap();
    let health = inspect_health(&recovered).await.unwrap();
    assert_eq!(health.state, HealthState::Ready);
    assert_eq!(health.migration_version, CURRENT_SCHEMA);
    assert_eq!(health.migrations.len(), CURRENT_SCHEMA as usize);
    assert!(health.migrations.iter().all(|migration| migration.success));
    let after = fingerprint(recovered.pool()).await;
    let mut expected_without_sources = before;
    expected_without_sources.remove("sources").unwrap();
    let mut actual_without_sources = after;
    actual_without_sources.remove("sources").unwrap();
    assert_eq!(actual_without_sources, expected_without_sources);
    assert_eq!(source_identity_rows(recovered.pool()).await, sources_before);
}

#[tokio::test]
async fn wal_backup_restores_every_source_entity_in_an_isolated_instance() {
    let app = TestApp::new().await;
    {
        let database = app.state.database().unwrap();
        seed_full_state(database.pool(), false).await;
    }
    let snapshot = fingerprint(app.state.database().unwrap().pool()).await;
    for (table, expected) in [
        ("projects", 2),
        ("tasks", 3),
        ("agent_sessions", 1),
        ("github_repos", 1),
        ("github_issues", 1),
        ("github_pull_requests", 1),
        ("activity_events", 4),
        ("task_links", 4),
        ("source_sync_records", 3),
        ("source_sync_coverage", 4),
    ] {
        assert_eq!(
            row_count(app.state.database().unwrap().pool(), table).await,
            expected,
            "fixture row count for {table}"
        );
    }

    let destination = tempdir().unwrap();
    let info = app.state.create_backup(destination.path()).await.unwrap();
    assert_eq!(info.integrity_check, "ok");
    assert_eq!(info.schema_version, CURRENT_SCHEMA);
    assert_eq!(info.latest_supported_schema_version, CURRENT_SCHEMA);
    assert!(!info.requires_migration);
    assert_eq!(info.sha256.len(), 64);

    // Diverge the live instance after the snapshot: newer changes must be replaced by
    // the restore, while nothing from the backup may be missing.
    {
        let database = app.state.database().unwrap();
        tasks::create_task(
            &database,
            "Created after backup",
            None,
            Some("project-alpha"),
            Some("MEDIUM"),
            None,
            2100,
        )
        .await
        .unwrap();
        exec(
            database.pool(),
            "UPDATE projects SET name = 'Changed after backup' WHERE id = 'project-alpha'",
        )
        .await;
        exec(
            database.pool(),
            "DELETE FROM task_links WHERE id = 'link-pr'",
        )
        .await;
    }
    let changed = fingerprint(app.state.database().unwrap().pool()).await;
    assert_ne!(changed, snapshot);

    let restored = app
        .state
        .restore_backup(Path::new(&info.path))
        .await
        .unwrap();
    assert_eq!(restored.migration_version, CURRENT_SCHEMA);
    assert_eq!(restored.backup.sha256, info.sha256);
    let live_database = app.state.database().unwrap();
    assert_eq!(
        fingerprint(live_database.pool()).await,
        snapshot,
        "restore must replace live WAL state with the complete snapshot"
    );
    let health = inspect_health(&live_database).await.unwrap();
    assert_eq!(health.state, HealthState::Ready);
    assert_eq!(health.migration_version, CURRENT_SCHEMA);
    assert_eq!(health.migrations.len(), CURRENT_SCHEMA as usize);
    assert!(health.migrations.iter().all(|migration| migration.success));

    let reopened = app.restart().await;
    assert_eq!(
        fingerprint(reopened.database().unwrap().pool()).await,
        snapshot,
        "restored rows must persist across a close and reopen"
    );

    // A second, previously unrelated app-data root is the isolated recovery instance.
    let isolated = TestApp::new().await;
    {
        let database = isolated.state.database().unwrap();
        tasks::create_task(
            &database,
            "Isolated current-only task",
            None,
            None,
            None,
            None,
            100,
        )
        .await
        .unwrap();
    }
    let isolated_restore = isolated
        .state
        .restore_backup(Path::new(&info.path))
        .await
        .unwrap();
    assert_eq!(isolated_restore.migration_version, CURRENT_SCHEMA);
    let isolated_database = isolated.state.database().unwrap();
    assert_eq!(
        fingerprint(isolated_database.pool()).await,
        snapshot,
        "isolated restore must reproduce every persisted row"
    );
    let isolated_only: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM tasks WHERE title = 'Isolated current-only task'")
            .fetch_one(isolated_database.pool())
            .await
            .unwrap();
    assert_eq!(isolated_only, 0);

    let projects = projects::list_projects(&isolated_database).await.unwrap();
    assert!(
        projects
            .iter()
            .any(|project| project.id == "project-alpha" && project.name == "Fixture Alpha"),
        "restored Project must be readable through its normal view"
    );
    let visible_tasks = tasks::list_tasks(&isolated_database).await.unwrap();
    let visible_ids: Vec<&str> = visible_tasks.iter().map(|task| task.id.as_str()).collect();
    assert!(visible_ids.contains(&"task-active"));
    assert!(visible_ids.contains(&"task-done"));
    assert!(
        !visible_ids.contains(&"task-deleted"),
        "logical delete remains hidden after restore"
    );
    let deleted_tasks = tasks::list_deleted_tasks(&isolated_database).await.unwrap();
    assert!(deleted_tasks.iter().any(|task| task.id == "task-deleted"));
    let active_links = task_links::list_task_links(&isolated_database, "task-active", 3000)
        .await
        .unwrap();
    assert_eq!(active_links.len(), 3);
    let deleted_link_rows: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM task_links WHERE task_id = 'task-deleted'")
            .fetch_one(isolated_database.pool())
            .await
            .unwrap();
    assert_eq!(deleted_link_rows, 1, "deleted task still owns its link row");
    tasks::restore_task(&isolated_database, "task-deleted", 3001)
        .await
        .unwrap();
    let deleted_links = task_links::list_task_links(&isolated_database, "task-deleted", 3002)
        .await
        .unwrap();
    assert_eq!(
        deleted_links.len(),
        1,
        "restoring keeps the same link after a backup round trip"
    );
    let sources = devdesk_lib::sources::list_sources(&isolated_database, 3000)
        .await
        .unwrap();
    assert_eq!(sources.len(), 7);
    assert_eq!(
        sources
            .iter()
            .find(|source| source.id == "agent_codex")
            .unwrap()
            .health
            .status,
        SourceHealthStatus::Unavailable
    );
    let github_issues = devdesk_lib::github_issue::list_github_issues(&isolated_database, 3000)
        .await
        .unwrap();
    assert_eq!(github_issues.issues.len(), 1);
    assert_eq!(github_issues.issues[0].issue_id, GITHUB_ISSUE_ID);
    assert_eq!(github_issues.issues[0].repository_id, GITHUB_REPOSITORY_ID);
    let github_pulls =
        devdesk_lib::github_pull_request::list_github_pull_requests(&isolated_database, 3000)
            .await
            .unwrap();
    assert_eq!(github_pulls.pull_requests.len(), 1);
    assert_eq!(
        github_pulls.pull_requests[0].pull_request_id,
        GITHUB_PULL_REQUEST_ID
    );
    let agents = devdesk_lib::agents::list_agents(&isolated_database, 3000)
        .await
        .unwrap();
    assert!(
        agents.iter().any(|provider| provider
            .sessions
            .iter()
            .any(|session| session.id == AGENT_SESSION_ID)),
        "restored AgentSession metadata is visible"
    );
    let fresh = devdesk_lib::sources::list_sources(&isolated_database, 3000)
        .await
        .unwrap();
    assert_eq!(
        fresh
            .iter()
            .find(|source| source.id == "github")
            .unwrap()
            .freshness,
        DataFreshness::Unverified,
        "a Source with only a PARTIAL snapshot has never confirmed a full success"
    );
    isolated_database.close().await;
}

#[tokio::test]
async fn failed_upgrade_during_restore_rolls_back_to_the_original_live_database() {
    let app = TestApp::new().await;
    {
        let database = app.state.database().unwrap();
        seed_full_state(database.pool(), false).await;
    }
    let original = fingerprint(app.state.database().unwrap().pool()).await;

    // A valid, honest v23 backup whose v24 migration fails after the swap. The backup is
    // still a valid old-version DevDesk backup (checksums, schema and foreign keys pass);
    // only the injected trigger makes the migration step fail.
    let backup_root = tempdir().unwrap();
    let backup_db = database_file(backup_root.path());
    let old = build_previous_version(&backup_db, PREVIOUS_SCHEMA).await;
    seed_full_state(&old, true).await;
    exec(
        &old,
        "CREATE TRIGGER inject_v24_restore_failure BEFORE UPDATE ON sources \
         BEGIN SELECT RAISE(ABORT, 'injected-v24-restore-failure'); END",
    )
    .await;
    old.close().await;
    let validation = devdesk_lib::backup::validate_backup(&backup_db)
        .await
        .unwrap();
    assert_eq!(validation.schema_version, PREVIOUS_SCHEMA);
    assert!(validation.requires_migration);

    let error = app.state.restore_backup(&backup_db).await.unwrap_err();
    assert_eq!(
        error.code, "restore-failed",
        "a migration failure after the swap is a restore failure, not success"
    );
    let live = app.state.database().unwrap();
    let health = inspect_health(&live).await.unwrap();
    assert_eq!(health.state, HealthState::Ready);
    assert_eq!(health.migration_version, CURRENT_SCHEMA);
    assert_eq!(health.migrations.len(), CURRENT_SCHEMA as usize);
    assert!(health.migrations.iter().all(|migration| migration.success));
    assert_eq!(
        fingerprint(live.pool()).await,
        original,
        "the original live database must be reopened with all rows intact"
    );
    assert!(
        backup_db.exists(),
        "the user's backup file is never moved or consumed by restore"
    );
    let data_dir = database_file(app._app_data.path())
        .parent()
        .unwrap()
        .to_path_buf();
    let leftovers: Vec<String> = fs::read_dir(&data_dir)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|name| name.contains(".restore-") || name.contains(".pre-restore-"))
        .collect();
    assert!(
        leftovers.is_empty(),
        "failed restore swap files leaked: {leftovers:?}"
    );

    let reopened = app.restart().await;
    assert_eq!(
        fingerprint(reopened.database().unwrap().pool()).await,
        original,
        "the rolled-back database must still be usable after a process restart"
    );
}

fn raw_git(dir: &Path, args: &[&str]) -> Output {
    Command::new("git")
        .args(args)
        .current_dir(dir)
        .output()
        .expect("git executable is required for the drill")
}

fn git_ok(dir: &Path, args: &[&str]) -> String {
    let output = raw_git(dir, args);
    assert!(
        output.status.success(),
        "git {:?} failed in {}: {}",
        args,
        dir.display(),
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).trim().to_string()
}

fn init_repo(dir: &Path) {
    fs::create_dir_all(dir).unwrap();
    git_ok(dir, &["init", "-b", "main"]);
    git_ok(dir, &["config", "user.name", "DevDesk Drill"]);
    git_ok(
        dir,
        &["config", "user.email", "devdesk-drill@example.invalid"],
    );
    git_ok(dir, &["config", "commit.gpgsign", "false"]);
    git_ok(dir, &["config", "core.autocrlf", "false"]);
    fs::write(dir.join("README.md"), "fixture\n").unwrap();
    git_ok(dir, &["add", "README.md"]);
    git_ok(dir, &["commit", "-m", "fixture initial commit"]);
}

async fn git_activity_count(pool: &SqlitePool) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM activity_events WHERE source_type = 'GIT'")
        .fetch_one(pool)
        .await
        .unwrap()
}

#[tokio::test]
async fn scanner_failure_does_not_block_git_and_both_sources_recover_without_duplicate_events() {
    // Git history uses a 30-day backfill window relative to the injected clock. Keep the
    // drill clock after the fixture commits (which use the machine clock) but inside that
    // window so both commits are eligible for the explicit historical backfill.
    const DRILL_NOW: i64 = 1_800_000_000_000;

    let app = TestApp::new().await;
    let database = app.state.database().unwrap();
    let repo = tempdir().unwrap();
    init_repo(repo.path());
    let repo_path = repo.path().to_str().unwrap().to_string();
    let scanner_root = tempdir().unwrap();
    let scanner_root_path = scanner_root.path().to_str().unwrap().to_string();

    projects::scan_directory(&database, &scanner_root_path, DRILL_NOW - 10_000)
        .await
        .unwrap();
    let confirmed = projects::confirm_candidate(&database, &repo_path, DRILL_NOW - 9_000)
        .await
        .unwrap();
    assert!(confirmed.created);

    fs::write(repo.path().join("second.txt"), "second\n").unwrap();
    git_ok(repo.path(), &["add", "second.txt"]);
    git_ok(repo.path(), &["commit", "-m", "fixture second commit"]);

    // The scanner's remembered root disappears while the registered Git repository stays
    // fully readable. The scanner is the only Source that should become unhealthy.
    fs::remove_dir_all(&scanner_root_path).unwrap();
    let scanner_failed = refresh_source(&database, PROJECT_SCANNER_SOURCE_ID, DRILL_NOW - 5_000)
        .await
        .unwrap();
    assert_eq!(
        scanner_failed.health.status,
        SourceHealthStatus::Unavailable
    );
    assert_eq!(
        scanner_failed.latest_sync.as_ref().unwrap().result,
        SyncResult::Failed
    );
    assert_eq!(
        scanner_failed.freshness,
        DataFreshness::Fresh,
        "a failed scan inside the TTL keeps the last successful confirmation fresh"
    );

    let git = refresh_source(&database, GIT_SOURCE_ID, DRILL_NOW - 4_000)
        .await
        .unwrap();
    assert_eq!(git.health.status, SourceHealthStatus::Available);
    assert_eq!(
        git.latest_sync.as_ref().unwrap().result,
        SyncResult::Succeeded,
        "a broken scanner must not prevent Git from refreshing its own scopes"
    );
    let git_events = git_activity_count(database.pool()).await;
    assert!(
        git_events > 0,
        "reading a new commit after scanner failure must still record its evidence"
    );

    // A repeat with unchanged Git state records no new event and resets confirmation time.
    let git_again = refresh_source(&database, GIT_SOURCE_ID, DRILL_NOW - 3_000)
        .await
        .unwrap();
    assert_eq!(
        git_again.latest_sync.as_ref().unwrap().result,
        SyncResult::Succeeded
    );
    assert_eq!(git_activity_count(database.pool()).await, git_events);
    assert_eq!(
        git_again.freshness,
        DataFreshness::Fresh,
        "a successful unchanged scan is a fresh confirmation"
    );

    // The only fault was the missing scan root. Recreate it and both Sources recover.
    fs::create_dir_all(&scanner_root_path).unwrap();
    let scanner_recovered = refresh_source(&database, PROJECT_SCANNER_SOURCE_ID, DRILL_NOW - 2_000)
        .await
        .unwrap();
    assert_eq!(
        scanner_recovered.health.status,
        SourceHealthStatus::Available
    );
    assert_eq!(
        scanner_recovered.latest_sync.as_ref().unwrap().result,
        SyncResult::Succeeded
    );
    assert_eq!(scanner_recovered.freshness, DataFreshness::Fresh);
    let git_after_recovery = refresh_source(&database, GIT_SOURCE_ID, DRILL_NOW - 1_000)
        .await
        .unwrap();
    assert_eq!(
        git_after_recovery.latest_sync.as_ref().unwrap().result,
        SyncResult::Succeeded
    );
    assert_eq!(
        git_activity_count(database.pool()).await,
        git_events,
        "recovery refreshes must not replay or duplicate historical events"
    );
}

#[tokio::test]
async fn interrupted_uncommitted_batch_is_rolled_back_and_the_same_retry_is_exact() {
    let app = TestApp::new().await;
    {
        let database = app.state.database().unwrap();
        seed_full_state(database.pool(), false).await;
    }
    let before = fingerprint(app.state.database().unwrap().pool()).await;
    let pool = app.state.database().unwrap().pool().clone();
    let writer_pool = pool.clone();
    let (ready_tx, ready_rx) = oneshot::channel();

    // Simulate the process losing its connection between the batch writes and COMMIT:
    // the task is aborted while owning an open transaction (the Rust equivalent of the
    // application closing before commit). Nothing it wrote may become visible.
    let writer = tokio::spawn(async move {
        let mut transaction = writer_pool.begin().await.unwrap();
        sqlx::query(
            "INSERT INTO activity_events \
             (id, project_id, source_type, source_id, event_type, title, occurred_at, \
              collected_at, time_source, is_backfilled, dedupe_key) \
             VALUES ('event-interrupted', 'project-alpha', 'GIT', 'git', \
                     'GIT_COMMIT_CREATED', 'Interrupted commit', 2400, 2500, \
                     'git_committer', 0, 'git_commit:project-alpha:ip')",
        )
        .execute(&mut *transaction)
        .await
        .unwrap();
        sqlx::query(
            "UPDATE project_path_git_commit_cursors \
             SET last_success_at = 2500, updated_at = 2500 \
             WHERE project_path_id = 'path-alpha'",
        )
        .execute(&mut *transaction)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO source_sync_records \
             (id, source_id, started_at, finished_at, result) \
             VALUES ('sync-interrupted', 'git', 2400, 2500, 'SUCCEEDED')",
        )
        .execute(&mut *transaction)
        .await
        .unwrap();
        let _ = ready_tx.send(());
        pending::<()>().await;
    });
    ready_rx.await.unwrap();
    tokio::time::sleep(Duration::from_millis(25)).await;
    writer.abort();
    let _ = writer.await;
    // Acquiring a connection forces the aborted transaction's rollback to be processed.
    drop(pool.acquire().await.unwrap());
    tokio::time::sleep(Duration::from_millis(25)).await;

    let after_abort = fingerprint(app.state.database().unwrap().pool()).await;
    assert_eq!(
        after_abort, before,
        "no activity, cursor advance, or sync record may leak from an uncommitted batch"
    );

    let reopened = app.restart().await;
    let database = reopened.database().unwrap();
    assert_eq!(
        fingerprint(database.pool()).await,
        before,
        "the rolled-back state must persist across a close and reopen"
    );

    // Retrying the same logical batch now commits all three effects atomically.
    let mut transaction = database.pool().begin().await.unwrap();
    sqlx::query(
        "INSERT INTO activity_events \
         (id, project_id, source_type, source_id, event_type, title, occurred_at, \
          collected_at, time_source, is_backfilled, dedupe_key) \
         VALUES ('event-interrupted', 'project-alpha', 'GIT', 'git', \
                 'GIT_COMMIT_CREATED', 'Interrupted commit', 2400, 2500, \
                 'git_committer', 0, 'git_commit:project-alpha:ip')",
    )
    .execute(&mut *transaction)
    .await
    .unwrap();
    sqlx::query(
        "UPDATE project_path_git_commit_cursors \
         SET last_success_at = 2500, updated_at = 2500 \
         WHERE project_path_id = 'path-alpha'",
    )
    .execute(&mut *transaction)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO source_sync_records \
         (id, source_id, started_at, finished_at, result) \
         VALUES ('sync-interrupted', 'git', 2400, 2500, 'SUCCEEDED')",
    )
    .execute(&mut *transaction)
    .await
    .unwrap();
    transaction.commit().await.unwrap();

    let event_count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM activity_events WHERE id = 'event-interrupted'")
            .fetch_one(database.pool())
            .await
            .unwrap();
    let sync_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM source_sync_records WHERE id = 'sync-interrupted'",
    )
    .fetch_one(database.pool())
    .await
    .unwrap();
    let (last_success_at, generation): (i64, i64) = sqlx::query_as(
        "SELECT last_success_at, generation FROM project_path_git_commit_cursors \
         WHERE project_path_id = 'path-alpha'",
    )
    .fetch_one(database.pool())
    .await
    .unwrap();
    assert_eq!(event_count, 1, "the retried event is stored exactly once");
    assert_eq!(
        sync_count, 1,
        "the retried sync record is stored exactly once"
    );
    assert_eq!(
        last_success_at, 2500,
        "the cursor advances only with the commit"
    );
    assert_eq!(
        generation, 1,
        "retry must not invent a new cursor generation"
    );
}
