//! Explicit, user-triggered application opening.
//!
//! Opening is a handoff, not agent control: the user clicks an app/session/workspace
//! action, the backend resolves the installed application for that Provider, builds a
//! fixed argv array (no shell, no prompt, no output capture), spawns it and drops the
//! handle. Spawn success only means the OS accepted the process. No database rows,
//! Activity, Source snapshots or external Agent data are written here.
//!
//! Default policy is desktop-first: a Provider that offers a desktop application
//! defaults to that app for both its Provider card and a session's primary Open
//! action. Only a Provider without any desktop application defaults to its CLI.
//! The session drawer can show every supported method (desktop / CLI) and lets the
//! user choose one explicitly. No Provider name is hardcoded in the UI.
//!
//! Opening never gates on a Provider's metadata version. The metadata parsers keep
//! their own verified-version whitelist; a newer installed CLI must still be usable
//! for its interactive app/session entry points. Discovery picks the highest installed
//! package where multiple versions exist.

use std::collections::BTreeMap;
use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde::Serialize;

use crate::agent_repository::{AgentRepository, AgentSessionRow};
use crate::agents::CODEX_PROVIDER_KEY;
use crate::claude_code::{ClaudeCodeAdapter, CLAUDE_PROVIDER_KEY};
use crate::database::Database;
use crate::domain::ProjectError;
use crate::dsh::DSH_PROVIDER_KEY;
use crate::opencode::{OpenCodeAdapter, OPENCODE_PROVIDER_KEY};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenAvailability {
    pub available: bool,
    pub code: Option<String>,
    pub message: Option<String>,
}

impl OpenAvailability {
    pub fn available() -> Self {
        Self {
            available: true,
            code: None,
            message: None,
        }
    }

    pub fn unavailable(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            available: false,
            code: Some(code.into()),
            message: Some(message.into()),
        }
    }
}

/// Opening channels a Provider/session can expose. `defaultMethod` on readiness decides
/// which channel is used when the user clicks the single primary Open button.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum OpenMethod {
    Desktop,
    Cli,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionOpenReadiness {
    pub default_method: Option<OpenMethod>,
    /// Opens the desktop application itself. It does not claim to navigate to a
    /// specific existing session (neither Codex nor OpenCode offers that deep link).
    pub desktop: OpenAvailability,
    /// Resumes exactly this session through the Provider's CLI in a new terminal.
    pub cli: OpenAvailability,
    pub directory: OpenAvailability,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderOpenReadiness {
    /// Availability of the default app action (desktop when offered, otherwise CLI).
    pub app: OpenAvailability,
    pub default_method: Option<OpenMethod>,
    pub desktop: OpenAvailability,
    pub sessions: BTreeMap<String, SessionOpenReadiness>,
}

/// Read-only per-Provider readiness keyed by the stable Provider key. The UI renders
/// open controls from this map instead of branching on Provider names.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentOpenReadiness {
    pub providers: BTreeMap<String, ProviderOpenReadiness>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ProviderLaunchKind {
    Codex,
    OpenCode,
    ClaudeCode,
    Dsh,
}

/// Resolved launch targets for one Provider.
///
/// Whether a desktop application exists is a fixed Provider capability, independent
/// of whether it happens to be installed right now. If a desktop-capable Provider's
/// desktop target is missing, opening reports that reason and does not silently fall
/// back to its CLI; the drawer still lists CLI as a separate explicit choice.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ProviderLaunchers {
    provider_name: &'static str,
    kind: ProviderLaunchKind,
    desktop_executable: Option<PathBuf>,
    cli_executable: Option<PathBuf>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct AgentLaunchPlan {
    provider_name: &'static str,
    pub(crate) executable: PathBuf,
    pub(crate) args: Vec<OsString>,
    pub(crate) new_console: bool,
    pub(crate) current_dir: Option<PathBuf>,
}

impl ProviderLaunchers {
    fn desktop_supported(&self) -> bool {
        matches!(
            self.kind,
            ProviderLaunchKind::Codex | ProviderLaunchKind::OpenCode | ProviderLaunchKind::Dsh
        )
    }

    fn default_method(&self) -> Option<OpenMethod> {
        if self.desktop_supported() {
            Some(OpenMethod::Desktop)
        } else {
            // Every registered CLI-only Provider uses its CLI as the default.
            Some(OpenMethod::Cli)
        }
    }

    fn desktop_availability(&self) -> OpenAvailability {
        if !self.desktop_supported() {
            return OpenAvailability::unavailable(
                "desktop-app-not-offered",
                format!("{} 未提供桌面应用，请使用 CLI。", self.provider_name),
            );
        }
        if self.desktop_executable.is_some() {
            OpenAvailability::available()
        } else {
            OpenAvailability::unavailable(
                "desktop-app-not-found",
                format!("未找到已安装的 {} 桌面应用。", self.provider_name),
            )
        }
    }

    fn directory_supported(&self) -> bool {
        !matches!(self.kind, ProviderLaunchKind::Dsh)
    }

    fn cli_availability(&self) -> OpenAvailability {
        if matches!(self.kind, ProviderLaunchKind::Dsh) {
            return OpenAvailability::unavailable(
                "dsh-cli-desktop-managed",
                "DSH 会话由桌面应用管理，当前没有可用的 CLI 继续入口。",
            );
        }
        if self.cli_executable.is_some() {
            OpenAvailability::available()
        } else {
            OpenAvailability::unavailable(
                "agent-cli-not-found",
                format!("未找到 {} CLI。", self.provider_name),
            )
        }
    }

    fn app_availability(&self) -> OpenAvailability {
        match self.default_method() {
            Some(OpenMethod::Desktop) => self.desktop_availability(),
            Some(OpenMethod::Cli) => self.cli_availability(),
            None => OpenAvailability::unavailable(
                "provider-open-unsupported",
                "该 Provider 暂不支持从 DevDesk 启动。",
            ),
        }
    }

    fn desktop_app_plan(&self) -> Result<AgentLaunchPlan, OpenAvailability> {
        let Some(executable) = self.desktop_executable.as_ref() else {
            return Err(self.desktop_availability());
        };
        let args = match self.kind {
            ProviderLaunchKind::Codex => vec![OsString::from("app")],
            ProviderLaunchKind::OpenCode | ProviderLaunchKind::Dsh => Vec::new(),
            ProviderLaunchKind::ClaudeCode => return Err(self.desktop_availability()),
        };
        Ok(AgentLaunchPlan {
            provider_name: self.provider_name,
            executable: executable.clone(),
            args,
            new_console: false,
            current_dir: None,
        })
    }

    fn cli_app_plan(&self) -> Result<AgentLaunchPlan, OpenAvailability> {
        let Some(executable) = self.cli_executable.as_ref() else {
            return Err(self.cli_availability());
        };
        Ok(AgentLaunchPlan {
            provider_name: self.provider_name,
            executable: executable.clone(),
            args: Vec::new(),
            new_console: true,
            current_dir: None,
        })
    }

    fn default_app_plan(&self) -> Result<AgentLaunchPlan, OpenAvailability> {
        match self.default_method() {
            Some(OpenMethod::Desktop) => self.desktop_app_plan(),
            Some(OpenMethod::Cli) => self.cli_app_plan(),
            None => Err(self.app_availability()),
        }
    }

    fn session_cli_plan(
        &self,
        external_session_id: &str,
        directory: Option<PathBuf>,
    ) -> Result<AgentLaunchPlan, OpenAvailability> {
        let Some(executable) = self.cli_executable.as_ref() else {
            return Err(self.cli_availability());
        };
        let args = match self.kind {
            ProviderLaunchKind::Codex => vec![
                OsString::from("resume"),
                OsString::from("--all"),
                OsString::from(external_session_id),
            ],
            ProviderLaunchKind::OpenCode => vec![
                OsString::from("--session"),
                OsString::from(external_session_id),
            ],
            ProviderLaunchKind::ClaudeCode => vec![
                OsString::from("--resume"),
                OsString::from(external_session_id),
            ],
            ProviderLaunchKind::Dsh => return Err(self.cli_availability()),
        };
        Ok(AgentLaunchPlan {
            provider_name: self.provider_name,
            executable: executable.clone(),
            args,
            // All three CLIs continue an interactive session in a terminal.
            new_console: true,
            current_dir: directory,
        })
    }

    fn directory_plan(&self, directory: &Path) -> Result<AgentLaunchPlan, OpenAvailability> {
        if matches!(self.kind, ProviderLaunchKind::Dsh) {
            return Err(OpenAvailability::unavailable(
                "agent-directory-unsupported",
                "DeepSeek Harness 当前不支持从 DevDesk 打开指定目录。",
            ));
        }
        if self.desktop_supported() {
            let Some(executable) = self.desktop_executable.as_ref() else {
                return Err(self.desktop_availability());
            };
            return match self.kind {
                ProviderLaunchKind::Codex => Ok(AgentLaunchPlan {
                    provider_name: self.provider_name,
                    executable: executable.clone(),
                    args: vec![OsString::from("app"), directory.as_os_str().to_os_string()],
                    new_console: false,
                    current_dir: None,
                }),
                ProviderLaunchKind::OpenCode => Ok(AgentLaunchPlan {
                    provider_name: self.provider_name,
                    executable: executable.clone(),
                    args: vec![OsString::from(opencode_project_deep_link(directory))],
                    new_console: false,
                    current_dir: None,
                }),
                ProviderLaunchKind::ClaudeCode => Err(self.desktop_availability()),
                ProviderLaunchKind::Dsh => unreachable!("DSH directories are handled above"),
            };
        }
        let Some(executable) = self.cli_executable.as_ref() else {
            return Err(self.cli_availability());
        };
        Ok(AgentLaunchPlan {
            provider_name: self.provider_name,
            executable: executable.clone(),
            args: Vec::new(),
            new_console: true,
            current_dir: Some(directory.to_path_buf()),
        })
    }
}

/// Build the verified OpenCode desktop deep link that opens an existing directory as
/// a Project in a new session. Only `directory` is passed; no prompt is attached.
fn opencode_project_deep_link(directory: &Path) -> String {
    let encoded = percent_encode_query_value(&directory.to_string_lossy());
    format!("opencode://open-project?directory={encoded}")
}

fn percent_encode_query_value(value: &str) -> String {
    let mut encoded = String::with_capacity(value.len() * 3);
    for byte in value.as_bytes() {
        if byte.is_ascii_alphanumeric() || matches!(*byte, b'-' | b'_' | b'.' | b'~') {
            encoded.push(*byte as char);
        } else {
            encoded.push_str(&format!("%{:02X}", byte));
        }
    }
    encoded
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RequestedOpenMethod {
    Default,
    Desktop,
    Cli,
}

fn parse_open_method(method: Option<&str>) -> Result<RequestedOpenMethod, ProjectError> {
    match method.map(str::trim) {
        None | Some("") | Some("default") => Ok(RequestedOpenMethod::Default),
        Some("desktop") => Ok(RequestedOpenMethod::Desktop),
        Some("cli") => Ok(RequestedOpenMethod::Cli),
        Some(_) => Err(ProjectError::new(
            "agent-open-method-invalid",
            "不支持的打开方式，请刷新后重试。",
        )),
    }
}

fn db_error() -> ProjectError {
    ProjectError::new(
        "database-error",
        "本地 Agent 会话数据读取失败，请刷新页面后重试。",
    )
}

fn availability_error(availability: OpenAvailability) -> ProjectError {
    let code = availability
        .code
        .unwrap_or_else(|| "agent-open-unavailable".to_string());
    ProjectError::new(
        &code,
        availability
            .message
            .unwrap_or_else(|| "当前无法打开应用。".to_string()),
    )
}

fn availability_for<T>(result: Result<T, ProjectError>) -> OpenAvailability {
    match result {
        Ok(_) => OpenAvailability::available(),
        Err(error) => OpenAvailability::unavailable(error.code, error.message),
    }
}

/// Resolve installed launch targets for a Provider. Unknown Providers fail closed
/// with a capability reason instead of inventing a shell command. Missing executables
/// stay representable so readiness can report them and the drawer can show the other
/// method when it is independently usable.
fn launchers_for_key(provider_key: &str) -> Result<ProviderLaunchers, OpenAvailability> {
    match provider_key {
        CODEX_PROVIDER_KEY => {
            let adapter = crate::agents::CodexAdapter::for_current_user();
            let executable = adapter.executable_path().to_path_buf();
            let present = executable.is_file().then_some(executable);
            Ok(ProviderLaunchers {
                provider_name: "Codex",
                kind: ProviderLaunchKind::Codex,
                desktop_executable: present.clone(),
                cli_executable: present,
            })
        }
        OPENCODE_PROVIDER_KEY => {
            let adapter = OpenCodeAdapter::for_current_user();
            let cli = adapter.executable_path().to_path_buf();
            Ok(ProviderLaunchers {
                provider_name: "OpenCode",
                kind: ProviderLaunchKind::OpenCode,
                desktop_executable: crate::opencode::find_opencode_desktop_executable(),
                cli_executable: cli.is_file().then_some(cli),
            })
        }
        CLAUDE_PROVIDER_KEY => {
            let adapter = ClaudeCodeAdapter::for_current_user();
            let executable = adapter.executable_path().to_path_buf();
            Ok(ProviderLaunchers {
                provider_name: "Claude Code",
                kind: ProviderLaunchKind::ClaudeCode,
                desktop_executable: None,
                cli_executable: executable.is_file().then_some(executable),
            })
        }
        DSH_PROVIDER_KEY => Ok(ProviderLaunchers {
            provider_name: "DeepSeek Harness",
            kind: ProviderLaunchKind::Dsh,
            desktop_executable: crate::dsh::find_dsh_desktop_executable(),
            cli_executable: None,
        }),
        _ => Err(OpenAvailability::unavailable(
            "provider-open-unsupported",
            "该 Provider 暂不支持从 DevDesk 启动。",
        )),
    }
}

/// Read-only preflight used by the Agents page. It resolves installed application
/// paths, reads stored sessions and stats their working directories. It never
/// launches a process and never runs the metadata-version whitelist.
pub async fn agent_open_readiness(database: &Database) -> Result<AgentOpenReadiness, ProjectError> {
    let repository = AgentRepository::new(database.pool());
    let providers = repository.list_providers().await.map_err(|_| db_error())?;
    let mut mapped = BTreeMap::new();
    for provider in providers {
        let sessions = repository
            .list_sessions(&provider.id)
            .await
            .map_err(|_| db_error())?;
        let readiness = match launchers_for_key(&provider.provider_key) {
            Ok(launchers) => build_provider_open_readiness(Ok(&launchers), &sessions),
            Err(unavailable) => build_provider_open_readiness(Err(&unavailable), &sessions),
        };
        mapped.insert(provider.provider_key, readiness);
    }
    Ok(AgentOpenReadiness { providers: mapped })
}

fn build_provider_open_readiness(
    launchers: Result<&ProviderLaunchers, &OpenAvailability>,
    sessions: &[AgentSessionRow],
) -> ProviderOpenReadiness {
    let mut mapped = BTreeMap::new();
    match launchers {
        Ok(launchers) => {
            let default_method = launchers.default_method();
            let desktop = launchers.desktop_availability();
            let cli_executable = launchers.cli_availability();
            let app = launchers.app_availability();
            for session in sessions {
                let cli = if cli_executable.available {
                    availability_for(validate_external_session_id(&session.external_session_id))
                } else {
                    cli_executable.clone()
                };
                let directory_method = match default_method {
                    Some(OpenMethod::Desktop) => desktop.clone(),
                    Some(OpenMethod::Cli) => cli_executable.clone(),
                    None => app.clone(),
                };
                let directory = if !launchers.directory_supported() {
                    OpenAvailability::unavailable(
                        "agent-directory-unsupported",
                        format!(
                            "{} 当前不支持从 DevDesk 打开指定目录。",
                            launchers.provider_name
                        ),
                    )
                } else if directory_method.available {
                    availability_for(validate_agent_directory(
                        session.working_directory.as_deref(),
                    ))
                } else {
                    directory_method
                };
                mapped.insert(
                    session.id.clone(),
                    SessionOpenReadiness {
                        default_method,
                        desktop: desktop.clone(),
                        cli,
                        directory,
                    },
                );
            }
            ProviderOpenReadiness {
                app,
                default_method,
                desktop,
                sessions: mapped,
            }
        }
        Err(unavailable) => {
            for session in sessions {
                mapped.insert(
                    session.id.clone(),
                    SessionOpenReadiness {
                        default_method: None,
                        desktop: unavailable.clone(),
                        cli: unavailable.clone(),
                        directory: unavailable.clone(),
                    },
                );
            }
            ProviderOpenReadiness {
                app: unavailable.clone(),
                default_method: None,
                desktop: unavailable.clone(),
                sessions: mapped,
            }
        }
    }
}

/// Validate an external session id before it becomes one argv element. Shared by all
/// Providers: ASCII id characters only, bounded length, never option-like. This only
/// checks transport safety; it does not require a particular Provider id scheme.
fn validate_external_session_id(external_session_id: &str) -> Result<(), ProjectError> {
    let valid = !external_session_id.is_empty()
        && external_session_id.len() <= 128
        && !external_session_id.starts_with('-')
        && external_session_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'));
    if valid {
        Ok(())
    } else {
        Err(ProjectError::new(
            "agent-session-id-invalid",
            "该会话 ID 不符合可安全传入的格式，未启动应用。",
        ))
    }
}

/// Validate an explicit directory at click/preflight time. Returns the exact explicit
/// path; never invents a parent/sibling fallback.
fn validate_agent_directory(directory: Option<&str>) -> Result<PathBuf, ProjectError> {
    let Some(trimmed) = directory.map(str::trim).filter(|path| !path.is_empty()) else {
        return Err(ProjectError::new(
            "agent-directory-missing",
            "该会话未提供可验证的工作目录，无法打开。",
        ));
    };
    let path = Path::new(trimmed);
    if !path.is_absolute() {
        return Err(ProjectError::new(
            "agent-directory-not-absolute",
            "工作目录不是可验证的绝对路径，无法打开。",
        ));
    }
    let metadata = fs::metadata(path).map_err(|error| {
        if error.kind() == std::io::ErrorKind::PermissionDenied {
            ProjectError::new(
                "agent-directory-permission-denied",
                "无权访问该工作目录，无法打开。",
            )
        } else {
            ProjectError::new(
                "agent-directory-unavailable",
                "工作目录不存在或当前不可访问，无法打开。",
            )
        }
    })?;
    if !metadata.is_dir() {
        return Err(ProjectError::new(
            "agent-directory-not-a-directory",
            "该路径不是目录，无法打开。",
        ));
    }
    fs::read_dir(path).map_err(|error| {
        if error.kind() == std::io::ErrorKind::PermissionDenied {
            ProjectError::new(
                "agent-directory-permission-denied",
                "无权访问该工作目录，无法打开。",
            )
        } else {
            ProjectError::new(
                "agent-directory-unavailable",
                "工作目录不存在或当前不可访问，无法打开。",
            )
        }
    })?;
    Ok(path.to_path_buf())
}

fn session_cli_plan_for_row(
    launchers: &ProviderLaunchers,
    session: &AgentSessionRow,
) -> Result<AgentLaunchPlan, ProjectError> {
    validate_external_session_id(&session.external_session_id)?;
    // A missing directory must not block resuming a session; the CLI still locates
    // the session by its stable id. When available, it becomes the process cwd.
    let directory = validate_agent_directory(session.working_directory.as_deref()).ok();
    launchers
        .session_cli_plan(&session.external_session_id, directory)
        .map_err(availability_error)
}

async fn load_session_with_provider(
    database: &Database,
    session_id: &str,
) -> Result<(AgentSessionRow, String), ProjectError> {
    let session_id = session_id.trim();
    let repository = AgentRepository::new(database.pool());
    let session = repository
        .get_session(session_id)
        .await
        .map_err(|_| db_error())?
        .ok_or_else(|| {
            ProjectError::new(
                "agent-session-not-found",
                "找不到这个 Agent 会话，可能索引已经改变；请刷新后重试。",
            )
        })?;
    let provider_key = repository
        .list_providers()
        .await
        .map_err(|_| db_error())?
        .into_iter()
        .find(|provider| provider.id == session.provider_id)
        .map(|provider| provider.provider_key)
        .ok_or_else(|| {
            ProjectError::new(
                "agent-provider-not-found",
                "找不到这个会话所属的 Provider，无法打开应用。",
            )
        })?;
    Ok((session, provider_key))
}

fn launch_agent(plan: &AgentLaunchPlan) -> Result<(), ProjectError> {
    let mut command = Command::new(&plan.executable);
    command.args(&plan.args);
    if let Some(directory) = &plan.current_dir {
        command.current_dir(directory);
    }
    if plan.new_console {
        // Interactive CLI sessions need a user-visible terminal. Never capture output.
        command
            .stdin(Stdio::inherit())
            .stdout(Stdio::inherit())
            .stderr(Stdio::inherit());
    } else {
        command
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NEW_CONSOLE for interactive CLI continuation; CREATE_NO_WINDOW for
        // desktop handoff. Nothing is forwarded through a shell.
        command.creation_flags(if plan.new_console {
            0x0000_0010
        } else {
            0x0800_0000
        });
    }
    command.spawn().map(|_| ()).map_err(|_| {
        ProjectError::new(
            "agent-open-failed",
            format!("无法启动 {}。请确认安装与权限后重试。", plan.provider_name),
        )
    })
}

/// Explicitly open the installed application for a Provider. No version/metadata
/// whitelist is consulted and no prompt or extra CLI flags are passed.
pub async fn open_agent_app(provider_key: &str) -> Result<(), ProjectError> {
    let launchers = launchers_for_key(provider_key).map_err(availability_error)?;
    let plan = launchers.default_app_plan().map_err(availability_error)?;
    launch_agent(&plan)
}

/// Explicitly open one stored session using its Provider's default method (desktop
/// when offered, otherwise CLI), unless the user chose `Some("desktop")` or
/// `Some("cli")` from the session drawer.
pub async fn open_agent_session(
    database: &Database,
    session_id: &str,
    method: Option<&str>,
) -> Result<(), ProjectError> {
    let (session, provider_key) = load_session_with_provider(database, session_id).await?;
    let launchers = launchers_for_key(&provider_key).map_err(availability_error)?;
    let requested = parse_open_method(method)?;
    let plan = match requested {
        RequestedOpenMethod::Default => match launchers.default_method() {
            Some(OpenMethod::Desktop) => launchers.desktop_app_plan(),
            Some(OpenMethod::Cli) => {
                return launch_agent(&session_cli_plan_for_row(&launchers, &session)?)
            }
            None => Err(launchers.app_availability()),
        },
        RequestedOpenMethod::Desktop => launchers.desktop_app_plan(),
        RequestedOpenMethod::Cli => {
            return launch_agent(&session_cli_plan_for_row(&launchers, &session)?)
        }
    }
    .map_err(availability_error)?;
    launch_agent(&plan)
}

/// Explicitly open the linked session's working directory in its Provider's default
/// app/CLI (desktop deep link for OpenCode, `codex app <dir>` for Codex, CLI cwd only
/// when the Provider has no desktop application).
pub async fn open_agent_session_directory(
    database: &Database,
    session_id: &str,
) -> Result<(), ProjectError> {
    let (session, provider_key) = load_session_with_provider(database, session_id).await?;
    let launchers = launchers_for_key(&provider_key).map_err(availability_error)?;
    let directory = validate_agent_directory(session.working_directory.as_deref())?;
    let plan = launchers
        .directory_plan(&directory)
        .map_err(availability_error)?;
    launch_agent(&plan)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::initialize_database;
    use tempfile::tempdir;

    async fn insert_session(
        database: &Database,
        id: &str,
        provider: &str,
        external: &str,
        working_directory: Option<&str>,
    ) {
        sqlx::query(
            "INSERT INTO agent_sessions \
             (id, provider_id, external_session_id, title, working_directory, status, \
              collected_at, created_at, updated_at) \
             VALUES (?, ?, ?, NULL, ?, 'UNKNOWN', 1000, 1000, 1000)",
        )
        .bind(id)
        .bind(provider)
        .bind(external)
        .bind(working_directory)
        .execute(database.pool())
        .await
        .unwrap();
    }

    fn codex_launchers() -> ProviderLaunchers {
        let codex = PathBuf::from(r"C:\Program Files\Codex\codex.exe");
        ProviderLaunchers {
            provider_name: "Codex",
            kind: ProviderLaunchKind::Codex,
            desktop_executable: Some(codex.clone()),
            cli_executable: Some(codex),
        }
    }

    fn opencode_launchers() -> ProviderLaunchers {
        ProviderLaunchers {
            provider_name: "OpenCode",
            kind: ProviderLaunchKind::OpenCode,
            desktop_executable: Some(PathBuf::from(r"C:\Program Files\OpenCode\OpenCode.exe")),
            cli_executable: Some(PathBuf::from(r"C:\Program Files\OpenCode\opencode-cli.exe")),
        }
    }

    fn claude_launchers() -> ProviderLaunchers {
        let claude = PathBuf::from(r"C:\Program Files\Claude\claude.exe");
        ProviderLaunchers {
            provider_name: "Claude Code",
            kind: ProviderLaunchKind::ClaudeCode,
            desktop_executable: None,
            cli_executable: Some(claude),
        }
    }

    fn dsh_launchers() -> ProviderLaunchers {
        ProviderLaunchers {
            provider_name: "DeepSeek Harness",
            kind: ProviderLaunchKind::Dsh,
            desktop_executable: Some(PathBuf::from(
                r"C:\Users\user\AppData\Local\Programs\DeepSeek Harness\DeepSeek Harness.exe",
            )),
            cli_executable: None,
        }
    }

    #[test]
    fn dsh_defaults_to_its_desktop_app_and_reports_unavailable_cli_and_directory_honestly() {
        let dsh = dsh_launchers();
        assert_eq!(dsh.default_method(), Some(OpenMethod::Desktop));
        let registered = launchers_for_key("dsh").expect("DSH is a registered Provider");
        assert_eq!(registered.default_method(), Some(OpenMethod::Desktop));
        assert!(dsh.desktop_availability().available);
        assert!(dsh.app_availability().available);
        let plan = dsh.default_app_plan().unwrap();
        assert_eq!(plan.executable, dsh.desktop_executable.clone().unwrap());
        assert!(plan.args.is_empty());
        assert!(!plan.new_console);

        let cli = dsh.cli_availability();
        assert!(!cli.available);
        assert_eq!(cli.code.as_deref(), Some("dsh-cli-desktop-managed"));
        assert!(dsh
            .session_cli_plan("session-00000000-0000-4000-8000-000000000000", None)
            .is_err());
        let directory = dsh.directory_plan(Path::new(r"C:\work\alpha")).unwrap_err();
        assert_eq!(
            directory.code.as_deref(),
            Some("agent-directory-unsupported")
        );

        // A missing desktop install stays the desktop default and never turns into CLI.
        let missing = ProviderLaunchers {
            desktop_executable: None,
            ..dsh_launchers()
        };
        assert_eq!(missing.default_method(), Some(OpenMethod::Desktop));
        assert_eq!(
            missing.app_availability().code.as_deref(),
            Some("desktop-app-not-found")
        );
        assert!(!missing.app_availability().available);
        assert!(!missing.cli_availability().available);
    }

    #[test]
    fn desktop_is_the_provider_default_and_cli_only_defaults_without_a_desktop_app() {
        // Codex: desktop app is the default, primary plan never opens a console.
        let codex = codex_launchers();
        assert_eq!(codex.default_method(), Some(OpenMethod::Desktop));
        let codex_default = codex.default_app_plan().unwrap();
        assert_eq!(
            codex_default.executable,
            codex.desktop_executable.clone().unwrap()
        );
        assert_eq!(codex_default.args, vec![OsString::from("app")]);
        assert!(!codex_default.new_console);

        // OpenCode: desktop app is the default, no console.
        let opencode = opencode_launchers();
        assert_eq!(opencode.default_method(), Some(OpenMethod::Desktop));
        let oc_default = opencode.default_app_plan().unwrap();
        assert_eq!(
            oc_default.executable,
            opencode.desktop_executable.clone().unwrap()
        );
        assert!(oc_default.args.is_empty());
        assert!(!oc_default.new_console);

        // Claude Code has no desktop application: its CLI is the default.
        let claude = claude_launchers();
        assert_eq!(claude.default_method(), Some(OpenMethod::Cli));
        let claude_default = claude.default_app_plan().unwrap();
        assert_eq!(
            claude_default.executable,
            claude.cli_executable.clone().unwrap()
        );
        assert!(claude_default.args.is_empty());
        assert!(claude_default.new_console);

        assert_eq!(
            claude.desktop_availability().code.as_deref(),
            Some("desktop-app-not-offered")
        );
        assert!(claude.app_availability().available);
    }

    #[test]
    fn desktop_missing_does_not_silently_fallback_to_cli_for_a_desktop_provider() {
        let opencode_without_desktop = ProviderLaunchers {
            provider_name: "OpenCode",
            kind: ProviderLaunchKind::OpenCode,
            desktop_executable: None,
            cli_executable: Some(PathBuf::from("opencode-cli.exe")),
        };
        assert_eq!(
            opencode_without_desktop.default_method(),
            Some(OpenMethod::Desktop)
        );
        assert!(!opencode_without_desktop.app_availability().available);
        assert_eq!(
            opencode_without_desktop.app_availability().code.as_deref(),
            Some("desktop-app-not-found")
        );
        assert!(!opencode_without_desktop.default_app_plan().is_ok());
        // CLI remains an explicit, separately reported channel.
        assert!(opencode_without_desktop.cli_availability().available);
    }

    #[test]
    fn every_provider_exposes_fixed_cli_resume_arguments_and_desktop_directory_planning() {
        let directory = PathBuf::from(r"C:\work\beta");

        let opencode = opencode_launchers();
        let oc_session = opencode
            .session_cli_plan("ses_dae881e5cffeCj536mIhMXfnlg", None)
            .unwrap();
        assert_eq!(
            oc_session.executable,
            opencode.cli_executable.clone().unwrap()
        );
        assert_eq!(
            oc_session.args,
            vec![
                OsString::from("--session"),
                OsString::from("ses_dae881e5cffeCj536mIhMXfnlg"),
            ]
        );
        assert!(oc_session.new_console);

        // Directory default for OpenCode is its desktop deep link, not a console.
        let oc_dir = opencode.directory_plan(&directory).unwrap();
        assert_eq!(
            oc_dir.executable,
            opencode.desktop_executable.clone().unwrap()
        );
        assert_eq!(
            oc_dir.args,
            vec![OsString::from(
                "opencode://open-project?directory=C%3A%5Cwork%5Cbeta"
            )]
        );
        assert!(!oc_dir.new_console);
        assert_eq!(oc_dir.current_dir, None);

        let claude = claude_launchers();
        let cl_session = claude
            .session_cli_plan("4d48d968-0def-4cf6-9dca-debc77ce0467", None)
            .unwrap();
        assert_eq!(
            cl_session.executable,
            claude.cli_executable.clone().unwrap()
        );
        assert_eq!(
            cl_session.args,
            vec![
                OsString::from("--resume"),
                OsString::from("4d48d968-0def-4cf6-9dca-debc77ce0467"),
            ]
        );
        assert!(cl_session.new_console);
        let cl_dir = claude.directory_plan(&directory).unwrap();
        assert_eq!(cl_dir.executable, claude.cli_executable.clone().unwrap());
        assert!(cl_dir.args.is_empty());
        assert!(cl_dir.new_console);
        assert_eq!(cl_dir.current_dir, Some(directory.clone()));

        let codex = codex_launchers();
        let codex_session = codex
            .session_cli_plan("11111111-1111-4111-8111-111111111111", None)
            .unwrap();
        assert_eq!(
            codex_session.args,
            vec![
                OsString::from("resume"),
                OsString::from("--all"),
                OsString::from("11111111-1111-4111-8111-111111111111"),
            ]
        );
        assert!(codex_session.new_console);
        let codex_dir = codex.directory_plan(&directory).unwrap();
        assert_eq!(
            codex_dir.args,
            vec![OsString::from("app"), directory.as_os_str().to_os_string()]
        );
        assert!(!codex_dir.new_console);
    }

    #[test]
    fn opencode_deep_link_encodes_the_directory_as_one_query_value() {
        let uri = opencode_project_deep_link(Path::new(r"C:\work\a b&c?#"));
        assert_eq!(
            uri,
            "opencode://open-project?directory=C%3A%5Cwork%5Ca%20b%26c%3F%23"
        );
        assert!(!uri.contains("prompt="));
        let unicode = opencode_project_deep_link(Path::new(r"C:\work\用户"));
        assert!(unicode.starts_with("opencode://open-project?directory=C%3A%5Cwork%5C"));
        assert!(unicode.is_ascii());
    }

    #[test]
    fn validation_rejects_unsafe_ids_and_bad_directories() {
        assert!(validate_external_session_id("11111111-1111-4111-8111-111111111111").is_ok());
        assert!(validate_external_session_id("ses_dae881e5cffeCj536mIhMXfnlg").is_ok());
        for bad in ["", "--help", "two words", "x\n", "x;y", &"a".repeat(129)] {
            assert_eq!(
                validate_external_session_id(bad).unwrap_err().code,
                "agent-session-id-invalid",
                "{bad:?}"
            );
        }
        let root = tempdir().unwrap();
        let directory = root.path().join("directory");
        fs::create_dir_all(&directory).unwrap();
        let file = root.path().join("file.txt");
        fs::write(&file, "file").unwrap();
        assert!(validate_agent_directory(directory.to_str()).is_ok());
        assert_eq!(
            validate_agent_directory(None).unwrap_err().code,
            "agent-directory-missing"
        );
        assert_eq!(
            validate_agent_directory(root.path().join("missing").to_str())
                .unwrap_err()
                .code,
            "agent-directory-unavailable"
        );
        assert_eq!(
            validate_agent_directory(file.to_str()).unwrap_err().code,
            "agent-directory-not-a-directory"
        );
        assert_eq!(
            validate_agent_directory(Some("relative/dir"))
                .unwrap_err()
                .code,
            "agent-directory-not-absolute"
        );
    }

    #[test]
    fn request_method_accepts_default_desktop_cli_and_rejects_unknown_values() {
        assert_eq!(
            parse_open_method(None).unwrap(),
            RequestedOpenMethod::Default
        );
        assert_eq!(
            parse_open_method(Some("default")).unwrap(),
            RequestedOpenMethod::Default
        );
        assert_eq!(
            parse_open_method(Some("desktop")).unwrap(),
            RequestedOpenMethod::Desktop
        );
        assert_eq!(
            parse_open_method(Some("cli")).unwrap(),
            RequestedOpenMethod::Cli
        );
        assert_eq!(
            parse_open_method(Some("browser")).unwrap_err().code,
            "agent-open-method-invalid"
        );
    }

    #[test]
    fn unknown_provider_has_no_launch_route() {
        let error = launchers_for_key("fourth_provider").unwrap_err();
        assert_eq!(error.code.as_deref(), Some("provider-open-unsupported"));
    }

    #[tokio::test]
    async fn readiness_exposes_both_methods_and_reports_default_and_unavailable_reasons() {
        let app_data = tempdir().unwrap();
        let database = initialize_database(app_data.path()).await.unwrap();
        let root = tempdir().unwrap();
        let valid = root.path().join("directory");
        fs::create_dir_all(&valid).unwrap();
        let file = root.path().join("file.txt");
        fs::write(&file, "file").unwrap();
        let valid = valid.to_string_lossy().into_owned();
        let file = file.to_string_lossy().into_owned();
        let missing = root.path().join("missing").to_string_lossy().into_owned();
        insert_session(
            &database,
            "s-ok",
            "codex",
            "11111111-1111-4111-8111-111111111111",
            Some(&valid),
        )
        .await;
        insert_session(&database, "s-bad-id", "codex", "--bad-option", Some(&valid)).await;
        insert_session(
            &database,
            "s-missing-dir",
            "codex",
            "22222222-2222-4222-8222-222222222222",
            Some(&missing),
        )
        .await;
        insert_session(
            &database,
            "s-no-dir",
            "codex",
            "33333333-3333-4333-8333-333333333333",
            None,
        )
        .await;
        insert_session(
            &database,
            "s-file-dir",
            "codex",
            "44444444-4444-4444-8444-444444444444",
            Some(&file),
        )
        .await;
        insert_session(
            &database,
            "s-dsh",
            "dsh",
            "session-99999999-9999-4999-8999-999999999999",
            Some(&valid),
        )
        .await;
        let repository = AgentRepository::new(database.pool());
        let rows = repository.list_sessions("codex").await.unwrap();
        let readiness = build_provider_open_readiness(Ok(&codex_launchers()), &rows);
        assert!(readiness.app.available);
        assert_eq!(readiness.default_method, Some(OpenMethod::Desktop));
        assert!(readiness.desktop.available);
        assert_eq!(readiness.sessions.len(), 5);
        let ok = &readiness.sessions["s-ok"];
        assert_eq!(ok.default_method, Some(OpenMethod::Desktop));
        assert!(ok.desktop.available);
        assert!(ok.cli.available);
        assert!(ok.directory.available);
        let bad_id = &readiness.sessions["s-bad-id"];
        // Primary desktop open does not need the session id; explicit CLI does.
        assert!(bad_id.desktop.available);
        assert!(!bad_id.cli.available);
        assert_eq!(bad_id.cli.code.as_deref(), Some("agent-session-id-invalid"));
        assert!(bad_id.directory.available);
        let missing_dir = &readiness.sessions["s-missing-dir"];
        assert!(missing_dir.desktop.available);
        assert!(missing_dir.cli.available);
        assert!(!missing_dir.directory.available);
        assert_eq!(
            missing_dir.directory.code.as_deref(),
            Some("agent-directory-unavailable")
        );
        assert_eq!(
            readiness.sessions["s-no-dir"].directory.code.as_deref(),
            Some("agent-directory-missing")
        );
        assert_eq!(
            readiness.sessions["s-file-dir"].directory.code.as_deref(),
            Some("agent-directory-not-a-directory")
        );

        // OpenCode without a desktop install: default stays desktop (reported unavailable),
        // while CLI remains independently available for the drawer's explicit choice.
        let opencode_without_desktop = ProviderLaunchers {
            provider_name: "OpenCode",
            kind: ProviderLaunchKind::OpenCode,
            desktop_executable: None,
            cli_executable: Some(PathBuf::from("opencode-cli.exe")),
        };
        let blocked = build_provider_open_readiness(Ok(&opencode_without_desktop), &rows);
        assert!(!blocked.app.available);
        assert_eq!(blocked.default_method, Some(OpenMethod::Desktop));
        assert_eq!(blocked.app.code.as_deref(), Some("desktop-app-not-found"));
        for session in blocked.sessions.values() {
            assert_eq!(session.default_method, Some(OpenMethod::Desktop));
            assert!(!session.desktop.available);
            assert!(!session.directory.available);
            assert_eq!(
                session.directory.code.as_deref(),
                Some("desktop-app-not-found")
            );
        }
        assert!(blocked.sessions["s-ok"].cli.available);
        assert_eq!(
            blocked.sessions["s-bad-id"].cli.code.as_deref(),
            Some("agent-session-id-invalid")
        );

        // Claude Code has no desktop app: CLI is default and desktop is reported as not offered.
        let claude = build_provider_open_readiness(Ok(&claude_launchers()), &rows);
        assert_eq!(claude.default_method, Some(OpenMethod::Cli));
        assert!(claude.app.available);
        assert!(!claude.desktop.available);
        assert_eq!(
            claude.desktop.code.as_deref(),
            Some("desktop-app-not-offered")
        );
        let claude_ok = &claude.sessions["s-ok"];
        assert_eq!(claude_ok.default_method, Some(OpenMethod::Cli));
        assert!(!claude_ok.desktop.available);
        assert!(claude_ok.cli.available);
        assert!(claude_ok.directory.available);

        let dsh_rows = repository.list_sessions("dsh").await.unwrap();
        let dsh_readiness = build_provider_open_readiness(Ok(&dsh_launchers()), &dsh_rows);
        assert_eq!(dsh_readiness.default_method, Some(OpenMethod::Desktop));
        assert!(dsh_readiness.app.available);
        assert!(dsh_readiness.desktop.available);
        let dsh_session = &dsh_readiness.sessions["s-dsh"];
        assert_eq!(dsh_session.default_method, Some(OpenMethod::Desktop));
        assert!(dsh_session.desktop.available);
        assert!(!dsh_session.cli.available);
        assert_eq!(
            dsh_session.cli.code.as_deref(),
            Some("dsh-cli-desktop-managed")
        );
        assert!(!dsh_session.directory.available);
        assert_eq!(
            dsh_session.directory.code.as_deref(),
            Some("agent-directory-unsupported")
        );

        let unavailable = OpenAvailability::unavailable(
            "provider-open-unsupported",
            "该 Provider 暂不支持从 DevDesk 启动。",
        );
        let unsupported = build_provider_open_readiness(Err(&unavailable), &rows);
        assert!(!unsupported.app.available);
        assert_eq!(unsupported.default_method, None);
        for session in unsupported.sessions.values() {
            assert_eq!(session.default_method, None);
            assert!(!session.desktop.available);
            assert!(!session.cli.available);
            assert!(!session.directory.available);
        }
    }

    #[tokio::test]
    async fn session_cli_plans_cover_all_providers_and_keep_internal_id_resolution() {
        let app_data = tempdir().unwrap();
        let database = initialize_database(app_data.path()).await.unwrap();
        let root = tempdir().unwrap();
        let valid = root.path().join("directory");
        fs::create_dir_all(&valid).unwrap();
        let valid_text = valid.to_string_lossy().into_owned();
        insert_session(
            &database,
            "s-codex",
            "codex",
            "11111111-1111-4111-8111-111111111111",
            Some(&valid_text),
        )
        .await;
        insert_session(
            &database,
            "s-opencode",
            "opencode",
            "ses_dae881e5cffeCj536mIhMXfnlg",
            Some(&valid_text),
        )
        .await;
        insert_session(
            &database,
            "s-claude",
            "claude_code",
            "4d48d968-0def-4cf6-9dca-debc77ce0467",
            Some(&valid_text),
        )
        .await;
        insert_session(
            &database,
            "s-bad-id",
            "opencode",
            "--bad-option",
            Some(&valid_text),
        )
        .await;

        let repository = AgentRepository::new(database.pool());
        let codex_row = repository.get_session("s-codex").await.unwrap().unwrap();
        let codex_plan = session_cli_plan_for_row(&codex_launchers(), &codex_row).unwrap();
        assert_eq!(
            codex_plan.args,
            vec![
                OsString::from("resume"),
                OsString::from("--all"),
                OsString::from("11111111-1111-4111-8111-111111111111"),
            ]
        );
        let opencode_row = repository.get_session("s-opencode").await.unwrap().unwrap();
        let opencode_plan = session_cli_plan_for_row(&opencode_launchers(), &opencode_row).unwrap();
        assert_eq!(
            opencode_plan.args,
            vec![
                OsString::from("--session"),
                OsString::from("ses_dae881e5cffeCj536mIhMXfnlg"),
            ]
        );
        assert_eq!(opencode_plan.current_dir, Some(valid.clone()));
        let claude_row = repository.get_session("s-claude").await.unwrap().unwrap();
        let claude_plan = session_cli_plan_for_row(&claude_launchers(), &claude_row).unwrap();
        assert_eq!(
            claude_plan.args,
            vec![
                OsString::from("--resume"),
                OsString::from("4d48d968-0def-4cf6-9dca-debc77ce0467"),
            ]
        );
        assert_eq!(claude_plan.current_dir, Some(valid.clone()));

        let invalid_row = repository.get_session("s-bad-id").await.unwrap().unwrap();
        let invalid = session_cli_plan_for_row(&opencode_launchers(), &invalid_row).unwrap_err();
        assert_eq!(invalid.code, "agent-session-id-invalid");

        // Each internal session id resolves to its own Provider via the database, and
        // an unknown internal id is rejected before any plan exists.
        for (session_id, expected) in [
            ("s-codex", "codex"),
            ("s-opencode", "opencode"),
            ("s-claude", "claude_code"),
        ] {
            let (_session, provider_key) = load_session_with_provider(&database, session_id)
                .await
                .unwrap();
            assert_eq!(provider_key, expected);
        }
        assert_eq!(
            load_session_with_provider(&database, "missing")
                .await
                .unwrap_err()
                .code,
            "agent-session-not-found"
        );
    }
}
