//! SQLite repository for personal Tasks and the `TASK_*` ActivityEvents their operations
//! produce. Every operation that changes a Task and its matching event runs in one short
//! `BEGIN IMMEDIATE` transaction: the Task row and the event either both commit or both roll
//! back (ADR-0017). The repository never derives events by scanning the Tasks table.

use serde_json::{json, Value};
use sqlx::sqlite::SqliteRow;
use sqlx::{Row, SqliteConnection, SqlitePool};
use uuid::Uuid;

use crate::domain::{Task, TaskPriority, TaskStatus};

pub const TASK_EVENT_SOURCE_TYPE: &str = "TASK";
pub const TASK_EVENT_TIME_SOURCE: &str = "user_operation";
pub const TASK_CREATED_EVENT: &str = "TASK_CREATED";
pub const TASK_STATUS_CHANGED_EVENT: &str = "TASK_STATUS_CHANGED";
pub const TASK_COMPLETED_EVENT: &str = "TASK_COMPLETED";
pub const TASK_DELETED_EVENT: &str = "TASK_DELETED";
pub const TASK_RESTORED_EVENT: &str = "TASK_RESTORED";

/// Validated values for creating one Task. The service has already trimmed/validated the
/// title, normalized empty descriptions/Project ids to `None`, parsed the priority and
/// checked/normalized the local calendar due date.
pub struct NewTaskInput<'a> {
    pub id: &'a str,
    pub title: &'a str,
    pub description: Option<&'a str>,
    pub project_id: Option<&'a str>,
    pub priority: Option<TaskPriority>,
    pub due_date: Option<&'a str>,
    pub now: i64,
}

/// Validated values for editing the non-status fields of one Task.
pub struct UpdateTaskInput<'a> {
    pub task_id: &'a str,
    pub title: &'a str,
    pub description: Option<&'a str>,
    pub project_id: Option<&'a str>,
    pub priority: Option<TaskPriority>,
    pub due_date: Option<&'a str>,
    pub now: i64,
}

#[derive(Debug)]
pub enum CreateTaskResult {
    Created(Task),
    ProjectNotFound,
}

#[derive(Debug)]
pub enum UpdateTaskResult {
    Updated(Task),
    /// The submitted title/description/Project equal the current row: no write, no event.
    Unchanged(Task),
    NotFound,
    ProjectNotFound,
}

#[derive(Debug)]
pub enum SetTaskStatusResult {
    Changed(Task),
    /// The Task already has the requested status: no timestamp, no event, no write.
    Unchanged(Task),
    NotFound,
}

#[derive(Debug)]
pub enum DeleteTaskResult {
    /// The Task was live: `deleted_at` / `updated_at` were written and one TASK_DELETED
    /// event was appended in the same transaction.
    Deleted(Task),
    /// The Task was already deleted: complete no-op (no write, no timestamp or event change).
    Unchanged(Task),
    NotFound,
}

#[derive(Debug)]
pub enum RestoreTaskResult {
    /// The Task was deleted: `deleted_at` was cleared, `updated_at` written and one
    /// TASK_RESTORED event appended in the same transaction.
    Restored(Task),
    /// The Task was already live: complete no-op (no write, no timestamp or event change).
    Unchanged(Task),
    NotFound,
}

pub struct TaskRepository<'a> {
    pool: &'a SqlitePool,
}

impl<'a> TaskRepository<'a> {
    pub fn new(pool: &'a SqlitePool) -> Self {
        Self { pool }
    }

    /// Live Tasks only, in a deterministic order: priority weight descending
    /// (URGENT > HIGH > MEDIUM > LOW > unset), then due date ascending with unset last,
    /// then creation time, then UUID. Reads never create or change ActivityEvents.
    pub async fn list_tasks(&self) -> Result<Vec<Task>, sqlx::Error> {
        let rows = sqlx::query(
            "SELECT id, title, description, status, priority, due_date, project_id, \
             created_at, updated_at, completed_at, deleted_at \
             FROM tasks WHERE deleted_at IS NULL \
             ORDER BY \
               CASE priority \
                 WHEN 'URGENT' THEN 4 \
                 WHEN 'HIGH' THEN 3 \
                 WHEN 'MEDIUM' THEN 2 \
                 WHEN 'LOW' THEN 1 \
                 ELSE 0 \
               END DESC, \
               CASE WHEN due_date IS NULL THEN 1 ELSE 0 END ASC, \
               due_date ASC, \
               created_at ASC, \
               id ASC",
        )
        .fetch_all(self.pool)
        .await?;
        rows.iter().map(task_from_row).collect()
    }

    /// Soft-deleted Tasks only, for the explicit restore entry. Deterministic order:
    /// `deleted_at DESC` (most recently deleted first), then UUID ASC. The active
    /// `list_tasks` read and this deleted-only read are disjoint. Pure read.
    pub async fn list_deleted_tasks(&self) -> Result<Vec<Task>, sqlx::Error> {
        let rows = sqlx::query(
            "SELECT id, title, description, status, priority, due_date, project_id, \
             created_at, updated_at, completed_at, deleted_at \
             FROM tasks WHERE deleted_at IS NOT NULL \
             ORDER BY deleted_at DESC, id ASC",
        )
        .fetch_all(self.pool)
        .await?;
        rows.iter().map(task_from_row).collect()
    }

    /// Inserts a BACKLOG Task with the supplied (already validated) priority / local
    /// calendar due date, NULL completed_at, and its TASK_CREATED event in one transaction.
    /// A non-NULL Project must exist in the same transaction; otherwise nothing is written.
    pub async fn create_task(
        &self,
        input: &NewTaskInput<'_>,
    ) -> Result<CreateTaskResult, sqlx::Error> {
        let mut transaction = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        if let Some(project_id) = input.project_id {
            if !project_exists(&mut transaction, project_id).await? {
                transaction.rollback().await?;
                return Ok(CreateTaskResult::ProjectNotFound);
            }
        }

        let task = Task {
            id: input.id.to_string(),
            title: input.title.to_string(),
            description: input.description.map(str::to_string),
            status: TaskStatus::Backlog,
            priority: input.priority,
            due_date: input.due_date.map(str::to_string),
            project_id: input.project_id.map(str::to_string),
            created_at: input.now,
            updated_at: input.now,
            completed_at: None,
            deleted_at: None,
        };
        sqlx::query(
            "INSERT INTO tasks \
             (id, title, description, status, priority, due_date, project_id, \
              created_at, updated_at, completed_at, deleted_at) \
             VALUES (?, ?, ?, 'BACKLOG', ?, ?, ?, ?, ?, NULL, NULL)",
        )
        .bind(&task.id)
        .bind(&task.title)
        .bind(task.description.as_deref())
        .bind(task.priority.map(TaskPriority::as_str))
        .bind(task.due_date.as_deref())
        .bind(task.project_id.as_deref())
        .bind(task.created_at)
        .bind(task.updated_at)
        .execute(&mut *transaction)
        .await?;

        // Failure here (for example the test-only abort trigger) returns early; the open
        // transaction is rolled back on drop, so the Task insert above disappears too.
        insert_task_event(
            &mut transaction,
            &task,
            TASK_CREATED_EVENT,
            json!({ "status": TaskStatus::Backlog.as_str() }),
            input.now,
        )
        .await?;
        transaction.commit().await?;
        Ok(CreateTaskResult::Created(task))
    }

    /// Edits title/description/Project/priority/due date. `status` and `completed_at` are
    /// never touched, so editing a DONE Task keeps its completion time. No ActivityEvent is
    /// emitted: this slice only records user-confirmable create/status/completion activity.
    /// The equality check covers every editable field, so an unchanged save is a real no-op.
    pub async fn update_task(
        &self,
        input: &UpdateTaskInput<'_>,
    ) -> Result<UpdateTaskResult, sqlx::Error> {
        let mut transaction = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        let Some(existing) = fetch_task(&mut transaction, input.task_id).await? else {
            transaction.rollback().await?;
            return Ok(UpdateTaskResult::NotFound);
        };
        if let Some(project_id) = input.project_id {
            if !project_exists(&mut transaction, project_id).await? {
                transaction.rollback().await?;
                return Ok(UpdateTaskResult::ProjectNotFound);
            }
        }

        let description = input.description.map(str::to_string);
        let project_id = input.project_id.map(str::to_string);
        let priority = input.priority;
        let due_date = input.due_date.map(str::to_string);
        if existing.title == input.title
            && existing.description == description
            && existing.project_id == project_id
            && existing.priority == priority
            && existing.due_date == due_date
        {
            transaction.rollback().await?;
            return Ok(UpdateTaskResult::Unchanged(existing));
        }

        sqlx::query(
            "UPDATE tasks SET title = ?, description = ?, project_id = ?, priority = ?, \
             due_date = ?, updated_at = ? \
             WHERE id = ? AND deleted_at IS NULL",
        )
        .bind(input.title)
        .bind(description.as_deref())
        .bind(project_id.as_deref())
        .bind(priority.map(TaskPriority::as_str))
        .bind(due_date.as_deref())
        .bind(input.now)
        .bind(input.task_id)
        .execute(&mut *transaction)
        .await?;

        let updated = Task {
            id: existing.id,
            title: input.title.to_string(),
            description,
            status: existing.status,
            priority,
            due_date,
            project_id,
            created_at: existing.created_at,
            updated_at: input.now,
            completed_at: existing.completed_at,
            deleted_at: existing.deleted_at,
        };
        transaction.commit().await?;
        Ok(UpdateTaskResult::Updated(updated))
    }

    /// Moves a Task to any of the six statuses. Entering DONE writes `completed_at = now`;
    /// every non-DONE target (leaving DONE, or staying outside DONE) stores NULL. Any real
    /// change writes exactly one event: TASK_COMPLETED when the target is DONE, otherwise
    /// TASK_STATUS_CHANGED. A repeated move to the current status is a complete no-op: no
    /// UPDATE, no timestamp change and no event. `BEGIN IMMEDIATE` serializes concurrent
    /// duplicate clicks, so the second observes the first commit and becomes that no-op.
    pub async fn set_task_status(
        &self,
        task_id: &str,
        target: TaskStatus,
        now: i64,
    ) -> Result<SetTaskStatusResult, sqlx::Error> {
        let mut transaction = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        let Some(existing) = fetch_task(&mut transaction, task_id).await? else {
            transaction.rollback().await?;
            return Ok(SetTaskStatusResult::NotFound);
        };
        if existing.status == target {
            transaction.rollback().await?;
            return Ok(SetTaskStatusResult::Unchanged(existing));
        }

        let from_status = existing.status;
        let completed_at = match target {
            TaskStatus::Done => Some(now),
            // Leaving DONE clears it; CANCELLED and every other non-DONE status is never
            // "complete" and always stores NULL.
            _ => None,
        };
        sqlx::query(
            "UPDATE tasks SET status = ?, completed_at = ?, updated_at = ? \
             WHERE id = ? AND deleted_at IS NULL",
        )
        .bind(target.as_str())
        .bind(completed_at)
        .bind(now)
        .bind(task_id)
        .execute(&mut *transaction)
        .await?;

        let updated = Task {
            status: target,
            completed_at,
            updated_at: now,
            ..existing
        };
        let event_type = if target == TaskStatus::Done {
            TASK_COMPLETED_EVENT
        } else {
            TASK_STATUS_CHANGED_EVENT
        };
        // The Task row is already written in this transaction. If the event insert fails,
        // returning early rolls the transaction back and neither side survives.
        insert_task_event(
            &mut transaction,
            &updated,
            event_type,
            json!({
                "fromStatus": from_status.as_str(),
                "toStatus": target.as_str(),
            }),
            now,
        )
        .await?;
        transaction.commit().await?;
        Ok(SetTaskStatusResult::Changed(updated))
    }

    /// Logically deletes a live Task: writes `deleted_at = now` and `updated_at = now`,
    /// leaves every other column (status, completed_at, priority, due date, Project,
    /// content, created_at) untouched, and appends one TASK_DELETED event in the same
    /// `BEGIN IMMEDIATE` transaction. A Task that is already deleted is an idempotent
    /// no-op: no timestamp change and no event. Unknown id => `NotFound`.
    pub async fn delete_task(
        &self,
        task_id: &str,
        now: i64,
    ) -> Result<DeleteTaskResult, sqlx::Error> {
        let mut transaction = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        let Some(existing) = fetch_task_including_deleted(&mut transaction, task_id).await? else {
            transaction.rollback().await?;
            return Ok(DeleteTaskResult::NotFound);
        };
        if existing.deleted_at.is_some() {
            transaction.rollback().await?;
            return Ok(DeleteTaskResult::Unchanged(existing));
        }

        sqlx::query(
            "UPDATE tasks SET deleted_at = ?, updated_at = ? \
             WHERE id = ? AND deleted_at IS NULL",
        )
        .bind(now)
        .bind(now)
        .bind(task_id)
        .execute(&mut *transaction)
        .await?;

        let updated = Task {
            deleted_at: Some(now),
            updated_at: now,
            ..existing
        };
        // Task row already written in this transaction: if the event insert fails the
        // open transaction rolls back and neither the deleted marker nor timestamps survive.
        insert_task_event(
            &mut transaction,
            &updated,
            TASK_DELETED_EVENT,
            json!({ "status": updated.status.as_str() }),
            now,
        )
        .await?;
        transaction.commit().await?;
        Ok(DeleteTaskResult::Deleted(updated))
    }

    /// Restores a soft-deleted Task: clears `deleted_at`, writes `updated_at = now`, and
    /// appends one TASK_RESTORED event in the same `BEGIN IMMEDIATE` transaction. Every
    /// other column (identity, status, completed_at, priority, due date, Project,
    /// content, created_at) is preserved. A Task that is already live is an idempotent
    /// no-op: no timestamp change and no event. Unknown id => `NotFound`.
    pub async fn restore_task(
        &self,
        task_id: &str,
        now: i64,
    ) -> Result<RestoreTaskResult, sqlx::Error> {
        let mut transaction = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        let Some(existing) = fetch_task_including_deleted(&mut transaction, task_id).await? else {
            transaction.rollback().await?;
            return Ok(RestoreTaskResult::NotFound);
        };
        if existing.deleted_at.is_none() {
            transaction.rollback().await?;
            return Ok(RestoreTaskResult::Unchanged(existing));
        }

        sqlx::query(
            "UPDATE tasks SET deleted_at = NULL, updated_at = ? \
             WHERE id = ? AND deleted_at IS NOT NULL",
        )
        .bind(now)
        .bind(task_id)
        .execute(&mut *transaction)
        .await?;

        let updated = Task {
            deleted_at: None,
            updated_at: now,
            ..existing
        };
        // Atomic with the Task UPDATE above, exactly like TASK_DELETED.
        insert_task_event(
            &mut transaction,
            &updated,
            TASK_RESTORED_EVENT,
            json!({ "status": updated.status.as_str() }),
            now,
        )
        .await?;
        transaction.commit().await?;
        Ok(RestoreTaskResult::Restored(updated))
    }
}

fn decode_error(column: &str, value: &str) -> sqlx::Error {
    sqlx::Error::Decode(Box::new(std::io::Error::new(
        std::io::ErrorKind::InvalidData,
        format!("unexpected Task {column} value: {value}"),
    )))
}

fn task_from_row(row: &SqliteRow) -> Result<Task, sqlx::Error> {
    let status_raw: String = row.try_get("status")?;
    let status =
        TaskStatus::parse(&status_raw).ok_or_else(|| decode_error("status", &status_raw))?;
    let priority_raw: Option<String> = row.try_get("priority")?;
    let priority = priority_raw
        .as_deref()
        .map(|raw| TaskPriority::parse(raw).ok_or_else(|| decode_error("priority", raw)))
        .transpose()?;
    Ok(Task {
        id: row.try_get("id")?,
        title: row.try_get("title")?,
        description: row.try_get("description")?,
        status,
        priority,
        due_date: row.try_get("due_date")?,
        project_id: row.try_get("project_id")?,
        created_at: row.try_get("created_at")?,
        updated_at: row.try_get("updated_at")?,
        completed_at: row.try_get("completed_at")?,
        deleted_at: row.try_get("deleted_at")?,
    })
}

async fn fetch_task(
    connection: &mut SqliteConnection,
    task_id: &str,
) -> Result<Option<Task>, sqlx::Error> {
    let row = sqlx::query(
        "SELECT id, title, description, status, priority, due_date, project_id, \
         created_at, updated_at, completed_at, deleted_at \
         FROM tasks WHERE id = ? AND deleted_at IS NULL",
    )
    .bind(task_id)
    .fetch_optional(&mut *connection)
    .await?;
    row.as_ref().map(task_from_row).transpose()
}

/// Reads a Task row regardless of its `deleted_at` marker. Used only by the explicit
/// lifecycle operations (idempotent delete / restore); live-only edits keep `fetch_task`.
async fn fetch_task_including_deleted(
    connection: &mut SqliteConnection,
    task_id: &str,
) -> Result<Option<Task>, sqlx::Error> {
    let row = sqlx::query(
        "SELECT id, title, description, status, priority, due_date, project_id, \
         created_at, updated_at, completed_at, deleted_at \
         FROM tasks WHERE id = ?",
    )
    .bind(task_id)
    .fetch_optional(&mut *connection)
    .await?;
    row.as_ref().map(task_from_row).transpose()
}

async fn project_exists(
    connection: &mut SqliteConnection,
    project_id: &str,
) -> Result<bool, sqlx::Error> {
    let found: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM projects WHERE id = ?")
        .bind(project_id)
        .fetch_one(&mut *connection)
        .await?;
    Ok(found > 0)
}

/// Appends one internal TASK_* ActivityEvent inside the caller's transaction.
///
/// - `source_type` is always `TASK` and `source_id` is the Task UUID.
/// - `project_id` is the Task's Project at operation time (history is never rewritten).
/// - `title` snapshots the Task title at operation time; Task content never goes to logs.
/// - `occurred_at` and `collected_at` are both the single user-operation timestamp supplied
///   by the caller, stored in separate columns; `time_source = user_operation` and
///   `is_backfilled = 0` because DevDesk directly confirms this operation when it happens.
async fn insert_task_event(
    connection: &mut SqliteConnection,
    task: &Task,
    event_type: &str,
    payload: Value,
    now: i64,
) -> Result<(), sqlx::Error> {
    let event_id = Uuid::new_v4().to_string();
    let payload_json = payload.to_string();
    // TASK_CREATED is naturally unique per Task. Every actual transition gets its own
    // commit, so the event UUID makes the dedupe key unique even when two transitions share
    // a millisecond or revisit the same status later. Repeated same-status requests never
    // reach this insert.
    let dedupe_key = if event_type == TASK_CREATED_EVENT {
        format!("task:{}:created", task.id)
    } else {
        format!("{event_type}:{}:{event_id}", task.id)
    };
    sqlx::query(
        "INSERT INTO activity_events \
         (id, project_id, source_type, source_id, event_type, title, description, payload_json, \
          occurred_at, collected_at, time_source, is_backfilled, dedupe_key) \
         VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, 0, ?)",
    )
    .bind(&event_id)
    .bind(task.project_id.as_deref())
    .bind(TASK_EVENT_SOURCE_TYPE)
    .bind(&task.id)
    .bind(event_type)
    .bind(&task.title)
    .bind(&payload_json)
    .bind(now)
    .bind(now)
    .bind(TASK_EVENT_TIME_SOURCE)
    .bind(&dedupe_key)
    .execute(&mut *connection)
    .await?;
    Ok(())
}
