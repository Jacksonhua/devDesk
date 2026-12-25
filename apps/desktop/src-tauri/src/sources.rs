//! Source runtime state for the first slice: Project Scanner and Git.
//!
//! A Source is the single owner of one collector identity's enabled flag, last
//! known health, sync history, coverage and freshness inputs. Collectors read
//! and normalize; the functions here validate and persist the results through
//! `SourceRepository`. A request failure only becomes a SyncResult: it never
//! rewrites health or immediately changes freshness.

use std::collections::HashMap;
use std::fs;
use std::io::ErrorKind;
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::process::Command;

use crate::database::Database;
use crate::domain::{ProjectError, ProjectPathKind, ScanResult};
use crate::git::{canonical_fs_path, hide_console_window};
use crate::git_change::{plan_change, GitChangeObservation};
use crate::git_change_repository::{
    invalidate_all_baselines, invalidate_all_in, invalidate_baseline_in, ApplyGitChangePlanOutcome,
    GitChangeRepository, PlannedGitChange,
};
use crate::git_commit_history::collect_commit_history;
use crate::git_commit_repository::{
    ApplyGitCommitPlanOutcome, GitCommitRepository, PlannedGitPathCommit,
};
use crate::project_repository::ProjectRepository;
use crate::source_repository::{
    insert_sync_in, ActiveGitScope, NewCoverage, NewSyncRecord, SourceRepository, SourceRow,
};

pub const PROJECT_SCANNER_SOURCE_ID: &str = "project_scanner";
pub const GIT_SOURCE_ID: &str = "git";
pub const GITHUB_SOURCE_ID: &str = "github";

const MINUTE_MS: i64 = 60 * 1000;

/// Internal policy declared for one Source identity.
///
/// `refresh_interval_ms` is the minimum elapsed time since the previous
/// confirmation before an automatic refresh is due. `ttl_ms` is a separate
/// freshness threshold used to explain how long the last successful data remains
/// fresh. Neither value is a polling SLA, and the TTL is not derived from the
/// refresh interval. Both are fixed internal defaults in V1; Settings only shows
/// them as read-only facts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SourcePolicy {
    pub refresh_interval_ms: i64,
    pub ttl_ms: i64,
}

/// 0034 calibration result. The rationale and measured workload live in
/// `docs/design/performance-ttl-calibration-0034.md` and COLLECTOR_SPEC §5.
pub const PROJECT_SCANNER_POLICY: SourcePolicy = SourcePolicy {
    refresh_interval_ms: 15 * MINUTE_MS,
    ttl_ms: 30 * MINUTE_MS,
};
pub const GIT_POLICY: SourcePolicy = SourcePolicy {
    refresh_interval_ms: 5 * MINUTE_MS,
    ttl_ms: 15 * MINUTE_MS,
};
pub const GITHUB_POLICY: SourcePolicy = SourcePolicy {
    refresh_interval_ms: 15 * MINUTE_MS,
    ttl_ms: 30 * MINUTE_MS,
};
pub const CODEX_POLICY: SourcePolicy = SourcePolicy {
    refresh_interval_ms: 5 * MINUTE_MS,
    ttl_ms: 15 * MINUTE_MS,
};
pub const OPENCODE_POLICY: SourcePolicy = SourcePolicy {
    refresh_interval_ms: 5 * MINUTE_MS,
    ttl_ms: 15 * MINUTE_MS,
};
pub const CLAUDE_CODE_POLICY: SourcePolicy = SourcePolicy {
    refresh_interval_ms: 5 * MINUTE_MS,
    ttl_ms: 15 * MINUTE_MS,
};
pub const DSH_POLICY: SourcePolicy = SourcePolicy {
    refresh_interval_ms: 5 * MINUTE_MS,
    ttl_ms: 15 * MINUTE_MS,
};

pub const PROJECT_SCANNER_REFRESH_INTERVAL_MS: i64 = PROJECT_SCANNER_POLICY.refresh_interval_ms;
pub const PROJECT_SCANNER_TTL_MS: i64 = PROJECT_SCANNER_POLICY.ttl_ms;
pub const GIT_REFRESH_INTERVAL_MS: i64 = GIT_POLICY.refresh_interval_ms;
pub const GIT_TTL_MS: i64 = GIT_POLICY.ttl_ms;
pub const GITHUB_REFRESH_INTERVAL_MS: i64 = GITHUB_POLICY.refresh_interval_ms;
pub const GITHUB_TTL_MS: i64 = GITHUB_POLICY.ttl_ms;
pub const CODEX_REFRESH_INTERVAL_MS: i64 = CODEX_POLICY.refresh_interval_ms;
pub const CODEX_TTL_MS: i64 = CODEX_POLICY.ttl_ms;
pub const OPENCODE_REFRESH_INTERVAL_MS: i64 = OPENCODE_POLICY.refresh_interval_ms;
pub const OPENCODE_TTL_MS: i64 = OPENCODE_POLICY.ttl_ms;
pub const CLAUDE_CODE_REFRESH_INTERVAL_MS: i64 = CLAUDE_CODE_POLICY.refresh_interval_ms;
pub const CLAUDE_TTL_MS: i64 = CLAUDE_CODE_POLICY.ttl_ms;
pub const DSH_REFRESH_INTERVAL_MS: i64 = DSH_POLICY.refresh_interval_ms;
pub const DSH_TTL_MS: i64 = DSH_POLICY.ttl_ms;

/// Number of recent sync records exposed in a Source view.
pub const SOURCE_HISTORY_LIMIT: i64 = 10;

const GIT_HEALTH_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum SourceType {
    ProjectScanner,
    Git,
    Agent,
    GitHub,
}

impl SourceType {
    pub fn as_db_str(self) -> &'static str {
        match self {
            Self::ProjectScanner => "PROJECT_SCANNER",
            Self::Git => "GIT",
            Self::Agent => "AGENT",
            Self::GitHub => "GITHUB",
        }
    }

    pub fn from_db_str(value: &str) -> Option<Self> {
        match value {
            "PROJECT_SCANNER" => Some(Self::ProjectScanner),
            "GIT" => Some(Self::Git),
            "AGENT" => Some(Self::Agent),
            "GITHUB" => Some(Self::GitHub),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum SourceHealthStatus {
    Available,
    Unavailable,
    PermissionDenied,
    Unsupported,
    Error,
    Unknown,
}

impl SourceHealthStatus {
    pub fn as_db_str(self) -> &'static str {
        match self {
            Self::Available => "AVAILABLE",
            Self::Unavailable => "UNAVAILABLE",
            Self::PermissionDenied => "PERMISSION_DENIED",
            Self::Unsupported => "UNSUPPORTED",
            Self::Error => "ERROR",
            Self::Unknown => "UNKNOWN",
        }
    }

    pub fn from_db_str(value: &str) -> Option<Self> {
        match value {
            "AVAILABLE" => Some(Self::Available),
            "UNAVAILABLE" => Some(Self::Unavailable),
            "PERMISSION_DENIED" => Some(Self::PermissionDenied),
            "UNSUPPORTED" => Some(Self::Unsupported),
            "ERROR" => Some(Self::Error),
            "UNKNOWN" => Some(Self::Unknown),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum DataFreshness {
    Unverified,
    Fresh,
    Stale,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum SyncResult {
    Succeeded,
    Partial,
    Failed,
    Cancelled,
}

impl SyncResult {
    pub fn as_db_str(self) -> &'static str {
        match self {
            Self::Succeeded => "SUCCEEDED",
            Self::Partial => "PARTIAL",
            Self::Failed => "FAILED",
            Self::Cancelled => "CANCELLED",
        }
    }

    pub fn from_db_str(value: &str) -> Option<Self> {
        match value {
            "SUCCEEDED" => Some(Self::Succeeded),
            "PARTIAL" => Some(Self::Partial),
            "FAILED" => Some(Self::Failed),
            "CANCELLED" => Some(Self::Cancelled),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SourceReason {
    pub code: String,
    pub message: String,
}

impl SourceReason {
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceHealthView {
    pub status: SourceHealthStatus,
    pub reason: Option<SourceReason>,
    pub checked_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncCoverageView {
    pub scope_key: String,
    pub scope_label: String,
    pub refreshed: bool,
    pub confirmed_at: Option<i64>,
    pub reason: Option<SourceReason>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncRecordView {
    pub id: String,
    pub source_id: String,
    pub started_at: i64,
    pub finished_at: i64,
    pub result: SyncResult,
    pub error: Option<SourceReason>,
    pub coverage: Vec<SyncCoverageView>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceScopeView {
    pub scope_key: String,
    pub scope_label: String,
    pub last_confirmed_at: Option<i64>,
    pub freshness: DataFreshness,
    pub refreshed_in_latest: bool,
    pub reason: Option<SourceReason>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceView {
    pub id: String,
    pub source_type: SourceType,
    pub provider_key: Option<String>,
    pub display_name: String,
    pub enabled: bool,
    pub health: SourceHealthView,
    pub refresh_interval_ms: i64,
    pub ttl_ms: i64,
    pub freshness: DataFreshness,
    pub last_success_at: Option<i64>,
    pub latest_sync: Option<SyncRecordView>,
    pub history: Vec<SyncRecordView>,
    pub scopes: Vec<SourceScopeView>,
}

/// One scope's observation produced by a Git validation pass.
#[derive(Debug, Clone)]
pub struct GitPathRefreshRecord {
    pub project_id: String,
    pub project_name: String,
    pub path_id: String,
    pub root_path: String,
    pub success: bool,
    pub issue: Option<crate::domain::PathIssue>,
    /// HEAD captured by the validated snapshot (`None` = unborn or failed validation).
    pub observed_head_oid: Option<String>,
    /// Coarse checkout/worktree evidence from the same validated snapshot. `None` on a
    /// failed validation or when the working-tree evidence is inconsistent/incomplete.
    pub change_observation: Option<GitChangeObservation>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProjectScannerConfig {
    last_scan_root: Option<String>,
}

/// Compare the injected current time with the latest successful confirmation.
/// `age == ttl` is still fresh; only an age strictly greater than TTL is stale.
/// A missing confirmation is always UNVERIFIED, even when health is AVAILABLE.
pub fn evaluate_freshness(now: i64, last_success_at: Option<i64>, ttl_ms: i64) -> DataFreshness {
    let Some(confirmed_at) = last_success_at else {
        return DataFreshness::Unverified;
    };
    if now.saturating_sub(confirmed_at) <= ttl_ms {
        DataFreshness::Fresh
    } else {
        DataFreshness::Stale
    }
}

fn reason_from_project_error(error: &ProjectError) -> SourceReason {
    SourceReason::new(error.code.clone(), error.message.clone())
}

fn reason_from_path_issue(issue: &crate::domain::PathIssue) -> SourceReason {
    SourceReason::new(issue.code.clone(), issue.message.clone())
}

fn scanner_last_scan_root(config_json: &str) -> Option<String> {
    serde_json::from_str::<ProjectScannerConfig>(config_json)
        .ok()
        .and_then(|config| config.last_scan_root)
        .map(|root| root.trim().to_string())
        .filter(|root| !root.is_empty())
}

fn scanner_config_json(scan_root: &str) -> String {
    serde_json::to_string(&serde_json::json!({ "lastScanRoot": scan_root }))
        .unwrap_or_else(|_| "{}".to_string())
}

fn git_scope_key(path_id: &str) -> String {
    format!("project_path:{path_id}")
}

fn git_scope_label(scope: &ActiveGitScope) -> String {
    format!("{} · {}", scope.project_name, scope.root_path)
}

fn scanner_scope_key(scan_root: &str) -> String {
    format!("scan_root:{scan_root}")
}

fn scanner_scope_label(scan_root: &str) -> String {
    format!("扫描目录 · {scan_root}")
}

fn source_not_found() -> ProjectError {
    ProjectError::new("source-not-found", "找不到这个来源。")
}

fn source_disabled() -> ProjectError {
    ProjectError::new("source-disabled", "该来源已停用；启用后才能手动刷新。")
}

pub async fn list_sources(database: &Database, now: i64) -> Result<Vec<SourceView>, ProjectError> {
    let repository = SourceRepository::new(database.pool());
    let rows = repository.list_rows().await?;
    let mut views = Vec::with_capacity(rows.len());
    for row in rows {
        views.push(build_source_view(&repository, row, now).await?);
    }
    Ok(views)
}

pub async fn get_source(
    database: &Database,
    source_id: &str,
    now: i64,
) -> Result<SourceView, ProjectError> {
    let repository = SourceRepository::new(database.pool());
    let Some(row) = repository.get_row(source_id).await? else {
        return Err(source_not_found());
    };
    build_source_view(&repository, row, now).await
}

pub async fn set_source_enabled(
    database: &Database,
    source_id: &str,
    enabled: bool,
    now: i64,
) -> Result<SourceView, ProjectError> {
    let repository = SourceRepository::new(database.pool());
    if !repository.set_enabled(source_id, enabled, now).await? {
        return Err(source_not_found());
    }
    get_source(database, source_id, now).await
}

async fn build_source_view(
    repository: &SourceRepository<'_>,
    row: SourceRow,
    now: i64,
) -> Result<SourceView, ProjectError> {
    let history = repository
        .list_history(&row.id, SOURCE_HISTORY_LIMIT)
        .await?;
    let latest_sync = history.first().cloned();
    let confirmations: HashMap<String, i64> = repository
        .scope_confirmations(&row.id)
        .await?
        .into_iter()
        .collect();
    let last_success_at = confirmations.values().copied().max();

    let mut scopes = Vec::new();
    match row.source_type {
        SourceType::Git => {
            for scope in repository.active_git_scopes().await? {
                let key = git_scope_key(&scope.path_id);
                let last_confirmed_at = confirmations.get(&key).copied();
                let latest_coverage = latest_sync.as_ref().and_then(|sync| {
                    sync.coverage
                        .iter()
                        .find(|coverage| coverage.scope_key == key)
                });
                scopes.push(SourceScopeView {
                    scope_key: key,
                    scope_label: git_scope_label(&scope),
                    last_confirmed_at,
                    freshness: evaluate_freshness(now, last_confirmed_at, row.refresh_ttl_ms),
                    refreshed_in_latest: latest_coverage
                        .map(|coverage| coverage.refreshed)
                        .unwrap_or(false),
                    reason: latest_coverage.and_then(|coverage| {
                        if coverage.refreshed {
                            None
                        } else {
                            coverage.reason.clone()
                        }
                    }),
                });
            }
        }
        SourceType::ProjectScanner => {
            if let Some(root) = scanner_last_scan_root(&row.config_json) {
                let key = scanner_scope_key(&root);
                let last_confirmed_at = confirmations.get(&key).copied();
                let latest_coverage = latest_sync.as_ref().and_then(|sync| {
                    sync.coverage
                        .iter()
                        .find(|coverage| coverage.scope_key == key)
                });
                scopes.push(SourceScopeView {
                    scope_key: key,
                    scope_label: scanner_scope_label(&root),
                    last_confirmed_at,
                    freshness: evaluate_freshness(now, last_confirmed_at, row.refresh_ttl_ms),
                    refreshed_in_latest: latest_coverage
                        .map(|coverage| coverage.refreshed)
                        .unwrap_or(false),
                    reason: latest_coverage.and_then(|coverage| {
                        if coverage.refreshed {
                            None
                        } else {
                            coverage.reason.clone()
                        }
                    }),
                });
            }
        }
        SourceType::GitHub => {
            // The GitHub Source's current scopes are exactly the explicitly
            // selected, not-removed repositories. Keying by the external
            // GitHub Repository ID keeps one scope across renames/transfers.
            let active =
                crate::github_sync_repository::GitHubSyncRepositoryStore::new(repository.pool())
                    .list_active()
                    .await?;
            for selected in active {
                let key = crate::github_repo::repo_scope_key(&selected.repository_id);
                let last_confirmed_at = confirmations.get(&key).copied();
                let latest_coverage = latest_sync.as_ref().and_then(|sync| {
                    sync.coverage
                        .iter()
                        .find(|coverage| coverage.scope_key == key)
                });
                scopes.push(SourceScopeView {
                    scope_key: key,
                    scope_label: crate::github_repo::repo_scope_label(&selected.full_name),
                    last_confirmed_at,
                    freshness: evaluate_freshness(now, last_confirmed_at, row.refresh_ttl_ms),
                    refreshed_in_latest: latest_coverage
                        .map(|coverage| coverage.refreshed)
                        .unwrap_or(false),
                    reason: latest_coverage.and_then(|coverage| {
                        if coverage.refreshed {
                            None
                        } else {
                            coverage.reason.clone()
                        }
                    }),
                });
            }
        }
        SourceType::Agent => {
            if let Some(latest) = latest_sync.as_ref() {
                for coverage in &latest.coverage {
                    let last_confirmed_at = confirmations.get(&coverage.scope_key).copied();
                    scopes.push(SourceScopeView {
                        scope_key: coverage.scope_key.clone(),
                        scope_label: coverage.scope_label.clone(),
                        last_confirmed_at,
                        freshness: evaluate_freshness(now, last_confirmed_at, row.refresh_ttl_ms),
                        refreshed_in_latest: coverage.refreshed,
                        reason: if coverage.refreshed {
                            None
                        } else {
                            coverage.reason.clone()
                        },
                    });
                }
            }
        }
    }

    let freshness = overall_freshness(now, &scopes, last_success_at, row.refresh_ttl_ms);
    let health = SourceHealthView {
        status: row.health,
        reason: row.health_reason,
        checked_at: row.health_checked_at,
    };

    Ok(SourceView {
        id: row.id,
        source_type: row.source_type,
        provider_key: row.provider_key,
        display_name: row.display_name,
        enabled: row.enabled,
        health,
        refresh_interval_ms: row.refresh_interval_ms,
        ttl_ms: row.refresh_ttl_ms,
        freshness,
        last_success_at,
        latest_sync: latest_sync.clone(),
        history,
        scopes,
    })
}

/// Source-level freshness is the weakest current coverage scope, so a fresh
/// subset can never hide an unverified or stale scope. With no known scope we
/// fall back to the latest successful confirmation.
fn overall_freshness(
    now: i64,
    scopes: &[SourceScopeView],
    last_success_at: Option<i64>,
    ttl_ms: i64,
) -> DataFreshness {
    if scopes.is_empty() {
        return evaluate_freshness(now, last_success_at, ttl_ms);
    }
    if scopes
        .iter()
        .any(|scope| scope.freshness == DataFreshness::Unverified)
    {
        DataFreshness::Unverified
    } else if scopes
        .iter()
        .any(|scope| scope.freshness == DataFreshness::Stale)
    {
        DataFreshness::Stale
    } else {
        DataFreshness::Fresh
    }
}

async fn check_git_health() -> (SourceHealthStatus, Option<SourceReason>) {
    let mut command = Command::new("git");
    command
        .arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    hide_console_window(&mut command);

    match tokio::time::timeout(GIT_HEALTH_TIMEOUT, command.output()).await {
        Err(_) => (
            SourceHealthStatus::Error,
            Some(SourceReason::new(
                "git-health-timeout",
                "Git 健康检查超时，未确认来源可用。",
            )),
        ),
        Ok(Err(error)) => match error.kind() {
            ErrorKind::NotFound => (
                SourceHealthStatus::Unavailable,
                Some(SourceReason::new(
                    "git-unavailable",
                    "找不到 Git 可执行文件，请确认已安装并已加入 PATH。",
                )),
            ),
            ErrorKind::PermissionDenied => (
                SourceHealthStatus::PermissionDenied,
                Some(SourceReason::new(
                    "permission-denied",
                    "无法执行 Git 健康检查：权限不足。",
                )),
            ),
            _ => (
                SourceHealthStatus::Error,
                Some(SourceReason::new(
                    "git-health-failed",
                    "无法启动 Git 健康检查。",
                )),
            ),
        },
        Ok(Ok(output)) => {
            if output.status.success() {
                (SourceHealthStatus::Available, None)
            } else {
                (
                    SourceHealthStatus::Error,
                    Some(SourceReason::new(
                        "git-health-failed",
                        "Git 版本探测失败，未能确认来源可用。",
                    )),
                )
            }
        }
    }
}

fn scanner_health_from_io(kind: ErrorKind) -> (SourceHealthStatus, Option<SourceReason>) {
    match kind {
        ErrorKind::NotFound => (
            SourceHealthStatus::Unavailable,
            Some(SourceReason::new(
                "scan-root-unavailable",
                "上次扫描的目录不存在或当前不可访问。",
            )),
        ),
        ErrorKind::PermissionDenied => (
            SourceHealthStatus::PermissionDenied,
            Some(SourceReason::new(
                "permission-denied",
                "无法读取上次扫描的目录：权限不足。",
            )),
        ),
        _ => (
            SourceHealthStatus::Error,
            Some(SourceReason::new(
                "scan-root-probe-failed",
                "无法检查上次扫描的目录。",
            )),
        ),
    }
}

fn check_scanner_health(row: &SourceRow) -> (SourceHealthStatus, Option<SourceReason>) {
    let Some(root) = scanner_last_scan_root(&row.config_json) else {
        return (
            SourceHealthStatus::Unknown,
            Some(SourceReason::new(
                "scan-root-not-configured",
                "尚未选择扫描目录；请先在 Projects 扫描一个目录。",
            )),
        );
    };

    let canonical = match canonical_fs_path(Path::new(&root)) {
        Ok(path) => path,
        Err(error) => return scanner_health_from_io(error.kind()),
    };
    match fs::metadata(&canonical) {
        Err(error) => scanner_health_from_io(error.kind()),
        Ok(metadata) if !metadata.is_dir() => (
            SourceHealthStatus::Unavailable,
            Some(SourceReason::new(
                "scan-root-not-directory",
                "上次扫描的路径不是目录。",
            )),
        ),
        Ok(_) => match fs::read_dir(&canonical) {
            Ok(_) => (SourceHealthStatus::Available, None),
            Err(error) => scanner_health_from_io(error.kind()),
        },
    }
}

async fn check_source_health(row: &SourceRow) -> (SourceHealthStatus, Option<SourceReason>) {
    match row.source_type {
        SourceType::Git => check_git_health().await,
        SourceType::ProjectScanner => check_scanner_health(row),
        SourceType::Agent => crate::agents::check_agent_source_health(row.provider_key.as_deref()),
        SourceType::GitHub => (
            SourceHealthStatus::Unsupported,
            Some(SourceReason::new(
                "source-not-implemented",
                "该来源类型的采集尚未接入。",
            )),
        ),
    }
}

/// Refresh one Source: health check first, then collect only when healthy.
/// A health-check failure is persisted as a failed sync with no refreshed
/// coverage; it never deletes earlier confirmations or history.
pub async fn refresh_source(
    database: &Database,
    source_id: &str,
    now: i64,
) -> Result<SourceView, ProjectError> {
    let repository = SourceRepository::new(database.pool());
    let Some(row) = repository.get_row(source_id).await? else {
        return Err(source_not_found());
    };
    if !row.enabled {
        return Err(source_disabled());
    }
    if row.source_type == SourceType::GitHub {
        return Err(ProjectError::new(
            "source-managed-by-github-auth",
            "GitHub 来源的授权与刷新由 GitHub 连接管理。",
        ));
    }

    let (health, health_reason) = check_source_health(&row).await;
    repository
        .record_health(&row.id, health, health_reason.as_ref(), now, now)
        .await?;

    if health != SourceHealthStatus::Available {
        record_unavailable_sync(database, &row, health_reason.as_ref(), now).await?;
        return get_source(database, source_id, now).await;
    }

    match row.source_type {
        SourceType::Git => refresh_git_source(database, now).await?,
        SourceType::ProjectScanner => {
            let Some(root) = scanner_last_scan_root(&row.config_json) else {
                let reason = SourceReason::new(
                    "scan-root-not-configured",
                    "尚未选择扫描目录；请先在 Projects 扫描一个目录。",
                );
                record_unavailable_sync(database, &row, Some(&reason), now).await?;
                return get_source(database, source_id, now).await;
            };
            // records the scanner sync itself and refreshes config + health on success
            crate::projects::scan_directory(database, &root, now).await?;
        }
        SourceType::Agent => {
            crate::agents::refresh_agent_source(database, &row, now).await?;
        }
        SourceType::GitHub => {
            return Err(ProjectError::new(
                "source-unsupported",
                "该来源类型的采集尚未接入。",
            ));
        }
    }

    get_source(database, source_id, now).await
}

async fn refresh_git_source(database: &Database, now: i64) -> Result<(), ProjectError> {
    let projects = ProjectRepository::new(database.pool());
    let project_list = match projects.list_projects().await {
        Ok(projects) => projects,
        Err(error) => {
            // No path completed a comparable observation in this batch. Persist the
            // invalidation first (fail closed); a later retry only re-establishes baselines.
            invalidate_all_baselines(database.pool(), now).await?;
            return Err(error.into());
        }
    };
    let mut records = Vec::new();
    for project in project_list {
        for path in &project.paths {
            if path.kind != ProjectPathKind::Git {
                continue;
            }
            let outcome = match crate::projects::validate_confirmed_path(&projects, path, now).await
            {
                Ok(outcome) => outcome,
                Err(error) => {
                    // Validation aborted before the batch could record this refresh. No
                    // path's comparable baseline may survive an incomplete refresh.
                    invalidate_all_baselines(database.pool(), now).await?;
                    return Err(error);
                }
            };
            records.push(GitPathRefreshRecord {
                project_id: project.id.clone(),
                project_name: project.name.clone(),
                path_id: path.id.clone(),
                root_path: path.root_path.clone(),
                success: outcome.success,
                issue: outcome.issue,
                observed_head_oid: outcome.observed_head_oid,
                change_observation: outcome.change_observation,
            });
        }
    }
    record_git_path_refresh(database, &records, now).await
}

/// A health check failed before collection. Record the failed attempt and show
/// the current known scopes as not refreshed in this run, without touching
/// their earlier successful confirmation timestamps.
async fn record_unavailable_sync(
    database: &Database,
    row: &SourceRow,
    reason: Option<&SourceReason>,
    now: i64,
) -> Result<(), ProjectError> {
    let repository = SourceRepository::new(database.pool());
    if matches!(row.source_type, SourceType::Git) {
        // Persist the invalidation before any fallible coverage query: a failed Git health
        // check already proves no path completed observation. The main transaction below
        // repeats the idempotent invalidation atomically with the failed SyncRecord.
        invalidate_all_baselines(database.pool(), now).await?;
    }
    let synthetic_reason = reason
        .cloned()
        .unwrap_or_else(|| SourceReason::new("source-unavailable", "本次刷新未能确认来源可用。"));
    let mut coverage = Vec::new();
    match row.source_type {
        SourceType::Git => {
            for scope in repository.active_git_scopes().await? {
                coverage.push(NewCoverage {
                    scope_key: git_scope_key(&scope.path_id),
                    scope_label: git_scope_label(&scope),
                    refreshed: false,
                    confirmed_at: None,
                    reason: Some(synthetic_reason.clone()),
                });
            }
        }
        SourceType::ProjectScanner => {
            if let Some(root) = scanner_last_scan_root(&row.config_json) {
                coverage.push(NewCoverage {
                    scope_key: scanner_scope_key(&root),
                    scope_label: scanner_scope_label(&root),
                    refreshed: false,
                    confirmed_at: None,
                    reason: Some(synthetic_reason.clone()),
                });
            }
        }
        SourceType::Agent => {
            let (scope_key, scope_label) = match row.provider_key.as_deref() {
                Some(crate::opencode::OPENCODE_PROVIDER_KEY) => (
                    crate::opencode::OPENCODE_SESSION_SCOPE_KEY,
                    crate::opencode::OPENCODE_SESSION_SCOPE_LABEL,
                ),
                Some(crate::claude_code::CLAUDE_PROVIDER_KEY) => (
                    crate::claude_code::CLAUDE_SESSION_SCOPE_KEY,
                    crate::claude_code::CLAUDE_SESSION_SCOPE_LABEL,
                ),
                Some(crate::dsh::DSH_PROVIDER_KEY) => (
                    crate::dsh::DSH_SESSION_SCOPE_KEY,
                    crate::dsh::DSH_SESSION_SCOPE_LABEL,
                ),
                _ => (
                    crate::agents::CODEX_SESSION_SCOPE_KEY,
                    crate::agents::CODEX_SESSION_SCOPE_LABEL,
                ),
            };
            coverage.push(NewCoverage {
                scope_key: scope_key.to_string(),
                scope_label: scope_label.to_string(),
                refreshed: false,
                confirmed_at: None,
                reason: Some(synthetic_reason.clone()),
            });
        }
        SourceType::GitHub => {}
    }

    let sync = NewSyncRecord {
        source_id: row.id.clone(),
        started_at: now,
        finished_at: now,
        result: SyncResult::Failed,
        error: Some(synthetic_reason),
        coverage,
    };
    let mut transaction = database.pool().begin_with("BEGIN IMMEDIATE").await?;
    if matches!(row.source_type, SourceType::Git) {
        // A failed Source health check means no Git path truly completed observation.
        // The baseline invalidation commits atomically with the failed SyncRecord.
        invalidate_all_in(&mut transaction, now).await?;
    }
    insert_sync_in(&mut transaction, &sync).await?;
    transaction.commit().await?;
    Ok(())
}

/// Commits the invalidation of every flagged record's comparable baseline in its own
/// short transaction. Errors are propagated so a caller never continues comparing a
/// baseline it failed to void.
async fn persist_chain_break_invalidations(
    database: &Database,
    records: &[GitPathRefreshRecord],
    broken: &[bool],
    now: i64,
) -> Result<(), ProjectError> {
    if !broken.iter().any(|value| *value) {
        return Ok(());
    }
    let mut invalidated = database.pool().begin_with("BEGIN IMMEDIATE").await?;
    for (index, record) in records.iter().enumerate() {
        if broken[index] {
            invalidate_baseline_in(&mut invalidated, &record.project_id, &record.path_id, now)
                .await?;
        }
    }
    invalidated.commit().await?;
    Ok(())
}

/// Record the outcome of validating a set of Git ProjectPaths as one Git Source sync.
///
/// After the existing read-only snapshot validation, each successful path's validated HEAD
/// is collected read-only for Git commit history. Event insertion, per-ProjectPath cursor
/// advancement (plus its fixed baseline anchors), the SyncRecord and every coverage row are
/// then written in one short `BEGIN IMMEDIATE` transaction. A path whose commit collection
/// fails, or whose cursor changed during the read (concurrent refresh), is reported as
/// unrefreshed coverage with a fixed reason; it generates no events and advances no cursor.
/// A database error rolls the whole commit/sync transaction back and is returned as an error,
/// never as a successful sync. Existing snapshot observation writes happen before this
/// transaction and are not rolled back by its failure (the same pre-existing boundary as
/// validation/coverage); no claim of snapshot+commit atomicity is made.
///
/// Empty batches do not create a misleading success record.
pub async fn record_git_path_refresh(
    database: &Database,
    records: &[GitPathRefreshRecord],
    now: i64,
) -> Result<(), ProjectError> {
    if records.is_empty() {
        return Ok(());
    }

    let commit_repository = GitCommitRepository::new(database.pool());
    let change_repository = GitChangeRepository::new(database.pool());
    let mut planned: Vec<Option<PlannedGitPathCommit>> = (0..records.len()).map(|_| None).collect();
    let mut planned_changes: Vec<Option<PlannedGitChange>> =
        (0..records.len()).map(|_| None).collect();
    let mut collection_failures: Vec<Option<SourceReason>> =
        (0..records.len()).map(|_| None).collect();
    let mut chain_break: Vec<bool> = vec![false; records.len()];

    // First classify everything already known to be broken from the validated records.
    for (index, record) in records.iter().enumerate() {
        if !record.success {
            chain_break[index] = true;
        } else if record.change_observation.is_none() {
            // Inconsistent/incomplete working-tree evidence is not a transition. It is a
            // broken observation chain for this path, so the comparable baseline is void.
            chain_break[index] = true;
            collection_failures[index] = Some(SourceReason::new(
                "git-change-evidence-incomplete",
                "本次 Git 工作区观察证据不完整或不一致，已作废该路径的可比较基线。",
            ));
        }
    }
    // Persist all already-known chain-break invalidations BEFORE any fallible planning read
    // (baseline/cursor queries). A read error on another path must never skip them.
    persist_chain_break_invalidations(database, records, &chain_break, now).await?;

    for (index, record) in records.iter().enumerate() {
        if chain_break[index] {
            continue;
        }
        let Some(observation) = record.change_observation.as_ref() else {
            continue;
        };
        let baseline = match change_repository
            .get_baseline(&record.project_id, &record.path_id)
            .await
        {
            Ok(baseline) => baseline,
            Err(error) => {
                // Planning aborted: this refresh did not complete observation for any path
                // in the batch. Void every batch baseline before returning the read error.
                let all_broken = vec![true; records.len()];
                persist_chain_break_invalidations(database, records, &all_broken, now).await?;
                return Err(error.into());
            }
        };
        let expected_change_generation = baseline.as_ref().map(|row| row.generation);
        let change_plan = plan_change(
            baseline.as_ref(),
            observation,
            &record.project_id,
            &record.path_id,
        );
        let cursor = match commit_repository.get_cursor(&record.path_id).await {
            Ok(cursor) => cursor,
            Err(error) => {
                let all_broken = vec![true; records.len()];
                persist_chain_break_invalidations(database, records, &all_broken, now).await?;
                return Err(error.into());
            }
        };
        let expected_generation = cursor.as_ref().map(|state| state.generation);
        match collect_commit_history(
            Path::new(&record.root_path),
            record.observed_head_oid.as_deref(),
            cursor.as_ref(),
            now,
        )
        .await
        {
            Ok(plan) => {
                planned[index] = Some(PlannedGitPathCommit {
                    project_path_id: record.path_id.clone(),
                    project_id: record.project_id.clone(),
                    expected_generation,
                    plan,
                });
                planned_changes[index] = Some(PlannedGitChange {
                    project_id: record.project_id.clone(),
                    project_path_id: record.path_id.clone(),
                    expected_generation: expected_change_generation,
                    observation: observation.clone(),
                    plan: change_plan,
                });
            }
            Err(error) => {
                // Commit-history collection is part of this path's observation. A failure
                // breaks its comparable chain: no checkout/worktree event across the gap.
                chain_break[index] = true;
                collection_failures[index] = Some(reason_from_project_error(&error));
            }
        }
    }

    // Persist chain-break invalidations in their own short transaction before the main
    // batch. If the main batch later rolls back (for example an event insert fails), these
    // baselines must stay invalid; a retry then only re-establishes them instead of
    // comparing across the broken observation. Success paths are untouched here: after a
    // main-batch rollback their old baseline must still produce the same net transition once.
    // Collection failures discovered during planning are persisted the same way before the
    // main sync batch. Already-persisted invalidations are idempotent no-ops here.
    persist_chain_break_invalidations(database, records, &chain_break, now).await?;

    let mut transaction = database.pool().begin_with("BEGIN IMMEDIATE").await?;
    let mut coverage = Vec::with_capacity(records.len());
    for (index, record) in records.iter().enumerate() {
        let scope_key = git_scope_key(&record.path_id);
        let scope_label = format!("{} · {}", record.project_name, record.root_path);
        if !record.success {
            coverage.push(NewCoverage {
                scope_key,
                scope_label,
                refreshed: false,
                confirmed_at: None,
                reason: record.issue.as_ref().map(reason_from_path_issue),
            });
            continue;
        }
        if chain_break[index] {
            let failure_reason = collection_failures[index].clone().unwrap_or_else(|| {
                SourceReason::new(
                    "git-observation-incomplete",
                    "本次 Git 观察未完整完成，已作废该路径的可比较基线。",
                )
            });
            coverage.push(NewCoverage {
                scope_key,
                scope_label,
                refreshed: false,
                confirmed_at: None,
                reason: Some(failure_reason),
            });
            continue;
        }
        let (Some(commit_plan), Some(change_plan)) =
            (planned[index].as_ref(), planned_changes[index].as_ref())
        else {
            coverage.push(NewCoverage {
                scope_key,
                scope_label,
                refreshed: false,
                confirmed_at: None,
                reason: Some(SourceReason::new(
                    "git-commit-history-unavailable",
                    "未能读取此 ProjectPath 的 Git 提交历史。",
                )),
            });
            continue;
        };

        // Both optimistic-concurrency units are checked before any write: a stale plan
        // must not insert commit events or checkout/worktree events. A stale plan is just
        // reported as unrefreshed; the current baseline is left for a fresh retry.
        let current_cursor_generation =
            GitCommitRepository::current_generation_in(&mut transaction, &record.path_id).await?;
        let current_change_generation = GitChangeRepository::current_generation_in(
            &mut transaction,
            &record.project_id,
            &record.path_id,
        )
        .await?;
        if current_cursor_generation != commit_plan.expected_generation
            || current_change_generation != change_plan.expected_generation
        {
            coverage.push(NewCoverage {
                scope_key,
                scope_label,
                refreshed: false,
                confirmed_at: None,
                reason: Some(SourceReason::new(
                    "git-refresh-conflict",
                    "Git 观察在本次读取期间已由另一次刷新更新，请重试。",
                )),
            });
            continue;
        }
        if GitCommitRepository::apply_plan_in(&mut transaction, commit_plan, now).await?
            == ApplyGitCommitPlanOutcome::StaleCursor
        {
            return Err(ProjectError::new(
                "git-refresh-conflict",
                "Git 观察发生并发冲突，请重试。",
            ));
        }
        if GitChangeRepository::apply_plan_in(&mut transaction, change_plan, now).await?
            == ApplyGitChangePlanOutcome::StaleBaseline
        {
            return Err(ProjectError::new(
                "git-refresh-conflict",
                "Git 观察发生并发冲突，请重试。",
            ));
        }
        coverage.push(NewCoverage {
            scope_key,
            scope_label,
            refreshed: true,
            confirmed_at: Some(now),
            reason: None,
        });
    }

    let refreshed_count = coverage.iter().filter(|entry| entry.refreshed).count();
    let result = if refreshed_count == coverage.len() {
        SyncResult::Succeeded
    } else if refreshed_count == 0 {
        SyncResult::Failed
    } else {
        SyncResult::Partial
    };
    let error = if result == SyncResult::Failed {
        coverage
            .iter()
            .find_map(|entry| entry.reason.clone())
            .or_else(|| {
                Some(SourceReason::new(
                    "git-refresh-failed",
                    "本次没有成功刷新任何 Git 范围。",
                ))
            })
    } else {
        None
    };

    let sync = NewSyncRecord {
        source_id: GIT_SOURCE_ID.to_string(),
        started_at: now,
        finished_at: now,
        result,
        error,
        coverage,
    };
    insert_sync_in(&mut transaction, &sync).await?;
    transaction.commit().await?;
    Ok(())
}

/// Record a completed Project Scanner scan. The scanned directory is the
/// refreshed coverage; warnings, omitted warning records and concrete limit
/// hits are explicit uncovered gaps. Any partial coverage makes the SyncResult
/// PARTIAL. The scanner's `lastScanRoot` and AVAILABLE health commit with this
/// record.
pub async fn record_project_scanner_success(
    database: &Database,
    result: &ScanResult,
    now: i64,
) -> Result<(), ProjectError> {
    let mut coverage = Vec::new();
    coverage.push(NewCoverage {
        scope_key: scanner_scope_key(&result.scan_root),
        scope_label: scanner_scope_label(&result.scan_root),
        refreshed: true,
        confirmed_at: Some(now),
        reason: None,
    });
    for (index, warning) in result.warnings.iter().enumerate() {
        coverage.push(NewCoverage {
            scope_key: format!("gap:{index}:{}:{}", warning.directory, warning.code),
            scope_label: format!("未覆盖 · 目录 {} · {}", warning.directory, warning.code),
            refreshed: false,
            confirmed_at: None,
            reason: Some(SourceReason::new(
                warning.code.clone(),
                warning.message.clone(),
            )),
        });
    }
    for hit in &result.coverage.limit_hits {
        coverage.push(NewCoverage {
            scope_key: format!("gap:limit:{}:{}", hit.kind.code(), hit.directory),
            scope_label: format!("未覆盖 · 目录 {} · {}", hit.directory, hit.kind.code()),
            refreshed: false,
            confirmed_at: None,
            reason: Some(SourceReason::new(hit.kind.code(), hit.kind.gap_message())),
        });
    }
    if result.coverage.warnings_omitted > 0 {
        coverage.push(NewCoverage {
            scope_key: "gap:warnings-omitted".to_string(),
            scope_label: "未逐条列出 · 超出提示记录上限的扫描提示".to_string(),
            refreshed: false,
            confirmed_at: None,
            reason: Some(SourceReason::new(
                "scan-warnings-omitted",
                "部分扫描提示超过记录上限，未逐条列出；目录扫描已继续。",
            )),
        });
    }

    let result_state = if result.warnings.is_empty()
        && result.coverage.warnings_omitted == 0
        && result.coverage.limit_hits.is_empty()
    {
        SyncResult::Succeeded
    } else {
        SyncResult::Partial
    };
    let sync = NewSyncRecord {
        source_id: PROJECT_SCANNER_SOURCE_ID.to_string(),
        started_at: now,
        finished_at: now,
        result: result_state,
        error: None,
        coverage,
    };
    SourceRepository::new(database.pool())
        .record_scanner_success(&sync, &scanner_config_json(&result.scan_root))
        .await?;
    Ok(())
}

/// Record an attempted scan that failed before producing a ScanResult. This is
/// a SyncResult failure only: health and the last successful scan root stay
/// untouched so a later healthy check can recover them honestly.
pub async fn record_project_scanner_failure(
    database: &Database,
    root: &str,
    error: &ProjectError,
    now: i64,
) -> Result<(), ProjectError> {
    let reason = reason_from_project_error(error);
    let trimmed = root.trim();
    let coverage = if trimmed.is_empty() {
        Vec::new()
    } else {
        vec![NewCoverage {
            scope_key: scanner_scope_key(trimmed),
            scope_label: scanner_scope_label(trimmed),
            refreshed: false,
            confirmed_at: None,
            reason: Some(reason.clone()),
        }]
    };
    let sync = NewSyncRecord {
        source_id: PROJECT_SCANNER_SOURCE_ID.to_string(),
        started_at: now,
        finished_at: now,
        result: SyncResult::Failed,
        error: Some(reason),
        coverage,
    };
    SourceRepository::new(database.pool())
        .insert_sync(&sync)
        .await?;
    Ok(())
}
