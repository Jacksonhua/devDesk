use std::fmt;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use sqlx::migrate::Migrator;
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePool, SqlitePoolOptions};

pub type AppError = Box<dyn std::error::Error + Send + Sync>;

pub(crate) static MIGRATOR: Migrator = sqlx::migrate!("./migrations");

/// The part of database initialization that failed. Keeping the phase lets startup logging
/// and recovery guidance distinguish "cannot reach the data directory/file" from
/// "file opened, migration did not succeed".
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DatabaseInitPhase {
    Directory,
    Open,
    Migrate,
}

impl DatabaseInitPhase {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Directory => "directory",
            Self::Open => "open",
            Self::Migrate => "migrate",
        }
    }
}

impl fmt::Display for DatabaseInitPhase {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.as_str())
    }
}

/// Initialization error with an explicit phase and the underlying SQLite / IO reason.
#[derive(Debug)]
pub struct DatabaseInitError {
    phase: DatabaseInitPhase,
    source: AppError,
}

impl DatabaseInitError {
    fn new(phase: DatabaseInitPhase, source: impl Into<AppError>) -> Self {
        Self {
            phase,
            source: source.into(),
        }
    }

    pub fn phase(&self) -> DatabaseInitPhase {
        self.phase
    }

    /// The raw technical reason (may contain a local path). Only expose it to logs or UI
    /// after passing it through the documented sanitizer.
    pub fn reason(&self) -> String {
        self.source.to_string()
    }
}

impl fmt::Display for DatabaseInitError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            formatter,
            "database {} initialization failed: {}",
            self.phase, self.source
        )
    }
}

impl std::error::Error for DatabaseInitError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        Some(self.source.as_ref())
    }
}

/// The connection pool is an `Arc` internally, so cloning is cheap and lets command
/// handlers use the pool without holding the app-state lock across await points.
#[derive(Clone)]
pub struct Database {
    pool: SqlitePool,
    path: PathBuf,
}

impl Database {
    pub fn pool(&self) -> &SqlitePool {
        &self.pool
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub async fn close(&self) {
        self.pool.close().await;
    }
}

pub fn database_file(app_data_root: &Path) -> PathBuf {
    app_data_root.join("data").join("devdesk.db")
}

/// `(latest version, number of embedded migrations)` for startup diagnostics.
pub fn migration_summary() -> (i64, usize) {
    let mut latest = 0i64;
    let mut count = 0usize;
    for migration in MIGRATOR.iter() {
        latest = latest.max(migration.version);
        count += 1;
    }
    (latest, count)
}

pub async fn initialize_database(app_data_root: &Path) -> Result<Database, DatabaseInitError> {
    let path = database_file(app_data_root);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| DatabaseInitError::new(DatabaseInitPhase::Directory, error))?;
    }

    let options = SqliteConnectOptions::new()
        .filename(&path)
        .create_if_missing(true)
        .foreign_keys(true)
        .journal_mode(SqliteJournalMode::Wal)
        .busy_timeout(Duration::from_secs(5));

    let pool = SqlitePoolOptions::new()
        .max_connections(5)
        .connect_with(options)
        .await
        .map_err(|error| DatabaseInitError::new(DatabaseInitPhase::Open, error))?;

    if let Err(error) = MIGRATOR.run(&pool).await {
        pool.close().await;
        return Err(DatabaseInitError::new(DatabaseInitPhase::Migrate, error));
    }

    Ok(Database { pool, path })
}
