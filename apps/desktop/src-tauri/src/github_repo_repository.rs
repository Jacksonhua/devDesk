//! Persistence for synced GitHub repository snapshots.
//!
//! `github_repos.repository_id` is the stable external GitHub Repository ID.
//! A successful 200 snapshot upsert also refreshes the user-visible identity
//! metadata on the matching explicit selection row in the same transaction, so
//! a later sync request uses the new owner/name. A 304 confirmation only
//! advances `last_confirmed_at` (and keeps/refreshes the ETag); it never
//! overwrites the stored snapshot or `last_synced_at`.

use sqlx::sqlite::{SqliteConnection, SqlitePool};
use sqlx::Row;

use crate::github_repo_api::GitHubRepoSnapshot;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitHubRepoRecord {
    pub repository_id: String,
    pub installation_id: String,
    pub owner_login: String,
    pub name: String,
    pub full_name: String,
    pub html_url: String,
    pub description: Option<String>,
    pub private: bool,
    pub fork: bool,
    pub archived: bool,
    pub visibility: String,
    pub default_branch: Option<String>,
    pub source_created_at: Option<i64>,
    pub source_updated_at: Option<i64>,
    pub source_pushed_at: Option<i64>,
    pub etag: Option<String>,
    pub first_seen_at: i64,
    pub last_synced_at: i64,
    pub last_confirmed_at: i64,
}

const RECORD_COLUMNS: &str = "repository_id, installation_id, owner_login, name, full_name, \
     html_url, description, private, fork, archived, visibility, default_branch, \
     source_created_at, source_updated_at, source_pushed_at, etag, first_seen_at, \
     last_synced_at, last_confirmed_at";

pub struct GitHubRepoStore<'a> {
    pool: &'a SqlitePool,
}

fn record_from_row(row: &sqlx::sqlite::SqliteRow) -> Result<GitHubRepoRecord, sqlx::Error> {
    let private: i64 = row.try_get("private")?;
    let fork: i64 = row.try_get("fork")?;
    let archived: i64 = row.try_get("archived")?;
    Ok(GitHubRepoRecord {
        repository_id: row.try_get("repository_id")?,
        installation_id: row.try_get("installation_id")?,
        owner_login: row.try_get("owner_login")?,
        name: row.try_get("name")?,
        full_name: row.try_get("full_name")?,
        html_url: row.try_get("html_url")?,
        description: row.try_get("description")?,
        private: private != 0,
        fork: fork != 0,
        archived: archived != 0,
        visibility: row.try_get("visibility")?,
        default_branch: row.try_get("default_branch")?,
        source_created_at: row.try_get("source_created_at")?,
        source_updated_at: row.try_get("source_updated_at")?,
        source_pushed_at: row.try_get("source_pushed_at")?,
        etag: row.try_get("etag")?,
        first_seen_at: row.try_get("first_seen_at")?,
        last_synced_at: row.try_get("last_synced_at")?,
        last_confirmed_at: row.try_get("last_confirmed_at")?,
    })
}

impl<'a> GitHubRepoStore<'a> {
    pub fn new(pool: &'a SqlitePool) -> Self {
        Self { pool }
    }

    pub async fn list(&self) -> Result<Vec<GitHubRepoRecord>, sqlx::Error> {
        let sql = format!(
            "SELECT {RECORD_COLUMNS} FROM github_repos \
             ORDER BY lower(full_name), repository_id"
        );
        let rows = sqlx::query(&sql).fetch_all(self.pool).await?;
        rows.iter().map(record_from_row).collect()
    }

    pub async fn get(&self, repository_id: &str) -> Result<Option<GitHubRepoRecord>, sqlx::Error> {
        let sql = format!("SELECT {RECORD_COLUMNS} FROM github_repos WHERE repository_id = ?");
        let row = sqlx::query(&sql)
            .bind(repository_id)
            .fetch_optional(self.pool)
            .await?;
        row.as_ref().map(record_from_row).transpose()
    }

    /// Upsert one 200 snapshot and refresh the matching selection's display
    /// identity in one short transaction. Conflicts are keyed only by the
    /// external repository id; `full_name` is never an identity. An existing
    /// row keeps `first_seen_at`, and a missing ETag never erases the old one.
    ///
    /// The sync coordinator instead calls the transaction-scoped
    /// [`save_snapshot_in`] helper so every repository write in a batch shares
    /// one commit with the Source SyncRecord, coverage and health update.
    pub async fn save_snapshot(
        &self,
        snapshot: &GitHubRepoSnapshot,
        installation_id: &str,
        etag: Option<&str>,
        now: i64,
    ) -> Result<(), sqlx::Error> {
        let mut transaction = self.pool.begin().await?;
        save_snapshot_in(&mut transaction, snapshot, installation_id, etag, now).await?;
        transaction.commit().await?;
        Ok(())
    }

    /// Confirm an unchanged snapshot (304). Returns `false` when no snapshot
    /// exists yet so the caller can report `github-repo-snapshot-missing`.
    /// `last_synced_at` deliberately does not move on this path.
    pub async fn mark_confirmed(
        &self,
        repository_id: &str,
        etag: Option<&str>,
        now: i64,
    ) -> Result<bool, sqlx::Error> {
        let mut transaction = self.pool.begin().await?;
        let confirmed = mark_confirmed_in(&mut transaction, repository_id, etag, now).await?;
        transaction.commit().await?;
        Ok(confirmed)
    }
}

/// Transaction-scoped 200 snapshot write. The caller owns the transaction so
/// every repository snapshot, selection identity refresh, the Source sync
/// record and all coverage rows in a batch commit (or roll back) together.
pub(crate) async fn save_snapshot_in(
    connection: &mut SqliteConnection,
    snapshot: &GitHubRepoSnapshot,
    installation_id: &str,
    etag: Option<&str>,
    now: i64,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO github_repos \
         (repository_id, installation_id, owner_login, name, full_name, html_url, description, \
          private, fork, archived, visibility, default_branch, source_created_at, \
          source_updated_at, source_pushed_at, etag, first_seen_at, last_synced_at, \
          last_confirmed_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) \
         ON CONFLICT(repository_id) DO UPDATE SET \
             installation_id = excluded.installation_id, \
             owner_login = excluded.owner_login, \
             name = excluded.name, \
             full_name = excluded.full_name, \
             html_url = excluded.html_url, \
             description = excluded.description, \
             private = excluded.private, \
             fork = excluded.fork, \
             archived = excluded.archived, \
             visibility = excluded.visibility, \
             default_branch = excluded.default_branch, \
             source_created_at = excluded.source_created_at, \
             source_updated_at = excluded.source_updated_at, \
             source_pushed_at = excluded.source_pushed_at, \
             etag = COALESCE(excluded.etag, github_repos.etag), \
             last_synced_at = excluded.last_synced_at, \
             last_confirmed_at = excluded.last_confirmed_at",
    )
    .bind(&snapshot.repository_id)
    .bind(installation_id)
    .bind(&snapshot.owner_login)
    .bind(&snapshot.name)
    .bind(&snapshot.full_name)
    .bind(&snapshot.html_url)
    .bind(&snapshot.description)
    .bind(if snapshot.private { 1_i64 } else { 0_i64 })
    .bind(if snapshot.fork { 1_i64 } else { 0_i64 })
    .bind(if snapshot.archived { 1_i64 } else { 0_i64 })
    .bind(&snapshot.visibility)
    .bind(&snapshot.default_branch)
    .bind(snapshot.source_created_at)
    .bind(snapshot.source_updated_at)
    .bind(snapshot.source_pushed_at)
    .bind(etag)
    .bind(now)
    .bind(now)
    .bind(now)
    .execute(&mut *connection)
    .await?;

    // Keep the explicit selection's display identity current after a
    // rename/transfer. Selection timing, removal state and the installed
    // App installation remain untouched.
    sqlx::query(
        "UPDATE github_sync_repositories \
         SET owner_login = ?, name = ?, full_name = ?, html_url = ?, updated_at = ? \
         WHERE repository_id = ?",
    )
    .bind(&snapshot.owner_login)
    .bind(&snapshot.name)
    .bind(&snapshot.full_name)
    .bind(&snapshot.html_url)
    .bind(now)
    .bind(&snapshot.repository_id)
    .execute(&mut *connection)
    .await?;

    Ok(())
}

/// Transaction-scoped 304 confirmation. Advances only the ETag/confirmation;
/// returns `false` when no snapshot exists.
pub(crate) async fn mark_confirmed_in(
    connection: &mut SqliteConnection,
    repository_id: &str,
    etag: Option<&str>,
    now: i64,
) -> Result<bool, sqlx::Error> {
    let result = sqlx::query(
        "UPDATE github_repos \
         SET etag = COALESCE(?, etag), last_confirmed_at = ? \
         WHERE repository_id = ?",
    )
    .bind(etag)
    .bind(now)
    .bind(repository_id)
    .execute(&mut *connection)
    .await?;
    Ok(result.rows_affected() > 0)
}
