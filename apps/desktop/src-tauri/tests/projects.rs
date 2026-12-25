use std::borrow::Cow;
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

use devdesk_lib::application::{inspect_health, list_persistence_checks};
use devdesk_lib::database::{database_file, initialize_database, Database};
use devdesk_lib::domain::{
    GitSnapshot, ObservedHead, PathAvailability, Project, ProjectCandidate, ProjectStatus,
    ScanLimitKind, WorkingTreeStatus,
};
use devdesk_lib::git::{canonical_fs_path, MAX_SCAN_DEPTH, MAX_SCAN_WARNINGS};
use devdesk_lib::logging::Logger;
use devdesk_lib::projects::{
    confirm_candidate, get_project, list_projects, log_confirm, log_scan, refresh_project,
    scan_directory,
};
use sha2::{Digest, Sha256};
use sqlx::migrate::Migrator;
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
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

fn init_empty_repo(dir: &Path) {
    fs::create_dir_all(dir).unwrap();
    git_ok(dir, &["init", "-b", "main"]);
    configure_repo(dir);
}

/// Creates a real Git working copy with one commit and returns the full HEAD hash.
fn init_repo(dir: &Path) -> String {
    init_empty_repo(dir);
    fs::write(dir.join("README.md"), "hello\n").unwrap();
    git_ok(dir, &["add", "README.md"]);
    git_ok(dir, &["commit", "-m", "initial commit"]);
    git_ok(dir, &["rev-parse", "HEAD"])
}

fn add_commit(dir: &Path, path: &str, contents: &str, message: &str) -> String {
    fs::write(dir.join(path), contents).unwrap();
    git_ok(dir, &["add", path]);
    git_ok(dir, &["commit", "-m", message]);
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

fn candidate_named<'a>(candidates: &'a [ProjectCandidate], name: &str) -> &'a ProjectCandidate {
    candidates
        .iter()
        .find(|candidate| candidate.suggested_name == name)
        .unwrap_or_else(|| {
            panic!(
                "no candidate named {name}; got {:?}",
                candidates
                    .iter()
                    .map(|candidate| candidate.suggested_name.as_str())
                    .collect::<Vec<_>>()
            )
        })
}

fn project_named<'a>(projects: &'a [Project], name: &str) -> &'a Project {
    projects
        .iter()
        .find(|project| project.name == name)
        .unwrap_or_else(|| panic!("no project named {name}"))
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

#[tokio::test]
async fn scan_discovers_real_worktree_roots_and_ignores_monorepo_subdirectories() {
    let tmp = tempdir().unwrap();
    let scan_root = tmp.path().join("workspace");
    fs::create_dir_all(&scan_root).unwrap();
    let monorepo = scan_root.join("monorepo");
    init_repo(&monorepo);
    fs::create_dir_all(monorepo.join("packages/app/src")).unwrap();
    fs::write(monorepo.join("packages/app/src/main.ts"), "export {};\n").unwrap();
    fs::create_dir_all(monorepo.join("packages/other")).unwrap();
    fs::create_dir_all(monorepo.join("node_modules/dependency")).unwrap();
    fs::create_dir_all(scan_root.join("plain/nested")).unwrap();

    let linked = scan_root.join("linked-feature");
    let linked_arg = linked.to_str().unwrap();
    git_ok(
        &monorepo,
        &["worktree", "add", "-b", "feature/linked", linked_arg],
    );

    let database = open_db(tmp.path()).await;
    let result = scan_directory(&database, scan_root.to_str().unwrap(), 1000)
        .await
        .unwrap();

    let expected_monorepo = canonical_fs_path(&monorepo)
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let expected_linked = canonical_fs_path(&linked)
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let roots: Vec<&str> = result
        .candidates
        .iter()
        .map(|candidate| candidate.root_path.as_str())
        .collect();
    assert_eq!(
        roots.len(),
        2,
        "only the two real worktree roots are candidates; warnings: {:?}",
        result.warnings
    );
    assert!(roots.contains(&expected_monorepo.as_str()), "{roots:?}");
    assert!(roots.contains(&expected_linked.as_str()), "{roots:?}");
    assert!(!roots.iter().any(|root| root.contains("packages")));
    assert!(!roots.iter().any(|root| root.contains("node_modules")));
    assert_eq!(result.scanned_at, 1000);

    let main_candidate = candidate_named(&result.candidates, "monorepo");
    match &main_candidate.git.head {
        ObservedHead::Branch { name, unborn, .. } => {
            assert_eq!(name, "main");
            assert!(!unborn);
        }
        other => panic!("expected a branch head, got {other:?}"),
    }
    let linked_candidate = candidate_named(&result.candidates, "linked-feature");
    match &linked_candidate.git.head {
        ObservedHead::Branch { name, .. } => assert_eq!(name, "feature/linked"),
        other => panic!("expected a branch head, got {other:?}"),
    }
    assert_ne!(
        main_candidate.canonical_path_hash, linked_candidate.canonical_path_hash,
        "linked worktrees share a common git dir but are distinct working copy roots"
    );
    assert!(
        list_projects(&database).await.unwrap().is_empty(),
        "scanning alone never confirms a Project"
    );

    // Scanning from inside a monorepo subdirectory must not turn that subdirectory
    // into a ProjectPath root.
    let sub_scan = scan_directory(
        &database,
        monorepo.join("packages/app").to_str().unwrap(),
        1100,
    )
    .await
    .unwrap();
    assert!(sub_scan.candidates.is_empty());
    assert!(list_projects(&database).await.unwrap().is_empty());
}

#[tokio::test]
async fn scan_reports_per_directory_warnings_for_broken_markers_and_depth_limits() {
    let tmp = tempdir().unwrap();
    let root = tmp.path().join("root");
    fs::create_dir_all(root.join("broken").join(".git")).unwrap();
    let database = open_db(tmp.path()).await;

    let result = scan_directory(&database, root.to_str().unwrap(), 1000)
        .await
        .unwrap();
    assert!(result.candidates.is_empty());
    assert!(
        result
            .warnings
            .iter()
            .any(|warning| warning.directory == "broken" && warning.code == "not-a-worktree"),
        "warnings: {:?}",
        result.warnings
    );
    assert!(result.scanned_at == 1000);
    assert!(result.coverage.limit_hits.is_empty());

    // A repository placed beyond the documented depth bound is not discovered;
    // the walk records a bounded warning and stops instead of descending forever.
    let mut deep = root.join("deep");
    fs::create_dir_all(&deep).unwrap();
    for level in 0..(MAX_SCAN_DEPTH + 2) {
        deep = deep.join(format!("level-{level}"));
    }
    init_repo(&deep);

    let bounded = scan_directory(&database, root.to_str().unwrap(), 2000)
        .await
        .unwrap();
    assert!(
        bounded
            .candidates
            .iter()
            .all(|candidate| candidate.suggested_name != format!("level-{}", MAX_SCAN_DEPTH + 1)),
        "a worktree beyond the depth limit must not be returned"
    );
    let depth_hit = bounded
        .coverage
        .limit_hits
        .iter()
        .find(|hit| hit.kind == ScanLimitKind::DepthLimit)
        .expect("the depth limit must be reported structurally");
    assert_eq!(depth_hit.limit, MAX_SCAN_DEPTH as u32);
    assert_eq!(depth_hit.observed, MAX_SCAN_DEPTH as u32);
    assert!(bounded
        .warnings
        .iter()
        .all(|warning| warning.code != "max-depth"));
}

#[tokio::test]
async fn scan_filters_generated_directories_but_keeps_marked_roots_and_explicit_roots() {
    let tmp = tempdir().unwrap();
    let scan_root = tmp.path().join("workspace");
    init_repo(&scan_root.join("app"));
    let ignored_names = [
        "node_modules",
        "build",
        "dist",
        "target",
        ".next",
        ".turbo",
        ".hg",
        ".svn",
    ];
    for name in ignored_names {
        init_repo(&scan_root.join(name).join("hidden-repo"));
    }
    let database = open_db(tmp.path()).await;

    let result = scan_directory(&database, scan_root.to_str().unwrap(), 1000)
        .await
        .unwrap();
    let names: Vec<&str> = result
        .candidates
        .iter()
        .map(|candidate| candidate.suggested_name.as_str())
        .collect();
    assert_eq!(names, vec!["app"]);
    assert_eq!(
        result.coverage.filtered_directories,
        ignored_names.len() as u32
    );
    assert!(
        result.warnings.is_empty(),
        "warnings: {:?}",
        result.warnings
    );
    assert!(result.coverage.limit_hits.is_empty());

    // A real working copy whose own name is normally filtered is still discovered:
    // the `.git` marker check takes precedence over the name filter.
    let named_parent = tmp.path().join("named-parent");
    init_repo(&named_parent.join("build"));
    let named = scan_directory(&database, named_parent.to_str().unwrap(), 2000)
        .await
        .unwrap();
    assert_eq!(named.candidates.len(), 1);
    assert_eq!(named.candidates[0].suggested_name, "build");

    // Choosing an ignored-looking directory explicitly as the scan root is allowed;
    // the filter only applies below the scan root.
    let explicit_root = tmp.path().join("explicit").join("node_modules");
    init_repo(&explicit_root.join("inside"));
    let explicit = scan_directory(&database, explicit_root.to_str().unwrap(), 3000)
        .await
        .unwrap();
    assert_eq!(explicit.candidates.len(), 1);
    assert_eq!(explicit.candidates[0].suggested_name, "inside");
    assert_eq!(explicit.coverage.filtered_directories, 0);
}

#[tokio::test]
async fn warning_cap_omits_only_warning_records_and_discovery_continues() {
    let tmp = tempdir().unwrap();
    let root = tmp.path().join("root");
    for index in 0..=MAX_SCAN_WARNINGS {
        fs::create_dir_all(root.join(format!("broken-{index:03}")).join(".git")).unwrap();
    }
    init_repo(&root.join("z-real"));
    let database = open_db(tmp.path()).await;

    let result = scan_directory(&database, root.to_str().unwrap(), 1000)
        .await
        .unwrap();

    assert_eq!(result.warnings.len(), MAX_SCAN_WARNINGS);
    assert_eq!(result.coverage.warnings_omitted, 1);
    assert!(result
        .warnings
        .iter()
        .all(|warning| warning.code == "not-a-worktree"));
    assert_eq!(result.candidates.len(), 1);
    assert_eq!(result.candidates[0].suggested_name, "z-real");
    assert!(
        result.coverage.limit_hits.is_empty(),
        "omitting warnings must not be reported as a coverage limit: {:?}",
        result.coverage.limit_hits
    );
}

#[tokio::test]
async fn symlink_or_junction_loops_are_not_followed_and_are_counted_without_warning_noise() {
    let tmp = tempdir().unwrap();
    let root = tmp.path().join("root");
    let app = root.join("app");
    init_repo(&app);
    let link = root.join("loop");
    assert!(
        create_directory_link(&link, &root),
        "test requires the ability to create a directory junction/symlink"
    );

    let database = open_db(tmp.path()).await;
    let scan = scan_directory(&database, root.to_str().unwrap(), 1000)
        .await
        .unwrap();
    assert_eq!(scan.candidates.len(), 1);
    assert_eq!(scan.candidates[0].suggested_name, "app");
    assert_eq!(scan.coverage.skipped_links, 1);
    assert!(
        scan.warnings.is_empty(),
        "routine link filtering must not produce per-link warnings: {:?}",
        scan.warnings
    );
    assert!(scan.coverage.limit_hits.is_empty());
    assert!(scan.warnings.len() < MAX_SCAN_WARNINGS);
    assert_eq!(
        scan.candidates[0].root_path,
        canonical_fs_path(&app).unwrap().to_string_lossy()
    );

    remove_directory_link(&link);
}

#[tokio::test]
async fn scan_confirm_and_refresh_do_not_change_worktree_index_refs_or_remotes() {
    let tmp = tempdir().unwrap();
    let root = tmp.path().join("root");
    let repo = root.join("app");
    init_repo(&repo);
    git_ok(
        &repo,
        &[
            "remote",
            "add",
            "origin",
            "https://example.com/team/app.git",
        ],
    );

    fs::write(repo.join("staged.txt"), "staged\n").unwrap();
    git_ok(&repo, &["add", "staged.txt"]);
    fs::write(repo.join("README.md"), "hello modified\n").unwrap();
    fs::write(repo.join("untracked.txt"), "untracked\n").unwrap();

    let before = fingerprint(&repo);
    let status_args = [
        "status",
        "--porcelain=v2",
        "--branch",
        "--untracked-files=normal",
        "--ignore-submodules=none",
    ];
    let status_before = git_ok(&repo, &status_args);
    let config_before = fs::read(repo.join(".git/config")).unwrap();

    for key in [
        ".git/index",
        ".git/HEAD",
        ".git/refs/heads/main",
        ".git/config",
    ] {
        assert!(before.contains_key(key), "fingerprint must include {key}");
    }

    let database = open_db(tmp.path()).await;
    let scan = scan_directory(&database, root.to_str().unwrap(), 1000)
        .await
        .unwrap();
    assert_eq!(scan.candidates.len(), 1);
    let candidate = &scan.candidates[0];
    assert_eq!(
        candidate.git.working_tree,
        WorkingTreeStatus {
            clean: false,
            staged: 1,
            modified: 1,
            untracked: 1,
            conflicted: 0,
        }
    );

    let confirmed = confirm_candidate(&database, &candidate.root_path, 2000)
        .await
        .unwrap();
    assert!(confirmed.created);
    let refreshed = refresh_project(&database, &confirmed.project.id, 3000)
        .await
        .unwrap();
    assert_eq!(
        refreshed.paths[0].snapshot.as_ref().unwrap().observed_at,
        3000
    );

    let after = fingerprint(&repo);
    assert_eq!(
        after, before,
        "read-only Git reads must leave every worktree and .git file byte-identical"
    );
    assert_eq!(git_ok(&repo, &status_args), status_before);
    assert_eq!(fs::read(repo.join(".git/config")).unwrap(), config_before);
    for key in [
        ".git/index",
        ".git/HEAD",
        ".git/refs/heads/main",
        ".git/config",
    ] {
        assert_eq!(before.get(key), after.get(key), "{key} changed");
    }
}

#[tokio::test]
async fn scan_never_confirms_and_confirmation_is_atomic_and_idempotent_including_concurrent_clicks()
{
    let tmp = tempdir().unwrap();
    let root = tmp.path().join("root");
    let repo = root.join("app");
    let head = init_repo(&repo);
    let database = open_db(tmp.path()).await;
    let root_arg = root.to_str().unwrap();

    let first = scan_directory(&database, root_arg, 1000).await.unwrap();
    assert_eq!(first.candidates.len(), 1);
    assert_eq!(table_count(&database, "projects").await, 0);
    assert_eq!(table_count(&database, "project_paths").await, 0);
    assert_eq!(
        table_count(&database, "project_path_git_snapshots").await,
        0
    );
    assert!(list_projects(&database).await.unwrap().is_empty());

    let candidate = first.candidates[0].clone();
    let first_confirm = confirm_candidate(&database, &candidate.root_path, 2000)
        .await
        .unwrap();
    assert!(first_confirm.created);
    let project = &first_confirm.project;
    assert_eq!(project.name, "app");
    assert_eq!(project.status, ProjectStatus::Active);
    assert_eq!(project.created_at, 2000);
    assert_eq!(project.updated_at, 2000);
    assert_eq!(project.paths.len(), 1);
    assert_eq!(project.paths[0].root_path, candidate.root_path);
    assert_eq!(
        project.paths[0].canonical_path_hash,
        candidate.canonical_path_hash
    );
    assert!(project.paths[0].is_primary);
    assert_eq!(project.paths[0].availability, PathAvailability::Available);
    assert_eq!(project.paths[0].last_scanned_at, Some(2000));
    assert_eq!(project.paths[0].last_verified_at, Some(2000));
    assert_eq!(
        project.paths[0].snapshot.as_ref().unwrap().observed_at,
        2000
    );
    assert_eq!(table_count(&database, "projects").await, 1);
    assert_eq!(table_count(&database, "project_paths").await, 1);
    assert_eq!(
        table_count(&database, "project_path_git_snapshots").await,
        1
    );

    // A repeated confirmation (for example a duplicate click that arrives after the
    // first request committed) returns the same Project and adds no rows.
    let again = confirm_candidate(&database, &candidate.root_path, 3000)
        .await
        .unwrap();
    assert!(!again.created);
    assert_eq!(again.project.id, project.id);
    assert_eq!(again.project.paths.len(), 1);
    assert_eq!(
        again.project.paths[0]
            .snapshot
            .as_ref()
            .unwrap()
            .observed_at,
        2000,
        "an idempotent repeated confirm does not rewrite the confirmed observation"
    );
    assert_eq!(table_count(&database, "projects").await, 1);
    assert_eq!(table_count(&database, "project_paths").await, 1);
    assert_eq!(
        table_count(&database, "project_path_git_snapshots").await,
        1
    );

    // Rediscovery must not propose an already-confirmed path again, and must not
    // duplicate it in persistence.
    let rescan = scan_directory(&database, root_arg, 4000).await.unwrap();
    assert!(rescan.candidates.is_empty());
    assert_eq!(rescan.already_confirmed.len(), 1);
    assert_eq!(rescan.already_confirmed[0].project_id, project.id);
    assert_eq!(rescan.already_confirmed[0].project_name, "app");
    assert_eq!(rescan.already_confirmed[0].root_path, candidate.root_path);
    assert_eq!(table_count(&database, "projects").await, 1);
    assert_eq!(table_count(&database, "project_paths").await, 1);
    let after_rescan = list_projects(&database).await.unwrap();
    assert_eq!(after_rescan.len(), 1);
    assert_eq!(
        after_rescan[0].paths[0]
            .snapshot
            .as_ref()
            .unwrap()
            .recent_commit
            .as_ref()
            .unwrap()
            .hash,
        head
    );

    // A failed scan is an honest error and never deletes existing confirmed data.
    let failed = scan_directory(
        &database,
        tmp.path().join("missing").to_str().unwrap(),
        5000,
    )
    .await;
    assert!(failed.is_err());
    assert_eq!(list_projects(&database).await.unwrap().len(), 1);
    assert_eq!(table_count(&database, "projects").await, 1);

    // Two confirmation requests racing for the same new worktree serialize on the
    // database write lock: exactly one creates, both observe the same Project id.
    let second_repo = root.join("second");
    init_repo(&second_repo);
    let second_scan = scan_directory(&database, root_arg, 6000).await.unwrap();
    let second_candidate = candidate_named(&second_scan.candidates, "second").clone();
    let (left, right) = tokio::join!(
        confirm_candidate(&database, &second_candidate.root_path, 7000),
        confirm_candidate(&database, &second_candidate.root_path, 7000)
    );
    let left = left.unwrap();
    let right = right.unwrap();
    assert_eq!(left.project.id, right.project.id);
    assert!(
        left.created ^ right.created,
        "exactly one concurrent confirm creates"
    );
    assert_eq!(table_count(&database, "projects").await, 2);
    assert_eq!(table_count(&database, "project_paths").await, 2);
    assert_eq!(
        table_count(&database, "project_path_git_snapshots").await,
        2
    );
    assert_eq!(list_projects(&database).await.unwrap().len(), 2);
}

#[tokio::test]
async fn copies_with_the_same_remote_stay_separate_candidates_with_a_shared_remote_hint() {
    let tmp = tempdir().unwrap();
    let root = tmp.path().join("root");
    let alpha = root.join("a/alpha");
    let beta = root.join("b/beta");
    init_repo(&alpha);
    init_repo(&beta);
    git_ok(
        &alpha,
        &[
            "remote",
            "add",
            "origin",
            "https://user:super-secret-token@example.com/team/shared.git",
        ],
    );
    git_ok(
        &beta,
        &["remote", "add", "origin", "https://example.com/team/shared"],
    );

    let database = open_db(tmp.path()).await;
    let root_arg = root.to_str().unwrap();
    let scan = scan_directory(&database, root_arg, 1000).await.unwrap();
    assert_eq!(scan.candidates.len(), 2);
    assert!(list_projects(&database).await.unwrap().is_empty());
    assert_eq!(
        table_count(&database, "activity_events").await,
        0,
        "scanning unconfirmed candidates never fabricates history"
    );

    for candidate in &scan.candidates {
        assert_eq!(candidate.shared_remote_hints.len(), 1, "{candidate:?}");
        let hint = &candidate.shared_remote_hints[0];
        assert_eq!(hint.remote_name, "origin");
        assert_eq!(hint.normalized_url, "example.com/team/shared");
        assert_eq!(hint.shared_with_candidates, 1);
    }

    let alpha_candidate = candidate_named(&scan.candidates, "alpha");
    let alpha_remote = &alpha_candidate.git.remotes[0];
    assert_eq!(alpha_remote.name, "origin");
    assert_eq!(alpha_remote.url, "https://example.com/team/shared.git");
    assert!(
        alpha_remote.redacted,
        "embedded URL credentials must be removed"
    );
    assert!(!alpha_remote.url.contains("secret"));
    assert!(!alpha_remote.url.contains("user"));
    let beta_candidate = candidate_named(&scan.candidates, "beta");
    assert_eq!(
        beta_candidate.git.remotes[0].url,
        "https://example.com/team/shared"
    );
    assert!(!beta_candidate.git.remotes[0].redacted);

    let first = confirm_candidate(&database, &alpha_candidate.root_path, 2000)
        .await
        .unwrap();
    assert!(first.created);
    let after_first = scan_directory(&database, root_arg, 3000).await.unwrap();
    assert_eq!(
        after_first.candidates.len(),
        1,
        "the confirmed copy is listed as existing, not as a candidate"
    );
    assert_eq!(after_first.candidates[0].suggested_name, "beta");
    assert!(
        after_first.candidates[0].shared_remote_hints.is_empty(),
        "a confirmed Project is never auto-associated through a shared remote"
    );
    assert_eq!(after_first.already_confirmed.len(), 1);
    assert_eq!(
        after_first.already_confirmed[0].project_id,
        first.project.id
    );
    assert_eq!(list_projects(&database).await.unwrap().len(), 1);

    let second = confirm_candidate(&database, &after_first.candidates[0].root_path, 4000)
        .await
        .unwrap();
    assert!(second.created);
    assert_ne!(first.project.id, second.project.id);
    let projects = list_projects(&database).await.unwrap();
    assert_eq!(projects.len(), 2);
    assert_eq!(project_named(&projects, "alpha").paths.len(), 1);
    assert_eq!(project_named(&projects, "beta").paths.len(), 1);

    let both = scan_directory(&database, root_arg, 5000).await.unwrap();
    assert!(both.candidates.is_empty());
    assert_eq!(both.already_confirmed.len(), 2);

    // 0005: the shared remote hint is still only a hint. Remote evidence never auto-creates
    // a ProjectRepo association for either Project; both candidates stay unconfirmed.
    for project in &projects {
        assert!(project.repos.is_empty());
        assert!(project
            .repo_candidates
            .iter()
            .all(|candidate| !candidate.confirmed));
    }
    let repo_rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM project_repos")
        .fetch_one(database.pool())
        .await
        .unwrap();
    assert_eq!(
        repo_rows, 0,
        "a shared remote hint never auto-creates ProjectRepo rows"
    );

    for absent_table in ["project_repo_associations", "notifications"] {
        let count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?",
        )
        .bind(absent_table)
        .fetch_one(database.pool())
        .await
        .unwrap();
        assert_eq!(count, 0, "{absent_table} is outside this slice");
    }
    let task_link_rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM task_links")
        .fetch_one(database.pool())
        .await
        .unwrap();
    assert_eq!(
        task_link_rows, 0,
        "a shared remote hint never creates TaskLink rows"
    );
    // 0010 makes Git history collection part of a successful confirmed-path Git source
    // refresh. The only Activity rows here are the two actual commits of the two explicitly
    // confirmed Projects (one per Project); no Task, confirmation or scan-only event exists.
    assert_eq!(table_count(&database, "tasks").await, 0);
    let history_events = devdesk_lib::activity::list_visible_activity_events(&database)
        .await
        .unwrap();
    assert_eq!(history_events.len(), 2);
    assert!(history_events.iter().all(|event| {
        event.source_type == "GIT"
            && event.event_type == "GIT_COMMIT_CREATED"
            && event.is_backfilled
            && event.time_source.as_deref() == Some("git_committer")
    }));
    assert_eq!(
        history_events
            .iter()
            .map(|event| event.project_id.clone().unwrap())
            .collect::<BTreeSet<_>>(),
        BTreeSet::from([first.project.id.clone(), second.project.id.clone()])
    );
}

#[tokio::test]
async fn project_detail_reports_real_branch_status_commit_and_remotes() {
    let tmp = tempdir().unwrap();
    let root = tmp.path().join("root");
    let repo = root.join("detail-app");
    let initial_head = init_repo(&repo);
    let committed_at_seconds: i64 = git_ok(&repo, &["show", "-s", "--format=%ct", "HEAD"])
        .parse()
        .unwrap();
    git_ok(
        &repo,
        &[
            "remote",
            "add",
            "origin",
            "https://example.com/team/detail.git",
        ],
    );
    git_ok(
        &repo,
        &[
            "remote",
            "add",
            "upstream",
            "git@example.com:team/detail-upstream.git",
        ],
    );
    fs::write(repo.join("staged.txt"), "staged\n").unwrap();
    git_ok(&repo, &["add", "staged.txt"]);
    fs::write(repo.join("README.md"), "hello modified\n").unwrap();
    fs::write(repo.join("untracked.txt"), "untracked\n").unwrap();

    let database = open_db(tmp.path()).await;
    let scan = scan_directory(&database, root.to_str().unwrap(), 1000)
        .await
        .unwrap();
    assert_eq!(scan.candidates.len(), 1);
    let candidate = &scan.candidates[0];
    let confirmed = confirm_candidate(&database, &candidate.root_path, 5555)
        .await
        .unwrap();
    let project = get_project(&database, &confirmed.project.id).await.unwrap();
    assert_eq!(project.id, confirmed.project.id);
    assert_eq!(project.paths.len(), 1);
    let path = &project.paths[0];
    assert_eq!(path.availability, PathAvailability::Available);
    assert!(path.availability_issue.is_none());
    assert_eq!(path.last_scanned_at, Some(5555));
    assert_eq!(path.last_verified_at, Some(5555));
    let snapshot: &GitSnapshot = path.snapshot.as_ref().expect("snapshot was persisted");
    assert_eq!(snapshot.observed_at, 5555);
    match &snapshot.head {
        ObservedHead::Branch { name, unborn, oid } => {
            assert_eq!(name, "main");
            assert!(!unborn);
            assert_eq!(oid.as_deref(), Some(initial_head.as_str()));
        }
        other => panic!("expected branch head, got {other:?}"),
    }
    assert_eq!(
        snapshot.working_tree,
        WorkingTreeStatus {
            clean: false,
            staged: 1,
            modified: 1,
            untracked: 1,
            conflicted: 0,
        }
    );
    let commit = snapshot.recent_commit.as_ref().unwrap();
    assert_eq!(commit.hash, initial_head);
    assert_eq!(commit.subject, "initial commit");
    assert_eq!(commit.committed_at, committed_at_seconds * 1000);

    assert_eq!(snapshot.remotes.len(), 2);
    let origin = snapshot
        .remotes
        .iter()
        .find(|remote| remote.name == "origin")
        .unwrap();
    assert_eq!(origin.url, "https://example.com/team/detail.git");
    assert!(!origin.redacted);
    let upstream = snapshot
        .remotes
        .iter()
        .find(|remote| remote.name == "upstream")
        .unwrap();
    assert_eq!(upstream.url, "git@example.com:team/detail-upstream.git");
    assert!(!upstream.redacted);

    let listed = list_projects(&database).await.unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].id, project.id);
    assert_eq!(
        listed[0].paths[0]
            .snapshot
            .as_ref()
            .unwrap()
            .recent_commit
            .as_ref()
            .unwrap()
            .hash,
        initial_head
    );

    let missing = get_project(&database, "does-not-exist").await.unwrap_err();
    assert_eq!(missing.code, "project-not-found");
}

#[tokio::test]
async fn detached_and_unborn_heads_are_reported_without_inventing_commits() {
    let tmp = tempdir().unwrap();
    let root = tmp.path().join("root");
    let detached_repo = root.join("detached");
    let detached_head = init_repo(&detached_repo);
    git_ok(&detached_repo, &["checkout", "--detach", "HEAD"]);

    let unborn_repo = root.join("unborn");
    init_empty_repo(&unborn_repo);
    fs::write(unborn_repo.join("notes.txt"), "not committed yet\n").unwrap();

    let database = open_db(tmp.path()).await;
    let scan = scan_directory(&database, root.to_str().unwrap(), 1000)
        .await
        .unwrap();
    assert_eq!(scan.candidates.len(), 2);

    let detached = candidate_named(&scan.candidates, "detached");
    match &detached.git.head {
        ObservedHead::Detached { oid } => assert_eq!(oid, &detached_head),
        other => panic!("expected detached head, got {other:?}"),
    }
    let detached_commit = detached.git.recent_commit.as_ref().unwrap();
    assert_eq!(detached_commit.hash, detached_head);
    assert_eq!(detached_commit.subject, "initial commit");

    let unborn = candidate_named(&scan.candidates, "unborn");
    match &unborn.git.head {
        ObservedHead::Branch { name, unborn, oid } => {
            assert_eq!(name, "main");
            assert!(*unborn);
            assert_eq!(*oid, None);
        }
        other => panic!("expected an unborn branch, got {other:?}"),
    }
    assert!(
        unborn.git.recent_commit.is_none(),
        "an unborn branch has no commit; nothing may be invented"
    );
    assert!(unborn.git.remotes.is_empty());
    assert_eq!(
        unborn.git.working_tree,
        WorkingTreeStatus {
            clean: false,
            staged: 0,
            modified: 0,
            untracked: 1,
            conflicted: 0,
        }
    );

    let confirmed_detached = confirm_candidate(&database, &detached.root_path, 2000)
        .await
        .unwrap();
    let confirmed_unborn = confirm_candidate(&database, &unborn.root_path, 2000)
        .await
        .unwrap();
    let detached_detail = get_project(&database, &confirmed_detached.project.id)
        .await
        .unwrap();
    assert!(matches!(
        detached_detail.paths[0].snapshot.as_ref().unwrap().head,
        ObservedHead::Detached { .. }
    ));
    let unborn_detail = get_project(&database, &confirmed_unborn.project.id)
        .await
        .unwrap();
    let unborn_snapshot = unborn_detail.paths[0].snapshot.as_ref().unwrap();
    assert!(unborn_snapshot.recent_commit.is_none());
    assert!(matches!(
        unborn_snapshot.head,
        ObservedHead::Branch { unborn: true, .. }
    ));
}

#[tokio::test]
async fn conflicted_worktrees_report_conflicts_as_dirty() {
    let tmp = tempdir().unwrap();
    let repo = tmp.path().join("conflicted");
    init_repo(&repo);
    git_ok(&repo, &["checkout", "-b", "other"]);
    fs::write(repo.join("README.md"), "other change\n").unwrap();
    git_ok(&repo, &["commit", "-am", "other change"]);
    git_ok(&repo, &["checkout", "main"]);
    fs::write(repo.join("README.md"), "main change\n").unwrap();
    git_ok(&repo, &["commit", "-am", "main change"]);
    let merge = raw_git(&repo, &["merge", "other"]);
    assert!(!merge.status.success(), "merge should conflict");
    assert!(fs::read_to_string(repo.join(".git/MERGE_HEAD")).is_ok());

    let database = open_db(tmp.path()).await;
    let scan = scan_directory(&database, tmp.path().to_str().unwrap(), 1000)
        .await
        .unwrap();
    assert_eq!(scan.candidates.len(), 1);
    let status = &scan.candidates[0].git.working_tree;
    assert!(status.conflicted >= 1, "{status:?}");
    assert!(!status.clean);
}

#[tokio::test]
async fn unavailable_worktree_keeps_last_snapshot_and_project_and_recovers_after_rescan() {
    let tmp = tempdir().unwrap();
    let root = tmp.path().join("root");
    let repo = root.join("recover-me");
    let original_head = init_repo(&repo);
    let database = open_db(tmp.path()).await;
    let root_arg = root.to_str().unwrap();
    let scan = scan_directory(&database, root_arg, 1000).await.unwrap();
    let confirmed = confirm_candidate(&database, &scan.candidates[0].root_path, 2000)
        .await
        .unwrap();
    let original_snapshot = confirmed.project.paths[0].snapshot.clone().unwrap();
    assert_eq!(
        original_snapshot.recent_commit.as_ref().unwrap().hash,
        original_head
    );

    fs::remove_dir_all(&repo).unwrap();
    let missing_scan = scan_directory(&database, root_arg, 3000).await.unwrap();
    assert!(missing_scan.candidates.is_empty());
    assert!(missing_scan.already_confirmed.is_empty());

    let projects = list_projects(&database).await.unwrap();
    assert_eq!(
        projects.len(),
        1,
        "a missing directory never deletes a Project"
    );
    let path = &projects[0].paths[0];
    assert_eq!(path.availability, PathAvailability::Unavailable);
    let issue = path
        .availability_issue
        .as_ref()
        .expect("unavailability names a reason");
    assert_eq!(issue.code, "worktree-unavailable");
    assert!(!issue.message.is_empty());
    assert_eq!(
        path.snapshot,
        Some(original_snapshot.clone()),
        "last good snapshot is preserved"
    );
    assert_eq!(path.last_scanned_at, Some(3000));
    assert_eq!(path.last_verified_at, Some(2000));

    let refreshed = refresh_project(&database, &projects[0].id, 3500)
        .await
        .unwrap();
    assert_eq!(
        refreshed.paths[0].availability,
        PathAvailability::Unavailable
    );
    assert_eq!(refreshed.paths[0].snapshot, Some(original_snapshot.clone()));
    assert_eq!(refreshed.paths[0].last_scanned_at, Some(3500));
    assert_eq!(list_projects(&database).await.unwrap().len(), 1);

    // The directory comes back at the same canonical root: the Project and its
    // ProjectPath id are preserved, availability recovers, and the snapshot updates.
    init_repo(&repo);
    let new_head = add_commit(
        &repo,
        "after-recovery.txt",
        "back again\n",
        "after recovery",
    );
    assert_ne!(new_head, original_head);
    let rescan = scan_directory(&database, root_arg, 4000).await.unwrap();
    assert!(rescan.candidates.is_empty());
    assert_eq!(rescan.already_confirmed.len(), 1);
    let projects = list_projects(&database).await.unwrap();
    assert_eq!(projects.len(), 1);
    assert_eq!(projects[0].id, confirmed.project.id);
    assert_eq!(projects[0].paths[0].id, confirmed.project.paths[0].id);
    assert_eq!(
        projects[0].paths[0].availability,
        PathAvailability::Available
    );
    assert!(projects[0].paths[0].availability_issue.is_none());
    let recovered = projects[0].paths[0].snapshot.as_ref().unwrap();
    assert_eq!(recovered.observed_at, 4000);
    assert_eq!(recovered.recent_commit.as_ref().unwrap().hash, new_head);
    assert_eq!(projects[0].paths[0].last_verified_at, Some(4000));
    assert_eq!(projects[0].paths[0].last_scanned_at, Some(4000));
    assert!(
        recovered.working_tree.clean,
        "both files were committed in the recreated worktree, so the observed tree is clean"
    );
}

#[tokio::test]
async fn unreadable_git_metadata_marks_unavailable_with_reason_and_preserves_snapshot_until_readable_again(
) {
    let tmp = tempdir().unwrap();
    let root = tmp.path().join("root");
    let repo = root.join("corrupt-me");
    let head = init_repo(&repo);
    let database = open_db(tmp.path()).await;
    let scan = scan_directory(&database, root.to_str().unwrap(), 1000)
        .await
        .unwrap();
    let confirmed = confirm_candidate(&database, &scan.candidates[0].root_path, 2000)
        .await
        .unwrap();
    let original_snapshot = confirmed.project.paths[0].snapshot.clone().unwrap();
    let head_path = repo.join(".git/HEAD");
    let good_head = fs::read(&head_path).unwrap();

    fs::write(&head_path, b"this is not a valid git head\n").unwrap();
    let broken = refresh_project(&database, &confirmed.project.id, 3000)
        .await
        .expect("a per-path Git read failure is reported on the path, not as loss of the Project");
    let path = &broken.paths[0];
    assert_eq!(path.availability, PathAvailability::Unavailable);
    let issue = path
        .availability_issue
        .as_ref()
        .expect("failure has a reason");
    assert!(!issue.code.is_empty());
    assert!(!issue.message.is_empty());
    assert_eq!(path.snapshot, Some(original_snapshot.clone()));
    assert_eq!(path.last_scanned_at, Some(3000));
    assert_eq!(path.last_verified_at, Some(2000));

    let still_listed = list_projects(&database).await.unwrap();
    assert_eq!(still_listed.len(), 1);
    assert_eq!(still_listed[0].paths[0].snapshot, Some(original_snapshot));

    fs::write(&head_path, good_head).unwrap();
    let recovered = refresh_project(&database, &confirmed.project.id, 4000)
        .await
        .unwrap();
    let path = &recovered.paths[0];
    assert_eq!(path.availability, PathAvailability::Available);
    assert!(path.availability_issue.is_none());
    let snapshot = path.snapshot.as_ref().unwrap();
    assert_eq!(snapshot.observed_at, 4000);
    assert_eq!(snapshot.recent_commit.as_ref().unwrap().hash, head);
    assert_eq!(path.last_verified_at, Some(4000));
}

#[tokio::test]
async fn project_errors_are_structured_and_never_echo_local_paths() {
    let tmp = tempdir().unwrap();
    let database = open_db(tmp.path()).await;
    let missing = tmp.path().join("does-not-exist");
    let missing_text = missing.to_string_lossy().into_owned();

    let error = scan_directory(&database, &missing_text, 1)
        .await
        .unwrap_err();
    assert_eq!(error.code, "scan-root-unavailable");
    assert!(!error.message.is_empty());
    assert!(!error.message.contains(&missing_text), "{}", error.message);
    let json = serde_json::to_value(&error).unwrap();
    assert_eq!(json["code"], "scan-root-unavailable");
    assert!(json["message"].is_string());

    let blank = scan_directory(&database, "   ", 1).await.unwrap_err();
    assert_eq!(blank.code, "invalid-input");

    let file = tmp.path().join("plain-file.txt");
    fs::write(&file, "not a directory\n").unwrap();
    let not_directory = scan_directory(&database, file.to_str().unwrap(), 1)
        .await
        .unwrap_err();
    assert_eq!(not_directory.code, "scan-root-not-directory");

    let plain = tmp.path().join("plain-directory");
    fs::create_dir_all(&plain).unwrap();
    let plain_text = plain.to_string_lossy().into_owned();
    let not_git = confirm_candidate(&database, &plain_text, 1)
        .await
        .unwrap_err();
    assert_eq!(not_git.code, "not-a-worktree");
    assert!(!not_git.message.is_empty());
    assert!(!not_git.message.contains(&plain_text));

    let missing_confirm = confirm_candidate(&database, &missing_text, 1)
        .await
        .unwrap_err();
    assert_eq!(missing_confirm.code, "worktree-unavailable");
    assert!(!missing_confirm.message.contains(&missing_text));

    let missing_project = get_project(&database, "missing-project").await.unwrap_err();
    assert_eq!(missing_project.code, "project-not-found");
    let refresh_missing = refresh_project(&database, "missing-project", 1)
        .await
        .unwrap_err();
    assert_eq!(refresh_missing.code, "project-not-found");
    assert!(list_projects(&database).await.unwrap().is_empty());
}

#[tokio::test]
async fn version_1_database_upgrades_to_projects_schema_and_keeps_saved_probes() {
    let app_data = tempdir().unwrap();
    let db_path = database_file(app_data.path());
    fs::create_dir_all(db_path.parent().unwrap()).unwrap();

    let all = sqlx::migrate!("./migrations");
    let first_only: Vec<_> = all
        .migrations
        .iter()
        .filter(|migration| migration.version == 1)
        .cloned()
        .collect();
    assert_eq!(first_only.len(), 1);
    let old_migrator = Migrator {
        migrations: Cow::Owned(first_only),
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
        .bind("old-probe")
        .bind("kept through migration")
        .bind(1_700_000_000_000_i64)
        .execute(&pool)
        .await
        .unwrap();
    let old_versions: Vec<i64> =
        sqlx::query_scalar("SELECT version FROM _sqlx_migrations ORDER BY version")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(old_versions, vec![1]);
    pool.close().await;

    let upgraded = initialize_database(app_data.path())
        .await
        .expect("a version-1 database upgrades in place");
    let health = inspect_health(&upgraded).await.unwrap();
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
    assert_eq!(health.state, devdesk_lib::domain::HealthState::Ready);

    let probes = list_persistence_checks(&upgraded).await.unwrap();
    assert_eq!(probes.len(), 1);
    assert_eq!(probes[0].id, "old-probe");
    assert_eq!(probes[0].note, "kept through migration");
    assert_eq!(probes[0].created_at, 1_700_000_000_000);

    for table in [
        "projects",
        "project_paths",
        "project_path_git_snapshots",
        "project_path_git_commit_baseline_anchors",
        "project_path_git_commit_cursors",
        "project_repos",
        "tasks",
        "activity_events",
    ] {
        let count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?",
        )
        .bind(table)
        .fetch_one(upgraded.pool())
        .await
        .unwrap();
        assert_eq!(count, 1, "table {table} exists after upgrade");
    }

    upgraded.close().await;
    let reopened = initialize_database(app_data.path()).await.unwrap();
    let health = inspect_health(&reopened).await.unwrap();
    assert_eq!(health.migration_version, 24);
    assert_eq!(health.migrations.len(), 24);
    assert_eq!(list_persistence_checks(&reopened).await.unwrap().len(), 1);
}

#[tokio::test]
async fn scan_and_confirm_log_useful_context_through_the_redacted_logger_without_local_paths_or_credentials(
) {
    let tmp = tempdir().unwrap();
    let root = tmp.path().join("root");
    let repo = root.join("secretly-named-app");
    init_repo(&repo);
    git_ok(
        &repo,
        &[
            "remote",
            "add",
            "origin",
            "https://user:secret-token@example.com/team/private.git",
        ],
    );
    let log_dir = tempdir().unwrap();
    let logger = Logger::open(log_dir.path(), None, "0.1.0-test");
    let database = open_db(tmp.path()).await;
    let root_text = root.to_string_lossy().into_owned();
    let missing = tmp.path().join("missing-scan-root");
    let missing_text = missing.to_string_lossy().into_owned();

    let scan = scan_directory(&database, &root_text, 1000).await;
    assert!(scan.is_ok());
    log_scan(&logger, &scan, 5);
    let scan = scan.unwrap();
    let confirm = confirm_candidate(&database, &scan.candidates[0].root_path, 2000).await;
    assert!(confirm.is_ok());
    log_confirm(&logger, &confirm, 7);
    let confirm = confirm.unwrap();

    let failed_scan = scan_directory(&database, &missing_text, 3000).await;
    assert!(failed_scan.is_err());
    log_scan(&logger, &failed_scan, 3);
    let failed_confirm = confirm_candidate(&database, &missing_text, 3000).await;
    assert!(failed_confirm.is_err());
    log_confirm(&logger, &failed_confirm, 2);

    let raw = fs::read_to_string(log_dir.path().join("devdesk.log")).unwrap();
    let records: Vec<serde_json::Value> = raw
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    let by_event = |name: &str| {
        records
            .iter()
            .find(|record| record["event"] == name)
            .unwrap_or_else(|| panic!("missing log event {name}; got {records:?}"))
    };
    let completed = by_event("projects.scan_completed");
    assert_eq!(completed["context"]["candidateCount"], "1");
    assert_eq!(completed["context"]["alreadyConfirmedCount"], "0");
    assert_eq!(completed["context"]["warningCount"], "0");
    assert_eq!(completed["context"]["warningsOmitted"], "0");
    assert_eq!(completed["context"]["visitedDirectoryCount"], "2");
    assert_eq!(completed["context"]["filteredDirectoryCount"], "0");
    assert_eq!(completed["context"]["skippedLinkCount"], "0");
    assert_eq!(completed["context"]["limitKinds"], "");
    assert_eq!(completed["context"]["durationMs"], "5");
    let confirmed = by_event("projects.confirm_completed");
    assert_eq!(confirmed["context"]["projectId"], confirm.project.id);
    assert_eq!(confirmed["context"]["created"], "true");
    assert_eq!(confirmed["context"]["durationMs"], "7");
    assert_eq!(
        by_event("projects.scan_failed")["context"]["reasonCode"],
        "scan-root-unavailable"
    );
    assert_eq!(
        by_event("projects.confirm_failed")["context"]["reasonCode"],
        "worktree-unavailable"
    );

    for forbidden in [
        root_text.as_str(),
        missing_text.as_str(),
        "secretly-named-app",
        "secret-token",
        "https://",
        "remote",
    ] {
        assert!(
            !raw.contains(forbidden),
            "project logging must not contain {forbidden}: {raw}"
        );
    }
}

#[tokio::test]
async fn scan_log_reports_nonzero_filter_and_limit_fields_without_paths() {
    let tmp = tempdir().unwrap();
    let root = tmp.path().join("root");
    init_repo(&root.join("app"));
    fs::create_dir_all(root.join("node_modules")).unwrap();
    let deep = root.join("a/b/c/d/e/f/g/h");
    fs::create_dir_all(deep.join("i")).unwrap();
    let database = open_db(tmp.path()).await;
    let log_dir = tempdir().unwrap();
    let logger = Logger::open(log_dir.path(), None, "0.1.0-test");
    let root_text = root.to_string_lossy().into_owned();

    let outcome = scan_directory(&database, &root_text, 1000).await;
    assert!(outcome.is_ok());
    let result = outcome.as_ref().unwrap();
    log_scan(&logger, &outcome, 9);

    let raw = fs::read_to_string(log_dir.path().join("devdesk.log")).unwrap();
    let record: serde_json::Value = serde_json::from_str(raw.lines().last().unwrap()).unwrap();
    assert_eq!(record["event"], "projects.scan_completed");
    let context = &record["context"];
    assert_eq!(context["filteredDirectoryCount"], "1");
    assert_eq!(
        context["visitedDirectoryCount"],
        result.coverage.visited_directories.to_string()
    );
    assert_eq!(context["limitKinds"], "depth-limit");
    assert_eq!(context["warningsOmitted"], "0");
    assert!(!raw.contains(&root_text), "log leaked the scan root");
    assert!(!raw.contains("node_modules"));
    assert!(!raw.contains("a/b/c"));
}

#[allow(dead_code)]
fn _project_path_type_check(_path: PathBuf) {}
