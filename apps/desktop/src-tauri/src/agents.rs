//! Read-only Agent session metadata collection and view coordination.
//!
//! The Codex adapter reads only the first `session_meta` JSONL record from each
//! rollout file (plain or single-frame zstd). It never stores message content,
//! reasoning or tool output. Session status stays UNKNOWN because Codex does not
//! supply an explicit session-level lifecycle value in this verified shape.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use sqlx::sqlite::SqliteConnectOptions;
use sqlx::{Connection, Row};
use time::format_description::well_known::Rfc3339;
use time::OffsetDateTime;

use crate::agent_projects::{
    active_roots, canonical_working_directory, prefetch_git_common_keys,
    reconcile_auto_associations, resolve_session_association, AgentProjectAssociation,
    AgentProjectCandidate, AgentProjectRef,
};
use crate::agent_repository::{
    apply_scan_in, AgentRepository, AgentSessionInput, AgentSessionStatus, AgentStatusObservation,
};
use crate::database::Database;
use crate::domain::ProjectError;
use crate::project_repository::ProjectRepository;
use crate::source_repository::{
    insert_sync_in, NewCoverage, NewSyncRecord, SourceRepository, SourceRow,
};
use crate::sources::{self, SourceHealthStatus, SourceReason, SourceView, SyncResult};

pub const CODEX_PROVIDER_KEY: &str = "codex";
pub const CODEX_SOURCE_ID: &str = "agent_codex";
pub use crate::sources::{CODEX_REFRESH_INTERVAL_MS, CODEX_TTL_MS};
pub const CODEX_SESSION_SCOPE_KEY: &str = "codex_sessions";
pub const CODEX_SESSION_SCOPE_LABEL: &str = "Codex 会话目录";

/// Exact CLI versions whose metadata shape has been checked against a sanitized
/// fixture. A different version is reported as UNSUPPORTED instead of parsed.
pub const SUPPORTED_CODEX_CLI_VERSIONS: &[&str] = &[
    "0.135.0-alpha.1",
    "0.145.0-alpha.18",
    "0.145.0-alpha.30",
    "0.146.0-alpha.3",
    "0.146.0-alpha.3.1",
    "0.148.0-alpha.9",
    "0.163.0-alpha.10.2",
    "0.171.0-alpha.13.2",
    "0.180.0-alpha.5",
    "0.180.0-alpha.5.1",
];

const MAX_META_LINE_BYTES: usize = 512 * 1024;
/// Lifecycle metadata can follow large response/tool lines in a rollout. Each
/// line is bounded so a hostile/oversized file cannot force unbounded memory;
/// exceeding the bound marks the status observation incomplete instead of
/// replacing the last reliable state.
const MAX_STATUS_LINE_BYTES: usize = 8 * 1024 * 1024;
const CODEX_TASK_STARTED_NATIVE: &str = "task_started";
const CODEX_TASK_COMPLETE_NATIVE: &str = "task_complete";
const CODEX_TASK_COMPLETE_ERROR_NATIVE: &str = "task_complete:error";
const CODEX_TURN_ABORTED_NATIVE: &str = "turn_aborted";
const CODEX_TURN_STARTED_TIME_SOURCE: &str = "codex_turn_started_at";
const CODEX_TURN_COMPLETED_TIME_SOURCE: &str = "codex_turn_completed_at";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSessionView {
    pub id: String,
    pub provider_id: String,
    pub external_session_id: String,
    pub project_id: Option<String>,
    pub project: Option<AgentProjectRef>,
    pub project_association: AgentProjectAssociation,
    pub candidate_projects: Vec<AgentProjectCandidate>,
    pub source_group_key: Option<String>,
    pub source_group_label: Option<String>,
    pub title: Option<String>,
    pub working_directory: Option<String>,
    pub source_reference: Option<String>,
    pub status: AgentSessionStatus,
    pub status_native: Option<String>,
    pub status_observed_at: Option<i64>,
    pub started_at: Option<i64>,
    pub ended_at: Option<i64>,
    pub last_activity_at: Option<i64>,
    pub collected_at: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentProviderView {
    pub id: String,
    pub provider_key: String,
    pub display_name: String,
    pub adapter_key: String,
    pub source: SourceView,
    pub sessions: Vec<AgentSessionView>,
}

#[derive(Debug, Clone)]
pub struct AgentDetection {
    pub health: SourceHealthStatus,
    pub reason: Option<SourceReason>,
    pub version: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct AgentScan {
    pub sessions: Vec<AgentSessionInput>,
    pub files_seen: usize,
    pub failed_files: usize,
    pub error: Option<SourceReason>,
    pub grouping_available: bool,
}

/// Adapter boundary shared by future providers. Registration/display metadata is
/// static; all runtime state stays in the provider's unique Source row.
#[async_trait::async_trait]
pub trait AgentAdapter: Send + Sync {
    fn provider_key(&self) -> &'static str;
    fn session_scope_key(&self) -> &'static str;
    fn session_scope_label(&self) -> &'static str;
    fn detect(&self) -> AgentDetection;
    async fn scan(&self) -> Result<AgentScan, SourceReason>;
}

#[derive(Debug, Clone)]
pub struct CodexAdapter {
    home: PathBuf,
    executable: PathBuf,
}

impl CodexAdapter {
    pub fn for_current_user() -> Self {
        let home = std::env::var_os("CODEX_HOME")
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
            .or_else(|| {
                std::env::var_os("USERPROFILE")
                    .filter(|value| !value.is_empty())
                    .map(|value| PathBuf::from(value).join(".codex"))
            })
            .unwrap_or_else(|| PathBuf::from(".codex"));
        let executable = find_bundled_codex_executable().unwrap_or_else(|| PathBuf::from("codex"));
        Self { home, executable }
    }

    pub fn with_paths(home: PathBuf, executable: PathBuf) -> Self {
        Self { home, executable }
    }

    pub(crate) fn executable_path(&self) -> &Path {
        &self.executable
    }

    fn scan_error(code: &str, message: &str) -> SourceReason {
        SourceReason::new(code, message)
    }

    fn read_rollout(path: &Path) -> Result<ScannedRollout, SourceReason> {
        let file = File::open(path).map_err(|error| match error.kind() {
            std::io::ErrorKind::PermissionDenied => Self::scan_error(
                "codex-session-permission-denied",
                "无权读取 Codex 会话文件。",
            ),
            _ => Self::scan_error("codex-session-unreadable", "无法读取 Codex 会话文件。"),
        })?;

        let mut reader: Box<dyn BufRead> = if path.to_string_lossy().ends_with(".jsonl.zst") {
            let decoder = zstd::stream::read::Decoder::new(BufReader::new(file)).map_err(|_| {
                Self::scan_error("codex-session-invalid", "Codex 会话压缩文件无法解压。")
            })?;
            Box::new(BufReader::new(decoder))
        } else {
            Box::new(BufReader::new(file))
        };
        let line = read_bounded_first_line(&mut *reader)?;
        let meta = parse_session_meta(&line)?;
        let (status_observations, status_error) = read_status_observations(&mut *reader);
        Ok(ScannedRollout {
            meta,
            status_observations,
            status_scan_complete: status_error.is_none(),
            status_error,
        })
    }
}

#[async_trait::async_trait]
impl AgentAdapter for CodexAdapter {
    fn provider_key(&self) -> &'static str {
        CODEX_PROVIDER_KEY
    }

    fn session_scope_key(&self) -> &'static str {
        CODEX_SESSION_SCOPE_KEY
    }

    fn session_scope_label(&self) -> &'static str {
        CODEX_SESSION_SCOPE_LABEL
    }

    fn detect(&self) -> AgentDetection {
        if !self.home.is_dir() {
            return AgentDetection {
                health: SourceHealthStatus::Unavailable,
                reason: Some(SourceReason::new(
                    "codex-sessions-unavailable",
                    "未找到本地 Codex 会话目录。",
                )),
                version: None,
            };
        }

        let mut command = Command::new(&self.executable);
        command
            .arg("--version")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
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
                        "codex-cli-missing",
                        "未找到随桌面应用安装的 Codex CLI。",
                    ),
                    std::io::ErrorKind::PermissionDenied => (
                        SourceHealthStatus::PermissionDenied,
                        "codex-cli-permission-denied",
                        "无法执行 Codex CLI 版本探测：权限不足。",
                    ),
                    _ => (
                        SourceHealthStatus::Error,
                        "codex-cli-probe-failed",
                        "无法启动 Codex CLI 版本探测。",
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
                    "codex-cli-probe-failed",
                    "Codex CLI 版本探测失败。",
                )),
                version: None,
            };
        }
        let Some(version) = parse_codex_cli_version(&String::from_utf8_lossy(&output.stdout))
        else {
            return AgentDetection {
                health: SourceHealthStatus::Error,
                reason: Some(SourceReason::new(
                    "codex-cli-version-unreadable",
                    "无法识别 Codex CLI 返回的版本。",
                )),
                version: None,
            };
        };
        if !is_supported_codex_version(&version) {
            return AgentDetection {
                health: SourceHealthStatus::Unsupported,
                reason: Some(SourceReason::new(
                    "codex-version-unsupported",
                    format!("Codex CLI 版本 {version} 尚未通过元数据格式验证。"),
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
        let sessions_root = self.home.join("sessions");
        if !sessions_root.exists() {
            return Ok(AgentScan::default());
        }
        if !sessions_root.is_dir() {
            return Err(Self::scan_error(
                "codex-sessions-unreadable",
                "Codex 会话来源不是目录。",
            ));
        }
        let mut paths = Vec::new();
        collect_session_paths(&sessions_root, &mut paths).map_err(|error| {
            if error.kind() == std::io::ErrorKind::PermissionDenied {
                Self::scan_error(
                    "codex-sessions-permission-denied",
                    "无权读取 Codex 会话目录。",
                )
            } else {
                Self::scan_error("codex-sessions-unreadable", "无法读取 Codex 会话目录。")
            }
        })?;
        paths.sort();

        let session_titles = load_codex_session_titles(&self.home);
        let files_seen = paths.len();
        let mut scan = AgentScan {
            files_seen,
            ..AgentScan::default()
        };
        let mut seen = HashSet::new();
        for path in paths {
            match Self::read_rollout(&path) {
                Ok(rollout) => {
                    let meta = rollout.meta;
                    if !seen.insert(meta.external_session_id.clone()) {
                        scan.failed_files += 1;
                        scan.error.get_or_insert_with(|| {
                            SourceReason::new(
                                "codex-session-duplicate-id",
                                "有重复的 Codex Session ID，已跳过重复文件。",
                            )
                        });
                        continue;
                    }
                    let reference = path
                        .strip_prefix(&self.home)
                        .ok()
                        .map(|relative| {
                            relative
                                .components()
                                .map(|part| part.as_os_str().to_string_lossy().into_owned())
                                .collect::<Vec<_>>()
                                .join("/")
                        })
                        .filter(|value| !value.is_empty());
                    let title = session_titles.get(&meta.external_session_id).cloned();
                    scan.sessions.push(AgentSessionInput {
                        external_session_id: meta.external_session_id,
                        title,
                        working_directory: meta.working_directory,
                        working_directory_canonical: None,
                        source_group_key: None,
                        source_group_label: None,
                        source_reference: reference,
                        started_at: meta.started_at,
                        status_observations: rollout.status_observations,
                        status_scan_complete: rollout.status_scan_complete,
                        status_is_snapshot: false,
                        ended_at: None,
                        last_activity_at: None,
                    });
                    if let Some(reason) = rollout.status_error {
                        scan.failed_files += 1;
                        scan.error.get_or_insert(reason);
                    }
                }
                Err(reason) => {
                    scan.failed_files += 1;
                    scan.error.get_or_insert(reason);
                }
            }
        }
        if let Some(catalog) = load_codex_project_catalog(&self.home).await {
            for session in &mut scan.sessions {
                if let Some((key, label)) = catalog.group_for(session.working_directory.as_deref())
                {
                    session.source_group_key = Some(key);
                    session.source_group_label = Some(label);
                }
            }
            scan.grouping_available = true;
        }
        Ok(scan)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ScannedMeta {
    external_session_id: String,
    working_directory: Option<String>,
    started_at: Option<i64>,
}

#[derive(Debug, Clone)]
struct ScannedRollout {
    meta: ScannedMeta,
    status_observations: Vec<AgentStatusObservation>,
    status_scan_complete: bool,
    status_error: Option<SourceReason>,
}

#[derive(Debug, Deserialize)]
struct RolloutRecord {
    #[serde(rename = "type")]
    record_type: String,
    timestamp: Option<String>,
    payload: Option<SessionMetaPayload>,
}

#[derive(Debug, Deserialize)]
struct RolloutHeader {
    #[serde(rename = "type")]
    record_type: Option<String>,
}

#[derive(Debug, Deserialize)]
struct StatusEventRecord {
    payload: Option<StatusEventPayload>,
}

#[derive(Debug, Deserialize)]
struct StatusEventPayload {
    #[serde(rename = "type")]
    kind: Option<String>,
    turn_id: Option<String>,
    started_at: Option<i64>,
    completed_at: Option<i64>,
    #[serde(default)]
    error: Option<serde::de::IgnoredAny>,
}

#[derive(Debug, Deserialize)]
struct SessionMetaPayload {
    id: Option<String>,
    timestamp: Option<String>,
    cwd: Option<String>,
    cli_version: Option<String>,
}

fn read_bounded_first_line(reader: &mut dyn BufRead) -> Result<Vec<u8>, SourceReason> {
    let mut line = Vec::new();
    let read = (&mut *reader)
        .take((MAX_META_LINE_BYTES + 1) as u64)
        .read_until(b'\n', &mut line)
        .map_err(|error| {
            if error.kind() == std::io::ErrorKind::PermissionDenied {
                SourceReason::new(
                    "codex-session-permission-denied",
                    "无权读取 Codex 会话文件。",
                )
            } else {
                SourceReason::new("codex-session-unreadable", "无法读取 Codex 会话文件。")
            }
        })?;
    if read == 0 {
        return Err(SourceReason::new(
            "codex-session-invalid",
            "Codex 会话文件为空或缺少 session_meta。",
        ));
    }
    if line.len() > MAX_META_LINE_BYTES {
        return Err(SourceReason::new(
            "codex-session-invalid",
            "Codex session_meta 行超过安全长度上限。",
        ));
    }
    Ok(line)
}

fn codex_status_invalid() -> SourceReason {
    SourceReason::new(
        "codex-session-status-invalid",
        "Codex 会话的状态事件无法完整解析，已保留上次可靠状态。",
    )
}

fn codex_turn_id_valid(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
}

fn codex_source_time(seconds: Option<i64>, time_source: &str) -> (Option<i64>, Option<String>) {
    // Verified Codex task events encode Unix seconds in these fields. Refuse an
    // implausible unit/shape instead of publishing a fabricated occurrence time.
    match seconds
        .filter(|value| (1_000_000_000..=10_000_000_000).contains(value))
        .and_then(|value| value.checked_mul(1_000))
    {
        Some(milliseconds) => (Some(milliseconds), Some(time_source.to_string())),
        None => (None, None),
    }
}

/// Read the remainder of a verified-version rollout strictly as lifecycle
/// metadata. Unknown fields (message text, tool output, reasoning, token data)
/// are skipped by serde and never retained or logged. Only a complete,
/// ordered read is usable as status evidence; any malformed/oversized line
/// returns an incomplete observation so the repository can preserve the last
/// reliable state rather than infer a change from missing data.
fn read_status_observations(
    reader: &mut dyn BufRead,
) -> (Vec<AgentStatusObservation>, Option<SourceReason>) {
    let mut observations = Vec::new();
    let mut seen = HashSet::new();
    loop {
        let mut line = Vec::new();
        let read = (&mut *reader)
            .take((MAX_STATUS_LINE_BYTES + 1) as u64)
            .read_until(b'\n', &mut line);
        let bytes = match read {
            Ok(bytes) => bytes,
            Err(_) => {
                return (
                    observations,
                    Some(SourceReason::new(
                        "codex-session-status-unreadable",
                        "无法继续读取 Codex 会话的状态事件，已保留上次可靠状态。",
                    )),
                )
            }
        };
        if bytes == 0 {
            break;
        }
        if line.len() > MAX_STATUS_LINE_BYTES {
            return (
                observations,
                Some(SourceReason::new(
                    "codex-session-status-invalid",
                    "Codex 会话中有一条记录超出安全长度上限，无法完整确认状态。",
                )),
            );
        }
        if line.iter().all(|byte| byte.is_ascii_whitespace()) {
            continue;
        }
        let header: RolloutHeader = match serde_json::from_slice(&line) {
            Ok(header) => header,
            Err(_) => return (observations, Some(codex_status_invalid())),
        };
        if header.record_type.as_deref() != Some("event_msg") {
            continue;
        }
        let record: StatusEventRecord = match serde_json::from_slice(&line) {
            Ok(record) => record,
            Err(_) => return (observations, Some(codex_status_invalid())),
        };
        let Some(payload) = record.payload else {
            continue;
        };
        let Some(kind) = payload.kind.as_deref() else {
            continue;
        };
        let (native_status, status, source_seconds, time_source) = match kind {
            "task_started" => (
                CODEX_TASK_STARTED_NATIVE,
                AgentSessionStatus::Active,
                payload.started_at,
                CODEX_TURN_STARTED_TIME_SOURCE,
            ),
            "task_complete" if payload.error.is_some() => (
                CODEX_TASK_COMPLETE_ERROR_NATIVE,
                AgentSessionStatus::Failed,
                payload.completed_at,
                CODEX_TURN_COMPLETED_TIME_SOURCE,
            ),
            "task_complete" => (
                CODEX_TASK_COMPLETE_NATIVE,
                AgentSessionStatus::Completed,
                payload.completed_at,
                CODEX_TURN_COMPLETED_TIME_SOURCE,
            ),
            "turn_aborted" => (
                CODEX_TURN_ABORTED_NATIVE,
                AgentSessionStatus::Unknown,
                payload.completed_at,
                CODEX_TURN_COMPLETED_TIME_SOURCE,
            ),
            _ => continue,
        };
        let Some(turn_id) = payload
            .turn_id
            .as_deref()
            .map(str::trim)
            .filter(|value| codex_turn_id_valid(value))
        else {
            return (observations, Some(codex_status_invalid()));
        };
        let token = format!("{turn_id}:{native_status}");
        if !seen.insert(token.clone()) {
            continue;
        }
        let (occurred_at, time_source) = codex_source_time(source_seconds, time_source);
        observations.push(AgentStatusObservation {
            token,
            status,
            native_status: native_status.to_string(),
            occurred_at,
            time_source,
        });
    }
    (observations, None)
}

const MAX_CODEX_INDEX_BYTES: u64 = 8 * 1024 * 1024;
const MAX_CODEX_TITLE_LINE_BYTES: usize = 16 * 1024;
const MAX_CODEX_TITLE_CHARS: usize = 512;

/// Codex's rollout metadata has no explicit title field. Its desktop app exposes
/// user-facing names through the separate `session_index.jsonl` metadata index
/// (`id` + `thread_name`). Only those explicit index names are read here; title
/// guesses derived from conversation content (`state_*.sqlite` title/preview or
/// first-user-message fields) are never read. Missing/invalid index entries simply
/// leave a session untitled.
#[derive(Debug, Deserialize)]
struct CodexSessionIndexEntry {
    id: Option<String>,
    thread_name: Option<String>,
}

fn load_codex_session_titles(home: &Path) -> HashMap<String, String> {
    let Ok(file) = File::open(home.join("session_index.jsonl")) else {
        return HashMap::new();
    };
    let mut reader = BufReader::new(file.take(MAX_CODEX_INDEX_BYTES));
    let mut titles = HashMap::new();
    let mut line = Vec::new();
    loop {
        line.clear();
        let read = match reader.read_until(b'\n', &mut line) {
            Ok(read) => read,
            Err(_) => break,
        };
        if read == 0 {
            break;
        }
        if line.len() > MAX_CODEX_TITLE_LINE_BYTES {
            continue;
        }
        let Ok(entry) = serde_json::from_slice::<CodexSessionIndexEntry>(&line) else {
            continue;
        };
        let Some(id) = entry
            .id
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty() && value.len() <= 256)
        else {
            continue;
        };
        let Some(title) = entry
            .thread_name
            .map(|value| value.trim().to_string())
            .filter(|value| {
                !value.is_empty()
                    && value.chars().count() <= MAX_CODEX_TITLE_CHARS
                    && !value.chars().any(|character| character.is_control())
            })
        else {
            continue;
        };
        titles.insert(id, title);
    }
    titles
}

fn parse_session_meta(line: &[u8]) -> Result<ScannedMeta, SourceReason> {
    let invalid = || {
        SourceReason::new(
            "codex-session-invalid",
            "Codex 会话首条记录不是结构完整的 session_meta。",
        )
    };
    let record: RolloutRecord = serde_json::from_slice(line).map_err(|_| invalid())?;
    if record.record_type != "session_meta" {
        return Err(invalid());
    }
    let payload = record.payload.ok_or_else(invalid)?;
    let version = payload
        .cli_version
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| {
            SourceReason::new(
                "codex-session-version-unknown",
                "Codex 会话未提供可验证的 CLI 版本。",
            )
        })?;
    if !is_supported_codex_version(version) {
        return Err(SourceReason::new(
            "codex-session-version-unsupported",
            "Codex 会话来自尚未验证的 CLI 版本，已跳过。",
        ));
    }
    let external_session_id = payload
        .id
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty() && value.len() <= 256)
        .ok_or_else(invalid)?;
    let working_directory = payload
        .cwd
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    let started_at = payload
        .timestamp
        .as_deref()
        .or(record.timestamp.as_deref())
        .and_then(parse_rfc3339_ms);
    Ok(ScannedMeta {
        external_session_id,
        working_directory,
        started_at,
    })
}

pub(crate) fn parse_rfc3339_ms(value: &str) -> Option<i64> {
    let parsed = OffsetDateTime::parse(value.trim(), &Rfc3339).ok()?;
    i64::try_from(parsed.unix_timestamp_nanos() / 1_000_000).ok()
}

fn parse_codex_cli_version(output: &str) -> Option<String> {
    let first = output.lines().next()?.trim();
    let version = first.strip_prefix("codex-cli ").unwrap_or(first).trim();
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

fn is_supported_codex_version(version: &str) -> bool {
    SUPPORTED_CODEX_CLI_VERSIONS.contains(&version)
}

fn collect_session_paths(dir: &Path, paths: &mut Vec<PathBuf>) -> std::io::Result<()> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        if file_type.is_dir() {
            collect_session_paths(&entry.path(), paths)?;
        } else if file_type.is_file() {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if name.ends_with(".jsonl.zst") || name.ends_with(".jsonl") {
                paths.push(entry.path());
            }
        }
    }
    Ok(())
}

#[derive(Debug, Clone)]
struct CodexProjectCatalog {
    names: HashMap<String, String>,
    roots: Vec<(String, String)>,
}

impl CodexProjectCatalog {
    fn group_for(&self, cwd: Option<&str>) -> Option<(String, String)> {
        let cwd = cwd?;
        let cwd_key = crate::agent_projects::path_key(cwd);
        let mut exact: BTreeMap<String, String> = BTreeMap::new();
        let mut ancestors: BTreeMap<String, String> = BTreeMap::new();
        for (project_id, root_key) in &self.roots {
            let Some(name) = self.names.get(project_id) else {
                continue;
            };
            if cwd_key == *root_key {
                exact.insert(project_id.clone(), name.clone());
            } else if cwd_key.len() > root_key.len()
                && cwd_key.starts_with(root_key)
                && cwd_key.as_bytes().get(root_key.len()) == Some(&b'\\')
            {
                ancestors.insert(project_id.clone(), name.clone());
            }
        }
        if exact.len() == 1 {
            return exact.into_iter().next();
        }
        if exact.is_empty() && ancestors.len() == 1 {
            return ancestors.into_iter().next();
        }
        None
    }
}

/// Read the Codex desktop/app's own project catalog from its read-only state
/// database. A missing or unreadable database is not a session failure: it
/// just leaves sessions ungrouped. This does not claim an unverified format is
/// permanently supported.
async fn load_codex_project_catalog(home: &Path) -> Option<CodexProjectCatalog> {
    let database_path = home.join("state_5.sqlite");
    if !database_path.is_file() {
        return None;
    }
    let options = SqliteConnectOptions::new()
        .filename(&database_path)
        .read_only(true)
        .busy_timeout(Duration::from_secs(2));
    let mut connection = sqlx::SqliteConnection::connect_with(&options).await.ok()?;
    let project_rows = sqlx::query("SELECT id, name FROM projects ORDER BY position, id")
        .fetch_all(&mut connection)
        .await
        .ok()?;
    let root_rows =
        sqlx::query("SELECT project_id, path FROM project_roots ORDER BY project_id, position")
            .fetch_all(&mut connection)
            .await
            .ok()?;
    let _ = connection.close().await;

    let mut names = HashMap::new();
    for row in &project_rows {
        let id: String = row.try_get("id").ok()?;
        let name: String = row.try_get("name").ok()?;
        if !name.trim().is_empty() {
            names.insert(id, name.trim().to_string());
        }
    }
    let mut roots = Vec::new();
    for row in &root_rows {
        let project_id: String = row.try_get("project_id").ok()?;
        let path: String = row.try_get("path").ok()?;
        if names.contains_key(&project_id) {
            roots.push((project_id, crate::agent_projects::path_key(&path)));
        }
    }
    Some(CodexProjectCatalog { names, roots })
}

fn parse_codex_package_version(package_dir_name: &str) -> Option<Vec<u64>> {
    let rest = package_dir_name.strip_prefix("OpenAI.Codex_")?;
    let version = rest.split('_').next()?;
    let parts = version
        .split('.')
        .map(str::parse::<u64>)
        .collect::<Result<Vec<_>, _>>()
        .ok()?;
    (!parts.is_empty()).then_some(parts)
}

fn highest_codex_package(candidates: Vec<(Vec<u64>, PathBuf)>) -> Option<PathBuf> {
    candidates
        .into_iter()
        .max_by(|left, right| left.0.cmp(&right.0).then_with(|| left.1.cmp(&right.1)))
        .map(|(_, executable)| executable)
}

/// Locate the Codex executable from the highest installed Windows package.
/// Opening does not evaluate the CLI text version: a newer package is still the
/// right binary to hand off to. The metadata parser keeps its own version gate.
/// Resolving the bundled Codex executable runs a PowerShell Appx query when the
/// WindowsApps directory is not readable (the normal unelevated case). That lookup
/// is used by every Codex refresh and by the Agents page's open-readiness read, so
/// cache its answer instead of paying for that process spawn on every read.
///
/// The answer (including `None`) is reused for 15 minutes. After that the previous
/// value is returned immediately and one background thread re-runs the original
/// discovery; the next call sees the refreshed value. A newly installed or upgraded
/// Codex is therefore discovered shortly after the TTL without blocking a page entry
/// or a Codex refresh on the PowerShell query.
struct BundledCodexCache {
    value: Option<PathBuf>,
    checked_at: Option<Instant>,
    refreshing: bool,
}

impl BundledCodexCache {
    const fn new() -> Self {
        Self {
            value: None,
            checked_at: None,
            refreshing: false,
        }
    }
}

static BUNDLED_CODEX_EXECUTABLE: Mutex<BundledCodexCache> = Mutex::new(BundledCodexCache::new());
const BUNDLED_CODEX_CACHE_TTL: Duration = Duration::from_secs(15 * 60);

fn find_bundled_codex_executable() -> Option<PathBuf> {
    enum Action {
        FirstProbe,
        RefreshInBackground,
        Reuse,
    }
    let (action, cached) = {
        let Ok(mut cache) = BUNDLED_CODEX_EXECUTABLE.lock() else {
            return locate_bundled_codex_executable();
        };
        match cache.checked_at {
            None => (Action::FirstProbe, None),
            Some(checked_at) if checked_at.elapsed() < BUNDLED_CODEX_CACHE_TTL => {
                (Action::Reuse, cache.value.clone())
            }
            Some(_) => {
                let value = cache.value.clone();
                if cache.refreshing {
                    (Action::Reuse, value)
                } else {
                    cache.refreshing = true;
                    (Action::RefreshInBackground, value)
                }
            }
        }
    };
    match action {
        Action::Reuse => cached,
        Action::FirstProbe => {
            let resolved = locate_bundled_codex_executable();
            if let Ok(mut cache) = BUNDLED_CODEX_EXECUTABLE.lock() {
                cache.value = resolved.clone();
                cache.checked_at = Some(Instant::now());
            }
            resolved
        }
        Action::RefreshInBackground => {
            std::thread::spawn(|| {
                let resolved = locate_bundled_codex_executable();
                if let Ok(mut cache) = BUNDLED_CODEX_EXECUTABLE.lock() {
                    cache.value = resolved;
                    cache.checked_at = Some(Instant::now());
                    cache.refreshing = false;
                }
            });
            cached
        }
    }
}

fn locate_bundled_codex_executable() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        fn codex_executable_in(install: &Path) -> Option<PathBuf> {
            let candidate = install.join("app").join("resources").join("codex.exe");
            candidate.is_file().then_some(candidate)
        }

        fn from_readable_windows_apps() -> Vec<(Vec<u64>, PathBuf)> {
            let Some(program_files) = std::env::var_os("ProgramFiles") else {
                return Vec::new();
            };
            let windows_apps = PathBuf::from(program_files).join("WindowsApps");
            let Ok(entries) = fs::read_dir(windows_apps) else {
                return Vec::new();
            };
            entries
                .filter_map(Result::ok)
                .filter(|entry| {
                    entry
                        .file_name()
                        .to_string_lossy()
                        .starts_with("OpenAI.Codex_")
                        && entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false)
                })
                .filter_map(|entry| {
                    let name = entry.file_name();
                    let version = parse_codex_package_version(&name.to_string_lossy())?;
                    let executable = codex_executable_in(&entry.path())?;
                    Some((version, executable))
                })
                .collect()
        }

        fn from_appx_package_query() -> Vec<(Vec<u64>, PathBuf)> {
            // WindowsApps root listing may be denied to unelevated users on current
            // Windows. The read-only package query lists installed locations without
            // requiring elevation; we choose the highest package version ourselves
            // instead of trusting string sorting in PowerShell.
            let mut command = Command::new("powershell.exe");
            command
                .args([
                    "-NoProfile",
                    "-NonInteractive",
                    "-Command",
                    "Get-AppxPackage -Name 'OpenAI.Codex' | ForEach-Object { \"$($_.Version)|$($_.InstallLocation)\" }",
                ])
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::null());
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
            let Ok(output) = command.output() else {
                return Vec::new();
            };
            if !output.status.success() {
                return Vec::new();
            }
            let text = String::from_utf8_lossy(&output.stdout);
            text.lines()
                .filter_map(|line| {
                    let (version, install) = line.trim().split_once('|')?;
                    if install.is_empty() || install.len() > 1024 {
                        return None;
                    }
                    let version = parse_codex_package_version(&format!("OpenAI.Codex_{version}_"))?;
                    let executable = codex_executable_in(Path::new(install))?;
                    Some((version, executable))
                })
                .collect()
        }

        let mut candidates = from_readable_windows_apps();
        candidates.extend(from_appx_package_query());
        highest_codex_package(candidates)
    }
    #[cfg(not(windows))]
    {
        None
    }
}

pub fn adapter_for(provider_key: Option<&str>) -> Option<Box<dyn AgentAdapter>> {
    match provider_key {
        Some(CODEX_PROVIDER_KEY) => Some(Box::new(CodexAdapter::for_current_user())),
        Some(crate::opencode::OPENCODE_PROVIDER_KEY) => Some(Box::new(
            crate::opencode::OpenCodeAdapter::for_current_user(),
        )),
        Some(crate::claude_code::CLAUDE_PROVIDER_KEY) => Some(Box::new(
            crate::claude_code::ClaudeCodeAdapter::for_current_user(),
        )),
        Some(crate::dsh::DSH_PROVIDER_KEY) => {
            Some(Box::new(crate::dsh::DshAdapter::for_current_user()))
        }
        _ => None,
    }
}

pub fn check_agent_source_health(
    provider_key: Option<&str>,
) -> (SourceHealthStatus, Option<SourceReason>) {
    let Some(adapter) = adapter_for(provider_key) else {
        return (
            SourceHealthStatus::Unsupported,
            Some(SourceReason::new(
                "agent-provider-not-implemented",
                "该 Agent 来源尚未接入 Adapter。",
            )),
        );
    };
    let detection = adapter.detect();
    (detection.health, detection.reason)
}

pub async fn list_agents(
    database: &Database,
    now: i64,
) -> Result<Vec<AgentProviderView>, ProjectError> {
    reconcile_auto_associations(database.pool(), now).await?;
    let repository = AgentRepository::new(database.pool());
    let providers = repository.list_providers().await?;
    let projects = ProjectRepository::new(database.pool())
        .list_projects()
        .await?;
    let roots = active_roots(&projects);
    let mut provider_rows = Vec::with_capacity(providers.len());
    for provider in &providers {
        provider_rows.push(repository.list_sessions(&provider.id).await?);
    }
    let mut root_common_cache = HashMap::new();
    let mut cwd_common_cache = HashMap::new();
    prefetch_git_common_keys(
        provider_rows.iter().flatten(),
        &projects,
        &roots,
        &mut root_common_cache,
        &mut cwd_common_cache,
    )
    .await;
    let source_repository = SourceRepository::new(database.pool());
    let mut views = Vec::with_capacity(providers.len());
    for (provider, rows) in providers.into_iter().zip(provider_rows) {
        let Some(source_row) = source_repository
            .find_agent_source_by_provider_key(&provider.provider_key)
            .await?
        else {
            continue;
        };
        let source = sources::get_source(database, &source_row.id, now).await?;
        let mut sessions = Vec::with_capacity(rows.len());
        for row in rows {
            let project = row.project_id.as_ref().and_then(|project_id| {
                projects
                    .iter()
                    .find(|project| &project.id == project_id)
                    .map(|project| AgentProjectRef {
                        id: project.id.clone(),
                        name: project.name.clone(),
                        status: project.status,
                    })
            });
            let (project_association, candidate_projects) = resolve_session_association(
                &row,
                &projects,
                &roots,
                &mut root_common_cache,
                &mut cwd_common_cache,
            )
            .await?;
            sessions.push(AgentSessionView {
                id: row.id,
                provider_id: row.provider_id,
                external_session_id: row.external_session_id,
                project_id: row.project_id,
                project,
                project_association,
                candidate_projects,
                source_group_key: row.source_group_key,
                source_group_label: row.source_group_label,
                title: row.title,
                working_directory: row.working_directory,
                source_reference: row.source_reference,
                status: row.status,
                status_native: row.status_native,
                status_observed_at: row.status_observed_at,
                started_at: row.started_at,
                ended_at: row.ended_at,
                last_activity_at: row.last_activity_at,
                collected_at: row.collected_at,
                created_at: row.created_at,
                updated_at: row.updated_at,
            });
        }
        views.push(AgentProviderView {
            id: provider.id,
            provider_key: provider.provider_key,
            display_name: provider.display_name,
            adapter_key: provider.adapter_key,
            source,
            sessions,
        });
    }
    Ok(views)
}

fn sync_error(code: &str, message: impl Into<String>) -> ProjectError {
    ProjectError::new(code, message)
}

#[allow(clippy::too_many_arguments)]
async fn write_agent_sync(
    database: &Database,
    source_id: &str,
    provider_id: Option<&str>,
    sessions: &[AgentSessionInput],
    grouping_available: bool,
    result: SyncResult,
    error: Option<SourceReason>,
    coverage: NewCoverage,
    now: i64,
) -> Result<(), ProjectError> {
    let sync = NewSyncRecord {
        source_id: source_id.to_string(),
        started_at: now,
        finished_at: now,
        result,
        error,
        coverage: vec![coverage],
    };
    // The persisted batch reads existing sessions before writing. Parallel provider
    // refreshes must therefore take the write lock up front: a deferred read snapshot
    // would otherwise fail to upgrade with SQLITE_BUSY_SNAPSHOT against another provider.
    let mut transaction = database.pool().begin_with("BEGIN IMMEDIATE").await?;
    if let Some(provider_id) = provider_id {
        apply_scan_in(
            &mut transaction,
            provider_id,
            sessions,
            grouping_available,
            now,
        )
        .await?;
    }
    insert_sync_in(&mut transaction, &sync).await?;
    transaction.commit().await?;
    Ok(())
}

pub async fn refresh_agent_source(
    database: &Database,
    source: &SourceRow,
    now: i64,
) -> Result<(), ProjectError> {
    let Some(adapter) = adapter_for(source.provider_key.as_deref()) else {
        return Err(sync_error(
            "agent-provider-not-implemented",
            "该 Agent 来源尚未接入 Adapter。",
        ));
    };
    refresh_agent_adapter(database, source, adapter.as_ref(), now).await
}

async fn refresh_agent_adapter(
    database: &Database,
    source: &SourceRow,
    adapter: &dyn AgentAdapter,
    now: i64,
) -> Result<(), ProjectError> {
    let scope_key = adapter.session_scope_key();
    let scope_label = adapter.session_scope_label();
    let sync_failed_code = format!("{}-sync-failed", adapter.provider_key());
    let repository = AgentRepository::new(database.pool());
    let Some(provider) = repository
        .list_providers()
        .await?
        .into_iter()
        .find(|provider| Some(provider.provider_key.as_str()) == source.provider_key.as_deref())
    else {
        return Err(sync_error(
            "agent-provider-not-found",
            "Agent Provider 尚未注册。",
        ));
    };

    let mut scan = match adapter.scan().await {
        Ok(scan) => scan,
        Err(reason) => {
            let coverage = NewCoverage {
                scope_key: scope_key.to_string(),
                scope_label: scope_label.to_string(),
                refreshed: false,
                confirmed_at: None,
                reason: Some(reason.clone()),
            };
            let message = reason.message.clone();
            write_agent_sync(
                database,
                &source.id,
                None,
                &[],
                false,
                SyncResult::Failed,
                Some(reason),
                coverage,
                now,
            )
            .await?;
            return Err(sync_error(&sync_failed_code, message));
        }
    };
    for session in &mut scan.sessions {
        if session.working_directory_canonical.is_none() {
            session.working_directory_canonical =
                canonical_working_directory(session.working_directory.as_deref());
        }
    }

    let some_failed = scan.failed_files > 0;
    let all_failed = some_failed && scan.sessions.is_empty() && scan.files_seen > 0;
    let first_error = if some_failed {
        Some(scan.error.clone().unwrap_or_else(|| {
            SourceReason::new(
                format!("{}-session-partial", adapter.provider_key()),
                "部分 Agent 会话记录无法读取或格式未验证。",
            )
        }))
    } else {
        None
    };
    let (result, coverage, error) = if all_failed {
        let reason = first_error.clone().unwrap_or_else(|| {
            SourceReason::new(
                format!("{}-session-unreadable", adapter.provider_key()),
                "无法读取 Agent 会话记录。",
            )
        });
        (
            SyncResult::Failed,
            NewCoverage {
                scope_key: scope_key.to_string(),
                scope_label: scope_label.to_string(),
                refreshed: false,
                confirmed_at: None,
                reason: Some(reason.clone()),
            },
            Some(reason),
        )
    } else if some_failed {
        (
            SyncResult::Partial,
            NewCoverage {
                scope_key: scope_key.to_string(),
                scope_label: scope_label.to_string(),
                refreshed: true,
                confirmed_at: Some(now),
                reason: None,
            },
            first_error,
        )
    } else {
        (
            SyncResult::Succeeded,
            NewCoverage {
                scope_key: scope_key.to_string(),
                scope_label: scope_label.to_string(),
                refreshed: true,
                confirmed_at: Some(now),
                reason: None,
            },
            None,
        )
    };

    write_agent_sync(
        database,
        &source.id,
        Some(&provider.id),
        &scan.sessions,
        scan.grouping_available,
        result,
        error,
        coverage,
        now,
    )
    .await?;
    if all_failed {
        return Err(sync_error(
            &sync_failed_code,
            scan.error
                .map(|reason| reason.message)
                .unwrap_or_else(|| "Agent 会话同步没有确认任何记录。".to_string()),
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent_repository::{
        AGENT_SESSION_COMPLETED_EVENT, AGENT_SESSION_FAILED_EVENT, AGENT_SESSION_INTERRUPTED_EVENT,
        AGENT_SESSION_STARTED_EVENT,
    };
    use crate::database::initialize_database;
    use crate::sources::DataFreshness;
    use sqlx::SqliteConnection;
    use tempfile::tempdir;

    async fn codex_provider_view(database: &Database, now: i64) -> AgentProviderView {
        list_agents(database, now)
            .await
            .unwrap()
            .into_iter()
            .find(|provider| provider.provider_key == CODEX_PROVIDER_KEY)
            .expect("codex provider is registered")
    }

    #[test]
    fn supports_verified_versions_only() {
        assert!(is_supported_codex_version("0.180.0-alpha.5"));
        assert!(is_supported_codex_version("0.180.0-alpha.5.1"));
        assert!(is_supported_codex_version("0.163.0-alpha.10.2"));
        assert!(!is_supported_codex_version("0.181.0-alpha.1"));
        assert!(!is_supported_codex_version(""));
    }

    #[test]
    fn parses_cli_version_without_echoing_arbitrary_output() {
        assert_eq!(
            parse_codex_cli_version("codex-cli 0.180.0-alpha.5\n"),
            Some("0.180.0-alpha.5".to_string())
        );
        assert_eq!(
            parse_codex_cli_version("0.171.0-alpha.13.2"),
            Some("0.171.0-alpha.13.2".to_string())
        );
        assert_eq!(parse_codex_cli_version("codex-cli <not a version>"), None);
        assert_eq!(parse_codex_cli_version(""), None);
    }

    #[test]
    fn codex_titles_only_come_from_explicit_session_index_names() {
        let dir = tempdir().unwrap();
        let index = [
            r#"{"id":"s1","thread_name":"  Explicit session name  ","updated_at":"2026-12-24T10:00:00Z"}"#,
            r#"{"id":"s2","thread_name":"First name"}"#,
            r#"{"id":"s2","thread_name":"Latest name"}"#,
            r#"{"id":"bad-control","thread_name":"bad\nline"}"#,
            r#"{"id":"","thread_name":"blank id"}"#,
            r#"{"id":"no-name"}"#,
            "not json",
        ]
        .join("\n");
        fs::write(dir.path().join("session_index.jsonl"), index).unwrap();
        let titles = load_codex_session_titles(dir.path());
        assert_eq!(titles.len(), 2);
        assert_eq!(
            titles.get("s1").map(String::as_str),
            Some("Explicit session name")
        );
        assert_eq!(titles.get("s2").map(String::as_str), Some("Latest name"));
        assert!(!titles.contains_key("bad-control"));
        assert!(!titles.contains_key("no-name"));
        assert!(load_codex_session_titles(&tempdir().unwrap().path().join("missing")).is_empty());
    }

    #[test]
    fn metadata_parser_keeps_only_explicit_fields() {
        let fixture = include_str!("../tests/fixtures/codex/rollout-0.180.0-alpha.5.jsonl");
        let line = fixture.lines().next().unwrap();
        let meta = parse_session_meta(line.as_bytes()).unwrap();
        assert_eq!(meta.external_session_id, "fixture-session-1");
        assert_eq!(
            meta.working_directory.as_deref(),
            Some(r"C:\work\fixture-app")
        );
        assert!(meta.started_at.is_some());
        assert!(!format!("{meta:?}").contains("BODY-PROBE"));
        assert!(!format!("{meta:?}").contains("TOOL-OUTPUT-PROBE"));
    }

    #[test]
    fn metadata_parser_rejects_unknown_version_and_bad_shapes() {
        let unsupported = br#"{"type":"session_meta","payload":{"id":"s","cwd":"C:\\work","cli_version":"9.9.9"}}"#;
        assert_eq!(
            parse_session_meta(unsupported).unwrap_err().code,
            "codex-session-version-unsupported"
        );
        let not_meta =
            br#"{"type":"response_item","payload":{"type":"message","content":"BODY-PROBE"}}"#;
        assert_eq!(
            parse_session_meta(not_meta).unwrap_err().code,
            "codex-session-invalid"
        );
        let missing_id = br#"{"type":"session_meta","payload":{"cli_version":"0.180.0-alpha.5"}}"#;
        assert_eq!(
            parse_session_meta(missing_id).unwrap_err().code,
            "codex-session-invalid"
        );
    }

    #[tokio::test]
    async fn scans_plain_and_zstd_rollout_without_exposing_probes() {
        let root = tempdir().unwrap();
        let home = root.path().join("codex-home");
        let sessions = home.join("sessions").join("2026").join("12").join("23");
        fs::create_dir_all(&sessions).unwrap();
        let meta = r#"{"timestamp":"2026-12-23T11:00:00Z","type":"session_meta","payload":{"id":"session-1","session_id":"root-1","timestamp":"2026-12-23T09:00:00Z","cwd":"C:\\work\\demo","cli_version":"0.180.0-alpha.5","base_instructions":"BODY-PROBE"}}"#;
        let mut plain = String::from(meta);
        plain.push_str("\n{\"type\":\"response_item\",\"payload\":{\"content\":\"TOOL-PROBE\"}}\n");
        fs::write(sessions.join("rollout-a.jsonl"), plain).unwrap();
        let zstd_meta = meta.replace("session-1", "session-2");
        fs::write(
            sessions.join("rollout-b.jsonl.zst"),
            zstd::encode_all(zstd_meta.as_bytes(), 0).unwrap(),
        )
        .unwrap();

        let adapter = CodexAdapter::with_paths(home, PathBuf::from("unused-codex.exe"));
        let scan = adapter.scan().await.unwrap();
        assert_eq!(scan.files_seen, 2);
        assert_eq!(scan.failed_files, 0);
        assert_eq!(scan.sessions.len(), 2);
        let ids: HashSet<_> = scan
            .sessions
            .iter()
            .map(|session| session.external_session_id.as_str())
            .collect();
        assert_eq!(ids, HashSet::from(["session-1", "session-2"]));
        for session in &scan.sessions {
            assert_eq!(session.title, None);
            assert_eq!(session.working_directory.as_deref(), Some(r"C:\work\demo"));
            assert!(session
                .source_reference
                .as_deref()
                .unwrap()
                .starts_with("sessions/"));
            assert!(session.started_at.is_some());
            assert!(!format!("{session:?}").contains("BODY-PROBE"));
            assert!(!format!("{session:?}").contains("TOOL-PROBE"));
        }
    }

    #[tokio::test]
    async fn refresh_is_idempotent_and_advances_only_confirmation_when_unchanged() {
        let app_data = tempdir().unwrap();
        let database = initialize_database(app_data.path()).await.unwrap();
        let source = SourceRepository::new(database.pool())
            .get_row(CODEX_SOURCE_ID)
            .await
            .unwrap()
            .unwrap();
        let root = tempdir().unwrap();
        let home = root.path().join("codex-home");
        let sessions = home.join("sessions").join("2026").join("12").join("23");
        fs::create_dir_all(&sessions).unwrap();
        let path = sessions.join("rollout-a.jsonl");
        let make = |id: &str, cwd: &str| {
            format!(
                "{{\"timestamp\":\"2026-12-23T11:00:00Z\",\"type\":\"session_meta\",\"payload\":{{\"id\":\"{id}\",\"timestamp\":\"2026-12-23T09:00:00Z\",\"cwd\":\"{cwd}\",\"cli_version\":\"0.180.0-alpha.5\"}}}}\n{{\"type\":\"response_item\",\"payload\":{{\"content\":\"BODY-PROBE\"}}}}\n"
            )
        };
        fs::write(&path, make("session-1", r"C:\\work\\demo")).unwrap();
        let adapter = CodexAdapter::with_paths(home.clone(), PathBuf::from("unused-codex.exe"));

        refresh_agent_adapter(&database, &source, &adapter, 10_000)
            .await
            .unwrap();
        let first = codex_provider_view(&database, 10_000).await;
        assert_eq!(first.provider_key, CODEX_PROVIDER_KEY);
        assert_eq!(first.source.freshness, DataFreshness::Fresh);
        assert_eq!(first.sessions.len(), 1);
        let first_session = &first.sessions[0];
        assert_eq!(first_session.external_session_id, "session-1");
        assert_eq!(first_session.title, None);
        assert_eq!(first_session.status.as_db_str(), "UNKNOWN");
        assert_eq!(first_session.updated_at, 10_000);
        assert_eq!(first_session.collected_at, 10_000);
        assert!(!serde_json::to_string(&first)
            .unwrap()
            .contains("BODY-PROBE"));

        refresh_agent_adapter(&database, &source, &adapter, 11_000)
            .await
            .unwrap();
        let second = codex_provider_view(&database, 11_000).await;
        let unchanged = &second.sessions[0];
        assert_eq!(second.sessions.len(), 1);
        assert_eq!(
            unchanged.updated_at, 10_000,
            "unchanged scan must not touch updated_at"
        );
        assert_eq!(unchanged.collected_at, 11_000);

        fs::write(&path, make("session-1", r"C:\\work\\changed")).unwrap();
        refresh_agent_adapter(&database, &source, &adapter, 12_000)
            .await
            .unwrap();
        let third = codex_provider_view(&database, 12_000).await;
        let changed = &third.sessions[0];
        assert_eq!(third.sessions.len(), 1);
        assert_eq!(changed.updated_at, 12_000);
        assert_eq!(changed.collected_at, 12_000);
        assert_eq!(
            changed.working_directory.as_deref(),
            Some(r"C:\work\changed")
        );

        let activity_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM activity_events")
            .fetch_one(database.pool())
            .await
            .unwrap();
        assert_eq!(
            activity_count, 0,
            "first collection is a baseline, not activity"
        );
    }

    #[tokio::test]
    async fn scan_keeps_rows_when_a_file_disappears_and_reports_partial_on_bad_file() {
        let app_data = tempdir().unwrap();
        let database = initialize_database(app_data.path()).await.unwrap();
        let source = SourceRepository::new(database.pool())
            .get_row(CODEX_SOURCE_ID)
            .await
            .unwrap()
            .unwrap();
        let root = tempdir().unwrap();
        let home = root.path().join("codex-home");
        let sessions = home.join("sessions").join("2026").join("12").join("23");
        fs::create_dir_all(&sessions).unwrap();
        let one = sessions.join("one.jsonl");
        let two = sessions.join("two.jsonl");
        fs::write(&one, "{\"type\":\"session_meta\",\"payload\":{\"id\":\"one\",\"cli_version\":\"0.180.0-alpha.5\"}}\n{\"type\":\"response_item\",\"content\":\"BODY-PROBE\"}\n").unwrap();
        fs::write(&two, "{\"type\":\"session_meta\",\"payload\":{\"id\":\"two\",\"cli_version\":\"0.180.0-alpha.5\"}}\n").unwrap();
        let adapter = CodexAdapter::with_paths(home.clone(), PathBuf::from("unused-codex.exe"));
        refresh_agent_adapter(&database, &source, &adapter, 1_000)
            .await
            .unwrap();
        assert_eq!(
            codex_provider_view(&database, 1_000).await.sessions.len(),
            2
        );

        fs::remove_file(&two).unwrap();
        fs::write(
            sessions.join("bad.jsonl"),
            "{\"type\":\"session_meta\",\"payload\":{\"id\":\"bad\",\"cli_version\":\"9.9.9\"}}\n",
        )
        .unwrap();
        refresh_agent_adapter(&database, &source, &adapter, 2_000)
            .await
            .unwrap();
        let view = &codex_provider_view(&database, 2_000).await;
        assert_eq!(
            view.sessions.len(),
            2,
            "a missing file is not deletion evidence"
        );
        assert_eq!(
            view.source.latest_sync.as_ref().unwrap().result,
            SyncResult::Partial
        );
        assert!(view.source.latest_sync.as_ref().unwrap().error.is_some());
        assert_eq!(view.sessions[0].status.as_db_str(), "UNKNOWN");

        let health = CodexAdapter::with_paths(
            PathBuf::from("missing-codex-home"),
            PathBuf::from("missing-codex.exe"),
        )
        .detect();
        assert_eq!(health.health, SourceHealthStatus::Unavailable);
        assert!(health.reason.is_some());
    }

    #[tokio::test]
    async fn scan_groups_sessions_by_codex_native_project_roots_and_keeps_unknown_unclassified() {
        let root = tempdir().unwrap();
        let home = root.path().join("codex-home");
        let alpha = root.path().join("project-alpha");
        let beta = root.path().join("project-beta");
        let outside = root.path().join("outside");
        fs::create_dir_all(alpha.join("packages").join("api")).unwrap();
        fs::create_dir_all(&beta).unwrap();
        fs::create_dir_all(&outside).unwrap();
        let sessions = home.join("sessions").join("2026").join("12").join("23");
        fs::create_dir_all(&sessions).unwrap();
        let mut state_path = home.join("state_5.sqlite");
        state_path.pop();
        fs::create_dir_all(&state_path).unwrap();
        let state_path = state_path.join("state_5.sqlite");
        let options = SqliteConnectOptions::new()
            .filename(&state_path)
            .create_if_missing(true);
        let mut state = sqlx::SqliteConnection::connect_with(&options)
            .await
            .unwrap();
        sqlx::query("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, position INTEGER NOT NULL DEFAULT 0)")
            .execute(&mut state)
            .await
            .unwrap();
        sqlx::query(
            "CREATE TABLE project_roots (project_id TEXT NOT NULL, position INTEGER NOT NULL, \
             path TEXT NOT NULL, PRIMARY KEY (project_id, position))",
        )
        .execute(&mut state)
        .await
        .unwrap();
        sqlx::query("INSERT INTO projects (id, name, position) VALUES ('p-alpha', 'Alpha', 0), ('p-beta', 'Beta', 1)")
            .execute(&mut state)
            .await
            .unwrap();
        sqlx::query("INSERT INTO project_roots (project_id, position, path) VALUES ('p-alpha', 0, ?), ('p-beta', 0, ?)")
            .bind(alpha.to_string_lossy().as_ref())
            .bind(beta.to_string_lossy().as_ref())
            .execute(&mut state)
            .await
            .unwrap();
        let _ = state.close().await;

        let write_session = |id: &str, cwd: &Path| {
            let line = serde_json::json!({
                "timestamp": "2026-12-23T11:00:00Z",
                "type": "session_meta",
                "payload": {
                    "id": id,
                    "timestamp": "2026-12-23T09:00:00Z",
                    "cwd": cwd.to_string_lossy(),
                    "cli_version": "0.180.0-alpha.5",
                    "base_instructions": "BODY-PROBE"
                }
            });
            fs::write(
                sessions.join(format!("rollout-{id}.jsonl")),
                format!("{line}\n"),
            )
            .unwrap();
        };
        write_session("s-alpha", &alpha);
        write_session("s-alpha-sub", &alpha.join("packages").join("api"));
        write_session("s-outside", &outside);
        let adapter = CodexAdapter::with_paths(home, PathBuf::from("unused-codex.exe"));
        let scan = adapter.scan().await.unwrap();
        assert!(scan.grouping_available);
        let by_id = |id: &str| {
            scan.sessions
                .iter()
                .find(|session| session.external_session_id == id)
                .unwrap()
        };
        assert_eq!(
            by_id("s-alpha").source_group_key.as_deref(),
            Some("p-alpha")
        );
        assert_eq!(
            by_id("s-alpha").source_group_label.as_deref(),
            Some("Alpha")
        );
        assert_eq!(
            by_id("s-alpha-sub").source_group_key.as_deref(),
            Some("p-alpha")
        );
        assert_eq!(by_id("s-outside").source_group_key, None);
        assert_eq!(by_id("s-outside").source_group_label, None);
        assert!(!format!("{scan:?}").contains("BODY-PROBE"));
    }

    #[tokio::test]
    async fn status_fixture_maps_native_lifecycle_to_standard_states_only() {
        let root = tempdir().unwrap();
        let home = root.path().join("codex-home");
        let sessions = home.join("sessions").join("2026").join("12").join("23");
        fs::create_dir_all(&sessions).unwrap();
        fs::write(
            sessions.join("rollout-status.jsonl"),
            include_str!("../tests/fixtures/codex/rollout-0.180.0-alpha.5-status.jsonl"),
        )
        .unwrap();
        let adapter = CodexAdapter::with_paths(home, PathBuf::from("unused-codex.exe"));
        let scan = adapter.scan().await.unwrap();
        assert_eq!(scan.failed_files, 0);
        assert!(scan.error.is_none());
        let session = &scan.sessions[0];
        assert!(session.status_scan_complete);
        let natives: Vec<_> = session
            .status_observations
            .iter()
            .map(|observation| observation.native_status.as_str())
            .collect();
        assert_eq!(
            natives,
            vec![
                "task_started",
                "task_started",
                "task_complete",
                "task_started",
                "task_complete:error",
                "task_started",
                "turn_aborted",
            ]
        );
        let states: Vec<_> = session
            .status_observations
            .iter()
            .map(|observation| observation.status)
            .collect();
        assert_eq!(
            states,
            vec![
                AgentSessionStatus::Active,
                AgentSessionStatus::Active,
                AgentSessionStatus::Completed,
                AgentSessionStatus::Active,
                AgentSessionStatus::Failed,
                AgentSessionStatus::Active,
                AgentSessionStatus::Unknown,
            ]
        );
        let failed = &session.status_observations[4];
        assert_eq!(failed.occurred_at, Some(1_798_016_406_000));
        assert_eq!(
            failed.time_source.as_deref(),
            Some("codex_turn_completed_at")
        );
        let started = &session.status_observations[0];
        assert_eq!(started.occurred_at, Some(1_798_016_400_000));
        assert_eq!(
            started.time_source.as_deref(),
            Some("codex_turn_started_at")
        );
        assert!(!format!("{session:?}").contains("BODY-PROBE"));
        assert!(!format!("{session:?}").contains("TOOL-OUTPUT-PROBE"));
    }

    #[tokio::test]
    async fn incomplete_status_rollout_is_partial_and_never_becomes_status_evidence() {
        let root = tempdir().unwrap();
        let home = root.path().join("codex-home");
        let sessions = home.join("sessions").join("2026").join("12").join("23");
        fs::create_dir_all(&sessions).unwrap();
        let mut fixture =
            include_str!("../tests/fixtures/codex/rollout-0.180.0-alpha.5-status.jsonl")
                .trim_end()
                .to_string();
        fixture.push_str("\n{\"type\":\"event_msg\",\"payload\":\n");
        fs::write(sessions.join("rollout-status.jsonl"), fixture).unwrap();
        let adapter = CodexAdapter::with_paths(home, PathBuf::from("unused-codex.exe"));
        let scan = adapter.scan().await.unwrap();
        assert_eq!(scan.sessions.len(), 1);
        assert!(!scan.sessions[0].status_scan_complete);
        assert_eq!(scan.failed_files, 1);
        assert_eq!(
            scan.error.as_ref().unwrap().code,
            "codex-session-status-invalid"
        );
    }

    fn status_meta_line(external_id: &str) -> String {
        serde_json::json!({
            "timestamp": "2026-12-23T11:00:00Z",
            "type": "session_meta",
            "payload": {
                "id": external_id,
                "timestamp": "2026-12-23T09:00:00Z",
                "cwd": "C:\\work\\status-fixture",
                "cli_version": "0.180.0-alpha.5",
                "base_instructions": "BODY-PROBE"
            }
        })
        .to_string()
    }

    fn status_event_line(
        kind: &str,
        turn_id: &str,
        started_at: Option<i64>,
        completed_at: Option<i64>,
        error: bool,
    ) -> String {
        let mut payload = serde_json::json!({
            "type": kind,
            "turn_id": turn_id,
        });
        if let Some(value) = started_at {
            payload["started_at"] = serde_json::json!(value);
        }
        if let Some(value) = completed_at {
            payload["completed_at"] = serde_json::json!(value);
        }
        if error {
            payload["error"] = serde_json::json!({"message": "BODY-PROBE"});
            payload["last_agent_message"] = serde_json::json!("BODY-PROBE");
        }
        serde_json::json!({
            "timestamp": "2026-12-23T11:00:01Z",
            "type": "event_msg",
            "payload": payload,
        })
        .to_string()
    }

    fn write_status_rollout(path: &Path, lines: &[String]) {
        fs::write(path, format!("{}\n", lines.join("\n"))).unwrap();
    }

    async fn agent_activity_events(database: &Database) -> Vec<crate::domain::ActivityEvent> {
        crate::activity::list_visible_activity_events(database)
            .await
            .unwrap()
            .into_iter()
            .filter(|event| event.source_type == "AGENT")
            .collect()
    }

    #[tokio::test]
    async fn status_refresh_baselines_then_records_real_resume_and_completion_transitions() {
        let app_data = tempdir().unwrap();
        let database = initialize_database(app_data.path()).await.unwrap();
        let source = SourceRepository::new(database.pool())
            .get_row(CODEX_SOURCE_ID)
            .await
            .unwrap()
            .unwrap();
        let root = tempdir().unwrap();
        let home = root.path().join("codex-home");
        let sessions = home.join("sessions").join("2026").join("12").join("23");
        fs::create_dir_all(&sessions).unwrap();
        let path = sessions.join("rollout-status.jsonl");
        let turn_one = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        let turn_two = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
        let start_one = 1_798_016_400_i64;
        let mut lines = vec![
            status_meta_line("status-session"),
            status_event_line("task_started", turn_one, Some(start_one), None, false),
        ];
        write_status_rollout(&path, &lines);
        let adapter = CodexAdapter::with_paths(home, PathBuf::from("unused-codex.exe"));
        refresh_agent_adapter(&database, &source, &adapter, 10_000)
            .await
            .unwrap();
        let view = codex_provider_view(&database, 10_000).await;
        let session_id = view.sessions[0].id.clone();
        assert_eq!(view.sessions[0].status, AgentSessionStatus::Active);
        assert_eq!(
            view.sessions[0].status_native.as_deref(),
            Some("task_started")
        );
        assert_eq!(view.sessions[0].status_observed_at, Some(10_000));
        let baseline_updated_at = view.sessions[0].updated_at;
        assert!(
            agent_activity_events(&database).await.is_empty(),
            "initial import is a baseline, not a fabricated start event"
        );

        refresh_agent_adapter(&database, &source, &adapter, 11_000)
            .await
            .unwrap();
        let view = codex_provider_view(&database, 11_000).await;
        assert_eq!(view.sessions[0].status, AgentSessionStatus::Active);
        assert_eq!(view.sessions[0].status_observed_at, Some(11_000));
        assert_eq!(view.sessions[0].updated_at, baseline_updated_at);
        assert_eq!(view.sessions[0].collected_at, 11_000);
        assert!(agent_activity_events(&database).await.is_empty());

        lines.push(status_event_line(
            "task_complete",
            turn_one,
            Some(start_one),
            Some(start_one + 3),
            false,
        ));
        write_status_rollout(&path, &lines);
        refresh_agent_adapter(&database, &source, &adapter, 12_000)
            .await
            .unwrap();
        let view = codex_provider_view(&database, 12_000).await;
        assert_eq!(view.sessions[0].status, AgentSessionStatus::Completed);
        assert_eq!(
            view.sessions[0].status_native.as_deref(),
            Some("task_complete")
        );
        let events = agent_activity_events(&database).await;
        assert_eq!(events.len(), 1);
        let completed = &events[0];
        assert_eq!(completed.source_id, session_id);
        assert_eq!(completed.event_type, AGENT_SESSION_COMPLETED_EVENT);
        assert_eq!(completed.occurred_at, Some((start_one + 3) * 1_000));
        assert_eq!(completed.collected_at, 12_000);
        assert_eq!(
            completed.time_source.as_deref(),
            Some("codex_turn_completed_at")
        );
        assert!(!completed.is_backfilled);
        assert!(completed.description.as_deref().unwrap().contains("ACTIVE"));
        let payload: serde_json::Value =
            serde_json::from_str(completed.payload_json.as_deref().unwrap()).unwrap();
        assert_eq!(payload["fromStatus"], "ACTIVE");
        assert_eq!(payload["toStatus"], "COMPLETED");
        assert_eq!(payload["nativeStatus"], "task_complete");
        assert!(completed.dedupe_key.is_some());

        let start_two = start_one + 20;
        lines.push(status_event_line(
            "task_started",
            turn_two,
            Some(start_two),
            None,
            false,
        ));
        write_status_rollout(&path, &lines);
        refresh_agent_adapter(&database, &source, &adapter, 13_000)
            .await
            .unwrap();
        let view = codex_provider_view(&database, 13_000).await;
        assert_eq!(view.sessions[0].status, AgentSessionStatus::Active);
        let events = agent_activity_events(&database).await;
        assert_eq!(events.len(), 2);
        let started = events
            .iter()
            .find(|event| event.event_type == AGENT_SESSION_STARTED_EVENT)
            .unwrap();
        assert_eq!(started.occurred_at, Some(start_two * 1_000));
        assert_eq!(
            started.time_source.as_deref(),
            Some("codex_turn_started_at")
        );
        let payload: serde_json::Value =
            serde_json::from_str(started.payload_json.as_deref().unwrap()).unwrap();
        assert_eq!(payload["fromStatus"], "COMPLETED");
        assert_eq!(payload["toStatus"], "ACTIVE");

        lines.push(status_event_line(
            "task_complete",
            turn_two,
            Some(start_two),
            Some(start_two + 5),
            false,
        ));
        write_status_rollout(&path, &lines);
        refresh_agent_adapter(&database, &source, &adapter, 14_000)
            .await
            .unwrap();
        let view = codex_provider_view(&database, 14_000).await;
        assert_eq!(view.sessions[0].status, AgentSessionStatus::Completed);
        assert_eq!(agent_activity_events(&database).await.len(), 3);

        refresh_agent_adapter(&database, &source, &adapter, 15_000)
            .await
            .unwrap();
        assert_eq!(agent_activity_events(&database).await.len(), 3);
        let unique: i64 = sqlx::query_scalar(
            "SELECT COUNT(DISTINCT dedupe_key) FROM activity_events WHERE source_type = 'AGENT'",
        )
        .fetch_one(database.pool())
        .await
        .unwrap();
        assert_eq!(unique, 3);
    }

    #[tokio::test]
    async fn first_import_with_history_has_no_activity_and_failed_or_aborted_states_are_mapped() {
        let app_data = tempdir().unwrap();
        let database = initialize_database(app_data.path()).await.unwrap();
        let source = SourceRepository::new(database.pool())
            .get_row(CODEX_SOURCE_ID)
            .await
            .unwrap()
            .unwrap();
        let root = tempdir().unwrap();
        let home = root.path().join("codex-home");
        let sessions = home.join("sessions").join("2026").join("12").join("23");
        fs::create_dir_all(&sessions).unwrap();
        let path = sessions.join("rollout-status.jsonl");
        let turn_one = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
        let turn_two = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
        let turn_three = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
        let base = 1_798_016_500_i64;
        let mut lines = vec![
            status_meta_line("status-history-session"),
            status_event_line("task_started", turn_one, Some(base), None, false),
            status_event_line("task_complete", turn_one, Some(base), Some(base + 1), false),
        ];
        write_status_rollout(&path, &lines);
        let adapter = CodexAdapter::with_paths(home, PathBuf::from("unused-codex.exe"));
        refresh_agent_adapter(&database, &source, &adapter, 20_000)
            .await
            .unwrap();
        let view = codex_provider_view(&database, 20_000).await;
        assert_eq!(view.sessions[0].status, AgentSessionStatus::Completed);
        assert!(agent_activity_events(&database).await.is_empty());
        let processed: Option<i64> =
            sqlx::query_scalar("SELECT status_processed_count FROM agent_sessions")
                .fetch_one(database.pool())
                .await
                .unwrap();
        assert_eq!(processed, Some(2));

        lines.push(status_event_line(
            "task_complete",
            turn_two,
            Some(base + 10),
            Some(base + 11),
            true,
        ));
        write_status_rollout(&path, &lines);
        refresh_agent_adapter(&database, &source, &adapter, 21_000)
            .await
            .unwrap();
        let view = codex_provider_view(&database, 21_000).await;
        assert_eq!(view.sessions[0].status, AgentSessionStatus::Failed);
        assert_eq!(
            view.sessions[0].status_native.as_deref(),
            Some("task_complete:error")
        );
        let events = agent_activity_events(&database).await;
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].event_type, AGENT_SESSION_FAILED_EVENT);
        assert_eq!(events[0].title, "Agent 会话失败");
        let payload: serde_json::Value =
            serde_json::from_str(events[0].payload_json.as_deref().unwrap()).unwrap();
        assert_eq!(payload["toStatus"], "FAILED");
        assert_eq!(payload["nativeStatus"], "task_complete:error");

        lines.push(status_event_line(
            "task_started",
            turn_three,
            Some(base + 20),
            None,
            false,
        ));
        lines.push(status_event_line(
            "turn_aborted",
            turn_three,
            Some(base + 20),
            Some(base + 21),
            false,
        ));
        write_status_rollout(&path, &lines);
        refresh_agent_adapter(&database, &source, &adapter, 22_000)
            .await
            .unwrap();
        let view = codex_provider_view(&database, 22_000).await;
        assert_eq!(view.sessions[0].status, AgentSessionStatus::Unknown);
        assert_eq!(
            view.sessions[0].status_native.as_deref(),
            Some("turn_aborted")
        );
        let events = agent_activity_events(&database).await;
        assert_eq!(events.len(), 3);
        let interrupted = events
            .iter()
            .find(|event| event.event_type == AGENT_SESSION_INTERRUPTED_EVENT)
            .unwrap();
        assert_eq!(interrupted.title, "Agent 会话回合被中断，状态未知");
        let payload: serde_json::Value =
            serde_json::from_str(interrupted.payload_json.as_deref().unwrap()).unwrap();
        assert_eq!(payload["fromStatus"], "ACTIVE");
        assert_eq!(payload["toStatus"], "UNKNOWN");
        assert_eq!(payload["nativeStatus"], "turn_aborted");
    }

    #[tokio::test]
    async fn failed_status_collection_preserves_last_status_and_freshness_is_separate() {
        let app_data = tempdir().unwrap();
        let database = initialize_database(app_data.path()).await.unwrap();
        let source = SourceRepository::new(database.pool())
            .get_row(CODEX_SOURCE_ID)
            .await
            .unwrap()
            .unwrap();
        let root = tempdir().unwrap();
        let home = root.path().join("codex-home");
        let sessions_root = home.join("sessions");
        let sessions = home.join("sessions").join("2026").join("12").join("23");
        fs::create_dir_all(&sessions).unwrap();
        let path = sessions.join("rollout-status.jsonl");
        let turn = "ffffffff-ffff-4fff-8fff-ffffffffffff";
        let mut lines = vec![
            status_meta_line("status-failure-session"),
            status_event_line("task_started", turn, Some(1_798_016_600), None, false),
        ];
        write_status_rollout(&path, &lines);
        let adapter = CodexAdapter::with_paths(home, PathBuf::from("unused-codex.exe"));
        refresh_agent_adapter(&database, &source, &adapter, 30_000)
            .await
            .unwrap();
        lines.push(status_event_line(
            "task_complete",
            turn,
            Some(1_798_016_600),
            Some(1_798_016_601),
            false,
        ));
        write_status_rollout(&path, &lines);
        refresh_agent_adapter(&database, &source, &adapter, 31_000)
            .await
            .unwrap();
        let stale_at = 31_000 + CODEX_TTL_MS + 1;
        let view = codex_provider_view(&database, stale_at).await;
        assert_eq!(view.source.freshness, DataFreshness::Stale);
        assert_eq!(view.sessions[0].status, AgentSessionStatus::Completed);

        lines.push("{\"type\":\"event_msg\",\"payload\":".to_string());
        write_status_rollout(&path, &lines);
        refresh_agent_adapter(&database, &source, &adapter, 32_000)
            .await
            .unwrap();
        let view = codex_provider_view(&database, 32_000).await;
        let session = &view.sessions[0];
        assert_eq!(session.status, AgentSessionStatus::Completed);
        assert_eq!(session.status_native.as_deref(), Some("task_complete"));
        assert_eq!(session.status_observed_at, Some(31_000));
        assert_eq!(session.collected_at, 32_000);
        let sync = view.source.latest_sync.as_ref().unwrap();
        assert_eq!(sync.result, SyncResult::Partial);
        assert!(sync.error.is_some());
        assert_eq!(agent_activity_events(&database).await.len(), 1);

        fs::remove_dir_all(&sessions_root).unwrap();
        fs::write(&sessions_root, b"not a directory").unwrap();
        let failed = refresh_agent_adapter(&database, &source, &adapter, 33_000).await;
        assert!(failed.is_err());
        let view = codex_provider_view(&database, 33_000).await;
        assert_eq!(view.sessions[0].status, AgentSessionStatus::Completed);
        assert_eq!(view.sessions[0].status_observed_at, Some(31_000));
        let sync = view.source.latest_sync.as_ref().unwrap();
        assert_eq!(sync.result, SyncResult::Failed);
        assert!(sync.error.is_some());
    }

    #[tokio::test]
    async fn status_event_insert_failure_rolls_back_and_retry_dedupes() {
        let app_data = tempdir().unwrap();
        let database = initialize_database(app_data.path()).await.unwrap();
        let source = SourceRepository::new(database.pool())
            .get_row(CODEX_SOURCE_ID)
            .await
            .unwrap()
            .unwrap();
        let root = tempdir().unwrap();
        let home = root.path().join("codex-home");
        let sessions = home.join("sessions").join("2026").join("12").join("23");
        fs::create_dir_all(&sessions).unwrap();
        let path = sessions.join("rollout-status.jsonl");
        let turn_one = "12121212-1212-4121-8121-121212121212";
        let turn_two = "34343434-3434-4343-8343-343434343434";
        let mut lines = vec![
            status_meta_line("status-rollback-session"),
            status_event_line("task_started", turn_one, Some(1_798_016_700), None, false),
        ];
        write_status_rollout(&path, &lines);
        let adapter = CodexAdapter::with_paths(home, PathBuf::from("unused-codex.exe"));
        refresh_agent_adapter(&database, &source, &adapter, 40_000)
            .await
            .unwrap();
        lines.push(status_event_line(
            "task_complete",
            turn_one,
            Some(1_798_016_700),
            Some(1_798_016_701),
            false,
        ));
        write_status_rollout(&path, &lines);
        refresh_agent_adapter(&database, &source, &adapter, 41_000)
            .await
            .unwrap();
        assert_eq!(agent_activity_events(&database).await.len(), 1);
        lines.push(status_event_line(
            "task_started",
            turn_two,
            Some(1_798_016_720),
            None,
            false,
        ));
        write_status_rollout(&path, &lines);
        sqlx::query(
            "CREATE TRIGGER inject_status_event_failure \
             BEFORE INSERT ON activity_events \
             WHEN NEW.event_type = 'AGENT_SESSION_STARTED' \
             BEGIN SELECT RAISE(ABORT, 'injected status event failure'); END",
        )
        .execute(database.pool())
        .await
        .unwrap();
        let before: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM source_sync_records")
            .fetch_one(database.pool())
            .await
            .unwrap();
        let failed = refresh_agent_adapter(&database, &source, &adapter, 42_000).await;
        assert!(failed.is_err());
        let after: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM source_sync_records")
            .fetch_one(database.pool())
            .await
            .unwrap();
        assert_eq!(after, before, "sync record must roll back with the event");
        let view = codex_provider_view(&database, 42_000).await;
        assert_eq!(view.sessions[0].status, AgentSessionStatus::Completed);
        assert_eq!(view.sessions[0].status_observed_at, Some(41_000));
        assert_eq!(agent_activity_events(&database).await.len(), 1);
        sqlx::query("DROP TRIGGER inject_status_event_failure")
            .execute(database.pool())
            .await
            .unwrap();

        refresh_agent_adapter(&database, &source, &adapter, 43_000)
            .await
            .unwrap();
        let view = codex_provider_view(&database, 43_000).await;
        assert_eq!(view.sessions[0].status, AgentSessionStatus::Active);
        let events = agent_activity_events(&database).await;
        assert_eq!(events.len(), 2);
        let ids_before: Vec<_> = events.iter().map(|event| event.id.clone()).collect();
        let session_id = view.sessions[0].id.clone();
        // Replay the same transition with a manifestly deduped key. The insert
        // is ignored and the existing Activity identity must remain unchanged.
        sqlx::query(
            "UPDATE agent_sessions \
             SET status = 'COMPLETED', status_native = 'task_complete', \
                 status_processed_count = 2, status_cursor = ? \
             WHERE id = ?",
        )
        .bind(format!("{turn_one}:task_complete"))
        .bind(&session_id)
        .execute(database.pool())
        .await
        .unwrap();
        refresh_agent_adapter(&database, &source, &adapter, 44_000)
            .await
            .unwrap();
        let view = codex_provider_view(&database, 44_000).await;
        assert_eq!(view.sessions[0].status, AgentSessionStatus::Active);
        let after_events = agent_activity_events(&database).await;
        assert_eq!(after_events.len(), 2);
        let mut ids_after: Vec<_> = after_events.iter().map(|event| event.id.clone()).collect();
        let mut expected = ids_before;
        ids_after.sort();
        expected.sort();
        assert_eq!(ids_after, expected);
    }

    #[tokio::test]
    async fn status_transition_without_source_time_is_only_detected_not_backfilled() {
        let app_data = tempdir().unwrap();
        let database = initialize_database(app_data.path()).await.unwrap();
        let source = SourceRepository::new(database.pool())
            .get_row(CODEX_SOURCE_ID)
            .await
            .unwrap()
            .unwrap();
        let root = tempdir().unwrap();
        let home = root.path().join("codex-home");
        let sessions = home.join("sessions").join("2026").join("12").join("23");
        fs::create_dir_all(&sessions).unwrap();
        let path = sessions.join("rollout-status.jsonl");
        let turn = "56565656-5656-4565-8565-565656565656";
        let mut lines = vec![
            status_meta_line("status-no-time-session"),
            status_event_line("task_started", turn, Some(1_798_016_800), None, false),
        ];
        write_status_rollout(&path, &lines);
        let adapter = CodexAdapter::with_paths(home, PathBuf::from("unused-codex.exe"));
        refresh_agent_adapter(&database, &source, &adapter, 50_000)
            .await
            .unwrap();
        lines.push(status_event_line(
            "task_complete",
            turn,
            Some(1_798_016_800),
            None,
            false,
        ));
        write_status_rollout(&path, &lines);
        refresh_agent_adapter(&database, &source, &adapter, 51_000)
            .await
            .unwrap();
        let events = agent_activity_events(&database).await;
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].event_type, AGENT_SESSION_COMPLETED_EVENT);
        assert_eq!(events[0].occurred_at, None);
        assert_eq!(events[0].time_source, None);
        assert_eq!(events[0].collected_at, 51_000);
        assert!(!events[0].is_backfilled);
    }

    async fn open_opencode_writer(path: &Path) -> SqliteConnection {
        let options = SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(true);
        let mut connection = SqliteConnection::connect_with(&options).await.unwrap();
        for statement in [
            "CREATE TABLE project (id TEXT PRIMARY KEY NOT NULL, name TEXT, worktree TEXT NOT NULL)",
            "CREATE TABLE session_v2 (\
                id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, title TEXT, \
                directory TEXT NOT NULL, version TEXT NOT NULL, time_created INTEGER NOT NULL, \
                time_updated INTEGER NOT NULL, time_busy INTEGER, time_idle INTEGER, \
                idle_outcome TEXT)",
        ] {
            sqlx::query(statement)
                .execute(&mut connection)
                .await
                .unwrap();
        }
        sqlx::query("INSERT INTO project (id, name, worktree) VALUES ('project-1', NULL, ?)")
            .bind(r"C:\work\alpha")
            .execute(&mut connection)
            .await
            .unwrap();
        connection
    }

    #[tokio::test]
    async fn opencode_snapshot_refresh_records_only_real_status_transitions() {
        let app_data = tempdir().unwrap();
        let database = initialize_database(app_data.path()).await.unwrap();
        let source = SourceRepository::new(database.pool())
            .get_row(crate::opencode::OPENCODE_SOURCE_ID)
            .await
            .unwrap()
            .unwrap();
        let root = tempdir().unwrap();
        let home = root.path().join("opencode-home");
        fs::create_dir_all(&home).unwrap();
        let database_path = home.join("opencode.db");
        let base = 1_798_000_000_000_i64;
        let mut writer = open_opencode_writer(&database_path).await;
        sqlx::query(
            "INSERT INTO session_v2 \
             (id, project_id, title, directory, version, time_created, time_updated, \
              time_busy, time_idle, idle_outcome) \
             VALUES ('oc-session', 'project-1', 'OpenCode explicit title', ?, '2.4.1', ?, ?, ?, ?, ?)",
        )
        .bind(r"C:\work\alpha")
        .bind(base)
        .bind(base + 40)
        .bind(base + 20)
        .bind(base + 30)
        .bind("succeeded")
        .execute(&mut writer)
        .await
        .unwrap();
        let adapter = crate::opencode::OpenCodeAdapter::with_paths(
            home.clone(),
            PathBuf::from("unused-opencode.exe"),
        );
        refresh_agent_adapter(&database, &source, &adapter, 1_000)
            .await
            .unwrap();
        let providers = list_agents(&database, 1_000).await.unwrap();
        let provider = providers
            .iter()
            .find(|provider| provider.provider_key == "opencode")
            .unwrap();
        assert_eq!(
            provider.source.latest_sync.as_ref().unwrap().coverage[0].scope_key,
            "opencode_sessions"
        );
        assert_eq!(
            provider.source.latest_sync.as_ref().unwrap().result,
            SyncResult::Succeeded
        );
        let session = provider
            .sessions
            .iter()
            .find(|session| session.external_session_id == "oc-session")
            .unwrap();
        let session_id = session.id.clone();
        assert_eq!(session.title.as_deref(), Some("OpenCode explicit title"));
        assert_eq!(session.working_directory.as_deref(), Some(r"C:\work\alpha"));
        assert_eq!(session.started_at, Some(base));
        assert_eq!(session.ended_at, Some(base + 30));
        assert_eq!(session.last_activity_at, Some(base + 40));
        assert_eq!(session.status, AgentSessionStatus::Completed);
        assert_eq!(session.status_native.as_deref(), Some("idle:succeeded"));
        assert_eq!(session.status_observed_at, Some(1_000));
        assert_eq!(session.collected_at, 1_000);
        assert_eq!(session.source_group_key.as_deref(), Some("project-1"));
        assert_eq!(session.source_group_label.as_deref(), Some("alpha"));
        assert!(agent_activity_events(&database).await.is_empty());

        sqlx::query(
            "UPDATE session_v2 SET time_busy = ?, time_idle = ?, time_updated = ? WHERE id = 'oc-session'",
        )
        .bind(base + 60)
        .bind(base + 30)
        .bind(base + 61)
        .execute(&mut writer)
        .await
        .unwrap();
        refresh_agent_adapter(&database, &source, &adapter, 2_000)
            .await
            .unwrap();
        let providers = list_agents(&database, 2_000).await.unwrap();
        let session = providers
            .iter()
            .flat_map(|provider| provider.sessions.iter())
            .find(|session| session.id == session_id)
            .unwrap();
        assert_eq!(session.status, AgentSessionStatus::Active);
        assert_eq!(session.status_native.as_deref(), Some("busy"));
        assert_eq!(session.ended_at, None);
        assert_eq!(session.last_activity_at, Some(base + 61));
        let events = agent_activity_events(&database).await;
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].event_type, AGENT_SESSION_STARTED_EVENT);
        assert_eq!(events[0].occurred_at, Some(base + 60));
        assert_eq!(events[0].time_source.as_deref(), Some("opencode_time_busy"));

        sqlx::query(
            "UPDATE session_v2 SET time_busy = ?, time_idle = ?, time_updated = ?, idle_outcome = 'succeeded' WHERE id = 'oc-session'",
        )
        .bind(base + 60)
        .bind(base + 90)
        .bind(base + 91)
        .execute(&mut writer)
        .await
        .unwrap();
        refresh_agent_adapter(&database, &source, &adapter, 3_000)
            .await
            .unwrap();
        let providers = list_agents(&database, 3_000).await.unwrap();
        let session = providers
            .iter()
            .flat_map(|provider| provider.sessions.iter())
            .find(|session| session.id == session_id)
            .unwrap();
        assert_eq!(session.status, AgentSessionStatus::Completed);
        assert_eq!(session.ended_at, Some(base + 90));
        assert_eq!(agent_activity_events(&database).await.len(), 2);
        assert_eq!(
            agent_activity_events(&database).await[0].occurred_at,
            Some(base + 90)
        );
        assert_eq!(
            agent_activity_events(&database).await[0]
                .time_source
                .as_deref(),
            Some("opencode_time_idle")
        );
        refresh_agent_adapter(&database, &source, &adapter, 4_000)
            .await
            .unwrap();
        assert_eq!(agent_activity_events(&database).await.len(), 2);

        sqlx::query(
            "UPDATE session_v2 SET time_busy = ?, time_idle = ?, time_updated = ?, idle_outcome = 'failed' WHERE id = 'oc-session'",
        )
        .bind(base + 100)
        .bind(base + 120)
        .bind(base + 121)
        .execute(&mut writer)
        .await
        .unwrap();
        refresh_agent_adapter(&database, &source, &adapter, 5_000)
            .await
            .unwrap();
        let view = list_agents(&database, 5_000).await.unwrap();
        let session = view
            .iter()
            .flat_map(|provider| provider.sessions.iter())
            .find(|session| session.id == session_id)
            .unwrap();
        assert_eq!(session.status, AgentSessionStatus::Failed);
        assert_eq!(session.status_native.as_deref(), Some("idle:failed"));
        assert_eq!(agent_activity_events(&database).await.len(), 3);

        sqlx::query(
            "UPDATE session_v2 SET time_busy = ?, time_idle = ?, time_updated = ?, idle_outcome = 'interrupted' WHERE id = 'oc-session'",
        )
        .bind(base + 130)
        .bind(base + 150)
        .bind(base + 151)
        .execute(&mut writer)
        .await
        .unwrap();
        refresh_agent_adapter(&database, &source, &adapter, 6_000)
            .await
            .unwrap();
        let view = list_agents(&database, 6_000).await.unwrap();
        let session = view
            .iter()
            .flat_map(|provider| provider.sessions.iter())
            .find(|session| session.id == session_id)
            .unwrap();
        assert_eq!(session.status, AgentSessionStatus::Unknown);
        assert_eq!(session.status_native.as_deref(), Some("idle:interrupted"));
        let events = agent_activity_events(&database).await;
        assert_eq!(events.len(), 4);
        assert_eq!(events[0].event_type, AGENT_SESSION_INTERRUPTED_EVENT);

        let missing = refresh_agent_adapter(
            &database,
            &source,
            &crate::opencode::OpenCodeAdapter::with_paths(
                root.path().join("missing-home"),
                PathBuf::from("unused-opencode.exe"),
            ),
            7_000,
        )
        .await;
        assert!(missing.is_err());
        let view = list_agents(&database, 7_000).await.unwrap();
        let session = view
            .iter()
            .flat_map(|provider| provider.sessions.iter())
            .find(|session| session.id == session_id)
            .unwrap();
        assert_eq!(session.status, AgentSessionStatus::Unknown);
        assert_eq!(session.status_native.as_deref(), Some("idle:interrupted"));
        let opencode = view
            .iter()
            .find(|provider| provider.provider_key == "opencode")
            .unwrap();
        assert_eq!(
            opencode.source.latest_sync.as_ref().unwrap().result,
            SyncResult::Failed
        );
        let codex = view
            .iter()
            .find(|provider| provider.provider_key == CODEX_PROVIDER_KEY)
            .unwrap();
        assert!(codex.source.latest_sync.is_none());
        assert!(codex.sessions.is_empty());
        let _ = writer.close().await;
    }

    #[tokio::test]
    async fn claude_sync_registers_metadata_without_inventing_session_status() {
        let app_data = tempdir().unwrap();
        let database = initialize_database(app_data.path()).await.unwrap();
        let source = SourceRepository::new(database.pool())
            .get_row(crate::claude_code::CLAUDE_SOURCE_ID)
            .await
            .unwrap()
            .unwrap();
        let root = tempdir().unwrap();
        let home = root.path().join("claude-home");
        let project = home.join("projects").join("encoded-project");
        fs::create_dir_all(&project).unwrap();
        let lines = [
            serde_json::json!({
                "type": "user", "sessionId": "claude-e2e", "cwd": "C:\\work\\claude",
                "version": "2.1.185", "timestamp": "2026-12-19T05:08:29.539Z",
                "message": {"role": "user", "content": "BODY-PROBE-NEVER-STORE"}
            }),
            serde_json::json!({
                "type": "assistant", "sessionId": "claude-e2e", "cwd": "C:\\work\\claude",
                "version": "2.1.185", "timestamp": "2026-12-19T05:10:00.000Z",
                "isApiErrorMessage": true, "error": "BODY-PROBE-NEVER-STORE",
                "message": {"role": "assistant", "content": "BODY-PROBE-NEVER-STORE",
                    "stop_reason": "end_turn"}
            }),
            serde_json::json!({
                "type": "ai-title", "sessionId": "claude-e2e",
                "aiTitle": "Claude explicit title"
            }),
        ];
        fs::write(
            project.join("claude-e2e.jsonl"),
            format!(
                "{}\n",
                lines
                    .iter()
                    .map(|line| line.to_string())
                    .collect::<Vec<_>>()
                    .join("\n")
            ),
        )
        .unwrap();
        let adapter = crate::claude_code::ClaudeCodeAdapter::with_paths(
            home,
            PathBuf::from("unused-claude.exe"),
        );
        refresh_agent_adapter(&database, &source, &adapter, 1_000)
            .await
            .unwrap();
        let providers = list_agents(&database, 1_000).await.unwrap();
        let provider = providers
            .iter()
            .find(|provider| provider.provider_key == "claude_code")
            .unwrap();
        assert_eq!(
            provider.source.latest_sync.as_ref().unwrap().result,
            SyncResult::Succeeded
        );
        assert_eq!(
            provider.source.latest_sync.as_ref().unwrap().coverage[0].scope_key,
            "claude_code_sessions"
        );
        let session = provider
            .sessions
            .iter()
            .find(|session| session.external_session_id == "claude-e2e")
            .unwrap();
        assert_eq!(session.title.as_deref(), Some("Claude explicit title"));
        assert_eq!(
            session.working_directory.as_deref(),
            Some("C:\\work\\claude")
        );
        assert_eq!(session.started_at, Some(1_797_656_909_539));
        assert_eq!(session.last_activity_at, Some(1_797_657_000_000));
        assert_eq!(session.ended_at, None);
        assert_eq!(session.status, AgentSessionStatus::Unknown);
        assert_eq!(session.status_native, None);
        assert_eq!(session.status_observed_at, None);
        assert!(agent_activity_events(&database).await.is_empty());
        let codex = providers
            .iter()
            .find(|provider| provider.provider_key == CODEX_PROVIDER_KEY)
            .unwrap();
        assert!(codex.source.latest_sync.is_none());
    }

    #[tokio::test]
    async fn concurrent_agent_syncs_serialize_without_losing_sessions_or_sync_coverage() {
        let app_data = tempdir().unwrap();
        let database = initialize_database(app_data.path()).await.unwrap();
        let codex_provider: String =
            sqlx::query_scalar("SELECT id FROM agent_providers WHERE provider_key = 'codex'")
                .fetch_one(database.pool())
                .await
                .unwrap();
        let claude_provider: String =
            sqlx::query_scalar("SELECT id FROM agent_providers WHERE provider_key = 'claude_code'")
                .fetch_one(database.pool())
                .await
                .unwrap();
        let sessions: Vec<AgentSessionInput> = (0..40)
            .map(|index| AgentSessionInput {
                external_session_id: format!("concurrent-{index}"),
                title: None,
                working_directory: Some(format!("C:\\work\\concurrent-{index}")),
                working_directory_canonical: None,
                source_group_key: None,
                source_group_label: None,
                source_reference: None,
                started_at: Some(1_000 + index),
                status_observations: Vec::new(),
                status_scan_complete: false,
                status_is_snapshot: false,
                ended_at: None,
                last_activity_at: None,
            })
            .collect();

        for round in 0..20 {
            let now = 10_000 + round * 10;
            let coverage = |scope_key: &str, scope_label: &str| NewCoverage {
                scope_key: scope_key.to_string(),
                scope_label: scope_label.to_string(),
                refreshed: true,
                confirmed_at: Some(now),
                reason: None,
            };
            let (codex, claude) = tokio::join!(
                write_agent_sync(
                    &database,
                    CODEX_SOURCE_ID,
                    Some(&codex_provider),
                    &sessions,
                    false,
                    SyncResult::Succeeded,
                    None,
                    coverage("codex_sessions", "Codex sessions"),
                    now,
                ),
                write_agent_sync(
                    &database,
                    crate::claude_code::CLAUDE_SOURCE_ID,
                    Some(&claude_provider),
                    &sessions,
                    false,
                    SyncResult::Succeeded,
                    None,
                    coverage("claude_code_sessions", "Claude Code sessions"),
                    now,
                ),
            );
            codex.unwrap_or_else(|error| panic!("codex sync failed at round {round}: {error:?}"));
            claude.unwrap_or_else(|error| panic!("claude sync failed at round {round}: {error:?}"));
        }

        let session_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_sessions")
            .fetch_one(database.pool())
            .await
            .unwrap();
        assert_eq!(session_count, 80);
        let sync_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM source_sync_records")
            .fetch_one(database.pool())
            .await
            .unwrap();
        assert_eq!(sync_count, 40);
        let coverage_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM source_sync_coverage")
            .fetch_one(database.pool())
            .await
            .unwrap();
        assert_eq!(coverage_count, 40);
    }
}

#[cfg(test)]
mod open_version_tests {
    use super::*;

    #[test]
    fn picks_highest_installed_codex_package_by_numeric_version() {
        assert_eq!(
            parse_codex_package_version("OpenAI.Codex_26.1218.6710.0_x64__abc"),
            Some(vec![26, 1218, 6710, 0])
        );
        assert!(parse_codex_package_version("Other.Package_1.0_x64").is_none());
        let chosen = highest_codex_package(vec![
            (vec![26, 9, 1000, 0], PathBuf::from("old")),
            (vec![26, 1218, 6710, 0], PathBuf::from("new")),
            (vec![26, 10, 0, 0], PathBuf::from("middle")),
        ])
        .unwrap();
        assert_eq!(chosen, PathBuf::from("new"));
        assert!(highest_codex_package(Vec::new()).is_none());
    }
}
