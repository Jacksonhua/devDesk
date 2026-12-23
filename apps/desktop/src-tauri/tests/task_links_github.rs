use devdesk_lib::activity::list_visible_activity_events;
use devdesk_lib::database::{initialize_database, Database};
use devdesk_lib::domain::ProjectStatus;
use devdesk_lib::task_links::{
    create_task_link, github_task_link_target_id, list_task_links, unlink_task_link,
    TaskLinkAvailability,
};
use devdesk_lib::tasks;
use tempfile::tempdir;

async fn open() -> (tempfile::TempDir, Database) {
    let dir = tempdir().unwrap();
    let database = initialize_database(dir.path()).await.unwrap();
    (dir, database)
}

async fn insert_project(database: &Database, id: &str, name: &str, status: &str) {
    sqlx::query(
        "INSERT INTO projects (id, name, description, status, created_at, updated_at) \
         VALUES (?, ?, NULL, ?, 1, 1)",
    )
    .bind(id)
    .bind(name)
    .bind(status)
    .execute(database.pool())
    .await
    .unwrap();
}

async fn insert_github_repo(database: &Database, id: &str, full_name: &str) {
    let (owner, name) = full_name.split_once('/').unwrap();
    sqlx::query(
        "INSERT INTO github_repos \
         (repository_id, installation_id, owner_login, name, full_name, html_url, private, \
          fork, archived, visibility, default_branch, source_created_at, source_updated_at, \
          source_pushed_at, etag, first_seen_at, last_synced_at, last_confirmed_at) \
         VALUES (?, 'installation-1', ?, ?, ?, ?, 0, 0, 0, 'public', 'main', 1, 1, 1, NULL, \
                 10000, 10000, 10000)",
    )
    .bind(id)
    .bind(owner)
    .bind(name)
    .bind(full_name)
    .bind(format!("https://github.com/{full_name}"))
    .execute(database.pool())
    .await
    .unwrap();
}

async fn insert_pr(
    database: &Database,
    repository_id: &str,
    pull_request_id: &str,
    number: i64,
    title: &str,
    state: &str,
) {
    sqlx::query(
        "INSERT INTO github_pull_requests \
         (repository_id, pull_request_id, number, title, state, html_url, author_login, draft, \
          source_created_at, source_updated_at, merged_at, closed_at, first_seen_at, \
          last_synced_at, last_confirmed_at, last_confirmed_sync_id, missing_at) \
         VALUES (?, ?, ?, ?, ?, ?, 'octocat', 0, 1, 1, NULL, NULL, 10000, 10000, 10000, \
                 'sync-pr', NULL)",
    )
    .bind(repository_id)
    .bind(pull_request_id)
    .bind(number)
    .bind(title)
    .bind(state)
    .bind(format!("https://github.com/acme/alpha/pull/{number}"))
    .execute(database.pool())
    .await
    .unwrap();
}

async fn insert_issue(
    database: &Database,
    repository_id: &str,
    issue_id: &str,
    number: i64,
    title: &str,
) {
    sqlx::query(
        "INSERT INTO github_issues \
         (repository_id, issue_id, number, title, state, html_url, author_login, \
          source_created_at, source_updated_at, closed_at, first_seen_at, last_synced_at, \
          last_confirmed_at, last_confirmed_sync_id, missing_at) \
         VALUES (?, ?, ?, ?, 'OPEN', ?, 'octocat', 1, 1, NULL, 10000, 10000, 10000, \
                 'sync-issue', NULL)",
    )
    .bind(repository_id)
    .bind(issue_id)
    .bind(number)
    .bind(title)
    .bind(format!("https://github.com/acme/alpha/issues/{number}"))
    .execute(database.pool())
    .await
    .unwrap();
}

async fn link_project_repo(database: &Database, id: &str, project_id: &str, repository_id: &str) {
    sqlx::query(
        "INSERT INTO project_repos \
         (id, project_id, provider, external_repo_id, locator_kind, repo_url, \
          normalized_repo_url, created_at, updated_at, removed_at) \
         VALUES (?, ?, 'github', ?, 'NETWORK', ?, ?, 10000, 10000, NULL)",
    )
    .bind(id)
    .bind(project_id)
    .bind(repository_id)
    .bind(format!("https://github.com/repo-{repository_id}"))
    .bind(format!("github.com/repo-{repository_id}"))
    .execute(database.pool())
    .await
    .unwrap();
}

async fn seed_github_source(database: &Database) {
    sqlx::query(
        "INSERT INTO sources \
         (id, source_type, provider_key, display_name, enabled, health, config_json, \
          refresh_ttl_ms, created_at, updated_at) \
         VALUES ('github', 'GITHUB', NULL, 'GitHub', 1, 'AVAILABLE', '{}', 300000, 0, 0)",
    )
    .execute(database.pool())
    .await
    .unwrap();
    seed_sync(
        database,
        "sync-pr",
        10_000,
        "SUCCEEDED",
        "github_prs:1001:page:1",
    )
    .await;
    seed_sync(
        database,
        "sync-issue",
        10_000,
        "SUCCEEDED",
        "github_issues:1001:page:1",
    )
    .await;
}

async fn seed_sync(database: &Database, id: &str, finished_at: i64, result: &str, scope_key: &str) {
    sqlx::query(
        "INSERT INTO source_sync_records \
         (id, source_id, started_at, finished_at, result, error_code, error_message) \
         VALUES (?, 'github', ?, ?, ?, NULL, NULL)",
    )
    .bind(id)
    .bind(finished_at)
    .bind(finished_at)
    .bind(result)
    .execute(database.pool())
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO source_sync_coverage \
         (id, sync_id, position, scope_key, scope_label, refreshed, confirmed_at, \
          reason_code, reason_message) \
         VALUES (?, ?, 0, ?, 'GitHub targets', ?, ?, NULL, NULL)",
    )
    .bind(format!("coverage-{id}"))
    .bind(id)
    .bind(scope_key)
    .bind(if result == "SUCCEEDED" { 1 } else { 0 })
    .bind((result == "SUCCEEDED").then_some(finished_at))
    .execute(database.pool())
    .await
    .unwrap();
}

async fn set_github_source(database: &Database, enabled: bool, health: &str) {
    sqlx::query(
        "UPDATE sources SET enabled = ?, health = ?, health_reason_code = NULL, \
         health_reason_message = NULL, health_checked_at = 10000 WHERE id = 'github'",
    )
    .bind(enabled)
    .bind(health)
    .execute(database.pool())
    .await
    .unwrap();
}

async fn link_count(database: &Database) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM task_links")
        .fetch_one(database.pool())
        .await
        .unwrap()
}

async fn task_state(database: &Database, task_id: &str) -> (String, Option<i64>, i64) {
    sqlx::query_as("SELECT status, completed_at, updated_at FROM tasks WHERE id = ?")
        .bind(task_id)
        .fetch_one(database.pool())
        .await
        .unwrap()
}

async fn seed_targets(database: &Database) {
    insert_github_repo(database, "1001", "acme/alpha").await;
    insert_github_repo(database, "2002", "acme/beta").await;
    insert_pr(database, "1001", "9001", 42, "Alpha pull", "OPEN").await;
    insert_pr(database, "2002", "9002", 42, "Beta pull", "OPEN").await;
    insert_issue(database, "1001", "7001", 77, "Alpha issue").await;
    insert_issue(database, "2002", "7002", 77, "Beta issue").await;
    seed_github_source(database).await;
}

#[tokio::test]
async fn github_links_use_composite_internal_identity_and_show_project_context() {
    let (_dir, database) = open().await;
    insert_project(&database, "alpha", "Alpha", "ACTIVE").await;
    insert_project(&database, "beta", "Beta", "ACTIVE").await;
    insert_project(&database, "gamma", "Gamma", "ACTIVE").await;
    seed_targets(&database).await;
    link_project_repo(&database, "project-repo-beta", "beta", "1001").await;
    link_project_repo(&database, "project-repo-gamma", "gamma", "1001").await;
    sqlx::query(
        "INSERT INTO project_repos \
         (id, project_id, provider, external_repo_id, locator_kind, repo_url, \
          normalized_repo_url, created_at, updated_at, removed_at) \
         VALUES ('removed-project-repo-alpha', 'alpha', 'github', '1001', 'NETWORK', \
                 'https://github.com/acme/alpha', 'github.com/acme/alpha', 1, 1, 500)",
    )
    .execute(database.pool())
    .await
    .unwrap();
    let task = tasks::create_task(
        &database,
        "Investigate PR",
        None,
        Some("alpha"),
        None,
        None,
        1,
    )
    .await
    .unwrap();
    let before_task = task_state(&database, &task.id).await;
    let before_events = list_visible_activity_events(&database).await.unwrap();

    let pr_target = github_task_link_target_id("1001", "9001");
    assert_eq!(pr_target, "1001:9001");
    let links = create_task_link(&database, &task.id, "GITHUB_PULL_REQUEST", &pr_target, 20)
        .await
        .unwrap();
    assert_eq!(links.len(), 1);
    let link = &links[0];
    assert_eq!(link.target_type, "GITHUB_PULL_REQUEST");
    assert_eq!(link.target_id, "1001:9001");
    assert_eq!(link.availability, TaskLinkAvailability::Available);
    assert!(link.agent_session.is_none());
    let target = link.github_target.as_ref().unwrap();
    assert_eq!(target.repository_id, "1001");
    assert_eq!(target.repository_full_name, "acme/alpha");
    assert_eq!(target.object_id, "9001");
    assert_eq!(target.number, 42);
    assert_eq!(target.title, "Alpha pull");
    assert_eq!(target.state, "OPEN");
    assert_eq!(target.html_url, "https://github.com/acme/alpha/pull/42");
    assert_eq!(target.author_login.as_deref(), Some("octocat"));
    assert_eq!(target.draft, Some(false));
    assert_eq!(
        target.projects,
        vec![
            devdesk_lib::task_links::TaskLinkProjectRef {
                id: "beta".to_string(),
                name: "Beta".to_string(),
                status: ProjectStatus::Active,
            },
            devdesk_lib::task_links::TaskLinkProjectRef {
                id: "gamma".to_string(),
                name: "Gamma".to_string(),
                status: ProjectStatus::Active,
            }
        ],
        "explicit active ProjectRepo ties, not Task ownership and not the removed association"
    );

    let repeated = create_task_link(&database, &task.id, "GITHUB_PULL_REQUEST", &pr_target, 30)
        .await
        .unwrap();
    assert_eq!(repeated.len(), 1);
    assert_eq!(repeated[0].id, link.id);
    assert_eq!(repeated[0].created_at, 20);
    assert_eq!(link_count(&database).await, 1);
    assert_eq!(task_state(&database, &task.id).await, before_task);
    assert_eq!(
        list_visible_activity_events(&database).await.unwrap(),
        before_events
    );

    // The same number in another repository is a different stable target.
    let same_number_other_repo =
        create_task_link(&database, &task.id, "GITHUB_PULL_REQUEST", "2002:9002", 40)
            .await
            .unwrap();
    assert_eq!(same_number_other_repo.len(), 2);
    assert_eq!(same_number_other_repo[1].target_id, "2002:9002");
    assert_eq!(
        same_number_other_repo[1]
            .github_target
            .as_ref()
            .unwrap()
            .title,
        "Beta pull"
    );
    assert!(same_number_other_repo[1]
        .github_target
        .as_ref()
        .unwrap()
        .projects
        .is_empty());

    let issue = create_task_link(&database, &task.id, "GITHUB_ISSUE", "1001:7001", 50)
        .await
        .unwrap();
    assert_eq!(issue.len(), 3);
    assert_eq!(issue[2].target_type, "GITHUB_ISSUE");
    assert_eq!(issue[2].target_id, "1001:7001");
    let issue_target = issue[2].github_target.as_ref().unwrap();
    assert_eq!(issue_target.object_id, "7001");
    assert_eq!(issue_target.number, 77);
    assert_eq!(issue_target.title, "Alpha issue");
    assert_eq!(issue_target.state, "OPEN");
    assert_eq!(issue_target.draft, None);
    assert_eq!(issue.len(), 3);

    // Rename and transfer keep the stored link identity; display follows the current snapshot.
    sqlx::query(
        "UPDATE github_pull_requests SET title = 'Renamed pull', state = 'MERGED' \
         WHERE repository_id = '1001' AND pull_request_id = '9001'",
    )
    .execute(database.pool())
    .await
    .unwrap();
    sqlx::query(
        "UPDATE github_repos SET full_name = 'new-owner/renamed-alpha', owner_login = 'new-owner', \
         name = 'renamed-alpha', html_url = 'https://github.com/new-owner/renamed-alpha' \
         WHERE repository_id = '1001'",
    )
    .execute(database.pool())
    .await
    .unwrap();
    let after_rename = list_task_links(&database, &task.id, 60).await.unwrap();
    assert_eq!(after_rename.len(), 3);
    let renamed = after_rename
        .iter()
        .find(|link| link.target_type == "GITHUB_PULL_REQUEST" && link.target_id == "1001:9001")
        .unwrap();
    assert_eq!(renamed.id, link.id);
    let renamed_target = renamed.github_target.as_ref().unwrap();
    assert_eq!(renamed_target.title, "Renamed pull");
    assert_eq!(
        renamed_target.repository_full_name,
        "new-owner/renamed-alpha"
    );
    assert_eq!(renamed_target.state, "MERGED");
    assert_eq!(renamed_target.object_id, "9001");
    assert_eq!(renamed.target_id, "1001:9001");
    assert_eq!(task_state(&database, &task.id).await.0, "BACKLOG");

    // Removing the explicit ProjectRepo link only removes Project context.
    sqlx::query("UPDATE project_repos SET removed_at = 70 WHERE project_id IN ('beta','gamma')")
        .execute(database.pool())
        .await
        .unwrap();
    let no_project = list_task_links(&database, &task.id, 71).await.unwrap();
    let still_linked = no_project.iter().find(|item| item.id == link.id).unwrap();
    assert_eq!(still_linked.availability, TaskLinkAvailability::Available);
    assert!(still_linked
        .github_target
        .as_ref()
        .unwrap()
        .projects
        .is_empty());
    assert_eq!(still_linked.target_id, "1001:9001");
    assert_eq!(link_count(&database).await, 3);
}

#[tokio::test]
async fn github_link_validation_requires_real_stable_pair_not_number_title_or_missing_objects() {
    let (_dir, database) = open().await;
    insert_project(&database, "alpha", "Alpha", "ACTIVE").await;
    seed_targets(&database).await;
    let task = tasks::create_task(&database, "Validate links", None, None, None, None, 1)
        .await
        .unwrap();
    for (target_type, target_id) in [
        ("GITHUB_PULL_REQUEST", "42"),
        ("GITHUB_PULL_REQUEST", "9001"),
        ("GITHUB_PULL_REQUEST", "acme/alpha#42"),
        ("GITHUB_PULL_REQUEST", "-1:9001"),
        ("GITHUB_PULL_REQUEST", "1001:abc"),
        ("GITHUB_PULL_REQUEST", "1001:9001:extra"),
        ("GITHUB_ISSUE", "77"),
    ] {
        let error = create_task_link(&database, &task.id, target_type, target_id, 10)
            .await
            .unwrap_err();
        assert_eq!(error.code, "invalid-input", "{target_type} {target_id}");
    }
    for (target_type, target_id) in [
        ("GITHUB_PULL_REQUEST", "1001:9002"),
        ("GITHUB_PULL_REQUEST", "2002:9001"),
        ("GITHUB_PULL_REQUEST", "1001:999999"),
        ("GITHUB_ISSUE", "1001:7002"),
        ("GITHUB_ISSUE", "2002:7001"),
        ("GITHUB_ISSUE", "1001:999999"),
        ("GITHUB_ISSUE", "1001:77"),
    ] {
        let error = create_task_link(&database, &task.id, target_type, target_id, 10)
            .await
            .unwrap_err();
        assert_eq!(
            error.code, "task-link-target-not-found",
            "{target_type} {target_id}"
        );
    }
    let branch = create_task_link(&database, &task.id, "BRANCH", "1001:9001", 10)
        .await
        .unwrap_err();
    assert_eq!(branch.code, "task-link-target-type-unsupported");
    assert_eq!(link_count(&database).await, 0);

    sqlx::query(
        "UPDATE github_pull_requests SET missing_at = 50 WHERE repository_id='1001' AND pull_request_id='9001'",
    )
    .execute(database.pool())
    .await
    .unwrap();
    let missing = create_task_link(&database, &task.id, "GITHUB_PULL_REQUEST", "1001:9001", 60)
        .await
        .unwrap_err();
    assert_eq!(missing.code, "task-link-target-not-found");
    assert_eq!(link_count(&database).await, 0);
    assert_eq!(task_state(&database, &task.id).await.0, "BACKLOG");
}

#[tokio::test]
async fn github_link_keeps_target_on_sync_failure_auth_loss_missing_and_task_delete_restore() {
    let (_dir, database) = open().await;
    insert_project(&database, "alpha", "Alpha", "ACTIVE").await;
    insert_project(&database, "beta", "Beta", "ACTIVE").await;
    seed_targets(&database).await;
    link_project_repo(&database, "project-repo-beta", "beta", "1001").await;
    let task = tasks::create_task(&database, "Link resilience", None, None, None, None, 1)
        .await
        .unwrap();
    let pr = create_task_link(&database, &task.id, "GITHUB_PULL_REQUEST", "1001:9001", 20)
        .await
        .unwrap()
        .remove(0);
    let issue = create_task_link(&database, &task.id, "GITHUB_ISSUE", "1001:7001", 30)
        .await
        .unwrap()
        .into_iter()
        .find(|link| link.target_id == "1001:7001")
        .unwrap();
    let task_before = task_state(&database, &task.id).await;
    let event_count = list_visible_activity_events(&database).await.unwrap().len();
    assert_eq!(link_count(&database).await, 2);

    sqlx::query(
        "UPDATE github_issues SET title = 'Renamed issue', state = 'CLOSED' \
         WHERE repository_id = '1001' AND issue_id = '7001'",
    )
    .execute(database.pool())
    .await
    .unwrap();
    let renamed = list_task_links(&database, &task.id, 40).await.unwrap();
    let renamed_issue = renamed.iter().find(|link| link.id == issue.id).unwrap();
    assert_eq!(renamed_issue.target_id, "1001:7001");
    assert_eq!(
        renamed_issue.github_target.as_ref().unwrap().title,
        "Renamed issue"
    );
    assert_eq!(
        renamed_issue.github_target.as_ref().unwrap().state,
        "CLOSED"
    );
    assert_eq!(
        renamed_issue.github_target.as_ref().unwrap().projects.len(),
        1
    );

    set_github_source(&database, false, "AVAILABLE").await;
    let disabled = list_task_links(&database, &task.id, 50).await.unwrap();
    assert_eq!(disabled.len(), 2);
    assert!(disabled
        .iter()
        .all(|link| link.availability == TaskLinkAvailability::Unavailable));
    assert!(disabled
        .iter()
        .all(|link| link.unavailable_code.as_deref() == Some("source-disabled")));
    assert!(disabled.iter().all(|link| link.github_target.is_some()));

    set_github_source(&database, true, "ERROR").await;
    let unhealthy = list_task_links(&database, &task.id, 60).await.unwrap();
    assert_eq!(unhealthy.len(), 2);
    assert!(unhealthy
        .iter()
        .all(|link| link.availability == TaskLinkAvailability::Unavailable));
    assert!(unhealthy
        .iter()
        .all(|link| link.unavailable_code.as_deref() == Some("source-unavailable")));

    set_github_source(&database, true, "AVAILABLE").await;
    seed_sync(
        &database,
        "sync-pr-failed",
        10_001,
        "FAILED",
        "github_prs:1001:page:1",
    )
    .await;
    let after_failed_pr_sync = list_task_links(&database, &task.id, 10_002).await.unwrap();
    let pr_after_failed = after_failed_pr_sync
        .iter()
        .find(|link| link.id == pr.id)
        .unwrap();
    assert_eq!(
        pr_after_failed.availability,
        TaskLinkAvailability::Unavailable
    );
    assert_eq!(
        pr_after_failed.unavailable_code.as_deref(),
        Some("source-sync-failed")
    );
    let issue_after_failed = after_failed_pr_sync
        .iter()
        .find(|link| link.id == issue.id)
        .unwrap();
    assert_eq!(
        issue_after_failed.availability,
        TaskLinkAvailability::Available
    );

    sqlx::query(
        "UPDATE github_pull_requests SET missing_at = 10010 WHERE repository_id = '1001' AND pull_request_id = '9001'",
    )
    .execute(database.pool())
    .await
    .unwrap();
    seed_sync(
        &database,
        "sync-pr-missing",
        10_010,
        "SUCCEEDED",
        "github_prs:1001:page:1",
    )
    .await;
    let missing = list_task_links(&database, &task.id, 10_011).await.unwrap();
    let pr_missing = missing.iter().find(|link| link.id == pr.id).unwrap();
    assert_eq!(pr_missing.availability, TaskLinkAvailability::Missing);
    assert_eq!(
        pr_missing.unavailable_code.as_deref(),
        Some("target-missing")
    );
    assert_eq!(pr_missing.target_id, "1001:9001");
    assert_eq!(
        pr_missing.github_target.as_ref().unwrap().title,
        "Alpha pull"
    );
    assert_eq!(missing.len(), 2);

    sqlx::query("DELETE FROM github_issues WHERE repository_id = '1001' AND issue_id = '7001'")
        .execute(database.pool())
        .await
        .unwrap();
    let deleted_target = list_task_links(&database, &task.id, 10_020).await.unwrap();
    let issue_missing = deleted_target
        .iter()
        .find(|link| link.id == issue.id)
        .unwrap();
    assert_eq!(issue_missing.availability, TaskLinkAvailability::Missing);
    assert_eq!(
        issue_missing.unavailable_code.as_deref(),
        Some("target-missing")
    );
    assert!(issue_missing.github_target.is_none());
    assert_eq!(link_count(&database).await, 2);
    assert_eq!(task_state(&database, &task.id).await, task_before);
    assert_eq!(
        list_visible_activity_events(&database).await.unwrap().len(),
        event_count
    );

    tasks::delete_task(&database, &task.id, 10_100)
        .await
        .unwrap();
    assert_eq!(
        list_task_links(&database, &task.id, 10_101)
            .await
            .unwrap_err()
            .code,
        "task-not-found"
    );
    assert_eq!(
        create_task_link(&database, &task.id, "GITHUB_ISSUE", "1001:7001", 10_102)
            .await
            .unwrap_err()
            .code,
        "task-not-found"
    );
    assert_eq!(
        unlink_task_link(&database, &task.id, &issue.id, 10_103)
            .await
            .unwrap_err()
            .code,
        "task-not-found"
    );
    assert_eq!(link_count(&database).await, 2);

    tasks::restore_task(&database, &task.id, 10_110)
        .await
        .unwrap();
    let restored = list_task_links(&database, &task.id, 10_111).await.unwrap();
    assert_eq!(restored.len(), 2);
    assert!(restored.iter().any(|link| link.id == pr.id));
    assert!(restored.iter().any(|link| link.id == issue.id));
    assert_eq!(task_state(&database, &task.id).await.0, "BACKLOG");

    let after_unlink = unlink_task_link(&database, &task.id, &issue.id, 10_112)
        .await
        .unwrap();
    assert_eq!(after_unlink.len(), 1);
    assert_eq!(after_unlink[0].id, pr.id);
    assert_eq!(
        unlink_task_link(&database, &task.id, &issue.id, 10_113)
            .await
            .unwrap()
            .len(),
        1,
        "repeated unlink is a benign no-op"
    );
    assert_eq!(link_count(&database).await, 1);
}
