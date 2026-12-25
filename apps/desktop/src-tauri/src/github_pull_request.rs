//! GitHub Pull Request read-only sync coordinator and read views.
//!
//! Only the explicit, currently schedulable selection from
//! `github_sync::active_sync_repositories` is ever fetched, and only through
//! the GET-only Pull Request list API. Every page is one `github_prs:<id>:page:<n>`
//! coverage scope. All fetches (with bounded retries for transient failures)
//! are collected read-only first; every successful page snapshot/confirmation,
//! page cursor, missing marker, the single GitHub Source SyncRecord/coverage and
//! any AVAILABLE health update then commit together in one SQLite transaction.
//!
//! A failed or partial page never overwrites its previous snapshot, ETag or
//! confirmation. Only a 401 (via the existing auth state machine) changes
//! SourceHealth to PERMISSION_DENIED; other failures are SyncResult/coverage
//! only. Semantic GitHub PR ActivityEvents are derived from these persisted
//! snapshot changes and committed in the same transaction; a baseline records
//! only completely successful PR enumerations.

use std::collections::{HashMap, HashSet};
use std::time::Duration;

use serde::Serialize;

use crate::database::Database;
use crate::domain::ProjectError;
use crate::github_activity::{self, NewGitHubActivityEvent};
use crate::github_auth::GitHubAuthService;
use crate::github_detail_store::{
    load_pull_request_detail, load_pull_request_list_details, GitHubPullRequestDetailData,
};
use crate::github_detail_types::{
    GitHubCiSummary, GitHubDetailStatus, GitHubIssueComment, GitHubPullRequestCheck,
    GitHubPullRequestCommit, GitHubPullRequestFile, GitHubPullRequestReview,
    GitHubPullRequestReviewComment, GitHubReviewSummary,
};
use crate::github_pull_request_api::{
    GitHubPullRequestApi, GitHubPullRequestFetchError, GitHubPullRequestFetchErrorKind,
    GitHubPullRequestPageFetch, GitHubPullRequestSnapshot,
};
use crate::github_pull_request_repository::{
    GitHubPullRequestPageState, GitHubPullRequestRecord, GitHubPullRequestStore,
};
use crate::github_sync;
use crate::github_sync_repository::GitHubSyncRepository;
use crate::source_repository::{
    insert_sync_in, record_health_in, NewCoverage, NewSyncRecord, SourceRepository,
};
use crate::sources::{
    evaluate_freshness, get_source, DataFreshness, SourceHealthStatus, SourceReason, SourceView,
    SyncRecordView, SyncResult, GITHUB_SOURCE_ID, GITHUB_TTL_MS,
};

const PR_SCOPE_PREFIX: &str = "github_prs:";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum GitHubPullRequestState {
    Open,
    Closed,
    Merged,
}

impl GitHubPullRequestState {
    pub(crate) fn as_db_str(self) -> &'static str {
        match self {
            Self::Open => "OPEN",
            Self::Closed => "CLOSED",
            Self::Merged => "MERGED",
        }
    }

    pub(crate) fn from_db_str(value: &str) -> Option<Self> {
        match value {
            "OPEN" => Some(Self::Open),
            "CLOSED" => Some(Self::Closed),
            "MERGED" => Some(Self::Merged),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubPullRequestView {
    pub repository_id: String,
    pub repository_full_name: String,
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
    /// Nullable rich fields from the existing GitHub Pull Request list response.
    /// `None` means the snapshot predates field expansion (or GitHub omitted it);
    /// dashboards must not render unknown review/CI/mergeable as failures.
    pub body: Option<String>,
    pub source_branch: Option<String>,
    pub target_branch: Option<String>,
    pub mergeable: Option<bool>,
    pub comments_count: Option<i64>,
    pub details_synced_at: Option<i64>,
    /// Deep detail arrays are populated only on the single-object detail view.
    /// List views leave them `None` but still include review/CI summaries and
    /// per-area detail statuses.
    pub reviews: Option<Vec<GitHubPullRequestReview>>,
    pub review_comments: Option<Vec<GitHubPullRequestReviewComment>>,
    pub comments: Option<Vec<GitHubIssueComment>>,
    pub commits: Option<Vec<GitHubPullRequestCommit>>,
    pub files: Option<Vec<GitHubPullRequestFile>>,
    pub checks: Option<Vec<GitHubPullRequestCheck>>,
    pub review_summary: Option<GitHubReviewSummary>,
    pub ci_summary: Option<GitHubCiSummary>,
    pub detail_statuses: Vec<GitHubDetailStatus>,
    pub first_seen_at: i64,
    pub last_synced_at: i64,
    pub last_confirmed_at: i64,
    pub missing_at: Option<i64>,
    pub freshness: DataFreshness,
    pub refreshed_in_latest: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubPullRequestsView {
    pub pull_requests: Vec<GitHubPullRequestView>,
    /// Most recent GitHub Source SyncRecord carrying PR coverage scopes
    /// (`github_prs:` prefix). Later repo-only/auth-only records never hide it.
    pub latest_sync: Option<SyncRecordView>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubPullRequestSyncOutcome {
    pub source: SourceView,
    pub view: GitHubPullRequestsView,
    pub refreshed_pages: usize,
    pub failed_pages: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitHubPullRequestSyncPolicy {
    /// Total attempts including the first one.
    pub max_attempts: u32,
    pub retry_backoff_ms: u64,
    /// Per-repository page limit for one sync run.
    pub max_pages: u32,
}

impl Default for GitHubPullRequestSyncPolicy {
    fn default() -> Self {
        Self {
            max_attempts: 2,
            retry_backoff_ms: 300,
            max_pages: 50,
        }
    }
}

pub fn pr_page_scope_key(repository_id: &str, page: u32) -> String {
    format!("{PR_SCOPE_PREFIX}{repository_id}:page:{page}")
}

pub fn pr_page_scope_label(full_name: &str, page: u32) -> String {
    format!("GitHub PR · {full_name} · 第 {page} 页")
}

fn build_pull_request_view(
    record: &GitHubPullRequestRecord,
    repository_full_name: String,
    latest_sync: Option<&SyncRecordView>,
    detail: Option<&GitHubPullRequestDetailData>,
    now: i64,
) -> GitHubPullRequestView {
    let refreshed_in_latest = latest_sync
        .map(|sync| record.last_confirmed_sync_id.as_deref() == Some(sync.id.as_str()))
        .unwrap_or(false);
    GitHubPullRequestView {
        repository_id: record.repository_id.clone(),
        repository_full_name,
        pull_request_id: record.pull_request_id.clone(),
        number: record.number,
        title: record.title.clone(),
        state: record.state,
        html_url: record.html_url.clone(),
        author_login: record.author_login.clone(),
        draft: record.draft,
        source_created_at: record.source_created_at,
        source_updated_at: record.source_updated_at,
        merged_at: record.merged_at,
        closed_at: record.closed_at,
        body: record.body.clone(),
        source_branch: record.source_branch.clone(),
        target_branch: record.target_branch.clone(),
        mergeable: record.mergeable,
        comments_count: record.comments_count,
        details_synced_at: record.details_synced_at,
        reviews: detail.and_then(|detail| detail.reviews.clone()),
        review_comments: detail.and_then(|detail| detail.review_comments.clone()),
        comments: detail.and_then(|detail| detail.comments.clone()),
        commits: detail.and_then(|detail| detail.commits.clone()),
        files: detail.and_then(|detail| detail.files.clone()),
        checks: detail.and_then(|detail| detail.checks.clone()),
        review_summary: detail.and_then(|detail| detail.review_summary.clone()),
        ci_summary: detail.and_then(|detail| detail.ci_summary.clone()),
        detail_statuses: detail
            .map(|detail| detail.detail_statuses.clone())
            .unwrap_or_default(),
        first_seen_at: record.first_seen_at,
        last_synced_at: record.last_synced_at,
        last_confirmed_at: record.last_confirmed_at,
        missing_at: record.missing_at,
        freshness: evaluate_freshness(now, Some(record.last_confirmed_at), GITHUB_TTL_MS),
        refreshed_in_latest,
    }
}

async fn latest_pr_sync(database: &Database) -> Result<Option<SyncRecordView>, ProjectError> {
    Ok(SourceRepository::new(database.pool())
        .latest_sync_for_scope_prefix(GITHUB_SOURCE_ID, PR_SCOPE_PREFIX)
        .await?)
}

/// Local-only Pull Request list. Freshness uses the injected clock against each
/// PR's own `last_confirmed_at`; `latest_sync` is the most recent PR-scope
/// GitHub Source sync record, independent of later repo/auth-only records.
pub async fn list_github_pull_requests(
    database: &Database,
    now: i64,
) -> Result<GitHubPullRequestsView, ProjectError> {
    let rows = GitHubPullRequestStore::new(database.pool())
        .list_with_repository()
        .await?;
    let latest_sync = latest_pr_sync(database).await?;
    let list_details = load_pull_request_list_details(database.pool()).await?;
    Ok(GitHubPullRequestsView {
        pull_requests: rows
            .iter()
            .map(|(record, full_name)| {
                let detail = list_details
                    .get(&(record.repository_id.clone(), record.pull_request_id.clone()))
                    .map(|detail| GitHubPullRequestDetailData {
                        review_summary: detail.review_summary.clone(),
                        ci_summary: detail.ci_summary.clone(),
                        detail_statuses: detail.detail_statuses.clone(),
                        ..GitHubPullRequestDetailData::default()
                    });
                build_pull_request_view(
                    record,
                    full_name.clone(),
                    latest_sync.as_ref(),
                    detail.as_ref(),
                    now,
                )
            })
            .collect(),
        latest_sync,
    })
}

pub async fn get_github_pull_request(
    database: &Database,
    repository_id: &str,
    pull_request_id: &str,
    now: i64,
) -> Result<GitHubPullRequestView, ProjectError> {
    let Some((record, full_name)) = GitHubPullRequestStore::new(database.pool())
        .get(repository_id, pull_request_id)
        .await?
    else {
        return Err(ProjectError::new(
            "github-pull-request-not-found",
            "找不到这个已同步的 GitHub Pull Request。",
        ));
    };
    let latest_sync = latest_pr_sync(database).await?;
    let detail = load_pull_request_detail(
        database.pool(),
        &record.repository_id,
        &record.pull_request_id,
    )
    .await?;
    Ok(build_pull_request_view(
        &record,
        full_name,
        latest_sync.as_ref(),
        Some(&detail),
        now,
    ))
}

fn authorization_revoked_message() -> &'static str {
    "GitHub 授权已失效或已被撤销，请重新连接 GitHub 后再同步。"
}

fn authorization_revoked_reason() -> SourceReason {
    SourceReason::new(
        "github-authorization-revoked",
        authorization_revoked_message(),
    )
}

fn pagination_limit_reason(max_pages: u32) -> SourceReason {
    SourceReason::new(
        "github-pr-pagination-limit",
        format!("已达到单次同步的分页上限（最多 {max_pages} 页），仍有后续 Pull Request 未覆盖。"),
    )
}

fn cursor_missing_reason() -> SourceReason {
    SourceReason::new(
        "github-pr-cursor-missing",
        "GitHub 返回内容未变化，但本地没有这一页的游标；本次未确认该页。",
    )
}

fn sync_failed_fallback_reason() -> SourceReason {
    SourceReason::new(
        "github-pr-sync-failed",
        "这次 Pull Request 同步没有成功覆盖任何分页。",
    )
}

fn fetch_error_reason(error: &GitHubPullRequestFetchError) -> SourceReason {
    match error.kind {
        GitHubPullRequestFetchErrorKind::Unauthorized => authorization_revoked_reason(),
        GitHubPullRequestFetchErrorKind::PermissionDenied => SourceReason::new(
            "github-permission-denied",
            "GitHub 拒绝访问这个仓库：权限不足，请检查 App 安装与仓库访问权限后重试。",
        ),
        GitHubPullRequestFetchErrorKind::RateLimited => match error.retry_after_seconds {
            Some(seconds) => SourceReason::new(
                "github-rate-limited",
                format!("GitHub 请求被限流，请在 {seconds} 秒后重试。"),
            ),
            None => SourceReason::new("github-rate-limited", "GitHub 请求被限流，请稍后重试。"),
        },
        GitHubPullRequestFetchErrorKind::NotFound => SourceReason::new(
            "github-repository-not-found",
            "找不到这个 GitHub 仓库：可能已删除，或当前 App 安装无权访问。",
        ),
        GitHubPullRequestFetchErrorKind::Network => {
            SourceReason::new("github-network-error", "GitHub 网络请求失败，请稍后重试。")
        }
        GitHubPullRequestFetchErrorKind::Server => {
            SourceReason::new("github-server-error", "GitHub 服务暂时不可用，请稍后重试。")
        }
        GitHubPullRequestFetchErrorKind::Protocol => SourceReason::new(
            "github-protocol-error",
            "GitHub 返回了无法识别的 Pull Request 响应。",
        ),
    }
}

fn is_transient(kind: GitHubPullRequestFetchErrorKind) -> bool {
    matches!(
        kind,
        GitHubPullRequestFetchErrorKind::Network | GitHubPullRequestFetchErrorKind::Server
    )
}

fn refreshed_page_coverage(repository: &GitHubSyncRepository, page: u32, now: i64) -> NewCoverage {
    NewCoverage {
        scope_key: pr_page_scope_key(&repository.repository_id, page),
        scope_label: pr_page_scope_label(&repository.full_name, page),
        refreshed: true,
        confirmed_at: Some(now),
        reason: None,
    }
}

fn failed_page_coverage(
    repository: &GitHubSyncRepository,
    page: u32,
    reason: SourceReason,
) -> NewCoverage {
    NewCoverage {
        scope_key: pr_page_scope_key(&repository.repository_id, page),
        scope_label: pr_page_scope_label(&repository.full_name, page),
        refreshed: false,
        confirmed_at: None,
        reason: Some(reason),
    }
}

enum FetchOutcome {
    Fetch(Box<GitHubPullRequestPageFetch>),
    Unauthorized,
    Failed(GitHubPullRequestFetchError),
}

async fn fetch_with_bounded_retries(
    api: &dyn GitHubPullRequestApi,
    access_token: &str,
    repository: &GitHubSyncRepository,
    page: u32,
    etag: Option<&str>,
    policy: &GitHubPullRequestSyncPolicy,
) -> FetchOutcome {
    let max_attempts = policy.max_attempts.max(1);
    let mut attempt: u32 = 0;
    loop {
        attempt += 1;
        match api
            .list_pull_requests(
                access_token,
                &repository.owner_login,
                &repository.name,
                page,
                etag,
            )
            .await
        {
            Ok(fetch) => return FetchOutcome::Fetch(Box::new(fetch)),
            Err(error) if error.kind == GitHubPullRequestFetchErrorKind::Unauthorized => {
                return FetchOutcome::Unauthorized;
            }
            Err(error) if is_transient(error.kind) && attempt < max_attempts => {
                tokio::time::sleep(Duration::from_millis(policy.retry_backoff_ms)).await;
            }
            Err(error) => return FetchOutcome::Failed(error),
        }
    }
}

/// One page write applied after every fetch in the batch has finished. Nothing
/// touches the database until the coordinator commits all plans, the sync
/// record/coverage and any health update together.
enum PlannedPageWrite {
    Snapshot {
        repository_id: String,
        page: u32,
        etag: Option<String>,
        items: Vec<GitHubPullRequestSnapshot>,
        has_next: bool,
    },
    Confirm {
        repository_id: String,
        page: u32,
        etag: Option<String>,
        state: GitHubPullRequestPageState,
    },
}

struct CompletedRepository {
    repository_id: String,
    last_page: u32,
    seen_ids: HashSet<String>,
}

/// Synchronize Pull Requests for every currently active selected repository.
/// See the module docs and the 0028 plan for the exact coverage/health rules:
/// every selected repository is visited in selection order; a transient
/// Network/Server failure is retried (bounded, total attempts including the
/// first); rate limits and 401 stop the whole batch, while every other page
/// failure stops only that repository's remaining pages. Only completely
/// successful repositories mark absent PRs missing or prune stale cursors.
pub async fn sync_selected_github_pull_requests(
    database: &Database,
    auth: &GitHubAuthService<'_>,
    api: &dyn GitHubPullRequestApi,
    now: i64,
    policy: &GitHubPullRequestSyncPolicy,
) -> Result<GitHubPullRequestSyncOutcome, ProjectError> {
    let selected = github_sync::active_sync_repositories(database, now).await?;
    if selected.is_empty() {
        return Err(ProjectError::new(
            "github-no-active-repositories",
            "没有可同步的 GitHub 仓库：请先在 Settings 选择仓库，并确认 GitHub 已连接且来源已启用。",
        ));
    }

    let access_token = auth.ensure_access_token(now).await?;
    let store = GitHubPullRequestStore::new(database.pool());
    let max_pages = policy.max_pages.max(1);
    // Existing snapshots are fixed for the whole read-only prefetch: every
    // external PR is compared against the state from before this batch, and
    // derived at most once even if a malformed response repeats an item.
    let existing: HashMap<(String, String), GitHubPullRequestRecord> = store
        .list_with_repository()
        .await?
        .into_iter()
        .map(|(record, _)| {
            (
                (record.repository_id.clone(), record.pull_request_id.clone()),
                record,
            )
        })
        .collect();
    let mut coverages: Vec<NewCoverage> = Vec::new();
    let mut planned_writes: Vec<PlannedPageWrite> = Vec::new();
    let mut planned_events: Vec<NewGitHubActivityEvent> = Vec::new();
    let mut planned_event_keys: HashSet<String> = HashSet::new();
    let mut derived_pull_requests: HashSet<(String, String)> = HashSet::new();
    let mut completed: Vec<CompletedRepository> = Vec::new();
    let mut unauthorized = false;

    'repos: for (index, repository) in selected.iter().enumerate() {
        let baseline =
            github_activity::pull_request_baseline(database.pool(), &repository.repository_id)
                .await?;
        let mut page: u32 = 1;
        let mut seen_ids: HashSet<String> = HashSet::new();
        let mut completed_last_page: Option<u32> = None;

        while page <= max_pages {
            // Read-only prefetch: the stored page ETag drives If-None-Match,
            // and the stored page cursor decides whether a 304 is a valid
            // confirmation. No PR/page state is written during this phase.
            let stored_state = store
                .get_page_state(&repository.repository_id, page)
                .await?;
            let stored_etag = stored_state.as_ref().and_then(|state| state.etag.clone());
            let outcome = fetch_with_bounded_retries(
                api,
                &access_token,
                repository,
                page,
                stored_etag.as_deref(),
                policy,
            )
            .await;
            let fetch = match outcome {
                FetchOutcome::Fetch(fetch) => *fetch,
                FetchOutcome::Unauthorized => {
                    auth.handle_api_unauthorized(now).await?;
                    unauthorized = true;
                    let reason = authorization_revoked_reason();
                    coverages.push(failed_page_coverage(repository, page, reason.clone()));
                    for remaining in &selected[index + 1..] {
                        coverages.push(failed_page_coverage(remaining, 1, reason.clone()));
                    }
                    break 'repos;
                }
                FetchOutcome::Failed(error) => {
                    let reason = fetch_error_reason(&error);
                    if error.kind == GitHubPullRequestFetchErrorKind::RateLimited {
                        // A rate limit applies to the token, not one repo: stop
                        // issuing requests and report every not-yet-covered
                        // repository's first page with the same retry hint.
                        coverages.push(failed_page_coverage(repository, page, reason.clone()));
                        for remaining in &selected[index + 1..] {
                            coverages.push(failed_page_coverage(remaining, 1, reason.clone()));
                        }
                        break 'repos;
                    }
                    coverages.push(failed_page_coverage(repository, page, reason));
                    // Permission/not-found/network/server/protocol failures stop
                    // only this repository; the next selected repository is
                    // still attempted.
                    break;
                }
            };

            if fetch.not_modified {
                let Some(state) = stored_state else {
                    coverages.push(failed_page_coverage(
                        repository,
                        page,
                        cursor_missing_reason(),
                    ));
                    break;
                };
                coverages.push(refreshed_page_coverage(repository, page, now));
                let has_next = state.has_next;
                let membership_ids = state.pull_request_ids.clone();
                planned_writes.push(PlannedPageWrite::Confirm {
                    repository_id: repository.repository_id.clone(),
                    page,
                    etag: fetch.etag,
                    state,
                });
                for pull_request_id in membership_ids {
                    seen_ids.insert(pull_request_id);
                }
                if has_next {
                    if page >= max_pages {
                        coverages.push(failed_page_coverage(
                            repository,
                            page + 1,
                            pagination_limit_reason(max_pages),
                        ));
                        break;
                    }
                    page += 1;
                    continue;
                }
                completed_last_page = Some(page);
                break;
            }

            // 200: the returned items replace this page's membership and become
            // the planned snapshot upserts.
            for item in &fetch.items {
                seen_ids.insert(item.pull_request_id.clone());
            }
            let has_next = fetch.has_next;
            coverages.push(refreshed_page_coverage(repository, page, now));
            // Derive from the old snapshot and the pre-batch baseline before
            // the items are moved into the planned page write. Only a 200 page
            // carries new observations; 304 and failure branches never derive.
            for item in &fetch.items {
                let key = (
                    repository.repository_id.clone(),
                    item.pull_request_id.clone(),
                );
                if !derived_pull_requests.insert(key.clone()) {
                    continue;
                }
                let events = github_activity::derive_pull_request_events(
                    existing.get(&key),
                    item,
                    &repository.repository_id,
                    &repository.full_name,
                    baseline,
                    now,
                );
                for event in events {
                    if planned_event_keys.insert(event.dedupe_key.clone()) {
                        planned_events.push(event);
                    }
                }
            }
            planned_writes.push(PlannedPageWrite::Snapshot {
                repository_id: repository.repository_id.clone(),
                page,
                etag: fetch.etag,
                items: fetch.items,
                has_next,
            });
            if has_next {
                if page >= max_pages {
                    coverages.push(failed_page_coverage(
                        repository,
                        page + 1,
                        pagination_limit_reason(max_pages),
                    ));
                    break;
                }
                page += 1;
                continue;
            }
            completed_last_page = Some(page);
            break;
        }

        if let Some(last_page) = completed_last_page {
            completed.push(CompletedRepository {
                repository_id: repository.repository_id.clone(),
                last_page,
                seen_ids,
            });
        }
    }

    let refreshed_pages = coverages
        .iter()
        .filter(|coverage| coverage.refreshed)
        .count();
    let failed_pages = coverages.len() - refreshed_pages;
    let result = if refreshed_pages == coverages.len() {
        SyncResult::Succeeded
    } else if refreshed_pages == 0 {
        SyncResult::Failed
    } else {
        SyncResult::Partial
    };
    let error = if result == SyncResult::Failed {
        coverages
            .iter()
            .find_map(|entry| entry.reason.clone())
            .or_else(|| Some(sync_failed_fallback_reason()))
    } else {
        None
    };
    let sync = NewSyncRecord {
        source_id: GITHUB_SOURCE_ID.to_string(),
        started_at: now,
        finished_at: now,
        result,
        error,
        coverage: coverages,
    };

    // One transaction applies every successful page snapshot/confirmation, its
    // page cursor, missing markers/pruning for completely successful repos, the
    // Source SyncRecord with all coverage rows and any AVAILABLE health update.
    // A failure anywhere rolls all of it back.
    let mut transaction = database.pool().begin().await?;
    let sync_id = insert_sync_in(&mut transaction, &sync).await?;
    for write in &planned_writes {
        match write {
            PlannedPageWrite::Snapshot {
                repository_id,
                page,
                etag,
                items,
                has_next,
            } => {
                GitHubPullRequestStore::apply_snapshot_page_in(
                    &mut transaction,
                    &sync_id,
                    repository_id,
                    *page,
                    etag.as_deref(),
                    items,
                    *has_next,
                    now,
                )
                .await?;
            }
            PlannedPageWrite::Confirm {
                repository_id,
                page,
                etag,
                state,
            } => {
                GitHubPullRequestStore::confirm_page_in(
                    &mut transaction,
                    &sync_id,
                    repository_id,
                    *page,
                    etag.as_deref(),
                    state,
                    now,
                )
                .await?;
            }
        }
    }
    for repository in &completed {
        GitHubPullRequestStore::mark_missing_in(
            &mut transaction,
            &repository.repository_id,
            &repository.seen_ids,
            now,
        )
        .await?;
        GitHubPullRequestStore::prune_pages_after_in(
            &mut transaction,
            &repository.repository_id,
            repository.last_page,
        )
        .await?;
    }
    github_activity::insert_events_in(&mut transaction, &planned_events, now).await?;
    for repository in &completed {
        github_activity::record_pull_request_baseline_in(
            &mut transaction,
            &repository.repository_id,
            now,
        )
        .await?;
    }
    if refreshed_pages > 0 && !unauthorized {
        // `handle_api_unauthorized` already set PERMISSION_DENIED for this
        // batch; never overwrite it with AVAILABLE just because an earlier
        // page refreshed before the 401.
        record_health_in(
            &mut transaction,
            GITHUB_SOURCE_ID,
            SourceHealthStatus::Available,
            None,
            now,
            now,
        )
        .await?;
    }
    transaction.commit().await?;

    if unauthorized {
        return Err(ProjectError::new(
            "github-authorization-revoked",
            authorization_revoked_message(),
        ));
    }

    Ok(GitHubPullRequestSyncOutcome {
        source: get_source(database, GITHUB_SOURCE_ID, now).await?,
        view: list_github_pull_requests(database, now).await?,
        refreshed_pages,
        failed_pages,
    })
}
