//! Application read service for ActivityEvents.
//!
//! 0008 introduced this minimal, typed, reusable read boundary. 0009 exposes it through the
//! read-only `list_activity_events` IPC command (`commands.rs`) and the Activity timeline UI;
//! range selection and local-date bucketing stay in the frontend. The repository query below
//! remains the single visibility / ordering rule and never writes.

use crate::activity_repository::ActivityRepository;
use crate::database::Database;
use crate::domain::{ActivityEvent, TaskError};

/// Returns the default-visible ActivityEvents for every source, newest known occurrence
/// first (unknown occurrence times last), with all `TASK_*` events of logically deleted
/// Tasks hidden and all non-TASK sources kept visible. See `ActivityRepository` for the
/// full visibility and ordering contract. Pure read; no events are written or rewritten.
pub async fn list_visible_activity_events(
    database: &Database,
) -> Result<Vec<ActivityEvent>, TaskError> {
    ActivityRepository::new(database.pool())
        .list_visible_events()
        .await
        .map_err(|_| TaskError::new("database-error", "本地 Activity 数据读取失败，请重试。"))
}
