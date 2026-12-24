use std::fs;
use std::path::Path;
use std::process::Command;

use devdesk_lib::agent_projects::{
    assign_session_project, canonical_working_directory, reconcile_auto_associations,
    AgentProjectAssociation, AgentProjectBasis,
};
use devdesk_lib::agents::list_agents;
use devdesk_lib::database::{initialize_database, Database};
use devdesk_lib::git::{canonical_fs_path, canonical_path_hash};
use devdesk_lib::project_grouping::merge_projects;
use tempfile::tempdir;

async fn insert_project(database: &Database, id: &str, name: &str) {
    sqlx::query(
        "INSERT INTO projects (id, name, description, status, created_at, updated_at) \
         VALUES (?, ?, NULL, 'ACTIVE', 1, 1)",
    )
    .bind(id)
    .bind(name)
    .execute(database.pool())
    .await
    .unwrap();
}

async fn insert_path(database: &Database, path_id: &str, project_id: &str, root: &Path) {
    let canonical = canonical_fs_path(root).unwrap();
    let root_text = canonical.to_string_lossy().into_owned();
    let hash = canonical_path_hash(&canonical);
    sqlx::query(
        "INSERT INTO project_paths \
         (id, project_id, root_path, canonical_path_hash, is_primary, availability_state, \
          created_at, path_kind, removed_at) \
         VALUES (?, ?, ?, ?, 1, 'AVAILABLE', 1, 'GIT', NULL)",
    )
    .bind(path_id)
    .bind(project_id)
    .bind(root_text)
    .bind(hash)
    .execute(database.pool())
    .await
    .unwrap();
}

async fn insert_session(
    database: &Database,
    id: &str,
    working_directory: Option<&Path>,
    canonical: Option<&str>,
) {
    let external = format!("external-{id}");
    let raw = working_directory.map(|path| path.to_string_lossy().into_owned());
    sqlx::query(
        "INSERT INTO agent_sessions \
         (id, provider_id, external_session_id, project_id, title, working_directory, \
          working_directory_canonical, source_reference, status, started_at, ended_at, \
          last_activity_at, collected_at, created_at, updated_at) \
         VALUES (?, 'codex', ?, NULL, NULL, ?, ?, NULL, 'UNKNOWN', 10, NULL, NULL, 10, 10, 10)",
    )
    .bind(id)
    .bind(external)
    .bind(raw)
    .bind(canonical)
    .execute(database.pool())
    .await
    .unwrap();
}

async fn session_view(database: &Database, id: &str) -> devdesk_lib::agents::AgentSessionView {
    let providers = list_agents(database, 100).await.unwrap();
    providers
        .into_iter()
        .flat_map(|provider| provider.sessions)
        .find(|session| session.id == id)
        .unwrap()
}

#[tokio::test]
async fn exact_and_unique_ancestor_paths_auto_associate_but_unknown_or_missing_stays_unlinked() {
    let app_data = tempdir().unwrap();
    let database = initialize_database(app_data.path()).await.unwrap();
    let workspace = tempdir().unwrap();
    let root_a = workspace.path().join("app-a");
    let nested = root_a.join("packages").join("api");
    fs::create_dir_all(&nested).unwrap();
    let unrelated = workspace.path().join("outside");
    fs::create_dir_all(&unrelated).unwrap();

    insert_project(&database, "project-a", "Alpha").await;
    insert_path(&database, "path-a", "project-a", &root_a).await;
    let canonical_nested = canonical_working_directory(nested.to_str()).unwrap();
    insert_session(&database, "s-exact", Some(&root_a), None).await;
    insert_session(&database, "s-ancestor", Some(&nested), None).await;
    insert_session(&database, "s-outside", Some(&unrelated), None).await;
    insert_session(&database, "s-missing", Some(&root_a.join("gone")), None).await;

    let providers = list_agents(&database, 100).await.unwrap();
    let sessions: Vec<_> = providers
        .into_iter()
        .flat_map(|provider| provider.sessions)
        .collect();
    let by_id = |id: &str| sessions.iter().find(|session| session.id == id).unwrap();
    assert_eq!(by_id("s-exact").project_id.as_deref(), Some("project-a"));
    assert_eq!(
        by_id("s-exact").project_association,
        AgentProjectAssociation::Auto
    );
    assert_eq!(by_id("s-exact").project.as_ref().unwrap().name, "Alpha");
    assert_eq!(by_id("s-ancestor").project_id.as_deref(), Some("project-a"));
    assert_eq!(
        by_id("s-outside").project_association,
        AgentProjectAssociation::Unassociated
    );
    assert_eq!(
        by_id("s-missing").project_association,
        AgentProjectAssociation::Unassociated
    );
    let stored_canonical: Option<String> = sqlx::query_scalar(
        "SELECT working_directory_canonical FROM agent_sessions WHERE id = 's-ancestor'",
    )
    .fetch_one(database.pool())
    .await
    .unwrap();
    assert_eq!(stored_canonical.as_deref(), Some(canonical_nested.as_str()));
    let activity: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM activity_events")
        .fetch_one(database.pool())
        .await
        .unwrap();
    assert_eq!(activity, 0);
}

#[tokio::test]
async fn shared_root_is_a_candidate_and_user_can_confirm_change_or_keep_unlinked() {
    let app_data = tempdir().unwrap();
    let database = initialize_database(app_data.path()).await.unwrap();
    let workspace = tempdir().unwrap();
    let shared = workspace.path().join("shared");
    fs::create_dir_all(&shared).unwrap();
    insert_project(&database, "p1", "Alpha").await;
    insert_project(&database, "p2", "Beta").await;
    insert_path(&database, "path-1", "p1", &shared).await;
    insert_path(&database, "path-2", "p2", &shared).await;
    insert_session(&database, "s1", Some(&shared), None).await;

    let before = session_view(&database, "s1").await;
    assert_eq!(
        before.project_association,
        AgentProjectAssociation::Candidate
    );
    assert_eq!(before.project_id, None);
    assert_eq!(
        before
            .candidate_projects
            .iter()
            .map(|candidate| candidate.id.as_str())
            .collect::<Vec<_>>(),
        vec!["p1", "p2"]
    );
    // Two Projects explicitly share the same root: the evidence is an exact path
    // match, reported per candidate together with the matched path.
    assert!(before
        .candidate_projects
        .iter()
        .all(|candidate| candidate.basis == AgentProjectBasis::PathRoot));
    assert!(before
        .candidate_projects
        .iter()
        .all(|candidate| candidate.matched_path.is_some()));
    let stored: Option<String> =
        sqlx::query_scalar("SELECT project_id FROM agent_sessions WHERE id = 's1'")
            .fetch_one(database.pool())
            .await
            .unwrap();
    assert_eq!(stored, None, "candidate must never be persisted as a fact");

    assign_session_project(&database, "s1", Some("p2"), 101)
        .await
        .unwrap();
    let confirmed = session_view(&database, "s1").await;
    assert_eq!(confirmed.project_association, AgentProjectAssociation::User);
    assert_eq!(confirmed.project_id.as_deref(), Some("p2"));
    assert!(confirmed.candidate_projects.is_empty());

    assign_session_project(&database, "s1", Some("p1"), 102)
        .await
        .unwrap();
    let changed = session_view(&database, "s1").await;
    assert_eq!(changed.project_association, AgentProjectAssociation::User);
    assert_eq!(changed.project_id.as_deref(), Some("p1"));

    assign_session_project(&database, "s1", None, 103)
        .await
        .unwrap();
    let unlinked = session_view(&database, "s1").await;
    assert_eq!(
        unlinked.project_association,
        AgentProjectAssociation::Unassociated
    );
    assert_eq!(unlinked.project_id, None);
    assert!(unlinked.candidate_projects.is_empty());

    sqlx::query("UPDATE projects SET status = 'ARCHIVED' WHERE id = 'p1'")
        .execute(database.pool())
        .await
        .unwrap();
    let error = assign_session_project(&database, "s1", Some("p1"), 104)
        .await
        .unwrap_err();
    assert_eq!(error.code, "project-not-active");
    let missing = assign_session_project(&database, "nope", Some("p2"), 104)
        .await
        .unwrap_err();
    assert_eq!(missing.code, "agent-session-not-found");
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

#[tokio::test]
async fn canonical_link_and_case_resolution_matches_the_same_project() {
    let app_data = tempdir().unwrap();
    let database = initialize_database(app_data.path()).await.unwrap();
    let workspace = tempdir().unwrap();
    let target = workspace.path().join("RealProject");
    fs::create_dir_all(&target).unwrap();
    let link = workspace.path().join("linked-project");
    assert!(create_directory_link(&link, &target));
    let canonical = canonical_fs_path(&target)
        .unwrap()
        .to_string_lossy()
        .into_owned();
    assert_eq!(
        canonical_working_directory(link.to_str()).as_deref(),
        Some(canonical.as_str())
    );
    insert_project(&database, "p1", "Linked Project").await;
    insert_path(&database, "path-1", "p1", &target).await;
    insert_session(&database, "s-link", Some(&link), None).await;
    let view = session_view(&database, "s-link").await;
    assert_eq!(view.project_association, AgentProjectAssociation::Auto);
    assert_eq!(view.project_id.as_deref(), Some("p1"));
}

#[tokio::test]
async fn user_decision_is_never_overwritten_by_automatic_reconciliation() {
    let app_data = tempdir().unwrap();
    let database = initialize_database(app_data.path()).await.unwrap();
    let workspace = tempdir().unwrap();
    let path_a = workspace.path().join("alpha");
    let path_b = workspace.path().join("beta");
    fs::create_dir_all(&path_a).unwrap();
    fs::create_dir_all(&path_b).unwrap();
    insert_project(&database, "p1", "Alpha").await;
    insert_project(&database, "p2", "Beta").await;
    insert_path(&database, "path-1", "p1", &path_a).await;
    insert_path(&database, "path-2", "p2", &path_b).await;

    // The working directory belongs to p1, but the user explicitly chose p2.
    insert_session(&database, "s-user", Some(&path_a), None).await;
    assign_session_project(&database, "s-user", Some("p2"), 10)
        .await
        .unwrap();
    // The user also explicitly kept another session unlinked.
    insert_session(&database, "s-keep", Some(&path_a), None).await;
    assign_session_project(&database, "s-keep", None, 11)
        .await
        .unwrap();

    reconcile_auto_associations(database.pool(), 20)
        .await
        .unwrap();

    let user = session_view(&database, "s-user").await;
    assert_eq!(user.project_id.as_deref(), Some("p2"));
    assert_eq!(user.project_association, AgentProjectAssociation::User);
    let kept = session_view(&database, "s-keep").await;
    assert_eq!(kept.project_id, None);
    assert_eq!(
        kept.project_association,
        AgentProjectAssociation::Unassociated
    );
    assert!(
        kept.candidate_projects.is_empty(),
        "an explicit keep-unlinked decision must not resurface as a candidate"
    );
}

#[tokio::test]
async fn archived_project_keeps_its_link_and_merge_moves_auto_and_user_sessions_to_keeper() {
    let app_data = tempdir().unwrap();
    let database = initialize_database(app_data.path()).await.unwrap();
    let workspace = tempdir().unwrap();
    let root_x = workspace.path().join("x");
    let root_y = workspace.path().join("y");
    let root_other = workspace.path().join("other");
    fs::create_dir_all(&root_x).unwrap();
    fs::create_dir_all(&root_y).unwrap();
    fs::create_dir_all(&root_other).unwrap();
    insert_project(&database, "x", "X").await;
    insert_project(&database, "y", "Y").await;
    insert_project(&database, "other", "Other").await;
    insert_path(&database, "path-x", "x", &root_x).await;
    insert_path(&database, "path-y", "y", &root_y).await;
    insert_path(&database, "path-other", "other", &root_other).await;
    insert_session(&database, "s-auto", Some(&root_x), None).await;
    insert_session(&database, "s-user", Some(&root_other), None).await;
    assign_session_project(&database, "s-user", Some("x"), 20)
        .await
        .unwrap();
    assert_eq!(
        session_view(&database, "s-auto")
            .await
            .project_id
            .as_deref(),
        Some("x")
    );
    assert_eq!(
        session_view(&database, "s-user").await.project_association,
        AgentProjectAssociation::User
    );

    sqlx::query("UPDATE projects SET status = 'ARCHIVED' WHERE id = 'x'")
        .execute(database.pool())
        .await
        .unwrap();
    reconcile_auto_associations(database.pool(), 30)
        .await
        .unwrap();
    let archived = session_view(&database, "s-auto").await;
    assert_eq!(archived.project_id.as_deref(), Some("x"));
    assert_eq!(
        archived.project.as_ref().unwrap().status,
        devdesk_lib::domain::ProjectStatus::Archived
    );

    sqlx::query("UPDATE projects SET status = 'ACTIVE' WHERE id = 'x'")
        .execute(database.pool())
        .await
        .unwrap();
    merge_projects(&database, "x", "y", 40).await.unwrap();
    assert_eq!(
        session_view(&database, "s-auto")
            .await
            .project_id
            .as_deref(),
        Some("y")
    );
    let merged_user = session_view(&database, "s-user").await;
    assert_eq!(merged_user.project_id.as_deref(), Some("y"));
    assert_eq!(
        merged_user.project_association,
        AgentProjectAssociation::User
    );
    let total: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_sessions")
        .fetch_one(database.pool())
        .await
        .unwrap();
    assert_eq!(total, 2, "merge never deletes AgentSessions");
}

fn git_ok(dir: &Path, args: &[&str]) {
    let output = Command::new("git")
        .args(args)
        .current_dir(dir)
        .output()
        .expect("git runs");
    assert!(
        output.status.success(),
        "git {:?} failed: {}",
        args,
        String::from_utf8_lossy(&output.stderr)
    );
}

#[tokio::test]
async fn worktrees_stay_independent_and_shared_common_dir_only_offers_candidates() {
    let app_data = tempdir().unwrap();
    let database = initialize_database(app_data.path()).await.unwrap();
    let workspace = tempdir().unwrap();
    let repo = workspace.path().join("repo");
    fs::create_dir_all(&repo).unwrap();
    git_ok(&repo, &["init"]);
    git_ok(&repo, &["config", "user.email", "qa@example.invalid"]);
    git_ok(&repo, &["config", "user.name", "QA"]);
    git_ok(&repo, &["commit", "--allow-empty", "-m", "init"]);
    let wt1 = workspace.path().join("wt-one");
    let wt2 = workspace.path().join("wt-two");
    git_ok(
        &repo,
        &["worktree", "add", wt1.to_str().unwrap(), "-b", "wt-one"],
    );
    git_ok(
        &repo,
        &["worktree", "add", wt2.to_str().unwrap(), "-b", "wt-two"],
    );

    insert_project(&database, "main", "Main").await;
    insert_project(&database, "linked", "Linked").await;
    insert_path(&database, "path-main", "main", &repo).await;
    insert_path(&database, "path-wt1", "linked", &wt1).await;
    insert_session(&database, "s-main", Some(&repo), None).await;
    insert_session(&database, "s-wt1", Some(&wt1), None).await;
    insert_session(&database, "s-wt2", Some(&wt2), None).await;

    let providers = list_agents(&database, 100).await.unwrap();
    let sessions: Vec<_> = providers
        .into_iter()
        .flat_map(|provider| provider.sessions)
        .collect();
    let get = |id: &str| sessions.iter().find(|session| session.id == id).unwrap();
    assert_eq!(get("s-main").project_id.as_deref(), Some("main"));
    assert_eq!(
        get("s-main").project_association,
        AgentProjectAssociation::Auto
    );
    assert_eq!(get("s-wt1").project_id.as_deref(), Some("linked"));
    assert_eq!(
        get("s-wt1").project_association,
        AgentProjectAssociation::Auto
    );
    assert_eq!(get("s-wt2").project_id, None);
    assert_eq!(
        get("s-wt2").project_association,
        AgentProjectAssociation::Candidate
    );
    assert_eq!(
        get("s-wt2")
            .candidate_projects
            .iter()
            .map(|candidate| candidate.id.as_str())
            .collect::<Vec<_>>(),
        vec!["linked", "main"]
    );
    // The sibling worktree is only reachable through the shared Git common dir,
    // so every candidate here is weak evidence and never auto-links.
    assert!(get("s-wt2")
        .candidate_projects
        .iter()
        .all(|candidate| candidate.basis == AgentProjectBasis::GitCommon));
    assert!(get("s-wt2")
        .candidate_projects
        .iter()
        .all(|candidate| candidate.matched_path.is_some()));
}
