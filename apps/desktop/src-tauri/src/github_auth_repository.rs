//! Persistence for non-secret GitHub authorization metadata.
//!
//! `github_connection` has at most one row (`id = 'primary'`). It references the
//! single OS credential-store entry and records expiry timestamps, connection
//! status, and a fixed, secret-free last error. Tokens never appear in SQL.

use sqlx::sqlite::SqlitePool;
use sqlx::Row;

use crate::credential_store::CREDENTIAL_REF;
use crate::github_auth::GitHubConnectionState;
use crate::sources::SourceReason;

#[derive(Debug, Clone)]
pub struct GitHubConnectionRow {
    pub credential_ref: String,
    pub status: GitHubConnectionState,
    pub connected_at: i64,
    pub access_expires_at: i64,
    pub refresh_expires_at: i64,
    pub last_refreshed_at: Option<i64>,
    pub last_error: Option<SourceReason>,
    pub updated_at: i64,
}

pub struct GitHubAuthRepository<'a> {
    pool: &'a SqlitePool,
}

fn inconsistent_status(value: &str) -> sqlx::Error {
    sqlx::Error::Decode(Box::new(std::io::Error::new(
        std::io::ErrorKind::InvalidData,
        format!("invalid github_connection status: {value}"),
    )))
}

impl<'a> GitHubAuthRepository<'a> {
    pub fn new(pool: &'a SqlitePool) -> Self {
        Self { pool }
    }

    pub async fn get_connection(&self) -> Result<Option<GitHubConnectionRow>, sqlx::Error> {
        let row = sqlx::query(
            "SELECT credential_ref, status, connected_at, access_expires_at, \
                    refresh_expires_at, last_refreshed_at, last_error_code, \
                    last_error_message, updated_at \
             FROM github_connection WHERE id = 'primary'",
        )
        .fetch_optional(self.pool)
        .await?;

        let Some(row) = row else {
            return Ok(None);
        };
        let status_text: String = row.try_get("status")?;
        let status = match status_text.as_str() {
            "CONNECTED" => GitHubConnectionState::Connected,
            "REAUTH_REQUIRED" => GitHubConnectionState::ReauthRequired,
            _ => return Err(inconsistent_status(&status_text)),
        };
        let error_code: Option<String> = row.try_get("last_error_code")?;
        let error_message: Option<String> = row.try_get("last_error_message")?;

        Ok(Some(GitHubConnectionRow {
            credential_ref: row.try_get("credential_ref")?,
            status,
            connected_at: row.try_get("connected_at")?,
            access_expires_at: row.try_get("access_expires_at")?,
            refresh_expires_at: row.try_get("refresh_expires_at")?,
            last_refreshed_at: row.try_get("last_refreshed_at")?,
            last_error: error_code.map(|code| SourceReason {
                code,
                message: error_message.unwrap_or_default(),
            }),
            updated_at: row.try_get("updated_at")?,
        }))
    }

    /// Persist a successful device-flow authorization. A prior REAUTH_REQUIRED
    /// row is replaced by a fresh connected identity; only one row can exist.
    pub async fn save_connected(
        &self,
        connected_at: i64,
        access_expires_at: i64,
        refresh_expires_at: i64,
    ) -> Result<(), sqlx::Error> {
        sqlx::query(
            "INSERT INTO github_connection \
             (id, provider, credential_ref, status, connected_at, access_expires_at, \
              refresh_expires_at, last_refreshed_at, last_error_code, last_error_message, \
              updated_at) \
             VALUES ('primary', 'github.com', ?, 'CONNECTED', ?, ?, ?, NULL, NULL, NULL, ?) \
             ON CONFLICT(id) DO UPDATE SET \
                credential_ref = excluded.credential_ref, \
                status = 'CONNECTED', \
                connected_at = excluded.connected_at, \
                access_expires_at = excluded.access_expires_at, \
                refresh_expires_at = excluded.refresh_expires_at, \
                last_refreshed_at = NULL, \
                last_error_code = NULL, \
                last_error_message = NULL, \
                updated_at = excluded.updated_at",
        )
        .bind(CREDENTIAL_REF)
        .bind(connected_at)
        .bind(access_expires_at)
        .bind(refresh_expires_at)
        .bind(connected_at)
        .execute(self.pool)
        .await?;
        Ok(())
    }

    /// Persist rotated expiry timestamps after a refresh; connected_at and
    /// credential_ref stay unchanged because this is the same authorization.
    pub async fn save_refreshed(
        &self,
        now: i64,
        access_expires_at: i64,
        refresh_expires_at: i64,
    ) -> Result<(), sqlx::Error> {
        sqlx::query(
            "UPDATE github_connection \
             SET status = 'CONNECTED', access_expires_at = ?, refresh_expires_at = ?, \
                 last_refreshed_at = ?, last_error_code = NULL, last_error_message = NULL, \
                 updated_at = ? \
             WHERE id = 'primary'",
        )
        .bind(access_expires_at)
        .bind(refresh_expires_at)
        .bind(now)
        .bind(now)
        .execute(self.pool)
        .await?;
        Ok(())
    }

    pub async fn mark_reauth_required(
        &self,
        error: &SourceReason,
        now: i64,
    ) -> Result<(), sqlx::Error> {
        sqlx::query(
            "UPDATE github_connection \
             SET status = 'REAUTH_REQUIRED', last_error_code = ?, last_error_message = ?, \
                 updated_at = ? \
             WHERE id = 'primary'",
        )
        .bind(&error.code)
        .bind(&error.message)
        .bind(now)
        .execute(self.pool)
        .await?;
        Ok(())
    }

    /// Keep the connection and credentials, but remember the last request
    /// failure shown beside the connection. This never changes Source Health.
    pub async fn mark_transient_error(
        &self,
        error: &SourceReason,
        now: i64,
    ) -> Result<(), sqlx::Error> {
        sqlx::query(
            "UPDATE github_connection \
             SET last_error_code = ?, last_error_message = ?, updated_at = ? \
             WHERE id = 'primary'",
        )
        .bind(&error.code)
        .bind(&error.message)
        .bind(now)
        .execute(self.pool)
        .await?;
        Ok(())
    }

    pub async fn delete_connection(&self) -> Result<(), sqlx::Error> {
        sqlx::query("DELETE FROM github_connection WHERE id = 'primary'")
            .execute(self.pool)
            .await?;
        Ok(())
    }
}
