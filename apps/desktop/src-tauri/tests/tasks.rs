//! Real temp-SQLite integration tests for the 0006 Task kanban slice.
//!
//! Every test opens a fresh SQLite database under a `tempdir`; no test touches the real
//! application data directory, the network, a Git working copy or any external system.

use std::borrow::Cow;
use std::collections::HashSet;
use std::fs;
use std::path::Path;

use devdesk_lib::application::{inspect_health, list_persistence_checks};
use devdesk_lib::database::{database_file, initialize_database, Database};
use devdesk_lib::domain::{HealthState, Task, TaskError, TaskStatus};
use devdesk_lib::projects::list_projects;
use devdesk_lib::tasks::{create_task, list_tasks, set_task_status, update_task};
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

#[tokio::test]
async fn create_task_starts_in_backlog_with_unset_priority_and_due_date_and_writes_one_created_event(
) {
    let tmp = tempdir().unwrap();
    let database = open_db(tmp.path()).await;

    let task = create_task(&database, "  Ship the kanban  ", Some("  \n  "), None, T0)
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
        let error: TaskError = create_task(&database, blank, None, None, T0)
            .await
            .unwrap_err();
        assert_eq!(error.code, "invalid-input");
    }
    let too_long_title = "x".repeat(201);
    let error = create_task(&database, &too_long_title, None, None, T0)
        .await
        .unwrap_err();
    assert_eq!(error.code, "invalid-input");
    assert_eq!(
        create_task(&database, &"界".repeat(201), None, None, T0)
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

    let error = create_task(&database, "Orphan task", None, Some(&missing), T0)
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
        T0 + 2,
    )
    .await
    .unwrap();
    assert_eq!(unchanged, edited);
    assert_eq!(unchanged.updated_at, T0 + 1);

    // Clearing the Project and clearing the description are both valid.
    let cleared = update_task(&database, &task.id, "New title", Some("   "), None, T0 + 3)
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

    let missing = update_task(&database, "no-such-task", "Title", None, None, T0)
        .await
        .unwrap_err();
    assert_eq!(missing.code, "task-not-found");

    let task = create_task(
        &database,
        "Stable task",
        Some("Keep me"),
        Some("project-a"),
        T0,
    )
    .await
    .unwrap();

    let blank = update_task(&database, &task.id, "   ", None, None, T0 + 1)
        .await
        .unwrap_err();
    assert_eq!(blank.code, "invalid-input");
    let too_long = update_task(&database, &task.id, &"x".repeat(201), None, None, T0 + 1)
        .await
        .unwrap_err();
    assert_eq!(too_long.code, "invalid-input");
    let too_long_description = update_task(
        &database,
        &task.id,
        "Stable task",
        Some(&"y".repeat(10_001)),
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

    let task = create_task(&database, "Finish me", None, Some("project-a"), T0)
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
    let task = create_task(&database, "Idempotent moves", None, None, T0)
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

    let task = create_task(&database, "Original title", None, Some("project-a"), T0)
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
    let task = create_task(&database, "Now it commits", None, None, T0 + 1)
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
    let task = create_task(&database, "Atomic transition", None, Some("project-a"), T0)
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
async fn list_tasks_orders_by_created_at_then_id_and_never_writes_events() {
    let tmp = tempdir().unwrap();
    let database = open_db(tmp.path()).await;
    let mut created = Vec::new();
    for (title, now) in [
        ("later", T0 + 20),
        ("earlier", T0 + 10),
        ("same-time", T0 + 10),
    ] {
        created.push(
            create_task(&database, title, None, None, now)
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
    let task = create_task(&database, "Racing clicks", Some("body"), None, T0)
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
            "github_connection",
            "github_repos",
            "github_sync_repositories",
            "persistence_checks",
            "project_path_git_snapshots",
            "project_paths",
            "project_repos",
            "projects",
            "source_sync_coverage",
            "source_sync_records",
            "sources",
            "tasks",
        ]
    );
    for absent in [
        "task_links",
        "notifications",
        "notification_rules",
        "agent_sessions",
        "github_pull_requests",
        "github_issues",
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
        assert_eq!(found, 0, "{absent} is outside the 0006 slice");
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
    assert_eq!(health.migration_version, 9);
}

#[tokio::test]
async fn task_dto_serializes_stable_camel_case_contract_with_nullable_fields() {
    let tmp = tempdir().unwrap();
    let database = open_db(tmp.path()).await;
    let task = create_task(&database, "Contract", Some("Body"), None, 42)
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
    assert!(value.get("deletedAt").is_none());

    let error = create_task(&database, "   ", None, None, 0)
        .await
        .unwrap_err();
    let error_value = serde_json::to_value(&error).unwrap();
    assert_eq!(error_value["code"], "invalid-input");
    assert!(error_value["message"].as_str().unwrap().contains("标题"));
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
    assert_eq!(health.migration_version, 9);
    assert_eq!(health.migrations.len(), 9);
    assert_eq!(
        health
            .migrations
            .iter()
            .map(|migration| migration.version)
            .collect::<Vec<_>>(),
        vec![1, 2, 3, 4, 5, 6, 7, 8, 9]
    );
    assert!(health.migrations.iter().all(|migration| migration.success));

    // Every pre-existing row survives the additive migration untouched.
    for (table, rows) in [
        ("persistence_checks", 1),
        ("projects", 1),
        ("project_paths", 1),
        ("project_path_git_snapshots", 1),
        ("project_repos", 1),
        ("sources", 3),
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
    assert_eq!(health.migration_version, 9);
    assert_eq!(health.migrations.len(), 9);
    assert_eq!(list_tasks(&reopened).await.unwrap(), vec![task]);
    assert_eq!(count(&reopened, "projects").await, 1);
    assert_eq!(count(&reopened, "project_paths").await, 1);
    assert_eq!(count(&reopened, "project_repos").await, 1);
    assert_eq!(count(&reopened, "sources").await, 3);
    assert_eq!(count(&reopened, "activity_events").await, 1);
    assert_eq!(count(&reopened, "persistence_checks").await, 1);
}
