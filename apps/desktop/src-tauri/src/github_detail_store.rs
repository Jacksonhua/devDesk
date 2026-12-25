//! Persistence and read helpers for the per-object GitHub detail cache.

use std::collections::HashMap;

use sqlx::sqlite::SqlitePool;
use sqlx::Row;

use crate::github_detail_types::{
    ci_summary, review_summary, GitHubCiSummary, GitHubDetailStatus, GitHubIssueComment,
    GitHubPullRequestCheck, GitHubPullRequestCommit, GitHubPullRequestFile,
    GitHubPullRequestReview, GitHubPullRequestReviewComment, GitHubReviewSummary,
};
use crate::sources::{SourceReason, SyncResult};

pub const SUBJECT_ISSUE: &str = "ISSUE";
pub const SUBJECT_PR: &str = "PR";
pub const AREA_COMMENTS: &str = "COMMENTS";
pub const AREA_REVIEWS: &str = "REVIEWS";
pub const AREA_REVIEW_COMMENTS: &str = "REVIEW_COMMENTS";
pub const AREA_COMMITS: &str = "COMMITS";
pub const AREA_FILES: &str = "FILES";
pub const AREA_CHECKS: &str = "CHECKS";
pub const AREA_MERGEABLE: &str = "MERGEABLE";

#[derive(Debug, Clone, Default)]
pub struct GitHubIssueDetailData {
    pub comments: Option<Vec<GitHubIssueComment>>,
    pub detail_statuses: Vec<GitHubDetailStatus>,
}

#[derive(Debug, Clone, Default)]
pub struct GitHubPullRequestDetailData {
    pub reviews: Option<Vec<GitHubPullRequestReview>>,
    pub review_comments: Option<Vec<GitHubPullRequestReviewComment>>,
    pub comments: Option<Vec<GitHubIssueComment>>,
    pub commits: Option<Vec<GitHubPullRequestCommit>>,
    pub files: Option<Vec<GitHubPullRequestFile>>,
    pub checks: Option<Vec<GitHubPullRequestCheck>>,
    pub review_summary: Option<GitHubReviewSummary>,
    pub ci_summary: Option<GitHubCiSummary>,
    pub detail_statuses: Vec<GitHubDetailStatus>,
}

#[derive(Debug, Clone, Default)]
pub struct GitHubPullRequestListDetails {
    pub review_summary: Option<GitHubReviewSummary>,
    pub ci_summary: Option<GitHubCiSummary>,
    pub detail_statuses: Vec<GitHubDetailStatus>,
}

#[derive(Debug, Clone)]
struct CacheRow {
    area: String,
    data_json: Option<String>,
    synced_at: i64,
    result: SyncResult,
    error: Option<SourceReason>,
}

fn inconsistent(message: &str) -> sqlx::Error {
    sqlx::Error::Decode(Box::new(std::io::Error::new(
        std::io::ErrorKind::InvalidData,
        message.to_string(),
    )))
}

fn result_as_db_str(result: SyncResult) -> &'static str {
    match result {
        SyncResult::Succeeded => "SUCCEEDED",
        SyncResult::Partial => "PARTIAL",
        SyncResult::Failed => "FAILED",
        SyncResult::Cancelled => "CANCELLED",
    }
}

fn result_from_db(value: &str) -> Result<SyncResult, sqlx::Error> {
    match value {
        "SUCCEEDED" => Ok(SyncResult::Succeeded),
        "PARTIAL" => Ok(SyncResult::Partial),
        "FAILED" => Ok(SyncResult::Failed),
        "CANCELLED" => Ok(SyncResult::Cancelled),
        _ => Err(inconsistent("github detail result")),
    }
}

fn row_to_cache(row: &sqlx::sqlite::SqliteRow) -> Result<CacheRow, sqlx::Error> {
    let result_text: String = row.try_get("result")?;
    let error_code: Option<String> = row.try_get("error_code")?;
    let error_message: Option<String> = row.try_get("error_message")?;
    let error = match (error_code, error_message) {
        (Some(code), Some(message)) => Some(SourceReason { code, message }),
        (None, None) => None,
        _ => return Err(inconsistent("github detail error pair")),
    };
    Ok(CacheRow {
        area: row.try_get("area")?,
        data_json: row.try_get("data_json")?,
        synced_at: row.try_get("synced_at")?,
        result: result_from_db(&result_text)?,
        error,
    })
}

fn parse_json<T: serde::de::DeserializeOwned>(row: &CacheRow) -> Result<Option<T>, sqlx::Error> {
    row.data_json
        .as_deref()
        .map(|json| serde_json::from_str::<T>(json).map_err(|_| inconsistent("github detail JSON")))
        .transpose()
}

fn statuses(rows: &[CacheRow]) -> Vec<GitHubDetailStatus> {
    let mut statuses: Vec<GitHubDetailStatus> = rows
        .iter()
        .map(|row| GitHubDetailStatus {
            area: row.area.clone(),
            synced_at: row.synced_at,
            result: row.result,
            error: row.error.clone(),
        })
        .collect();
    statuses.sort_by(|a, b| a.area.cmp(&b.area));
    statuses
}

fn pr_detail_from_rows(rows: &[CacheRow]) -> Result<GitHubPullRequestDetailData, sqlx::Error> {
    let mut detail = GitHubPullRequestDetailData {
        detail_statuses: statuses(rows),
        ..GitHubPullRequestDetailData::default()
    };
    for row in rows {
        match row.area.as_str() {
            AREA_REVIEWS => {
                detail.reviews = parse_json::<Vec<GitHubPullRequestReview>>(row)?;
                detail.review_summary = detail.reviews.as_deref().map(review_summary);
            }
            AREA_REVIEW_COMMENTS => {
                detail.review_comments = parse_json::<Vec<GitHubPullRequestReviewComment>>(row)?;
            }
            AREA_COMMENTS => {
                detail.comments = parse_json::<Vec<GitHubIssueComment>>(row)?;
            }
            AREA_COMMITS => {
                detail.commits = parse_json::<Vec<GitHubPullRequestCommit>>(row)?;
            }
            AREA_FILES => {
                detail.files = parse_json::<Vec<GitHubPullRequestFile>>(row)?;
            }
            AREA_CHECKS => {
                detail.checks = parse_json::<Vec<GitHubPullRequestCheck>>(row)?;
                detail.ci_summary = detail.checks.as_deref().map(ci_summary);
            }
            _ => {}
        }
    }
    Ok(detail)
}

/// Record a fully successful detail area. `data_json` is `None` only for the
/// MERGEABLE marker (whose actual value lives in github_pull_requests).
pub async fn record_success(
    pool: &SqlitePool,
    subject_type: &str,
    repository_id: &str,
    subject_id: &str,
    area: &str,
    data_json: Option<&str>,
    now: i64,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO github_detail_cache \
         (subject_type, repository_id, subject_id, area, data_json, synced_at, result, error_code, error_message) \
         VALUES (?, ?, ?, ?, ?, ?, 'SUCCEEDED', NULL, NULL) \
         ON CONFLICT(subject_type, repository_id, subject_id, area) DO UPDATE SET \
             data_json = excluded.data_json, \
             synced_at = excluded.synced_at, \
             result = excluded.result, \
             error_code = NULL, \
             error_message = NULL",
    )
    .bind(subject_type)
    .bind(repository_id)
    .bind(subject_id)
    .bind(area)
    .bind(data_json)
    .bind(now)
    .execute(pool)
    .await?;
    Ok(())
}

/// Record a failed/partial detail area while preserving any previous
/// `data_json`: a failed refresh never destroys the last known good snapshot.
#[allow(clippy::too_many_arguments)]
pub async fn record_failure(
    pool: &SqlitePool,
    subject_type: &str,
    repository_id: &str,
    subject_id: &str,
    area: &str,
    result: SyncResult,
    error: &SourceReason,
    now: i64,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO github_detail_cache \
         (subject_type, repository_id, subject_id, area, data_json, synced_at, result, error_code, error_message) \
         VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?) \
         ON CONFLICT(subject_type, repository_id, subject_id, area) DO UPDATE SET \
             synced_at = excluded.synced_at, \
             result = excluded.result, \
             error_code = excluded.error_code, \
             error_message = excluded.error_message",
    )
    .bind(subject_type)
    .bind(repository_id)
    .bind(subject_id)
    .bind(area)
    .bind(now)
    .bind(result_as_db_str(result))
    .bind(&error.code)
    .bind(&error.message)
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn update_pull_request_mergeable(
    pool: &SqlitePool,
    repository_id: &str,
    pull_request_id: &str,
    mergeable: Option<bool>,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE github_pull_requests SET mergeable = ? \
         WHERE repository_id = ? AND pull_request_id = ?",
    )
    .bind(mergeable.map(|value| if value { 1_i64 } else { 0_i64 }))
    .bind(repository_id)
    .bind(pull_request_id)
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn load_issue_detail(
    pool: &SqlitePool,
    repository_id: &str,
    issue_id: &str,
) -> Result<GitHubIssueDetailData, sqlx::Error> {
    let rows = sqlx::query(
        "SELECT area, data_json, synced_at, result, error_code, error_message \
         FROM github_detail_cache \
         WHERE subject_type = ? AND repository_id = ? AND subject_id = ?",
    )
    .bind(SUBJECT_ISSUE)
    .bind(repository_id)
    .bind(issue_id)
    .fetch_all(pool)
    .await?;
    let rows = rows
        .iter()
        .map(row_to_cache)
        .collect::<Result<Vec<_>, _>>()?;
    let mut data = GitHubIssueDetailData {
        comments: None,
        detail_statuses: statuses(&rows),
    };
    for row in &rows {
        if row.area == AREA_COMMENTS {
            data.comments = parse_json::<Vec<GitHubIssueComment>>(row)?;
        }
    }
    Ok(data)
}

pub async fn load_pull_request_detail(
    pool: &SqlitePool,
    repository_id: &str,
    pull_request_id: &str,
) -> Result<GitHubPullRequestDetailData, sqlx::Error> {
    let rows = sqlx::query(
        "SELECT area, data_json, synced_at, result, error_code, error_message \
         FROM github_detail_cache \
         WHERE subject_type = ? AND repository_id = ? AND subject_id = ?",
    )
    .bind(SUBJECT_PR)
    .bind(repository_id)
    .bind(pull_request_id)
    .fetch_all(pool)
    .await?;
    let rows = rows
        .iter()
        .map(row_to_cache)
        .collect::<Result<Vec<_>, _>>()?;
    pr_detail_from_rows(&rows)
}

/// Bulk list summary read. Only REVIEWS / CHECKS JSON is parsed; comments,
/// commits and files stay in their single-object load path.
pub async fn load_pull_request_list_details(
    pool: &SqlitePool,
) -> Result<HashMap<(String, String), GitHubPullRequestListDetails>, sqlx::Error> {
    let rows = sqlx::query(
        "SELECT repository_id, subject_id, area, data_json, synced_at, result, \
                error_code, error_message \
         FROM github_detail_cache WHERE subject_type = ?",
    )
    .bind(SUBJECT_PR)
    .fetch_all(pool)
    .await?;
    let mut map: HashMap<(String, String), GitHubPullRequestListDetails> = HashMap::new();
    for row in rows {
        let repository_id: String = row.try_get("repository_id")?;
        let subject_id: String = row.try_get("subject_id")?;
        let cache_row = row_to_cache(&row)?;
        let entry = map.entry((repository_id, subject_id)).or_default();
        if cache_row.area == AREA_REVIEWS {
            entry.review_summary = parse_json::<Vec<GitHubPullRequestReview>>(&cache_row)?
                .as_deref()
                .map(review_summary);
        } else if cache_row.area == AREA_CHECKS {
            entry.ci_summary = parse_json::<Vec<GitHubPullRequestCheck>>(&cache_row)?
                .as_deref()
                .map(ci_summary);
        }
        entry.detail_statuses.push(GitHubDetailStatus {
            area: cache_row.area,
            synced_at: cache_row.synced_at,
            result: cache_row.result,
            error: cache_row.error,
        });
    }
    for entry in map.values_mut() {
        entry.detail_statuses.sort_by(|a, b| a.area.cmp(&b.area));
    }
    Ok(map)
}

#[cfg(test)]
mod tests {
    use super::{result_as_db_str, result_from_db};
    use crate::sources::SyncResult;

    #[test]
    fn db_result_round_trip_supports_all_sync_results() {
        for result in [
            SyncResult::Succeeded,
            SyncResult::Partial,
            SyncResult::Failed,
            SyncResult::Cancelled,
        ] {
            assert_eq!(result_from_db(result_as_db_str(result)).unwrap(), result);
        }
    }
}
