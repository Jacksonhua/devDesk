//! Application service for personal Tasks (0006).
//!
//! Validates user input and delegates all persistence to `TaskRepository`, which writes a
//! Task row and its matching internal `TASK_*` ActivityEvent in one short transaction. The
//! Task row is the source of truth: there is no background scan, no derived event history
//! and no automatic status change from Agent / GitHub data.

use uuid::Uuid;

use crate::database::Database;
use crate::domain::{Task, TaskError, TaskStatus};
use crate::task_repository::{
    CreateTaskResult, NewTaskInput, SetTaskStatusResult, TaskRepository, UpdateTaskInput,
    UpdateTaskResult,
};

pub const MAX_TASK_TITLE_CHARS: usize = 200;
pub const MAX_TASK_DESCRIPTION_CHARS: usize = 10_000;

fn invalid_input(message: &str) -> TaskError {
    TaskError::new("invalid-input", message)
}

fn task_not_found() -> TaskError {
    TaskError::new("task-not-found", "找不到这个 Task，可能已被移除。")
}

fn project_not_found() -> TaskError {
    TaskError::new(
        "project-not-found",
        "找不到要关联的 Project，可能已被移除。",
    )
}

/// Titles are required and trimmed; the stored title never has leading/trailing whitespace.
/// Length is counted in characters. The DB CHECK repeats the same limits as a final guard.
fn normalize_title(raw: &str) -> Result<String, TaskError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(invalid_input("请输入 Task 标题。"));
    }
    if trimmed.chars().count() > MAX_TASK_TITLE_CHARS {
        return Err(invalid_input("Task 标题不能超过 200 个字符。"));
    }
    Ok(trimmed.to_string())
}

/// An omitted or whitespace-only description is stored as SQL NULL. Non-blank descriptions
/// keep the user's text as entered (only the length is validated).
fn normalize_description(raw: Option<&str>) -> Result<Option<String>, TaskError> {
    let Some(raw) = raw else {
        return Ok(None);
    };
    if raw.trim().is_empty() {
        return Ok(None);
    }
    if raw.chars().count() > MAX_TASK_DESCRIPTION_CHARS {
        return Err(invalid_input("Task 描述不能超过 10000 个字符。"));
    }
    Ok(Some(raw.to_string()))
}

/// `None` or a blank id means "unassociated". No Project is ever guessed or auto-assigned;
/// a non-blank id must exist when the repository validates inside the write transaction.
fn normalize_project_id(raw: Option<&str>) -> Option<String> {
    raw.map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

/// All non-deleted Tasks, ordered by `created_at`, then UUID. Pure read.
pub async fn list_tasks(database: &Database) -> Result<Vec<Task>, TaskError> {
    Ok(TaskRepository::new(database.pool()).list_tasks().await?)
}

/// Creates a BACKLOG Task (priority/due date unset, completed_at NULL) and its single
/// TASK_CREATED ActivityEvent atomically. A non-blank Project id is validated against the
/// Projects table inside the same transaction, including archived Projects; an unknown id
/// fails with `project-not-found` and leaves neither a Task nor an event behind.
pub async fn create_task(
    database: &Database,
    title: &str,
    description: Option<&str>,
    project_id: Option<&str>,
    now: i64,
) -> Result<Task, TaskError> {
    let title = normalize_title(title)?;
    let description = normalize_description(description)?;
    let project_id = normalize_project_id(project_id);
    let id = Uuid::new_v4().to_string();
    let outcome = TaskRepository::new(database.pool())
        .create_task(&NewTaskInput {
            id: &id,
            title: &title,
            description: description.as_deref(),
            project_id: project_id.as_deref(),
            now,
        })
        .await?;
    match outcome {
        CreateTaskResult::Created(task) => Ok(task),
        CreateTaskResult::ProjectNotFound => Err(project_not_found()),
    }
}

/// Edits only title, description and Project attribution. Status and `completed_at` are
/// never touched here, and no ActivityEvent is written for a non-status edit.
pub async fn update_task(
    database: &Database,
    task_id: &str,
    title: &str,
    description: Option<&str>,
    project_id: Option<&str>,
    now: i64,
) -> Result<Task, TaskError> {
    let title = normalize_title(title)?;
    let description = normalize_description(description)?;
    let project_id = normalize_project_id(project_id);
    let outcome = TaskRepository::new(database.pool())
        .update_task(&UpdateTaskInput {
            task_id: task_id.trim(),
            title: &title,
            description: description.as_deref(),
            project_id: project_id.as_deref(),
            now,
        })
        .await?;
    match outcome {
        UpdateTaskResult::Updated(task) | UpdateTaskResult::Unchanged(task) => Ok(task),
        UpdateTaskResult::NotFound => Err(task_not_found()),
        UpdateTaskResult::ProjectNotFound => Err(project_not_found()),
    }
}

/// Moves a Task to any of the six statuses. A real change updates status / `completed_at` /
/// `updated_at` and appends exactly one event in the same transaction; a repeated move to
/// the current status is a no-op with unchanged timestamps and no event.
pub async fn set_task_status(
    database: &Database,
    task_id: &str,
    status: TaskStatus,
    now: i64,
) -> Result<Task, TaskError> {
    let task_id = task_id.trim();
    if task_id.is_empty() {
        return Err(task_not_found());
    }
    let outcome = TaskRepository::new(database.pool())
        .set_task_status(task_id, status, now)
        .await?;
    match outcome {
        SetTaskStatusResult::Changed(task) | SetTaskStatusResult::Unchanged(task) => Ok(task),
        SetTaskStatusResult::NotFound => Err(task_not_found()),
    }
}
