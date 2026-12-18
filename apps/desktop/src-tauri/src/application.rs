use std::io::{Error, ErrorKind};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::database::{AppError, Database};
use crate::domain::{HealthReport, HealthState, PersistenceCheck};
use crate::repositories::{HealthRepository, PersistenceRepository};

pub const MAX_NOTE_CHARS: usize = 280;

pub fn unix_time_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or_default()
}

pub async fn inspect_health(database: &Database) -> Result<HealthReport, AppError> {
    let repository = HealthRepository::new(database.pool());
    let sqlite_version = repository.sqlite_version().await?;
    let journal_mode = repository.journal_mode().await?;
    let foreign_keys = repository.foreign_keys().await?;
    let migrations = repository.migrations().await?;
    let migration_version = migrations
        .last()
        .map(|migration| migration.version)
        .unwrap_or(0);

    let healthy = journal_mode.eq_ignore_ascii_case("wal")
        && foreign_keys
        && !migrations.is_empty()
        && migrations.iter().all(|migration| migration.success);

    Ok(HealthReport {
        state: if healthy {
            HealthState::Ready
        } else {
            HealthState::Attention
        },
        database_path: database.path().to_string_lossy().into_owned(),
        sqlite_version,
        journal_mode: journal_mode.to_lowercase(),
        foreign_keys,
        migration_version,
        migrations,
        checked_at: unix_time_ms(),
    })
}

pub async fn create_persistence_check(
    database: &Database,
    note: &str,
    created_at: i64,
) -> Result<PersistenceCheck, AppError> {
    let note = note.trim();
    if note.is_empty() {
        return Err(Error::new(ErrorKind::InvalidInput, "保存内容不能为空").into());
    }
    if note.chars().count() > MAX_NOTE_CHARS {
        return Err(Error::new(
            ErrorKind::InvalidInput,
            format!("保存内容不能超过 {MAX_NOTE_CHARS} 个字符"),
        )
        .into());
    }

    let check = PersistenceCheck {
        id: uuid::Uuid::new_v4().to_string(),
        note: note.to_string(),
        created_at,
    };
    PersistenceRepository::new(database.pool())
        .insert(&check)
        .await?;
    Ok(check)
}

pub async fn list_persistence_checks(
    database: &Database,
) -> Result<Vec<PersistenceCheck>, AppError> {
    Ok(PersistenceRepository::new(database.pool()).list().await?)
}
