use std::path::Path;

use crate::activity;
use crate::agent_projects;
use crate::agents::{self, AgentProviderView};
use crate::application;
use crate::backup::{self, BackupError, BackupInfo, BackupOverview, RestoreResult};
use crate::credential_store::OsCredentialStore;
use crate::domain::{
    ActivityEvent, HealthReport, PersistenceCheck, Project, ProjectError, RemoteLocatorKind,
    ScanResult, Task, TaskError, TaskLifecycleResult, TaskStatus,
};
use crate::explorer;
use crate::external_open;
use crate::external_url;
use crate::github_auth::{
    cancel_device_flow, GitHubAuthService, GitHubConnectionView, GitHubDeviceFlowPoll,
    GitHubDeviceFlowView, HttpGitHubTransport,
};
use crate::github_detail_api::{HttpGitHubIssueDetailApi, HttpGitHubPullRequestDetailApi};
use crate::github_detail_sync::{
    sync_selected_github_issue_details, sync_selected_github_pull_request_details,
};
use crate::github_issue::{
    self, GitHubIssueSyncOutcome, GitHubIssueSyncPolicy, GitHubIssueView, GitHubIssuesView,
};
use crate::github_issue_api::HttpGitHubIssueApi;
use crate::github_matching::{self, ProjectRepoGithubMatch, ProjectRepoGithubMatchesView};
use crate::github_pull_request::{
    self, GitHubPullRequestSyncOutcome, GitHubPullRequestSyncPolicy, GitHubPullRequestView,
    GitHubPullRequestsView,
};
use crate::github_pull_request_api::HttpGitHubPullRequestApi;
use crate::github_repo::{self, GitHubRepoSyncOutcome, GitHubRepoSyncPolicy, GitHubRepoView};
use crate::github_repo_api::HttpGitHubRepoApi;
use crate::github_repository_api::HttpGitHubRepositoryApi;
use crate::github_sync::{self, GitHubRepositoryCatalog, GitHubRepositorySelectionResult};
use crate::github_sync_repository::GitHubSyncRepository;
use crate::project_grouping::{self, ProjectMergeOutcome, ProjectSplitOutcome};
use crate::projects::{self, AddProjectPathOutcome};
use crate::sources::{self, SourceView};
use crate::startup::StartupStatus;
use crate::tasks;
use crate::AppState;

#[tauri::command]
pub fn get_startup_status(state: tauri::State<'_, AppState>) -> StartupStatus {
    state.startup_status()
}

#[tauri::command]
pub async fn retry_startup(state: tauri::State<'_, AppState>) -> Result<StartupStatus, String> {
    Ok(state.retry_startup().await)
}

#[tauri::command]
pub fn get_backup_overview(state: tauri::State<'_, AppState>) -> BackupOverview {
    state.backup_overview()
}

#[tauri::command]
pub async fn create_database_backup(
    destination_dir: String,
    state: tauri::State<'_, AppState>,
) -> Result<BackupInfo, BackupError> {
    state.create_backup(Path::new(&destination_dir)).await
}

#[tauri::command]
pub async fn validate_database_backup(backup_path: String) -> Result<BackupInfo, BackupError> {
    backup::validate_backup(Path::new(&backup_path)).await
}

#[tauri::command]
pub async fn restore_database_backup(
    backup_path: String,
    state: tauri::State<'_, AppState>,
) -> Result<RestoreResult, BackupError> {
    state.restore_backup(Path::new(&backup_path)).await
}

#[tauri::command]
pub async fn get_database_health(
    state: tauri::State<'_, AppState>,
) -> Result<HealthReport, String> {
    let database = state.database()?;
    application::inspect_health(&database)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn create_persistence_check(
    note: String,
    state: tauri::State<'_, AppState>,
) -> Result<PersistenceCheck, String> {
    let database = state.database()?;
    application::create_persistence_check(&database, &note, application::unix_time_ms())
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn list_persistence_checks(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<PersistenceCheck>, String> {
    let database = state.database()?;
    application::list_persistence_checks(&database)
        .await
        .map_err(|error| error.to_string())
}

fn database_unavailable() -> ProjectError {
    ProjectError::new(
        "database-unavailable",
        "本地数据库尚未就绪，无法读取 Projects。",
    )
}

#[tauri::command]
pub async fn scan_project_directory(
    root: String,
    state: tauri::State<'_, AppState>,
) -> Result<ScanResult, ProjectError> {
    let logger = state.logger();
    let started_at = application::unix_time_ms();
    let database = match state.database() {
        Ok(database) => database,
        Err(_) => {
            let error = database_unavailable();
            projects::log_scan(&logger, &Err(error.clone()), 0);
            return Err(error);
        }
    };
    let outcome = projects::scan_directory(&database, &root, started_at).await;
    projects::log_scan(
        &logger,
        &outcome,
        application::unix_time_ms().saturating_sub(started_at),
    );
    outcome
}

#[tauri::command]
pub async fn confirm_project_candidate(
    root_path: String,
    state: tauri::State<'_, AppState>,
) -> Result<Project, ProjectError> {
    let logger = state.logger();
    let started_at = application::unix_time_ms();
    let database = match state.database() {
        Ok(database) => database,
        Err(_) => {
            let error = database_unavailable();
            projects::log_confirm(&logger, &Err(error.clone()), 0);
            return Err(error);
        }
    };
    let outcome = projects::confirm_candidate(&database, &root_path, started_at).await;
    projects::log_confirm(
        &logger,
        &outcome,
        application::unix_time_ms().saturating_sub(started_at),
    );
    outcome.map(|outcome| outcome.project)
}

#[tauri::command]
pub async fn list_projects(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<Project>, ProjectError> {
    let database = state.database().map_err(|_| database_unavailable())?;
    projects::list_projects(&database).await
}

#[tauri::command]
pub async fn get_project(
    project_id: String,
    state: tauri::State<'_, AppState>,
) -> Result<Project, ProjectError> {
    let database = state.database().map_err(|_| database_unavailable())?;
    projects::get_project(&database, &project_id).await
}

#[tauri::command]
pub async fn refresh_project(
    project_id: String,
    state: tauri::State<'_, AppState>,
) -> Result<Project, ProjectError> {
    let logger = state.logger();
    let started_at = application::unix_time_ms();
    let database = match state.database() {
        Ok(database) => database,
        Err(_) => {
            let error = database_unavailable();
            projects::log_refresh(&logger, &Err(error.clone()), 0);
            return Err(error);
        }
    };
    let outcome = projects::refresh_project(&database, &project_id, started_at).await;
    projects::log_refresh(
        &logger,
        &outcome,
        application::unix_time_ms().saturating_sub(started_at),
    );
    outcome
}

#[tauri::command]
pub async fn open_project_path_in_explorer(
    project_id: String,
    path_id: String,
    state: tauri::State<'_, AppState>,
) -> Result<(), ProjectError> {
    let database = state.database().map_err(|_| database_unavailable())?;
    explorer::open_project_path_in_explorer(&database, &project_id, &path_id).await
}

#[tauri::command]
pub async fn open_external_url(url: String) -> Result<(), ProjectError> {
    external_url::open_github_url_in_browser(&url)
}

#[tauri::command]
pub async fn set_project_archived(
    project_id: String,
    archived: bool,
    state: tauri::State<'_, AppState>,
) -> Result<Project, ProjectError> {
    let database = state.database().map_err(|_| database_unavailable())?;
    projects::set_project_archived(
        &database,
        &project_id,
        archived,
        application::unix_time_ms(),
    )
    .await
}

#[tauri::command]
pub async fn add_git_project_root(
    project_id: String,
    root_path: String,
    state: tauri::State<'_, AppState>,
) -> Result<AddProjectPathOutcome, ProjectError> {
    let database = state.database().map_err(|_| database_unavailable())?;
    projects::add_git_root(
        &database,
        &project_id,
        &root_path,
        application::unix_time_ms(),
    )
    .await
}

#[tauri::command]
pub async fn merge_projects(
    source_project_id: String,
    keeper_project_id: String,
    state: tauri::State<'_, AppState>,
) -> Result<ProjectMergeOutcome, ProjectError> {
    let database = state.database().map_err(|_| database_unavailable())?;
    project_grouping::merge_projects(
        &database,
        &source_project_id,
        &keeper_project_id,
        application::unix_time_ms(),
    )
    .await
}

#[tauri::command]
pub async fn split_project(
    source_project_id: String,
    target_project_id: String,
    path_ids: Vec<String>,
    repo_ids: Vec<String>,
    task_ids: Vec<String>,
    state: tauri::State<'_, AppState>,
) -> Result<ProjectSplitOutcome, ProjectError> {
    let database = state.database().map_err(|_| database_unavailable())?;
    project_grouping::split_project(
        &database,
        &source_project_id,
        &target_project_id,
        &path_ids,
        &repo_ids,
        &task_ids,
        application::unix_time_ms(),
    )
    .await
}

#[tauri::command]
pub async fn add_non_git_project_root(
    project_id: String,
    root_path: String,
    state: tauri::State<'_, AppState>,
) -> Result<AddProjectPathOutcome, ProjectError> {
    let database = state.database().map_err(|_| database_unavailable())?;
    projects::add_non_git_root(
        &database,
        &project_id,
        &root_path,
        application::unix_time_ms(),
    )
    .await
}

#[tauri::command]
pub async fn share_project_path(
    path_id: String,
    target_project_id: String,
    state: tauri::State<'_, AppState>,
) -> Result<AddProjectPathOutcome, ProjectError> {
    let database = state.database().map_err(|_| database_unavailable())?;
    projects::share_registered_path(
        &database,
        &path_id,
        &target_project_id,
        application::unix_time_ms(),
    )
    .await
}

#[tauri::command]
pub async fn remove_project_path(
    project_id: String,
    path_id: String,
    state: tauri::State<'_, AppState>,
) -> Result<Project, ProjectError> {
    let database = state.database().map_err(|_| database_unavailable())?;
    projects::remove_project_path(
        &database,
        &project_id,
        &path_id,
        application::unix_time_ms(),
    )
    .await
}

fn sources_database_unavailable() -> ProjectError {
    ProjectError::new(
        "database-unavailable",
        "本地数据库尚未就绪，无法读取来源状态。",
    )
}

#[tauri::command]
pub async fn list_sources(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<SourceView>, ProjectError> {
    let database = state
        .database()
        .map_err(|_| sources_database_unavailable())?;
    sources::list_sources(&database, application::unix_time_ms()).await
}

#[tauri::command]
pub async fn set_source_enabled(
    source_id: String,
    enabled: bool,
    state: tauri::State<'_, AppState>,
) -> Result<SourceView, ProjectError> {
    let database = state
        .database()
        .map_err(|_| sources_database_unavailable())?;
    sources::set_source_enabled(&database, &source_id, enabled, application::unix_time_ms()).await
}

#[tauri::command]
pub async fn refresh_source(
    source_id: String,
    state: tauri::State<'_, AppState>,
) -> Result<SourceView, ProjectError> {
    let database = state
        .database()
        .map_err(|_| sources_database_unavailable())?;
    sources::refresh_source(&database, &source_id, application::unix_time_ms()).await
}

#[tauri::command]
pub async fn list_agents(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<AgentProviderView>, ProjectError> {
    let database = state
        .database()
        .map_err(|_| sources_database_unavailable())?;
    agents::list_agents(&database, application::unix_time_ms()).await
}

#[tauri::command]
pub async fn assign_agent_session_project(
    session_id: String,
    project_id: Option<String>,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<AgentProviderView>, ProjectError> {
    let database = state
        .database()
        .map_err(|_| sources_database_unavailable())?;
    let now = application::unix_time_ms();
    agent_projects::assign_session_project(&database, &session_id, project_id.as_deref(), now)
        .await?;
    agents::list_agents(&database, now).await
}

#[tauri::command]
pub async fn get_agent_open_readiness(
    state: tauri::State<'_, AppState>,
) -> Result<external_open::AgentOpenReadiness, ProjectError> {
    let database = state
        .database()
        .map_err(|_| sources_database_unavailable())?;
    external_open::agent_open_readiness(&database).await
}

#[tauri::command]
pub async fn open_agent_app(provider_key: String) -> Result<(), ProjectError> {
    external_open::open_agent_app(&provider_key).await
}

#[tauri::command]
pub async fn open_agent_session(
    session_id: String,
    method: Option<String>,
    state: tauri::State<'_, AppState>,
) -> Result<(), ProjectError> {
    let database = state
        .database()
        .map_err(|_| sources_database_unavailable())?;
    external_open::open_agent_session(&database, &session_id, method.as_deref()).await
}

#[tauri::command]
pub async fn open_agent_session_directory(
    session_id: String,
    state: tauri::State<'_, AppState>,
) -> Result<(), ProjectError> {
    let database = state
        .database()
        .map_err(|_| sources_database_unavailable())?;
    external_open::open_agent_session_directory(&database, &session_id).await
}

fn github_database_unavailable() -> ProjectError {
    ProjectError::new(
        "database-unavailable",
        "本地数据库尚未就绪，无法读取 GitHub 连接状态。",
    )
}

#[tauri::command]
pub async fn get_github_connection(
    state: tauri::State<'_, AppState>,
) -> Result<GitHubConnectionView, ProjectError> {
    let database = state
        .database()
        .map_err(|_| github_database_unavailable())?;
    let store = OsCredentialStore::new();
    let transport = HttpGitHubTransport::new()?;
    GitHubAuthService::new(&database, &store, &transport, state.github_flows())
        .connection(application::unix_time_ms())
        .await
}

#[tauri::command]
pub async fn begin_github_device_flow(
    state: tauri::State<'_, AppState>,
) -> Result<GitHubDeviceFlowView, ProjectError> {
    let database = state
        .database()
        .map_err(|_| github_database_unavailable())?;
    let store = OsCredentialStore::new();
    let transport = HttpGitHubTransport::new()?;
    GitHubAuthService::new(&database, &store, &transport, state.github_flows())
        .begin_device_flow(application::unix_time_ms())
        .await
}

#[tauri::command]
pub async fn poll_github_device_flow(
    flow_id: String,
    state: tauri::State<'_, AppState>,
) -> Result<GitHubDeviceFlowPoll, ProjectError> {
    let database = state
        .database()
        .map_err(|_| github_database_unavailable())?;
    let store = OsCredentialStore::new();
    let transport = HttpGitHubTransport::new()?;
    GitHubAuthService::new(&database, &store, &transport, state.github_flows())
        .poll_device_flow(&flow_id, application::unix_time_ms())
        .await
}

#[tauri::command]
pub fn cancel_github_device_flow(flow_id: String, state: tauri::State<'_, AppState>) -> bool {
    cancel_device_flow(state.github_flows(), &flow_id)
}

#[tauri::command]
pub async fn refresh_github_credentials(
    state: tauri::State<'_, AppState>,
) -> Result<GitHubConnectionView, ProjectError> {
    let database = state
        .database()
        .map_err(|_| github_database_unavailable())?;
    let store = OsCredentialStore::new();
    let transport = HttpGitHubTransport::new()?;
    GitHubAuthService::new(&database, &store, &transport, state.github_flows())
        .refresh_credentials(application::unix_time_ms())
        .await
}

#[tauri::command]
pub async fn clear_github_credentials(
    state: tauri::State<'_, AppState>,
) -> Result<GitHubConnectionView, ProjectError> {
    let database = state
        .database()
        .map_err(|_| github_database_unavailable())?;
    let store = OsCredentialStore::new();
    let transport = HttpGitHubTransport::new()?;
    GitHubAuthService::new(&database, &store, &transport, state.github_flows())
        .clear_credentials(application::unix_time_ms())
        .await
}

#[tauri::command]
pub async fn list_github_sync_repositories(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<GitHubSyncRepository>, ProjectError> {
    let database = state
        .database()
        .map_err(|_| github_database_unavailable())?;
    github_sync::list_selected_repositories(&database).await
}

#[tauri::command]
pub async fn list_github_available_repositories(
    state: tauri::State<'_, AppState>,
) -> Result<GitHubRepositoryCatalog, ProjectError> {
    let database = state
        .database()
        .map_err(|_| github_database_unavailable())?;
    let store = OsCredentialStore::new();
    let auth_transport = HttpGitHubTransport::new()?;
    let api = HttpGitHubRepositoryApi::new()?;
    let auth = GitHubAuthService::new(&database, &store, &auth_transport, state.github_flows());
    github_sync::list_available_repositories(&database, &auth, &api, application::unix_time_ms())
        .await
}

#[tauri::command]
pub async fn add_github_sync_repositories(
    repository_ids: Vec<String>,
    state: tauri::State<'_, AppState>,
) -> Result<GitHubRepositorySelectionResult, ProjectError> {
    let database = state
        .database()
        .map_err(|_| github_database_unavailable())?;
    let store = OsCredentialStore::new();
    let auth_transport = HttpGitHubTransport::new()?;
    let api = HttpGitHubRepositoryApi::new()?;
    let auth = GitHubAuthService::new(&database, &store, &auth_transport, state.github_flows());
    github_sync::add_sync_repositories(
        &database,
        &auth,
        &api,
        &repository_ids,
        application::unix_time_ms(),
    )
    .await
}

#[tauri::command]
pub async fn remove_github_sync_repositories(
    repository_ids: Vec<String>,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<GitHubSyncRepository>, ProjectError> {
    let database = state
        .database()
        .map_err(|_| github_database_unavailable())?;
    github_sync::remove_sync_repositories(&database, &repository_ids, application::unix_time_ms())
        .await
}

#[tauri::command]
pub async fn list_github_repos(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<GitHubRepoView>, ProjectError> {
    let database = state
        .database()
        .map_err(|_| github_database_unavailable())?;
    github_repo::list_github_repos(&database, application::unix_time_ms()).await
}

#[tauri::command]
pub async fn get_github_repo(
    repository_id: String,
    state: tauri::State<'_, AppState>,
) -> Result<GitHubRepoView, ProjectError> {
    let database = state
        .database()
        .map_err(|_| github_database_unavailable())?;
    github_repo::get_github_repo(&database, &repository_id, application::unix_time_ms()).await
}

#[tauri::command]
pub async fn sync_github_repos(
    state: tauri::State<'_, AppState>,
) -> Result<GitHubRepoSyncOutcome, ProjectError> {
    let database = state
        .database()
        .map_err(|_| github_database_unavailable())?;
    let store = OsCredentialStore::new();
    let auth_transport = HttpGitHubTransport::new()?;
    let api = HttpGitHubRepoApi::new()?;
    let auth = GitHubAuthService::new(&database, &store, &auth_transport, state.github_flows());
    github_repo::sync_selected_github_repos(
        &database,
        &auth,
        &api,
        application::unix_time_ms(),
        &GitHubRepoSyncPolicy::default(),
    )
    .await
}

fn github_pull_request_database_unavailable() -> ProjectError {
    ProjectError::new(
        "database-unavailable",
        "本地数据库尚未就绪，无法读取或同步 GitHub Pull Request。",
    )
}

#[tauri::command]
pub async fn list_github_pull_requests(
    state: tauri::State<'_, AppState>,
) -> Result<GitHubPullRequestsView, ProjectError> {
    let database = state
        .database()
        .map_err(|_| github_pull_request_database_unavailable())?;
    github_pull_request::list_github_pull_requests(&database, application::unix_time_ms()).await
}

#[tauri::command]
pub async fn get_github_pull_request(
    repository_id: String,
    pull_request_id: String,
    state: tauri::State<'_, AppState>,
) -> Result<GitHubPullRequestView, ProjectError> {
    let database = state
        .database()
        .map_err(|_| github_pull_request_database_unavailable())?;
    github_pull_request::get_github_pull_request(
        &database,
        &repository_id,
        &pull_request_id,
        application::unix_time_ms(),
    )
    .await
}

#[tauri::command]
pub async fn sync_github_pull_requests(
    state: tauri::State<'_, AppState>,
) -> Result<GitHubPullRequestSyncOutcome, ProjectError> {
    let database = state
        .database()
        .map_err(|_| github_pull_request_database_unavailable())?;
    let store = OsCredentialStore::new();
    let auth_transport = HttpGitHubTransport::new()?;
    let api = HttpGitHubPullRequestApi::new()?;
    let detail_api = HttpGitHubPullRequestDetailApi::new()?;
    let auth = GitHubAuthService::new(&database, &store, &auth_transport, state.github_flows());
    let now = application::unix_time_ms();
    let outcome = github_pull_request::sync_selected_github_pull_requests(
        &database,
        &auth,
        &api,
        now,
        &GitHubPullRequestSyncPolicy::default(),
    )
    .await?;
    // Deep data is a separate, independently-reported pass: base page snapshots
    // and their coverage commit first, then detail areas refresh. A missing CI
    // permission only affects the CHECKS area; it never rolls back the list.
    sync_selected_github_pull_request_details(&database, &auth, &detail_api, now).await?;
    let view = github_pull_request::list_github_pull_requests(&database, now).await?;
    Ok(GitHubPullRequestSyncOutcome { view, ..outcome })
}

fn github_issue_database_unavailable() -> ProjectError {
    ProjectError::new(
        "database-unavailable",
        "本地数据库尚未就绪，无法读取或同步 GitHub Issue。",
    )
}

#[tauri::command]
pub async fn list_github_issues(
    state: tauri::State<'_, AppState>,
) -> Result<GitHubIssuesView, ProjectError> {
    let database = state
        .database()
        .map_err(|_| github_issue_database_unavailable())?;
    github_issue::list_github_issues(&database, application::unix_time_ms()).await
}

#[tauri::command]
pub async fn get_github_issue(
    repository_id: String,
    issue_id: String,
    state: tauri::State<'_, AppState>,
) -> Result<GitHubIssueView, ProjectError> {
    let database = state
        .database()
        .map_err(|_| github_issue_database_unavailable())?;
    github_issue::get_github_issue(
        &database,
        &repository_id,
        &issue_id,
        application::unix_time_ms(),
    )
    .await
}

#[tauri::command]
pub async fn sync_github_issues(
    state: tauri::State<'_, AppState>,
) -> Result<GitHubIssueSyncOutcome, ProjectError> {
    let database = state
        .database()
        .map_err(|_| github_issue_database_unavailable())?;
    let store = OsCredentialStore::new();
    let auth_transport = HttpGitHubTransport::new()?;
    let api = HttpGitHubIssueApi::new()?;
    let detail_api = HttpGitHubIssueDetailApi::new()?;
    let auth = GitHubAuthService::new(&database, &store, &auth_transport, state.github_flows());
    let now = application::unix_time_ms();
    let outcome = github_issue::sync_selected_github_issues(
        &database,
        &auth,
        &api,
        now,
        &GitHubIssueSyncPolicy::default(),
    )
    .await?;
    sync_selected_github_issue_details(&database, &auth, &detail_api, now).await?;
    let view = github_issue::list_github_issues(&database, now).await?;
    Ok(GitHubIssueSyncOutcome { view, ..outcome })
}

#[tauri::command]
pub async fn confirm_project_repo(
    project_id: String,
    locator_kind: RemoteLocatorKind,
    normalized_locator: String,
    state: tauri::State<'_, AppState>,
) -> Result<projects::ConfirmProjectRepoOutcome, ProjectError> {
    let database = state.database().map_err(|_| database_unavailable())?;
    projects::confirm_project_repo(
        &database,
        &project_id,
        locator_kind,
        &normalized_locator,
        application::unix_time_ms(),
    )
    .await
}

#[tauri::command]
pub async fn update_project_repo(
    project_id: String,
    repo_id: String,
    locator: String,
    state: tauri::State<'_, AppState>,
) -> Result<Project, ProjectError> {
    let database = state.database().map_err(|_| database_unavailable())?;
    projects::update_project_repo(
        &database,
        &project_id,
        &repo_id,
        &locator,
        application::unix_time_ms(),
    )
    .await
}

#[tauri::command]
pub async fn remove_project_repo(
    project_id: String,
    repo_id: String,
    state: tauri::State<'_, AppState>,
) -> Result<Project, ProjectError> {
    let database = state.database().map_err(|_| database_unavailable())?;
    projects::remove_project_repo(
        &database,
        &project_id,
        &repo_id,
        application::unix_time_ms(),
    )
    .await
}

#[tauri::command]
pub async fn list_project_repo_github_matches(
    project_id: String,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<ProjectRepoGithubMatch>, ProjectError> {
    let database = state.database().map_err(|_| database_unavailable())?;
    github_matching::list_project_repo_github_matches(&database, &project_id).await
}

#[tauri::command]
pub async fn link_project_repo_github_repo(
    project_id: String,
    repo_id: String,
    github_repository_id: String,
    state: tauri::State<'_, AppState>,
) -> Result<ProjectRepoGithubMatchesView, ProjectError> {
    let database = state.database().map_err(|_| database_unavailable())?;
    github_matching::link_project_repo_github_repo(
        &database,
        &project_id,
        &repo_id,
        &github_repository_id,
        application::unix_time_ms(),
    )
    .await
}

#[tauri::command]
pub async fn unlink_project_repo_github_repo(
    project_id: String,
    repo_id: String,
    state: tauri::State<'_, AppState>,
) -> Result<ProjectRepoGithubMatchesView, ProjectError> {
    let database = state.database().map_err(|_| database_unavailable())?;
    github_matching::unlink_project_repo_github_repo(
        &database,
        &project_id,
        &repo_id,
        application::unix_time_ms(),
    )
    .await
}

fn tasks_database_unavailable() -> TaskError {
    TaskError::new(
        "database-unavailable",
        "本地数据库尚未就绪，无法读取 Task。",
    )
}

#[tauri::command]
pub async fn list_tasks(state: tauri::State<'_, AppState>) -> Result<Vec<Task>, TaskError> {
    let database = state.database().map_err(|_| tasks_database_unavailable())?;
    tasks::list_tasks(&database).await
}

#[tauri::command]
pub async fn create_task(
    title: String,
    description: Option<String>,
    project_id: Option<String>,
    priority: Option<String>,
    due_date: Option<String>,
    state: tauri::State<'_, AppState>,
) -> Result<Task, TaskError> {
    let database = state.database().map_err(|_| tasks_database_unavailable())?;
    tasks::create_task(
        &database,
        &title,
        description.as_deref(),
        project_id.as_deref(),
        priority.as_deref(),
        due_date.as_deref(),
        application::unix_time_ms(),
    )
    .await
}

#[tauri::command]
pub async fn update_task(
    task_id: String,
    title: String,
    description: Option<String>,
    project_id: Option<String>,
    priority: Option<String>,
    due_date: Option<String>,
    state: tauri::State<'_, AppState>,
) -> Result<Task, TaskError> {
    let database = state.database().map_err(|_| tasks_database_unavailable())?;
    tasks::update_task(
        &database,
        &task_id,
        &title,
        description.as_deref(),
        project_id.as_deref(),
        priority.as_deref(),
        due_date.as_deref(),
        application::unix_time_ms(),
    )
    .await
}

#[tauri::command]
pub async fn set_task_status(
    task_id: String,
    status: TaskStatus,
    state: tauri::State<'_, AppState>,
) -> Result<Task, TaskError> {
    let database = state.database().map_err(|_| tasks_database_unavailable())?;
    tasks::set_task_status(&database, &task_id, status, application::unix_time_ms()).await
}

/// All logically deleted Tasks, ordered by `deletedAt` descending then id ascending.
#[tauri::command]
pub async fn list_deleted_tasks(state: tauri::State<'_, AppState>) -> Result<Vec<Task>, TaskError> {
    let database = state.database().map_err(|_| tasks_database_unavailable())?;
    tasks::list_deleted_tasks(&database).await
}

/// Reversible logical delete: hides the Task from live reads, preserves the row and all
/// history. Repeating it on an already-deleted Task is an idempotent no-op.
#[tauri::command]
pub async fn delete_task(
    task_id: String,
    state: tauri::State<'_, AppState>,
) -> Result<TaskLifecycleResult, TaskError> {
    let database = state.database().map_err(|_| tasks_database_unavailable())?;
    tasks::delete_task(&database, &task_id, application::unix_time_ms()).await
}

/// Restores a logically deleted Task with its original identity, fields, status and sort
/// position. Repeating it on an already-live Task is an idempotent no-op.
#[tauri::command]
pub async fn restore_task(
    task_id: String,
    state: tauri::State<'_, AppState>,
) -> Result<TaskLifecycleResult, TaskError> {
    let database = state.database().map_err(|_| tasks_database_unavailable())?;
    tasks::restore_task(&database, &task_id, application::unix_time_ms()).await
}

#[tauri::command]
pub async fn list_task_links(
    task_id: String,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<crate::task_links::TaskLinkView>, TaskError> {
    let database = state.database().map_err(|_| tasks_database_unavailable())?;
    crate::task_links::list_task_links(&database, &task_id, application::unix_time_ms()).await
}

#[tauri::command]
pub async fn create_task_link(
    task_id: String,
    target_type: String,
    target_id: String,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<crate::task_links::TaskLinkView>, TaskError> {
    let database = state.database().map_err(|_| tasks_database_unavailable())?;
    crate::task_links::create_task_link(
        &database,
        &task_id,
        &target_type,
        &target_id,
        application::unix_time_ms(),
    )
    .await
}

#[tauri::command]
pub async fn unlink_task_link(
    task_id: String,
    link_id: String,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<crate::task_links::TaskLinkView>, TaskError> {
    let database = state.database().map_err(|_| tasks_database_unavailable())?;
    crate::task_links::unlink_task_link(&database, &task_id, &link_id, application::unix_time_ms())
        .await
}

fn activity_database_unavailable() -> TaskError {
    TaskError::new(
        "database-unavailable",
        "本地数据库尚未就绪，无法读取 Activity。",
    )
}

/// Default-visible ActivityEvents for the read-only 0009 timeline. Reuses the single 0008
/// visibility boundary (`activity::list_visible_activity_events`) and returns one ordered
/// snapshot (known occurredAt descending, unknown occurrence last). Range selection and
/// local-date bucketing stay in the frontend so the user's local calendar timezone is
/// respected. Pure read: no ActivityEvent is written, rewritten or synthesized.
#[tauri::command]
pub async fn list_activity_events(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<ActivityEvent>, TaskError> {
    let database = state
        .database()
        .map_err(|_| activity_database_unavailable())?;
    activity::list_visible_activity_events(&database).await
}
