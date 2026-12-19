//! Application service for personal Tasks (0006, priority / calendar due date in 0007).
//!
//! Validates user input and delegates all persistence to `TaskRepository`, which writes a
//! Task row and its matching internal `TASK_*` ActivityEvent in one short transaction. The
//! Task row is the source of truth: there is no background scan, no derived event history
//! and no automatic status change from Agent / GitHub data.
//!
//! `priority` and `due_date` are Task fields, not ActivityEvent types: editing them never
//! adds activity. `due_date` is a local calendar date (`YYYY-MM-DD`) and is never parsed or
//! converted through a timezone or a UTC instant (ADR-0020).

use uuid::Uuid;

use crate::database::Database;
use crate::domain::{Task, TaskError, TaskLifecycleResult, TaskPriority, TaskStatus};
use crate::task_repository::{
    CreateTaskResult, DeleteTaskResult, NewTaskInput, RestoreTaskResult, SetTaskStatusResult,
    TaskRepository, UpdateTaskInput, UpdateTaskResult,
};

pub const MAX_TASK_TITLE_CHARS: usize = 200;
pub const MAX_TASK_DESCRIPTION_CHARS: usize = 10_000;
pub const MIN_DUE_DATE_YEAR: u32 = 1;
pub const MAX_DUE_DATE_YEAR: u32 = 9999;

const INVALID_PRIORITY_MESSAGE: &str = "优先级只能是 LOW、MEDIUM、HIGH、URGENT，或留空（未设置）。";
const INVALID_DUE_DATE_MESSAGE: &str =
    "截止日期必须是有效的本机日历日期（YYYY-MM-DD，年份 0001–9999），或留空。";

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

/// Priority is a strict, case-sensitive member of `LOW / MEDIUM / HIGH / URGENT`.
/// Only `None` means unset: an empty or padded string is rejected, never coerced.
fn normalize_priority(raw: Option<&str>) -> Result<Option<TaskPriority>, TaskError> {
    match raw {
        None => Ok(None),
        Some(value) => TaskPriority::parse(value)
            .map(Some)
            .ok_or_else(|| TaskError::new("invalid-priority", INVALID_PRIORITY_MESSAGE)),
    }
}

fn is_leap_year(year: u32) -> bool {
    (year.is_multiple_of(4) && !year.is_multiple_of(100)) || year.is_multiple_of(400)
}

fn days_in_month(year: u32, month: u32) -> u32 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if is_leap_year(year) => 29,
        2 => 28,
        _ => 0,
    }
}

/// Strict Gregorian calendar-date check for the canonical `YYYY-MM-DD` text form.
/// Four ASCII digits for the year (0001–9999), two for month and day, hyphen separators.
/// No whitespace trimming and no timezone / timestamp conversion happen here.
fn is_valid_local_date(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return false;
    }
    let digit = |index: usize| bytes[index].is_ascii_digit();
    if !(0..4).all(digit) || !(5..7).all(digit) || !(8..10).all(digit) {
        return false;
    }
    // Every byte checked above is ASCII, so these slices are valid UTF-8 boundaries.
    let Ok(year) = value[0..4].parse::<u32>() else {
        return false;
    };
    let Ok(month) = value[5..7].parse::<u32>() else {
        return false;
    };
    let Ok(day) = value[8..10].parse::<u32>() else {
        return false;
    };
    if !(MIN_DUE_DATE_YEAR..=MAX_DUE_DATE_YEAR).contains(&year) || !(1..=12).contains(&month) {
        return false;
    }
    (1..=days_in_month(year, month)).contains(&day)
}

/// `None` and the exact empty string mean unset. Everything else is kept verbatim as TEXT
/// after strict validation, or rejected with `invalid-due-date`; whitespace is not trimmed.
fn normalize_due_date(raw: Option<&str>) -> Result<Option<String>, TaskError> {
    match raw {
        None | Some("") => Ok(None),
        Some(value) if is_valid_local_date(value) => Ok(Some(value.to_string())),
        Some(_) => Err(TaskError::new("invalid-due-date", INVALID_DUE_DATE_MESSAGE)),
    }
}

/// All non-deleted Tasks, ordered deterministically by priority weight descending
/// (URGENT > HIGH > MEDIUM > LOW > unset), due date ascending with unset last,
/// `created_at` ascending, then UUID ascending. Pure read.
pub async fn list_tasks(database: &Database) -> Result<Vec<Task>, TaskError> {
    Ok(TaskRepository::new(database.pool()).list_tasks().await?)
}

/// All logically deleted Tasks, ordered `deleted_at DESC` then UUID ASC, for the explicit
/// restore entry. Separate from `list_tasks` (which only returns live Tasks). Pure read.
pub async fn list_deleted_tasks(database: &Database) -> Result<Vec<Task>, TaskError> {
    Ok(TaskRepository::new(database.pool())
        .list_deleted_tasks()
        .await?)
}

/// Creates a BACKLOG Task with the optional priority / local calendar due date (both NULL
/// when omitted), `completed_at` NULL, and its single TASK_CREATED ActivityEvent atomically.
/// A non-blank Project id is validated against the Projects table inside the same
/// transaction, including archived Projects; an unknown id fails with `project-not-found`
/// and leaves neither a Task nor an event behind. Any invalid input field fails before
/// the transaction and writes nothing.
pub async fn create_task(
    database: &Database,
    title: &str,
    description: Option<&str>,
    project_id: Option<&str>,
    priority: Option<&str>,
    due_date: Option<&str>,
    now: i64,
) -> Result<Task, TaskError> {
    let title = normalize_title(title)?;
    let description = normalize_description(description)?;
    let project_id = normalize_project_id(project_id);
    let priority = normalize_priority(priority)?;
    let due_date = normalize_due_date(due_date)?;
    let id = Uuid::new_v4().to_string();
    let outcome = TaskRepository::new(database.pool())
        .create_task(&NewTaskInput {
            id: &id,
            title: &title,
            description: description.as_deref(),
            project_id: project_id.as_deref(),
            priority,
            due_date: due_date.as_deref(),
            now,
        })
        .await?;
    match outcome {
        CreateTaskResult::Created(task) => Ok(task),
        CreateTaskResult::ProjectNotFound => Err(project_not_found()),
    }
}

/// Replaces the editable Task fields: title, description, Project attribution, priority and
/// local calendar due date. Every field is validated before the single transactional
/// UPDATE, so an invalid value leaves the whole row unchanged. Status and `completed_at`
/// are never touched here, and no ActivityEvent is written for a non-status edit.
#[allow(clippy::too_many_arguments)]
pub async fn update_task(
    database: &Database,
    task_id: &str,
    title: &str,
    description: Option<&str>,
    project_id: Option<&str>,
    priority: Option<&str>,
    due_date: Option<&str>,
    now: i64,
) -> Result<Task, TaskError> {
    let title = normalize_title(title)?;
    let description = normalize_description(description)?;
    let project_id = normalize_project_id(project_id);
    let priority = normalize_priority(priority)?;
    let due_date = normalize_due_date(due_date)?;
    let outcome = TaskRepository::new(database.pool())
        .update_task(&UpdateTaskInput {
            task_id: task_id.trim(),
            title: &title,
            description: description.as_deref(),
            project_id: project_id.as_deref(),
            priority,
            due_date: due_date.as_deref(),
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

/// Logically deletes a Task. An actual deletion writes `deleted_at = now` and
/// `updated_at = now`, keeps every other field (status, completed_at, priority, due date,
/// Project, content, created_at) unchanged, and atomically appends one `TASK_DELETED`
/// event in the same transaction. Deleting an already-deleted Task succeeds with
/// `changed: false` and writes nothing (no timestamp change, no event). An unknown or
/// blank id returns structured `task-not-found`.
pub async fn delete_task(
    database: &Database,
    task_id: &str,
    now: i64,
) -> Result<TaskLifecycleResult, TaskError> {
    let task_id = task_id.trim();
    if task_id.is_empty() {
        return Err(task_not_found());
    }
    let outcome = TaskRepository::new(database.pool())
        .delete_task(task_id, now)
        .await?;
    match outcome {
        DeleteTaskResult::Deleted(task) => Ok(TaskLifecycleResult {
            task,
            changed: true,
        }),
        DeleteTaskResult::Unchanged(task) => Ok(TaskLifecycleResult {
            task,
            changed: false,
        }),
        DeleteTaskResult::NotFound => Err(task_not_found()),
    }
}

/// Restores a logically deleted Task. An actual restore clears `deleted_at`, writes
/// `updated_at = now`, keeps every other field (same UUID, status, completed_at,
/// priority, due date, Project, content, created_at) unchanged, and atomically appends
/// one `TASK_RESTORED` event in the same transaction. Restoring an already-live Task
/// succeeds with `changed: false` and writes nothing (no timestamp change, no event).
/// An unknown or blank id returns structured `task-not-found`.
pub async fn restore_task(
    database: &Database,
    task_id: &str,
    now: i64,
) -> Result<TaskLifecycleResult, TaskError> {
    let task_id = task_id.trim();
    if task_id.is_empty() {
        return Err(task_not_found());
    }
    let outcome = TaskRepository::new(database.pool())
        .restore_task(task_id, now)
        .await?;
    match outcome {
        RestoreTaskResult::Restored(task) => Ok(TaskLifecycleResult {
            task,
            changed: true,
        }),
        RestoreTaskResult::Unchanged(task) => Ok(TaskLifecycleResult {
            task,
            changed: false,
        }),
        RestoreTaskResult::NotFound => Err(task_not_found()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_date_accepts_real_gregorian_dates_including_leap_rules() {
        for value in [
            "0001-01-01",
            "2024-02-29",
            "2000-02-29",
            "2400-02-29",
            "2024-01-31",
            "2024-04-30",
            "2024-12-31",
            "9999-12-31",
        ] {
            assert!(is_valid_local_date(value), "{value}");
        }
    }

    #[test]
    fn local_date_rejects_impossible_calendar_dates_and_noncanonical_forms() {
        for value in [
            "0000-01-01",
            "10000-01-01",
            "2025-02-29",
            "1900-02-29",
            "2100-02-29",
            "2024-04-31",
            "2024-13-01",
            "2024-00-01",
            "2024-01-00",
            "2024-01-32",
            "2024-1-01",
            "2024-01-1",
            "20240101",
            "2024/01/01",
            "2024-01-01T00:00:00Z",
            "2024-01-01 00:00",
            " 2024-01-01",
            "2024-01-01 ",
            "2024-01-01\n",
            "",
            "   ",
        ] {
            assert!(!is_valid_local_date(value), "{value:?}");
        }
    }

    #[test]
    fn due_date_blank_is_unset_while_whitespace_and_time_strings_are_rejected() {
        assert_eq!(normalize_due_date(None).unwrap(), None);
        assert_eq!(normalize_due_date(Some("")).unwrap(), None);
        assert_eq!(
            normalize_due_date(Some("2024-02-29")).unwrap().as_deref(),
            Some("2024-02-29")
        );
        for value in [
            " ",
            " 2024-02-29",
            "2024-02-29 ",
            "2024-02-29T00:00:00Z",
            "2024-02-29 00:00",
            "2024-02-30",
        ] {
            let error = normalize_due_date(Some(value)).unwrap_err();
            assert_eq!(error.code, "invalid-due-date", "{value:?}");
        }
    }

    #[test]
    fn priority_accepts_only_the_four_documented_uppercase_values_and_null() {
        assert_eq!(normalize_priority(None).unwrap(), None);
        for (raw, expected) in [
            ("LOW", TaskPriority::Low),
            ("MEDIUM", TaskPriority::Medium),
            ("HIGH", TaskPriority::High),
            ("URGENT", TaskPriority::Urgent),
        ] {
            assert_eq!(normalize_priority(Some(raw)).unwrap(), Some(expected));
        }
        for raw in ["", "low", "High", "CRITICAL", " HIGH", "HIGH ", "NONE", "0"] {
            let error = normalize_priority(Some(raw)).unwrap_err();
            assert_eq!(error.code, "invalid-priority", "{raw:?}");
        }
    }

    #[test]
    fn priority_weights_descend_urgent_high_medium_low() {
        assert_eq!(TaskPriority::Urgent.rank(), 4);
        assert_eq!(TaskPriority::High.rank(), 3);
        assert_eq!(TaskPriority::Medium.rank(), 2);
        assert_eq!(TaskPriority::Low.rank(), 1);
        assert!(TaskPriority::ALL
            .windows(2)
            .all(|pair| pair[0].rank() < pair[1].rank()));
    }
}
