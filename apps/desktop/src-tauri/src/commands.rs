use crate::application;
use crate::domain::{HealthReport, PersistenceCheck};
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
