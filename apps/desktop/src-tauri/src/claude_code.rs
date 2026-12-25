//! Read-only Claude Code (2.1.185) AgentSession adapter.
//!
//! Claude's JSONL records interleave metadata and conversation/tool content.
//! Only the whitelisted top-level metadata fields are deserialized: `type`,
//! `sessionId`, `cwd`, `version`, `timestamp`, `aiTitle` (only for `ai-title`
//! records). Message content, tool results, lastPrompt, attachments, system
//! summaries and error text are never stored, logged or exposed. Claude's
//! verified records have no session-level lifecycle state, so every session
//! stays UNKNOWN; end_turn, turn_duration, stop_reason and API error message
//! records are not status evidence.

use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde::Deserialize;

use crate::agent_repository::AgentSessionInput;
use crate::agents::{parse_rfc3339_ms, AgentAdapter, AgentDetection, AgentScan};
use crate::sources::{SourceHealthStatus, SourceReason};

pub const CLAUDE_PROVIDER_KEY: &str = "claude_code";
pub const CLAUDE_SOURCE_ID: &str = "agent_claude_code";
pub use crate::sources::{CLAUDE_CODE_REFRESH_INTERVAL_MS, CLAUDE_TTL_MS};
pub const CLAUDE_SESSION_SCOPE_KEY: &str = "claude_code_sessions";
pub const CLAUDE_SESSION_SCOPE_LABEL: &str = "Claude Code 会话记录";
pub const SUPPORTED_CLAUDE_CLI_VERSIONS: &[&str] = &["2.1.185"];

const MAX_CLAUDE_LINE_BYTES: usize = 8 * 1024 * 1024;
const MAX_CLAUDE_TITLE_BYTES: usize = 1024;

#[derive(Debug, Clone)]
pub struct ClaudeCodeAdapter {
    home: PathBuf,
    executable: PathBuf,
}

#[derive(Debug, Deserialize)]
struct ClaudeRecord {
    #[serde(rename = "type")]
    record_type: Option<String>,
    #[serde(rename = "sessionId")]
    session_id: Option<String>,
    cwd: Option<String>,
    version: Option<String>,
    timestamp: Option<String>,
    #[serde(rename = "aiTitle")]
    ai_title: Option<String>,
}

#[derive(Debug, Default)]
struct ClaudeAccumulator {
    cwd: Option<String>,
    versions: BTreeSet<String>,
    earliest: Option<i64>,
    latest: Option<i64>,
    title: Option<String>,
    source_reference: Option<String>,
}

impl ClaudeAccumulator {
    fn note_timestamp(&mut self, timestamp: Option<&str>) {
        let Some(value) = timestamp.and_then(parse_rfc3339_ms) else {
            return;
        };
        self.earliest = Some(self.earliest.map_or(value, |old| old.min(value)));
        self.latest = Some(self.latest.map_or(value, |old| old.max(value)));
    }

    fn merge_from(&mut self, other: ClaudeAccumulator) {
        if other.cwd.is_some() {
            self.cwd = other.cwd;
        }
        self.versions.extend(other.versions);
        match (self.earliest, other.earliest) {
            (Some(old), Some(new)) => self.earliest = Some(old.min(new)),
            (None, Some(new)) => self.earliest = Some(new),
            _ => {}
        }
        match (self.latest, other.latest) {
            (Some(old), Some(new)) => self.latest = Some(old.max(new)),
            (None, Some(new)) => self.latest = Some(new),
            _ => {}
        }
        if other.title.is_some() {
            self.title = other.title;
        }
        if self.source_reference.is_none() {
            self.source_reference = other.source_reference;
        }
    }
}

impl ClaudeCodeAdapter {
    pub fn for_current_user() -> Self {
        let home = std::env::var_os("CLAUDE_CONFIG_DIR")
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
            .or_else(|| {
                std::env::var_os("USERPROFILE")
                    .or_else(|| std::env::var_os("HOME"))
                    .filter(|value| !value.is_empty())
                    .map(|value| PathBuf::from(value).join(".claude"))
            })
            .unwrap_or_else(|| PathBuf::from(".claude"));
        Self {
            home,
            executable: find_claude_cli().unwrap_or_else(|| PathBuf::from("claude")),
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
impl AgentAdapter for ClaudeCodeAdapter {
    fn provider_key(&self) -> &'static str {
        CLAUDE_PROVIDER_KEY
    }

    fn session_scope_key(&self) -> &'static str {
        CLAUDE_SESSION_SCOPE_KEY
    }

    fn session_scope_label(&self) -> &'static str {
        CLAUDE_SESSION_SCOPE_LABEL
    }

    fn detect(&self) -> AgentDetection {
        if !self.home.join("projects").is_dir() {
            return AgentDetection {
                health: SourceHealthStatus::Unavailable,
                reason: Some(SourceReason::new(
                    "claude-sessions-unavailable",
                    "未找到本地 Claude Code 会话目录。",
                )),
                version: None,
            };
        }
        let mut command = claude_version_command(&self.executable);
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
                        "claude-cli-missing",
                        "未找到本地 Claude Code CLI。",
                    ),
                    std::io::ErrorKind::PermissionDenied => (
                        SourceHealthStatus::PermissionDenied,
                        "claude-cli-permission-denied",
                        "无法执行 Claude Code CLI 版本探测：权限不足。",
                    ),
                    _ => (
                        SourceHealthStatus::Error,
                        "claude-cli-probe-failed",
                        "无法启动 Claude Code CLI 版本探测。",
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
                    "claude-cli-probe-failed",
                    "Claude Code CLI 版本探测失败。",
                )),
                version: None,
            };
        }
        let Some(version) = parse_claude_cli_version(&String::from_utf8_lossy(&output.stdout))
        else {
            return AgentDetection {
                health: SourceHealthStatus::Error,
                reason: Some(SourceReason::new(
                    "claude-cli-version-unreadable",
                    "无法识别 Claude Code CLI 返回的版本。",
                )),
                version: None,
            };
        };
        if !is_supported_claude_version(&version) {
            return AgentDetection {
                health: SourceHealthStatus::Unsupported,
                reason: Some(SourceReason::new(
                    "claude-version-unsupported",
                    format!("Claude Code 版本 {version} 尚未通过本地记录结构验证。"),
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
        let projects_root = self.home.join("projects");
        if !projects_root.is_dir() {
            return Err(SourceReason::new(
                "claude-sessions-unavailable",
                "未找到本地 Claude Code 会话目录。",
            ));
        }
        let mut paths = Vec::new();
        collect_claude_jsonl(&projects_root, &mut paths).map_err(|_| {
            SourceReason::new(
                "claude-sessions-unreadable",
                "无法读取本地 Claude Code 会话目录。",
            )
        })?;
        paths.sort();
        let files_seen = paths.len();
        let mut sessions: BTreeMap<String, ClaudeAccumulator> = BTreeMap::new();
        let mut failed_files = 0usize;
        let mut first_error: Option<SourceReason> = None;
        for path in &paths {
            let reference = path.strip_prefix(&self.home).ok().map(|relative| {
                relative
                    .components()
                    .map(|part| part.as_os_str().to_string_lossy().into_owned())
                    .collect::<Vec<_>>()
                    .join("/")
            });
            match read_claude_file(path, reference) {
                Ok((parts, invalid_lines)) => {
                    if invalid_lines > 0 {
                        failed_files += 1;
                        first_error.get_or_insert_with(claude_invalid_record_reason);
                    }
                    for (session_id, part) in parts {
                        sessions.entry(session_id).or_default().merge_from(part);
                    }
                }
                Err(reason) => {
                    failed_files += 1;
                    first_error.get_or_insert(reason);
                }
            }
        }
        let mut inputs = Vec::with_capacity(sessions.len());
        let mut unsupported_session = false;
        for (session_id, accumulator) in sessions {
            let supported = accumulator.versions.len() == 1
                && accumulator
                    .versions
                    .iter()
                    .next()
                    .is_some_and(|version| is_supported_claude_version(version));
            if !supported {
                unsupported_session = true;
                continue;
            }
            let cwd = accumulator
                .cwd
                .as_deref()
                .map(str::trim)
                .filter(|cwd| !cwd.is_empty() && cwd.len() <= 4096)
                .map(str::to_string);
            let group_label = cwd.as_deref().and_then(claude_group_label);
            let group_key = group_label
                .as_ref()
                .and(cwd.as_deref())
                .map(crate::agent_projects::path_key);
            inputs.push(AgentSessionInput {
                external_session_id: session_id,
                title: clean_title(accumulator.title.as_deref()),
                working_directory: cwd,
                working_directory_canonical: None,
                source_group_key: group_key,
                source_group_label: group_label,
                source_reference: accumulator.source_reference,
                started_at: accumulator.earliest,
                status_observations: Vec::new(),
                status_scan_complete: true,
                status_is_snapshot: false,
                ended_at: None,
                last_activity_at: accumulator.latest,
            });
        }
        if unsupported_session {
            failed_files += 1;
            first_error.get_or_insert_with(|| {
                SourceReason::new(
                    "claude-record-version-unsupported",
                    "部分 Claude Code 会话记录的版本未通过验证，已跳过这些会话。",
                )
            });
        }
        Ok(AgentScan {
            sessions: inputs,
            files_seen,
            failed_files,
            error: first_error,
            grouping_available: true,
        })
    }
}

fn claude_invalid_record_reason() -> SourceReason {
    SourceReason::new(
        "claude-transcript-partial",
        "部分 Claude Code 会话记录无法解析或已被截断；有效元数据仍保留。",
    )
}

fn clean_title(value: Option<&str>) -> Option<String> {
    let value = value?.trim();
    if value.is_empty() || value.len() > MAX_CLAUDE_TITLE_BYTES {
        None
    } else {
        Some(value.to_string())
    }
}

fn claude_group_label(cwd: &str) -> Option<String> {
    let trimmed = cwd.trim_end_matches(['\\', '/']);
    let label = trimmed.rsplit(['\\', '/']).next()?.trim();
    if label.is_empty() || label.len() > 256 {
        None
    } else {
        Some(label.to_string())
    }
}

fn collect_claude_jsonl(dir: &Path, paths: &mut Vec<PathBuf>) -> std::io::Result<()> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        if file_type.is_dir() {
            collect_claude_jsonl(&entry.path(), paths)?;
        } else if file_type.is_file()
            && entry
                .file_name()
                .to_string_lossy()
                .to_ascii_lowercase()
                .ends_with(".jsonl")
        {
            paths.push(entry.path());
        }
    }
    Ok(())
}

fn read_claude_file(
    path: &Path,
    source_reference: Option<String>,
) -> Result<(BTreeMap<String, ClaudeAccumulator>, usize), SourceReason> {
    let file = File::open(path).map_err(|_| {
        SourceReason::new(
            "claude-transcript-unreadable",
            "无法读取 Claude Code 会话记录文件。",
        )
    })?;
    let mut reader = BufReader::new(file);
    let mut sessions: BTreeMap<String, ClaudeAccumulator> = BTreeMap::new();
    let mut invalid_lines = 0usize;
    let mut line = Vec::new();
    loop {
        line.clear();
        let mut limited = (&mut reader).take((MAX_CLAUDE_LINE_BYTES + 1) as u64);
        let read = match limited.read_until(b'\n', &mut line) {
            Ok(read) => read,
            Err(_) => {
                return Err(SourceReason::new(
                    "claude-transcript-unreadable",
                    "无法读取 Claude Code 会话记录文件。",
                ))
            }
        };
        if read == 0 {
            break;
        }
        let oversized = line.len() > MAX_CLAUDE_LINE_BYTES;
        if oversized {
            // Drain the rest of this oversized line without retaining it.
            if line.last() != Some(&b'\n') {
                loop {
                    let mut sink = Vec::new();
                    match (&mut reader).take(64 * 1024).read_until(b'\n', &mut sink) {
                        Ok(0) => break,
                        Ok(_) if sink.last() == Some(&b'\n') => break,
                        Ok(_) => continue,
                        Err(_) => break,
                    }
                }
            }
            invalid_lines += 1;
            continue;
        }
        let mut bytes = line.as_slice();
        if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
            bytes = &bytes[3..];
        }
        if bytes.iter().all(|byte| byte.is_ascii_whitespace()) {
            continue;
        }
        let record: ClaudeRecord = match serde_json::from_slice(bytes) {
            Ok(record) => record,
            Err(_) => {
                invalid_lines += 1;
                continue;
            }
        };
        let Some(session_id) = record
            .session_id
            .as_deref()
            .map(str::trim)
            .filter(|session_id| !session_id.is_empty() && session_id.len() <= 256)
        else {
            // file-history-snapshot and similar ancillary records have no
            // sessionId; they are not session evidence.
            continue;
        };
        let accumulator = sessions.entry(session_id.to_string()).or_default();
        if accumulator.source_reference.is_none() {
            accumulator.source_reference = source_reference.clone();
        }
        if let Some(cwd) = record
            .cwd
            .as_deref()
            .map(str::trim)
            .filter(|cwd| !cwd.is_empty())
        {
            accumulator.cwd = Some(cwd.to_string());
        }
        if let Some(version) = record
            .version
            .as_deref()
            .map(str::trim)
            .filter(|version| !version.is_empty())
        {
            accumulator.versions.insert(version.to_string());
        }
        accumulator.note_timestamp(record.timestamp.as_deref());
        if record.record_type.as_deref() == Some("ai-title") {
            if let Some(title) = record
                .ai_title
                .as_deref()
                .map(str::trim)
                .filter(|title| !title.is_empty())
            {
                accumulator.title = Some(title.to_string());
            }
        }
    }
    Ok((sessions, invalid_lines))
}

fn parse_claude_cli_version(output: &str) -> Option<String> {
    let first = output.lines().next()?.trim();
    let version = first.split_whitespace().next()?.trim();
    let version = version.strip_prefix('v').unwrap_or(version);
    if version.is_empty()
        || version.len() > 60
        || !version.starts_with(|character: char| character.is_ascii_digit())
        || !version.contains('.')
        || !version
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || ".-+".contains(character))
    {
        return None;
    }
    Some(version.to_string())
}

fn is_supported_claude_version(version: &str) -> bool {
    SUPPORTED_CLAUDE_CLI_VERSIONS.contains(&version)
}

fn claude_version_command(executable: &Path) -> Command {
    #[cfg(windows)]
    {
        if executable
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

#[cfg(windows)]
fn find_claude_cli() -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    let mut candidates: Vec<PathBuf> = Vec::new();
    for directory in std::env::split_paths(&path) {
        if directory.as_os_str().is_empty() {
            continue;
        }
        let direct = directory.join("claude.exe");
        if direct.is_file() {
            return Some(direct);
        }
        let wrapper = directory.join("claude.cmd");
        if wrapper.is_file() {
            let native = directory
                .join("node_modules")
                .join("@anthropic-ai")
                .join("claude-code")
                .join("bin")
                .join("claude.exe");
            if native.is_file() {
                return Some(native);
            }
            candidates.push(wrapper);
        }
        let ps1 = directory.join("claude.ps1");
        if ps1.is_file() {
            candidates.push(ps1);
        }
    }
    candidates.into_iter().next()
}

#[cfg(not(windows))]
fn find_claude_cli() -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .map(|directory| directory.join("claude"))
        .find(|candidate| candidate.is_file())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_claude_cli_version_and_supports_only_verified_matrix() {
        assert_eq!(
            parse_claude_cli_version("2.1.185 (Claude Code)\n"),
            Some("2.1.185".to_string())
        );
        assert_eq!(
            parse_claude_cli_version("v2.1.185"),
            Some("2.1.185".to_string())
        );
        assert!(is_supported_claude_version("2.1.185"));
        assert!(!is_supported_claude_version("2.1.186"));
        assert_eq!(parse_claude_cli_version("Claude Code <invalid>"), None);
        assert_eq!(parse_claude_cli_version(""), None);
    }

    #[test]
    fn title_trim_and_missing_value_never_invent_content() {
        assert_eq!(
            clean_title(Some("  Explicit title  ")),
            Some("Explicit title".to_string())
        );
        assert_eq!(clean_title(Some("   ")), None);
        assert_eq!(clean_title(None), None);
        assert_eq!(clean_title(Some(&"x".repeat(1025))), None);
        assert_eq!(
            claude_group_label(r"C:\work\alpha\"),
            Some("alpha".to_string())
        );
        assert_eq!(
            claude_group_label(r"\\server\share\repo"),
            Some("repo".to_string())
        );
    }
}
