use std::collections::HashMap;

use serde::de::DeserializeOwned;
use sqlx::sqlite::SqliteRow;
use sqlx::{Row, SqliteConnection, SqlitePool};
use uuid::Uuid;

use crate::domain::{
    GitSnapshot, ObservedHead, ObservedRemote, PathAvailability, PathIssue, Project, ProjectPath,
    ProjectPathKind, ProjectRepo, ProjectStatus, RecentCommit, RemoteLocatorKind,
    WorkingTreeStatus,
};
use crate::git_change_repository::{invalidate_baseline_in, invalidate_project_in};

pub struct NewProjectInput<'a> {
    pub name: &'a str,
    pub root_path: &'a str,
    pub canonical_path_hash: &'a str,
    pub snapshot: &'a GitSnapshot,
    pub now: i64,
}

/// Input for adding (or reviving) one per-Project ProjectPath association.
///
/// The application service has already resolved the real filesystem identity. It supplies
/// either a fresh observation (`issue == None`; `snapshot` is present for an available Git
/// root and absent for a non-Git root) or the structured issue explaining why the root is
/// currently unavailable while its identity remains the stored one.
pub struct AddProjectPathInput<'a> {
    pub project_id: &'a str,
    pub root_path: &'a str,
    pub canonical_path_hash: &'a str,
    pub kind: ProjectPathKind,
    pub snapshot: Option<&'a GitSnapshot>,
    pub issue: Option<&'a PathIssue>,
    pub now: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AddProjectPathResult {
    pub path_id: String,
    /// True when the association became active (a new row, or a soft-removed association
    /// revived in place). False when the root was already active on this Project and only
    /// its latest observation was refreshed.
    pub added: bool,
}

/// Outcome of explicitly confirming a candidate locator. `created` is true for a new row or
/// for a soft-removed row revived in place; false when an identical active association
/// already existed (the repeated confirmation is a no-op).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConfirmRepoResult {
    pub repo: ProjectRepo,
    pub created: bool,
}

/// Outcome of correcting one active association's confirmed locator.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UpdateRepoResult {
    Updated(ProjectRepo),
    Unchanged(ProjectRepo),
    /// No active ProjectRepo with this id belongs to the Project.
    NotFound,
    /// Another active association of the same Project already uses the normalized locator.
    Duplicate,
}

/// Outcome of soft-removing one ProjectRepo association.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RemoveRepoResult {
    Removed,
    AlreadyRemoved,
    NotFound,
}

/// Outcome of explicitly linking or unlinking one ProjectRepo with a GitHubRepo.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RepoGithubLinkOutcome {
    /// The link fields (and `updated_at` bookkeeping) actually changed.
    Updated,
    /// The requested link state was already in effect; nothing was touched.
    Unchanged,
    /// No active ProjectRepo with this id belongs to the Project.
    NotFound,
}

/// Outcome of one atomic archive/restore attempt. See
/// [`ProjectRepository::set_project_archived_state`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SetProjectArchivedOutcome {
    /// The requested intent is in effect (status changed, or it already matched).
    Completed,
    /// No Project with this id exists.
    NotFound,
    /// The Project is a merged archived alias; restoring it directly is refused, no writes.
    AliasRestoreRejected,
}

pub struct ProjectRepository<'a> {
    pool: &'a SqlitePool,
}

impl<'a> ProjectRepository<'a> {
    pub fn new(pool: &'a SqlitePool) -> Self {
        Self { pool }
    }

    /// Returns every Project (active and archived) with its active ProjectPath
    /// associations. Soft-removed associations are deliberately excluded from the read
    /// model while their rows, snapshots and primary-role history stay in SQLite.
    pub async fn list_projects(&self) -> Result<Vec<Project>, sqlx::Error> {
        let project_rows = sqlx::query(
            "SELECT id, name, description, status, merged_into_project_id, created_at, updated_at \
             FROM projects \
             ORDER BY lower(name) ASC, created_at ASC, id ASC",
        )
        .fetch_all(self.pool)
        .await?;

        let mut projects: Vec<Project> = Vec::with_capacity(project_rows.len());
        let mut indexes: HashMap<String, usize> = HashMap::new();
        for row in project_rows {
            let id: String = row.try_get("id")?;
            let status_text: String = row.try_get("status")?;
            let status = match status_text.as_str() {
                "ACTIVE" => ProjectStatus::Active,
                "ARCHIVED" => ProjectStatus::Archived,
                other => {
                    return Err(decode_error(format!(
                        "unrecognized project status in database: {other}"
                    )))
                }
            };
            indexes.insert(id.clone(), projects.len());
            projects.push(Project {
                id,
                name: row.try_get("name")?,
                description: row.try_get("description")?,
                status,
                merged_into_project_id: row.try_get("merged_into_project_id")?,
                created_at: row.try_get("created_at")?,
                updated_at: row.try_get("updated_at")?,
                paths: Vec::new(),
                repos: Vec::new(),
                repo_candidates: Vec::new(),
            });
        }

        let path_rows = sqlx::query(
            "SELECT pp.id, pp.project_id, pp.root_path, pp.canonical_path_hash, pp.path_kind, \
                    pp.is_primary, pp.last_scanned_at, pp.last_verified_at, \
                    pp.availability_state, pp.availability_reason_code, \
                    pp.availability_reason_message, s.observed_at AS snapshot_observed_at, \
                    s.head_json, s.status_json, s.recent_commit_json, s.remotes_json \
             FROM project_paths pp \
             LEFT JOIN project_path_git_snapshots s ON s.project_path_id = pp.id \
             WHERE pp.removed_at IS NULL \
             ORDER BY pp.is_primary DESC, pp.created_at ASC, pp.id ASC",
        )
        .fetch_all(self.pool)
        .await?;
        for row in path_rows {
            let project_id: String = row.try_get("project_id")?;
            let path = map_path_row(&row)?;
            if let Some(index) = indexes.get(&project_id) {
                projects[*index].paths.push(path);
            }
        }

        let repo_rows = sqlx::query(
            "SELECT id, project_id, provider, external_repo_id, locator_kind, repo_url, normalized_repo_url, \
                    created_at, updated_at \
             FROM project_repos \
             WHERE removed_at IS NULL \
             ORDER BY created_at ASC, id ASC",
        )
        .fetch_all(self.pool)
        .await?;
        for row in repo_rows {
            let project_id: String = row.try_get("project_id")?;
            let repo = map_repo_row(&row)?;
            if let Some(index) = indexes.get(&project_id) {
                projects[*index].repos.push(repo);
            }
        }
        Ok(projects)
    }

    pub async fn get_project(&self, project_id: &str) -> Result<Option<Project>, sqlx::Error> {
        Ok(self
            .list_projects()
            .await?
            .into_iter()
            .find(|project| project.id == project_id))
    }

    /// Records a successful Git observation and its snapshot atomically. Availability and
    /// the snapshot are updated together so a crash can never leave a "fresh" timestamp
    /// beside an older snapshot.
    pub async fn record_observation_success(
        &self,
        project_path_id: &str,
        now: i64,
        snapshot: &GitSnapshot,
    ) -> Result<(), sqlx::Error> {
        let mut transaction = self.pool.begin().await?;
        sqlx::query(
            "UPDATE project_paths \
             SET availability_state = 'AVAILABLE', availability_reason_code = NULL, \
                 availability_reason_message = NULL, last_scanned_at = ?, last_verified_at = ? \
             WHERE id = ?",
        )
        .bind(now)
        .bind(now)
        .bind(project_path_id)
        .execute(&mut *transaction)
        .await?;
        upsert_snapshot(&mut transaction, project_path_id, snapshot).await?;
        transaction.commit().await?;
        Ok(())
    }

    /// Records a successful validation of a non-Git root: availability and timestamps
    /// only. It never touches the Git snapshot table, so no Git evidence is fabricated.
    pub async fn record_path_validation_success(
        &self,
        project_path_id: &str,
        now: i64,
    ) -> Result<(), sqlx::Error> {
        sqlx::query(
            "UPDATE project_paths \
             SET availability_state = 'AVAILABLE', availability_reason_code = NULL, \
                 availability_reason_message = NULL, last_scanned_at = ?, last_verified_at = ? \
             WHERE id = ?",
        )
        .bind(now)
        .bind(now)
        .bind(project_path_id)
        .execute(self.pool)
        .await?;
        Ok(())
    }

    /// Records a failed observation. It intentionally does not touch the snapshot table, so
    /// the last successful observation is preserved and clearly marked by availability.
    pub async fn record_observation_failure(
        &self,
        project_path_id: &str,
        now: i64,
        issue: &PathIssue,
    ) -> Result<(), sqlx::Error> {
        sqlx::query(
            "UPDATE project_paths \
             SET availability_state = 'UNAVAILABLE', availability_reason_code = ?, \
                 availability_reason_message = ?, last_scanned_at = ? \
             WHERE id = ?",
        )
        .bind(&issue.code)
        .bind(&issue.message)
        .bind(now)
        .bind(project_path_id)
        .execute(self.pool)
        .await?;
        Ok(())
    }

    /// Confirms one candidate atomically: either the existing Project that already has an
    /// active association for this canonical root is returned, or a Project, its
    /// ProjectPath and the Git snapshot are inserted in a single `BEGIN IMMEDIATE`
    /// transaction. The write lock makes duplicate and concurrent confirms idempotent.
    /// Only an active association is reused: a root whose only association was
    /// soft-removed can be confirmed as a fresh Project (uniqueness is per Project).
    pub async fn confirm_project(
        &self,
        input: &NewProjectInput<'_>,
    ) -> Result<(String, bool), sqlx::Error> {
        // `Transaction` owns the acquired connection and rolls back on early errors/drop.
        // BEGIN IMMEDIATE takes the SQLite write lock before the existence check, so two
        // racing confirms serialize: the second observes the first's committed Project.
        let mut transaction = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        let existing: Option<String> = sqlx::query_scalar(
            "SELECT project_id FROM project_paths \
             WHERE canonical_path_hash = ? AND removed_at IS NULL \
             ORDER BY created_at ASC, id ASC LIMIT 1",
        )
        .bind(input.canonical_path_hash)
        .fetch_optional(&mut *transaction)
        .await?;
        if let Some(project_id) = existing {
            transaction.commit().await?;
            return Ok((project_id, false));
        }

        let project_id = Uuid::new_v4().to_string();
        let project_path_id = Uuid::new_v4().to_string();
        sqlx::query(
            "INSERT INTO projects \
             (id, name, description, status, merged_into_project_id, created_at, updated_at) \
             VALUES (?, ?, NULL, 'ACTIVE', NULL, ?, ?)",
        )
        .bind(&project_id)
        .bind(input.name)
        .bind(input.now)
        .bind(input.now)
        .execute(&mut *transaction)
        .await?;
        sqlx::query(
            "INSERT INTO project_paths \
             (id, project_id, root_path, canonical_path_hash, path_kind, removed_at, is_primary, \
              last_scanned_at, last_verified_at, availability_state, availability_reason_code, \
              availability_reason_message, created_at) \
             VALUES (?, ?, ?, ?, 'GIT', NULL, 1, ?, ?, 'AVAILABLE', NULL, NULL, ?)",
        )
        .bind(&project_path_id)
        .bind(&project_id)
        .bind(input.root_path)
        .bind(input.canonical_path_hash)
        .bind(input.now)
        .bind(input.now)
        .bind(input.now)
        .execute(&mut *transaction)
        .await?;
        upsert_snapshot(&mut transaction, &project_path_id, input.snapshot).await?;
        transaction.commit().await?;
        Ok((project_id, true))
    }

    /// Adds a confirmed root to a Project, or revives/refreshes its existing association.
    ///
    /// Uniqueness is `(project_id, canonical_path_hash)`, so the same root can belong to
    /// several Projects (each with its own row) but never twice to one Project. All reads
    /// and writes below run in one `BEGIN IMMEDIATE` transaction, which serializes
    /// duplicate/concurrent adds and shares; the partial unique index on the active
    /// primary path is the final integrity guard.
    pub async fn add_or_update_path(
        &self,
        input: &AddProjectPathInput<'_>,
    ) -> Result<AddProjectPathResult, sqlx::Error> {
        let mut transaction = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        let project_exists: Option<i64> = sqlx::query_scalar("SELECT 1 FROM projects WHERE id = ?")
            .bind(input.project_id)
            .fetch_optional(&mut *transaction)
            .await?;
        if project_exists.is_none() {
            return Err(sqlx::Error::RowNotFound);
        }

        let available = input.issue.is_none();
        let availability_state = if available {
            "AVAILABLE"
        } else {
            "UNAVAILABLE"
        };
        let issue_code = input.issue.map(|issue| issue.code.as_str());
        let issue_message = input.issue.map(|issue| issue.message.as_str());
        // Only an available Git observation may carry Git evidence. Non-Git associations
        // never expose a snapshot in the read model, even if an older row has one.
        let snapshot = if available && input.kind == ProjectPathKind::Git {
            input.snapshot
        } else {
            None
        };

        let existing = sqlx::query(
            "SELECT id, removed_at, is_primary FROM project_paths \
             WHERE project_id = ? AND canonical_path_hash = ?",
        )
        .bind(input.project_id)
        .bind(input.canonical_path_hash)
        .fetch_optional(&mut *transaction)
        .await?;

        let result = if let Some(row) = existing {
            let path_id: String = row.try_get("id")?;
            let removed_at: Option<i64> = row.try_get("removed_at")?;
            let was_primary: i64 = row.try_get("is_primary")?;
            let was_removed = removed_at.is_some();

            let is_primary = if was_removed {
                // A revived association takes the primary role only when nothing else is
                // active on the Project; otherwise the existing primary stays untouched.
                let other_active: i64 = sqlx::query_scalar(
                    "SELECT COUNT(*) FROM project_paths \
                     WHERE project_id = ? AND removed_at IS NULL AND id <> ?",
                )
                .bind(input.project_id)
                .bind(&path_id)
                .fetch_one(&mut *transaction)
                .await?;
                other_active == 0
            } else if was_primary != 0 {
                true
            } else {
                // Self-healing for legacy/inconsistent data: keep exactly one primary.
                let other_primary: i64 = sqlx::query_scalar(
                    "SELECT COUNT(*) FROM project_paths \
                     WHERE project_id = ? AND removed_at IS NULL AND id <> ? AND is_primary = 1",
                )
                .bind(input.project_id)
                .bind(&path_id)
                .fetch_one(&mut *transaction)
                .await?;
                other_primary == 0
            };

            sqlx::query(
                "UPDATE project_paths \
                 SET root_path = ?, path_kind = ?, availability_state = ?, \
                     availability_reason_code = ?, availability_reason_message = ?, \
                     last_scanned_at = ?, \
                     last_verified_at = CASE WHEN ? = 1 THEN ? ELSE last_verified_at END, \
                     removed_at = NULL, is_primary = ? \
                 WHERE id = ?",
            )
            .bind(input.root_path)
            .bind(input.kind.as_db_str())
            .bind(availability_state)
            .bind(issue_code)
            .bind(issue_message)
            .bind(input.now)
            .bind(if available { 1_i64 } else { 0_i64 })
            .bind(input.now)
            .bind(if is_primary { 1_i64 } else { 0_i64 })
            .bind(&path_id)
            .execute(&mut *transaction)
            .await?;
            if let Some(snapshot) = snapshot {
                upsert_snapshot(&mut transaction, &path_id, snapshot).await?;
            }
            if was_removed || input.kind == ProjectPathKind::Git {
                // A revived association, or an explicit re-confirmation that refreshes the
                // snapshot outside the refresh batch, is a new observation-chain boundary:
                // its first later complete refresh only establishes a comparable baseline.
                invalidate_baseline_in(&mut transaction, input.project_id, &path_id, input.now)
                    .await?;
            }
            touch_project(&mut transaction, input.project_id, input.now).await?;
            AddProjectPathResult {
                path_id,
                added: was_removed,
            }
        } else {
            let path_id = Uuid::new_v4().to_string();
            let other_active: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM project_paths \
                 WHERE project_id = ? AND removed_at IS NULL",
            )
            .bind(input.project_id)
            .fetch_one(&mut *transaction)
            .await?;
            let is_primary = other_active == 0;
            let last_verified_at = if available { Some(input.now) } else { None };
            sqlx::query(
                "INSERT INTO project_paths \
                 (id, project_id, root_path, canonical_path_hash, path_kind, is_primary, \
                  last_scanned_at, last_verified_at, availability_state, \
                  availability_reason_code, availability_reason_message, created_at, removed_at) \
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)",
            )
            .bind(&path_id)
            .bind(input.project_id)
            .bind(input.root_path)
            .bind(input.canonical_path_hash)
            .bind(input.kind.as_db_str())
            .bind(if is_primary { 1_i64 } else { 0_i64 })
            .bind(input.now)
            .bind(last_verified_at)
            .bind(availability_state)
            .bind(issue_code)
            .bind(issue_message)
            .bind(input.now)
            .execute(&mut *transaction)
            .await?;
            if let Some(snapshot) = snapshot {
                upsert_snapshot(&mut transaction, &path_id, snapshot).await?;
            }
            touch_project(&mut transaction, input.project_id, input.now).await?;
            AddProjectPathResult {
                path_id,
                added: true,
            }
        };
        transaction.commit().await?;
        Ok(result)
    }

    /// Soft-removes one active association from a Project.
    ///
    /// The row is never physically deleted: `removed_at` is set, `is_primary` is cleared,
    /// and the snapshot row (and the rest of the Project, its other paths and all history)
    /// remains. When the primary association is removed, the earliest remaining active
    /// path is promoted inside the same transaction. Removing the last path is allowed:
    /// the Project keeps its ACTIVE/ARCHIVED intent and simply has zero active paths.
    ///
    /// Returns `Ok(false)` when the path id does not belong to this Project. Removing an
    /// already removed association is an idempotent no-op (including `updated_at`).
    pub async fn remove_path(
        &self,
        project_id: &str,
        path_id: &str,
        now: i64,
    ) -> Result<bool, sqlx::Error> {
        let mut transaction = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        let row = sqlx::query(
            "SELECT is_primary, removed_at FROM project_paths \
             WHERE id = ? AND project_id = ?",
        )
        .bind(path_id)
        .bind(project_id)
        .fetch_optional(&mut *transaction)
        .await?;
        let Some(row) = row else {
            transaction.rollback().await?;
            return Ok(false);
        };
        let was_primary: i64 = row.try_get("is_primary")?;
        let removed_at: Option<i64> = row.try_get("removed_at")?;
        if removed_at.is_some() {
            transaction.commit().await?;
            return Ok(true);
        }

        sqlx::query("UPDATE project_paths SET removed_at = ?, is_primary = 0 WHERE id = ?")
            .bind(now)
            .bind(path_id)
            .execute(&mut *transaction)
            .await?;
        invalidate_baseline_in(&mut transaction, project_id, path_id, now).await?;
        if was_primary != 0 {
            sqlx::query(
                "UPDATE project_paths SET is_primary = 1 WHERE id = ( \
                     SELECT id FROM project_paths \
                     WHERE project_id = ? AND removed_at IS NULL \
                     ORDER BY created_at ASC, id ASC LIMIT 1 \
                 )",
            )
            .bind(project_id)
            .execute(&mut *transaction)
            .await?;
        }
        touch_project(&mut transaction, project_id, now).await?;
        transaction.commit().await?;
        Ok(true)
    }

    /// Atomically applies the user's archive intent, including the merge-alias guard.
    ///
    /// The guard read (`merged_into_project_id`) and the status write happen in the SAME
    /// `BEGIN IMMEDIATE` transaction, so a concurrent merge cannot turn the Project into an
    /// alias between the check and the write (which would leave an inconsistent ACTIVE
    /// alias). Outcomes:
    ///
    /// * no such Project → [`SetProjectArchivedOutcome::NotFound`];
    /// * merged alias + restore (`archived == false`) → [`SetProjectArchivedOutcome::AliasRestoreRejected`]
    ///   with no writes;
    /// * merged alias + archive (`archived == true`) → no-op, [`SetProjectArchivedOutcome::Completed`];
    /// * otherwise flips only `status`/`updated_at` when the status differs. A no-op
    ///   (including an already matching status) leaves `updated_at` untouched.
    ///
    /// No path, snapshot, availability or external state is read or rewritten.
    pub async fn set_project_archived_state(
        &self,
        project_id: &str,
        archived: bool,
        now: i64,
    ) -> Result<SetProjectArchivedOutcome, sqlx::Error> {
        let target = if archived {
            ProjectStatus::Archived
        } else {
            ProjectStatus::Active
        };
        let mut transaction = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        let row = sqlx::query("SELECT status, merged_into_project_id FROM projects WHERE id = ?")
            .bind(project_id)
            .fetch_optional(&mut *transaction)
            .await?;
        let Some(row) = row else {
            transaction.rollback().await?;
            return Ok(SetProjectArchivedOutcome::NotFound);
        };
        let current: String = row.try_get("status")?;
        let merged_into: Option<String> = row.try_get("merged_into_project_id")?;
        if merged_into.is_some() {
            transaction.rollback().await?;
            return Ok(if archived {
                // Archiving a merged alias is already its steady state: a silent no-op.
                SetProjectArchivedOutcome::Completed
            } else {
                SetProjectArchivedOutcome::AliasRestoreRejected
            });
        }
        if current != target.as_db_str() {
            sqlx::query("UPDATE projects SET status = ?, updated_at = ? WHERE id = ?")
                .bind(target.as_db_str())
                .bind(now)
                .bind(project_id)
                .execute(&mut *transaction)
                .await?;
            // Archive/restore is an observation-chain boundary for every path of this
            // Project: a restored Project must re-establish its baselines, never diff
            // across the archived period.
            invalidate_project_in(&mut transaction, project_id, now).await?;
        }
        transaction.commit().await?;
        Ok(SetProjectArchivedOutcome::Completed)
    }

    /// Explicitly confirms one ProjectRepo association for a Project.
    ///
    /// * A new locator inserts a row with its own UUID identity.
    /// * Repeating the same candidate identity `(locator_kind, normalized_repo_url)` while
    ///   the association is active is a no-op returning the existing row
    ///   (`created = false`): no duplicate row, no rewritten locator and no `updated_at`
    ///   change.
    /// * A soft-removed row with the same candidate identity is revived in place with the
    ///   same id and `created_at` (`created = true`), never duplicated.
    ///
    /// The check and write run in one `BEGIN IMMEDIATE` transaction, which together with
    /// the partial unique index makes duplicate/concurrent confirmation idempotent.
    /// Different Projects have separate rows and are never constrained against each other.
    pub async fn confirm_repo(
        &self,
        project_id: &str,
        locator_kind: RemoteLocatorKind,
        repo_url: &str,
        normalized_repo_url: &str,
        now: i64,
    ) -> Result<Option<ConfirmRepoResult>, sqlx::Error> {
        let mut transaction = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        let project_exists: Option<i64> = sqlx::query_scalar("SELECT 1 FROM projects WHERE id = ?")
            .bind(project_id)
            .fetch_optional(&mut *transaction)
            .await?;
        if project_exists.is_none() {
            transaction.rollback().await?;
            return Ok(None);
        }

        let existing = sqlx::query(
            "SELECT id, removed_at FROM project_repos \
             WHERE project_id = ? AND locator_kind = ? AND normalized_repo_url = ? \
             ORDER BY (removed_at IS NULL) DESC, created_at ASC, id ASC LIMIT 1",
        )
        .bind(project_id)
        .bind(locator_kind.as_db_str())
        .bind(normalized_repo_url)
        .fetch_optional(&mut *transaction)
        .await?;

        let (repo, created) = if let Some(row) = existing {
            let repo_id: String = row.try_get("id")?;
            let removed_at: Option<i64> = row.try_get("removed_at")?;
            if removed_at.is_none() {
                // Repeated confirmation of an active association: return it unchanged.
                let repo = fetch_active_repo(&mut transaction, &repo_id)
                    .await?
                    .ok_or(sqlx::Error::RowNotFound)?;
                transaction.commit().await?;
                return Ok(Some(ConfirmRepoResult {
                    repo,
                    created: false,
                }));
            }
            // Reviving a soft-removed row is a fresh explicit confirmation: an old
            // GitHubRepo link is deliberately not revived. An active row reached above
            // keeps its link untouched (repeated confirmation is a no-op).
            sqlx::query(
                "UPDATE project_repos \
                 SET provider = 'local', external_repo_id = NULL, locator_kind = ?, repo_url = ?, \
                     normalized_repo_url = ?, \
                     updated_at = ?, removed_at = NULL \
                 WHERE id = ?",
            )
            .bind(locator_kind.as_db_str())
            .bind(repo_url)
            .bind(normalized_repo_url)
            .bind(now)
            .bind(&repo_id)
            .execute(&mut *transaction)
            .await?;
            touch_project(&mut transaction, project_id, now).await?;
            let repo = fetch_active_repo(&mut transaction, &repo_id)
                .await?
                .ok_or(sqlx::Error::RowNotFound)?;
            (repo, true)
        } else {
            let repo_id = Uuid::new_v4().to_string();
            sqlx::query(
                "INSERT INTO project_repos \
                 (id, project_id, provider, external_repo_id, locator_kind, repo_url, normalized_repo_url, \
                  created_at, updated_at, removed_at) \
                 VALUES (?, ?, 'local', NULL, ?, ?, ?, ?, ?, NULL)",
            )
            .bind(&repo_id)
            .bind(project_id)
            .bind(locator_kind.as_db_str())
            .bind(repo_url)
            .bind(normalized_repo_url)
            .bind(now)
            .bind(now)
            .execute(&mut *transaction)
            .await?;
            touch_project(&mut transaction, project_id, now).await?;
            let repo = fetch_active_repo(&mut transaction, &repo_id)
                .await?
                .ok_or(sqlx::Error::RowNotFound)?;
            (repo, true)
        };
        transaction.commit().await?;
        Ok(Some(ConfirmRepoResult { repo, created }))
    }

    /// Explicitly links one active ProjectRepo to a synced GitHubRepo by its stable
    /// external Repository ID: `provider = 'github'`, `external_repo_id = repository_id`.
    ///
    /// The application service verifies that the GitHub repository exists in
    /// `github_repos`; this method only writes the two reserved columns and the
    /// `updated_at` bookkeeping. Linking to the same target is an idempotent no-op that
    /// leaves `updated_at` untouched. Linking a different target is an explicit re-match:
    /// the single value is replaced in place and no ProjectRepo row is created. Only the
    /// owning Project's `updated_at` is touched when something actually changed. The
    /// locator, removed state, other associations, `github_repos` and all history are
    /// never modified. Returns `NotFound` unless the row is active and belongs to the
    /// Project.
    pub async fn set_repo_github_link(
        &self,
        project_id: &str,
        repo_id: &str,
        github_repository_id: &str,
        now: i64,
    ) -> Result<RepoGithubLinkOutcome, sqlx::Error> {
        let mut transaction = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        let row = sqlx::query(
            "SELECT provider, external_repo_id FROM project_repos \
             WHERE id = ? AND project_id = ? AND removed_at IS NULL",
        )
        .bind(repo_id)
        .bind(project_id)
        .fetch_optional(&mut *transaction)
        .await?;
        let Some(row) = row else {
            transaction.rollback().await?;
            return Ok(RepoGithubLinkOutcome::NotFound);
        };
        let provider: String = row.try_get("provider")?;
        let external_repo_id: Option<String> = row.try_get("external_repo_id")?;
        if provider == "github" && external_repo_id.as_deref() == Some(github_repository_id) {
            transaction.commit().await?;
            return Ok(RepoGithubLinkOutcome::Unchanged);
        }
        sqlx::query(
            "UPDATE project_repos \
             SET provider = 'github', external_repo_id = ?, updated_at = ? \
             WHERE id = ? AND project_id = ? AND removed_at IS NULL",
        )
        .bind(github_repository_id)
        .bind(now)
        .bind(repo_id)
        .bind(project_id)
        .execute(&mut *transaction)
        .await?;
        touch_project(&mut transaction, project_id, now).await?;
        transaction.commit().await?;
        Ok(RepoGithubLinkOutcome::Updated)
    }

    /// Explicitly clears the GitHubRepo link of one active ProjectRepo, resetting only
    /// `provider = 'local'` and `external_repo_id = NULL` (plus `updated_at` bookkeeping).
    ///
    /// The ProjectRepo row, its locator, the GitHubRepo snapshot and all history are
    /// preserved. Clearing an already unlinked association is an idempotent no-op
    /// (including `updated_at`). Returns `NotFound` unless the row is active and belongs
    /// to the Project.
    pub async fn clear_repo_github_link(
        &self,
        project_id: &str,
        repo_id: &str,
        now: i64,
    ) -> Result<RepoGithubLinkOutcome, sqlx::Error> {
        let mut transaction = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        let row = sqlx::query(
            "SELECT provider, external_repo_id FROM project_repos \
             WHERE id = ? AND project_id = ? AND removed_at IS NULL",
        )
        .bind(repo_id)
        .bind(project_id)
        .fetch_optional(&mut *transaction)
        .await?;
        let Some(row) = row else {
            transaction.rollback().await?;
            return Ok(RepoGithubLinkOutcome::NotFound);
        };
        let provider: String = row.try_get("provider")?;
        let external_repo_id: Option<String> = row.try_get("external_repo_id")?;
        if provider == "local" && external_repo_id.is_none() {
            transaction.commit().await?;
            return Ok(RepoGithubLinkOutcome::Unchanged);
        }
        sqlx::query(
            "UPDATE project_repos \
             SET provider = 'local', external_repo_id = NULL, updated_at = ? \
             WHERE id = ? AND project_id = ? AND removed_at IS NULL",
        )
        .bind(now)
        .bind(repo_id)
        .bind(project_id)
        .execute(&mut *transaction)
        .await?;
        touch_project(&mut transaction, project_id, now).await?;
        transaction.commit().await?;
        Ok(RepoGithubLinkOutcome::Updated)
    }

    /// Corrects the user-confirmed locator of one active ProjectRepo in place.
    ///
    /// The row id and `created_at` are preserved, so references remain valid. Only the
    /// confirmed metadata (`locator_kind`, `repo_url`, `normalized_repo_url`, `updated_at`)
    /// and the owning Project's `updated_at` change. Paths, snapshots, Git configuration
    /// and other associations are never read or written. A confirmed GitHubRepo link
    /// (`provider` / `external_repo_id`) is deliberately preserved: the external
    /// Repository ID is the identity, so correcting the local locator does not break or
    /// silently re-create the match. Clearing a match is an explicit unlink only.
    /// `(locator_kind, normalized_repo_url)` is a per-Project dedupe key only: colliding
    /// with another active association of the same Project is rejected (`Duplicate`)
    /// instead of merging rows; an identical edit is `Unchanged`.
    pub async fn update_repo(
        &self,
        project_id: &str,
        repo_id: &str,
        locator_kind: RemoteLocatorKind,
        repo_url: &str,
        normalized_repo_url: &str,
        now: i64,
    ) -> Result<UpdateRepoResult, sqlx::Error> {
        let mut transaction = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        let row = sqlx::query(
            "SELECT locator_kind, repo_url, normalized_repo_url FROM project_repos \
             WHERE id = ? AND project_id = ? AND removed_at IS NULL",
        )
        .bind(repo_id)
        .bind(project_id)
        .fetch_optional(&mut *transaction)
        .await?;
        let Some(row) = row else {
            transaction.rollback().await?;
            return Ok(UpdateRepoResult::NotFound);
        };
        let current_kind: String = row.try_get("locator_kind")?;
        let current_url: String = row.try_get("repo_url")?;
        let current_normalized: String = row.try_get("normalized_repo_url")?;
        if current_kind == locator_kind.as_db_str()
            && current_url == repo_url
            && current_normalized == normalized_repo_url
        {
            let repo = fetch_active_repo(&mut transaction, repo_id)
                .await?
                .ok_or(sqlx::Error::RowNotFound)?;
            transaction.commit().await?;
            return Ok(UpdateRepoResult::Unchanged(repo));
        }
        let duplicate: Option<String> = sqlx::query_scalar(
            "SELECT id FROM project_repos \
             WHERE project_id = ? AND locator_kind = ? AND normalized_repo_url = ? \
               AND removed_at IS NULL AND id <> ? \
             LIMIT 1",
        )
        .bind(project_id)
        .bind(locator_kind.as_db_str())
        .bind(normalized_repo_url)
        .bind(repo_id)
        .fetch_optional(&mut *transaction)
        .await?;
        if duplicate.is_some() {
            transaction.rollback().await?;
            return Ok(UpdateRepoResult::Duplicate);
        }
        sqlx::query(
            "UPDATE project_repos \
             SET locator_kind = ?, repo_url = ?, normalized_repo_url = ?, updated_at = ? \
             WHERE id = ?",
        )
        .bind(locator_kind.as_db_str())
        .bind(repo_url)
        .bind(normalized_repo_url)
        .bind(now)
        .bind(repo_id)
        .execute(&mut *transaction)
        .await?;
        touch_project(&mut transaction, project_id, now).await?;
        let repo = fetch_active_repo(&mut transaction, repo_id)
            .await?
            .ok_or(sqlx::Error::RowNotFound)?;
        transaction.commit().await?;
        Ok(UpdateRepoResult::Updated(repo))
    }

    /// Soft-removes one ProjectRepo association. The row is retained with `removed_at`
    /// set (and `updated_at` / the Project's `updated_at` advanced only when something
    /// actually changed). Removing an already removed row is an idempotent no-op. The
    /// reserved `provider` / `external_repo_id` link fields stay on the soft-removed row
    /// as history (it is no longer in the active read model) and are never cleared here.
    /// No other association, Project, ProjectPath, snapshot or other table is touched.
    pub async fn remove_repo(
        &self,
        project_id: &str,
        repo_id: &str,
        now: i64,
    ) -> Result<RemoveRepoResult, sqlx::Error> {
        let mut transaction = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        let row =
            sqlx::query("SELECT removed_at FROM project_repos WHERE id = ? AND project_id = ?")
                .bind(repo_id)
                .bind(project_id)
                .fetch_optional(&mut *transaction)
                .await?;
        let Some(row) = row else {
            transaction.rollback().await?;
            return Ok(RemoveRepoResult::NotFound);
        };
        let removed_at: Option<i64> = row.try_get("removed_at")?;
        if removed_at.is_some() {
            transaction.commit().await?;
            return Ok(RemoveRepoResult::AlreadyRemoved);
        }
        sqlx::query("UPDATE project_repos SET removed_at = ?, updated_at = ? WHERE id = ?")
            .bind(now)
            .bind(now)
            .bind(repo_id)
            .execute(&mut *transaction)
            .await?;
        touch_project(&mut transaction, project_id, now).await?;
        transaction.commit().await?;
        Ok(RemoveRepoResult::Removed)
    }
}

async fn fetch_active_repo(
    executor: &mut SqliteConnection,
    repo_id: &str,
) -> Result<Option<ProjectRepo>, sqlx::Error> {
    let row = sqlx::query(
        "SELECT id, project_id, provider, external_repo_id, locator_kind, repo_url, normalized_repo_url, \
                created_at, updated_at \
         FROM project_repos WHERE id = ? AND removed_at IS NULL",
    )
    .bind(repo_id)
    .fetch_optional(&mut *executor)
    .await?;
    row.as_ref().map(map_repo_row).transpose()
}

fn map_repo_row(row: &SqliteRow) -> Result<ProjectRepo, sqlx::Error> {
    let locator_kind_text: String = row.try_get("locator_kind")?;
    let locator_kind = RemoteLocatorKind::from_db_str(&locator_kind_text).ok_or_else(|| {
        decode_error(format!(
            "unrecognized project repo locator kind in database: {locator_kind_text}"
        ))
    })?;
    Ok(ProjectRepo {
        id: row.try_get("id")?,
        project_id: row.try_get("project_id")?,
        provider: row.try_get("provider")?,
        external_repo_id: row.try_get("external_repo_id")?,
        locator_kind,
        repo_url: row.try_get("repo_url")?,
        normalized_repo_url: row.try_get("normalized_repo_url")?,
        created_at: row.try_get("created_at")?,
        updated_at: row.try_get("updated_at")?,
    })
}

async fn touch_project(
    transaction: &mut SqliteConnection,
    project_id: &str,
    now: i64,
) -> Result<(), sqlx::Error> {
    sqlx::query("UPDATE projects SET updated_at = ? WHERE id = ?")
        .bind(now)
        .bind(project_id)
        .execute(&mut *transaction)
        .await?;
    Ok(())
}

async fn upsert_snapshot(
    executor: &mut sqlx::SqliteConnection,
    project_path_id: &str,
    snapshot: &GitSnapshot,
) -> Result<(), sqlx::Error> {
    let head_json = serde_json::to_string(&snapshot.head).map_err(json_decode_error)?;
    let status_json = serde_json::to_string(&snapshot.working_tree).map_err(json_decode_error)?;
    let recent_commit_json = snapshot
        .recent_commit
        .as_ref()
        .map(serde_json::to_string)
        .transpose()
        .map_err(json_decode_error)?;
    let remotes_json = serde_json::to_string(&snapshot.remotes).map_err(json_decode_error)?;
    sqlx::query(
        "INSERT INTO project_path_git_snapshots \
         (project_path_id, observed_at, head_json, status_json, recent_commit_json, remotes_json) \
         VALUES (?, ?, ?, ?, ?, ?) \
         ON CONFLICT(project_path_id) DO UPDATE SET \
             observed_at = excluded.observed_at, \
             head_json = excluded.head_json, \
             status_json = excluded.status_json, \
             recent_commit_json = excluded.recent_commit_json, \
             remotes_json = excluded.remotes_json",
    )
    .bind(project_path_id)
    .bind(snapshot.observed_at)
    .bind(head_json)
    .bind(status_json)
    .bind(recent_commit_json)
    .bind(remotes_json)
    .execute(&mut *executor)
    .await?;
    Ok(())
}

fn map_path_row(row: &SqliteRow) -> Result<ProjectPath, sqlx::Error> {
    let availability_text: String = row.try_get("availability_state")?;
    let availability = match availability_text.as_str() {
        "AVAILABLE" => PathAvailability::Available,
        "UNAVAILABLE" => PathAvailability::Unavailable,
        other => {
            return Err(decode_error(format!(
                "unrecognized path availability in database: {other}"
            )))
        }
    };
    let kind_text: String = row.try_get("path_kind")?;
    let kind = ProjectPathKind::from_db_str(&kind_text)
        .ok_or_else(|| decode_error(format!("unrecognized path kind in database: {kind_text}")))?;
    let reason_code: Option<String> = row.try_get("availability_reason_code")?;
    let reason_message: Option<String> = row.try_get("availability_reason_message")?;
    let availability_issue = match (reason_code, reason_message) {
        (Some(code), Some(message)) => Some(PathIssue::new(code, message)),
        _ => None,
    };
    let is_primary: i64 = row.try_get("is_primary")?;

    let observed_at: Option<i64> = row.try_get("snapshot_observed_at")?;
    // Non-Git roots never carry Git evidence in the read model. A legacy snapshot row (if
    // any) is retained for history but is not surfaced as branch/commit/remote data.
    let snapshot = if kind == ProjectPathKind::NonGit {
        None
    } else {
        match observed_at {
            None => None,
            Some(observed_at) => {
                let head_json: String = row.try_get("head_json")?;
                let status_json: String = row.try_get("status_json")?;
                let recent_commit_json: Option<String> = row.try_get("recent_commit_json")?;
                let remotes_json: String = row.try_get("remotes_json")?;
                let head: ObservedHead = parse_json(&head_json)?;
                let working_tree: WorkingTreeStatus = parse_json(&status_json)?;
                let recent_commit: Option<RecentCommit> =
                    recent_commit_json.as_deref().map(parse_json).transpose()?;
                let remotes: Vec<ObservedRemote> = parse_json(&remotes_json)?;
                Some(GitSnapshot {
                    head,
                    working_tree,
                    recent_commit,
                    remotes,
                    observed_at,
                })
            }
        }
    };

    Ok(ProjectPath {
        id: row.try_get("id")?,
        root_path: row.try_get("root_path")?,
        canonical_path_hash: row.try_get("canonical_path_hash")?,
        kind,
        is_primary: is_primary != 0,
        last_scanned_at: row.try_get("last_scanned_at")?,
        last_verified_at: row.try_get("last_verified_at")?,
        availability,
        availability_issue,
        snapshot,
    })
}

fn parse_json<T: DeserializeOwned>(text: &str) -> Result<T, sqlx::Error> {
    serde_json::from_str(text).map_err(json_decode_error)
}

fn json_decode_error(error: serde_json::Error) -> sqlx::Error {
    sqlx::Error::Decode(Box::new(error))
}

fn decode_error(message: String) -> sqlx::Error {
    sqlx::Error::Decode(Box::new(std::io::Error::new(
        std::io::ErrorKind::InvalidData,
        message,
    )))
}
