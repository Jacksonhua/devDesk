use sqlx::sqlite::SqlitePool;
use sqlx::Row;

use crate::domain::{MigrationRecord, PersistenceCheck};

pub struct HealthRepository<'a> {
    pool: &'a SqlitePool,
}

impl<'a> HealthRepository<'a> {
    pub fn new(pool: &'a SqlitePool) -> Self {
        Self { pool }
    }

    pub async fn sqlite_version(&self) -> Result<String, sqlx::Error> {
        sqlx::query_scalar("SELECT sqlite_version()")
            .fetch_one(self.pool)
            .await
    }

    pub async fn journal_mode(&self) -> Result<String, sqlx::Error> {
        sqlx::query_scalar("PRAGMA journal_mode")
            .fetch_one(self.pool)
            .await
    }

    pub async fn foreign_keys(&self) -> Result<bool, sqlx::Error> {
        let value: i64 = sqlx::query_scalar("PRAGMA foreign_keys")
            .fetch_one(self.pool)
            .await?;
        Ok(value == 1)
    }

    pub async fn migrations(&self) -> Result<Vec<MigrationRecord>, sqlx::Error> {
        let rows = sqlx::query(
            "SELECT version, description, success FROM _sqlx_migrations ORDER BY version",
        )
        .fetch_all(self.pool)
        .await?;

        rows.iter()
            .map(|row| {
                Ok(MigrationRecord {
                    version: row.try_get("version")?,
                    description: row.try_get("description")?,
                    success: row.try_get("success")?,
                })
            })
            .collect()
    }
}

pub struct PersistenceRepository<'a> {
    pool: &'a SqlitePool,
}

impl<'a> PersistenceRepository<'a> {
    pub fn new(pool: &'a SqlitePool) -> Self {
        Self { pool }
    }

    pub async fn insert(&self, check: &PersistenceCheck) -> Result<(), sqlx::Error> {
        sqlx::query("INSERT INTO persistence_checks (id, note, created_at) VALUES (?, ?, ?)")
            .bind(&check.id)
            .bind(&check.note)
            .bind(check.created_at)
            .execute(self.pool)
            .await?;
        Ok(())
    }

    pub async fn list(&self) -> Result<Vec<PersistenceCheck>, sqlx::Error> {
        let rows = sqlx::query(
            "SELECT id, note, created_at FROM persistence_checks ORDER BY created_at DESC, id ASC",
        )
        .fetch_all(self.pool)
        .await?;

        rows.iter()
            .map(|row| {
                Ok(PersistenceCheck {
                    id: row.try_get("id")?,
                    note: row.try_get("note")?,
                    created_at: row.try_get("created_at")?,
                })
            })
            .collect()
    }
}
