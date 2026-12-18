pub mod application;
pub mod commands;
pub mod database;
pub mod domain;
pub mod repositories;

use tauri::Manager;

pub struct AppState {
    database: Option<database::Database>,
    startup_error: Option<String>,
}

impl AppState {
    pub fn database(&self) -> Result<&database::Database, String> {
        self.database.as_ref().ok_or_else(|| {
            self.startup_error
                .clone()
                .unwrap_or_else(|| "本地数据库尚未初始化".to_string())
        })
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let app_data = app.path().app_data_dir()?;
            let state =
                match tauri::async_runtime::block_on(database::initialize_database(&app_data)) {
                    Ok(database) => AppState {
                        database: Some(database),
                        startup_error: None,
                    },
                    Err(error) => {
                        eprintln!("DevDesk database initialization failed: {error}");
                        AppState {
                            database: None,
                            startup_error: Some(format!("本地数据库初始化失败：{error}")),
                        }
                    }
                };
            app.manage(state);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_database_health,
            commands::create_persistence_check,
            commands::list_persistence_checks
        ])
        .run(tauri::generate_context!())
        .expect("error while running DevDesk");
}
