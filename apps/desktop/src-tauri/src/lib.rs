pub mod application;
pub mod commands;
pub mod database;
pub mod domain;
pub mod logging;
pub mod repositories;
pub mod startup;

use std::sync::{RwLock, RwLockReadGuard};

use tauri::Manager;

use crate::database::Database;
use crate::startup::{StartupOutcome, StartupPaths, StartupStatus};

struct AppStateInner {
    database: Option<Database>,
    status: StartupStatus,
}

/// Process-wide application state. It holds either a genuinely initialized database or the
/// real startup failure. `database()` can never invent a ready state.
pub struct AppState {
    inner: RwLock<AppStateInner>,
    paths: StartupPaths,
}

impl AppState {
    pub fn new(paths: StartupPaths, outcome: StartupOutcome) -> Self {
        Self {
            inner: RwLock::new(AppStateInner {
                database: outcome.database,
                status: outcome.status,
            }),
            paths,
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

    /// Re-runs the real database initialization after the user repairs the underlying
    /// problem (for example removes a blocking file or frees disk space). Returns the new
    /// status; a failure remains a failure until an initialization actually succeeds.
    pub async fn retry_startup(&self) -> StartupStatus {
        if matches!(self.startup_status(), StartupStatus::Ready) {
            return StartupStatus::Ready;
        }

        let outcome = startup::initialize(&self.paths).await;
        let status = outcome.status.clone();
        {
            let mut inner = self
                .inner
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            inner.database = outcome.database;
            inner.status = status.clone();
        }
        status
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_clipboard_manager::init())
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
            commands::get_database_health,
            commands::create_persistence_check,
            commands::list_persistence_checks
        ])
        .run(tauri::generate_context!())
        .expect("error while running DevDesk");
}
