//! Focused 0016 integration tests: observed Git checkout / coarse worktree net changes.
//! Real temporary Git repositories and the real SQLite migrations are used; no harness is
//! copied from other suites. All assertions on the new event types ignore the pre-existing
//! 0010 `GIT_COMMIT_CREATED` rows produced by the same Git refresh.

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::process::{Command, Output};

use devdesk_lib::activity::list_visible_activity_events;
use devdesk_lib::database::{initialize_database, Database};
use devdesk_lib::domain::{ActivityEvent, PathIssue};
use devdesk_lib::git_change::{CheckoutIdentity, GitChangeObservation, WorktreeClass};
use devdesk_lib::project_grouping::{merge_projects, split_project};
use devdesk_lib::projects::{
    add_git_root, confirm_candidate, refresh_project, remove_project_path, set_project_archived,
    share_registered_path,
};
use devdesk_lib::sources::{
    get_source, record_git_path_refresh, refresh_source, set_source_enabled, GitPathRefreshRecord,
    SyncResult, GIT_SOURCE_ID,
};
use serde_json::Value;
use sqlx::Row;
use tempfile::tempdir;

const NOW: i64 = 1_798_000_000_000;

fn git(dir: &Path, args: &[&str]) -> Output {
    Command::new("git")
        .args(args)
        .current_dir(dir)
        .env("LC_ALL", "C")
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()
        .expect("git executable is required for fixtures")
}

fn git_ok(dir: &Path, args: &[&str]) -> String {
    let output = git(dir, args);
    assert!(
        output.status.success(),
        "git {:?} failed in {}: {}",
        args,
        dir.display(),
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).trim().to_string()
}

fn init_repo(dir: &Path) -> String {
    fs::create_dir_all(dir).unwrap();
    git_ok(dir, &["init", "-b", "main"]);
    configure_repo(dir);
    fs::write(dir.join("README.md"), "hello\n").unwrap();
    git_ok(dir, &["add", "README.md"]);
    git_ok(dir, &["commit", "-m", "initial commit"]);
    git_ok(dir, &["rev-parse", "HEAD"])
}

fn init_empty_repo(dir: &Path) {
    fs::create_dir_all(dir).unwrap();
    git_ok(dir, &["init", "-b", "main"]);
    configure_repo(dir);
}

fn configure_repo(dir: &Path) {
    git_ok(dir, &["config", "user.name", "DevDesk Change Test"]);
    git_ok(
        dir,
        &["config", "user.email", "change-test@example.invalid"],
    );
    git_ok(dir, &["config", "commit.gpgsign", "false"]);
    git_ok(dir, &["config", "core.autocrlf", "false"]);
}

fn commit_file(dir: &Path, name: &str, contents: &str) {
    fs::write(dir.join(name), contents).unwrap();
    git_ok(dir, &["add", name]);
    git_ok(dir, &["commit", "-m", "fixture change"]);
}

async fn open_db(app_data: &Path) -> Database {
    initialize_database(app_data)
        .await
        .expect("database initializes")
}

async fn refresh_git(database: &Database, now: i64) {
    refresh_source(database, GIT_SOURCE_ID, now).await.unwrap();
}

fn is_change_event(event: &ActivityEvent) -> bool {
    event.source_type == "GIT"
        && (event.event_type == "GIT_CHECKOUT_CHANGED"
            || event.event_type == "GIT_WORKTREE_CHANGED")
}

async fn change_events(database: &Database) -> Vec<ActivityEvent> {
    let mut events: Vec<ActivityEvent> = list_visible_activity_events(database)
        .await
        .unwrap()
        .into_iter()
        .filter(is_change_event)
        .collect();
    // Repository read order is newest first; tests reason in confirmation order. Within one
    // observation the insertion/evidence order is checkout first, then worktree.
    events.sort_by_key(|event| {
        (
            event.collected_at,
            if event.event_type == "GIT_CHECKOUT_CHANGED" {
                0
            } else {
                1
            },
            event.id.clone(),
        )
    });
    events
}

fn payload(event: &ActivityEvent) -> Value {
    serde_json::from_str(event.payload_json.as_deref().expect("payload_json present")).unwrap()
}

#[derive(Debug)]
struct BaselineRow {
    valid: i64,
    checkout_kind: Option<String>,
    checkout_name: Option<String>,
    worktree: Option<String>,
    sequence: i64,
    generation: i64,
    last_success_at: i64,
}

async fn baseline(database: &Database, project_id: &str, path_id: &str) -> BaselineRow {
    let row = sqlx::query(
        "SELECT baseline_valid, checkout_kind, checkout_name, worktree_class, \
                transition_sequence, generation, last_success_at \
         FROM project_path_git_change_baselines WHERE project_id = ? AND project_path_id = ?",
    )
    .bind(project_id)
    .bind(path_id)
    .fetch_one(database.pool())
    .await
    .unwrap();
    BaselineRow {
        valid: row.get("baseline_valid"),
        checkout_kind: row.get("checkout_kind"),
        checkout_name: row.get("checkout_name"),
        worktree: row.get("worktree_class"),
        sequence: row.get("transition_sequence"),
        generation: row.get("generation"),
        last_success_at: row.get("last_success_at"),
    }
}

async fn sync_record_count(database: &Database) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM source_sync_records WHERE source_id = 'git'")
        .fetch_one(database.pool())
        .await
        .unwrap()
}

fn fingerprint(dir: &Path) -> BTreeMap<String, Vec<u8>> {
    fn walk(base: &Path, dir: &Path, out: &mut BTreeMap<String, Vec<u8>>) {
        let mut entries: Vec<_> = fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap())
            .collect();
        entries.sort_by_key(|entry| entry.file_name());
        for entry in entries {
            let path = entry.path();
            let metadata = fs::symlink_metadata(&path).unwrap();
            if metadata.is_dir() {
                walk(base, &path, out);
            } else if metadata.is_file() {
                let relative = path
                    .strip_prefix(base)
                    .unwrap()
                    .to_string_lossy()
                    .replace('\\', "/");
                out.insert(relative, fs::read(&path).unwrap());
            }
        }
    }
    let mut out = BTreeMap::new();
    walk(dir, dir, &mut out);
    out
}

#[tokio::test]
async fn baseline_then_checkout_transition_matrix_with_unknown_time_and_sequence_dedupe() {
    let app_data = tempdir().unwrap();
    let database = open_db(app_data.path()).await;
    let repo = tempdir().unwrap();
    init_repo(repo.path());
    let project = confirm_candidate(&database, repo.path().to_str().unwrap(), NOW - 10_000)
        .await
        .unwrap()
        .project;
    let path_id = project.paths[0].id.clone();
    assert!(
        change_events(&database).await.is_empty(),
        "confirm/initial snapshot emits nothing"
    );

    // First complete observation: baseline only, no historical backfill for these types.
    refresh_git(&database, NOW).await;
    assert!(change_events(&database).await.is_empty());
    let first = baseline(&database, &project.id, &path_id).await;
    assert_eq!(
        (
            first.valid,
            first.checkout_kind.as_deref(),
            first.checkout_name.as_deref(),
            first.worktree.as_deref()
        ),
        (1, Some("BRANCH"), Some("main"), Some("CLEAN"))
    );
    assert_eq!((first.sequence, first.last_success_at), (0, NOW));

    // Unchanged success advances confirmation/generation only and emits no event.
    refresh_git(&database, NOW + 1_000).await;
    let unchanged = baseline(&database, &project.id, &path_id).await;
    assert_eq!(unchanged.sequence, 0);
    assert_eq!(unchanged.last_success_at, NOW + 1_000);
    assert!(unchanged.generation > first.generation);
    assert!(change_events(&database).await.is_empty());

    // Branch A -> B.
    git_ok(repo.path(), &["checkout", "-b", "feature/x"]);
    refresh_git(&database, NOW + 2_000).await;
    let events = change_events(&database).await;
    assert_eq!(events.len(), 1);
    let event = &events[0];
    assert_eq!(event.event_type, "GIT_CHECKOUT_CHANGED");
    assert_eq!(event.title, "当前检出变化");
    assert_eq!(event.description, None);
    assert_eq!(event.source_type, "GIT");
    assert_eq!(event.source_id, path_id);
    assert_eq!(event.project_id.as_deref(), Some(project.id.as_str()));
    assert_eq!(event.occurred_at, None);
    assert_eq!(event.time_source, None);
    assert_eq!(event.collected_at, NOW + 2_000);
    assert!(!event.is_backfilled);
    let body = payload(event);
    assert_eq!(body["kind"], "checkout");
    assert_eq!(
        body["from"],
        serde_json::json!({"kind":"branch","name":"main"})
    );
    assert_eq!(
        body["to"],
        serde_json::json!({"kind":"branch","name":"feature/x"})
    );
    let dedupe = event.dedupe_key.clone().unwrap();
    assert!(
        dedupe.contains(&project.id)
            && dedupe.contains(&path_id)
            && dedupe.ends_with(":1:GIT_CHECKOUT_CHANGED"),
        "{dedupe}"
    );
    assert_eq!(baseline(&database, &project.id, &path_id).await.sequence, 1);

    refresh_git(&database, NOW + 3_000).await;
    assert_eq!(
        change_events(&database).await.len(),
        1,
        "unchanged refresh does not duplicate"
    );

    // A -> B -> A -> B entirely between observations is only the net B -> B: nothing.
    git_ok(repo.path(), &["checkout", "main"]);
    git_ok(repo.path(), &["checkout", "feature/x"]);
    refresh_git(&database, NOW + 4_000).await;
    assert_eq!(change_events(&database).await.len(), 1);

    // Across successive observations each confirmed net transition emits once with a new key.
    for (offset, target, expected_total) in [
        (5_000, "main", 2),
        (6_000, "feature/x", 3),
        (7_000, "main", 4),
    ] {
        git_ok(repo.path(), &["checkout", target]);
        refresh_git(&database, NOW + offset).await;
        let events = change_events(&database).await;
        assert_eq!(events.len(), expected_total);
        assert_eq!(
            baseline(&database, &project.id, &path_id).await.sequence,
            expected_total as i64
        );
    }
    let keys: std::collections::BTreeSet<String> = change_events(&database)
        .await
        .into_iter()
        .map(|event| event.dedupe_key.unwrap())
        .collect();
    assert_eq!(
        keys.len(),
        4,
        "every confirmed transition instance has its own key"
    );

    // Same branch name with changed OID (a real commit) is not a checkout event.
    commit_file(repo.path(), "same-branch.txt", "same branch oid change\n");
    refresh_git(&database, NOW + 8_000).await;
    assert_eq!(change_events(&database).await.len(), 4);

    // main -> detached emits; detached OID A -> B emits nothing; detached -> main emits.
    git_ok(repo.path(), &["checkout", "--detach", "HEAD"]);
    refresh_git(&database, NOW + 9_000).await;
    assert_eq!(change_events(&database).await.len(), 5);
    assert_eq!(
        payload(&change_events(&database).await[4])["to"],
        serde_json::json!({"kind":"detached"})
    );
    commit_file(repo.path(), "detached.txt", "detached oid change\n");
    refresh_git(&database, NOW + 10_000).await;
    assert_eq!(change_events(&database).await.len(), 5);
    git_ok(repo.path(), &["checkout", "main"]);
    refresh_git(&database, NOW + 11_000).await;
    assert_eq!(change_events(&database).await.len(), 6);
    assert_eq!(
        payload(&change_events(&database).await[5])["from"],
        serde_json::json!({"kind":"detached"})
    );

    // Unborn: same-name unborn -> born emits nothing; an identity change still emits.
    let unborn_repo = tempdir().unwrap();
    init_empty_repo(unborn_repo.path());
    let unborn_project = confirm_candidate(&database, unborn_repo.path().to_str().unwrap(), NOW)
        .await
        .unwrap()
        .project;
    refresh_git(&database, NOW + 12_000).await;
    let before_unborn = change_events(&database)
        .await
        .iter()
        .filter(|event| event.event_type == "GIT_CHECKOUT_CHANGED")
        .count();
    commit_file(
        unborn_repo.path(),
        "first.txt",
        "first commit on unborn main\n",
    );
    refresh_git(&database, NOW + 13_000).await;
    assert_eq!(
        change_events(&database)
            .await
            .iter()
            .filter(|event| event.event_type == "GIT_CHECKOUT_CHANGED")
            .count(),
        before_unborn,
        "unborn main -> born main is not checkout"
    );
    git_ok(unborn_repo.path(), &["checkout", "--orphan", "other"]);
    refresh_git(&database, NOW + 14_000).await;
    let after_orphan = change_events(&database).await;
    let orphan_checkouts: Vec<_> = after_orphan
        .iter()
        .filter(|event| {
            event.collected_at == NOW + 14_000 && event.event_type == "GIT_CHECKOUT_CHANGED"
        })
        .collect();
    assert_eq!(orphan_checkouts.len(), 1);
    assert_eq!(
        after_orphan
            .iter()
            .filter(|event| event.event_type == "GIT_CHECKOUT_CHANGED")
            .count(),
        before_unborn + 1
    );
    let last = orphan_checkouts[0];
    assert_eq!(last.project_id.as_deref(), Some(unborn_project.id.as_str()));
    assert_eq!(
        payload(last)["from"],
        serde_json::json!({"kind":"branch","name":"main"})
    );
    assert_eq!(
        payload(last)["to"],
        serde_json::json!({"kind":"branch","name":"other"})
    );
}

#[tokio::test]
async fn worktree_coarse_transitions_counts_only_inconsistent_evidence_and_recovery() {
    let app_data = tempdir().unwrap();
    let database = open_db(app_data.path()).await;
    let repo = tempdir().unwrap();
    init_repo(repo.path());
    let project = confirm_candidate(&database, repo.path().to_str().unwrap(), NOW - 10_000)
        .await
        .unwrap()
        .project;
    let path_id = project.paths[0].id.clone();
    refresh_git(&database, NOW).await;
    assert!(change_events(&database).await.is_empty());

    // CLEAN -> CHANGES (untracked).
    fs::write(repo.path().join("a.txt"), "a\n").unwrap();
    refresh_git(&database, NOW + 1_000).await;
    let events = change_events(&database).await;
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].event_type, "GIT_WORKTREE_CHANGED");
    assert_eq!(events[0].title, "工作区变化");
    assert_eq!(events[0].occurred_at, None);
    assert_eq!(events[0].time_source, None);
    assert_eq!(events[0].collected_at, NOW + 1_000);
    let body = payload(&events[0]);
    assert_eq!(
        body,
        serde_json::json!({"kind":"worktree","from":"CLEAN","to":"CHANGES"})
    );
    assert!(!body.to_string().contains("a.txt"));

    // Counts-only / staged-unstaged distribution changes inside CHANGES emit nothing.
    fs::write(repo.path().join("b.txt"), "b\n").unwrap();
    git_ok(repo.path(), &["add", "a.txt"]);
    refresh_git(&database, NOW + 2_000).await;
    assert_eq!(change_events(&database).await.len(), 1);

    // CHANGES -> CLEAN (commit).
    git_ok(repo.path(), &["add", "b.txt"]);
    git_ok(repo.path(), &["commit", "-m", "clean again"]);
    refresh_git(&database, NOW + 3_000).await;
    let events = change_events(&database).await;
    assert_eq!(events.len(), 2);
    assert_eq!(
        payload(&events[1]),
        serde_json::json!({"kind":"worktree","from":"CHANGES","to":"CLEAN"})
    );

    // CLEAN -> CONFLICTED and CONFLICTED -> CLEAN.
    git_ok(repo.path(), &["checkout", "-b", "side"]);
    commit_file(repo.path(), "README.md", "side version\n");
    git_ok(repo.path(), &["checkout", "main"]);
    commit_file(repo.path(), "README.md", "main version\n");
    let merge = git(repo.path(), &["merge", "side"]);
    assert!(!merge.status.success(), "fixture merge must conflict");
    refresh_git(&database, NOW + 4_000).await;
    let events = change_events(&database).await;
    assert_eq!(events.len(), 3);
    assert_eq!(
        payload(&events[2]),
        serde_json::json!({"kind":"worktree","from":"CLEAN","to":"CONFLICTED"})
    );
    git_ok(repo.path(), &["merge", "--abort"]);
    refresh_git(&database, NOW + 5_000).await;
    let events = change_events(&database).await;
    assert_eq!(events.len(), 4);
    assert_eq!(
        payload(&events[3]),
        serde_json::json!({"kind":"worktree","from":"CONFLICTED","to":"CLEAN"})
    );
    assert_eq!(baseline(&database, &project.id, &path_id).await.sequence, 4);

    // Inconsistent/incomplete evidence is not a transition: it voids the comparable baseline.
    let records = vec![GitPathRefreshRecord {
        project_id: project.id.clone(),
        project_name: project.name.clone(),
        path_id: path_id.clone(),
        root_path: repo.path().to_string_lossy().into_owned(),
        success: true,
        issue: None,
        observed_head_oid: Some(git_ok(repo.path(), &["rev-parse", "HEAD"])),
        change_observation: None,
    }];
    record_git_path_refresh(&database, &records, NOW + 6_000)
        .await
        .unwrap();
    assert_eq!(
        change_events(&database).await.len(),
        4,
        "no event from inconsistent evidence"
    );
    let invalid = baseline(&database, &project.id, &path_id).await;
    assert_eq!(
        (invalid.valid, invalid.checkout_kind, invalid.worktree),
        (0, None, None)
    );
    assert_eq!(
        invalid.sequence, 4,
        "invalidation never advances or resets the sequence"
    );
    let source = get_source(&database, GIT_SOURCE_ID, NOW + 6_000)
        .await
        .unwrap();
    assert_eq!(
        source.latest_sync.as_ref().unwrap().result,
        SyncResult::Failed
    );
    assert!(!source.latest_sync.as_ref().unwrap().coverage[0].refreshed);

    // A real change after the gap only re-establishes the baseline; the next real change emits.
    git_ok(repo.path(), &["checkout", "-b", "after-bad-evidence"]);
    refresh_git(&database, NOW + 7_000).await;
    assert_eq!(change_events(&database).await.len(), 4, "no cross-gap diff");
    let rebaselined = baseline(&database, &project.id, &path_id).await;
    assert_eq!(
        (
            rebaselined.valid,
            rebaselined.checkout_name.as_deref(),
            rebaselined.sequence
        ),
        (1, Some("after-bad-evidence"), 4)
    );
    git_ok(repo.path(), &["checkout", "main"]);
    refresh_git(&database, NOW + 8_000).await;
    let events = change_events(&database).await;
    assert_eq!(events.len(), 5);
    assert_eq!(
        payload(&events[4])["from"],
        serde_json::json!({"kind":"branch","name":"after-bad-evidence"})
    );
}

#[tokio::test]
async fn failures_disable_remove_archive_invalidate_only_the_affected_paths() {
    let app_data = tempdir().unwrap();
    let database = open_db(app_data.path()).await;
    let repo_a = tempdir().unwrap();
    let repo_b = tempdir().unwrap();
    init_repo(repo_a.path());
    init_repo(repo_b.path());
    let project_a = confirm_candidate(&database, repo_a.path().to_str().unwrap(), NOW - 10_000)
        .await
        .unwrap()
        .project;
    let project_b = confirm_candidate(&database, repo_b.path().to_str().unwrap(), NOW - 10_000)
        .await
        .unwrap()
        .project;
    let path_a = project_a.paths[0].id.clone();
    let path_b = project_b.paths[0].id.clone();
    refresh_git(&database, NOW).await;

    // Path A becomes unavailable (its .git directory is moved); path B still observes a change.
    fs::rename(repo_a.path().join(".git"), repo_a.path().join(".git-aside")).unwrap();
    git_ok(repo_b.path(), &["checkout", "-b", "feature/b"]);
    refresh_git(&database, NOW + 1_000).await;
    let source = get_source(&database, GIT_SOURCE_ID, NOW + 1_000)
        .await
        .unwrap();
    assert_eq!(
        source.latest_sync.as_ref().unwrap().result,
        SyncResult::Partial
    );
    assert_eq!(baseline(&database, &project_a.id, &path_a).await.valid, 0);
    assert_eq!(baseline(&database, &project_b.id, &path_b).await.valid, 1);
    let events = change_events(&database).await;
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].project_id.as_deref(), Some(project_b.id.as_str()));

    // Recovery: first complete observation of A only rebaselines (no cross-gap diff).
    fs::rename(repo_a.path().join(".git-aside"), repo_a.path().join(".git")).unwrap();
    git_ok(repo_a.path(), &["checkout", "-b", "feature/a"]);
    refresh_git(&database, NOW + 2_000).await;
    let events = change_events(&database).await;
    assert_eq!(events.len(), 1);
    let recovered = baseline(&database, &project_a.id, &path_a).await;
    assert_eq!(
        (
            recovered.valid,
            recovered.checkout_name.as_deref(),
            recovered.sequence
        ),
        (1, Some("feature/a"), 0)
    );
    git_ok(repo_a.path(), &["checkout", "main"]);
    refresh_git(&database, NOW + 3_000).await;
    let events = change_events(&database).await;
    assert_eq!(events.len(), 2);
    assert_eq!(events[1].project_id.as_deref(), Some(project_a.id.as_str()));

    // Source disable -> re-enable cannot compare across the disabled period.
    git_ok(repo_a.path(), &["checkout", "-b", "feature/while-disabled"]);
    set_source_enabled(&database, GIT_SOURCE_ID, false, NOW + 4_000)
        .await
        .unwrap();
    assert_eq!(baseline(&database, &project_a.id, &path_a).await.valid, 0);
    set_source_enabled(&database, GIT_SOURCE_ID, true, NOW + 5_000)
        .await
        .unwrap();
    refresh_git(&database, NOW + 6_000).await;
    assert_eq!(
        change_events(&database).await.len(),
        2,
        "re-enable only rebaselines"
    );
    git_ok(repo_a.path(), &["checkout", "main"]);
    refresh_git(&database, NOW + 7_000).await;
    assert_eq!(change_events(&database).await.len(), 3);

    // Soft removal -> restore (add_git_root revives the same ProjectPath row).
    git_ok(repo_a.path(), &["checkout", "-b", "feature/while-removed"]);
    remove_project_path(&database, &project_a.id, &path_a, NOW + 8_000)
        .await
        .unwrap();
    assert_eq!(baseline(&database, &project_a.id, &path_a).await.valid, 0);
    add_git_root(
        &database,
        &project_a.id,
        repo_a.path().to_str().unwrap(),
        NOW + 9_000,
    )
    .await
    .unwrap();
    refresh_git(&database, NOW + 10_000).await;
    assert_eq!(
        change_events(&database).await.len(),
        3,
        "restored path only rebaselines"
    );
    assert_eq!(
        baseline(&database, &project_a.id, &path_a)
            .await
            .checkout_name
            .as_deref(),
        Some("feature/while-removed")
    );
    git_ok(repo_a.path(), &["checkout", "main"]);
    refresh_git(&database, NOW + 11_000).await;
    assert_eq!(change_events(&database).await.len(), 4);

    // Project archive -> restore is a chain break both ways (no diff across ineligibility).
    git_ok(repo_a.path(), &["checkout", "-b", "feature/while-archived"]);
    set_project_archived(&database, &project_a.id, true, NOW + 12_000)
        .await
        .unwrap();
    assert_eq!(baseline(&database, &project_a.id, &path_a).await.valid, 0);
    refresh_git(&database, NOW + 13_000).await;
    assert_eq!(
        change_events(&database).await.len(),
        4,
        "archived observation only rebaselines"
    );
    set_project_archived(&database, &project_a.id, false, NOW + 14_000)
        .await
        .unwrap();
    assert_eq!(baseline(&database, &project_a.id, &path_a).await.valid, 0);
    git_ok(repo_a.path(), &["checkout", "main"]);
    refresh_git(&database, NOW + 15_000).await;
    assert_eq!(
        change_events(&database).await.len(),
        4,
        "restore only rebaselines"
    );
    git_ok(repo_a.path(), &["checkout", "feature/while-archived"]);
    refresh_git(&database, NOW + 16_000).await;
    let events = change_events(&database).await;
    assert_eq!(events.len(), 5);
    assert_eq!(
        payload(&events[4])["to"],
        serde_json::json!({"kind":"branch","name":"feature/while-archived"})
    );

    // refresh_project uses the same transaction/baseline path.
    git_ok(repo_a.path(), &["checkout", "main"]);
    refresh_project(&database, &project_a.id, NOW + 17_000)
        .await
        .unwrap();
    assert_eq!(change_events(&database).await.len(), 6);
    assert_eq!(
        baseline(&database, &project_a.id, &path_a)
            .await
            .last_success_at,
        NOW + 17_000
    );
}

#[tokio::test]
async fn shared_root_attribution_linked_worktree_independence_and_read_only_refresh() {
    let app_data = tempdir().unwrap();
    let database = open_db(app_data.path()).await;
    let repo = tempdir().unwrap();
    let other_repo = tempdir().unwrap();
    init_repo(repo.path());
    init_repo(other_repo.path());
    let project_a = confirm_candidate(&database, repo.path().to_str().unwrap(), NOW - 10_000)
        .await
        .unwrap()
        .project;
    let project_b = confirm_candidate(&database, other_repo.path().to_str().unwrap(), NOW - 10_000)
        .await
        .unwrap()
        .project;
    let path_a = project_a.paths[0].id.clone();
    let shared = share_registered_path(&database, &path_a, &project_b.id, NOW - 5_000)
        .await
        .unwrap()
        .project;
    let path_b = shared
        .paths
        .iter()
        .find(|path| path.root_path == project_a.paths[0].root_path)
        .unwrap()
        .id
        .clone();
    assert_ne!(path_a, path_b, "each Project owns its own ProjectPath row");

    // A linked worktree is a separate confirmed ProjectPath.
    let worktree_parent = tempdir().unwrap();
    let worktree_path = worktree_parent.path().join("linked-wt");
    git_ok(
        repo.path(),
        &[
            "worktree",
            "add",
            "-b",
            "wt-branch",
            worktree_path.to_str().unwrap(),
        ],
    );
    let project_c = confirm_candidate(&database, worktree_path.to_str().unwrap(), NOW - 4_000)
        .await
        .unwrap()
        .project;
    let path_c = project_c.paths[0].id.clone();
    refresh_git(&database, NOW).await;
    assert!(change_events(&database).await.is_empty());

    // Same root shared by two Projects: one event each, attributed to each Project's own path.
    git_ok(repo.path(), &["checkout", "-b", "feature/shared"]);
    refresh_git(&database, NOW + 1_000).await;
    let events = change_events(&database).await;
    assert_eq!(events.len(), 2);
    let event_a = events
        .iter()
        .find(|event| event.project_id.as_deref() == Some(project_a.id.as_str()))
        .unwrap();
    let event_b = events
        .iter()
        .find(|event| event.project_id.as_deref() == Some(project_b.id.as_str()))
        .unwrap();
    assert_eq!(event_a.source_id, path_a);
    assert_eq!(event_b.source_id, path_b);
    assert_ne!(event_a.dedupe_key, event_b.dedupe_key);
    refresh_git(&database, NOW + 2_000).await;
    assert_eq!(
        change_events(&database).await.len(),
        2,
        "same Project dedupe; unchanged refresh repeats nothing"
    );

    // Changing the main worktree does not affect the linked worktree's independent baseline.
    git_ok(repo.path(), &["checkout", "main"]);
    refresh_git(&database, NOW + 3_000).await;
    let events = change_events(&database).await;
    assert_eq!(events.len(), 4);
    let latest: Vec<_> = events
        .iter()
        .filter(|event| event.collected_at == NOW + 3_000)
        .collect();
    assert_eq!(latest.len(), 2);
    assert!(latest.iter().all(|event| event.source_id != path_c));
    assert!(latest.iter().any(|event| event.source_id == path_a));
    assert!(latest.iter().any(|event| event.source_id == path_b));

    // A change observed inside the linked worktree emits only for its own ProjectPath.
    git_ok(&worktree_path, &["checkout", "-b", "wt-branch-2"]);
    refresh_git(&database, NOW + 4_000).await;
    let events = change_events(&database).await;
    assert_eq!(events.len(), 5);
    let worktree_event = events
        .iter()
        .find(|event| event.collected_at == NOW + 4_000)
        .unwrap();
    assert_eq!(worktree_event.source_id, path_c);
    assert_eq!(
        worktree_event.project_id.as_deref(),
        Some(project_c.id.as_str())
    );
    assert_eq!(
        payload(worktree_event)["from"],
        serde_json::json!({"kind":"branch","name":"wt-branch"})
    );
    assert_eq!(
        payload(worktree_event)["to"],
        serde_json::json!({"kind":"branch","name":"wt-branch-2"})
    );

    // The read-only refresh leaves both the main working copy + .git and the linked worktree
    // (including its gitdir metadata under the main repository) byte-for-byte unchanged.
    let main_before = fingerprint(repo.path());
    let wt_before = fingerprint(&worktree_path);
    refresh_git(&database, NOW + 5_000).await;
    assert_eq!(
        fingerprint(repo.path()),
        main_before,
        "main worktree/.git changed during refresh"
    );
    assert_eq!(
        fingerprint(&worktree_path),
        wt_before,
        "linked worktree changed during refresh"
    );
    assert_eq!(change_events(&database).await.len(), 5);
}

#[tokio::test]
async fn injected_event_baseline_coverage_and_cursor_failures_roll_back_and_retry_once() {
    let app_data = tempdir().unwrap();
    let database = open_db(app_data.path()).await;
    let repo = tempdir().unwrap();
    init_repo(repo.path());
    let project = confirm_candidate(&database, repo.path().to_str().unwrap(), NOW - 10_000)
        .await
        .unwrap()
        .project;
    let path_id = project.paths[0].id.clone();
    refresh_git(&database, NOW).await;
    let syncs_after_baseline = sync_record_count(&database).await;

    // 1. Event insert failure: event, baseline, commit cursor/events and sync batch all roll back.
    git_ok(repo.path(), &["checkout", "-b", "feature/atomic"]);
    sqlx::query("CREATE TRIGGER fail_change_event BEFORE INSERT ON activity_events WHEN NEW.event_type = 'GIT_CHECKOUT_CHANGED' BEGIN SELECT RAISE(ABORT, 'injected event failure'); END").execute(database.pool()).await.unwrap();
    let before = baseline(&database, &project.id, &path_id).await;
    assert!(refresh_source(&database, GIT_SOURCE_ID, NOW + 1_000)
        .await
        .is_err());
    assert!(change_events(&database).await.is_empty());
    let after = baseline(&database, &project.id, &path_id).await;
    assert_eq!(
        (
            after.checkout_name.as_deref(),
            after.sequence,
            after.generation,
            after.last_success_at
        ),
        (Some("main"), 0, before.generation, before.last_success_at)
    );
    assert_eq!(sync_record_count(&database).await, syncs_after_baseline);
    sqlx::query("DROP TRIGGER fail_change_event")
        .execute(database.pool())
        .await
        .unwrap();
    refresh_git(&database, NOW + 1_000).await;
    assert_eq!(
        change_events(&database).await.len(),
        1,
        "retry emits the transition exactly once"
    );
    assert_eq!(baseline(&database, &project.id, &path_id).await.sequence, 1);
    assert_eq!(sync_record_count(&database).await, syncs_after_baseline + 1);
    refresh_git(&database, NOW + 1_500).await;
    assert_eq!(change_events(&database).await.len(), 1);

    // 2. Baseline update failure: inserted event rolls back with the baseline and sync record.
    git_ok(repo.path(), &["checkout", "main"]);
    sqlx::query("CREATE TRIGGER fail_change_baseline BEFORE UPDATE ON project_path_git_change_baselines WHEN NEW.checkout_name = 'main' BEGIN SELECT RAISE(ABORT, 'injected baseline failure'); END").execute(database.pool()).await.unwrap();
    let before = baseline(&database, &project.id, &path_id).await;
    assert!(refresh_source(&database, GIT_SOURCE_ID, NOW + 2_000)
        .await
        .is_err());
    assert_eq!(
        change_events(&database).await.len(),
        1,
        "no lost baseline -> duplicate event leak"
    );
    let after = baseline(&database, &project.id, &path_id).await;
    assert_eq!(
        (
            after.checkout_name.as_deref(),
            after.sequence,
            after.generation
        ),
        (Some("feature/atomic"), 1, before.generation)
    );
    assert_eq!(sync_record_count(&database).await, syncs_after_baseline + 2);
    sqlx::query("DROP TRIGGER fail_change_baseline")
        .execute(database.pool())
        .await
        .unwrap();
    refresh_git(&database, NOW + 2_000).await;
    assert_eq!(change_events(&database).await.len(), 2);
    assert_eq!(baseline(&database, &project.id, &path_id).await.sequence, 2);

    // 3. Existing commit-cursor update failure: baseline + checkout/worktree events roll back.
    git_ok(repo.path(), &["checkout", "-b", "feature/cursor-fail"]);
    sqlx::query("CREATE TRIGGER fail_commit_cursor BEFORE UPDATE ON project_path_git_commit_cursors BEGIN SELECT RAISE(ABORT, 'injected cursor failure'); END").execute(database.pool()).await.unwrap();
    let before = baseline(&database, &project.id, &path_id).await;
    assert!(refresh_source(&database, GIT_SOURCE_ID, NOW + 3_000)
        .await
        .is_err());
    assert_eq!(change_events(&database).await.len(), 2);
    let after = baseline(&database, &project.id, &path_id).await;
    assert_eq!(
        (
            after.checkout_name.as_deref(),
            after.sequence,
            after.generation
        ),
        (Some("main"), 2, before.generation)
    );
    let commits_after = sync_record_count(&database).await;
    assert_eq!(commits_after, syncs_after_baseline + 3);
    sqlx::query("DROP TRIGGER fail_commit_cursor")
        .execute(database.pool())
        .await
        .unwrap();
    refresh_git(&database, NOW + 3_000).await;
    assert_eq!(change_events(&database).await.len(), 3);
    assert_eq!(baseline(&database, &project.id, &path_id).await.sequence, 3);

    // 4. Coverage insert failure: everything in the batch rolls back, including the baseline.
    git_ok(repo.path(), &["checkout", "main"]);
    sqlx::query("CREATE TRIGGER fail_coverage BEFORE INSERT ON source_sync_coverage BEGIN SELECT RAISE(ABORT, 'injected coverage failure'); END").execute(database.pool()).await.unwrap();
    let before = baseline(&database, &project.id, &path_id).await;
    assert!(refresh_source(&database, GIT_SOURCE_ID, NOW + 4_000)
        .await
        .is_err());
    assert_eq!(change_events(&database).await.len(), 3);
    let after = baseline(&database, &project.id, &path_id).await;
    assert_eq!(
        (
            after.checkout_name.as_deref(),
            after.sequence,
            after.generation
        ),
        (Some("feature/cursor-fail"), 3, before.generation)
    );
    assert_eq!(sync_record_count(&database).await, syncs_after_baseline + 4);
    sqlx::query("DROP TRIGGER fail_coverage")
        .execute(database.pool())
        .await
        .unwrap();
    refresh_git(&database, NOW + 4_000).await;
    assert_eq!(change_events(&database).await.len(), 4);
    assert_eq!(baseline(&database, &project.id, &path_id).await.sequence, 4);

    // Both kinds in one confirmed observation: checkout first, worktree second, same batch.
    git_ok(repo.path(), &["checkout", "-b", "feature/both"]);
    fs::write(repo.path().join("dirty.txt"), "dirty\n").unwrap();
    refresh_git(&database, NOW + 5_000).await;
    let events = change_events(&database).await;
    assert_eq!(events.len(), 6);
    assert_eq!(events[4].event_type, "GIT_CHECKOUT_CHANGED");
    assert_eq!(events[5].event_type, "GIT_WORKTREE_CHANGED");
    // Insertion order inside the one transaction is also checkout, then worktree.
    let inserted: Vec<String> = sqlx::query_scalar(
        "SELECT event_type FROM activity_events WHERE event_type IN ('GIT_CHECKOUT_CHANGED', 'GIT_WORKTREE_CHANGED') \
         AND collected_at = ? ORDER BY rowid",
    )
    .bind(NOW + 5_000)
    .fetch_all(database.pool())
    .await
    .unwrap();
    assert_eq!(
        inserted,
        vec![
            "GIT_CHECKOUT_CHANGED".to_string(),
            "GIT_WORKTREE_CHANGED".to_string()
        ]
    );
    assert_eq!(
        (events[4].collected_at, events[5].collected_at),
        (NOW + 5_000, NOW + 5_000)
    );
    assert_eq!(
        baseline(&database, &project.id, &path_id).await.sequence,
        5,
        "one observation, one sequence"
    );
    assert!(events[4]
        .dedupe_key
        .as_ref()
        .unwrap()
        .ends_with(":5:GIT_CHECKOUT_CHANGED"));
    assert!(events[5]
        .dedupe_key
        .as_ref()
        .unwrap()
        .ends_with(":5:GIT_WORKTREE_CHANGED"));
}

#[tokio::test]
async fn merge_and_split_transformations_void_baselines_and_rebaseline_without_events() {
    let app_data = tempdir().unwrap();
    let database = open_db(app_data.path()).await;
    let repo_a = tempdir().unwrap();
    let repo_b = tempdir().unwrap();
    let repo_c = tempdir().unwrap();
    init_repo(repo_a.path());
    init_repo(repo_b.path());
    init_repo(repo_c.path());
    let project_a = confirm_candidate(&database, repo_a.path().to_str().unwrap(), NOW - 10_000)
        .await
        .unwrap()
        .project;
    let project_b = confirm_candidate(&database, repo_b.path().to_str().unwrap(), NOW - 10_000)
        .await
        .unwrap()
        .project;
    let project_c = confirm_candidate(&database, repo_c.path().to_str().unwrap(), NOW - 10_000)
        .await
        .unwrap()
        .project;
    let path_a = project_a.paths[0].id.clone();
    refresh_git(&database, NOW).await;
    assert!(change_events(&database).await.is_empty());

    // Merge B into A: both Projects' baselines are void, including keeper's other paths.
    let merged = merge_projects(&database, &project_b.id, &project_a.id, NOW + 1_000)
        .await
        .unwrap();
    assert_eq!(merged.moved_paths, 1);
    assert_eq!(baseline(&database, &project_a.id, &path_a).await.valid, 0);
    git_ok(repo_a.path(), &["checkout", "-b", "feature/after-merge"]);
    refresh_git(&database, NOW + 2_000).await;
    assert!(
        change_events(&database).await.is_empty(),
        "first observation after merge rebaselines only"
    );
    assert_eq!(
        baseline(&database, &project_a.id, &path_a)
            .await
            .checkout_name
            .as_deref(),
        Some("feature/after-merge")
    );
    git_ok(repo_a.path(), &["checkout", "main"]);
    refresh_git(&database, NOW + 3_000).await;
    assert_eq!(change_events(&database).await.len(), 1);

    // Split path A from A into C: both sides' baselines void; first observation rebaselines.
    let split = split_project(
        &database,
        &project_a.id,
        &project_c.id,
        std::slice::from_ref(&path_a),
        &[],
        &[],
        NOW + 4_000,
    )
    .await
    .unwrap();
    assert_eq!(split.moved_paths, 1);
    assert_eq!(baseline(&database, &project_a.id, &path_a).await.valid, 0);
    git_ok(repo_a.path(), &["checkout", "-b", "feature/after-split"]);
    refresh_git(&database, NOW + 5_000).await;
    assert_eq!(
        change_events(&database).await.len(),
        1,
        "first observation after split rebaselines only"
    );
    let moved = baseline(&database, &project_c.id, &path_a).await;
    assert_eq!(
        (moved.valid, moved.checkout_name.as_deref(), moved.sequence),
        (1, Some("feature/after-split"), 0)
    );
    git_ok(repo_a.path(), &["checkout", "main"]);
    refresh_git(&database, NOW + 6_000).await;
    let events = change_events(&database).await;
    assert_eq!(events.len(), 2);
    assert_eq!(
        events[1].project_id.as_deref(),
        Some(project_c.id.as_str()),
        "new attribution uses the target Project"
    );
    assert_eq!(events[1].source_id, path_a);

    // A fresh Project confirm (add_git_root on an existing Project with a new path) only
    // establishes its baseline; no event is created from the confirming snapshot.
    let repo_d = tempdir().unwrap();
    init_repo(repo_d.path());
    let project_d = confirm_candidate(&database, worktree_or(repo_d.path()), NOW - 1_000)
        .await
        .unwrap()
        .project;
    assert!(change_events(&database)
        .await
        .iter()
        .all(|event| event.project_id.as_deref() != Some(project_d.id.as_str())));
}

#[tokio::test]
async fn service_level_invalidation_failure_and_known_bad_before_planning_reads_are_fail_closed() {
    // Part 1: service-level invalidation persistence failure must fail the refresh, never
    // report success or emit anything based on the stale baseline.
    let app_data = tempdir().unwrap();
    let database = open_db(app_data.path()).await;
    let repo = tempdir().unwrap();
    init_repo(repo.path());
    let project = confirm_candidate(&database, repo.path().to_str().unwrap(), NOW - 10_000)
        .await
        .unwrap()
        .project;
    let path_id = project.paths[0].id.clone();
    refresh_git(&database, NOW).await;
    assert_eq!(baseline(&database, &project.id, &path_id).await.valid, 1);
    let syncs_before = sync_record_count(&database).await;

    fs::rename(repo.path().join(".git"), repo.path().join(".git-aside")).unwrap();
    sqlx::query(
        "CREATE TRIGGER fail_change_invalidation \
         BEFORE UPDATE ON project_path_git_change_baselines \
         WHEN NEW.baseline_valid = 0 \
         BEGIN SELECT RAISE(ABORT, 'injected invalidation failure'); END",
    )
    .execute(database.pool())
    .await
    .unwrap();
    let error = refresh_source(&database, GIT_SOURCE_ID, NOW + 1_000)
        .await
        .unwrap_err();
    assert_eq!(
        error.code, "database-error",
        "invalidation failure is reported as an error"
    );
    assert!(change_events(&database).await.is_empty());
    assert_eq!(
        baseline(&database, &project.id, &path_id).await.valid,
        1,
        "the old baseline is untouched because persisting the invalidation failed"
    );
    assert_eq!(
        sync_record_count(&database).await,
        syncs_before,
        "no successful sync batch was reported"
    );
    sqlx::query("DROP TRIGGER fail_change_invalidation")
        .execute(database.pool())
        .await
        .unwrap();
    fs::rename(repo.path().join(".git-aside"), repo.path().join(".git")).unwrap();

    // Part 2: a known-bad path A is invalidated before any fallible planning read for B.
    // A planning read failure (here: missing commit-cursor table) voids every baseline in
    // the aborted batch and returns an error; recovery only re-establishes baselines.
    let app_data2 = tempdir().unwrap();
    let database = open_db(app_data2.path()).await;
    let repo_a = tempdir().unwrap();
    let repo_b = tempdir().unwrap();
    init_repo(repo_a.path());
    init_repo(repo_b.path());
    let project_a = confirm_candidate(&database, repo_a.path().to_str().unwrap(), NOW - 10_000)
        .await
        .unwrap()
        .project;
    let project_b = confirm_candidate(&database, repo_b.path().to_str().unwrap(), NOW - 10_000)
        .await
        .unwrap()
        .project;
    let path_a = project_a.paths[0].id.clone();
    let path_b = project_b.paths[0].id.clone();
    refresh_git(&database, NOW).await;
    assert_eq!(baseline(&database, &project_a.id, &path_a).await.valid, 1);
    assert_eq!(baseline(&database, &project_b.id, &path_b).await.valid, 1);

    sqlx::query("ALTER TABLE project_path_git_commit_cursors RENAME TO project_path_git_commit_cursors_aside")
        .execute(database.pool())
        .await
        .unwrap();
    let records = vec![
        GitPathRefreshRecord {
            project_id: project_a.id.clone(),
            project_name: project_a.name.clone(),
            path_id: path_a.clone(),
            root_path: repo_a.path().to_string_lossy().into_owned(),
            success: false,
            issue: Some(PathIssue::new(
                "worktree-unavailable",
                "注入的路径 A 观察失败。",
            )),
            observed_head_oid: None,
            change_observation: None,
        },
        GitPathRefreshRecord {
            project_id: project_b.id.clone(),
            project_name: project_b.name.clone(),
            path_id: path_b.clone(),
            root_path: repo_b.path().to_string_lossy().into_owned(),
            success: true,
            issue: None,
            observed_head_oid: Some(git_ok(repo_b.path(), &["rev-parse", "HEAD"])),
            change_observation: Some(GitChangeObservation {
                checkout: CheckoutIdentity::branch("main"),
                worktree: WorktreeClass::Clean,
            }),
        },
    ];
    let error = record_git_path_refresh(&database, &records, NOW + 1_000)
        .await
        .unwrap_err();
    assert_eq!(error.code, "database-error");
    assert_eq!(
        baseline(&database, &project_a.id, &path_a).await.valid,
        0,
        "known-bad path A was invalidated before path B's failing baseline/cursor read"
    );
    assert_eq!(
        baseline(&database, &project_b.id, &path_b).await.valid,
        0,
        "the aborted planning batch voids every baseline in that batch"
    );
    assert!(change_events(&database).await.is_empty());
    sqlx::query("ALTER TABLE project_path_git_commit_cursors_aside RENAME TO project_path_git_commit_cursors")
        .execute(database.pool())
        .await
        .unwrap();

    git_ok(repo_a.path(), &["checkout", "-b", "feature/gap-a"]);
    git_ok(repo_b.path(), &["checkout", "-b", "feature/gap-b"]);
    refresh_git(&database, NOW + 2_000).await;
    assert!(
        change_events(&database).await.is_empty(),
        "no cross-gap events after the aborted planning refresh"
    );
    assert_eq!(
        baseline(&database, &project_a.id, &path_a)
            .await
            .checkout_name
            .as_deref(),
        Some("feature/gap-a")
    );
    git_ok(repo_a.path(), &["checkout", "main"]);
    refresh_git(&database, NOW + 3_000).await;
    assert_eq!(change_events(&database).await.len(), 1);
}

fn worktree_or(path: &Path) -> &str {
    path.to_str().unwrap()
}
