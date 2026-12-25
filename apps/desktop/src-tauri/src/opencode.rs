//! Read-only OpenCode (desktop 2.4.1) AgentSession adapter.
//!
//! The source database is opened read-only with SQLite's normal live-WAL
//! visibility. Only the verified metadata projection of `session_v2` and its
//! `project` context is queried; message/part/blob/account tables are never
//! touched. Title is the source-provided explicit column, never inferred from
//! message text.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

use sqlx::sqlite::{SqliteConnectOptions, SqliteRow};
use sqlx::{Connection, Row, SqliteConnection};

use crate::agent_repository::{AgentSessionInput, AgentSessionStatus, AgentStatusObservation};
use crate::agents::{AgentAdapter, AgentDetection, AgentScan};
use crate::sources::{SourceHealthStatus, SourceReason};

pub const OPENCODE_PROVIDER_KEY: &str = "opencode";
pub const OPENCODE_SOURCE_ID: &str = "agent_opencode";
pub use crate::sources::{OPENCODE_REFRESH_INTERVAL_MS, OPENCODE_TTL_MS};
pub const OPENCODE_SESSION_SCOPE_KEY: &str = "opencode_sessions";
pub const OPENCODE_SESSION_SCOPE_LABEL: &str = "OpenCode 会话数据库";

/// Exact desktop/CLI version whose current local database projection is covered
/// by sanitized tests. The per-session `version` column records the app version
/// that created a row; OpenCode migrates those rows into the current schema.
pub const SUPPORTED_OPENCODE_CLI_VERSIONS: &[&str] = &["2.4.1"];

const OPENCODE_TIME_BUSY_SOURCE: &str = "opencode_time_busy";
const OPENCODE_TIME_IDLE_SOURCE: &str = "opencode_time_idle";

#[derive(Debug, Clone)]
pub struct OpenCodeAdapter {
    home: PathBuf,
    executable: PathBuf,
}

impl OpenCodeAdapter {
    pub fn for_current_user() -> Self {
        let home = std::env::var_os("XDG_DATA_HOME")
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
            .or_else(|| {
                std::env::var_os("USERPROFILE")
                    .or_else(|| std::env::var_os("HOME"))
                    .filter(|value| !value.is_empty())
                    .map(|value| PathBuf::from(value).join(".local").join("share"))
            })
            .unwrap_or_else(|| PathBuf::from(".local/share"))
            .join("opencode");
        Self {
            home,
            executable: find_opencode_cli().unwrap_or_else(|| PathBuf::from("opencode")),
        }
    }

    pub fn with_paths(home: PathBuf, executable: PathBuf) -> Self {
        Self { home, executable }
    }

    pub(crate) fn executable_path(&self) -> &Path {
        &self.executable
    }
}

#[async_trait::async_trait]
impl AgentAdapter for OpenCodeAdapter {
    fn provider_key(&self) -> &'static str {
        OPENCODE_PROVIDER_KEY
    }

    fn session_scope_key(&self) -> &'static str {
        OPENCODE_SESSION_SCOPE_KEY
    }

    fn session_scope_label(&self) -> &'static str {
        OPENCODE_SESSION_SCOPE_LABEL
    }

    fn detect(&self) -> AgentDetection {
        if !self.home.join("opencode.db").is_file() {
            return AgentDetection {
                health: SourceHealthStatus::Unavailable,
                reason: Some(SourceReason::new(
                    "opencode-sessions-unavailable",
                    "未找到本地 OpenCode 会话数据库。",
                )),
                version: None,
            };
        }
        let mut command = Command::new(&self.executable);
        command
            .arg("--version")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let output = match command.output() {
            Ok(output) => output,
            Err(error) => {
                let (health, code, message) = match error.kind() {
                    std::io::ErrorKind::NotFound => (
                        SourceHealthStatus::Unavailable,
                        "opencode-cli-missing",
                        "未找到随桌面应用安装的 OpenCode CLI。",
                    ),
                    std::io::ErrorKind::PermissionDenied => (
                        SourceHealthStatus::PermissionDenied,
                        "opencode-cli-permission-denied",
                        "无法执行 OpenCode CLI 版本探测：权限不足。",
                    ),
                    _ => (
                        SourceHealthStatus::Error,
                        "opencode-cli-probe-failed",
                        "无法启动 OpenCode CLI 版本探测。",
                    ),
                };
                return AgentDetection {
                    health,
                    reason: Some(SourceReason::new(code, message)),
                    version: None,
                };
            }
        };
        if !output.status.success() {
            return AgentDetection {
                health: SourceHealthStatus::Error,
                reason: Some(SourceReason::new(
                    "opencode-cli-probe-failed",
                    "OpenCode CLI 版本探测失败。",
                )),
                version: None,
            };
        }
        let Some(version) = parse_opencode_cli_version(&String::from_utf8_lossy(&output.stdout))
        else {
            return AgentDetection {
                health: SourceHealthStatus::Error,
                reason: Some(SourceReason::new(
                    "opencode-cli-version-unreadable",
                    "无法识别 OpenCode CLI 返回的版本。",
                )),
                version: None,
            };
        };
        if !is_supported_opencode_version(&version) {
            return AgentDetection {
                health: SourceHealthStatus::Unsupported,
                reason: Some(SourceReason::new(
                    "opencode-version-unsupported",
                    format!("OpenCode 版本 {version} 尚未通过本地会话数据库结构验证。"),
                )),
                version: Some(version),
            };
        }
        AgentDetection {
            health: SourceHealthStatus::Available,
            reason: None,
            version: Some(version),
        }
    }

    async fn scan(&self) -> Result<AgentScan, SourceReason> {
        let database_path = self.home.join("opencode.db");
        if !database_path.is_file() {
            return Err(SourceReason::new(
                "opencode-sessions-unavailable",
                "未找到本地 OpenCode 会话数据库。",
            ));
        }
        let options = SqliteConnectOptions::new()
            .filename(&database_path)
            .read_only(true)
            .busy_timeout(Duration::from_secs(5));
        let mut connection = SqliteConnection::connect_with(&options)
            .await
            .map_err(|_| opencode_database_reason("opencode-database-unreadable"))?;
        let rows_result = sqlx::query(
            "SELECT s.id, s.title, s.directory, s.project_id, s.time_created, \
                    s.time_updated, s.time_busy, s.time_idle, s.idle_outcome, \
                    p.name AS project_name, p.worktree AS project_worktree \
             FROM session_v2 s \
             LEFT JOIN project p ON p.id = s.project_id \
             ORDER BY s.time_created ASC, s.id ASC",
        )
        .fetch_all(&mut connection)
        .await;
        let _ = connection.close().await;
        let rows =
            rows_result.map_err(|_| opencode_database_reason("opencode-database-unreadable"))?;
        let mut sessions = Vec::with_capacity(rows.len());
        for row in rows {
            let session = opencode_session_from_row(&row)?;
            sessions.push(session);
        }
        Ok(AgentScan {
            files_seen: sessions.len(),
            sessions,
            failed_files: 0,
            error: None,
            grouping_available: true,
        })
    }
}

fn opencode_database_reason(code: &str) -> SourceReason {
    let message = match code {
        "opencode-database-unreadable" => {
            "无法只读打开或读取本地 OpenCode 会话数据库；结构可能尚未验证或正被占用。"
        }
        _ => "OpenCode 会话数据库读取失败。",
    };
    SourceReason::new(code, message)
}

fn opencode_schema_invalid() -> SourceReason {
    SourceReason::new(
        "opencode-schema-unsupported",
        "OpenCode 会话数据库结构尚未通过此版本验证。",
    )
}

fn clean_explicit_text(value: Option<String>, max_len: usize) -> Option<String> {
    let value = value?;
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.len() > max_len {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn valid_unix_ms(value: Option<i64>) -> Option<i64> {
    value.filter(|milliseconds| *milliseconds > 0 && *milliseconds < 10_000_000_000_000)
}

fn group_label(project_name: Option<&str>, worktree: Option<&str>) -> Option<String> {
    if let Some(name) = project_name.map(str::trim).filter(|name| !name.is_empty()) {
        return Some(name.to_string());
    }
    let path = worktree?.trim_end_matches(['\\', '/']);
    let label = path.rsplit(['\\', '/']).next()?.trim();
    if label.is_empty() || label.len() > 256 {
        None
    } else {
        Some(label.to_string())
    }
}

fn opencode_observation(
    token: String,
    status: AgentSessionStatus,
    native_status: &str,
    occurred_at: i64,
    time_source: &str,
) -> AgentStatusObservation {
    AgentStatusObservation {
        token,
        status,
        native_status: native_status.to_string(),
        occurred_at: Some(occurred_at),
        time_source: Some(time_source.to_string()),
    }
}

/// Map the verified OpenCode 2.4.1 lifecycle projection:
/// `time_busy` newer than `time_idle` means running; after going idle,
/// `idle_outcome` discriminates succeeded/failed/interrupted. An interrupted
/// run is UNKNOWN (not FAILED). No message/part content participates.
pub(crate) fn opencode_lifecycle(
    time_busy: Option<i64>,
    time_idle: Option<i64>,
    idle_outcome: Option<&str>,
) -> (Vec<AgentStatusObservation>, Option<i64>) {
    let busy = valid_unix_ms(time_busy);
    let idle = valid_unix_ms(time_idle);
    if let Some(busy) = busy {
        if idle.is_none_or(|idle| busy > idle) {
            return (
                vec![opencode_observation(
                    format!("opencode:busy:{busy}"),
                    AgentSessionStatus::Active,
                    "busy",
                    busy,
                    OPENCODE_TIME_BUSY_SOURCE,
                )],
                None,
            );
        }
    }
    let Some(idle) = idle else {
        return (Vec::new(), None);
    };
    let outcome = idle_outcome.unwrap_or("").trim().to_ascii_lowercase();
    let (status, native) = match outcome.as_str() {
        "succeeded" => (AgentSessionStatus::Completed, "idle:succeeded"),
        "failed" => (AgentSessionStatus::Failed, "idle:failed"),
        "interrupted" => (AgentSessionStatus::Unknown, "idle:interrupted"),
        _ => return (Vec::new(), None),
    };
    (
        vec![opencode_observation(
            format!("opencode:idle:{outcome}:{idle}"),
            status,
            native,
            idle,
            OPENCODE_TIME_IDLE_SOURCE,
        )],
        Some(idle),
    )
}

fn opencode_session_from_row(row: &SqliteRow) -> Result<AgentSessionInput, SourceReason> {
    let id: String = row.try_get("id").map_err(|_| opencode_schema_invalid())?;
    let title: Option<String> = row
        .try_get("title")
        .map_err(|_| opencode_schema_invalid())?;
    let directory: String = row
        .try_get("directory")
        .map_err(|_| opencode_schema_invalid())?;
    let project_id: String = row
        .try_get("project_id")
        .map_err(|_| opencode_schema_invalid())?;
    let project_name: Option<String> = row
        .try_get("project_name")
        .map_err(|_| opencode_schema_invalid())?;
    let project_worktree: Option<String> = row
        .try_get("project_worktree")
        .map_err(|_| opencode_schema_invalid())?;
    let time_created: i64 = row
        .try_get("time_created")
        .map_err(|_| opencode_schema_invalid())?;
    let time_updated: i64 = row
        .try_get("time_updated")
        .map_err(|_| opencode_schema_invalid())?;
    let time_busy: Option<i64> = row
        .try_get("time_busy")
        .map_err(|_| opencode_schema_invalid())?;
    let time_idle: Option<i64> = row
        .try_get("time_idle")
        .map_err(|_| opencode_schema_invalid())?;
    let idle_outcome: Option<String> = row
        .try_get("idle_outcome")
        .map_err(|_| opencode_schema_invalid())?;
    let id = id.trim();
    if id.is_empty() || id.len() > 256 {
        return Err(opencode_schema_invalid());
    }
    let label = group_label(project_name.as_deref(), project_worktree.as_deref());
    let project_id = project_id.trim();
    let (status_observations, ended_at) =
        opencode_lifecycle(time_busy, time_idle, idle_outcome.as_deref());
    Ok(AgentSessionInput {
        external_session_id: id.to_string(),
        title: clean_explicit_text(title, 1024),
        working_directory: clean_explicit_text(Some(directory), 2048),
        working_directory_canonical: None,
        source_group_key: label
            .as_ref()
            .and_then(|_| (!project_id.is_empty()).then(|| project_id.to_string())),
        source_group_label: label,
        source_reference: Some(format!("opencode.db/session_v2/{id}")),
        started_at: valid_unix_ms(Some(time_created)),
        status_observations,
        status_scan_complete: true,
        status_is_snapshot: true,
        ended_at,
        last_activity_at: valid_unix_ms(Some(time_updated)),
    })
}

fn parse_opencode_cli_version(output: &str) -> Option<String> {
    let first = output.lines().next()?.trim();
    let without_name = first.strip_prefix("opencode ").unwrap_or(first).trim();
    let version = without_name
        .strip_prefix('v')
        .unwrap_or(without_name)
        .trim();
    if version.is_empty()
        || version.len() > 60
        || !version
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || ".-+".contains(character))
    {
        return None;
    }
    Some(version.to_string())
}

fn is_supported_opencode_version(version: &str) -> bool {
    SUPPORTED_OPENCODE_CLI_VERSIONS.contains(&version)
}

#[cfg(windows)]
fn find_opencode_cli() -> Option<PathBuf> {
    let local = std::env::var_os("LOCALAPPDATA")?;
    let direct = PathBuf::from(&local)
        .join("Programs")
        .join("ai.opencode.desktop")
        .join("resources")
        .join("opencode-cli.exe");
    if direct.is_file() {
        return Some(direct);
    }
    let roaming = std::env::var_os("APPDATA")?;
    let cli_root = PathBuf::from(roaming)
        .join("ai.opencode.desktop")
        .join("cli");
    let mut versions: Vec<PathBuf> = fs::read_dir(cli_root)
        .ok()?
        .filter_map(Result::ok)
        .filter(|entry| entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false))
        .map(|entry| entry.path().join("opencode-cli.exe"))
        .filter(|candidate| candidate.is_file())
        .collect();
    versions.sort();
    versions.pop()
}

#[cfg(not(windows))]
fn find_opencode_cli() -> Option<PathBuf> {
    None
}

/// The installed OpenCode desktop executable, used only for an explicit user click.
/// Returns None when the desktop wrapper is not installed.
#[cfg(windows)]
pub(crate) fn find_opencode_desktop_executable() -> Option<PathBuf> {
    let local = std::env::var_os("LOCALAPPDATA")?;
    let candidate = PathBuf::from(local)
        .join("Programs")
        .join("ai.opencode.desktop")
        .join("OpenCode.exe");
    candidate.is_file().then_some(candidate)
}

#[cfg(not(windows))]
pub(crate) fn find_opencode_desktop_executable() -> Option<PathBuf> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_open_code_cli_version_and_supported_matrix() {
        assert_eq!(
            parse_opencode_cli_version("opencode v2.4.1\n"),
            Some("2.4.1".to_string())
        );
        assert_eq!(
            parse_opencode_cli_version("opencode 2.4.1"),
            Some("2.4.1".to_string())
        );
        assert!(is_supported_opencode_version("2.4.1"));
        assert!(!is_supported_opencode_version("2.3.0"));
        assert_eq!(parse_opencode_cli_version("not a version"), None);
    }

    #[test]
    fn maps_busy_and_idle_outcomes_without_inventing_failure() {
        let (busy, ended) = opencode_lifecycle(Some(200), Some(100), Some("succeeded"));
        assert_eq!(terminal_status(&busy), Some(AgentSessionStatus::Active));
        assert_eq!(ended, None);
        assert_eq!(busy[0].native_status, "busy");
        assert_eq!(busy[0].token, "opencode:busy:200");
        assert_eq!(busy[0].time_source.as_deref(), Some("opencode_time_busy"));

        let (succeeded, ended) = opencode_lifecycle(Some(100), Some(200), Some("succeeded"));
        assert_eq!(
            terminal_status(&succeeded),
            Some(AgentSessionStatus::Completed)
        );
        assert_eq!(ended, Some(200));
        assert_eq!(succeeded[0].native_status, "idle:succeeded");
        assert_eq!(succeeded[0].token, "opencode:idle:succeeded:200");

        let (failed, _) = opencode_lifecycle(Some(100), Some(200), Some("failed"));
        assert_eq!(terminal_status(&failed), Some(AgentSessionStatus::Failed));
        let (interrupted, _) = opencode_lifecycle(Some(100), Some(200), Some("interrupted"));
        assert_eq!(
            terminal_status(&interrupted),
            Some(AgentSessionStatus::Unknown)
        );
        assert_eq!(interrupted[0].native_status, "idle:interrupted");

        let (unknown, _) = opencode_lifecycle(None, None, None);
        assert!(unknown.is_empty());
        let (missing_outcome, _) = opencode_lifecycle(Some(100), Some(200), None);
        assert!(missing_outcome.is_empty());
    }

    fn terminal_status(observations: &[AgentStatusObservation]) -> Option<AgentSessionStatus> {
        observations.last().map(|observation| observation.status)
    }

    #[test]
    fn provider_group_label_uses_explicit_name_or_worktree_basename() {
        assert_eq!(
            group_label(Some("Named project"), Some(r"C:\work\ignored")),
            Some("Named project".to_string())
        );
        assert_eq!(
            group_label(None, Some(r"C:\work\alpha\")),
            Some("alpha".to_string())
        );
        assert_eq!(group_label(Some("  "), None), None);
    }
}
