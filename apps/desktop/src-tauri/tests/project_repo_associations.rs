//! 0005 — user-confirmed ProjectRepo associations derived from local Git remote evidence.
//!
//! Every fixture is a real temporary Git repository (or a real directory): nothing here
//! touches the network, a real user repository or the shared application data directory.

use std::borrow::Cow;
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::process::{Command, Output};

use devdesk_lib::application::{create_persistence_check, inspect_health, list_persistence_checks};
use devdesk_lib::database::{database_file, initialize_database, Database};
use devdesk_lib::domain::{
    PathAvailability, Project, ProjectError, ProjectPathKind, ProjectRepoCandidate, ProjectStatus,
    RemoteLocatorKind,
};
use devdesk_lib::projects::{
    add_git_root, add_non_git_root, confirm_candidate,
    confirm_project_repo as confirm_project_repo_exact, get_project, list_projects,
    refresh_project, remove_project_path, remove_project_repo, update_project_repo,
    ConfirmProjectRepoOutcome,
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

fn fingerprint(dir: &Path) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    walk_fingerprint(dir, dir, &mut out);
    out
}

fn candidate_by_locator<'a>(
    project: &'a Project,
    normalized_locator: &str,
) -> &'a ProjectRepoCandidate {
    project
        .repo_candidates
        .iter()
        .find(|candidate| candidate.normalized_locator == normalized_locator)
        .unwrap_or_else(|| {
            panic!(
                "no repo candidate {normalized_locator}; got {:?}",
                project
                    .repo_candidates
                    .iter()
                    .map(|candidate| candidate.normalized_locator.as_str())
                    .collect::<Vec<_>>()
            )
        })
}

fn expect_error<T: std::fmt::Debug>(
    result: Result<T, devdesk_lib::domain::ProjectError>,
) -> devdesk_lib::domain::ProjectError {
    match result {
        Ok(value) => panic!("expected a structured error, got {value:?}"),
        Err(error) => error,
    }
}

fn locators(project: &Project) -> Vec<&str> {
    let mut values: Vec<&str> = project
        .repo_candidates
        .iter()
        .map(|candidate| candidate.normalized_locator.as_str())
        .collect();
    values.sort_unstable();
    values
}

/// Test helper for the original flows that address a candidate by its normalized locator
/// only (those fixtures never contain two candidates with the same normalized locator).
/// It looks up that candidate's kind and calls the real API with the exact identity pair.
/// Regression tests for ambiguous locators call `confirm_project_repo_exact` directly with
/// both parts of the identity.
async fn confirm_project_repo(
    database: &Database,
    project_id: &str,
    normalized_locator: &str,
    now: i64,
) -> Result<ConfirmProjectRepoOutcome, ProjectError> {
    let kind = get_project(database, project_id)
        .await
        .ok()
        .and_then(|project| {
            project
                .repo_candidates
                .into_iter()
                .find(|candidate| candidate.normalized_locator == normalized_locator)
        })
        .map(|candidate| candidate.locator_kind)
        .unwrap_or(RemoteLocatorKind::Network);
    confirm_project_repo_exact(database, project_id, kind, normalized_locator, now).await
}

#[tokio::test]
async fn confirms_multiple_remote_candidates_explicitly_and_dedupes_repeated_confirmation() {
    let tmp = tempdir().unwrap();
    let repo = tmp.path().join("app");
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
    git_ok(
        &repo,
        &["remote", "add", "upstream", "git@example.com:team/app.git"],
    );
    git_ok(
        &repo,
        &[
            "remote",
            "add",
            "mirror",
            "ssh://git@example.com:2222/team/mirror.git",
        ],
    );
    let bare = tmp.path().join("local-origin.git");
    git_ok(tmp.path(), &["init", "--bare", bare.to_str().unwrap()]);
    let file_url = format!("file:///{}", bare.to_string_lossy().replace('\\', "/"));
    git_ok(&repo, &["remote", "add", "local", &file_url]);
    let before_remotes = git_ok(&repo, &["remote", "-v"]);

    let database = open_db(tmp.path()).await;
    let confirmed = confirm_candidate(&database, repo.to_str().unwrap(), 1000)
        .await
        .unwrap();
    let project_id = confirmed.project.id.clone();

    // Observation alone never creates a ProjectRepo.
    assert!(confirmed.project.repos.is_empty());
    assert_eq!(table_count(&database, "project_repos").await, 0);
    assert_eq!(confirmed.project.repo_candidates.len(), 3);

    let app = candidate_by_locator(&confirmed.project, "example.com/team/app").clone();
    assert_eq!(app.locator_kind, RemoteLocatorKind::Network);
    assert!(!app.confirmed);
    let mut evidence_names: Vec<&str> = app
        .evidence
        .iter()
        .map(|evidence| evidence.remote_name.as_str())
        .collect();
    evidence_names.sort_unstable();
    assert_eq!(evidence_names, vec!["origin", "upstream"]);
    let observed_urls: Vec<&str> = app
        .evidence
        .iter()
        .map(|evidence| evidence.observed_url.as_str())
        .collect();
    assert!(observed_urls.contains(&"https://example.com/team/app.git"));
    assert!(observed_urls.contains(&"git@example.com:team/app.git"));
    let only_path = &confirmed.project.paths[0];
    for evidence in &app.evidence {
        assert_eq!(evidence.project_path_id, only_path.id);
        assert_eq!(evidence.root_path, only_path.root_path);
        assert_eq!(evidence.observed_at, 1000);
        assert!(evidence.path_available);
        assert!(!evidence.redacted);
    }

    let mirror = candidate_by_locator(&confirmed.project, "example.com:2222/team/mirror").clone();
    assert_eq!(mirror.locator_kind, RemoteLocatorKind::Network);
    assert_eq!(mirror.evidence.len(), 1);
    let local = confirmed
        .project
        .repo_candidates
        .iter()
        .find(|candidate| candidate.locator_kind == RemoteLocatorKind::Local)
        .expect("a file:// remote remains confirmable as a generic local association")
        .clone();
    assert!(local.normalized_locator.starts_with("local:"));
    assert_eq!(local.evidence.len(), 1);
    assert_eq!(local.evidence[0].remote_name, "local");

    // Explicit confirmation of the first candidate: a UUID row, not the URL, is the identity.
    let first = confirm_project_repo(&database, &project_id, &app.normalized_locator, 2000)
        .await
        .unwrap();
    assert!(first.created);
    assert_eq!(first.repo.provider, "local");
    assert_eq!(first.repo.external_repo_id, None);
    assert_eq!(first.repo.repo_url, "example.com/team/app");
    assert_eq!(first.repo.normalized_repo_url, "example.com/team/app");
    assert_eq!(first.repo.created_at, 2000);
    assert_eq!(first.repo.updated_at, 2000);
    assert_eq!(first.repo.project_id, project_id);
    assert!(uuid::Uuid::parse_str(&first.repo.id).is_ok());
    assert_eq!(first.project.repos.len(), 1);
    assert_eq!(first.project.updated_at, 2000);
    let after_first = candidate_by_locator(&first.project, "example.com/team/app");
    assert!(after_first.confirmed);
    assert_eq!(after_first.evidence.len(), 2, "all alias evidence is kept");

    // Repeating the exact candidate identity is a no-op: same row, no duplicate, no
    // rewrite of the confirmed locator or updated_at.
    let repeat = confirm_project_repo(&database, &project_id, "example.com/team/app", 2010)
        .await
        .unwrap();
    assert!(!repeat.created);
    assert_eq!(repeat.repo.id, first.repo.id);
    assert_eq!(repeat.project.updated_at, 2000);
    // Confirmation requires the exact normalized candidate identity; a raw observed URL
    // string is not a candidate key and is rejected instead of being re-normalized.
    let raw_alias = expect_error(
        confirm_project_repo_exact(
            &database,
            &project_id,
            RemoteLocatorKind::Network,
            "https://example.com/team/app.git",
            2020,
        )
        .await,
    );
    assert_eq!(raw_alias.code, "repo-candidate-not-found");
    assert_eq!(table_count(&database, "project_repos").await, 1);
    // Repeating the exact identity again never rewrites the user's confirmed locator.
    let repeat_again = confirm_project_repo(&database, &project_id, "example.com/team/app", 2030)
        .await
        .unwrap();
    assert!(!repeat_again.created);
    assert_eq!(repeat_again.repo.id, first.repo.id);
    assert_eq!(
        repeat_again.repo.repo_url, "example.com/team/app",
        "a repeated confirmation never rewrites the user's confirmed locator"
    );
    assert_eq!(repeat_again.project.updated_at, 2000);
    assert_eq!(table_count(&database, "project_repos").await, 1);

    // A second and third candidate can be confirmed for the same Project.
    let second = confirm_project_repo(&database, &project_id, &mirror.normalized_locator, 3000)
        .await
        .unwrap();
    assert!(second.created);
    assert_ne!(second.repo.id, first.repo.id);
    assert_eq!(
        second.repo.normalized_repo_url,
        "example.com:2222/team/mirror"
    );
    let third = confirm_project_repo(&database, &project_id, &local.normalized_locator, 3100)
        .await
        .unwrap();
    assert!(third.created);
    assert_eq!(third.project.repos.len(), 3);
    assert!(third
        .project
        .repo_candidates
        .iter()
        .all(|candidate| candidate.confirmed));
    assert_eq!(table_count(&database, "project_repos").await, 3);

    // Paths, snapshots and the real Git repository are untouched by association metadata edits.
    assert_eq!(third.project.paths, confirmed.project.paths);
    assert_eq!(git_ok(&repo, &["remote", "-v"]), before_remotes);
    let reloaded = get_project(&database, &project_id).await.unwrap();
    assert_eq!(reloaded.repos.len(), 3);
    assert_eq!(reloaded.paths, confirmed.project.paths);
}

#[tokio::test]
async fn same_remote_can_be_confirmed_independently_by_multiple_projects() {
    let tmp = tempdir().unwrap();
    let repo_a = tmp.path().join("project-a");
    let repo_b = tmp.path().join("project-b");
    init_repo(&repo_a);
    init_repo(&repo_b);
    git_ok(
        &repo_a,
        &[
            "remote",
            "add",
            "origin",
            "https://example.com/team/shared.git",
        ],
    );
    git_ok(
        &repo_b,
        &["remote", "add", "origin", "git@example.com:team/shared.git"],
    );
    let database = open_db(tmp.path()).await;
    let project_a = confirm_candidate(&database, repo_a.to_str().unwrap(), 1000)
        .await
        .unwrap()
        .project;
    let project_b = confirm_candidate(&database, repo_b.to_str().unwrap(), 1100)
        .await
        .unwrap()
        .project;
    assert_ne!(project_a.id, project_b.id);

    let confirmed_a =
        confirm_project_repo(&database, &project_a.id, "example.com/team/shared", 2000)
            .await
            .unwrap();
    assert!(confirmed_a.created);

    // Confirming for A never touches B: B still has no association and an unconfirmed candidate.
    let reloaded_b = get_project(&database, &project_b.id).await.unwrap();
    assert!(reloaded_b.repos.is_empty());
    assert_eq!(reloaded_b.updated_at, 1100);
    let b_candidate = candidate_by_locator(&reloaded_b, "example.com/team/shared");
    assert!(!b_candidate.confirmed);
    assert_eq!(
        b_candidate.evidence[0].observed_url,
        "git@example.com:team/shared.git"
    );

    // B confirms the same remote on its own: its own UUID row, no global constraint.
    let confirmed_b =
        confirm_project_repo(&database, &project_b.id, "example.com/team/shared", 3000)
            .await
            .unwrap();
    assert!(confirmed_b.created);
    assert_ne!(confirmed_b.repo.id, confirmed_a.repo.id);
    assert_eq!(confirmed_b.repo.project_id, project_b.id);
    assert_eq!(confirmed_a.repo.project_id, project_a.id);
    assert_eq!(table_count(&database, "project_repos").await, 2);

    // Removing A's association leaves B's association (and A's own path/snapshot) intact.
    let paths_a = confirmed_a.project.paths.clone();
    let removed_a = remove_project_repo(&database, &project_a.id, &confirmed_a.repo.id, 4000)
        .await
        .unwrap();
    assert!(removed_a.repos.is_empty());
    assert_eq!(removed_a.paths, paths_a);
    let still_b = get_project(&database, &project_b.id).await.unwrap();
    assert_eq!(still_b.repos.len(), 1);
    assert_eq!(still_b.repos[0].id, confirmed_b.repo.id);
    assert!(candidate_by_locator(&still_b, "example.com/team/shared").confirmed);
    assert!(
        !candidate_by_locator(
            &get_project(&database, &project_a.id).await.unwrap(),
            "example.com/team/shared"
        )
        .confirmed
    );

    // Confirming again for A revives A's own row instead of inserting a third row.
    let revived_a = confirm_project_repo(&database, &project_a.id, "example.com/team/shared", 5000)
        .await
        .unwrap();
    assert!(revived_a.created);
    assert_eq!(revived_a.repo.id, confirmed_a.repo.id);
    assert_eq!(revived_a.repo.created_at, 2000);
    assert_eq!(
        table_count(&database, "project_repos").await,
        2,
        "still one row per Project, never a global repository row"
    );
}

#[tokio::test]
async fn unlinking_is_soft_non_destructive_and_idempotent() {
    let tmp = tempdir().unwrap();
    let repo_a = tmp.path().join("app");
    let repo_b = tmp.path().join("docs");
    let repo_other = tmp.path().join("other");
    let plain = tmp.path().join("plain-folder");
    fs::create_dir_all(&plain).unwrap();
    init_repo(&repo_a);
    init_repo(&repo_b);
    init_repo(&repo_other);
    git_ok(
        &repo_a,
        &[
            "remote",
            "add",
            "origin",
            "https://example.com/team/app.git",
        ],
    );
    git_ok(
        &repo_a,
        &["remote", "add", "docs", "https://example.com/team/docs.git"],
    );
    git_ok(
        &repo_other,
        &[
            "remote",
            "add",
            "origin",
            "https://example.com/team/other.git",
        ],
    );

    let database = open_db(tmp.path()).await;
    let project = confirm_candidate(&database, repo_a.to_str().unwrap(), 1000)
        .await
        .unwrap()
        .project;
    let with_b = add_git_root(&database, &project.id, repo_b.to_str().unwrap(), 1100)
        .await
        .unwrap();
    assert!(with_b.added);
    let with_plain = add_non_git_root(&database, &project.id, plain.to_str().unwrap(), 1200)
        .await
        .unwrap();
    assert!(with_plain.added);
    create_persistence_check(&database, "kept through unlink", 1500)
        .await
        .unwrap();
    let app_confirmed = confirm_project_repo(&database, &project.id, "example.com/team/app", 2000)
        .await
        .unwrap();
    let docs_confirmed =
        confirm_project_repo(&database, &project.id, "example.com/team/docs", 2100)
            .await
            .unwrap();
    assert_eq!(docs_confirmed.project.repos.len(), 2);

    // A second Project has confirmed the same docs locator; it must never be touched.
    let other_project = confirm_candidate(&database, repo_other.to_str().unwrap(), 1300)
        .await
        .unwrap()
        .project;
    let other_confirmed =
        confirm_project_repo(&database, &other_project.id, "example.com/team/other", 2200)
            .await
            .unwrap();

    let before = get_project(&database, &project.id).await.unwrap();
    let before_paths = before.paths.clone();
    let before_snapshot_count = table_count(&database, "project_path_git_snapshots").await;
    let before_project_count = table_count(&database, "projects").await;

    let removed = remove_project_repo(&database, &project.id, &app_confirmed.repo.id, 3000)
        .await
        .unwrap();
    assert_eq!(removed.repos.len(), 1);
    assert_eq!(removed.repos[0].id, docs_confirmed.repo.id);
    assert_eq!(removed.paths, before_paths);
    assert_eq!(removed.status, ProjectStatus::Active);
    assert_eq!(removed.updated_at, 3000);

    // Soft removal retains the row and every other table untouched.
    let raw = sqlx::query(
        "SELECT id, project_id, provider, external_repo_id, repo_url, normalized_repo_url, \
                created_at, updated_at, removed_at FROM project_repos WHERE id = ?",
    )
    .bind(&app_confirmed.repo.id)
    .fetch_one(database.pool())
    .await
    .unwrap();
    let removed_at: Option<i64> = raw.try_get("removed_at").unwrap();
    assert_eq!(removed_at, Some(3000));
    let raw_repo_url: String = raw.try_get("repo_url").unwrap();
    assert_eq!(raw_repo_url, "example.com/team/app");
    assert_eq!(
        table_count(&database, "project_repos").await,
        3,
        "app + docs rows for this Project plus the other Project's own row"
    );
    assert_eq!(
        table_count(&database, "project_paths").await,
        4,
        "three paths on this Project plus the other Project's own path"
    );
    assert_eq!(
        table_count(&database, "project_path_git_snapshots").await,
        before_snapshot_count
    );
    assert_eq!(
        table_count(&database, "projects").await,
        before_project_count
    );
    assert_eq!(list_persistence_checks(&database).await.unwrap().len(), 1);

    // Repeating the unlink is an idempotent no-op at the persisted level too.
    let repeated = remove_project_repo(&database, &project.id, &app_confirmed.repo.id, 3100)
        .await
        .unwrap();
    assert_eq!(repeated.repos.len(), 1);
    assert_eq!(repeated.updated_at, 3000);
    let removed_at_again: Option<i64> =
        sqlx::query_scalar("SELECT removed_at FROM project_repos WHERE id = ?")
            .bind(&app_confirmed.repo.id)
            .fetch_one(database.pool())
            .await
            .unwrap();
    assert_eq!(removed_at_again, Some(3000));

    // A repo id cannot be unlinked through another Project or a missing Project.
    let foreign = expect_error(
        remove_project_repo(&database, &project.id, &other_confirmed.repo.id, 3200).await,
    );
    assert_eq!(foreign.code, "repo-not-found");
    let missing = expect_error(
        remove_project_repo(&database, "missing-project", &docs_confirmed.repo.id, 3200).await,
    );
    assert_eq!(missing.code, "project-not-found");
    let unknown =
        expect_error(remove_project_repo(&database, &project.id, "missing-repo", 3200).await);
    assert_eq!(unknown.code, "repo-not-found");
    let other_reloaded = get_project(&database, &other_project.id).await.unwrap();
    assert_eq!(other_reloaded.repos.len(), 1);
    assert_eq!(other_reloaded.repos[0].id, other_confirmed.repo.id);

    // The removed evidence is a candidate again; confirming revives the same row.
    let after_removal = get_project(&database, &project.id).await.unwrap();
    let app_candidate = candidate_by_locator(&after_removal, "example.com/team/app");
    assert!(!app_candidate.confirmed);
    assert_eq!(app_candidate.evidence.len(), 1);
    assert!(candidate_by_locator(&after_removal, "example.com/team/docs").confirmed);
    let revived = confirm_project_repo(&database, &project.id, "example.com/team/app", 4000)
        .await
        .unwrap();
    assert!(revived.created);
    assert_eq!(revived.repo.id, app_confirmed.repo.id);
    assert_eq!(revived.repo.created_at, 2000);
    assert_eq!(revived.repo.updated_at, 4000);
    let revived_removed_at: Option<i64> =
        sqlx::query_scalar("SELECT removed_at FROM project_repos WHERE id = ?")
            .bind(&app_confirmed.repo.id)
            .fetch_one(database.pool())
            .await
            .unwrap();
    assert_eq!(revived_removed_at, None);
    assert_eq!(
        table_count(&database, "project_repos").await,
        3,
        "revival updates the same row; the other Project's row is still present"
    );

    // Removing every association leaves the Project, its paths and other Projects intact.
    remove_project_repo(&database, &project.id, &app_confirmed.repo.id, 4100)
        .await
        .unwrap();
    let now_empty = remove_project_repo(&database, &project.id, &docs_confirmed.repo.id, 4200)
        .await
        .unwrap();
    assert!(now_empty.repos.is_empty());
    assert_eq!(now_empty.paths, before_paths);
    assert_eq!(now_empty.paths.len(), 3);
    assert_eq!(now_empty.status, ProjectStatus::Active);
    assert_eq!(table_count(&database, "project_repos").await, 3);
    assert_eq!(
        table_count(&database, "project_paths").await,
        4,
        "the other Project's path is still there too"
    );
    assert_eq!(
        table_count(&database, "project_path_git_snapshots").await,
        3,
        "this Project's two Git snapshots plus the other Project's snapshot"
    );
    assert_eq!(list_persistence_checks(&database).await.unwrap().len(), 1);
    let other_after = get_project(&database, &other_project.id).await.unwrap();
    assert_eq!(other_after.repos.len(), 1);
    assert!(other_after.repo_candidates[0].confirmed);
    let candidates_after: Vec<_> = now_empty
        .repo_candidates
        .iter()
        .map(|candidate| (candidate.normalized_locator.as_str(), candidate.confirmed))
        .collect();
    assert_eq!(candidates_after.len(), 2);
    assert!(candidates_after.iter().all(|(_, confirmed)| !*confirmed));
}

#[tokio::test]
async fn correction_keeps_row_identity_and_never_rewrites_paths_snapshots_or_remotes() {
    let tmp = tempdir().unwrap();
    let repo = tmp.path().join("app");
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
    git_ok(
        &repo,
        &["remote", "add", "docs", "https://example.com/team/docs.git"],
    );
    let database = open_db(tmp.path()).await;
    let project = confirm_candidate(&database, repo.to_str().unwrap(), 1000)
        .await
        .unwrap()
        .project;
    let app = confirm_project_repo(&database, &project.id, "example.com/team/app", 2000)
        .await
        .unwrap();
    let docs = confirm_project_repo(&database, &project.id, "example.com/team/docs", 2100)
        .await
        .unwrap();
    let before_paths = docs.project.paths.clone();
    let before_fingerprint = fingerprint(&repo);
    let before_remotes = git_ok(&repo, &["remote", "-v"]);

    // Explicitly correct the association to a locator that is NOT observed: allowed, because
    // a correction is the user's own metadata. The row identity and created_at survive;
    // credentials, query and fragment are stripped before storage.
    let corrected = update_project_repo(
        &database,
        &project.id,
        &app.repo.id,
        "https://user:secret-token@Example.COM:443/team/alias.git?access_token=leak#frag",
        5000,
    )
    .await
    .unwrap();
    let corrected_row = corrected
        .repos
        .iter()
        .find(|row| row.id == app.repo.id)
        .unwrap();
    assert_eq!(
        corrected_row.repo_url,
        "https://Example.COM:443/team/alias.git"
    );
    assert_eq!(corrected_row.normalized_repo_url, "example.com/team/alias");
    assert_eq!(corrected_row.created_at, 2000);
    assert_eq!(corrected_row.updated_at, 5000);
    assert_eq!(corrected_row.provider, "local");
    assert_eq!(corrected_row.external_repo_id, None);
    for leaked in ["secret-token", "access_token", "user:"] {
        assert!(!corrected_row.repo_url.contains(leaked));
        assert!(!corrected_row.normalized_repo_url.contains(leaked));
    }
    assert_eq!(corrected.updated_at, 5000);
    assert_eq!(corrected.repos.len(), 2);
    let docs_row = corrected
        .repos
        .iter()
        .find(|row| row.id == docs.repo.id)
        .unwrap();
    let docs_before = docs
        .project
        .repos
        .iter()
        .find(|row| row.id == docs.repo.id)
        .unwrap();
    assert_eq!(docs_row, docs_before);
    assert_eq!(corrected.paths, before_paths);

    // The old evidence candidate is no longer marked confirmed; the untouched docs one is.
    let old_app = candidate_by_locator(&corrected, "example.com/team/app");
    assert!(!old_app.confirmed);
    assert!(candidate_by_locator(&corrected, "example.com/team/docs").confirmed);

    // SCP-like input is stored without its SSH user; normalization drops user and .git.
    let scp = update_project_repo(
        &database,
        &project.id,
        &app.repo.id,
        "git@example.com:team/scp.git",
        5100,
    )
    .await
    .unwrap();
    let scp_row = scp.repos.iter().find(|row| row.id == app.repo.id).unwrap();
    assert_eq!(scp_row.repo_url, "example.com:team/scp.git");
    assert_eq!(scp_row.normalized_repo_url, "example.com/team/scp");

    // Path case is preserved; host is lowercased; non-default ports are kept.
    let ssh = update_project_repo(
        &database,
        &project.id,
        &app.repo.id,
        "ssh://git@GitHub.COM:2222/Owner/Repo.git",
        5200,
    )
    .await
    .unwrap();
    let ssh_row = ssh.repos.iter().find(|row| row.id == app.repo.id).unwrap();
    assert_eq!(ssh_row.repo_url, "ssh://GitHub.COM:2222/Owner/Repo.git");
    assert_eq!(ssh_row.normalized_repo_url, "github.com:2222/Owner/Repo");

    // Correcting to a locator that is already confirmed on another row of the same Project is
    // rejected without changing either row.
    let conflict = expect_error(
        update_project_repo(
            &database,
            &project.id,
            &app.repo.id,
            "https://EXAMPLE.com/team/docs/",
            5300,
        )
        .await,
    );
    assert_eq!(conflict.code, "project-repo-exists");
    let after_conflict = get_project(&database, &project.id).await.unwrap();
    assert_eq!(after_conflict.repos.len(), 2);
    assert_eq!(
        after_conflict
            .repos
            .iter()
            .find(|row| row.id == app.repo.id)
            .unwrap()
            .repo_url,
        "ssh://GitHub.COM:2222/Owner/Repo.git"
    );
    assert_eq!(after_conflict.updated_at, 5200);

    // A rewrite to another spelling of the row's own normalized locator is allowed (same id).
    let docs_alias = update_project_repo(
        &database,
        &project.id,
        &docs.repo.id,
        "git@example.com:team/docs.git",
        6000,
    )
    .await
    .unwrap();
    let docs_alias_row = docs_alias
        .repos
        .iter()
        .find(|row| row.id == docs.repo.id)
        .unwrap();
    assert_eq!(docs_alias_row.repo_url, "example.com:team/docs.git");
    assert_eq!(docs_alias_row.normalized_repo_url, "example.com/team/docs");
    assert_eq!(docs_alias_row.created_at, 2100);
    assert_eq!(docs_alias_row.updated_at, 6000);
    assert_eq!(docs_alias.repos.len(), 2);

    // Identical correction is a no-op (updated_at / Project.updated_at unchanged).
    let noop = update_project_repo(
        &database,
        &project.id,
        &docs.repo.id,
        "git@example.com:team/docs.git",
        6100,
    )
    .await
    .unwrap();
    assert_eq!(noop.updated_at, 6000);
    let noop_row = noop
        .repos
        .iter()
        .find(|row| row.id == docs.repo.id)
        .unwrap();
    assert_eq!(noop_row.updated_at, 6000);

    // Validation and ownership errors are structured and leave data intact.
    let blank =
        expect_error(update_project_repo(&database, &project.id, &app.repo.id, "   ", 6200).await);
    assert_eq!(blank.code, "invalid-input");
    let unknown = expect_error(
        update_project_repo(
            &database,
            &project.id,
            "missing-repo",
            "https://example.com/x.git",
            6200,
        )
        .await,
    );
    assert_eq!(unknown.code, "repo-not-found");
    let missing = expect_error(
        update_project_repo(
            &database,
            "missing-project",
            &app.repo.id,
            "https://example.com/x.git",
            6200,
        )
        .await,
    );
    assert_eq!(missing.code, "project-not-found");
    // A ProjectRepo row cannot be corrected through another Project.
    let repo_other = tmp.path().join("other");
    init_repo(&repo_other);
    git_ok(
        &repo_other,
        &[
            "remote",
            "add",
            "origin",
            "https://example.com/team/other.git",
        ],
    );
    let other_project = confirm_candidate(&database, repo_other.to_str().unwrap(), 6250)
        .await
        .unwrap()
        .project;
    let other_repo =
        confirm_project_repo(&database, &other_project.id, "example.com/team/other", 6260)
            .await
            .unwrap()
            .repo;
    let foreign = expect_error(
        update_project_repo(
            &database,
            &project.id,
            &other_repo.id,
            "https://example.com/hijacked.git",
            6270,
        )
        .await,
    );
    assert_eq!(foreign.code, "repo-not-found");
    let other_after = get_project(&database, &other_project.id).await.unwrap();
    assert_eq!(other_after.repos.len(), 1);
    assert_eq!(other_after.repos[0].id, other_repo.id);
    assert_eq!(other_after.repos[0].repo_url, "example.com/team/other");
    assert_eq!(other_after.updated_at, 6260);
    let final_state = get_project(&database, &project.id).await.unwrap();
    assert_eq!(final_state.repos.len(), 2);
    assert_eq!(final_state.paths, before_paths);
    assert_eq!(fingerprint(&repo), before_fingerprint);
    assert_eq!(git_ok(&repo, &["remote", "-v"]), before_remotes);
    assert_eq!(
        table_count(&database, "project_repos").await,
        3,
        "two rows on this Project plus the other Project's untouched row"
    );
}

#[tokio::test]
async fn correcting_with_scheme_less_or_protocol_relative_input_strips_credentials_queries_and_fragments(
) {
    let tmp = tempdir().unwrap();
    let repo = tmp.path().join("harden");
    init_repo(&repo);
    git_ok(
        &repo,
        &[
            "remote",
            "add",
            "origin",
            "https://example.com/team/original.git",
        ],
    );
    let database = open_db(tmp.path()).await;
    let project = confirm_candidate(&database, repo.to_str().unwrap(), 1000)
        .await
        .unwrap()
        .project;
    let confirmed = confirm_project_repo(&database, &project.id, "example.com/team/original", 2000)
        .await
        .unwrap();
    let repo_id = confirmed.repo.id.clone();

    // Protocol-relative input: userinfo, query and fragment are removed before storage.
    let proto = update_project_repo(
        &database,
        &project.id,
        &repo_id,
        "  //user:secret-token@example.com/team/proto.git?access_token=leak#frag  ",
        3000,
    )
    .await
    .unwrap();
    let proto_row = proto.repos.iter().find(|row| row.id == repo_id).unwrap();
    assert_eq!(proto_row.repo_url, "//example.com/team/proto.git");
    assert_eq!(
        proto_row.normalized_repo_url, "local://example.com/team/proto",
        "a protocol-relative value is kept conservatively as a local key"
    );
    assert_eq!(proto_row.locator_kind, RemoteLocatorKind::Local);
    for leaked in ["secret-token", "access_token", "user:", "frag"] {
        assert!(!proto_row.repo_url.contains(leaked));
        assert!(!proto_row.normalized_repo_url.contains(leaked));
    }

    // Scheme-less host/path input with a token query/fragment.
    let plain = update_project_repo(
        &database,
        &project.id,
        &repo_id,
        "example.com/team/plain.git?access_token=leak#frag",
        3100,
    )
    .await
    .unwrap();
    let plain_row = plain.repos.iter().find(|row| row.id == repo_id).unwrap();
    assert_eq!(plain_row.repo_url, "example.com/team/plain.git");
    assert_eq!(
        plain_row.normalized_repo_url, "local:example.com/team/plain",
        "scheme-less text cannot be assumed to be a network URL; the key stays local"
    );
    assert_eq!(plain_row.locator_kind, RemoteLocatorKind::Local);
    for leaked in ["access_token", "leak", "frag"] {
        assert!(!plain_row.repo_url.contains(leaked));
        assert!(!plain_row.normalized_repo_url.contains(leaked));
    }

    // SCP-like input with a token query/fragment and SSH userinfo.
    let scp = update_project_repo(
        &database,
        &project.id,
        &repo_id,
        "git@example.com:team/scp.git?token=leak#frag",
        3200,
    )
    .await
    .unwrap();
    let scp_row = scp.repos.iter().find(|row| row.id == repo_id).unwrap();
    assert_eq!(scp_row.repo_url, "example.com:team/scp.git");
    assert_eq!(scp_row.normalized_repo_url, "example.com/team/scp");
    assert_eq!(scp_row.locator_kind, RemoteLocatorKind::Network);
    for leaked in ["token", "leak", "git@", "frag"] {
        assert!(!scp_row.repo_url.contains(leaked));
        assert!(!scp_row.normalized_repo_url.contains(leaked));
    }

    // The persisted row contains no secret from any of the corrections.
    let (raw_url, raw_normalized, raw_kind): (String, String, String) = sqlx::query_as(
        "SELECT repo_url, normalized_repo_url, locator_kind FROM project_repos WHERE id = ?",
    )
    .bind(&repo_id)
    .fetch_one(database.pool())
    .await
    .unwrap();
    assert_eq!(raw_url, "example.com:team/scp.git");
    assert_eq!(raw_normalized, "example.com/team/scp");
    assert_eq!(raw_kind, "NETWORK");
    for row in &scp.repos {
        for leaked in ["secret-token", "access_token", "token=", "leak", "git@"] {
            assert!(!row.repo_url.contains(leaked));
            assert!(!row.normalized_repo_url.contains(leaked));
        }
    }
    assert_eq!(
        scp.paths, project.paths,
        "paths and snapshots are untouched"
    );
    assert_eq!(table_count(&database, "project_repos").await, 1);
}

#[tokio::test]
async fn unavailable_paths_remoteless_repos_and_non_git_roots_never_fabricate_or_remove_associations(
) {
    let tmp = tempdir().unwrap();
    let plain = tmp.path().join("plain-folder");
    fs::create_dir_all(&plain).unwrap();
    let repo_none = tmp.path().join("no-remote");
    init_repo(&repo_none);
    let repo_remote = tmp.path().join("with-remote");
    init_repo(&repo_remote);
    git_ok(
        &repo_remote,
        &[
            "remote",
            "add",
            "origin",
            "https://example.com/team/kept.git",
        ],
    );
    let repo_guarded = tmp.path().join("guarded");
    init_repo(&repo_guarded);
    git_ok(
        &repo_guarded,
        &[
            "remote",
            "add",
            "origin",
            "https://example.com/team/guarded.git",
        ],
    );

    let database = open_db(tmp.path()).await;

    // A repository without remotes: no candidates, no association can be confirmed.
    let none_project = confirm_candidate(&database, repo_none.to_str().unwrap(), 1000)
        .await
        .unwrap()
        .project;
    assert!(none_project.repo_candidates.is_empty());
    assert!(none_project.repos.is_empty());
    let no_candidate = expect_error(
        confirm_project_repo(
            &database,
            &none_project.id,
            "example.com/team/anything",
            1100,
        )
        .await,
    );
    assert_eq!(no_candidate.code, "repo-candidate-not-found");
    assert_eq!(table_count(&database, "project_repos").await, 0);

    let project = confirm_candidate(&database, repo_remote.to_str().unwrap(), 2000)
        .await
        .unwrap()
        .project;
    let confirmed = confirm_project_repo(&database, &project.id, "example.com/team/kept", 2100)
        .await
        .unwrap();
    assert!(confirmed.created);
    let repo_id = confirmed.repo.id.clone();

    // A NonGit root never carries a snapshot and never contributes candidates or evidence.
    let added_plain = add_non_git_root(&database, &project.id, plain.to_str().unwrap(), 2200)
        .await
        .unwrap();
    assert!(added_plain.added);
    assert_eq!(added_plain.project.paths.len(), 2);
    let non_git_path = added_plain
        .project
        .paths
        .iter()
        .find(|path| path.kind == ProjectPathKind::NonGit)
        .unwrap();
    assert!(non_git_path.snapshot.is_none());
    let git_path = added_plain
        .project
        .paths
        .iter()
        .find(|path| path.kind == ProjectPathKind::Git)
        .unwrap();
    assert_eq!(added_plain.project.repo_candidates.len(), 1);
    let kept = candidate_by_locator(&added_plain.project, "example.com/team/kept");
    assert!(kept.confirmed);
    assert_eq!(kept.evidence.len(), 1);
    assert_eq!(kept.evidence[0].project_path_id, git_path.id);
    assert_ne!(kept.evidence[0].project_path_id, non_git_path.id);
    assert!(kept.evidence[0].path_available);
    assert_eq!(kept.evidence[0].observed_at, 2000);

    // The path becomes unavailable and the read fails. Existing ProjectRepo rows survive;
    // the candidate is still offered, but honestly marked as last successful observation.
    let snapshot_before = git_path.snapshot.clone().unwrap();
    fs::remove_dir_all(&repo_remote).unwrap();
    let refreshed = refresh_project(&database, &project.id, 3000).await.unwrap();
    let refreshed_git = refreshed
        .paths
        .iter()
        .find(|path| path.kind == ProjectPathKind::Git)
        .unwrap();
    assert_eq!(refreshed_git.availability, PathAvailability::Unavailable);
    assert_eq!(refreshed_git.snapshot.as_ref(), Some(&snapshot_before));
    assert_eq!(refreshed_git.last_verified_at, Some(2000));
    assert_eq!(refreshed.repos.len(), 1);
    assert_eq!(refreshed.repos[0].id, repo_id);
    let stale_candidate = candidate_by_locator(&refreshed, "example.com/team/kept");
    assert!(stale_candidate.confirmed);
    assert_eq!(stale_candidate.evidence.len(), 1);
    assert!(!stale_candidate.evidence[0].path_available);
    assert_eq!(stale_candidate.evidence[0].observed_at, 2000);
    assert_eq!(
        stale_candidate.evidence[0].observed_url,
        snapshot_before.remotes[0].url
    );

    // Existing associations remain editable and removable while the path is unavailable.
    let while_unavailable = update_project_repo(
        &database,
        &project.id,
        &repo_id,
        "https://example.com/team/kept-renamed.git",
        3100,
    )
    .await
    .unwrap();
    assert_eq!(
        while_unavailable
            .repos
            .iter()
            .find(|row| row.id == repo_id)
            .unwrap()
            .normalized_repo_url,
        "example.com/team/kept-renamed"
    );
    assert!(
        while_unavailable.paths[0].availability == PathAvailability::Unavailable
            || while_unavailable.paths[1].availability == PathAvailability::Unavailable
    );
    let remove_while_unavailable = remove_project_repo(&database, &project.id, &repo_id, 3200)
        .await
        .unwrap();
    assert!(remove_while_unavailable.repos.is_empty());
    assert_eq!(remove_while_unavailable.paths.len(), 2);
    assert_eq!(
        remove_while_unavailable
            .paths
            .iter()
            .find(|path| path.kind == ProjectPathKind::Git)
            .unwrap()
            .snapshot
            .as_ref(),
        Some(&snapshot_before)
    );

    // With the Git path gone, only a NonGit root remains: it must never be guessed as a remote.
    let only_non_git = remove_project_path(&database, &project.id, &git_path.id, 3300)
        .await
        .unwrap();
    assert_eq!(only_non_git.paths.len(), 1);
    assert_eq!(only_non_git.paths[0].kind, ProjectPathKind::NonGit);
    assert!(only_non_git.repo_candidates.is_empty());
    assert!(only_non_git.repos.is_empty());
    let refreshed_again = refresh_project(&database, &project.id, 3400).await.unwrap();
    assert!(refreshed_again.repo_candidates.is_empty());
    assert_eq!(
        refreshed_again.paths[0].availability,
        PathAvailability::Available
    );
    assert_eq!(only_non_git.repo_candidates.len(), 0);

    // A first failed observation after a successful one (corrupted Git metadata) also keeps
    // the existing association and snapshot, and reports the snapshot as stale evidence.
    let guarded_project = confirm_candidate(&database, repo_guarded.to_str().unwrap(), 4000)
        .await
        .unwrap()
        .project;
    let guarded_confirmed = confirm_project_repo(
        &database,
        &guarded_project.id,
        "example.com/team/guarded",
        4100,
    )
    .await
    .unwrap();
    let guarded_snapshot = guarded_project.paths[0].snapshot.clone().unwrap();
    let guarded_config = repo_guarded.join(".git").join("config");
    fs::write(&guarded_config, "this is not a valid git config\n[broken").unwrap();
    let guarded_refreshed = refresh_project(&database, &guarded_project.id, 5000)
        .await
        .unwrap();
    assert_eq!(
        guarded_refreshed.paths[0].availability,
        PathAvailability::Unavailable
    );
    assert_eq!(
        guarded_refreshed.paths[0].snapshot.as_ref(),
        Some(&guarded_snapshot)
    );
    assert_eq!(guarded_refreshed.repos.len(), 1);
    assert_eq!(guarded_refreshed.repos[0].id, guarded_confirmed.repo.id);
    let guarded_stale = candidate_by_locator(&guarded_refreshed, "example.com/team/guarded");
    assert!(!guarded_stale.evidence[0].path_available);
    assert!(guarded_stale.confirmed);
}

#[tokio::test]
async fn submodule_remotes_belong_only_to_their_own_registered_path() {
    let tmp = tempdir().unwrap();
    let deep_origin = tmp.path().join("deep-origin");
    let sub = tmp.path().join("sub");
    let super_repo = tmp.path().join("super");

    init_repo(&deep_origin);
    init_repo(&sub);
    git_ok(
        &sub,
        &[
            "-c",
            "protocol.file.allow=always",
            "submodule",
            "add",
            deep_origin.to_str().unwrap(),
            "nested/deep",
        ],
    );
    git_ok(&sub, &["commit", "-m", "add nested submodule"]);
    let deep_in_sub = sub.join("nested").join("deep");
    git_ok(
        &deep_in_sub,
        &[
            "remote",
            "set-url",
            "origin",
            "https://example.com/team/deep.git",
        ],
    );

    init_repo(&super_repo);
    git_ok(
        &super_repo,
        &[
            "remote",
            "add",
            "origin",
            "https://example.com/team/super.git",
        ],
    );
    git_ok(
        &super_repo,
        &[
            "-c",
            "protocol.file.allow=always",
            "submodule",
            "add",
            sub.to_str().unwrap(),
            "libs/sub",
        ],
    );
    git_ok(&super_repo, &["commit", "-m", "add nested submodule tree"]);
    git_ok(
        &super_repo,
        &[
            "-c",
            "protocol.file.allow=always",
            "submodule",
            "update",
            "--init",
            "--recursive",
        ],
    );
    let sub_in_super = super_repo.join("libs").join("sub");
    let deep_in_super = sub_in_super.join("nested").join("deep");
    git_ok(
        &sub_in_super,
        &[
            "remote",
            "set-url",
            "origin",
            "https://example.com/team/sub.git",
        ],
    );
    git_ok(
        &deep_in_super,
        &[
            "remote",
            "set-url",
            "origin",
            "https://example.com/team/deep.git",
        ],
    );
    assert!(
        sub_in_super.join(".git").is_file(),
        "submodule uses a .git file"
    );
    assert!(
        deep_in_super.join(".git").is_file(),
        "nested submodule uses a .git file"
    );

    let database = open_db(tmp.path()).await;
    let super_confirmed = confirm_candidate(&database, super_repo.to_str().unwrap(), 1000)
        .await
        .unwrap()
        .project;
    assert_eq!(super_confirmed.paths.len(), 1);
    assert_eq!(
        locators(&super_confirmed),
        vec!["example.com/team/super"],
        "neither the submodule nor the nested submodule remote may be attributed to the superproject"
    );
    assert_eq!(super_confirmed.repo_candidates[0].evidence.len(), 1);
    assert_eq!(
        super_confirmed.repo_candidates[0].evidence[0].remote_name,
        "origin"
    );
    let super_repo_row = confirm_project_repo(
        &database,
        &super_confirmed.id,
        "example.com/team/super",
        1100,
    )
    .await
    .unwrap();
    assert!(super_repo_row.created);

    // Explicitly registering the submodule path uses that path's own local observation only.
    let with_sub = add_git_root(
        &database,
        &super_confirmed.id,
        sub_in_super.to_str().unwrap(),
        2000,
    )
    .await
    .unwrap();
    assert!(with_sub.added);
    assert_eq!(with_sub.project.paths.len(), 2);
    let sub_path = with_sub
        .project
        .paths
        .iter()
        .find(|path| path.id != super_confirmed.paths[0].id)
        .unwrap();
    assert_eq!(
        sub_path
            .snapshot
            .as_ref()
            .unwrap()
            .remotes
            .iter()
            .map(|remote| remote.url.as_str())
            .collect::<Vec<_>>(),
        vec!["https://example.com/team/sub.git"],
        "the submodule path sees its own remote, not its nested submodule's or the superproject's"
    );
    assert_eq!(
        locators(&with_sub.project),
        vec!["example.com/team/sub", "example.com/team/super"]
    );
    let sub_candidate = candidate_by_locator(&with_sub.project, "example.com/team/sub");
    assert!(!sub_candidate.confirmed);
    assert_eq!(sub_candidate.evidence.len(), 1);
    assert_eq!(sub_candidate.evidence[0].project_path_id, sub_path.id);
    assert_eq!(sub_candidate.evidence[0].root_path, sub_path.root_path);
    assert!(candidate_by_locator(&with_sub.project, "example.com/team/super").confirmed);

    // Registering the nested submodule root shows only its own remote as well.
    let with_deep = add_git_root(
        &database,
        &super_confirmed.id,
        deep_in_super.to_str().unwrap(),
        3000,
    )
    .await
    .unwrap();
    assert!(with_deep.added);
    assert_eq!(with_deep.project.paths.len(), 3);
    assert_eq!(
        locators(&with_deep.project),
        vec![
            "example.com/team/deep",
            "example.com/team/sub",
            "example.com/team/super"
        ]
    );
    let deep_candidate = candidate_by_locator(&with_deep.project, "example.com/team/deep");
    assert_eq!(deep_candidate.evidence.len(), 1);
    assert_eq!(deep_candidate.evidence[0].remote_name, "origin");
    assert_eq!(
        deep_candidate.evidence[0].observed_url,
        "https://example.com/team/deep.git"
    );
    let deep_path = with_deep
        .project
        .paths
        .iter()
        .find(|path| path.root_path == deep_candidate.evidence[0].root_path)
        .unwrap();
    assert_ne!(deep_path.id, sub_path.id);
    assert_eq!(
        deep_path
            .snapshot
            .as_ref()
            .unwrap()
            .remotes
            .iter()
            .map(|remote| remote.url.as_str())
            .collect::<Vec<_>>(),
        vec!["https://example.com/team/deep.git"]
    );
    assert!(!deep_candidate.confirmed);

    // Confirming the submodule's own candidate is a separate, explicit ProjectRepo row.
    let sub_row =
        confirm_project_repo(&database, &super_confirmed.id, "example.com/team/sub", 4000)
            .await
            .unwrap();
    assert!(sub_row.created);
    let normalized: Vec<&str> = sub_row
        .project
        .repos
        .iter()
        .map(|repo| repo.normalized_repo_url.as_str())
        .collect();
    assert_eq!(normalized.len(), 2);
    assert!(normalized.contains(&"example.com/team/super"));
    assert!(normalized.contains(&"example.com/team/sub"));
    assert!(!normalized.contains(&"example.com/team/deep"));
    assert!(
        candidate_by_locator(&sub_row.project, "example.com/team/deep").evidence[0].path_available
    );
    assert!(
        !candidate_by_locator(&sub_row.project, "example.com/team/deep").confirmed,
        "a nested submodule's remote is never auto-confirmed through its parent"
    );
}

#[tokio::test]
async fn concurrent_confirmation_and_unlink_are_idempotent() {
    let tmp = tempdir().unwrap();
    let repo = tmp.path().join("race");
    init_repo(&repo);
    git_ok(
        &repo,
        &[
            "remote",
            "add",
            "origin",
            "https://example.com/team/race.git",
        ],
    );
    git_ok(
        &repo,
        &[
            "remote",
            "add",
            "other",
            "https://example.com/team/other.git",
        ],
    );
    let database = open_db(tmp.path()).await;
    let project = confirm_candidate(&database, repo.to_str().unwrap(), 1000)
        .await
        .unwrap()
        .project;

    let (first, second) = tokio::join!(
        confirm_project_repo(&database, &project.id, "example.com/team/race", 2000),
        confirm_project_repo(&database, &project.id, "example.com/team/race", 2001),
    );
    let first = first.unwrap();
    let second = second.unwrap();
    assert!(
        first.created ^ second.created,
        "exactly one concurrent confirm created the row"
    );
    assert_eq!(first.repo.id, second.repo.id);
    assert_eq!(table_count(&database, "project_repos").await, 1);
    let race_id = first.repo.id.clone();

    let other = confirm_project_repo(&database, &project.id, "example.com/team/other", 3000)
        .await
        .unwrap();
    assert!(other.created);
    assert_eq!(table_count(&database, "project_repos").await, 2);

    let (removed_one, removed_two) = tokio::join!(
        remove_project_repo(&database, &project.id, &race_id, 4000),
        remove_project_repo(&database, &project.id, &race_id, 4001),
    );
    assert!(removed_one.is_ok());
    assert!(removed_two.is_ok());
    let active: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM project_repos WHERE project_id = ? AND removed_at IS NULL",
    )
    .bind(&project.id)
    .fetch_one(database.pool())
    .await
    .unwrap();
    assert_eq!(active, 1);
    let remaining = get_project(&database, &project.id).await.unwrap();
    assert_eq!(remaining.repos.len(), 1);
    assert_eq!(remaining.repos[0].id, other.repo.id);
    assert_eq!(remaining.paths, project.paths);
    let removed_at: Option<i64> =
        sqlx::query_scalar("SELECT removed_at FROM project_repos WHERE id = ?")
            .bind(&race_id)
            .fetch_one(database.pool())
            .await
            .unwrap();
    assert!(removed_at == Some(4000) || removed_at == Some(4001));
    let all_rows = table_count(&database, "project_repos").await;
    assert_eq!(all_rows, 2, "soft removal never physically deletes the row");
}

#[tokio::test]
async fn confirming_an_explicit_port_candidate_never_targets_the_lookalike_scp_candidate() {
    let tmp = tempdir().unwrap();
    let repo = tmp.path().join("port-collision");
    init_repo(&repo);
    // Two valid local Git remotes that normalize differently:
    //   A: ssh://git@example.com:2222/team/mirror.git -> example.com:2222/team/mirror
    //   C: git@example.com:2222/team/mirror.git       -> example.com/2222/team/mirror
    // Re-feeding A's already-normalized locator as if it were a raw URL used to parse it
    // as SCP-like host "example.com" with path "2222/team/mirror", i.e. C's key.
    git_ok(
        &repo,
        &[
            "remote",
            "add",
            "ssh_port",
            "ssh://git@example.com:2222/team/mirror.git",
        ],
    );
    git_ok(
        &repo,
        &[
            "remote",
            "add",
            "scp_port",
            "git@example.com:2222/team/mirror.git",
        ],
    );
    let database = open_db(tmp.path()).await;
    let project = confirm_candidate(&database, repo.to_str().unwrap(), 1000)
        .await
        .unwrap()
        .project;
    assert_eq!(
        locators(&project),
        vec![
            "example.com/2222/team/mirror",
            "example.com:2222/team/mirror"
        ]
    );
    let a = candidate_by_locator(&project, "example.com:2222/team/mirror").clone();
    let c = candidate_by_locator(&project, "example.com/2222/team/mirror").clone();
    assert_ne!(a.locator_kind, RemoteLocatorKind::Local);
    assert_eq!(a.locator_kind, RemoteLocatorKind::Network);
    assert_eq!(c.locator_kind, RemoteLocatorKind::Network);
    assert_ne!(a.normalized_locator, c.normalized_locator);
    assert_eq!(a.evidence[0].remote_name, "ssh_port");
    assert_eq!(c.evidence[0].remote_name, "scp_port");

    // Confirming the exact identity pair (Network, A) writes A and only A.
    let confirmed_a = confirm_project_repo_exact(
        &database,
        &project.id,
        RemoteLocatorKind::Network,
        &a.normalized_locator,
        2000,
    )
    .await
    .unwrap();
    assert!(confirmed_a.created);
    assert_eq!(confirmed_a.repo.locator_kind, RemoteLocatorKind::Network);
    assert_eq!(confirmed_a.repo.repo_url, "example.com:2222/team/mirror");
    assert_eq!(
        confirmed_a.repo.normalized_repo_url,
        "example.com:2222/team/mirror"
    );
    assert_eq!(
        confirmed_a.repo.repo_url, confirmed_a.repo.normalized_repo_url,
        "a confirmed normalized candidate keeps its own locator and normalized form"
    );
    assert_eq!(confirmed_a.project.repos.len(), 1);
    assert!(candidate_by_locator(&confirmed_a.project, &a.normalized_locator).confirmed);
    assert!(!candidate_by_locator(&confirmed_a.project, &c.normalized_locator).confirmed);
    assert_eq!(table_count(&database, "project_repos").await, 1);

    // The same normalized locator with a different kind is not the candidate the user
    // chose and must be rejected rather than confirmed.
    let wrong_kind = expect_error(
        confirm_project_repo_exact(
            &database,
            &project.id,
            RemoteLocatorKind::Local,
            &a.normalized_locator,
            2100,
        )
        .await,
    );
    assert_eq!(wrong_kind.code, "repo-candidate-not-found");
    assert_eq!(table_count(&database, "project_repos").await, 1);

    // Confirming C now writes C's own row; A and C remain independent and truthful.
    let confirmed_c = confirm_project_repo_exact(
        &database,
        &project.id,
        RemoteLocatorKind::Network,
        &c.normalized_locator,
        3000,
    )
    .await
    .unwrap();
    assert!(confirmed_c.created);
    assert_ne!(confirmed_c.repo.id, confirmed_a.repo.id);
    assert_eq!(confirmed_c.repo.locator_kind, RemoteLocatorKind::Network);
    assert_eq!(confirmed_c.repo.repo_url, "example.com/2222/team/mirror");
    assert_eq!(
        confirmed_c.repo.normalized_repo_url,
        "example.com/2222/team/mirror"
    );
    assert_eq!(confirmed_c.project.repos.len(), 2);
    assert!(confirmed_c.project.repos.iter().any(|repo| {
        repo.id == confirmed_a.repo.id
            && repo.repo_url == "example.com:2222/team/mirror"
            && repo.normalized_repo_url == "example.com:2222/team/mirror"
    }));
    assert!(confirmed_c.project.repos.iter().any(|repo| {
        repo.id == confirmed_c.repo.id
            && repo.repo_url == "example.com/2222/team/mirror"
            && repo.normalized_repo_url == "example.com/2222/team/mirror"
    }));
    assert!(candidate_by_locator(&confirmed_c.project, &a.normalized_locator).confirmed);
    assert!(candidate_by_locator(&confirmed_c.project, &c.normalized_locator).confirmed);

    // Repeating A's exact confirmation returns A's row unchanged, not C's.
    let repeat_a = confirm_project_repo_exact(
        &database,
        &project.id,
        RemoteLocatorKind::Network,
        &a.normalized_locator,
        4000,
    )
    .await
    .unwrap();
    assert!(!repeat_a.created);
    assert_eq!(repeat_a.repo.id, confirmed_a.repo.id);
    assert_eq!(
        repeat_a.repo.normalized_repo_url,
        "example.com:2222/team/mirror"
    );
    assert_eq!(table_count(&database, "project_repos").await, 2);
}

#[tokio::test]
async fn same_normalized_locator_string_in_different_kinds_are_independent_candidates() {
    let tmp = tempdir().unwrap();
    let repo = tmp.path().join("cross-kind");
    init_repo(&repo);
    // Network candidate: host "local", non-default port 222, path "foo" normalizes to
    // "local:222/foo" (the "local:" here is just the host part of the network key).
    git_ok(
        &repo,
        &[
            "remote",
            "add",
            "net_lookalike",
            "ssh://git@local:222/foo.git",
        ],
    );
    // Local candidate: a relative filesystem path remote "222/foo" normalizes to the
    // same string "local:222/foo" with kind Local.
    git_ok(&repo, &["remote", "add", "local_lookalike", "222/foo"]);
    let database = open_db(tmp.path()).await;
    let project = confirm_candidate(&database, repo.to_str().unwrap(), 1000)
        .await
        .unwrap()
        .project;
    assert_eq!(
        project.repo_candidates.len(),
        2,
        "same normalized locator string across kinds must stay two candidates"
    );
    let network = project
        .repo_candidates
        .iter()
        .find(|candidate| candidate.locator_kind == RemoteLocatorKind::Network)
        .expect("network candidate")
        .clone();
    let local = project
        .repo_candidates
        .iter()
        .find(|candidate| candidate.locator_kind == RemoteLocatorKind::Local)
        .expect("local candidate")
        .clone();
    assert_eq!(network.normalized_locator, "local:222/foo");
    assert_eq!(local.normalized_locator, "local:222/foo");
    assert_eq!(network.evidence[0].remote_name, "net_lookalike");
    assert_eq!(local.evidence[0].remote_name, "local_lookalike");
    assert!(!network.confirmed);
    assert!(!local.confirmed);

    // Confirming the Network kind with the shared normalized string confirms only it.
    let only_network = confirm_project_repo_exact(
        &database,
        &project.id,
        RemoteLocatorKind::Network,
        "local:222/foo",
        2000,
    )
    .await
    .unwrap();
    assert!(only_network.created);
    assert_eq!(only_network.repo.locator_kind, RemoteLocatorKind::Network);
    assert_eq!(only_network.repo.repo_url, "local:222/foo");
    assert_eq!(only_network.repo.normalized_repo_url, "local:222/foo");
    assert_eq!(only_network.project.repos.len(), 1);
    assert!(
        only_network
            .project
            .repo_candidates
            .iter()
            .find(|candidate| candidate.locator_kind == RemoteLocatorKind::Network)
            .unwrap()
            .confirmed
    );
    assert!(
        !only_network
            .project
            .repo_candidates
            .iter()
            .find(|candidate| candidate.locator_kind == RemoteLocatorKind::Local)
            .unwrap()
            .confirmed
    );

    // The Local kind with the identical normalized string remains confirmable as its own
    // row: the per-Project dedupe key includes the kind.
    let both = confirm_project_repo_exact(
        &database,
        &project.id,
        RemoteLocatorKind::Local,
        "local:222/foo",
        3000,
    )
    .await
    .unwrap();
    assert!(both.created);
    assert_eq!(both.project.repos.len(), 2);
    let ids: std::collections::HashSet<&str> = both
        .project
        .repos
        .iter()
        .map(|repo| repo.id.as_str())
        .collect();
    assert_eq!(ids.len(), 2, "each kind gets its own UUID row");
    assert!(both
        .project
        .repos
        .iter()
        .any(|repo| repo.locator_kind == RemoteLocatorKind::Network));
    assert!(both
        .project
        .repos
        .iter()
        .any(|repo| repo.locator_kind == RemoteLocatorKind::Local));
    assert!(both
        .project
        .repo_candidates
        .iter()
        .all(|candidate| candidate.confirmed));
    assert_eq!(table_count(&database, "project_repos").await, 2);

    // Repeating the Network confirmation returns the Network row, not the Local one.
    let repeat = confirm_project_repo_exact(
        &database,
        &project.id,
        RemoteLocatorKind::Network,
        "local:222/foo",
        4000,
    )
    .await
    .unwrap();
    assert!(!repeat.created);
    assert_eq!(repeat.repo.id, only_network.repo.id);
    assert_eq!(repeat.repo.locator_kind, RemoteLocatorKind::Network);
    assert_eq!(table_count(&database, "project_repos").await, 2);

    // A kind for which no candidate exists is rejected even though the string matches.
    let unknown_kind = expect_error(
        confirm_project_repo_exact(
            &database,
            &project.id,
            RemoteLocatorKind::Generic,
            "local:222/foo",
            4100,
        )
        .await,
    );
    assert_eq!(unknown_kind.code, "repo-candidate-not-found");
    assert_eq!(table_count(&database, "project_repos").await, 2);

    // Correcting one row re-derives its kind from the new locator. The other row with the
    // previously shared normalized string is not blocked or rewritten.
    let local_row_id = both
        .project
        .repos
        .iter()
        .find(|repo| repo.locator_kind == RemoteLocatorKind::Local)
        .unwrap()
        .id
        .clone();
    let corrected = update_project_repo(
        &database,
        &project.id,
        &local_row_id,
        "https://example.com/team/moved.git",
        5000,
    )
    .await
    .unwrap();
    let moved = corrected
        .repos
        .iter()
        .find(|repo| repo.repo_url == "https://example.com/team/moved.git")
        .expect("corrected row");
    assert_eq!(moved.id, local_row_id);
    assert_eq!(moved.locator_kind, RemoteLocatorKind::Network);
    assert_eq!(moved.normalized_repo_url, "example.com/team/moved");
    let unchanged = corrected
        .repos
        .iter()
        .find(|repo| repo.locator_kind == RemoteLocatorKind::Network)
        .unwrap();
    assert_eq!(unchanged.normalized_repo_url, "local:222/foo");
    assert_eq!(unchanged.id, only_network.repo.id);
    let shared_locator_candidates: Vec<&ProjectRepoCandidate> = corrected
        .repo_candidates
        .iter()
        .filter(|candidate| candidate.normalized_locator == "local:222/foo")
        .collect();
    assert_eq!(shared_locator_candidates.len(), 2);
    assert!(shared_locator_candidates
        .iter()
        .any(
            |candidate| candidate.locator_kind == RemoteLocatorKind::Network && candidate.confirmed
        ));
    assert!(shared_locator_candidates
        .iter()
        .any(
            |candidate| candidate.locator_kind == RemoteLocatorKind::Local && !candidate.confirmed
        ));
}

#[tokio::test]
async fn schema_adds_only_project_repos_with_per_project_dedupe_and_restrict_fk() {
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

    let columns: Vec<String> =
        sqlx::query_scalar("SELECT name FROM pragma_table_info('project_repos') ORDER BY cid")
            .fetch_all(database.pool())
            .await
            .unwrap();
    assert_eq!(
        columns,
        vec![
            "id",
            "project_id",
            "provider",
            "external_repo_id",
            "locator_kind",
            "repo_url",
            "normalized_repo_url",
            "created_at",
            "updated_at",
            "removed_at"
        ]
    );

    let fk_rows = sqlx::query("PRAGMA foreign_key_list('project_repos')")
        .fetch_all(database.pool())
        .await
        .unwrap();
    assert_eq!(fk_rows.len(), 1);
    let referenced_table: String = fk_rows[0].try_get("table").unwrap();
    let on_delete: String = fk_rows[0].try_get("on_delete").unwrap();
    assert_eq!(referenced_table, "projects");
    assert_eq!(on_delete, "RESTRICT");

    let index_sql: String = sqlx::query_scalar(
        "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_project_repos_active_locator'",
    )
    .fetch_one(database.pool())
    .await
    .unwrap();
    assert!(index_sql.contains("UNIQUE INDEX idx_project_repos_active_locator"));
    assert!(index_sql.contains("(project_id, locator_kind, normalized_repo_url)"));
    assert!(index_sql.contains("WHERE removed_at IS NULL"));

    let health = inspect_health(&database).await.unwrap();
    assert_eq!(health.migration_version, 24);
    assert_eq!(
        health
            .migrations
            .iter()
            .map(|migration| migration.version)
            .collect::<Vec<_>>(),
        vec![1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24]
    );
    assert_eq!(table_count(&database, "project_repos").await, 0);
}

#[tokio::test]
async fn version_3_database_upgrades_to_project_repo_schema_and_preserves_existing_data() {
    let app_data = tempdir().unwrap();
    let db_path = database_file(app_data.path());
    fs::create_dir_all(db_path.parent().unwrap()).unwrap();

    let all = sqlx::migrate!("./migrations");
    assert!(
        all.migrations
            .iter()
            .any(|migration| migration.version == 4),
        "the 0005 ProjectRepo migration is embedded in the binary"
    );
    let up_to_v3: Vec<_> = all
        .migrations
        .iter()
        .filter(|migration| migration.version <= 3)
        .cloned()
        .collect();
    assert_eq!(up_to_v3.len(), 3);
    let old_migrator = Migrator {
        migrations: Cow::Owned(up_to_v3),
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
        .bind("probe-v3")
        .bind("kept through the ProjectRepo migration")
        .bind(1_700_000_000_000_i64)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO projects (id, name, description, status, merged_into_project_id, created_at, updated_at) \
         VALUES (?, ?, ?, 'ARCHIVED', NULL, ?, ?)",
    )
    .bind("project-v3")
    .bind("saved v3 project")
    .bind("saved v3 description")
    .bind(1500_i64)
    .bind(1700_i64)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO project_paths \
         (id, project_id, root_path, canonical_path_hash, path_kind, removed_at, is_primary, \
          last_scanned_at, last_verified_at, availability_state, availability_reason_code, \
          availability_reason_message, created_at) \
         VALUES (?, ?, ?, ?, 'GIT', NULL, 1, ?, ?, 'AVAILABLE', NULL, NULL, ?)",
    )
    .bind("path-v3")
    .bind("project-v3")
    .bind("C:\\saved\\v3-root")
    .bind("hash-v3")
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
    .bind("path-v3")
    .bind(1600_i64)
    .bind(r#"{"kind":"detached","oid":"abc123"}"#)
    .bind(r#"{"clean":false,"staged":1,"modified":2,"untracked":0,"conflicted":0}"#)
    .bind(
        r#"[{"name":"origin","url":"https://example.com/team/legacy.git","redacted":false},{"name":"upstream","url":"git@example.com:team/legacy.git","redacted":false}]"#,
    )
    .execute(&pool)
    .await
    .unwrap();
    // A soft-removed v3 path row must also survive the upgrade untouched.
    sqlx::query(
        "INSERT INTO project_paths \
         (id, project_id, root_path, canonical_path_hash, path_kind, removed_at, is_primary, \
          last_scanned_at, last_verified_at, availability_state, availability_reason_code, \
          availability_reason_message, created_at) \
         VALUES (?, ?, ?, ?, 'NON_GIT', ?, 0, NULL, NULL, 'UNAVAILABLE', 'path-unavailable', 'removed earlier', ?)",
    )
    .bind("path-removed-v3")
    .bind("project-v3")
    .bind("C:\\saved\\removed")
    .bind("hash-removed-v3")
    .bind(1400_i64)
    .bind(1300_i64)
    .execute(&pool)
    .await
    .unwrap();
    let old_versions: Vec<i64> =
        sqlx::query_scalar("SELECT version FROM _sqlx_migrations ORDER BY version")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(old_versions, vec![1, 2, 3]);
    let old_repo_table: Option<String> = sqlx::query_scalar(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'project_repos'",
    )
    .fetch_optional(&pool)
    .await
    .unwrap();
    assert!(old_repo_table.is_none());
    pool.close().await;

    let upgraded = initialize_database(app_data.path())
        .await
        .expect("a version-3 database upgrades in place");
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

    let projects = list_projects(&upgraded).await.unwrap();
    assert_eq!(projects.len(), 1);
    let project = &projects[0];
    assert_eq!(project.id, "project-v3");
    assert_eq!(project.name, "saved v3 project");
    assert_eq!(project.description.as_deref(), Some("saved v3 description"));
    assert_eq!(project.status, ProjectStatus::Archived);
    assert_eq!(project.created_at, 1500);
    assert_eq!(project.updated_at, 1700);
    assert_eq!(project.paths.len(), 1, "the soft-removed path stays hidden");
    let path = &project.paths[0];
    assert_eq!(path.id, "path-v3");
    assert_eq!(path.root_path, "C:\\saved\\v3-root");
    assert_eq!(path.canonical_path_hash, "hash-v3");
    assert_eq!(path.kind, ProjectPathKind::Git);
    assert!(path.is_primary);
    assert_eq!(path.availability, PathAvailability::Available);
    assert_eq!(path.last_scanned_at, Some(1700));
    assert_eq!(path.last_verified_at, Some(1600));
    let snapshot = path.snapshot.as_ref().expect("v3 snapshot survived");
    assert_eq!(snapshot.observed_at, 1600);
    assert_eq!(
        snapshot.head,
        devdesk_lib::domain::ObservedHead::Detached {
            oid: "abc123".to_string()
        }
    );
    assert_eq!(snapshot.working_tree.staged, 1);
    assert_eq!(snapshot.working_tree.modified, 2);
    assert!(!snapshot.working_tree.clean);
    assert_eq!(snapshot.remotes.len(), 2);

    // No association is invented from old remote evidence: it only becomes a candidate.
    assert!(project.repos.is_empty());
    assert_eq!(table_count(&upgraded, "project_repos").await, 0);
    let candidate = candidate_by_locator(project, "example.com/team/legacy");
    assert!(!candidate.confirmed);
    assert_eq!(candidate.evidence.len(), 2);
    assert_eq!(candidate.evidence[0].project_path_id, "path-v3");
    assert_eq!(candidate.evidence[0].observed_at, 1600);

    // The retained raw soft-removed row and the probe are unchanged.
    let removed_path: (String, Option<i64>) = {
        let row = sqlx::query(
            "SELECT path_kind, removed_at FROM project_paths WHERE id = 'path-removed-v3'",
        )
        .fetch_one(upgraded.pool())
        .await
        .unwrap();
        (
            row.try_get("path_kind").unwrap(),
            row.try_get("removed_at").unwrap(),
        )
    };
    assert_eq!(removed_path.0, "NON_GIT");
    assert_eq!(removed_path.1, Some(1400));
    let probes = list_persistence_checks(&upgraded).await.unwrap();
    assert_eq!(probes.len(), 1);
    assert_eq!(probes[0].id, "probe-v3");
    assert_eq!(probes[0].note, "kept through the ProjectRepo migration");

    // Legacy data works with the new ProjectRepo operations without touching the filesystem.
    let confirmed = confirm_project_repo(&upgraded, "project-v3", "example.com/team/legacy", 1800)
        .await
        .unwrap();
    assert!(confirmed.created);
    assert_eq!(confirmed.repo.repo_url, "example.com/team/legacy");
    assert_eq!(confirmed.project.status, ProjectStatus::Archived);
    assert_eq!(confirmed.project.paths, project.paths);
    assert_eq!(confirmed.project.repos.len(), 1);

    upgraded.close().await;
    let reopened = initialize_database(app_data.path()).await.unwrap();
    let health = inspect_health(&reopened).await.unwrap();
    assert_eq!(health.migration_version, 24);
    assert_eq!(health.migrations.len(), 24);
    assert_eq!(list_persistence_checks(&reopened).await.unwrap().len(), 1);
    let reopened_project = get_project(&reopened, "project-v3").await.unwrap();
    assert_eq!(reopened_project.repos.len(), 1);
    assert_eq!(reopened_project.repos[0].id, confirmed.repo.id);
    assert_eq!(reopened_project.paths, project.paths);
    assert_eq!(table_count(&reopened, "project_paths").await, 2);
    assert_eq!(table_count(&reopened, "project_repos").await, 1);
    assert_eq!(table_count(&reopened, "projects").await, 1);
}
