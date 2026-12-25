//! Persistence for synced GitHub Pull Request snapshots and per-page cursors.
//!
//! A PR's stable identity is `(repository_id, pull_request_id)` (both are the
//! decimal TEXT forms of GitHub's external numeric ids); `number` is only
//! unique within one repository. A 200 page upserts the snapshot content and
//! its page cursor, and a 304 page confirms the stored membership without
//! touching content, `last_synced_at` or `missing_at`.
//!
//! Every write helper takes a caller-owned `&mut SqliteConnection` and never
//! commits, so the PR sync coordinator can apply all successful pages, the
//! Source SyncRecord/coverage, missing markers, cursor pruning and the health
//! update in one transaction. A failure anywhere rolls all of it back.

use std::collections::HashSet;

use sqlx::sqlite::{SqliteConnection, SqlitePool};
use sqlx::Row;

use crate::github_pull_request::GitHubPullRequestState;
use crate::github_pull_request_api::GitHubPullRequestSnapshot;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitHubPullRequestRecord {
    pub repository_id: String,
    pub pull_request_id: String,
    pub number: i64,
    pub title: String,
    pub state: GitHubPullRequestState,
    pub html_url: String,
    pub author_login: Option<String>,
    pub draft: Option<bool>,
    pub source_created_at: Option<i64>,
    pub source_updated_at: Option<i64>,
    pub merged_at: Option<i64>,
    pub closed_at: Option<i64>,
    pub body: Option<String>,
    pub source_branch: Option<String>,
    pub target_branch: Option<String>,
    pub mergeable: Option<bool>,
    pub comments_count: Option<i64>,
    pub details_synced_at: Option<i64>,
    pub first_seen_at: i64,
    pub last_synced_at: i64,
    pub last_confirmed_at: i64,
    pub last_confirmed_sync_id: Option<String>,
    pub missing_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitHubPullRequestPageState {
    pub repository_id: String,
    pub page: u32,
    pub etag: Option<String>,
    pub pull_request_ids: Vec<String>,
    pub has_next: bool,
    pub last_confirmed_at: i64,
}

const RECORD_COLUMNS: &str = "p.repository_id, p.pull_request_id, p.number, p.title, p.state, \
     p.html_url, p.author_login, p.draft, p.source_created_at, p.source_updated_at, \
     p.merged_at, p.closed_at, p.body, p.source_branch, p.target_branch, p.mergeable, \
     p.comments_count, p.details_synced_at, \
     p.first_seen_at, p.last_synced_at, p.last_confirmed_at, \
     p.last_confirmed_sync_id, p.missing_at";

const PAGE_COLUMNS: &str =
    "repository_id, page, etag, pull_request_ids, has_next, last_confirmed_at";

fn inconsistent(message: &str) -> sqlx::Error {
    sqlx::Error::Decode(Box::new(std::io::Error::new(
        std::io::ErrorKind::InvalidData,
        message.to_string(),
    )))
}

fn state_from_db(value: &str) -> Result<GitHubPullRequestState, sqlx::Error> {
    GitHubPullRequestState::from_db_str(value).ok_or_else(|| inconsistent("pull request state"))
}

fn record_from_row(row: &sqlx::sqlite::SqliteRow) -> Result<GitHubPullRequestRecord, sqlx::Error> {
    let state_text: String = row.try_get("state")?;
    let draft_value: Option<i64> = row.try_get("draft")?;
    let mergeable_value: Option<i64> = row.try_get("mergeable")?;
    Ok(GitHubPullRequestRecord {
        repository_id: row.try_get("repository_id")?,
        pull_request_id: row.try_get("pull_request_id")?,
        number: row.try_get("number")?,
        title: row.try_get("title")?,
        state: state_from_db(&state_text)?,
        html_url: row.try_get("html_url")?,
        author_login: row.try_get("author_login")?,
        draft: draft_value.map(|value| value != 0),
        source_created_at: row.try_get("source_created_at")?,
        source_updated_at: row.try_get("source_updated_at")?,
        merged_at: row.try_get("merged_at")?,
        closed_at: row.try_get("closed_at")?,
        body: row.try_get("body")?,
        source_branch: row.try_get("source_branch")?,
        target_branch: row.try_get("target_branch")?,
        mergeable: mergeable_value.map(|value| value != 0),
        comments_count: row.try_get("comments_count")?,
        details_synced_at: row.try_get("details_synced_at")?,
        first_seen_at: row.try_get("first_seen_at")?,
        last_synced_at: row.try_get("last_synced_at")?,
        last_confirmed_at: row.try_get("last_confirmed_at")?,
        last_confirmed_sync_id: row.try_get("last_confirmed_sync_id")?,
        missing_at: row.try_get("missing_at")?,
    })
}

fn page_state_from_row(
    row: &sqlx::sqlite::SqliteRow,
) -> Result<GitHubPullRequestPageState, sqlx::Error> {
    let page_value: i64 = row.try_get("page")?;
    let page = u32::try_from(page_value).map_err(|_| inconsistent("pull request page"))?;
    let ids_json: String = row.try_get("pull_request_ids")?;
    let pull_request_ids: Vec<String> =
        serde_json::from_str(&ids_json).map_err(|_| inconsistent("pull_request_ids JSON"))?;
    let has_next_value: i64 = row.try_get("has_next")?;
    Ok(GitHubPullRequestPageState {
        repository_id: row.try_get("repository_id")?,
        page,
        etag: row.try_get("etag")?,
        pull_request_ids,
        has_next: has_next_value != 0,
        last_confirmed_at: row.try_get("last_confirmed_at")?,
    })
}

pub struct GitHubPullRequestStore<'a> {
    pool: &'a SqlitePool,
}

impl<'a> GitHubPullRequestStore<'a> {
    pub fn new(pool: &'a SqlitePool) -> Self {
        Self { pool }
    }

    /// Every stored PR together with the repository's *current* display name
    /// from `github_repos` (so a rename/transfer is reflected). Ordered by the
    /// current lower-cased full name, then repository/PR identity.
    pub async fn list_with_repository(
        &self,
    ) -> Result<Vec<(GitHubPullRequestRecord, String)>, sqlx::Error> {
        let sql = format!(
            "SELECT {RECORD_COLUMNS}, g.full_name AS repository_full_name \
             FROM github_pull_requests p \
             JOIN github_repos g ON g.repository_id = p.repository_id \
             ORDER BY lower(g.full_name), p.repository_id, p.number, p.pull_request_id"
        );
        let rows = sqlx::query(&sql).fetch_all(self.pool).await?;
        rows.iter()
            .map(|row| Ok((record_from_row(row)?, row.try_get("repository_full_name")?)))
            .collect()
    }

    pub async fn get(
        &self,
        repository_id: &str,
        pull_request_id: &str,
    ) -> Result<Option<(GitHubPullRequestRecord, String)>, sqlx::Error> {
        let sql = format!(
            "SELECT {RECORD_COLUMNS}, g.full_name AS repository_full_name \
             FROM github_pull_requests p \
             JOIN github_repos g ON g.repository_id = p.repository_id \
             WHERE p.repository_id = ? AND p.pull_request_id = ?"
        );
        let row = sqlx::query(&sql)
            .bind(repository_id)
            .bind(pull_request_id)
            .fetch_optional(self.pool)
            .await?;
        row.as_ref()
            .map(|row| Ok((record_from_row(row)?, row.try_get("repository_full_name")?)))
            .transpose()
    }

    pub async fn list_page_states(
        &self,
        repository_id: &str,
    ) -> Result<Vec<GitHubPullRequestPageState>, sqlx::Error> {
        let sql = format!(
            "SELECT {PAGE_COLUMNS} FROM github_pull_request_pages \
             WHERE repository_id = ? ORDER BY page"
        );
        let rows = sqlx::query(&sql)
            .bind(repository_id)
            .fetch_all(self.pool)
            .await?;
        rows.iter().map(page_state_from_row).collect()
    }

    pub async fn get_page_state(
        &self,
        repository_id: &str,
        page: u32,
    ) -> Result<Option<GitHubPullRequestPageState>, sqlx::Error> {
        let sql = format!(
            "SELECT {PAGE_COLUMNS} FROM github_pull_request_pages \
             WHERE repository_id = ? AND page = ?"
        );
        let row = sqlx::query(&sql)
            .bind(repository_id)
            .bind(i64::from(page))
            .fetch_optional(self.pool)
            .await?;
        row.as_ref().map(page_state_from_row).transpose()
    }

    /// Apply one 200 page: upsert every returned PR snapshot (preserving
    /// `first_seen_at` and clearing `missing_at`), then upsert the page cursor
    /// with the fetched ETag, the returned PR id membership and `has_next`.
    /// The caller owns the transaction.
    #[allow(clippy::too_many_arguments)]
    pub async fn apply_snapshot_page_in(
        connection: &mut SqliteConnection,
        sync_id: &str,
        repository_id: &str,
        page: u32,
        etag: Option<&str>,
        items: &[GitHubPullRequestSnapshot],
        has_next: bool,
        now: i64,
    ) -> Result<(), sqlx::Error> {
        for item in items {
            sqlx::query(
                "INSERT INTO github_pull_requests \
                 (repository_id, pull_request_id, number, title, state, html_url, author_login, \
                  draft, source_created_at, source_updated_at, merged_at, closed_at, \
                  body, source_branch, target_branch, mergeable, comments_count, \
                  details_synced_at, \
                  first_seen_at, last_synced_at, last_confirmed_at, last_confirmed_sync_id, \
                  missing_at) \
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL) \
                 ON CONFLICT(repository_id, pull_request_id) DO UPDATE SET \
                     number = excluded.number, \
                     title = excluded.title, \
                     state = excluded.state, \
                     html_url = excluded.html_url, \
                     author_login = excluded.author_login, \
                     draft = excluded.draft, \
                     source_created_at = excluded.source_created_at, \
                     source_updated_at = excluded.source_updated_at, \
                     merged_at = excluded.merged_at, \
                     closed_at = excluded.closed_at, \
                     body = excluded.body, \
                     source_branch = excluded.source_branch, \
                     target_branch = excluded.target_branch, \
                     mergeable = excluded.mergeable, \
                     comments_count = excluded.comments_count, \
                     details_synced_at = excluded.details_synced_at, \
                     last_synced_at = excluded.last_synced_at, \
                     last_confirmed_at = excluded.last_confirmed_at, \
                     last_confirmed_sync_id = excluded.last_confirmed_sync_id, \
                     missing_at = NULL",
            )
            .bind(repository_id)
            .bind(&item.pull_request_id)
            .bind(item.number)
            .bind(&item.title)
            .bind(item.state.as_db_str())
            .bind(&item.html_url)
            .bind(&item.author_login)
            .bind(item.draft.map(|value| if value { 1_i64 } else { 0_i64 }))
            .bind(item.source_created_at)
            .bind(item.source_updated_at)
            .bind(item.merged_at)
            .bind(item.closed_at)
            .bind(&item.body)
            .bind(&item.source_branch)
            .bind(&item.target_branch)
            .bind(
                item.mergeable
                    .map(|value| if value { 1_i64 } else { 0_i64 }),
            )
            .bind(item.comments_count)
            .bind(now)
            .bind(now)
            .bind(now)
            .bind(now)
            .bind(sync_id)
            .execute(&mut *connection)
            .await?;
        }

        let ids: Vec<&str> = items
            .iter()
            .map(|item| item.pull_request_id.as_str())
            .collect();
        let ids_json =
            serde_json::to_string(&ids).map_err(|_| inconsistent("serialize pull_request_ids"))?;
        sqlx::query(
            "INSERT INTO github_pull_request_pages \
             (repository_id, page, etag, pull_request_ids, has_next, last_confirmed_at) \
             VALUES (?, ?, ?, ?, ?, ?) \
             ON CONFLICT(repository_id, page) DO UPDATE SET \
                 etag = excluded.etag, \
                 pull_request_ids = excluded.pull_request_ids, \
                 has_next = excluded.has_next, \
                 last_confirmed_at = excluded.last_confirmed_at",
        )
        .bind(repository_id)
        .bind(i64::from(page))
        .bind(etag)
        .bind(ids_json)
        .bind(if has_next { 1_i64 } else { 0_i64 })
        .bind(now)
        .execute(&mut *connection)
        .await?;
        Ok(())
    }

    /// Apply one 304 page: refresh the stored ETag only when the response
    /// carries one (`COALESCE(new, stored)`), advance the page's confirmation
    /// time and confirm every stored member that still has a PR row. It never
    /// changes snapshot content, `last_synced_at` or `missing_at`, and never
    /// creates a PR row for an unknown member id. The caller owns the
    /// transaction.
    pub async fn confirm_page_in(
        connection: &mut SqliteConnection,
        sync_id: &str,
        repository_id: &str,
        page: u32,
        etag: Option<&str>,
        state: &GitHubPullRequestPageState,
        now: i64,
    ) -> Result<(), sqlx::Error> {
        let result = sqlx::query(
            "UPDATE github_pull_request_pages \
             SET etag = COALESCE(?, etag), last_confirmed_at = ? \
             WHERE repository_id = ? AND page = ?",
        )
        .bind(etag)
        .bind(now)
        .bind(repository_id)
        .bind(i64::from(page))
        .execute(&mut *connection)
        .await?;
        if result.rows_affected() == 0 {
            // The stored page vanished between the prefetch and the write.
            return Err(sqlx::Error::RowNotFound);
        }

        for pull_request_id in &state.pull_request_ids {
            sqlx::query(
                "UPDATE github_pull_requests \
                 SET last_confirmed_at = ?, last_confirmed_sync_id = ? \
                 WHERE repository_id = ? AND pull_request_id = ?",
            )
            .bind(now)
            .bind(sync_id)
            .bind(repository_id)
            .bind(pull_request_id)
            .execute(&mut *connection)
            .await?;
        }
        Ok(())
    }

    /// Mark every existing PR of a repository that was not seen in any
    /// successful page of a *complete* enumeration as missing now (keeping an
    /// earlier `missing_at`), without deleting the historical snapshot or
    /// moving `last_confirmed_at`/`last_synced_at`. The caller owns the
    /// transaction and only calls this for completely successful repositories.
    pub async fn mark_missing_in(
        connection: &mut SqliteConnection,
        repository_id: &str,
        seen_ids: &HashSet<String>,
        now: i64,
    ) -> Result<(), sqlx::Error> {
        let rows = sqlx::query(
            "SELECT pull_request_id FROM github_pull_requests \
             WHERE repository_id = ? AND missing_at IS NULL",
        )
        .bind(repository_id)
        .fetch_all(&mut *connection)
        .await?;
        for row in rows {
            let pull_request_id: String = row.try_get("pull_request_id")?;
            if !seen_ids.contains(&pull_request_id) {
                sqlx::query(
                    "UPDATE github_pull_requests \
                     SET missing_at = COALESCE(missing_at, ?) \
                     WHERE repository_id = ? AND pull_request_id = ?",
                )
                .bind(now)
                .bind(repository_id)
                .bind(&pull_request_id)
                .execute(&mut *connection)
                .await?;
            }
        }
        Ok(())
    }

    /// Drop page cursors beyond the last page of a complete enumeration. Only
    /// called for completely successful repositories. The caller owns the
    /// transaction.
    pub async fn prune_pages_after_in(
        connection: &mut SqliteConnection,
        repository_id: &str,
        last_page: u32,
    ) -> Result<(), sqlx::Error> {
        sqlx::query(
            "DELETE FROM github_pull_request_pages \
             WHERE repository_id = ? AND page > ?",
        )
        .bind(repository_id)
        .bind(i64::from(last_page))
        .execute(&mut *connection)
        .await?;
        Ok(())
    }
}
