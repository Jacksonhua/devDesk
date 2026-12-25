//! SQLx persistence for Source runtime state, sync history and per-run coverage.
//!
//! A Source owns its enabled flag and last known health. Each sync record and all
//! of its coverage rows are written in one transaction; a coverage row can only
//! carry a confirmation timestamp when that scope was actually refreshed.

use std::collections::HashMap;

use sqlx::sqlite::{SqliteConnection, SqlitePool, SqliteRow};
use sqlx::Row;
use uuid::Uuid;

use crate::sources::{
    SourceHealthStatus, SourcePolicy, SourceReason, SourceType, SyncCoverageView, SyncRecordView,
    SyncResult,
};

#[derive(Debug, Clone)]
pub struct SourceRow {
    pub id: String,
    pub source_type: SourceType,
    pub provider_key: Option<String>,
    pub display_name: String,
    pub enabled: bool,
    pub health: SourceHealthStatus,
    pub health_reason: Option<SourceReason>,
    pub health_checked_at: Option<i64>,
    pub config_json: String,
    pub refresh_interval_ms: i64,
    pub refresh_ttl_ms: i64,
}

/// A scope in one concrete sync run. `confirmed_at` must be `Some` iff `refreshed`.
#[derive(Debug, Clone)]
pub struct NewCoverage {
    pub scope_key: String,
    pub scope_label: String,
    pub refreshed: bool,
    pub confirmed_at: Option<i64>,
    pub reason: Option<SourceReason>,
}

#[derive(Debug, Clone)]
pub struct NewSyncRecord {
    pub source_id: String,
    pub started_at: i64,
    pub finished_at: i64,
    pub result: SyncResult,
    pub error: Option<SourceReason>,
    pub coverage: Vec<NewCoverage>,
}

#[derive(Debug, Clone)]
pub struct ActiveGitScope {
    pub path_id: String,
    pub project_id: String,
    pub project_name: String,
    pub root_path: String,
}

pub struct SourceRepository<'a> {
    pool: &'a SqlitePool,
}

fn inconsistent(message: &str) -> sqlx::Error {
    sqlx::Error::Decode(Box::new(std::io::Error::new(
        std::io::ErrorKind::InvalidData,
        message.to_string(),
    )))
}

fn string_column(row: &SqliteRow, name: &str) -> Result<String, sqlx::Error> {
    row.try_get(name)
}

fn optional_reason(code: Option<String>, message: Option<String>) -> Option<SourceReason> {
    code.map(|code| SourceReason {
        code,
        message: message.unwrap_or_default(),
    })
}

fn source_from_row(row: &SqliteRow) -> Result<SourceRow, sqlx::Error> {
    let source_type_text = string_column(row, "source_type")?;
    let source_type =
        SourceType::from_db_str(&source_type_text).ok_or_else(|| inconsistent("source_type"))?;
    let health_text = string_column(row, "health")?;
    let health =
        SourceHealthStatus::from_db_str(&health_text).ok_or_else(|| inconsistent("health"))?;
    let enabled_value: i64 = row.try_get("enabled")?;

    Ok(SourceRow {
        id: string_column(row, "id")?,
        source_type,
        provider_key: row.try_get("provider_key")?,
        display_name: string_column(row, "display_name")?,
        enabled: enabled_value != 0,
        health,
        health_reason: optional_reason(
            row.try_get("health_reason_code")?,
            row.try_get("health_reason_message")?,
        ),
        health_checked_at: row.try_get("health_checked_at")?,
        config_json: string_column(row, "config_json")?,
        refresh_interval_ms: row.try_get("refresh_interval_ms")?,
        refresh_ttl_ms: row.try_get("refresh_ttl_ms")?,
    })
}

async fn insert_sync_rows(
    connection: &mut SqliteConnection,
    sync: &NewSyncRecord,
) -> Result<String, sqlx::Error> {
    let sync_id = Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO source_sync_records \
         (id, source_id, started_at, finished_at, result, error_code, error_message) \
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&sync_id)
    .bind(&sync.source_id)
    .bind(sync.started_at)
    .bind(sync.finished_at)
    .bind(sync.result.as_db_str())
    .bind(sync.error.as_ref().map(|reason| reason.code.as_str()))
    .bind(sync.error.as_ref().map(|reason| reason.message.as_str()))
    .execute(&mut *connection)
    .await?;

    for (position, coverage) in sync.coverage.iter().enumerate() {
        sqlx::query(
            "INSERT INTO source_sync_coverage \
             (id, sync_id, position, scope_key, scope_label, refreshed, confirmed_at, \
              reason_code, reason_message) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(Uuid::new_v4().to_string())
        .bind(&sync_id)
        .bind(position as i64)
        .bind(&coverage.scope_key)
        .bind(&coverage.scope_label)
        .bind(if coverage.refreshed { 1_i64 } else { 0_i64 })
        .bind(coverage.confirmed_at)
        .bind(coverage.reason.as_ref().map(|reason| reason.code.as_str()))
        .bind(
            coverage
                .reason
                .as_ref()
                .map(|reason| reason.message.as_str()),
        )
        .execute(&mut *connection)
        .await?;
    }

    // Touch the owning Source without moving its health or freshness state.
    sqlx::query(
        "UPDATE sources \
         SET updated_at = CASE WHEN updated_at < ? THEN ? ELSE updated_at END \
         WHERE id = ?",
    )
    .bind(sync.finished_at)
    .bind(sync.finished_at)
    .bind(&sync.source_id)
    .execute(&mut *connection)
    .await?;

    Ok(sync_id)
}

/// Insert a SyncRecord and all of its coverage rows on a caller-owned
/// connection, so a collector can commit them atomically with its own data
/// writes (for example GitHubRepo snapshots and selection identity updates).
pub(crate) async fn insert_sync_in(
    connection: &mut SqliteConnection,
    sync: &NewSyncRecord,
) -> Result<String, sqlx::Error> {
    insert_sync_rows(connection, sync).await
}

/// Update a Source's health on a caller-owned connection so the health change
/// commits or rolls back together with the sync record that justifies it.
pub(crate) async fn record_health_in(
    connection: &mut SqliteConnection,
    source_id: &str,
    health: SourceHealthStatus,
    reason: Option<&SourceReason>,
    checked_at: i64,
    now: i64,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE sources \
         SET health = ?, health_reason_code = ?, health_reason_message = ?, \
             health_checked_at = ?, updated_at = ? \
         WHERE id = ?",
    )
    .bind(health.as_db_str())
    .bind(reason.map(|reason| reason.code.as_str()))
    .bind(reason.map(|reason| reason.message.as_str()))
    .bind(checked_at)
    .bind(now)
    .bind(source_id)
    .execute(&mut *connection)
    .await?;
    Ok(())
}

impl<'a> SourceRepository<'a> {
    pub fn new(pool: &'a SqlitePool) -> Self {
        Self { pool }
    }

    /// The underlying SQLite pool, for read-only projections (for example the
    /// GitHub Source's active repository scopes) that live next to this
    /// repository.
    pub fn pool(&self) -> &'a SqlitePool {
        self.pool
    }

    /// Idempotently create a Source row for a collector identity. Existing rows
    /// keep their user-controlled enabled flag and all history. The caller then
    /// records the real health obtained from the collector/auth service.
    pub async fn ensure_source(
        &self,
        source_id: &str,
        source_type: SourceType,
        display_name: &str,
        policy: SourcePolicy,
        now: i64,
    ) -> Result<(), sqlx::Error> {
        sqlx::query(
            "INSERT OR IGNORE INTO sources \
             (id, source_type, provider_key, display_name, enabled, health, config_json, \
              refresh_interval_ms, refresh_ttl_ms, created_at, updated_at) \
             VALUES (?, ?, NULL, ?, 1, 'UNKNOWN', '{}', ?, ?, ?, ?)",
        )
        .bind(source_id)
        .bind(source_type.as_db_str())
        .bind(display_name)
        .bind(policy.refresh_interval_ms)
        .bind(policy.ttl_ms)
        .bind(now)
        .bind(now)
        .execute(self.pool)
        .await?;
        Ok(())
    }

    pub async fn list_rows(&self) -> Result<Vec<SourceRow>, sqlx::Error> {
        let rows = sqlx::query(
            "SELECT id, source_type, provider_key, display_name, enabled, health, \
                    health_reason_code, health_reason_message, health_checked_at, \
                    config_json, refresh_interval_ms, refresh_ttl_ms \
             FROM sources \
             ORDER BY CASE source_type \
                        WHEN 'PROJECT_SCANNER' THEN 0 \
                        WHEN 'GIT' THEN 1 \
                        WHEN 'AGENT' THEN 2 \
                        WHEN 'GITHUB' THEN 3 \
                        ELSE 4 END, \
                      COALESCE(provider_key, ''), id",
        )
        .fetch_all(self.pool)
        .await?;
        rows.iter().map(source_from_row).collect()
    }

    pub async fn get_row(&self, source_id: &str) -> Result<Option<SourceRow>, sqlx::Error> {
        let row = sqlx::query(
            "SELECT id, source_type, provider_key, display_name, enabled, health, \
                    health_reason_code, health_reason_message, health_checked_at, \
                    config_json, refresh_interval_ms, refresh_ttl_ms \
             FROM sources WHERE id = ?",
        )
        .bind(source_id)
        .fetch_optional(self.pool)
        .await?;
        row.as_ref().map(source_from_row).transpose()
    }

    pub async fn find_agent_source_by_provider_key(
        &self,
        provider_key: &str,
    ) -> Result<Option<SourceRow>, sqlx::Error> {
        let row = sqlx::query(
            "SELECT id, source_type, provider_key, display_name, enabled, health, \
                    health_reason_code, health_reason_message, health_checked_at, \
                    config_json, refresh_interval_ms, refresh_ttl_ms \
             FROM sources \
             WHERE source_type = 'AGENT' AND provider_key = ?",
        )
        .bind(provider_key)
        .fetch_optional(self.pool)
        .await?;
        row.as_ref().map(source_from_row).transpose()
    }

    pub async fn set_enabled(
        &self,
        source_id: &str,
        enabled: bool,
        now: i64,
    ) -> Result<bool, sqlx::Error> {
        let mut transaction = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        let source_type: Option<String> =
            sqlx::query_scalar("SELECT source_type FROM sources WHERE id = ?")
                .bind(source_id)
                .fetch_optional(&mut *transaction)
                .await?;
        let Some(source_type) = source_type else {
            transaction.rollback().await?;
            return Ok(false);
        };
        sqlx::query("UPDATE sources SET enabled = ?, updated_at = ? WHERE id = ?")
            .bind(if enabled { 1_i64 } else { 0_i64 })
            .bind(now)
            .bind(source_id)
            .execute(&mut *transaction)
            .await?;
        if source_type == "GIT" {
            // Any Git Source enable/disable is an observation-chain boundary for every
            // ProjectPath's comparable checkout/worktree baseline.
            crate::git_change_repository::invalidate_all_in(&mut transaction, now).await?;
        }
        transaction.commit().await?;
        Ok(true)
    }

    pub async fn record_health(
        &self,
        source_id: &str,
        health: SourceHealthStatus,
        reason: Option<&SourceReason>,
        checked_at: i64,
        now: i64,
    ) -> Result<(), sqlx::Error> {
        let mut connection = self.pool.acquire().await?;
        record_health_in(&mut connection, source_id, health, reason, checked_at, now).await
    }

    pub async fn insert_sync(&self, sync: &NewSyncRecord) -> Result<String, sqlx::Error> {
        let mut transaction = self.pool.begin().await?;
        let id = insert_sync_rows(&mut transaction, sync).await?;
        transaction.commit().await?;
        Ok(id)
    }

    /// A successful Project Scanner batch also updates the scanner's remembered
    /// scan root and makes the source health AVAILABLE. All of this commits with
    /// the sync record and its coverage.
    pub async fn record_scanner_success(
        &self,
        sync: &NewSyncRecord,
        config_json: &str,
    ) -> Result<(), sqlx::Error> {
        let mut transaction = self.pool.begin().await?;
        insert_sync_rows(&mut transaction, sync).await?;
        sqlx::query(
            "UPDATE sources \
             SET health = 'AVAILABLE', health_reason_code = NULL, \
                 health_reason_message = NULL, health_checked_at = ?, \
                 config_json = ?, updated_at = ? \
             WHERE id = ?",
        )
        .bind(sync.finished_at)
        .bind(config_json)
        .bind(sync.finished_at)
        .bind(&sync.source_id)
        .execute(&mut *transaction)
        .await?;
        transaction.commit().await?;
        Ok(())
    }

    pub async fn list_history(
        &self,
        source_id: &str,
        limit: i64,
    ) -> Result<Vec<SyncRecordView>, sqlx::Error> {
        // Same-timestamp ties follow insertion order (rowid), never a random
        // UUID. A collector batch inserted after its auth bookkeeping (token
        // refresh success or 401 failure) must therefore be `latest_sync`.
        let rows = sqlx::query(
            "SELECT id, source_id, started_at, finished_at, result, error_code, error_message \
             FROM source_sync_records \
             WHERE source_id = ? \
             ORDER BY started_at DESC, rowid DESC \
             LIMIT ?",
        )
        .bind(source_id)
        .bind(limit)
        .fetch_all(self.pool)
        .await?;

        let mut records = Vec::with_capacity(rows.len());
        for row in &rows {
            let result_text = string_column(row, "result")?;
            let result =
                SyncResult::from_db_str(&result_text).ok_or_else(|| inconsistent("result"))?;
            records.push(SyncRecordView {
                id: string_column(row, "id")?,
                source_id: string_column(row, "source_id")?,
                started_at: row.try_get("started_at")?,
                finished_at: row.try_get("finished_at")?,
                result,
                error: optional_reason(row.try_get("error_code")?, row.try_get("error_message")?),
                coverage: Vec::new(),
            });
        }

        let coverage_rows = sqlx::query(
            "SELECT c.sync_id, c.scope_key, c.scope_label, c.refreshed, c.confirmed_at, \
                    c.reason_code, c.reason_message \
             FROM source_sync_coverage c \
             WHERE c.sync_id IN ( \
                 SELECT id FROM source_sync_records \
                 WHERE source_id = ? \
                 ORDER BY started_at DESC, rowid DESC \
                 LIMIT ? \
             ) \
             ORDER BY c.sync_id, c.position",
        )
        .bind(source_id)
        .bind(limit)
        .fetch_all(self.pool)
        .await?;

        let mut by_sync: HashMap<String, Vec<SyncCoverageView>> = HashMap::new();
        for row in &coverage_rows {
            let refreshed_value: i64 = row.try_get("refreshed")?;
            let coverage = SyncCoverageView {
                scope_key: string_column(row, "scope_key")?,
                scope_label: string_column(row, "scope_label")?,
                refreshed: refreshed_value != 0,
                confirmed_at: row.try_get("confirmed_at")?,
                reason: optional_reason(
                    row.try_get("reason_code")?,
                    row.try_get("reason_message")?,
                ),
            };
            by_sync
                .entry(string_column(row, "sync_id")?)
                .or_default()
                .push(coverage);
        }

        for record in &mut records {
            if let Some(coverage) = by_sync.remove(&record.id) {
                record.coverage = coverage;
            }
        }
        Ok(records)
    }

    /// The most recent SyncRecord of `source_id` that carries at least one
    /// coverage row whose scope key starts with `scope_prefix` (an exact
    /// character prefix: `_`/`%` in the prefix are literal, not LIKE
    /// wildcards). Recency follows `started_at` then insertion order (`rowid`),
    /// the same tie-break as `list_history`; later coverage-less records (for
    /// example an auth-only or repo-only GitHub sync) never hide an earlier
    /// matching record. The record's coverage is loaded in position order just
    /// like `list_history`.
    pub async fn latest_sync_for_scope_prefix(
        &self,
        source_id: &str,
        scope_prefix: &str,
    ) -> Result<Option<SyncRecordView>, sqlx::Error> {
        let row = sqlx::query(
            "SELECT r.id, r.source_id, r.started_at, r.finished_at, r.result, \
                    r.error_code, r.error_message \
             FROM source_sync_records r \
             WHERE r.source_id = ? \
               AND EXISTS ( \
                   SELECT 1 FROM source_sync_coverage c \
                   WHERE c.sync_id = r.id \
                     AND substr(c.scope_key, 1, length(?)) = ? \
               ) \
             ORDER BY r.started_at DESC, r.rowid DESC \
             LIMIT 1",
        )
        .bind(source_id)
        .bind(scope_prefix)
        .bind(scope_prefix)
        .fetch_optional(self.pool)
        .await?;
        let Some(row) = row else {
            return Ok(None);
        };

        let result_text = string_column(&row, "result")?;
        let result = SyncResult::from_db_str(&result_text).ok_or_else(|| inconsistent("result"))?;
        let mut record = SyncRecordView {
            id: string_column(&row, "id")?,
            source_id: string_column(&row, "source_id")?,
            started_at: row.try_get("started_at")?,
            finished_at: row.try_get("finished_at")?,
            result,
            error: optional_reason(row.try_get("error_code")?, row.try_get("error_message")?),
            coverage: Vec::new(),
        };

        let coverage_rows = sqlx::query(
            "SELECT scope_key, scope_label, refreshed, confirmed_at, reason_code, reason_message \
             FROM source_sync_coverage \
             WHERE sync_id = ? \
             ORDER BY position",
        )
        .bind(&record.id)
        .fetch_all(self.pool)
        .await?;
        for coverage_row in &coverage_rows {
            let refreshed_value: i64 = coverage_row.try_get("refreshed")?;
            record.coverage.push(SyncCoverageView {
                scope_key: string_column(coverage_row, "scope_key")?,
                scope_label: string_column(coverage_row, "scope_label")?,
                refreshed: refreshed_value != 0,
                confirmed_at: coverage_row.try_get("confirmed_at")?,
                reason: optional_reason(
                    coverage_row.try_get("reason_code")?,
                    coverage_row.try_get("reason_message")?,
                ),
            });
        }
        Ok(Some(record))
    }

    /// Latest successful confirmation per coverage scope. Historical rows remain;
    /// failed/unrefreshed rows have NULL confirmed_at and never contribute here.
    pub async fn scope_confirmations(
        &self,
        source_id: &str,
    ) -> Result<Vec<(String, i64)>, sqlx::Error> {
        let rows = sqlx::query(
            "SELECT c.scope_key, MAX(c.confirmed_at) AS last_confirmed_at \
             FROM source_sync_coverage c \
             JOIN source_sync_records r ON r.id = c.sync_id \
             WHERE r.source_id = ? AND c.confirmed_at IS NOT NULL \
             GROUP BY c.scope_key",
        )
        .bind(source_id)
        .fetch_all(self.pool)
        .await?;

        rows.iter()
            .map(|row| {
                Ok((
                    string_column(row, "scope_key")?,
                    row.try_get("last_confirmed_at")?,
                ))
            })
            .collect()
    }

    /// The most recent coverage row for every scope this Source has ever
    /// covered. Recency follows the owning sync record, so later sync records
    /// without coverage (for example auth-only 0024 health records) never hide
    /// an earlier scope outcome. Used by per-repo views and GitHub diagnostics.
    pub async fn latest_scope_coverages(
        &self,
        source_id: &str,
    ) -> Result<HashMap<String, SyncCoverageView>, sqlx::Error> {
        let rows = sqlx::query(
            "SELECT c.scope_key, c.scope_label, c.refreshed, c.confirmed_at, \
                    c.reason_code, c.reason_message \
             FROM source_sync_coverage c \
             JOIN source_sync_records r ON r.id = c.sync_id \
             WHERE r.source_id = ? \
               AND r.id = ( \
                   SELECT r2.id FROM source_sync_records r2 \
                   JOIN source_sync_coverage c2 ON c2.sync_id = r2.id \
                   WHERE r2.source_id = r.source_id AND c2.scope_key = c.scope_key \
                   ORDER BY r2.started_at DESC, r2.rowid DESC \
                   LIMIT 1 \
               ) \
             ORDER BY r.started_at DESC, r.rowid DESC, c.position",
        )
        .bind(source_id)
        .fetch_all(self.pool)
        .await?;

        let mut latest = HashMap::new();
        for row in &rows {
            let refreshed_value: i64 = row.try_get("refreshed")?;
            let scope_key: String = row.try_get("scope_key")?;
            let coverage = SyncCoverageView {
                scope_key: scope_key.clone(),
                scope_label: string_column(row, "scope_label")?,
                refreshed: refreshed_value != 0,
                confirmed_at: row.try_get("confirmed_at")?,
                reason: optional_reason(
                    row.try_get("reason_code")?,
                    row.try_get("reason_message")?,
                ),
            };
            latest.entry(scope_key).or_insert(coverage);
        }
        Ok(latest)
    }

    pub async fn active_git_scopes(&self) -> Result<Vec<ActiveGitScope>, sqlx::Error> {
        let rows = sqlx::query(
            "SELECT pp.id AS path_id, pp.project_id AS project_id, \
                    p.name AS project_name, pp.root_path AS root_path \
             FROM project_paths pp \
             JOIN projects p ON p.id = pp.project_id \
             WHERE pp.removed_at IS NULL AND pp.path_kind = 'GIT' \
             ORDER BY p.name COLLATE NOCASE, pp.root_path COLLATE NOCASE, pp.id",
        )
        .fetch_all(self.pool)
        .await?;

        rows.iter()
            .map(|row| {
                Ok(ActiveGitScope {
                    path_id: string_column(row, "path_id")?,
                    project_id: string_column(row, "project_id")?,
                    project_name: string_column(row, "project_name")?,
                    root_path: string_column(row, "root_path")?,
                })
            })
            .collect()
    }
}
