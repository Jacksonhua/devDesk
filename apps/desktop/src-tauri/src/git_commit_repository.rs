//! SQLx persistence for Git commit-history observations and their ActivityEvents.
//!
//! Every mutation here runs on a connection owned by the Source refresh transaction. Event
//! insertion, the ProjectPath cursor/generation and baseline anchors therefore roll back or
//! commit together with the Source SyncRecord and coverage written by `sources.rs`.

use sqlx::sqlite::{SqliteConnection, SqlitePool};
use sqlx::Row;
use uuid::Uuid;

use crate::git_commit_history::{
    GitCommitCursorState, GitCommitHistoryPlan, GIT_COMMIT_EVENT_TYPE, GIT_COMMIT_TIME_SOURCE,
};

pub(crate) struct GitCommitRepository<'a> {
    pool: &'a SqlitePool,
}

#[derive(Debug, Clone)]
pub(crate) struct PlannedGitPathCommit {
    pub project_path_id: String,
    pub project_id: String,
    pub expected_generation: Option<i64>,
    pub plan: GitCommitHistoryPlan,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ApplyGitCommitPlanOutcome {
    Applied,
    /// The ProjectPath cursor changed after the read-only collection phase (another
    /// refresh won the race). Nothing from this stale plan is written.
    StaleCursor,
}

impl<'a> GitCommitRepository<'a> {
    pub(crate) fn new(pool: &'a SqlitePool) -> Self {
        Self { pool }
    }

    pub(crate) async fn get_cursor(
        &self,
        project_path_id: &str,
    ) -> Result<Option<GitCommitCursorState>, sqlx::Error> {
        let row = sqlx::query(
            "SELECT last_observed_head_oid, generation \
             FROM project_path_git_commit_cursors WHERE project_path_id = ?",
        )
        .bind(project_path_id)
        .fetch_optional(self.pool)
        .await?;
        let Some(row) = row else {
            return Ok(None);
        };
        let baseline_anchors: Vec<String> = sqlx::query_scalar(
            "SELECT anchor_oid FROM project_path_git_commit_baseline_anchors \
             WHERE project_path_id = ? ORDER BY anchor_oid",
        )
        .bind(project_path_id)
        .fetch_all(self.pool)
        .await?;
        Ok(Some(GitCommitCursorState {
            project_path_id: project_path_id.to_string(),
            last_observed_head_oid: row.try_get("last_observed_head_oid")?,
            generation: row.try_get("generation")?,
            baseline_anchors,
        }))
    }

    /// Applies one collected path plan inside the caller's `BEGIN IMMEDIATE` transaction.
    /// A generation mismatch is an optimistic-concurrency conflict, not an error: the caller
    /// leaves this path unrefreshed and records the conflict reason in Source coverage.
    pub(crate) async fn apply_plan_in(
        connection: &mut SqliteConnection,
        planned: &PlannedGitPathCommit,
        now: i64,
    ) -> Result<ApplyGitCommitPlanOutcome, sqlx::Error> {
        let current = sqlx::query(
            "SELECT generation FROM project_path_git_commit_cursors WHERE project_path_id = ?",
        )
        .bind(&planned.project_path_id)
        .fetch_optional(&mut *connection)
        .await?;
        let current_generation: Option<i64> = match current {
            Some(row) => Some(row.try_get("generation")?),
            None => None,
        };
        if current_generation != planned.expected_generation {
            return Ok(ApplyGitCommitPlanOutcome::StaleCursor);
        }

        for commit in &planned.plan.commits {
            let dedupe_key = format!("git_commit:{}:{}", planned.project_id, commit.oid);
            sqlx::query(
                "INSERT INTO activity_events \
                 (id, project_id, source_type, source_id, event_type, title, description, \
                  payload_json, occurred_at, collected_at, time_source, is_backfilled, dedupe_key) \
                 VALUES (?, ?, 'GIT', ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?) \
                 ON CONFLICT(dedupe_key) DO NOTHING",
            )
            .bind(Uuid::new_v4().to_string())
            .bind(&planned.project_id)
            .bind(&commit.oid)
            .bind(GIT_COMMIT_EVENT_TYPE)
            .bind(&commit.title)
            .bind(commit.occurred_at)
            .bind(now)
            .bind(GIT_COMMIT_TIME_SOURCE)
            .bind(if planned.plan.is_backfilled {
                1_i64
            } else {
                0_i64
            })
            .bind(dedupe_key)
            .execute(&mut *connection)
            .await?;
        }

        if planned.plan.establish_baseline {
            sqlx::query(
                "INSERT INTO project_path_git_commit_cursors \
                 (project_path_id, last_observed_head_oid, backfill_completed_at, \
                  last_success_at, generation, created_at, updated_at) \
                 VALUES (?, ?, ?, ?, 1, ?, ?)",
            )
            .bind(&planned.project_path_id)
            .bind(planned.plan.head_oid.as_deref())
            .bind(now)
            .bind(now)
            .bind(now)
            .bind(now)
            .execute(&mut *connection)
            .await?;
            for anchor in &planned.plan.baseline_anchors {
                sqlx::query(
                    "INSERT INTO project_path_git_commit_baseline_anchors \
                     (project_path_id, anchor_oid) VALUES (?, ?)",
                )
                .bind(&planned.project_path_id)
                .bind(anchor)
                .execute(&mut *connection)
                .await?;
            }
        } else {
            let expected_generation = planned
                .expected_generation
                .ok_or(sqlx::Error::RowNotFound)?;
            let result = sqlx::query(
                "UPDATE project_path_git_commit_cursors \
                 SET last_observed_head_oid = ?, last_success_at = ?, updated_at = ?, \
                     generation = generation + 1 \
                 WHERE project_path_id = ? AND generation = ?",
            )
            .bind(planned.plan.head_oid.as_deref())
            .bind(now)
            .bind(now)
            .bind(&planned.project_path_id)
            .bind(expected_generation)
            .execute(&mut *connection)
            .await?;
            if result.rows_affected() != 1 {
                return Ok(ApplyGitCommitPlanOutcome::StaleCursor);
            }
        }
        Ok(ApplyGitCommitPlanOutcome::Applied)
    }
}
