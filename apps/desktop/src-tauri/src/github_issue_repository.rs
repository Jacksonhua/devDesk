//! Persistence for synced GitHub Issue snapshots and per-page cursors.
//!
//! An Issue's stable identity is `(repository_id, issue_id)` (both are the
//! decimal TEXT forms of GitHub's external numeric ids); `number` is only
//! unique within one repository. A 200 page upserts the snapshot content and
//! its page cursor, and a 304 page confirms the stored membership without
//! touching content, `last_synced_at` or `missing_at`.
//!
//! Membership only ever contains Issues: Pull Requests returned by the issues
//! endpoint are filtered out by the API client before they reach this store.
//!
//! Every write helper takes a caller-owned `&mut SqliteConnection` and never
//! commits, so the Issue sync coordinator can apply all successful pages, the
//! Source SyncRecord/coverage, missing markers, cursor pruning and the health
//! update in one transaction. A failure anywhere rolls all of it back.

use std::collections::HashSet;

use sqlx::sqlite::{SqliteConnection, SqlitePool};
use sqlx::Row;

use crate::github_issue::GitHubIssueState;
use crate::github_issue_api::GitHubIssueSnapshot;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitHubIssueRecord {
    pub repository_id: String,
    pub issue_id: String,
    pub number: i64,
    pub title: String,
    pub state: GitHubIssueState,
    pub html_url: String,
    pub author_login: Option<String>,
    pub source_created_at: Option<i64>,
    pub source_updated_at: Option<i64>,
    pub closed_at: Option<i64>,
    pub labels: Option<Vec<String>>,
    pub assignees: Option<Vec<String>>,
    pub milestone_title: Option<String>,
    pub comments_count: Option<i64>,
    pub body: Option<String>,
    pub details_synced_at: Option<i64>,
    pub first_seen_at: i64,
    pub last_synced_at: i64,
    pub last_confirmed_at: i64,
    pub last_confirmed_sync_id: Option<String>,
    pub missing_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitHubIssuePageState {
    pub repository_id: String,
    pub page: u32,
    pub etag: Option<String>,
    pub issue_ids: Vec<String>,
    pub has_next: bool,
    pub last_confirmed_at: i64,
}

const RECORD_COLUMNS: &str = "i.repository_id, i.issue_id, i.number, i.title, i.state, \
     i.html_url, i.author_login, i.source_created_at, i.source_updated_at, i.closed_at, \
     i.labels_json, i.assignees_json, i.milestone_title, i.comments_count, i.body, \
     i.details_synced_at, \
     i.first_seen_at, i.last_synced_at, i.last_confirmed_at, i.last_confirmed_sync_id, \
     i.missing_at";

const PAGE_COLUMNS: &str = "repository_id, page, etag, issue_ids, has_next, last_confirmed_at";

fn inconsistent(message: &str) -> sqlx::Error {
    sqlx::Error::Decode(Box::new(std::io::Error::new(
        std::io::ErrorKind::InvalidData,
        message.to_string(),
    )))
}

fn state_from_db(value: &str) -> Result<GitHubIssueState, sqlx::Error> {
    GitHubIssueState::from_db_str(value).ok_or_else(|| inconsistent("issue state"))
}

fn record_from_row(row: &sqlx::sqlite::SqliteRow) -> Result<GitHubIssueRecord, sqlx::Error> {
    let state_text: String = row.try_get("state")?;
    let labels_json: Option<String> = row.try_get("labels_json")?;
    let labels = labels_json
        .map(|text| serde_json::from_str::<Vec<String>>(&text))
        .transpose()
        .map_err(|_| inconsistent("issue labels JSON"))?;
    let assignees_json: Option<String> = row.try_get("assignees_json")?;
    let assignees = assignees_json
        .map(|text| serde_json::from_str::<Vec<String>>(&text))
        .transpose()
        .map_err(|_| inconsistent("issue assignees JSON"))?;
    Ok(GitHubIssueRecord {
        repository_id: row.try_get("repository_id")?,
        issue_id: row.try_get("issue_id")?,
        number: row.try_get("number")?,
        title: row.try_get("title")?,
        state: state_from_db(&state_text)?,
        html_url: row.try_get("html_url")?,
        author_login: row.try_get("author_login")?,
        source_created_at: row.try_get("source_created_at")?,
        source_updated_at: row.try_get("source_updated_at")?,
        closed_at: row.try_get("closed_at")?,
        labels,
        assignees,
        milestone_title: row.try_get("milestone_title")?,
        comments_count: row.try_get("comments_count")?,
        body: row.try_get("body")?,
        details_synced_at: row.try_get("details_synced_at")?,
        first_seen_at: row.try_get("first_seen_at")?,
        last_synced_at: row.try_get("last_synced_at")?,
        last_confirmed_at: row.try_get("last_confirmed_at")?,
        last_confirmed_sync_id: row.try_get("last_confirmed_sync_id")?,
        missing_at: row.try_get("missing_at")?,
    })
}

fn page_state_from_row(row: &sqlx::sqlite::SqliteRow) -> Result<GitHubIssuePageState, sqlx::Error> {
    let page_value: i64 = row.try_get("page")?;
    let page = u32::try_from(page_value).map_err(|_| inconsistent("issue page"))?;
    let ids_json: String = row.try_get("issue_ids")?;
    let issue_ids: Vec<String> =
        serde_json::from_str(&ids_json).map_err(|_| inconsistent("issue_ids JSON"))?;
    let has_next_value: i64 = row.try_get("has_next")?;
    Ok(GitHubIssuePageState {
        repository_id: row.try_get("repository_id")?,
        page,
        etag: row.try_get("etag")?,
        issue_ids,
        has_next: has_next_value != 0,
        last_confirmed_at: row.try_get("last_confirmed_at")?,
    })
}

pub struct GitHubIssueStore<'a> {
    pool: &'a SqlitePool,
}

impl<'a> GitHubIssueStore<'a> {
    pub fn new(pool: &'a SqlitePool) -> Self {
        Self { pool }
    }

    /// Every stored Issue together with the repository's *current* display name
    /// from `github_repos` (so a rename/transfer is reflected). Ordered by the
    /// current lower-cased full name, then repository/Issue identity.
    pub async fn list_with_repository(
        &self,
    ) -> Result<Vec<(GitHubIssueRecord, String)>, sqlx::Error> {
        let sql = format!(
            "SELECT {RECORD_COLUMNS}, g.full_name AS repository_full_name \
             FROM github_issues i \
             JOIN github_repos g ON g.repository_id = i.repository_id \
             ORDER BY lower(g.full_name), i.repository_id, i.number, i.issue_id"
        );
        let rows = sqlx::query(&sql).fetch_all(self.pool).await?;
        rows.iter()
            .map(|row| Ok((record_from_row(row)?, row.try_get("repository_full_name")?)))
            .collect()
    }

    pub async fn get(
        &self,
        repository_id: &str,
        issue_id: &str,
    ) -> Result<Option<(GitHubIssueRecord, String)>, sqlx::Error> {
        let sql = format!(
            "SELECT {RECORD_COLUMNS}, g.full_name AS repository_full_name \
             FROM github_issues i \
             JOIN github_repos g ON g.repository_id = i.repository_id \
             WHERE i.repository_id = ? AND i.issue_id = ?"
        );
        let row = sqlx::query(&sql)
            .bind(repository_id)
            .bind(issue_id)
            .fetch_optional(self.pool)
            .await?;
        row.as_ref()
            .map(|row| Ok((record_from_row(row)?, row.try_get("repository_full_name")?)))
            .transpose()
    }

    pub async fn list_page_states(
        &self,
        repository_id: &str,
    ) -> Result<Vec<GitHubIssuePageState>, sqlx::Error> {
        let sql = format!(
            "SELECT {PAGE_COLUMNS} FROM github_issue_pages \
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
    ) -> Result<Option<GitHubIssuePageState>, sqlx::Error> {
        let sql = format!(
            "SELECT {PAGE_COLUMNS} FROM github_issue_pages \
             WHERE repository_id = ? AND page = ?"
        );
        let row = sqlx::query(&sql)
            .bind(repository_id)
            .bind(i64::from(page))
            .fetch_optional(self.pool)
            .await?;
        row.as_ref().map(page_state_from_row).transpose()
    }

    /// Apply one 200 page: upsert every returned Issue snapshot (preserving
    /// `first_seen_at` and clearing `missing_at`), then upsert the page cursor
    /// with the fetched ETag, the returned Issue id membership and `has_next`.
    /// The caller owns the transaction.
    #[allow(clippy::too_many_arguments)]
    pub async fn apply_snapshot_page_in(
        connection: &mut SqliteConnection,
        sync_id: &str,
        repository_id: &str,
        page: u32,
        etag: Option<&str>,
        items: &[GitHubIssueSnapshot],
        has_next: bool,
        now: i64,
    ) -> Result<(), sqlx::Error> {
        for item in items {
            let labels_json = item
                .labels
                .as_ref()
                .map(serde_json::to_string)
                .transpose()
                .map_err(|_| inconsistent("serialize issue labels"))?;
            let assignees_json = item
                .assignees
                .as_ref()
                .map(serde_json::to_string)
                .transpose()
                .map_err(|_| inconsistent("serialize issue assignees"))?;
            sqlx::query(
                "INSERT INTO github_issues \
                 (repository_id, issue_id, number, title, state, html_url, author_login, \
                  source_created_at, source_updated_at, closed_at, \
                  labels_json, assignees_json, milestone_title, comments_count, body, \
                  details_synced_at, \
                  first_seen_at, last_synced_at, last_confirmed_at, last_confirmed_sync_id, \
                  missing_at) \
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL) \
                 ON CONFLICT(repository_id, issue_id) DO UPDATE SET \
                     number = excluded.number, \
                     title = excluded.title, \
                     state = excluded.state, \
                     html_url = excluded.html_url, \
                     author_login = excluded.author_login, \
                     source_created_at = excluded.source_created_at, \
                     source_updated_at = excluded.source_updated_at, \
                     closed_at = excluded.closed_at, \
                     labels_json = excluded.labels_json, \
                     assignees_json = excluded.assignees_json, \
                     milestone_title = excluded.milestone_title, \
                     comments_count = excluded.comments_count, \
                     body = excluded.body, \
                     details_synced_at = excluded.details_synced_at, \
                     last_synced_at = excluded.last_synced_at, \
                     last_confirmed_at = excluded.last_confirmed_at, \
                     last_confirmed_sync_id = excluded.last_confirmed_sync_id, \
                     missing_at = NULL",
            )
            .bind(repository_id)
            .bind(&item.issue_id)
            .bind(item.number)
            .bind(&item.title)
            .bind(item.state.as_db_str())
            .bind(&item.html_url)
            .bind(&item.author_login)
            .bind(item.source_created_at)
            .bind(item.source_updated_at)
            .bind(item.closed_at)
            .bind(labels_json)
            .bind(assignees_json)
            .bind(&item.milestone_title)
            .bind(item.comments_count)
            .bind(&item.body)
            .bind(now)
            .bind(now)
            .bind(now)
            .bind(now)
            .bind(sync_id)
            .execute(&mut *connection)
            .await?;
        }

        let ids: Vec<&str> = items.iter().map(|item| item.issue_id.as_str()).collect();
        let ids_json =
            serde_json::to_string(&ids).map_err(|_| inconsistent("serialize issue_ids"))?;
        sqlx::query(
            "INSERT INTO github_issue_pages \
             (repository_id, page, etag, issue_ids, has_next, last_confirmed_at) \
             VALUES (?, ?, ?, ?, ?, ?) \
             ON CONFLICT(repository_id, page) DO UPDATE SET \
                 etag = excluded.etag, \
                 issue_ids = excluded.issue_ids, \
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
    /// time and confirm every stored member that still has an Issue row. It
    /// never changes snapshot content, `last_synced_at` or `missing_at`, and
    /// never creates an Issue row for an unknown member id. The caller owns the
    /// transaction.
    pub async fn confirm_page_in(
        connection: &mut SqliteConnection,
        sync_id: &str,
        repository_id: &str,
        page: u32,
        etag: Option<&str>,
        state: &GitHubIssuePageState,
        now: i64,
    ) -> Result<(), sqlx::Error> {
        let result = sqlx::query(
            "UPDATE github_issue_pages \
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

        for issue_id in &state.issue_ids {
            sqlx::query(
                "UPDATE github_issues \
                 SET last_confirmed_at = ?, last_confirmed_sync_id = ? \
                 WHERE repository_id = ? AND issue_id = ?",
            )
            .bind(now)
            .bind(sync_id)
            .bind(repository_id)
            .bind(issue_id)
            .execute(&mut *connection)
            .await?;
        }
        Ok(())
    }

    /// Mark every existing Issue of a repository that was not seen in any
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
            "SELECT issue_id FROM github_issues \
             WHERE repository_id = ? AND missing_at IS NULL",
        )
        .bind(repository_id)
        .fetch_all(&mut *connection)
        .await?;
        for row in rows {
            let issue_id: String = row.try_get("issue_id")?;
            if !seen_ids.contains(&issue_id) {
                sqlx::query(
                    "UPDATE github_issues \
                     SET missing_at = COALESCE(missing_at, ?) \
                     WHERE repository_id = ? AND issue_id = ?",
                )
                .bind(now)
                .bind(repository_id)
                .bind(&issue_id)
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
            "DELETE FROM github_issue_pages \
             WHERE repository_id = ? AND page > ?",
        )
        .bind(repository_id)
        .bind(i64::from(last_page))
        .execute(&mut *connection)
        .await?;
        Ok(())
    }
}
