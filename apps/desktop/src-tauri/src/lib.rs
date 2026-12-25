pub mod activity;
pub mod activity_repository;
pub mod agent_projects;
pub mod agent_repository;
pub mod agents;
pub mod application;
pub mod backup;
pub mod claude_code;
pub mod commands;
pub mod credential_store;
pub mod database;
pub mod domain;
pub mod dsh;
pub mod explorer;
pub mod external_open;
pub mod external_url;
pub mod git;
pub mod git_change;
mod git_change_repository;
pub mod git_commit_history;
pub mod git_commit_repository;
pub mod github_activity;
pub mod github_auth;
pub mod github_auth_repository;
pub mod github_detail_api;
pub mod github_detail_store;
pub mod github_detail_sync;
pub mod github_detail_types;
pub mod github_issue;
pub mod github_issue_api;
pub mod github_issue_repository;
pub mod github_matching;
pub mod github_pull_request;
pub mod github_pull_request_api;
pub mod github_pull_request_repository;
pub mod github_repo;
pub mod github_repo_api;
pub mod github_repo_repository;
pub mod github_repository_api;
pub mod github_sync;
pub mod github_sync_repository;
pub mod logging;
pub mod opencode;
pub mod project_grouping;
pub mod project_repository;
pub mod projects;
pub mod repositories;
pub mod source_repository;
pub mod sources;
pub mod startup;
pub mod task_links;
pub mod task_repository;
pub mod tasks;

use std::path::Path;
use std::sync::{RwLock, RwLockReadGuard};

use tauri::Manager;

use crate::backup::{BackupError, BackupInfo, BackupOverview, RestoreResult};
use crate::database::Database;
use crate::github_auth::DeviceFlowRegistry;
use crate::logging::Logger;
use crate::startup::{StartupOutcome, StartupPaths, StartupStatus};

struct AppStateInner {
    database: Option<Database>,
    status: StartupStatus,
    logger: Logger,
}

/// Process-wide application state. It holds either a genuinely initialized database or the
/// real startup failure. `database()` can never invent a ready state.
pub struct AppState {
    inner: RwLock<AppStateInner>,
    paths: StartupPaths,
    github_flows: DeviceFlowRegistry,
    backup_gate: tokio::sync::Mutex<()>,
}

impl AppState {
    pub fn new(paths: StartupPaths, outcome: StartupOutcome) -> Self {
        Self {
            inner: RwLock::new(AppStateInner {
                database: outcome.database,
                status: outcome.status,
                logger: outcome.logger,
            }),
            paths,
            github_flows: DeviceFlowRegistry::new(),
            backup_gate: tokio::sync::Mutex::new(()),
        }
    }

    fn read_inner(&self) -> RwLockReadGuard<'_, AppStateInner> {
        self.inner
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn database(&self) -> Result<Database, String> {
        let inner = self.read_inner();
        if let Some(database) = &inner.database {
            return Ok(database.clone());
        }
        match &inner.status {
            StartupStatus::Failed { failure } => Err(format!(
                "本地数据库尚未初始化（{}）：{}",
                failure.code, failure.title
            )),
            StartupStatus::Ready => Err("本地数据库尚未初始化".to_string()),
        }
    }

    pub fn startup_status(&self) -> StartupStatus {
        self.read_inner().status.clone()
    }

    /// Cheap-to-clone handle to the process logger (same sink as startup records).
    pub fn logger(&self) -> Logger {
        self.read_inner().logger.clone()
    }

    /// Process-local registry for the single in-progress device flow. It holds
    /// the device_code only in memory and never persists or serializes it.
    pub fn github_flows(&self) -> &DeviceFlowRegistry {
        &self.github_flows
    }

    /// Re-runs the real database initialization after the user repairs the underlying
    /// problem (for example removes a blocking file or frees disk space). Returns the new
    /// status; a failure remains a failure until an initialization actually succeeds.
    pub async fn retry_startup(&self) -> StartupStatus {
        if matches!(self.startup_status(), StartupStatus::Ready) {
            return StartupStatus::Ready;
        }

        let outcome = startup::initialize(&self.paths).await;
        let status = outcome.status.clone();
        let logger = outcome.logger.clone();
        {
            let mut inner = self
                .inner
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            inner.database = outcome.database;
            inner.status = status.clone();
            inner.logger = logger;
        }
        status
    }

    pub fn backup_overview(&self) -> BackupOverview {
        backup::overview(&self.paths.app_data_root)
    }

    /// Serialized manual backup. Other database writes remain allowed while the online
    /// snapshot is taken; SQLite provides the consistent read view.
    pub async fn create_backup(&self, destination_dir: &Path) -> Result<BackupInfo, BackupError> {
        let _guard = self.backup_gate.lock().await;
        let logger = self.logger();
        let started_at = application::unix_time_ms();
        let database = match self.database() {
            Ok(database) => database,
            Err(_) => {
                let error = BackupError {
                    code: "database-unavailable".to_string(),
                    message: "本地数据库尚未就绪，无法执行备份或恢复。".to_string(),
                };
                backup::log_backup_failure(
                    &logger,
                    &error,
                    application::unix_time_ms() - started_at,
                );
                return Err(error);
            }
        };
        let outcome = backup::create_backup(&database, destination_dir, started_at).await;
        let duration = application::unix_time_ms() - started_at;
        match &outcome {
            Ok(info) => backup::log_backup_success(&logger, info, duration),
            Err(error) => backup::log_backup_failure(&logger, error, duration),
        }
        outcome
    }

    /// Close the live pool, swap in a validated copy with fresh sidecars, and reinitialize
    /// the database. Invalid input never reaches the swap. A failure after the swap restores
    /// the original files and reopens the original database before returning the error.
    pub async fn restore_backup(&self, backup_path: &Path) -> Result<RestoreResult, BackupError> {
        let _guard = self.backup_gate.lock().await;
        let logger = self.logger();
        let started_at = application::unix_time_ms();
        let current = match self.database() {
            Ok(database) => database,
            Err(_) => {
                let error = BackupError {
                    code: "database-unavailable".to_string(),
                    message: "本地数据库尚未就绪，无法执行备份或恢复。".to_string(),
                };
                backup::log_restore_failure(
                    &logger,
                    &error,
                    application::unix_time_ms() - started_at,
                );
                return Err(error);
            }
        };
        let prepared = match backup::prepare_restore(&self.paths.app_data_root, backup_path).await {
            Ok(prepared) => prepared,
            Err(error) => {
                backup::log_restore_failure(
                    &logger,
                    &error,
                    application::unix_time_ms() - started_at,
                );
                return Err(error);
            }
        };

        current.close().await;
        match backup::commit_prepared_restore(&self.paths.app_data_root, prepared).await {
            Ok(outcome) => {
                let result = RestoreResult {
                    backup: outcome.backup,
                    migration_version: outcome.migration_version,
                    checked_at: application::unix_time_ms(),
                };
                {
                    let mut inner = self
                        .inner
                        .write()
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    inner.database = Some(outcome.database);
                    inner.status = StartupStatus::Ready;
                }
                backup::log_restore_success(
                    &logger,
                    &result,
                    application::unix_time_ms() - started_at,
                );
                Ok(result)
            }
            Err(error) => {
                // The commit helper restored the original files on its rollback path. Reopen
                // them through the normal startup path so AppState never keeps a closed pool.
                let recovery = startup::initialize(&self.paths).await;
                {
                    let mut inner = self
                        .inner
                        .write()
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    inner.database = recovery.database;
                    inner.status = recovery.status;
                    inner.logger = recovery.logger;
                }
                backup::log_restore_failure(
                    &logger,
                    &error,
                    application::unix_time_ms() - started_at,
                );
                Err(error)
            }
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let app_data = app.path().app_data_dir()?;
            // Logs are local diagnostic data, separate from the user's database. If Tauri
            // cannot resolve the standard log location, keep logging under the app data root
            // rather than failing startup.
            let log_dir = app
                .path()
                .app_log_dir()
                .unwrap_or_else(|_| app_data.join("logs"));
            let paths = StartupPaths::new(app_data, log_dir, env!("CARGO_PKG_VERSION"));
            let outcome = tauri::async_runtime::block_on(startup::initialize(&paths));
            app.manage(AppState::new(paths, outcome));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_startup_status,
            commands::retry_startup,
            commands::get_backup_overview,
            commands::create_database_backup,
            commands::validate_database_backup,
            commands::restore_database_backup,
            commands::get_database_health,
            commands::create_persistence_check,
            commands::list_persistence_checks,
            commands::scan_project_directory,
            commands::confirm_project_candidate,
            commands::list_projects,
            commands::get_project,
            commands::refresh_project,
            commands::set_project_archived,
            commands::merge_projects,
            commands::split_project,
            commands::add_git_project_root,
            commands::add_non_git_project_root,
            commands::share_project_path,
            commands::remove_project_path,
            commands::open_project_path_in_explorer,
            commands::open_external_url,
            commands::list_sources,
            commands::set_source_enabled,
            commands::refresh_source,
            commands::list_agents,
            commands::assign_agent_session_project,
            commands::get_agent_open_readiness,
            commands::open_agent_app,
            commands::open_agent_session,
            commands::open_agent_session_directory,
            commands::confirm_project_repo,
            commands::update_project_repo,
            commands::remove_project_repo,
            commands::list_project_repo_github_matches,
            commands::link_project_repo_github_repo,
            commands::unlink_project_repo_github_repo,
            commands::get_github_connection,
            commands::begin_github_device_flow,
            commands::poll_github_device_flow,
            commands::cancel_github_device_flow,
            commands::refresh_github_credentials,
            commands::clear_github_credentials,
            commands::list_github_sync_repositories,
            commands::list_github_available_repositories,
            commands::add_github_sync_repositories,
            commands::remove_github_sync_repositories,
            commands::list_github_repos,
            commands::get_github_repo,
            commands::sync_github_repos,
            commands::list_github_pull_requests,
            commands::get_github_pull_request,
            commands::sync_github_pull_requests,
            commands::list_github_issues,
            commands::get_github_issue,
            commands::sync_github_issues,
            commands::list_tasks,
            commands::create_task,
            commands::update_task,
            commands::set_task_status,
            commands::list_deleted_tasks,
            commands::delete_task,
            commands::restore_task,
            commands::list_task_links,
            commands::create_task_link,
            commands::unlink_task_link,
            commands::list_activity_events
        ])
        .run(tauri::generate_context!())
        .expect("error while running DevDesk");
}
