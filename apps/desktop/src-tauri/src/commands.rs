use crate::application;
use crate::domain::{HealthReport, PersistenceCheck, Project, ProjectError, ScanResult};
use crate::projects;
use crate::startup::StartupStatus;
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
