//! Explicit, user-triggered application opening.
//!
//! Opening is a handoff, not agent control: the user clicks an app/session/workspace
//! action, the backend resolves the installed application for that Provider, builds a
//! fixed argv array (no shell, no prompt, no output capture), spawns it and drops the
//! handle. Spawn success only means the OS accepted the process. No database rows,
//! Activity, Source snapshots or external Agent data are written here.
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

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionOpenReadiness {
    pub session: OpenAvailability,
    pub directory: OpenAvailability,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderOpenReadiness {
    pub app: OpenAvailability,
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
}

/// Resolved launch targets for one installed Provider. `app_executable` may differ
/// from `cli_executable` (OpenCode opens its desktop window for “打开应用” while
/// session/workspace entry points use the CLI).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ProviderLaunchers {
    provider_name: &'static str,
    kind: ProviderLaunchKind,
    app_executable: PathBuf,
    cli_executable: PathBuf,
    app_new_console: bool,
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
    fn app_plan(&self) -> AgentLaunchPlan {
        let args = match self.kind {
            ProviderLaunchKind::Codex => vec![OsString::from("app")],
            ProviderLaunchKind::OpenCode | ProviderLaunchKind::ClaudeCode => Vec::new(),
        };
        AgentLaunchPlan {
            provider_name: self.provider_name,
            executable: self.app_executable.clone(),
            args,
            new_console: self.app_new_console,
            current_dir: None,
        }
    }

    fn session_plan(
        &self,
        external_session_id: &str,
        directory: Option<PathBuf>,
    ) -> AgentLaunchPlan {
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
        };
        AgentLaunchPlan {
            provider_name: self.provider_name,
            executable: self.cli_executable.clone(),
            args,
            // All three CLIs continue an interactive session in a terminal.
            new_console: true,
            current_dir: directory,
        }
    }

    fn directory_plan(&self, directory: &Path) -> AgentLaunchPlan {
        match self.kind {
            ProviderLaunchKind::Codex => AgentLaunchPlan {
                provider_name: self.provider_name,
                executable: self.app_executable.clone(),
                args: vec![OsString::from("app"), directory.as_os_str().to_os_string()],
                new_console: false,
                current_dir: None,
            },
            ProviderLaunchKind::OpenCode | ProviderLaunchKind::ClaudeCode => AgentLaunchPlan {
                provider_name: self.provider_name,
                executable: self.cli_executable.clone(),
                args: Vec::new(),
                new_console: true,
                current_dir: Some(directory.to_path_buf()),
            },
        }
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

/// Resolve the installed app targets for a Provider. Unknown Providers fail closed
/// with a capability reason instead of inventing a shell command.
fn launchers_for_key(provider_key: &str) -> Result<ProviderLaunchers, OpenAvailability> {
    match provider_key {
        CODEX_PROVIDER_KEY => {
            let adapter = crate::agents::CodexAdapter::for_current_user();
            let executable = adapter.executable_path().to_path_buf();
            if !executable.is_file() {
                return Err(OpenAvailability::unavailable(
                    "agent-app-not-found",
                    "未找到已安装的 Codex 应用，无法打开。",
                ));
            }
            Ok(ProviderLaunchers {
                provider_name: "Codex",
                kind: ProviderLaunchKind::Codex,
                app_executable: executable.clone(),
                cli_executable: executable,
                app_new_console: false,
            })
        }
        OPENCODE_PROVIDER_KEY => {
            let adapter = OpenCodeAdapter::for_current_user();
            let cli = adapter.executable_path().to_path_buf();
            if !cli.is_file() {
                return Err(OpenAvailability::unavailable(
                    "agent-app-not-found",
                    "未找到已安装的 OpenCode 应用，无法打开。",
                ));
            }
            let (app_executable, app_new_console) =
                match crate::opencode::find_opencode_desktop_executable() {
                    Some(desktop) => (desktop, false),
                    None => (cli.clone(), true),
                };
            Ok(ProviderLaunchers {
                provider_name: "OpenCode",
                kind: ProviderLaunchKind::OpenCode,
                app_executable,
                cli_executable: cli,
                app_new_console,
            })
        }
        CLAUDE_PROVIDER_KEY => {
            let adapter = ClaudeCodeAdapter::for_current_user();
            let executable = adapter.executable_path().to_path_buf();
            if !executable.is_file() {
                return Err(OpenAvailability::unavailable(
                    "agent-app-not-found",
                    "未找到已安装的 Claude Code 应用，无法打开。",
                ));
            }
            Ok(ProviderLaunchers {
                provider_name: "Claude Code",
                kind: ProviderLaunchKind::ClaudeCode,
                app_executable: executable.clone(),
                cli_executable: executable,
                app_new_console: true,
            })
        }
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
        Ok(_launchers) => {
            for session in sessions {
                mapped.insert(
                    session.id.clone(),
                    SessionOpenReadiness {
                        session: availability_for(validate_external_session_id(
                            &session.external_session_id,
                        )),
                        directory: availability_for(validate_agent_directory(
                            session.working_directory.as_deref(),
                        )),
                    },
                );
            }
            ProviderOpenReadiness {
                app: OpenAvailability::available(),
                sessions: mapped,
            }
        }
        Err(unavailable) => {
            for session in sessions {
                mapped.insert(
                    session.id.clone(),
                    SessionOpenReadiness {
                        session: unavailable.clone(),
                        directory: unavailable.clone(),
                    },
                );
            }
            ProviderOpenReadiness {
                app: unavailable.clone(),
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

fn session_plan_for_row(
    launchers: &ProviderLaunchers,
    session: &AgentSessionRow,
) -> Result<AgentLaunchPlan, ProjectError> {
    validate_external_session_id(&session.external_session_id)?;
    // A missing directory must not block resuming a session; the CLI still locates
    // the session by its stable id. When available, it becomes the process cwd.
    let directory = validate_agent_directory(session.working_directory.as_deref()).ok();
    Ok(launchers.session_plan(&session.external_session_id, directory))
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
    launch_agent(&launchers.app_plan())
}

/// Explicitly open one stored session in its Provider's app/CLI.
pub async fn open_agent_session(database: &Database, session_id: &str) -> Result<(), ProjectError> {
    let (session, provider_key) = load_session_with_provider(database, session_id).await?;
    let launchers = launchers_for_key(&provider_key).map_err(availability_error)?;
    let plan = session_plan_for_row(&launchers, &session)?;
    launch_agent(&plan)
}

/// Explicitly open the linked session's working directory in its Provider's app/CLI.
pub async fn open_agent_session_directory(
    database: &Database,
    session_id: &str,
) -> Result<(), ProjectError> {
    let (session, provider_key) = load_session_with_provider(database, session_id).await?;
    let launchers = launchers_for_key(&provider_key).map_err(availability_error)?;
    let directory = validate_agent_directory(session.working_directory.as_deref())?;
    launch_agent(&launchers.directory_plan(&directory))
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
        ProviderLaunchers {
            provider_name: "Codex",
            kind: ProviderLaunchKind::Codex,
            app_executable: PathBuf::from(r"C:\Program Files\Codex\codex.exe"),
            cli_executable: PathBuf::from(r"C:\Program Files\Codex\codex.exe"),
            app_new_console: false,
        }
    }

    fn opencode_launchers() -> ProviderLaunchers {
        ProviderLaunchers {
            provider_name: "OpenCode",
            kind: ProviderLaunchKind::OpenCode,
            app_executable: PathBuf::from(r"C:\Program Files\OpenCode\OpenCode.exe"),
            cli_executable: PathBuf::from(r"C:\Program Files\OpenCode\opencode-cli.exe"),
            app_new_console: false,
        }
    }

    fn claude_launchers() -> ProviderLaunchers {
        ProviderLaunchers {
            provider_name: "Claude Code",
            kind: ProviderLaunchKind::ClaudeCode,
            app_executable: PathBuf::from(r"C:\Program Files\Claude\claude.exe"),
            cli_executable: PathBuf::from(r"C:\Program Files\Claude\claude.exe"),
            app_new_console: true,
        }
    }

    #[test]
    fn codex_plans_use_app_and_resume_arguments_without_a_version_gate() {
        let launchers = codex_launchers();
        let directory = PathBuf::from(r"C:\work\alpha");

        let app = launchers.app_plan();
        assert_eq!(app.executable, launchers.app_executable);
        assert_eq!(app.args, vec![OsString::from("app")]);
        assert!(!app.new_console);
        assert_eq!(app.current_dir, None);

        let directory_plan = launchers.directory_plan(&directory);
        assert_eq!(
            directory_plan.args,
            vec![OsString::from("app"), directory.as_os_str().to_os_string()]
        );
        assert!(!directory_plan.new_console);
        assert_eq!(directory_plan.current_dir, None);

        let session_id = "11111111-1111-4111-8111-111111111111";
        let session_plan = launchers.session_plan(session_id, Some(directory.clone()));
        assert_eq!(
            session_plan.args,
            vec![
                OsString::from("resume"),
                OsString::from("--all"),
                OsString::from(session_id),
            ]
        );
        assert!(session_plan.new_console);
        assert_eq!(session_plan.current_dir, Some(directory));
        for arg in &session_plan.args {
            let arg = arg.to_string_lossy();
            assert_ne!(arg, "--dangerously-bypass-approvals-and-sandbox");
            assert!(!arg.starts_with("-m"));
            assert!(!arg.contains('\n'));
        }
    }

    #[test]
    fn opencode_and_claude_have_explicit_app_session_and_directory_plans() {
        let directory = PathBuf::from(r"C:\work\beta");

        let opencode = opencode_launchers();
        let oc_app = opencode.app_plan();
        assert_eq!(oc_app.executable, opencode.app_executable);
        assert!(oc_app.args.is_empty());
        assert!(!oc_app.new_console);
        let oc_session = opencode.session_plan("ses_dae881e5cffeCj536mIhMXfnlg", None);
        assert_eq!(oc_session.executable, opencode.cli_executable);
        assert_eq!(
            oc_session.args,
            vec![
                OsString::from("--session"),
                OsString::from("ses_dae881e5cffeCj536mIhMXfnlg"),
            ]
        );
        assert!(oc_session.new_console);
        let oc_dir = opencode.directory_plan(&directory);
        assert!(oc_dir.args.is_empty());
        assert!(oc_dir.new_console);
        assert_eq!(oc_dir.current_dir, Some(directory.clone()));

        let claude = claude_launchers();
        let cl_app = claude.app_plan();
        assert_eq!(cl_app.executable, claude.app_executable);
        assert!(cl_app.args.is_empty());
        assert!(cl_app.new_console);
        let cl_session = claude.session_plan("4d48d968-0def-4cf6-9dca-debc77ce0467", None);
        assert_eq!(cl_session.executable, claude.cli_executable);
        assert_eq!(
            cl_session.args,
            vec![
                OsString::from("--resume"),
                OsString::from("4d48d968-0def-4cf6-9dca-debc77ce0467"),
            ]
        );
        assert!(cl_session.new_console);
        let cl_dir = claude.directory_plan(&directory);
        assert!(cl_dir.args.is_empty());
        assert!(cl_dir.new_console);
        assert_eq!(cl_dir.current_dir, Some(directory));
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
    fn unknown_provider_has_no_launch_route() {
        let error = launchers_for_key("fourth_provider").unwrap_err();
        assert_eq!(error.code.as_deref(), Some("provider-open-unsupported"));
    }

    #[tokio::test]
    async fn readiness_maps_available_and_unavailable_providers_without_launching() {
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
        let repository = AgentRepository::new(database.pool());
        let rows = repository.list_sessions("codex").await.unwrap();
        let readiness = build_provider_open_readiness(Ok(&codex_launchers()), &rows);
        assert!(readiness.app.available);
        assert_eq!(readiness.sessions.len(), 5);
        let ok = &readiness.sessions["s-ok"];
        assert!(ok.session.available);
        assert!(ok.directory.available);
        let bad_id = &readiness.sessions["s-bad-id"];
        assert!(!bad_id.session.available);
        assert_eq!(
            bad_id.session.code.as_deref(),
            Some("agent-session-id-invalid")
        );
        assert!(bad_id.directory.available);
        let missing_dir = &readiness.sessions["s-missing-dir"];
        assert!(missing_dir.session.available);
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

        let unavailable =
            OpenAvailability::unavailable("agent-app-not-found", "未找到已安装的应用，无法打开。");
        let blocked = build_provider_open_readiness(Err(&unavailable), &rows);
        assert!(!blocked.app.available);
        assert_eq!(blocked.app.code.as_deref(), Some("agent-app-not-found"));
        for session in blocked.sessions.values() {
            assert!(!session.session.available);
            assert!(!session.directory.available);
            assert_eq!(session.session.code.as_deref(), Some("agent-app-not-found"));
        }
    }

    #[tokio::test]
    async fn session_plans_cover_all_providers_and_keep_internal_id_resolution() {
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
        let codex_plan = session_plan_for_row(&codex_launchers(), &codex_row).unwrap();
        assert_eq!(
            codex_plan.args,
            vec![
                OsString::from("resume"),
                OsString::from("--all"),
                OsString::from("11111111-1111-4111-8111-111111111111"),
            ]
        );
        let opencode_row = repository.get_session("s-opencode").await.unwrap().unwrap();
        let opencode_plan = session_plan_for_row(&opencode_launchers(), &opencode_row).unwrap();
        assert_eq!(
            opencode_plan.args,
            vec![
                OsString::from("--session"),
                OsString::from("ses_dae881e5cffeCj536mIhMXfnlg"),
            ]
        );
        assert_eq!(opencode_plan.current_dir, Some(valid.clone()));
        let claude_row = repository.get_session("s-claude").await.unwrap().unwrap();
        let claude_plan = session_plan_for_row(&claude_launchers(), &claude_row).unwrap();
        assert_eq!(
            claude_plan.args,
            vec![
                OsString::from("--resume"),
                OsString::from("4d48d968-0def-4cf6-9dca-debc77ce0467"),
            ]
        );
        assert_eq!(claude_plan.current_dir, Some(valid.clone()));

        let invalid_row = repository.get_session("s-bad-id").await.unwrap().unwrap();
        let invalid = session_plan_for_row(&opencode_launchers(), &invalid_row).unwrap_err();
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
