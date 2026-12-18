use crate::application;
use crate::domain::{HealthReport, PersistenceCheck};
use crate::AppState;

#[tauri::command]
pub async fn get_database_health(
    state: tauri::State<'_, AppState>,
) -> Result<HealthReport, String> {
    application::inspect_health(state.database()?)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn create_persistence_check(
    note: String,
    state: tauri::State<'_, AppState>,
) -> Result<PersistenceCheck, String> {
    application::create_persistence_check(state.database()?, &note, application::unix_time_ms())
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn list_persistence_checks(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<PersistenceCheck>, String> {
    application::list_persistence_checks(state.database()?)
        .await
        .map_err(|error| error.to_string())
}
