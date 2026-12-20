//! SQLx persistence for Git checkout/worktree change baselines (ADR-0022).
//!
//! `apply_plan_in` runs on the caller's Git refresh `BEGIN IMMEDIATE` transaction, so the
//! two ActivityEvents, the new baseline + transition sequence + generation, the 0010 commit
//! cursor/events and the Source SyncRecord/coverage commit or roll back together.

use sqlx::sqlite::{SqliteConnection, SqlitePool};
use sqlx::Row;
use uuid::Uuid;

use crate::git_change::{
    CheckoutIdentity, GitChangeBaseline, GitChangeObservation, GitChangePlan, WorktreeClass,
};

pub(crate) struct GitChangeRepository<'a> {
    pool: &'a SqlitePool,
}

#[derive(Debug, Clone)]
pub(crate) struct PlannedGitChange {
    pub project_id: String,
    pub project_path_id: String,
    pub expected_generation: Option<i64>,
    pub observation: GitChangeObservation,
    pub plan: GitChangePlan,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ApplyGitChangePlanOutcome {
    Applied,
    /// The baseline row changed after the read-only phase; nothing from this plan is written.
    StaleBaseline,
}

impl<'a> GitChangeRepository<'a> {
    pub(crate) fn new(pool: &'a SqlitePool) -> Self {
        Self { pool }
    }

    /// Reads one comparable baseline. A row that fails the stored coarse-state invariant is
    /// returned as invalid rather than trusted as a comparable state.
    pub(crate) async fn get_baseline(
        &self,
        project_id: &str,
        project_path_id: &str,
    ) -> Result<Option<GitChangeBaseline>, sqlx::Error> {
        let row = sqlx::query(
            "SELECT baseline_valid, checkout_kind, checkout_name, worktree_class, \
                    transition_sequence, generation \
             FROM project_path_git_change_baselines \
             WHERE project_id = ? AND project_path_id = ?",
        )
        .bind(project_id)
        .bind(project_path_id)
        .fetch_optional(self.pool)
        .await?;
        let Some(row) = row else {
            return Ok(None);
        };
        let stored_valid: i64 = row.try_get("baseline_valid")?;
        let checkout_kind: Option<String> = row.try_get("checkout_kind")?;
        let checkout_name: Option<String> = row.try_get("checkout_name")?;
        let worktree_class: Option<String> = row.try_get("worktree_class")?;
        let checkout = match (checkout_kind.as_deref(), checkout_name.as_deref()) {
            (Some("BRANCH"), Some(name)) => Some(CheckoutIdentity::branch(name)),
            (Some("DETACHED"), None) => Some(CheckoutIdentity::Detached),
            _ => None,
        };
        let worktree = worktree_class.as_deref().and_then(WorktreeClass::from_db);
        let valid = stored_valid != 0 && checkout.is_some() && worktree.is_some();
        Ok(Some(GitChangeBaseline {
            project_id: project_id.to_string(),
            project_path_id: project_path_id.to_string(),
            valid,
            checkout: if valid { checkout } else { None },
            worktree: if valid { worktree } else { None },
            transition_sequence: row.try_get("transition_sequence")?,
            generation: row.try_get("generation")?,
        }))
    }

    /// Applies one path's baseline/transition plan inside the caller's `BEGIN IMMEDIATE`
    /// transaction. The generation check makes the plan an optimistic-concurrency unit:
    /// only the writer that observed the current baseline generation may advance it.
    pub(crate) async fn apply_plan_in(
        connection: &mut SqliteConnection,
        planned: &PlannedGitChange,
        now: i64,
    ) -> Result<ApplyGitChangePlanOutcome, sqlx::Error> {
        let current = sqlx::query(
            "SELECT generation FROM project_path_git_change_baselines \
             WHERE project_id = ? AND project_path_id = ?",
        )
        .bind(&planned.project_id)
        .bind(&planned.project_path_id)
        .fetch_optional(&mut *connection)
        .await?;
        let current_generation: Option<i64> = match current {
            Some(row) => Some(row.try_get("generation")?),
            None => None,
        };
        if current_generation != planned.expected_generation {
            return Ok(ApplyGitChangePlanOutcome::StaleBaseline);
        }

        let (checkout_kind, checkout_name) = planned.observation.checkout.db_parts();
        let worktree_class = planned.observation.worktree.as_db_str();
        let sequence = planned.plan.next_transition_sequence;

        if planned.expected_generation.is_none() {
            // First complete observation: baseline only, never a historical event.
            sqlx::query(
                "INSERT INTO project_path_git_change_baselines \
                 (project_id, project_path_id, baseline_valid, checkout_kind, checkout_name, \
                  worktree_class, transition_sequence, generation, last_success_at, created_at, \
                  updated_at) \
                 VALUES (?, ?, 1, ?, ?, ?, ?, 1, ?, ?, ?)",
            )
            .bind(&planned.project_id)
            .bind(&planned.project_path_id)
            .bind(checkout_kind)
            .bind(checkout_name)
            .bind(worktree_class)
            .bind(sequence)
            .bind(now)
            .bind(now)
            .bind(now)
            .execute(&mut *connection)
            .await?;
            return Ok(ApplyGitChangePlanOutcome::Applied);
        }

        // A valid comparable baseline confirming transitions inserts those events first: a
        // dedupe-key conflict fails the whole transaction instead of silently losing a
        // confirmed transition. Invalid/re-baselining plans have no events by construction.
        for event in &planned.plan.events {
            sqlx::query(
                "INSERT INTO activity_events \
                 (id, project_id, source_type, source_id, event_type, title, description, \
                  payload_json, occurred_at, collected_at, time_source, is_backfilled, dedupe_key) \
                 VALUES (?, ?, 'GIT', ?, ?, ?, NULL, ?, NULL, ?, NULL, 0, ?)",
            )
            .bind(Uuid::new_v4().to_string())
            .bind(&planned.project_id)
            .bind(&planned.project_path_id)
            .bind(event.event_type)
            .bind(event.title)
            .bind(&event.payload_json)
            .bind(now)
            .bind(&event.dedupe_key)
            .execute(&mut *connection)
            .await?;
        }

        let expected_generation = planned
            .expected_generation
            .ok_or(sqlx::Error::RowNotFound)?;
        let result = sqlx::query(
            "UPDATE project_path_git_change_baselines \
             SET baseline_valid = 1, checkout_kind = ?, checkout_name = ?, worktree_class = ?, \
                 transition_sequence = ?, generation = generation + 1, last_success_at = ?, \
                 updated_at = ? \
             WHERE project_id = ? AND project_path_id = ? AND generation = ?",
        )
        .bind(checkout_kind)
        .bind(checkout_name)
        .bind(worktree_class)
        .bind(sequence)
        .bind(now)
        .bind(now)
        .bind(&planned.project_id)
        .bind(&planned.project_path_id)
        .bind(expected_generation)
        .execute(&mut *connection)
        .await?;
        if result.rows_affected() != 1 {
            return Ok(ApplyGitChangePlanOutcome::StaleBaseline);
        }
        Ok(ApplyGitChangePlanOutcome::Applied)
    }

    /// Current baseline generation read on the caller's write transaction. Used together
    /// with the commit-cursor generation check before either apply path inserts anything,
    /// so a stale plan produces no commit events and no checkout/worktree events.
    pub(crate) async fn current_generation_in(
        connection: &mut SqliteConnection,
        project_id: &str,
        project_path_id: &str,
    ) -> Result<Option<i64>, sqlx::Error> {
        let row = sqlx::query(
            "SELECT generation FROM project_path_git_change_baselines \
             WHERE project_id = ? AND project_path_id = ?",
        )
        .bind(project_id)
        .bind(project_path_id)
        .fetch_optional(&mut *connection)
        .await?;
        match row {
            Some(row) => Ok(Some(row.try_get("generation")?)),
            None => Ok(None),
        }
    }
}

/// Marks one path's comparable baseline unusable without advancing (or resetting) its
/// transition sequence. Repeating the invalidation is idempotent.
pub(crate) async fn invalidate_baseline_in(
    connection: &mut SqliteConnection,
    project_id: &str,
    project_path_id: &str,
    now: i64,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE project_path_git_change_baselines \
         SET baseline_valid = 0, checkout_kind = NULL, checkout_name = NULL, \
             worktree_class = NULL, generation = generation + 1, updated_at = ? \
         WHERE project_id = ? AND project_path_id = ? AND baseline_valid = 1",
    )
    .bind(now)
    .bind(project_id)
    .bind(project_path_id)
    .execute(&mut *connection)
    .await?;
    Ok(())
}

pub(crate) async fn invalidate_project_in(
    connection: &mut SqliteConnection,
    project_id: &str,
    now: i64,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE project_path_git_change_baselines \
         SET baseline_valid = 0, checkout_kind = NULL, checkout_name = NULL, \
             worktree_class = NULL, generation = generation + 1, updated_at = ? \
         WHERE project_id = ? AND baseline_valid = 1",
    )
    .bind(now)
    .bind(project_id)
    .execute(&mut *connection)
    .await?;
    Ok(())
}

/// Invalidates every baseline row, regardless of Project. Used when the whole Git Source
/// cannot complete an observation (disabled/re-enabled, health failure, aborted batch).
pub(crate) async fn invalidate_all_in(
    connection: &mut SqliteConnection,
    now: i64,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE project_path_git_change_baselines \
         SET baseline_valid = 0, checkout_kind = NULL, checkout_name = NULL, \
             worktree_class = NULL, generation = generation + 1, updated_at = ? \
         WHERE baseline_valid = 1",
    )
    .bind(now)
    .execute(&mut *connection)
    .await?;
    Ok(())
}

/// Best-effort committed invalidation on paths where a refresh could not complete the
/// observation chain. Errors are returned so callers fail closed instead of comparing a
/// baseline they could not invalidate.
pub(crate) async fn invalidate_all_baselines(
    pool: &SqlitePool,
    now: i64,
) -> Result<(), sqlx::Error> {
    let mut transaction = pool.begin_with("BEGIN IMMEDIATE").await?;
    invalidate_all_in(&mut transaction, now).await?;
    transaction.commit().await?;
    Ok(())
}

pub(crate) async fn invalidate_baselines_for_project(
    pool: &SqlitePool,
    project_id: &str,
    now: i64,
) -> Result<(), sqlx::Error> {
    let mut transaction = pool.begin_with("BEGIN IMMEDIATE").await?;
    invalidate_project_in(&mut transaction, project_id, now).await?;
    transaction.commit().await?;
    Ok(())
}

pub(crate) async fn invalidate_baseline(
    pool: &SqlitePool,
    project_id: &str,
    project_path_id: &str,
    now: i64,
) -> Result<(), sqlx::Error> {
    let mut transaction = pool.begin_with("BEGIN IMMEDIATE").await?;
    invalidate_baseline_in(&mut transaction, project_id, project_path_id, now).await?;
    transaction.commit().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git_change::{plan_change, CheckoutIdentity, GitChangeObservation, WorktreeClass};
    use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
    use std::time::Duration;

    fn observation(checkout: CheckoutIdentity, worktree: WorktreeClass) -> GitChangeObservation {
        GitChangeObservation { checkout, worktree }
    }

    async fn planned_for(
        repository: &GitChangeRepository<'_>,
        observation: &GitChangeObservation,
    ) -> PlannedGitChange {
        let baseline = repository
            .get_baseline("project-1", "path-1")
            .await
            .unwrap();
        let expected_generation = baseline.as_ref().map(|row| row.generation);
        PlannedGitChange {
            project_id: "project-1".into(),
            project_path_id: "path-1".into(),
            expected_generation,
            observation: observation.clone(),
            plan: plan_change(baseline.as_ref(), observation, "project-1", "path-1"),
        }
    }

    #[tokio::test]
    async fn stale_generation_never_writes_and_invalidation_preserves_sequence_for_new_keys() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("change-baseline.db");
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
             VALUES ('project-1', 'Change baseline', NULL, 'ACTIVE', NULL, 1, 1)",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO project_paths \
             (id, project_id, root_path, canonical_path_hash, is_primary, last_scanned_at, \
              last_verified_at, availability_state, availability_reason_code, \
              availability_reason_message, created_at) \
             VALUES ('path-1', 'project-1', 'C:\\change-root', 'change-hash', 1, NULL, NULL, \
                     'AVAILABLE', NULL, NULL, 1)",
        )
        .execute(&pool)
        .await
        .unwrap();
        let repository = GitChangeRepository::new(&pool);

        // First complete observation: baseline only, generation 1, sequence 0.
        let main = observation(CheckoutIdentity::branch("main"), WorktreeClass::Clean);
        let first = planned_for(&repository, &main).await;
        assert!(first.plan.events.is_empty());
        let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
        assert_eq!(
            GitChangeRepository::apply_plan_in(&mut tx, &first, 10)
                .await
                .unwrap(),
            ApplyGitChangePlanOutcome::Applied
        );
        tx.commit().await.unwrap();
        let row = repository
            .get_baseline("project-1", "path-1")
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            (row.generation, row.transition_sequence, row.valid),
            (1, 0, true)
        );

        // Two readers plan from generation 1. The winner emits checkout+worktree at sequence 1.
        let feature_dirty = observation(
            CheckoutIdentity::branch("feature/x"),
            WorktreeClass::Changes,
        );
        let winner = planned_for(&repository, &feature_dirty).await;
        let stale = planned_for(&repository, &feature_dirty).await;
        assert_eq!(winner.plan.events.len(), 2);
        let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
        assert_eq!(
            GitChangeRepository::apply_plan_in(&mut tx, &winner, 20)
                .await
                .unwrap(),
            ApplyGitChangePlanOutcome::Applied
        );
        tx.commit().await.unwrap();
        let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
        assert_eq!(
            GitChangeRepository::apply_plan_in(&mut tx, &stale, 21)
                .await
                .unwrap(),
            ApplyGitChangePlanOutcome::StaleBaseline
        );
        tx.commit().await.unwrap();
        let event_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM activity_events")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(event_count, 2, "the stale plan wrote no duplicate events");
        let keys: Vec<String> =
            sqlx::query_scalar("SELECT dedupe_key FROM activity_events ORDER BY dedupe_key")
                .fetch_all(&pool)
                .await
                .unwrap();
        assert_eq!(
            keys,
            vec![
                "git_change:project-1:path-1:1:GIT_CHECKOUT_CHANGED".to_string(),
                "git_change:project-1:path-1:1:GIT_WORKTREE_CHANGED".to_string(),
            ]
        );

        // Invalidation keeps the sequence but voids the comparable state; a plan made from the
        // old generation is stale after invalidation and writes nothing.
        let plan_back = planned_for(&repository, &main).await; // planned from generation 2, would be sequence 2
        assert_eq!(plan_back.plan.events.len(), 2);
        let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
        invalidate_baseline_in(&mut tx, "project-1", "path-1", 30)
            .await
            .unwrap();
        tx.commit().await.unwrap();
        let invalidated = repository
            .get_baseline("project-1", "path-1")
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            (
                invalidated.valid,
                invalidated.generation,
                invalidated.transition_sequence
            ),
            (false, 3, 1)
        );
        let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
        assert_eq!(
            GitChangeRepository::apply_plan_in(&mut tx, &plan_back, 31)
                .await
                .unwrap(),
            ApplyGitChangePlanOutcome::StaleBaseline
        );
        tx.commit().await.unwrap();
        let event_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM activity_events")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(event_count, 2);

        // First complete observation after invalidation only re-establishes baseline, keeping
        // sequence 1; the next real transition gets sequence 2 and therefore new dedupe keys.
        let rebaseline = planned_for(&repository, &main).await;
        assert!(rebaseline.plan.events.is_empty());
        let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
        assert_eq!(
            GitChangeRepository::apply_plan_in(&mut tx, &rebaseline, 40)
                .await
                .unwrap(),
            ApplyGitChangePlanOutcome::Applied
        );
        tx.commit().await.unwrap();
        let rebaselined = repository
            .get_baseline("project-1", "path-1")
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            (
                rebaselined.valid,
                rebaselined.generation,
                rebaselined.transition_sequence
            ),
            (true, 4, 1)
        );
        let second = planned_for(&repository, &feature_dirty).await;
        assert_eq!(second.plan.next_transition_sequence, 2);
        let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
        assert_eq!(
            GitChangeRepository::apply_plan_in(&mut tx, &second, 50)
                .await
                .unwrap(),
            ApplyGitChangePlanOutcome::Applied
        );
        tx.commit().await.unwrap();
        let event_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM activity_events")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(
            event_count, 4,
            "A→B→A→B across observations emits a new instance once"
        );
        let new_keys: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM activity_events WHERE dedupe_key LIKE 'git_change:project-1:path-1:2:%'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(new_keys, 2);
        pool.close().await;
    }
}
