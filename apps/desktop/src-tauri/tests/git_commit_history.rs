use std::borrow::Cow;
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::Write as _;
use std::path::Path;
use std::process::{Command, Output};

use devdesk_lib::activity::list_visible_activity_events;
use devdesk_lib::database::{database_file, initialize_database, Database};
use devdesk_lib::domain::{ActivityEvent, HealthState};
use devdesk_lib::git_commit_history::{
    GIT_HISTORY_BACKFILL_MAX_COMMITS, GIT_HISTORY_BACKFILL_WINDOW_DAYS,
    GIT_HISTORY_BACKFILL_WINDOW_MS,
};
use devdesk_lib::projects::{
    add_git_root, confirm_candidate, remove_project_path, share_registered_path,
};
use devdesk_lib::sources::{
    get_source, refresh_source, GitPathRefreshRecord, SourceHealthStatus, SyncResult, GIT_SOURCE_ID,
};
use sha2::{Digest, Sha256};
use sqlx::migrate::Migrator;
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use sqlx::Row;
use tempfile::tempdir;

// 2026-12-19T00:00:00Z. The 30-day backfill lower bound is inclusive at
// 2026-11-19T00:00:00Z (1795046400000 ms).
const NOW: i64 = 1_797_638_400_000;
const CUTOFF_MS: i64 = 1_795_046_400_000;

fn git(dir: &Path, args: &[&str], envs: &[(&str, &str)]) -> Output {
    let mut command = Command::new("git");
    command
        .args(args)
        .current_dir(dir)
        .env("LC_ALL", "C")
        .env("GIT_TERMINAL_PROMPT", "0");
    for (key, value) in envs {
        command.env(key, value);
    }
    command
        .output()
        .expect("git executable is required for fixtures")
}

fn git_ok(dir: &Path, args: &[&str]) -> String {
    let output = git(dir, args, &[]);
    assert!(
        output.status.success(),
        "git {:?} failed in {}: {}",
        args,
        dir.display(),
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).trim().to_string()
}

fn init_repo(dir: &Path) {
    fs::create_dir_all(dir).unwrap();
    init_repo_with_format(dir, "sha1");
}

fn init_repo_with_format(dir: &Path, object_format: &str) {
    fs::create_dir_all(dir).unwrap();
    if object_format == "sha1" {
        git_ok(dir, &["init", "-b", "main"]);
    } else {
        git_ok(dir, &["init", "--object-format=sha256", "-b", "main"]);
    }
    git_ok(dir, &["config", "user.name", "DevDesk History Test"]);
    git_ok(
        dir,
        &["config", "user.email", "history-test@example.invalid"],
    );
    git_ok(dir, &["config", "commit.gpgsign", "false"]);
    git_ok(dir, &["config", "core.autocrlf", "false"]);
}

fn commit_at(repo: &Path, subject: &str, author_date: &str, committer_date: &str) -> String {
    let output = git(
        repo,
        &[
            "-c",
            "commit.gpgsign=false",
            "commit",
            "--allow-empty",
            "--no-gpg-sign",
            "-m",
            subject,
        ],
        &[
            ("GIT_AUTHOR_NAME", "History Author"),
            ("GIT_AUTHOR_EMAIL", "author-private@example.invalid"),
            ("GIT_COMMITTER_NAME", "History Committer"),
            ("GIT_COMMITTER_EMAIL", "committer-private@example.invalid"),
            ("GIT_AUTHOR_DATE", author_date),
            ("GIT_COMMITTER_DATE", committer_date),
        ],
    );
    assert!(
        output.status.success(),
        "fixture commit failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    git_ok(repo, &["rev-parse", "HEAD"])
}

fn commit_from_message_file(
    repo: &Path,
    message_file: &Path,
    author_date: &str,
    committer_date: &str,
) -> String {
    let output = git(
        repo,
        &[
            "-c",
            "commit.gpgsign=false",
            "commit",
            "--allow-empty",
            "--allow-empty-message",
            "--cleanup=verbatim",
            "--no-gpg-sign",
            "-F",
            message_file.to_str().unwrap(),
        ],
        &[
            ("GIT_AUTHOR_DATE", author_date),
            ("GIT_COMMITTER_DATE", committer_date),
        ],
    );
    assert!(
        output.status.success(),
        "message-file commit failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    git_ok(repo, &["rev-parse", "HEAD"])
}

async fn open_db() -> (tempfile::TempDir, Database) {
    let app_data = tempdir().unwrap();
    let database = initialize_database(app_data.path())
        .await
        .expect("database initializes");
    (app_data, database)
}

async fn activity_count(database: &Database) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM activity_events")
        .fetch_one(database.pool())
        .await
        .unwrap()
}

async fn table_count(database: &Database, table: &str) -> i64 {
    sqlx::query_scalar(&format!("SELECT COUNT(*) FROM {table}"))
        .fetch_one(database.pool())
        .await
        .unwrap()
}

async fn cursor_row(
    database: &Database,
    path_id: &str,
) -> Option<(Option<String>, i64, i64, i64, i64, i64)> {
    let row = sqlx::query(
        "SELECT last_observed_head_oid, backfill_completed_at, last_success_at, generation, \
                created_at, updated_at \
         FROM project_path_git_commit_cursors WHERE project_path_id = ?",
    )
    .bind(path_id)
    .fetch_optional(database.pool())
    .await
    .unwrap()?;
    Some((
        row.try_get("last_observed_head_oid").unwrap(),
        row.try_get("backfill_completed_at").unwrap(),
        row.try_get("last_success_at").unwrap(),
        row.try_get("generation").unwrap(),
        row.try_get("created_at").unwrap(),
        row.try_get("updated_at").unwrap(),
    ))
}

async fn anchor_rows(database: &Database, path_id: &str) -> Option<Vec<String>> {
    Some(
        sqlx::query_scalar(
            "SELECT anchor_oid FROM project_path_git_commit_baseline_anchors \
         WHERE project_path_id = ? ORDER BY anchor_oid",
        )
        .bind(path_id)
        .fetch_all(database.pool())
        .await
        .unwrap(),
    )
}

fn fast_import_linear(
    repo: &Path,
    count: usize,
    first_epoch: i64,
    step_seconds: i64,
    prefix: &str,
) {
    let mut stream = String::from("blob\nmark :1\ndata 2\nx\n");
    for index in 0..count {
        let epoch = first_epoch + step_seconds * index as i64;
        let message = format!("{prefix}-{index:03}");
        stream.push_str("commit refs/heads/main\n");
        stream.push_str(&format!("mark :{}\n", index + 2));
        stream.push_str(&format!(
            "author Fast Author <author-private@example.invalid> {epoch} +0000\n"
        ));
        stream.push_str(&format!(
            "committer Fast Committer <committer-private@example.invalid> {epoch} +0000\n"
        ));
        stream.push_str(&format!("data {}\n{message}\n", message.len()));
        if index > 0 {
            stream.push_str(&format!("from :{}\n", index + 1));
        }
        stream.push_str("M 100644 :1 file.txt\n\n");
    }
    let mut child = Command::new("git")
        .args(["fast-import", "--quiet"])
        .current_dir(repo)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .env("LC_ALL", "C")
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(stream.as_bytes())
        .unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(
        output.status.success(),
        "fast-import fixture failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    git_ok(repo, &["reset", "--hard", "refs/heads/main"]);
}

fn create_branch_refs(repo: &Path, revisions: &[String], prefix: &str) {
    let mut input = String::new();
    for (index, oid) in revisions.iter().enumerate() {
        input.push_str(&format!("create refs/heads/{prefix}-{index:03} {oid}\n"));
    }
    let mut child = Command::new("git")
        .args(["update-ref", "--stdin"])
        .current_dir(repo)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(input.as_bytes())
        .unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(
        output.status.success(),
        "update-ref fixture failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
}

fn fingerprint_tree(root: &Path) -> BTreeMap<String, String> {
    let mut result = BTreeMap::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(directory) = stack.pop() {
        for entry in fs::read_dir(&directory).unwrap() {
            let entry = entry.unwrap();
            let path = entry.path();
            let file_type = entry.file_type().unwrap();
            if file_type.is_dir() {
                stack.push(path);
            } else if file_type.is_file() {
                let relative = path
                    .strip_prefix(root)
                    .unwrap()
                    .to_string_lossy()
                    .replace('\\', "/");
                let digest = Sha256::digest(fs::read(&path).unwrap());
                result.insert(relative, format!("{digest:x}"));
            }
        }
    }
    result
}

async fn sync_record_count(database: &Database, source_id: &str) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM source_sync_records WHERE source_id = ?")
        .bind(source_id)
        .fetch_one(database.pool())
        .await
        .unwrap()
}

async fn insert_cursor_for_schema(
    database: &Database,
    path_id: &str,
    head_oid: Option<&str>,
    generation: i64,
    backfill_completed_at: i64,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO project_path_git_commit_cursors \
         (project_path_id, last_observed_head_oid, backfill_completed_at, last_success_at, \
          generation, created_at, updated_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(path_id)
    .bind(head_oid)
    .bind(backfill_completed_at)
    .bind(backfill_completed_at)
    .bind(generation)
    .bind(backfill_completed_at)
    .bind(backfill_completed_at)
    .execute(database.pool())
    .await
    .map(|_| ())
}

#[tokio::test]
async fn first_refresh_backfills_only_in_window_commits_with_committer_time_and_explicit_markers() {
    let (_app_data, database) = open_db().await;
    let temp = tempdir().unwrap();
    let repo = temp.path().join("history-repo");
    init_repo(&repo);

    let old = commit_at(
        &repo,
        "before the inclusive window cutoff",
        "2026-11-18T23:59:59Z",
        "2026-11-18T23:59:59Z",
    );
    let boundary = commit_at(
        &repo,
        "exactly at the inclusive cutoff",
        "2026-12-18T23:00:00-08:00",
        "2026-11-19T00:00:00Z",
    );
    let inside = commit_at(
        &repo,
        "inside window with another timezone offset",
        "2026-12-18T23:30:00-08:00",
        "2026-12-01T12:00:00+05:30",
    );
    let head = commit_at(
        &repo,
        "newest commit subject",
        "2026-12-10T00:00:00Z",
        "2026-12-18T10:00:00Z",
    );

    let project = confirm_candidate(&database, repo.to_str().unwrap(), NOW)
        .await
        .unwrap()
        .project;
    assert_eq!(
        activity_count(&database).await,
        0,
        "confirming/observing a Project is not a history collection"
    );

    let source = refresh_source(&database, GIT_SOURCE_ID, NOW).await.unwrap();
    assert!(source
        .latest_sync
        .as_ref()
        .is_some_and(|sync| sync.coverage.iter().all(|coverage| coverage.refreshed)));

    let events = list_visible_activity_events(&database).await.unwrap();
    assert_eq!(events.len(), 3, "the commit before the cutoff is excluded");
    assert_eq!(
        events
            .iter()
            .map(|event| event.source_id.as_str())
            .collect::<Vec<_>>(),
        vec![head.as_str(), inside.as_str(), boundary.as_str()]
    );
    assert!(events.iter().all(|event| event.source_id != old));

    let expected_times = [
        (head.as_str(), 1_797_588_000_000_i64),
        (inside.as_str(), 1_796_106_600_000_i64),
        (boundary.as_str(), CUTOFF_MS),
    ];
    for (event, (oid, occurred_at)) in events.iter().zip(expected_times) {
        assert_eq!(event.project_id.as_deref(), Some(project.id.as_str()));
        assert_eq!(event.source_type, "GIT");
        assert_eq!(event.source_id, oid);
        assert_eq!(event.event_type, "GIT_COMMIT_CREATED");
        assert_eq!(event.occurred_at, Some(occurred_at));
        assert_eq!(event.collected_at, NOW);
        assert_eq!(event.time_source.as_deref(), Some("git_committer"));
        assert!(event.is_backfilled);
        assert!(event.description.is_none());
        assert!(event.payload_json.is_none());
        let expected_dedupe_key = format!("git_commit:{}:{}", project.id, oid);
        assert_eq!(
            event.dedupe_key.as_deref(),
            Some(expected_dedupe_key.as_str()),
            "dedupe key must literally include the real Project id and full commit OID"
        );
    }
    assert_eq!(events[0].title, "newest commit subject");
    assert_eq!(
        events[1].title,
        "inside window with another timezone offset"
    );
    assert_eq!(events[2].title, "exactly at the inclusive cutoff");
    assert!(events.iter().all(|event| {
        !event.title.contains("private@example.invalid")
            && !event.title.contains("History Author")
            && !event.title.contains("History Committer")
    }));
}

#[tokio::test]
async fn initial_backfill_caps_at_200_newest_commits_and_ignores_older_or_unreachable_history() {
    assert_eq!(GIT_HISTORY_BACKFILL_WINDOW_DAYS, 30);
    assert_eq!(GIT_HISTORY_BACKFILL_WINDOW_MS, 30 * 24 * 60 * 60 * 1000);
    assert_eq!(GIT_HISTORY_BACKFILL_MAX_COMMITS, 200);
    let (_app_data, database) = open_db().await;
    let temp = tempdir().unwrap();
    let repo = temp.path().join("bounded-history-repo");
    init_repo(&repo);

    // 205 committed reachable revisions, all comfortably inside the 30-day window.
    fast_import_linear(&repo, 205, NOW / 1000 - 10_000, 1, "linear");
    git_ok(&repo, &["checkout", "--orphan", "old-unreachable"]);
    let orphan_oid = commit_at(
        &repo,
        "old history that was never reachable from the checked-out branch",
        "2020-01-02T03:04:05Z",
        "2020-01-02T03:04:05Z",
    );
    git_ok(&repo, &["checkout", "main"]);

    let revision_list = git_ok(&repo, &["rev-list", "--reverse", "HEAD"]);
    let revisions: Vec<String> = revision_list.lines().map(str::to_string).collect();
    assert_eq!(revisions.len(), 205);
    let head = revisions.last().unwrap().clone();

    let project = confirm_candidate(&database, repo.to_str().unwrap(), NOW)
        .await
        .unwrap()
        .project;
    let source = refresh_source(&database, GIT_SOURCE_ID, NOW).await.unwrap();
    assert_eq!(
        source.latest_sync.as_ref().unwrap().result,
        SyncResult::Succeeded
    );

    let events = list_visible_activity_events(&database).await.unwrap();
    assert_eq!(events.len(), 200, "count bound");
    assert!(events.iter().all(|event| {
        event.project_id.as_deref() == Some(project.id.as_str())
            && event.source_type == "GIT"
            && event.event_type == "GIT_COMMIT_CREATED"
            && event.is_backfilled
            && event.time_source.as_deref() == Some("git_committer")
            && event.collected_at == NOW
    }));
    let emitted: BTreeSet<String> = events.iter().map(|event| event.source_id.clone()).collect();
    assert_eq!(emitted.len(), events.len(), "one event per commit OID");
    for omitted_by_count in revisions.iter().take(5) {
        assert!(
            !emitted.contains(omitted_by_count),
            "oldest five inside-window commits are beyond the count bound"
        );
    }
    for included in revisions.iter().skip(5) {
        assert!(emitted.contains(included));
    }
    assert!(!emitted.contains(&orphan_oid));
    assert!(events.iter().all(|event| event.source_id != orphan_oid));

    let path_id = &project.paths[0].id;
    let cursor = cursor_row(&database, path_id).await.unwrap();
    assert_eq!(cursor.0.as_deref(), Some(head.as_str()));
    assert_eq!(cursor.1, NOW);
    let anchors = anchor_rows(&database, path_id).await.unwrap();
    assert!(anchors.contains(&orphan_oid));
    assert!(anchors.contains(&head));
}

#[tokio::test]
async fn unchanged_refresh_emits_nothing_and_only_advances_confirmation_and_cursor_success_time() {
    let (_app_data, database) = open_db().await;
    let temp = tempdir().unwrap();
    let repo = temp.path().join("unchanged-repo");
    init_repo(&repo);
    let head = commit_at(
        &repo,
        "baseline commit",
        "2026-12-10T01:02:03Z",
        "2026-12-10T04:05:06Z",
    );
    let project = confirm_candidate(&database, repo.to_str().unwrap(), NOW)
        .await
        .unwrap()
        .project;
    let path_id = &project.paths[0].id;

    refresh_source(&database, GIT_SOURCE_ID, NOW).await.unwrap();
    let first_events = list_visible_activity_events(&database).await.unwrap();
    assert_eq!(first_events.len(), 1);
    let first_cursor = cursor_row(&database, path_id).await.unwrap();
    assert_eq!(first_cursor.3, 1);
    assert_eq!(first_cursor.1, NOW);
    assert_eq!(first_cursor.2, NOW);
    assert_eq!(first_cursor.4, NOW);
    let first_anchors = anchor_rows(&database, path_id).await.unwrap();

    let next = NOW + 5_000;
    let view = refresh_source(&database, GIT_SOURCE_ID, next)
        .await
        .unwrap();
    assert_eq!(
        view.latest_sync.as_ref().unwrap().result,
        SyncResult::Succeeded
    );
    let latest = view.latest_sync.as_ref().unwrap();
    assert_eq!(latest.started_at, next);
    assert_eq!(latest.coverage.len(), 1);
    assert!(latest.coverage[0].refreshed);
    assert_eq!(latest.coverage[0].confirmed_at, Some(next));
    assert_eq!(view.last_success_at, Some(next));

    let after_events = list_visible_activity_events(&database).await.unwrap();
    assert_eq!(after_events, first_events, "event rows are not rewritten");
    let after_cursor = cursor_row(&database, path_id).await.unwrap();
    assert_eq!(after_cursor.0.as_deref(), Some(head.as_str()));
    assert_eq!(
        after_cursor.1, NOW,
        "backfill completion stays the first import time"
    );
    assert_eq!(after_cursor.2, next);
    assert_eq!(after_cursor.3, 2);
    assert_eq!(after_cursor.4, NOW);
    assert_eq!(after_cursor.5, next);
    assert_eq!(
        anchor_rows(&database, path_id).await.unwrap(),
        first_anchors
    );

    // A third no-change scan still only moves confirmation state.
    refresh_source(&database, GIT_SOURCE_ID, next + 500)
        .await
        .unwrap();
    assert_eq!(
        list_visible_activity_events(&database).await.unwrap(),
        first_events
    );
    let third_cursor = cursor_row(&database, path_id).await.unwrap();
    assert_eq!(third_cursor.2, next + 500);
    assert_eq!(third_cursor.3, 3);
}

#[tokio::test]
async fn new_commits_use_reachability_not_a_wall_clock_window_and_are_non_backfilled_once() {
    let (_app_data, database) = open_db().await;
    let temp = tempdir().unwrap();
    let repo = temp.path().join("incremental-repo");
    init_repo(&repo);
    let baseline_oid = commit_at(
        &repo,
        "baseline commit",
        "2026-12-10T01:02:03Z",
        "2026-12-10T04:05:06Z",
    );
    let project = confirm_candidate(&database, repo.to_str().unwrap(), NOW)
        .await
        .unwrap()
        .project;
    let path_id = &project.paths[0].id;
    refresh_source(&database, GIT_SOURCE_ID, NOW).await.unwrap();
    let baseline_events = list_visible_activity_events(&database).await.unwrap();
    assert_eq!(baseline_events.len(), 1);

    // Both new commits are deliberately outside the original 30-day backfill window:
    // one has a much older committer timestamp, the other a future one. Author times are
    // the opposite extremes and must not affect occurred_at.
    let old_committer_oid = commit_at(
        &repo,
        "new commit whose committer clock is old",
        "2026-12-18T23:30:00-08:00",
        "2020-01-02T03:04:05Z",
    );
    let future_committer_oid = commit_at(
        &repo,
        "new commit whose committer clock is in the future",
        "2019-01-02T03:04:05Z",
        "2027-01-02T03:04:05+05:30",
    );
    let collected_at = NOW + 60_000;
    refresh_source(&database, GIT_SOURCE_ID, collected_at)
        .await
        .unwrap();

    let events = list_visible_activity_events(&database).await.unwrap();
    assert_eq!(events.len(), 3);
    let baseline_after = events
        .iter()
        .find(|event| event.source_id == baseline_oid)
        .unwrap();
    assert_eq!(baseline_after, &baseline_events[0]);
    for (oid, expected_committer_ms) in [
        (old_committer_oid.as_str(), 1_577_934_245_000_i64),
        (future_committer_oid.as_str(), 1_798_839_245_000_i64),
    ] {
        let event = events.iter().find(|event| event.source_id == oid).unwrap();
        assert!(!event.is_backfilled);
        assert_eq!(event.occurred_at, Some(expected_committer_ms));
        assert_eq!(event.collected_at, collected_at);
        assert_eq!(event.time_source.as_deref(), Some("git_committer"));
        assert_eq!(event.source_type, "GIT");
        assert_eq!(event.event_type, "GIT_COMMIT_CREATED");
        assert_eq!(event.project_id.as_deref(), Some(project.id.as_str()));
        assert!(event.description.is_none());
        assert!(event.payload_json.is_none());
    }
    let cursor = cursor_row(&database, path_id).await.unwrap();
    assert_eq!(cursor.0.as_deref(), Some(future_committer_oid.as_str()));
    assert_eq!(cursor.2, collected_at);
    assert_eq!(cursor.3, 2);

    refresh_source(&database, GIT_SOURCE_ID, collected_at + 1_000)
        .await
        .unwrap();
    let repeated = list_visible_activity_events(&database).await.unwrap();
    assert_eq!(repeated.len(), 3);
    assert_eq!(repeated, events);
    assert_eq!(cursor_row(&database, path_id).await.unwrap().3, 3);
}

#[tokio::test]
async fn unborn_first_refresh_establishes_empty_baseline_and_later_root_commit_is_live() {
    let (_app_data, database) = open_db().await;
    let temp = tempdir().unwrap();
    let repo = temp.path().join("unborn-repo");
    init_repo(&repo);
    let project = confirm_candidate(&database, repo.to_str().unwrap(), NOW)
        .await
        .unwrap()
        .project;
    let path_id = &project.paths[0].id;

    let first = refresh_source(&database, GIT_SOURCE_ID, NOW).await.unwrap();
    assert_eq!(
        first.latest_sync.as_ref().unwrap().result,
        SyncResult::Succeeded
    );
    assert_eq!(first.freshness, devdesk_lib::sources::DataFreshness::Fresh);
    assert_eq!(activity_count(&database).await, 0);
    let cursor = cursor_row(&database, path_id).await.unwrap();
    assert_eq!(
        cursor.0, None,
        "NULL records a successfully observed unborn HEAD"
    );
    assert_eq!(cursor.1, NOW);
    assert_eq!(cursor.2, NOW);
    assert_eq!(cursor.3, 1);
    assert!(anchor_rows(&database, path_id).await.unwrap().is_empty());

    // Still unborn: a later refresh is a successful unchanged confirmation.
    refresh_source(&database, GIT_SOURCE_ID, NOW + 1_000)
        .await
        .unwrap();
    assert_eq!(activity_count(&database).await, 0);
    assert_eq!(cursor_row(&database, path_id).await.unwrap().3, 2);

    let root_commit = commit_at(
        &repo,
        "first root commit after baseline",
        "2026-12-18T12:00:00Z",
        "2020-02-03T04:05:06Z",
    );
    let collected_at = NOW + 2_000;
    refresh_source(&database, GIT_SOURCE_ID, collected_at)
        .await
        .unwrap();
    let events = list_visible_activity_events(&database).await.unwrap();
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].source_id, root_commit);
    assert!(!events[0].is_backfilled);
    assert_eq!(events[0].occurred_at, Some(1_580_702_706_000_i64));
    assert_eq!(events[0].collected_at, collected_at);
    let cursor = cursor_row(&database, path_id).await.unwrap();
    assert_eq!(cursor.0.as_deref(), Some(root_commit.as_str()));
    assert_eq!(
        cursor.1, NOW,
        "baseline was established even though it was empty"
    );
    assert_eq!(cursor.3, 3);
}

#[tokio::test]
async fn unavailable_and_soft_removed_paths_keep_history_and_cursor_without_advancing() {
    let (_app_data, database) = open_db().await;
    let temp = tempdir().unwrap();
    let repo = temp.path().join("available-repo");
    init_repo(&repo);
    let head = commit_at(
        &repo,
        "kept commit",
        "2026-12-10T01:02:03Z",
        "2026-12-10T04:05:06Z",
    );
    let project = confirm_candidate(&database, repo.to_str().unwrap(), NOW)
        .await
        .unwrap()
        .project;
    let path_id = &project.paths[0].id;
    refresh_source(&database, GIT_SOURCE_ID, NOW).await.unwrap();
    let original_events = list_visible_activity_events(&database).await.unwrap();
    let original_cursor = cursor_row(&database, path_id).await.unwrap();
    let original_anchors = anchor_rows(&database, path_id).await.unwrap();
    assert_eq!(original_events.len(), 1);

    let offline = temp.path().join("offline-moved");
    fs::rename(&repo, &offline).unwrap();
    let unavailable = refresh_source(&database, GIT_SOURCE_ID, NOW + 1_000)
        .await
        .unwrap();
    let latest = unavailable.latest_sync.as_ref().unwrap();
    assert_eq!(latest.result, SyncResult::Failed);
    assert!(latest.coverage.iter().all(|coverage| !coverage.refreshed));
    assert_eq!(
        list_visible_activity_events(&database).await.unwrap(),
        original_events
    );
    assert_eq!(
        cursor_row(&database, path_id).await.unwrap(),
        original_cursor
    );
    assert_eq!(
        anchor_rows(&database, path_id).await.unwrap(),
        original_anchors
    );
    assert_eq!(
        unavailable.health.status,
        SourceHealthStatus::Available,
        "a path failure is SyncResult coverage, not a Git executable health change"
    );

    fs::rename(&offline, &repo).unwrap();
    refresh_source(&database, GIT_SOURCE_ID, NOW + 2_000)
        .await
        .unwrap();
    let recovered_cursor = cursor_row(&database, path_id).await.unwrap();
    assert_eq!(recovered_cursor.0.as_deref(), Some(head.as_str()));
    assert_eq!(recovered_cursor.2, NOW + 2_000);
    assert_eq!(recovered_cursor.3, original_cursor.3 + 1);
    assert_eq!(
        list_visible_activity_events(&database).await.unwrap(),
        original_events
    );

    // Soft-removing the ProjectPath hides it from active Git scopes. Its old cursor,
    // anchors, and ActivityEvents remain; a later source refresh creates no new Git sync.
    let syncs_before_removal = sync_record_count(&database, GIT_SOURCE_ID).await;
    remove_project_path(&database, &project.id, path_id, NOW + 3_000)
        .await
        .unwrap();
    let after_removal = refresh_source(&database, GIT_SOURCE_ID, NOW + 4_000)
        .await
        .unwrap();
    assert_eq!(after_removal.scopes.len(), 0);
    assert_eq!(
        sync_record_count(&database, GIT_SOURCE_ID).await,
        syncs_before_removal
    );
    assert_eq!(
        list_visible_activity_events(&database).await.unwrap(),
        original_events
    );
    assert_eq!(
        cursor_row(&database, path_id).await.unwrap(),
        recovered_cursor
    );
    assert_eq!(
        anchor_rows(&database, path_id).await.unwrap(),
        original_anchors
    );
}

#[tokio::test]
async fn event_insert_failure_rolls_back_a_partial_batch_cursor_anchors_and_sync_then_retry_is_exact(
) {
    let (_app_data, database) = open_db().await;
    let temp = tempdir().unwrap();
    let repo = temp.path().join("rollback-repo");
    init_repo(&repo);
    let first = commit_at(
        &repo,
        "rollback one",
        "2026-12-10T01:00:00Z",
        "2026-12-10T01:00:00Z",
    );
    let failing = commit_at(
        &repo,
        "rollback two (injected failure)",
        "2026-12-11T01:00:00Z",
        "2026-12-11T01:00:00Z",
    );
    let head = commit_at(
        &repo,
        "rollback three",
        "2026-12-12T01:00:00Z",
        "2026-12-12T01:00:00Z",
    );
    let project = confirm_candidate(&database, repo.to_str().unwrap(), NOW)
        .await
        .unwrap()
        .project;
    let path_id = &project.paths[0].id;
    let trigger_sql = format!(
        "CREATE TRIGGER fail_git_commit_event BEFORE INSERT ON activity_events \
         WHEN NEW.source_type = 'GIT' AND NEW.source_id = '{failing}' \
         BEGIN SELECT RAISE(ABORT, 'injected git commit event failure'); END"
    );
    sqlx::query(&trigger_sql)
        .execute(database.pool())
        .await
        .unwrap();

    // Git log inserts `head` first and then fails on the second row, proving that already
    // inserted rows from this batch are rolled back too.
    let error = refresh_source(&database, GIT_SOURCE_ID, NOW)
        .await
        .unwrap_err();
    assert_eq!(error.code, "database-error");
    assert_eq!(activity_count(&database).await, 0);
    assert!(cursor_row(&database, path_id).await.is_none());
    assert!(anchor_rows(&database, path_id).await.unwrap().is_empty());
    assert_eq!(sync_record_count(&database, GIT_SOURCE_ID).await, 0);
    assert_eq!(table_count(&database, "source_sync_coverage").await, 0);
    let failed_view = get_source(&database, GIT_SOURCE_ID, NOW).await.unwrap();
    assert_eq!(failed_view.health.status, SourceHealthStatus::Available);
    assert!(failed_view.history.is_empty());
    assert_eq!(failed_view.last_success_at, None);

    sqlx::query("DROP TRIGGER fail_git_commit_event")
        .execute(database.pool())
        .await
        .unwrap();
    refresh_source(&database, GIT_SOURCE_ID, NOW).await.unwrap();
    let first_success_events = list_visible_activity_events(&database).await.unwrap();
    assert_eq!(
        first_success_events
            .iter()
            .map(|event| event.source_id.as_str())
            .collect::<BTreeSet<_>>(),
        BTreeSet::from([first.as_str(), failing.as_str(), head.as_str()])
    );
    assert!(first_success_events.iter().all(|event| event.is_backfilled));
    let first_success_cursor = cursor_row(&database, path_id).await.unwrap();
    assert_eq!(first_success_cursor.0.as_deref(), Some(head.as_str()));
    assert_eq!(first_success_cursor.3, 1);
    assert_eq!(sync_record_count(&database, GIT_SOURCE_ID).await, 1);

    // A later live commit fails after the baseline; its event, cursor advancement and the
    // second Source record must all roll back, leaving the original backfill rows untouched.
    let next = commit_at(
        &repo,
        "rollback live commit",
        "2026-12-18T11:00:00Z",
        "2026-12-18T11:00:00Z",
    );
    let trigger_next = format!(
        "CREATE TRIGGER fail_live_git_commit_event BEFORE INSERT ON activity_events \
         WHEN NEW.source_type = 'GIT' AND NEW.source_id = '{next}' \
         BEGIN SELECT RAISE(ABORT, 'injected live graph insert failure'); END"
    );
    sqlx::query(&trigger_next)
        .execute(database.pool())
        .await
        .unwrap();
    let t1 = NOW + 5_000;
    let error = refresh_source(&database, GIT_SOURCE_ID, t1)
        .await
        .unwrap_err();
    assert_eq!(error.code, "database-error");
    assert_eq!(
        list_visible_activity_events(&database).await.unwrap(),
        first_success_events
    );
    assert_eq!(
        cursor_row(&database, path_id).await.unwrap(),
        first_success_cursor
    );
    assert_eq!(sync_record_count(&database, GIT_SOURCE_ID).await, 1);

    sqlx::query("DROP TRIGGER fail_live_git_commit_event")
        .execute(database.pool())
        .await
        .unwrap();
    refresh_source(&database, GIT_SOURCE_ID, t1).await.unwrap();
    let retried = list_visible_activity_events(&database).await.unwrap();
    assert_eq!(retried.len(), 4);
    let live_event = retried
        .iter()
        .find(|event| event.source_id == next)
        .unwrap();
    assert!(!live_event.is_backfilled);
    assert_eq!(live_event.collected_at, t1);
    assert_eq!(live_event.occurred_at, Some(1_797_591_600_000));
    assert_eq!(
        retried
            .iter()
            .filter(|event| event.source_id == next)
            .count(),
        1
    );
    assert_eq!(cursor_row(&database, path_id).await.unwrap().3, 2);
    assert_eq!(sync_record_count(&database, GIT_SOURCE_ID).await, 2);
}

#[tokio::test]
async fn cursor_insert_failure_rolls_back_events_anchors_and_sync_before_retry() {
    let (_app_data, database) = open_db().await;
    let temp = tempdir().unwrap();
    let repo = temp.path().join("cursor-rollback-repo");
    init_repo(&repo);
    let head = commit_at(
        &repo,
        "cursor rollback commit",
        "2026-12-10T01:00:00Z",
        "2026-12-10T01:00:00Z",
    );
    let project = confirm_candidate(&database, repo.to_str().unwrap(), NOW)
        .await
        .unwrap()
        .project;
    let path_id = &project.paths[0].id;
    sqlx::query(
        "CREATE TRIGGER fail_git_cursor BEFORE INSERT ON project_path_git_commit_cursors \
         BEGIN SELECT RAISE(ABORT, 'injected git cursor insert failure'); END",
    )
    .execute(database.pool())
    .await
    .unwrap();
    assert_eq!(
        refresh_source(&database, GIT_SOURCE_ID, NOW)
            .await
            .unwrap_err()
            .code,
        "database-error"
    );
    assert_eq!(activity_count(&database).await, 0);
    assert!(cursor_row(&database, path_id).await.is_none());
    assert!(anchor_rows(&database, path_id).await.unwrap().is_empty());
    assert_eq!(sync_record_count(&database, GIT_SOURCE_ID).await, 0);
    sqlx::query("DROP TRIGGER fail_git_cursor")
        .execute(database.pool())
        .await
        .unwrap();
    refresh_source(&database, GIT_SOURCE_ID, NOW).await.unwrap();
    let events = list_visible_activity_events(&database).await.unwrap();
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].source_id, head);
    assert!(events[0].is_backfilled);
    assert_eq!(cursor_row(&database, path_id).await.unwrap().3, 1);
    assert_eq!(sync_record_count(&database, GIT_SOURCE_ID).await, 1);
}

#[tokio::test]
async fn sync_record_insert_failure_rolls_back_events_cursor_anchors_and_coverage() {
    let (_app_data, database) = open_db().await;
    let temp = tempdir().unwrap();
    let repo = temp.path().join("sync-rollback-repo");
    init_repo(&repo);
    commit_at(
        &repo,
        "sync rollback commit",
        "2026-12-10T01:00:00Z",
        "2026-12-10T01:00:00Z",
    );
    let project = confirm_candidate(&database, repo.to_str().unwrap(), NOW)
        .await
        .unwrap()
        .project;
    let path_id = &project.paths[0].id;
    sqlx::query(
        "CREATE TRIGGER fail_git_sync BEFORE INSERT ON source_sync_records \
         WHEN NEW.source_id = 'git' \
         BEGIN SELECT RAISE(ABORT, 'injected git sync insert failure'); END",
    )
    .execute(database.pool())
    .await
    .unwrap();
    assert_eq!(
        refresh_source(&database, GIT_SOURCE_ID, NOW)
            .await
            .unwrap_err()
            .code,
        "database-error"
    );
    assert_eq!(activity_count(&database).await, 0);
    assert!(cursor_row(&database, path_id).await.is_none());
    assert!(anchor_rows(&database, path_id).await.unwrap().is_empty());
    assert_eq!(sync_record_count(&database, GIT_SOURCE_ID).await, 0);
    assert_eq!(table_count(&database, "source_sync_coverage").await, 0);
    sqlx::query("DROP TRIGGER fail_git_sync")
        .execute(database.pool())
        .await
        .unwrap();
    let view = refresh_source(&database, GIT_SOURCE_ID, NOW).await.unwrap();
    assert_eq!(
        view.latest_sync.as_ref().unwrap().result,
        SyncResult::Succeeded
    );
    assert_eq!(activity_count(&database).await, 1);
    assert_eq!(cursor_row(&database, path_id).await.unwrap().3, 1);
    assert_eq!(sync_record_count(&database, GIT_SOURCE_ID).await, 1);
}

#[tokio::test]
async fn per_path_commit_collection_failure_is_unrefreshed_coverage_while_another_path_succeeds() {
    let (_app_data, database) = open_db().await;
    let temp = tempdir().unwrap();
    let good_repo = temp.path().join("good-coverage-repo");
    let broken_repo = temp.path().join("broken-coverage-repo");
    init_repo(&good_repo);
    init_repo(&broken_repo);
    let good_oid = commit_at(
        &good_repo,
        "good path commit",
        "2026-12-10T01:00:00Z",
        "2026-12-10T01:00:00Z",
    );
    let broken_oid = commit_at(
        &broken_repo,
        "broken path commit",
        "2026-12-10T02:00:00Z",
        "2026-12-10T02:00:00Z",
    );
    let good_project = confirm_candidate(&database, good_repo.to_str().unwrap(), NOW)
        .await
        .unwrap()
        .project;
    let broken_project = confirm_candidate(&database, broken_repo.to_str().unwrap(), NOW)
        .await
        .unwrap()
        .project;
    let good_path_id = good_project.paths[0].id.clone();
    let broken_path_id = broken_project.paths[0].id.clone();

    // Simulate validation having succeeded for both roots, then the second repository
    // becoming unreadable before commit-history collection. record_git_path_refresh is the
    // shared service used by refresh_source after validation.
    fs::remove_dir_all(broken_repo.join(".git")).unwrap();
    let records = vec![
        GitPathRefreshRecord {
            project_id: good_project.id.clone(),
            project_name: good_project.name.clone(),
            path_id: good_path_id.clone(),
            root_path: good_repo.to_string_lossy().into_owned(),
            success: true,
            issue: None,
            observed_head_oid: Some(good_oid.clone()),
            change_observation: Some(devdesk_lib::git_change::GitChangeObservation {
                checkout: devdesk_lib::git_change::CheckoutIdentity::branch("main"),
                worktree: devdesk_lib::git_change::WorktreeClass::Clean,
            }),
        },
        GitPathRefreshRecord {
            project_id: broken_project.id.clone(),
            project_name: broken_project.name.clone(),
            path_id: broken_path_id.clone(),
            root_path: broken_repo.to_string_lossy().into_owned(),
            success: true,
            issue: None,
            observed_head_oid: Some(broken_oid.clone()),
            change_observation: Some(devdesk_lib::git_change::GitChangeObservation {
                checkout: devdesk_lib::git_change::CheckoutIdentity::branch("main"),
                worktree: devdesk_lib::git_change::WorktreeClass::Clean,
            }),
        },
    ];
    devdesk_lib::sources::record_git_path_refresh(&database, &records, NOW)
        .await
        .unwrap();

    let source = get_source(&database, GIT_SOURCE_ID, NOW).await.unwrap();
    let latest = source.latest_sync.as_ref().unwrap();
    assert_eq!(latest.result, SyncResult::Partial);
    assert_eq!(latest.coverage.len(), 2);
    let good_coverage = latest
        .coverage
        .iter()
        .find(|coverage| coverage.scope_key == format!("project_path:{good_path_id}"))
        .unwrap();
    let broken_coverage = latest
        .coverage
        .iter()
        .find(|coverage| coverage.scope_key == format!("project_path:{broken_path_id}"))
        .unwrap();
    assert!(good_coverage.refreshed);
    assert_eq!(good_coverage.confirmed_at, Some(NOW));
    assert!(!broken_coverage.refreshed);
    assert_eq!(broken_coverage.confirmed_at, None);
    assert!(broken_coverage.reason.is_some());

    let events = list_visible_activity_events(&database).await.unwrap();
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].source_id, good_oid);
    assert_eq!(
        events[0].project_id.as_deref(),
        Some(good_project.id.as_str())
    );
    assert!(events.iter().all(|event| event.source_id != broken_oid));
    assert_eq!(
        cursor_row(&database, &good_path_id)
            .await
            .unwrap()
            .0
            .as_deref(),
        Some(good_oid.as_str())
    );
    assert!(cursor_row(&database, &broken_path_id).await.is_none());
    assert!(anchor_rows(&database, &broken_path_id)
        .await
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn commit_history_refresh_leaves_worktree_index_refs_remotes_and_objects_byte_identical() {
    let (_app_data, database) = open_db().await;
    let temp = tempdir().unwrap();
    let repo = temp.path().join("readonly-history-repo");
    init_repo(&repo);
    commit_at(
        &repo,
        "base for dirty readonly fixture",
        "2026-12-01T01:00:00Z",
        "2026-12-01T01:00:00Z",
    );
    fs::write(repo.join("tracked.txt"), "original\n").unwrap();
    git_ok(&repo, &["add", "tracked.txt"]);
    commit_at(
        &repo,
        "tracked file baseline",
        "2026-12-02T01:00:00Z",
        "2026-12-02T01:00:00Z",
    );
    fs::write(repo.join("tracked.txt"), "modified only in worktree\n").unwrap();
    fs::write(repo.join("staged.txt"), "staged content\n").unwrap();
    git_ok(&repo, &["add", "staged.txt"]);
    fs::write(repo.join("untracked.txt"), "untracked content\n").unwrap();
    git_ok(
        &repo,
        &[
            "remote",
            "add",
            "origin",
            "https://example.invalid/never-contacted.git",
        ],
    );
    let project = confirm_candidate(&database, repo.to_str().unwrap(), NOW)
        .await
        .unwrap()
        .project;
    assert_eq!(project.paths.len(), 1);
    let refs_before = git_ok(&repo, &["show-ref"]);
    let fingerprint_before = fingerprint_tree(&repo);
    assert!(fingerprint_before.keys().any(|path| path.contains("index")));
    assert!(fingerprint_before
        .keys()
        .any(|path| path.ends_with("config")));

    refresh_source(&database, GIT_SOURCE_ID, NOW).await.unwrap();
    assert_eq!(
        fingerprint_tree(&repo),
        fingerprint_before,
        "initial bounded history collection must not write worktree, index, refs, remotes or objects"
    );
    assert_eq!(git_ok(&repo, &["show-ref"]), refs_before);
    assert_eq!(activity_count(&database).await, 2);

    refresh_source(&database, GIT_SOURCE_ID, NOW + 1_000)
        .await
        .unwrap();
    assert_eq!(
        fingerprint_tree(&repo),
        fingerprint_before,
        "unchanged follow-up collection keeps every external file byte-identical"
    );
    assert_eq!(git_ok(&repo, &["show-ref"]), refs_before);
    assert_eq!(activity_count(&database).await, 2);
}

#[tokio::test]
async fn sha256_oids_empty_control_multiline_and_long_subjects_are_stored_safely() {
    let (_app_data, database) = open_db().await;
    let temp = tempdir().unwrap();
    let repo = temp.path().join("sha256-special-subject-repo");
    init_repo_with_format(&repo, "sha256");
    let messages = temp.path().join("messages");
    fs::create_dir_all(&messages).unwrap();

    let control_file = messages.join("control.txt");
    fs::write(
        &control_file,
        b"safe subject\twith control\x07\nsecond line in subject\n\nbody-only-secret must never be stored\n",
    )
    .unwrap();
    let control_oid = commit_from_message_file(
        &repo,
        &control_file,
        "2026-12-10T10:00:00+09:00",
        "2026-12-11T11:00:00Z",
    );
    let empty_file = messages.join("empty.txt");
    fs::write(&empty_file, b"").unwrap();
    let empty_oid = commit_from_message_file(
        &repo,
        &empty_file,
        "2026-12-12T10:00:00Z",
        "2026-12-12T11:00:00Z",
    );
    let long_file = messages.join("long.txt");
    let long_subject = "L".repeat(260);
    fs::write(&long_file, format!("{long_subject}\n")).unwrap();
    let long_oid = commit_from_message_file(
        &repo,
        &long_file,
        "2026-12-13T10:00:00Z",
        "2026-12-13T11:00:00Z",
    );
    assert_eq!(control_oid.len(), 64);
    assert_eq!(empty_oid.len(), 64);
    assert_eq!(long_oid.len(), 64);

    let project = confirm_candidate(&database, repo.to_str().unwrap(), NOW)
        .await
        .unwrap()
        .project;
    refresh_source(&database, GIT_SOURCE_ID, NOW).await.unwrap();
    let events = list_visible_activity_events(&database).await.unwrap();
    assert_eq!(events.len(), 3);
    assert!(events.iter().all(|event| {
        event.project_id.as_deref() == Some(project.id.as_str())
            && event.source_id.len() == 64
            && event.source_id.bytes().all(|byte| byte.is_ascii_hexdigit())
            && event.is_backfilled
            && event.description.is_none()
            && event.payload_json.is_none()
    }));
    let by_oid: BTreeMap<&str, &devdesk_lib::domain::ActivityEvent> = events
        .iter()
        .map(|event| (event.source_id.as_str(), event))
        .collect();
    let control = by_oid[control_oid.as_str()];
    assert!(control.title.starts_with("safe subject"));
    assert!(control.title.contains("second line in subject"));
    assert!(!control.title.contains("body-only-secret"));
    assert!(!control
        .title
        .chars()
        .any(|character| character.is_control()));
    assert!(!control.title.contains('\n'));
    assert_eq!(
        control.occurred_at,
        Some(
            git_ok(&repo, &["show", "-s", "--format=%ct", &control_oid])
                .parse::<i64>()
                .unwrap()
                * 1000
        )
    );
    let empty = by_oid[empty_oid.as_str()];
    assert_eq!(empty.title, "（无提交主题）");
    let long = by_oid[long_oid.as_str()];
    assert_eq!(long.title.chars().count(), 200);
    assert!(long.title.ends_with('…'));
    assert!(!long.title.contains('\n'));
}

#[tokio::test]
async fn shared_root_is_attributed_per_project_and_linked_worktrees_never_duplicate_within_project()
{
    let (_app_data, database) = open_db().await;
    let temp = tempdir().unwrap();
    let repo_a = temp.path().join("repo-a");
    let repo_b = temp.path().join("repo-b");
    let linked = temp.path().join("linked-a");
    init_repo(&repo_a);
    init_repo(&repo_b);
    let head_a = commit_at(
        &repo_a,
        "shared root baseline",
        "2026-12-10T01:00:00Z",
        "2026-12-10T01:00:00Z",
    );
    let head_b = commit_at(
        &repo_b,
        "other project baseline",
        "2026-12-10T02:00:00Z",
        "2026-12-10T02:00:00Z",
    );
    let project_a = confirm_candidate(&database, repo_a.to_str().unwrap(), NOW)
        .await
        .unwrap()
        .project;
    let project_b = confirm_candidate(&database, repo_b.to_str().unwrap(), NOW)
        .await
        .unwrap()
        .project;
    let shared = share_registered_path(&database, &project_a.paths[0].id, &project_b.id, NOW)
        .await
        .unwrap();
    assert!(shared.added);
    git_ok(
        &repo_a,
        &[
            "worktree",
            "add",
            "-b",
            "feature/linked",
            linked.to_str().unwrap(),
            "HEAD",
        ],
    );
    let added = add_git_root(&database, &project_a.id, linked.to_str().unwrap(), NOW)
        .await
        .unwrap();
    assert!(added.added);

    let first = refresh_source(&database, GIT_SOURCE_ID, NOW).await.unwrap();
    assert_eq!(
        first.latest_sync.as_ref().unwrap().result,
        SyncResult::Succeeded
    );
    let first_events = list_visible_activity_events(&database).await.unwrap();
    assert_eq!(first_events.len(), 3);
    assert_eq!(
        first_events
            .iter()
            .filter(|event| event.source_id == head_a)
            .count(),
        2,
        "one Attribution per explicitly associated Project for the shared root"
    );
    let head_a_projects: BTreeSet<&str> = first_events
        .iter()
        .filter(|event| event.source_id == head_a)
        .map(|event| event.project_id.as_deref().unwrap())
        .collect();
    assert_eq!(
        head_a_projects,
        BTreeSet::from([project_a.id.as_str(), project_b.id.as_str()])
    );
    assert_eq!(
        first_events
            .iter()
            .filter(|event| event.source_id == head_b)
            .count(),
        1
    );

    let linked_commit = commit_at(
        &linked,
        "new commit on linked branch",
        "2026-12-18T01:00:00Z",
        "2026-12-18T01:00:00Z",
    );
    refresh_source(&database, GIT_SOURCE_ID, NOW + 1_000)
        .await
        .unwrap();
    let after_linked = list_visible_activity_events(&database).await.unwrap();
    assert_eq!(after_linked.len(), 4);
    assert_eq!(
        after_linked
            .iter()
            .filter(|event| event.source_id == linked_commit)
            .count(),
        1,
        "the main and linked ProjectPaths of one Project share one Project+OID event"
    );
    assert_eq!(
        after_linked
            .iter()
            .find(|event| event.source_id == linked_commit)
            .unwrap()
            .project_id
            .as_deref(),
        Some(project_a.id.as_str())
    );

    let merge = git(
        &repo_a,
        &[
            "-c",
            "commit.gpgsign=false",
            "merge",
            "--no-ff",
            "feature/linked",
            "-m",
            "merge linked branch",
        ],
        &[
            ("GIT_AUTHOR_DATE", "2026-12-18T02:00:00Z"),
            ("GIT_COMMITTER_DATE", "2026-12-18T02:00:00Z"),
        ],
    );
    assert!(
        merge.status.success(),
        "merge fixture failed: {}",
        String::from_utf8_lossy(&merge.stderr)
    );
    let merge_oid = git_ok(&repo_a, &["rev-parse", "HEAD"]);
    refresh_source(&database, GIT_SOURCE_ID, NOW + 2_000)
        .await
        .unwrap();
    let after_merge = list_visible_activity_events(&database).await.unwrap();
    let mut pairs = BTreeSet::new();
    for event in &after_merge {
        assert!(
            pairs.insert((
                event.project_id.clone().unwrap_or_default(),
                event.source_id.clone()
            )),
            "no duplicate event for the same Project and commit OID"
        );
    }
    assert_eq!(pairs.len(), after_merge.len());
    assert_eq!(after_merge.len(), 7);
    for (project_id, source_id, expected_backfilled) in [
        (&project_a.id, &linked_commit, false),
        (&project_b.id, &linked_commit, false),
        (&project_a.id, &merge_oid, false),
        (&project_b.id, &merge_oid, false),
    ] {
        let matching: Vec<_> = after_merge
            .iter()
            .filter(|event| {
                event.project_id.as_deref() == Some(project_id.as_str())
                    && event.source_id == *source_id
            })
            .collect();
        assert_eq!(matching.len(), 1);
        assert_eq!(matching[0].is_backfilled, expected_backfilled);
    }
}

#[tokio::test]
async fn schema_adds_only_two_history_tables_with_oid_checks_and_restrict_foreign_keys() {
    let app_data = tempdir().unwrap();
    let database = initialize_database(app_data.path()).await.unwrap();
    let health = devdesk_lib::application::inspect_health(&database)
        .await
        .unwrap();
    assert_eq!(health.migration_version, 24);
    assert_eq!(health.migrations.len(), 24);
    assert_eq!(
        health
            .migrations
            .iter()
            .map(|migration| migration.version)
            .collect::<Vec<_>>(),
        vec![1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24]
    );
    assert!(health.migrations.iter().all(|migration| migration.success));

    let tables: Vec<String> = sqlx::query_scalar(
        "SELECT name FROM sqlite_master WHERE type = 'table' \
         AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .fetch_all(database.pool())
    .await
    .unwrap();
    assert_eq!(
        tables,
        vec![
            "_sqlx_migrations",
            "activity_events",
            "agent_providers",
            "agent_sessions",
            "github_connection",
            "github_detail_cache",
            "github_issue_pages",
            "github_issues",
            "github_pull_request_baselines",
            "github_pull_request_pages",
            "github_pull_requests",
            "github_repos",
            "github_sync_repositories",
            "persistence_checks",
            "project_path_git_change_baselines",
            "project_path_git_commit_baseline_anchors",
            "project_path_git_commit_cursors",
            "project_path_git_snapshots",
            "project_paths",
            "project_repos",
            "projects",
            "source_sync_coverage",
            "source_sync_records",
            "sources",
            "task_links",
            "tasks",
        ]
    );
    let cursor_columns: Vec<String> = sqlx::query_scalar(
        "SELECT name FROM pragma_table_info('project_path_git_commit_cursors') ORDER BY cid",
    )
    .fetch_all(database.pool())
    .await
    .unwrap();
    assert_eq!(
        cursor_columns,
        vec![
            "project_path_id",
            "last_observed_head_oid",
            "backfill_completed_at",
            "last_success_at",
            "generation",
            "created_at",
            "updated_at",
        ]
    );
    let anchor_columns: Vec<String> = sqlx::query_scalar(
        "SELECT name FROM pragma_table_info('project_path_git_commit_baseline_anchors') ORDER BY cid",
    )
    .fetch_all(database.pool())
    .await
    .unwrap();
    assert_eq!(anchor_columns, vec!["project_path_id", "anchor_oid"]);

    for table in [
        "project_path_git_commit_cursors",
        "project_path_git_commit_baseline_anchors",
    ] {
        let rows = sqlx::query(&format!("PRAGMA foreign_key_list('{table}')"))
            .fetch_all(database.pool())
            .await
            .unwrap();
        assert_eq!(rows.len(), 1, "{table} has exactly one FK");
        let row = &rows[0];
        assert_eq!(row.try_get::<String, _>("table").unwrap(), "project_paths");
        assert_eq!(row.try_get::<String, _>("from").unwrap(), "project_path_id");
        assert_eq!(row.try_get::<String, _>("to").unwrap(), "id");
        assert_eq!(
            row.try_get::<String, _>("on_delete")
                .unwrap()
                .to_uppercase(),
            "RESTRICT"
        );
    }

    sqlx::query(
        "INSERT INTO projects \
         (id, name, description, status, merged_into_project_id, created_at, updated_at) \
         VALUES ('project-schema', 'Schema project', NULL, 'ACTIVE', NULL, 1, 1)",
    )
    .execute(database.pool())
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO project_paths \
         (id, project_id, root_path, canonical_path_hash, is_primary, last_scanned_at, \
          last_verified_at, availability_state, availability_reason_code, \
          availability_reason_message, created_at) \
         VALUES ('path-schema', 'project-schema', 'C:\\schema-root', 'schema-hash', 1, \
                 NULL, NULL, 'AVAILABLE', NULL, NULL, 1)",
    )
    .execute(database.pool())
    .await
    .unwrap();

    let sha1 = "a".repeat(40);
    let sha256 = "b".repeat(64);
    insert_cursor_for_schema(&database, "path-schema", Some(&sha1), 1, 100)
        .await
        .unwrap();
    assert!(
        insert_cursor_for_schema(&database, "path-schema", Some(&sha1), 1, 100)
            .await
            .is_err(),
        "one cursor per ProjectPath (primary key)"
    );
    sqlx::query(
        "DELETE FROM project_path_git_commit_cursors WHERE project_path_id = 'path-schema'",
    )
    .execute(database.pool())
    .await
    .unwrap();
    for invalid in [
        "A".repeat(40),
        "a".repeat(39),
        "a".repeat(41),
        "g".repeat(40),
        sha256.clone() + "00",
    ] {
        assert!(
            insert_cursor_for_schema(&database, "path-schema", Some(&invalid), 1, 100)
                .await
                .is_err(),
            "invalid cursor OID must be rejected: {invalid}"
        );
    }
    insert_cursor_for_schema(&database, "path-schema", None, 1, 100)
        .await
        .unwrap();
    sqlx::query(
        "DELETE FROM project_path_git_commit_cursors WHERE project_path_id = 'path-schema'",
    )
    .execute(database.pool())
    .await
    .unwrap();
    assert!(
        insert_cursor_for_schema(&database, "path-schema", Some(&sha1), 0, 100)
            .await
            .is_err(),
        "generation starts at 1"
    );
    assert!(
        insert_cursor_for_schema(&database, "path-schema", Some(&sha1), 1, -1)
            .await
            .is_err(),
        "negative timestamps are rejected"
    );
    insert_cursor_for_schema(&database, "path-schema", Some(&sha256), 1, 100)
        .await
        .unwrap();

    sqlx::query(
        "INSERT INTO project_path_git_commit_baseline_anchors (project_path_id, anchor_oid) \
         VALUES ('path-schema', ?)",
    )
    .bind(&sha256)
    .execute(database.pool())
    .await
    .unwrap();
    assert!(
        sqlx::query(
            "INSERT INTO project_path_git_commit_baseline_anchors (project_path_id, anchor_oid) \
             VALUES ('path-schema', ?)",
        )
        .bind(&sha256)
        .execute(database.pool())
        .await
        .is_err(),
        "baseline anchors are unique per path and OID"
    );
    for invalid in [
        "A".repeat(40),
        "a".repeat(39),
        "a".repeat(65),
        "z".repeat(40),
    ] {
        assert!(
            sqlx::query(
                "INSERT INTO project_path_git_commit_baseline_anchors (project_path_id, anchor_oid) \
                 VALUES ('path-schema', ?)",
            )
            .bind(&invalid)
            .execute(database.pool())
            .await
            .is_err(),
            "invalid baseline anchor must be rejected: {invalid}"
        );
    }

    assert!(
        sqlx::query("DELETE FROM project_paths WHERE id = 'path-schema'")
            .execute(database.pool())
            .await
            .is_err(),
        "cursor/anchor RESTRICT foreign keys keep history state from being silently deleted"
    );
}

#[tokio::test]
async fn version_10_database_upgrades_to_13_and_preserves_legacy_activity_sources_paths_and_probes()
{
    let app_data = tempdir().unwrap();
    let db_path = database_file(app_data.path());
    fs::create_dir_all(db_path.parent().unwrap()).unwrap();

    let all = sqlx::migrate!("./migrations");
    assert!(all
        .migrations
        .iter()
        .any(|migration| migration.version == 13));
    let up_to_v11: Vec<_> = all
        .migrations
        .iter()
        .filter(|migration| migration.version <= 11)
        .cloned()
        .collect();
    assert_eq!(up_to_v11.len(), 11);
    let old_migrator = Migrator {
        migrations: Cow::Owned(up_to_v11),
        ignore_missing: false,
        locking: true,
        no_tx: false,
    };
    let options = SqliteConnectOptions::new()
        .filename(&db_path)
        .create_if_missing(true)
        .foreign_keys(true);
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await
        .unwrap();
    old_migrator.run(&pool).await.unwrap();
    sqlx::query(
        "INSERT INTO persistence_checks (id, note, created_at) VALUES ('probe-v10', 'kept', 1700)",
    )
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO projects \
         (id, name, description, status, merged_into_project_id, created_at, updated_at) \
         VALUES ('project-v10', 'Saved project', 'Saved description', 'ARCHIVED', NULL, 1500, 1700)",
    )
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO project_paths \
         (id, project_id, root_path, canonical_path_hash, path_kind, removed_at, is_primary, \
          last_scanned_at, last_verified_at, availability_state, availability_reason_code, \
          availability_reason_message, created_at) \
         VALUES ('path-v10', 'project-v10', 'C:\\saved\\v10-root', 'hash-v10', 'GIT', NULL, 1, \
                 1600, 1500, 'AVAILABLE', NULL, NULL, 1500)",
    )
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO project_path_git_snapshots \
         (project_path_id, observed_at, head_json, status_json, recent_commit_json, remotes_json) \
         VALUES ('path-v10', 1600, ?, ?, NULL, '[]')",
    )
    .bind(r#"{"kind":"detached","oid":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}"#)
    .bind(r#"{"clean":true,"staged":0,"modified":0,"untracked":0,"conflicted":0}"#)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO source_sync_records \
         (id, source_id, started_at, finished_at, result, error_code, error_message) \
         VALUES ('sync-v10', 'git', 100, 200, 'SUCCEEDED', NULL, NULL)",
    )
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO source_sync_coverage \
         (id, sync_id, position, scope_key, scope_label, refreshed, confirmed_at, \
          reason_code, reason_message) \
         VALUES ('coverage-v10', 'sync-v10', 0, 'legacy:scope', 'Legacy scope', 1, 200, NULL, NULL)",
    )
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO activity_events \
         (id, project_id, source_type, source_id, event_type, title, description, payload_json, \
          occurred_at, collected_at, time_source, is_backfilled, dedupe_key) \
         VALUES ('event-v10', 'project-v10', 'SYSTEM', 'legacy-source', 'SYSTEM_NOTE', \
                 'Legacy activity', NULL, NULL, NULL, 1900, NULL, 0, 'legacy:event:v10')",
    )
    .execute(&pool)
    .await
    .unwrap();
    let old_versions: Vec<i64> =
        sqlx::query_scalar("SELECT version FROM _sqlx_migrations ORDER BY version")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(old_versions, vec![1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    let cursor_table_before: Option<String> = sqlx::query_scalar(
        "SELECT name FROM sqlite_master WHERE type = 'table' \
         AND name = 'project_path_git_commit_cursors'",
    )
    .fetch_optional(&pool)
    .await
    .unwrap();
    assert!(cursor_table_before.is_none());
    pool.close().await;

    let upgraded = initialize_database(app_data.path())
        .await
        .expect("a version-10 database upgrades in place");
    let health = devdesk_lib::application::inspect_health(&upgraded)
        .await
        .unwrap();
    assert_eq!(health.state, HealthState::Ready);
    assert_eq!(health.migration_version, 24);
    assert_eq!(health.migrations.len(), 24);
    assert_eq!(
        health
            .migrations
            .iter()
            .map(|migration| migration.version)
            .collect::<Vec<_>>(),
        vec![1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24]
    );
    assert!(health.migrations.iter().all(|migration| migration.success));
    for (table, expected) in [
        ("persistence_checks", 1),
        ("projects", 1),
        ("project_paths", 1),
        ("project_path_git_snapshots", 1),
        ("activity_events", 1),
        ("source_sync_records", 1),
        ("source_sync_coverage", 1),
        ("project_path_git_commit_cursors", 0),
        ("project_path_git_commit_baseline_anchors", 0),
    ] {
        assert_eq!(table_count(&upgraded, table).await, expected, "{table}");
    }
    let projects = devdesk_lib::projects::list_projects(&upgraded)
        .await
        .unwrap();
    assert_eq!(projects.len(), 1);
    assert_eq!(projects[0].id, "project-v10");
    assert_eq!(projects[0].name, "Saved project");
    assert_eq!(projects[0].paths[0].id, "path-v10");
    assert_eq!(projects[0].paths[0].root_path, r"C:\saved\v10-root");
    assert!(projects[0].paths[0].snapshot.is_some());
    let visible = list_visible_activity_events(&upgraded).await.unwrap();
    assert_eq!(visible.len(), 1);
    assert_eq!(visible[0].id, "event-v10");
    assert_eq!(visible[0].source_type, "SYSTEM");
    assert_eq!(visible[0].title, "Legacy activity");
    assert_eq!(visible[0].occurred_at, None);
    assert_eq!(visible[0].collected_at, 1900);
    let coverage = sqlx::query(
        "SELECT scope_key, confirmed_at FROM source_sync_coverage WHERE id = 'coverage-v10'",
    )
    .fetch_one(upgraded.pool())
    .await
    .unwrap();
    assert_eq!(
        coverage.try_get::<String, _>("scope_key").unwrap(),
        "legacy:scope"
    );
    assert_eq!(
        coverage.try_get::<Option<i64>, _>("confirmed_at").unwrap(),
        Some(200)
    );
    let probe: String =
        sqlx::query_scalar("SELECT note FROM persistence_checks WHERE id = 'probe-v10'")
            .fetch_one(upgraded.pool())
            .await
            .unwrap();
    assert_eq!(probe, "kept");

    upgraded.close().await;
    let reopened = initialize_database(app_data.path()).await.unwrap();
    let reopened_health = devdesk_lib::application::inspect_health(&reopened)
        .await
        .unwrap();
    assert_eq!(reopened_health.migration_version, 24);
    assert_eq!(reopened_health.migrations.len(), 24);
    assert_eq!(table_count(&reopened, "activity_events").await, 1);
    assert_eq!(
        table_count(&reopened, "project_path_git_commit_cursors").await,
        0
    );
}

#[tokio::test]
async fn branch_switch_excludes_baseline_history_and_rewrite_records_new_oids_once() {
    let (_app_data, database) = open_db().await;
    let temp = tempdir().unwrap();
    let repo = temp.path().join("branch-rewrite-repo");
    init_repo(&repo);
    let baseline = commit_at(
        &repo,
        "main baseline",
        "2026-12-10T01:00:00Z",
        "2026-12-10T01:00:00Z",
    );
    git_ok(&repo, &["checkout", "-b", "legacy"]);
    let legacy_existing = commit_at(
        &repo,
        "legacy commit that already existed at baseline",
        "2026-12-11T01:00:00Z",
        "2026-12-11T01:00:00Z",
    );
    git_ok(&repo, &["checkout", "main"]);

    let project = confirm_candidate(&database, repo.to_str().unwrap(), NOW)
        .await
        .unwrap()
        .project;
    let path_id = &project.paths[0].id;
    refresh_source(&database, GIT_SOURCE_ID, NOW).await.unwrap();
    let baseline_events = list_visible_activity_events(&database).await.unwrap();
    assert_eq!(baseline_events.len(), 1);
    assert_eq!(baseline_events[0].source_id, baseline);
    assert!(baseline_events[0].is_backfilled);
    let commit_events = |events: &[ActivityEvent]| -> Vec<ActivityEvent> {
        events
            .iter()
            .filter(|event| event.event_type == "GIT_COMMIT_CREATED")
            .cloned()
            .collect()
    };
    let checkout_events = |events: &[ActivityEvent]| -> Vec<ActivityEvent> {
        events
            .iter()
            .filter(|event| event.event_type == "GIT_CHECKOUT_CHANGED")
            .cloned()
            .collect()
    };

    // Switching to an already-existing baseline branch does not backfill its old history.
    git_ok(&repo, &["checkout", "legacy"]);
    refresh_source(&database, GIT_SOURCE_ID, NOW + 1_000)
        .await
        .unwrap();
    let after_switch = list_visible_activity_events(&database).await.unwrap();
    assert_eq!(commit_events(&after_switch), baseline_events);
    let switch_events = checkout_events(&after_switch);
    assert_eq!(switch_events.len(), 1);
    assert_eq!(switch_events[0].source_id, *path_id);
    assert_eq!(switch_events[0].collected_at, NOW + 1_000);
    assert_eq!(switch_events[0].occurred_at, None);
    assert!(!switch_events[0].is_backfilled);
    let switch_payload = switch_events[0].payload_json.as_deref().unwrap();
    assert!(switch_payload.contains("\"name\":\"main\""));
    assert!(switch_payload.contains("\"name\":\"legacy\""));
    let after_switch = cursor_row(&database, path_id).await.unwrap();
    assert_eq!(after_switch.0.as_deref(), Some(legacy_existing.as_str()));
    assert!(baseline_events
        .iter()
        .all(|event| event.source_id != legacy_existing));

    // A genuinely new commit on the switched branch is discovered from reachability.
    let live_on_legacy = commit_at(
        &repo,
        "new commit on switched branch",
        "2026-12-18T01:00:00Z",
        "2026-12-18T01:00:00Z",
    );
    refresh_source(&database, GIT_SOURCE_ID, NOW + 2_000)
        .await
        .unwrap();
    let after_live = list_visible_activity_events(&database).await.unwrap();
    assert_eq!(commit_events(&after_live).len(), 2);
    assert_eq!(checkout_events(&after_live).len(), 1);
    let live = after_live
        .iter()
        .find(|event| event.source_id == live_on_legacy)
        .unwrap();
    assert!(!live.is_backfilled);
    assert_eq!(live.collected_at, NOW + 2_000);

    // Rewrite the branch from its old tip: the replacement commit is new and recorded
    // once; the replaced commit's event is retained as history.
    git_ok(&repo, &["reset", "--hard", &legacy_existing]);
    let replacement = commit_at(
        &repo,
        "rewritten alternative commit",
        "2026-12-18T02:00:00Z",
        "2026-12-18T02:00:00Z",
    );
    refresh_source(&database, GIT_SOURCE_ID, NOW + 3_000)
        .await
        .unwrap();
    let after_rewrite = list_visible_activity_events(&database).await.unwrap();
    assert_eq!(commit_events(&after_rewrite).len(), 3);
    assert_eq!(checkout_events(&after_rewrite).len(), 1);
    let replacement_event = after_rewrite
        .iter()
        .find(|event| event.source_id == replacement)
        .unwrap();
    assert!(!replacement_event.is_backfilled);
    assert_eq!(replacement_event.collected_at, NOW + 3_000);
    assert!(after_rewrite
        .iter()
        .any(|event| event.source_id == live_on_legacy));

    // Switching back to main and then to the rewritten legacy tip is idempotent: old
    // baseline history stays excluded and already-recorded new OIDs are deduped.
    git_ok(&repo, &["checkout", "main"]);
    refresh_source(&database, GIT_SOURCE_ID, NOW + 4_000)
        .await
        .unwrap();
    let after_back_to_main = list_visible_activity_events(&database).await.unwrap();
    assert_eq!(
        commit_events(&after_back_to_main),
        commit_events(&after_rewrite)
    );
    let back_to_main_checkout = checkout_events(&after_back_to_main);
    assert_eq!(back_to_main_checkout.len(), 2);
    let latest_back_to_main = back_to_main_checkout
        .iter()
        .find(|event| event.collected_at == NOW + 4_000)
        .unwrap();
    assert_eq!(latest_back_to_main.source_id, *path_id);
    assert_eq!(latest_back_to_main.occurred_at, None);
    assert!(!latest_back_to_main.is_backfilled);
    let main_checkout_payload = latest_back_to_main.payload_json.as_deref().unwrap();
    assert!(main_checkout_payload.contains("\"name\":\"legacy\""));
    assert!(main_checkout_payload.contains("\"name\":\"main\""));
    git_ok(&repo, &["checkout", "legacy"]);
    refresh_source(&database, GIT_SOURCE_ID, NOW + 5_000)
        .await
        .unwrap();
    let after_return_to_legacy = list_visible_activity_events(&database).await.unwrap();
    assert_eq!(
        commit_events(&after_return_to_legacy),
        commit_events(&after_rewrite)
    );
    let return_checkouts = checkout_events(&after_return_to_legacy);
    assert_eq!(return_checkouts.len(), 3);
    let latest_return = return_checkouts
        .iter()
        .find(|event| event.collected_at == NOW + 5_000)
        .unwrap();
    assert_eq!(latest_return.source_id, *path_id);
    assert_eq!(latest_return.occurred_at, None);
    assert!(!latest_return.is_backfilled);
    assert_eq!(
        cursor_row(&database, path_id).await.unwrap().0.as_deref(),
        Some(replacement.as_str())
    );
}

#[tokio::test]
async fn baseline_anchor_bound_accepts_256_distinct_tips_and_fails_closed_at_257() {
    let (_app_data, database) = open_db().await;
    let temp = tempdir().unwrap();

    // Exactly 256 distinct local branch tips: main at the newest commit plus 255
    // additional branches at the older revisions. This one must be accepted.
    let accepted_repo = temp.path().join("anchors-256");
    init_repo(&accepted_repo);
    fast_import_linear(&accepted_repo, 256, NOW / 1000 - 20_000, 1, "anchor256");
    let accepted_revisions: Vec<String> =
        git_ok(&accepted_repo, &["rev-list", "--reverse", "HEAD"])
            .lines()
            .map(str::to_string)
            .collect();
    assert_eq!(accepted_revisions.len(), 256);
    create_branch_refs(&accepted_repo, &accepted_revisions[..255], "limit256");
    assert_eq!(
        git_ok(
            &accepted_repo,
            &["for-each-ref", "--format=%(objectname)", "refs/heads"]
        )
        .lines()
        .count(),
        256
    );
    let accepted_project = confirm_candidate(&database, accepted_repo.to_str().unwrap(), NOW)
        .await
        .unwrap()
        .project;
    let accepted_path_id = &accepted_project.paths[0].id;
    let accepted_view = refresh_source(&database, GIT_SOURCE_ID, NOW).await.unwrap();
    assert_eq!(
        accepted_view.latest_sync.as_ref().unwrap().result,
        SyncResult::Succeeded
    );
    assert_eq!(activity_count(&database).await, 200);
    assert_eq!(
        anchor_rows(&database, accepted_path_id)
            .await
            .unwrap()
            .len(),
        256
    );
    assert_eq!(
        cursor_row(&database, accepted_path_id)
            .await
            .unwrap()
            .0
            .as_deref(),
        Some(accepted_revisions[255].as_str())
    );

    // Soft-remove the accepted Project's path so the next refresh exercises only the
    // 257-anchor repository as a single failed scope.
    remove_project_path(&database, &accepted_project.id, accepted_path_id, NOW)
        .await
        .unwrap();

    let overflow_repo = temp.path().join("anchors-257");
    init_repo(&overflow_repo);
    fast_import_linear(&overflow_repo, 257, NOW / 1000 - 21_000, 1, "anchor257");
    let overflow_revisions: Vec<String> =
        git_ok(&overflow_repo, &["rev-list", "--reverse", "HEAD"])
            .lines()
            .map(str::to_string)
            .collect();
    assert_eq!(overflow_revisions.len(), 257);
    create_branch_refs(&overflow_repo, &overflow_revisions[..256], "limit257");
    assert_eq!(
        git_ok(
            &overflow_repo,
            &["for-each-ref", "--format=%(objectname)", "refs/heads"]
        )
        .lines()
        .count(),
        257
    );
    let overflow_project = confirm_candidate(&database, overflow_repo.to_str().unwrap(), NOW)
        .await
        .unwrap()
        .project;
    let overflow_path_id = &overflow_project.paths[0].id;
    let overflow_view = refresh_source(&database, GIT_SOURCE_ID, NOW + 1_000)
        .await
        .unwrap();
    let overflow_sync = overflow_view.latest_sync.as_ref().unwrap();
    assert_eq!(overflow_sync.result, SyncResult::Failed);
    assert_eq!(overflow_sync.coverage.len(), 1);
    assert!(!overflow_sync.coverage[0].refreshed);
    assert_eq!(overflow_sync.coverage[0].confirmed_at, None);
    assert_eq!(
        overflow_sync.coverage[0].reason.as_ref().unwrap().code,
        "git-history-boundary-too-large"
    );
    assert_eq!(
        activity_count(&database).await,
        200,
        "257-tip path emits nothing"
    );
    assert!(cursor_row(&database, overflow_path_id).await.is_none());
    assert!(anchor_rows(&database, overflow_path_id)
        .await
        .unwrap()
        .is_empty());

    // Removing one branch makes exactly 256 distinct tips, so a retry succeeds and imports
    // the bounded newest 200 commits.
    git_ok(
        &overflow_repo,
        &["update-ref", "-d", "refs/heads/limit257-000"],
    );
    let recovered_view = refresh_source(&database, GIT_SOURCE_ID, NOW + 2_000)
        .await
        .unwrap();
    let recovered_sync = recovered_view.latest_sync.as_ref().unwrap();
    assert_eq!(recovered_sync.result, SyncResult::Succeeded);
    assert!(recovered_sync.coverage[0].refreshed);
    assert_eq!(recovered_sync.coverage[0].confirmed_at, Some(NOW + 2_000));
    assert_eq!(activity_count(&database).await, 400);
    assert_eq!(
        anchor_rows(&database, overflow_path_id)
            .await
            .unwrap()
            .len(),
        256
    );
    assert_eq!(
        cursor_row(&database, overflow_path_id)
            .await
            .unwrap()
            .0
            .as_deref(),
        Some(overflow_revisions[256].as_str())
    );
}

#[tokio::test]
async fn coverage_insert_failure_rolls_back_events_cursor_anchors_and_sync_record() {
    let (_app_data, database) = open_db().await;
    let temp = tempdir().unwrap();
    let repo = temp.path().join("coverage-rollback-repo");
    init_repo(&repo);
    let head = commit_at(
        &repo,
        "coverage rollback commit",
        "2026-12-10T01:00:00Z",
        "2026-12-10T01:00:00Z",
    );
    let project = confirm_candidate(&database, repo.to_str().unwrap(), NOW)
        .await
        .unwrap()
        .project;
    let path_id = &project.paths[0].id;
    sqlx::query(
        "CREATE TRIGGER fail_git_coverage BEFORE INSERT ON source_sync_coverage \
         BEGIN SELECT RAISE(ABORT, 'injected git coverage insert failure'); END",
    )
    .execute(database.pool())
    .await
    .unwrap();

    // The SyncRecord insert succeeds before coverage is attempted; the coverage abort must
    // roll the SyncRecord, events, cursor and anchors back together.
    let error = refresh_source(&database, GIT_SOURCE_ID, NOW)
        .await
        .unwrap_err();
    assert_eq!(error.code, "database-error");
    assert_eq!(activity_count(&database).await, 0);
    assert!(cursor_row(&database, path_id).await.is_none());
    assert!(anchor_rows(&database, path_id).await.unwrap().is_empty());
    assert_eq!(sync_record_count(&database, GIT_SOURCE_ID).await, 0);
    assert_eq!(table_count(&database, "source_sync_coverage").await, 0);
    let failed_view = get_source(&database, GIT_SOURCE_ID, NOW).await.unwrap();
    assert!(failed_view.history.is_empty());
    assert_eq!(failed_view.last_success_at, None);

    sqlx::query("DROP TRIGGER fail_git_coverage")
        .execute(database.pool())
        .await
        .unwrap();
    let view = refresh_source(&database, GIT_SOURCE_ID, NOW).await.unwrap();
    assert_eq!(
        view.latest_sync.as_ref().unwrap().result,
        SyncResult::Succeeded
    );
    let events = list_visible_activity_events(&database).await.unwrap();
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].source_id, head);
    assert_eq!(cursor_row(&database, path_id).await.unwrap().3, 1);
    assert_eq!(sync_record_count(&database, GIT_SOURCE_ID).await, 1);
    assert_eq!(table_count(&database, "source_sync_coverage").await, 1);
}
