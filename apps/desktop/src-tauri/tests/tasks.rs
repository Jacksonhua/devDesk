//! Real temp-SQLite integration tests for the 0006 Task kanban slice.
//!
//! Every test opens a fresh SQLite database under a `tempdir`; no test touches the real
//! application data directory, the network, a Git working copy or any external system.

use std::borrow::Cow;
use std::collections::HashSet;
use std::fs;
use std::path::Path;

use devdesk_lib::activity::list_visible_activity_events;
use devdesk_lib::application::{inspect_health, list_persistence_checks};
use devdesk_lib::database::{database_file, initialize_database, Database};
use devdesk_lib::domain::{ActivityEvent, HealthState, Task, TaskError, TaskPriority, TaskStatus};
use devdesk_lib::projects::list_projects;
use devdesk_lib::tasks::{
    create_task, delete_task, list_deleted_tasks, list_tasks, restore_task, set_task_status,
    update_task,
};
use serde_json::{json, Value};
use sqlx::migrate::Migrator;
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use sqlx::Row;
use tempfile::tempdir;
use uuid::Uuid;

const T0: i64 = 1_797_610_000_000;

async fn open_db(app_data: &Path) -> Database {
    initialize_database(app_data)
        .await
        .expect("database initializes")
}

async fn insert_project(database: &Database, id: &str, name: &str, status: &str) {
    sqlx::query(
        "INSERT INTO projects \
         (id, name, description, status, merged_into_project_id, created_at, updated_at) \
         VALUES (?, ?, NULL, ?, NULL, 100, 100)",
    )
    .bind(id)
    .bind(name)
    .bind(status)
    .execute(database.pool())
    .await
    .unwrap();
}

async fn count(database: &Database, table: &str) -> i64 {
    let sql = format!("SELECT COUNT(*) FROM {table}");
    sqlx::query_scalar(&sql)
        .fetch_one(database.pool())
        .await
        .unwrap()
}

/// Raw read-model fixture for order tests that need exact controlled ids / created_at ties.
/// It intentionally bypasses the service and writes no ActivityEvent: these rows only exercise
/// `list_tasks` ordering and persistence, which are pure reads.
async fn insert_raw_backlog_task(
    database: &Database,
    id: &str,
    title: &str,
    priority: Option<&str>,
    due_date: Option<&str>,
    created_at: i64,
) {
    sqlx::query(
        "INSERT INTO tasks \
         (id, title, description, status, priority, due_date, project_id, \
          created_at, updated_at, completed_at, deleted_at) \
         VALUES (?, ?, NULL, 'BACKLOG', ?, ?, NULL, ?, ?, NULL, NULL)",
    )
    .bind(id)
    .bind(title)
    .bind(priority)
    .bind(due_date)
    .bind(created_at)
    .bind(created_at)
    .execute(database.pool())
    .await
    .unwrap();
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct EventRow {
    id: String,
    project_id: Option<String>,
    source_type: String,
    source_id: String,
    event_type: String,
    title: String,
    description: Option<String>,
    payload_json: Option<String>,
    occurred_at: Option<i64>,
    collected_at: i64,
    time_source: Option<String>,
    is_backfilled: i64,
    dedupe_key: Option<String>,
}

impl EventRow {
    fn payload(&self) -> Value {
        serde_json::from_str(
            self.payload_json
                .as_deref()
                .expect("task events carry controlled payload JSON"),
        )
        .expect("payload is valid JSON")
    }
}

async fn events(database: &Database) -> Vec<EventRow> {
    let rows = sqlx::query(
        "SELECT id, project_id, source_type, source_id, event_type, title, description, \
         payload_json, occurred_at, collected_at, time_source, is_backfilled, dedupe_key \
         FROM activity_events ORDER BY rowid ASC",
    )
    .fetch_all(database.pool())
    .await
    .unwrap();
    rows.iter()
        .map(|row| EventRow {
            id: row.try_get("id").unwrap(),
            project_id: row.try_get("project_id").unwrap(),
            source_type: row.try_get("source_type").unwrap(),
            source_id: row.try_get("source_id").unwrap(),
            event_type: row.try_get("event_type").unwrap(),
            title: row.try_get("title").unwrap(),
            description: row.try_get("description").unwrap(),
            payload_json: row.try_get("payload_json").unwrap(),
            occurred_at: row.try_get("occurred_at").unwrap(),
            collected_at: row.try_get("collected_at").unwrap(),
            time_source: row.try_get("time_source").unwrap(),
            is_backfilled: row.try_get("is_backfilled").unwrap(),
            dedupe_key: row.try_get("dedupe_key").unwrap(),
        })
        .collect()
}

async fn task_events(database: &Database, task_id: &str) -> Vec<EventRow> {
    events(database)
        .await
        .into_iter()
        .filter(|event| event.source_id == task_id)
        .collect()
}

fn assert_task_event_envelope(event: &EventRow, task: &Task, expected_type: &str, now: i64) {
    assert!(
        Uuid::parse_str(&event.id).is_ok(),
        "event id is a UUID: {}",
        event.id
    );
    assert_ne!(event.id, task.id);
    assert_eq!(event.source_type, "TASK");
    assert_eq!(event.source_id, task.id);
    assert_eq!(event.event_type, expected_type);
    assert_eq!(event.description, None);
    assert_eq!(event.occurred_at, Some(now));
    assert_eq!(event.collected_at, now);
    assert_eq!(event.time_source.as_deref(), Some("user_operation"));
    assert_eq!(event.is_backfilled, 0);
    let dedupe_key = event
        .dedupe_key
        .as_deref()
        .expect("task events always carry a dedupe key");
    assert!(!dedupe_key.is_empty());
}

async fn install_activity_failure_trigger(database: &Database) {
    sqlx::query(
        "CREATE TRIGGER fail_activity_insert \
         BEFORE INSERT ON activity_events \
         BEGIN \
           SELECT RAISE(ABORT, 'injected activity failure'); \
         END",
    )
    .execute(database.pool())
    .await
    .expect("test-only failure trigger installs");
}

async fn drop_activity_failure_trigger(database: &Database) {
    sqlx::query("DROP TRIGGER fail_activity_insert")
        .execute(database.pool())
        .await
        .expect("test-only failure trigger drops");
}

/// Complete raw row snapshot used to prove logical delete / restore preserve every stored
/// field (and that rollbacks and no-ops leave the row byte-for-byte unchanged).
#[derive(Debug, Clone, PartialEq, Eq)]
struct RawTaskRow {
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

async fn raw_task_row(database: &Database, task_id: &str) -> RawTaskRow {
    let row = sqlx::query(
        "SELECT id, title, description, status, priority, due_date, project_id, \
         created_at, updated_at, completed_at, deleted_at \
         FROM tasks WHERE id = ?",
    )
    .bind(task_id)
    .fetch_one(database.pool())
    .await
    .unwrap();
    RawTaskRow {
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

/// Raw ActivityEvent fixture for the generic visible-event read tests (non-TASK sources,
/// unknown occurrence times and orphan TASK rows). No Task service involved.
#[allow(clippy::too_many_arguments)]
async fn insert_raw_activity(
    database: &Database,
    id: &str,
    project_id: Option<&str>,
    source_type: &str,
    source_id: &str,
    event_type: &str,
    title: &str,
    occurred_at: Option<i64>,
    collected_at: i64,
) {
    sqlx::query(
        "INSERT INTO activity_events \
         (id, project_id, source_type, source_id, event_type, title, description, payload_json, \
          occurred_at, collected_at, time_source, is_backfilled, dedupe_key) \
         VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, NULL, 0, NULL)",
    )
    .bind(id)
    .bind(project_id)
    .bind(source_type)
    .bind(source_id)
    .bind(event_type)
    .bind(title)
    .bind(occurred_at)
    .bind(collected_at)
    .execute(database.pool())
    .await
    .unwrap();
}

fn event_types(rows: &[EventRow]) -> Vec<&str> {
    rows.iter().map(|event| event.event_type.as_str()).collect()
}

#[tokio::test]
async fn create_task_starts_in_backlog_with_unset_priority_and_due_date_and_writes_one_created_event(
) {
    let tmp = tempdir().unwrap();
    let database = open_db(tmp.path()).await;

    let task = create_task(
        &database,
        "  Ship the kanban  ",
        Some("  \n  "),
        None,
        None,
        None,
        T0,
    )
    .await
    .unwrap();
    assert!(Uuid::parse_str(&task.id).is_ok());
    assert_eq!(task.title, "Ship the kanban");
    assert_eq!(
        task.description, None,
        "whitespace-only description is unset"
    );
    assert_eq!(task.status, TaskStatus::Backlog);
    assert_eq!(task.priority, None);
    assert_eq!(task.due_date, None);
    assert_eq!(task.project_id, None);
    assert_eq!(task.created_at, T0);
    assert_eq!(task.updated_at, T0);
    assert_eq!(task.completed_at, None);

    assert_eq!(list_tasks(&database).await.unwrap(), vec![task.clone()]);
    let stored = sqlx::query(
        "SELECT status, priority, due_date, project_id, completed_at, deleted_at \
         FROM tasks WHERE id = ?",
    )
    .bind(&task.id)
    .fetch_one(database.pool())
    .await
    .unwrap();
    assert_eq!(stored.try_get::<String, _>("status").unwrap(), "BACKLOG");
    assert_eq!(
        stored.try_get::<Option<String>, _>("priority").unwrap(),
        None
    );
    assert_eq!(
        stored.try_get::<Option<String>, _>("due_date").unwrap(),
        None
    );
    assert_eq!(
        stored.try_get::<Option<String>, _>("project_id").unwrap(),
        None
    );
    assert_eq!(
        stored.try_get::<Option<i64>, _>("completed_at").unwrap(),
        None
    );
    assert_eq!(
        stored.try_get::<Option<i64>, _>("deleted_at").unwrap(),
        None
    );

    let recorded = events(&database).await;
    assert_eq!(recorded.len(), 1, "create writes exactly one ActivityEvent");
    let event = &recorded[0];
    assert_task_event_envelope(event, &task, "TASK_CREATED", T0);
    assert_eq!(event.project_id, None);
    assert_eq!(event.title, "Ship the kanban");
    assert_eq!(event.payload(), json!({ "status": "BACKLOG" }));

    // Reading the board never derives or appends events; only the Task service writes them.
    let _ = list_tasks(&database).await.unwrap();
    let _ = list_tasks(&database).await.unwrap();
    assert_eq!(events(&database).await.len(), 1);
}

#[tokio::test]
async fn create_task_with_description_and_archived_project_records_current_attribution() {
    let tmp = tempdir().unwrap();
    let database = open_db(tmp.path()).await;
    insert_project(&database, "project-active", "Active project", "ACTIVE").await;
    insert_project(&database, "project-archived", "Old project", "ARCHIVED").await;

    let description = "Line one\nLine two  ";
    let task = create_task(
        &database,
        "Task in archived project",
        Some(description),
        Some("project-archived"),
        None,
        None,
        T0 + 5,
    )
    .await
    .unwrap();
    assert_eq!(task.project_id.as_deref(), Some("project-archived"));
    assert_eq!(task.description.as_deref(), Some(description));
    assert_eq!(task.status, TaskStatus::Backlog);

    let recorded = events(&database).await;
    assert_eq!(recorded.len(), 1);
    let event = &recorded[0];
    assert_task_event_envelope(event, &task, "TASK_CREATED", T0 + 5);
    // Archived is a Project intent, not a missing Project: it may be associated and the
    // event records the association that was current at operation time.
    assert_eq!(event.project_id.as_deref(), Some("project-archived"));
    assert_eq!(event.title, "Task in archived project");
}

#[tokio::test]
async fn create_task_rejects_blank_or_oversized_fields_without_writing_any_row() {
    let tmp = tempdir().unwrap();
    let database = open_db(tmp.path()).await;

    for blank in ["", "   ", "\t\n"] {
        let error: TaskError = create_task(&database, blank, None, None, None, None, T0)
            .await
            .unwrap_err();
        assert_eq!(error.code, "invalid-input");
    }
    let too_long_title = "x".repeat(201);
    let error = create_task(&database, &too_long_title, None, None, None, None, T0)
        .await
        .unwrap_err();
    assert_eq!(error.code, "invalid-input");
    assert_eq!(
        create_task(&database, &"界".repeat(201), None, None, None, None, T0)
            .await
            .unwrap_err()
            .code,
        "invalid-input",
        "the title limit counts characters, not bytes"
    );
    let too_long_description = "y".repeat(10_001);
    let error = create_task(
        &database,
        "Description too long",
        Some(&too_long_description),
        None,
        None,
        None,
        T0,
    )
    .await
    .unwrap_err();
    assert_eq!(error.code, "invalid-input");

    assert_eq!(count(&database, "tasks").await, 0);
    assert_eq!(count(&database, "activity_events").await, 0);

    // Exact limits are accepted; a multi-byte title at the character limit also fits.
    let at_limit = create_task(
        &database,
        &"界".repeat(200),
        Some(&"y".repeat(10_000)),
        None,
        None,
        None,
        T0,
    )
    .await
    .unwrap();
    assert_eq!(at_limit.title.chars().count(), 200);
    assert_eq!(
        at_limit.description.as_deref().unwrap().chars().count(),
        10_000
    );
    assert_eq!(count(&database, "tasks").await, 1);
    assert_eq!(count(&database, "activity_events").await, 1);
}

#[tokio::test]
async fn create_task_with_missing_project_fails_without_task_or_event() {
    let tmp = tempdir().unwrap();
    let database = open_db(tmp.path()).await;
    let missing = Uuid::new_v4().to_string();

    let error = create_task(
        &database,
        "Orphan task",
        None,
        Some(&missing),
        None,
        None,
        T0,
    )
    .await
    .unwrap_err();
    assert_eq!(error.code, "project-not-found");
    assert_eq!(count(&database, "tasks").await, 0);
    assert_eq!(count(&database, "activity_events").await, 0);
}

#[tokio::test]
async fn update_task_edits_fields_and_project_then_clears_project_without_fake_events() {
    let tmp = tempdir().unwrap();
    let database = open_db(tmp.path()).await;
    insert_project(&database, "project-a", "Project A", "ACTIVE").await;
    insert_project(&database, "project-b", "Project B", "ACTIVE").await;

    let task = create_task(
        &database,
        "Original",
        Some("First description"),
        Some("project-a"),
        None,
        None,
        T0,
    )
    .await
    .unwrap();
    assert_eq!(task.project_id.as_deref(), Some("project-a"));

    let edited = update_task(
        &database,
        &task.id,
        "  New title  ",
        Some("Second description"),
        Some("project-b"),
        None,
        None,
        T0 + 1,
    )
    .await
    .unwrap();
    assert_eq!(edited.id, task.id);
    assert_eq!(edited.title, "New title");
    assert_eq!(edited.description.as_deref(), Some("Second description"));
    assert_eq!(edited.project_id.as_deref(), Some("project-b"));
    assert_eq!(edited.status, TaskStatus::Backlog);
    assert_eq!(edited.priority, None);
    assert_eq!(edited.due_date, None);
    assert_eq!(edited.created_at, T0);
    assert_eq!(edited.updated_at, T0 + 1);
    assert_eq!(edited.completed_at, None);

    // Re-saving the exact same values is a no-op: updated_at does not move.
    let unchanged = update_task(
        &database,
        &task.id,
        "New title",
        Some("Second description"),
        Some("project-b"),
        None,
        None,
        T0 + 2,
    )
    .await
    .unwrap();
    assert_eq!(unchanged, edited);
    assert_eq!(unchanged.updated_at, T0 + 1);

    // Clearing the Project and clearing the description are both valid.
    let cleared = update_task(
        &database,
        &task.id,
        "New title",
        Some("   "),
        None,
        None,
        None,
        T0 + 3,
    )
    .await
    .unwrap();
    assert_eq!(cleared.project_id, None);
    assert_eq!(cleared.description, None);
    assert_eq!(cleared.updated_at, T0 + 3);
    assert_eq!(cleared.status, TaskStatus::Backlog);

    assert_eq!(list_tasks(&database).await.unwrap(), vec![cleared]);
    // Editing non-status fields emits no ActivityEvent: only TASK_CREATED remains.
    let recorded = events(&database).await;
    assert_eq!(recorded.len(), 1);
    assert_eq!(recorded[0].event_type, "TASK_CREATED");
}

#[tokio::test]
async fn update_task_rejects_missing_task_or_invalid_input_and_preserves_the_existing_row() {
    let tmp = tempdir().unwrap();
    let database = open_db(tmp.path()).await;
    insert_project(&database, "project-a", "Project A", "ACTIVE").await;

    let missing = update_task(
        &database,
        "no-such-task",
        "Title",
        None,
        None,
        None,
        None,
        T0,
    )
    .await
    .unwrap_err();
    assert_eq!(missing.code, "task-not-found");

    let task = create_task(
        &database,
        "Stable task",
        Some("Keep me"),
        Some("project-a"),
        None,
        None,
        T0,
    )
    .await
    .unwrap();

    let blank = update_task(&database, &task.id, "   ", None, None, None, None, T0 + 1)
        .await
        .unwrap_err();
    assert_eq!(blank.code, "invalid-input");
    let too_long = update_task(
        &database,
        &task.id,
        &"x".repeat(201),
        None,
        None,
        None,
        None,
        T0 + 1,
    )
    .await
    .unwrap_err();
    assert_eq!(too_long.code, "invalid-input");
    let too_long_description = update_task(
        &database,
        &task.id,
        "Stable task",
        Some(&"y".repeat(10_001)),
        None,
        None,
        None,
        T0 + 1,
    )
    .await
    .unwrap_err();
    assert_eq!(too_long_description.code, "invalid-input");
    let missing_project = update_task(
        &database,
        &task.id,
        "Changed title",
        None,
        Some("no-such-project"),
        None,
        None,
        T0 + 1,
    )
    .await
    .unwrap_err();
    assert_eq!(missing_project.code, "project-not-found");

    // Every rejected update left the row and its timestamps exactly as they were.
    assert_eq!(list_tasks(&database).await.unwrap(), vec![task.clone()]);
    assert_eq!(task_events(&database, &task.id).await.len(), 1);
}

#[tokio::test]
async fn updating_a_done_task_preserves_completed_at_and_emits_no_event() {
    let tmp = tempdir().unwrap();
    let database = open_db(tmp.path()).await;
    insert_project(&database, "project-a", "Project A", "ACTIVE").await;
    insert_project(&database, "project-b", "Project B", "ACTIVE").await;

    let task = create_task(
        &database,
        "Finish me",
        None,
        Some("project-a"),
        None,
        None,
        T0,
    )
    .await
    .unwrap();
    let done = set_task_status(&database, &task.id, TaskStatus::Done, T0 + 1)
        .await
        .unwrap();
    assert_eq!(done.completed_at, Some(T0 + 1));

    let edited = update_task(
        &database,
        &task.id,
        "Finished but documented",
        Some("Notes added after completion"),
        Some("project-b"),
        None,
        None,
        T0 + 2,
    )
    .await
    .unwrap();
    assert_eq!(edited.status, TaskStatus::Done);
    assert_eq!(edited.completed_at, Some(T0 + 1));
    assert_eq!(edited.updated_at, T0 + 2);
    assert_eq!(edited.project_id.as_deref(), Some("project-b"));

    let cleared = update_task(
        &database,
        &task.id,
        "Finished but documented",
        None,
        None,
        None,
        None,
        T0 + 3,
    )
    .await
    .unwrap();
    assert_eq!(cleared.status, TaskStatus::Done);
    assert_eq!(cleared.completed_at, Some(T0 + 1));

    let recorded = task_events(&database, &task.id).await;
    assert_eq!(
        recorded
            .iter()
            .map(|event| event.event_type.as_str())
            .collect::<Vec<_>>(),
        vec!["TASK_CREATED", "TASK_COMPLETED"]
    );
    // The completed event keeps the title and Project attribution of its operation time.
    assert_eq!(recorded[1].title, "Finish me");
    assert_eq!(recorded[1].project_id.as_deref(), Some("project-a"));
}

#[tokio::test]
async fn every_ordered_pair_of_distinct_statuses_is_allowed_and_records_one_mapped_event() {
    let tmp = tempdir().unwrap();
    let database = open_db(tmp.path()).await;
    let mut now = T0;

    for from in TaskStatus::ALL {
        for to in TaskStatus::ALL {
            if from == to {
                continue;
            }
            now += 10;
            let task = create_task(
                &database,
                &format!("{} -> {}", from.as_str(), to.as_str()),
                None,
                None,
                None,
                None,
                now,
            )
            .await
            .unwrap();
            if from != TaskStatus::Backlog {
                now += 10;
                let current = set_task_status(&database, &task.id, from, now)
                    .await
                    .unwrap();
                assert_eq!(current.status, from);
                assert_eq!(
                    current.completed_at,
                    (from == TaskStatus::Done).then_some(now),
                    "entering {from} from BACKLOG"
                );
                assert_eq!(current.updated_at, now);
            }
            let before = task_events(&database, &task.id).await.len();
            now += 10;
            let moved = set_task_status(&database, &task.id, to, now).await.unwrap();
            assert_eq!(moved.status, to, "{from} -> {to}");
            assert_eq!(
                moved.completed_at,
                (to == TaskStatus::Done).then_some(now),
                "completed_at after {from} -> {to}"
            );
            assert_eq!(moved.updated_at, now, "{from} -> {to}");
            assert_eq!(moved.created_at, task.created_at);

            let recorded = task_events(&database, &task.id).await;
            assert_eq!(
                recorded.len(),
                before + 1,
                "{from} -> {to} writes exactly one event"
            );
            let last = recorded.last().unwrap();
            let expected_type = if to == TaskStatus::Done {
                "TASK_COMPLETED"
            } else {
                "TASK_STATUS_CHANGED"
            };
            assert_task_event_envelope(last, &moved, expected_type, now);
            assert_eq!(
                last.payload(),
                json!({ "fromStatus": from.as_str(), "toStatus": to.as_str() }),
                "{from} -> {to} payload"
            );
            assert_eq!(last.title, task.title);
            assert_eq!(last.project_id, None);
        }
    }

    let recorded = events(&database).await;
    let dedupe_keys: HashSet<&str> = recorded
        .iter()
        .map(|event| event.dedupe_key.as_deref().unwrap())
        .collect();
    assert_eq!(dedupe_keys.len(), recorded.len(), "dedupe keys are unique");
}

#[tokio::test]
async fn repeated_same_status_moves_are_noops_without_timestamp_or_event_changes() {
    let tmp = tempdir().unwrap();
    let database = open_db(tmp.path()).await;
    let task = create_task(&database, "Idempotent moves", None, None, None, None, T0)
        .await
        .unwrap();

    let backlog = set_task_status(&database, &task.id, TaskStatus::Backlog, T0 + 1)
        .await
        .unwrap();
    assert_eq!(backlog, task, "BACKLOG -> BACKLOG changes nothing");
    assert_eq!(task_events(&database, &task.id).await.len(), 1);

    let todo = set_task_status(&database, &task.id, TaskStatus::Todo, T0 + 2)
        .await
        .unwrap();
    assert_eq!(todo.updated_at, T0 + 2);
    assert_eq!(task_events(&database, &task.id).await.len(), 2);

    let repeated_todo = set_task_status(&database, &task.id, TaskStatus::Todo, T0 + 3)
        .await
        .unwrap();
    assert_eq!(repeated_todo, todo);
    assert_eq!(task_events(&database, &task.id).await.len(), 2);

    let done = set_task_status(&database, &task.id, TaskStatus::Done, T0 + 4)
        .await
        .unwrap();
    assert_eq!(done.completed_at, Some(T0 + 4));
    assert_eq!(task_events(&database, &task.id).await.len(), 3);

    let repeated_done = set_task_status(&database, &task.id, TaskStatus::Done, T0 + 5)
        .await
        .unwrap();
    assert_eq!(
        repeated_done, done,
        "DONE -> DONE keeps the first completion time"
    );
    assert_eq!(task_events(&database, &task.id).await.len(), 3);

    let cancelled = set_task_status(&database, &task.id, TaskStatus::Cancelled, T0 + 6)
        .await
        .unwrap();
    assert_eq!(cancelled.completed_at, None);
    assert_eq!(cancelled.updated_at, T0 + 6);
    let recorded = task_events(&database, &task.id).await;
    assert_eq!(recorded.len(), 4);
    assert_eq!(recorded[3].event_type, "TASK_STATUS_CHANGED");
    assert_eq!(
        recorded[3].payload(),
        json!({ "fromStatus": "DONE", "toStatus": "CANCELLED" })
    );

    let repeated_cancelled = set_task_status(&database, &task.id, TaskStatus::Cancelled, T0 + 7)
        .await
        .unwrap();
    assert_eq!(repeated_cancelled, cancelled);
    assert_eq!(task_events(&database, &task.id).await.len(), 4);

    let missing = set_task_status(&database, "no-such-task", TaskStatus::Done, T0 + 8)
        .await
        .unwrap_err();
    assert_eq!(missing.code, "task-not-found");
    assert_eq!(events(&database).await.len(), 4);
}

#[tokio::test]
async fn completed_at_is_written_only_for_done_cleared_when_leaving_and_renewed_on_reentry() {
    let tmp = tempdir().unwrap();
    let database = open_db(tmp.path()).await;
    insert_project(&database, "project-a", "Project A", "ACTIVE").await;
    let task = create_task(
        &database,
        "Lifecycle",
        Some("description"),
        Some("project-a"),
        None,
        None,
        T0,
    )
    .await
    .unwrap();

    let todo = set_task_status(&database, &task.id, TaskStatus::Todo, T0 + 1)
        .await
        .unwrap();
    assert_eq!(todo.completed_at, None);

    let done_first = set_task_status(&database, &task.id, TaskStatus::Done, T0 + 2)
        .await
        .unwrap();
    assert_eq!(done_first.completed_at, Some(T0 + 2));
    assert_eq!(done_first.updated_at, T0 + 2);

    let review = set_task_status(&database, &task.id, TaskStatus::Review, T0 + 3)
        .await
        .unwrap();
    assert_eq!(review.status, TaskStatus::Review);
    assert_eq!(
        review.completed_at, None,
        "leaving DONE clears completed_at"
    );

    let cancelled = set_task_status(&database, &task.id, TaskStatus::Cancelled, T0 + 4)
        .await
        .unwrap();
    assert_eq!(cancelled.status, TaskStatus::Cancelled);
    assert_eq!(cancelled.completed_at, None, "CANCELLED is never completed");

    let done_second = set_task_status(&database, &task.id, TaskStatus::Done, T0 + 5)
        .await
        .unwrap();
    assert_eq!(done_second.completed_at, Some(T0 + 5));
    assert_ne!(done_second.completed_at, done_first.completed_at);

    let cancelled_again = set_task_status(&database, &task.id, TaskStatus::Cancelled, T0 + 6)
        .await
        .unwrap();
    assert_eq!(cancelled_again.completed_at, None);

    let done_third = set_task_status(&database, &task.id, TaskStatus::Done, T0 + 7)
        .await
        .unwrap();
    assert_eq!(done_third.completed_at, Some(T0 + 7));

    let recorded = task_events(&database, &task.id).await;
    assert_eq!(
        recorded
            .iter()
            .map(|event| event.event_type.as_str())
            .collect::<Vec<_>>(),
        vec![
            "TASK_CREATED",
            "TASK_STATUS_CHANGED",
            "TASK_COMPLETED",
            "TASK_STATUS_CHANGED",
            "TASK_STATUS_CHANGED",
            "TASK_COMPLETED",
            "TASK_STATUS_CHANGED",
            "TASK_COMPLETED",
        ]
    );
    let steps = [
        (T0, None, None),
        (T0 + 1, Some("BACKLOG"), Some("TODO")),
        (T0 + 2, Some("TODO"), Some("DONE")),
        (T0 + 3, Some("DONE"), Some("REVIEW")),
        (T0 + 4, Some("REVIEW"), Some("CANCELLED")),
        (T0 + 5, Some("CANCELLED"), Some("DONE")),
        (T0 + 6, Some("DONE"), Some("CANCELLED")),
        (T0 + 7, Some("CANCELLED"), Some("DONE")),
    ];
    let mut dedupe_keys = HashSet::new();
    for (event, (now, from, to)) in recorded.iter().zip(steps) {
        let expected_type = match to {
            Some("DONE") => "TASK_COMPLETED",
            Some(_) => "TASK_STATUS_CHANGED",
            None => "TASK_CREATED",
        };
        assert_task_event_envelope(event, &task, expected_type, now);
        assert_eq!(event.title, "Lifecycle");
        assert_eq!(event.project_id.as_deref(), Some("project-a"));
        assert!(dedupe_keys.insert(event.dedupe_key.clone().unwrap()));
        match (from, to) {
            (Some(from), Some(to)) => assert_eq!(
                event.payload(),
                json!({ "fromStatus": from, "toStatus": to })
            ),
            _ => assert_eq!(event.payload(), json!({ "status": "BACKLOG" })),
        }
    }
    assert_eq!(recorded.len(), steps.len());
}

#[tokio::test]
async fn editing_title_or_project_never_rewrites_history_and_later_events_use_current_attribution()
{
    let tmp = tempdir().unwrap();
    let database = open_db(tmp.path()).await;
    insert_project(&database, "project-a", "Project A", "ACTIVE").await;
    insert_project(&database, "project-b", "Project B", "ACTIVE").await;

    let task = create_task(
        &database,
        "Original title",
        None,
        Some("project-a"),
        None,
        None,
        T0,
    )
    .await
    .unwrap();
    set_task_status(&database, &task.id, TaskStatus::Todo, T0 + 1)
        .await
        .unwrap();
    let edited = update_task(
        &database,
        &task.id,
        "Edited title",
        Some("new description"),
        Some("project-b"),
        None,
        None,
        T0 + 2,
    )
    .await
    .unwrap();
    assert_eq!(edited.title, "Edited title");
    let done = set_task_status(&database, &task.id, TaskStatus::Done, T0 + 3)
        .await
        .unwrap();
    assert_eq!(done.completed_at, Some(T0 + 3));

    let recorded = task_events(&database, &task.id).await;
    assert_eq!(recorded.len(), 3);
    assert_eq!(
        recorded
            .iter()
            .map(|event| event.event_type.as_str())
            .collect::<Vec<_>>(),
        vec!["TASK_CREATED", "TASK_STATUS_CHANGED", "TASK_COMPLETED"]
    );
    assert_eq!(
        recorded
            .iter()
            .map(|event| event.title.as_str())
            .collect::<Vec<_>>(),
        vec!["Original title", "Original title", "Edited title"]
    );
    assert_eq!(
        recorded
            .iter()
            .map(|event| event.project_id.as_deref())
            .collect::<Vec<_>>(),
        vec![Some("project-a"), Some("project-a"), Some("project-b")]
    );
    assert_eq!(recorded[0].occurred_at, Some(T0));
    assert_eq!(recorded[1].occurred_at, Some(T0 + 1));
    assert_eq!(recorded[2].occurred_at, Some(T0 + 3));
    assert_eq!(
        recorded[2].payload(),
        json!({ "fromStatus": "TODO", "toStatus": "DONE" })
    );

    // Clearing the Project (and keeping the task DONE) neither rewrites history nor adds an
    // event: the Task row is the source of truth for the current association.
    let cleared = update_task(
        &database,
        &task.id,
        "Edited title",
        Some("new description"),
        None,
        None,
        None,
        T0 + 4,
    )
    .await
    .unwrap();
    assert_eq!(cleared.project_id, None);
    assert_eq!(cleared.completed_at, Some(T0 + 3));
    let after = task_events(&database, &task.id).await;
    assert_eq!(after, recorded, "history attribution is immutable on edit");
}

#[tokio::test]
async fn create_and_created_event_roll_back_together_when_activity_insert_fails() {
    let tmp = tempdir().unwrap();
    let database = open_db(tmp.path()).await;
    insert_project(&database, "project-a", "Project A", "ACTIVE").await;

    install_activity_failure_trigger(&database).await;
    let error = create_task(
        &database,
        "Must roll back",
        Some("description"),
        Some("project-a"),
        None,
        None,
        T0,
    )
    .await
    .unwrap_err();
    assert_eq!(error.code, "database-error");
    assert_eq!(count(&database, "tasks").await, 0, "task row rolled back");
    assert_eq!(
        count(&database, "activity_events").await,
        0,
        "event row rolled back"
    );

    drop_activity_failure_trigger(&database).await;
    let task = create_task(&database, "Now it commits", None, None, None, None, T0 + 1)
        .await
        .unwrap();
    assert_eq!(count(&database, "tasks").await, 1);
    assert_eq!(task_events(&database, &task.id).await.len(), 1);
    assert_eq!(task.id, list_tasks(&database).await.unwrap()[0].id);
}

#[tokio::test]
async fn status_and_completion_writes_roll_back_with_their_event_when_activity_insert_fails() {
    let tmp = tempdir().unwrap();
    let database = open_db(tmp.path()).await;
    insert_project(&database, "project-a", "Project A", "ACTIVE").await;
    let task = create_task(
        &database,
        "Atomic transition",
        None,
        Some("project-a"),
        None,
        None,
        T0,
    )
    .await
    .unwrap();

    install_activity_failure_trigger(&database).await;

    // A plain TASK_STATUS_CHANGED write must roll back both updated_at/status and the event.
    let error = set_task_status(&database, &task.id, TaskStatus::Todo, T0 + 1)
        .await
        .unwrap_err();
    assert_eq!(error.code, "database-error");
    assert_eq!(list_tasks(&database).await.unwrap(), vec![task.clone()]);
    assert_eq!(task_events(&database, &task.id).await.len(), 1);

    // Entering DONE must not leave a completed_at behind when its TASK_COMPLETED insert fails.
    let error = set_task_status(&database, &task.id, TaskStatus::Done, T0 + 2)
        .await
        .unwrap_err();
    assert_eq!(error.code, "database-error");
    let after_failure = list_tasks(&database).await.unwrap();
    assert_eq!(after_failure, vec![task.clone()]);
    assert_eq!(after_failure[0].status, TaskStatus::Backlog);
    assert_eq!(after_failure[0].completed_at, None);
    assert_eq!(after_failure[0].updated_at, T0);
    assert_eq!(task_events(&database, &task.id).await.len(), 1);
    assert_eq!(events(&database).await.len(), 1);

    drop_activity_failure_trigger(&database).await;
    let done = set_task_status(&database, &task.id, TaskStatus::Done, T0 + 3)
        .await
        .unwrap();
    assert_eq!(done.completed_at, Some(T0 + 3));
    assert_eq!(done.updated_at, T0 + 3);
    let recorded = task_events(&database, &task.id).await;
    assert_eq!(recorded.len(), 2);
    assert_eq!(recorded[1].event_type, "TASK_COMPLETED");
    assert_eq!(recorded[1].occurred_at, Some(T0 + 3));

    // Leaving DONE must keep DONE and its completed_at intact when the event insert fails.
    install_activity_failure_trigger(&database).await;
    let error = set_task_status(&database, &task.id, TaskStatus::Cancelled, T0 + 4)
        .await
        .unwrap_err();
    assert_eq!(error.code, "database-error");
    assert_eq!(list_tasks(&database).await.unwrap(), vec![done.clone()]);
    assert_eq!(done.status, TaskStatus::Done);
    assert_eq!(done.completed_at, Some(T0 + 3));
    assert_eq!(task_events(&database, &task.id).await.len(), 2);

    drop_activity_failure_trigger(&database).await;
    let cancelled = set_task_status(&database, &task.id, TaskStatus::Cancelled, T0 + 5)
        .await
        .unwrap();
    assert_eq!(cancelled.status, TaskStatus::Cancelled);
    assert_eq!(cancelled.completed_at, None);
    let recorded = task_events(&database, &task.id).await;
    assert_eq!(recorded.len(), 3);
    assert_eq!(recorded[2].event_type, "TASK_STATUS_CHANGED");
    assert_eq!(
        recorded[2].payload(),
        json!({ "fromStatus": "DONE", "toStatus": "CANCELLED" })
    );
}

#[tokio::test]
async fn tasks_and_events_survive_closing_and_reopening_the_database() {
    let tmp = tempdir().unwrap();
    let first = open_db(tmp.path()).await;
    insert_project(&first, "project-a", "Project A", "ACTIVE").await;
    let task = create_task(
        &first,
        "Persisted",
        Some("survives restart"),
        Some("project-a"),
        None,
        None,
        T0,
    )
    .await
    .unwrap();
    let done = set_task_status(&first, &task.id, TaskStatus::Done, T0 + 1)
        .await
        .unwrap();
    assert_eq!(done.completed_at, Some(T0 + 1));
    first.close().await;

    let reopened = open_db(tmp.path()).await;
    let listed = list_tasks(&reopened).await.unwrap();
    assert_eq!(listed, vec![done.clone()]);
    assert_eq!(listed[0].status, TaskStatus::Done);
    assert_eq!(listed[0].completed_at, Some(T0 + 1));
    assert_eq!(listed[0].project_id.as_deref(), Some("project-a"));
    assert_eq!(listed[0].description.as_deref(), Some("survives restart"));
    let recorded = task_events(&reopened, &task.id).await;
    assert_eq!(recorded.len(), 2);
    assert_eq!(recorded[0].event_type, "TASK_CREATED");
    assert_eq!(recorded[1].event_type, "TASK_COMPLETED");
    assert_eq!(recorded[1].occurred_at, Some(T0 + 1));
    assert_eq!(recorded[1].collected_at, T0 + 1);
}

#[tokio::test]
async fn list_tasks_orders_equal_unset_tasks_by_created_at_then_id_and_never_writes_events() {
    let tmp = tempdir().unwrap();
    let database = open_db(tmp.path()).await;
    let mut created = Vec::new();
    for (title, now) in [
        ("later", T0 + 20),
        ("earlier", T0 + 10),
        ("same-time", T0 + 10),
    ] {
        created.push(
            create_task(&database, title, None, None, None, None, now)
                .await
                .unwrap(),
        );
    }
    created.sort_by(|a, b| {
        a.created_at
            .cmp(&b.created_at)
            .then_with(|| a.id.cmp(&b.id))
    });
    let listed = list_tasks(&database).await.unwrap();
    assert_eq!(listed, created);
    assert_eq!(events(&database).await.len(), 3);
    assert_eq!(count(&database, "tasks").await, 3);
}

#[tokio::test]
async fn concurrent_duplicate_status_moves_serialize_and_emit_a_single_event() {
    let tmp = tempdir().unwrap();
    let database = open_db(tmp.path()).await;
    let task = create_task(
        &database,
        "Racing clicks",
        Some("body"),
        None,
        None,
        None,
        T0,
    )
    .await
    .unwrap();

    let mut handles = Vec::new();
    for _ in 0..8 {
        let database = database.clone();
        let task_id = task.id.clone();
        handles.push(tokio::spawn(async move {
            set_task_status(&database, &task_id, TaskStatus::Done, T0 + 1).await
        }));
    }
    for handle in handles {
        let moved = handle.await.unwrap().unwrap();
        assert_eq!(moved.status, TaskStatus::Done);
        assert_eq!(moved.completed_at, Some(T0 + 1));
        assert_eq!(moved.updated_at, T0 + 1);
    }
    let after_done = list_tasks(&database).await.unwrap();
    assert_eq!(after_done.len(), 1);
    assert_eq!(after_done[0].status, TaskStatus::Done);
    assert_eq!(after_done[0].completed_at, Some(T0 + 1));
    assert_eq!(after_done[0].updated_at, T0 + 1);
    let recorded = task_events(&database, &task.id).await;
    assert_eq!(
        recorded.len(),
        2,
        "only one of the duplicate moves changed state"
    );
    assert_eq!(recorded[1].event_type, "TASK_COMPLETED");
    assert_eq!(recorded[1].occurred_at, Some(T0 + 1));
    assert_eq!(
        recorded[1].payload(),
        json!({ "fromStatus": "BACKLOG", "toStatus": "DONE" })
    );

    let mut handles = Vec::new();
    for _ in 0..8 {
        let database = database.clone();
        let task_id = task.id.clone();
        handles.push(tokio::spawn(async move {
            set_task_status(&database, &task_id, TaskStatus::Cancelled, T0 + 2).await
        }));
    }
    for handle in handles {
        let moved = handle.await.unwrap().unwrap();
        assert_eq!(moved.status, TaskStatus::Cancelled);
        assert_eq!(moved.completed_at, None);
        assert_eq!(moved.updated_at, T0 + 2);
    }
    let after_cancel = list_tasks(&database).await.unwrap();
    assert_eq!(after_cancel[0].status, TaskStatus::Cancelled);
    assert_eq!(after_cancel[0].completed_at, None);
    let recorded = task_events(&database, &task.id).await;
    assert_eq!(recorded.len(), 3);
    assert_eq!(recorded[2].event_type, "TASK_STATUS_CHANGED");
    assert_eq!(
        recorded[2].payload(),
        json!({ "fromStatus": "DONE", "toStatus": "CANCELLED" })
    );
    let dedupe_keys: HashSet<&str> = recorded
        .iter()
        .map(|event| event.dedupe_key.as_deref().unwrap())
        .collect();
    assert_eq!(dedupe_keys.len(), recorded.len());
}

#[tokio::test]
async fn schema_adds_only_tasks_and_activity_events_with_constraints_fks_and_indexes() {
    let tmp = tempdir().unwrap();
    let database = open_db(tmp.path()).await;

    let mut tables: Vec<String> = sqlx::query_scalar(
        "SELECT name FROM sqlite_master WHERE type = 'table' \
         AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .fetch_all(database.pool())
    .await
    .unwrap();
    tables.retain(|name| name != "_sqlx_migrations");
    assert_eq!(
        tables,
        vec![
            "activity_events",
            "agent_providers",
            "agent_sessions",
            "github_connection",
            "github_detail_cache",
            "github_issue_pages",
            "github_issues",
            "github_pull_request_baselines",
            "github_pull_request_pages",
            "github_pull_requests",
            "github_repos",
            "github_sync_repositories",
            "persistence_checks",
            "project_path_git_change_baselines",
            "project_path_git_commit_baseline_anchors",
            "project_path_git_commit_cursors",
            "project_path_git_snapshots",
            "project_paths",
            "project_repos",
            "projects",
            "source_sync_coverage",
            "source_sync_records",
            "sources",
            "task_links",
            "tasks",
        ]
    );
    for absent in [
        "notifications",
        "notification_rules",
        "task_events",
        "task_delete_events",
    ] {
        let found: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?",
        )
        .bind(absent)
        .fetch_one(database.pool())
        .await
        .unwrap();
        assert_eq!(found, 0, "{absent} is outside the 0006–0029 slices");
    }

    let task_columns: Vec<String> =
        sqlx::query_scalar("SELECT name FROM pragma_table_info('tasks') ORDER BY cid")
            .fetch_all(database.pool())
            .await
            .unwrap();
    assert_eq!(
        task_columns,
        vec![
            "id",
            "title",
            "description",
            "status",
            "priority",
            "due_date",
            "project_id",
            "created_at",
            "updated_at",
            "completed_at",
            "deleted_at",
        ]
    );
    let event_columns: Vec<String> =
        sqlx::query_scalar("SELECT name FROM pragma_table_info('activity_events') ORDER BY cid")
            .fetch_all(database.pool())
            .await
            .unwrap();
    assert_eq!(
        event_columns,
        vec![
            "id",
            "project_id",
            "source_type",
            "source_id",
            "event_type",
            "title",
            "description",
            "payload_json",
            "occurred_at",
            "collected_at",
            "time_source",
            "is_backfilled",
            "dedupe_key",
        ]
    );

    // Both new Project attributions are RESTRICT foreign keys: neither a Task nor historical
    // activity can be silently removed by deleting a Project (the app never hard-deletes one).
    for table in ["tasks", "activity_events"] {
        let sql = format!("PRAGMA foreign_key_list('{table}')");
        let rows = sqlx::query(&sql).fetch_all(database.pool()).await.unwrap();
        assert_eq!(rows.len(), 1, "{table} has exactly one foreign key");
        let row = &rows[0];
        assert_eq!(row.try_get::<String, _>("table").unwrap(), "projects");
        assert_eq!(row.try_get::<String, _>("from").unwrap(), "project_id");
        assert_eq!(row.try_get::<String, _>("to").unwrap(), "id");
        assert_eq!(
            row.try_get::<String, _>("on_delete")
                .unwrap()
                .to_uppercase(),
            "RESTRICT"
        );
    }

    for (index, needle) in [
        ("idx_activity_events_dedupe_key", "UNIQUE INDEX"),
        (
            "idx_activity_events_project_occurred",
            "project_id, occurred_at",
        ),
        (
            "idx_activity_events_source_occurred",
            "source_type, occurred_at",
        ),
        ("idx_tasks_status", "status"),
        ("idx_tasks_project", "project_id"),
    ] {
        let sql: Option<String> =
            sqlx::query_scalar("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?")
                .bind(index)
                .fetch_optional(database.pool())
                .await
                .unwrap();
        let sql = sql.unwrap_or_else(|| panic!("index {index} exists"));
        assert!(sql.contains(needle), "{index}: {sql}");
    }

    let insert_task = |id: &'static str,
                       status: &'static str,
                       priority: Option<&'static str>,
                       completed_at: Option<i64>| {
        let pool = database.pool().clone();
        async move {
            sqlx::query(
                "INSERT INTO tasks \
                 (id, title, description, status, priority, due_date, project_id, created_at, updated_at, completed_at, deleted_at) \
                 VALUES (?, 'Raw', NULL, ?, ?, NULL, NULL, 1, 1, ?, NULL)",
            )
            .bind(id)
            .bind(status)
            .bind(priority)
            .bind(completed_at)
            .execute(&pool)
            .await
        }
    };
    assert!(insert_task("bad-status", "ARCHIVED", None, None)
        .await
        .is_err());
    assert!(insert_task("bad-priority", "TODO", Some("CRITICAL"), None)
        .await
        .is_err());
    assert!(
        insert_task("done-without-time", "DONE", None, None)
            .await
            .is_err(),
        "DONE requires completed_at"
    );
    assert!(
        insert_task("todo-with-time", "TODO", None, Some(1))
            .await
            .is_err(),
        "only DONE may carry completed_at (CANCELLED included)"
    );
    assert!(insert_task("valid-todo", "TODO", None, None).await.is_ok());
    assert!(insert_task("valid-done", "DONE", Some("URGENT"), Some(5))
        .await
        .is_ok());
    assert!(insert_task("valid-cancelled", "CANCELLED", None, None)
        .await
        .is_ok());
    // The raw DB CHECK accepts exactly the four documented priority values and NULL.
    assert!(insert_task("valid-priority-low", "TODO", Some("LOW"), None)
        .await
        .is_ok());
    assert!(
        insert_task("valid-priority-medium", "TODO", Some("MEDIUM"), None)
            .await
            .is_ok()
    );
    assert!(
        insert_task("valid-priority-high", "TODO", Some("HIGH"), None)
            .await
            .is_ok()
    );
    assert!(
        insert_task("bad-priority-lower", "TODO", Some("high"), None)
            .await
            .is_err()
    );
    assert!(insert_task("bad-priority-empty", "TODO", Some(""), None)
        .await
        .is_err());
    assert!(
        insert_task("bad-priority-padded", "TODO", Some(" HIGH"), None)
            .await
            .is_err()
    );

    let insert_event = |id: &'static str,
                        source_type: &'static str,
                        event_type: &'static str,
                        is_backfilled: i64,
                        dedupe_key: Option<&'static str>| {
        let pool = database.pool().clone();
        async move {
            sqlx::query(
                "INSERT INTO activity_events \
                 (id, project_id, source_type, source_id, event_type, title, description, payload_json, \
                  occurred_at, collected_at, time_source, is_backfilled, dedupe_key) \
                 VALUES (?, NULL, ?, 'raw-source', ?, 'Raw event', NULL, NULL, 5, 5, 'user_operation', ?, ?)",
            )
            .bind(id)
            .bind(source_type)
            .bind(event_type)
            .bind(is_backfilled)
            .bind(dedupe_key)
            .execute(&pool)
            .await
        }
    };
    assert!(
        insert_event("event-1", "TASK", "TASK_CREATED", 0, Some("same-key"))
            .await
            .is_ok()
    );
    assert!(
        insert_event("event-2", "TASK", "TASK_CREATED", 0, Some("same-key"))
            .await
            .is_err(),
        "dedupe_key is unique"
    );
    assert!(
        insert_event("event-null-1", "SYSTEM", "SYSTEM_NOTE", 0, None)
            .await
            .is_ok()
    );
    assert!(
        insert_event("event-null-2", "SYSTEM", "SYSTEM_NOTE", 0, None)
            .await
            .is_ok(),
        "SQLite allows several NULL dedupe keys"
    );
    assert!(
        insert_event("event-bad-source", "BRANCH", "TASK_CREATED", 0, Some("k1"))
            .await
            .is_err()
    );
    assert!(
        insert_event("event-bad-backfill", "TASK", "TASK_CREATED", 2, Some("k2"))
            .await
            .is_err()
    );

    let health = inspect_health(&database).await.unwrap();
    assert_eq!(health.state, HealthState::Ready);
    assert_eq!(health.migration_version, 24);
}

#[tokio::test]
async fn task_dto_serializes_stable_camel_case_contract_with_nullable_fields() {
    let tmp = tempdir().unwrap();
    let database = open_db(tmp.path()).await;
    let task = create_task(&database, "Contract", Some("Body"), None, None, None, 42)
        .await
        .unwrap();
    let value = serde_json::to_value(&task).unwrap();
    assert_eq!(value["id"], task.id);
    assert_eq!(value["title"], "Contract");
    assert_eq!(value["description"], "Body");
    assert_eq!(value["status"], "BACKLOG");
    assert!(value["priority"].is_null());
    assert!(value["dueDate"].is_null());
    assert!(value["projectId"].is_null());
    assert_eq!(value["createdAt"], 42);
    assert_eq!(value["updatedAt"], 42);
    assert!(value["completedAt"].is_null());
    // 0008 adds the nullable deleted marker to the read model so the separate deleted list
    // can show when a Task was hidden. Live Tasks always carry `deletedAt: null`.
    assert!(value.get("deletedAt").is_some());
    assert!(value["deletedAt"].is_null());

    let error = create_task(&database, "   ", None, None, None, None, 0)
        .await
        .unwrap_err();
    let error_value = serde_json::to_value(&error).unwrap();
    assert_eq!(error_value["code"], "invalid-input");
    assert!(error_value["message"].as_str().unwrap().contains("标题"));

    let dated = create_task(
        &database,
        "Dated contract",
        None,
        None,
        Some("HIGH"),
        Some("2024-02-29"),
        43,
    )
    .await
    .unwrap();
    let dated_value = serde_json::to_value(&dated).unwrap();
    assert_eq!(dated_value["priority"], "HIGH");
    assert_eq!(
        dated_value["dueDate"], "2024-02-29",
        "the DTO carries the local calendar date string unchanged"
    );
    assert!(dated_value.get("dueAt").is_none());
    assert!(dated_value.get("due_date").is_none());
    assert!(dated_value.get("dueDateMs").is_none());
    assert_eq!(dated_value["createdAt"], 43);
    assert_eq!(dated_value["updatedAt"], 43);

    let invalid_priority = create_task(
        &database,
        "Invalid priority contract",
        None,
        None,
        Some("CRITICAL"),
        None,
        0,
    )
    .await
    .unwrap_err();
    let priority_value = serde_json::to_value(&invalid_priority).unwrap();
    assert_eq!(priority_value["code"], "invalid-priority");
    assert!(priority_value["message"]
        .as_str()
        .unwrap()
        .contains("优先级"));
    let invalid_due_date = create_task(
        &database,
        "Invalid due date contract",
        None,
        None,
        Some("HIGH"),
        Some("2025-02-29"),
        0,
    )
    .await
    .unwrap_err();
    let due_value = serde_json::to_value(&invalid_due_date).unwrap();
    assert_eq!(due_value["code"], "invalid-due-date");
    assert!(due_value["message"]
        .as_str()
        .unwrap()
        .contains("YYYY-MM-DD"));
}

#[tokio::test]
async fn version_5_database_upgrades_to_task_schema_and_preserves_existing_data() {
    let app_data = tempdir().unwrap();
    let db_path = database_file(app_data.path());
    fs::create_dir_all(db_path.parent().unwrap()).unwrap();

    let all = sqlx::migrate!("./migrations");
    assert!(
        all.migrations
            .iter()
            .any(|migration| migration.version == 7),
        "the 0007 Task migration is embedded in the binary"
    );
    let up_to_v5: Vec<_> = all
        .migrations
        .iter()
        .filter(|migration| migration.version <= 5)
        .cloned()
        .collect();
    assert_eq!(up_to_v5.len(), 5);
    let old_migrator = Migrator {
        migrations: Cow::Owned(up_to_v5),
        ignore_missing: false,
        locking: true,
        no_tx: false,
    };
    let options = SqliteConnectOptions::new()
        .filename(&db_path)
        .create_if_missing(true)
        .foreign_keys(true);
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await
        .unwrap();
    old_migrator.run(&pool).await.unwrap();

    sqlx::query("INSERT INTO persistence_checks (id, note, created_at) VALUES (?, ?, ?)")
        .bind("probe-v5")
        .bind("kept through the Task migration")
        .bind(1_700_000_000_000_i64)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO projects (id, name, description, status, merged_into_project_id, created_at, updated_at) \
         VALUES (?, ?, ?, 'ARCHIVED', NULL, ?, ?)",
    )
    .bind("project-v5")
    .bind("saved v5 project")
    .bind("saved v5 description")
    .bind(1500_i64)
    .bind(1700_i64)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO project_paths \
         (id, project_id, root_path, canonical_path_hash, path_kind, removed_at, is_primary, \
          last_scanned_at, last_verified_at, availability_state, availability_reason_code, \
          availability_reason_message, created_at) \
         VALUES (?, ?, ?, ?, 'GIT', NULL, 1, ?, ?, 'AVAILABLE', NULL, NULL, ?)",
    )
    .bind("path-v5")
    .bind("project-v5")
    .bind("C:\\saved\\v5-root")
    .bind("hash-v5")
    .bind(1700_i64)
    .bind(1600_i64)
    .bind(1500_i64)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO project_path_git_snapshots \
         (project_path_id, observed_at, head_json, status_json, recent_commit_json, remotes_json) \
         VALUES (?, ?, ?, ?, NULL, ?)",
    )
    .bind("path-v5")
    .bind(1600_i64)
    .bind(r#"{"kind":"detached","oid":"abc123"}"#)
    .bind(r#"{"clean":true,"staged":0,"modified":0,"untracked":0,"conflicted":0}"#)
    .bind(r#"[{"name":"origin","url":"https://example.com/team/legacy.git","redacted":false}]"#)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO project_repos \
         (id, project_id, provider, external_repo_id, locator_kind, repo_url, normalized_repo_url, \
          created_at, updated_at, removed_at) \
         VALUES (?, ?, 'local', NULL, 'NETWORK', ?, ?, ?, ?, NULL)",
    )
    .bind("repo-v5")
    .bind("project-v5")
    .bind("https://example.com/team/legacy.git")
    .bind("example.com/team/legacy")
    .bind(1800_i64)
    .bind(1800_i64)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO sources \
         (id, source_type, provider_key, display_name, enabled, health, config_json, \
          refresh_ttl_ms, created_at, updated_at) \
         VALUES (?, 'AGENT', 'codex', 'Codex saved', 1, 'AVAILABLE', '{}', 60000, ?, ?)",
    )
    .bind("source-v5")
    .bind(1900_i64)
    .bind(1900_i64)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO source_sync_records \
         (id, source_id, started_at, finished_at, result, error_code, error_message) \
         VALUES (?, ?, ?, ?, 'SUCCEEDED', NULL, NULL)",
    )
    .bind("sync-v5")
    .bind("source-v5")
    .bind(2000_i64)
    .bind(2100_i64)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO source_sync_coverage \
         (id, sync_id, position, scope_key, scope_label, refreshed, confirmed_at, reason_code, reason_message) \
         VALUES (?, ?, 0, ?, ?, 1, ?, NULL, NULL)",
    )
    .bind("coverage-v5")
    .bind("sync-v5")
    .bind("scope-v5")
    .bind("Saved scope")
    .bind(2100_i64)
    .execute(&pool)
    .await
    .unwrap();

    let old_versions: Vec<i64> =
        sqlx::query_scalar("SELECT version FROM _sqlx_migrations ORDER BY version")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(old_versions, vec![1, 2, 3, 4, 5]);
    let task_table_before: Option<String> = sqlx::query_scalar(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'tasks'",
    )
    .fetch_optional(&pool)
    .await
    .unwrap();
    assert!(task_table_before.is_none(), "v5 has no Task tables yet");
    pool.close().await;

    let upgraded = initialize_database(app_data.path())
        .await
        .expect("a version-5 database upgrades in place");
    let health = inspect_health(&upgraded).await.unwrap();
    assert_eq!(health.state, HealthState::Ready);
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
    assert!(health.migrations.iter().all(|migration| migration.success));

    // Every pre-existing row survives the additive migration untouched.
    for (table, rows) in [
        ("persistence_checks", 1),
        ("projects", 1),
        ("project_paths", 1),
        ("project_path_git_snapshots", 1),
        ("project_repos", 1),
        ("sources", 6),
        ("source_sync_records", 1),
        ("source_sync_coverage", 1),
    ] {
        assert_eq!(count(&upgraded, table).await, rows, "row count for {table}");
    }
    assert_eq!(count(&upgraded, "tasks").await, 0);
    assert_eq!(count(&upgraded, "activity_events").await, 0);

    let projects = list_projects(&upgraded).await.unwrap();
    assert_eq!(projects.len(), 1);
    let project = &projects[0];
    assert_eq!(project.id, "project-v5");
    assert_eq!(project.name, "saved v5 project");
    assert_eq!(project.description.as_deref(), Some("saved v5 description"));
    assert_eq!(project.status, devdesk_lib::domain::ProjectStatus::Archived);
    assert_eq!(project.paths.len(), 1);
    assert_eq!(project.paths[0].root_path, "C:\\saved\\v5-root");
    assert_eq!(project.paths[0].canonical_path_hash, "hash-v5");
    assert!(project.paths[0].snapshot.is_some());
    assert_eq!(project.repos.len(), 1);
    assert_eq!(project.repos[0].id, "repo-v5");
    assert_eq!(
        project.repos[0].repo_url,
        "https://example.com/team/legacy.git"
    );

    let probe = list_persistence_checks(&upgraded).await.unwrap();
    assert_eq!(probe.len(), 1);
    assert_eq!(probe[0].id, "probe-v5");
    assert_eq!(probe[0].note, "kept through the Task migration");
    let saved_source =
        sqlx::query("SELECT display_name, health FROM sources WHERE id = 'source-v5'")
            .fetch_one(upgraded.pool())
            .await
            .unwrap();
    assert_eq!(
        saved_source.try_get::<String, _>("display_name").unwrap(),
        "Codex saved"
    );
    assert_eq!(
        saved_source.try_get::<String, _>("health").unwrap(),
        "AVAILABLE"
    );
    let saved_coverage = sqlx::query(
        "SELECT scope_key, confirmed_at FROM source_sync_coverage WHERE id = 'coverage-v5'",
    )
    .fetch_one(upgraded.pool())
    .await
    .unwrap();
    assert_eq!(
        saved_coverage.try_get::<String, _>("scope_key").unwrap(),
        "scope-v5"
    );
    assert_eq!(
        saved_coverage
            .try_get::<Option<i64>, _>("confirmed_at")
            .unwrap(),
        Some(2100)
    );
    sqlx::query("SELECT result FROM source_sync_records WHERE id = 'sync-v5'")
        .fetch_one(upgraded.pool())
        .await
        .unwrap();

    // The upgraded database supports Task operations against a preserved archived Project.
    let task = create_task(
        &upgraded,
        "After upgrade",
        Some("created on v6"),
        Some("project-v5"),
        None,
        None,
        T0,
    )
    .await
    .unwrap();
    assert_eq!(task.project_id.as_deref(), Some("project-v5"));
    let recorded = task_events(&upgraded, &task.id).await;
    assert_eq!(recorded.len(), 1);
    assert_eq!(recorded[0].project_id.as_deref(), Some("project-v5"));

    upgraded.close().await;
    let reopened = initialize_database(app_data.path()).await.unwrap();
    let health = inspect_health(&reopened).await.unwrap();
    assert_eq!(health.migration_version, 24);
    assert_eq!(health.migrations.len(), 24);
    assert_eq!(list_tasks(&reopened).await.unwrap(), vec![task]);
    assert_eq!(count(&reopened, "projects").await, 1);
    assert_eq!(count(&reopened, "project_paths").await, 1);
    assert_eq!(count(&reopened, "project_repos").await, 1);
    assert_eq!(count(&reopened, "sources").await, 6);
    assert_eq!(count(&reopened, "activity_events").await, 1);
    assert_eq!(count(&reopened, "persistence_checks").await, 1);
}

// ---------------------------------------------------------------------------------------
// 0007 — priority, local calendar due date and deterministic ordering
// ---------------------------------------------------------------------------------------

#[tokio::test]
async fn create_task_accepts_every_priority_and_valid_calendar_due_date() {
    let tmp = tempdir().unwrap();
    let database = open_db(tmp.path()).await;
    insert_project(&database, "project-a", "Project A", "ACTIVE").await;
    let cases = [
        ("LOW", TaskPriority::Low, "2024-02-29"),
        ("MEDIUM", TaskPriority::Medium, "2000-02-29"),
        ("HIGH", TaskPriority::High, "0001-01-01"),
        ("URGENT", TaskPriority::Urgent, "9999-12-31"),
        ("LOW", TaskPriority::Low, "2024-04-30"),
        ("HIGH", TaskPriority::High, "2024-01-31"),
        ("MEDIUM", TaskPriority::Medium, "2024-12-31"),
        ("URGENT", TaskPriority::Urgent, "2400-02-29"),
    ];
    let total = cases.len() as i64 + 1;
    for (index, (raw_priority, expected_priority, due)) in cases.into_iter().enumerate() {
        let now = T0 + index as i64;
        let title = format!("Priority {raw_priority} due {due}");
        let task = create_task(
            &database,
            &title,
            Some("Body"),
            Some("project-a"),
            Some(raw_priority),
            Some(due),
            now,
        )
        .await
        .unwrap();
        assert_eq!(task.priority, Some(expected_priority));
        assert_eq!(task.due_date.as_deref(), Some(due));
        assert_eq!(task.status, TaskStatus::Backlog);
        assert_eq!(task.completed_at, None);
        assert_eq!(task.created_at, now);
        assert_eq!(task.updated_at, now);
        assert_eq!(task.project_id.as_deref(), Some("project-a"));
        assert_eq!(task.title, title);
        assert_eq!(task.description.as_deref(), Some("Body"));

        let stored = sqlx::query("SELECT priority, due_date FROM tasks WHERE id = ?")
            .bind(&task.id)
            .fetch_one(database.pool())
            .await
            .unwrap();
        assert_eq!(
            stored
                .try_get::<Option<String>, _>("priority")
                .unwrap()
                .as_deref(),
            Some(raw_priority)
        );
        assert_eq!(
            stored
                .try_get::<Option<String>, _>("due_date")
                .unwrap()
                .as_deref(),
            Some(due),
            "the local calendar date is stored verbatim, never converted to an instant"
        );

        // TASK_CREATED keeps its stable 0006 payload; priority/due date are Task row fields.
        let recorded = task_events(&database, &task.id).await;
        assert_eq!(recorded.len(), 1);
        assert_task_event_envelope(&recorded[0], &task, "TASK_CREATED", now);
        assert_eq!(recorded[0].project_id.as_deref(), Some("project-a"));
        assert_eq!(recorded[0].title, title);
        assert_eq!(recorded[0].payload(), json!({ "status": "BACKLOG" }));
    }

    // An explicitly empty due date is the same unset value as omission. Priority is stricter:
    // only NULL clears it (the empty priority string is rejected in the test below).
    let empty_due = create_task(
        &database,
        "Empty due date",
        None,
        None,
        None,
        Some(""),
        T0 + 50,
    )
    .await
    .unwrap();
    assert_eq!(empty_due.priority, None);
    assert_eq!(empty_due.due_date, None);
    let stored = sqlx::query("SELECT priority, due_date FROM tasks WHERE id = ?")
        .bind(&empty_due.id)
        .fetch_one(database.pool())
        .await
        .unwrap();
    assert_eq!(
        stored.try_get::<Option<String>, _>("priority").unwrap(),
        None
    );
    assert_eq!(
        stored.try_get::<Option<String>, _>("due_date").unwrap(),
        None
    );
    assert_eq!(task_events(&database, &empty_due.id).await.len(), 1);
    assert_eq!(count(&database, "tasks").await, total);
    assert_eq!(count(&database, "activity_events").await, total);
}

#[tokio::test]
async fn create_task_rejects_invalid_priority_and_due_date_without_writing_anything() {
    let tmp = tempdir().unwrap();
    let database = open_db(tmp.path()).await;

    let invalid_priorities = [
        "", "low", "Medium", "CRITICAL", "NONE", " LOW", "LOW ", "LOW\n", "0", "URGENT!",
    ];
    for raw in invalid_priorities {
        let error = create_task(
            &database,
            "Invalid priority",
            Some("Body must not be written"),
            None,
            Some(raw),
            Some("2024-02-29"),
            T0,
        )
        .await
        .unwrap_err();
        assert_eq!(error.code, "invalid-priority", "raw={raw:?}");
        assert!(error.message.contains("LOW"));
        let value = serde_json::to_value(&error).unwrap();
        assert_eq!(value["code"], "invalid-priority");
        assert!(value["message"].is_string());
        assert!(value.get("detail").is_none());
    }

    let invalid_dates = [
        "2025-02-29", // not a leap year
        "2023-02-29",
        "1900-02-29", // century year that is not divisible by 400
        "2100-02-29",
        "2024-04-31", // 30-day month
        "2024-06-31",
        "2024-09-31",
        "2024-11-31",
        "2024-13-01",
        "2024-00-01",
        "2024-01-00",
        "2024-01-32",
        "2024-1-01",
        "2024-01-1",
        "20240101",
        "2024/01/01",
        "2024-01-01T00:00:00Z", // time-bearing strings are never transformed
        "2024-01-01 00:00",
        "2024-01-01 00:00:00",
        "2024-01-01T00:00",
        "2024-01-01Z",
        "2024-01-01\n",
        " 2024-01-01",
        "2024-01-01 ",
        " 2024-01-01 ",
        "   ",
        "0000-01-01",
        "10000-12-31",
        "+2024-01-01",
        "2024-001-01",
        "2024-01-001",
        "２０２４-01-01",
        "2024-01-01 extra",
    ];
    for raw in invalid_dates {
        let error = create_task(
            &database,
            "Invalid date",
            Some("Body must not be written"),
            None,
            Some("HIGH"),
            Some(raw),
            T0,
        )
        .await
        .unwrap_err();
        assert_eq!(error.code, "invalid-due-date", "raw={raw:?}");
        assert!(error.message.contains("YYYY-MM-DD"));
        let value = serde_json::to_value(&error).unwrap();
        assert_eq!(value["code"], "invalid-due-date");
        assert!(value["message"].is_string());
        assert!(value.get("detail").is_none());
    }

    // Validation happens before the transaction: even when both new fields are invalid and
    // the other fields are valid, nothing is written.
    let both_invalid = create_task(
        &database,
        "Both invalid",
        None,
        None,
        Some("CRITICAL"),
        Some("not-a-date"),
        T0,
    )
    .await
    .unwrap_err();
    assert_eq!(both_invalid.code, "invalid-priority");

    assert_eq!(count(&database, "tasks").await, 0);
    assert_eq!(count(&database, "activity_events").await, 0);
    assert!(list_tasks(&database).await.unwrap().is_empty());
}

#[tokio::test]
async fn update_task_sets_and_clears_priority_and_due_date_without_events() {
    let tmp = tempdir().unwrap();
    let database = open_db(tmp.path()).await;
    insert_project(&database, "project-a", "Project A", "ACTIVE").await;
    let task = create_task(
        &database,
        "Original",
        Some("Old description"),
        Some("project-a"),
        None,
        None,
        T0,
    )
    .await
    .unwrap();
    let creation_events = task_events(&database, &task.id).await;
    assert_eq!(creation_events.len(), 1);
    let mut now = T0;

    for (raw_priority, expected_priority) in [
        ("LOW", TaskPriority::Low),
        ("MEDIUM", TaskPriority::Medium),
        ("HIGH", TaskPriority::High),
        ("URGENT", TaskPriority::Urgent),
    ] {
        now += 10;
        let saved = update_task(
            &database,
            &task.id,
            "Updated title",
            Some("New description"),
            Some("project-a"),
            Some(raw_priority),
            Some("2024-02-29"),
            now,
        )
        .await
        .unwrap();
        assert_eq!(saved.priority, Some(expected_priority));
        assert_eq!(saved.due_date.as_deref(), Some("2024-02-29"));
        assert_eq!(saved.updated_at, now);
        assert_eq!(saved.created_at, T0);
        assert_eq!(saved.status, TaskStatus::Backlog);
        assert_eq!(saved.completed_at, None);
        assert_eq!(saved.title, "Updated title");
        assert_eq!(saved.description.as_deref(), Some("New description"));
    }

    // Clearing priority keeps the due date; clearing due date keeps the priority.
    now += 10;
    let cleared_priority = update_task(
        &database,
        &task.id,
        "Updated title",
        Some("New description"),
        Some("project-a"),
        None,
        Some("2024-02-29"),
        now,
    )
    .await
    .unwrap();
    assert_eq!(cleared_priority.priority, None);
    assert_eq!(cleared_priority.due_date.as_deref(), Some("2024-02-29"));
    assert_eq!(cleared_priority.updated_at, now);

    now += 10;
    let set_priority_only = update_task(
        &database,
        &task.id,
        "Updated title",
        Some("New description"),
        Some("project-a"),
        Some("HIGH"),
        Some("2024-02-29"),
        now,
    )
    .await
    .unwrap();
    assert_eq!(set_priority_only.priority, Some(TaskPriority::High));
    assert_eq!(set_priority_only.updated_at, now);

    now += 10;
    let cleared_due = update_task(
        &database,
        &task.id,
        "Updated title",
        Some("New description"),
        Some("project-a"),
        Some("HIGH"),
        None,
        now,
    )
    .await
    .unwrap();
    assert_eq!(cleared_due.priority, Some(TaskPriority::High));
    assert_eq!(cleared_due.due_date, None);
    assert_eq!(cleared_due.updated_at, now);
    let stored = sqlx::query("SELECT priority, due_date FROM tasks WHERE id = ?")
        .bind(&task.id)
        .fetch_one(database.pool())
        .await
        .unwrap();
    assert_eq!(
        stored
            .try_get::<Option<String>, _>("priority")
            .unwrap()
            .as_deref(),
        Some("HIGH")
    );
    assert_eq!(
        stored.try_get::<Option<String>, _>("due_date").unwrap(),
        None
    );

    now += 10;
    let both_unset = update_task(
        &database,
        &task.id,
        "Updated title",
        Some("New description"),
        Some("project-a"),
        None,
        None,
        now,
    )
    .await
    .unwrap();
    assert_eq!(both_unset.priority, None);
    assert_eq!(both_unset.due_date, None);
    assert_eq!(both_unset.updated_at, now);
    let stored = sqlx::query("SELECT priority, due_date FROM tasks WHERE id = ?")
        .bind(&task.id)
        .fetch_one(database.pool())
        .await
        .unwrap();
    assert_eq!(
        stored.try_get::<Option<String>, _>("priority").unwrap(),
        None
    );
    assert_eq!(
        stored.try_get::<Option<String>, _>("due_date").unwrap(),
        None
    );

    now += 10;
    let due_only = update_task(
        &database,
        &task.id,
        "Updated title",
        Some("New description"),
        Some("project-a"),
        None,
        Some("2025-12-31"),
        now,
    )
    .await
    .unwrap();
    assert_eq!(due_only.priority, None);
    assert_eq!(due_only.due_date.as_deref(), Some("2025-12-31"));
    assert_eq!(due_only.updated_at, now);

    // Saving the same values is a real no-op even with a much later clock value.
    let no_op = update_task(
        &database,
        &task.id,
        "Updated title",
        Some("New description"),
        Some("project-a"),
        None,
        Some("2025-12-31"),
        now + 100,
    )
    .await
    .unwrap();
    assert_eq!(no_op, due_only);
    assert_eq!(no_op.updated_at, now);
    assert_eq!(list_tasks(&database).await.unwrap(), vec![due_only]);

    // Creation events keep their original title / Project snapshot; non-status edits add none.
    assert_eq!(task_events(&database, &task.id).await, creation_events);
    assert_eq!(events(&database).await.len(), 1);
    assert_eq!(creation_events[0].title, "Original");
    assert_eq!(creation_events[0].payload(), json!({ "status": "BACKLOG" }));
}

#[tokio::test]
async fn update_task_rejects_invalid_priority_or_due_date_without_partial_writes() {
    let tmp = tempdir().unwrap();
    let database = open_db(tmp.path()).await;
    insert_project(&database, "project-a", "Project A", "ACTIVE").await;
    insert_project(&database, "project-b", "Project B", "ACTIVE").await;
    let task = create_task(
        &database,
        "Atomic edit",
        Some("Original description"),
        Some("project-a"),
        Some("HIGH"),
        Some("2024-02-29"),
        T0,
    )
    .await
    .unwrap();
    let before_tasks = list_tasks(&database).await.unwrap();
    let before_events = events(&database).await;
    assert_eq!(before_events.len(), 1);

    let invalid_cases = [
        (
            "invalid priority",
            Some("CRITICAL"),
            Some("2024-03-01"),
            "invalid-priority",
        ),
        (
            "lowercase priority",
            Some("high"),
            Some("2024-03-01"),
            "invalid-priority",
        ),
        (
            "empty priority string",
            Some(""),
            Some("2024-03-01"),
            "invalid-priority",
        ),
        (
            "padded priority",
            Some(" LOW"),
            Some("2024-03-01"),
            "invalid-priority",
        ),
        (
            "non-leap day",
            Some("LOW"),
            Some("2025-02-29"),
            "invalid-due-date",
        ),
        (
            "time-bearing date",
            Some("LOW"),
            Some("2024-03-01T00:00:00Z"),
            "invalid-due-date",
        ),
        (
            "space-prefixed date",
            Some("LOW"),
            Some(" 2024-03-01"),
            "invalid-due-date",
        ),
        (
            "year zero",
            Some("LOW"),
            Some("0000-01-01"),
            "invalid-due-date",
        ),
    ];
    for (label, priority, due_date, expected_code) in invalid_cases {
        let error = update_task(
            &database,
            &task.id,
            "Changed title",
            Some("Changed description"),
            Some("project-b"),
            priority,
            due_date,
            T0 + 50,
        )
        .await
        .unwrap_err();
        assert_eq!(error.code, expected_code, "{label}");
        assert_eq!(
            list_tasks(&database).await.unwrap(),
            before_tasks,
            "{label}"
        );
        assert_eq!(events(&database).await, before_events, "{label}");
    }

    // A missing Project is discovered inside the transaction: the whole multi-field edit rolls
    // back instead of saving the otherwise-valid title / priority / due date.
    let missing_project = update_task(
        &database,
        &task.id,
        "Changed title",
        None,
        Some("missing-project"),
        Some("LOW"),
        None,
        T0 + 60,
    )
    .await
    .unwrap_err();
    assert_eq!(missing_project.code, "project-not-found");
    assert_eq!(list_tasks(&database).await.unwrap(), before_tasks);
    assert_eq!(events(&database).await, before_events);

    // Title validation keeps failing before any write, with valid new priority/date supplied.
    let blank_title = update_task(
        &database,
        &task.id,
        "   ",
        None,
        None,
        Some("URGENT"),
        Some("2024-12-31"),
        T0 + 70,
    )
    .await
    .unwrap_err();
    assert_eq!(blank_title.code, "invalid-input");
    assert_eq!(list_tasks(&database).await.unwrap(), before_tasks);
    assert_eq!(events(&database).await, before_events);

    // Only after all rejected attempts does one valid complete edit change the row.
    let saved = update_task(
        &database,
        &task.id,
        "Now valid",
        Some("Changed description"),
        Some("project-b"),
        Some("LOW"),
        Some("2024-03-01"),
        T0 + 80,
    )
    .await
    .unwrap();
    assert_eq!(saved.title, "Now valid");
    assert_eq!(saved.priority, Some(TaskPriority::Low));
    assert_eq!(saved.due_date.as_deref(), Some("2024-03-01"));
    assert_eq!(saved.project_id.as_deref(), Some("project-b"));
    assert_eq!(saved.updated_at, T0 + 80);
    assert_eq!(saved.status, TaskStatus::Backlog);
    assert_eq!(saved.completed_at, None);
    assert_eq!(
        events(&database).await,
        before_events,
        "edits never add events"
    );
    assert_eq!(list_tasks(&database).await.unwrap(), vec![saved]);
}

#[tokio::test]
async fn priority_and_due_date_edits_preserve_done_completion_and_event_history() {
    let tmp = tempdir().unwrap();
    let database = open_db(tmp.path()).await;
    insert_project(&database, "project-a", "Project A", "ACTIVE").await;
    insert_project(&database, "project-b", "Project B", "ACTIVE").await;
    let task = create_task(
        &database,
        "History task",
        Some("Created description"),
        Some("project-a"),
        Some("LOW"),
        Some("2024-03-01"),
        T0,
    )
    .await
    .unwrap();
    set_task_status(&database, &task.id, TaskStatus::Todo, T0 + 1)
        .await
        .unwrap();
    let done = set_task_status(&database, &task.id, TaskStatus::Done, T0 + 2)
        .await
        .unwrap();
    assert_eq!(done.completed_at, Some(T0 + 2));

    let history = task_events(&database, &task.id).await;
    assert_eq!(history.len(), 3);
    assert_eq!(
        history
            .iter()
            .map(|event| event.event_type.as_str())
            .collect::<Vec<_>>(),
        vec!["TASK_CREATED", "TASK_STATUS_CHANGED", "TASK_COMPLETED"]
    );
    assert_eq!(
        history[2].payload(),
        json!({ "fromStatus": "TODO", "toStatus": "DONE" })
    );
    assert_eq!(history[1].title, "History task");
    assert_eq!(history[1].project_id.as_deref(), Some("project-a"));

    let edited = update_task(
        &database,
        &task.id,
        "Renamed while done",
        Some("Rewritten"),
        Some("project-b"),
        Some("URGENT"),
        Some("2024-12-31"),
        T0 + 10,
    )
    .await
    .unwrap();
    assert_eq!(edited.status, TaskStatus::Done);
    assert_eq!(
        edited.completed_at,
        Some(T0 + 2),
        "DONE keeps its completion time"
    );
    assert_eq!(edited.updated_at, T0 + 10);
    assert_eq!(edited.priority, Some(TaskPriority::Urgent));
    assert_eq!(edited.due_date.as_deref(), Some("2024-12-31"));
    assert_eq!(edited.project_id.as_deref(), Some("project-b"));
    assert_eq!(edited.title, "Renamed while done");
    assert_eq!(edited.description.as_deref(), Some("Rewritten"));
    assert_eq!(
        task_events(&database, &task.id).await,
        history,
        "priority/date edits add no events and never rewrite history"
    );

    let review = set_task_status(&database, &task.id, TaskStatus::Review, T0 + 11)
        .await
        .unwrap();
    assert_eq!(review.status, TaskStatus::Review);
    assert_eq!(
        review.completed_at, None,
        "leaving DONE clears completion time"
    );
    assert_eq!(review.priority, Some(TaskPriority::Urgent));
    assert_eq!(review.due_date.as_deref(), Some("2024-12-31"));
    assert_eq!(review.updated_at, T0 + 11);
    let after_review = task_events(&database, &task.id).await;
    assert_eq!(after_review.len(), 4);
    assert_eq!(&after_review[..3], &history[..]);
    let last = after_review.last().unwrap();
    assert_eq!(last.event_type, "TASK_STATUS_CHANGED");
    assert_eq!(last.title, "Renamed while done");
    assert_eq!(last.project_id.as_deref(), Some("project-b"));
    assert_eq!(
        last.payload(),
        json!({ "fromStatus": "DONE", "toStatus": "REVIEW" })
    );

    let cancelled = set_task_status(&database, &task.id, TaskStatus::Cancelled, T0 + 12)
        .await
        .unwrap();
    assert_eq!(cancelled.status, TaskStatus::Cancelled);
    assert_eq!(cancelled.completed_at, None);
    assert_eq!(cancelled.priority, Some(TaskPriority::Urgent));
    assert_eq!(cancelled.due_date.as_deref(), Some("2024-12-31"));
    let redone = set_task_status(&database, &task.id, TaskStatus::Done, T0 + 13)
        .await
        .unwrap();
    assert_eq!(redone.status, TaskStatus::Done);
    assert_eq!(redone.completed_at, Some(T0 + 13));
    assert_eq!(redone.priority, Some(TaskPriority::Urgent));
    assert_eq!(redone.due_date.as_deref(), Some("2024-12-31"));
    assert_eq!(redone.updated_at, T0 + 13);

    let final_history = task_events(&database, &task.id).await;
    assert_eq!(final_history.len(), 6);
    assert_eq!(
        final_history
            .iter()
            .map(|event| event.event_type.as_str())
            .collect::<Vec<_>>(),
        vec![
            "TASK_CREATED",
            "TASK_STATUS_CHANGED",
            "TASK_COMPLETED",
            "TASK_STATUS_CHANGED",
            "TASK_STATUS_CHANGED",
            "TASK_COMPLETED",
        ]
    );
    assert_eq!(&final_history[..3], &history[..]);
    assert_eq!(
        final_history[5].payload(),
        json!({ "fromStatus": "CANCELLED", "toStatus": "DONE" })
    );
}

#[tokio::test]
async fn list_tasks_sorts_by_priority_then_due_date_then_created_at_then_id() {
    let tmp = tempdir().unwrap();
    let database = open_db(tmp.path()).await;

    // Deliberately scrambled insertion order and controlled ids/created_at values so every
    // tie-breaker (including id and multiple NULL priorities/dates) is exercised. Expected
    // order: URGENT > HIGH > MEDIUM > LOW > unset; due date ascending with unset last;
    // created_at ascending; id ascending.
    let rows: [(&str, Option<&str>, Option<&str>, i64); 21] = [
        ("u-unset-zzz", None, None, 1),
        ("low-null", Some("LOW"), None, 0),
        (
            "urgent-due-early-same",
            Some("URGENT"),
            Some("2024-02-29"),
            50,
        ),
        ("med-null", Some("MEDIUM"), None, 1),
        ("urgent-nodue-newer", Some("URGENT"), None, 99),
        ("high-due", Some("HIGH"), Some("2024-01-01"), 3),
        ("null-late-due", None, Some("9999-12-31"), 0),
        ("low-due-tie-b", Some("LOW"), Some("2023-01-01"), 1),
        ("urgent-due-late", Some("URGENT"), Some("2026-12-31"), 1),
        ("high-late", Some("HIGH"), Some("2030-12-31"), 2),
        ("u-unset-old", None, None, 1),
        ("low-due-late", Some("LOW"), Some("2023-01-01"), 999),
        ("urgent-due-early-a", Some("URGENT"), Some("2024-02-29"), 50),
        ("med-due", Some("MEDIUM"), Some("2025-01-01"), 3),
        ("low-early-due", Some("LOW"), Some("2000-01-01"), 100),
        ("urgent-due-early-b", Some("URGENT"), Some("2024-02-29"), 49),
        ("null-early-due", None, Some("0001-01-01"), 0),
        ("high-nodue", Some("HIGH"), None, 1),
        ("null-created-later", None, Some("0001-01-01"), 10),
        ("low-due-early", Some("LOW"), Some("2023-01-01"), 1),
        ("urgent-nodue-old", Some("URGENT"), None, 1),
    ];
    for (id, priority, due_date, created_at) in rows {
        insert_raw_backlog_task(&database, id, id, priority, due_date, created_at).await;
    }

    let expected = vec![
        // URGENT: earliest due date first; equal due dates use created_at then id; NULLs last.
        "urgent-due-early-b",
        "urgent-due-early-a",
        "urgent-due-early-same",
        "urgent-due-late",
        "urgent-nodue-old",
        "urgent-nodue-newer",
        // HIGH
        "high-due",
        "high-late",
        "high-nodue",
        // MEDIUM
        "med-due",
        "med-null",
        // LOW
        "low-early-due",
        "low-due-early",
        "low-due-tie-b",
        "low-due-late",
        "low-null",
        // unset: multiple NULL priorities, multiple NULL and set due dates
        "null-early-due",
        "null-created-later",
        "null-late-due",
        "u-unset-old",
        "u-unset-zzz",
    ];
    let listed = list_tasks(&database).await.unwrap();
    assert_eq!(
        listed
            .iter()
            .map(|task| task.id.as_str())
            .collect::<Vec<_>>(),
        expected
    );
    assert_eq!(
        events(&database).await.len(),
        0,
        "reading never writes events"
    );
    assert_eq!(count(&database, "tasks").await, 21);

    // Closing and reopening the same temp database returns the identical deterministic order.
    database.close().await;
    let reopened = open_db(tmp.path()).await;
    let after_reload = list_tasks(&reopened).await.unwrap();
    assert_eq!(
        after_reload
            .iter()
            .map(|task| task.id.as_str())
            .collect::<Vec<_>>(),
        expected
    );
    assert_eq!(events(&reopened).await.len(), 0);
}

#[tokio::test]
async fn list_tasks_sorting_stays_consistent_after_edits_and_status_moves() {
    let tmp = tempdir().unwrap();
    let database = open_db(tmp.path()).await;
    insert_project(&database, "project-a", "Project A", "ACTIVE").await;

    let low = create_task(
        &database,
        "Low",
        None,
        Some("project-a"),
        Some("LOW"),
        Some("2024-01-01"),
        T0,
    )
    .await
    .unwrap();
    let urgent_no_due = create_task(
        &database,
        "Urgent no due",
        None,
        None,
        Some("URGENT"),
        None,
        T0 + 1,
    )
    .await
    .unwrap();
    let unset_early_due = create_task(
        &database,
        "Unset early due",
        None,
        None,
        None,
        Some("0001-01-01"),
        T0 + 2,
    )
    .await
    .unwrap();
    let high_late_due = create_task(
        &database,
        "High late",
        None,
        None,
        Some("HIGH"),
        Some("2030-01-01"),
        T0 + 3,
    )
    .await
    .unwrap();

    let listed_titles = || async {
        list_tasks(&database)
            .await
            .unwrap()
            .into_iter()
            .map(|task| task.title)
            .collect::<Vec<_>>()
    };

    // Priority is primary, even though LOW has the earliest creation time and earliest due date.
    assert_eq!(
        listed_titles().await,
        vec!["Urgent no due", "High late", "Low", "Unset early due"]
    );

    // Moving to DONE keeps URGENT first and preserves priority / due date; DONE is not special.
    let done_urgent = set_task_status(&database, &urgent_no_due.id, TaskStatus::Done, T0 + 10)
        .await
        .unwrap();
    assert_eq!(done_urgent.priority, Some(TaskPriority::Urgent));
    assert_eq!(done_urgent.due_date, None);
    assert_eq!(done_urgent.completed_at, Some(T0 + 10));
    assert_eq!(
        listed_titles().await,
        vec!["Urgent no due", "High late", "Low", "Unset early due"]
    );

    let done_high = set_task_status(&database, &high_late_due.id, TaskStatus::Done, T0 + 11)
        .await
        .unwrap();
    assert_eq!(done_high.priority, Some(TaskPriority::High));
    assert_eq!(done_high.due_date.as_deref(), Some("2030-01-01"));
    let all = list_tasks(&database).await.unwrap();
    let done_column = all
        .iter()
        .filter(|task| task.status == TaskStatus::Done)
        .map(|task| task.title.as_str())
        .collect::<Vec<_>>();
    assert_eq!(done_column, vec!["Urgent no due", "High late"]);

    // Editing priority + due date re-sorts the live global list: URGENT with a due date sorts
    // before an URGENT with no due date (unset last), and both stay ahead of HIGH.
    let edited_unset = update_task(
        &database,
        &unset_early_due.id,
        "Unset early due",
        None,
        None,
        Some("URGENT"),
        Some("2024-06-01"),
        T0 + 20,
    )
    .await
    .unwrap();
    assert_eq!(edited_unset.updated_at, T0 + 20);
    assert_eq!(
        listed_titles().await,
        vec!["Unset early due", "Urgent no due", "High late", "Low"]
    );

    // Clearing priority and adding a due date moves a DONE Task below HIGH in the DONE column,
    // without changing DONE or its original completed_at.
    let edited_done = update_task(
        &database,
        &urgent_no_due.id,
        "Urgent no due",
        None,
        None,
        None,
        Some("2025-01-01"),
        T0 + 30,
    )
    .await
    .unwrap();
    assert_eq!(edited_done.status, TaskStatus::Done);
    assert_eq!(edited_done.completed_at, Some(T0 + 10));
    assert_eq!(edited_done.updated_at, T0 + 30);
    assert_eq!(edited_done.priority, None);
    assert_eq!(edited_done.due_date.as_deref(), Some("2025-01-01"));
    let all = list_tasks(&database).await.unwrap();
    assert_eq!(
        all.iter()
            .map(|task| task.title.as_str())
            .collect::<Vec<_>>(),
        vec!["Unset early due", "High late", "Low", "Urgent no due"]
    );
    let done_column = all
        .iter()
        .filter(|task| task.status == TaskStatus::Done)
        .map(|task| task.title.as_str())
        .collect::<Vec<_>>();
    assert_eq!(done_column, vec!["High late", "Urgent no due"]);

    // CANCELLED is grouped only by status: LOW/date survives in the CANCELLED column and the
    // global order remains priority-first, with no special treatment for cancelled/completed.
    let cancelled_low = set_task_status(&database, &low.id, TaskStatus::Cancelled, T0 + 40)
        .await
        .unwrap();
    assert_eq!(cancelled_low.priority, Some(TaskPriority::Low));
    assert_eq!(cancelled_low.due_date.as_deref(), Some("2024-01-01"));
    assert_eq!(cancelled_low.completed_at, None);
    let all = list_tasks(&database).await.unwrap();
    assert_eq!(
        all.iter()
            .map(|task| task.title.as_str())
            .collect::<Vec<_>>(),
        vec!["Unset early due", "High late", "Low", "Urgent no due"]
    );
    let cancelled_column = all
        .iter()
        .filter(|task| task.status == TaskStatus::Cancelled)
        .map(|task| task.title.as_str())
        .collect::<Vec<_>>();
    assert_eq!(cancelled_column, vec!["Low"]);

    // 4 creations + 3 real status changes = 7 events; the 3 non-status edits add none.
    assert_eq!(events(&database).await.len(), 7);
    let _ = list_tasks(&database).await.unwrap();
    assert_eq!(events(&database).await.len(), 7);
}

#[tokio::test]
async fn priority_and_due_date_survive_closing_and_reopening_the_database() {
    let tmp = tempdir().unwrap();
    let first = open_db(tmp.path()).await;
    insert_project(&first, "project-a", "Project A", "ACTIVE").await;
    let task = create_task(
        &first,
        "Persisted",
        Some("survives restart"),
        Some("project-a"),
        Some("HIGH"),
        Some("2024-02-29"),
        T0,
    )
    .await
    .unwrap();
    let edited = update_task(
        &first,
        &task.id,
        "Persisted edited",
        Some("survives restart"),
        Some("project-a"),
        Some("URGENT"),
        Some("2028-02-29"),
        T0 + 5,
    )
    .await
    .unwrap();
    assert_eq!(edited.priority, Some(TaskPriority::Urgent));
    assert_eq!(edited.due_date.as_deref(), Some("2028-02-29"));
    let done = set_task_status(&first, &task.id, TaskStatus::Done, T0 + 6)
        .await
        .unwrap();
    assert_eq!(done.completed_at, Some(T0 + 6));
    assert_eq!(done.priority, Some(TaskPriority::Urgent));
    let before = list_tasks(&first).await.unwrap();
    let history = task_events(&first, &task.id).await;
    assert_eq!(history.len(), 2);
    first.close().await;

    let reopened = open_db(tmp.path()).await;
    let after = list_tasks(&reopened).await.unwrap();
    assert_eq!(after, before);
    assert_eq!(after[0], done.clone());
    let reopened_task = &after[0];
    assert_eq!(reopened_task.priority, Some(TaskPriority::Urgent));
    assert_eq!(reopened_task.due_date.as_deref(), Some("2028-02-29"));
    assert_eq!(reopened_task.status, TaskStatus::Done);
    assert_eq!(reopened_task.completed_at, Some(T0 + 6));
    assert_eq!(reopened_task.updated_at, T0 + 6);
    assert_eq!(task_events(&reopened, &task.id).await, history);

    // Clearing both fields also survives another close/reopen, with no extra events.
    let cleared = update_task(
        &reopened,
        &task.id,
        "Persisted edited",
        Some("survives restart"),
        Some("project-a"),
        None,
        None,
        T0 + 10,
    )
    .await
    .unwrap();
    assert_eq!(cleared.priority, None);
    assert_eq!(cleared.due_date, None);
    reopened.close().await;
    let again = open_db(tmp.path()).await;
    let after_clear = list_tasks(&again).await.unwrap();
    assert_eq!(after_clear, vec![cleared]);
    assert_eq!(after_clear[0].priority, None);
    assert_eq!(after_clear[0].due_date, None);
    assert_eq!(task_events(&again, &task.id).await, history);
    assert_eq!(count(&again, "activity_events").await, 2);
}

// ---------------------------------------------------------------------------------------------
// 0008 — Task soft delete, restore, hidden-by-default Activity read and history preservation.
// Every test below uses a fresh real SQLite database in a tempdir; no AppData, network or Git.
// ---------------------------------------------------------------------------------------------

#[tokio::test]
async fn soft_delete_keeps_the_same_row_and_fields_hides_it_and_survives_reopen() {
    let tmp = tempdir().unwrap();
    let database = open_db(tmp.path()).await;
    insert_project(&database, "project-a", "Project A", "ACTIVE").await;
    let created = create_task(
        &database,
        "Deletable",
        Some("Keep this description"),
        Some("project-a"),
        Some("MEDIUM"),
        Some("2024-02-29"),
        T0,
    )
    .await
    .unwrap();
    let done = set_task_status(&database, &created.id, TaskStatus::Done, T0 + 10)
        .await
        .unwrap();
    assert_eq!(done.completed_at, Some(T0 + 10));
    let before = raw_task_row(&database, &created.id).await;
    let before_events = events(&database).await;
    assert_eq!(before_events.len(), 2, "created + completed");

    let deleted = delete_task(&database, &created.id, T0 + 20).await.unwrap();
    assert!(deleted.changed, "first delete is an actual operation");
    assert_eq!(deleted.task.id, created.id);
    assert_eq!(deleted.task.deleted_at, Some(T0 + 20));
    assert_eq!(deleted.task.updated_at, T0 + 20);
    assert_eq!(deleted.task.status, TaskStatus::Done);
    assert_eq!(deleted.task.completed_at, Some(T0 + 10));
    let lifecycle_value = serde_json::to_value(&deleted).unwrap();
    assert_eq!(lifecycle_value["changed"], true);
    assert_eq!(lifecycle_value["task"]["deletedAt"], T0 + 20);
    assert_eq!(lifecycle_value["task"]["completedAt"], T0 + 10);

    let after = raw_task_row(&database, &created.id).await;
    assert_eq!(after.id, before.id);
    assert_eq!(after.title, before.title);
    assert_eq!(after.description, before.description);
    assert_eq!(after.status, before.status);
    assert_eq!(after.priority, before.priority);
    assert_eq!(after.due_date, before.due_date);
    assert_eq!(after.project_id, before.project_id);
    assert_eq!(after.created_at, before.created_at);
    assert_eq!(after.completed_at, before.completed_at);
    assert_eq!(after.updated_at, T0 + 20);
    assert_eq!(after.deleted_at, Some(T0 + 20));
    assert_eq!(
        count(&database, "tasks").await,
        1,
        "logical delete must not physically remove the Task row"
    );

    assert!(list_tasks(&database).await.unwrap().is_empty());
    let deleted_list = list_deleted_tasks(&database).await.unwrap();
    assert_eq!(deleted_list, vec![deleted.task.clone()]);

    // Live-only edits and status moves must not silently resurrect a deleted Task.
    let update_error = update_task(
        &database,
        &created.id,
        "Resurrect?",
        Some("body"),
        Some("project-a"),
        Some("HIGH"),
        Some("2025-01-01"),
        T0 + 30,
    )
    .await
    .unwrap_err();
    assert_eq!(update_error.code, "task-not-found");
    let status_error = set_task_status(&database, &created.id, TaskStatus::Backlog, T0 + 30)
        .await
        .unwrap_err();
    assert_eq!(status_error.code, "task-not-found");
    assert_eq!(raw_task_row(&database, &created.id).await, after);

    let recorded = events(&database).await;
    assert_eq!(recorded.len(), before_events.len() + 1);
    assert_eq!(recorded[..before_events.len()], before_events[..]);
    let delete_event = &recorded[recorded.len() - 1];
    assert_task_event_envelope(delete_event, &deleted.task, "TASK_DELETED", T0 + 20);
    assert_eq!(delete_event.title, "Deletable");
    assert_eq!(delete_event.project_id.as_deref(), Some("project-a"));
    assert_eq!(delete_event.payload(), json!({ "status": "DONE" }));
    let expected_key = format!("TASK_DELETED:{}:{}", created.id, delete_event.id);
    assert_eq!(
        delete_event.dedupe_key.as_deref(),
        Some(expected_key.as_str())
    );

    // Closing and reopening keeps the same logical-delete row, listing and hidden history.
    database.close().await;
    let reopened = open_db(tmp.path()).await;
    assert!(list_tasks(&reopened).await.unwrap().is_empty());
    assert_eq!(
        list_deleted_tasks(&reopened).await.unwrap(),
        vec![deleted.task.clone()]
    );
    assert_eq!(raw_task_row(&reopened, &created.id).await, after);
    assert_eq!(events(&reopened).await, recorded);
    assert!(list_visible_activity_events(&reopened)
        .await
        .unwrap()
        .is_empty());
    reopened.close().await;
}

#[tokio::test]
async fn soft_delete_and_restore_keep_cancelled_status_without_completion() {
    let tmp = tempdir().unwrap();
    let database = open_db(tmp.path()).await;
    let created = create_task(&database, "Cancelled work", None, None, None, None, T0)
        .await
        .unwrap();
    let cancelled = set_task_status(&database, &created.id, TaskStatus::Cancelled, T0 + 10)
        .await
        .unwrap();
    assert_eq!(cancelled.completed_at, None);

    let deleted = delete_task(&database, &created.id, T0 + 20).await.unwrap();
    assert!(deleted.changed);
    assert_eq!(deleted.task.status, TaskStatus::Cancelled);
    assert_eq!(deleted.task.completed_at, None);
    let raw_deleted = raw_task_row(&database, &created.id).await;
    assert_eq!(raw_deleted.status, "CANCELLED");
    assert_eq!(raw_deleted.completed_at, None);
    assert_eq!(raw_deleted.deleted_at, Some(T0 + 20));
    assert_eq!(
        event_types(&task_events(&database, &created.id).await),
        vec!["TASK_CREATED", "TASK_STATUS_CHANGED", "TASK_DELETED"]
    );

    let restored = restore_task(&database, &created.id, T0 + 30).await.unwrap();
    assert!(restored.changed);
    assert_eq!(restored.task.id, created.id);
    assert_eq!(restored.task.status, TaskStatus::Cancelled);
    assert_eq!(restored.task.completed_at, None);
    assert_eq!(restored.task.deleted_at, None);
    assert_eq!(restored.task.updated_at, T0 + 30);
    assert_eq!(restored.task.created_at, T0);
    let raw_restored = raw_task_row(&database, &created.id).await;
    assert_eq!(raw_restored.status, "CANCELLED");
    assert_eq!(raw_restored.completed_at, None);
    assert_eq!(raw_restored.deleted_at, None);
    assert_eq!(
        list_tasks(&database).await.unwrap(),
        vec![restored.task.clone()]
    );
    assert!(list_deleted_tasks(&database).await.unwrap().is_empty());

    let recorded = task_events(&database, &created.id).await;
    assert_eq!(
        event_types(&recorded),
        vec![
            "TASK_CREATED",
            "TASK_STATUS_CHANGED",
            "TASK_DELETED",
            "TASK_RESTORED"
        ]
    );
    assert!(
        recorded
            .iter()
            .all(|event| event.event_type != "TASK_COMPLETED"),
        "cancelled work must never become completed through delete/restore"
    );
    assert_eq!(recorded[2].payload(), json!({ "status": "CANCELLED" }));
    assert_eq!(recorded[3].payload(), json!({ "status": "CANCELLED" }));
    assert_eq!(recorded[3].occurred_at, Some(T0 + 30));
    assert_eq!(recorded[3].collected_at, T0 + 30);
    assert_eq!(count(&database, "tasks").await, 1);
}

#[tokio::test]
async fn soft_delete_and_restore_keep_done_completion_without_a_new_completion_event() {
    let tmp = tempdir().unwrap();
    let database = open_db(tmp.path()).await;
    let created = create_task(&database, "Finished work", None, None, None, None, T0)
        .await
        .unwrap();
    let done = set_task_status(&database, &created.id, TaskStatus::Done, T0 + 10)
        .await
        .unwrap();
    assert_eq!(done.completed_at, Some(T0 + 10));

    let deleted = delete_task(&database, &created.id, T0 + 20).await.unwrap();
    assert!(deleted.changed);
    assert_eq!(deleted.task.status, TaskStatus::Done);
    assert_eq!(deleted.task.completed_at, Some(T0 + 10));
    let raw_deleted = raw_task_row(&database, &created.id).await;
    assert_eq!(raw_deleted.status, "DONE");
    assert_eq!(raw_deleted.completed_at, Some(T0 + 10));

    let restored = restore_task(&database, &created.id, T0 + 30).await.unwrap();
    assert!(restored.changed);
    assert_eq!(restored.task.id, created.id);
    assert_eq!(restored.task.status, TaskStatus::Done);
    assert_eq!(restored.task.completed_at, Some(T0 + 10));
    assert_eq!(restored.task.created_at, T0);
    assert_eq!(restored.task.updated_at, T0 + 30);
    assert_eq!(restored.task.deleted_at, None);
    let raw_restored = raw_task_row(&database, &created.id).await;
    assert_eq!(raw_restored.status, "DONE");
    assert_eq!(raw_restored.completed_at, Some(T0 + 10));
    assert_eq!(
        list_tasks(&database).await.unwrap(),
        vec![restored.task.clone()]
    );
    assert!(list_deleted_tasks(&database).await.unwrap().is_empty());

    let recorded = task_events(&database, &created.id).await;
    assert_eq!(
        event_types(&recorded),
        vec![
            "TASK_CREATED",
            "TASK_COMPLETED",
            "TASK_DELETED",
            "TASK_RESTORED"
        ]
    );
    let completions: Vec<&EventRow> = recorded
        .iter()
        .filter(|event| event.event_type == "TASK_COMPLETED")
        .collect();
    assert_eq!(completions.len(), 1);
    assert_eq!(completions[0].occurred_at, Some(T0 + 10));
    assert_eq!(completions[0].collected_at, T0 + 10);
    assert_eq!(
        completions[0].payload(),
        json!({ "fromStatus": "BACKLOG", "toStatus": "DONE" })
    );
}

#[tokio::test]
async fn restore_preserves_identity_fields_project_priority_due_date_and_sort_position() {
    let tmp = tempdir().unwrap();
    let database = open_db(tmp.path()).await;
    insert_project(&database, "project-a", "Project A", "ACTIVE").await;
    let urgent = create_task(
        &database,
        "Urgent no date",
        None,
        None,
        Some("URGENT"),
        None,
        T0 + 50,
    )
    .await
    .unwrap();
    let high_early = create_task(
        &database,
        "High early",
        Some("details"),
        Some("project-a"),
        Some("HIGH"),
        Some("2024-03-01"),
        T0 + 10,
    )
    .await
    .unwrap();
    let high_late = create_task(
        &database,
        "High late",
        None,
        None,
        Some("HIGH"),
        Some("2024-03-01"),
        T0 + 20,
    )
    .await
    .unwrap();
    let medium = create_task(
        &database,
        "Medium dated",
        None,
        None,
        Some("MEDIUM"),
        Some("2024-01-01"),
        T0 + 5,
    )
    .await
    .unwrap();
    let unset = create_task(&database, "Unset", None, None, None, None, T0)
        .await
        .unwrap();

    let original_order = vec![
        urgent.id.clone(),
        high_early.id.clone(),
        high_late.id.clone(),
        medium.id.clone(),
        unset.id.clone(),
    ];
    assert_eq!(
        list_tasks(&database)
            .await
            .unwrap()
            .iter()
            .map(|task| task.id.clone())
            .collect::<Vec<_>>(),
        original_order
    );
    let original_row = raw_task_row(&database, &high_early.id).await;

    let deleted = delete_task(&database, &high_early.id, T0 + 100)
        .await
        .unwrap();
    assert!(deleted.changed);
    assert_eq!(
        list_tasks(&database)
            .await
            .unwrap()
            .iter()
            .map(|task| task.id.clone())
            .collect::<Vec<_>>(),
        vec![
            urgent.id.clone(),
            high_late.id.clone(),
            medium.id.clone(),
            unset.id.clone()
        ]
    );
    assert_eq!(
        list_deleted_tasks(&database).await.unwrap(),
        vec![deleted.task.clone()]
    );

    let restored = restore_task(&database, &high_early.id, T0 + 110)
        .await
        .unwrap();
    assert!(restored.changed);
    let task = &restored.task;
    assert_eq!(
        task.id, high_early.id,
        "restore keeps the same Task identity"
    );
    assert_eq!(task.title, "High early");
    assert_eq!(task.description.as_deref(), Some("details"));
    assert_eq!(task.status, TaskStatus::Backlog);
    assert_eq!(task.priority, Some(TaskPriority::High));
    assert_eq!(task.due_date.as_deref(), Some("2024-03-01"));
    assert_eq!(task.project_id.as_deref(), Some("project-a"));
    assert_eq!(task.created_at, T0 + 10);
    assert_eq!(task.completed_at, None);
    assert_eq!(task.updated_at, T0 + 110);
    assert_eq!(task.deleted_at, None);
    assert_eq!(
        list_tasks(&database)
            .await
            .unwrap()
            .iter()
            .map(|task| task.id.clone())
            .collect::<Vec<_>>(),
        original_order,
        "a restored Task returns to its original priority/due-date/created sort position"
    );
    assert_eq!(
        count(&database, "tasks").await,
        5,
        "restore never creates a duplicate Task row"
    );
    let restored_row = raw_task_row(&database, &high_early.id).await;
    assert_eq!(restored_row.id, original_row.id);
    assert_eq!(restored_row.title, original_row.title);
    assert_eq!(restored_row.description, original_row.description);
    assert_eq!(restored_row.status, original_row.status);
    assert_eq!(restored_row.priority, original_row.priority);
    assert_eq!(restored_row.due_date, original_row.due_date);
    assert_eq!(restored_row.project_id, original_row.project_id);
    assert_eq!(restored_row.created_at, original_row.created_at);
    assert_eq!(restored_row.completed_at, original_row.completed_at);
    assert_eq!(restored_row.updated_at, T0 + 110);
    assert_eq!(restored_row.deleted_at, None);
    assert!(list_deleted_tasks(&database).await.unwrap().is_empty());
}

#[tokio::test]
async fn deleted_task_list_is_separate_and_ordered_by_deleted_at_desc_then_id_asc() {
    let tmp = tempdir().unwrap();
    let database = open_db(tmp.path()).await;
    let a = create_task(&database, "A", None, None, None, None, T0)
        .await
        .unwrap();
    let b = create_task(&database, "B", None, None, None, None, T0)
        .await
        .unwrap();
    let c = create_task(&database, "C", None, None, None, None, T0)
        .await
        .unwrap();
    let d = create_task(&database, "D", None, None, None, None, T0)
        .await
        .unwrap();
    let live = create_task(&database, "Live", None, None, None, None, T0)
        .await
        .unwrap();

    for (id, now) in [
        (&a.id, T0 + 200),
        (&b.id, T0 + 200),
        (&c.id, T0 + 300),
        (&d.id, T0 + 400),
    ] {
        let outcome = delete_task(&database, id, now).await.unwrap();
        assert!(outcome.changed);
        assert_eq!(outcome.task.deleted_at, Some(now));
    }
    let mut tie = [a.id.clone(), b.id.clone()];
    tie.sort();
    let expected = vec![d.id.clone(), c.id.clone(), tie[0].clone(), tie[1].clone()];
    let listed_ids = |tasks: Vec<Task>| {
        tasks
            .into_iter()
            .map(|task| task.id)
            .collect::<Vec<String>>()
    };
    assert_eq!(
        listed_ids(list_deleted_tasks(&database).await.unwrap()),
        expected,
        "deleted Tasks are ordered deleted_at DESC, then id ASC"
    );
    assert_eq!(
        listed_ids(list_deleted_tasks(&database).await.unwrap()),
        expected,
        "the deleted listing is deterministic across reads"
    );
    assert_eq!(
        listed_ids(list_tasks(&database).await.unwrap()),
        vec![live.id.clone()],
        "the active and deleted lists are disjoint"
    );

    let events_after_deletes = count(&database, "activity_events").await;
    assert_eq!(events_after_deletes, 9, "5 created + 4 real deletes");
    let unchanged = delete_task(&database, &a.id, T0 + 999).await.unwrap();
    assert!(!unchanged.changed);
    assert_eq!(unchanged.task.deleted_at, Some(T0 + 200));
    assert_eq!(
        listed_ids(list_deleted_tasks(&database).await.unwrap()),
        expected,
        "a repeated delete does not change deleted_at or reorder the list"
    );
    assert_eq!(
        count(&database, "activity_events").await,
        events_after_deletes,
        "a repeated delete writes no event"
    );

    assert!(
        restore_task(&database, &b.id, T0 + 500)
            .await
            .unwrap()
            .changed
    );
    assert_eq!(
        listed_ids(list_deleted_tasks(&database).await.unwrap()),
        vec![d.id.clone(), c.id.clone(), a.id.clone()]
    );
    assert!(list_tasks(&database)
        .await
        .unwrap()
        .iter()
        .any(|task| task.id == b.id));

    let re_deleted = delete_task(&database, &b.id, T0 + 600).await.unwrap();
    assert!(re_deleted.changed);
    assert_eq!(re_deleted.task.deleted_at, Some(T0 + 600));
    assert_eq!(
        listed_ids(list_deleted_tasks(&database).await.unwrap()),
        vec![b.id.clone(), d.id.clone(), c.id.clone(), a.id.clone()]
    );
    assert_eq!(count(&database, "tasks").await, 5);
    assert_eq!(count(&database, "activity_events").await, 11);
}

#[tokio::test]
async fn repeated_delete_and_restore_are_idempotent_and_redelete_is_a_new_operation() {
    let tmp = tempdir().unwrap();
    let database = open_db(tmp.path()).await;
    let created = create_task(&database, "Lifecycle", None, None, None, None, T0)
        .await
        .unwrap();

    let first_delete = delete_task(&database, &created.id, T0 + 10).await.unwrap();
    assert!(first_delete.changed);
    assert_eq!(first_delete.task.deleted_at, Some(T0 + 10));
    assert_eq!(first_delete.task.updated_at, T0 + 10);
    let row_after_delete = raw_task_row(&database, &created.id).await;
    let events_after_delete = task_events(&database, &created.id).await;
    assert_eq!(
        event_types(&events_after_delete),
        vec!["TASK_CREATED", "TASK_DELETED"]
    );
    let first_delete_event_id = events_after_delete[1].id.clone();
    let first_delete_dedupe = events_after_delete[1].dedupe_key.clone();

    let second_delete = delete_task(&database, &created.id, T0 + 20).await.unwrap();
    assert!(!second_delete.changed);
    assert_eq!(second_delete.task, first_delete.task);
    assert_eq!(raw_task_row(&database, &created.id).await, row_after_delete);
    assert_eq!(
        task_events(&database, &created.id).await,
        events_after_delete
    );

    let first_restore = restore_task(&database, &created.id, T0 + 30).await.unwrap();
    assert!(first_restore.changed);
    assert_eq!(first_restore.task.deleted_at, None);
    assert_eq!(first_restore.task.updated_at, T0 + 30);
    assert_eq!(first_restore.task.created_at, T0);
    let row_after_restore = raw_task_row(&database, &created.id).await;
    let events_after_restore = task_events(&database, &created.id).await;
    assert_eq!(
        event_types(&events_after_restore),
        vec!["TASK_CREATED", "TASK_DELETED", "TASK_RESTORED"]
    );
    let first_restore_event_id = events_after_restore[2].id.clone();
    let first_restore_dedupe = events_after_restore[2].dedupe_key.clone();

    let second_restore = restore_task(&database, &created.id, T0 + 40).await.unwrap();
    assert!(!second_restore.changed);
    assert_eq!(second_restore.task, first_restore.task);
    assert_eq!(
        raw_task_row(&database, &created.id).await,
        row_after_restore
    );
    assert_eq!(
        task_events(&database, &created.id).await,
        events_after_restore
    );

    // Deleting a restored Task again is a new operation on the same row: new deleted_at,
    // new TASK_DELETED event id/dedupe key, never a duplicate Task.
    let re_delete = delete_task(&database, &created.id, T0 + 50).await.unwrap();
    assert!(re_delete.changed);
    assert_eq!(re_delete.task.id, created.id);
    assert_eq!(re_delete.task.deleted_at, Some(T0 + 50));
    assert_eq!(re_delete.task.updated_at, T0 + 50);
    assert_eq!(re_delete.task.created_at, T0);
    let re_delete_events = task_events(&database, &created.id).await;
    assert_eq!(
        event_types(&re_delete_events),
        vec![
            "TASK_CREATED",
            "TASK_DELETED",
            "TASK_RESTORED",
            "TASK_DELETED"
        ]
    );
    let second_delete_event = &re_delete_events[3];
    assert_ne!(second_delete_event.id, first_delete_event_id);
    assert_ne!(second_delete_event.dedupe_key, first_delete_dedupe);
    assert_eq!(
        second_delete_event.dedupe_key.as_deref(),
        Some(format!("TASK_DELETED:{}:{}", created.id, second_delete_event.id).as_str())
    );
    assert_eq!(second_delete_event.occurred_at, Some(T0 + 50));
    assert_eq!(second_delete_event.collected_at, T0 + 50);
    assert_eq!(
        second_delete_event.payload(),
        json!({ "status": "BACKLOG" })
    );

    let re_restore = restore_task(&database, &created.id, T0 + 60).await.unwrap();
    assert!(re_restore.changed);
    let final_events = task_events(&database, &created.id).await;
    assert_eq!(
        event_types(&final_events),
        vec![
            "TASK_CREATED",
            "TASK_DELETED",
            "TASK_RESTORED",
            "TASK_DELETED",
            "TASK_RESTORED"
        ]
    );
    let second_restore_event = &final_events[4];
    assert_ne!(second_restore_event.id, first_restore_event_id);
    assert_ne!(second_restore_event.dedupe_key, first_restore_dedupe);
    assert_eq!(
        second_restore_event.dedupe_key.as_deref(),
        Some(format!("TASK_RESTORED:{}:{}", created.id, second_restore_event.id).as_str())
    );
    assert_eq!(second_restore_event.occurred_at, Some(T0 + 60));
    assert_eq!(
        second_restore_event.payload(),
        json!({ "status": "BACKLOG" })
    );
    assert_eq!(
        list_tasks(&database).await.unwrap(),
        vec![re_restore.task.clone()]
    );
    assert!(list_deleted_tasks(&database).await.unwrap().is_empty());
    assert_eq!(count(&database, "tasks").await, 1);
    let dedupe_keys: HashSet<&str> = final_events
        .iter()
        .map(|event| event.dedupe_key.as_deref().unwrap())
        .collect();
    assert_eq!(
        dedupe_keys.len(),
        5,
        "every Task event keeps a unique dedupe key"
    );

    // Unknown or blank ids are structured task-not-found and write nothing.
    for bad_id in ["missing-task-id", "   ", ""] {
        let delete_error = delete_task(&database, bad_id, T0 + 70).await.unwrap_err();
        assert_eq!(delete_error.code, "task-not-found");
        let restore_error = restore_task(&database, bad_id, T0 + 70).await.unwrap_err();
        assert_eq!(restore_error.code, "task-not-found");
        assert!(delete_error.message.contains("Task"));
        assert!(!delete_error.message.contains("SQL"));
    }
    assert_eq!(count(&database, "tasks").await, 1);
    assert_eq!(count(&database, "activity_events").await, 5);
}

#[tokio::test]
async fn delete_and_restore_events_snapshot_operation_time_title_and_project_with_controlled_payloads(
) {
    let tmp = tempdir().unwrap();
    let database = open_db(tmp.path()).await;
    insert_project(&database, "project-a", "Project A", "ACTIVE").await;
    insert_project(&database, "project-b", "Project B", "ACTIVE").await;
    let created = create_task(
        &database,
        "Original title",
        Some("body"),
        Some("project-a"),
        None,
        None,
        T0,
    )
    .await
    .unwrap();
    update_task(
        &database,
        &created.id,
        "Edited title",
        Some("body"),
        Some("project-b"),
        Some("HIGH"),
        Some("2025-01-02"),
        T0 + 5,
    )
    .await
    .unwrap();
    assert_eq!(
        count(&database, "activity_events").await,
        1,
        "editing non-status fields does not add an event"
    );

    let deleted = delete_task(&database, &created.id, T0 + 10).await.unwrap();
    let restored = restore_task(&database, &created.id, T0 + 20).await.unwrap();
    let recorded = task_events(&database, &created.id).await;
    assert_eq!(
        event_types(&recorded),
        vec!["TASK_CREATED", "TASK_DELETED", "TASK_RESTORED"]
    );

    // Existing creation event keeps its creation-time title and Project snapshot.
    assert_eq!(recorded[0].title, "Original title");
    assert_eq!(recorded[0].project_id.as_deref(), Some("project-a"));
    assert_eq!(recorded[0].occurred_at, Some(T0));
    assert_eq!(recorded[0].collected_at, T0);
    assert_eq!(recorded[0].payload(), json!({ "status": "BACKLOG" }));

    assert_task_event_envelope(&recorded[1], &deleted.task, "TASK_DELETED", T0 + 10);
    assert_eq!(recorded[1].title, "Edited title");
    assert_eq!(recorded[1].project_id.as_deref(), Some("project-b"));
    assert_eq!(recorded[1].payload(), json!({ "status": "BACKLOG" }));
    let delete_key = format!("TASK_DELETED:{}:{}", created.id, recorded[1].id);
    assert_eq!(recorded[1].dedupe_key.as_deref(), Some(delete_key.as_str()));

    assert_task_event_envelope(&recorded[2], &restored.task, "TASK_RESTORED", T0 + 20);
    assert_eq!(recorded[2].title, "Edited title");
    assert_eq!(recorded[2].project_id.as_deref(), Some("project-b"));
    assert_eq!(recorded[2].payload(), json!({ "status": "BACKLOG" }));
    let restore_key = format!("TASK_RESTORED:{}:{}", created.id, recorded[2].id);
    assert_eq!(
        recorded[2].dedupe_key.as_deref(),
        Some(restore_key.as_str())
    );
    assert_ne!(recorded[1].id, recorded[2].id);
    assert_ne!(recorded[1].dedupe_key, recorded[2].dedupe_key);

    // The old event rows are not rewritten by a delete, restore or later edit.
    let original_created_event = &recorded[0];
    update_task(
        &database,
        &created.id,
        "Later title",
        None,
        None,
        None,
        None,
        T0 + 30,
    )
    .await
    .unwrap();
    let after_edit = task_events(&database, &created.id).await;
    assert_eq!(after_edit, recorded);
    assert_eq!(after_edit[0], *original_created_event);
    assert_eq!(after_edit[1].title, "Edited title");
    assert_eq!(after_edit[1].project_id.as_deref(), Some("project-b"));
}

#[tokio::test]
async fn delete_and_restore_roll_back_with_their_event_when_activity_insert_fails_and_retry_succeeds(
) {
    let tmp = tempdir().unwrap();
    let database = open_db(tmp.path()).await;
    let created = create_task(&database, "Atomic lifecycle", None, None, None, None, T0)
        .await
        .unwrap();
    let done = set_task_status(&database, &created.id, TaskStatus::Done, T0 + 10)
        .await
        .unwrap();
    assert_eq!(done.completed_at, Some(T0 + 10));
    let baseline_row = raw_task_row(&database, &created.id).await;
    let baseline_events = events(&database).await;
    assert_eq!(baseline_events.len(), 2);

    // Delete: the UPDATE runs first, then the event insert fails -> both roll back.
    install_activity_failure_trigger(&database).await;
    let delete_error = delete_task(&database, &created.id, T0 + 20)
        .await
        .unwrap_err();
    assert_eq!(delete_error.code, "database-error");
    assert_eq!(raw_task_row(&database, &created.id).await, baseline_row);
    assert_eq!(events(&database).await, baseline_events);
    assert_eq!(list_tasks(&database).await.unwrap(), vec![done.clone()]);
    assert!(list_deleted_tasks(&database).await.unwrap().is_empty());
    drop_activity_failure_trigger(&database).await;

    let deleted = delete_task(&database, &created.id, T0 + 30).await.unwrap();
    assert!(deleted.changed);
    let deleted_row = raw_task_row(&database, &created.id).await;
    assert_eq!(deleted_row.deleted_at, Some(T0 + 30));
    assert_eq!(deleted_row.updated_at, T0 + 30);
    assert_eq!(deleted_row.status, "DONE");
    assert_eq!(deleted_row.completed_at, Some(T0 + 10));
    assert_eq!(count(&database, "tasks").await, 1);
    let deleted_events = events(&database).await;
    assert_eq!(deleted_events.len(), 3);
    assert_eq!(deleted_events[2].event_type, "TASK_DELETED");
    assert_eq!(deleted_events[2].occurred_at, Some(T0 + 30));
    assert!(list_tasks(&database).await.unwrap().is_empty());
    assert_eq!(
        list_deleted_tasks(&database).await.unwrap(),
        vec![deleted.task.clone()]
    );

    // Restore: same failure injection; the Task must stay deleted with unchanged timestamps
    // and the TASK_RESTORED event must not be committed on its own.
    install_activity_failure_trigger(&database).await;
    let restore_error = restore_task(&database, &created.id, T0 + 40)
        .await
        .unwrap_err();
    assert_eq!(restore_error.code, "database-error");
    assert_eq!(raw_task_row(&database, &created.id).await, deleted_row);
    assert_eq!(events(&database).await, deleted_events);
    assert!(list_tasks(&database).await.unwrap().is_empty());
    assert_eq!(
        list_deleted_tasks(&database).await.unwrap(),
        vec![deleted.task.clone()]
    );
    assert!(list_visible_activity_events(&database)
        .await
        .unwrap()
        .is_empty());
    drop_activity_failure_trigger(&database).await;

    let restored = restore_task(&database, &created.id, T0 + 50).await.unwrap();
    assert!(restored.changed);
    let restored_row = raw_task_row(&database, &created.id).await;
    assert_eq!(restored_row.deleted_at, None);
    assert_eq!(restored_row.updated_at, T0 + 50);
    assert_eq!(restored_row.status, "DONE");
    assert_eq!(restored_row.completed_at, Some(T0 + 10));
    assert_eq!(restored_row.title, baseline_row.title);
    assert_eq!(restored_row.created_at, baseline_row.created_at);
    assert_eq!(
        list_tasks(&database).await.unwrap(),
        vec![restored.task.clone()]
    );
    assert!(list_deleted_tasks(&database).await.unwrap().is_empty());
    let final_events = events(&database).await;
    assert_eq!(final_events.len(), 4);
    assert_eq!(final_events[..2], baseline_events[..]);
    assert_eq!(final_events[3].event_type, "TASK_RESTORED");
    assert_eq!(final_events[3].occurred_at, Some(T0 + 50));
    assert_eq!(final_events[3].collected_at, T0 + 50);
    assert_eq!(count(&database, "tasks").await, 1);
}

#[tokio::test]
async fn visible_activity_hides_deleted_task_history_and_restore_brings_back_the_same_rows() {
    let tmp = tempdir().unwrap();
    let database = open_db(tmp.path()).await;
    let created = create_task(
        &database,
        "Historic",
        Some("body"),
        None,
        Some("LOW"),
        None,
        T0,
    )
    .await
    .unwrap();
    set_task_status(&database, &created.id, TaskStatus::Todo, T0 + 10)
        .await
        .unwrap();
    set_task_status(&database, &created.id, TaskStatus::Done, T0 + 20)
        .await
        .unwrap();
    let visible_before: Vec<ActivityEvent> = list_visible_activity_events(&database).await.unwrap();
    let raw_before = events(&database).await;
    assert_eq!(visible_before.len(), 3);
    assert_eq!(
        visible_before
            .iter()
            .map(|event| event.id.clone())
            .collect::<Vec<_>>(),
        raw_before
            .iter()
            .rev()
            .map(|event| event.id.clone())
            .collect::<Vec<_>>(),
        "visible events are newest occurred_at first"
    );

    let deleted = delete_task(&database, &created.id, T0 + 30).await.unwrap();
    assert!(deleted.changed);
    assert!(
        list_visible_activity_events(&database)
            .await
            .unwrap()
            .is_empty(),
        "all TASK_* history for a deleted Task is hidden by default"
    );
    let raw_deleted = events(&database).await;
    assert_eq!(raw_deleted.len(), 4);
    assert_eq!(
        raw_deleted[..3],
        raw_before[..],
        "delete does not modify existing ActivityEvent rows"
    );
    assert_eq!(raw_deleted[3].event_type, "TASK_DELETED");
    assert_eq!(raw_deleted[3].occurred_at, Some(T0 + 30));

    let restored = restore_task(&database, &created.id, T0 + 40).await.unwrap();
    assert!(restored.changed);
    let visible_after = list_visible_activity_events(&database).await.unwrap();
    assert_eq!(visible_after.len(), 5);
    for original in &visible_before {
        let current = visible_after
            .iter()
            .find(|event| event.id == original.id)
            .expect("the same original event is visible again after restore");
        assert_eq!(
            current, original,
            "id, title, payload, occurred_at and collected_at are unchanged"
        );
    }
    let recorded = task_events(&database, &created.id).await;
    assert_eq!(recorded.len(), 5);
    assert_eq!(recorded[..3], raw_before[..]);
    assert_eq!(recorded[0].title, "Historic");
    assert_eq!(recorded[0].payload(), json!({ "status": "BACKLOG" }));
    assert_eq!(recorded[0].occurred_at, Some(T0));
    assert_eq!(recorded[0].collected_at, T0);
    assert_eq!(recorded[1].occurred_at, Some(T0 + 10));
    assert_eq!(recorded[2].occurred_at, Some(T0 + 20));
    assert_eq!(recorded[3].event_type, "TASK_DELETED");
    assert_eq!(recorded[3].occurred_at, Some(T0 + 30));
    assert_eq!(recorded[4].event_type, "TASK_RESTORED");
    assert_eq!(recorded[4].occurred_at, Some(T0 + 40));
    assert_eq!(
        visible_after
            .iter()
            .map(|event| event.id.clone())
            .collect::<Vec<_>>(),
        vec![
            recorded[4].id.clone(),
            recorded[3].id.clone(),
            recorded[2].id.clone(),
            recorded[1].id.clone(),
            recorded[0].id.clone()
        ],
        "visible events are ordered newest operation first"
    );

    // Deleting again hides the original and lifecycle events alike; the raw history only
    // grows by the new TASK_DELETED event.
    assert!(
        delete_task(&database, &created.id, T0 + 50)
            .await
            .unwrap()
            .changed
    );
    assert!(list_visible_activity_events(&database)
        .await
        .unwrap()
        .is_empty());
    let raw_after_second_delete = events(&database).await;
    assert_eq!(raw_after_second_delete.len(), 6);
    assert_eq!(raw_after_second_delete[..5], recorded[..]);
    assert_eq!(raw_after_second_delete[5].event_type, "TASK_DELETED");
    assert_eq!(count(&database, "tasks").await, 1);
}

#[tokio::test]
async fn visible_activity_read_keeps_non_task_sources_and_orders_known_times_before_unknown() {
    let tmp = tempdir().unwrap();
    let database = open_db(tmp.path()).await;
    let active = create_task(&database, "Active task", None, None, None, None, T0)
        .await
        .unwrap();
    let hidden = create_task(&database, "Hidden task", None, None, None, None, T0 + 1)
        .await
        .unwrap();
    delete_task(&database, &hidden.id, T0 + 2).await.unwrap();
    let active_created_id = task_events(&database, &active.id).await[0].id.clone();

    // A non-TASK source whose source_id happens to equal the deleted Task's id must stay
    // visible: only `source_type = 'TASK'` rows are filtered through the Task lifecycle.
    insert_raw_activity(
        &database,
        "e-git",
        None,
        "GIT",
        &hidden.id,
        "GIT_COMMIT_CREATED",
        "Git commit",
        Some(300),
        10,
    )
    .await;
    insert_raw_activity(
        &database,
        "e-github",
        None,
        "GITHUB",
        "pr-1",
        "GITHUB_PR_OPENED",
        "PR opened",
        Some(300),
        30,
    )
    .await;
    insert_raw_activity(
        &database,
        "e-agent",
        None,
        "AGENT",
        "sess-1",
        "AGENT_SESSION_STARTED",
        "Session",
        Some(100),
        50,
    )
    .await;
    insert_raw_activity(
        &database,
        "e-system-unknown",
        None,
        "SYSTEM",
        "sys-1",
        "SYSTEM_NOTICE",
        "Unknown time",
        None,
        500,
    )
    .await;
    insert_raw_activity(
        &database,
        "e-orphan-task",
        None,
        "TASK",
        "missing-task",
        "TASK_CREATED",
        "Orphan",
        Some(400),
        60,
    )
    .await;
    insert_raw_activity(
        &database,
        "e-active-task",
        None,
        "TASK",
        &active.id,
        "TASK_CREATED",
        "Raw active",
        Some(350),
        70,
    )
    .await;

    let visible = list_visible_activity_events(&database).await.unwrap();
    let ids: Vec<&str> = visible.iter().map(|event| event.id.as_str()).collect();
    assert_eq!(
        ids,
        vec![
            active_created_id.as_str(),
            "e-active-task",
            "e-github",
            "e-git",
            "e-agent",
            "e-system-unknown"
        ],
        "known occurred_at descending, then collected_at descending, then id ascending; \
         unknown occurred_at last; TASK events of the deleted Task and orphan TASK rows hidden"
    );
    assert!(!ids.contains(&"e-orphan-task"));
    assert!(!visible
        .iter()
        .any(|event| event.source_type == "TASK" && event.source_id == hidden.id));
    let git = visible.iter().find(|event| event.id == "e-git").unwrap();
    assert_eq!(git.source_type, "GIT");
    assert_eq!(git.source_id, hidden.id);
    assert_eq!(
        visible
            .iter()
            .filter(|event| event.source_type == "TASK" && event.source_id == active.id)
            .count(),
        2
    );
    assert!(visible
        .iter()
        .any(|event| event.event_type == "GIT_COMMIT_CREATED"));
    assert!(visible
        .iter()
        .any(|event| event.event_type == "GITHUB_PR_OPENED"));
    assert!(visible
        .iter()
        .any(|event| event.event_type == "AGENT_SESSION_STARTED"));
    assert!(visible
        .iter()
        .any(|event| event.event_type == "SYSTEM_NOTICE"));

    // Typed read model consumed by 0009: camelCase ActivityEvent fields, raw payload JSON.
    let active_created = visible
        .iter()
        .find(|event| event.event_type == "TASK_CREATED" && event.source_id == active.id)
        .unwrap();
    let value = serde_json::to_value(active_created).unwrap();
    assert_eq!(value["id"], active_created.id);
    assert_eq!(value["sourceType"], "TASK");
    assert_eq!(value["sourceId"], active.id);
    assert_eq!(value["eventType"], "TASK_CREATED");
    assert_eq!(value["title"], "Active task");
    assert_eq!(value["occurredAt"], T0);
    assert_eq!(value["collectedAt"], T0);
    assert_eq!(value["timeSource"], "user_operation");
    assert_eq!(value["isBackfilled"], false);
    assert_eq!(
        value["payloadJson"],
        json!({ "status": "BACKLOG" }).to_string()
    );
    assert_eq!(value["dedupeKey"], format!("task:{}:created", active.id));
    assert_eq!(value["projectId"], Value::Null);
    assert!(value.get("source_type").is_none());
}

#[tokio::test]
async fn concurrent_duplicate_deletes_and_restores_emit_exactly_one_event_each() {
    let tmp = tempdir().unwrap();
    let database = open_db(tmp.path()).await;
    let task = create_task(
        &database,
        "Racing lifecycle clicks",
        None,
        None,
        None,
        None,
        T0,
    )
    .await
    .unwrap();

    let mut handles = Vec::new();
    for _ in 0..8 {
        let database = database.clone();
        let task_id = task.id.clone();
        handles.push(tokio::spawn(async move {
            delete_task(&database, &task_id, T0 + 1).await
        }));
    }
    let mut changed_count = 0;
    for handle in handles {
        let outcome = handle.await.unwrap().unwrap();
        if outcome.changed {
            changed_count += 1;
        }
        assert_eq!(outcome.task.deleted_at, Some(T0 + 1));
        assert_eq!(outcome.task.updated_at, T0 + 1);
    }
    assert_eq!(
        changed_count, 1,
        "only the first serialized delete is an actual operation"
    );
    let after_delete = task_events(&database, &task.id).await;
    assert_eq!(
        event_types(&after_delete),
        vec!["TASK_CREATED", "TASK_DELETED"]
    );
    assert!(list_tasks(&database).await.unwrap().is_empty());
    assert_eq!(list_deleted_tasks(&database).await.unwrap().len(), 1);
    assert!(list_visible_activity_events(&database)
        .await
        .unwrap()
        .is_empty());

    let mut handles = Vec::new();
    for _ in 0..8 {
        let database = database.clone();
        let task_id = task.id.clone();
        handles.push(tokio::spawn(async move {
            restore_task(&database, &task_id, T0 + 2).await
        }));
    }
    let mut changed_count = 0;
    for handle in handles {
        let outcome = handle.await.unwrap().unwrap();
        if outcome.changed {
            changed_count += 1;
        }
        assert_eq!(outcome.task.deleted_at, None);
        assert_eq!(outcome.task.updated_at, T0 + 2);
    }
    assert_eq!(
        changed_count, 1,
        "only the first serialized restore is an actual operation"
    );
    let after_restore = task_events(&database, &task.id).await;
    assert_eq!(
        event_types(&after_restore),
        vec!["TASK_CREATED", "TASK_DELETED", "TASK_RESTORED"]
    );
    assert_eq!(count(&database, "tasks").await, 1);
    assert_eq!(count(&database, "activity_events").await, 3);
    assert_eq!(list_tasks(&database).await.unwrap().len(), 1);
    assert!(list_deleted_tasks(&database).await.unwrap().is_empty());
    assert_eq!(
        list_visible_activity_events(&database).await.unwrap().len(),
        3
    );
}

/// 0009 read boundary: the typed Activity read behind `list_activity_events` is repeatable
/// and pure (it never appends events), and it keeps the 0008 visibility, ordering and
/// unknown-occurrence rules for real TASK_* history plus a raw non-TASK observation.
#[tokio::test]
async fn visible_activity_read_is_repeatable_pure_and_hides_then_restores_original_history() {
    // The typed IPC command is a thin wrapper around this service; referencing it here fails
    // to compile if the 0009 entry point is removed or renamed.
    let _command = devdesk_lib::commands::list_activity_events;
    let tmp = tempdir().unwrap();
    let database = open_db(tmp.path()).await;
    let task = create_task(
        &database,
        "Timeline read boundary",
        None,
        None,
        None,
        None,
        T0,
    )
    .await
    .unwrap();
    set_task_status(&database, &task.id, TaskStatus::InProgress, T0 + 1)
        .await
        .unwrap();
    set_task_status(&database, &task.id, TaskStatus::Done, T0 + 2)
        .await
        .unwrap();
    insert_raw_activity(
        &database,
        "timeline-unknown",
        None,
        "SYSTEM",
        "detector-1",
        "SYSTEM_OBSERVED_CHANGE",
        "Observed without an occurrence time",
        None,
        T0 + 50,
    )
    .await;

    let count_before = count(&database, "activity_events").await;
    assert_eq!(count_before, 4);
    let first = list_visible_activity_events(&database).await.unwrap();
    let second = list_visible_activity_events(&database).await.unwrap();
    let third = list_visible_activity_events(&database).await.unwrap();
    assert_eq!(first, second, "repeated reads return identical rows");
    assert_eq!(second, third, "repeated reads return identical rows");
    assert_eq!(
        count(&database, "activity_events").await,
        count_before,
        "reading the timeline never appends ActivityEvents"
    );
    assert_eq!(count(&database, "tasks").await, 1);

    let types: Vec<&str> = first
        .iter()
        .map(|event| event.event_type.as_str())
        .collect();
    assert_eq!(
        types,
        vec![
            "TASK_COMPLETED",
            "TASK_STATUS_CHANGED",
            "TASK_CREATED",
            "SYSTEM_OBSERVED_CHANGE"
        ],
        "known occurred_at descending; unknown occurrence last"
    );
    let unknown = first.last().unwrap();
    assert_eq!(unknown.id, "timeline-unknown");
    assert_eq!(unknown.occurred_at, None);
    assert_eq!(unknown.collected_at, T0 + 50);
    assert_eq!(unknown.source_type, "SYSTEM");
    assert_eq!(first[0].source_type, "TASK");
    assert_eq!(first[0].title, "Timeline read boundary");
    let original_rows = first;

    delete_task(&database, &task.id, T0 + 100).await.unwrap();
    let during_delete = list_visible_activity_events(&database).await.unwrap();
    assert_eq!(during_delete.len(), 1);
    assert_eq!(during_delete[0].id, "timeline-unknown");
    assert_eq!(count(&database, "activity_events").await, 5);

    restore_task(&database, &task.id, T0 + 200).await.unwrap();
    let after_restore = list_visible_activity_events(&database).await.unwrap();
    let after_restore_again = list_visible_activity_events(&database).await.unwrap();
    assert_eq!(after_restore, after_restore_again);
    assert_eq!(count(&database, "activity_events").await, 6);
    assert_eq!(after_restore.len(), 6);
    for original in &original_rows {
        assert!(
            after_restore.contains(original),
            "original row {} must survive unchanged",
            original.id
        );
    }
    let new_types: Vec<&str> = after_restore
        .iter()
        .filter(|event| !original_rows.contains(event))
        .map(|event| event.event_type.as_str())
        .collect();
    assert_eq!(new_types, vec!["TASK_RESTORED", "TASK_DELETED"]);
}
