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

    /// Current cursor generation on the caller's write transaction. A stale plan is
    /// detected before `apply_plan_in` inserts any commit event, so no event from a plan
    /// based on an outdated cursor is left in the transaction.
    pub(crate) async fn current_generation_in(
        connection: &mut SqliteConnection,
        project_path_id: &str,
    ) -> Result<Option<i64>, sqlx::Error> {
        let row = sqlx::query(
            "SELECT generation FROM project_path_git_commit_cursors WHERE project_path_id = ?",
        )
        .bind(project_path_id)
        .fetch_optional(&mut *connection)
        .await?;
        match row {
            Some(row) => Ok(Some(row.try_get("generation")?)),
            None => Ok(None),
        }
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git_commit_history::PlannedGitCommit;
    use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
    use std::time::Duration;

    fn planned(
        project_path_id: &str,
        project_id: &str,
        expected_generation: Option<i64>,
        oid: &str,
        backfilled: bool,
        establish_baseline: bool,
    ) -> PlannedGitPathCommit {
        PlannedGitPathCommit {
            project_path_id: project_path_id.to_string(),
            project_id: project_id.to_string(),
            expected_generation,
            plan: GitCommitHistoryPlan {
                head_oid: Some(oid.to_string()),
                commits: vec![PlannedGitCommit {
                    oid: oid.to_string(),
                    occurred_at: if backfilled { 1 } else { 2 },
                    title: format!("commit {oid}"),
                }],
                is_backfilled: backfilled,
                establish_baseline,
                baseline_anchors: if establish_baseline {
                    vec![oid.to_string()]
                } else {
                    Vec::new()
                },
            },
        }
    }

    #[tokio::test]
    async fn stale_generation_plan_is_ignored_and_a_fresh_retry_applies() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("repository-race.db");
        let options = SqliteConnectOptions::new()
            .filename(&db_path)
            .create_if_missing(true)
            .foreign_keys(true)
            .busy_timeout(Duration::from_secs(5));
        let pool = SqlitePoolOptions::new()
            .max_connections(2)
            .connect_with(options)
            .await
            .unwrap();
        sqlx::migrate!("./migrations").run(&pool).await.unwrap();
        sqlx::query(
            "INSERT INTO projects \
             (id, name, description, status, merged_into_project_id, created_at, updated_at) \
             VALUES ('project-1', 'Race project', NULL, 'ACTIVE', NULL, 1, 1)",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO project_paths \
             (id, project_id, root_path, canonical_path_hash, is_primary, last_scanned_at, \
              last_verified_at, availability_state, availability_reason_code, \
              availability_reason_message, created_at) \
             VALUES ('path-1', 'project-1', 'C:\\race-root', 'race-hash', 1, NULL, NULL, \
                     'AVAILABLE', NULL, NULL, 1)",
        )
        .execute(&pool)
        .await
        .unwrap();

        let winner_oid = "a".repeat(40);
        let stale_oid = "b".repeat(40);
        let winner = planned("path-1", "project-1", None, &winner_oid, true, true);
        let stale = planned("path-1", "project-1", None, &stale_oid, true, true);

        // Both readers observed "no cursor" (expected_generation=None). The first writer
        // establishes generation 1; the second plan is now stale and must not write.
        let mut winner_tx = pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
        assert_eq!(
            GitCommitRepository::apply_plan_in(&mut winner_tx, &winner, 10)
                .await
                .unwrap(),
            ApplyGitCommitPlanOutcome::Applied
        );
        winner_tx.commit().await.unwrap();

        let mut stale_tx = pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
        assert_eq!(
            GitCommitRepository::apply_plan_in(&mut stale_tx, &stale, 20)
                .await
                .unwrap(),
            ApplyGitCommitPlanOutcome::StaleCursor
        );
        stale_tx.commit().await.unwrap();

        let events: Vec<(String, String, i64)> =
            sqlx::query_as("SELECT source_id, dedupe_key, is_backfilled FROM activity_events")
                .fetch_all(&pool)
                .await
                .unwrap();
        assert_eq!(events.len(), 1, "the stale plan inserted no event");
        assert_eq!(events[0].0, winner_oid);
        assert_eq!(events[0].1, format!("git_commit:project-1:{winner_oid}"));
        assert_eq!(events[0].2, 1);
        let anchor_oids: Vec<String> =
            sqlx::query_scalar("SELECT anchor_oid FROM project_path_git_commit_baseline_anchors")
                .fetch_all(&pool)
                .await
                .unwrap();
        assert_eq!(
            anchor_oids,
            vec![winner_oid.clone()],
            "no stale anchor was inserted"
        );
        let generation: i64 = sqlx::query_scalar(
            "SELECT generation FROM project_path_git_commit_cursors WHERE project_path_id='path-1'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(generation, 1, "the stale plan did not advance generation");

        // A real retry re-reads generation 1 and applies the next baseline-later plan once.
        let retry = planned("path-1", "project-1", Some(1), &stale_oid, false, false);
        let mut retry_tx = pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
        assert_eq!(
            GitCommitRepository::apply_plan_in(&mut retry_tx, &retry, 30)
                .await
                .unwrap(),
            ApplyGitCommitPlanOutcome::Applied
        );
        retry_tx.commit().await.unwrap();
        let after_retry: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM activity_events")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(after_retry, 2);
        let (head_oid, next_generation): (String, i64) = sqlx::query_as(
            "SELECT last_observed_head_oid, generation FROM project_path_git_commit_cursors \
             WHERE project_path_id='path-1'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(head_oid, stale_oid);
        assert_eq!(next_generation, 2);
        pool.close().await;
    }
}
