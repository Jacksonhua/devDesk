use devdesk_lib::activity::list_visible_activity_events;
use devdesk_lib::agent_projects::assign_session_project;
use devdesk_lib::database::{initialize_database, Database};
use devdesk_lib::domain::ProjectStatus;
use devdesk_lib::task_links::{
    create_task_link, list_task_links, unlink_task_link, TaskLinkAvailability,
};
use devdesk_lib::tasks;
use tempfile::tempdir;

async fn open() -> (tempfile::TempDir, Database) {
    let dir = tempdir().unwrap();
    let database = initialize_database(dir.path()).await.unwrap();
    (dir, database)
}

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

async fn insert_session(
    database: &Database,
    id: &str,
    extra_session_number: &str,
    project_id: Option<&str>,
    collected_at: i64,
) {
    sqlx::query(
        "INSERT INTO agent_sessions \
         (id, provider_id, external_session_id, project_id, project_association_source, \
          title, working_directory, source_reference, status, started_at, collected_at, \
          created_at, updated_at) \
         VALUES (?, 'codex', ?, ?, ?, 'Explicit session title', 'C:\\\\work\\\\project-a', \
          'synthetic/session.jsonl', 'COMPLETED', 10, ?, 10, 10)",
    )
    .bind(id)
    .bind(format!("external-session-{extra_session_number}"))
    .bind(project_id)
    .bind(project_id.map(|_| "USER"))
    .bind(collected_at)
    .execute(database.pool())
    .await
    .unwrap();
}

async fn set_source(database: &Database, enabled: bool, health: &str) {
    sqlx::query(
        "UPDATE sources SET enabled = ?, health = ?, health_reason_code = NULL, \
         health_reason_message = NULL, health_checked_at = 200000 \
         WHERE id = 'agent_codex'",
    )
    .bind(if enabled { 1 } else { 0 })
    .bind(health)
    .execute(database.pool())
    .await
    .unwrap();
}

async fn insert_sync(database: &Database, id: &str, finished_at: i64, result: &str) {
    sqlx::query(
        "INSERT INTO source_sync_records \
         (id, source_id, started_at, finished_at, result) \
         VALUES (?, 'agent_codex', ?, ?, ?)",
    )
    .bind(id)
    .bind(finished_at)
    .bind(finished_at)
    .bind(result)
    .execute(database.pool())
    .await
    .unwrap();
}

async fn source_ready(database: &Database, finished_at: i64) {
    set_source(database, true, "AVAILABLE").await;
    insert_sync(
        database,
        &format!("sync-{finished_at}"),
        finished_at,
        "SUCCEEDED",
    )
    .await;
}

async fn task_state(database: &Database, task_id: &str) -> (String, Option<i64>, i64) {
    sqlx::query_as("SELECT status, completed_at, updated_at FROM tasks WHERE id = ?")
        .bind(task_id)
        .fetch_one(database.pool())
        .await
        .unwrap()
}

async fn link_count(database: &Database) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM task_links")
        .fetch_one(database.pool())
        .await
        .unwrap()
}

#[tokio::test]
async fn task_link_uses_internal_identity_is_idempotent_and_unlink_is_clean() {
    let (_dir, database) = open().await;
    insert_project(&database, "project-a", "Alpha").await;
    insert_project(&database, "project-b", "Beta").await;
    let task = tasks::create_task(
        &database,
        "Linked task",
        None,
        Some("project-b"),
        None,
        None,
        1_000,
    )
    .await
    .unwrap();
    insert_session(&database, "session-a", "a", Some("project-a"), 100_000).await;
    source_ready(&database, 100_000).await;
    let state_before = task_state(&database, &task.id).await;
    let events_before = list_visible_activity_events(&database).await.unwrap().len();

    let first = create_task_link(&database, &task.id, "AGENT_SESSION", "session-a", 2_000)
        .await
        .unwrap();
    assert_eq!(first.len(), 1);
    let link = &first[0];
    assert!(!link.id.is_empty());
    assert_eq!(link.task_id, task.id);
    assert_eq!(link.target_type, "AGENT_SESSION");
    assert_eq!(link.target_id, "session-a");
    assert_eq!(link.created_at, 2_000);
    assert_eq!(link.availability, TaskLinkAvailability::Available);
    assert!(link.unavailable_code.is_none());
    assert!(link.unavailable_message.is_none());
    let session = link.agent_session.as_ref().unwrap();
    assert_eq!(session.provider_key, "codex");
    assert_eq!(session.provider_name, "Codex");
    assert_eq!(session.external_session_id, "external-session-a");
    assert_eq!(session.title.as_deref(), Some("Explicit session title"));
    let project = session.project.as_ref().unwrap();
    assert_eq!(project.id, "project-a");
    assert_eq!(project.name, "Alpha");
    assert_eq!(project.status, ProjectStatus::Active);
    assert_ne!(
        Some(project.id.as_str()),
        task.project_id.as_deref(),
        "cross-project target context stays visible"
    );

    let repeated = create_task_link(&database, &task.id, "AGENT_SESSION", "session-a", 3_000)
        .await
        .unwrap();
    assert_eq!(repeated.len(), 1);
    assert_eq!(repeated[0].id, link.id);
    assert_eq!(repeated[0].created_at, 2_000);
    assert_eq!(link_count(&database).await, 1);
    assert_eq!(task_state(&database, &task.id).await, state_before);
    assert_eq!(
        list_visible_activity_events(&database).await.unwrap().len(),
        events_before,
        "creating a link does not add Task Activity"
    );

    let unlinked = unlink_task_link(&database, &task.id, &link.id, 4_000)
        .await
        .unwrap();
    assert!(unlinked.is_empty());
    assert_eq!(link_count(&database).await, 0);
    assert_eq!(task_state(&database, &task.id).await, state_before);
    assert_eq!(
        list_visible_activity_events(&database).await.unwrap().len(),
        events_before
    );
    assert!(unlink_task_link(&database, &task.id, &link.id, 4_100)
        .await
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn task_link_rejects_unsupported_targets_and_non_internal_ids() {
    let (_dir, database) = open().await;
    let task = tasks::create_task(&database, "Validation task", None, None, None, None, 1_000)
        .await
        .unwrap();
    insert_session(&database, "session-a", "a", None, 100_000).await;
    insert_session(&database, "session-b", "b", None, 100_000).await;
    source_ready(&database, 100_000).await;

    let links = create_task_link(&database, &task.id, "AGENT_SESSION", "session-a", 2_000)
        .await
        .unwrap();
    assert_eq!(links.len(), 1);
    assert_eq!(links[0].target_id, "session-a");
    assert_eq!(
        link_count(&database).await,
        1,
        "matching never picks a title/cwd sibling"
    );

    let by_external_id = create_task_link(
        &database,
        &task.id,
        "AGENT_SESSION",
        "external-session-a",
        2_100,
    )
    .await
    .unwrap_err();
    assert_eq!(by_external_id.code, "task-link-target-not-found");
    let unsupported = create_task_link(
        &database,
        &task.id,
        "GITHUB_PULL_REQUEST",
        "session-a",
        2_200,
    )
    .await
    .unwrap_err();
    assert_eq!(unsupported.code, "task-link-target-type-unsupported");
    let unsupported_type = create_task_link(&database, &task.id, "BRANCH", "session-a", 2_300)
        .await
        .unwrap_err();
    assert_eq!(unsupported_type.code, "task-link-target-type-unsupported");
    let blank = create_task_link(&database, &task.id, "AGENT_SESSION", " ", 2_400)
        .await
        .unwrap_err();
    assert_eq!(blank.code, "invalid-input");
    let missing_task = create_task_link(
        &database,
        "missing-task",
        "AGENT_SESSION",
        "session-a",
        2_500,
    )
    .await
    .unwrap_err();
    assert_eq!(missing_task.code, "task-not-found");
    assert_eq!(link_count(&database).await, 1);

    let invalid_db_insert = sqlx::query(
        "INSERT INTO task_links (id, task_id, target_type, target_id, created_at) \
         VALUES ('bad-link', ?, 'BRANCH', 'session-b', 1)",
    )
    .bind(&task.id)
    .execute(database.pool())
    .await;
    assert!(invalid_db_insert.is_err());
    let duplicate_db_insert = sqlx::query(
        "INSERT INTO task_links (id, task_id, target_type, target_id, created_at) \
         VALUES ('duplicate-link', ?, 'AGENT_SESSION', 'session-a', 1)",
    )
    .bind(&task.id)
    .execute(database.pool())
    .await;
    assert!(duplicate_db_insert.is_err());
}

#[tokio::test]
async fn deleted_task_hides_links_and_restore_keeps_the_same_link() {
    let (_dir, database) = open().await;
    let task = tasks::create_task(&database, "Hidden link task", None, None, None, None, 1_000)
        .await
        .unwrap();
    insert_session(&database, "session-a", "a", None, 100_000).await;
    source_ready(&database, 100_000).await;
    let link = create_task_link(&database, &task.id, "AGENT_SESSION", "session-a", 2_000)
        .await
        .unwrap()
        .remove(0);

    tasks::delete_task(&database, &task.id, 3_000)
        .await
        .unwrap();
    assert!(!tasks::list_tasks(&database)
        .await
        .unwrap()
        .iter()
        .any(|item| item.id == task.id));
    assert_eq!(
        list_task_links(&database, &task.id, 3_100)
            .await
            .unwrap_err()
            .code,
        "task-not-found"
    );
    assert_eq!(
        create_task_link(&database, &task.id, "AGENT_SESSION", "session-a", 3_200)
            .await
            .unwrap_err()
            .code,
        "task-not-found"
    );
    assert_eq!(
        unlink_task_link(&database, &task.id, &link.id, 3_300)
            .await
            .unwrap_err()
            .code,
        "task-not-found"
    );
    assert_eq!(
        link_count(&database).await,
        1,
        "task lifecycle never deletes links"
    );

    tasks::restore_task(&database, &task.id, 4_000)
        .await
        .unwrap();
    let restored = list_task_links(&database, &task.id, 4_100).await.unwrap();
    assert_eq!(restored.len(), 1);
    assert_eq!(restored[0].id, link.id);
    assert_eq!(restored[0].created_at, 2_000);
    assert_eq!(restored[0].target_id, "session-a");
    assert_eq!(link_count(&database).await, 1);
    let events = list_visible_activity_events(&database).await.unwrap();
    assert_eq!(
        events
            .iter()
            .filter(|event| event.event_type == "TASK_CREATED")
            .count(),
        1
    );
    assert_eq!(
        events
            .iter()
            .filter(|event| event.event_type == "TASK_DELETED")
            .count(),
        1
    );
    assert_eq!(
        events
            .iter()
            .filter(|event| event.event_type == "TASK_RESTORED")
            .count(),
        1
    );
}

#[tokio::test]
async fn unavailable_or_missing_targets_keep_links_and_context_is_separate() {
    let (_dir, database) = open().await;
    insert_project(&database, "project-a", "Alpha").await;
    let task = tasks::create_task(
        &database,
        "Availability task",
        None,
        None,
        None,
        None,
        1_000,
    )
    .await
    .unwrap();
    insert_session(&database, "session-a", "a", None, 100_000).await;
    source_ready(&database, 100_000).await;
    let link = create_task_link(&database, &task.id, "AGENT_SESSION", "session-a", 2_000)
        .await
        .unwrap()
        .remove(0);
    assert_eq!(link.availability, TaskLinkAvailability::Available);
    assert!(link.agent_session.as_ref().unwrap().project.is_none());

    set_source(&database, false, "AVAILABLE").await;
    let disabled = list_task_links(&database, &task.id, 100_001).await.unwrap();
    assert_eq!(disabled.len(), 1);
    assert_eq!(disabled[0].id, link.id);
    assert_eq!(disabled[0].availability, TaskLinkAvailability::Unavailable);
    assert_eq!(
        disabled[0].unavailable_code.as_deref(),
        Some("source-disabled")
    );
    assert!(disabled[0].agent_session.is_some());

    set_source(&database, true, "UNAVAILABLE").await;
    let unhealthy = list_task_links(&database, &task.id, 100_002).await.unwrap();
    assert_eq!(unhealthy.len(), 1);
    assert_eq!(unhealthy[0].availability, TaskLinkAvailability::Unavailable);
    assert_eq!(
        unhealthy[0].unavailable_code.as_deref(),
        Some("source-unavailable")
    );

    set_source(&database, true, "AVAILABLE").await;
    insert_sync(&database, "sync-failed", 100_010, "FAILED").await;
    let failed_sync = list_task_links(&database, &task.id, 100_011).await.unwrap();
    assert_eq!(
        failed_sync[0].availability,
        TaskLinkAvailability::Unavailable
    );
    assert_eq!(
        failed_sync[0].unavailable_code.as_deref(),
        Some("source-sync-failed")
    );

    insert_sync(&database, "sync-next", 100_020, "SUCCEEDED").await;
    let not_observed = list_task_links(&database, &task.id, 100_021).await.unwrap();
    assert_eq!(
        not_observed[0].availability,
        TaskLinkAvailability::Unavailable
    );
    assert_eq!(
        not_observed[0].unavailable_code.as_deref(),
        Some("target-not-observed")
    );
    sqlx::query("UPDATE agent_sessions SET collected_at = 100020 WHERE id = 'session-a'")
        .execute(database.pool())
        .await
        .unwrap();
    let observed = list_task_links(&database, &task.id, 100_022).await.unwrap();
    assert_eq!(observed[0].availability, TaskLinkAvailability::Available);

    assign_session_project(&database, "session-a", Some("project-a"), 100_023)
        .await
        .unwrap();
    let associated = list_task_links(&database, &task.id, 100_024).await.unwrap();
    assert_eq!(associated[0].availability, TaskLinkAvailability::Available);
    assert_eq!(
        associated[0]
            .agent_session
            .as_ref()
            .unwrap()
            .project
            .as_ref()
            .unwrap()
            .name,
        "Alpha"
    );
    assign_session_project(&database, "session-a", None, 100_025)
        .await
        .unwrap();
    let unassociated = list_task_links(&database, &task.id, 100_026).await.unwrap();
    assert_eq!(unassociated.len(), 1);
    assert_eq!(
        unassociated[0].availability,
        TaskLinkAvailability::Available
    );
    assert!(unassociated[0]
        .agent_session
        .as_ref()
        .unwrap()
        .project
        .is_none());
    assert_eq!(link_count(&database).await, 1);

    sqlx::query("DELETE FROM agent_sessions WHERE id = 'session-a'")
        .execute(database.pool())
        .await
        .unwrap();
    let missing = list_task_links(&database, &task.id, 100_027).await.unwrap();
    assert_eq!(missing.len(), 1);
    assert_eq!(missing[0].id, link.id);
    assert_eq!(missing[0].availability, TaskLinkAvailability::Missing);
    assert_eq!(
        missing[0].unavailable_code.as_deref(),
        Some("target-missing")
    );
    assert!(missing[0].agent_session.is_none());
    assert_eq!(
        link_count(&database).await,
        1,
        "missing target never deletes the link"
    );
    let state = task_state(&database, &task.id).await;
    assert_eq!(state.0, "BACKLOG");
    assert!(unlink_task_link(&database, &task.id, &link.id, 100_028)
        .await
        .unwrap()
        .is_empty());
}
