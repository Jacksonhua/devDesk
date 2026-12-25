//! Normalized read-only payloads and summaries for GitHub detail areas.
//!
//! These types are serialized into `github_detail_cache.data_json` and also
//! directly into the Issue / PR view DTOs. They contain only fields explicitly
//! requested from GitHub's read-only REST responses. Pull Request file patches
//! are intentionally not modelled or stored.

use serde::{Deserialize, Serialize};

use crate::sources::{SourceReason, SyncResult};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubIssueComment {
    pub id: String,
    pub author_login: Option<String>,
    pub body: String,
    pub created_at: Option<i64>,
    pub updated_at: Option<i64>,
    pub html_url: Option<String>,
}

/// Conversation comments on a Pull Request use the same GitHub Issue-comment
/// shape as Issue comments.
pub type GitHubPullRequestComment = GitHubIssueComment;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubPullRequestReview {
    pub id: String,
    pub author_login: Option<String>,
    pub state: String,
    pub body: Option<String>,
    pub submitted_at: Option<i64>,
    pub commit_id: Option<String>,
    pub html_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubPullRequestReviewComment {
    pub id: String,
    pub review_id: Option<String>,
    pub in_reply_to_id: Option<String>,
    pub author_login: Option<String>,
    pub body: String,
    pub path: Option<String>,
    pub line: Option<i64>,
    pub created_at: Option<i64>,
    pub updated_at: Option<i64>,
    pub html_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubPullRequestCommit {
    pub sha: String,
    pub message: String,
    pub author_login: Option<String>,
    pub author_name: Option<String>,
    pub committed_at: Option<i64>,
    pub html_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubPullRequestFile {
    pub filename: String,
    pub previous_filename: Option<String>,
    pub status: String,
    pub additions: i64,
    pub deletions: i64,
    pub changes: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubPullRequestCheck {
    /// Stable local key such as `check-run:123` or `status:ci/build`.
    pub id: String,
    /// `CHECK_RUN` or `COMMIT_STATUS`.
    pub kind: String,
    pub name: String,
    /// Check-run status or commit-status state, trimmed raw GitHub value.
    pub status: Option<String>,
    /// Check-run conclusion; commit statuses leave this `None`.
    pub conclusion: Option<String>,
    pub details_url: Option<String>,
    pub app_name: Option<String>,
    pub started_at: Option<i64>,
    pub completed_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GitHubReviewSummary {
    pub total: i64,
    pub approved: i64,
    pub changes_requested: i64,
    pub commented: i64,
    pub dismissed: i64,
    pub pending: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubCiSummary {
    /// `SUCCESS`, `FAILURE`, `PENDING`, `NONE`, `NEUTRAL` or `UNKNOWN`.
    pub state: String,
    pub total: i64,
    pub success: i64,
    pub failure: i64,
    pub pending: i64,
    pub neutral: i64,
    pub unknown: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubDetailStatus {
    pub area: String,
    pub synced_at: i64,
    pub result: SyncResult,
    pub error: Option<SourceReason>,
}

pub fn review_summary(reviews: &[GitHubPullRequestReview]) -> GitHubReviewSummary {
    let mut summary = GitHubReviewSummary {
        total: reviews.len() as i64,
        ..GitHubReviewSummary::default()
    };
    for review in reviews {
        match review.state.to_ascii_uppercase().as_str() {
            "APPROVED" => summary.approved += 1,
            "CHANGES_REQUESTED" => summary.changes_requested += 1,
            "COMMENTED" => summary.commented += 1,
            "DISMISSED" => summary.dismissed += 1,
            "PENDING" => summary.pending += 1,
            _ => {}
        }
    }
    summary
}

fn check_classification(check: &GitHubPullRequestCheck) -> &'static str {
    let status = check
        .status
        .as_deref()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if check.kind.eq_ignore_ascii_case("COMMIT_STATUS") {
        return match status.as_str() {
            "success" => "success",
            "pending" => "pending",
            "failure" | "error" => "failure",
            _ => "unknown",
        };
    }
    if status != "completed" {
        return "pending";
    }
    match check
        .conclusion
        .as_deref()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase()
        .as_str()
    {
        "success" => "success",
        "neutral" | "skipped" => "neutral",
        "failure" | "cancelled" | "timed_out" | "action_required" | "startup_failure" => "failure",
        _ => "unknown",
    }
}

pub fn ci_summary(checks: &[GitHubPullRequestCheck]) -> GitHubCiSummary {
    let mut summary = GitHubCiSummary {
        state: "NONE".to_string(),
        total: checks.len() as i64,
        success: 0,
        failure: 0,
        pending: 0,
        neutral: 0,
        unknown: 0,
    };
    for check in checks {
        match check_classification(check) {
            "success" => summary.success += 1,
            "failure" => summary.failure += 1,
            "pending" => summary.pending += 1,
            "neutral" => summary.neutral += 1,
            _ => summary.unknown += 1,
        }
    }
    summary.state = if summary.total == 0 {
        "NONE".to_string()
    } else if summary.failure > 0 {
        "FAILURE".to_string()
    } else if summary.pending > 0 {
        "PENDING".to_string()
    } else if summary.success > 0 {
        "SUCCESS".to_string()
    } else if summary.unknown > 0 {
        "UNKNOWN".to_string()
    } else {
        "NEUTRAL".to_string()
    };
    summary
}

#[cfg(test)]
mod tests {
    use super::{ci_summary, review_summary, GitHubPullRequestCheck, GitHubPullRequestReview};

    fn check(
        kind: &str,
        name: &str,
        status: &str,
        conclusion: Option<&str>,
    ) -> GitHubPullRequestCheck {
        GitHubPullRequestCheck {
            id: format!("{kind}:{name}"),
            kind: kind.to_string(),
            name: name.to_string(),
            status: Some(status.to_string()),
            conclusion: conclusion.map(str::to_string),
            details_url: None,
            app_name: None,
            started_at: None,
            completed_at: None,
        }
    }

    #[test]
    fn review_summary_counts_real_states_and_total() {
        let reviews = vec![
            GitHubPullRequestReview {
                id: "1".into(),
                author_login: None,
                state: "APPROVED".into(),
                body: None,
                submitted_at: None,
                commit_id: None,
                html_url: None,
            },
            GitHubPullRequestReview {
                id: "2".into(),
                author_login: None,
                state: "CHANGES_REQUESTED".into(),
                body: None,
                submitted_at: None,
                commit_id: None,
                html_url: None,
            },
            GitHubPullRequestReview {
                id: "3".into(),
                author_login: None,
                state: "COMMENTED".into(),
                body: None,
                submitted_at: None,
                commit_id: None,
                html_url: None,
            },
        ];
        let summary = review_summary(&reviews);
        assert_eq!(summary.total, 3);
        assert_eq!(summary.approved, 1);
        assert_eq!(summary.changes_requested, 1);
        assert_eq!(summary.commented, 1);
        assert_eq!(summary.dismissed, 0);
        assert_eq!(summary.pending, 0);
    }

    #[test]
    fn ci_summary_prioritizes_failure_then_pending_then_success() {
        let success = check("CHECK_RUN", "build", "completed", Some("success"));
        let pending = check("CHECK_RUN", "test", "in_progress", None);
        let failed = check("CHECK_RUN", "lint", "completed", Some("failure"));
        assert_eq!(
            ci_summary(&[success.clone(), pending.clone()]).state,
            "PENDING"
        );
        assert_eq!(
            ci_summary(&[success.clone(), failed.clone()]).state,
            "FAILURE"
        );
        assert_eq!(ci_summary(&[success]).state, "SUCCESS");
        assert_eq!(ci_summary(&[]).state, "NONE");
    }

    #[test]
    fn commit_status_error_is_failure_and_pending_status_is_pending() {
        let error = check("COMMIT_STATUS", "ci/build", "error", None);
        assert_eq!(ci_summary(&[error]).state, "FAILURE");
        let pending = check("COMMIT_STATUS", "ci/build", "pending", None);
        assert_eq!(ci_summary(&[pending]).state, "PENDING");
    }
}
