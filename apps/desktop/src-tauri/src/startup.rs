//! Database startup orchestration: structured logs first, then database open + migrations.
//!
//! This module is the app-layer entry point used by both Tauri's `setup` hook and the
//! integration tests. A real database failure always produces `StartupStatus::Failed`
//! (never a database handle, never a ready state), a redacted diagnostic preview, and a
//! log record that exists even when the database could not be opened at all.

use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::application::unix_time_ms;
use crate::database::{self, Database, DatabaseInitPhase};
use crate::logging::{self, format_utc_timestamp, sanitize_text, Logger, APP_DATA_PLACEHOLDER};

#[derive(Debug, Clone)]
pub struct StartupPaths {
    pub app_data_root: PathBuf,
    pub log_dir: PathBuf,
    pub app_version: String,
}

impl StartupPaths {
    pub fn new(app_data_root: PathBuf, log_dir: PathBuf, app_version: impl Into<String>) -> Self {
        Self {
            app_data_root,
            log_dir,
            app_version: app_version.into(),
        }
    }
}

// `Failed` carries the full redacted recovery report while `Ready` is a unit variant. The
// status is cloned rarely (startup/retry/IPC reads); keeping the failure inline preserves a
// simple serialized contract and ergonomic construction in tests.
#[allow(clippy::large_enum_variant)]
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(tag = "state", rename_all = "lowercase")]
pub enum StartupStatus {
    Ready,
    Failed { failure: StartupFailure },
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StartupFailure {
    /// Stable classification used by the UI and support: `permission-denied`,
    /// `disk-full`, `database-locked`, `corrupt-database`, `data-directory-unavailable`,
    /// `database-open-failed`, or `migration-failed`.
    pub code: String,
    /// `directory`, `open` or `migrate`.
    pub stage: String,
    pub title: String,
    pub summary: String,
    /// Redacted technical reason (paths replaced by placeholders, credential shapes scrubbed).
    pub reason: String,
    pub advice: Vec<String>,
    /// Copyable, redacted multi-line diagnostic text. Built from the same sanitized values
    /// that are logged; it never contains a real local path, credential or Agent content.
    pub diagnostic: String,
    /// `<APP_LOG>/devdesk.log` or an explicit "unavailable" placeholder.
    pub log_location: String,
    pub occurred_at: i64,
    pub app_version: String,
}

pub struct StartupOutcome {
    pub database: Option<Database>,
    pub status: StartupStatus,
    /// The same logger used for startup records. Kept alive in `AppState` so later
    /// project scan/confirm operations can append structured, redacted context.
    pub logger: Logger,
}

/// Human-readable recovery plan for a database initialization failure.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecoveryPlan {
    pub code: &'static str,
    pub title: &'static str,
    pub summary: &'static str,
    pub advice: &'static [&'static str],
}

const ADVICE_PERMISSION_DENIED: &[&str] = &[
    "完全退出 DevDesk，并关闭可能占用数据目录的程序（包括备份或同步工具）。",
    "确认当前 Windows 用户对 %APPDATA%\\com.devdesk.desktop 具有读写权限；不要用“以管理员身份运行”来掩盖权限问题。",
    "检查安全软件的隔离记录；修复权限后回到此页点击“重试初始化”。",
];

const ADVICE_DISK_FULL: &[&str] = &[
    "释放系统盘（或 %APPDATA% 所在磁盘）的可用空间，至少保留数百 MB 供 SQLite 与 WAL 文件使用。",
    "不要删除 devdesk.db、devdesk.db-wal 或 devdesk.db-shm 来腾空间；它们可能包含唯一的数据副本。",
    "释放空间后点击“重试初始化”。",
];

const ADVICE_DATABASE_LOCKED: &[&str] = &[
    "检查任务管理器中是否有其他 DevDesk 进程，完全退出后点击“重试初始化”。",
    "暂停可能正在读取数据库文件的备份、同步或安全扫描工具。",
    "如果问题持续，复制诊断详情并在保留数据目录备份的前提下反馈。",
];

const ADVICE_CORRUPT_DATABASE: &[&str] = &[
    "先不要删除或重建数据库。将 %APPDATA%\\com.devdesk.desktop\\data 整个目录（包括 devdesk.db-wal 与 devdesk.db-shm）复制到安全位置备份。",
    "如需恢复，请使用你已有的一致性备份替换；只在备份完成后才考虑重命名损坏文件。",
    "复制诊断详情与本地日志，在保留备份的前提下反馈；DevDesk 不会自动清除历史数据。",
];

const ADVICE_MIGRATION_FAILED: &[&str] = &[
    "完全退出 DevDesk，先将 %APPDATA%\\com.devdesk.desktop\\data 整个目录复制到安全位置。",
    "确认你安装的是较新或与数据匹配的 DevDesk 版本；不要用旧版本打开较新数据库，也不要删除 migration 记录来绕过错误。",
    "保留备份与诊断详情并反馈；修复后回到此页点击“重试初始化”。",
];

const ADVICE_DATA_DIRECTORY_UNAVAILABLE: &[&str] = &[
    "退出 DevDesk，检查 %APPDATA%\\com.devdesk.desktop 下的 data 是否为普通目录，且没有被同名文件占用。",
    "不要删除已有的 devdesk.db 及其 -wal/-shm 文件；先备份整个 data 目录。",
    "修复路径后点击“重试初始化”。",
];

const ADVICE_DATABASE_OPEN_FAILED: &[&str] = &[
    "完全退出 DevDesk 后重试；若仍失败，检查 %APPDATA%\\com.devdesk.desktop\\data 是否存在且可读写。",
    "检查安全软件或同步工具是否锁定了 devdesk.db；在改动前先备份整个 data 目录。",
    "复制脱敏诊断详情与本地日志以便定位。",
];

/// Classifies a raw SQLite / IO reason into a stable recovery plan. The raw reason is used
/// only for matching here; callers sanitize it before it is logged or shown.
pub fn recovery_for(stage: DatabaseInitPhase, reason: &str) -> RecoveryPlan {
    let reason = reason.to_ascii_lowercase();
    let contains_any = |needles: &[&str]| needles.iter().any(|needle| reason.contains(needle));

    if contains_any(&[
        "permission denied",
        "access is denied",
        "access denied",
        "os error 5",
        "readonly database",
        "read-only database",
    ]) {
        return RecoveryPlan {
            code: "permission-denied",
            title: "没有权限访问本地数据",
            summary: "DevDesk 无法访问本机的应用数据位置（权限被拒绝）。",
            advice: ADVICE_PERMISSION_DENIED,
        };
    }
    if contains_any(&[
        "disk full",
        "database or disk is full",
        "os error 112",
        "no space left",
    ]) {
        return RecoveryPlan {
            code: "disk-full",
            title: "磁盘空间不足",
            summary: "磁盘空间不足，SQLite 无法继续打开或迁移数据库。",
            advice: ADVICE_DISK_FULL,
        };
    }
    if contains_any(&[
        "database is locked",
        "database is busy",
        "database table is locked",
        "sqlite_busy",
    ]) {
        return RecoveryPlan {
            code: "database-locked",
            title: "本地数据库正被占用",
            summary: "另一个进程正在占用本地数据库，DevDesk 这次无法取得访问权。",
            advice: ADVICE_DATABASE_LOCKED,
        };
    }
    if contains_any(&[
        "file is not a database",
        "database disk image is malformed",
        "not a database",
        "file is encrypted",
    ]) {
        return RecoveryPlan {
            code: "corrupt-database",
            title: "本地数据库文件无法读取",
            summary: "数据文件存在，但它不是可读取的 SQLite 数据库，或已经损坏。",
            advice: ADVICE_CORRUPT_DATABASE,
        };
    }

    match stage {
        DatabaseInitPhase::Directory => RecoveryPlan {
            code: "data-directory-unavailable",
            title: "数据目录不可用",
            summary: "DevDesk 无法创建或访问 %APPDATA%\\com.devdesk.desktop\\data 数据目录。",
            advice: ADVICE_DATA_DIRECTORY_UNAVAILABLE,
        },
        DatabaseInitPhase::Open => RecoveryPlan {
            code: "database-open-failed",
            title: "无法打开本地数据库",
            summary: "SQLite 连接没有成功建立，本地数据库未能打开。",
            advice: ADVICE_DATABASE_OPEN_FAILED,
        },
        DatabaseInitPhase::Migrate => RecoveryPlan {
            code: "migration-failed",
            title: "数据库结构升级失败",
            summary: "SQLite 文件可以打开，但 schema Migration 没有成功完成。为避免数据不一致，DevDesk 没有进入就绪状态。",
            advice: ADVICE_MIGRATION_FAILED,
        },
    }
}

fn build_diagnostic(
    app_version: &str,
    occurred_at: i64,
    stage: &str,
    code: &str,
    reason: &str,
    log_location: &str,
) -> String {
    [
        "DevDesk startup diagnostics (redacted)".to_string(),
        format!("app: DevDesk {app_version}"),
        format!("os: {}", std::env::consts::OS),
        format!("time: {}", format_utc_timestamp(occurred_at)),
        format!("stage: {stage}"),
        format!("code: {code}"),
        format!("reason: {reason}"),
        format!("data: {APP_DATA_PLACEHOLDER}/data/devdesk.db"),
        format!("logs: {log_location}"),
        concat!(
            "note: Local paths are placeholders. Passwords, tokens, and Agent conversation, ",
            "tool output or transcript content are never logged."
        )
        .to_string(),
    ]
    .join("\n")
}

/// Opens the local diagnostic log, then initializes and migrates the database. Startup
/// logging happens before (and independently of) database access so it still works when
/// opening or migrating fails.
pub async fn initialize(paths: &StartupPaths) -> StartupOutcome {
    let logger = Logger::open(
        &paths.log_dir,
        Some(&paths.app_data_root),
        &paths.app_version,
    );
    logger.info(
        "startup.started",
        &[
            ("dataFile", "<APP_DATA>/data/devdesk.db"),
            ("logFile", logger.log_location()),
        ],
    );

    let started_at = unix_time_ms();
    match database::initialize_database(&paths.app_data_root).await {
        Ok(database) => {
            let duration = (unix_time_ms() - started_at).max(0).to_string();
            let (latest_version, migration_count) = database::migration_summary();
            let latest_version = latest_version.to_string();
            let migration_count = migration_count.to_string();
            logger.info(
                "database.ready",
                &[
                    ("phase", "ready"),
                    ("migrationVersion", latest_version.as_str()),
                    ("migrationsApplied", migration_count.as_str()),
                    ("durationMs", duration.as_str()),
                ],
            );
            logger.info("startup.ready", &[("durationMs", duration.as_str())]);
            StartupOutcome {
                database: Some(database),
                status: StartupStatus::Ready,
                logger,
            }
        }
        Err(error) => {
            let stage = error.phase();
            let plan = recovery_for(stage, &error.reason());
            let duration = (unix_time_ms() - started_at).max(0).to_string();
            let sanitized_reason = sanitize_text(
                &error.reason(),
                Some(&paths.app_data_root),
                Some(&paths.log_dir),
            );
            let occurred_at = unix_time_ms();
            let app_version = sanitize_text(&paths.app_version, None, None);
            let log_location = logger.log_location();
            let diagnostic = build_diagnostic(
                &app_version,
                occurred_at,
                stage.as_str(),
                plan.code,
                &sanitized_reason,
                log_location,
            );

            logger.error(
                "database.initialization_failed",
                &[
                    ("phase", stage.as_str()),
                    ("reasonCode", plan.code),
                    ("reason", sanitized_reason.as_str()),
                    ("durationMs", duration.as_str()),
                ],
            );
            logger.error(
                "startup.failed",
                &[
                    ("phase", stage.as_str()),
                    ("reasonCode", plan.code),
                    ("logFile", log_location),
                    ("durationMs", duration.as_str()),
                ],
            );

            StartupOutcome {
                database: None,
                status: StartupStatus::Failed {
                    failure: StartupFailure {
                        code: plan.code.to_string(),
                        stage: stage.as_str().to_string(),
                        title: plan.title.to_string(),
                        summary: plan.summary.to_string(),
                        reason: sanitized_reason,
                        advice: plan.advice.iter().map(|tip| (*tip).to_string()).collect(),
                        diagnostic,
                        log_location: log_location.to_string(),
                        occurred_at,
                        app_version,
                    },
                },
                logger,
            }
        }
    }
}

/// Convenience for tests and callers that only need the log text with the documented
/// placeholder rules applied to a single value.
pub fn redact_for_diagnostics(text: &str, app_data_root: &Path, log_dir: &Path) -> String {
    logging::sanitize_text(text, Some(app_data_root), Some(log_dir))
}
