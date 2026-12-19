use std::collections::HashMap;

use serde::de::DeserializeOwned;
use sqlx::sqlite::SqliteRow;
use sqlx::{Row, SqlitePool};
use uuid::Uuid;

use crate::domain::{
    GitSnapshot, ObservedHead, ObservedRemote, PathAvailability, PathIssue, Project, ProjectPath,
    ProjectStatus, RecentCommit, WorkingTreeStatus,
};

pub struct NewProjectInput<'a> {
    pub name: &'a str,
    pub root_path: &'a str,
    pub canonical_path_hash: &'a str,
    pub snapshot: &'a GitSnapshot,
    pub now: i64,
}

pub struct ProjectRepository<'a> {
    pool: &'a SqlitePool,
}

impl<'a> ProjectRepository<'a> {
    pub fn new(pool: &'a SqlitePool) -> Self {
        Self { pool }
    }

    pub async fn list_projects(&self) -> Result<Vec<Project>, sqlx::Error> {
        let project_rows = sqlx::query(
            "SELECT id, name, description, status, created_at, updated_at \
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
                created_at: row.try_get("created_at")?,
                updated_at: row.try_get("updated_at")?,
                paths: Vec::new(),
            });
        }

        let path_rows = sqlx::query(
            "SELECT pp.id, pp.project_id, pp.root_path, pp.canonical_path_hash, pp.is_primary, \
                    pp.last_scanned_at, pp.last_verified_at, pp.availability_state, \
                    pp.availability_reason_code, pp.availability_reason_message, \
                    s.observed_at AS snapshot_observed_at, s.head_json, s.status_json, \
                    s.recent_commit_json, s.remotes_json \
             FROM project_paths pp \
             LEFT JOIN project_path_git_snapshots s ON s.project_path_id = pp.id \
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

    /// Confirms one candidate atomically: either the existing Project for this canonical
    /// root is returned, or Project + ProjectPath + snapshot are inserted in a single
    /// `BEGIN IMMEDIATE` transaction. The write lock makes duplicate and concurrent
    /// confirms idempotent. No other table is written (notably no ActivityEvent table).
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
             WHERE canonical_path_hash = ? \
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
             (id, project_id, root_path, canonical_path_hash, is_primary, last_scanned_at, \
              last_verified_at, availability_state, availability_reason_code, \
              availability_reason_message, created_at) \
             VALUES (?, ?, ?, ?, 1, ?, ?, 'AVAILABLE', NULL, NULL, ?)",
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
    let reason_code: Option<String> = row.try_get("availability_reason_code")?;
    let reason_message: Option<String> = row.try_get("availability_reason_message")?;
    let availability_issue = match (reason_code, reason_message) {
        (Some(code), Some(message)) => Some(PathIssue::new(code, message)),
        _ => None,
    };
    let is_primary: i64 = row.try_get("is_primary")?;

    let observed_at: Option<i64> = row.try_get("snapshot_observed_at")?;
    let snapshot = match observed_at {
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
    };

    Ok(ProjectPath {
        id: row.try_get("id")?,
        root_path: row.try_get("root_path")?,
        canonical_path_hash: row.try_get("canonical_path_hash")?,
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
