use std::fmt;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum HealthState {
    Ready,
    Attention,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MigrationRecord {
    pub version: i64,
    pub description: String,
    pub success: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthReport {
    pub state: HealthState,
    pub database_path: String,
    pub sqlite_version: String,
    pub journal_mode: String,
    pub foreign_keys: bool,
    pub migration_version: i64,
    pub migrations: Vec<MigrationRecord>,
    pub checked_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistenceCheck {
    pub id: String,
    pub note: String,
    pub created_at: i64,
}

/// Structured error returned by project IPC commands. Messages are fixed, user-facing
/// descriptions: they never contain local absolute paths, Git stderr or credentials.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectError {
    pub code: String,
    pub message: String,
}

impl ProjectError {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
        }
    }
}

impl fmt::Display for ProjectError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for ProjectError {}

impl From<sqlx::Error> for ProjectError {
    fn from(_error: sqlx::Error) -> Self {
        Self::new(
            "database-error",
            "本地 Project 数据读取或保存失败，请重试。",
        )
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PathIssue {
    pub code: String,
    pub message: String,
}

impl PathIssue {
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ObservedHead {
    Branch {
        name: String,
        unborn: bool,
        oid: Option<String>,
    },
    Detached {
        oid: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkingTreeStatus {
    pub clean: bool,
    pub staged: u32,
    pub modified: u32,
    pub untracked: u32,
    pub conflicted: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentCommit {
    pub hash: String,
    pub subject: String,
    /// UTC Unix milliseconds derived from Git's committer timestamp (`%ct`).
    pub committed_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ObservedRemote {
    pub name: String,
    /// The observed URL with embedded credentials/query removed when present.
    pub url: String,
    /// True when a URL userinfo or query/fragment was removed before display/storage.
    pub redacted: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitSnapshot {
    pub head: ObservedHead,
    pub working_tree: WorkingTreeStatus,
    pub recent_commit: Option<RecentCommit>,
    pub remotes: Vec<ObservedRemote>,
    pub observed_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedRemoteHint {
    pub remote_name: String,
    /// Normalized host/path identity used only for a visible hint. Never an association.
    pub normalized_url: String,
    pub shared_with_candidates: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectCandidate {
    pub root_path: String,
    pub canonical_path_hash: String,
    pub suggested_name: String,
    pub git: GitSnapshot,
    pub shared_remote_hints: Vec<SharedRemoteHint>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanWarning {
    /// Directory relative to the scan root; `.` means the scan root itself.
    pub directory: String,
    pub code: String,
    pub message: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ScanLimitKind {
    DirectoryLimit,
    DepthLimit,
    WorktreeLimit,
}

impl ScanLimitKind {
    pub fn code(self) -> &'static str {
        match self {
            Self::DirectoryLimit => "directory-limit",
            Self::DepthLimit => "depth-limit",
            Self::WorktreeLimit => "worktree-limit",
        }
    }

    pub fn gap_message(self) -> &'static str {
        match self {
            Self::DirectoryLimit => "已达到目录数量上限，后续目录未扫描。",
            Self::DepthLimit => "已达到递归深度上限，更深目录未扫描。",
            Self::WorktreeLimit => "已达到工作副本数量上限，后续目录未扫描。",
        }
    }
}

/// One concrete reason why the scanner stopped covering part of the selected tree.
/// `directory` is relative to the scan root, like `ScanWarning.directory`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanLimitHit {
    pub kind: ScanLimitKind,
    pub limit: u32,
    pub observed: u32,
    pub directory: String,
}

/// Bounded-walk coverage and filtering statistics. `limit_hits` describes missing
/// coverage; `warnings_omitted` only means the capped warning list has more entries.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ScanCoverage {
    pub visited_directories: u32,
    pub filtered_directories: u32,
    pub skipped_links: u32,
    pub limit_hits: Vec<ScanLimitHit>,
    pub warnings_omitted: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AlreadyConfirmedPath {
    pub project_id: String,
    pub project_name: String,
    pub root_path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanResult {
    pub scan_root: String,
    pub scanned_at: i64,
    pub candidates: Vec<ProjectCandidate>,
    /// The scan only proposes already-confirmed copies separately; they never reappear
    /// as unconfirmed candidates and are never duplicated as Projects or paths.
    pub already_confirmed: Vec<AlreadyConfirmedPath>,
    pub warnings: Vec<ScanWarning>,
    pub coverage: ScanCoverage,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum PathAvailability {
    Available,
    Unavailable,
}

impl PathAvailability {
    pub fn as_db_str(self) -> &'static str {
        match self {
            Self::Available => "AVAILABLE",
            Self::Unavailable => "UNAVAILABLE",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ProjectStatus {
    Active,
    Archived,
}

impl ProjectStatus {
    pub fn as_db_str(self) -> &'static str {
        match self {
            Self::Active => "ACTIVE",
            Self::Archived => "ARCHIVED",
        }
    }
}

/// How a ProjectPath root was confirmed.
///
/// * `Git` roots are always the top-level of a real Git working copy (linked worktrees
///   are separate roots). Git evidence may be observed for them.
/// * `NonGit` roots are the explicit, user-confirmed directory itself. They are never
///   discovered or guessed by a scan and never carry Git evidence.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ProjectPathKind {
    Git,
    NonGit,
}

impl ProjectPathKind {
    pub fn as_db_str(self) -> &'static str {
        match self {
            Self::Git => "GIT",
            Self::NonGit => "NON_GIT",
        }
    }

    pub fn from_db_str(value: &str) -> Option<Self> {
        match value {
            "GIT" => Some(Self::Git),
            "NON_GIT" => Some(Self::NonGit),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectPath {
    pub id: String,
    pub root_path: String,
    pub canonical_path_hash: String,
    /// Git worktree top-level or an explicitly confirmed non-Git root.
    pub kind: ProjectPathKind,
    pub is_primary: bool,
    pub last_scanned_at: Option<i64>,
    pub last_verified_at: Option<i64>,
    pub availability: PathAvailability,
    pub availability_issue: Option<PathIssue>,
    /// Last successful Git observation. It is retained (with availability marked
    /// unavailable) when a later read fails, so stale data is never presented as current.
    /// Always `None` for `NonGit` roots: they never claim branches, commits or remotes.
    pub snapshot: Option<GitSnapshot>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub status: ProjectStatus,
    /// Direct merge pointer (`None` for a root Project). An archived Project with this set is
    /// an alias; the chain is resolved to its root by `project_grouping::resolve_project_root_id`.
    pub merged_into_project_id: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    pub paths: Vec<ProjectPath>,
    /// Active user-confirmed ProjectRepo associations. Never created by observation.
    pub repos: Vec<ProjectRepo>,
    /// Candidate associations derived on read from local Git snapshot remotes. Never
    /// persisted and never an automatic association.
    pub repo_candidates: Vec<ProjectRepoCandidate>,
}

/// How a normalized remote locator was classified for candidate grouping.
///
/// The classification is a local normalization hint only: it never proves reachability,
/// provider ownership or external-repository identity.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RemoteLocatorKind {
    /// A network remote URL form (scheme/host/port/user/.git/trailing slash normalized).
    Network,
    /// A `file://` URL or a local filesystem path remote (never contacted).
    Local,
    /// An unusual locator that could not be classified safely; kept as sanitized raw text.
    Generic,
}

impl RemoteLocatorKind {
    pub fn as_db_str(self) -> &'static str {
        match self {
            Self::Network => "NETWORK",
            Self::Local => "LOCAL",
            Self::Generic => "GENERIC",
        }
    }

    pub fn from_db_str(value: &str) -> Option<Self> {
        match value {
            "NETWORK" => Some(Self::Network),
            "LOCAL" => Some(Self::Local),
            "GENERIC" => Some(Self::Generic),
            _ => None,
        }
    }
}

/// A user-confirmed Project to remote-repository association (DATA_MODEL §2.3).
///
/// The row identity is `id` (internal UUID). `repo_url` / `normalized_repo_url` are
/// user-confirmed locator metadata used only for candidate suggestions, not a stable
/// external-repository identity. `provider` is `"local"` when no external repository is
/// linked, or `"github"` with `external_repo_id` set to the stable
/// `github_repos.repository_id` of a user-confirmed 0027 match. Editing the locator keeps
/// that link; only an explicit unlink resets it to `"local"` / `None`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectRepo {
    pub id: String,
    pub project_id: String,
    pub provider: String,
    pub external_repo_id: Option<String>,
    /// Which normalized candidate family this confirmed association was created from
    /// (`network` / `local` / `generic`). Part of the candidate identity pair together
    /// with `normalized_repo_url`; it is not an external provider identity.
    pub locator_kind: RemoteLocatorKind,
    /// User-confirmed current locator (display metadata only; credentials stripped).
    pub repo_url: String,
    /// Normalized locator used only for candidate matching and per-Project dedupe.
    pub normalized_repo_url: String,
    pub created_at: i64,
    pub updated_at: i64,
}

/// One observed remote occurrence backing a candidate. It is read from a Git snapshot of
/// a Git ProjectPath; a NonGit root never contributes evidence.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoEvidence {
    pub project_path_id: String,
    pub root_path: String,
    pub remote_name: String,
    /// The sanitized URL stored in the Git snapshot (credentials already removed).
    pub observed_url: String,
    pub redacted: bool,
    /// Time of the snapshot this evidence comes from.
    pub observed_at: i64,
    /// False when the path is currently unavailable: the evidence is from the last
    /// successful observation and must be presented as stale, not as current truth.
    pub path_available: bool,
}

/// A suggestion derived on read from local remote evidence. Only an explicit confirmation
/// by the user creates a ProjectRepo; a candidate stays unconfirmed until then.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectRepoCandidate {
    /// Normalized candidate locator used only to group equivalent observations.
    pub normalized_locator: String,
    pub locator_kind: RemoteLocatorKind,
    pub evidence: Vec<RepoEvidence>,
    /// True when an active ProjectRepo of this Project already uses this normalized
    /// locator. Matching by normalized URL is a hint, never an external identity.
    pub confirmed: bool,
}

/// The six fixed Task statuses. Arrows on the board only suggest reading order; every
/// status can move to every other status (ADR-0017). Raw values are the stable IPC / DB
/// representation; localized labels belong to the UI.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum TaskStatus {
    Backlog,
    Todo,
    InProgress,
    Review,
    Done,
    Cancelled,
}

impl TaskStatus {
    /// Fixed display / board order. This is not a transition restriction.
    pub const ALL: [TaskStatus; 6] = [
        TaskStatus::Backlog,
        TaskStatus::Todo,
        TaskStatus::InProgress,
        TaskStatus::Review,
        TaskStatus::Done,
        TaskStatus::Cancelled,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            TaskStatus::Backlog => "BACKLOG",
            TaskStatus::Todo => "TODO",
            TaskStatus::InProgress => "IN_PROGRESS",
            TaskStatus::Review => "REVIEW",
            TaskStatus::Done => "DONE",
            TaskStatus::Cancelled => "CANCELLED",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        Self::ALL
            .into_iter()
            .find(|status| status.as_str() == value)
    }
}

impl fmt::Display for TaskStatus {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.as_str())
    }
}

/// Nullable Task priority. `None` means unset, never LOW (DATA_MODEL §2.6). The only
/// custom values are the four variants; `rank` is the documented ordering weight.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum TaskPriority {
    Low,
    Medium,
    High,
    Urgent,
}

impl TaskPriority {
    /// Allowed values in ascending weight order.
    pub const ALL: [TaskPriority; 4] = [
        TaskPriority::Low,
        TaskPriority::Medium,
        TaskPriority::High,
        TaskPriority::Urgent,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            TaskPriority::Low => "LOW",
            TaskPriority::Medium => "MEDIUM",
            TaskPriority::High => "HIGH",
            TaskPriority::Urgent => "URGENT",
        }
    }

    /// Ordering weight used by the deterministic Task sort: URGENT > HIGH > MEDIUM > LOW > unset.
    pub fn rank(self) -> u8 {
        match self {
            TaskPriority::Low => 1,
            TaskPriority::Medium => 2,
            TaskPriority::High => 3,
            TaskPriority::Urgent => 4,
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        Self::ALL
            .into_iter()
            .find(|priority| priority.as_str() == value)
    }
}

/// DevDesk's own personal Task (DATA_MODEL §2.6). The row is the source of truth for the
/// current state; `completed_at` is set only while the status is DONE.
///
/// `priority` is `None` when unset (never LOW). `due_date` is an optional local calendar
/// date (`YYYY-MM-DD` TEXT) and is never a UTC instant (ADR-0020).
///
/// `deleted_at` (UTC Unix ms) is `None` for live Tasks. Live-only reads (`list_tasks`,
/// create/update/status results) therefore always carry `null`; only `list_deleted_tasks`
/// and the idempotent delete/restore results may carry a timestamp. Soft-deleted rows stay
/// in SQLite with every other field unchanged (ADR-0017).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: String,
    pub title: String,
    pub description: Option<String>,
    pub status: TaskStatus,
    pub priority: Option<TaskPriority>,
    /// Local calendar date TEXT (`YYYY-MM-DD`, never a UTC instant), nullable.
    pub due_date: Option<String>,
    pub project_id: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    pub completed_at: Option<i64>,
    pub deleted_at: Option<i64>,
}

/// Result of an idempotent Task lifecycle command (`delete_task` / `restore_task`).
///
/// `changed == true` means this call actually wrote `deleted_at` and appended exactly one
/// `TASK_DELETED` / `TASK_RESTORED` ActivityEvent. `changed == false` means the requested
/// state was already the current state: no column (including timestamps) changed and no
/// event was written. `task` is always the persisted Task in the requested state, so a
/// repeated call still gives the caller a clear, complete result.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TaskLifecycleResult {
    pub task: Task,
    pub changed: bool,
}

/// Generic read model for one ActivityEvent row (DATA_MODEL §2.9), used by the reusable
/// 0009 timeline read boundary. `source_type` / `event_type` stay raw enum strings;
/// `payload_json` is the controlled JSON text exactly as stored.
///
/// `occurred_at` is the evidence-backed occurrence time and may be `None` (unknown) for
/// non-TASK sources; `collected_at` is when DevDesk observed/confirmed the event and is
/// never used to fill `occurred_at`. `is_backfilled` mirrors the 0/1 SQLite flag.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityEvent {
    pub id: String,
    pub project_id: Option<String>,
    pub source_type: String,
    pub source_id: String,
    pub event_type: String,
    pub title: String,
    pub description: Option<String>,
    pub payload_json: Option<String>,
    pub occurred_at: Option<i64>,
    pub collected_at: i64,
    pub time_source: Option<String>,
    pub is_backfilled: bool,
    pub dedupe_key: Option<String>,
}

/// Structured error returned by Task IPC commands and the read-only Activity timeline read.
/// Messages are fixed, user-facing descriptions and never include Task title / description
/// content or raw SQL errors.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskError {
    pub code: String,
    pub message: String,
}

impl TaskError {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
        }
    }
}

impl fmt::Display for TaskError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for TaskError {}

impl From<sqlx::Error> for TaskError {
    fn from(_error: sqlx::Error) -> Self {
        Self::new("database-error", "本地 Task 数据读取或保存失败，请重试。")
    }
}
