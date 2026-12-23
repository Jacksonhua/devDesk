//! SQLx persistence for AgentProvider static metadata and AgentSession snapshots.
//! External session ids are unique per provider; project_id is preserved here and
//! is never guessed by the collector.

use std::collections::{HashMap, HashSet};
use std::io::ErrorKind;

use serde::{Deserialize, Serialize};
use serde_json::json;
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
    pub status_native: Option<String>,
    pub status_observed_at: Option<i64>,
    pub status_cursor: Option<String>,
    pub status_processed_count: Option<i64>,
    pub started_at: Option<i64>,
    pub ended_at: Option<i64>,
    pub last_activity_at: Option<i64>,
    pub collected_at: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

/// One provider lifecycle observation in file order. The adapter maps the native
/// event to a standard state; the token is an opaque identity derived only from
/// metadata (never from message content) so a later scan can process the tail.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentStatusObservation {
    pub token: String,
    pub status: AgentSessionStatus,
    pub native_status: String,
    pub occurred_at: Option<i64>,
    pub time_source: Option<String>,
}

pub const AGENT_SESSION_STARTED_EVENT: &str = "AGENT_SESSION_STARTED";
pub const AGENT_SESSION_COMPLETED_EVENT: &str = "AGENT_SESSION_COMPLETED";
pub const AGENT_SESSION_FAILED_EVENT: &str = "AGENT_SESSION_FAILED";
pub const AGENT_SESSION_INTERRUPTED_EVENT: &str = "AGENT_SESSION_INTERRUPTED";

struct StatusTransition {
    from: AgentSessionStatus,
    observation: AgentStatusObservation,
}

struct StatusPlan {
    status: AgentSessionStatus,
    native_status: Option<String>,
    observed_at: Option<i64>,
    cursor: Option<String>,
    processed_count: Option<i64>,
    transitions: Vec<StatusTransition>,
}

impl StatusPlan {
    fn preserve(row: &AgentSessionRow) -> Self {
        Self {
            status: row.status,
            native_status: row.status_native.clone(),
            observed_at: row.status_observed_at,
            cursor: row.status_cursor.clone(),
            processed_count: row.status_processed_count,
            transitions: Vec::new(),
        }
    }

    /// First successful status-aware scan establishes the baseline: the current
    /// observed state is stored, but no ActivityEvent is fabricated for history.
    fn baseline(observations: &[AgentStatusObservation], now: i64) -> Self {
        let last = observations.last();
        Self {
            status: last.map_or(AgentSessionStatus::Unknown, |observation| {
                observation.status
            }),
            native_status: last.map(|observation| observation.native_status.clone()),
            observed_at: last.map(|_| now),
            cursor: last.map(|observation| observation.token.clone()),
            processed_count: Some(observations.len() as i64),
            transitions: Vec::new(),
        }
    }

    /// First successful snapshot-mode scan: store the current state but do not
    /// fabricate an activity event. The count stays zero so a later snapshot can
    /// be compared directly with the persisted state.
    fn snapshot_baseline(observations: &[AgentStatusObservation], now: i64) -> Self {
        let mut plan = Self::baseline(observations, now);
        plan.processed_count = Some(0);
        plan
    }
}

/// The only fields the Codex metadata collector currently has evidence for.
/// `ended_at` and `last_activity_at` stay unknown. Status is only set by the
/// repository from explicit status observations; no evidence keeps UNKNOWN.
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
    pub status_observations: Vec<AgentStatusObservation>,
    pub status_scan_complete: bool,
    /// Snapshot providers (for example OpenCode) report only their latest
    /// lifecycle state. Appending-history providers keep the default cursor
    /// semantics; snapshot scans compare the latest observation with the
    /// persisted status and always leave the processed count at zero.
    pub status_is_snapshot: bool,
    pub ended_at: Option<i64>,
    pub last_activity_at: Option<i64>,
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
        status_native: row.try_get("status_native")?,
        status_observed_at: row.try_get("status_observed_at")?,
        status_cursor: row.try_get("status_cursor")?,
        status_processed_count: row.try_get("status_processed_count")?,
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
    source_group_label, title, working_directory, source_reference, status, status_native, \
    status_observed_at, status_cursor, status_processed_count, started_at, \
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

    pub async fn get_session(
        &self,
        session_id: &str,
    ) -> Result<Option<AgentSessionRow>, sqlx::Error> {
        let query = format!("SELECT {SESSION_COLUMNS} FROM agent_sessions WHERE id = ?");
        let row = sqlx::query(&query)
            .bind(session_id)
            .fetch_optional(self.pool)
            .await?;
        row.as_ref().map(session_from_row).transpose()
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
            let plan = plan_status_update(row, input, now);
            let content_changed = row.title != input.title
                || row.working_directory != input.working_directory
                || row.working_directory_canonical != working_directory_canonical
                || row.source_group_key != source_group_key
                || row.source_group_label != source_group_label
                || row.source_reference != input.source_reference
                || row.started_at != input.started_at
                || row.status != plan.status
                || row.status_native != plan.native_status
                || row.status_cursor != plan.cursor
                || row.status_processed_count != plan.processed_count
                || row.ended_at != input.ended_at
                || row.last_activity_at != input.last_activity_at;
            if !content_changed {
                sqlx::query(
                    "UPDATE agent_sessions SET collected_at = ?, status_observed_at = ? WHERE id = ?",
                )
                .bind(now)
                .bind(plan.observed_at)
                .bind(&row.id)
                .execute(&mut *connection)
                .await?;
                changes.unchanged += 1;
            } else {
                sqlx::query(
                    "UPDATE agent_sessions \
                     SET title = ?, working_directory = ?, working_directory_canonical = ?, \
                         source_group_key = ?, source_group_label = ?, source_reference = ?, \
                         status = ?, status_native = ?, status_observed_at = ?, status_cursor = ?, \
                         status_processed_count = ?, started_at = ?, ended_at = ?, \
                         last_activity_at = ?, collected_at = ?, updated_at = ? \
                     WHERE id = ?",
                )
                .bind(&input.title)
                .bind(&input.working_directory)
                .bind(&working_directory_canonical)
                .bind(&source_group_key)
                .bind(&source_group_label)
                .bind(&input.source_reference)
                .bind(plan.status.as_db_str())
                .bind(&plan.native_status)
                .bind(plan.observed_at)
                .bind(&plan.cursor)
                .bind(plan.processed_count)
                .bind(input.started_at)
                .bind(input.ended_at)
                .bind(input.last_activity_at)
                .bind(now)
                .bind(now)
                .bind(&row.id)
                .execute(&mut *connection)
                .await?;
                changes.updated += 1;
            }
            for transition in &plan.transitions {
                insert_status_transition_event(&mut *connection, row, transition, now).await?;
            }
        } else {
            let id = Uuid::new_v4().to_string();
            let plan = if input.status_scan_complete {
                if input.status_is_snapshot {
                    StatusPlan::snapshot_baseline(&input.status_observations, now)
                } else {
                    StatusPlan::baseline(&input.status_observations, now)
                }
            } else {
                StatusPlan {
                    status: AgentSessionStatus::Unknown,
                    native_status: None,
                    observed_at: None,
                    cursor: None,
                    processed_count: None,
                    transitions: Vec::new(),
                }
            };
            sqlx::query(
                "INSERT INTO agent_sessions \
                 (id, provider_id, external_session_id, project_id, title, \
                  working_directory, working_directory_canonical, \
                  source_group_key, source_group_label, source_reference, status, \
                  status_native, status_observed_at, status_cursor, status_processed_count, \
                  started_at, ended_at, last_activity_at, collected_at, created_at, updated_at) \
                 VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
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
            .bind(plan.status.as_db_str())
            .bind(&plan.native_status)
            .bind(plan.observed_at)
            .bind(&plan.cursor)
            .bind(plan.processed_count)
            .bind(input.started_at)
            .bind(input.ended_at)
            .bind(input.last_activity_at)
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

fn plan_status_update(row: &AgentSessionRow, input: &AgentSessionInput, now: i64) -> StatusPlan {
    if !input.status_scan_complete {
        return StatusPlan::preserve(row);
    }
    if input.status_is_snapshot {
        if row.status_processed_count.is_none() {
            return StatusPlan::snapshot_baseline(&input.status_observations, now);
        }
        let Some(observation) = input.status_observations.last() else {
            // Snapshot providers expose no lifecycle fields for this row. Keep
            // the last reliable state instead of turning absence into UNKNOWN.
            return StatusPlan::preserve(row);
        };
        let transitions = if observation.status != row.status {
            vec![StatusTransition {
                from: row.status,
                observation: observation.clone(),
            }]
        } else {
            Vec::new()
        };
        return StatusPlan {
            status: observation.status,
            native_status: Some(observation.native_status.clone()),
            observed_at: Some(now),
            cursor: Some(observation.token.clone()),
            processed_count: Some(0),
            transitions,
        };
    }
    let observations = &input.status_observations;
    let Some(previous_count) = row.status_processed_count else {
        // Rows observed before status evidence existed establish a baseline on
        // their first complete status-aware scan.
        return StatusPlan::baseline(observations, now);
    };
    let Ok(previous_count) = usize::try_from(previous_count) else {
        return StatusPlan::preserve(row);
    };
    let prefix_matches = previous_count <= observations.len()
        && (previous_count == 0
            || observations
                .get(previous_count.saturating_sub(1))
                .is_some_and(|observation| Some(&observation.token) == row.status_cursor.as_ref()));
    if !prefix_matches {
        // The source file was trimmed/replaced or the cursor is not present.
        // Missing evidence is not a transition: keep the last reliable state.
        return StatusPlan::preserve(row);
    }
    let new_observations = &observations[previous_count..];
    let mut current = row.status;
    let mut transitions = Vec::new();
    for observation in new_observations {
        if observation.status != current {
            transitions.push(StatusTransition {
                from: current,
                observation: observation.clone(),
            });
        }
        current = observation.status;
    }
    let has_evidence = !observations.is_empty();
    StatusPlan {
        status: current,
        native_status: new_observations
            .last()
            .map(|observation| observation.native_status.clone())
            .or_else(|| row.status_native.clone()),
        observed_at: if has_evidence {
            Some(now)
        } else {
            row.status_observed_at
        },
        cursor: observations
            .last()
            .map(|observation| observation.token.clone())
            .or_else(|| row.status_cursor.clone()),
        processed_count: Some(observations.len() as i64),
        transitions,
    }
}

fn status_event_copy(status: AgentSessionStatus) -> (&'static str, &'static str) {
    match status {
        AgentSessionStatus::Active => (AGENT_SESSION_STARTED_EVENT, "Agent 会话开始运行"),
        AgentSessionStatus::Completed => (AGENT_SESSION_COMPLETED_EVENT, "Agent 会话已完成"),
        AgentSessionStatus::Failed => (AGENT_SESSION_FAILED_EVENT, "Agent 会话失败"),
        AgentSessionStatus::Unknown => (
            AGENT_SESSION_INTERRUPTED_EVENT,
            "Agent 会话回合被中断，状态未知",
        ),
    }
}

async fn insert_status_transition_event(
    connection: &mut SqliteConnection,
    session: &AgentSessionRow,
    transition: &StatusTransition,
    now: i64,
) -> Result<(), sqlx::Error> {
    let observation = &transition.observation;
    let (event_type, title) = status_event_copy(observation.status);
    let description = format!(
        "会话 {} 的状态由 {} 变为 {}（来源：{}）。",
        session.external_session_id,
        transition.from.as_db_str(),
        observation.status.as_db_str(),
        observation.native_status
    );
    let payload = json!({
        "fromStatus": transition.from.as_db_str(),
        "toStatus": observation.status.as_db_str(),
        "nativeStatus": observation.native_status,
        "evidenceAt": observation.occurred_at,
    })
    .to_string();
    let dedupe_key = format!(
        "agent_session:{}:{}:{}>{}",
        session.id,
        observation.token,
        transition.from.as_db_str(),
        observation.status.as_db_str()
    );
    let time_source = observation
        .occurred_at
        .and(observation.time_source.as_deref());
    sqlx::query(
        "INSERT INTO activity_events \
         (id, project_id, source_type, source_id, event_type, title, description, payload_json, \
          occurred_at, collected_at, time_source, is_backfilled, dedupe_key) \
         VALUES (?, ?, 'AGENT', ?, ?, ?, ?, ?, ?, ?, ?, 0, ?) \
         ON CONFLICT(dedupe_key) DO NOTHING",
    )
    .bind(Uuid::new_v4().to_string())
    .bind(session.project_id.as_deref())
    .bind(&session.id)
    .bind(event_type)
    .bind(title)
    .bind(description)
    .bind(payload)
    .bind(observation.occurred_at)
    .bind(now)
    .bind(time_source)
    .bind(dedupe_key)
    .execute(&mut *connection)
    .await?;
    Ok(())
}
