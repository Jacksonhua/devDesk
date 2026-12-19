//! 0027 — ProjectRepo ↔ GitHubRepo candidate matching and explicit confirmation.
//!
//! Every test uses a real temporary SQLite database (all migrations applied) with direct
//! SQL fixtures for synced `github_repos` snapshots. No test performs network access or
//! touches a real user repository.

use devdesk_lib::database::{initialize_database, Database};
use devdesk_lib::domain::ProjectError;
use devdesk_lib::git::normalize_remote_locator;
use devdesk_lib::github_matching::{
    link_project_repo_github_repo, list_project_repo_github_matches, normalized_github_match_key,
    unlink_project_repo_github_repo, ProjectRepoGithubMatch, ProjectRepoGithubMatchState,
};
use devdesk_lib::github_repo_repository::GitHubRepoStore;
use devdesk_lib::project_repository::{ProjectRepository, RemoveRepoResult, RepoGithubLinkOutcome};
use devdesk_lib::projects;
use sqlx::Row;
use tempfile::tempdir;

const T0: i64 = 1_000_000;
const T1: i64 = T0 + 1_000;
const T2: i64 = T0 + 2_000;
const T3: i64 = T0 + 3_000;
const T4: i64 = T0 + 4_000;
const T5: i64 = T0 + 5_000;
const T6: i64 = T0 + 6_000;
const T7: i64 = T0 + 7_000;
const T9: i64 = T0 + 9_000;
const T10: i64 = T0 + 10_000;
const T11: i64 = T0 + 11_000;
const T12: i64 = T0 + 12_000;

async fn open_db() -> (tempfile::TempDir, Database) {
    let dir = tempdir().expect("temporary app-data directory");
    let database = initialize_database(dir.path())
        .await
        .expect("database initializes");
    (dir, database)
}

async fn insert_project(database: &Database, id: &str, name: &str, now: i64) {
    sqlx::query(
        "INSERT INTO projects \
         (id, name, description, status, merged_into_project_id, created_at, updated_at) \
         VALUES (?, ?, NULL, 'ACTIVE', NULL, ?, ?)",
    )
    .bind(id)
    .bind(name)
    .bind(now)
    .bind(now)
    .execute(database.pool())
    .await
    .expect("fixture project inserts");
}

async fn insert_github_repo_row(
    database: &Database,
    id: &str,
    owner: &str,
    name: &str,
    full_name: &str,
    now: i64,
) {
    let html_url = format!("https://github.com/{full_name}");
    sqlx::query(
        "INSERT INTO github_repos \
         (repository_id, installation_id, owner_login, name, full_name, html_url, description, \
          private, fork, archived, visibility, default_branch, source_created_at, \
          source_updated_at, source_pushed_at, etag, first_seen_at, last_synced_at, \
          last_confirmed_at) \
         VALUES (?, '101', ?, ?, ?, ?, NULL, 0, 0, 0, 'public', 'main', NULL, NULL, NULL, \
                 NULL, ?, ?, ?)",
    )
    .bind(id)
    .bind(owner)
    .bind(name)
    .bind(full_name)
    .bind(html_url)
    .bind(now)
    .bind(now)
    .bind(now)
    .execute(database.pool())
    .await
    .expect("fixture github_repos row inserts");
}

async fn insert_github_repo(database: &Database, id: &str, owner: &str, name: &str, now: i64) {
    insert_github_repo_row(database, id, owner, name, &format!("{owner}/{name}"), now).await;
}

async fn insert_github_repo_with_full_name(
    database: &Database,
    id: &str,
    full_name: &str,
    now: i64,
) {
    let (owner, name) = full_name.split_once('/').expect("owner/name fixture");
    insert_github_repo_row(database, id, owner, name, full_name, now).await;
}

async fn insert_sync_selection(database: &Database, id: &str, full_name: &str, now: i64) {
    let (owner, name) = full_name.split_once('/').expect("owner/name fixture");
    let html_url = format!("https://github.com/{full_name}");
    sqlx::query(
        "INSERT INTO github_sync_repositories \
         (repository_id, installation_id, owner_login, name, full_name, html_url, private, \
          selected_at, removed_at, updated_at) \
         VALUES (?, '101', ?, ?, ?, ?, 0, ?, NULL, ?)",
    )
    .bind(id)
    .bind(owner)
    .bind(name)
    .bind(full_name)
    .bind(html_url)
    .bind(now)
    .bind(now)
    .execute(database.pool())
    .await
    .expect("fixture github_sync_repositories row inserts");
}

/// Confirms a fixture ProjectRepo through the real repository API so the stored
/// `normalized_repo_url` / `locator_kind` are exactly the ones the product would store.
async fn confirm_repo_fixture(
    database: &Database,
    project_id: &str,
    raw_url: &str,
    now: i64,
) -> String {
    let normalized = normalize_remote_locator(raw_url)
        .unwrap_or_else(|| panic!("fixture locator must normalize: {raw_url}"));
    let outcome = ProjectRepository::new(database.pool())
        .confirm_repo(
            project_id,
            normalized.kind,
            raw_url,
            &normalized.locator,
            now,
        )
        .await
        .expect("confirm_repo query succeeds")
        .expect("fixture Project exists");
    outcome.repo.id
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct RepoRow {
    provider: String,
    external_repo_id: Option<String>,
    updated_at: i64,
    removed_at: Option<i64>,
}

async fn repo_row(database: &Database, repo_id: &str) -> RepoRow {
    let row = sqlx::query(
        "SELECT provider, external_repo_id, updated_at, removed_at \
         FROM project_repos WHERE id = ?",
    )
    .bind(repo_id)
    .fetch_one(database.pool())
    .await
    .expect("fixture project_repos row exists");
    RepoRow {
        provider: row.try_get("provider").unwrap(),
        external_repo_id: row.try_get("external_repo_id").unwrap(),
        updated_at: row.try_get("updated_at").unwrap(),
        removed_at: row.try_get("removed_at").unwrap(),
    }
}

async fn project_updated_at(database: &Database, project_id: &str) -> i64 {
    sqlx::query_scalar("SELECT updated_at FROM projects WHERE id = ?")
        .bind(project_id)
        .fetch_one(database.pool())
        .await
        .expect("fixture project exists")
}

async fn count(database: &Database, table: &str) -> i64 {
    sqlx::query_scalar(&format!("SELECT COUNT(*) FROM {table}"))
        .fetch_one(database.pool())
        .await
        .unwrap()
}

/// Captures every relevant column of all matching-related tables so read-only behaviour
/// and no-op idempotency can be asserted exactly.
async fn table_fingerprint(database: &Database) -> String {
    let queries = [
        "SELECT id || '|' || name || '|' || status || '|' || updated_at \
         FROM projects ORDER BY id",
        "SELECT id || '|' || project_id || '|' || provider || '|' || \
                COALESCE(external_repo_id, '') || '|' || locator_kind || '|' || repo_url || \
                '|' || normalized_repo_url || '|' || updated_at || '|' || \
                COALESCE(removed_at, '') \
         FROM project_repos ORDER BY id",
        "SELECT repository_id || '|' || full_name || '|' || html_url || '|' || \
                last_confirmed_at || '|' || last_synced_at \
         FROM github_repos ORDER BY repository_id",
        "SELECT repository_id || '|' || full_name || '|' || COALESCE(removed_at, '') || \
                '|' || updated_at \
         FROM github_sync_repositories ORDER BY repository_id",
    ];
    let mut out = String::new();
    for sql in queries {
        let rows: Vec<String> = sqlx::query_scalar(sql)
            .fetch_all(database.pool())
            .await
            .unwrap();
        out.push_str(&rows.join("\n"));
        out.push_str("\n--\n");
    }
    out
}

fn expect_error<T: std::fmt::Debug>(result: Result<T, ProjectError>) -> ProjectError {
    match result {
        Ok(value) => panic!("expected ProjectError, got {value:?}"),
        Err(error) => error,
    }
}

fn match_for<'a>(
    matches: &'a [ProjectRepoGithubMatch],
    project_repo_id: &str,
) -> &'a ProjectRepoGithubMatch {
    matches
        .iter()
        .find(|entry| entry.project_repo_id == project_repo_id)
        .unwrap_or_else(|| panic!("no match entry for ProjectRepo {project_repo_id}"))
}

fn candidate_ids(entry: &ProjectRepoGithubMatch) -> Vec<&str> {
    entry
        .candidates
        .iter()
        .map(|candidate| candidate.repository_id.as_str())
        .collect()
}

// ---------------------------------------------------------------------------
// 1. URL forms, case, and no automatic link
// ---------------------------------------------------------------------------

#[tokio::test]
async fn url_forms_and_case_normalize_to_candidate_without_auto_link() {
    let (_dir, database) = open_db().await;
    insert_github_repo(&database, "42", "Acme", "Widget", T0).await;

    let forms = [
        "git@github.com:acme/widget.git",
        "https://github.com/ACME/WIDGET.git",
        "https://github.com/ACME/WIDGET",
        "ssh://git@github.com/acme/widget.git",
        "https://github.com:443/acme/widget.git",
        "git@github.com:ACME/Widget.git",
    ];
    for (index, raw) in forms.iter().enumerate() {
        let project_id = format!("p-form-{index}");
        insert_project(&database, &project_id, &format!("Project {index}"), T0).await;
        let repo_id = confirm_repo_fixture(&database, &project_id, raw, T0 + 1).await;
        let matches = list_project_repo_github_matches(&database, &project_id)
            .await
            .unwrap();
        assert_eq!(matches.len(), 1);
        let entry = &matches[0];
        assert_eq!(entry.project_repo_id, repo_id);
        assert_eq!(
            entry.state,
            ProjectRepoGithubMatchState::Candidates,
            "form {raw}"
        );
        assert_eq!(entry.linked_repo, None, "form {raw}");
        assert_eq!(candidate_ids(entry), vec!["42"], "form {raw}");
        assert_eq!(entry.candidates[0].full_name, "Acme/Widget");
        assert_eq!(entry.candidates[0].last_confirmed_at, T0);
        // Listing is read-only: a URL candidate never auto-links.
        let row = repo_row(&database, &repo_id).await;
        assert_eq!(row.provider, "local", "form {raw}");
        assert_eq!(row.external_repo_id, None, "form {raw}");
    }

    // Different repository, other host, local and generic keys never produce candidates.
    let no_candidate_cases = [
        "https://github.com/acme/other.git",
        "https://gitlab.com/acme/widget.git",
        "file:///C:/repos/widget",
        "https://",
    ];
    for (index, raw) in no_candidate_cases.iter().enumerate() {
        let project_id = format!("p-none-{index}");
        insert_project(&database, &project_id, &format!("None {index}"), T0).await;
        let repo_id = confirm_repo_fixture(&database, &project_id, raw, T0).await;
        let matches = list_project_repo_github_matches(&database, &project_id)
            .await
            .unwrap();
        let entry = &matches[0];
        assert_eq!(
            entry.state,
            ProjectRepoGithubMatchState::Unlinked,
            "case {raw}"
        );
        assert!(entry.candidates.is_empty(), "case {raw}");
        assert_eq!(entry.linked_repo, None, "case {raw}");
        let row = repo_row(&database, &repo_id).await;
        assert_eq!(row.provider, "local", "case {raw}");
        assert_eq!(row.external_repo_id, None, "case {raw}");
    }

    // A generic `raw:` or `local:` normalized key that textually starts with
    // `github.com/` still must not match: only the network key shape participates.
    for (label, normalized_key) in [
        ("p-raw", "raw:github.com/acme/widget"),
        ("p-local", "local:github.com/acme/widget"),
    ] {
        insert_project(&database, label, label, T0).await;
        let repo_id = confirm_repo_fixture(&database, label, "https://", T0).await;
        sqlx::query("UPDATE project_repos SET normalized_repo_url = ? WHERE id = ?")
            .bind(normalized_key)
            .bind(&repo_id)
            .execute(database.pool())
            .await
            .unwrap();
        let matches = list_project_repo_github_matches(&database, label)
            .await
            .unwrap();
        assert_eq!(matches[0].state, ProjectRepoGithubMatchState::Unlinked);
        assert!(matches[0].candidates.is_empty());
    }
}

#[test]
fn normalized_match_key_accepts_only_github_owner_repo_shape() {
    assert_eq!(
        normalized_github_match_key("github.com/Acme/Widget"),
        Some("github.com/acme/widget".to_string())
    );
    assert_eq!(
        normalized_github_match_key("github.com/acme/widget"),
        Some("github.com/acme/widget".to_string())
    );
    for rejected in [
        "",
        "github.com",
        "github.com/",
        "github.com/acme",
        "github.com/acme/",
        "github.com//widget",
        "github.com/acme/widget/extra",
        "github.com/acme/widget/",
        "www.github.com/acme/widget",
        "gitlab.com/acme/widget",
        "local:github.com/acme/widget",
        "raw:github.com/acme/widget",
        "github.com:22/acme/widget",
    ] {
        assert_eq!(normalized_github_match_key(rejected), None, "{rejected}");
    }
}

// ---------------------------------------------------------------------------
// 2. Multiple candidates need an explicit choice
// ---------------------------------------------------------------------------

#[tokio::test]
async fn multiple_candidates_are_listed_and_require_explicit_choice() {
    let (_dir, database) = open_db().await;
    insert_project(&database, "p1", "One", T0).await;
    insert_github_repo_with_full_name(&database, "100", "acme/shared", T0 + 10).await;
    insert_github_repo_with_full_name(&database, "101", "ACME/SHARED", T0 + 20).await;
    insert_github_repo_with_full_name(&database, "102", "acme/shared-extra", T0 + 30).await;

    let repo_id = confirm_repo_fixture(
        &database,
        "p1",
        "https://github.com/acme/shared.git",
        T0 + 1,
    )
    .await;
    let matches = list_project_repo_github_matches(&database, "p1")
        .await
        .unwrap();
    let entry = &matches[0];
    assert_eq!(entry.state, ProjectRepoGithubMatchState::Candidates);
    assert_eq!(candidate_ids(entry), vec!["100", "101"]);
    assert_eq!(entry.linked_repo, None);
    let row = repo_row(&database, &repo_id).await;
    assert_eq!(row.provider, "local");
    assert_eq!(row.external_repo_id, None);

    let view = link_project_repo_github_repo(&database, "p1", &repo_id, "101", T1)
        .await
        .unwrap();
    let confirmed = match_for(&view.matches, &repo_id);
    assert_eq!(confirmed.state, ProjectRepoGithubMatchState::Confirmed);
    let linked = confirmed.linked_repo.as_ref().expect("linked repo");
    assert_eq!(linked.repository_id, "101");
    assert_eq!(linked.full_name, "ACME/SHARED");
    assert_eq!(linked.last_confirmed_at, T0 + 20);
    // All URL matches stay in candidates even when confirmed (for explicit re-match).
    assert_eq!(candidate_ids(confirmed), vec!["100", "101"]);
    let row = repo_row(&database, &repo_id).await;
    assert_eq!(row.provider, "github");
    assert_eq!(row.external_repo_id.as_deref(), Some("101"));
    assert_eq!(row.updated_at, T1);
    assert_eq!(count(&database, "project_repos").await, 1);
    assert_eq!(count(&database, "github_repos").await, 3);

    // An explicit re-match replaces the single external id in place.
    let view = link_project_repo_github_repo(&database, "p1", &repo_id, "100", T2)
        .await
        .unwrap();
    assert_eq!(
        match_for(&view.matches, &repo_id)
            .linked_repo
            .as_ref()
            .unwrap()
            .repository_id,
        "100"
    );
    let row = repo_row(&database, &repo_id).await;
    assert_eq!(row.external_repo_id.as_deref(), Some("100"));
    assert_eq!(row.updated_at, T2);
    assert_eq!(count(&database, "project_repos").await, 1);
}

// ---------------------------------------------------------------------------
// 3. Only synced GitHubRepos are accepted; error mapping
// ---------------------------------------------------------------------------

#[tokio::test]
async fn link_only_accepts_synced_github_repo_and_rejects_unknown_or_unsynced() {
    let (_dir, database) = open_db().await;
    insert_project(&database, "p1", "One", T0).await;
    insert_project(&database, "p2", "Two", T0).await;
    insert_github_repo(&database, "42", "Acme", "Widget", T0).await;
    let r1 = confirm_repo_fixture(&database, "p1", "https://github.com/acme/widget.git", T0).await;
    let r2 = confirm_repo_fixture(&database, "p2", "https://github.com/acme/other.git", T0).await;

    let error = expect_error(link_project_repo_github_repo(&database, "p1", &r1, "999", T1).await);
    assert_eq!(error.code, "github-repo-not-found");
    assert_eq!(
        error.message,
        "找不到这个已同步的 GitHubRepo；请先在 GitHub 页面同步该仓库。"
    );

    // Selected for sync, but with no synced snapshot in `github_repos`: rejected.
    insert_sync_selection(&database, "77", "acme/selected-only", T0).await;
    let error = expect_error(link_project_repo_github_repo(&database, "p1", &r1, "77", T1).await);
    assert_eq!(error.code, "github-repo-not-found");

    // Every rejected attempt left the ProjectRepo and Project untouched.
    let row = repo_row(&database, &r1).await;
    assert_eq!(row.provider, "local");
    assert_eq!(row.external_repo_id, None);
    assert_eq!(row.updated_at, T0);
    assert_eq!(project_updated_at(&database, "p1").await, T0);
    assert_eq!(count(&database, "project_repos").await, 2);

    // A ProjectRepo belonging to another Project is not addressable from p1.
    let error = expect_error(link_project_repo_github_repo(&database, "p1", &r2, "42", T1).await);
    assert_eq!(error.code, "repo-not-found");

    // A soft-removed ProjectRepo is not addressable either.
    let removed = ProjectRepository::new(database.pool())
        .remove_repo("p1", &r1, T1)
        .await
        .unwrap();
    assert_eq!(removed, RemoveRepoResult::Removed);
    let error = expect_error(link_project_repo_github_repo(&database, "p1", &r1, "42", T2).await);
    assert_eq!(error.code, "repo-not-found");
    assert_eq!(row.provider, "local");
    assert_eq!(repo_row(&database, &r1).await.external_repo_id, None);

    // Unknown Project: project-not-found on link, list and unlink.
    let error =
        expect_error(link_project_repo_github_repo(&database, "missing", &r1, "42", T1).await);
    assert_eq!(error.code, "project-not-found");
    assert_eq!(error.message, "找不到这个已确认的 Project。");
    let error = expect_error(list_project_repo_github_matches(&database, "missing").await);
    assert_eq!(error.code, "project-not-found");
    let error = expect_error(unlink_project_repo_github_repo(&database, "missing", &r1, T2).await);
    assert_eq!(error.code, "project-not-found");

    // Unknown / other-Project / removed ProjectRepo on unlink.
    let error = expect_error(unlink_project_repo_github_repo(&database, "p1", &r2, T2).await);
    assert_eq!(error.code, "repo-not-found");
    let error = expect_error(unlink_project_repo_github_repo(&database, "p1", &r1, T2).await);
    assert_eq!(error.code, "repo-not-found");
}

// ---------------------------------------------------------------------------
// 4. One GitHubRepo can be linked by many ProjectRepos and Projects
// ---------------------------------------------------------------------------

#[tokio::test]
async fn one_github_repo_can_match_many_project_repos_and_projects() {
    let (_dir, database) = open_db().await;
    insert_github_repo(&database, "42", "Acme", "Widget", T0).await;
    insert_project(&database, "p1", "One", T0).await;
    insert_project(&database, "p2", "Two", T0).await;

    let r1 = confirm_repo_fixture(&database, "p1", "git@github.com:acme/widget.git", T0 + 1).await;
    // A non-candidate locator in the same Project: linking any synced GitHubRepo explicitly
    // is allowed (only the UI usually narrows the choice to candidates).
    let r1b = confirm_repo_fixture(
        &database,
        "p1",
        "https://example.com/acme/legacy.git",
        T0 + 2,
    )
    .await;
    let r2 = confirm_repo_fixture(&database, "p2", "https://github.com/ACME/WIDGET", T0 + 3).await;

    let view1 = link_project_repo_github_repo(&database, "p1", &r1, "42", T1)
        .await
        .unwrap();
    let view1b = link_project_repo_github_repo(&database, "p1", &r1b, "42", T1 + 1)
        .await
        .unwrap();
    let view2 = link_project_repo_github_repo(&database, "p2", &r2, "42", T1 + 2)
        .await
        .unwrap();

    assert_eq!(view1.matches.len(), 2);
    assert_eq!(view1b.matches.len(), 2);
    assert_eq!(view2.matches.len(), 1);
    for (view, repo_id) in [(&view1, &r1), (&view1b, &r1b), (&view2, &r2)] {
        let entry = match_for(&view.matches, repo_id);
        assert_eq!(entry.state, ProjectRepoGithubMatchState::Confirmed);
        assert_eq!(
            entry.linked_repo.as_ref().unwrap().repository_id,
            "42",
            "ProjectRepo {repo_id}"
        );
        assert_eq!(
            repo_row(&database, repo_id)
                .await
                .external_repo_id
                .as_deref(),
            Some("42")
        );
    }
    // r1b's locator is not a URL match, so its candidates stay empty while confirmed.
    assert!(match_for(&view1b.matches, &r1b).candidates.is_empty());
    // The URL-matching ProjectRepos keep their candidates for potential re-match.
    assert_eq!(candidate_ids(match_for(&view1.matches, &r1)), vec!["42"]);
    assert_eq!(candidate_ids(match_for(&view2.matches, &r2)), vec!["42"]);

    assert_eq!(count(&database, "github_repos").await, 1);
    assert_eq!(count(&database, "project_repos").await, 3);
    assert_eq!(
        GitHubRepoStore::new(database.pool())
            .list()
            .await
            .unwrap()
            .len(),
        1
    );
}

// ---------------------------------------------------------------------------
// 5. Rename / transfer and locator edits preserve the link identity
// ---------------------------------------------------------------------------

#[tokio::test]
async fn rename_transfer_and_locator_change_keep_the_same_link_and_identity() {
    let (_dir, database) = open_db().await;
    insert_project(&database, "p1", "One", T0).await;
    insert_github_repo_with_full_name(&database, "42", "OldCorp/Legacy", T0 + 5).await;
    let repo_id =
        confirm_repo_fixture(&database, "p1", "git@github.com:oldcorp/legacy.git", T0 + 1).await;

    let view = link_project_repo_github_repo(&database, "p1", &repo_id, "42", T1)
        .await
        .unwrap();
    let entry = match_for(&view.matches, &repo_id);
    assert_eq!(entry.state, ProjectRepoGithubMatchState::Confirmed);
    assert_eq!(candidate_ids(entry), vec!["42"]);
    assert_eq!(
        entry.linked_repo.as_ref().unwrap().full_name,
        "OldCorp/Legacy"
    );

    // Simulate the 0026 snapshot sync after a GitHub rename/transfer: same repository_id,
    // new display identity.
    sqlx::query(
        "UPDATE github_repos \
         SET owner_login = 'NewOrg', name = 'Renamed', full_name = 'NewOrg/Renamed', \
             html_url = 'https://github.com/NewOrg/Renamed', last_confirmed_at = ? \
         WHERE repository_id = '42'",
    )
    .bind(T2)
    .execute(database.pool())
    .await
    .unwrap();

    let matches = list_project_repo_github_matches(&database, "p1")
        .await
        .unwrap();
    let entry = &matches[0];
    assert_eq!(entry.state, ProjectRepoGithubMatchState::Confirmed);
    let linked = entry.linked_repo.as_ref().unwrap();
    assert_eq!(linked.repository_id, "42");
    assert_eq!(linked.owner_login, "NewOrg");
    assert_eq!(linked.name, "Renamed");
    assert_eq!(linked.full_name, "NewOrg/Renamed");
    assert_eq!(linked.html_url, "https://github.com/NewOrg/Renamed");
    assert_eq!(linked.last_confirmed_at, T2);
    assert!(
        entry.candidates.is_empty(),
        "old locator no longer matches the new name"
    );
    assert_eq!(count(&database, "github_repos").await, 1);
    assert_eq!(count(&database, "project_repos").await, 1);
    let row = repo_row(&database, &repo_id).await;
    assert_eq!(row.provider, "github");
    assert_eq!(row.external_repo_id.as_deref(), Some("42"));

    // Correcting the ProjectRepo locator keeps the confirmed link (the ID is identity).
    let updated = projects::update_project_repo(
        &database,
        "p1",
        &repo_id,
        "git@github.com:neworg/renamed.git",
        T3,
    )
    .await
    .unwrap();
    let stored = updated
        .repos
        .iter()
        .find(|repo| repo.id == repo_id)
        .unwrap();
    assert_eq!(stored.provider, "github");
    assert_eq!(stored.external_repo_id.as_deref(), Some("42"));
    let matches = list_project_repo_github_matches(&database, "p1")
        .await
        .unwrap();
    let entry = &matches[0];
    assert_eq!(entry.state, ProjectRepoGithubMatchState::Confirmed);
    assert_eq!(entry.linked_repo.as_ref().unwrap().repository_id, "42");
    assert_eq!(candidate_ids(entry), vec!["42"]);
    assert_eq!(count(&database, "github_repos").await, 1);
    assert_eq!(count(&database, "project_repos").await, 1);

    // Editing the locator of an unlinked ProjectRepo never creates a link by itself.
    insert_project(&database, "p2", "Two", T0).await;
    insert_github_repo_with_full_name(&database, "43", "acme/two", T0).await;
    let unlinked =
        confirm_repo_fixture(&database, "p2", "https://github.com/acme/one.git", T0).await;
    let updated = projects::update_project_repo(
        &database,
        "p2",
        &unlinked,
        "https://github.com/acme/two.git",
        T4,
    )
    .await
    .unwrap();
    let stored = updated
        .repos
        .iter()
        .find(|repo| repo.id == unlinked)
        .unwrap();
    assert_eq!(stored.provider, "local");
    assert_eq!(stored.external_repo_id, None);
    let matches = list_project_repo_github_matches(&database, "p2")
        .await
        .unwrap();
    assert_eq!(matches[0].state, ProjectRepoGithubMatchState::Candidates);
    assert_eq!(candidate_ids(&matches[0]), vec!["43"]);
    assert_eq!(repo_row(&database, &unlinked).await.external_repo_id, None);

    // Pointing the linked locator at an unrelated URL keeps the link until unlink.
    let updated = projects::update_project_repo(
        &database,
        "p1",
        &repo_id,
        "https://github.com/someone/unrelated.git",
        T5,
    )
    .await
    .unwrap();
    let stored = updated
        .repos
        .iter()
        .find(|repo| repo.id == repo_id)
        .unwrap();
    assert_eq!(stored.provider, "github");
    assert_eq!(stored.external_repo_id.as_deref(), Some("42"));
    let matches = list_project_repo_github_matches(&database, "p1")
        .await
        .unwrap();
    assert_eq!(matches[0].state, ProjectRepoGithubMatchState::Confirmed);
    assert!(matches[0].candidates.is_empty());
    assert_eq!(matches[0].linked_repo.as_ref().unwrap().repository_id, "42");

    let unlinked_view = unlink_project_repo_github_repo(&database, "p1", &repo_id, T6)
        .await
        .unwrap();
    let entry = match_for(&unlinked_view.matches, &repo_id);
    assert_eq!(entry.state, ProjectRepoGithubMatchState::Unlinked);
    assert_eq!(entry.linked_repo, None);
}

// ---------------------------------------------------------------------------
// 6. Unlink clears only the match; rows, history and idempotency
// ---------------------------------------------------------------------------

#[tokio::test]
async fn unlink_removes_only_the_match_and_preserves_rows_and_history() {
    let (_dir, database) = open_db().await;
    insert_project(&database, "p1", "One", T0).await;
    insert_github_repo(&database, "42", "Acme", "Widget", T0 + 4).await;
    let repo_id = confirm_repo_fixture(
        &database,
        "p1",
        "https://github.com/acme/widget.git",
        T0 + 1,
    )
    .await;

    link_project_repo_github_repo(&database, "p1", &repo_id, "42", T1)
        .await
        .unwrap();
    assert_eq!(repo_row(&database, &repo_id).await.updated_at, T1);
    assert_eq!(project_updated_at(&database, "p1").await, T1);

    let view = unlink_project_repo_github_repo(&database, "p1", &repo_id, T2)
        .await
        .unwrap();
    assert_eq!(view.project.repos.len(), 1);
    assert_eq!(view.project.repos[0].id, repo_id);
    assert_eq!(view.project.repos[0].provider, "local");
    assert_eq!(view.project.repos[0].external_repo_id, None);
    assert_eq!(view.project.repos[0].updated_at, T2);
    let entry = match_for(&view.matches, &repo_id);
    assert_eq!(entry.state, ProjectRepoGithubMatchState::Candidates);
    assert_eq!(entry.linked_repo, None);
    assert_eq!(candidate_ids(entry), vec!["42"]);

    let row = repo_row(&database, &repo_id).await;
    assert_eq!(row.provider, "local");
    assert_eq!(row.external_repo_id, None);
    assert_eq!(row.updated_at, T2);
    assert_eq!(row.removed_at, None);
    assert_eq!(count(&database, "github_repos").await, 1);
    assert_eq!(count(&database, "project_repos").await, 1);
    assert_eq!(project_updated_at(&database, "p1").await, T2);

    // Repeated unlink is an idempotent no-op (timestamps untouched, no rows removed).
    let view = unlink_project_repo_github_repo(&database, "p1", &repo_id, T3)
        .await
        .unwrap();
    assert_eq!(
        match_for(&view.matches, &repo_id).state,
        ProjectRepoGithubMatchState::Candidates
    );
    assert_eq!(repo_row(&database, &repo_id).await.updated_at, T2);
    assert_eq!(project_updated_at(&database, "p1").await, T2);
    assert_eq!(count(&database, "project_repos").await, 1);
    assert_eq!(count(&database, "github_repos").await, 1);

    // Re-link restores the confirmation without creating any new row.
    let view = link_project_repo_github_repo(&database, "p1", &repo_id, "42", T4)
        .await
        .unwrap();
    assert_eq!(
        match_for(&view.matches, &repo_id).state,
        ProjectRepoGithubMatchState::Confirmed
    );
    assert_eq!(count(&database, "project_repos").await, 1);
    assert_eq!(count(&database, "github_repos").await, 1);

    // Repeating confirm on an active row keeps the existing link.
    let normalized = normalize_remote_locator("https://github.com/acme/widget.git").unwrap();
    let repeated = ProjectRepository::new(database.pool())
        .confirm_repo(
            "p1",
            normalized.kind,
            "https://github.com/acme/widget.git",
            &normalized.locator,
            T5,
        )
        .await
        .unwrap()
        .expect("project exists");
    assert!(!repeated.created);
    assert_eq!(repeated.repo.id, repo_id);
    assert_eq!(repeated.repo.provider, "github");
    assert_eq!(repeated.repo.external_repo_id.as_deref(), Some("42"));

    // Soft-removing a linked association keeps its link fields on the retained history row
    // and never deletes the GitHubRepo snapshot.
    let removed = ProjectRepository::new(database.pool())
        .remove_repo("p1", &repo_id, T6)
        .await
        .unwrap();
    assert_eq!(removed, RemoveRepoResult::Removed);
    let row = repo_row(&database, &repo_id).await;
    assert_eq!(row.removed_at, Some(T6));
    assert_eq!(row.provider, "github");
    assert_eq!(row.external_repo_id.as_deref(), Some("42"));
    assert_eq!(count(&database, "github_repos").await, 1);
    assert!(list_project_repo_github_matches(&database, "p1")
        .await
        .unwrap()
        .is_empty());

    // Reviving the soft-removed row is a fresh explicit confirmation: the old link is not
    // silently restored.
    let revived = ProjectRepository::new(database.pool())
        .confirm_repo(
            "p1",
            normalized.kind,
            "https://github.com/acme/widget.git",
            &normalized.locator,
            T7,
        )
        .await
        .unwrap()
        .expect("project exists");
    assert!(revived.created);
    assert_eq!(revived.repo.id, repo_id);
    assert_eq!(revived.repo.provider, "local");
    assert_eq!(revived.repo.external_repo_id, None);
    assert_eq!(count(&database, "project_repos").await, 1);
    assert_eq!(count(&database, "github_repos").await, 1);

    // After a GitHub rename the locator no longer matches: explicit link still works, and
    // unlink lands on UNLINKED with no candidates.
    sqlx::query(
        "UPDATE github_repos \
         SET owner_login = 'Acme', name = 'Elsewhere', full_name = 'Acme/Elsewhere', \
             html_url = 'https://github.com/Acme/Elsewhere' \
         WHERE repository_id = '42'",
    )
    .execute(database.pool())
    .await
    .unwrap();
    let view = link_project_repo_github_repo(&database, "p1", &repo_id, "42", T9)
        .await
        .unwrap();
    assert_eq!(
        match_for(&view.matches, &repo_id).state,
        ProjectRepoGithubMatchState::Confirmed
    );
    assert!(match_for(&view.matches, &repo_id).candidates.is_empty());
    let view = unlink_project_repo_github_repo(&database, "p1", &repo_id, T10)
        .await
        .unwrap();
    let entry = match_for(&view.matches, &repo_id);
    assert_eq!(entry.state, ProjectRepoGithubMatchState::Unlinked);
    assert_eq!(entry.linked_repo, None);
    assert!(entry.candidates.is_empty());
    assert_eq!(count(&database, "github_repos").await, 1);
    assert_eq!(count(&database, "project_repos").await, 1);

    // Removing a ProjectRepo via the 0005 API never deletes the synced GitHubRepo row and
    // keeps the retained ProjectRepo history row.
    link_project_repo_github_repo(&database, "p1", &repo_id, "42", T11)
        .await
        .unwrap();
    let project_after_removal = projects::remove_project_repo(&database, "p1", &repo_id, T12)
        .await
        .unwrap();
    assert!(project_after_removal
        .repos
        .iter()
        .all(|repo| repo.id != repo_id));
    assert_eq!(count(&database, "github_repos").await, 1);
    let row = repo_row(&database, &repo_id).await;
    assert_eq!(row.removed_at, Some(T12));
    assert_eq!(row.provider, "github");
    assert_eq!(row.external_repo_id.as_deref(), Some("42"));
}

// ---------------------------------------------------------------------------
// 7. Listing is read-only and reports the correct state
// ---------------------------------------------------------------------------

#[tokio::test]
async fn list_view_does_not_mutate_and_reports_state() {
    let (_dir, database) = open_db().await;
    insert_project(&database, "p1", "One", T0).await;
    insert_github_repo(&database, "42", "Acme", "Widget", T0 + 9).await;
    let candidate_repo = confirm_repo_fixture(
        &database,
        "p1",
        "https://github.com/acme/widget.git",
        T0 + 1,
    )
    .await;
    let lonely_repo = confirm_repo_fixture(
        &database,
        "p1",
        "https://github.com/acme/nothing.git",
        T0 + 2,
    )
    .await;

    let before = table_fingerprint(&database).await;
    let first = list_project_repo_github_matches(&database, "p1")
        .await
        .unwrap();
    let second = list_project_repo_github_matches(&database, "p1")
        .await
        .unwrap();
    assert_eq!(first, second);
    assert_eq!(table_fingerprint(&database).await, before);

    assert_eq!(first.len(), 2);
    let candidate_match = match_for(&first, &candidate_repo);
    assert_eq!(
        candidate_match.state,
        ProjectRepoGithubMatchState::Candidates
    );
    assert_eq!(candidate_match.linked_repo, None);
    assert_eq!(candidate_ids(candidate_match), vec!["42"]);
    let lonely_match = match_for(&first, &lonely_repo);
    assert_eq!(lonely_match.state, ProjectRepoGithubMatchState::Unlinked);
    assert_eq!(lonely_match.linked_repo, None);
    assert!(lonely_match.candidates.is_empty());

    let view = link_project_repo_github_repo(&database, "p1", &candidate_repo, "42", T1)
        .await
        .unwrap();
    assert_eq!(view.project.id, "p1");
    assert_eq!(view.project.repos.len(), 2);
    let db_rows = sqlx::query(
        "SELECT id, provider, external_repo_id FROM project_repos \
         WHERE project_id = ? ORDER BY id",
    )
    .bind("p1")
    .fetch_all(database.pool())
    .await
    .unwrap();
    for repo in &view.project.repos {
        let db_row = db_rows
            .iter()
            .find(|row| row.try_get::<String, _>("id").unwrap() == repo.id)
            .expect("DB row for every view repo");
        assert_eq!(
            db_row.try_get::<String, _>("provider").unwrap(),
            repo.provider
        );
        assert_eq!(
            db_row
                .try_get::<Option<String>, _>("external_repo_id")
                .unwrap(),
            repo.external_repo_id
        );
    }
    let stored_candidate = view
        .project
        .repos
        .iter()
        .find(|repo| repo.id == candidate_repo)
        .unwrap();
    assert_eq!(stored_candidate.provider, "github");
    assert_eq!(stored_candidate.external_repo_id.as_deref(), Some("42"));
    let stored_lonely = view
        .project
        .repos
        .iter()
        .find(|repo| repo.id == lonely_repo)
        .unwrap();
    assert_eq!(stored_lonely.provider, "local");
    assert_eq!(stored_lonely.external_repo_id, None);
    let confirmed = match_for(&view.matches, &candidate_repo);
    assert_eq!(confirmed.state, ProjectRepoGithubMatchState::Confirmed);
    assert_eq!(
        confirmed.linked_repo.as_ref().unwrap().last_confirmed_at,
        T0 + 9
    );
    assert_eq!(
        match_for(&view.matches, &lonely_repo).state,
        ProjectRepoGithubMatchState::Unlinked
    );

    // Listing after confirmation reports CONFIRMED and still mutates nothing.
    let confirmed_before = table_fingerprint(&database).await;
    let after = list_project_repo_github_matches(&database, "p1")
        .await
        .unwrap();
    assert_eq!(after, view.matches);
    assert_eq!(table_fingerprint(&database).await, confirmed_before);
}

// ---------------------------------------------------------------------------
// 8. Serialization contract (camelCase / SCREAMING_SNAKE_CASE)
// ---------------------------------------------------------------------------

#[tokio::test]
async fn serialization_uses_camel_case_contract() {
    let (_dir, database) = open_db().await;
    insert_project(&database, "p1", "One", T0).await;
    insert_github_repo(&database, "42", "Acme", "Widget", T0 + 3).await;
    let repo_id = confirm_repo_fixture(
        &database,
        "p1",
        "https://github.com/acme/widget.git",
        T0 + 1,
    )
    .await;

    assert_eq!(
        serde_json::to_value(ProjectRepoGithubMatchState::Unlinked).unwrap(),
        "UNLINKED"
    );
    assert_eq!(
        serde_json::to_value(ProjectRepoGithubMatchState::Candidates).unwrap(),
        "CANDIDATES"
    );
    assert_eq!(
        serde_json::to_value(ProjectRepoGithubMatchState::Confirmed).unwrap(),
        "CONFIRMED"
    );

    let matches = list_project_repo_github_matches(&database, "p1")
        .await
        .unwrap();
    let value = serde_json::to_value(&matches[0]).unwrap();
    assert_eq!(value["projectRepoId"], repo_id);
    assert_eq!(value["state"], "CANDIDATES");
    assert!(value["linkedRepo"].is_null());
    let candidate = &value["candidates"][0];
    assert_eq!(candidate["repositoryId"], "42");
    assert_eq!(candidate["ownerLogin"], "Acme");
    assert_eq!(candidate["name"], "Widget");
    assert_eq!(candidate["fullName"], "Acme/Widget");
    assert_eq!(candidate["htmlUrl"], "https://github.com/Acme/Widget");
    assert_eq!(candidate["private"], false);
    assert_eq!(candidate["archived"], false);
    assert_eq!(candidate["lastConfirmedAt"], T0 + 3);
    assert!(candidate.get("repository_id").is_none());

    let view = link_project_repo_github_repo(&database, "p1", &repo_id, "42", T1)
        .await
        .unwrap();
    let value = serde_json::to_value(&view).unwrap();
    assert_eq!(value["project"]["id"], "p1");
    assert_eq!(value["matches"][0]["state"], "CONFIRMED");
    assert_eq!(value["matches"][0]["linkedRepo"]["repositoryId"], "42");
    assert_eq!(value["matches"][0]["linkedRepo"]["lastConfirmedAt"], T0 + 3);
    let repo = &value["project"]["repos"][0];
    assert_eq!(repo["provider"], "github");
    assert_eq!(repo["externalRepoId"], "42");
}

// ---------------------------------------------------------------------------
// Extra: abnormal dangling external id is unconfirmed, never fabricated
// ---------------------------------------------------------------------------

#[tokio::test]
async fn dangling_external_id_is_treated_as_unconfirmed_and_candidates_still_apply() {
    let (_dir, database) = open_db().await;
    insert_project(&database, "p1", "One", T0).await;
    insert_github_repo(&database, "42", "Acme", "Widget", T0).await;
    let repo_id =
        confirm_repo_fixture(&database, "p1", "https://github.com/acme/widget.git", T0).await;
    link_project_repo_github_repo(&database, "p1", &repo_id, "42", T1)
        .await
        .unwrap();

    // Simulate abnormal data: provider still 'github' but the external id has no synced row.
    sqlx::query("UPDATE project_repos SET external_repo_id = 'ghost' WHERE id = ?")
        .bind(&repo_id)
        .execute(database.pool())
        .await
        .unwrap();

    let matches = list_project_repo_github_matches(&database, "p1")
        .await
        .unwrap();
    let entry = &matches[0];
    assert_eq!(entry.linked_repo, None);
    assert_eq!(entry.state, ProjectRepoGithubMatchState::Candidates);
    assert_eq!(candidate_ids(entry), vec!["42"]);

    // And a dangling id with no URL candidate is simply UNLINKED.
    sqlx::query(
        "UPDATE project_repos SET normalized_repo_url = 'github.com/acme/other' WHERE id = ?",
    )
    .bind(&repo_id)
    .execute(database.pool())
    .await
    .unwrap();
    let matches = list_project_repo_github_matches(&database, "p1")
        .await
        .unwrap();
    assert_eq!(matches[0].linked_repo, None);
    assert_eq!(matches[0].state, ProjectRepoGithubMatchState::Unlinked);
    assert!(matches[0].candidates.is_empty());
}

// ---------------------------------------------------------------------------
// Extra: repository outcomes are explicit and idempotent
// ---------------------------------------------------------------------------

#[tokio::test]
async fn repository_link_outcomes_are_updated_unchanged_and_not_found() {
    let (_dir, database) = open_db().await;
    insert_project(&database, "p1", "One", T0).await;
    insert_github_repo(&database, "42", "Acme", "Widget", T0).await;
    insert_github_repo(&database, "43", "Acme", "Other", T0).await;
    insert_project(&database, "p2", "Two", T0).await;
    let repo_id =
        confirm_repo_fixture(&database, "p1", "https://github.com/acme/widget.git", T0).await;

    let repository = ProjectRepository::new(database.pool());
    assert_eq!(
        repository
            .set_repo_github_link("p1", "missing", "42", T1)
            .await
            .unwrap(),
        RepoGithubLinkOutcome::NotFound
    );
    assert_eq!(
        repository
            .set_repo_github_link("p2", &repo_id, "42", T1)
            .await
            .unwrap(),
        RepoGithubLinkOutcome::NotFound
    );
    assert_eq!(
        repository
            .clear_repo_github_link("p1", "missing", T1)
            .await
            .unwrap(),
        RepoGithubLinkOutcome::NotFound
    );
    assert_eq!(
        repository
            .clear_repo_github_link("p2", &repo_id, T1)
            .await
            .unwrap(),
        RepoGithubLinkOutcome::NotFound
    );

    // Clearing an unlinked row is a no-op that does not move timestamps.
    assert_eq!(
        repository
            .clear_repo_github_link("p1", &repo_id, T1)
            .await
            .unwrap(),
        RepoGithubLinkOutcome::Unchanged
    );
    assert_eq!(repo_row(&database, &repo_id).await.updated_at, T0);
    assert_eq!(project_updated_at(&database, "p1").await, T0);

    assert_eq!(
        repository
            .set_repo_github_link("p1", &repo_id, "42", T2)
            .await
            .unwrap(),
        RepoGithubLinkOutcome::Updated
    );
    assert_eq!(
        repository
            .set_repo_github_link("p1", &repo_id, "42", T3)
            .await
            .unwrap(),
        RepoGithubLinkOutcome::Unchanged
    );
    assert_eq!(repo_row(&database, &repo_id).await.updated_at, T2);
    assert_eq!(project_updated_at(&database, "p1").await, T2);

    // Changing target is an updated in-place replacement (single value).
    assert_eq!(
        repository
            .set_repo_github_link("p1", &repo_id, "43", T4)
            .await
            .unwrap(),
        RepoGithubLinkOutcome::Updated
    );
    assert_eq!(
        repo_row(&database, &repo_id)
            .await
            .external_repo_id
            .as_deref(),
        Some("43")
    );
    assert_eq!(repo_row(&database, &repo_id).await.updated_at, T4);

    assert_eq!(
        repository
            .clear_repo_github_link("p1", &repo_id, T5)
            .await
            .unwrap(),
        RepoGithubLinkOutcome::Updated
    );
    let row = repo_row(&database, &repo_id).await;
    assert_eq!(row.provider, "local");
    assert_eq!(row.external_repo_id, None);
    assert_eq!(row.updated_at, T5);
    assert_eq!(project_updated_at(&database, "p1").await, T5);
    // Clearing again is unchanged and leaves timestamps at T5.
    assert_eq!(
        repository
            .clear_repo_github_link("p1", &repo_id, T6)
            .await
            .unwrap(),
        RepoGithubLinkOutcome::Unchanged
    );
    assert_eq!(repo_row(&database, &repo_id).await.updated_at, T5);
    assert_eq!(project_updated_at(&database, "p1").await, T5);
}
