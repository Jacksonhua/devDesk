//! Read-only Agent session metadata collection and view coordination.
//!
//! The Codex adapter reads only the first `session_meta` JSONL record from each
//! rollout file (plain or single-frame zstd). It never stores message content,
//! reasoning or tool output. Session status stays UNKNOWN because Codex does not
//! supply an explicit session-level lifecycle value in this verified shape.

use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde::{Deserialize, Serialize};
use time::format_description::well_known::Rfc3339;
use time::OffsetDateTime;

use crate::agent_repository::{
    apply_scan_in, AgentRepository, AgentSessionInput, AgentSessionRow, AgentSessionStatus,
};
use crate::database::Database;
use crate::domain::ProjectError;
use crate::source_repository::{
    insert_sync_in, NewCoverage, NewSyncRecord, SourceRepository, SourceRow,
};
use crate::sources::{self, SourceHealthStatus, SourceReason, SourceView, SyncResult};

pub const CODEX_PROVIDER_KEY: &str = "codex";
pub const CODEX_SOURCE_ID: &str = "agent_codex";
pub const CODEX_TTL_MS: i64 = 5 * 60 * 1000;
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
];

const MAX_META_LINE_BYTES: usize = 512 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSessionView {
    pub id: String,
    pub provider_id: String,
    pub external_session_id: String,
    pub project_id: Option<String>,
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

impl From<AgentSessionRow> for AgentSessionView {
    fn from(row: AgentSessionRow) -> Self {
        Self {
            id: row.id,
            provider_id: row.provider_id,
            external_session_id: row.external_session_id,
            project_id: row.project_id,
            title: row.title,
            working_directory: row.working_directory,
            source_reference: row.source_reference,
            status: row.status,
            started_at: row.started_at,
            ended_at: row.ended_at,
            last_activity_at: row.last_activity_at,
            collected_at: row.collected_at,
            created_at: row.created_at,
            updated_at: row.updated_at,
        }
    }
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
}

/// Adapter boundary shared by future providers. Registration/display metadata is
/// static; all runtime state stays in the provider's unique Source row.
pub trait AgentAdapter: Send + Sync {
    fn provider_key(&self) -> &'static str;
    fn detect(&self) -> AgentDetection;
    fn scan(&self) -> Result<AgentScan, SourceReason>;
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

    fn scan_error(code: &str, message: &str) -> SourceReason {
        SourceReason::new(code, message)
    }

    fn read_meta(path: &Path) -> Result<ScannedMeta, SourceReason> {
        let file = File::open(path).map_err(|error| match error.kind() {
            std::io::ErrorKind::PermissionDenied => Self::scan_error(
                "codex-session-permission-denied",
                "无权读取 Codex 会话文件。",
            ),
            _ => Self::scan_error("codex-session-unreadable", "无法读取 Codex 会话文件。"),
        })?;

        let line = if path.to_string_lossy().ends_with(".jsonl.zst") {
            let decoder = zstd::stream::read::Decoder::new(BufReader::new(file)).map_err(|_| {
                Self::scan_error("codex-session-invalid", "Codex 会话压缩文件无法解压。")
            })?;
            read_bounded_first_line(BufReader::new(decoder))?
        } else {
            read_bounded_first_line(BufReader::new(file))?
        };
        parse_session_meta(&line)
    }
}

impl AgentAdapter for CodexAdapter {
    fn provider_key(&self) -> &'static str {
        CODEX_PROVIDER_KEY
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

    fn scan(&self) -> Result<AgentScan, SourceReason> {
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

        let files_seen = paths.len();
        let mut scan = AgentScan {
            files_seen,
            ..AgentScan::default()
        };
        let mut seen = HashSet::new();
        for path in paths {
            match Self::read_meta(&path) {
                Ok(meta) => {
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
                    scan.sessions.push(AgentSessionInput {
                        external_session_id: meta.external_session_id,
                        title: meta.title,
                        working_directory: meta.working_directory,
                        source_reference: reference,
                        started_at: meta.started_at,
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

#[derive(Debug, Clone, PartialEq, Eq)]
struct ScannedMeta {
    external_session_id: String,
    title: Option<String>,
    working_directory: Option<String>,
    started_at: Option<i64>,
}

#[derive(Debug, Deserialize)]
struct RolloutRecord {
    #[serde(rename = "type")]
    record_type: String,
    timestamp: Option<String>,
    payload: Option<SessionMetaPayload>,
}

#[derive(Debug, Deserialize)]
struct SessionMetaPayload {
    id: Option<String>,
    timestamp: Option<String>,
    cwd: Option<String>,
    cli_version: Option<String>,
}

fn read_bounded_first_line<R: BufRead>(mut reader: R) -> Result<Vec<u8>, SourceReason> {
    let mut line = Vec::new();
    let read = reader
        .by_ref()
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
        title: None,
        working_directory,
        started_at,
    })
}

fn parse_rfc3339_ms(value: &str) -> Option<i64> {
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

fn find_bundled_codex_executable() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        fn from_readable_windows_apps() -> Option<PathBuf> {
            let program_files = std::env::var_os("ProgramFiles")?;
            let windows_apps = PathBuf::from(program_files).join("WindowsApps");
            let mut packages: Vec<_> = fs::read_dir(windows_apps)
                .ok()?
                .filter_map(Result::ok)
                .filter(|entry| {
                    entry
                        .file_name()
                        .to_string_lossy()
                        .starts_with("OpenAI.Codex_")
                        && entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false)
                })
                .collect();
            packages.sort_by_key(|entry| std::cmp::Reverse(entry.file_name()));
            packages
                .into_iter()
                .map(|package| {
                    package
                        .path()
                        .join("app")
                        .join("resources")
                        .join("codex.exe")
                })
                .find(|candidate| candidate.is_file())
        }

        fn from_appx_package_query() -> Option<PathBuf> {
            // WindowsApps root listing is denied to unelevated users on current
            // Windows. The read-only package query returns the installed
            // location without requiring elevation.
            let mut command = Command::new("powershell.exe");
            command
                .args([
                    "-NoProfile",
                    "-NonInteractive",
                    "-Command",
                    "Get-AppxPackage -Name 'OpenAI.Codex' | Sort-Object Version -Descending | Select-Object -First 1 -ExpandProperty InstallLocation",
                ])
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::null());
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
            let output = command.output().ok()?;
            if !output.status.success() {
                return None;
            }
            let text = String::from_utf8_lossy(&output.stdout);
            let install = text.lines().map(str::trim).find(|line| !line.is_empty())?;
            if install.len() > 1024 {
                return None;
            }
            let candidate = PathBuf::from(install)
                .join("app")
                .join("resources")
                .join("codex.exe");
            candidate.is_file().then_some(candidate)
        }

        from_readable_windows_apps().or_else(from_appx_package_query)
    }
    #[cfg(not(windows))]
    {
        None
    }
}

pub fn adapter_for(provider_key: Option<&str>) -> Option<Box<dyn AgentAdapter>> {
    match provider_key {
        Some(CODEX_PROVIDER_KEY) => Some(Box::new(CodexAdapter::for_current_user())),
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
    let repository = AgentRepository::new(database.pool());
    let providers = repository.list_providers().await?;
    let source_repository = SourceRepository::new(database.pool());
    let mut views = Vec::with_capacity(providers.len());
    for provider in providers {
        let Some(source_row) = source_repository
            .find_agent_source_by_provider_key(&provider.provider_key)
            .await?
        else {
            continue;
        };
        let source = sources::get_source(database, &source_row.id, now).await?;
        let sessions = repository
            .list_sessions(&provider.id)
            .await?
            .into_iter()
            .map(AgentSessionView::from)
            .collect();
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
    let mut transaction = database.pool().begin().await?;
    if let Some(provider_id) = provider_id {
        apply_scan_in(&mut transaction, provider_id, sessions, now).await?;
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

    let scan = match adapter.scan() {
        Ok(scan) => scan,
        Err(reason) => {
            let coverage = NewCoverage {
                scope_key: CODEX_SESSION_SCOPE_KEY.to_string(),
                scope_label: CODEX_SESSION_SCOPE_LABEL.to_string(),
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
                SyncResult::Failed,
                Some(reason),
                coverage,
                now,
            )
            .await?;
            return Err(sync_error("codex-sync-failed", message));
        }
    };

    let some_failed = scan.failed_files > 0;
    let all_failed = some_failed && scan.sessions.is_empty() && scan.files_seen > 0;
    let first_error = if some_failed {
        Some(scan.error.clone().unwrap_or_else(|| {
            SourceReason::new(
                "codex-session-partial",
                "部分 Codex 会话文件无法读取或格式未验证。",
            )
        }))
    } else {
        None
    };
    let (result, coverage, error) = if all_failed {
        let reason = first_error.clone().unwrap_or_else(|| {
            SourceReason::new("codex-session-unreadable", "无法读取 Codex 会话文件。")
        });
        (
            SyncResult::Failed,
            NewCoverage {
                scope_key: CODEX_SESSION_SCOPE_KEY.to_string(),
                scope_label: CODEX_SESSION_SCOPE_LABEL.to_string(),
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
                scope_key: CODEX_SESSION_SCOPE_KEY.to_string(),
                scope_label: CODEX_SESSION_SCOPE_LABEL.to_string(),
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
                scope_key: CODEX_SESSION_SCOPE_KEY.to_string(),
                scope_label: CODEX_SESSION_SCOPE_LABEL.to_string(),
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
        result,
        error,
        coverage,
        now,
    )
    .await?;
    if all_failed {
        return Err(sync_error(
            "codex-sync-failed",
            scan.error
                .map(|reason| reason.message)
                .unwrap_or_else(|| "Codex 会话同步没有确认任何文件。".to_string()),
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::initialize_database;
    use crate::sources::DataFreshness;
    use tempfile::tempdir;

    #[test]
    fn supports_verified_versions_only() {
        assert!(is_supported_codex_version("0.180.0-alpha.5"));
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
    fn metadata_parser_keeps_only_explicit_fields() {
        let fixture = include_str!("../tests/fixtures/codex/rollout-0.180.0-alpha.5.jsonl");
        let line = fixture.lines().next().unwrap();
        let meta = parse_session_meta(line.as_bytes()).unwrap();
        assert_eq!(meta.external_session_id, "fixture-session-1");
        assert_eq!(
            meta.working_directory.as_deref(),
            Some(r"C:\work\fixture-app")
        );
        assert_eq!(meta.title, None);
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

    #[test]
    fn scans_plain_and_zstd_rollout_without_exposing_probes() {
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
        let scan = adapter.scan().unwrap();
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
        let first = list_agents(&database, 10_000).await.unwrap();
        assert_eq!(first.len(), 1);
        assert_eq!(first[0].provider_key, CODEX_PROVIDER_KEY);
        assert_eq!(first[0].source.freshness, DataFreshness::Fresh);
        assert_eq!(first[0].sessions.len(), 1);
        let first_session = &first[0].sessions[0];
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
        let second = list_agents(&database, 11_000).await.unwrap();
        let unchanged = &second[0].sessions[0];
        assert_eq!(second[0].sessions.len(), 1);
        assert_eq!(
            unchanged.updated_at, 10_000,
            "unchanged scan must not touch updated_at"
        );
        assert_eq!(unchanged.collected_at, 11_000);

        fs::write(&path, make("session-1", r"C:\\work\\changed")).unwrap();
        refresh_agent_adapter(&database, &source, &adapter, 12_000)
            .await
            .unwrap();
        let third = list_agents(&database, 12_000).await.unwrap();
        let changed = &third[0].sessions[0];
        assert_eq!(third[0].sessions.len(), 1);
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
            list_agents(&database, 1_000).await.unwrap()[0]
                .sessions
                .len(),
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
        let view = &list_agents(&database, 2_000).await.unwrap()[0];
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
}
