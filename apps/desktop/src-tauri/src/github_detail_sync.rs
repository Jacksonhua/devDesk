//! Read-only detail enrichment for already-synced Issue and Pull Request
//! snapshots.
//!
//! This pass is deliberately separate from the page-list transactions in
//! `github_issue` / `github_pull_request`: base page snapshots and their
//! coverage/health semantics remain untouched. Every detail area is fetched
//! independently, stored in `github_detail_cache`, and a failed area records a
//! real reason while keeping the previous data JSON. A missing CI permission
//! only fails the CHECKS area; the other areas still refresh.

use std::future::Future;

use serde::Serialize;

use crate::database::Database;
use crate::domain::ProjectError;
use crate::github_auth::GitHubAuthService;
use crate::github_detail_api::{
    GitHubDetailFetchError, GitHubDetailFetchErrorKind, GitHubDetailPage, GitHubIssueDetailApi,
    GitHubPullRequestDetailApi,
};
use crate::github_detail_store::{
    record_failure, record_success, update_pull_request_mergeable, AREA_CHECKS, AREA_COMMENTS,
    AREA_COMMITS, AREA_FILES, AREA_MERGEABLE, AREA_REVIEWS, AREA_REVIEW_COMMENTS, SUBJECT_ISSUE,
    SUBJECT_PR,
};
use crate::github_detail_types::GitHubPullRequestCheck;
use crate::github_issue_repository::GitHubIssueStore;
use crate::github_pull_request_repository::GitHubPullRequestStore;
use crate::github_sync::active_sync_repositories;
use crate::github_sync_repository::GitHubSyncRepository;
use crate::sources::{SourceReason, SyncResult};

const MAX_DETAIL_PAGES: u32 = 20;

#[derive(Debug)]
struct DetailFailure {
    reason: SourceReason,
    kind: Option<GitHubDetailFetchErrorKind>,
}

fn area_label(area: &str) -> &'static str {
    match area {
        AREA_COMMENTS => "评论",
        AREA_REVIEWS => "Review",
        AREA_REVIEW_COMMENTS => "Review 评论",
        AREA_COMMITS => "Commits",
        AREA_FILES => "Files Changed",
        AREA_CHECKS => "CI Checks",
        AREA_MERGEABLE => "Mergeable",
        _ => "详情",
    }
}

fn detail_error_reason(area: &str, error: &GitHubDetailFetchError) -> SourceReason {
    match error.kind {
        GitHubDetailFetchErrorKind::Unauthorized => SourceReason::new(
            "github-authorization-revoked",
            "GitHub 授权已失效，请重新授权后再同步。",
        ),
        GitHubDetailFetchErrorKind::RateLimited => SourceReason::new(
            "github-rate-limited",
            match error.retry_after_seconds {
                Some(seconds) => format!("GitHub 请求被限流，请在 {seconds} 秒后重试。"),
                None => "GitHub 请求被限流，请稍后重试。".to_string(),
            },
        ),
        GitHubDetailFetchErrorKind::PermissionDenied if area == AREA_CHECKS => SourceReason::new(
            "github-ci-permission-denied",
            "读取 CI 状态需要 GitHub App 的 Checks: Read 与 Commit statuses: Read 只读权限；请让 GitHub App 所有者补充权限并重新批准后重试。",
        ),
        GitHubDetailFetchErrorKind::PermissionDenied => SourceReason::new(
            "github-detail-permission-denied",
            format!(
                "GitHub 拒绝读取{}：权限不足，请检查 GitHub App 的只读权限、安装范围与仓库访问权限后重试。",
                area_label(area)
            ),
        ),
        GitHubDetailFetchErrorKind::NotFound => SourceReason::new(
            "github-detail-not-found",
            format!(
                "找不到这个 GitHub 对象，无法读取{}；可能已删除，或当前 App 安装无权访问。",
                area_label(area)
            ),
        ),
        GitHubDetailFetchErrorKind::Network => SourceReason::new(
            "github-network-error",
            format!("读取{}时 GitHub 网络请求失败，请稍后重试。", area_label(area)),
        ),
        GitHubDetailFetchErrorKind::Server => SourceReason::new(
            "github-server-error",
            format!("GitHub 服务暂时不可用，读取{}失败，请稍后重试。", area_label(area)),
        ),
        GitHubDetailFetchErrorKind::Protocol => SourceReason::new(
            "github-detail-protocol-error",
            format!("GitHub 返回了无法识别的{}响应，已保留上次成功快照。", area_label(area)),
        ),
    }
}

fn failure_from_fetch(area: &str, error: GitHubDetailFetchError) -> DetailFailure {
    let fatal_kind = match error.kind {
        GitHubDetailFetchErrorKind::Unauthorized | GitHubDetailFetchErrorKind::RateLimited => {
            Some(error.kind)
        }
        _ => None,
    };
    DetailFailure {
        reason: detail_error_reason(area, &error),
        kind: fatal_kind,
    }
}

async fn collect_pages<T, F, Fut>(area: &str, mut fetch: F) -> Result<Vec<T>, DetailFailure>
where
    F: FnMut(u32) -> Fut,
    Fut: Future<Output = Result<GitHubDetailPage<T>, GitHubDetailFetchError>>,
{
    let mut items = Vec::new();
    let mut page = 1;
    loop {
        match fetch(page).await {
            Ok(fetched) => {
                items.extend(fetched.items);
                if !fetched.has_next {
                    return Ok(items);
                }
                if page >= MAX_DETAIL_PAGES {
                    return Err(DetailFailure {
                        reason: SourceReason::new(
                            "github-detail-pagination-limit",
                            format!(
                                "{} 超过单次详情同步的分页上限（{MAX_DETAIL_PAGES} 页），已保留上次成功快照。",
                                area_label(area)
                            ),
                        ),
                        kind: None,
                    });
                }
                page += 1;
            }
            Err(error) => return Err(failure_from_fetch(area, error)),
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn record_failure_and_stop(
    database: &Database,
    auth: &GitHubAuthService<'_>,
    subject_type: &str,
    repository_id: &str,
    subject_id: &str,
    area: &str,
    failure: DetailFailure,
    now: i64,
) -> Result<(), ProjectError> {
    record_failure(
        database.pool(),
        subject_type,
        repository_id,
        subject_id,
        area,
        SyncResult::Failed,
        &failure.reason,
        now,
    )
    .await?;
    match failure.kind {
        Some(GitHubDetailFetchErrorKind::Unauthorized) => {
            auth.handle_api_unauthorized(now).await?;
            Err(ProjectError::new(
                "github-authorization-revoked",
                failure.reason.message,
            ))
        }
        Some(GitHubDetailFetchErrorKind::RateLimited) => Err(ProjectError::new(
            "github-rate-limited",
            failure.reason.message,
        )),
        _ => Ok(()),
    }
}

#[allow(clippy::too_many_arguments)]
async fn persist_list_area<T: Serialize>(
    database: &Database,
    auth: &GitHubAuthService<'_>,
    subject_type: &str,
    repository_id: &str,
    subject_id: &str,
    area: &str,
    result: Result<Vec<T>, DetailFailure>,
    now: i64,
) -> Result<(), ProjectError> {
    match result {
        Ok(items) => {
            let json = serde_json::to_string(&items).map_err(|_| {
                ProjectError::new("github-detail-encode-failed", "无法保存 GitHub 详情快照。")
            })?;
            record_success(
                database.pool(),
                subject_type,
                repository_id,
                subject_id,
                area,
                Some(&json),
                now,
            )
            .await?;
            Ok(())
        }
        Err(failure) => {
            record_failure_and_stop(
                database,
                auth,
                subject_type,
                repository_id,
                subject_id,
                area,
                failure,
                now,
            )
            .await
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn record_fetch_failure(
    database: &Database,
    auth: &GitHubAuthService<'_>,
    subject_type: &str,
    repository_id: &str,
    subject_id: &str,
    area: &str,
    error: GitHubDetailFetchError,
    now: i64,
) -> Result<(), ProjectError> {
    let failure = failure_from_fetch(area, error);
    if failure.kind.is_some() {
        return record_failure_and_stop(
            database,
            auth,
            subject_type,
            repository_id,
            subject_id,
            area,
            failure,
            now,
        )
        .await;
    }
    record_failure(
        database.pool(),
        subject_type,
        repository_id,
        subject_id,
        area,
        SyncResult::Failed,
        &failure.reason,
        now,
    )
    .await?;
    Ok(())
}

/// Enrich all currently synced (non-missing) Pull Requests in the explicit
/// selection with reviews, conversation comments, review comments, commits,
/// files, mergeability and CI status. Returns Err only for a fatal batch stop
/// (database error, revoked authorization, rate limit); ordinary per-area
/// failures are written to the detail cache and do not discard other areas.
pub async fn sync_selected_github_pull_request_details(
    database: &Database,
    auth: &GitHubAuthService<'_>,
    api: &dyn GitHubPullRequestDetailApi,
    now: i64,
) -> Result<(), ProjectError> {
    let selected = active_sync_repositories(database, now).await?;
    if selected.is_empty() {
        return Ok(());
    }
    let access_token = auth.ensure_access_token(now).await?;
    let repos_by_id: std::collections::HashMap<&str, &GitHubSyncRepository> = selected
        .iter()
        .map(|repository| (repository.repository_id.as_str(), repository))
        .collect();
    let mut items = GitHubPullRequestStore::new(database.pool())
        .list_with_repository()
        .await?
        .into_iter()
        .filter(|(record, _)| record.missing_at.is_none())
        .filter_map(|(record, _)| {
            repos_by_id
                .get(record.repository_id.as_str())
                .map(|repository| ((*repository).clone(), record))
        })
        .collect::<Vec<_>>();
    // Newest updated PRs first: if the token hits a rate limit, the most
    // relevant snapshots are the ones already refreshed.
    items.sort_by(|(_, a), (_, b)| {
        b.source_updated_at
            .unwrap_or(i64::MIN)
            .cmp(&a.source_updated_at.unwrap_or(i64::MIN))
            .then_with(|| a.repository_id.cmp(&b.repository_id))
            .then_with(|| a.number.cmp(&b.number))
    });

    for (repository, record) in &items {
        let owner = repository.owner_login.as_str();
        let name = repository.name.as_str();
        let number = record.number;
        let subject_id = record.pull_request_id.as_str();

        // 1) Single PR: reliable mergeable + head sha for check endpoints.
        let mut head_sha: Option<String> = None;
        match api
            .get_pull_request(&access_token, owner, name, number)
            .await
        {
            Ok(snapshot) => {
                head_sha = snapshot.head_sha;
                update_pull_request_mergeable(
                    database.pool(),
                    &repository.repository_id,
                    subject_id,
                    snapshot.mergeable,
                )
                .await?;
                record_success(
                    database.pool(),
                    SUBJECT_PR,
                    &repository.repository_id,
                    subject_id,
                    AREA_MERGEABLE,
                    None,
                    now,
                )
                .await?;
            }
            Err(error) => {
                record_fetch_failure(
                    database,
                    auth,
                    SUBJECT_PR,
                    &repository.repository_id,
                    subject_id,
                    AREA_MERGEABLE,
                    error,
                    now,
                )
                .await?;
            }
        }

        let reviews = collect_pages(AREA_REVIEWS, |page| {
            api.list_reviews(&access_token, owner, name, number, page)
        })
        .await;
        persist_list_area(
            database,
            auth,
            SUBJECT_PR,
            &repository.repository_id,
            subject_id,
            AREA_REVIEWS,
            reviews,
            now,
        )
        .await?;

        let comments = collect_pages(AREA_COMMENTS, |page| {
            api.list_conversation_comments(&access_token, owner, name, number, page)
        })
        .await;
        persist_list_area(
            database,
            auth,
            SUBJECT_PR,
            &repository.repository_id,
            subject_id,
            AREA_COMMENTS,
            comments,
            now,
        )
        .await?;

        let review_comments = collect_pages(AREA_REVIEW_COMMENTS, |page| {
            api.list_review_comments(&access_token, owner, name, number, page)
        })
        .await;
        persist_list_area(
            database,
            auth,
            SUBJECT_PR,
            &repository.repository_id,
            subject_id,
            AREA_REVIEW_COMMENTS,
            review_comments,
            now,
        )
        .await?;

        let commits = collect_pages(AREA_COMMITS, |page| {
            api.list_commits(&access_token, owner, name, number, page)
        })
        .await;
        persist_list_area(
            database,
            auth,
            SUBJECT_PR,
            &repository.repository_id,
            subject_id,
            AREA_COMMITS,
            commits,
            now,
        )
        .await?;

        let files = collect_pages(AREA_FILES, |page| {
            api.list_files(&access_token, owner, name, number, page)
        })
        .await;
        persist_list_area(
            database,
            auth,
            SUBJECT_PR,
            &repository.repository_id,
            subject_id,
            AREA_FILES,
            files,
            now,
        )
        .await?;

        let Some(head_sha) = head_sha.filter(|sha| !sha.trim().is_empty()) else {
            let reason = SourceReason::new(
                "github-pr-head-sha-missing",
                "无法取得该 Pull Request 的 head commit；已保留原有 CI 快照。",
            );
            record_failure(
                database.pool(),
                SUBJECT_PR,
                &repository.repository_id,
                subject_id,
                AREA_CHECKS,
                SyncResult::Failed,
                &reason,
                now,
            )
            .await?;
            continue;
        };

        let check_runs = collect_pages(AREA_CHECKS, |page| {
            api.list_check_runs(&access_token, owner, name, &head_sha, page)
        })
        .await;
        let combined_status: Result<Vec<GitHubPullRequestCheck>, GitHubDetailFetchError> = api
            .get_commit_status(&access_token, owner, name, &head_sha)
            .await;
        let checks: Result<Vec<GitHubPullRequestCheck>, DetailFailure> =
            match (check_runs, combined_status) {
                (Ok(mut runs), Ok(statuses)) => {
                    runs.extend(statuses);
                    Ok(runs)
                }
                (Ok(_), Err(error)) => Err(failure_from_fetch(AREA_CHECKS, error)),
                (Err(failure), _) => Err(failure),
            };
        persist_list_area(
            database,
            auth,
            SUBJECT_PR,
            &repository.repository_id,
            subject_id,
            AREA_CHECKS,
            checks,
            now,
        )
        .await?;
    }
    Ok(())
}

/// Enrich all currently synced (non-missing) Issues in the explicit selection
/// with their conversation comments.
pub async fn sync_selected_github_issue_details(
    database: &Database,
    auth: &GitHubAuthService<'_>,
    api: &dyn GitHubIssueDetailApi,
    now: i64,
) -> Result<(), ProjectError> {
    let selected = active_sync_repositories(database, now).await?;
    if selected.is_empty() {
        return Ok(());
    }
    let access_token = auth.ensure_access_token(now).await?;
    let repos_by_id: std::collections::HashMap<&str, &GitHubSyncRepository> = selected
        .iter()
        .map(|repository| (repository.repository_id.as_str(), repository))
        .collect();
    let mut items = GitHubIssueStore::new(database.pool())
        .list_with_repository()
        .await?
        .into_iter()
        .filter(|(record, _)| record.missing_at.is_none())
        .filter_map(|(record, _)| {
            repos_by_id
                .get(record.repository_id.as_str())
                .map(|repository| ((*repository).clone(), record))
        })
        .collect::<Vec<_>>();
    items.sort_by(|(_, a), (_, b)| {
        b.source_updated_at
            .unwrap_or(i64::MIN)
            .cmp(&a.source_updated_at.unwrap_or(i64::MIN))
            .then_with(|| a.repository_id.cmp(&b.repository_id))
            .then_with(|| a.number.cmp(&b.number))
    });

    for (repository, record) in &items {
        let result = collect_pages(AREA_COMMENTS, |page| {
            api.list_comments(
                &access_token,
                &repository.owner_login,
                &repository.name,
                record.number,
                page,
            )
        })
        .await;
        persist_list_area(
            database,
            auth,
            SUBJECT_ISSUE,
            &repository.repository_id,
            &record.issue_id,
            AREA_COMMENTS,
            result,
            now,
        )
        .await?;
    }
    Ok(())
}
