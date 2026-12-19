//! GitHub repository snapshot sync coordinator and read views.
//!
//! Only the explicit, currently schedulable selection from
//! `github_sync::active_sync_repositories` is ever fetched. Each selected
//! repository becomes one `github_repo:<id>` coverage scope in a single GitHub
//! Source SyncRecord. A failed or identity-mismatched fetch never overwrites
//! the previously stored snapshot, ETag or confirmation. Request failures are
//! SyncResult/Coverage only; only an API 401 triggers the existing auth
//! revocation state machine. No ActivityEvent is written here.

use std::collections::HashMap;
use std::time::Duration;

use serde::Serialize;

use crate::database::Database;
use crate::domain::ProjectError;
use crate::github_auth::GitHubAuthService;
use crate::github_repo_api::{
    GitHubRepoApi, GitHubRepoFetch, GitHubRepoFetchError, GitHubRepoFetchErrorKind,
    GitHubRepoSnapshot,
};
use crate::github_repo_repository::{
    mark_confirmed_in, save_snapshot_in, GitHubRepoRecord, GitHubRepoStore,
};
use crate::github_sync;
use crate::github_sync_repository::GitHubSyncRepository;
use crate::source_repository::{
    insert_sync_in, record_health_in, NewCoverage, NewSyncRecord, SourceRepository,
};
use crate::sources::{
    evaluate_freshness, get_source, DataFreshness, SourceHealthStatus, SourceReason, SourceView,
    SyncCoverageView, SyncResult, GITHUB_SOURCE_ID, GITHUB_TTL_MS,
};

pub fn repo_scope_key(repository_id: &str) -> String {
    format!("github_repo:{repository_id}")
}

pub fn repo_scope_label(full_name: &str) -> String {
    format!("GitHub 仓库 · {full_name}")
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitHubRepoSyncPolicy {
    pub max_attempts: u32,
    pub retry_backoff_ms: u64,
}

impl Default for GitHubRepoSyncPolicy {
    fn default() -> Self {
        Self {
            max_attempts: 2,
            retry_backoff_ms: 300,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubRepoView {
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
    pub first_seen_at: i64,
    pub last_synced_at: i64,
    pub last_confirmed_at: i64,
    pub freshness: DataFreshness,
    pub last_sync_result: Option<SyncResult>,
    pub last_sync_error: Option<SourceReason>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubRepoSyncOutcome {
    pub source: SourceView,
    pub repos: Vec<GitHubRepoView>,
    pub refreshed: usize,
    pub failed: usize,
}

fn build_repo_view(
    record: &GitHubRepoRecord,
    latest_coverages: &HashMap<String, SyncCoverageView>,
    now: i64,
) -> GitHubRepoView {
    let latest_coverage = latest_coverages.get(&repo_scope_key(&record.repository_id));
    let last_sync_result = latest_coverage.map(|coverage| {
        if coverage.refreshed {
            SyncResult::Succeeded
        } else {
            SyncResult::Failed
        }
    });
    let last_sync_error = latest_coverage
        .filter(|coverage| !coverage.refreshed)
        .and_then(|coverage| coverage.reason.clone());
    GitHubRepoView {
        repository_id: record.repository_id.clone(),
        installation_id: record.installation_id.clone(),
        owner_login: record.owner_login.clone(),
        name: record.name.clone(),
        full_name: record.full_name.clone(),
        html_url: record.html_url.clone(),
        description: record.description.clone(),
        private: record.private,
        fork: record.fork,
        archived: record.archived,
        visibility: record.visibility.clone(),
        default_branch: record.default_branch.clone(),
        source_created_at: record.source_created_at,
        source_updated_at: record.source_updated_at,
        source_pushed_at: record.source_pushed_at,
        first_seen_at: record.first_seen_at,
        last_synced_at: record.last_synced_at,
        last_confirmed_at: record.last_confirmed_at,
        freshness: evaluate_freshness(now, Some(record.last_confirmed_at), GITHUB_TTL_MS),
        last_sync_result,
        last_sync_error,
    }
}

async fn latest_github_coverages(
    database: &Database,
) -> Result<HashMap<String, SyncCoverageView>, ProjectError> {
    Ok(SourceRepository::new(database.pool())
        .latest_scope_coverages(GITHUB_SOURCE_ID)
        .await?)
}

fn repo_not_found() -> ProjectError {
    ProjectError::new("github-repo-not-found", "找不到这个已同步的 GitHub 仓库。")
}

/// Local-only repository list. Freshness is evaluated against the injected
/// clock; per-repo sync diagnostics come from that repo's most recent coverage
/// in the GitHub Source history (coverage-less auth records are skipped).
pub async fn list_github_repos(
    database: &Database,
    now: i64,
) -> Result<Vec<GitHubRepoView>, ProjectError> {
    let records = GitHubRepoStore::new(database.pool()).list().await?;
    let latest_coverages = latest_github_coverages(database).await?;
    Ok(records
        .iter()
        .map(|record| build_repo_view(record, &latest_coverages, now))
        .collect())
}

pub async fn get_github_repo(
    database: &Database,
    repository_id: &str,
    now: i64,
) -> Result<GitHubRepoView, ProjectError> {
    let Some(record) = GitHubRepoStore::new(database.pool())
        .get(repository_id)
        .await?
    else {
        return Err(repo_not_found());
    };
    let latest_coverages = latest_github_coverages(database).await?;
    Ok(build_repo_view(&record, &latest_coverages, now))
}

fn authorization_revoked_reason() -> SourceReason {
    SourceReason::new(
        "github-authorization-revoked",
        "GitHub 授权已失效，请重新授权。",
    )
}

fn identity_mismatch_reason() -> SourceReason {
    SourceReason::new(
        "github-repo-identity-mismatch",
        "GitHub 返回的仓库身份与已选仓库不一致，已保留上次快照。",
    )
}

fn snapshot_missing_reason() -> SourceReason {
    SourceReason::new(
        "github-repo-snapshot-missing",
        "GitHub 返回 304，但本机没有这个仓库的已保存快照，请稍后重试。",
    )
}

fn sync_failed_fallback_reason() -> SourceReason {
    SourceReason::new(
        "github-repo-sync-failed",
        "本次没有成功刷新任何 GitHub 仓库。",
    )
}

fn fetch_error_reason(error: &GitHubRepoFetchError) -> SourceReason {
    match error.kind {
        GitHubRepoFetchErrorKind::Unauthorized => authorization_revoked_reason(),
        GitHubRepoFetchErrorKind::PermissionDenied => SourceReason::new(
            "github-permission-denied",
            "GitHub 拒绝访问这个仓库：权限不足，请检查 App 安装与仓库访问权限后重试。",
        ),
        GitHubRepoFetchErrorKind::RateLimited => match error.retry_after_seconds {
            Some(seconds) => SourceReason::new(
                "github-rate-limited",
                format!("GitHub 请求被限流，请在 {seconds} 秒后重试。"),
            ),
            None => SourceReason::new("github-rate-limited", "GitHub 请求被限流，请稍后重试。"),
        },
        GitHubRepoFetchErrorKind::NotFound => SourceReason::new(
            "github-repository-not-found",
            "找不到这个 GitHub 仓库：可能已删除，或当前 App 安装无权访问。",
        ),
        GitHubRepoFetchErrorKind::Network => {
            SourceReason::new("github-network-error", "GitHub 网络请求失败，请稍后重试。")
        }
        GitHubRepoFetchErrorKind::Server => {
            SourceReason::new("github-server-error", "GitHub 服务暂时不可用，请稍后重试。")
        }
        GitHubRepoFetchErrorKind::Protocol => {
            SourceReason::new("github-protocol-error", "GitHub 返回了无法识别的仓库响应。")
        }
    }
}

fn is_transient(kind: GitHubRepoFetchErrorKind) -> bool {
    matches!(
        kind,
        GitHubRepoFetchErrorKind::Network | GitHubRepoFetchErrorKind::Server
    )
}

fn refreshed_coverage(repository: &GitHubSyncRepository, now: i64) -> NewCoverage {
    NewCoverage {
        scope_key: repo_scope_key(&repository.repository_id),
        scope_label: repo_scope_label(&repository.full_name),
        refreshed: true,
        confirmed_at: Some(now),
        reason: None,
    }
}

fn failed_coverage(repository: &GitHubSyncRepository, reason: SourceReason) -> NewCoverage {
    NewCoverage {
        scope_key: repo_scope_key(&repository.repository_id),
        scope_label: repo_scope_label(&repository.full_name),
        refreshed: false,
        confirmed_at: None,
        reason: Some(reason),
    }
}

enum FetchOutcome {
    Fetch(Box<GitHubRepoFetch>),
    Unauthorized,
    Failed(GitHubRepoFetchError),
}

async fn fetch_with_bounded_retries(
    api: &dyn GitHubRepoApi,
    access_token: &str,
    repository: &GitHubSyncRepository,
    current_etag: Option<&str>,
    policy: &GitHubRepoSyncPolicy,
) -> FetchOutcome {
    let max_attempts = policy.max_attempts.max(1);
    let mut attempt: u32 = 0;
    loop {
        attempt += 1;
        match api
            .get_repository(
                access_token,
                &repository.owner_login,
                &repository.name,
                current_etag,
            )
            .await
        {
            Ok(fetch) => return FetchOutcome::Fetch(Box::new(fetch)),
            Err(error) if error.kind == GitHubRepoFetchErrorKind::Unauthorized => {
                return FetchOutcome::Unauthorized;
            }
            Err(error) if is_transient(error.kind) && attempt < max_attempts => {
                tokio::time::sleep(Duration::from_millis(policy.retry_backoff_ms)).await;
            }
            Err(error) => return FetchOutcome::Failed(error),
        }
    }
}

/// One repository write the batch applies after every fetch has finished.
/// Nothing here touches the database until the coordinator commits all writes,
/// the Source SyncRecord/coverage and any health update in one short
/// transaction.
enum PlannedRepoWrite {
    Snapshot {
        snapshot: Box<GitHubRepoSnapshot>,
        installation_id: String,
        etag: Option<String>,
    },
    Confirm {
        repository_id: String,
        etag: Option<String>,
    },
}

/// Synchronize every currently active selected repository once. The single
/// GitHub Source SyncRecord contains one coverage scope per selected repo in
/// `active_sync_repositories` order. All fetches (with bounded retries) are
/// collected first without writing repository state; every snapshot,
/// confirmation, selection identity refresh, the SyncRecord with all coverage
/// rows and any AVAILABLE health update then commit together. A database
/// failure anywhere in that transaction leaves every snapshot, ETag and
/// confirmation untouched.
///
/// 401 stops the batch, immediately handles the revoked authorization once and
/// surfaces the revoked-authorization ProjectError after persisting the failed
/// coverage; the AVAILABLE health update is never applied on that path because
/// `handle_api_unauthorized` has already set PERMISSION_DENIED. A token-wide
/// rate limit also stops the batch and reports every remaining scope as
/// rate limited. Every other per-repo failure is reported in the
/// outcome/coverage.
pub async fn sync_selected_github_repos(
    database: &Database,
    auth: &GitHubAuthService<'_>,
    api: &dyn GitHubRepoApi,
    now: i64,
    policy: &GitHubRepoSyncPolicy,
) -> Result<GitHubRepoSyncOutcome, ProjectError> {
    let selected = github_sync::active_sync_repositories(database, now).await?;
    if selected.is_empty() {
        return Err(ProjectError::new(
            "github-no-active-repositories",
            "没有可同步的 GitHub 仓库：请先在 Settings 选择仓库，并确认 GitHub 已连接且来源已启用。",
        ));
    }

    let access_token = auth.ensure_access_token(now).await?;
    let store = GitHubRepoStore::new(database.pool());
    let mut coverages: Vec<NewCoverage> = Vec::with_capacity(selected.len());
    let mut planned_writes: Vec<PlannedRepoWrite> = Vec::new();
    let mut refreshed: usize = 0;
    let mut unauthorized = false;

    for (index, repository) in selected.iter().enumerate() {
        // Read-only prefetch: the stored ETag drives If-None-Match, and the
        // existence of a stored snapshot decides whether a 304 is a valid
        // confirmation. No repository state is written during this phase.
        let current = store.get(&repository.repository_id).await?;
        let current_etag = current.as_ref().and_then(|record| record.etag.clone());
        let outcome = fetch_with_bounded_retries(
            api,
            &access_token,
            repository,
            current_etag.as_deref(),
            policy,
        )
        .await;
        let fetch = match outcome {
            FetchOutcome::Fetch(fetch) => *fetch,
            FetchOutcome::Unauthorized => {
                auth.handle_api_unauthorized(now).await?;
                unauthorized = true;
                let reason = authorization_revoked_reason();
                for remaining in &selected[index..] {
                    coverages.push(failed_coverage(remaining, reason.clone()));
                }
                break;
            }
            FetchOutcome::Failed(error) => {
                let reason = fetch_error_reason(&error);
                if error.kind == GitHubRepoFetchErrorKind::RateLimited {
                    // The rate limit applies to the token, not to one
                    // repository: stop issuing requests and report every
                    // not-yet-covered scope as rate limited with the same
                    // retry hint.
                    for remaining in &selected[index..] {
                        coverages.push(failed_coverage(remaining, reason.clone()));
                    }
                    break;
                }
                coverages.push(failed_coverage(repository, reason));
                continue;
            }
        };

        if fetch.not_modified {
            if current.is_none() {
                coverages.push(failed_coverage(repository, snapshot_missing_reason()));
                continue;
            }
            planned_writes.push(PlannedRepoWrite::Confirm {
                repository_id: repository.repository_id.clone(),
                etag: fetch.etag,
            });
            refreshed += 1;
            coverages.push(refreshed_coverage(repository, now));
            continue;
        }

        match fetch.snapshot {
            Some(snapshot) if snapshot.repository_id == repository.repository_id => {
                planned_writes.push(PlannedRepoWrite::Snapshot {
                    snapshot: Box::new(snapshot),
                    installation_id: repository.installation_id.clone(),
                    etag: fetch.etag,
                });
                refreshed += 1;
                coverages.push(refreshed_coverage(repository, now));
            }
            Some(_) => {
                coverages.push(failed_coverage(repository, identity_mismatch_reason()));
            }
            None => {
                coverages.push(failed_coverage(
                    repository,
                    fetch_error_reason(&GitHubRepoFetchError::new(
                        GitHubRepoFetchErrorKind::Protocol,
                    )),
                ));
            }
        }
    }

    let failed = coverages.len() - refreshed;
    let result = if refreshed == coverages.len() {
        SyncResult::Succeeded
    } else if refreshed == 0 {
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

    let mut transaction = database.pool().begin().await?;
    for write in &planned_writes {
        match write {
            PlannedRepoWrite::Snapshot {
                snapshot,
                installation_id,
                etag,
            } => {
                save_snapshot_in(
                    &mut transaction,
                    snapshot.as_ref(),
                    installation_id,
                    etag.as_deref(),
                    now,
                )
                .await?;
            }
            PlannedRepoWrite::Confirm {
                repository_id,
                etag,
            } => {
                if !mark_confirmed_in(&mut transaction, repository_id, etag.as_deref(), now).await?
                {
                    // The snapshot vanished between the prefetch and this
                    // write. Abort and roll back the whole batch.
                    return Err(ProjectError::new(
                        "github-repo-snapshot-missing",
                        snapshot_missing_reason().message,
                    ));
                }
            }
        }
    }
    insert_sync_in(&mut transaction, &sync).await?;
    if refreshed > 0 && !unauthorized {
        // `handle_api_unauthorized` already set PERMISSION_DENIED for this
        // batch; never overwrite it with AVAILABLE just because an earlier
        // repository refreshed before the 401.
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
            authorization_revoked_reason().message,
        ));
    }

    Ok(GitHubRepoSyncOutcome {
        source: get_source(database, GITHUB_SOURCE_ID, now).await?,
        repos: list_github_repos(database, now).await?,
        refreshed,
        failed,
    })
}
