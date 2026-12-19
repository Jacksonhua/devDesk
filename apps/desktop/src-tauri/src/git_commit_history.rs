//! Read-only local Git commit-history collector (task 0010, ADR-0021).
//!
//! The collector only reads and normalizes. It never writes SQLite: the application service
//! (`sources::record_git_path_refresh`) owns the transaction that persists the events, cursor
//! and Source coverage together.
//!
//! Observation model:
//! * The first successful observation establishes a baseline for one ProjectPath. It imports
//!   at most [`GIT_HISTORY_BACKFILL_MAX_COMMITS`] of the newest HEAD-reachable commits whose
//!   committer timestamp is at or after `now - GIT_HISTORY_BACKFILL_WINDOW_MS` (inclusive
//!   lower bound; no upper bound, so a skewed future committer timestamp is not clamped).
//!   Every imported commit is marked Historical Backfill. Older commits are never imported.
//!   Local branch tips at baseline are stored only as exclusion anchors, not imported.
//! * Later observations compare the validated HEAD with the previous observed HEAD and the
//!   fixed baseline anchors using Git reachability (`git log HEAD ^previous ^anchor...`).
//!   They do not use a wall-clock `--since` window, so new commits with an unusual (older or
//!   future) committer timestamp are still found. Only genuinely not-yet-reachable-from-seen
//!   tips commits are returned; ActivityEvent dedupe is the final idempotence guard.

use std::collections::BTreeSet;
use std::path::Path;

use crate::domain::ProjectError;
use crate::git::{map_failed_raw_output, run_git_safe};

pub const GIT_COMMIT_EVENT_TYPE: &str = "GIT_COMMIT_CREATED";
pub const GIT_COMMIT_TIME_SOURCE: &str = "git_committer";
pub const GIT_HISTORY_BACKFILL_WINDOW_DAYS: i64 = 30;
pub const GIT_HISTORY_BACKFILL_WINDOW_MS: i64 =
    GIT_HISTORY_BACKFILL_WINDOW_DAYS * 24 * 60 * 60 * 1000;
pub const GIT_HISTORY_BACKFILL_MAX_COMMITS: usize = 200;
pub const GIT_COMMIT_TITLE_MAX_CHARS: usize = 200;
/// A guard against an unbounded revision-exclusion argument list. Repositories with more
/// local branches than this at first observation fail the history scope honestly; the rest
/// of the Git path observation still succeeds and is reported as unrefreshed coverage.
pub const GIT_HISTORY_MAX_BASELINE_ANCHORS: usize = 256;

/// Only `%H`, `%ct` and `%s` are requested: full commit id, committer epoch seconds and the
/// subject. The body, author identity/email and author timestamp are deliberately not read.
const LOG_FORMAT: &str = "%H%x09%ct%x09%s";
const EMPTY_COMMIT_TITLE: &str = "（无提交主题）";
const UNREADABLE_MESSAGE: &str = "Git 提交历史输出格式无法识别，本次没有更新 Activity。";

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct GitCommitCursorState {
    pub project_path_id: String,
    pub last_observed_head_oid: Option<String>,
    pub generation: i64,
    pub baseline_anchors: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ParsedCommit {
    oid: String,
    committer_at_ms: i64,
    raw_subject: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct PlannedGitCommit {
    pub oid: String,
    pub occurred_at: i64,
    pub title: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct GitCommitHistoryPlan {
    /// The validated observed HEAD this read was for; `None` is a confirmed unborn HEAD.
    pub head_oid: Option<String>,
    pub commits: Vec<PlannedGitCommit>,
    pub is_backfilled: bool,
    /// True only for the first successful history observation of this ProjectPath.
    pub establish_baseline: bool,
    /// Baseline exclusion tips to persist only when `establish_baseline` is true.
    pub baseline_anchors: Vec<String>,
}

fn unreadable_history() -> ProjectError {
    ProjectError::new("git-history-unreadable", UNREADABLE_MESSAGE)
}

/// Full SHA-1 (40 hex) or SHA-256 (64 hex), normalized to lowercase. Abbreviated or mixed
/// odd-length strings are rejected: `source_id` and dedupe keys always use the full OID.
fn normalize_oid(raw: &str) -> Option<String> {
    if !matches!(raw.len(), 40 | 64) || !raw.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    Some(raw.to_ascii_lowercase())
}

fn parse_committer_milliseconds(raw: &[u8]) -> Option<i64> {
    let text = std::str::from_utf8(raw).ok()?;
    let digits = text.strip_prefix('-').unwrap_or(text);
    if digits.is_empty() || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    text.parse::<i64>().ok()?.checked_mul(1000)
}

fn parse_commit_record(record: &[u8]) -> Result<ParsedCommit, ProjectError> {
    let first_tab = record
        .iter()
        .position(|byte| *byte == b'\t')
        .ok_or_else(unreadable_history)?;
    let rest = &record[first_tab + 1..];
    let second_tab = rest
        .iter()
        .position(|byte| *byte == b'\t')
        .ok_or_else(unreadable_history)?;
    let oid_text = std::str::from_utf8(&record[..first_tab]).map_err(|_| unreadable_history())?;
    let oid = normalize_oid(oid_text).ok_or_else(unreadable_history)?;
    let committer_at_ms =
        parse_committer_milliseconds(&rest[..second_tab]).ok_or_else(unreadable_history)?;
    // The subject is the final field and may contain tabs, newlines and other control bytes.
    // Only the NUL record delimiter separates commits; never split fields on a newline.
    let raw_subject = String::from_utf8_lossy(&rest[second_tab + 1..]).into_owned();
    Ok(ParsedCommit {
        oid,
        committer_at_ms,
        raw_subject,
    })
}

/// Parses `git log -z --format=%H%x09%ct%x09%s` output. Git terminates every record (and
/// nothing inside a record) with NUL. A truncated stream without the final NUL, an interior
/// empty record, a bad OID or a bad committer timestamp is rejected as a whole instead of
/// producing a partial history batch.
fn parse_commit_log(output: &[u8]) -> Result<Vec<ParsedCommit>, ProjectError> {
    if output.is_empty() {
        return Ok(Vec::new());
    }
    if output.last() != Some(&0) {
        return Err(unreadable_history());
    }
    let mut commits = Vec::new();
    let mut records = output.split(|byte| *byte == 0);
    while let Some(record) = records.next() {
        if record.is_empty() {
            // The single empty segment after the trailing NUL is the only allowed empty one.
            if !commits.is_empty() && records.clone().next().is_none() {
                break;
            }
            return Err(unreadable_history());
        }
        commits.push(parse_commit_record(record)?);
    }
    Ok(commits)
}

fn is_format_or_control(character: char) -> bool {
    character.is_control()
        || matches!(
            character,
            '\u{061c}'
                | '\u{200b}'..='\u{200f}'
                | '\u{202a}'..='\u{202e}'
                | '\u{2060}'..='\u{206f}'
                | '\u{feff}'
        )
}

/// Produces a safe, single-line title from the commit subject only. Whitespace, C0/C1
/// controls and bidi/zero-width format characters become separators; runs are collapsed and
/// trimmed. Long subjects are truncated by Unicode scalar count with an ellipsis. An empty
/// or control-only subject gets an explicit nonblank stand-in; no body or identity is read.
fn sanitize_commit_title(raw: &str) -> String {
    let mut cleaned = String::new();
    let mut pending_space = false;
    for character in raw.chars() {
        if character.is_whitespace() || is_format_or_control(character) {
            pending_space = !cleaned.is_empty();
            continue;
        }
        if pending_space {
            cleaned.push(' ');
            pending_space = false;
        }
        cleaned.push(character);
    }
    if cleaned.is_empty() {
        return EMPTY_COMMIT_TITLE.to_string();
    }
    if cleaned.chars().count() <= GIT_COMMIT_TITLE_MAX_CHARS {
        return cleaned;
    }
    let mut truncated: String = cleaned
        .chars()
        .take(GIT_COMMIT_TITLE_MAX_CHARS - 1)
        .collect();
    truncated.push('…');
    truncated
}

fn planned_commit(commit: ParsedCommit) -> PlannedGitCommit {
    PlannedGitCommit {
        oid: commit.oid,
        occurred_at: commit.committer_at_ms,
        title: sanitize_commit_title(&commit.raw_subject),
    }
}

async fn read_local_branch_tips(root: &Path) -> Result<BTreeSet<String>, ProjectError> {
    let output = run_git_safe(
        root,
        &["for-each-ref", "--format=%(objectname)", "refs/heads"],
    )
    .await?;
    if !output.success {
        return Err(map_failed_raw_output(&output));
    }
    let mut tips = BTreeSet::new();
    for line in output.stdout.split(|byte| *byte == b'\n') {
        let line = line.strip_suffix(b"\r").unwrap_or(line);
        if line.is_empty() {
            continue;
        }
        let text = std::str::from_utf8(line).map_err(|_| unreadable_history())?;
        let oid = normalize_oid(text).ok_or_else(unreadable_history)?;
        tips.insert(oid);
        if tips.len() > GIT_HISTORY_MAX_BASELINE_ANCHORS {
            return Err(ProjectError::new(
                "git-history-boundary-too-large",
                "Git 本地分支引用过多，无法安全建立有界的提交历史基线。",
            ));
        }
    }
    Ok(tips)
}

async fn read_log(root: &Path, args: &[&str]) -> Result<Vec<ParsedCommit>, ProjectError> {
    let output = run_git_safe(root, args).await?;
    if !output.success {
        return Err(map_failed_raw_output(&output));
    }
    parse_commit_log(&output.stdout)
}

async fn read_initial_backfill(
    root: &Path,
    head_oid: &str,
    now: i64,
) -> Result<Vec<PlannedGitCommit>, ProjectError> {
    let max_count = GIT_HISTORY_BACKFILL_MAX_COMMITS.to_string();
    let format_argument = format!("--format={LOG_FORMAT}");
    let parsed = read_log(
        root,
        &[
            "log",
            "-z",
            "--no-show-signature",
            "--no-color",
            format_argument.as_str(),
            "-n",
            max_count.as_str(),
            head_oid,
            "--",
        ],
    )
    .await?;
    let cutoff = now.saturating_sub(GIT_HISTORY_BACKFILL_WINDOW_MS);
    // Git's default log order is newest-first, and `-n` already bounded the inspected set.
    // Filtering the lower bound here (rather than with a Git date approximation) keeps the
    // inclusive boundary exact and avoids treating a future skewed timestamp as outside.
    Ok(parsed
        .into_iter()
        .filter(|commit| commit.committer_at_ms >= cutoff)
        .take(GIT_HISTORY_BACKFILL_MAX_COMMITS)
        .map(planned_commit)
        .collect())
}

async fn read_incremental(
    root: &Path,
    head_oid: &str,
    last_observed_head_oid: Option<&str>,
    baseline_anchors: &[String],
) -> Result<Vec<PlannedGitCommit>, ProjectError> {
    let mut arguments = vec![
        "log".to_string(),
        "-z".to_string(),
        "--no-show-signature".to_string(),
        "--no-color".to_string(),
        format!("--format={LOG_FORMAT}"),
        "--reverse".to_string(),
        head_oid.to_string(),
    ];
    if let Some(last) = last_observed_head_oid {
        arguments.push(format!("^{last}"));
    }
    for anchor in baseline_anchors {
        arguments.push(format!("^{anchor}"));
    }
    arguments.push("--".to_string());
    let refs: Vec<&str> = arguments.iter().map(String::as_str).collect();
    let parsed = read_log(root, &refs).await?;
    let mut seen = BTreeSet::new();
    Ok(parsed
        .into_iter()
        .filter(|commit| seen.insert(commit.oid.clone()))
        .map(planned_commit)
        .collect())
}

/// Reads one ProjectPath's history for an already validated HEAD observation.
///
/// `observed_head_oid` comes from the successful `observe_worktree` snapshot, so collection
/// is tied to the commit the observation actually saw even if a user moves HEAD concurrently.
pub(crate) async fn collect_commit_history(
    root: &Path,
    observed_head_oid: Option<&str>,
    cursor: Option<&GitCommitCursorState>,
    now: i64,
) -> Result<GitCommitHistoryPlan, ProjectError> {
    let head_oid = match observed_head_oid {
        Some(raw) => Some(normalize_oid(raw).ok_or_else(unreadable_history)?),
        None => None,
    };

    let Some(cursor) = cursor else {
        let mut anchors = read_local_branch_tips(root).await?;
        if let Some(head) = &head_oid {
            anchors.insert(head.clone());
        }
        if anchors.len() > GIT_HISTORY_MAX_BASELINE_ANCHORS {
            return Err(ProjectError::new(
                "git-history-boundary-too-large",
                "Git 本地分支引用过多，无法安全建立有界的提交历史基线。",
            ));
        }
        let commits = match &head_oid {
            Some(head) => read_initial_backfill(root, head, now).await?,
            None => Vec::new(),
        };
        return Ok(GitCommitHistoryPlan {
            head_oid,
            commits,
            is_backfilled: true,
            establish_baseline: true,
            baseline_anchors: anchors.into_iter().collect(),
        });
    };

    let last_observed = match cursor.last_observed_head_oid.as_deref() {
        Some(raw) => Some(normalize_oid(raw).ok_or_else(unreadable_history)?),
        None => None,
    };
    for anchor in &cursor.baseline_anchors {
        if normalize_oid(anchor).as_deref() != Some(anchor.as_str()) {
            return Err(unreadable_history());
        }
    }
    let commits = match &head_oid {
        None => Vec::new(),
        Some(head) if last_observed.as_deref() == Some(head.as_str()) => Vec::new(),
        Some(head) => {
            read_incremental(
                root,
                head,
                last_observed.as_deref(),
                &cursor.baseline_anchors,
            )
            .await?
        }
    };
    Ok(GitCommitHistoryPlan {
        head_oid,
        commits,
        is_backfilled: false,
        establish_baseline: false,
        baseline_anchors: Vec::new(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record(oid: &str, ct: &str, subject: &[u8]) -> Vec<u8> {
        let mut bytes = format!("{oid}\t{ct}\t").into_bytes();
        bytes.extend_from_slice(subject);
        bytes.push(0);
        bytes
    }

    #[test]
    fn parses_nul_records_with_multiline_tabs_control_bytes_and_empty_subject() {
        let sha1 = "a".repeat(40);
        let sha256_upper = "B".repeat(64);
        let mut bytes = record(
            &sha1,
            "1796106600",
            b"line one\nline two\tstill\tthe subject\x07",
        );
        bytes.extend(record(&sha256_upper, "-1", b""));
        let parsed = parse_commit_log(&bytes).unwrap();
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].oid, sha1);
        assert_eq!(parsed[0].committer_at_ms, 1_796_106_600_000);
        assert_eq!(
            parsed[0].raw_subject,
            "line one\nline two\tstill\tthe subject\x07"
        );
        assert_eq!(parsed[1].oid, "b".repeat(64));
        assert_eq!(parsed[1].committer_at_ms, -1_000);
        assert_eq!(parsed[1].raw_subject, "");
        assert!(parse_commit_log(b"").unwrap().is_empty());
    }

    #[test]
    fn rejects_malformed_or_truncated_record_streams_as_a_whole() {
        let oid = "a".repeat(40);
        let mut cases: Vec<Vec<u8>> = vec![
            vec![0], // a lone NUL is not a valid empty log stream
            b"no delimiters".to_vec(),
            format!("{oid}\t1796106600\tsubject").into_bytes(), // no final NUL
            record(&"a".repeat(39), "1", b"short sha"),
            record(&"g".repeat(40), "1", b"non-hex"),
            record(&oid, "1x", b"bad time"),
            record(&oid, "", b"missing time"),
            record(&oid, "9223372036854775807", b"overflow ms"),
        ];
        let mut interior_empty = record(&oid, "1", b"first");
        interior_empty.push(0);
        interior_empty.extend(record(&oid, "2", b"second"));
        cases.push(interior_empty);
        for malformed in cases {
            assert_eq!(
                parse_commit_log(&malformed).unwrap_err().code,
                "git-history-unreadable"
            );
        }
    }

    #[test]
    fn sanitizes_control_whitespace_long_and_empty_subjects_without_losing_text() {
        assert_eq!(
            sanitize_commit_title("  hello\n\tworld\u{0007}\u{202e}  again  "),
            "hello world again"
        );
        assert_eq!(
            sanitize_commit_title("\u{200b}\u{feff}\n\t\u{0007}"),
            "（无提交主题）"
        );
        assert_eq!(
            sanitize_commit_title("修复 <parser> & \"quoted\" 提交"),
            "修复 <parser> & \"quoted\" 提交"
        );
        let long = "界".repeat(GIT_COMMIT_TITLE_MAX_CHARS + 25);
        let title = sanitize_commit_title(&long);
        assert_eq!(title.chars().count(), GIT_COMMIT_TITLE_MAX_CHARS);
        assert!(title.ends_with('…'));
        assert_eq!(
            sanitize_commit_title(&"x".repeat(GIT_COMMIT_TITLE_MAX_CHARS))
                .chars()
                .count(),
            GIT_COMMIT_TITLE_MAX_CHARS
        );
    }
}
