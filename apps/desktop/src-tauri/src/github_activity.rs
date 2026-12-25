//! GitHub PR / Issue semantic-time ActivityEvent derivation and persistence.
//!
//! Events are derived only from already-synced local snapshot transitions (or,
//! for a PR that was absent from a known complete enumeration baseline, from
//! explicit `created_at` evidence). `occurred_at` only ever comes from a source
//! timestamp that strictly corresponds to that event; GitHub's generic
//! `updated_at` is never used. When no such evidence exists the event keeps
//! `occurred_at = NULL` and is an observation ("detected"), not a confirmed
//! occurrence time.
//!
//! The sync coordinators plan events during their read-only prefetch and call
//! [`insert_events_in`] (and, for a completely successful PR enumeration,
//! [`record_pull_request_baseline_in`]) inside their single SQLite transaction.
//! A unique-key conflict is returned as an error so the whole batch rolls back.

use sqlx::sqlite::{SqliteConnection, SqlitePool};

use crate::github_issue::GitHubIssueState;
use crate::github_issue_api::GitHubIssueSnapshot;
use crate::github_issue_repository::GitHubIssueRecord;
use crate::github_pull_request::GitHubPullRequestState;
use crate::github_pull_request_api::GitHubPullRequestSnapshot;
use crate::github_pull_request_repository::GitHubPullRequestRecord;

pub const GITHUB_PR_OPENED: &str = "GITHUB_PR_OPENED";
pub const GITHUB_PR_UPDATED: &str = "GITHUB_PR_UPDATED";
pub const GITHUB_PR_MERGED: &str = "GITHUB_PR_MERGED";
pub const GITHUB_ISSUE_UPDATED: &str = "GITHUB_ISSUE_UPDATED";
pub const GITHUB_PR_CREATED_AT_SOURCE: &str = "github_pr_created_at";
pub const GITHUB_PR_MERGED_AT_SOURCE: &str = "github_pr_merged_at";
pub const GITHUB_PR_CLOSED_AT_SOURCE: &str = "github_pr_closed_at";
pub const GITHUB_ISSUE_CLOSED_AT_SOURCE: &str = "github_issue_closed_at";

pub const GITHUB_ACTIVITY_SOURCE_TYPE: &str = "GITHUB";
pub const UNKNOWN_OCCURRENCE_NOTE: &str = "发生时间未知，仅检测到";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewGitHubActivityEvent {
    pub event_type: String,
    pub title: String,
    pub description: Option<String>,
    pub payload_json: String,
    pub occurred_at: Option<i64>,
    pub time_source: Option<String>,
    pub dedupe_key: String,
    pub source_id: String,
    /// Used to build the controlled payload / for tests; it is not a separate
    /// `activity_events` column (`source_id` carries the repository identity).
    pub repository_id: String,
    pub repository_full_name: String,
    pub number: i64,
    pub pull_request_id: Option<String>,
    pub issue_id: Option<String>,
}

/// Read the last completely successful PR enumeration time for a repository.
pub async fn pull_request_baseline(
    pool: &SqlitePool,
    repository_id: &str,
) -> Result<Option<i64>, sqlx::Error> {
    sqlx::query_scalar::<_, i64>(
        "SELECT completed_at FROM github_pull_request_baselines WHERE repository_id = ?",
    )
    .bind(repository_id)
    .fetch_optional(pool)
    .await
}

/// Upsert the complete-enumeration baseline inside the caller's transaction.
/// Partial, failed and unauthorized batches must never call this.
pub(crate) async fn record_pull_request_baseline_in(
    connection: &mut SqliteConnection,
    repository_id: &str,
    completed_at: i64,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO github_pull_request_baselines (repository_id, completed_at) \
         VALUES (?, ?) \
         ON CONFLICT(repository_id) DO UPDATE SET completed_at = excluded.completed_at",
    )
    .bind(repository_id)
    .bind(completed_at)
    .execute(&mut *connection)
    .await?;
    Ok(())
}

/// Insert the planned GitHub events inside the caller's transaction. Every
/// event is a plain INSERT: a unique `dedupe_key` conflict is an error and the
/// caller's transaction must roll back rather than silently skip the event.
pub(crate) async fn insert_events_in(
    connection: &mut SqliteConnection,
    events: &[NewGitHubActivityEvent],
    now: i64,
) -> Result<(), sqlx::Error> {
    for event in events {
        let id = uuid::Uuid::new_v4().to_string();
        sqlx::query(
            "INSERT INTO activity_events \
             (id, project_id, source_type, source_id, event_type, title, description, payload_json, \
              occurred_at, collected_at, time_source, is_backfilled, dedupe_key) \
             VALUES (?, NULL, 'GITHUB', ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)",
        )
        .bind(&id)
        .bind(&event.source_id)
        .bind(&event.event_type)
        .bind(&event.title)
        .bind(&event.description)
        .bind(&event.payload_json)
        .bind(event.occurred_at)
        .bind(now)
        .bind(&event.time_source)
        .bind(&event.dedupe_key)
        .execute(&mut *connection)
        .await?;
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn pull_request_event(
    event_type: &str,
    title: String,
    description: String,
    payload: serde_json::Value,
    occurred_at: Option<i64>,
    time_source: Option<&str>,
    dedupe_key: String,
    repository_id: &str,
    repository_full_name: &str,
    number: i64,
    pull_request_id: &str,
) -> NewGitHubActivityEvent {
    NewGitHubActivityEvent {
        event_type: event_type.to_string(),
        title,
        description: Some(description),
        payload_json: payload.to_string(),
        occurred_at,
        time_source: time_source.map(str::to_string),
        dedupe_key,
        source_id: format!("github:pr:{repository_id}:{pull_request_id}"),
        repository_id: repository_id.to_string(),
        repository_full_name: repository_full_name.to_string(),
        number,
        pull_request_id: Some(pull_request_id.to_string()),
        issue_id: None,
    }
}

#[allow(clippy::too_many_arguments)]
fn issue_event(
    title: String,
    description: String,
    payload: serde_json::Value,
    occurred_at: Option<i64>,
    time_source: Option<&str>,
    dedupe_key: String,
    repository_id: &str,
    repository_full_name: &str,
    number: i64,
    issue_id: &str,
) -> NewGitHubActivityEvent {
    NewGitHubActivityEvent {
        event_type: GITHUB_ISSUE_UPDATED.to_string(),
        title,
        description: Some(description),
        payload_json: payload.to_string(),
        occurred_at,
        time_source: time_source.map(str::to_string),
        dedupe_key,
        source_id: format!("github:issue:{repository_id}:{issue_id}"),
        repository_id: repository_id.to_string(),
        repository_full_name: repository_full_name.to_string(),
        number,
        pull_request_id: None,
        issue_id: Some(issue_id.to_string()),
    }
}

#[allow(clippy::too_many_arguments)]
fn pull_request_payload(
    repository_id: &str,
    repository_full_name: &str,
    number: i64,
    pull_request_id: &str,
    previous_state: Option<&str>,
    state: &str,
    changed: &[&str],
) -> serde_json::Value {
    serde_json::json!({
        "repositoryId": repository_id,
        "repositoryFullName": repository_full_name,
        "number": number,
        "pullRequestId": pull_request_id,
        "previousState": previous_state,
        "state": state,
        "changed": changed,
    })
}

#[allow(clippy::too_many_arguments)]
fn issue_payload(
    repository_id: &str,
    repository_full_name: &str,
    number: i64,
    issue_id: &str,
    previous_state: &str,
    state: &str,
    changed: &[&str],
) -> serde_json::Value {
    serde_json::json!({
        "repositoryId": repository_id,
        "repositoryFullName": repository_full_name,
        "number": number,
        "issueId": issue_id,
        "previousState": previous_state,
        "state": state,
        "changed": changed,
    })
}

fn pull_request_change_labels(
    old: &GitHubPullRequestRecord,
    snapshot: &GitHubPullRequestSnapshot,
    changed: &[&str],
) -> String {
    changed
        .iter()
        .map(|change| match *change {
            "state" => format!(
                "状态 {} → {}",
                old.state.as_db_str(),
                snapshot.state.as_db_str()
            ),
            "title" => "标题已更新".to_string(),
            "draft" => "草稿状态已更新".to_string(),
            other => other.to_string(),
        })
        .collect::<Vec<_>>()
        .join("、")
}

fn issue_change_labels(
    old: &GitHubIssueRecord,
    snapshot: &GitHubIssueSnapshot,
    changed: &[&str],
) -> String {
    changed
        .iter()
        .map(|change| match *change {
            "state" => format!(
                "状态 {} → {}",
                old.state.as_db_str(),
                snapshot.state.as_db_str()
            ),
            "title" => "标题已更新".to_string(),
            other => other.to_string(),
        })
        .collect::<Vec<_>>()
        .join("、")
}

/// Derive the events for one PR snapshot observed in a 200 page. `previous` is
/// the stored snapshot from before this batch (if the PR was already known);
/// `previous_complete_enumeration_at` is the repository's stored baseline from
/// the previous completely successful enumeration. Pure function, no I/O.
pub fn derive_pull_request_events(
    previous: Option<&GitHubPullRequestRecord>,
    snapshot: &GitHubPullRequestSnapshot,
    repository_id: &str,
    repository_full_name: &str,
    previous_complete_enumeration_at: Option<i64>,
    now: i64,
) -> Vec<NewGitHubActivityEvent> {
    match previous {
        None => derive_new_pull_request_events(
            snapshot,
            repository_id,
            repository_full_name,
            previous_complete_enumeration_at,
            now,
        ),
        Some(old) => derive_existing_pull_request_events(
            old,
            snapshot,
            repository_id,
            repository_full_name,
            now,
        ),
    }
}

fn derive_new_pull_request_events(
    snapshot: &GitHubPullRequestSnapshot,
    repository_id: &str,
    repository_full_name: &str,
    previous_complete_enumeration_at: Option<i64>,
    now: i64,
) -> Vec<NewGitHubActivityEvent> {
    let Some(baseline) = previous_complete_enumeration_at else {
        return Vec::new();
    };
    let Some(created_at) = snapshot.source_created_at else {
        return Vec::new();
    };
    if created_at <= baseline {
        return Vec::new();
    }

    let base = format!("github:pr:{repository_id}:{}", snapshot.pull_request_id);
    let state = snapshot.state.as_db_str();
    let mut events = vec![pull_request_event(
        GITHUB_PR_OPENED,
        format!(
            "PR {repository_full_name} #{} 已开启：{}",
            snapshot.number, snapshot.title
        ),
        "在最近一次完整 PR 枚举之后出现；发生时间取 GitHub created_at。".to_string(),
        pull_request_payload(
            repository_id,
            repository_full_name,
            snapshot.number,
            &snapshot.pull_request_id,
            None,
            state,
            &["opened"],
        ),
        Some(created_at),
        Some(GITHUB_PR_CREATED_AT_SOURCE),
        format!("{base}:opened:{created_at}"),
        repository_id,
        repository_full_name,
        snapshot.number,
        &snapshot.pull_request_id,
    )];

    if snapshot.state == GitHubPullRequestState::Merged {
        let description = if snapshot.merged_at.is_some() {
            "在最近一次完整 PR 枚举之后出现并已合并；发生时间取 GitHub merged_at。".to_string()
        } else {
            format!(
                "在最近一次完整 PR 枚举之后出现并已合并；缺少与合并严格对应的 GitHub merged_at，{UNKNOWN_OCCURRENCE_NOTE}。"
            )
        };
        events.push(pull_request_event(
            GITHUB_PR_MERGED,
            format!(
                "PR {repository_full_name} #{} 已合并：{}",
                snapshot.number, snapshot.title
            ),
            description,
            pull_request_payload(
                repository_id,
                repository_full_name,
                snapshot.number,
                &snapshot.pull_request_id,
                None,
                state,
                &["state"],
            ),
            snapshot.merged_at,
            snapshot.merged_at.map(|_| GITHUB_PR_MERGED_AT_SOURCE),
            format!("{base}:merged:{}", snapshot.merged_at.unwrap_or(now)),
            repository_id,
            repository_full_name,
            snapshot.number,
            &snapshot.pull_request_id,
        ));
    }

    events
}

fn derive_existing_pull_request_events(
    old: &GitHubPullRequestRecord,
    snapshot: &GitHubPullRequestSnapshot,
    repository_id: &str,
    repository_full_name: &str,
    now: i64,
) -> Vec<NewGitHubActivityEvent> {
    let title_changed = old.title != snapshot.title;
    let draft_changed = old.draft != snapshot.draft;
    let state_changed = old.state != snapshot.state;
    let base = format!("github:pr:{repository_id}:{}", snapshot.pull_request_id);
    let old_state = old.state.as_db_str();
    let new_state = snapshot.state.as_db_str();
    let mut events = Vec::new();

    if old.state != GitHubPullRequestState::Merged
        && snapshot.state == GitHubPullRequestState::Merged
    {
        let merged_description = match snapshot.merged_at {
            Some(_) => format!(
                "观察到的变化：状态 {old_state} → MERGED。发生时间取 GitHub merged_at。"
            ),
            None => format!(
                "观察到的变化：状态 {old_state} → MERGED。缺少与合并严格对应的 GitHub merged_at，{UNKNOWN_OCCURRENCE_NOTE}。"
            ),
        };
        events.push(pull_request_event(
            GITHUB_PR_MERGED,
            format!(
                "PR {repository_full_name} #{} 已合并：{}",
                snapshot.number, snapshot.title
            ),
            merged_description,
            pull_request_payload(
                repository_id,
                repository_full_name,
                snapshot.number,
                &snapshot.pull_request_id,
                Some(old_state),
                new_state,
                &["state"],
            ),
            snapshot.merged_at,
            snapshot.merged_at.map(|_| GITHUB_PR_MERGED_AT_SOURCE),
            format!("{base}:merged:{}", snapshot.merged_at.unwrap_or(now)),
            repository_id,
            repository_full_name,
            snapshot.number,
            &snapshot.pull_request_id,
        ));

        let mut extra_changed = Vec::new();
        if title_changed {
            extra_changed.push("title");
        }
        if draft_changed {
            extra_changed.push("draft");
        }
        if !extra_changed.is_empty() {
            let labels = pull_request_change_labels(old, snapshot, &extra_changed);
            events.push(pull_request_event(
                GITHUB_PR_UPDATED,
                format!(
                    "PR {repository_full_name} #{} 已更新：{}",
                    snapshot.number, snapshot.title
                ),
                format!(
                    "与合并同时观察到的标题/草稿变化，{UNKNOWN_OCCURRENCE_NOTE}。观察到的变化：{labels}。"
                ),
                pull_request_payload(
                    repository_id,
                    repository_full_name,
                    snapshot.number,
                    &snapshot.pull_request_id,
                    Some(old_state),
                    new_state,
                    &extra_changed,
                ),
                None,
                None,
                format!("{base}:updated:{}", uuid::Uuid::new_v4()),
                repository_id,
                repository_full_name,
                snapshot.number,
                &snapshot.pull_request_id,
            ));
        }
        return events;
    }

    let mut changed = Vec::new();
    if state_changed {
        changed.push("state");
    }
    if title_changed {
        changed.push("title");
    }
    if draft_changed {
        changed.push("draft");
    }
    if changed.is_empty() {
        return events;
    }

    let labels = pull_request_change_labels(old, snapshot, &changed);
    let pure_close = old.state == GitHubPullRequestState::Open
        && snapshot.state == GitHubPullRequestState::Closed
        && changed == ["state"];
    let (occurred_at, time_source, dedupe_key, description) = if pure_close {
        match snapshot.closed_at {
            Some(closed_at) => (
                Some(closed_at),
                Some(GITHUB_PR_CLOSED_AT_SOURCE),
                format!("{base}:closed:{closed_at}"),
                "观察到的变化：状态 OPEN → CLOSED。发生时间取 GitHub closed_at。".to_string(),
            ),
            None => (
                None,
                None,
                format!("{base}:updated:{}", uuid::Uuid::new_v4()),
                format!(
                    "观察到的变化：状态 OPEN → CLOSED。缺少与关闭严格对应的 GitHub closed_at，{UNKNOWN_OCCURRENCE_NOTE}。"
                ),
            ),
        }
    } else {
        (
            None,
            None,
            format!("{base}:updated:{}", uuid::Uuid::new_v4()),
            format!(
                "观察到的变化：{labels}。没有与这些变化严格对应的来源时间，{UNKNOWN_OCCURRENCE_NOTE}。"
            ),
        )
    };

    events.push(pull_request_event(
        GITHUB_PR_UPDATED,
        format!(
            "PR {repository_full_name} #{} 已更新：{}",
            snapshot.number, snapshot.title
        ),
        description,
        pull_request_payload(
            repository_id,
            repository_full_name,
            snapshot.number,
            &snapshot.pull_request_id,
            Some(old_state),
            new_state,
            &changed,
        ),
        occurred_at,
        time_source,
        dedupe_key,
        repository_id,
        repository_full_name,
        snapshot.number,
        &snapshot.pull_request_id,
    ));
    events
}

/// Derive the events for one Issue snapshot observed in a 200 page. A first
/// discovery (`previous == None`) is only a baseline and never emits events.
/// Pure function, no I/O.
pub fn derive_issue_events(
    previous: Option<&GitHubIssueRecord>,
    snapshot: &GitHubIssueSnapshot,
    repository_id: &str,
    repository_full_name: &str,
    _now: i64,
) -> Vec<NewGitHubActivityEvent> {
    let Some(old) = previous else {
        return Vec::new();
    };
    let state_changed = old.state != snapshot.state;
    let title_changed = old.title != snapshot.title;
    let mut changed = Vec::new();
    if state_changed {
        changed.push("state");
    }
    if title_changed {
        changed.push("title");
    }
    if changed.is_empty() {
        return Vec::new();
    }

    let base = format!("github:issue:{repository_id}:{}", snapshot.issue_id);
    let labels = issue_change_labels(old, snapshot, &changed);
    let pure_close = old.state == GitHubIssueState::Open
        && snapshot.state == GitHubIssueState::Closed
        && !title_changed;
    let (occurred_at, time_source, dedupe_key, description) = if pure_close {
        match snapshot.closed_at {
            Some(closed_at) => (
                Some(closed_at),
                Some(GITHUB_ISSUE_CLOSED_AT_SOURCE),
                format!("{base}:closed:{closed_at}"),
                "观察到的变化：状态 OPEN → CLOSED。发生时间取 GitHub closed_at。".to_string(),
            ),
            None => (
                None,
                None,
                format!("{base}:updated:{}", uuid::Uuid::new_v4()),
                format!(
                    "观察到的变化：状态 OPEN → CLOSED。缺少与关闭严格对应的 GitHub closed_at，{UNKNOWN_OCCURRENCE_NOTE}。"
                ),
            ),
        }
    } else {
        (
            None,
            None,
            format!("{base}:updated:{}", uuid::Uuid::new_v4()),
            format!(
                "观察到的变化：{labels}。没有与这些变化严格对应的来源时间，{UNKNOWN_OCCURRENCE_NOTE}。"
            ),
        )
    };

    vec![issue_event(
        format!(
            "Issue {repository_full_name} #{} 已更新：{}",
            snapshot.number, snapshot.title
        ),
        description,
        issue_payload(
            repository_id,
            repository_full_name,
            snapshot.number,
            &snapshot.issue_id,
            old.state.as_db_str(),
            snapshot.state.as_db_str(),
            &changed,
        ),
        occurred_at,
        time_source,
        dedupe_key,
        repository_id,
        repository_full_name,
        snapshot.number,
        &snapshot.issue_id,
    )]
}

#[cfg(test)]
mod tests {
    use super::*;

    const REPO: &str = "1001";
    const FULL: &str = "acme/alpha";
    const NOW: i64 = 2_000_000;

    fn pr_snapshot(
        title: &str,
        state: GitHubPullRequestState,
        draft: Option<bool>,
        created_at: Option<i64>,
        merged_at: Option<i64>,
        closed_at: Option<i64>,
    ) -> GitHubPullRequestSnapshot {
        GitHubPullRequestSnapshot {
            pull_request_id: "91".to_string(),
            number: 7,
            title: title.to_string(),
            state,
            html_url: "https://github.com/acme/alpha/pull/7".to_string(),
            author_login: Some("alice".to_string()),
            draft,
            source_created_at: created_at,
            source_updated_at: Some(9_999_999),
            merged_at,
            closed_at,
            body: None,
            source_branch: None,
            target_branch: None,
            mergeable: None,
            comments_count: None,
        }
    }

    fn pr_record(
        title: &str,
        state: GitHubPullRequestState,
        draft: Option<bool>,
    ) -> GitHubPullRequestRecord {
        GitHubPullRequestRecord {
            repository_id: REPO.to_string(),
            pull_request_id: "91".to_string(),
            number: 7,
            title: title.to_string(),
            state,
            html_url: "https://github.com/acme/alpha/pull/7".to_string(),
            author_login: Some("alice".to_string()),
            draft,
            source_created_at: Some(1_500_000),
            source_updated_at: Some(1_600_000),
            merged_at: None,
            closed_at: None,
            body: None,
            source_branch: None,
            target_branch: None,
            mergeable: None,
            comments_count: None,
            details_synced_at: None,
            first_seen_at: 1_500_000,
            last_synced_at: 1_500_000,
            last_confirmed_at: 1_500_000,
            last_confirmed_sync_id: Some("sync".to_string()),
            missing_at: None,
        }
    }

    fn issue_snapshot(
        title: &str,
        state: GitHubIssueState,
        closed_at: Option<i64>,
    ) -> GitHubIssueSnapshot {
        GitHubIssueSnapshot {
            issue_id: "81".to_string(),
            number: 5,
            title: title.to_string(),
            state,
            html_url: "https://github.com/acme/alpha/issues/5".to_string(),
            author_login: Some("alice".to_string()),
            source_created_at: Some(1_500_000),
            source_updated_at: Some(9_999_999),
            closed_at,
            labels: None,
            assignees: None,
            milestone_title: None,
            comments_count: None,
            body: None,
        }
    }

    fn issue_record(title: &str, state: GitHubIssueState) -> GitHubIssueRecord {
        GitHubIssueRecord {
            repository_id: REPO.to_string(),
            issue_id: "81".to_string(),
            number: 5,
            title: title.to_string(),
            state,
            html_url: "https://github.com/acme/alpha/issues/5".to_string(),
            author_login: Some("alice".to_string()),
            source_created_at: Some(1_500_000),
            source_updated_at: Some(1_600_000),
            closed_at: None,
            labels: None,
            assignees: None,
            milestone_title: None,
            comments_count: None,
            body: None,
            details_synced_at: None,
            first_seen_at: 1_500_000,
            last_synced_at: 1_500_000,
            last_confirmed_at: 1_500_000,
            last_confirmed_sync_id: Some("sync".to_string()),
            missing_at: None,
        }
    }

    #[test]
    fn first_discovery_never_emits_events() {
        let open = pr_snapshot(
            "Old PR",
            GitHubPullRequestState::Open,
            Some(false),
            Some(1_700_000_000_000),
            None,
            None,
        );
        assert!(derive_pull_request_events(None, &open, REPO, FULL, None, NOW).is_empty());
        let merged = pr_snapshot(
            "Old merged",
            GitHubPullRequestState::Merged,
            Some(false),
            Some(1_700_000_000_000),
            Some(1_700_100_000_000),
            Some(1_700_100_000_000),
        );
        assert!(derive_pull_request_events(None, &merged, REPO, FULL, None, NOW).is_empty());
        let issue = issue_snapshot("Old issue", GitHubIssueState::Open, None);
        assert!(derive_issue_events(None, &issue, REPO, FULL, NOW).is_empty());
    }

    #[test]
    fn new_pr_opened_requires_created_at_strictly_after_baseline() {
        let baseline = 1_000_000;
        let newer = pr_snapshot(
            "Fresh",
            GitHubPullRequestState::Open,
            Some(false),
            Some(baseline + 1),
            None,
            None,
        );
        let events = derive_pull_request_events(None, &newer, REPO, FULL, Some(baseline), NOW);
        assert_eq!(events.len(), 1);
        let opened = &events[0];
        assert_eq!(opened.event_type, GITHUB_PR_OPENED);
        assert_eq!(opened.occurred_at, Some(baseline + 1));
        assert_eq!(
            opened.time_source.as_deref(),
            Some(GITHUB_PR_CREATED_AT_SOURCE)
        );
        assert_eq!(opened.dedupe_key, "github:pr:1001:91:opened:1000001");
        assert_eq!(opened.source_id, "github:pr:1001:91");
        assert_eq!(opened.title, "PR acme/alpha #7 已开启：Fresh");
        let payload: serde_json::Value = serde_json::from_str(&opened.payload_json).unwrap();
        assert_eq!(payload["repositoryId"], "1001");
        assert_eq!(payload["repositoryFullName"], "acme/alpha");
        assert_eq!(payload["number"], 7);
        assert_eq!(payload["pullRequestId"], "91");
        assert!(payload["previousState"].is_null());
        assert_eq!(payload["state"], "OPEN");
        assert_eq!(payload["changed"], serde_json::json!(["opened"]));

        for created_at in [Some(baseline), Some(baseline - 1), None] {
            let snapshot = pr_snapshot(
                "Old",
                GitHubPullRequestState::Open,
                Some(false),
                created_at,
                None,
                None,
            );
            assert!(
                derive_pull_request_events(None, &snapshot, REPO, FULL, Some(baseline), NOW)
                    .is_empty(),
                "created_at {created_at:?} must not prove a new PR"
            );
        }
    }

    #[test]
    fn new_pr_after_baseline_that_is_already_merged_emits_opened_and_merged() {
        let baseline = 1_000_000;
        let merged_at = 1_200_000;
        let snapshot = pr_snapshot(
            "Fresh merged",
            GitHubPullRequestState::Merged,
            Some(false),
            Some(1_100_000),
            Some(merged_at),
            Some(merged_at),
        );
        let events = derive_pull_request_events(None, &snapshot, REPO, FULL, Some(baseline), NOW);
        assert_eq!(
            events
                .iter()
                .map(|e| e.event_type.as_str())
                .collect::<Vec<_>>(),
            vec![GITHUB_PR_OPENED, GITHUB_PR_MERGED]
        );
        let merged = &events[1];
        assert_eq!(merged.occurred_at, Some(merged_at));
        assert_eq!(
            merged.time_source.as_deref(),
            Some(GITHUB_PR_MERGED_AT_SOURCE)
        );
        assert_eq!(merged.dedupe_key, "github:pr:1001:91:merged:1200000");
        let payload: serde_json::Value = serde_json::from_str(&merged.payload_json).unwrap();
        assert!(payload["previousState"].is_null());
        assert_eq!(payload["state"], "MERGED");
        assert_eq!(payload["changed"], serde_json::json!(["state"]));
    }

    #[test]
    fn existing_pr_ignores_timestamp_only_changes_and_title_has_no_time() {
        let old = pr_record("Old", GitHubPullRequestState::Open, Some(false));
        let snapshot = pr_snapshot(
            "Old",
            GitHubPullRequestState::Open,
            Some(false),
            Some(1_500_000),
            Some(777),
            Some(777),
        );
        assert!(
            derive_pull_request_events(Some(&old), &snapshot, REPO, FULL, None, NOW).is_empty()
        );

        let snapshot = pr_snapshot(
            "New title",
            GitHubPullRequestState::Open,
            Some(false),
            Some(1_500_000),
            None,
            None,
        );
        let events = derive_pull_request_events(Some(&old), &snapshot, REPO, FULL, None, NOW);
        assert_eq!(events.len(), 1);
        let updated = &events[0];
        assert_eq!(updated.event_type, GITHUB_PR_UPDATED);
        assert_eq!(updated.occurred_at, None);
        assert_eq!(updated.time_source, None);
        assert!(updated.dedupe_key.starts_with("github:pr:1001:91:updated:"));
        assert!(updated
            .description
            .as_deref()
            .unwrap()
            .contains(UNKNOWN_OCCURRENCE_NOTE));
        assert_eq!(updated.title, "PR acme/alpha #7 已更新：New title");
        let payload: serde_json::Value = serde_json::from_str(&updated.payload_json).unwrap();
        assert_eq!(payload["previousState"], "OPEN");
        assert_eq!(payload["state"], "OPEN");
        assert_eq!(payload["changed"], serde_json::json!(["title"]));
    }

    #[test]
    fn existing_pr_draft_only_change_is_unknown_time() {
        let old = pr_record("Same", GitHubPullRequestState::Open, Some(false));
        let snapshot = pr_snapshot(
            "Same",
            GitHubPullRequestState::Open,
            Some(true),
            Some(1_500_000),
            None,
            None,
        );
        let events = derive_pull_request_events(Some(&old), &snapshot, REPO, FULL, None, NOW);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].event_type, GITHUB_PR_UPDATED);
        assert_eq!(events[0].occurred_at, None);
        assert_eq!(events[0].time_source, None);
        let payload: serde_json::Value = serde_json::from_str(&events[0].payload_json).unwrap();
        assert_eq!(payload["changed"], serde_json::json!(["draft"]));
    }

    #[test]
    fn existing_pr_pure_close_uses_closed_at_but_mixed_or_reopen_is_unknown() {
        let old = pr_record("Same", GitHubPullRequestState::Open, Some(false));
        let closed_at = 1_800_000;
        let snapshot = pr_snapshot(
            "Same",
            GitHubPullRequestState::Closed,
            Some(false),
            Some(1_500_000),
            None,
            Some(closed_at),
        );
        let events = derive_pull_request_events(Some(&old), &snapshot, REPO, FULL, None, NOW);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].occurred_at, Some(closed_at));
        assert_eq!(
            events[0].time_source.as_deref(),
            Some(GITHUB_PR_CLOSED_AT_SOURCE)
        );
        assert_eq!(events[0].dedupe_key, "github:pr:1001:91:closed:1800000");
        let payload: serde_json::Value = serde_json::from_str(&events[0].payload_json).unwrap();
        assert_eq!(payload["changed"], serde_json::json!(["state"]));

        let mixed = pr_snapshot(
            "Retitled",
            GitHubPullRequestState::Closed,
            Some(false),
            Some(1_500_000),
            None,
            Some(closed_at),
        );
        let events = derive_pull_request_events(Some(&old), &mixed, REPO, FULL, None, NOW);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].occurred_at, None);
        assert_eq!(events[0].time_source, None);
        let payload: serde_json::Value = serde_json::from_str(&events[0].payload_json).unwrap();
        assert_eq!(payload["changed"], serde_json::json!(["state", "title"]));
        assert!(events[0]
            .description
            .as_deref()
            .unwrap()
            .contains(UNKNOWN_OCCURRENCE_NOTE));

        let closed = pr_record("Same", GitHubPullRequestState::Closed, Some(false));
        let reopened = pr_snapshot(
            "Same",
            GitHubPullRequestState::Open,
            Some(false),
            Some(1_500_000),
            None,
            Some(closed_at),
        );
        let events = derive_pull_request_events(Some(&closed), &reopened, REPO, FULL, None, NOW);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].occurred_at, None);
        assert_eq!(events[0].time_source, None);
        assert!(events[0]
            .description
            .as_deref()
            .unwrap()
            .contains(UNKNOWN_OCCURRENCE_NOTE));
    }

    #[test]
    fn existing_pr_merge_is_merged_at_and_title_change_is_a_separate_detected_event() {
        let old = pr_record("Same", GitHubPullRequestState::Open, Some(false));
        let merged_at = 1_850_000;
        let only_merge = pr_snapshot(
            "Same",
            GitHubPullRequestState::Merged,
            Some(false),
            Some(1_500_000),
            Some(merged_at),
            Some(merged_at),
        );
        let events = derive_pull_request_events(Some(&old), &only_merge, REPO, FULL, None, NOW);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].event_type, GITHUB_PR_MERGED);
        assert_eq!(events[0].occurred_at, Some(merged_at));
        assert_eq!(
            events[0].time_source.as_deref(),
            Some(GITHUB_PR_MERGED_AT_SOURCE)
        );
        assert_eq!(events[0].dedupe_key, "github:pr:1001:91:merged:1850000");
        assert_eq!(events[0].title, "PR acme/alpha #7 已合并：Same");
        let payload: serde_json::Value = serde_json::from_str(&events[0].payload_json).unwrap();
        assert_eq!(payload["previousState"], "OPEN");
        assert_eq!(payload["state"], "MERGED");
        assert_eq!(payload["changed"], serde_json::json!(["state"]));

        let merge_and_title = pr_snapshot(
            "Renamed",
            GitHubPullRequestState::Merged,
            Some(false),
            Some(1_500_000),
            Some(merged_at),
            Some(merged_at),
        );
        let events =
            derive_pull_request_events(Some(&old), &merge_and_title, REPO, FULL, None, NOW);
        assert_eq!(
            events
                .iter()
                .map(|e| e.event_type.as_str())
                .collect::<Vec<_>>(),
            vec![GITHUB_PR_MERGED, GITHUB_PR_UPDATED]
        );
        assert_eq!(events[0].occurred_at, Some(merged_at));
        assert_eq!(events[1].occurred_at, None);
        assert_eq!(events[1].time_source, None);
        let payload: serde_json::Value = serde_json::from_str(&events[1].payload_json).unwrap();
        assert_eq!(payload["changed"], serde_json::json!(["title"]));
        assert!(events[1]
            .description
            .as_deref()
            .unwrap()
            .contains("与合并同时观察到"));
        assert!(events[1]
            .description
            .as_deref()
            .unwrap()
            .contains(UNKNOWN_OCCURRENCE_NOTE));

        let merge_without_time = pr_snapshot(
            "Same",
            GitHubPullRequestState::Merged,
            Some(false),
            Some(1_500_000),
            None,
            Some(merged_at),
        );
        let events =
            derive_pull_request_events(Some(&old), &merge_without_time, REPO, FULL, None, NOW);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].occurred_at, None);
        assert_eq!(events[0].time_source, None);
        assert_eq!(
            events[0].dedupe_key,
            format!("github:pr:1001:91:merged:{NOW}")
        );

        let closed = pr_record("Same", GitHubPullRequestState::Closed, Some(false));
        let events = derive_pull_request_events(Some(&closed), &only_merge, REPO, FULL, None, NOW);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].event_type, GITHUB_PR_MERGED);
        assert_eq!(events[0].occurred_at, Some(merged_at));
    }

    #[test]
    fn existing_pr_multiple_non_merge_changes_are_one_updated_event() {
        let old = pr_record("Old", GitHubPullRequestState::Open, Some(false));
        let snapshot = pr_snapshot(
            "New",
            GitHubPullRequestState::Closed,
            Some(true),
            Some(1_500_000),
            None,
            Some(1_800_000),
        );
        let events = derive_pull_request_events(Some(&old), &snapshot, REPO, FULL, None, NOW);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].event_type, GITHUB_PR_UPDATED);
        assert_eq!(events[0].occurred_at, None);
        let payload: serde_json::Value = serde_json::from_str(&events[0].payload_json).unwrap();
        assert_eq!(
            payload["changed"],
            serde_json::json!(["state", "title", "draft"])
        );

        let closed_without_time = pr_snapshot(
            "Old",
            GitHubPullRequestState::Closed,
            Some(false),
            Some(1_500_000),
            None,
            None,
        );
        let events =
            derive_pull_request_events(Some(&old), &closed_without_time, REPO, FULL, None, NOW);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].occurred_at, None);
        assert!(events[0]
            .description
            .as_deref()
            .unwrap()
            .contains(UNKNOWN_OCCURRENCE_NOTE));
    }

    #[test]
    fn issue_events_only_from_known_rows_and_only_pure_close_has_time() {
        let old = issue_record("Same", GitHubIssueState::Open);
        let title_changed = issue_snapshot("New title", GitHubIssueState::Open, None);
        let events = derive_issue_events(Some(&old), &title_changed, REPO, FULL, NOW);
        assert_eq!(events.len(), 1);
        let updated = &events[0];
        assert_eq!(updated.event_type, GITHUB_ISSUE_UPDATED);
        assert_eq!(updated.occurred_at, None);
        assert_eq!(updated.time_source, None);
        assert_eq!(updated.title, "Issue acme/alpha #5 已更新：New title");
        assert_eq!(updated.source_id, "github:issue:1001:81");
        assert!(updated
            .dedupe_key
            .starts_with("github:issue:1001:81:updated:"));
        assert!(updated
            .description
            .as_deref()
            .unwrap()
            .contains(UNKNOWN_OCCURRENCE_NOTE));
        let payload: serde_json::Value = serde_json::from_str(&updated.payload_json).unwrap();
        assert_eq!(payload["repositoryId"], "1001");
        assert_eq!(payload["repositoryFullName"], "acme/alpha");
        assert_eq!(payload["number"], 5);
        assert_eq!(payload["issueId"], "81");
        assert_eq!(payload["previousState"], "OPEN");
        assert_eq!(payload["state"], "OPEN");
        assert_eq!(payload["changed"], serde_json::json!(["title"]));

        let closed_at = 1_900_000;
        let closed = issue_snapshot("Same", GitHubIssueState::Closed, Some(closed_at));
        let events = derive_issue_events(Some(&old), &closed, REPO, FULL, NOW);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].occurred_at, Some(closed_at));
        assert_eq!(
            events[0].time_source.as_deref(),
            Some(GITHUB_ISSUE_CLOSED_AT_SOURCE)
        );
        assert_eq!(events[0].dedupe_key, "github:issue:1001:81:closed:1900000");
        let payload: serde_json::Value = serde_json::from_str(&events[0].payload_json).unwrap();
        assert_eq!(payload["changed"], serde_json::json!(["state"]));

        let retitled_closed = issue_snapshot("New", GitHubIssueState::Closed, Some(closed_at));
        let events = derive_issue_events(Some(&old), &retitled_closed, REPO, FULL, NOW);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].occurred_at, None);
        assert_eq!(events[0].time_source, None);
        let payload: serde_json::Value = serde_json::from_str(&events[0].payload_json).unwrap();
        assert_eq!(payload["changed"], serde_json::json!(["state", "title"]));

        let closed_record = issue_record("Same", GitHubIssueState::Closed);
        let reopened = issue_snapshot("Same", GitHubIssueState::Open, Some(closed_at));
        let events = derive_issue_events(Some(&closed_record), &reopened, REPO, FULL, NOW);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].occurred_at, None);
        assert_eq!(events[0].time_source, None);

        let timestamp_only = issue_snapshot("Same", GitHubIssueState::Open, Some(555));
        assert!(derive_issue_events(Some(&old), &timestamp_only, REPO, FULL, NOW).is_empty());
    }
}
