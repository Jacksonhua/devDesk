//! Compact real-SQLite integration tests for 0014 Project merge / split.
//!
//! Direct SQL fixtures seed the persisted rows; all writes go through the public service
//! functions. No Git repository, network or real application data directory is touched.

use std::collections::HashSet;

use devdesk_lib::database::{initialize_database, Database};
use devdesk_lib::domain::ProjectError;
use devdesk_lib::project_grouping::{
    merge_projects, resolve_project_root_id, split_project, ProjectMergeOutcome,
    ProjectSplitOutcome,
};
use devdesk_lib::projects::{get_project, list_projects, set_project_archived};
use serde_json::{json, Value};
use sqlx::sqlite::SqliteRow;
use sqlx::{Column, Row, TypeInfo, ValueRef};
use tempfile::tempdir;

const T0: i64 = 1_800_000_000_000;
const NOW: i64 = 1_900_000_000_000;
const OID_A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const OID_B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

struct TestDb {
    database: Database,
    _dir: tempfile::TempDir,
}

async fn test_db() -> TestDb {
    let dir = tempdir().unwrap();
    let database = initialize_database(dir.path()).await.unwrap();
    TestDb {
        database,
        _dir: dir,
    }
}

fn ids(values: &[&str]) -> Vec<String> {
    values.iter().map(|value| value.to_string()).collect()
}

fn assert_code<T: std::fmt::Debug>(result: Result<T, ProjectError>, code: &str) {
    let error = result.expect_err("expected an error");
    assert_eq!(error.code, code, "unexpected error: {error:?}");
}

// ---------------------------------------------------------------------------
// Direct SQL fixtures
// ---------------------------------------------------------------------------

async fn seed_project_with(
    db: &Database,
    id: &str,
    name: &str,
    status: &str,
    merged_into: Option<&str>,
) {
    sqlx::query(
        "INSERT INTO projects \
         (id, name, description, status, merged_into_project_id, created_at, updated_at) \
         VALUES (?, ?, ?, ?, ?, 100, 100)",
    )
    .bind(id)
    .bind(name)
    .bind(format!("{name} description"))
    .bind(status)
    .bind(merged_into)
    .execute(db.pool())
    .await
    .unwrap();
}

async fn seed_project(db: &Database, id: &str) {
    seed_project_with(db, id, &format!("Name {id}"), "ACTIVE", None).await;
}

async fn seed_archived(db: &Database, id: &str) {
    seed_project_with(db, id, &format!("Name {id}"), "ARCHIVED", None).await;
}

async fn seed_alias(db: &Database, id: &str, keeper: &str) {
    seed_project_with(db, id, &format!("Name {id}"), "ARCHIVED", Some(keeper)).await;
}

async fn seed_path(
    db: &Database,
    id: &str,
    project_id: &str,
    hash: &str,
    is_primary: bool,
    created_at: i64,
    removed_at: Option<i64>,
) {
    sqlx::query(
        "INSERT INTO project_paths \
         (id, project_id, root_path, canonical_path_hash, is_primary, last_scanned_at, \
          last_verified_at, availability_state, availability_reason_code, \
          availability_reason_message, created_at, path_kind, removed_at) \
         VALUES (?, ?, ?, ?, ?, NULL, NULL, 'AVAILABLE', NULL, NULL, ?, 'GIT', ?)",
    )
    .bind(id)
    .bind(project_id)
    .bind(format!("C:/work/{id}"))
    .bind(hash)
    .bind(i64::from(is_primary))
    .bind(created_at)
    .bind(removed_at)
    .execute(db.pool())
    .await
    .unwrap();
}

async fn seed_snapshot(db: &Database, path_id: &str) {
    sqlx::query(
        "INSERT INTO project_path_git_snapshots \
         (project_path_id, observed_at, head_json, status_json, recent_commit_json, remotes_json) \
         VALUES (?, ?, ?, ?, NULL, '[]')",
    )
    .bind(path_id)
    .bind(T0)
    .bind(format!(
        r#"{{"kind":"branch","name":"main","unborn":false,"oid":"{OID_A}"}}"#
    ))
    .bind(r#"{"clean":true,"staged":0,"modified":0,"untracked":0,"conflicted":0}"#)
    .execute(db.pool())
    .await
    .unwrap();
}

async fn seed_cursor(db: &Database, path_id: &str) {
    sqlx::query(
        "INSERT INTO project_path_git_commit_cursors \
         (project_path_id, last_observed_head_oid, backfill_completed_at, last_success_at, \
          generation, created_at, updated_at) \
         VALUES (?, ?, ?, ?, 3, ?, ?)",
    )
    .bind(path_id)
    .bind(OID_A)
    .bind(T0)
    .bind(T0)
    .bind(T0)
    .bind(T0)
    .execute(db.pool())
    .await
    .unwrap();
}

async fn seed_anchor(db: &Database, path_id: &str) {
    sqlx::query(
        "INSERT INTO project_path_git_commit_baseline_anchors (project_path_id, anchor_oid) \
         VALUES (?, ?)",
    )
    .bind(path_id)
    .bind(OID_B)
    .execute(db.pool())
    .await
    .unwrap();
}

#[allow(clippy::too_many_arguments)]
async fn seed_repo(
    db: &Database,
    id: &str,
    project_id: &str,
    locator_kind: &str,
    normalized: &str,
    provider: &str,
    external: Option<&str>,
    removed_at: Option<i64>,
) {
    sqlx::query(
        "INSERT INTO project_repos \
         (id, project_id, provider, external_repo_id, locator_kind, repo_url, \
          normalized_repo_url, created_at, updated_at, removed_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, 100, 100, ?)",
    )
    .bind(id)
    .bind(project_id)
    .bind(provider)
    .bind(external)
    .bind(locator_kind)
    .bind(normalized)
    .bind(normalized)
    .bind(removed_at)
    .execute(db.pool())
    .await
    .unwrap();
}

#[allow(clippy::too_many_arguments)]
async fn seed_task(
    db: &Database,
    id: &str,
    project_id: &str,
    status: &str,
    priority: Option<&str>,
    due_date: Option<&str>,
    completed_at: Option<i64>,
    deleted_at: Option<i64>,
    updated_at: i64,
) {
    sqlx::query(
        "INSERT INTO tasks \
         (id, title, description, status, priority, due_date, project_id, created_at, \
          updated_at, completed_at, deleted_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, 100, ?, ?, ?)",
    )
    .bind(id)
    .bind(format!("Task {id}"))
    .bind(format!("Task description {id}"))
    .bind(status)
    .bind(priority)
    .bind(due_date)
    .bind(project_id)
    .bind(updated_at)
    .bind(completed_at)
    .bind(deleted_at)
    .execute(db.pool())
    .await
    .unwrap();
}

async fn seed_event(
    db: &Database,
    id: &str,
    project_id: &str,
    source_type: &str,
    event_type: &str,
    occurred_at: Option<i64>,
) {
    sqlx::query(
        "INSERT INTO activity_events \
         (id, project_id, source_type, source_id, event_type, title, description, \
          payload_json, occurred_at, collected_at, time_source, is_backfilled, dedupe_key) \
         VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, NULL, 0, NULL)",
    )
    .bind(id)
    .bind(project_id)
    .bind(source_type)
    .bind(format!("source-{id}"))
    .bind(event_type)
    .bind(format!("Event {id}"))
    .bind(occurred_at)
    .bind(T0)
    .execute(db.pool())
    .await
    .unwrap();
}

// ---------------------------------------------------------------------------
// Row readers and a whole-database dump for rollback assertions
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
struct ProjectRow {
    id: String,
    name: String,
    description: Option<String>,
    status: String,
    merged_into_project_id: Option<String>,
    created_at: i64,
    updated_at: i64,
}

async fn project_row(db: &Database, id: &str) -> ProjectRow {
    let row = sqlx::query(
        "SELECT id, name, description, status, merged_into_project_id, created_at, updated_at \
         FROM projects WHERE id = ?",
    )
    .bind(id)
    .fetch_one(db.pool())
    .await
    .unwrap();
    ProjectRow {
        id: row.try_get("id").unwrap(),
        name: row.try_get("name").unwrap(),
        description: row.try_get("description").unwrap(),
        status: row.try_get("status").unwrap(),
        merged_into_project_id: row.try_get("merged_into_project_id").unwrap(),
        created_at: row.try_get("created_at").unwrap(),
        updated_at: row.try_get("updated_at").unwrap(),
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct PathRow {
    id: String,
    project_id: String,
    root_path: String,
    canonical_path_hash: String,
    is_primary: i64,
    created_at: i64,
    removed_at: Option<i64>,
}

async fn path_row(db: &Database, id: &str) -> PathRow {
    let row = sqlx::query(
        "SELECT id, project_id, root_path, canonical_path_hash, is_primary, created_at, removed_at \
         FROM project_paths WHERE id = ?",
    )
    .bind(id)
    .fetch_one(db.pool())
    .await
    .unwrap();
    PathRow {
        id: row.try_get("id").unwrap(),
        project_id: row.try_get("project_id").unwrap(),
        root_path: row.try_get("root_path").unwrap(),
        canonical_path_hash: row.try_get("canonical_path_hash").unwrap(),
        is_primary: row.try_get("is_primary").unwrap(),
        created_at: row.try_get("created_at").unwrap(),
        removed_at: row.try_get("removed_at").unwrap(),
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct RepoRow {
    id: String,
    project_id: String,
    provider: String,
    external_repo_id: Option<String>,
    locator_kind: String,
    repo_url: String,
    normalized_repo_url: String,
    created_at: i64,
    updated_at: i64,
    removed_at: Option<i64>,
}

async fn repo_row(db: &Database, id: &str) -> RepoRow {
    let row = sqlx::query(
        "SELECT id, project_id, provider, external_repo_id, locator_kind, repo_url, \
                normalized_repo_url, created_at, updated_at, removed_at \
         FROM project_repos WHERE id = ?",
    )
    .bind(id)
    .fetch_one(db.pool())
    .await
    .unwrap();
    RepoRow {
        id: row.try_get("id").unwrap(),
        project_id: row.try_get("project_id").unwrap(),
        provider: row.try_get("provider").unwrap(),
        external_repo_id: row.try_get("external_repo_id").unwrap(),
        locator_kind: row.try_get("locator_kind").unwrap(),
        repo_url: row.try_get("repo_url").unwrap(),
        normalized_repo_url: row.try_get("normalized_repo_url").unwrap(),
        created_at: row.try_get("created_at").unwrap(),
        updated_at: row.try_get("updated_at").unwrap(),
        removed_at: row.try_get("removed_at").unwrap(),
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct TaskRow {
    id: String,
    title: String,
    description: Option<String>,
    status: String,
    priority: Option<String>,
    due_date: Option<String>,
    project_id: Option<String>,
    created_at: i64,
    updated_at: i64,
    completed_at: Option<i64>,
    deleted_at: Option<i64>,
}

async fn task_row(db: &Database, id: &str) -> TaskRow {
    let row = sqlx::query(
        "SELECT id, title, description, status, priority, due_date, project_id, created_at, \
                updated_at, completed_at, deleted_at \
         FROM tasks WHERE id = ?",
    )
    .bind(id)
    .fetch_one(db.pool())
    .await
    .unwrap();
    TaskRow {
        id: row.try_get("id").unwrap(),
        title: row.try_get("title").unwrap(),
        description: row.try_get("description").unwrap(),
        status: row.try_get("status").unwrap(),
        priority: row.try_get("priority").unwrap(),
        due_date: row.try_get("due_date").unwrap(),
        project_id: row.try_get("project_id").unwrap(),
        created_at: row.try_get("created_at").unwrap(),
        updated_at: row.try_get("updated_at").unwrap(),
        completed_at: row.try_get("completed_at").unwrap(),
        deleted_at: row.try_get("deleted_at").unwrap(),
    }
}

fn row_to_json(row: &SqliteRow) -> Value {
    let mut map = serde_json::Map::new();
    for (index, column) in row.columns().iter().enumerate() {
        let value = match row.try_get_raw(index) {
            Ok(raw) if raw.is_null() => Value::Null,
            Ok(raw) => match raw.type_info().name() {
                "INTEGER" => json!(row.try_get::<i64, _>(index).unwrap_or_default()),
                "REAL" => json!(row.try_get::<f64, _>(index).unwrap_or_default()),
                _ => match row.try_get::<String, _>(index) {
                    Ok(text) => Value::String(text),
                    Err(_) => match row.try_get::<Vec<u8>, _>(index) {
                        Ok(bytes) => json!(format!("blob:{}", bytes.len())),
                        Err(_) => Value::Null,
                    },
                },
            },
            Err(_) => Value::Null,
        };
        map.insert(column.name().to_string(), value);
    }
    Value::Object(map)
}

async fn dump_table(db: &Database, table: &str) -> Vec<Value> {
    let sql = format!("SELECT * FROM {table} ORDER BY rowid");
    let rows = sqlx::query(&sql).fetch_all(db.pool()).await.unwrap();
    rows.iter().map(row_to_json).collect()
}

/// Every table that merge/split must preserve or is allowed to change. Comparing the whole
/// database before/after a failed call proves there was no partial write.
async fn dump_state(db: &Database) -> Value {
    let mut map = serde_json::Map::new();
    for table in [
        "projects",
        "project_paths",
        "project_path_git_snapshots",
        "project_path_git_commit_cursors",
        "project_path_git_commit_baseline_anchors",
        "project_repos",
        "tasks",
        "activity_events",
        // Everything else merge/split must never touch, including source and GitHub tables.
        "persistence_checks",
        "sources",
        "source_sync_records",
        "source_sync_coverage",
        "github_connection",
        "github_detail_cache",
        "github_repos",
        "github_sync_repositories",
        "github_pull_requests",
        "github_pull_request_pages",
        "github_issues",
        "github_issue_pages",
        "github_pull_request_baselines",
    ] {
        map.insert(table.to_string(), Value::Array(dump_table(db, table).await));
    }
    Value::Object(map)
}

async fn project_by_id<'a>(
    projects: &'a [devdesk_lib::domain::Project],
    id: &str,
) -> &'a devdesk_lib::domain::Project {
    projects
        .iter()
        .find(|project| project.id == id)
        .unwrap_or_else(|| panic!("project {id} should be listed"))
}

fn path_ids(projects: &[devdesk_lib::domain::Project], id: &str) -> Vec<String> {
    let mut values: Vec<String> = projects
        .iter()
        .find(|project| project.id == id)
        .unwrap()
        .paths
        .iter()
        .map(|path| path.id.clone())
        .collect();
    values.sort();
    values
}

fn repo_ids(projects: &[devdesk_lib::domain::Project], id: &str) -> Vec<String> {
    let mut values: Vec<String> = projects
        .iter()
        .find(|project| project.id == id)
        .unwrap()
        .repos
        .iter()
        .map(|repo| repo.id.clone())
        .collect();
    values.sort();
    values
}

async fn scalar_count(db: &Database, sql: &str) -> i64 {
    sqlx::query_scalar(sql).fetch_one(db.pool()).await.unwrap()
}

// ---------------------------------------------------------------------------
// 1. Merge moves everything and preserves history / task fields / primary rules
// ---------------------------------------------------------------------------

#[tokio::test]
async fn merge_moves_all_relations_preserves_tasks_history_and_marks_alias() {
    let harness = test_db().await;
    let db = &harness.database;
    for id in ["src", "keeper", "other"] {
        seed_project(db, id).await;
    }
    seed_path(db, "s1", "src", "hash-s1", true, 10, None).await;
    seed_path(db, "s2", "src", "hash-s2", false, 20, None).await;
    seed_path(db, "s3", "src", "hash-s3", false, 5, Some(T0 - 1)).await;
    seed_path(db, "k1", "keeper", "hash-k1", true, 50, None).await;
    seed_path(db, "o1", "other", "hash-o1", true, 60, None).await;
    for path in ["s1", "s3", "k1"] {
        seed_snapshot(db, path).await;
    }
    seed_cursor(db, "s1").await;
    seed_anchor(db, "s1").await;

    seed_repo(
        db,
        "r1",
        "src",
        "NETWORK",
        "github.com/acme/one",
        "github",
        Some("gh-1"),
        None,
    )
    .await;
    seed_repo(
        db,
        "r2",
        "src",
        "LOCAL",
        "C:/repos/two",
        "local",
        None,
        None,
    )
    .await;
    seed_repo(
        db,
        "kr1",
        "keeper",
        "NETWORK",
        "github.com/acme/keeper",
        "local",
        None,
        None,
    )
    .await;
    seed_repo(
        db,
        "or1",
        "other",
        "LOCAL",
        "C:/repos/other",
        "local",
        None,
        None,
    )
    .await;

    seed_task(
        db,
        "t1",
        "src",
        "TODO",
        Some("HIGH"),
        Some("2026-12-31"),
        None,
        None,
        555,
    )
    .await;
    seed_task(
        db,
        "t2",
        "src",
        "DONE",
        Some("MEDIUM"),
        None,
        Some(777),
        None,
        888,
    )
    .await;
    seed_task(
        db,
        "t3",
        "src",
        "CANCELLED",
        None,
        None,
        None,
        Some(900),
        901,
    )
    .await;
    seed_task(db, "kt", "keeper", "BACKLOG", None, None, None, None, 321).await;
    seed_task(
        db,
        "ot",
        "other",
        "IN_PROGRESS",
        Some("LOW"),
        None,
        None,
        None,
        654,
    )
    .await;

    seed_event(db, "e-task", "src", "TASK", "TASK_CREATED", Some(T0 - 10)).await;
    seed_event(db, "e-git", "src", "GIT", "GIT_COMMIT_OBSERVED", None).await;
    seed_event(
        db,
        "e-gh",
        "src",
        "GITHUB",
        "GITHUB_PR_OPENED",
        Some(T0 - 5),
    )
    .await;
    seed_event(db, "e-keeper", "keeper", "TASK", "TASK_CREATED", Some(T0)).await;
    seed_event(db, "e-other", "other", "TASK", "TASK_CREATED", Some(T0)).await;

    let before_tasks: Vec<TaskRow> = {
        let mut rows = Vec::new();
        for id in ["t1", "t2", "t3", "kt", "ot"] {
            rows.push(task_row(db, id).await);
        }
        rows
    };
    let before_snapshots = dump_table(db, "project_path_git_snapshots").await;
    let before_cursors = dump_table(db, "project_path_git_commit_cursors").await;
    let before_anchors = dump_table(db, "project_path_git_commit_baseline_anchors").await;
    let before_events = dump_table(db, "activity_events").await;
    let before_source = project_row(db, "src").await;
    let before_keeper = project_row(db, "keeper").await;
    let before_other = project_row(db, "other").await;
    let before_o1 = path_row(db, "o1").await;
    let before_or1 = repo_row(db, "or1").await;

    let outcome: ProjectMergeOutcome = merge_projects(db, "src", "keeper", NOW).await.unwrap();
    assert_eq!(outcome.moved_paths, 2);
    assert_eq!(outcome.deduplicated_paths, 0);
    assert_eq!(outcome.moved_repos, 2);
    assert_eq!(outcome.deduplicated_repos, 0);
    assert_eq!(outcome.moved_tasks, 3);

    // Projects: source becomes an archived alias, keeper stays active, both touched.
    let source = project_row(db, "src").await;
    assert_eq!(source.status, "ARCHIVED");
    assert_eq!(source.merged_into_project_id.as_deref(), Some("keeper"));
    assert_eq!(source.updated_at, NOW);
    assert_eq!(source.name, before_source.name);
    assert_eq!(source.description, before_source.description);
    assert_eq!(source.created_at, before_source.created_at);
    let keeper = project_row(db, "keeper").await;
    assert_eq!(keeper.status, "ACTIVE");
    assert_eq!(keeper.merged_into_project_id, None);
    assert_eq!(keeper.updated_at, NOW);
    assert_eq!(keeper.created_at, before_keeper.created_at);
    let other = project_row(db, "other").await;
    assert_eq!(other, before_other, "unrelated project must not change");

    // Returned read models are refreshed and enriched.
    assert_eq!(outcome.source.id, "src");
    assert_eq!(outcome.source.status.as_db_str(), "ARCHIVED");
    assert_eq!(
        outcome.source.merged_into_project_id.as_deref(),
        Some("keeper")
    );
    assert_eq!(outcome.source.updated_at, NOW);
    assert!(outcome.source.paths.is_empty());
    assert!(outcome.source.repos.is_empty());
    assert_eq!(outcome.keeper.id, "keeper");
    assert_eq!(outcome.keeper.status.as_db_str(), "ACTIVE");
    assert_eq!(outcome.keeper.merged_into_project_id, None);
    assert_eq!(outcome.keeper.updated_at, NOW);

    // Paths: moved rows are non-primary; keeper's own primary is preserved.
    let keeper_paths: Vec<&str> = outcome
        .keeper
        .paths
        .iter()
        .map(|path| path.id.as_str())
        .collect();
    assert_eq!(keeper_paths, vec!["k1", "s1", "s2"]);
    assert!(outcome.keeper.paths[0].is_primary);
    assert!(!outcome.keeper.paths[1].is_primary);
    assert!(!outcome.keeper.paths[2].is_primary);
    assert_eq!(path_row(db, "s1").await.project_id, "keeper");
    assert_eq!(path_row(db, "s1").await.is_primary, 0);
    assert_eq!(path_row(db, "s2").await.project_id, "keeper");
    assert_eq!(path_row(db, "s3").await.project_id, "src");
    assert_eq!(path_row(db, "s3").await.removed_at, Some(T0 - 1));
    assert_eq!(path_row(db, "k1").await.is_primary, 1);
    assert_eq!(
        scalar_count(
            db,
            "SELECT COUNT(*) FROM project_paths WHERE project_id='src' AND removed_at IS NULL"
        )
        .await,
        0
    );
    assert_eq!(
        scalar_count(
            db,
            "SELECT COUNT(*) FROM project_paths WHERE project_id='keeper' AND removed_at IS NULL AND is_primary=1"
        )
        .await,
        1
    );
    assert_eq!(path_row(db, "o1").await, before_o1);

    // Snapshots, cursors and anchors stay attached to the same path ids.
    assert_eq!(
        dump_table(db, "project_path_git_snapshots").await,
        before_snapshots
    );
    assert_eq!(
        dump_table(db, "project_path_git_commit_cursors").await,
        before_cursors
    );
    assert_eq!(
        dump_table(db, "project_path_git_commit_baseline_anchors").await,
        before_anchors
    );

    // Repos moved with their provider / external link intact.
    let mut keeper_repo_ids = repo_ids(std::slice::from_ref(&outcome.keeper), "keeper");
    keeper_repo_ids.sort();
    assert_eq!(keeper_repo_ids, vec!["kr1", "r1", "r2"]);
    let moved_github = repo_row(db, "r1").await;
    assert_eq!(moved_github.project_id, "keeper");
    assert_eq!(moved_github.provider, "github");
    assert_eq!(moved_github.external_repo_id.as_deref(), Some("gh-1"));
    assert_eq!(moved_github.updated_at, NOW);
    assert_eq!(moved_github.removed_at, None);
    assert_eq!(repo_row(db, "r2").await.project_id, "keeper");
    assert_eq!(repo_row(db, "or1").await, before_or1);

    // Tasks: project_id moved for ALL source tasks, every other column preserved.
    for (before, expected_project) in before_tasks
        .iter()
        .zip(["keeper", "keeper", "keeper", "keeper", "other"])
    {
        let after = task_row(db, &before.id).await;
        assert_eq!(after.project_id.as_deref(), Some(expected_project));
        let mut expected = before.clone();
        if before.project_id.as_deref() == Some("src") {
            expected.project_id = Some("keeper".to_string());
        }
        assert_eq!(
            after, expected,
            "only project_id may change for {}",
            before.id
        );
    }
    let t2 = task_row(db, "t2").await;
    assert_eq!(t2.status, "DONE");
    assert_eq!(t2.completed_at, Some(777));
    assert_eq!(t2.updated_at, 888);
    let t3 = task_row(db, "t3").await;
    assert_eq!(t3.deleted_at, Some(900));
    assert_eq!(t3.updated_at, 901);
    assert_eq!(
        scalar_count(db, "SELECT COUNT(*) FROM tasks WHERE project_id='src'").await,
        0
    );
    assert_eq!(
        scalar_count(db, "SELECT COUNT(*) FROM tasks WHERE project_id='keeper'").await,
        4
    );

    // Activity history is untouched: original attribution and timestamps remain.
    assert_eq!(dump_table(db, "activity_events").await, before_events);
    assert_eq!(
        scalar_count(
            db,
            "SELECT COUNT(*) FROM activity_events WHERE project_id='src'"
        )
        .await,
        3
    );

    let listed = list_projects(db).await.unwrap();
    let src_listed = project_by_id(&listed, "src").await;
    assert_eq!(src_listed.merged_into_project_id.as_deref(), Some("keeper"));
    assert_eq!(src_listed.status.as_db_str(), "ARCHIVED");
    assert_eq!(project_by_id(&listed, "keeper").await.paths.len(), 3);
}

// ---------------------------------------------------------------------------
// 2. Merge deduplicates paths/repos, preserves GitHub links, promotes primary
// ---------------------------------------------------------------------------

#[tokio::test]
async fn merge_deduplicates_paths_repos_and_preserves_github_link() {
    let harness = test_db().await;
    let db = &harness.database;
    for id in ["src2", "keeper2", "pk_src", "no_path_keeper"] {
        seed_project(db, id).await;
    }

    // keeper2 already has an active primary path and a removed historical path.
    seed_path(db, "kp_dup", "keeper2", "dup-hash", true, 50, None).await;
    seed_path(
        db,
        "kp_hist",
        "keeper2",
        "removed-hash",
        false,
        40,
        Some(T0),
    )
    .await;
    // src2: duplicate of keeper's active hash (primary), duplicate of keeper's REMOVED
    // hash, and one genuinely free path that must move.
    seed_path(db, "sp_dup", "src2", "dup-hash", true, 10, None).await;
    seed_path(db, "sp_hist", "src2", "removed-hash", false, 20, None).await;
    seed_path(db, "sp_free", "src2", "free-hash", false, 30, None).await;

    // Repos: keeper's local duplicate gains the source's confirmed GitHub link.
    seed_repo(
        db,
        "kr_dup",
        "keeper2",
        "NETWORK",
        "github.com/acme/app",
        "local",
        None,
        None,
    )
    .await;
    seed_repo(
        db,
        "kr_dup2",
        "keeper2",
        "LOCAL",
        "C:/repos/shared",
        "github",
        Some("keeper-gh"),
        None,
    )
    .await;
    seed_repo(
        db,
        "sr_dup",
        "src2",
        "NETWORK",
        "github.com/acme/app",
        "github",
        Some("repo-123"),
        None,
    )
    .await;
    seed_repo(
        db,
        "sr_dup2",
        "src2",
        "LOCAL",
        "C:/repos/shared",
        "github",
        Some("source-gh"),
        None,
    )
    .await;
    seed_repo(
        db,
        "sr_other",
        "src2",
        "LOCAL",
        "C:/repos/other",
        "local",
        None,
        None,
    )
    .await;

    let total_paths_before = scalar_count(db, "SELECT COUNT(*) FROM project_paths").await;
    let total_repos_before = scalar_count(db, "SELECT COUNT(*) FROM project_repos").await;

    let outcome = merge_projects(db, "src2", "keeper2", NOW).await.unwrap();
    assert_eq!(outcome.moved_paths, 1);
    assert_eq!(outcome.deduplicated_paths, 2);
    assert_eq!(outcome.moved_repos, 1);
    assert_eq!(outcome.deduplicated_repos, 2);
    assert_eq!(outcome.moved_tasks, 0);

    // No row was physically deleted.
    assert_eq!(
        scalar_count(db, "SELECT COUNT(*) FROM project_paths").await,
        total_paths_before
    );
    assert_eq!(
        scalar_count(db, "SELECT COUNT(*) FROM project_repos").await,
        total_repos_before
    );

    // Keeper's existing primary survives; only the free path moved.
    let kp_dup = path_row(db, "kp_dup").await;
    assert_eq!(kp_dup.is_primary, 1);
    let sp_dup = path_row(db, "sp_dup").await;
    assert_eq!(sp_dup.project_id, "src2");
    assert_eq!(sp_dup.removed_at, Some(NOW));
    assert_eq!(sp_dup.is_primary, 0);
    let sp_hist = path_row(db, "sp_hist").await;
    assert_eq!(sp_hist.project_id, "src2");
    assert_eq!(sp_hist.removed_at, Some(NOW));
    let sp_free = path_row(db, "sp_free").await;
    assert_eq!(sp_free.project_id, "keeper2");
    assert_eq!(sp_free.is_primary, 0);
    assert_eq!(sp_free.removed_at, None);
    assert_eq!(path_row(db, "kp_hist").await.removed_at, Some(T0));
    assert_eq!(
        scalar_count(
            db,
            "SELECT COUNT(*) FROM project_paths WHERE project_id='keeper2' AND removed_at IS NULL"
        )
        .await,
        2
    );
    assert_eq!(
        scalar_count(
            db,
            "SELECT COUNT(*) FROM project_paths WHERE project_id='keeper2' AND removed_at IS NULL AND is_primary=1"
        )
        .await,
        1
    );
    assert_eq!(
        scalar_count(
            db,
            "SELECT COUNT(*) FROM project_paths WHERE project_id='src2' AND removed_at IS NULL"
        )
        .await,
        0
    );

    // Duplicate source rows are soft-removed; keeper's duplicate gains the GitHub link.
    let sr_dup = repo_row(db, "sr_dup").await;
    assert_eq!(sr_dup.removed_at, Some(NOW));
    assert_eq!(sr_dup.updated_at, NOW);
    assert_eq!(sr_dup.provider, "github");
    assert_eq!(sr_dup.external_repo_id.as_deref(), Some("repo-123"));
    let kr_dup = repo_row(db, "kr_dup").await;
    assert_eq!(kr_dup.provider, "github");
    assert_eq!(kr_dup.external_repo_id.as_deref(), Some("repo-123"));
    assert_eq!(kr_dup.updated_at, NOW);
    assert_eq!(kr_dup.removed_at, None);

    // Keeper already carrying a GitHub link keeps its own link and is not touched.
    let kr_dup2 = repo_row(db, "kr_dup2").await;
    assert_eq!(kr_dup2.provider, "github");
    assert_eq!(kr_dup2.external_repo_id.as_deref(), Some("keeper-gh"));
    assert_eq!(kr_dup2.updated_at, 100);
    assert_eq!(repo_row(db, "sr_dup2").await.removed_at, Some(NOW));

    let sr_other = repo_row(db, "sr_other").await;
    assert_eq!(sr_other.project_id, "keeper2");
    assert_eq!(sr_other.updated_at, NOW);
    assert_eq!(sr_other.removed_at, None);

    // Keeper has no duplicate active locator or hash after the merge.
    assert_eq!(
        scalar_count(
            db,
            "SELECT COUNT(*) FROM project_repos WHERE project_id='keeper2' AND removed_at IS NULL"
        )
        .await,
        3
    );
    assert_eq!(
        scalar_count(
            db,
            "SELECT COUNT(*) FROM (SELECT locator_kind, normalized_repo_url FROM project_repos \
             WHERE project_id='keeper2' AND removed_at IS NULL \
             GROUP BY locator_kind, normalized_repo_url HAVING COUNT(*) > 1)"
        )
        .await,
        0
    );

    // Keeper with no active path: the earliest moved active path becomes primary.
    seed_path(db, "p_late", "pk_src", "late-hash", true, 20, None).await;
    seed_path(db, "p_early", "pk_src", "early-hash", false, 10, None).await;
    let outcome = merge_projects(db, "pk_src", "no_path_keeper", NOW + 1)
        .await
        .unwrap();
    assert_eq!(outcome.moved_paths, 2);
    assert_eq!(outcome.deduplicated_paths, 0);
    let p_early = path_row(db, "p_early").await;
    let p_late = path_row(db, "p_late").await;
    assert_eq!(p_early.project_id, "no_path_keeper");
    assert_eq!(p_early.is_primary, 1);
    assert_eq!(p_late.project_id, "no_path_keeper");
    assert_eq!(p_late.is_primary, 0);
    assert_eq!(
        scalar_count(
            db,
            "SELECT COUNT(*) FROM project_paths WHERE project_id='no_path_keeper' \
             AND removed_at IS NULL AND is_primary=1"
        )
        .await,
        1
    );
}

// ---------------------------------------------------------------------------
// 3. Alias chain resolution + merge guards + set_project_archived alias guard
// ---------------------------------------------------------------------------

#[tokio::test]
async fn merge_alias_chain_resolves_and_guards_archived_state() {
    let harness = test_db().await;
    let db = &harness.database;
    for id in ["a", "b", "c"] {
        seed_project(db, id).await;
    }

    merge_projects(db, "a", "b", NOW).await.unwrap();
    merge_projects(db, "b", "c", NOW + 1).await.unwrap();

    let a = project_row(db, "a").await;
    assert_eq!(a.status, "ARCHIVED");
    assert_eq!(a.merged_into_project_id.as_deref(), Some("b"));
    assert_eq!(a.updated_at, NOW);
    let b = project_row(db, "b").await;
    assert_eq!(b.status, "ARCHIVED");
    assert_eq!(b.merged_into_project_id.as_deref(), Some("c"));
    assert_eq!(b.updated_at, NOW + 1);
    let c = project_row(db, "c").await;
    assert_eq!(c.status, "ACTIVE");
    assert_eq!(c.merged_into_project_id, None);

    assert_eq!(resolve_project_root_id(db, "a").await.unwrap(), "c");
    assert_eq!(resolve_project_root_id(db, "b").await.unwrap(), "c");
    assert_eq!(resolve_project_root_id(db, "c").await.unwrap(), "c");

    let before = dump_state(db).await;
    assert_code(
        merge_projects(db, "a", "a", NOW + 2).await,
        "project-merge-self",
    );
    assert_code(
        merge_projects(db, "a", "c", NOW + 2).await,
        "project-merge-not-active",
    );
    assert_code(
        merge_projects(db, "c", "a", NOW + 2).await,
        "project-merge-not-active",
    );
    assert_code(
        merge_projects(db, "b", "c", NOW + 2).await,
        "project-merge-not-active",
    );
    assert_code(
        merge_projects(db, "c", "b", NOW + 2).await,
        "project-merge-not-active",
    );
    assert_code(
        merge_projects(db, "c", "ghost", NOW + 2).await,
        "project-not-found",
    );
    assert_code(
        merge_projects(db, "ghost", "c", NOW + 2).await,
        "project-not-found",
    );
    assert_eq!(
        dump_state(db).await,
        before,
        "failed merge guards must not write"
    );

    // Restoring an alias directly is refused with the documented code/message.
    let error = set_project_archived(db, "a", false, NOW + 2)
        .await
        .expect_err("alias restore must be refused");
    assert_eq!(error.code, "project-merged-alias");
    assert_eq!(
        error.message,
        "这个 Project 是已合并的归档别名，不能直接恢复为活跃 Project。请从保留的 Project 中拆分需要移回的关联。",
    );
    assert_eq!(
        dump_state(db).await,
        before,
        "refused alias restore must not write"
    );

    // Archiving an alias is a silent no-op, including updated_at.
    let archived_alias = set_project_archived(db, "a", true, NOW + 3).await.unwrap();
    assert_eq!(archived_alias.status.as_db_str(), "ARCHIVED");
    assert_eq!(archived_alias.merged_into_project_id.as_deref(), Some("b"));
    assert_eq!(archived_alias.updated_at, NOW);
    assert_eq!(
        dump_state(db).await,
        before,
        "archiving an alias is a no-op"
    );

    // Normal non-alias archive/restore still works, and a manually archived root remains
    // resolvable as the end of an alias chain.
    let archived_root = set_project_archived(db, "c", true, NOW + 5).await.unwrap();
    assert_eq!(archived_root.status.as_db_str(), "ARCHIVED");
    assert_eq!(archived_root.merged_into_project_id, None);
    assert_eq!(archived_root.updated_at, NOW + 5);
    assert_eq!(resolve_project_root_id(db, "a").await.unwrap(), "c");
    let restored_root = set_project_archived(db, "c", false, NOW + 6).await.unwrap();
    assert_eq!(restored_root.status.as_db_str(), "ACTIVE");
    assert_eq!(restored_root.updated_at, NOW + 6);
    assert_eq!(resolve_project_root_id(db, "a").await.unwrap(), "c");

    assert_code(
        set_project_archived(db, "ghost", false, NOW + 6).await,
        "project-not-found",
    );
}

// ---------------------------------------------------------------------------
// 3b. The alias guard and the status write share one BEGIN IMMEDIATE transaction
// ---------------------------------------------------------------------------

/// Regression test for the guard/write race: a merge is simulated by holding an IMMEDIATE
/// write lock on a second connection while `set_project_archived(X, false)` is called. The
/// old implementation read the guard outside its transaction, so after the merge commit it
/// would flip the alias back to ACTIVE. With the guard inside the same transaction the
/// restore must observe the committed alias state and be rejected with no writes.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn archive_guard_is_atomic_against_a_concurrent_merge() {
    let harness = test_db().await;
    let db = &harness.database;
    seed_project(db, "cx").await;
    seed_project(db, "cy").await;
    let before_cy = project_row(db, "cy").await;

    // Simulate an in-flight merge: another connection holds the write lock and has already
    // changed X to an archived alias of Y, not yet committed.
    let mut blocker = db.pool().acquire().await.unwrap();
    sqlx::query("BEGIN IMMEDIATE")
        .execute(&mut *blocker)
        .await
        .unwrap();
    sqlx::query(
        "UPDATE projects SET status = 'ARCHIVED', merged_into_project_id = 'cy', updated_at = ? \
         WHERE id = 'cx'",
    )
    .bind(NOW)
    .execute(&mut *blocker)
    .await
    .unwrap();

    let db_for_task = db.clone();
    let restore =
        tokio::spawn(async move { set_project_archived(&db_for_task, "cx", false, NOW + 1).await });
    // Let the restore call perform any pre-lock read (the old code's guard read) and block
    // on the write lock before the simulated merge commits.
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    sqlx::query("COMMIT").execute(&mut *blocker).await.unwrap();
    drop(blocker);

    let error = restore
        .await
        .unwrap()
        .expect_err("restoring an alias after a concurrent merge commit must be refused");
    assert_eq!(error.code, "project-merged-alias");
    assert_eq!(
        error.message,
        "这个 Project 是已合并的归档别名，不能直接恢复为活跃 Project。请从保留的 Project 中拆分需要移回的关联。"
    );

    // Only the simulated merge's own change is present; the refused restore wrote nothing.
    let row = project_row(db, "cx").await;
    assert_eq!(row.status, "ARCHIVED");
    assert_eq!(row.merged_into_project_id.as_deref(), Some("cy"));
    assert_eq!(row.updated_at, NOW);
    assert_eq!(project_row(db, "cy").await, before_cy);

    // A failing status update (trigger) also rolls back cleanly; ordinary archive/restore
    // still works once the trigger is gone.
    seed_project(db, "cz").await;
    let before_trigger = dump_state(db).await;
    sqlx::query(
        "CREATE TRIGGER fail_archive_update BEFORE UPDATE ON projects \
         WHEN NEW.id = 'cz' BEGIN SELECT RAISE(ABORT, 'injected archive failure'); END",
    )
    .execute(db.pool())
    .await
    .unwrap();
    assert_code(
        set_project_archived(db, "cz", true, NOW + 2).await,
        "database-error",
    );
    assert_eq!(dump_state(db).await, before_trigger);
    sqlx::query("DROP TRIGGER fail_archive_update")
        .execute(db.pool())
        .await
        .unwrap();
    let archived = set_project_archived(db, "cz", true, NOW + 2).await.unwrap();
    assert_eq!(archived.status.as_db_str(), "ARCHIVED");
    assert_eq!(archived.updated_at, NOW + 2);
    let restored = set_project_archived(db, "cz", false, NOW + 3)
        .await
        .unwrap();
    assert_eq!(restored.status.as_db_str(), "ACTIVE");
    assert_eq!(restored.updated_at, NOW + 3);
}

// ---------------------------------------------------------------------------
// 4. Merge rollback on a late failure (after path/repo/task writes)
// ---------------------------------------------------------------------------

#[tokio::test]
async fn merge_rolls_back_all_writes_on_failure() {
    let harness = test_db().await;
    let db = &harness.database;
    for id in ["ms", "mk", "mo"] {
        seed_project(db, id).await;
    }
    seed_path(db, "mp1", "ms", "mh1", true, 10, None).await;
    seed_path(db, "mp2", "ms", "mh2", false, 20, None).await;
    seed_path(db, "mkp1", "mk", "mh3", true, 30, None).await;
    seed_snapshot(db, "mp1").await;
    seed_cursor(db, "mp1").await;
    seed_anchor(db, "mp1").await;
    seed_repo(
        db,
        "mr1",
        "ms",
        "NETWORK",
        "github.com/acme/ms",
        "github",
        Some("gh-ms"),
        None,
    )
    .await;
    seed_repo(db, "mr2", "ms", "LOCAL", "C:/repos/ms", "local", None, None).await;
    seed_repo(
        db,
        "mkr1",
        "mk",
        "LOCAL",
        "C:/repos/mk",
        "local",
        None,
        None,
    )
    .await;
    seed_task(db, "mt1", "ms", "TODO", Some("HIGH"), None, None, None, 111).await;
    seed_task(db, "mt2", "ms", "DONE", None, None, Some(222), None, 222).await;
    seed_task(db, "mt3", "ms", "BACKLOG", None, None, None, Some(333), 334).await;
    seed_task(db, "mkt1", "mk", "TODO", None, None, None, None, 444).await;
    seed_event(db, "me1", "ms", "TASK", "TASK_CREATED", Some(T0)).await;
    seed_event(db, "me2", "mk", "GIT", "GIT_COMMIT_OBSERVED", None).await;

    let before = dump_state(db).await;
    sqlx::query(
        "CREATE TRIGGER fail_merge_keeper BEFORE UPDATE ON projects \
         WHEN NEW.id = 'mk' BEGIN SELECT RAISE(ABORT, 'injected merge failure'); END",
    )
    .execute(db.pool())
    .await
    .unwrap();

    // The keeper project update is the last write; paths (with primary changes), repos,
    // tasks and the source alias update have already happened when the trigger aborts.
    assert_code(merge_projects(db, "ms", "mk", NOW).await, "database-error");
    assert_eq!(
        dump_state(db).await,
        before,
        "a failing merge must roll back every table"
    );

    sqlx::query("DROP TRIGGER fail_merge_keeper")
        .execute(db.pool())
        .await
        .unwrap();
    let outcome = merge_projects(db, "ms", "mk", NOW).await.unwrap();
    assert_eq!(outcome.moved_paths, 2);
    assert_eq!(outcome.moved_repos, 2);
    assert_eq!(outcome.moved_tasks, 3);
    assert_eq!(project_row(db, "ms").await.status, "ARCHIVED");
    assert_eq!(
        project_row(db, "ms")
            .await
            .merged_into_project_id
            .as_deref(),
        Some("mk")
    );
    assert_eq!(path_row(db, "mp1").await.project_id, "mk");
    assert_eq!(path_row(db, "mp2").await.project_id, "mk");
    assert_eq!(task_row(db, "mt1").await.project_id.as_deref(), Some("mk"));
    assert_eq!(repo_row(db, "mr1").await.project_id, "mk");
    assert_eq!(outcome.keeper.paths.len(), 3);
}

// ---------------------------------------------------------------------------
// 5. Split moves only selected items, keeps every other field, fixes primary
// ---------------------------------------------------------------------------

#[tokio::test]
async fn split_moves_only_selected_items_and_preserves_other_fields() {
    let harness = test_db().await;
    let db = &harness.database;
    for id in ["ss", "st", "so"] {
        seed_project(db, id).await;
    }
    seed_path(db, "p1", "ss", "h-p1", true, 10, None).await;
    seed_path(db, "p2", "ss", "h-p2", false, 20, None).await;
    seed_path(db, "tp1", "st", "h-tp1", true, 50, None).await;
    seed_path(db, "op1", "so", "h-op1", true, 60, None).await;
    seed_snapshot(db, "p1").await;
    seed_cursor(db, "p1").await;
    seed_anchor(db, "p1").await;

    seed_repo(
        db,
        "r1",
        "ss",
        "NETWORK",
        "github.com/acme/one",
        "local",
        None,
        None,
    )
    .await;
    seed_repo(db, "r2", "ss", "LOCAL", "C:/repos/two", "local", None, None).await;
    seed_repo(
        db,
        "tr1",
        "st",
        "LOCAL",
        "C:/repos/target",
        "local",
        None,
        None,
    )
    .await;
    seed_repo(
        db,
        "or1",
        "so",
        "LOCAL",
        "C:/repos/other",
        "local",
        None,
        None,
    )
    .await;

    seed_task(
        db,
        "t_todo",
        "ss",
        "TODO",
        Some("HIGH"),
        Some("2026-12-31"),
        None,
        None,
        111,
    )
    .await;
    seed_task(
        db,
        "t_done",
        "ss",
        "DONE",
        Some("MEDIUM"),
        None,
        Some(777),
        None,
        222,
    )
    .await;
    seed_task(
        db,
        "t_deleted",
        "ss",
        "CANCELLED",
        None,
        None,
        None,
        Some(333),
        334,
    )
    .await;
    seed_task(
        db,
        "t_keep",
        "ss",
        "IN_PROGRESS",
        Some("LOW"),
        None,
        None,
        None,
        444,
    )
    .await;
    seed_task(db, "tt1", "st", "TODO", None, None, None, None, 555).await;
    seed_task(db, "ot1", "so", "TODO", None, None, None, None, 666).await;

    seed_event(db, "e1", "ss", "TASK", "TASK_CREATED", Some(T0)).await;
    seed_event(db, "e2", "ss", "GIT", "GIT_COMMIT_OBSERVED", None).await;
    seed_event(db, "e3", "st", "TASK", "TASK_CREATED", Some(T0)).await;
    seed_event(db, "e4", "so", "TASK", "TASK_CREATED", Some(T0)).await;

    let before_events = dump_table(db, "activity_events").await;
    let before_snapshots = dump_table(db, "project_path_git_snapshots").await;
    let before_cursors = dump_table(db, "project_path_git_commit_cursors").await;
    let before_anchors = dump_table(db, "project_path_git_commit_baseline_anchors").await;
    let before_t_done = task_row(db, "t_done").await;
    let before_t_deleted = task_row(db, "t_deleted").await;
    let before_t_todo = task_row(db, "t_todo").await;
    let before_t_keep = task_row(db, "t_keep").await;
    let before_r1 = repo_row(db, "r1").await;
    let before_r2 = repo_row(db, "r2").await;
    let before_tr1 = repo_row(db, "tr1").await;
    let before_p2 = path_row(db, "p2").await;
    let before_tp1 = path_row(db, "tp1").await;
    let before_other = project_row(db, "so").await;

    let outcome: ProjectSplitOutcome = split_project(
        db,
        "ss",
        "st",
        &ids(&["p1"]),
        &ids(&["r1"]),
        &ids(&["t_done", "t_deleted"]),
        NOW,
    )
    .await
    .unwrap();
    assert_eq!(outcome.moved_paths, 1);
    assert_eq!(outcome.moved_repos, 1);
    assert_eq!(outcome.moved_tasks, 2);

    // Source and target projects are refreshed and touched.
    let source = project_row(db, "ss").await;
    assert_eq!(source.status, "ACTIVE");
    assert_eq!(source.merged_into_project_id, None);
    assert_eq!(source.updated_at, NOW);
    let target = project_row(db, "st").await;
    assert_eq!(target.status, "ACTIVE");
    assert_eq!(target.merged_into_project_id, None);
    assert_eq!(target.updated_at, NOW);
    assert_eq!(project_row(db, "so").await, before_other);
    assert_eq!(outcome.source.id, "ss");
    assert_eq!(outcome.source.updated_at, NOW);
    assert_eq!(outcome.target.id, "st");
    assert_eq!(outcome.target.updated_at, NOW);

    // Paths: only p1 moved, target keeps its own primary, source promotes p2.
    assert_eq!(
        path_ids(std::slice::from_ref(&outcome.source), "ss"),
        vec!["p2"]
    );
    assert_eq!(
        path_ids(std::slice::from_ref(&outcome.target), "st"),
        vec!["p1", "tp1"]
    );
    let moved_path = path_row(db, "p1").await;
    assert_eq!(moved_path.project_id, "st");
    assert_eq!(moved_path.is_primary, 0);
    assert_eq!(moved_path.removed_at, None);
    let promoted = path_row(db, "p2").await;
    assert_eq!(promoted.project_id, "ss");
    assert_eq!(promoted.is_primary, 1);
    let mut expected_p2 = before_p2.clone();
    expected_p2.is_primary = 1;
    assert_eq!(promoted, expected_p2);
    let tp1 = path_row(db, "tp1").await;
    assert_eq!(tp1, before_tp1);
    assert_eq!(tp1.is_primary, 1);
    assert_eq!(
        scalar_count(
            db,
            "SELECT COUNT(*) FROM project_paths WHERE project_id='ss' AND removed_at IS NULL AND is_primary=1"
        )
        .await,
        1
    );
    assert_eq!(
        scalar_count(
            db,
            "SELECT COUNT(*) FROM project_paths WHERE project_id='st' AND removed_at IS NULL AND is_primary=1"
        )
        .await,
        1
    );
    assert_eq!(
        dump_table(db, "project_path_git_snapshots").await,
        before_snapshots
    );
    assert_eq!(
        dump_table(db, "project_path_git_commit_cursors").await,
        before_cursors
    );
    assert_eq!(
        dump_table(db, "project_path_git_commit_baseline_anchors").await,
        before_anchors
    );

    // Repos: selected repo moved with all fields except project_id/updated_at; r2 untouched.
    assert_eq!(
        repo_ids(std::slice::from_ref(&outcome.source), "ss"),
        vec!["r2"]
    );
    assert_eq!(
        repo_ids(std::slice::from_ref(&outcome.target), "st"),
        vec!["r1", "tr1"]
    );
    let moved_repo = repo_row(db, "r1").await;
    let mut expected_r1 = before_r1.clone();
    expected_r1.project_id = "st".to_string();
    expected_r1.updated_at = NOW;
    assert_eq!(moved_repo, expected_r1);
    assert_eq!(repo_row(db, "r2").await, before_r2);
    assert_eq!(repo_row(db, "tr1").await, before_tr1);

    // Tasks: selected tasks changed ONLY project_id (no status/completion/deletion/updated_at).
    let t_done = task_row(db, "t_done").await;
    let mut expected = before_t_done.clone();
    expected.project_id = Some("st".to_string());
    assert_eq!(t_done, expected);
    assert_eq!(t_done.status, "DONE");
    assert_eq!(t_done.completed_at, Some(777));
    assert_eq!(t_done.updated_at, 222);
    let t_deleted = task_row(db, "t_deleted").await;
    let mut expected = before_t_deleted.clone();
    expected.project_id = Some("st".to_string());
    assert_eq!(t_deleted, expected);
    assert_eq!(t_deleted.deleted_at, Some(333));
    assert_eq!(t_deleted.updated_at, 334);
    assert_eq!(task_row(db, "t_todo").await, before_t_todo);
    assert_eq!(task_row(db, "t_keep").await, before_t_keep);
    assert_eq!(
        scalar_count(db, "SELECT COUNT(*) FROM tasks WHERE project_id='ss'").await,
        2
    );
    assert_eq!(
        scalar_count(db, "SELECT COUNT(*) FROM tasks WHERE project_id='st'").await,
        3
    );
    assert_eq!(
        scalar_count(db, "SELECT COUNT(*) FROM tasks WHERE project_id='so'").await,
        1
    );

    // Activity is not rewritten or extended.
    assert_eq!(dump_table(db, "activity_events").await, before_events);
}

// ---------------------------------------------------------------------------
// 6. Split back into an alias reactivates it; invalid targets/sources/guards
// ---------------------------------------------------------------------------

#[tokio::test]
async fn split_to_alias_reactivates_it_and_respects_aliases() {
    let harness = test_db().await;
    let db = &harness.database;
    for id in ["a", "b", "c", "d", "x"] {
        seed_project(db, id).await;
    }
    seed_archived(db, "e").await;
    seed_alias(db, "f", "d").await;

    seed_path(db, "xp1", "x", "x1", true, 5, None).await;
    seed_task(db, "xt1", "x", "TODO", None, None, None, None, 100).await;

    seed_path(db, "ap1", "a", "a1", true, 20, None).await;
    seed_path(db, "ap2", "a", "a2", false, 30, None).await;
    seed_repo(
        db,
        "ar1",
        "a",
        "NETWORK",
        "github.com/acme/a1",
        "local",
        None,
        None,
    )
    .await;
    seed_repo(
        db,
        "ar2",
        "a",
        "NETWORK",
        "github.com/acme/a2",
        "local",
        None,
        None,
    )
    .await;
    seed_task(db, "at1", "a", "TODO", Some("HIGH"), None, None, None, 101).await;
    seed_task(db, "at2", "a", "DONE", None, None, Some(202), None, 102).await;

    seed_path(db, "bp1", "b", "b1", true, 10, None).await;
    seed_path(db, "bp2", "b", "b2", false, 15, None).await;
    seed_repo(db, "br1", "b", "LOCAL", "C:/repos/b", "local", None, None).await;
    seed_task(db, "bt1", "b", "TODO", None, None, None, None, 103).await;

    // X→A then A→B builds a two-level alias chain.
    merge_projects(db, "x", "a", NOW - 200).await.unwrap();
    merge_projects(db, "a", "b", NOW - 100).await.unwrap();
    assert_eq!(resolve_project_root_id(db, "x").await.unwrap(), "b");
    assert_eq!(resolve_project_root_id(db, "a").await.unwrap(), "b");
    assert_eq!(project_row(db, "a").await.status, "ARCHIVED");
    assert_eq!(
        project_row(db, "a").await.merged_into_project_id.as_deref(),
        Some("b")
    );

    let at1_before = task_row(db, "at1").await;
    let ap1_before = path_row(db, "ap1").await;
    let ap2_before = path_row(db, "ap2").await;
    let ar2_before = repo_row(db, "ar2").await;
    assert_eq!(ap1_before.project_id, "b");

    let outcome = split_project(
        db,
        "b",
        "a",
        &ids(&["ap1"]),
        &ids(&["ar1"]),
        &ids(&["at1"]),
        NOW,
    )
    .await
    .unwrap();
    assert_eq!(outcome.moved_paths, 1);
    assert_eq!(outcome.moved_repos, 1);
    assert_eq!(outcome.moved_tasks, 1);

    // The alias is restored as an active root; the source stays active.
    let restored = project_row(db, "a").await;
    assert_eq!(restored.status, "ACTIVE");
    assert_eq!(restored.merged_into_project_id, None);
    assert_eq!(restored.updated_at, NOW);
    let source = project_row(db, "b").await;
    assert_eq!(source.status, "ACTIVE");
    assert_eq!(source.merged_into_project_id, None);
    assert_eq!(source.updated_at, NOW);
    assert_eq!(outcome.target.status.as_db_str(), "ACTIVE");
    assert_eq!(outcome.target.merged_into_project_id, None);
    assert_eq!(outcome.source.status.as_db_str(), "ACTIVE");

    // Selected items live on A; unselected items remain on B.
    assert_eq!(
        path_ids(std::slice::from_ref(&outcome.target), "a"),
        vec!["ap1"]
    );
    assert!(
        outcome.target.paths[0].is_primary,
        "only path on A becomes primary"
    );
    assert_eq!(
        repo_ids(std::slice::from_ref(&outcome.target), "a"),
        vec!["ar1"]
    );
    assert_eq!(task_row(db, "at1").await.project_id.as_deref(), Some("a"));
    let mut expected_at1 = at1_before.clone();
    expected_at1.project_id = Some("a".to_string());
    assert_eq!(task_row(db, "at1").await, expected_at1);

    let mut b_paths = path_ids(std::slice::from_ref(&outcome.source), "b");
    b_paths.sort();
    assert_eq!(b_paths, vec!["ap2", "bp1", "bp2", "xp1"]);
    assert_eq!(path_row(db, "bp1").await.is_primary, 1);
    let mut expected_ap2 = ap2_before.clone();
    expected_ap2.is_primary = 0;
    assert_eq!(path_row(db, "ap2").await, expected_ap2);
    assert_eq!(
        repo_ids(std::slice::from_ref(&outcome.source), "b"),
        vec!["ar2", "br1"]
    );
    assert_eq!(task_row(db, "at2").await.project_id.as_deref(), Some("b"));
    assert_eq!(task_row(db, "bt1").await.project_id.as_deref(), Some("b"));
    assert_eq!(task_row(db, "xt1").await.project_id.as_deref(), Some("b"));
    assert_eq!(
        scalar_count(
            db,
            "SELECT COUNT(*) FROM project_paths WHERE project_id='b' AND removed_at IS NULL AND is_primary=1"
        )
        .await,
        1
    );
    assert_eq!(
        scalar_count(
            db,
            "SELECT COUNT(*) FROM project_paths WHERE project_id='a' AND removed_at IS NULL AND is_primary=1"
        )
        .await,
        1
    );

    // The alias below A now resolves to the reactivated A.
    assert_eq!(resolve_project_root_id(db, "x").await.unwrap(), "a");
    assert_eq!(resolve_project_root_id(db, "a").await.unwrap(), "a");
    assert_eq!(resolve_project_root_id(db, "b").await.unwrap(), "b");

    let before = dump_state(db).await;
    assert_code(
        split_project(db, "b", "b", &ids(&["ap2"]), &[], &[], NOW + 1).await,
        "project-split-self",
    );
    assert_code(
        split_project(db, "b", "a", &[], &[], &[], NOW + 1).await,
        "project-split-empty",
    );
    assert_code(
        split_project(db, "ghost", "a", &ids(&["ap2"]), &[], &[], NOW + 1).await,
        "project-not-found",
    );
    assert_code(
        split_project(db, "b", "ghost", &ids(&["ap2"]), &[], &[], NOW + 1).await,
        "project-not-found",
    );
    // Archived source (root or alias) is not an allowed split source.
    assert_code(
        split_project(db, "x", "c", &ids(&["ap2"]), &[], &[], NOW + 1).await,
        "project-split-source-not-active",
    );
    assert_code(
        split_project(db, "e", "c", &ids(&["ap2"]), &[], &[], NOW + 1).await,
        "project-split-source-not-active",
    );
    // Manually archived non-alias target is not allowed.
    assert_code(
        split_project(db, "b", "e", &ids(&["ap2"]), &[], &[], NOW + 1).await,
        "project-split-target-not-allowed",
    );
    // Alias from another tree (F→D) is not allowed.
    assert_code(
        split_project(db, "b", "f", &ids(&["ap2"]), &[], &[], NOW + 1).await,
        "project-split-target-not-allowed",
    );
    assert_eq!(
        dump_state(db).await,
        before,
        "rejected splits must not write"
    );

    // Repeated ids are deduplicated: moving ap2 twice moves it once and counts once.
    let outcome = split_project(
        db,
        "b",
        "c",
        &ids(&["ap2", "ap2"]),
        &ids(&["ar2", "ar2"]),
        &[],
        NOW + 2,
    )
    .await
    .unwrap();
    assert_eq!(outcome.moved_paths, 1);
    assert_eq!(outcome.moved_repos, 1);
    assert_eq!(outcome.moved_tasks, 0);
    assert_eq!(path_row(db, "ap2").await.project_id, "c");
    assert_eq!(
        path_row(db, "ap2").await.is_primary,
        1,
        "C's only path becomes primary"
    );
    assert_eq!(repo_row(db, "ar2").await.project_id, "c");
    assert_eq!(repo_row(db, "ar2").await.updated_at, NOW + 2);
    assert!(ar2_before.removed_at.is_none());
}

// ---------------------------------------------------------------------------
// 7. Split validation, conflicts and atomic rollback on an injected DB error
// ---------------------------------------------------------------------------

#[tokio::test]
async fn split_validation_conflicts_and_atomic_rollback() {
    let harness = test_db().await;
    let db = &harness.database;
    for id in ["vs", "vt", "vo"] {
        seed_project(db, id).await;
    }
    seed_path(db, "vp1", "vs", "vh1", true, 10, None).await;
    seed_path(db, "vp2", "vs", "vh2", false, 20, None).await;
    seed_path(db, "vp_removed", "vs", "vh3", false, 5, Some(T0)).await;
    seed_path(db, "vtp1", "vt", "th1", true, 50, None).await;
    // target has a REMOVED row with the same hash as vp2: still a conflict.
    seed_path(db, "vtp_removed", "vt", "vh2", false, 40, Some(T0)).await;
    seed_path(db, "vop1", "vo", "oh1", true, 60, None).await;

    seed_repo(
        db,
        "vr1",
        "vs",
        "NETWORK",
        "github.com/acme/one",
        "github",
        Some("gh-v1"),
        None,
    )
    .await;
    seed_repo(
        db,
        "vr2",
        "vs",
        "NETWORK",
        "github.com/acme/two",
        "local",
        None,
        None,
    )
    .await;
    seed_repo(
        db,
        "vr_removed",
        "vs",
        "LOCAL",
        "C:/repos/removed",
        "local",
        None,
        Some(T0),
    )
    .await;
    seed_repo(
        db,
        "vtr1",
        "vt",
        "LOCAL",
        "C:/repos/target",
        "local",
        None,
        None,
    )
    .await;
    seed_repo(
        db,
        "vtr_conflict",
        "vt",
        "NETWORK",
        "github.com/acme/two",
        "local",
        None,
        None,
    )
    .await;
    // A REMOVED target row with vr1's locator must NOT block the move.
    seed_repo(
        db,
        "vtr_removed",
        "vt",
        "NETWORK",
        "github.com/acme/one",
        "local",
        None,
        Some(T0),
    )
    .await;
    seed_repo(
        db,
        "vor1",
        "vo",
        "LOCAL",
        "C:/repos/other",
        "local",
        None,
        None,
    )
    .await;

    seed_task(
        db,
        "vt1",
        "vs",
        "TODO",
        Some("HIGH"),
        Some("2026-12-30"),
        None,
        None,
        111,
    )
    .await;
    seed_task(
        db,
        "vt_done",
        "vs",
        "DONE",
        None,
        None,
        Some(222),
        Some(333),
        444,
    )
    .await;
    seed_task(db, "vtt1", "vt", "TODO", None, None, None, None, 555).await;
    seed_task(db, "vot1", "vo", "TODO", None, None, None, None, 666).await;
    seed_event(db, "ve1", "vs", "TASK", "TASK_CREATED", Some(T0)).await;
    seed_event(db, "ve2", "vt", "GIT", "GIT_COMMIT_OBSERVED", None).await;

    let before = dump_state(db).await;
    let before_events = dump_table(db, "activity_events").await;
    let before_vt1 = task_row(db, "vt1").await;
    let before_vt_done = task_row(db, "vt_done").await;
    let before_vr1 = repo_row(db, "vr1").await;

    // Ids not belonging to the source (or soft-removed) fail the whole selection.
    assert_code(
        split_project(db, "vs", "vt", &ids(&["vp1", "vp_removed"]), &[], &[], NOW).await,
        "project-split-path-not-found",
    );
    assert_code(
        split_project(db, "vs", "vt", &ids(&["vtp1"]), &[], &[], NOW).await,
        "project-split-path-not-found",
    );
    assert_code(
        split_project(db, "vs", "vt", &[], &ids(&["vr1", "vr_removed"]), &[], NOW).await,
        "project-split-repo-not-found",
    );
    assert_code(
        split_project(db, "vs", "vt", &[], &ids(&["vtr1"]), &[], NOW).await,
        "project-split-repo-not-found",
    );
    assert_code(
        split_project(db, "vs", "vt", &[], &[], &ids(&["vt1", "vot1"]), NOW).await,
        "project-split-task-not-found",
    );
    assert_code(
        split_project(db, "vs", "vt", &[], &[], &ids(&["ghost"]), NOW).await,
        "project-split-task-not-found",
    );
    assert_eq!(
        dump_state(db).await,
        before,
        "not-found batches must not write"
    );

    // Conflicts: any matching target row (even removed) blocks the path; a matching
    // active target repo blocks the repo. The whole batch is rejected.
    assert_code(
        split_project(db, "vs", "vt", &ids(&["vp1", "vp2"]), &[], &[], NOW).await,
        "project-split-path-conflict",
    );
    assert_code(
        split_project(db, "vs", "vt", &[], &ids(&["vr1", "vr2"]), &[], NOW).await,
        "project-split-repo-conflict",
    );
    assert_eq!(
        dump_state(db).await,
        before,
        "conflicting batches must not write"
    );

    // Trigger failure on the task update happens after the path and repo writes.
    sqlx::query(
        "CREATE TRIGGER fail_split_task BEFORE UPDATE OF project_id ON tasks \
         WHEN NEW.id = 'vt1' BEGIN SELECT RAISE(ABORT, 'injected split failure'); END",
    )
    .execute(db.pool())
    .await
    .unwrap();
    assert_code(
        split_project(
            db,
            "vs",
            "vt",
            &ids(&["vp1"]),
            &ids(&["vr1"]),
            &ids(&["vt1"]),
            NOW,
        )
        .await,
        "database-error",
    );
    assert_eq!(
        dump_state(db).await,
        before,
        "a failing split must roll back paths, repos, primaries, tasks and project rows"
    );

    sqlx::query("DROP TRIGGER fail_split_task")
        .execute(db.pool())
        .await
        .unwrap();
    let outcome = split_project(
        db,
        "vs",
        "vt",
        &ids(&["vp1"]),
        &ids(&["vr1"]),
        &ids(&["vt1"]),
        NOW,
    )
    .await
    .unwrap();
    assert_eq!(outcome.moved_paths, 1);
    assert_eq!(outcome.moved_repos, 1);
    assert_eq!(outcome.moved_tasks, 1);

    let vp1 = path_row(db, "vp1").await;
    assert_eq!(vp1.project_id, "vt");
    assert_eq!(vp1.is_primary, 0);
    let vp2 = path_row(db, "vp2").await;
    assert_eq!(vp2.project_id, "vs");
    assert_eq!(
        vp2.is_primary, 1,
        "the earliest remaining source path becomes primary"
    );
    assert_eq!(path_row(db, "vtp1").await.is_primary, 1);
    assert_eq!(path_row(db, "vtp_removed").await.project_id, "vt");
    assert_eq!(path_row(db, "vtp_removed").await.removed_at, Some(T0));

    // vr1 moved despite target's removed row with the same locator.
    let vr1 = repo_row(db, "vr1").await;
    let mut expected_vr1 = before_vr1.clone();
    expected_vr1.project_id = "vt".to_string();
    expected_vr1.updated_at = NOW;
    assert_eq!(vr1, expected_vr1);
    assert_eq!(repo_row(db, "vr2").await.project_id, "vs");
    assert_eq!(repo_row(db, "vr2").await.updated_at, 100);

    let vt1 = task_row(db, "vt1").await;
    let mut expected_vt1 = before_vt1.clone();
    expected_vt1.project_id = Some("vt".to_string());
    assert_eq!(vt1, expected_vt1);
    assert_eq!(task_row(db, "vt_done").await, before_vt_done);
    assert_eq!(task_row(db, "vtt1").await.project_id.as_deref(), Some("vt"));
    assert_eq!(task_row(db, "vot1").await.project_id.as_deref(), Some("vo"));

    let source = project_row(db, "vs").await;
    assert_eq!(source.status, "ACTIVE");
    assert_eq!(source.updated_at, NOW);
    let target = project_row(db, "vt").await;
    assert_eq!(target.status, "ACTIVE");
    assert_eq!(target.updated_at, NOW);
    assert_eq!(dump_table(db, "activity_events").await, before_events);
}

// ---------------------------------------------------------------------------
// 8. Resolver guards (missing/dangling/cycle) and the Project JSON read contract
// ---------------------------------------------------------------------------

#[tokio::test]
async fn resolve_and_read_model_contract() {
    let harness = test_db().await;
    let db = &harness.database;
    seed_project(db, "root").await;
    seed_project(db, "other").await;
    seed_alias(db, "alias", "root").await;
    seed_path(db, "root_path", "root", "rh1", true, 10, None).await;

    assert_eq!(resolve_project_root_id(db, "root").await.unwrap(), "root");
    assert_eq!(resolve_project_root_id(db, "alias").await.unwrap(), "root");
    let error = resolve_project_root_id(db, "ghost").await.unwrap_err();
    assert_eq!(error.code, "project-not-found");

    // Unknown target after a valid first hop is reported as a broken chain.
    seed_project(db, "dangling").await;
    let mut connection = db.pool().acquire().await.unwrap();
    sqlx::query("PRAGMA foreign_keys = OFF")
        .execute(&mut *connection)
        .await
        .unwrap();
    sqlx::query(
        "UPDATE projects SET status = 'ARCHIVED', merged_into_project_id = 'ghost' WHERE id = 'dangling'",
    )
    .execute(&mut *connection)
    .await
    .unwrap();
    sqlx::query("PRAGMA foreign_keys = ON")
        .execute(&mut *connection)
        .await
        .unwrap();
    drop(connection);
    let error = resolve_project_root_id(db, "dangling").await.unwrap_err();
    assert_eq!(error.code, "project-alias-invalid");
    assert_eq!(error.message, "Project 别名链损坏或指向不存在的 Project。");

    // Two aliases pointing at each other must terminate with a cycle error.
    seed_project(db, "cyc_a").await;
    seed_project(db, "cyc_b").await;
    sqlx::query(
        "UPDATE projects SET status = 'ARCHIVED', merged_into_project_id = 'cyc_b' WHERE id = 'cyc_a'",
    )
    .execute(db.pool())
    .await
    .unwrap();
    sqlx::query(
        "UPDATE projects SET status = 'ARCHIVED', merged_into_project_id = 'cyc_a' WHERE id = 'cyc_b'",
    )
    .execute(db.pool())
    .await
    .unwrap();
    for id in ["cyc_a", "cyc_b"] {
        let error = resolve_project_root_id(db, id).await.unwrap_err();
        assert_eq!(error.code, "project-alias-cycle");
        assert_eq!(error.message, "Project 别名链存在循环。");
    }
    // Split never panics on a cyclic target: it reports the alias cycle itself.
    assert_code(
        split_project(db, "root", "cyc_a", &ids(&["root_path"]), &[], &[], NOW).await,
        "project-alias-cycle",
    );

    // Read-model JSON contract: direct pointer, camelCase, archived and active both listed.
    let listed = list_projects(db).await.unwrap();
    let listed_ids: HashSet<&str> = listed.iter().map(|project| project.id.as_str()).collect();
    for id in ["root", "other", "alias", "dangling", "cyc_a", "cyc_b"] {
        assert!(listed_ids.contains(id), "list_projects must include {id}");
    }
    let json_value = serde_json::to_value(&listed).unwrap();
    let array = json_value.as_array().unwrap();
    let root_json = array
        .iter()
        .find(|item| item["id"] == json!("root"))
        .unwrap();
    let alias_json = array
        .iter()
        .find(|item| item["id"] == json!("alias"))
        .unwrap();
    let other_json = array
        .iter()
        .find(|item| item["id"] == json!("other"))
        .unwrap();

    for key in [
        "id",
        "name",
        "description",
        "status",
        "mergedIntoProjectId",
        "createdAt",
        "updatedAt",
        "paths",
        "repos",
        "repoCandidates",
    ] {
        assert!(root_json.get(key).is_some(), "root JSON missing key {key}");
    }
    assert_eq!(root_json["status"], json!("active"));
    assert_eq!(root_json["mergedIntoProjectId"], Value::Null);
    assert_eq!(root_json["paths"][0]["id"], json!("root_path"));
    assert!(root_json["paths"][0].get("isPrimary").is_some());
    assert_eq!(alias_json["status"], json!("archived"));
    assert_eq!(alias_json["mergedIntoProjectId"], json!("root"));
    assert!(alias_json["paths"].as_array().unwrap().is_empty());
    assert!(alias_json["repos"].as_array().unwrap().is_empty());
    assert_eq!(other_json["status"], json!("active"));
    assert_eq!(other_json["mergedIntoProjectId"], Value::Null);

    let fetched_alias = get_project(db, "alias").await.unwrap();
    assert_eq!(
        fetched_alias.merged_into_project_id.as_deref(),
        Some("root")
    );

    // Ordinary archive/restore of a non-alias root still works; the alias still resolves
    // to its (archived) root, and restoring the root clears the archive intent again.
    let archived_root = set_project_archived(db, "root", true, NOW).await.unwrap();
    assert_eq!(archived_root.status.as_db_str(), "ARCHIVED");
    assert_eq!(archived_root.merged_into_project_id, None);
    assert_eq!(archived_root.updated_at, NOW);
    assert_eq!(resolve_project_root_id(db, "alias").await.unwrap(), "root");
    let restored_root = set_project_archived(db, "root", false, NOW + 1)
        .await
        .unwrap();
    assert_eq!(restored_root.status.as_db_str(), "ACTIVE");
    assert_eq!(restored_root.updated_at, NOW + 1);
    let error = set_project_archived(db, "alias", false, NOW + 1)
        .await
        .unwrap_err();
    assert_eq!(error.code, "project-merged-alias");
}
