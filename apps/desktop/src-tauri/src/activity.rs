//! Application read service for ActivityEvents.
//!
//! 0008 provides this minimal, typed, reusable read boundary; 0009 owns the Activity
//! timeline UI, range/bucket filters and any additional aggregation. No IPC command is
//! registered for Activity in 0008.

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
    Ok(ActivityRepository::new(database.pool())
        .list_visible_events()
        .await?)
}
