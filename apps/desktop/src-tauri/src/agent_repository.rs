//! SQLx persistence for AgentProvider static metadata and AgentSession snapshots.
//! External session ids are unique per provider; project_id is preserved here and
//! is never guessed by the collector.

use std::collections::{HashMap, HashSet};
use std::io::ErrorKind;

use serde::{Deserialize, Serialize};
use sqlx::sqlite::{SqliteConnection, SqlitePool, SqliteRow};
use sqlx::Row;
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum AgentSessionStatus {
    Active,
    Completed,
    Failed,
    Unknown,
}

impl AgentSessionStatus {
    pub fn as_db_str(self) -> &'static str {
        match self {
            Self::Active => "ACTIVE",
            Self::Completed => "COMPLETED",
            Self::Failed => "FAILED",
            Self::Unknown => "UNKNOWN",
        }
    }

    pub fn from_db_str(value: &str) -> Option<Self> {
        match value {
            "ACTIVE" => Some(Self::Active),
            "COMPLETED" => Some(Self::Completed),
            "FAILED" => Some(Self::Failed),
            "UNKNOWN" => Some(Self::Unknown),
            _ => None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct AgentProviderRow {
    pub id: String,
    pub provider_key: String,
    pub display_name: String,
    pub adapter_key: String,
}

#[derive(Debug, Clone)]
pub struct AgentSessionRow {
    pub id: String,
    pub provider_id: String,
    pub external_session_id: String,
    pub project_id: Option<String>,
    pub project_association_source: Option<String>,
    pub working_directory_canonical: Option<String>,
    pub source_group_key: Option<String>,
    pub source_group_label: Option<String>,
    pub title: Option<String>,
    pub working_directory: Option<String>,
    pub source_reference: Option<String>,
    pub status: AgentSessionStatus,
    pub started_at: Option<i64>,
    pub ended_at: Option<i64>,
    pub last_activity_at: Option<i64>,
    pub collected_at: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

/// The only fields the Codex metadata collector currently has evidence for.
/// `ended_at` and `last_activity_at` stay unknown, and `status` stays UNKNOWN.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentSessionInput {
    pub external_session_id: String,
    pub title: Option<String>,
    pub working_directory: Option<String>,
    pub working_directory_canonical: Option<String>,
    pub source_group_key: Option<String>,
    pub source_group_label: Option<String>,
    pub source_reference: Option<String>,
    pub started_at: Option<i64>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AgentApplyChanges {
    pub inserted: usize,
    pub updated: usize,
    pub unchanged: usize,
}

fn inconsistent(message: &str) -> sqlx::Error {
    sqlx::Error::Decode(Box::new(std::io::Error::new(
        ErrorKind::InvalidData,
        message.to_string(),
    )))
}

fn session_from_row(row: &SqliteRow) -> Result<AgentSessionRow, sqlx::Error> {
    let status_text: String = row.try_get("status")?;
    let status = AgentSessionStatus::from_db_str(&status_text)
        .ok_or_else(|| inconsistent("agent_sessions.status"))?;
    Ok(AgentSessionRow {
        id: row.try_get("id")?,
        provider_id: row.try_get("provider_id")?,
        external_session_id: row.try_get("external_session_id")?,
        project_id: row.try_get("project_id")?,
        project_association_source: row.try_get("project_association_source")?,
        working_directory_canonical: row.try_get("working_directory_canonical")?,
        source_group_key: row.try_get("source_group_key")?,
        source_group_label: row.try_get("source_group_label")?,
        title: row.try_get("title")?,
        working_directory: row.try_get("working_directory")?,
        source_reference: row.try_get("source_reference")?,
        status,
        started_at: row.try_get("started_at")?,
        ended_at: row.try_get("ended_at")?,
        last_activity_at: row.try_get("last_activity_at")?,
        collected_at: row.try_get("collected_at")?,
        created_at: row.try_get("created_at")?,
        updated_at: row.try_get("updated_at")?,
    })
}

pub(crate) const SESSION_COLUMNS: &str = "id, provider_id, external_session_id, project_id, \
    project_association_source, working_directory_canonical, source_group_key, \
    source_group_label, title, working_directory, source_reference, status, started_at, \
    ended_at, last_activity_at, collected_at, created_at, updated_at";

pub struct AgentRepository<'a> {
    pool: &'a SqlitePool,
}

impl<'a> AgentRepository<'a> {
    pub fn new(pool: &'a SqlitePool) -> Self {
        Self { pool }
    }

    pub async fn list_providers(&self) -> Result<Vec<AgentProviderRow>, sqlx::Error> {
        let rows = sqlx::query(
            "SELECT id, provider_key, display_name, adapter_key \
             FROM agent_providers ORDER BY created_at, id",
        )
        .fetch_all(self.pool)
        .await?;
        rows.iter()
            .map(|row| {
                Ok(AgentProviderRow {
                    id: row.try_get("id")?,
                    provider_key: row.try_get("provider_key")?,
                    display_name: row.try_get("display_name")?,
                    adapter_key: row.try_get("adapter_key")?,
                })
            })
            .collect()
    }

    pub async fn list_sessions(
        &self,
        provider_id: &str,
    ) -> Result<Vec<AgentSessionRow>, sqlx::Error> {
        let query = format!(
            "SELECT {SESSION_COLUMNS} FROM agent_sessions WHERE provider_id = ? \
             ORDER BY (started_at IS NULL) ASC, started_at DESC, id ASC"
        );
        let rows = sqlx::query(&query)
            .bind(provider_id)
            .fetch_all(self.pool)
            .await?;
        rows.iter().map(session_from_row).collect()
    }

    pub(crate) async fn list_all_sessions_in(
        connection: &mut SqliteConnection,
    ) -> Result<Vec<AgentSessionRow>, sqlx::Error> {
        let query = format!("SELECT {SESSION_COLUMNS} FROM agent_sessions ORDER BY id");
        let rows = sqlx::query(&query).fetch_all(&mut *connection).await?;
        rows.iter().map(session_from_row).collect()
    }
}

/// Apply an already-read snapshot batch on a caller-owned transaction connection.
/// All rows that were successfully read get `collected_at` advanced. `updated_at`
/// changes only when a source-explicit field changed. Existing rows missing from
/// one scan are deliberately kept; a failed/missing file is not deletion evidence.
pub(crate) async fn apply_scan_in(
    connection: &mut SqliteConnection,
    provider_id: &str,
    sessions: &[AgentSessionInput],
    grouping_available: bool,
    now: i64,
) -> Result<AgentApplyChanges, sqlx::Error> {
    let query = format!("SELECT {SESSION_COLUMNS} FROM agent_sessions WHERE provider_id = ?");
    let existing_rows = sqlx::query(&query)
        .bind(provider_id)
        .fetch_all(&mut *connection)
        .await?;
    let mut existing: HashMap<String, AgentSessionRow> = HashMap::new();
    for row in &existing_rows {
        let parsed = session_from_row(row)?;
        existing.insert(parsed.external_session_id.clone(), parsed);
    }

    let mut changes = AgentApplyChanges::default();
    let mut seen = HashSet::new();
    for input in sessions {
        if !seen.insert(input.external_session_id.as_str()) {
            continue;
        }
        if let Some(row) = existing.get(&input.external_session_id) {
            let working_directory_canonical = if row.working_directory == input.working_directory {
                input
                    .working_directory_canonical
                    .clone()
                    .or_else(|| row.working_directory_canonical.clone())
            } else {
                input.working_directory_canonical.clone()
            };
            let source_group_key = if grouping_available {
                input.source_group_key.clone()
            } else {
                row.source_group_key.clone()
            };
            let source_group_label = if grouping_available {
                input.source_group_label.clone()
            } else {
                row.source_group_label.clone()
            };
            let unchanged = row.title == input.title
                && row.working_directory == input.working_directory
                && row.working_directory_canonical == working_directory_canonical
                && row.source_group_key == source_group_key
                && row.source_group_label == source_group_label
                && row.source_reference == input.source_reference
                && row.started_at == input.started_at
                && row.status == AgentSessionStatus::Unknown
                && row.ended_at.is_none()
                && row.last_activity_at.is_none();
            if unchanged {
                sqlx::query("UPDATE agent_sessions SET collected_at = ? WHERE id = ?")
                    .bind(now)
                    .bind(&row.id)
                    .execute(&mut *connection)
                    .await?;
                changes.unchanged += 1;
            } else {
                sqlx::query(
                    "UPDATE agent_sessions \
                     SET title = ?, working_directory = ?, working_directory_canonical = ?, \
                         source_group_key = ?, source_group_label = ?, source_reference = ?, \
                         status = 'UNKNOWN', started_at = ?, ended_at = NULL, \
                         last_activity_at = NULL, collected_at = ?, updated_at = ? \
                     WHERE id = ?",
                )
                .bind(&input.title)
                .bind(&input.working_directory)
                .bind(&working_directory_canonical)
                .bind(&source_group_key)
                .bind(&source_group_label)
                .bind(&input.source_reference)
                .bind(input.started_at)
                .bind(now)
                .bind(now)
                .bind(&row.id)
                .execute(&mut *connection)
                .await?;
                changes.updated += 1;
            }
        } else {
            let id = Uuid::new_v4().to_string();
            sqlx::query(
                "INSERT INTO agent_sessions \
                 (id, provider_id, external_session_id, project_id, title, \
                  working_directory, working_directory_canonical, \
                  source_group_key, source_group_label, source_reference, status, started_at, ended_at, \
                  last_activity_at, collected_at, created_at, updated_at) \
                 VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, 'UNKNOWN', ?, NULL, NULL, ?, ?, ?)",
            )
            .bind(id)
            .bind(provider_id)
            .bind(&input.external_session_id)
            .bind(&input.title)
            .bind(&input.working_directory)
            .bind(&input.working_directory_canonical)
            .bind(&input.source_group_key)
            .bind(&input.source_group_label)
            .bind(&input.source_reference)
            .bind(input.started_at)
            .bind(now)
            .bind(now)
            .bind(now)
            .execute(&mut *connection)
            .await?;
            changes.inserted += 1;
        }
    }
    crate::agent_projects::reconcile_auto_associations_in(connection, now).await?;
    Ok(changes)
}
