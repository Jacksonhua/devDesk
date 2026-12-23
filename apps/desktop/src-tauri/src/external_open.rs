//! Explicit, user-triggered Codex opening commands (ADR-0023).
//!
//! This is the only exception to DevDesk's no-agent-control boundary. It is deliberately
//! narrow: Codex only, validated installed version, validated internal session or
//! directory, fixed argument arrays, no shell, no prompt, no output capture and no DB
//! writes. Readiness checks never launch Codex; testable plan builders keep all tests off
//! the real process-spawn path.

use std::collections::BTreeMap;
use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde::Serialize;

use crate::agent_repository::AgentRepository;
use crate::agents::{AgentAdapter, AgentDetection, CodexAdapter, CODEX_PROVIDER_KEY};
use crate::database::Database;
use crate::domain::ProjectError;
use crate::sources::SourceHealthStatus;

pub const CODEX_OPEN_APP_LABEL: &str = "打开 Codex 应用";
pub const CODEX_OPEN_SESSION_LABEL: &str = "在 Codex 中打开会话";
pub const CODEX_OPEN_DIRECTORY_LABEL: &str = "用 Codex 打开目录";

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
pub struct CodexSessionOpenReadiness {
    pub session: OpenAvailability,
    pub directory: OpenAvailability,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexOpenReadiness {
    pub app: OpenAvailability,
    pub sessions: BTreeMap<String, CodexSessionOpenReadiness>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CodexInstallation {
    executable: PathBuf,
}

impl CodexInstallation {
    fn verified(adapter: &CodexAdapter) -> Result<Self, ProjectError> {
        let detection = adapter.detect();
        if let Some(error) = codex_detection_error(&detection) {
            return Err(error);
        }
        Ok(Self {
            executable: adapter.executable_path().to_path_buf(),
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CodexLaunchPlan {
    pub(crate) executable: PathBuf,
    pub(crate) args: Vec<OsString>,
    pub(crate) new_console: bool,
}

impl CodexLaunchPlan {
    fn app(installation: &CodexInstallation) -> Self {
        Self {
            executable: installation.executable.clone(),
            args: vec![OsString::from("app")],
            new_console: false,
        }
    }

    fn directory(installation: &CodexInstallation, directory: &Path) -> Self {
        Self {
            executable: installation.executable.clone(),
            args: vec!["app".into(), directory.as_os_str().to_os_string()],
            new_console: false,
        }
    }

    fn session(installation: &CodexInstallation, external_session_id: &str) -> Self {
        Self {
            executable: installation.executable.clone(),
            args: vec![
                OsString::from("resume"),
                OsString::from("--all"),
                OsString::from(external_session_id),
            ],
            new_console: true,
        }
    }
}

fn db_error() -> ProjectError {
    ProjectError::new(
        "database-error",
        "本地 Agent 会话数据读取失败，请刷新页面后重试。",
    )
}

fn codex_detection_error(detection: &AgentDetection) -> Option<ProjectError> {
    if detection.health == SourceHealthStatus::Available {
        return None;
    }
    let reason = detection.reason.as_ref();
    Some(ProjectError::new(
        reason.map_or("codex-open-unavailable", |reason| reason.code.as_str()),
        reason.map_or("Codex 当前不可用于打开。", |reason| {
            reason.message.as_str()
        }),
    ))
}

fn availability_from_detection(detection: &AgentDetection) -> OpenAvailability {
    match codex_detection_error(detection) {
        None => OpenAvailability::available(),
        Some(error) => OpenAvailability::unavailable(error.code, error.message),
    }
}

async fn codex_sessions(
    database: &Database,
) -> Result<Vec<crate::agent_repository::AgentSessionRow>, ProjectError> {
    let repository = AgentRepository::new(database.pool());
    let Some(provider) = repository
        .list_providers()
        .await
        .map_err(|_| db_error())?
        .into_iter()
        .find(|provider| provider.provider_key == CODEX_PROVIDER_KEY)
    else {
        return Ok(Vec::new());
    };
    repository
        .list_sessions(&provider.id)
        .await
        .map_err(|_| db_error())
}

async fn load_codex_session(
    database: &Database,
    session_id: &str,
) -> Result<crate::agent_repository::AgentSessionRow, ProjectError> {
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
    let provider = repository
        .list_providers()
        .await
        .map_err(|_| db_error())?
        .into_iter()
        .find(|provider| provider.id == session.provider_id);
    if provider.is_none_or(|provider| provider.provider_key != CODEX_PROVIDER_KEY) {
        return Err(ProjectError::new(
            "codex-open-not-codex-session",
            "只能从 DevDesk 打开来自 Codex 的会话。",
        ));
    }
    Ok(session)
}

/// Validate the stable Codex external session id before it becomes one argv element.
/// This prevents a stored/malicious id from being interpreted as an option or carrying
/// whitespace/control characters, without building any shell command line.
fn validate_codex_session_id(external_session_id: &str) -> Result<(), ProjectError> {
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
            "codex-session-id-invalid",
            "该 Codex 会话 ID 不符合已验证的参数格式，未启动 Codex。",
        ))
    }
}

/// Validate an explicit directory at click/preflight time. Returns the exact explicit
/// path to pass as one argument; never invents a parent/sibling fallback.
fn validate_codex_directory(directory: Option<&str>) -> Result<PathBuf, ProjectError> {
    let Some(trimmed) = directory.map(str::trim).filter(|path| !path.is_empty()) else {
        return Err(ProjectError::new(
            "codex-directory-missing",
            "该会话未提供可验证的工作目录，无法用 Codex 打开目录。",
        ));
    };
    let path = Path::new(trimmed);
    if !path.is_absolute() {
        return Err(ProjectError::new(
            "codex-directory-not-absolute",
            "工作目录不是可验证的绝对路径，无法用 Codex 打开。",
        ));
    }
    let metadata = fs::metadata(path).map_err(|error| {
        if error.kind() == std::io::ErrorKind::PermissionDenied {
            ProjectError::new(
                "codex-directory-permission-denied",
                "无权访问该工作目录，无法用 Codex 打开。",
            )
        } else {
            ProjectError::new(
                "codex-directory-unavailable",
                "工作目录不存在或当前不可访问，无法用 Codex 打开。",
            )
        }
    })?;
    if !metadata.is_dir() {
        return Err(ProjectError::new(
            "codex-directory-not-a-directory",
            "该路径不是目录，无法用 Codex 打开。",
        ));
    }
    fs::read_dir(path).map_err(|error| {
        if error.kind() == std::io::ErrorKind::PermissionDenied {
            ProjectError::new(
                "codex-directory-permission-denied",
                "无权访问该工作目录，无法用 Codex 打开。",
            )
        } else {
            ProjectError::new(
                "codex-directory-unavailable",
                "工作目录不存在或当前不可访问，无法用 Codex 打开。",
            )
        }
    })?;
    Ok(path.to_path_buf())
}

fn availability_for<T>(result: Result<T, ProjectError>) -> OpenAvailability {
    match result {
        Ok(_) => OpenAvailability::available(),
        Err(error) => OpenAvailability::unavailable(error.code, error.message),
    }
}

fn build_codex_open_readiness(
    detection: &AgentDetection,
    sessions: &[crate::agent_repository::AgentSessionRow],
) -> CodexOpenReadiness {
    let app = availability_from_detection(detection);
    let mut mapped = BTreeMap::new();
    for session in sessions {
        let (session_availability, directory_availability) = if app.available {
            (
                availability_for(validate_codex_session_id(&session.external_session_id)),
                availability_for(validate_codex_directory(
                    session.working_directory.as_deref(),
                )),
            )
        } else {
            (app.clone(), app.clone())
        };
        mapped.insert(
            session.id.clone(),
            CodexSessionOpenReadiness {
                session: session_availability,
                directory: directory_availability,
            },
        );
    }
    CodexOpenReadiness {
        app,
        sessions: mapped,
    }
}

/// Read-only preflight used by the Agents page. It runs Codex version detection, reads
/// stored Codex sessions and stats their explicit directories; it never launches Codex.
pub async fn codex_open_readiness(database: &Database) -> Result<CodexOpenReadiness, ProjectError> {
    let adapter = CodexAdapter::for_current_user();
    let detection = adapter.detect();
    let sessions = codex_sessions(database).await?;
    Ok(build_codex_open_readiness(&detection, &sessions))
}

pub(crate) fn prepare_open_codex_app(installation: &CodexInstallation) -> CodexLaunchPlan {
    CodexLaunchPlan::app(installation)
}

pub(crate) async fn prepare_open_codex_session(
    database: &Database,
    session_id: &str,
    installation: &CodexInstallation,
) -> Result<CodexLaunchPlan, ProjectError> {
    let session = load_codex_session(database, session_id).await?;
    validate_codex_session_id(&session.external_session_id)?;
    Ok(CodexLaunchPlan::session(
        installation,
        &session.external_session_id,
    ))
}

pub(crate) async fn prepare_open_codex_directory(
    database: &Database,
    session_id: &str,
    installation: &CodexInstallation,
) -> Result<CodexLaunchPlan, ProjectError> {
    let session = load_codex_session(database, session_id).await?;
    let directory = validate_codex_directory(session.working_directory.as_deref())?;
    Ok(CodexLaunchPlan::directory(installation, &directory))
}

fn launch_codex(plan: &CodexLaunchPlan) -> Result<(), ProjectError> {
    let mut command = Command::new(&plan.executable);
    command.args(&plan.args);
    if plan.new_console {
        // Interactive `codex resume` needs a user-visible terminal. Never capture output.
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
        // CREATE_NEW_CONSOLE for the interactive resume; CREATE_NO_WINDOW for the desktop
        // app handoff. Nothing else is forwarded to a shell.
        command.creation_flags(if plan.new_console {
            0x0000_0010
        } else {
            0x0800_0000
        });
    }
    command.spawn().map(drop).map_err(|_| {
        ProjectError::new(
            "codex-open-failed",
            "无法启动 Codex。请确认安装与权限后重试。",
        )
    })
}

pub async fn open_codex_app() -> Result<(), ProjectError> {
    let adapter = CodexAdapter::for_current_user();
    let installation = CodexInstallation::verified(&adapter)?;
    let plan = prepare_open_codex_app(&installation);
    launch_codex(&plan)
}

pub async fn open_codex_session(database: &Database, session_id: &str) -> Result<(), ProjectError> {
    let adapter = CodexAdapter::for_current_user();
    let installation = CodexInstallation::verified(&adapter)?;
    let plan = prepare_open_codex_session(database, session_id, &installation).await?;
    launch_codex(&plan)
}

pub async fn open_codex_directory(
    database: &Database,
    session_id: &str,
) -> Result<(), ProjectError> {
    let adapter = CodexAdapter::for_current_user();
    let installation = CodexInstallation::verified(&adapter)?;
    let plan = prepare_open_codex_directory(database, session_id, &installation).await?;
    launch_codex(&plan)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::initialize_database;
    use crate::sources::SourceReason;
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

    fn available_detection() -> AgentDetection {
        AgentDetection {
            health: SourceHealthStatus::Available,
            reason: None,
            version: Some("0.180.0-alpha.5".to_string()),
        }
    }

    #[test]
    fn launch_plans_pass_only_fixed_arguments_without_a_shell() {
        let installation = CodexInstallation {
            executable: PathBuf::from(r"C:\Program Files\Codex\codex.exe"),
        };
        let directory = PathBuf::from(r"C:\work\alpha");
        let app = prepare_open_codex_app(&installation);
        assert_eq!(app.executable, installation.executable);
        assert_eq!(app.args, vec![OsString::from("app")]);
        assert!(!app.new_console);

        let directory_plan = CodexLaunchPlan::directory(&installation, &directory);
        assert_eq!(
            directory_plan.args,
            vec![OsString::from("app"), directory.as_os_str().to_os_string()]
        );
        assert!(!directory_plan.new_console);

        let session_id = "11111111-1111-4111-8111-111111111111";
        let session_plan = CodexLaunchPlan::session(&installation, session_id);
        assert_eq!(
            session_plan.args,
            vec![
                OsString::from("resume"),
                OsString::from("--all"),
                OsString::from(session_id),
            ]
        );
        assert!(session_plan.new_console);
        for arg in &session_plan.args {
            let arg = arg.to_string_lossy();
            assert_ne!(arg, "--dangerously-bypass-approvals-and-sandbox");
            assert!(!arg.starts_with("-m"));
            assert!(!arg.contains('\n'));
        }
    }

    #[test]
    fn validation_rejects_unsafe_ids_missing_and_non_directory_paths() {
        assert!(validate_codex_session_id("11111111-1111-4111-8111-111111111111").is_ok());
        assert_eq!(
            validate_codex_session_id("--help").unwrap_err().code,
            "codex-session-id-invalid"
        );
        assert_eq!(
            validate_codex_session_id("two words").unwrap_err().code,
            "codex-session-id-invalid"
        );
        let root = tempdir().unwrap();
        let directory = root.path().join("directory");
        fs::create_dir_all(&directory).unwrap();
        let file = root.path().join("file.txt");
        fs::write(&file, "file").unwrap();
        assert!(validate_codex_directory(directory.to_str()).is_ok());
        assert_eq!(
            validate_codex_directory(None).unwrap_err().code,
            "codex-directory-missing"
        );
        assert_eq!(
            validate_codex_directory(root.path().join("missing").to_str())
                .unwrap_err()
                .code,
            "codex-directory-unavailable"
        );
        assert_eq!(
            validate_codex_directory(file.to_str()).unwrap_err().code,
            "codex-directory-not-a-directory"
        );
        assert_eq!(
            validate_codex_directory(Some("relative/dir"))
                .unwrap_err()
                .code,
            "codex-directory-not-absolute"
        );
    }

    #[tokio::test]
    async fn readiness_reports_available_and_disabled_targets_without_launching_codex() {
        let app_data = tempdir().unwrap();
        let database = initialize_database(app_data.path()).await.unwrap();
        let root = tempdir().unwrap();
        let valid = root.path().join("directory");
        fs::create_dir_all(&valid).unwrap();
        let file = root.path().join("file.txt");
        fs::write(&file, "file").unwrap();
        let missing = root.path().join("missing");
        let valid = valid.to_string_lossy().into_owned();
        let file = file.to_string_lossy().into_owned();
        let missing = missing.to_string_lossy().into_owned();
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
        let readiness = build_codex_open_readiness(&available_detection(), &rows);
        assert!(readiness.app.available);
        assert_eq!(readiness.sessions.len(), 5);
        let ok = &readiness.sessions["s-ok"];
        assert!(ok.session.available);
        assert!(ok.directory.available);
        let bad_id = &readiness.sessions["s-bad-id"];
        assert!(!bad_id.session.available);
        assert_eq!(
            bad_id.session.code.as_deref(),
            Some("codex-session-id-invalid")
        );
        assert!(bad_id.directory.available);
        let missing_dir = &readiness.sessions["s-missing-dir"];
        assert!(missing_dir.session.available);
        assert!(!missing_dir.directory.available);
        assert_eq!(
            missing_dir.directory.code.as_deref(),
            Some("codex-directory-unavailable")
        );
        assert_eq!(
            readiness.sessions["s-no-dir"].directory.code.as_deref(),
            Some("codex-directory-missing")
        );
        assert_eq!(
            readiness.sessions["s-file-dir"].directory.code.as_deref(),
            Some("codex-directory-not-a-directory")
        );

        let unsupported = AgentDetection {
            health: SourceHealthStatus::Unsupported,
            reason: Some(SourceReason::new(
                "codex-version-unsupported",
                "Codex CLI 版本尚未通过验证。",
            )),
            version: Some("9.9.9".to_string()),
        };
        let blocked = build_codex_open_readiness(&unsupported, &rows);
        assert!(!blocked.app.available);
        assert_eq!(
            blocked.app.code.as_deref(),
            Some("codex-version-unsupported")
        );
        for session in blocked.sessions.values() {
            assert!(!session.session.available);
            assert!(!session.directory.available);
            assert_eq!(
                session.session.code.as_deref(),
                Some("codex-version-unsupported")
            );
        }
    }

    #[tokio::test]
    async fn prepare_commands_validate_session_identity_provider_and_directory() {
        let app_data = tempdir().unwrap();
        let database = initialize_database(app_data.path()).await.unwrap();
        let root = tempdir().unwrap();
        let valid = root.path().join("directory");
        fs::create_dir_all(&valid).unwrap();
        let valid_text = valid.to_string_lossy().into_owned();
        let missing_text = root.path().join("missing").to_string_lossy().into_owned();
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
            "s-bad-id",
            "codex",
            "--bad-option",
            Some(&valid_text),
        )
        .await;
        insert_session(
            &database,
            "s-missing",
            "codex",
            "22222222-2222-4222-8222-222222222222",
            Some(&missing_text),
        )
        .await;
        insert_session(
            &database,
            "s-opencode",
            "opencode",
            "33333333-3333-4333-8333-333333333333",
            Some(&valid_text),
        )
        .await;
        let installation = CodexInstallation {
            executable: PathBuf::from(r"C:\Program Files\Codex\codex.exe"),
        };
        let session_plan = prepare_open_codex_session(&database, "s-codex", &installation)
            .await
            .unwrap();
        assert_eq!(
            session_plan.args,
            vec![
                OsString::from("resume"),
                OsString::from("--all"),
                OsString::from("11111111-1111-4111-8111-111111111111"),
            ]
        );
        let directory_plan = prepare_open_codex_directory(&database, "s-codex", &installation)
            .await
            .unwrap();
        assert_eq!(
            directory_plan.args,
            vec![
                OsString::from("app"),
                PathBuf::from(&valid_text).into_os_string(),
            ]
        );
        let directory_for_bad_session_id =
            prepare_open_codex_directory(&database, "s-bad-id", &installation)
                .await
                .unwrap();
        assert_eq!(
            directory_for_bad_session_id.args,
            vec![
                OsString::from("app"),
                PathBuf::from(&valid_text).into_os_string()
            ]
        );
        assert_eq!(
            prepare_open_codex_session(&database, "s-bad-id", &installation)
                .await
                .unwrap_err()
                .code,
            "codex-session-id-invalid"
        );
        assert_eq!(
            prepare_open_codex_session(&database, "missing", &installation)
                .await
                .unwrap_err()
                .code,
            "agent-session-not-found"
        );
        assert_eq!(
            prepare_open_codex_session(&database, "s-opencode", &installation)
                .await
                .unwrap_err()
                .code,
            "codex-open-not-codex-session"
        );
        assert_eq!(
            prepare_open_codex_directory(&database, "s-missing", &installation)
                .await
                .unwrap_err()
                .code,
            "codex-directory-unavailable"
        );
        let row = AgentRepository::new(database.pool())
            .get_session("s-missing")
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            row.working_directory.as_deref(),
            Some(missing_text.as_str())
        );
        assert_eq!(row.updated_at, 1000);
    }
}
