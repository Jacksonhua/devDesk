//! 0004 — ProjectPath identity, shared roots, availability, archive/restore and
//! association removal. Every test uses synthetic temporary directories and real local Git
//! repositories; no user directory is ever touched.

use std::borrow::Cow;
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

use devdesk_lib::application::{create_persistence_check, inspect_health, list_persistence_checks};
use devdesk_lib::database::{database_file, initialize_database, Database};
use devdesk_lib::domain::{ObservedHead, PathAvailability, ProjectPathKind, ProjectStatus};
use devdesk_lib::git::{canonical_fs_path, canonical_path_hash};
use devdesk_lib::projects::{
    add_git_root, add_non_git_root, confirm_candidate, get_project, list_projects, refresh_project,
    remove_project_path, scan_directory, set_project_archived, share_registered_path,
};
use sha2::{Digest, Sha256};
use sqlx::migrate::Migrator;
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use sqlx::Row;
use tempfile::tempdir;

fn raw_git(dir: &Path, args: &[&str]) -> Output {
    Command::new("git")
        .args(args)
        .current_dir(dir)
        .output()
        .expect("git executable is required for the project tests")
}

fn git_ok(dir: &Path, args: &[&str]) -> String {
    let output = raw_git(dir, args);
    assert!(
        output.status.success(),
        "git {:?} failed in {}: {}",
        args,
        dir.display(),
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).trim().to_string()
}

fn configure_repo(dir: &Path) {
    git_ok(dir, &["config", "user.name", "DevDesk Test"]);
    git_ok(
        dir,
        &["config", "user.email", "devdesk-test@example.invalid"],
    );
    git_ok(dir, &["config", "commit.gpgsign", "false"]);
    git_ok(dir, &["config", "core.autocrlf", "false"]);
}

/// Creates a real Git working copy with one commit.
fn init_repo(dir: &Path) -> String {
    fs::create_dir_all(dir).unwrap();
    git_ok(dir, &["init", "-b", "main"]);
    configure_repo(dir);
    fs::write(dir.join("README.md"), "hello\n").unwrap();
    git_ok(dir, &["add", "README.md"]);
    git_ok(dir, &["commit", "-m", "initial commit"]);
    git_ok(dir, &["rev-parse", "HEAD"])
}

async fn open_db(app_data: &Path) -> Database {
    initialize_database(app_data)
        .await
        .expect("database initializes")
}

async fn table_count(database: &Database, table: &str) -> i64 {
    let sql = format!("SELECT COUNT(*) FROM {table}");
    sqlx::query_scalar(&sql)
        .fetch_one(database.pool())
        .await
        .unwrap()
}

fn canonical_text(path: &Path) -> String {
    canonical_fs_path(path)
        .unwrap()
        .to_string_lossy()
        .into_owned()
}

fn hash_of(path: &Path) -> String {
    canonical_path_hash(&canonical_fs_path(path).unwrap())
}

fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn walk_fingerprint(dir: &Path, base: &Path, out: &mut BTreeMap<String, String>) {
    let mut entries: Vec<_> = fs::read_dir(dir)
        .unwrap()
        .map(|entry| entry.unwrap())
        .collect();
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        let path = entry.path();
        let metadata = fs::symlink_metadata(&path).unwrap();
        if metadata.is_dir() {
            walk_fingerprint(&path, base, out);
        } else if metadata.is_file() {
            let relative = path
                .strip_prefix(base)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            out.insert(relative, sha256_hex(&fs::read(&path).unwrap()));
        }
    }
}

/// Byte-level fingerprint of the entire working tree **and** its Git metadata directory.
fn fingerprint(dir: &Path) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    walk_fingerprint(dir, dir, &mut out);
    out
}

#[cfg(windows)]
fn create_directory_link(link: &Path, target: &Path) -> bool {
    Command::new("cmd")
        .args([
            "/C",
            "mklink",
            "/J",
            link.to_str().unwrap(),
            target.to_str().unwrap(),
        ])
        .output()
        .map(|output| output.status.success())
        .unwrap_or(false)
}

#[cfg(not(windows))]
fn create_directory_link(link: &Path, target: &Path) -> bool {
    std::os::unix::fs::symlink(target, link).is_ok()
}

#[cfg(windows)]
fn remove_directory_link(link: &Path) {
    let _ = fs::remove_dir(link);
}

#[cfg(not(windows))]
fn remove_directory_link(link: &Path) {
    let _ = fs::remove_file(link);
}

fn candidate_root(scan: &devdesk_lib::domain::ScanResult, root: &str) -> String {
    scan.candidates
        .iter()
        .find(|candidate| candidate.root_path == root)
        .unwrap_or_else(|| {
            panic!(
                "no candidate at {root}; candidates: {:?}; warnings: {:?}",
                scan.candidates
                    .iter()
                    .map(|candidate| candidate.root_path.as_str())
                    .collect::<Vec<_>>(),
                scan.warnings
            )
        })
        .root_path
        .clone()
}

#[tokio::test]
async fn canonical_identity_deduplicates_aliases_within_a_project_and_explicit_sharing_adds_other_projects(
) {
    let tmp = tempdir().unwrap();
    let workspace = tmp.path().join("workspace");
    let alpha = workspace.join("AlphaRepo");
    let beta = workspace.join("BetaRepo");
    init_repo(&alpha);
    init_repo(&beta);
    let database = open_db(tmp.path()).await;
    let scan = scan_directory(&database, workspace.to_str().unwrap(), 1000)
        .await
        .unwrap();
    assert_eq!(scan.candidates.len(), 2, "warnings: {:?}", scan.warnings);
    let alpha_root = candidate_root(&scan, &canonical_text(&alpha));
    let beta_root = candidate_root(&scan, &canonical_text(&beta));
    let alpha_candidate = scan
        .candidates
        .iter()
        .find(|candidate| candidate.root_path == alpha_root)
        .unwrap()
        .clone();

    let project_a = confirm_candidate(&database, &alpha_root, 1000)
        .await
        .unwrap();
    let project_b = confirm_candidate(&database, &beta_root, 1000)
        .await
        .unwrap();
    assert!(project_a.created && project_b.created);
    assert_ne!(project_a.project.id, project_b.project.id);
    let a_path_id = project_a.project.paths[0].id.clone();
    let a_hash = project_a.project.paths[0].canonical_path_hash.clone();
    assert_eq!(a_hash, alpha_candidate.canonical_path_hash);
    assert_eq!(project_a.project.paths[0].root_path, alpha_root);

    // A junction alias resolves to the same real filesystem identity as the registered root.
    let alias_link = workspace.join("alpha-alias");
    assert!(
        create_directory_link(&alias_link, &alpha),
        "test requires the ability to create a directory junction/symlink"
    );
    let alias_text = alias_link.to_string_lossy().into_owned();
    let by_alias = add_git_root(&database, &project_a.project.id, &alias_text, 2000)
        .await
        .unwrap();
    assert!(
        !by_alias.added,
        "a junction alias of an already registered root must not add a second path"
    );
    assert_eq!(by_alias.project.paths.len(), 1);
    assert_eq!(by_alias.project.paths[0].id, a_path_id);
    assert_eq!(by_alias.project.paths[0].canonical_path_hash, a_hash);
    assert_eq!(by_alias.project.paths[0].root_path, alpha_root);
    assert_eq!(
        by_alias.project.paths[0]
            .snapshot
            .as_ref()
            .unwrap()
            .observed_at,
        2000,
        "an explicit re-add refreshes the observation without adding a row"
    );
    assert_eq!(table_count(&database, "projects").await, 2);
    assert_eq!(table_count(&database, "project_paths").await, 2);
    assert_eq!(
        table_count(&database, "project_path_git_snapshots").await,
        2
    );

    // Case-only aliases are the same identity on Windows.
    #[cfg(windows)]
    {
        let upper = alpha_root.to_uppercase();
        assert_ne!(upper, alpha_root);
        let by_case = add_git_root(&database, &project_a.project.id, &upper, 2500)
            .await
            .unwrap();
        assert!(!by_case.added, "case must not create a second ProjectPath");
        assert_eq!(by_case.project.paths.len(), 1);
        assert_eq!(by_case.project.paths[0].id, a_path_id);
        assert_eq!(table_count(&database, "project_paths").await, 2);
    }

    // Explicit sharing adds the already registered root to another Project as its own
    // per-Project association; the source association is not moved or rewritten.
    let shared = share_registered_path(&database, &a_path_id, &project_b.project.id, 3000)
        .await
        .unwrap();
    assert!(shared.added);
    assert_eq!(shared.project.id, project_b.project.id);
    assert_eq!(shared.project.paths.len(), 2);
    let shared_path = shared
        .project
        .paths
        .iter()
        .find(|path| path.canonical_path_hash == a_hash)
        .expect("shared path is listed on the target Project");
    assert_ne!(
        shared_path.id, a_path_id,
        "a shared root is a separate per-Project association"
    );
    assert_eq!(shared_path.root_path, alpha_root);
    assert_eq!(shared_path.kind, ProjectPathKind::Git);
    assert_eq!(shared_path.availability, PathAvailability::Available);
    assert!(
        !shared_path.is_primary,
        "Project B keeps its original primary path"
    );
    assert_eq!(shared_path.snapshot.as_ref().unwrap().observed_at, 3000);

    // Sharing again (or re-adding via an alias) never duplicates the per-Project association.
    let shared_again = share_registered_path(&database, &a_path_id, &project_b.project.id, 3500)
        .await
        .unwrap();
    assert!(!shared_again.added);
    assert_eq!(shared_again.project.paths.len(), 2);
    let by_alias_again = add_git_root(&database, &project_b.project.id, &alias_text, 4000)
        .await
        .unwrap();
    assert!(!by_alias_again.added);
    assert_eq!(by_alias_again.project.paths.len(), 2);

    let a_after = get_project(&database, &project_a.project.id).await.unwrap();
    assert_eq!(
        a_after.paths.len(),
        1,
        "sharing never moves or modifies the source association"
    );
    assert_eq!(a_after.paths[0].id, a_path_id);
    assert_eq!(a_after.status, ProjectStatus::Active);
    assert_eq!(table_count(&database, "projects").await, 2);
    assert_eq!(table_count(&database, "project_paths").await, 3);
    assert_eq!(
        table_count(&database, "project_path_git_snapshots").await,
        3
    );

    // A rescan must not propose a shared root again, and reports every sharing Project.
    let rescan = scan_directory(&database, workspace.to_str().unwrap(), 4200)
        .await
        .unwrap();
    assert!(
        rescan.candidates.is_empty(),
        "shared roots never resurface as candidates: {:?}",
        rescan.warnings
    );
    let alpha_reports: Vec<_> = rescan
        .already_confirmed
        .iter()
        .filter(|entry| entry.root_path == alpha_root)
        .collect();
    assert_eq!(
        alpha_reports.len(),
        2,
        "each Project sharing the root is reported"
    );
    assert!(alpha_reports
        .iter()
        .any(|entry| entry.project_id == project_a.project.id));
    assert!(alpha_reports
        .iter()
        .any(|entry| entry.project_id == project_b.project.id));
    assert_eq!(table_count(&database, "project_paths").await, 3);

    remove_directory_link(&alias_link);
}

#[tokio::test]
async fn linked_worktree_and_main_worktree_are_separate_roots_and_never_merged_by_common_git_dir() {
    let tmp = tempdir().unwrap();
    let workspace = tmp.path().join("workspace");
    let main = workspace.join("main-repo");
    init_repo(&main);
    let linked = workspace.join("linked-feature");
    git_ok(
        &main,
        &[
            "worktree",
            "add",
            "-b",
            "feature/linked",
            linked.to_str().unwrap(),
        ],
    );

    let common_main_arg = git_ok(&main, &["rev-parse", "--git-common-dir"]);
    let common_linked_arg = git_ok(&linked, &["rev-parse", "--git-common-dir"]);
    let common_main = canonical_text(&main.join(&common_main_arg));
    let common_linked = canonical_text(&linked.join(&common_linked_arg));
    assert_eq!(
        common_main, common_linked,
        "the fixture really shares a common Git dir"
    );

    let database = open_db(tmp.path()).await;
    let scan = scan_directory(&database, workspace.to_str().unwrap(), 1000)
        .await
        .unwrap();
    assert_eq!(scan.candidates.len(), 2, "warnings: {:?}", scan.warnings);
    let main_root = canonical_text(&main);
    let linked_root = canonical_text(&linked);
    let main_candidate = scan
        .candidates
        .iter()
        .find(|candidate| candidate.root_path == main_root)
        .unwrap()
        .clone();
    let linked_candidate = scan
        .candidates
        .iter()
        .find(|candidate| candidate.root_path == linked_root)
        .unwrap()
        .clone();
    assert_ne!(
        main_candidate.canonical_path_hash, linked_candidate.canonical_path_hash,
        "linked worktrees share a common git dir but are distinct working-copy roots"
    );

    let main_project = confirm_candidate(&database, &main_root, 1500)
        .await
        .unwrap()
        .project;
    let linked_project = confirm_candidate(&database, &linked_root, 1500)
        .await
        .unwrap()
        .project;
    assert_ne!(
        main_project.id, linked_project.id,
        "confirming the linked worktree never merges it into the main Project"
    );
    assert_eq!(main_project.paths.len(), 1);
    assert_eq!(linked_project.paths.len(), 1);
    assert_eq!(
        main_project.paths[0].canonical_path_hash,
        main_candidate.canonical_path_hash
    );
    assert_eq!(
        linked_project.paths[0].canonical_path_hash,
        linked_candidate.canonical_path_hash
    );

    // Adding the linked worktree to the main Project creates a second, distinct ProjectPath.
    let with_linked = add_git_root(&database, &main_project.id, &linked_root, 2000)
        .await
        .unwrap();
    assert!(with_linked.added);
    assert_eq!(with_linked.project.id, main_project.id);
    assert_eq!(with_linked.project.paths.len(), 2);
    let main_path = with_linked
        .project
        .paths
        .iter()
        .find(|path| path.canonical_path_hash == main_candidate.canonical_path_hash)
        .unwrap();
    let linked_path = with_linked
        .project
        .paths
        .iter()
        .find(|path| path.canonical_path_hash == linked_candidate.canonical_path_hash)
        .unwrap();
    assert_ne!(main_path.id, linked_path.id);
    assert!(main_path.is_primary);
    assert!(!linked_path.is_primary);
    assert_eq!(main_path.kind, ProjectPathKind::Git);
    assert_eq!(linked_path.kind, ProjectPathKind::Git);
    assert!(matches!(
        &main_path.snapshot.as_ref().unwrap().head,
        ObservedHead::Branch { name, .. } if name == "main"
    ));
    assert!(matches!(
        &linked_path.snapshot.as_ref().unwrap().head,
        ObservedHead::Branch { name, .. } if name == "feature/linked"
    ));

    // The main Project's second path did not absorb or merge the independent linked Project.
    let projects = list_projects(&database).await.unwrap();
    assert_eq!(projects.len(), 2);
    assert_eq!(table_count(&database, "project_paths").await, 3);
    let reconfirmed = confirm_candidate(&database, &main_root, 2500)
        .await
        .unwrap();
    assert!(!reconfirmed.created);
    assert_eq!(reconfirmed.project.id, main_project.id);
    assert_eq!(reconfirmed.project.paths.len(), 2);
}

#[tokio::test]
async fn monorepo_subdirectories_never_become_paths_and_non_git_roots_require_explicit_confirmation(
) {
    let tmp = tempdir().unwrap();
    let workspace = tmp.path().join("workspace");
    let monorepo = workspace.join("mono");
    init_repo(&monorepo);
    fs::create_dir_all(monorepo.join("packages/app/src")).unwrap();
    fs::write(monorepo.join("packages/app/src/main.ts"), "export {};\n").unwrap();
    let plain = workspace.join("plain-root");
    fs::create_dir_all(plain.join("docs")).unwrap();
    fs::write(plain.join("docs/notes.md"), "plain notes\n").unwrap();

    let database = open_db(tmp.path()).await;
    let scan = scan_directory(&database, workspace.to_str().unwrap(), 1000)
        .await
        .unwrap();
    assert_eq!(
        scan.candidates.len(),
        1,
        "only the real Git working copy is a candidate; non-Git directories are never guessed: {:?}",
        scan.warnings
    );
    assert_eq!(scan.candidates[0].suggested_name, "mono");

    let project = confirm_candidate(&database, &scan.candidates[0].root_path, 1500)
        .await
        .unwrap()
        .project;
    assert_eq!(project.paths.len(), 1);
    let monorepo_hash = hash_of(&monorepo);
    let subdirectory = monorepo.join("packages/app");

    // Git semantics always resolve to the top-level working tree, never to a subdirectory.
    let via_git = add_git_root(&database, &project.id, subdirectory.to_str().unwrap(), 2000)
        .await
        .unwrap();
    assert!(!via_git.added);
    assert_eq!(via_git.project.paths.len(), 1);
    assert_eq!(
        via_git.project.paths[0].root_path,
        canonical_text(&monorepo)
    );
    assert_eq!(via_git.project.paths[0].canonical_path_hash, monorepo_hash);
    assert_eq!(table_count(&database, "project_paths").await, 1);

    // The explicit non-Git operation refuses anything inside a Git working tree, so a
    // monorepo subdirectory cannot be smuggled in as a "non-Git root".
    let refused = add_non_git_root(&database, &project.id, subdirectory.to_str().unwrap(), 2500)
        .await
        .unwrap_err();
    assert_eq!(refused.code, "git-worktree-root-required");
    assert!(!refused.message.contains(&canonical_text(&subdirectory)));
    assert_eq!(table_count(&database, "project_paths").await, 1);

    // Only an explicit confirmation registers a genuinely independent non-Git directory.
    let added = add_non_git_root(&database, &project.id, plain.to_str().unwrap(), 3000)
        .await
        .unwrap();
    assert!(added.added);
    assert_eq!(added.project.paths.len(), 2);
    let plain_hash = hash_of(&plain);
    let plain_path = added
        .project
        .paths
        .iter()
        .find(|path| path.canonical_path_hash == plain_hash)
        .expect("the explicitly confirmed non-Git root is listed");
    assert_eq!(plain_path.kind, ProjectPathKind::NonGit);
    assert_eq!(plain_path.root_path, canonical_text(&plain));
    assert_eq!(plain_path.availability, PathAvailability::Available);
    assert_eq!(
        plain_path.snapshot, None,
        "a non-Git root never claims branches, commits or remotes"
    );
    assert!(!plain_path.is_primary);
    assert_eq!(plain_path.last_verified_at, Some(3000));
    assert_eq!(plain_path.last_scanned_at, Some(3000));
    let plain_path_id = plain_path.id.clone();

    // A junction alias to the non-Git root is the same identity and is not added twice.
    let plain_alias = workspace.join("plain-alias");
    assert!(create_directory_link(&plain_alias, &plain));
    let by_alias = add_non_git_root(&database, &project.id, plain_alias.to_str().unwrap(), 3500)
        .await
        .unwrap();
    assert!(!by_alias.added);
    assert_eq!(by_alias.project.paths.len(), 2);
    assert_eq!(
        by_alias
            .project
            .paths
            .iter()
            .find(|path| path.canonical_path_hash == plain_hash)
            .unwrap()
            .id,
        plain_path_id
    );

    // Refresh validates the non-Git directory without inventing Git evidence.
    let refreshed = refresh_project(&database, &project.id, 4000).await.unwrap();
    let refreshed_plain = refreshed
        .paths
        .iter()
        .find(|path| path.canonical_path_hash == plain_hash)
        .unwrap();
    assert_eq!(refreshed_plain.availability, PathAvailability::Available);
    assert_eq!(refreshed_plain.snapshot, None);
    assert_eq!(refreshed_plain.last_verified_at, Some(4000));
    let refreshed_git = refreshed
        .paths
        .iter()
        .find(|path| path.kind == ProjectPathKind::Git)
        .unwrap();
    assert!(refreshed_git.snapshot.is_some());
    assert_eq!(table_count(&database, "project_paths").await, 2);
    assert_eq!(
        table_count(&database, "project_path_git_snapshots").await,
        1,
        "only the Git path has a Git snapshot"
    );

    // A missing non-Git directory only becomes unavailable; it recovers on the next
    // successful validation and still never claims Git evidence.
    let moved = workspace.join("plain-root-moved");
    fs::rename(&plain, &moved).unwrap();
    let missing_plain = refresh_project(&database, &project.id, 4500).await.unwrap();
    let missing_plain_path = missing_plain
        .paths
        .iter()
        .find(|path| path.canonical_path_hash == plain_hash)
        .unwrap();
    assert_eq!(
        missing_plain_path.availability,
        PathAvailability::Unavailable
    );
    assert_eq!(
        missing_plain_path.availability_issue.as_ref().unwrap().code,
        "path-unavailable"
    );
    assert_eq!(missing_plain_path.snapshot, None);
    assert_eq!(missing_plain_path.last_verified_at, Some(4000));
    assert_eq!(missing_plain.status, ProjectStatus::Active);
    fs::rename(&moved, &plain).unwrap();
    let recovered_plain = refresh_project(&database, &project.id, 5000).await.unwrap();
    let recovered_plain_path = recovered_plain
        .paths
        .iter()
        .find(|path| path.canonical_path_hash == plain_hash)
        .unwrap();
    assert_eq!(
        recovered_plain_path.availability,
        PathAvailability::Available
    );
    assert!(recovered_plain_path.availability_issue.is_none());
    assert_eq!(recovered_plain_path.last_verified_at, Some(5000));
    assert_eq!(recovered_plain_path.snapshot, None);

    // Validation errors for the explicit non-Git operation are structured and add nothing.
    let missing = add_non_git_root(
        &database,
        &project.id,
        tmp.path().join("missing").to_str().unwrap(),
        5100,
    )
    .await
    .unwrap_err();
    assert_eq!(missing.code, "path-unavailable");
    let not_a_directory = workspace.join("not-a-dir.txt");
    fs::write(&not_a_directory, "x\n").unwrap();
    let not_dir = add_non_git_root(
        &database,
        &project.id,
        not_a_directory.to_str().unwrap(),
        5100,
    )
    .await
    .unwrap_err();
    assert_eq!(not_dir.code, "path-not-a-directory");
    let blank = add_non_git_root(&database, &project.id, "   ", 5100)
        .await
        .unwrap_err();
    assert_eq!(blank.code, "invalid-input");
    assert_eq!(table_count(&database, "project_paths").await, 2);
    assert_eq!(table_count(&database, "projects").await, 1);

    remove_directory_link(&plain_alias);
}

#[tokio::test]
async fn unavailable_paths_only_report_unavailable_and_recovery_leaves_archive_intent_untouched() {
    let tmp = tempdir().unwrap();
    let workspace = tmp.path().join("workspace");
    let repo = workspace.join("volatile");
    init_repo(&repo);
    let database = open_db(tmp.path()).await;
    let scan = scan_directory(&database, workspace.to_str().unwrap(), 1000)
        .await
        .unwrap();
    let confirmed = confirm_candidate(&database, &scan.candidates[0].root_path, 1000)
        .await
        .unwrap()
        .project;
    let path_id = confirmed.paths[0].id.clone();
    let original_snapshot = confirmed.paths[0].snapshot.clone().unwrap();

    // Archive is user intent only: metadata changes, every other field and row is retained.
    let archived = set_project_archived(&database, &confirmed.id, true, 1500)
        .await
        .unwrap();
    assert_eq!(archived.status, ProjectStatus::Archived);
    assert_eq!(archived.updated_at, 1500);
    assert_eq!(archived.created_at, confirmed.created_at);
    assert_eq!(
        archived.paths, confirmed.paths,
        "archiving does not validate, rewrite or remove paths and their evidence"
    );
    let archived_again = set_project_archived(&database, &confirmed.id, true, 1600)
        .await
        .unwrap();
    assert_eq!(
        archived_again.updated_at, 1500,
        "an idempotent archive does not bump updated_at"
    );
    assert_eq!(archived_again.paths, confirmed.paths);

    // The directory disappears (for example an external drive is unplugged). Only the
    // availability observation changes; archive intent, snapshot and rows stay.
    fs::remove_dir_all(&repo).unwrap();
    let unavailable = refresh_project(&database, &confirmed.id, 2000)
        .await
        .unwrap();
    assert_eq!(unavailable.status, ProjectStatus::Archived);
    assert_eq!(unavailable.paths.len(), 1);
    assert_eq!(unavailable.paths[0].id, path_id);
    assert_eq!(
        unavailable.paths[0].availability,
        PathAvailability::Unavailable
    );
    assert_eq!(
        unavailable.paths[0]
            .availability_issue
            .as_ref()
            .unwrap()
            .code,
        "worktree-unavailable"
    );
    assert_eq!(
        unavailable.paths[0].snapshot,
        Some(original_snapshot.clone()),
        "the last good snapshot is retained"
    );
    assert_eq!(unavailable.paths[0].last_verified_at, Some(1000));
    assert_eq!(unavailable.paths[0].last_scanned_at, Some(2000));
    assert_eq!(
        unavailable.updated_at, 1500,
        "observation never rewrites archive metadata"
    );
    assert_eq!(table_count(&database, "projects").await, 1);
    assert_eq!(table_count(&database, "project_paths").await, 1);
    assert_eq!(
        table_count(&database, "project_path_git_snapshots").await,
        1
    );

    // Scanning the parent while the directory is missing must not delete or auto-archive.
    let scanned = scan_directory(&database, workspace.to_str().unwrap(), 2200)
        .await
        .unwrap();
    assert!(scanned.candidates.is_empty());
    let after_scan = get_project(&database, &confirmed.id).await.unwrap();
    assert_eq!(after_scan.status, ProjectStatus::Archived);
    assert_eq!(
        after_scan.paths[0].availability,
        PathAvailability::Unavailable
    );
    assert_eq!(after_scan.paths.len(), 1);

    // Archive intent and availability are independent: restoring while the path is still
    // unavailable only flips the Project status/timestamp.
    let restored = set_project_archived(&database, &confirmed.id, false, 2500)
        .await
        .unwrap();
    assert_eq!(restored.status, ProjectStatus::Active);
    assert_eq!(restored.updated_at, 2500);
    assert_eq!(
        restored.paths[0].availability,
        PathAvailability::Unavailable
    );
    assert_eq!(restored.paths[0].snapshot, Some(original_snapshot.clone()));

    // The same directory comes back: the next successful validation recovers availability.
    init_repo(&repo);
    let head = git_ok(&repo, &["rev-parse", "HEAD"]);
    let recovered = refresh_project(&database, &confirmed.id, 3000)
        .await
        .unwrap();
    assert_eq!(recovered.status, ProjectStatus::Active);
    assert_eq!(recovered.paths.len(), 1);
    assert_eq!(recovered.paths[0].id, path_id);
    assert_eq!(recovered.paths[0].availability, PathAvailability::Available);
    assert!(recovered.paths[0].availability_issue.is_none());
    assert_eq!(recovered.paths[0].last_verified_at, Some(3000));
    let snapshot = recovered.paths[0].snapshot.as_ref().unwrap();
    assert_eq!(snapshot.observed_at, 3000);
    assert_eq!(snapshot.recent_commit.as_ref().unwrap().hash, head);
    assert_eq!(table_count(&database, "projects").await, 1);
    assert_eq!(table_count(&database, "project_paths").await, 1);
    assert_eq!(
        table_count(&database, "project_path_git_snapshots").await,
        1
    );

    // Recovered availability does not change a still-archived Project either.
    let archived_recovered = set_project_archived(&database, &confirmed.id, true, 3100)
        .await
        .unwrap();
    assert_eq!(archived_recovered.status, ProjectStatus::Archived);
    let still_archived = refresh_project(&database, &confirmed.id, 3200)
        .await
        .unwrap();
    assert_eq!(still_archived.status, ProjectStatus::Archived);
    assert_eq!(
        still_archived.paths[0].availability,
        PathAvailability::Available
    );

    // A missing path while ACTIVE never auto-archives.
    set_project_archived(&database, &confirmed.id, false, 3300)
        .await
        .unwrap();
    fs::remove_dir_all(&repo).unwrap();
    let missing_active = refresh_project(&database, &confirmed.id, 3500)
        .await
        .unwrap();
    assert_eq!(
        missing_active.status,
        ProjectStatus::Active,
        "path loss never auto-archives a Project"
    );
    assert_eq!(
        missing_active.paths[0].availability,
        PathAvailability::Unavailable
    );
    assert_eq!(missing_active.paths.len(), 1);
    assert_eq!(table_count(&database, "projects").await, 1);
    assert_eq!(table_count(&database, "project_paths").await, 1);
    assert_eq!(
        table_count(&database, "project_path_git_snapshots").await,
        1
    );
}

#[tokio::test]
async fn removing_associations_is_non_destructive_promotes_a_primary_and_can_be_revived() {
    let tmp = tempdir().unwrap();
    let workspace = tmp.path().join("workspace");
    let repo_one = workspace.join("one");
    let repo_two = workspace.join("two");
    init_repo(&repo_one);
    init_repo(&repo_two);
    let plain = workspace.join("plain");
    fs::create_dir_all(&plain).unwrap();
    let database = open_db(tmp.path()).await;
    let scan = scan_directory(&database, workspace.to_str().unwrap(), 1000)
        .await
        .unwrap();
    assert_eq!(scan.candidates.len(), 2);
    let project = confirm_candidate(&database, &canonical_text(&repo_one), 1000)
        .await
        .unwrap()
        .project;
    let probe = create_persistence_check(&database, "keep me through lifecycle edits", 900)
        .await
        .unwrap();

    let with_two = add_git_root(&database, &project.id, &canonical_text(&repo_two), 2000)
        .await
        .unwrap();
    assert!(with_two.added);
    assert_eq!(with_two.project.paths.len(), 2);
    let path_one = with_two
        .project
        .paths
        .iter()
        .find(|path| path.canonical_path_hash == hash_of(&repo_one))
        .unwrap()
        .clone();
    let path_two = with_two
        .project
        .paths
        .iter()
        .find(|path| path.canonical_path_hash == hash_of(&repo_two))
        .unwrap()
        .clone();
    assert!(path_one.is_primary);
    assert!(!path_two.is_primary);
    let one_hash = path_one.canonical_path_hash.clone();
    let two_hash = path_two.canonical_path_hash.clone();

    // Concurrent duplicate removals are idempotent: both succeed, one row is soft-removed.
    let (removed_left, removed_right) = tokio::join!(
        remove_project_path(&database, &project.id, &path_two.id, 3000),
        remove_project_path(&database, &project.id, &path_two.id, 3000)
    );
    let removed_left = removed_left.unwrap();
    let removed_right = removed_right.unwrap();
    assert_eq!(removed_left.paths.len(), 1);
    assert_eq!(removed_right.paths.len(), 1);
    assert_eq!(removed_left.paths[0].id, path_one.id);
    assert!(removed_left.paths[0].is_primary);
    assert_eq!(removed_left.updated_at, 3000);
    let (removed_at, row_primary): (Option<i64>, i64) = {
        let row = sqlx::query(
            "SELECT removed_at, is_primary FROM project_paths WHERE id = ? AND project_id = ?",
        )
        .bind(&path_two.id)
        .bind(&project.id)
        .fetch_one(database.pool())
        .await
        .unwrap();
        (
            row.try_get("removed_at").unwrap(),
            row.try_get("is_primary").unwrap(),
        )
    };
    assert_eq!(removed_at, Some(3000));
    assert_eq!(row_primary, 0);
    assert_eq!(
        table_count(&database, "project_paths").await,
        2,
        "the association row is retained, not physically deleted"
    );
    assert_eq!(
        table_count(&database, "project_path_git_snapshots").await,
        2,
        "the snapshot of the removed association is retained"
    );
    let snapshot_row: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM project_path_git_snapshots WHERE project_path_id = ?",
    )
    .bind(&path_two.id)
    .fetch_one(database.pool())
    .await
    .unwrap();
    assert_eq!(snapshot_row, 1);
    assert_eq!(table_count(&database, "projects").await, 1);
    assert_eq!(
        list_projects(&database).await.unwrap()[0].paths.len(),
        1,
        "removed associations are not returned by the default read model"
    );
    let idempotent = remove_project_path(&database, &project.id, &path_two.id, 3100)
        .await
        .unwrap();
    assert_eq!(
        idempotent.updated_at, 3000,
        "an already removed association is a no-op"
    );
    assert_eq!(idempotent.paths.len(), 1);

    // Removing the last path leaves the Project ACTIVE with zero active paths and retains
    // every row; it never auto-archives or deletes the Project.
    let emptied = remove_project_path(&database, &project.id, &path_one.id, 3200)
        .await
        .unwrap();
    assert_eq!(emptied.id, project.id);
    assert_eq!(emptied.status, ProjectStatus::Active);
    assert!(emptied.paths.is_empty());
    assert_eq!(emptied.updated_at, 3200);
    assert_eq!(table_count(&database, "projects").await, 1);
    assert_eq!(table_count(&database, "project_paths").await, 2);
    assert_eq!(
        table_count(&database, "project_path_git_snapshots").await,
        2
    );
    let active_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM project_paths WHERE project_id = ? AND removed_at IS NULL",
    )
    .bind(&project.id)
    .fetch_one(database.pool())
    .await
    .unwrap();
    assert_eq!(active_count, 0);

    // With no active paths a newly confirmed root becomes primary.
    let added_plain = add_non_git_root(&database, &project.id, plain.to_str().unwrap(), 4000)
        .await
        .unwrap();
    assert!(added_plain.added);
    assert_eq!(added_plain.project.paths.len(), 1);
    assert!(added_plain.project.paths[0].is_primary);
    let plain_path_id = added_plain.project.paths[0].id.clone();

    // Re-adding a removed root revives the original association (same id) instead of
    // inserting a duplicate row, and never steals primary from the existing active path.
    let revived_one = add_git_root(&database, &project.id, &canonical_text(&repo_one), 5000)
        .await
        .unwrap();
    assert!(revived_one.added);
    assert_eq!(revived_one.project.paths.len(), 2);
    let revived_one_path = revived_one
        .project
        .paths
        .iter()
        .find(|path| path.canonical_path_hash == one_hash)
        .unwrap();
    assert_eq!(revived_one_path.id, path_one.id);
    assert!(!revived_one_path.is_primary);
    assert_eq!(
        revived_one_path.snapshot.as_ref().unwrap().observed_at,
        5000
    );
    let revived_two = add_git_root(&database, &project.id, &canonical_text(&repo_two), 6000)
        .await
        .unwrap();
    assert!(revived_two.added);
    assert_eq!(revived_two.project.paths.len(), 3);
    let revived_two_path = revived_two
        .project
        .paths
        .iter()
        .find(|path| path.canonical_path_hash == two_hash)
        .unwrap();
    assert_eq!(revived_two_path.id, path_two.id);
    assert!(!revived_two_path.is_primary);
    assert_eq!(
        table_count(&database, "project_paths").await,
        3,
        "revive reuses the soft-removed rows instead of inserting duplicates"
    );
    assert_eq!(
        table_count(&database, "project_path_git_snapshots").await,
        2,
        "the non-Git root never creates a Git snapshot row"
    );
    assert_eq!(revived_two.project.paths.len(), 3);

    // Removing the primary with several remaining active paths promotes the earliest
    // created active path (repo_one was created at 1000, repo_two at 2000).
    let after_plain = remove_project_path(&database, &project.id, &plain_path_id, 7000)
        .await
        .unwrap();
    assert_eq!(after_plain.paths.len(), 2);
    let promoted = after_plain
        .paths
        .iter()
        .find(|path| path.id == path_one.id)
        .unwrap();
    let other = after_plain
        .paths
        .iter()
        .find(|path| path.id == path_two.id)
        .unwrap();
    assert!(
        promoted.is_primary,
        "the earliest remaining active path is promoted"
    );
    assert!(!other.is_primary);

    // Removing a non-primary path keeps the primary unchanged.
    let after_two = remove_project_path(&database, &project.id, &path_two.id, 7100)
        .await
        .unwrap();
    assert_eq!(after_two.paths.len(), 1);
    assert_eq!(after_two.paths[0].id, path_one.id);
    assert!(after_two.paths[0].is_primary);

    // A path id that does not belong to the given Project is a structured error and
    // changes nothing. Another Project's rows and the saved probe are never touched.
    let other_repo = workspace.join("other-repo");
    init_repo(&other_repo);
    let other_project = confirm_candidate(&database, &canonical_text(&other_repo), 8000)
        .await
        .unwrap()
        .project;
    let wrong_scope = remove_project_path(&database, &other_project.id, &path_one.id, 8100)
        .await
        .unwrap_err();
    assert_eq!(wrong_scope.code, "path-not-found");
    let unknown_path = remove_project_path(&database, &project.id, "no-such-path", 8100)
        .await
        .unwrap_err();
    assert_eq!(unknown_path.code, "path-not-found");
    let still_there = get_project(&database, &project.id).await.unwrap();
    assert_eq!(still_there.paths.len(), 1);
    assert_eq!(still_there.paths[0].id, path_one.id);
    assert_eq!(table_count(&database, "projects").await, 2);
    assert_eq!(list_projects(&database).await.unwrap().len(), 2);
    let probes = list_persistence_checks(&database).await.unwrap();
    assert_eq!(probes.len(), 1);
    assert_eq!(probes[0].id, probe.id);
    assert_eq!(probes[0].note, "keep me through lifecycle edits");
}

#[tokio::test]
async fn removing_a_shared_association_leaves_the_source_project_and_retained_rows_intact() {
    let tmp = tempdir().unwrap();
    let workspace = tmp.path().join("workspace");
    let repo_a = workspace.join("repo-a");
    let repo_b = workspace.join("repo-b");
    init_repo(&repo_a);
    init_repo(&repo_b);
    let database = open_db(tmp.path()).await;
    let scan = scan_directory(&database, workspace.to_str().unwrap(), 1000)
        .await
        .unwrap();
    assert_eq!(scan.candidates.len(), 2);
    let project_a = confirm_candidate(&database, &hash_candidate(&scan, &repo_a), 1000)
        .await
        .unwrap()
        .project;
    let project_b = confirm_candidate(&database, &hash_candidate(&scan, &repo_b), 1000)
        .await
        .unwrap()
        .project;
    let probe = create_persistence_check(&database, "history survives shared-path removal", 950)
        .await
        .unwrap();

    let shared = share_registered_path(&database, &project_a.paths[0].id, &project_b.id, 2000)
        .await
        .unwrap();
    assert!(shared.added);
    let shared_path = shared
        .project
        .paths
        .iter()
        .find(|path| path.canonical_path_hash == project_a.paths[0].canonical_path_hash)
        .unwrap()
        .clone();
    let shared_snapshot = shared_path.snapshot.clone().unwrap();
    assert_eq!(shared_snapshot.observed_at, 2000);

    // Removing the shared association from Project B leaves Project A's association and
    // every retained row (including B's own soft-removed snapshot) intact.
    let after_remove = remove_project_path(&database, &project_b.id, &shared_path.id, 3000)
        .await
        .unwrap();
    assert_eq!(after_remove.paths.len(), 1);
    assert_eq!(
        after_remove.paths[0].canonical_path_hash,
        project_b.paths[0].canonical_path_hash
    );
    assert_eq!(after_remove.status, ProjectStatus::Active);
    let a_after = get_project(&database, &project_a.id).await.unwrap();
    assert_eq!(a_after.paths.len(), 1);
    assert_eq!(a_after.paths[0].id, project_a.paths[0].id);
    assert_eq!(a_after.paths[0].availability, PathAvailability::Available);
    let a_snapshot = a_after.paths[0].snapshot.as_ref().unwrap();
    assert_eq!(
        a_snapshot.observed_at,
        project_a.paths[0].snapshot.as_ref().unwrap().observed_at,
        "removing the shared association in B never rewrites A's observation"
    );
    assert_eq!(table_count(&database, "projects").await, 2);
    assert_eq!(table_count(&database, "project_paths").await, 3);
    assert_eq!(
        table_count(&database, "project_path_git_snapshots").await,
        3
    );
    let retained: (Option<i64>, Option<String>) = {
        let row = sqlx::query(
            "SELECT p.removed_at, s.head_json FROM project_paths p \
             LEFT JOIN project_path_git_snapshots s ON s.project_path_id = p.id \
             WHERE p.id = ?",
        )
        .bind(&shared_path.id)
        .fetch_one(database.pool())
        .await
        .unwrap();
        (
            row.try_get("removed_at").unwrap(),
            row.try_get("head_json").ok(),
        )
    };
    assert_eq!(retained.0, Some(3000));
    assert!(
        retained.1.is_some(),
        "the removed association keeps its snapshot row"
    );
    let probes = list_persistence_checks(&database).await.unwrap();
    assert_eq!(probes.len(), 1);
    assert_eq!(probes[0].id, probe.id);

    // Sharing again revives the same soft-removed association with a fresh observation.
    let revived = share_registered_path(&database, &project_a.paths[0].id, &project_b.id, 4000)
        .await
        .unwrap();
    assert!(revived.added);
    assert_eq!(revived.project.paths.len(), 2);
    let revived_path = revived
        .project
        .paths
        .iter()
        .find(|path| path.canonical_path_hash == project_a.paths[0].canonical_path_hash)
        .unwrap();
    assert_eq!(revived_path.id, shared_path.id);
    assert!(!revived_path.is_primary);
    assert_eq!(revived_path.snapshot.as_ref().unwrap().observed_at, 4000);
    assert_eq!(table_count(&database, "project_paths").await, 3);
    assert_eq!(
        table_count(&database, "project_path_git_snapshots").await,
        3
    );
}

fn hash_candidate(scan: &devdesk_lib::domain::ScanResult, path: &Path) -> String {
    candidate_root(scan, &canonical_text(path))
}

#[tokio::test]
async fn removed_associations_do_not_block_rediscovery_or_a_fresh_project_confirm() {
    let tmp = tempdir().unwrap();
    let workspace = tmp.path().join("workspace");
    let repo = workspace.join("reappearing");
    init_repo(&repo);
    let database = open_db(tmp.path()).await;
    let scan = scan_directory(&database, workspace.to_str().unwrap(), 1000)
        .await
        .unwrap();
    let first = confirm_candidate(&database, &scan.candidates[0].root_path, 1000)
        .await
        .unwrap()
        .project;
    let emptied = remove_project_path(&database, &first.id, &first.paths[0].id, 2000)
        .await
        .unwrap();
    assert!(emptied.paths.is_empty());

    // A root with no active association is discoverable again; the soft-removed row is
    // not treated as an active global registration.
    let rescan = scan_directory(&database, workspace.to_str().unwrap(), 3000)
        .await
        .unwrap();
    assert_eq!(rescan.candidates.len(), 1);
    assert!(rescan.already_confirmed.is_empty());
    let confirmed = confirm_candidate(&database, &rescan.candidates[0].root_path, 4000)
        .await
        .unwrap();
    assert!(
        confirmed.created,
        "confirming a previously removed root creates a fresh Project"
    );
    assert_ne!(confirmed.project.id, first.id);
    assert_eq!(confirmed.project.paths.len(), 1);
    assert!(confirmed.project.paths[0].is_primary);
    let old = get_project(&database, &first.id).await.unwrap();
    assert!(
        old.paths.is_empty(),
        "the old Project and its retained history are untouched"
    );
    assert_eq!(old.status, ProjectStatus::Active);
    assert_eq!(table_count(&database, "projects").await, 2);
    assert_eq!(table_count(&database, "project_paths").await, 2);
    assert_eq!(
        table_count(&database, "project_path_git_snapshots").await,
        2
    );
}

#[tokio::test]
async fn sharing_a_currently_unavailable_root_adds_an_unavailable_association_that_recovers_on_validation(
) {
    let tmp = tempdir().unwrap();
    let workspace = tmp.path().join("workspace");
    let repo_a = workspace.join("repo-a");
    let repo_b = workspace.join("repo-b");
    init_repo(&repo_a);
    init_repo(&repo_b);
    let database = open_db(tmp.path()).await;
    let scan = scan_directory(&database, workspace.to_str().unwrap(), 1000)
        .await
        .unwrap();
    assert_eq!(scan.candidates.len(), 2);
    let project_a = confirm_candidate(&database, &canonical_text(&repo_a), 1000)
        .await
        .unwrap()
        .project;
    let project_b = confirm_candidate(&database, &canonical_text(&repo_b), 1000)
        .await
        .unwrap()
        .project;
    let source_path_id = project_a.paths[0].id.clone();

    // The external directory disappears before the explicit share.
    let backup = tmp.path().join("repo-a-offline");
    fs::rename(&repo_a, &backup).unwrap();
    let shared = share_registered_path(&database, &source_path_id, &project_b.id, 2000)
        .await
        .unwrap();
    assert!(shared.added);
    let shared_path = shared
        .project
        .paths
        .iter()
        .find(|path| path.canonical_path_hash == project_a.paths[0].canonical_path_hash)
        .expect("the explicit share is recorded even while the directory is unavailable");
    assert_eq!(shared_path.availability, PathAvailability::Unavailable);
    assert_eq!(
        shared_path.availability_issue.as_ref().unwrap().code,
        "worktree-unavailable"
    );
    assert_eq!(
        shared_path.snapshot, None,
        "no fabricated last observation for the new association"
    );
    assert_eq!(shared_path.last_verified_at, None);
    assert_eq!(shared_path.last_scanned_at, Some(2000));
    assert_eq!(shared.project.status, ProjectStatus::Active);
    assert_eq!(table_count(&database, "project_paths").await, 3);
    assert_eq!(
        table_count(&database, "project_path_git_snapshots").await,
        2,
        "only the available Git paths have snapshots"
    );

    // When the directory returns, the next successful validation recovers this
    // association. The source Project's own observation is independent until refreshed.
    fs::rename(&backup, &repo_a).unwrap();
    let recovered = refresh_project(&database, &project_b.id, 3000)
        .await
        .unwrap();
    let recovered_path = recovered
        .paths
        .iter()
        .find(|path| path.canonical_path_hash == project_a.paths[0].canonical_path_hash)
        .unwrap();
    assert_eq!(recovered_path.availability, PathAvailability::Available);
    assert!(recovered_path.availability_issue.is_none());
    assert_eq!(recovered_path.last_verified_at, Some(3000));
    assert_eq!(recovered_path.snapshot.as_ref().unwrap().observed_at, 3000);
    assert_eq!(recovered.status, ProjectStatus::Active);
    let source_after = get_project(&database, &project_a.id).await.unwrap();
    assert_eq!(source_after.paths.len(), 1);
    assert_eq!(
        source_after.paths[0].availability,
        PathAvailability::Available,
        "sharing only re-validates the source in memory; it never rewrites the source association"
    );
    assert_eq!(source_after.paths[0].last_scanned_at, Some(1000));
    let recovered_source = refresh_project(&database, &project_a.id, 3500)
        .await
        .unwrap();
    assert_eq!(
        recovered_source.paths[0].availability,
        PathAvailability::Available
    );
    assert_eq!(recovered_source.paths.len(), 1);
    assert_eq!(table_count(&database, "project_paths").await, 3);
    assert_eq!(
        table_count(&database, "project_path_git_snapshots").await,
        3
    );
}

#[tokio::test]
async fn version_2_database_upgrades_to_lifecycle_schema_and_preserves_projects_paths_snapshots_and_probes(
) {
    let app_data = tempdir().unwrap();
    let db_path = database_file(app_data.path());
    fs::create_dir_all(db_path.parent().unwrap()).unwrap();

    let all = sqlx::migrate!("./migrations");
    assert!(
        all.migrations
            .iter()
            .any(|migration| migration.version == 3),
        "the 0003 lifecycle migration is embedded in the binary"
    );
    let up_to_v2: Vec<_> = all
        .migrations
        .iter()
        .filter(|migration| migration.version <= 2)
        .cloned()
        .collect();
    assert_eq!(up_to_v2.len(), 2);
    let old_migrator = Migrator {
        migrations: Cow::Owned(up_to_v2),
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
    sqlx::query("INSERT INTO persistence_checks (id, note, created_at) VALUES (?, ?, ?)")
        .bind("probe-old")
        .bind("kept through the lifecycle migration")
        .bind(1_700_000_000_000_i64)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO projects (id, name, description, status, merged_into_project_id, created_at, updated_at) \
         VALUES (?, ?, ?, 'ARCHIVED', NULL, ?, ?)",
    )
    .bind("project-old")
    .bind("saved project")
    .bind("saved description")
    .bind(1500_i64)
    .bind(1700_i64)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO project_paths \
         (id, project_id, root_path, canonical_path_hash, is_primary, last_scanned_at, \
          last_verified_at, availability_state, availability_reason_code, \
          availability_reason_message, created_at) \
         VALUES (?, ?, ?, ?, 1, ?, ?, 'AVAILABLE', NULL, NULL, ?)",
    )
    .bind("path-old")
    .bind("project-old")
    .bind("C:\\saved\\root")
    .bind("hash-old")
    .bind(1700_i64)
    .bind(1600_i64)
    .bind(1500_i64)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO project_path_git_snapshots \
         (project_path_id, observed_at, head_json, status_json, recent_commit_json, remotes_json) \
         VALUES (?, ?, ?, ?, NULL, ?)",
    )
    .bind("path-old")
    .bind(1600_i64)
    .bind(r#"{"kind":"detached","oid":"abc123"}"#)
    .bind(r#"{"clean":true,"staged":0,"modified":0,"untracked":0,"conflicted":0}"#)
    .bind("[]")
    .execute(&pool)
    .await
    .unwrap();
    let old_versions: Vec<i64> =
        sqlx::query_scalar("SELECT version FROM _sqlx_migrations ORDER BY version")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(old_versions, vec![1, 2]);
    pool.close().await;

    let upgraded = initialize_database(app_data.path())
        .await
        .expect("a version-2 database upgrades in place");
    let health = inspect_health(&upgraded).await.unwrap();
    assert_eq!(health.state, devdesk_lib::domain::HealthState::Ready);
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

    // New columns have safe legacy defaults.
    let new_columns = {
        let row =
            sqlx::query("SELECT path_kind, removed_at FROM project_paths WHERE id = 'path-old'")
                .fetch_one(upgraded.pool())
                .await
                .unwrap();
        (
            row.try_get::<String, _>("path_kind").unwrap(),
            row.try_get::<Option<i64>, _>("removed_at").unwrap(),
        )
    };
    assert_eq!(new_columns.0, "GIT");
    assert_eq!(new_columns.1, None);

    let projects = list_projects(&upgraded).await.unwrap();
    assert_eq!(projects.len(), 1);
    let project = &projects[0];
    assert_eq!(project.id, "project-old");
    assert_eq!(project.name, "saved project");
    assert_eq!(project.description.as_deref(), Some("saved description"));
    assert_eq!(project.status, ProjectStatus::Archived);
    assert_eq!(project.created_at, 1500);
    assert_eq!(project.updated_at, 1700);
    assert_eq!(project.paths.len(), 1);
    let path = &project.paths[0];
    assert_eq!(path.id, "path-old");
    assert_eq!(path.root_path, "C:\\saved\\root");
    assert_eq!(path.canonical_path_hash, "hash-old");
    assert_eq!(path.kind, ProjectPathKind::Git);
    assert!(path.is_primary);
    assert_eq!(path.availability, PathAvailability::Available);
    assert_eq!(path.last_scanned_at, Some(1700));
    assert_eq!(path.last_verified_at, Some(1600));
    let snapshot = path
        .snapshot
        .as_ref()
        .expect("snapshot survived the upgrade");
    assert_eq!(snapshot.observed_at, 1600);
    assert_eq!(
        snapshot.head,
        ObservedHead::Detached {
            oid: "abc123".to_string()
        }
    );
    assert!(snapshot.working_tree.clean);
    assert!(snapshot.recent_commit.is_none());
    assert!(snapshot.remotes.is_empty());

    let probes = list_persistence_checks(&upgraded).await.unwrap();
    assert_eq!(probes.len(), 1);
    assert_eq!(probes[0].id, "probe-old");
    assert_eq!(probes[0].note, "kept through the lifecycle migration");
    assert_eq!(probes[0].created_at, 1_700_000_000_000);

    // The upgraded legacy rows work with the new lifecycle operations without requiring
    // the old (now absent) directory to exist.
    let restored = set_project_archived(&upgraded, "project-old", false, 1800)
        .await
        .unwrap();
    assert_eq!(restored.status, ProjectStatus::Active);
    assert_eq!(restored.updated_at, 1800);
    assert_eq!(restored.paths, project.paths);
    let removed = remove_project_path(&upgraded, "project-old", "path-old", 1900)
        .await
        .unwrap();
    assert!(removed.paths.is_empty());
    assert_eq!(table_count(&upgraded, "project_paths").await, 1);
    assert_eq!(
        table_count(&upgraded, "project_path_git_snapshots").await,
        1
    );
    assert_eq!(list_persistence_checks(&upgraded).await.unwrap().len(), 1);

    upgraded.close().await;
    let reopened = initialize_database(app_data.path()).await.unwrap();
    let health = inspect_health(&reopened).await.unwrap();
    assert_eq!(health.migration_version, 24);
    assert_eq!(health.migrations.len(), 24);
    assert_eq!(list_persistence_checks(&reopened).await.unwrap().len(), 1);
    assert_eq!(table_count(&reopened, "projects").await, 1);
}

#[tokio::test]
async fn schema_contains_no_out_of_scope_future_entities() {
    let tmp = tempdir().unwrap();
    let database = open_db(tmp.path()).await;
    let mut tables: Vec<String> = sqlx::query_scalar(
        "SELECT name FROM sqlite_master WHERE type = 'table' \
         AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .fetch_all(database.pool())
    .await
    .unwrap();
    tables.retain(|name| name != "_sqlx_migrations");
    assert_eq!(
        tables,
        vec![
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
            "tasks"
        ],
        "0006 adds Task and ActivityEvent tables, 0026 adds github_repos, 0028 adds the PR tables, 0029 adds the Issue tables, 0020 adds TaskLink; Review and notification tables remain absent"
    );
    // Foreign keys stay enabled with the existing RESTRICT boundary: the schema has no
    // Project hard-delete cascade. (project_path_git_snapshots keeps its 0002 per-path
    // ON DELETE CASCADE, which the application never triggers because removal is soft.)
    let foreign_keys: i64 = sqlx::query_scalar("PRAGMA foreign_keys")
        .fetch_one(database.pool())
        .await
        .unwrap();
    assert_eq!(foreign_keys, 1);
    let journal_mode: String = sqlx::query_scalar("PRAGMA journal_mode")
        .fetch_one(database.pool())
        .await
        .unwrap();
    assert_eq!(journal_mode.to_lowercase(), "wal");
}

#[tokio::test]
async fn lifecycle_operations_leave_external_directories_byte_for_byte_unchanged() {
    let tmp = tempdir().unwrap();
    let workspace = tmp.path().join("workspace");
    let repo = workspace.join("readonly-repo");
    let other = workspace.join("other-repo");
    init_repo(&repo);
    init_repo(&other);
    // Make the working copy dirty (modified tracked file + untracked file) so Git would
    // want to refresh its index if optional locks were not disabled.
    fs::write(repo.join("README.md"), "modified but never committed\n").unwrap();
    fs::write(repo.join("untracked.txt"), "untracked\n").unwrap();
    let plain = workspace.join("plain-files");
    fs::create_dir_all(&plain).unwrap();
    fs::write(plain.join("notes.md"), "do not touch\n").unwrap();

    let repo_before = fingerprint(&repo);
    let other_before = fingerprint(&other);
    let plain_before = fingerprint(&plain);

    let database = open_db(tmp.path()).await;
    let scan = scan_directory(&database, workspace.to_str().unwrap(), 1000)
        .await
        .unwrap();
    let project_a = confirm_candidate(&database, &canonical_text(&repo), 1000)
        .await
        .unwrap()
        .project;
    let project_b = confirm_candidate(&database, &canonical_text(&other), 1000)
        .await
        .unwrap()
        .project;
    add_git_root(&database, &project_a.id, &canonical_text(&repo), 2000)
        .await
        .unwrap();
    let with_plain = add_non_git_root(&database, &project_a.id, plain.to_str().unwrap(), 2500)
        .await
        .unwrap();
    let plain_path = with_plain
        .project
        .paths
        .iter()
        .find(|path| path.kind == ProjectPathKind::NonGit)
        .unwrap()
        .clone();
    let shared = share_registered_path(&database, &project_a.paths[0].id, &project_b.id, 3000)
        .await
        .unwrap();
    assert!(shared.added);
    let shared_path_id = shared
        .project
        .paths
        .iter()
        .find(|path| path.canonical_path_hash == project_a.paths[0].canonical_path_hash)
        .unwrap()
        .id
        .clone();
    set_project_archived(&database, &project_a.id, true, 4000)
        .await
        .unwrap();
    set_project_archived(&database, &project_a.id, false, 5000)
        .await
        .unwrap();
    remove_project_path(&database, &project_b.id, &shared_path_id, 6000)
        .await
        .unwrap();
    remove_project_path(&database, &project_a.id, &plain_path.id, 7000)
        .await
        .unwrap();
    refresh_project(&database, &project_a.id, 8000)
        .await
        .unwrap();
    add_non_git_root(&database, &project_b.id, plain.to_str().unwrap(), 8500)
        .await
        .unwrap();
    scan_directory(&database, workspace.to_str().unwrap(), 9000)
        .await
        .unwrap();

    assert_eq!(
        fingerprint(&repo),
        repo_before,
        "no lifecycle action may change files, index, refs, remotes or Git metadata"
    );
    assert_eq!(fingerprint(&other), other_before);
    assert_eq!(
        fingerprint(&plain),
        plain_before,
        "non-Git root operations only stat/read the directory"
    );
    assert!((scan.scanned_at == 1000), "the fixture scan completed");
}

#[tokio::test]
async fn lifecycle_validation_errors_are_structured_and_concurrent_adds_and_shares_stay_unique() {
    let tmp = tempdir().unwrap();
    let workspace = tmp.path().join("workspace");
    let repo_one = workspace.join("repo-one");
    let repo_two = workspace.join("repo-two");
    init_repo(&repo_one);
    init_repo(&repo_two);
    let database = open_db(tmp.path()).await;
    let scan = scan_directory(&database, workspace.to_str().unwrap(), 1000)
        .await
        .unwrap();
    let project = confirm_candidate(&database, &canonical_text(&repo_one), 1000)
        .await
        .unwrap()
        .project;
    let missing_text = tmp
        .path()
        .join("secretly-named-missing-dir")
        .to_string_lossy()
        .into_owned();
    let plain = tmp.path().join("plain-not-git");

    let errors = [
        add_git_root(
            &database,
            "no-such-project",
            &canonical_text(&repo_two),
            2000,
        )
        .await
        .unwrap_err(),
        add_git_root(&database, &project.id, &missing_text, 2000)
            .await
            .unwrap_err(),
        add_git_root(&database, &project.id, "   ", 2000)
            .await
            .unwrap_err(),
        add_non_git_root(&database, "no-such-project", plain.to_str().unwrap(), 2000)
            .await
            .unwrap_err(),
        add_non_git_root(&database, &project.id, "   ", 2000)
            .await
            .unwrap_err(),
        share_registered_path(&database, "no-such-path", &project.id, 2000)
            .await
            .unwrap_err(),
        share_registered_path(&database, &project.paths[0].id, &project.id, 2000)
            .await
            .unwrap_err(),
        share_registered_path(&database, &project.paths[0].id, "no-such-project", 2000)
            .await
            .unwrap_err(),
        set_project_archived(&database, "no-such-project", true, 2000)
            .await
            .unwrap_err(),
        remove_project_path(&database, &project.id, "no-such-path", 2000)
            .await
            .unwrap_err(),
    ];
    let codes: Vec<&str> = errors.iter().map(|error| error.code.as_str()).collect();
    assert_eq!(
        codes,
        vec![
            "project-not-found",
            "worktree-unavailable",
            "invalid-input",
            "project-not-found",
            "invalid-input",
            "path-not-found",
            "invalid-input",
            "project-not-found",
            "project-not-found",
            "path-not-found",
        ]
    );
    let forbidden = tmp.path().to_string_lossy().into_owned();
    for error in &errors {
        assert!(!error.message.is_empty());
        assert!(
            !error.message.contains(&forbidden) && !error.message.contains("secretly-named"),
            "structured error must not echo local paths: {}",
            error.message
        );
        let json = serde_json::to_value(error).unwrap();
        assert_eq!(json["code"], error.code.as_str());
        assert!(json["message"].is_string());
    }
    let unchanged = get_project(&database, &project.id).await.unwrap();
    assert_eq!(unchanged.paths.len(), 1);
    assert_eq!(unchanged.status, ProjectStatus::Active);
    assert_eq!(table_count(&database, "project_paths").await, 1);

    // Concurrent adds of the same root to the same Project: exactly one creates the
    // association and both callers end with a single, valid association.
    let repo_two_root = canonical_text(&repo_two);
    let (left, right) = tokio::join!(
        add_git_root(&database, &project.id, &repo_two_root, 3000),
        add_git_root(&database, &project.id, &repo_two_root, 3000)
    );
    let left = left.unwrap();
    let right = right.unwrap();
    assert!(
        left.added ^ right.added,
        "exactly one concurrent add creates"
    );
    assert_eq!(left.project.id, project.id);
    assert_eq!(right.project.id, project.id);
    let merged = get_project(&database, &project.id).await.unwrap();
    assert_eq!(
        merged.paths.len(),
        2,
        "the concurrent callers end with one valid association set"
    );
    assert_eq!(
        merged.paths.iter().filter(|path| path.is_primary).count(),
        1
    );
    assert_eq!(table_count(&database, "project_paths").await, 2);
    let target_repo = workspace.join("target-repo");
    init_repo(&target_repo);
    let target = confirm_candidate(&database, &canonical_text(&target_repo), 3500)
        .await
        .unwrap()
        .project;
    let source_path_id = project.paths[0].id.clone();

    // Concurrent shares of the same registered path to the same target Project: still only
    // one new association there.
    let (share_left, share_right) = tokio::join!(
        share_registered_path(&database, &source_path_id, &target.id, 4000),
        share_registered_path(&database, &source_path_id, &target.id, 4000)
    );
    let share_left = share_left.unwrap();
    let share_right = share_right.unwrap();
    assert!(
        share_left.added ^ share_right.added,
        "exactly one concurrent share creates the association"
    );
    let target_after = get_project(&database, &target.id).await.unwrap();
    assert_eq!(target_after.paths.len(), 2);
    assert_eq!(
        target_after
            .paths
            .iter()
            .filter(|path| path.canonical_path_hash == project.paths[0].canonical_path_hash)
            .count(),
        1
    );
    assert_eq!(table_count(&database, "project_paths").await, 4);
    assert_eq!(table_count(&database, "projects").await, 2);
    assert_eq!(scan.candidates.len(), 2);

    // Concurrent identical archive requests are idempotent: the Project ends ARCHIVED
    // once, with every path and snapshot retained.
    let (archive_left, archive_right) = tokio::join!(
        set_project_archived(&database, &project.id, true, 5000),
        set_project_archived(&database, &project.id, true, 5000)
    );
    assert_eq!(archive_left.unwrap().status, ProjectStatus::Archived);
    assert_eq!(archive_right.unwrap().status, ProjectStatus::Archived);
    let archived = get_project(&database, &project.id).await.unwrap();
    assert_eq!(archived.status, ProjectStatus::Archived);
    assert_eq!(archived.updated_at, 5000);
    assert_eq!(archived.paths.len(), 2);
    assert_eq!(
        archived.paths.iter().filter(|path| path.is_primary).count(),
        1
    );
}

#[allow(dead_code)]
fn _path_type_check(_path: PathBuf) {}
