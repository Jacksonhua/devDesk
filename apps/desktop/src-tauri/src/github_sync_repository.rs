//! Persistence for explicitly selected GitHub repositories.
//!
//! Selection is local user configuration, not GitHub state. No method here
//! calls GitHub. Removal keeps the row and sets `removed_at`; reselecting the
//! same external `repository_id` revives that row instead of duplicating it.

use serde::Serialize;
use sqlx::sqlite::SqlitePool;
use sqlx::Row;

use crate::github_repository_api::GitHubRepositoryInfo;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubSyncRepository {
    pub repository_id: String,
    pub installation_id: String,
    pub owner_login: String,
    pub name: String,
    pub full_name: String,
    pub html_url: String,
    pub private: bool,
    pub selected_at: i64,
}

pub struct GitHubSyncRepositoryStore<'a> {
    pool: &'a SqlitePool,
}

impl<'a> GitHubSyncRepositoryStore<'a> {
    pub fn new(pool: &'a SqlitePool) -> Self {
        Self { pool }
    }

    pub async fn list_active(&self) -> Result<Vec<GitHubSyncRepository>, sqlx::Error> {
        let rows = sqlx::query(
            "SELECT repository_id, installation_id, owner_login, name, full_name, \
                    html_url, private, selected_at \
             FROM github_sync_repositories \
             WHERE removed_at IS NULL \
             ORDER BY lower(full_name), repository_id",
        )
        .fetch_all(self.pool)
        .await?;

        rows.iter()
            .map(|row| {
                let private_value: i64 = row.try_get("private")?;
                Ok(GitHubSyncRepository {
                    repository_id: row.try_get("repository_id")?,
                    installation_id: row.try_get("installation_id")?,
                    owner_login: row.try_get("owner_login")?,
                    name: row.try_get("name")?,
                    full_name: row.try_get("full_name")?,
                    html_url: row.try_get("html_url")?,
                    private: private_value != 0,
                    selected_at: row.try_get("selected_at")?,
                })
            })
            .collect()
    }

    /// Explicit add (single or batch) in one transaction. An active row keeps
    /// its original selected_at; a soft-removed row gets the new selection time
    /// and `removed_at = NULL`. Metadata is refreshed from the validated catalog.
    pub async fn upsert_many(
        &self,
        repositories: &[GitHubRepositoryInfo],
        now: i64,
    ) -> Result<(), sqlx::Error> {
        if repositories.is_empty() {
            return Ok(());
        }
        let mut transaction = self.pool.begin().await?;
        for repository in repositories {
            sqlx::query(
                "INSERT INTO github_sync_repositories \
                 (repository_id, installation_id, owner_login, name, full_name, html_url, \
                  private, selected_at, removed_at, updated_at) \
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?) \
                 ON CONFLICT(repository_id) DO UPDATE SET \
                    installation_id = excluded.installation_id, \
                    owner_login = excluded.owner_login, \
                    name = excluded.name, \
                    full_name = excluded.full_name, \
                    html_url = excluded.html_url, \
                    private = excluded.private, \
                    selected_at = CASE \
                        WHEN github_sync_repositories.removed_at IS NULL \
                        THEN github_sync_repositories.selected_at \
                        ELSE excluded.selected_at END, \
                    removed_at = NULL, \
                    updated_at = excluded.updated_at",
            )
            .bind(&repository.repository_id)
            .bind(&repository.installation_id)
            .bind(&repository.owner_login)
            .bind(&repository.name)
            .bind(&repository.full_name)
            .bind(&repository.html_url)
            .bind(if repository.private { 1_i64 } else { 0_i64 })
            .bind(now)
            .bind(now)
            .execute(&mut *transaction)
            .await?;
        }
        transaction.commit().await?;
        Ok(())
    }

    /// Soft removal, idempotent for unknown/already removed ids. `selected_at`
    /// and the row itself are never deleted, so reselecting can reuse them.
    pub async fn remove_many(
        &self,
        repository_ids: &[String],
        now: i64,
    ) -> Result<(), sqlx::Error> {
        if repository_ids.is_empty() {
            return Ok(());
        }
        let mut transaction = self.pool.begin().await?;
        for repository_id in repository_ids {
            sqlx::query(
                "UPDATE github_sync_repositories \
                 SET removed_at = COALESCE(removed_at, ?), updated_at = ? \
                 WHERE repository_id = ?",
            )
            .bind(now)
            .bind(now)
            .bind(repository_id)
            .execute(&mut *transaction)
            .await?;
        }
        transaction.commit().await?;
        Ok(())
    }
}
