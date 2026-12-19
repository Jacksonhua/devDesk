//! Generic ActivityEvent read repository (0008 read boundary for 0009 / future overviews).
//!
//! There is no Activity UI or timeline query in 0008. This repository owns the single
//! default-visibility rule future readers must reuse: a `TASK` event is visible only while
//! its Task row exists and is not logically deleted; every non-`TASK` source stays visible
//! regardless of any Task join. History rows are never modified or removed by this query.

use sqlx::sqlite::SqliteRow;
use sqlx::{Row, SqlitePool};

use crate::domain::ActivityEvent;

pub struct ActivityRepository<'a> {
    pool: &'a SqlitePool,
}

impl<'a> ActivityRepository<'a> {
    pub fn new(pool: &'a SqlitePool) -> Self {
        Self { pool }
    }

    /// Default-visible ActivityEvents across all sources.
    ///
    /// Visibility:
    /// - `source_type = 'TASK'`: included only when a Task with `tasks.id = source_id` exists
    ///   AND `deleted_at IS NULL`. Events of soft-deleted Tasks are hidden, and so are
    ///   orphan TASK events with no Task row (V1 has no physical Task delete, so these are
    ///   not expected in normal data).
    /// - every other `source_type` (`AGENT`, `GIT`, `GITHUB`, `SYSTEM`): always included,
    ///   even when its `source_id` text happens to equal a Task UUID. The filter is keyed on
    ///   `source_type`, never on a bare id join.
    ///
    /// Ordering (deterministic, newest operation first):
    ///   1. known `occurred_at` before unknown (`occurred_at IS NULL`) — unknown-occurrence
    ///      observations are kept last so 0009 can bucket them separately;
    ///   2. `occurred_at DESC`;
    ///   3. `collected_at DESC`;
    ///   4. `id ASC`.
    ///
    /// Pure read: no ActivityEvent row is rewritten, hidden, deleted or synthesized here.
    pub async fn list_visible_events(&self) -> Result<Vec<ActivityEvent>, sqlx::Error> {
        let rows = sqlx::query(
            "SELECT e.id, e.project_id, e.source_type, e.source_id, e.event_type, e.title, \
                    e.description, e.payload_json, e.occurred_at, e.collected_at, \
                    e.time_source, e.is_backfilled, e.dedupe_key \
             FROM activity_events e \
             WHERE e.source_type <> 'TASK' \
                OR EXISTS ( \
                    SELECT 1 FROM tasks t \
                    WHERE t.id = e.source_id AND t.deleted_at IS NULL \
                ) \
             ORDER BY (e.occurred_at IS NULL) ASC, \
                      e.occurred_at DESC, \
                      e.collected_at DESC, \
                      e.id ASC",
        )
        .fetch_all(self.pool)
        .await?;
        rows.iter().map(activity_event_from_row).collect()
    }
}

fn activity_event_from_row(row: &SqliteRow) -> Result<ActivityEvent, sqlx::Error> {
    Ok(ActivityEvent {
        id: row.try_get("id")?,
        project_id: row.try_get("project_id")?,
        source_type: row.try_get("source_type")?,
        source_id: row.try_get("source_id")?,
        event_type: row.try_get("event_type")?,
        title: row.try_get("title")?,
        description: row.try_get("description")?,
        payload_json: row.try_get("payload_json")?,
        occurred_at: row.try_get("occurred_at")?,
        collected_at: row.try_get("collected_at")?,
        time_source: row.try_get("time_source")?,
        is_backfilled: row.try_get("is_backfilled")?,
        dedupe_key: row.try_get("dedupe_key")?,
    })
}
