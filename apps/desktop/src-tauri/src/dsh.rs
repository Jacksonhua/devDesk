//! Read-only DeepSeek Harness (DSH) desktop 0.3.0-rc.4 AgentSession adapter.
//!
//! DSH stores one session per `~/.dsh/sessions/<encoded-workspace>/<id>/`
//! directory. Only the first line of `session.v4.jsonl.zstd` is decoded: it is a
//! `type: "session"` header with `id`, `createdAt`, `cwd`, `origin`, `agentPreset`
//! and delegation metadata. Message, turn, tool, event and seed content is never
//! opened, parsed, stored or exposed; scanned files are only read.
//!
//! Titles and recency come from two whitelisted projection rows in DSH's own
//! persisted `session_projcache` document: the accepted client-visible `title`
//! (user rename, title provider or deterministic fallback), and
//! `sessionListMetadata.lastPromptAt` (the latest human-authored prompt time).
//! `titleInput` (the first human message), previews, system sections, message
//! projections and every other cache row are deliberately ignored. A missing or
//! malformed projection cache leaves the session untitled and without recency.
//! No status is inferred: DSH has no unified session lifecycle value, so every
//! session stays UNKNOWN with no status observations.

use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde::Deserialize;

use crate::agent_repository::AgentSessionInput;
use crate::agents::{AgentAdapter, AgentDetection, AgentScan};
use crate::sources::{SourceHealthStatus, SourceReason};

pub const DSH_PROVIDER_KEY: &str = "dsh";
pub const DSH_SOURCE_ID: &str = "agent_dsh";
pub use crate::sources::{DSH_REFRESH_INTERVAL_MS, DSH_TTL_MS};
pub const DSH_SESSION_SCOPE_KEY: &str = "dsh_sessions";
pub const DSH_SESSION_SCOPE_LABEL: &str = "DSH 会话记录";
pub const SUPPORTED_DSH_CLI_VERSIONS: &[&str] = &["0.3.0-rc.4"];

const MAX_DSH_META_LINE_BYTES: usize = 512 * 1024;
const MAX_DSH_TITLE_BYTES: usize = 120;
const MAX_DSH_PROJECTION_BYTES: u64 = 32 * 1024 * 1024;
const DSH_SESSION_FORMAT_VERSION: u32 = 4;

#[derive(Debug, Clone)]
pub struct DshAdapter {
    home: PathBuf,
    executable: PathBuf,
}

#[derive(Debug, Clone, Deserialize)]
struct DshSessionHeader {
    #[serde(rename = "type")]
    record_type: Option<String>,
    version: Option<u32>,
    id: Option<String>,
    #[serde(rename = "createdAt")]
    created_at: Option<i64>,
    cwd: Option<String>,
    origin: Option<String>,
}

#[derive(Debug, Deserialize)]
struct DshProjectionCache {
    record: Option<DshProjectionRecord>,
}

#[derive(Debug, Deserialize)]
struct DshProjectionRecord {
    rows: Option<DshProjectionRows>,
}

/// Only the `title` and `sessionListMetadata` projections are deserialized; every
/// other row in the same document (message-derived projections, titleInput,
/// previews, etc.) is ignored.
#[derive(Debug, Deserialize)]
struct DshProjectionRows {
    title: Option<DshTitleRow>,
    #[serde(rename = "sessionListMetadata")]
    session_list_metadata: Option<DshSessionListMetadataRow>,
}

#[derive(Debug, Deserialize)]
struct DshTitleRow {
    val: Option<serde_json::Value>,
}

#[derive(Debug, Deserialize)]
struct DshSessionListMetadataRow {
    val: Option<DshSessionListMetadata>,
}

#[derive(Debug, Deserialize)]
struct DshSessionListMetadata {
    #[serde(rename = "lastPromptAt")]
    last_prompt_at: Option<i64>,
}

impl DshAdapter {
    pub fn for_current_user() -> Self {
        let home = std::env::var_os("DSH_HOME")
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
            .or_else(|| {
                std::env::var_os("USERPROFILE")
                    .or_else(|| std::env::var_os("HOME"))
                    .filter(|value| !value.is_empty())
                    .map(|value| PathBuf::from(value).join(".dsh"))
            })
            .unwrap_or_else(|| PathBuf::from(".dsh"));
        Self {
            home,
            executable: find_dsh_cli().unwrap_or_else(|| PathBuf::from("dsh")),
        }
    }

    pub fn with_paths(home: PathBuf, executable: PathBuf) -> Self {
        Self { home, executable }
    }
}

/// The installed DSH desktop application, used only for an explicit user click.
#[cfg(windows)]
pub(crate) fn find_dsh_desktop_executable() -> Option<PathBuf> {
    let local = std::env::var_os("LOCALAPPDATA")?;
    let candidate = PathBuf::from(local)
        .join("Programs")
        .join("DeepSeek Harness")
        .join("DeepSeek Harness.exe");
    candidate.is_file().then_some(candidate)
}

#[cfg(not(windows))]
pub(crate) fn find_dsh_desktop_executable() -> Option<PathBuf> {
    None
}

/// The launcher shipped with the desktop installation. It boots the bundled CLI
/// runtime (same version as the desktop) in Electron-as-Node mode. Only used for
/// the read-only `--version` probe; `desktop` is the only verified open channel.
#[cfg(windows)]
pub(crate) fn find_dsh_cli() -> Option<PathBuf> {
    let local = std::env::var_os("LOCALAPPDATA")?;
    let candidate = PathBuf::from(local)
        .join("Programs")
        .join("DeepSeek Harness")
        .join("resources")
        .join("runtime")
        .join("cli")
        .join("bin")
        .join("dsh.cmd");
    candidate.is_file().then_some(candidate)
}

#[cfg(not(windows))]
pub(crate) fn find_dsh_cli() -> Option<PathBuf> {
    None
}

fn dsh_version_command(executable: &Path) -> Command {
    #[cfg(windows)]
    {
        if executable.is_file()
            && executable
                .extension()
                .and_then(|extension| extension.to_str())
                .is_some_and(|extension| {
                    extension.eq_ignore_ascii_case("cmd") || extension.eq_ignore_ascii_case("bat")
                })
        {
            let mut command = Command::new("cmd");
            command.arg("/C").arg(executable);
            return command;
        }
    }
    Command::new(executable)
}

fn parse_dsh_cli_version(output: &str) -> Option<String> {
    let first = output
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())?;
    let text = first.strip_prefix("dsh ").unwrap_or(first).trim();
    let version = text.strip_prefix('v').unwrap_or(text).trim();
    if version.is_empty()
        || version.len() > 60
        || !version.as_bytes()[0].is_ascii_digit()
        || !version.contains('.')
        || !version
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'+'))
    {
        return None;
    }
    Some(version.to_string())
}

fn is_supported_dsh_version(version: &str) -> bool {
    SUPPORTED_DSH_CLI_VERSIONS.contains(&version)
}

#[derive(Debug)]
struct DshScannedSession {
    external_session_id: String,
    cwd: Option<String>,
    started_at: Option<i64>,
    origin: Option<String>,
}

impl DshAdapter {
    async fn scan_inner(&self) -> Result<AgentScan, SourceReason> {
        let sessions_root = self.home.join("sessions");
        if !sessions_root.is_dir() {
            return Err(SourceReason::new(
                "dsh-sessions-unavailable",
                "未找到本地 DSH 会话目录。",
            ));
        }
        let mut paths = Vec::new();
        collect_dsh_session_files(&sessions_root, &mut paths).map_err(|_| {
            SourceReason::new("dsh-sessions-unreadable", "无法读取本地 DSH 会话目录。")
        })?;
        paths.sort();
        let files_seen = paths.len();
        let mut scan = AgentScan {
            files_seen,
            grouping_available: true,
            ..AgentScan::default()
        };
        let mut seen: HashSet<String> = HashSet::new();
        for path in &paths {
            let reference = path.strip_prefix(&self.home).ok().map(|relative| {
                relative
                    .components()
                    .map(|part| part.as_os_str().to_string_lossy().into_owned())
                    .collect::<Vec<_>>()
                    .join("/")
            });
            match read_dsh_session(path) {
                Ok(scanned) => {
                    let origin = scanned.origin.as_deref().unwrap_or("");
                    // DSH's own session list excludes subagent children and side
                    // conversations from the sidebar. They remain files seen, but are
                    // not user-facing AgentSessions in DevDesk either.
                    if origin == "subagent" || origin == "side" {
                        continue;
                    }
                    if !seen.insert(scanned.external_session_id.clone()) {
                        scan.failed_files += 1;
                        scan.error.get_or_insert_with(|| {
                            SourceReason::new(
                                "dsh-session-duplicate-id",
                                "有重复的 DSH Session ID，已跳过重复文件。",
                            )
                        });
                        continue;
                    }
                    let cwd = scanned.cwd.clone();
                    let group_label = cwd.as_deref().and_then(dsh_group_label);
                    let group_key = group_label
                        .as_ref()
                        .and(cwd.as_deref())
                        .map(crate::agent_projects::path_key);
                    let projection = load_dsh_projection(&self.home, &scanned.external_session_id);
                    scan.sessions.push(AgentSessionInput {
                        external_session_id: scanned.external_session_id,
                        title: projection.title,
                        working_directory: cwd,
                        working_directory_canonical: None,
                        source_group_key: group_key,
                        source_group_label: group_label,
                        source_reference: reference,
                        started_at: scanned.started_at,
                        status_observations: Vec::new(),
                        status_scan_complete: true,
                        status_is_snapshot: false,
                        ended_at: None,
                        last_activity_at: projection.last_prompt_at,
                    });
                }
                Err(reason) => {
                    scan.failed_files += 1;
                    scan.error.get_or_insert(reason);
                }
            }
        }
        Ok(scan)
    }
}

#[async_trait::async_trait]
impl AgentAdapter for DshAdapter {
    fn provider_key(&self) -> &'static str {
        DSH_PROVIDER_KEY
    }

    fn session_scope_key(&self) -> &'static str {
        DSH_SESSION_SCOPE_KEY
    }

    fn session_scope_label(&self) -> &'static str {
        DSH_SESSION_SCOPE_LABEL
    }

    fn detect(&self) -> AgentDetection {
        if !self.home.join("sessions").is_dir() {
            return AgentDetection {
                health: SourceHealthStatus::Unavailable,
                reason: Some(SourceReason::new(
                    "dsh-sessions-unavailable",
                    "未找到本地 DSH 会话目录。",
                )),
                version: None,
            };
        }
        let mut command = dsh_version_command(&self.executable);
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
                        "dsh-cli-missing",
                        "未找到本地 DSH 命令行启动器。",
                    ),
                    std::io::ErrorKind::PermissionDenied => (
                        SourceHealthStatus::PermissionDenied,
                        "dsh-cli-permission-denied",
                        "无法执行 DSH 版本探测：权限不足。",
                    ),
                    _ => (
                        SourceHealthStatus::Error,
                        "dsh-cli-probe-failed",
                        "无法启动 DSH 版本探测。",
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
            if !self.executable.is_file() {
                return AgentDetection {
                    health: SourceHealthStatus::Unavailable,
                    reason: Some(SourceReason::new(
                        "dsh-cli-missing",
                        "未找到本地 DSH 命令行启动器。",
                    )),
                    version: None,
                };
            }
            return AgentDetection {
                health: SourceHealthStatus::Error,
                reason: Some(SourceReason::new(
                    "dsh-cli-probe-failed",
                    "DSH 版本探测失败。",
                )),
                version: None,
            };
        }
        let Some(version) = parse_dsh_cli_version(&String::from_utf8_lossy(&output.stdout)) else {
            return AgentDetection {
                health: SourceHealthStatus::Error,
                reason: Some(SourceReason::new(
                    "dsh-cli-version-unreadable",
                    "无法识别 DSH 返回的版本。",
                )),
                version: None,
            };
        };
        if !is_supported_dsh_version(&version) {
            return AgentDetection {
                health: SourceHealthStatus::Unsupported,
                reason: Some(SourceReason::new(
                    "dsh-version-unsupported",
                    format!("DSH 版本 {version} 尚未通过本地会话结构验证。"),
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
        self.scan_inner().await
    }
}

fn dsh_group_label(cwd: &str) -> Option<String> {
    let trimmed = cwd.trim_end_matches(['\\', '/']);
    let label = trimmed.rsplit(['\\', '/']).next()?.trim();
    if label.is_empty() || label.len() > 256 || label.ends_with(':') {
        // A drive root (for example `C:`) has no basename worth showing.
        return None;
    }
    Some(label.to_string())
}

fn collect_dsh_session_files(dir: &Path, paths: &mut Vec<PathBuf>) -> std::io::Result<()> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        if file_type.is_dir() {
            collect_dsh_session_files(&entry.path(), paths)?;
        } else if file_type.is_file() {
            let name = entry.file_name();
            let name = name.to_string_lossy().to_ascii_lowercase();
            if name.starts_with("session.v")
                && (name.ends_with(".jsonl")
                    || name.ends_with(".jsonl.zstd")
                    || name.ends_with(".jsonl.zst"))
            {
                paths.push(entry.path());
            }
        }
    }
    Ok(())
}

fn read_first_line<R: BufRead>(mut reader: R) -> Result<Vec<u8>, SourceReason> {
    let mut line = Vec::new();
    let read = reader
        .by_ref()
        .take((MAX_DSH_META_LINE_BYTES + 1) as u64)
        .read_until(b'\n', &mut line)
        .map_err(|_| SourceReason::new("dsh-session-unreadable", "无法读取 DSH 会话记录文件。"))?;
    if read == 0 || line.iter().all(|byte| byte.is_ascii_whitespace()) {
        return Err(SourceReason::new(
            "dsh-session-invalid",
            "DSH 会话文件为空或缺少会话头。",
        ));
    }
    if line.len() > MAX_DSH_META_LINE_BYTES {
        return Err(SourceReason::new(
            "dsh-session-invalid",
            "DSH 会话头超过安全长度上限。",
        ));
    }
    Ok(line)
}

fn read_dsh_session(path: &Path) -> Result<DshScannedSession, SourceReason> {
    let file = File::open(path).map_err(|error| {
        if error.kind() == std::io::ErrorKind::PermissionDenied {
            SourceReason::new("dsh-session-permission-denied", "无权读取 DSH 会话文件。")
        } else {
            SourceReason::new("dsh-session-unreadable", "无法读取 DSH 会话文件。")
        }
    })?;
    let name = path
        .file_name()
        .map(|value| value.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    let line = if name.ends_with(".zstd") || name.ends_with(".zst") {
        let decoder = zstd::stream::read::Decoder::new(BufReader::new(file)).map_err(|_| {
            SourceReason::new("dsh-session-unreadable", "无法解压 DSH 会话记录文件。")
        })?;
        read_first_line(BufReader::new(decoder))?
    } else {
        read_first_line(BufReader::new(file))?
    };
    let header: DshSessionHeader = serde_json::from_slice(&line).map_err(|_| {
        SourceReason::new(
            "dsh-session-invalid",
            "DSH 会话首条记录不是可识别的会话头。",
        )
    })?;
    if header.record_type.as_deref() != Some("session") {
        return Err(SourceReason::new(
            "dsh-session-invalid",
            "DSH 会话首条记录不是可识别的会话头。",
        ));
    }
    let version = header.version.unwrap_or_default();
    if version != DSH_SESSION_FORMAT_VERSION {
        return Err(SourceReason::new(
            "dsh-record-version-unsupported",
            "DSH 会话记录格式版本尚未通过验证，已跳过。",
        ));
    }
    let external_session_id = header
        .id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty() && value.len() <= 256)
        .map(str::to_string)
        .ok_or_else(|| {
            SourceReason::new("dsh-session-invalid", "DSH 会话头缺少有效的会话标识。")
        })?;
    let cwd = header
        .cwd
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty() && value.len() <= 4096)
        .map(str::to_string);
    let started_at = header.created_at.filter(|value| *value > 0);
    Ok(DshScannedSession {
        external_session_id,
        cwd,
        started_at,
        origin: header.origin,
    })
}

#[derive(Debug, Default)]
struct DshSessionProjection {
    title: Option<String>,
    last_prompt_at: Option<i64>,
}

fn load_dsh_projection(home: &Path, session_id: &str) -> DshSessionProjection {
    let mut projection = DshSessionProjection::default();
    if session_id.is_empty()
        || session_id.len() > 256
        || !session_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
    {
        return projection;
    }
    let path = home
        .join("storages")
        .join("session_projcache")
        .join("sessions")
        .join(format!("{session_id}.json"));
    let Some(metadata) = fs::metadata(&path).ok() else {
        return projection;
    };
    if !metadata.is_file() || metadata.len() > MAX_DSH_PROJECTION_BYTES {
        return projection;
    }
    let Ok(file) = File::open(&path) else {
        return projection;
    };
    let Ok(cache) = serde_json::from_reader::<_, DshProjectionCache>(BufReader::new(
        file.take(MAX_DSH_PROJECTION_BYTES),
    )) else {
        return projection;
    };
    let Some(rows) = cache.record.and_then(|record| record.rows) else {
        return projection;
    };
    projection.title = rows
        .title
        .and_then(|row| row.val)
        .and_then(|value| value.as_str().map(str::to_string))
        .map(|title| title.trim().to_string())
        .filter(|title| {
            !title.is_empty()
                && title.len() <= MAX_DSH_TITLE_BYTES
                && !title.chars().any(|character| character.is_control())
        });
    projection.last_prompt_at = rows
        .session_list_metadata
        .and_then(|row| row.val)
        .and_then(|metadata| metadata.last_prompt_at)
        .filter(|timestamp| *timestamp > 0);
    projection
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_dsh_versions_and_accepts_only_the_verified_one() {
        assert_eq!(
            parse_dsh_cli_version("0.3.0-rc.4\n"),
            Some("0.3.0-rc.4".to_string())
        );
        assert_eq!(
            parse_dsh_cli_version("dsh 0.3.0-rc.4"),
            Some("0.3.0-rc.4".to_string())
        );
        assert_eq!(
            parse_dsh_cli_version("v0.3.0-rc.4"),
            Some("0.3.0-rc.4".to_string())
        );
        assert_eq!(parse_dsh_cli_version("dsh <not a version>"), None);
        assert_eq!(parse_dsh_cli_version(""), None);
        assert!(is_supported_dsh_version("0.3.0-rc.4"));
        assert!(!is_supported_dsh_version("0.3.1"));
        assert!(!is_supported_dsh_version(""));
    }

    #[test]
    fn group_label_uses_the_workspace_directory_name() {
        assert_eq!(dsh_group_label(r"C:\work\alpha"), Some("alpha".to_string()));
        assert_eq!(
            dsh_group_label(r"C:\work\alpha\"),
            Some("alpha".to_string())
        );
        assert_eq!(
            dsh_group_label(r"\\server\share\repo"),
            Some("repo".to_string())
        );
        assert_eq!(dsh_group_label("C:\\"), None);
        assert_eq!(dsh_group_label("   "), None);
    }
}
