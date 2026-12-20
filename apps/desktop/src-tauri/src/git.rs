//! Read-only local Git adapter.
//!
//! All Git access goes through `git` CLI arguments (never a shell), with optional locks,
//! fsmonitor, the untracked cache, auto-gc and auto-maintenance disabled. The commands we
//! use (`rev-parse`, `status`, `log -1`, `remote -v`) never fetch, stage, commit or update
//! refs. `GIT_OPTIONAL_LOCKS=0` / `--no-optional-locks` also stop `git status` from
//! opportunistically refreshing `.git/index` file metadata. Known permitted side effects:
//! none are required; the test suite fingerprints every file in the worktree and `.git`
//! before/after scan, confirm and refresh and asserts byte equality.

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use sha2::{Digest, Sha256};
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::process::Command;

use crate::domain::{
    GitSnapshot, ObservedHead, ObservedRemote, PathIssue, ProjectCandidate, ProjectError,
    RecentCommit, RemoteLocatorKind, ScanLimitHit, ScanLimitKind, ScanWarning, SharedRemoteHint,
    WorkingTreeStatus,
};

pub const MAX_SCAN_DEPTH: usize = 8;
pub const MAX_SCAN_DIRECTORIES: usize = 5_000;
pub const MAX_SCAN_WORKTREES: usize = 200;
pub const MAX_SCAN_WARNINGS: usize = 100;
/// Directory names that are not useful places to look for a working copy unless
/// the directory itself carries a `.git` marker. Matching is ASCII-case-insensitive
/// so Windows directory names are filtered regardless of case.
pub const DEFAULT_SCAN_IGNORED_DIRECTORY_NAMES: &[&str] = &[
    ".git",
    ".hg",
    ".svn",
    "node_modules",
    "build",
    "dist",
    "target",
    ".next",
    ".turbo",
    ".nuxt",
    ".output",
    ".vite",
    ".parcel-cache",
    ".cache",
    "__pycache__",
    ".venv",
    "venv",
    ".pytest_cache",
    ".mypy_cache",
    ".tox",
    ".ruff_cache",
    "coverage",
];
const GIT_TIMEOUT: Duration = Duration::from_secs(15);
const MAX_GIT_OUTPUT_BYTES: usize = 16 * 1024 * 1024;

pub fn is_default_ignored_scan_directory_name(name: &str) -> bool {
    DEFAULT_SCAN_IGNORED_DIRECTORY_NAMES
        .iter()
        .any(|ignored| ignored.eq_ignore_ascii_case(name))
}

pub struct GitObservation {
    pub canonical_root: PathBuf,
    pub snapshot: GitSnapshot,
}

pub struct WorktreeWalk {
    pub directories: Vec<PathBuf>,
    pub warnings: Vec<ScanWarning>,
    pub visited_directories: u32,
    pub filtered_directories: u32,
    pub skipped_links: u32,
    pub limit_hits: Vec<ScanLimitHit>,
    pub warnings_omitted: u32,
}

#[derive(Debug)]
enum GitExecError {
    Spawn(String),
    Timeout,
    TooLarge,
}

#[derive(Debug)]
enum BoundedReadError {
    Io(std::io::Error),
    TooLarge,
}

struct GitOutput {
    success: bool,
    code: Option<i32>,
    stdout: String,
    stderr: String,
}

/// Raw stdout is needed by the commit-history collector so its record delimiter (NUL) and
/// subject bytes survive unchanged. Existing observers keep using the lossy UTF-8 wrapper.
pub(crate) struct RawGitOutput {
    pub success: bool,
    pub code: Option<i32>,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
}

struct ParsedStatus {
    head: ObservedHead,
    working_tree: WorkingTreeStatus,
}

/// Resolves the real filesystem identity (symlinks/junctions and case) of a path and
/// removes the Windows verbatim prefix so it can be displayed and compared as a normal
/// absolute path. On Windows hashing lowercases this value.
pub fn canonical_fs_path(path: &Path) -> std::io::Result<PathBuf> {
    let canonical = fs::canonicalize(path)?;
    let text = canonical.to_string_lossy();
    if let Some(rest) = text.strip_prefix("\\\\?\\UNC\\") {
        return Ok(PathBuf::from(format!("\\\\{rest}")));
    }
    if let Some(rest) = text.strip_prefix("\\\\?\\") {
        return Ok(PathBuf::from(rest));
    }
    Ok(canonical)
}

/// SHA-256 of the normalized canonical identity. Same Project paths are deduplicated by
/// `(project_id, canonical_path_hash)`; this helper is the single normalization point.
pub fn canonical_path_hash(canonical_path: &Path) -> String {
    let mut normalized = canonical_path.to_string_lossy().replace('\\', "/");
    if cfg!(windows) {
        normalized = normalized.to_lowercase();
    }
    let digest = Sha256::digest(normalized.as_bytes());
    let mut out = String::with_capacity(digest.len() * 2);
    for byte in digest {
        let _ = write!(out, "{byte:02x}");
    }
    out
}

pub fn issue_from_error(error: &ProjectError) -> PathIssue {
    PathIssue::new(error.code.clone(), error.message.clone())
}

/// Console programs spawned by this Windows GUI-subsystem application must opt out of
/// getting their own console window. Grandchildren inherit the hidden console.
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub(crate) fn hide_console_window(command: &mut Command) {
    #[cfg(windows)]
    {
        command.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    {
        let _ = command;
    }
}

fn build_git_command(cwd: &Path, args: &[&str]) -> Command {
    let mut command = Command::new("git");
    command
        .arg("--no-optional-locks")
        .arg("--no-pager")
        .args([
            "-c",
            "core.fsmonitor=false",
            "-c",
            "core.untrackedCache=false",
            "-c",
            "gc.auto=0",
            "-c",
            "maintenance.auto=false",
            "-c",
            "core.pager=cat",
        ])
        .args(args)
        .current_dir(cwd)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_PAGER", "cat")
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    hide_console_window(&mut command);
    command
}

/// Reads one pipe incrementally and never retains more than `limit` bytes. The check happens
/// before copying a chunk, so the +1 byte that crosses a cap is not appended. A fixed 8 KiB
/// chunk is the only transient allocation; the output buffer grows only up to `limit`.
async fn read_bounded<R>(mut reader: R, limit: usize) -> Result<Vec<u8>, BoundedReadError>
where
    R: AsyncRead + Unpin,
{
    let mut output = Vec::new();
    let mut chunk = [0_u8; 8 * 1024];
    loop {
        let read = reader
            .read(&mut chunk)
            .await
            .map_err(BoundedReadError::Io)?;
        if read == 0 {
            return Ok(output);
        }
        let next_len = output.len().saturating_add(read);
        if next_len > limit {
            return Err(BoundedReadError::TooLarge);
        }
        if output.capacity() < next_len {
            let target = output.capacity().saturating_mul(2).max(next_len).min(limit);
            output.reserve_exact(target.saturating_sub(output.len()));
        }
        output.extend_from_slice(&chunk[..read]);
    }
}

/// Runs one Git command with genuinely streaming stdout/stderr caps. Both pipes are read
/// concurrently to avoid a pipe-buffer deadlock. As soon as either reader would exceed
/// `max_output_bytes`, or the overall deadline expires, the child is killed and awaited
/// (reaped) before returning. The two retained output buffers are each at most
/// `max_output_bytes`; no completed process output is buffered before the check.
async fn run_git_bytes_with_limit(
    cwd: &Path,
    args: &[&str],
    max_output_bytes: usize,
) -> Result<RawGitOutput, GitExecError> {
    let mut command = build_git_command(cwd, args);
    let mut child = command
        .spawn()
        .map_err(|error| GitExecError::Spawn(error.to_string()))?;
    let stdout = child.stdout.take().ok_or_else(|| {
        GitExecError::Spawn("Git stdout pipe was not created for the child".to_string())
    })?;
    let stderr = child.stderr.take().ok_or_else(|| {
        GitExecError::Spawn("Git stderr pipe was not created for the child".to_string())
    })?;
    let mut stdout_reader = Box::pin(read_bounded(stdout, max_output_bytes));
    let mut stderr_reader = Box::pin(read_bounded(stderr, max_output_bytes));
    let mut stdout_bytes: Option<Vec<u8>> = None;
    let mut stderr_bytes: Option<Vec<u8>> = None;
    let mut status: Option<std::process::ExitStatus> = None;
    let deadline = tokio::time::sleep(GIT_TIMEOUT);
    tokio::pin!(deadline);

    let result: Result<(), GitExecError> = loop {
        if stdout_bytes.is_some() && stderr_bytes.is_some() && status.is_some() {
            break Ok(());
        }
        tokio::select! {
            completed = &mut stdout_reader, if stdout_bytes.is_none() => {
                match completed {
                    Ok(bytes) => stdout_bytes = Some(bytes),
                    Err(BoundedReadError::TooLarge) => break Err(GitExecError::TooLarge),
                    Err(BoundedReadError::Io(error)) => {
                        break Err(GitExecError::Spawn(error.to_string()));
                    }
                }
            }
            completed = &mut stderr_reader, if stderr_bytes.is_none() => {
                match completed {
                    Ok(bytes) => stderr_bytes = Some(bytes),
                    Err(BoundedReadError::TooLarge) => break Err(GitExecError::TooLarge),
                    Err(BoundedReadError::Io(error)) => {
                        break Err(GitExecError::Spawn(error.to_string()));
                    }
                }
            }
            waited = child.wait(), if status.is_none() => {
                match waited {
                    Ok(exit_status) => status = Some(exit_status),
                    Err(error) => break Err(GitExecError::Spawn(error.to_string())),
                }
            }
            _ = &mut deadline => break Err(GitExecError::Timeout),
        }
    };

    if let Err(error) = result {
        // Close the reader ends first so a killed child cannot stay blocked on a full pipe,
        // then explicitly terminate and await the child so it is reaped before we return.
        drop(stdout_reader);
        drop(stderr_reader);
        let _ = child.start_kill();
        let _ = child.wait().await;
        return Err(error);
    }

    let status = status.ok_or_else(|| {
        GitExecError::Spawn("Git process ended without an exit status".to_string())
    })?;
    let stdout = stdout_bytes
        .ok_or_else(|| GitExecError::Spawn("Git stdout reader did not finish".to_string()))?;
    let stderr = stderr_bytes
        .ok_or_else(|| GitExecError::Spawn("Git stderr reader did not finish".to_string()))?;
    Ok(RawGitOutput {
        success: status.success(),
        code: status.code(),
        stdout,
        stderr,
    })
}

async fn run_git_bytes(cwd: &Path, args: &[&str]) -> Result<RawGitOutput, GitExecError> {
    run_git_bytes_with_limit(cwd, args, MAX_GIT_OUTPUT_BYTES).await
}

async fn run_git(cwd: &Path, args: &[&str]) -> Result<GitOutput, GitExecError> {
    let raw = run_git_bytes(cwd, args).await?;
    Ok(GitOutput {
        success: raw.success,
        code: raw.code,
        stdout: String::from_utf8_lossy(&raw.stdout).into_owned(),
        stderr: String::from_utf8_lossy(&raw.stderr).into_owned(),
    })
}

/// Read-only raw Git command for the commit-history collector. It uses the exact same safe
/// flags, environment, timeout and output ceiling as every other observation in this module.
pub(crate) async fn run_git_safe(cwd: &Path, args: &[&str]) -> Result<RawGitOutput, ProjectError> {
    run_git_bytes(cwd, args).await.map_err(map_exec_error)
}

fn map_exec_error(error: GitExecError) -> ProjectError {
    match error {
        GitExecError::Timeout => {
            ProjectError::new("git-timeout", "Git 读取超时，本次没有更新观察。")
        }
        GitExecError::TooLarge => {
            ProjectError::new("git-output-too-large", "Git 输出过大，已放弃本次观察。")
        }
        GitExecError::Spawn(detail) => {
            let lower = detail.to_lowercase();
            if lower.contains("not found") || lower.contains("os error 2") {
                ProjectError::new(
                    "git-unavailable",
                    "找不到 Git 可执行文件。请确认已安装 Git 并已加入 PATH。",
                )
            } else {
                ProjectError::new("git-command-failed", "无法启动 Git 读取命令。")
            }
        }
    }
}

/// Converts a failed Git command into a fixed, path-free reason. Raw stderr is deliberately
/// never surfaced: it can contain local paths or credentials from remote configuration.
fn failed_output_reason(stderr: &str, code: Option<i32>) -> ProjectError {
    let stderr = stderr.to_lowercase();
    if stderr.contains("dubious ownership") {
        ProjectError::new(
            "git-unsafe-repository",
            "Git 拒绝读取此仓库：目录所有者与当前用户不一致。",
        )
    } else if stderr.contains("not a git repository") {
        ProjectError::new("not-a-worktree", "该目录不是可读取的 Git 工作副本。")
    } else {
        ProjectError::new(
            "git-command-failed",
            format!(
                "Git 无法读取此工作副本（退出码 {}）。",
                code.map(|code| code.to_string())
                    .unwrap_or_else(|| "未知".to_string())
            ),
        )
    }
}

fn map_failed_output(output: &GitOutput) -> ProjectError {
    failed_output_reason(&output.stderr, output.code)
}

pub(crate) fn map_failed_raw_output(output: &RawGitOutput) -> ProjectError {
    failed_output_reason(&String::from_utf8_lossy(&output.stderr), output.code)
}

fn unreadable_output() -> ProjectError {
    ProjectError::new(
        "git-output-unreadable",
        "Git 输出格式无法识别，本次没有更新观察。",
    )
}

/// Read-only probe: is `path` inside a real Git working copy?
///
/// * `Ok(Some(root))` is the real filesystem identity of Git's `--show-toplevel` answer.
/// * `Ok(None)` is returned only when Git itself reports that the directory is not inside
///   a Git repository. Spawn failures, timeouts, unsafe repositories and unreadable
///   output remain errors, so callers (notably explicit non-Git root confirmation) never
///   guess when Git could not answer.
pub async fn probe_git_worktree(path: &Path) -> Result<Option<PathBuf>, ProjectError> {
    let top = run_git(path, &["rev-parse", "--show-toplevel"])
        .await
        .map_err(map_exec_error)?;
    if !top.success {
        if top.stderr.to_lowercase().contains("not a git repository") {
            return Ok(None);
        }
        return Err(map_failed_output(&top));
    }
    let top_text = top.stdout.trim_end_matches(['\r', '\n']);
    if top_text.is_empty() {
        return Err(unreadable_output());
    }
    let canonical_root = canonical_fs_path(Path::new(top_text)).map_err(|_| {
        ProjectError::new(
            "worktree-unavailable",
            "工作树顶层目录不存在或当前不可访问。",
        )
    })?;
    Ok(Some(canonical_root))
}

/// Reads one actual worktree. `path` may be the worktree root (or any directory inside it,
/// in which case Git's top-level is returned); confirmation always persists the top-level.
pub async fn observe_worktree(
    path: &Path,
    observed_at: i64,
) -> Result<GitObservation, ProjectError> {
    let metadata = fs::metadata(path).map_err(|_| {
        ProjectError::new("worktree-unavailable", "工作副本目录不存在或当前不可访问。")
    })?;
    if !metadata.is_dir() {
        return Err(ProjectError::new(
            "worktree-unavailable",
            "工作副本路径不是目录。",
        ));
    }

    let canonical_root = match probe_git_worktree(path).await? {
        Some(root) => root,
        None => {
            return Err(ProjectError::new(
                "not-a-worktree",
                "该目录不是可读取的 Git 工作副本。",
            ))
        }
    };

    let status_output = run_git(
        &canonical_root,
        &[
            "status",
            "--porcelain=v2",
            "--branch",
            "--untracked-files=normal",
            "--ignore-submodules=none",
        ],
    )
    .await
    .map_err(map_exec_error)?;
    if !status_output.success {
        return Err(map_failed_output(&status_output));
    }
    let status = parse_status(&status_output.stdout)?;

    let head_oid = match &status.head {
        ObservedHead::Branch { oid, .. } => oid.clone(),
        ObservedHead::Detached { oid } => Some(oid.clone()),
    };
    let recent_commit = if head_oid.is_some() {
        let log_output = run_git(
            &canonical_root,
            &[
                "log",
                "-1",
                "--no-show-signature",
                "--format=%H%x00%s%x00%ct",
                "HEAD",
                "--",
            ],
        )
        .await
        .map_err(map_exec_error)?;
        if !log_output.success {
            return Err(map_failed_output(&log_output));
        }
        Some(parse_recent_commit(&log_output.stdout)?)
    } else {
        None
    };

    let remote_output = run_git(&canonical_root, &["remote", "-v"])
        .await
        .map_err(map_exec_error)?;
    if !remote_output.success {
        return Err(map_failed_output(&remote_output));
    }
    let remotes = parse_remotes(&remote_output.stdout)?;

    Ok(GitObservation {
        canonical_root,
        snapshot: GitSnapshot {
            head: status.head,
            working_tree: status.working_tree,
            recent_commit,
            remotes,
            observed_at,
        },
    })
}

fn bump_count(value: &mut u32) {
    *value = value.saturating_add(1);
}

fn count_xy(rest: &str, staged: &mut u32, modified: &mut u32) -> Result<(), ProjectError> {
    let xy = rest
        .split_whitespace()
        .next()
        .ok_or_else(unreadable_output)?;
    let mut chars = xy.chars();
    let x = chars.next().ok_or_else(unreadable_output)?;
    let y = chars.next().ok_or_else(unreadable_output)?;
    if chars.next().is_some() {
        return Err(unreadable_output());
    }
    if x != '.' {
        bump_count(staged);
    }
    if y != '.' {
        bump_count(modified);
    }
    Ok(())
}

fn parse_status(output: &str) -> Result<ParsedStatus, ProjectError> {
    let mut oid: Option<String> = None;
    let mut branch_head: Option<String> = None;
    let mut staged = 0_u32;
    let mut modified = 0_u32;
    let mut untracked = 0_u32;
    let mut conflicted = 0_u32;

    for line in output.lines() {
        if line.is_empty() {
            continue;
        }
        if let Some(rest) = line.strip_prefix("# branch.oid ") {
            oid = Some(rest.trim().to_string());
            continue;
        }
        if let Some(rest) = line.strip_prefix("# branch.head ") {
            branch_head = Some(rest.trim().to_string());
            continue;
        }
        if line.starts_with('#') {
            continue;
        }
        if let Some(rest) = line.strip_prefix("1 ") {
            count_xy(rest, &mut staged, &mut modified)?;
        } else if let Some(rest) = line.strip_prefix("2 ") {
            count_xy(rest, &mut staged, &mut modified)?;
        } else if line.starts_with("u ") {
            bump_count(&mut conflicted);
        } else if line.starts_with("? ") {
            bump_count(&mut untracked);
        } else if line.starts_with("! ") {
            // Ignored entries are not requested by our fixed arguments; tolerate them.
            continue;
        } else {
            return Err(unreadable_output());
        }
    }

    let head_token = branch_head.ok_or_else(unreadable_output)?;
    let raw_oid = oid.ok_or_else(unreadable_output)?;
    let head = if head_token == "(detached)" {
        if raw_oid.is_empty() || raw_oid == "(initial)" {
            return Err(unreadable_output());
        }
        ObservedHead::Detached { oid: raw_oid }
    } else {
        if head_token.is_empty() {
            return Err(unreadable_output());
        }
        let unborn = raw_oid == "(initial)";
        ObservedHead::Branch {
            name: head_token,
            unborn,
            oid: if unborn { None } else { Some(raw_oid) },
        }
    };
    let clean = staged == 0 && modified == 0 && untracked == 0 && conflicted == 0;
    Ok(ParsedStatus {
        head,
        working_tree: WorkingTreeStatus {
            clean,
            staged,
            modified,
            untracked,
            conflicted,
        },
    })
}

fn parse_recent_commit(output: &str) -> Result<RecentCommit, ProjectError> {
    let trimmed = output.trim_end_matches(['\r', '\n']);
    let mut parts = trimmed.splitn(3, '\0');
    let hash = parts.next().ok_or_else(unreadable_output)?;
    let subject = parts.next().ok_or_else(unreadable_output)?;
    let seconds_text = parts.next().ok_or_else(unreadable_output)?;
    if hash.is_empty() || !hash.chars().all(|character| character.is_ascii_hexdigit()) {
        return Err(unreadable_output());
    }
    let seconds: i64 = seconds_text
        .trim()
        .parse()
        .map_err(|_| unreadable_output())?;
    let committed_at = seconds.checked_mul(1000).ok_or_else(unreadable_output)?;
    Ok(RecentCommit {
        hash: hash.to_string(),
        subject: subject.to_string(),
        committed_at,
    })
}

fn parse_remotes(output: &str) -> Result<Vec<ObservedRemote>, ProjectError> {
    let mut remotes: Vec<ObservedRemote> = Vec::new();
    for line in output.lines() {
        if line.trim().is_empty() {
            continue;
        }
        let (name, rest) = line.split_once('\t').ok_or_else(unreadable_output)?;
        let url = rest
            .strip_suffix(" (fetch)")
            .or_else(|| rest.strip_suffix(" (push)"))
            .ok_or_else(unreadable_output)?;
        let name = name.trim();
        if name.is_empty() {
            return Err(unreadable_output());
        }
        let (url, redacted) = sanitize_remote_url(url);
        if !remotes
            .iter()
            .any(|existing| existing.name == name && existing.url == url)
        {
            remotes.push(ObservedRemote {
                name: name.to_string(),
                url,
                redacted,
            });
        }
    }
    Ok(remotes)
}

/// Removes URL userinfo (which can be a password/token) and any query/fragment (which can
/// contain access tokens) before an observed remote is shown or persisted. SCP-like SSH
/// remotes (`git@host:path`) keep their SSH user name because it is not a credential.
fn sanitize_remote_url(raw: &str) -> (String, bool) {
    let trimmed = raw.trim();
    let Some(scheme_end) = trimmed.find("://") else {
        return (trimmed.to_string(), false);
    };
    let scheme = &trimmed[..scheme_end];
    let rest = &trimmed[scheme_end + 3..];
    let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..authority_end];
    let mut tail = &rest[authority_end..];
    let mut redacted = false;
    let host = if let Some(at) = authority.rfind('@') {
        redacted = true;
        &authority[at + 1..]
    } else {
        authority
    };
    if let Some(stop) = tail.find(['?', '#']) {
        redacted = true;
        tail = &tail[..stop];
    }
    (format!("{scheme}://{host}{tail}"), redacted)
}

fn normalize_repo_path(path: &str) -> String {
    let path = path.trim_matches('/');
    let path = path.strip_suffix(".git").unwrap_or(path);
    path.trim_end_matches('/').to_string()
}

fn normalize_local_key(text: &str) -> Option<String> {
    let replaced = text.replace('\\', "/");
    let mut value = replaced.trim_end_matches('/');
    if let Some(stripped) = value.strip_suffix(".git") {
        value = stripped.trim_end_matches('/');
    }
    let mut value = value.to_string();
    let bytes = value.as_bytes();
    if bytes.len() >= 3 && bytes[0] == b'/' && bytes[1].is_ascii_alphabetic() && bytes[2] == b':' {
        value = value[1..].to_string();
    }
    if cfg!(windows) {
        value = value.to_lowercase();
    }
    if value.is_empty() {
        None
    } else {
        Some(value)
    }
}

fn split_host_port(hostport: &str) -> (&str, Option<&str>) {
    if let Some(rest) = hostport.strip_prefix('[') {
        if let Some(end) = rest.find(']') {
            let host = &rest[..end];
            let tail = &rest[end + 1..];
            let port = tail.strip_prefix(':').filter(|port| !port.is_empty());
            return (host, port);
        }
    }
    if let Some((host, port)) = hostport.rsplit_once(':') {
        if !port.is_empty() && port.chars().all(|character| character.is_ascii_digit()) {
            return (host, Some(port));
        }
    }
    (hostport, None)
}

fn split_scp_like(value: &str) -> Option<(&str, &str)> {
    let colon = value.find(':')?;
    let before = &value[..colon];
    let after = &value[colon + 1..];
    if before.is_empty() || after.is_empty() || before.contains('/') || before.contains('\\') {
        return None;
    }
    if before.len() == 1
        && before
            .chars()
            .all(|character| character.is_ascii_alphabetic())
    {
        // Windows drive path such as C:/repo, not an scp-like remote.
        return None;
    }
    Some((before, after))
}

/// Result of conservatively normalizing one observed remote URL.
///
/// `locator` is a comparison and display key only. It is not a stable external identity,
/// does not prove reachability, and is never used to merge Projects. Network keys keep the
/// existing hint shape `host[:port]/path`; local keys are prefixed with `local:` and
/// unclassified fallbacks with `raw:` so different kinds can never collide.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NormalizedRemoteLocator {
    pub locator: String,
    pub kind: RemoteLocatorKind,
}

fn generic_remote_locator(value: &str) -> Option<NormalizedRemoteLocator> {
    let locator = value.trim().trim_end_matches('/');
    if locator.is_empty() {
        return None;
    }
    Some(NormalizedRemoteLocator {
        locator: format!("raw:{locator}"),
        kind: RemoteLocatorKind::Generic,
    })
}

fn local_remote_locator(value: &str) -> Option<NormalizedRemoteLocator> {
    normalize_local_key(value).map(|key| NormalizedRemoteLocator {
        locator: format!("local:{key}"),
        kind: RemoteLocatorKind::Local,
    })
}

fn normalize_network_locator(scheme: &str, rest: &str) -> Option<String> {
    let (authority, path) = match rest.find('/') {
        Some(slash) => (&rest[..slash], &rest[slash + 1..]),
        None => (rest, ""),
    };
    let hostport = authority.rsplit('@').next().unwrap_or(authority);
    let (host, port) = split_host_port(hostport);
    let host = host.to_ascii_lowercase();
    let path = normalize_repo_path(path);
    if host.is_empty() || path.is_empty() {
        return None;
    }
    let port = match (scheme, port) {
        ("http", Some("80"))
        | ("https", Some("443"))
        | ("ssh", Some("22"))
        | ("git", Some("9418")) => None,
        (_, other) => other,
    };
    Some(match port {
        Some(port) => format!("{host}:{port}/{path}"),
        None => format!("{host}/{path}"),
    })
}

/// Removes an SCP-like userinfo prefix (`user@host:path` / `user@host:`) from a locator
/// before it is shown, classified or stored as confirmed metadata. The SSH user name is
/// not needed for a local association and must never become part of the normalized or
/// confirmed locator. Windows drive paths and paths containing a separator before `@` are
/// left untouched, so a plain local path is not rewritten.
fn strip_scp_userinfo(value: &str) -> String {
    let bytes = value.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return value.to_string();
    }
    let Some(at) = value.rfind('@') else {
        return value.to_string();
    };
    let before = &value[..at];
    if before.contains('/') || before.contains('\\') {
        return value.to_string();
    }
    let after = &value[at + 1..];
    // SCP-like `user@host:path` (a colon after the host), or scheme-less URL-shaped
    // `user:password@host/path` (a colon in the userinfo before the host). A plain local
    // relative path such as `docs@v2/repo` matches neither and is left untouched.
    let scp_like = after.contains(':');
    let scheme_less_userinfo = before.contains(':') && after.contains('/');
    if !scp_like && !scheme_less_userinfo {
        return value.to_string();
    }
    after.to_string()
}

/// True for values that are clearly filesystem path-like: Windows drive paths, absolute
/// POSIX paths, UNC / backslash paths and explicit `./` / `../` relative paths. A `#` in
/// such a value is a legal filename character and is preserved; `?` is not legal in a
/// normal Windows path name, so it is still treated as a query tail.
fn is_clearly_local_path(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return true;
    }
    value.starts_with('/')
        || value.starts_with('\\')
        || value.starts_with("./")
        || value.starts_with("../")
        || value.starts_with(".\\")
        || value.starts_with("..\\")
        || value.contains('\\')
}

/// Normalizes an observed (already sanitized) remote URL for candidate grouping and
/// confirmation dedupe.
///
/// * Network forms (`scp`-like, `ssh://`, `git://`, `http(s)://`) compare as
///   `host[:port]/path`: scheme and userinfo are ignored, host is lowercased, default
///   ports (`http` 80, `https` 443, `ssh` 22, `git` 9418) are omitted, one trailing `.git`
///   and trailing slashes are removed. Path case is preserved.
/// * `file://` URLs and filesystem paths compare as `local:<normalized path>` (never
///   contacted; Windows paths are case-folded only on Windows).
/// * Anything that cannot be classified safely becomes `raw:<sanitized text>`; it is still
///   offered as a generic candidate rather than being dropped or guessed.
///
/// Normalization never performs network access and never proves that two URLs identify the
/// same remote repository; it only groups equivalent local observations for a suggestion.
pub fn normalize_remote_locator(raw: &str) -> Option<NormalizedRemoteLocator> {
    let (sanitized, _) = sanitize_remote_url(raw);
    let value = sanitized.trim();
    if value.is_empty() {
        return None;
    }
    if let Some(index) = value.find("://") {
        let scheme = value[..index].to_ascii_lowercase();
        let rest = &value[index + 3..];
        if scheme == "file" {
            return local_remote_locator(rest).or_else(|| generic_remote_locator(value));
        }
        return match normalize_network_locator(&scheme, rest) {
            Some(locator) => Some(NormalizedRemoteLocator {
                locator,
                kind: RemoteLocatorKind::Network,
            }),
            None => generic_remote_locator(value),
        };
    }
    let stripped = strip_scp_userinfo(value);
    let had_scp_userinfo = stripped != value;
    if let Some((authority, path)) = split_scp_like(&stripped) {
        let host = authority
            .rsplit('@')
            .next()
            .unwrap_or(authority)
            .to_ascii_lowercase();
        let path = normalize_repo_path(path);
        if host.is_empty() || path.is_empty() {
            return generic_remote_locator(&stripped);
        }
        return Some(NormalizedRemoteLocator {
            locator: format!("{host}/{path}"),
            kind: RemoteLocatorKind::Network,
        });
    }
    if had_scp_userinfo {
        // Something looked like SCP userinfo but did not leave a host:path pair. Do not
        // guess a local path or network identity; keep the sanitized remainder as generic.
        return generic_remote_locator(&stripped);
    }
    local_remote_locator(&stripped).or_else(|| generic_remote_locator(&stripped))
}

/// Sanitizes a user-entered locator before storing it as the confirmed `repo_url`.
///
/// * `scheme://...` URLs lose userinfo, query and fragment (via the same redactor that
///   already protects observed evidence).
/// * Protocol-relative `//[userinfo@]host/path` values lose userinfo and any query /
///   fragment (`//user:token@example.com/team/app?x=1#y` becomes `//example.com/team/app`).
/// * SCP-like `[user@]host:path` and scheme-less `host/path` values lose userinfo and any
///   query / fragment.
/// * Clearly local filesystem paths (drive prefix, absolute path, UNC / backslash path,
///   explicit `./` or `../` relative path) are kept as typed so the path is not mangled; a
///   `?` tail is still dropped because it cannot be part of a normal Windows path, while a
///   `#` is a legal filename character and is preserved.
///
/// The returned value is metadata only and is never fetched.
pub(crate) fn sanitize_confirmed_locator(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.contains("://") {
        return sanitize_remote_url(trimmed).0;
    }
    if let Some(rest) = trimmed.strip_prefix("//") {
        let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
        let authority = &rest[..authority_end];
        let host = authority.rsplit('@').next().unwrap_or(authority);
        let mut tail = &rest[authority_end..];
        if let Some(stop) = tail.find(['?', '#']) {
            tail = &tail[..stop];
        }
        return format!("//{host}{tail}");
    }
    let stripped = strip_scp_userinfo(trimmed);
    if is_clearly_local_path(&stripped) {
        let end = stripped.find('?').unwrap_or(stripped.len());
        return stripped[..end].to_string();
    }
    let end = stripped.find(['?', '#']).unwrap_or(stripped.len());
    stripped[..end].to_string()
}

/// Backwards-compatible hint key (used by 0003 shared-remote hints): the same normalized
/// locator as `normalize_remote_locator`, still only a hint and never an association.
pub(crate) fn normalize_remote_key(raw: &str) -> Option<String> {
    normalize_remote_locator(raw).map(|normalized| normalized.locator)
}

/// Marks candidates that observe the same normalized remote. This is a display-only hint:
/// it never changes candidate identity, confirms a Project, or creates an association.
pub fn attach_shared_remote_hints(candidates: &mut [ProjectCandidate]) {
    let mut by_key: BTreeMap<String, Vec<usize>> = BTreeMap::new();
    for (index, candidate) in candidates.iter().enumerate() {
        for remote in &candidate.git.remotes {
            if let Some(key) = normalize_remote_key(&remote.url) {
                let entries = by_key.entry(key).or_default();
                if !entries.contains(&index) {
                    entries.push(index);
                }
            }
        }
    }
    for (index, candidate) in candidates.iter_mut().enumerate() {
        let mut hints: Vec<SharedRemoteHint> = Vec::new();
        for remote in &candidate.git.remotes {
            let Some(key) = normalize_remote_key(&remote.url) else {
                continue;
            };
            let Some(entries) = by_key.get(&key) else {
                continue;
            };
            let others = entries.iter().filter(|entry| **entry != index).count() as u32;
            if others == 0 {
                continue;
            }
            if hints
                .iter()
                .any(|hint| hint.remote_name == remote.name && hint.normalized_url == key)
            {
                continue;
            }
            hints.push(SharedRemoteHint {
                remote_name: remote.name.clone(),
                normalized_url: key,
                shared_with_candidates: others,
            });
        }
        candidate.shared_remote_hints = hints;
    }
}

struct WalkState {
    directories: Vec<PathBuf>,
    warnings: Vec<ScanWarning>,
    visited_directories: u32,
    filtered_directories: u32,
    skipped_links: u32,
    limit_hits: Vec<ScanLimitHit>,
    warnings_omitted: u32,
}

impl WalkState {
    fn warn(&mut self, directory: &str, code: &str, message: &str) {
        if self.warnings.len() >= MAX_SCAN_WARNINGS {
            self.warnings_omitted = self.warnings_omitted.saturating_add(1);
            return;
        }
        self.warnings.push(ScanWarning {
            directory: directory.to_string(),
            code: code.to_string(),
            message: message.to_string(),
        });
    }

    fn record_limit(
        &mut self,
        kind: ScanLimitKind,
        limit: usize,
        observed: usize,
        directory: &str,
    ) {
        if self.limit_hits.iter().any(|hit| hit.kind == kind) {
            return;
        }
        self.limit_hits.push(ScanLimitHit {
            kind,
            limit: limit as u32,
            observed: observed as u32,
            directory: directory.to_string(),
        });
    }
}

fn relative_directory(scan_root: &Path, directory: &Path) -> String {
    let relative = directory.strip_prefix(scan_root).unwrap_or(directory);
    let text = relative.to_string_lossy().replace('\\', "/");
    if text.is_empty() {
        ".".to_string()
    } else {
        text
    }
}

#[cfg(windows)]
fn is_link_or_reparse(metadata: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    metadata.file_type().is_symlink() || (metadata.file_attributes() & 0x400) != 0
}

#[cfg(not(windows))]
fn is_link_or_reparse(metadata: &fs::Metadata) -> bool {
    metadata.file_type().is_symlink()
}

/// Bounded recursive discovery of directories that contain a `.git` marker (directory or
/// file). It stops at each potential worktree so monorepo subdirectories and `.git`
/// internals never become candidates. Symlinks/junctions/reparse points are not followed.
/// Child directories with a known irrelevant name are not descended into unless they
/// themselves carry a `.git` marker. The scan root itself is always eligible.
pub fn find_worktree_directories(scan_root: &Path) -> WorktreeWalk {
    let mut state = WalkState {
        directories: Vec::new(),
        warnings: Vec::new(),
        visited_directories: 0,
        filtered_directories: 0,
        skipped_links: 0,
        limit_hits: Vec::new(),
        warnings_omitted: 0,
    };
    let mut stack: Vec<(PathBuf, usize)> = vec![(scan_root.to_path_buf(), 0)];
    while let Some((directory, depth)) = stack.pop() {
        if state.visited_directories as usize >= MAX_SCAN_DIRECTORIES {
            let relative = relative_directory(scan_root, &directory);
            state.record_limit(
                ScanLimitKind::DirectoryLimit,
                MAX_SCAN_DIRECTORIES,
                state.visited_directories as usize,
                &relative,
            );
            break;
        }
        state.visited_directories = state.visited_directories.saturating_add(1);
        let relative = relative_directory(scan_root, &directory);

        if fs::symlink_metadata(directory.join(".git")).is_ok() {
            if state.directories.len() >= MAX_SCAN_WORKTREES {
                state.record_limit(
                    ScanLimitKind::WorktreeLimit,
                    MAX_SCAN_WORKTREES,
                    state.directories.len(),
                    &relative,
                );
                break;
            }
            state.directories.push(directory);
            // Do not descend into a worktree: monorepo subdirectories are not roots.
            continue;
        }

        if depth > 0
            && directory
                .file_name()
                .and_then(|name| name.to_str())
                .is_some_and(is_default_ignored_scan_directory_name)
        {
            state.filtered_directories = state.filtered_directories.saturating_add(1);
            continue;
        }

        let entries = match fs::read_dir(&directory) {
            Ok(entries) => entries,
            Err(_) => {
                state.warn(
                    &relative,
                    "directory-unreadable",
                    "无法读取此目录（权限不足或不可访问）。",
                );
                continue;
            }
        };
        let mut child_directories: Vec<PathBuf> = Vec::new();
        let mut skipped_entries = false;
        for entry in entries {
            let entry = match entry {
                Ok(entry) => entry,
                Err(_) => {
                    skipped_entries = true;
                    continue;
                }
            };
            if entry.file_name() == ".git" {
                continue;
            }
            let path = entry.path();
            let metadata = match fs::symlink_metadata(&path) {
                Ok(metadata) => metadata,
                Err(_) => {
                    skipped_entries = true;
                    continue;
                }
            };
            if is_link_or_reparse(&metadata) {
                state.skipped_links = state.skipped_links.saturating_add(1);
                continue;
            }
            if metadata.is_dir() {
                child_directories.push(path);
            }
        }
        if skipped_entries {
            state.warn(
                &relative,
                "directory-partially-unreadable",
                "目录中的部分条目无法读取，已跳过。",
            );
        }
        if depth >= MAX_SCAN_DEPTH {
            if !child_directories.is_empty() {
                state.record_limit(ScanLimitKind::DepthLimit, MAX_SCAN_DEPTH, depth, &relative);
            }
            continue;
        }
        child_directories.sort();
        for child in child_directories.into_iter().rev() {
            stack.push((child, depth + 1));
        }
    }
    WorktreeWalk {
        directories: state.directories,
        warnings: state.warnings,
        visited_directories: state.visited_directories,
        filtered_directories: state.filtered_directories,
        skipped_links: state.skipped_links,
        limit_hits: state.limit_hits,
        warnings_omitted: state.warnings_omitted,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const HASH: &str = "1111111111111111111111111111111111111111";

    #[test]
    fn default_scan_directory_filter_matches_known_names_case_insensitively() {
        for name in [
            "node_modules",
            "build",
            "dist",
            "target",
            ".next",
            ".turbo",
            ".hg",
            ".svn",
        ] {
            assert!(
                is_default_ignored_scan_directory_name(name),
                "{name} should be filtered"
            );
        }
        assert!(is_default_ignored_scan_directory_name("Node_Modules"));
        assert!(is_default_ignored_scan_directory_name("TARGET"));
        assert!(!is_default_ignored_scan_directory_name("src"));
        assert!(!is_default_ignored_scan_directory_name("build-system"));
        assert!(!is_default_ignored_scan_directory_name("mybuild"));
    }

    #[test]
    fn warning_cap_omits_records_without_creating_a_coverage_limit_hit() {
        let mut state = WalkState {
            directories: Vec::new(),
            warnings: Vec::new(),
            visited_directories: 0,
            filtered_directories: 0,
            skipped_links: 0,
            limit_hits: Vec::new(),
            warnings_omitted: 0,
        };
        for _ in 0..(MAX_SCAN_WARNINGS + 2) {
            state.warn("nested", "directory-unreadable", "cannot read");
        }
        assert_eq!(state.warnings.len(), MAX_SCAN_WARNINGS);
        assert_eq!(state.warnings_omitted, 2);
        assert!(state.limit_hits.is_empty());
    }

    #[test]
    fn parses_porcelain_v2_branch_entries_untracked_and_conflicts() {
        let output = [
            "# branch.oid 1111111111111111111111111111111111111111",
            "# branch.head main",
            "# branch.upstream origin/main",
            "# branch.ab +1 -0",
            "1 M. N... 100644 100644 100644 aaa aaa staged.txt",
            "1 .M N... 100644 100644 100644 aaa aaa modified.txt",
            "2 R. N... 100644 100644 100644 aaa aaa R100 new.txt\told.txt",
            "u UU N... 100644 100644 100644 100644 aaa aaa aaa conflicted.txt",
            "? untracked.txt",
        ]
        .join("\n");
        let parsed = parse_status(&output).unwrap();
        assert!(matches!(
            parsed.head,
            ObservedHead::Branch { ref name, unborn: false, ref oid }
                if name == "main" && oid.as_deref() == Some(HASH)
        ));
        assert_eq!(
            parsed.working_tree,
            WorkingTreeStatus {
                clean: false,
                staged: 2,
                modified: 1,
                untracked: 1,
                conflicted: 1,
            }
        );
    }

    #[test]
    fn parses_clean_unborn_and_detached_heads() {
        let clean = parse_status(&format!("# branch.oid {HASH}\n# branch.head main\n")).unwrap();
        assert_eq!(
            clean.working_tree,
            WorkingTreeStatus {
                clean: true,
                staged: 0,
                modified: 0,
                untracked: 0,
                conflicted: 0,
            }
        );

        let unborn =
            parse_status("# branch.oid (initial)\n# branch.head main\n? notes.txt\n").unwrap();
        assert!(matches!(
            unborn.head,
            ObservedHead::Branch { ref name, unborn: true, oid: None } if name == "main"
        ));
        assert!(!unborn.working_tree.clean);
        assert_eq!(unborn.working_tree.untracked, 1);

        let detached =
            parse_status(&format!("# branch.oid {HASH}\n# branch.head (detached)\n")).unwrap();
        assert!(matches!(detached.head, ObservedHead::Detached { ref oid } if oid == HASH));
    }

    #[test]
    fn rejects_unrecognised_status_records_and_missing_branch_headers() {
        let error = parse_status("# branch.oid (initial)\n? file\n")
            .err()
            .unwrap();
        assert_eq!(error.code, "git-output-unreadable");
        let error = parse_status("weird-record\n").err().unwrap();
        assert_eq!(error.code, "git-output-unreadable");
        let error = parse_status("# branch.oid (initial)\n# branch.head main\nZ nonsense\n")
            .err()
            .unwrap();
        assert_eq!(error.code, "git-output-unreadable");
        let error = parse_status("# branch.oid (initial)\n# branch.head (detached)\n")
            .err()
            .unwrap();
        assert_eq!(error.code, "git-output-unreadable");
    }

    #[test]
    fn parses_latest_commit_using_the_committer_timestamp() {
        let commit =
            parse_recent_commit(&format!("{HASH}\u{0}initial commit\u{0} 1700000000\n")).unwrap();
        assert_eq!(commit.hash, HASH);
        assert_eq!(commit.subject, "initial commit");
        assert_eq!(commit.committed_at, 1_700_000_000_000);
        assert!(parse_recent_commit("not-a-hash\u{0}subject\u{0}1\n").is_err());
    }

    #[test]
    fn parses_and_deduplicates_remote_evidence_while_removing_credentials() {
        let output = [
            "origin\thttps://user:secret-token@example.com/team/app.git (fetch)",
            "origin\thttps://user:secret-token@example.com/team/app.git (push)",
            "upstream\tgit@example.com:team/upstream.git (fetch)",
            "upstream\tgit@example.com:team/upstream.git (push)",
        ]
        .join("\n");
        let remotes = parse_remotes(&output).unwrap();
        assert_eq!(remotes.len(), 2);
        assert_eq!(remotes[0].name, "origin");
        assert_eq!(remotes[0].url, "https://example.com/team/app.git");
        assert!(remotes[0].redacted);
        assert_eq!(remotes[1].url, "git@example.com:team/upstream.git");
        assert!(!remotes[1].redacted);
        assert!(parse_remotes("malformed line").is_err());
    }

    #[test]
    fn sanitizes_url_userinfo_queries_and_fragments() {
        assert_eq!(
            sanitize_remote_url("https://user:token@example.com/team/app.git?access_token=x#y"),
            ("https://example.com/team/app.git".to_string(), true)
        );
        assert_eq!(
            sanitize_remote_url("ssh://git@example.com/team/app.git"),
            ("ssh://example.com/team/app.git".to_string(), true)
        );
        assert_eq!(
            sanitize_remote_url("https://example.com/team/app.git"),
            ("https://example.com/team/app.git".to_string(), false)
        );
        assert_eq!(
            sanitize_remote_url("git@example.com:team/app.git"),
            ("git@example.com:team/app.git".to_string(), false)
        );
        assert_eq!(
            sanitize_remote_url("file:///C:/repos/app.git"),
            ("file:///C:/repos/app.git".to_string(), false)
        );
    }

    #[test]
    fn normalizes_remote_hint_keys_across_equivalent_url_forms() {
        let expected = Some("example.com/team/app".to_string());
        assert_eq!(
            normalize_remote_key("https://example.com/team/app.git"),
            expected
        );
        assert_eq!(
            normalize_remote_key("https://user:token@EXAMPLE.COM:443/team/app/"),
            expected
        );
        assert_eq!(
            normalize_remote_key("git@example.com:team/app.git"),
            expected
        );
        assert_eq!(
            normalize_remote_key("ssh://git@example.com/team/app"),
            expected
        );
        assert_ne!(
            normalize_remote_key("https://example.com/team/other.git"),
            expected
        );
        assert_ne!(
            normalize_remote_key("https://example.org/team/app.git"),
            expected
        );
        assert_eq!(
            normalize_remote_key("ssh://git@example.com:2222/team/app.git"),
            Some("example.com:2222/team/app".to_string())
        );
        assert!(normalize_remote_key("").is_none());
        assert_eq!(
            normalize_remote_key("C:\\repos\\origin.git"),
            normalize_remote_key("file:///C:/repos/origin")
        );
    }

    #[test]
    fn remote_locator_normalization_groups_equivalent_network_forms_without_claiming_identity() {
        let expected = NormalizedRemoteLocator {
            locator: "example.com/team/app".to_string(),
            kind: RemoteLocatorKind::Network,
        };
        for raw in [
            "https://example.com/team/app.git",
            "https://EXAMPLE.com:443/team/app/",
            "http://example.com:80/team/app.git",
            "git://example.com:9418/team/app",
            "ssh://git@example.com:22/team/app.git",
            "ssh://git@example.com/team/app",
            "git@example.com:team/app.git",
            "git@example.com:team/app",
            "https://user:secret-token@example.com/team/app.git?access_token=leaked#frag",
        ] {
            let normalized = normalize_remote_locator(raw).unwrap();
            assert_eq!(normalized, expected, "raw={raw}");
            assert!(!normalized.locator.contains("secret"));
            assert!(!normalized.locator.contains("leaked"));
            assert!(!normalized.locator.contains("git@"));
        }
        // Path case is preserved; non-default ports and different host/path stay distinct.
        assert_eq!(
            normalize_remote_locator("https://example.com/team/App.git")
                .unwrap()
                .locator,
            "example.com/team/App"
        );
        assert_eq!(
            normalize_remote_locator("ssh://git@example.com:2222/team/app.git")
                .unwrap()
                .locator,
            "example.com:2222/team/app"
        );
        assert_ne!(
            normalize_remote_locator("https://example.com/team/other.git"),
            Some(expected.clone())
        );
        assert_ne!(
            normalize_remote_locator("https://example.org/team/app.git"),
            Some(expected)
        );
    }

    #[test]
    fn remote_locator_normalization_handles_local_paths_and_unusual_urls_conservatively() {
        let windows_path = normalize_remote_locator("C:\\repos\\origin.git").unwrap();
        let file_url = normalize_remote_locator("file:///C:/repos/origin/").unwrap();
        assert_eq!(windows_path, file_url);
        assert_eq!(windows_path.kind, RemoteLocatorKind::Local);
        assert!(windows_path.locator.starts_with("local:"));
        let relative = normalize_remote_locator("../remotes/origin.git").unwrap();
        assert_eq!(relative.kind, RemoteLocatorKind::Local);
        assert!(relative.locator.ends_with("../remotes/origin"));
        // Unsupported URL shapes are kept as a generic raw locator (still confirmable),
        // never dropped silently or treated as a network identity.
        let generic = normalize_remote_locator("https://example.com").unwrap();
        assert_eq!(generic.kind, RemoteLocatorKind::Generic);
        assert_eq!(generic.locator, "raw:https://example.com");
        let malformed_scp = normalize_remote_locator("git@example.com:").unwrap();
        assert_eq!(malformed_scp.kind, RemoteLocatorKind::Generic);
        assert!(!malformed_scp.locator.contains("git@"));
        assert!(normalize_remote_locator("   ").is_none());
        // A bare host/path text is treated as a local path key, never as a network remote.
        let local_like_network = normalize_remote_locator("example.com/team/app").unwrap();
        assert_eq!(local_like_network.kind, RemoteLocatorKind::Local);
        assert!(local_like_network.locator.starts_with("local:"));
        assert_ne!(local_like_network.locator, "example.com/team/app");
    }

    #[test]
    fn confirmed_locators_are_sanitized_without_surfacing_credentials_or_ssh_userinfo() {
        assert_eq!(
            sanitize_confirmed_locator(
                "https://user:secret-token@Example.COM:443/team/app.git?access_token=leak#frag"
            ),
            "https://Example.COM:443/team/app.git"
        );
        assert_eq!(
            sanitize_confirmed_locator("git@example.com:team/app.git"),
            "example.com:team/app.git"
        );
        assert_eq!(
            sanitize_confirmed_locator("user:pass@example.com:team/app.git"),
            "example.com:team/app.git"
        );
        assert_eq!(
            sanitize_confirmed_locator("  C:\\repos\\app.git  "),
            "C:\\repos\\app.git"
        );
        // Protocol-relative and scheme-less URL-shaped inputs are hardened too.
        assert_eq!(
            sanitize_confirmed_locator(
                "//user:token@example.com/team/app.git?access_token=leak#frag"
            ),
            "//example.com/team/app.git"
        );
        assert_eq!(
            sanitize_confirmed_locator("example.com/team/app.git?access_token=leak#frag"),
            "example.com/team/app.git"
        );
        assert_eq!(
            sanitize_confirmed_locator("git@example.com:team/app.git?token=leak#frag"),
            "example.com:team/app.git"
        );
        assert_eq!(
            sanitize_confirmed_locator("user:pass@example.com/team/app.git?token=leak"),
            "example.com/team/app.git"
        );
        // Genuine local filesystem paths are not mangled: '#' may be a filename character.
        assert_eq!(
            sanitize_confirmed_locator("C:\\repos\\app#1.git"),
            "C:\\repos\\app#1.git"
        );
        assert_eq!(
            sanitize_confirmed_locator(".\\relative\\app#1.git"),
            ".\\relative\\app#1.git"
        );
        assert_eq!(
            sanitize_confirmed_locator("\\\\server\\share\\app#1.git"),
            "\\\\server\\share\\app#1.git"
        );
        // A '?' tail is never part of a normal Windows path name, so it is still dropped.
        assert_eq!(
            sanitize_confirmed_locator("C:\\repos\\app.git?token=leak"),
            "C:\\repos\\app.git"
        );
        // `file://` is a scheme URL: query/fragment are stripped and the path survives.
        assert_eq!(
            sanitize_confirmed_locator("file:///C:/repos/app.git?token=leak#frag"),
            "file:///C:/repos/app.git"
        );
        // A plain local relative path with '@' but no URL-like colon is kept untouched.
        assert_eq!(
            sanitize_confirmed_locator("docs@v2/repo.git"),
            "docs@v2/repo.git"
        );
        assert_eq!(sanitize_confirmed_locator("   "), "");
    }

    #[test]
    fn shared_remote_hints_are_only_hints_between_candidates() {
        let snapshot = |url: &str| GitSnapshot {
            head: ObservedHead::Branch {
                name: "main".to_string(),
                unborn: false,
                oid: Some(HASH.to_string()),
            },
            working_tree: WorkingTreeStatus {
                clean: true,
                staged: 0,
                modified: 0,
                untracked: 0,
                conflicted: 0,
            },
            recent_commit: None,
            remotes: vec![ObservedRemote {
                name: "origin".to_string(),
                url: url.to_string(),
                redacted: false,
            }],
            observed_at: 1,
        };
        let mut candidates = vec![
            ProjectCandidate {
                root_path: "C:/one".to_string(),
                canonical_path_hash: "one".to_string(),
                suggested_name: "one".to_string(),
                git: snapshot("https://example.com/team/app.git"),
                shared_remote_hints: Vec::new(),
            },
            ProjectCandidate {
                root_path: "C:/two".to_string(),
                canonical_path_hash: "two".to_string(),
                suggested_name: "two".to_string(),
                git: snapshot("git@example.com:team/app.git"),
                shared_remote_hints: Vec::new(),
            },
        ];
        attach_shared_remote_hints(&mut candidates);
        assert_eq!(candidates[0].shared_remote_hints.len(), 1);
        assert_eq!(candidates[1].shared_remote_hints.len(), 1);
        assert_eq!(
            candidates[0].shared_remote_hints[0].shared_with_candidates,
            1
        );
        assert_ne!(
            candidates[0].canonical_path_hash,
            candidates[1].canonical_path_hash
        );

        candidates.truncate(1);
        attach_shared_remote_hints(&mut candidates);
        assert!(candidates[0].shared_remote_hints.is_empty());

        let one = ProjectCandidate {
            root_path: "C:/one".to_string(),
            canonical_path_hash: "one".to_string(),
            suggested_name: "one".to_string(),
            git: snapshot("https://example.com/team/app.git"),
            shared_remote_hints: Vec::new(),
        };
        let mut duplicates = vec![one.clone(), one];
        attach_shared_remote_hints(&mut duplicates);
        assert_eq!(
            duplicates[0].shared_remote_hints[0].shared_with_candidates,
            1
        );
    }

    #[test]
    fn canonical_hash_is_stable_and_matches_canonical_identity() {
        let tmp = tempfile::tempdir().unwrap();
        let nested = tmp.path().join("a").join("b");
        fs::create_dir_all(&nested).unwrap();
        let canonical = canonical_fs_path(&nested).unwrap();
        let again = canonical_fs_path(&tmp.path().join("a").join(".").join("b")).unwrap();
        assert_eq!(canonical, again);
        assert_eq!(canonical_path_hash(&canonical), canonical_path_hash(&again));
        assert_eq!(canonical_path_hash(&canonical).len(), 64);
        assert!(!canonical_path_hash(&canonical).is_empty());
    }

    struct CountingReader {
        data: Vec<u8>,
        position: usize,
    }

    impl AsyncRead for CountingReader {
        fn poll_read(
            self: std::pin::Pin<&mut Self>,
            _context: &mut std::task::Context<'_>,
            buffer: &mut tokio::io::ReadBuf<'_>,
        ) -> std::task::Poll<std::io::Result<()>> {
            let this = self.get_mut();
            let remaining = &this.data[this.position..];
            let take = remaining.len().min(buffer.remaining());
            buffer.put_slice(&remaining[..take]);
            this.position += take;
            std::task::Poll::Ready(Ok(()))
        }
    }

    #[tokio::test]
    async fn bounded_reader_rejects_at_the_cap_without_consuming_the_whole_stream() {
        let mut reader = CountingReader {
            data: vec![b'x'; 256 * 1024],
            position: 0,
        };
        let error = read_bounded(&mut reader, 1024).await.unwrap_err();
        assert!(matches!(error, BoundedReadError::TooLarge));
        assert_eq!(
            reader.position,
            8 * 1024,
            "only one fixed 8 KiB chunk may be pulled before the 1 KiB cap is rejected"
        );
        assert!(reader.position < reader.data.len());

        let mut small = CountingReader {
            data: b"ok".to_vec(),
            position: 0,
        };
        assert_eq!(read_bounded(&mut small, 1024).await.unwrap(), b"ok");
        let mut exact = CountingReader {
            data: vec![b'y'; 1024],
            position: 0,
        };
        assert_eq!(read_bounded(&mut exact, 1024).await.unwrap().len(), 1024);
    }

    #[tokio::test]
    async fn oversized_git_output_is_killed_at_a_small_limit_instead_of_buffering_to_eof() {
        let tmp = tempfile::tempdir().unwrap();
        let repo = tmp.path();
        let run_fixture = |args: &[&str]| {
            std::process::Command::new("git")
                .args(args)
                .current_dir(repo)
                .env("LC_ALL", "C")
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status()
                .expect("git fixture command must start")
        };
        assert!(run_fixture(&["init", "-q", "-b", "main"]).success());
        let message = "s".repeat(128 * 1024);
        fs::write(repo.join("message.txt"), format!("{message}\n")).unwrap();
        assert!(run_fixture(&[
            "-c",
            "commit.gpgsign=false",
            "-c",
            "user.name=Bounded Test",
            "-c",
            "user.email=bounded@example.invalid",
            "commit",
            "--allow-empty",
            "--no-gpg-sign",
            "--cleanup=verbatim",
            "-F",
            "message.txt",
        ])
        .success());

        let result = run_git_bytes_with_limit(
            repo,
            &[
                "log",
                "-z",
                "--no-show-signature",
                "--no-color",
                "--format=%H%x09%ct%x09%s",
                "HEAD",
                "--",
            ],
            4096,
        )
        .await;
        assert!(matches!(result, Err(GitExecError::TooLarge)));
    }
}
