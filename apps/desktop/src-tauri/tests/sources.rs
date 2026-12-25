use std::fs;
use std::path::Path;
use std::process::{Command, Output};

use devdesk_lib::agents::CODEX_SOURCE_ID;
use devdesk_lib::claude_code::CLAUDE_SOURCE_ID;
use devdesk_lib::database::{initialize_database, Database};
use devdesk_lib::dsh::DSH_SOURCE_ID;
use devdesk_lib::opencode::OPENCODE_SOURCE_ID;
use devdesk_lib::projects::{confirm_candidate, scan_directory};
use devdesk_lib::source_repository::SourceRepository;
use devdesk_lib::sources::{
    evaluate_freshness, get_source, list_sources, refresh_source, set_source_enabled,
    DataFreshness, SourceHealthStatus, SourcePolicy, SourceType, SyncResult, CLAUDE_CODE_POLICY,
    CODEX_POLICY, DSH_POLICY, GITHUB_POLICY, GITHUB_SOURCE_ID, GIT_POLICY, GIT_SOURCE_ID,
    OPENCODE_POLICY, PROJECT_SCANNER_POLICY, PROJECT_SCANNER_SOURCE_ID,
};
use tempfile::tempdir;

fn raw_git(dir: &Path, args: &[&str]) -> Output {
    Command::new("git")
        .args(args)
        .current_dir(dir)
        .output()
        .expect("git executable is required for the source tests")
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

fn init_repo(dir: &Path) -> String {
    fs::create_dir_all(dir).unwrap();
    git_ok(dir, &["init", "-b", "main"]);
    git_ok(dir, &["config", "user.name", "DevDesk Test"]);
    git_ok(
        dir,
        &["config", "user.email", "devdesk-test@example.invalid"],
    );
    git_ok(dir, &["config", "commit.gpgsign", "false"]);
    git_ok(dir, &["config", "core.autocrlf", "false"]);
    fs::write(dir.join("README.md"), "hello\n").unwrap();
    git_ok(dir, &["add", "README.md"]);
    git_ok(dir, &["commit", "-m", "initial commit"]);
    git_ok(dir, &["rev-parse", "HEAD"])
}

async fn open_db() -> (tempfile::TempDir, Database) {
    let app_data = tempdir().unwrap();
    let database = initialize_database(app_data.path())
        .await
        .expect("database initializes");
    (app_data, database)
}

#[test]
fn freshness_boundaries_follow_injected_clock() {
    let ttl = 60_000;
    let confirmed = 1_000;

    assert_eq!(
        evaluate_freshness(500, None, ttl),
        DataFreshness::Unverified
    );
    assert_eq!(
        evaluate_freshness(confirmed, Some(confirmed), ttl),
        DataFreshness::Fresh
    );
    assert_eq!(
        evaluate_freshness(confirmed + ttl, Some(confirmed), ttl),
        DataFreshness::Fresh
    );
    assert_eq!(
        evaluate_freshness(confirmed + ttl + 1, Some(confirmed), ttl),
        DataFreshness::Stale
    );
    // A clock that moved behind the stored confirmation is not evidence of staleness.
    assert_eq!(
        evaluate_freshness(confirmed - 1, Some(confirmed), ttl),
        DataFreshness::Fresh
    );
}

#[tokio::test]
async fn calibrated_policies_are_explicit_per_source_and_ttl_is_independent_of_cadence() {
    let policies: [(&str, SourcePolicy); 7] = [
        (PROJECT_SCANNER_SOURCE_ID, PROJECT_SCANNER_POLICY),
        (GIT_SOURCE_ID, GIT_POLICY),
        (GITHUB_SOURCE_ID, GITHUB_POLICY),
        (CODEX_SOURCE_ID, CODEX_POLICY),
        (OPENCODE_SOURCE_ID, OPENCODE_POLICY),
        (CLAUDE_SOURCE_ID, CLAUDE_CODE_POLICY),
        (DSH_SOURCE_ID, DSH_POLICY),
    ];
    for (source_id, policy) in policies {
        assert!(policy.refresh_interval_ms > 0, "{source_id}");
        assert!(policy.ttl_ms > 0, "{source_id}");
        assert!(
            policy.ttl_ms > policy.refresh_interval_ms,
            "{source_id} must allow a full cadence before data becomes stale"
        );
        assert_ne!(policy.refresh_interval_ms, policy.ttl_ms, "{source_id}");
    }

    let (_app_data, database) = open_db().await;
    let sources = list_sources(&database, 0).await.unwrap();
    for (source_id, policy) in &policies[..2] {
        let source = sources
            .iter()
            .find(|source| source.id == *source_id)
            .unwrap_or_else(|| panic!("seeded source {source_id}"));
        assert_eq!(source.refresh_interval_ms, policy.refresh_interval_ms);
        assert_eq!(source.ttl_ms, policy.ttl_ms);
    }
    for (source_id, policy) in &policies[3..] {
        let source = sources
            .iter()
            .find(|source| source.id == *source_id)
            .unwrap_or_else(|| panic!("seeded source {source_id}"));
        assert_eq!(source.refresh_interval_ms, policy.refresh_interval_ms);
        assert_eq!(source.ttl_ms, policy.ttl_ms);
    }

    // GitHub is created lazily on authorization; ensure_source must use the same
    // calibrated policy as the other Sources instead of a leftover placeholder.
    SourceRepository::new(database.pool())
        .ensure_source(
            GITHUB_SOURCE_ID,
            SourceType::GitHub,
            "GitHub",
            GITHUB_POLICY,
            0,
        )
        .await
        .unwrap();
    let github = get_source(&database, GITHUB_SOURCE_ID, 0).await.unwrap();
    assert_eq!(
        github.refresh_interval_ms,
        GITHUB_POLICY.refresh_interval_ms
    );
    assert_eq!(github.ttl_ms, GITHUB_POLICY.ttl_ms);
}

#[tokio::test]
async fn seeded_sources_are_unique_and_start_unverified() {
    let (_app_data, database) = open_db().await;
    let sources = list_sources(&database, 10_000).await.unwrap();
    assert_eq!(
        sources
            .iter()
            .map(|source| source.id.as_str())
            .collect::<Vec<_>>(),
        vec![
            PROJECT_SCANNER_SOURCE_ID,
            GIT_SOURCE_ID,
            devdesk_lib::claude_code::CLAUDE_SOURCE_ID,
            devdesk_lib::agents::CODEX_SOURCE_ID,
            devdesk_lib::dsh::DSH_SOURCE_ID,
            devdesk_lib::opencode::OPENCODE_SOURCE_ID
        ]
    );
    for source in &sources {
        assert!(source.enabled);
        assert_eq!(source.health.status, SourceHealthStatus::Unknown);
        assert!(source.health.reason.is_none());
        assert_eq!(source.freshness, DataFreshness::Unverified);
        assert_eq!(source.last_success_at, None);
        assert!(source.latest_sync.is_none());
        assert!(source.history.is_empty());
        assert!(source.scopes.is_empty());
        assert!(source.ttl_ms > 0);
    }

    let duplicate = sqlx::query(
        "INSERT INTO sources (id, source_type, display_name, refresh_ttl_ms, created_at, updated_at) \
         VALUES ('duplicate-git', 'GIT', 'Duplicate Git', 1000, 0, 0)",
    )
    .execute(database.pool())
    .await;
    assert!(
        duplicate.is_err(),
        "one source identity must be stored once"
    );
}

#[tokio::test]
async fn disabled_source_keeps_health_and_history_and_rejects_refresh() {
    let (_app_data, database) = open_db().await;
    let repo = tempdir().unwrap();
    init_repo(repo.path());
    confirm_candidate(&database, repo.path().to_str().unwrap(), 1_000)
        .await
        .unwrap();

    let t0 = 2_000;
    let refreshed = refresh_source(&database, GIT_SOURCE_ID, t0).await.unwrap();
    assert_eq!(refreshed.health.status, SourceHealthStatus::Available);
    assert_eq!(refreshed.history.len(), 1);
    assert!(refreshed.latest_sync.is_some());

    let t1 = 2_500;
    let disabled = set_source_enabled(&database, GIT_SOURCE_ID, false, t1)
        .await
        .unwrap();
    assert!(!disabled.enabled);
    assert_eq!(disabled.health.status, SourceHealthStatus::Available);
    assert_eq!(disabled.health.checked_at, Some(t0));
    assert_eq!(disabled.history.len(), 1);
    assert_eq!(disabled.freshness, DataFreshness::Fresh);

    let stored_health: String = sqlx::query_scalar("SELECT health FROM sources WHERE id = ?")
        .bind(GIT_SOURCE_ID)
        .fetch_one(database.pool())
        .await
        .unwrap();
    assert_eq!(stored_health, "AVAILABLE");

    let error = refresh_source(&database, GIT_SOURCE_ID, 2_600)
        .await
        .unwrap_err();
    assert_eq!(error.code, "source-disabled");
    let after_error = get_source(&database, GIT_SOURCE_ID, 2_600).await.unwrap();
    assert_eq!(after_error.history.len(), 1);

    let enabled = set_source_enabled(&database, GIT_SOURCE_ID, true, 2_700)
        .await
        .unwrap();
    assert!(enabled.enabled);
    let again = refresh_source(&database, GIT_SOURCE_ID, 2_800)
        .await
        .unwrap();
    assert_eq!(again.history.len(), 2);
}

#[tokio::test]
async fn git_refresh_records_success_coverage_and_freshness_boundaries() {
    let (_app_data, database) = open_db().await;
    let repo = tempdir().unwrap();
    init_repo(repo.path());
    let project = confirm_candidate(&database, repo.path().to_str().unwrap(), 1_000)
        .await
        .unwrap()
        .project;
    let path_id = project.paths[0].id.clone();

    let t0 = 2_000;
    let refreshed = refresh_source(&database, GIT_SOURCE_ID, t0).await.unwrap();
    assert_eq!(refreshed.health.status, SourceHealthStatus::Available);
    assert_eq!(refreshed.freshness, DataFreshness::Fresh);
    assert_eq!(refreshed.last_success_at, Some(t0));
    let latest = refreshed.latest_sync.as_ref().unwrap();
    assert_eq!(latest.result, SyncResult::Succeeded);
    assert_eq!(latest.coverage.len(), 1);
    let coverage = &latest.coverage[0];
    assert_eq!(coverage.scope_key, format!("project_path:{path_id}"));
    assert!(coverage.refreshed);
    assert_eq!(coverage.confirmed_at, Some(t0));
    assert!(coverage.reason.is_none());
    assert_eq!(refreshed.scopes.len(), 1);
    assert_eq!(refreshed.scopes[0].last_confirmed_at, Some(t0));
    assert_eq!(refreshed.scopes[0].freshness, DataFreshness::Fresh);
    assert!(refreshed.scopes[0].refreshed_in_latest);

    let at_ttl = get_source(&database, GIT_SOURCE_ID, t0 + refreshed.ttl_ms)
        .await
        .unwrap();
    assert_eq!(at_ttl.freshness, DataFreshness::Fresh);
    let stale = get_source(&database, GIT_SOURCE_ID, t0 + refreshed.ttl_ms + 1)
        .await
        .unwrap();
    assert_eq!(stale.freshness, DataFreshness::Stale);

    let activity_before: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM activity_events")
        .fetch_one(database.pool())
        .await
        .unwrap();
    let t1 = t0 + 1_000;
    let unchanged = refresh_source(&database, GIT_SOURCE_ID, t1).await.unwrap();
    assert_eq!(unchanged.last_success_at, Some(t1));
    assert_eq!(unchanged.history.len(), 2);
    assert_eq!(unchanged.freshness, DataFreshness::Fresh);
    assert_eq!(unchanged.scopes[0].last_confirmed_at, Some(t1));
    let activity_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM activity_events")
        .fetch_one(database.pool())
        .await
        .unwrap();
    assert_eq!(
        activity_count, activity_before,
        "an unchanged successful confirmation must not synthesize Activity"
    );
    let after_reset = get_source(&database, GIT_SOURCE_ID, t1 + GIT_POLICY.ttl_ms)
        .await
        .unwrap();
    assert_eq!(after_reset.freshness, DataFreshness::Fresh);
    let stale_after_reset = get_source(&database, GIT_SOURCE_ID, t1 + GIT_POLICY.ttl_ms + 1)
        .await
        .unwrap();
    assert_eq!(stale_after_reset.freshness, DataFreshness::Stale);
    let project_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM projects")
        .fetch_one(database.pool())
        .await
        .unwrap();
    let path_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM project_paths")
        .fetch_one(database.pool())
        .await
        .unwrap();
    assert_eq!(project_count, 1);
    assert_eq!(path_count, 1);
}

#[tokio::test]
async fn git_partial_refresh_only_advances_confirmed_scopes() {
    let (_app_data, database) = open_db().await;
    let repo_a = tempdir().unwrap();
    let repo_b = tempdir().unwrap();
    init_repo(repo_a.path());
    init_repo(repo_b.path());
    let project_a = confirm_candidate(&database, repo_a.path().to_str().unwrap(), 1_000)
        .await
        .unwrap()
        .project;
    let project_b = confirm_candidate(&database, repo_b.path().to_str().unwrap(), 1_000)
        .await
        .unwrap()
        .project;
    let scope_a = format!("project_path:{}", project_a.paths[0].id);
    let scope_b = format!("project_path:{}", project_b.paths[0].id);

    let t0 = 2_000;
    let first = refresh_source(&database, GIT_SOURCE_ID, t0).await.unwrap();
    assert_eq!(
        first.latest_sync.as_ref().unwrap().result,
        SyncResult::Succeeded
    );
    assert_eq!(first.scopes.len(), 2);

    fs::remove_dir_all(repo_b.path()).unwrap();
    let t1 = t0 + 100;
    let partial = refresh_source(&database, GIT_SOURCE_ID, t1).await.unwrap();
    assert_eq!(partial.health.status, SourceHealthStatus::Available);
    let latest = partial.latest_sync.as_ref().unwrap();
    assert_eq!(latest.result, SyncResult::Partial);
    let coverage_a = latest
        .coverage
        .iter()
        .find(|coverage| coverage.scope_key == scope_a)
        .unwrap();
    let coverage_b = latest
        .coverage
        .iter()
        .find(|coverage| coverage.scope_key == scope_b)
        .unwrap();
    assert!(coverage_a.refreshed);
    assert_eq!(coverage_a.confirmed_at, Some(t1));
    assert!(!coverage_b.refreshed);
    assert_eq!(coverage_b.confirmed_at, None);
    assert!(coverage_b.reason.is_some());

    let scope_view_a = partial
        .scopes
        .iter()
        .find(|scope| scope.scope_key == scope_a)
        .unwrap();
    let scope_view_b = partial
        .scopes
        .iter()
        .find(|scope| scope.scope_key == scope_b)
        .unwrap();
    assert_eq!(scope_view_a.last_confirmed_at, Some(t1));
    assert!(scope_view_a.refreshed_in_latest);
    assert_eq!(scope_view_b.last_confirmed_at, Some(t0));
    assert!(!scope_view_b.refreshed_in_latest);
    assert!(scope_view_b.reason.is_some());
    assert_eq!(partial.freshness, DataFreshness::Fresh);

    let at = get_source(&database, GIT_SOURCE_ID, t0 + GIT_POLICY.ttl_ms + 1)
        .await
        .unwrap();
    let scope_a_at = at
        .scopes
        .iter()
        .find(|scope| scope.scope_key == scope_a)
        .unwrap();
    let scope_b_at = at
        .scopes
        .iter()
        .find(|scope| scope.scope_key == scope_b)
        .unwrap();
    assert_eq!(scope_a_at.freshness, DataFreshness::Fresh);
    assert_eq!(scope_b_at.freshness, DataFreshness::Stale);
    assert_eq!(at.freshness, DataFreshness::Stale);
}

#[tokio::test]
async fn failed_sync_does_not_rewrite_health_or_freshness_within_ttl() {
    let (_app_data, database) = open_db().await;
    let repo = tempdir().unwrap();
    init_repo(repo.path());
    confirm_candidate(&database, repo.path().to_str().unwrap(), 1_000)
        .await
        .unwrap();

    let t0 = 2_000;
    let first = refresh_source(&database, GIT_SOURCE_ID, t0).await.unwrap();
    assert_eq!(first.health.status, SourceHealthStatus::Available);
    fs::remove_dir_all(repo.path()).unwrap();

    let t1 = t0 + 100;
    let failed = refresh_source(&database, GIT_SOURCE_ID, t1).await.unwrap();
    assert_eq!(failed.health.status, SourceHealthStatus::Available);
    let latest = failed.latest_sync.as_ref().unwrap();
    assert_eq!(latest.result, SyncResult::Failed);
    assert!(latest.error.is_some());
    assert!(latest.coverage.iter().all(|coverage| !coverage.refreshed));
    assert_eq!(failed.last_success_at, Some(t0));
    assert_eq!(failed.freshness, DataFreshness::Fresh);
    assert_eq!(failed.scopes[0].last_confirmed_at, Some(t0));

    let stale = get_source(&database, GIT_SOURCE_ID, t0 + failed.ttl_ms + 1)
        .await
        .unwrap();
    assert_eq!(stale.health.status, SourceHealthStatus::Available);
    assert_eq!(
        stale.latest_sync.as_ref().unwrap().result,
        SyncResult::Failed
    );
    assert_eq!(stale.freshness, DataFreshness::Stale);
}

#[tokio::test]
async fn scanner_scan_records_success_partial_and_failure_without_masking_health() {
    let (_app_data, database) = open_db().await;
    let scan_root = tempdir().unwrap();
    init_repo(&scan_root.path().join("repo-a"));

    let t0 = 1_000;
    let first = scan_directory(&database, scan_root.path().to_str().unwrap(), t0)
        .await
        .unwrap();
    assert_eq!(first.candidates.len(), 1);
    let scanner = get_source(&database, PROJECT_SCANNER_SOURCE_ID, t0)
        .await
        .unwrap();
    assert_eq!(scanner.health.status, SourceHealthStatus::Available);
    let latest = scanner.latest_sync.as_ref().unwrap();
    assert_eq!(latest.result, SyncResult::Succeeded);
    assert_eq!(latest.coverage.len(), 1);
    assert!(latest.coverage[0].refreshed);
    assert_eq!(latest.coverage[0].confirmed_at, Some(t0));
    assert_eq!(scanner.last_success_at, Some(t0));
    assert_eq!(scanner.scopes.len(), 1);
    assert_eq!(scanner.scopes[0].freshness, DataFreshness::Fresh);

    fs::create_dir_all(scan_root.path().join("broken").join(".git")).unwrap();
    let t1 = t0 + 50;
    let second = scan_directory(&database, scan_root.path().to_str().unwrap(), t1)
        .await
        .unwrap();
    assert!(second
        .warnings
        .iter()
        .any(|warning| warning.code == "not-a-worktree"));
    let scanner_partial = get_source(&database, PROJECT_SCANNER_SOURCE_ID, t1)
        .await
        .unwrap();
    let latest = scanner_partial.latest_sync.as_ref().unwrap();
    assert_eq!(latest.result, SyncResult::Partial);
    assert!(latest.coverage.iter().any(|coverage| coverage.refreshed));
    assert!(latest
        .coverage
        .iter()
        .any(|coverage| !coverage.refreshed && coverage.reason.is_some()));
    assert_eq!(scanner_partial.health.status, SourceHealthStatus::Available);
    assert_eq!(scanner_partial.last_success_at, Some(t1));

    let missing = scan_root.path().join("does-not-exist");
    let t2 = t1 + 50;
    let error = scan_directory(&database, missing.to_str().unwrap(), t2)
        .await
        .unwrap_err();
    assert_eq!(error.code, "scan-root-unavailable");
    let scanner_failed = get_source(&database, PROJECT_SCANNER_SOURCE_ID, t2)
        .await
        .unwrap();
    assert_eq!(scanner_failed.health.status, SourceHealthStatus::Available);
    let latest = scanner_failed.latest_sync.as_ref().unwrap();
    assert_eq!(latest.result, SyncResult::Failed);
    assert_eq!(latest.error.as_ref().unwrap().code, "scan-root-unavailable");
    assert_eq!(scanner_failed.last_success_at, Some(t1));
    assert_eq!(scanner_failed.freshness, DataFreshness::Fresh);
    assert_eq!(scanner_failed.history.len(), 3);
}

#[tokio::test]
async fn scanner_refresh_reuses_last_root_and_reports_unavailable_root() {
    let (_app_data, database) = open_db().await;

    let uninitialized = refresh_source(&database, PROJECT_SCANNER_SOURCE_ID, 500)
        .await
        .unwrap();
    assert_eq!(uninitialized.health.status, SourceHealthStatus::Unknown);
    assert!(uninitialized.health.reason.is_some());
    assert_eq!(
        uninitialized.latest_sync.as_ref().unwrap().result,
        SyncResult::Failed
    );
    assert_eq!(uninitialized.last_success_at, None);
    assert_eq!(uninitialized.freshness, DataFreshness::Unverified);

    let scan_root = tempdir().unwrap();
    init_repo(&scan_root.path().join("repo-a"));
    let t0 = 1_000;
    scan_directory(&database, scan_root.path().to_str().unwrap(), t0)
        .await
        .unwrap();
    let t1 = t0 + 100;
    let refreshed = refresh_source(&database, PROJECT_SCANNER_SOURCE_ID, t1)
        .await
        .unwrap();
    assert_eq!(refreshed.health.status, SourceHealthStatus::Available);
    assert_eq!(
        refreshed.latest_sync.as_ref().unwrap().result,
        SyncResult::Succeeded
    );
    // one failed attempt before a root was configured, then the scan and this refresh
    assert_eq!(refreshed.history.len(), 3);
    assert_eq!(refreshed.last_success_at, Some(t1));
    let ttl_ms = refreshed.ttl_ms;

    fs::remove_dir_all(scan_root.path()).unwrap();
    let t2 = t1 + 100;
    let unavailable = refresh_source(&database, PROJECT_SCANNER_SOURCE_ID, t2)
        .await
        .unwrap();
    assert_eq!(unavailable.health.status, SourceHealthStatus::Unavailable);
    assert!(unavailable.health.reason.is_some());
    assert_eq!(
        unavailable.latest_sync.as_ref().unwrap().result,
        SyncResult::Failed
    );
    assert_eq!(unavailable.last_success_at, Some(t1));
    assert_eq!(unavailable.freshness, DataFreshness::Fresh);

    let stale = get_source(&database, PROJECT_SCANNER_SOURCE_ID, t1 + ttl_ms + 1)
        .await
        .unwrap();
    assert_eq!(stale.health.status, SourceHealthStatus::Unavailable);
    assert_eq!(stale.freshness, DataFreshness::Stale);
}

#[tokio::test]
async fn cancelled_sync_result_is_visible_without_claiming_success() {
    let (_app_data, database) = open_db().await;
    sqlx::query(
        "INSERT INTO source_sync_records \
         (id, source_id, started_at, finished_at, result, error_code, error_message) \
         VALUES ('cancelled-1', ?, 100, 110, 'CANCELLED', 'cancelled', '用户取消')",
    )
    .bind(GIT_SOURCE_ID)
    .execute(database.pool())
    .await
    .unwrap();

    let view = get_source(&database, GIT_SOURCE_ID, 200).await.unwrap();
    let latest = view.latest_sync.as_ref().unwrap();
    assert_eq!(latest.result, SyncResult::Cancelled);
    assert_eq!(latest.error.as_ref().unwrap().code, "cancelled");
    assert_eq!(view.freshness, DataFreshness::Unverified);
    assert_eq!(view.health.status, SourceHealthStatus::Unknown);
}

#[tokio::test]
async fn repeated_unchanged_scanner_scan_advances_only_confirmation() {
    let (_app_data, database) = open_db().await;
    let scan_root = tempdir().unwrap();
    init_repo(&scan_root.path().join("repo-a"));
    let root_text = scan_root.path().to_str().unwrap();

    let t0 = 1_000;
    let first = scan_directory(&database, root_text, t0).await.unwrap();
    let first_view = get_source(&database, PROJECT_SCANNER_SOURCE_ID, t0)
        .await
        .unwrap();
    let t1 = t0 + 1_000;
    let second = scan_directory(&database, root_text, t1).await.unwrap();

    assert_eq!(first.candidates.len(), 1);
    assert_eq!(second.candidates.len(), 1);
    assert_eq!(
        second.candidates[0].root_path,
        first.candidates[0].root_path
    );
    let view = get_source(&database, PROJECT_SCANNER_SOURCE_ID, t1)
        .await
        .unwrap();
    assert_eq!(
        view.latest_sync.as_ref().unwrap().result,
        SyncResult::Succeeded
    );
    assert_eq!(view.history.len(), 2);
    assert_eq!(first_view.last_success_at, Some(t0));
    assert_eq!(view.last_success_at, Some(t1));
    assert_eq!(view.scopes[0].last_confirmed_at, Some(t1));
    assert_eq!(view.freshness, DataFreshness::Fresh);
    let at_boundary = get_source(&database, PROJECT_SCANNER_SOURCE_ID, t1 + view.ttl_ms)
        .await
        .unwrap();
    assert_eq!(at_boundary.freshness, DataFreshness::Fresh);
    let stale = get_source(&database, PROJECT_SCANNER_SOURCE_ID, t1 + view.ttl_ms + 1)
        .await
        .unwrap();
    assert_eq!(stale.freshness, DataFreshness::Stale);
    assert_eq!(stale.last_success_at, Some(t1));

    // 0006 adds the internal ActivityEvent table, but scanner discovery still persists no
    // snapshot/ActivityEvent: no event is fabricated for a successful unchanged scan.
    let activity_rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM activity_events")
        .fetch_one(database.pool())
        .await
        .unwrap();
    assert_eq!(activity_rows, 0);
}
