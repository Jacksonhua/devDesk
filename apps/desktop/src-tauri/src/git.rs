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
use tokio::process::Command;

use crate::domain::{
    GitSnapshot, ObservedHead, ObservedRemote, PathIssue, ProjectCandidate, ProjectError,
    RecentCommit, ScanWarning, SharedRemoteHint, WorkingTreeStatus,
};

pub const MAX_SCAN_DEPTH: usize = 8;
pub const MAX_SCAN_DIRECTORIES: usize = 5_000;
pub const MAX_SCAN_WORKTREES: usize = 200;
pub const MAX_SCAN_WARNINGS: usize = 100;
const GIT_TIMEOUT: Duration = Duration::from_secs(15);
const MAX_GIT_OUTPUT_BYTES: usize = 16 * 1024 * 1024;

pub struct GitObservation {
    pub canonical_root: PathBuf,
    pub snapshot: GitSnapshot,
}

pub struct WorktreeWalk {
    pub directories: Vec<PathBuf>,
    pub warnings: Vec<ScanWarning>,
    pub truncated: bool,
}

#[derive(Debug)]
enum GitExecError {
    Spawn(String),
    Timeout,
    TooLarge,
}

struct GitOutput {
    success: bool,
    code: Option<i32>,
    stdout: String,
    stderr: String,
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

async fn run_git(cwd: &Path, args: &[&str]) -> Result<GitOutput, GitExecError> {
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

    let output = match tokio::time::timeout(GIT_TIMEOUT, command.output()).await {
        Err(_) => return Err(GitExecError::Timeout),
        Ok(Err(error)) => return Err(GitExecError::Spawn(error.to_string())),
        Ok(Ok(output)) => output,
    };
    if output.stdout.len() > MAX_GIT_OUTPUT_BYTES || output.stderr.len() > MAX_GIT_OUTPUT_BYTES {
        return Err(GitExecError::TooLarge);
    }
    Ok(GitOutput {
        success: output.status.success(),
        code: output.status.code(),
        stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
        stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
    })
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
fn map_failed_output(output: &GitOutput) -> ProjectError {
    let stderr = output.stderr.to_lowercase();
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
                output
                    .code
                    .map(|code| code.to_string())
                    .unwrap_or_else(|| "未知".to_string())
            ),
        )
    }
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

/// Normalizes an observed remote URL into a hint-only comparison key:
/// host + path, ignoring scheme/user/port-default/`.git` suffix/trailing slash.
/// It is never persisted as a ProjectRepo association or used to merge Projects.
pub(crate) fn normalize_remote_key(raw: &str) -> Option<String> {
    let (sanitized, _) = sanitize_remote_url(raw);
    let value = sanitized.trim().trim_end_matches('/');
    if value.is_empty() {
        return None;
    }
    if let Some(index) = value.find("://") {
        let scheme = value[..index].to_ascii_lowercase();
        let rest = &value[index + 3..];
        if scheme == "file" {
            return normalize_local_key(rest);
        }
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
        let port = match (scheme.as_str(), port) {
            ("http", Some("80"))
            | ("https", Some("443"))
            | ("ssh", Some("22"))
            | ("git", Some("9418")) => None,
            (_, other) => other,
        };
        return Some(match port {
            Some(port) => format!("{host}:{port}/{path}"),
            None => format!("{host}/{path}"),
        });
    }
    if let Some((authority, path)) = split_scp_like(value) {
        let host = authority
            .rsplit('@')
            .next()
            .unwrap_or(authority)
            .to_ascii_lowercase();
        let path = normalize_repo_path(path);
        if host.is_empty() || path.is_empty() {
            return None;
        }
        return Some(format!("{host}/{path}"));
    }
    normalize_local_key(value)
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
    truncated: bool,
    visited: usize,
    stop: bool,
}

impl WalkState {
    fn warn(&mut self, directory: &str, code: &str, message: &str) {
        if self.warnings.len() >= MAX_SCAN_WARNINGS {
            self.truncated = true;
            self.stop = true;
            return;
        }
        self.warnings.push(ScanWarning {
            directory: directory.to_string(),
            code: code.to_string(),
            message: message.to_string(),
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
pub fn find_worktree_directories(scan_root: &Path) -> WorktreeWalk {
    let mut state = WalkState {
        directories: Vec::new(),
        warnings: Vec::new(),
        truncated: false,
        visited: 0,
        stop: false,
    };
    let mut stack: Vec<(PathBuf, usize)> = vec![(scan_root.to_path_buf(), 0)];
    while let Some((directory, depth)) = stack.pop() {
        if state.stop {
            break;
        }
        if state.visited >= MAX_SCAN_DIRECTORIES {
            let relative = relative_directory(scan_root, &directory);
            state.warn(
                &relative,
                "directory-limit",
                "已达到目录访问上限，其余目录未扫描。",
            );
            state.truncated = true;
            break;
        }
        state.visited += 1;
        let relative = relative_directory(scan_root, &directory);

        if fs::symlink_metadata(directory.join(".git")).is_ok() {
            if state.directories.len() >= MAX_SCAN_WORKTREES {
                state.warn(
                    &relative,
                    "worktree-limit",
                    "已达到工作副本数量上限，其余目录未扫描。",
                );
                state.truncated = true;
                break;
            }
            state.directories.push(directory);
            // Do not descend into a worktree: monorepo subdirectories are not roots.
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
                let child_relative = relative_directory(scan_root, &path);
                state.warn(
                    &child_relative,
                    "link-skipped",
                    "符号链接或重解析点未跟随，以避免路径循环或越界扫描。",
                );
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
                let message =
                    format!("已达到递归深度上限（{MAX_SCAN_DEPTH} 层），未继续向下扫描。");
                state.warn(&relative, "max-depth", &message);
                state.truncated = true;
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
        truncated: state.truncated,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const HASH: &str = "1111111111111111111111111111111111111111";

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
}
