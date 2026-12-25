//! Repeatable local calibration probe for task 0034.
//!
//! Run with a dedicated target directory:
//! `cargo run --release --example performance_probe`.
//! The probe uses only temporary synthetic data. It never reads a user's real
//! project, Agent data, GitHub credentials or DevDesk database.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use devdesk_lib::activity::list_visible_activity_events;
use devdesk_lib::agents::refresh_agent_source;
use devdesk_lib::database::{self, initialize_database, Database};
use devdesk_lib::github_repo_api::GitHubRepoSnapshot;
use devdesk_lib::github_repo_repository::GitHubRepoStore;
use devdesk_lib::projects::{confirm_candidate, scan_directory};
use devdesk_lib::source_repository::SourceRepository;
use devdesk_lib::sources::{
    get_source, list_sources, refresh_source, GIT_SOURCE_ID, PROJECT_SCANNER_SOURCE_ID,
};
use devdesk_lib::tasks::{create_task, list_tasks};
use serde_json::json;
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode};
use sqlx::{Connection, SqliteConnection};
use tempfile::tempdir;

const REPO_COUNT: usize = 24;
const COMMITS_PER_REPO: usize = 5;
const SESSIONS_PER_PROVIDER: usize = 500;
const TASK_COUNT: usize = 1_000;
const ACTIVITY_COUNT: usize = 10_000;

struct Phase {
    name: &'static str,
    ms: f64,
    detail: String,
}

struct Sizes {
    logical_bytes: i64,
    disk_bytes: u64,
}

fn elapsed_ms(started: Instant) -> f64 {
    started.elapsed().as_secs_f64() * 1_000.0
}

fn unix_now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_millis() as i64)
        .unwrap_or(0)
}

fn record(phases: &mut Vec<Phase>, name: &'static str, started: Instant, detail: String) {
    let ms = elapsed_ms(started);
    println!("{name}: {ms:.3} ms  {detail}");
    phases.push(Phase { name, ms, detail });
}

async fn checkpoint_and_sizes(database: &Database) -> Sizes {
    let _ = sqlx::query("PRAGMA wal_checkpoint(TRUNCATE)")
        .fetch_optional(database.pool())
        .await;
    let page_count: i64 = sqlx::query_scalar("PRAGMA page_count")
        .fetch_one(database.pool())
        .await
        .expect("page_count");
    let page_size: i64 = sqlx::query_scalar("PRAGMA page_size")
        .fetch_one(database.pool())
        .await
        .expect("page_size");
    let main = database.path();
    let wal = PathBuf::from(format!("{}-wal", main.display()));
    let shm = PathBuf::from(format!("{}-shm", main.display()));
    let disk_bytes = [main.to_path_buf(), wal, shm]
        .iter()
        .filter_map(|path| fs::metadata(path).ok())
        .map(|metadata| metadata.len())
        .sum();
    Sizes {
        logical_bytes: page_count.saturating_mul(page_size),
        disk_bytes,
    }
}

fn git_ok(directory: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .args(args)
        .current_dir(directory)
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()
        .expect("git must be available for the calibration probe");
    assert!(
        output.status.success(),
        "git {:?} failed in {}: {}",
        args,
        directory.display(),
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).trim().to_string()
}

fn create_git_fixture(root: &Path) -> Vec<PathBuf> {
    let mut repositories = Vec::with_capacity(REPO_COUNT);
    for repository_index in 0..REPO_COUNT {
        let repository = root.join(format!("repo-{repository_index:02}"));
        fs::create_dir_all(&repository).unwrap();
        git_ok(&repository, &["init", "-b", "main"]);
        git_ok(&repository, &["config", "user.name", "DevDesk Probe"]);
        git_ok(
            &repository,
            &["config", "user.email", "probe@example.invalid"],
        );
        git_ok(&repository, &["config", "commit.gpgsign", "false"]);
        git_ok(&repository, &["config", "core.autocrlf", "false"]);
        for commit_index in 0..COMMITS_PER_REPO {
            let file = repository.join(format!("note-{commit_index:02}.txt"));
            fs::write(
                &file,
                format!(
                    "Synthetic DevDesk calibration repository {repository_index}, change {commit_index}\n"
                ),
            )
            .unwrap();
            git_ok(&repository, &["add", "."]);
            git_ok(
                &repository,
                &["commit", "-m", &format!("probe commit {commit_index}")],
            );
        }
        repositories.push(repository);
    }
    repositories
}

fn make_codex_home(base: &Path) -> PathBuf {
    let home = base.join("codex-home");
    let sessions = home.join("sessions").join("2026").join("12").join("25");
    fs::create_dir_all(&sessions).unwrap();
    for index in 0..SESSIONS_PER_PROVIDER {
        let content = format!(
            "{{\"timestamp\":\"2026-12-25T10:00:00Z\",\"type\":\"session_meta\",\"payload\":{{\"id\":\"codex-{index:04}\",\"session_id\":\"codex-{index:04}\",\"timestamp\":\"2026-12-25T10:00:00Z\",\"cwd\":\"C:\\\\work\\\\probe-{index:04}\",\"cli_version\":\"0.180.0-alpha.5\"}}}}\n{{\"type\":\"response_item\",\"payload\":{{\"content\":\"SYNTHETIC-BODY-MUST-NOT-BE-PERSISTED\"}}}}\n"
        );
        fs::write(sessions.join(format!("rollout-{index:04}.jsonl")), content).unwrap();
    }
    home
}

fn make_claude_home(base: &Path) -> PathBuf {
    let home = base.join("claude-home");
    let project = home.join("projects").join("probe-project");
    fs::create_dir_all(&project).unwrap();
    for index in 0..SESSIONS_PER_PROVIDER {
        let record = json!({
            "type": "user",
            "sessionId": format!("claude-{index:04}"),
            "timestamp": "2026-12-25T10:00:00.000Z",
            "cwd": format!(r"C:\work\probe-{index:04}"),
            "version": "2.1.185",
            "message": {"role": "user", "content": "SYNTHETIC-BODY-MUST-NOT-BE-PERSISTED"}
        });
        fs::write(
            project.join(format!("claude-{index:04}.jsonl")),
            format!("{}\n", serde_json::to_string(&record).unwrap()),
        )
        .unwrap();
    }
    home
}

fn make_dsh_home(base: &Path) -> PathBuf {
    let home = base.join("dsh-home");
    for index in 0..SESSIONS_PER_PROVIDER {
        let directory = home
            .join("sessions")
            .join(format!("--C-work-probe-{index:04}--"))
            .join(format!("dsh-{index:04}"));
        fs::create_dir_all(&directory).unwrap();
        let header = json!({
            "type": "session",
            "version": 4,
            "id": format!("dsh-{index:04}"),
            "createdAt": 1_798_000_000_000_i64,
            "cwd": format!(r"C:\work\probe-{index:04}"),
            "origin": "user",
            "agentPreset": "standard"
        });
        let line = format!("{}\n", serde_json::to_string(&header).unwrap());
        fs::write(
            directory.join("session.v4.jsonl.zstd"),
            zstd::encode_all(line.as_bytes(), 0).unwrap(),
        )
        .unwrap();
    }
    home
}

async fn make_opencode_home(base: &Path) -> PathBuf {
    let xdg = base.join("xdg-data");
    let home = xdg.join("opencode");
    fs::create_dir_all(&home).unwrap();
    let database_path = home.join("opencode.db");
    let options = SqliteConnectOptions::new()
        .filename(&database_path)
        .create_if_missing(true)
        .journal_mode(SqliteJournalMode::Wal);
    let mut connection = SqliteConnection::connect_with(&options).await.unwrap();
    for statement in [
        "CREATE TABLE project (id TEXT PRIMARY KEY NOT NULL, name TEXT, worktree TEXT NOT NULL)",
        "CREATE TABLE session_v2 (id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, \
         title TEXT, directory TEXT NOT NULL, version TEXT NOT NULL, time_created INTEGER NOT NULL, \
         time_updated INTEGER NOT NULL, time_busy INTEGER, time_idle INTEGER, \
         idle_outcome TEXT, body_probe TEXT)",
    ] {
        sqlx::query(statement)
            .execute(&mut connection)
            .await
            .unwrap();
    }
    sqlx::query("INSERT INTO project (id, name, worktree) VALUES ('probe-project', NULL, 'C:\\work\\probe')")
        .execute(&mut connection)
        .await
        .unwrap();
    for index in 0..SESSIONS_PER_PROVIDER {
        sqlx::query(
            "INSERT INTO session_v2 (id, project_id, title, directory, version, time_created, \
             time_updated, time_busy, time_idle, idle_outcome, body_probe) \
             VALUES (?, 'probe-project', ?, ?, '2.4.1', ?, ?, NULL, NULL, 'succeeded', 'SYNTHETIC-BODY')",
        )
        .bind(format!("opencode-{index:04}"))
        .bind(format!("Synthetic OpenCode session {index:04}"))
        .bind(format!(r"C:\work\probe-{index:04}"))
        .bind(1_798_000_000_000_i64 + index as i64)
        .bind(1_798_000_001_000_i64 + index as i64)
        .execute(&mut connection)
        .await
        .unwrap();
    }
    connection.close().await.unwrap();
    xdg
}

async fn insert_extra_activity(database: &Database, now: i64) {
    let mut transaction = database.pool().begin().await.unwrap();
    for index in 0..(ACTIVITY_COUNT - TASK_COUNT) {
        sqlx::query(
            "INSERT INTO activity_events \
             (id, project_id, source_type, source_id, event_type, title, description, payload_json, \
              occurred_at, collected_at, time_source, is_backfilled, dedupe_key) \
             VALUES (?, NULL, 'GIT', 'performance-probe', 'GIT_WORKTREE_CHANGED', ?, ?, ?, ?, ?, ?, 0, ?)",
        )
        .bind(format!("probe-event-{index:05}"))
        .bind(format!("Synthetic observed change {index:05}"))
        .bind(Option::<&str>::None)
        .bind(r#"{"kind":"synthetic-probe"}"#)
        .bind(now - index as i64 * 1_000)
        .bind(now - index as i64 * 1_000)
        .bind(Option::<&str>::None)
        .bind(format!("probe:event:{index:05}"))
        .execute(&mut *transaction)
        .await
        .unwrap();
    }
    transaction.commit().await.unwrap();
}

fn github_snapshot(index: usize) -> GitHubRepoSnapshot {
    GitHubRepoSnapshot {
        repository_id: format!("{}", 100_000 + index),
        owner_login: "synthetic-owner".to_string(),
        name: format!("repo-{index:03}"),
        full_name: format!("synthetic-owner/repo-{index:03}"),
        html_url: format!("https://github.com/synthetic-owner/repo-{index:03}"),
        description: Some("Synthetic repository for the 0034 calibration probe".to_string()),
        private: false,
        fork: false,
        archived: false,
        visibility: "public".to_string(),
        default_branch: Some("main".to_string()),
        source_created_at: Some(1_700_000_000_000),
        source_updated_at: Some(1_798_000_000_000),
        source_pushed_at: Some(1_798_000_000_000),
    }
}

#[tokio::main]
async fn main() {
    let root = tempdir().expect("temporary synthetic workspace");
    let base = root.path();
    let app_data = base.join("app-data");
    let mut phases = Vec::new();

    let started = Instant::now();
    let database = initialize_database(&app_data)
        .await
        .expect("cold migration");
    let migrated_sizes = checkpoint_and_sizes(&database).await;
    record(
        &mut phases,
        "startup_cold_migrations",
        started,
        format!(
            "migrations={} logicalBytes={} diskBytes={}",
            database::migration_summary().1,
            migrated_sizes.logical_bytes,
            migrated_sizes.disk_bytes
        ),
    );
    database.close().await;

    let started = Instant::now();
    let database = initialize_database(&app_data).await.expect("warm startup");
    record(&mut phases, "startup_warm_open", started, String::new());

    let workspace = base.join("workspace");
    fs::create_dir_all(&workspace).unwrap();
    let repository_started = Instant::now();
    let repositories = create_git_fixture(&workspace);
    record(
        &mut phases,
        "fixture_create_git_repositories",
        repository_started,
        format!(
            "repositories={} commitsPerRepository={}",
            REPO_COUNT, COMMITS_PER_REPO
        ),
    );

    let now = unix_now_ms();
    let started = Instant::now();
    let first_scan = scan_directory(&database, workspace.to_str().unwrap(), now)
        .await
        .expect("first synthetic scanner run");
    record(
        &mut phases,
        "scanner_first_scan",
        started,
        format!(
            "candidates={} warnings={}",
            first_scan.candidates.len(),
            first_scan.warnings.len()
        ),
    );

    for (index, candidate) in first_scan.candidates.iter().enumerate() {
        confirm_candidate(&database, &candidate.root_path, now + index as i64)
            .await
            .expect("confirm synthetic candidate");
    }

    let started = Instant::now();
    let git_initial = refresh_source(&database, GIT_SOURCE_ID, now + 100)
        .await
        .unwrap();
    record(
        &mut phases,
        "git_initial_refresh",
        started,
        format!(
            "scopes={} result={:?}",
            git_initial.scopes.len(),
            git_initial.latest_sync.as_ref().map(|sync| sync.result)
        ),
    );

    let started = Instant::now();
    let git_unchanged = refresh_source(&database, GIT_SOURCE_ID, now + 200)
        .await
        .unwrap();
    record(
        &mut phases,
        "git_unchanged_refresh",
        started,
        format!(
            "history={} result={:?}",
            git_unchanged.history.len(),
            git_unchanged.latest_sync.as_ref().map(|sync| sync.result)
        ),
    );

    fs::write(
        repositories[0].join("changed-after-calibration.txt"),
        "synthetic changed content\n",
    )
    .unwrap();
    git_ok(&repositories[0], &["add", "."]);
    git_ok(&repositories[0], &["commit", "-m", "probe change"]);
    let started = Instant::now();
    let git_changed = refresh_source(&database, GIT_SOURCE_ID, now + 300)
        .await
        .unwrap();
    record(
        &mut phases,
        "git_changed_refresh",
        started,
        format!(
            "scopes={} result={:?}",
            git_changed.scopes.len(),
            git_changed.latest_sync.as_ref().map(|sync| sync.result)
        ),
    );

    let started = Instant::now();
    let scanner_repeat = refresh_source(&database, PROJECT_SCANNER_SOURCE_ID, now + 400)
        .await
        .unwrap();
    record(
        &mut phases,
        "scanner_unchanged_refresh",
        started,
        format!(
            "scopes={} result={:?}",
            scanner_repeat.scopes.len(),
            scanner_repeat.latest_sync.as_ref().map(|sync| sync.result)
        ),
    );

    let codex_home = make_codex_home(base);
    let claude_home = make_claude_home(base);
    let dsh_home = make_dsh_home(base);
    let xdg_data = make_opencode_home(base).await;
    std::env::set_var("CODEX_HOME", &codex_home);
    std::env::set_var("CLAUDE_CONFIG_DIR", &claude_home);
    std::env::set_var("DSH_HOME", &dsh_home);
    std::env::set_var("XDG_DATA_HOME", &xdg_data);

    let agent_sources = [
        ("agent_codex", "codex", "codex"),
        ("agent_opencode", "opencode", "opencode"),
        ("agent_claude_code", "claude_code", "claude"),
        ("agent_dsh", "dsh", "dsh"),
    ];
    for (source_id, provider_key, label) in agent_sources {
        let row = SourceRepository::new(database.pool())
            .get_row(source_id)
            .await
            .unwrap()
            .expect("seeded Agent Source");
        let started = Instant::now();
        refresh_agent_source(&database, &row, now + 500 + label.len() as i64)
            .await
            .unwrap_or_else(|error| panic!("{label} refresh failed: {error}"));
        let count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM agent_sessions WHERE provider_id = \
             (SELECT id FROM agent_providers WHERE provider_key = ?)",
        )
        .bind(provider_key)
        .fetch_one(database.pool())
        .await
        .unwrap();
        let source = get_source(&database, source_id, now + 500).await.unwrap();
        let name = match label {
            "codex" => "agent_codex_first_refresh",
            "opencode" => "agent_opencode_first_refresh",
            "claude" => "agent_claude_code_first_refresh",
            _ => "agent_dsh_first_refresh",
        };
        record(
            &mut phases,
            name,
            started,
            format!(
                "sessions={count} result={:?}",
                source.latest_sync.as_ref().map(|sync| sync.result)
            ),
        );

        let started = Instant::now();
        refresh_agent_source(&database, &row, now + 600 + label.len() as i64)
            .await
            .unwrap_or_else(|error| panic!("{label} unchanged refresh failed: {error}"));
        let unchanged = get_source(&database, source_id, now + 600).await.unwrap();
        let name = match label {
            "codex" => "agent_codex_unchanged_refresh",
            "opencode" => "agent_opencode_unchanged_refresh",
            "claude" => "agent_claude_code_unchanged_refresh",
            _ => "agent_dsh_unchanged_refresh",
        };
        record(
            &mut phases,
            name,
            started,
            format!(
                "sessions={count} result={:?}",
                unchanged.latest_sync.as_ref().map(|sync| sync.result)
            ),
        );
    }

    // GitHub network latency is intentionally excluded from this repeatable local probe.
    // This measures the repository snapshot persistence path without credentials/network.
    let started = Instant::now();
    for index in 0..100 {
        GitHubRepoStore::new(database.pool())
            .save_snapshot(
                &github_snapshot(index),
                "probe-installation",
                Some("\"probe-etag\""),
                now + 700,
            )
            .await
            .unwrap();
    }
    record(
        &mut phases,
        "github_repo_snapshot_persist_100",
        started,
        "transactions=100".to_string(),
    );

    let before_tasks = checkpoint_and_sizes(&database).await;
    let started = Instant::now();
    for index in 0..TASK_COUNT {
        create_task(
            &database,
            &format!("Synthetic calibration task {index:04}"),
            None,
            None,
            match index % 5 {
                0 => Some("URGENT"),
                1 => Some("HIGH"),
                2 => Some("MEDIUM"),
                3 => Some("LOW"),
                _ => None,
            },
            None,
            now + 1_000 + index as i64,
        )
        .await
        .expect("create synthetic Task");
    }
    record(
        &mut phases,
        "tasks_atomic_create_1000_with_activity",
        started,
        format!("tasks={TASK_COUNT}"),
    );

    let started = Instant::now();
    insert_extra_activity(&database, now + 2_000).await;
    record(
        &mut phases,
        "activity_fixture_insert_9000",
        started,
        format!("totalActivity={ACTIVITY_COUNT}"),
    );

    let started = Instant::now();
    let tasks = list_tasks(&database).await.unwrap();
    record(
        &mut phases,
        "tasks_list_large",
        started,
        format!("rows={}", tasks.len()),
    );

    let started = Instant::now();
    let activities = list_visible_activity_events(&database).await.unwrap();
    record(
        &mut phases,
        "activity_list_large",
        started,
        format!("rows={}", activities.len()),
    );

    let after_tasks = checkpoint_and_sizes(&database).await;

    // Failure boundaries use the same real services and a synthetic corrupt input.
    let bad_dir = codex_home
        .join("sessions")
        .join("2026")
        .join("12")
        .join("26");
    fs::create_dir_all(&bad_dir).unwrap();
    fs::write(bad_dir.join("rollout-corrupt.jsonl"), "not-json\n").unwrap();
    let codex_row = SourceRepository::new(database.pool())
        .get_row("agent_codex")
        .await
        .unwrap()
        .unwrap();
    let started = Instant::now();
    let partial_agent = refresh_agent_source(&database, &codex_row, now + 5_000)
        .await
        .is_ok();
    let codex_after = get_source(&database, "agent_codex", now + 5_000)
        .await
        .unwrap();
    let codex_sessions: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM agent_sessions WHERE provider_id = \
         (SELECT id FROM agent_providers WHERE provider_key = 'codex')",
    )
    .fetch_one(database.pool())
    .await
    .unwrap();
    record(
        &mut phases,
        "failure_boundary_corrupt_codex_file",
        started,
        format!(
            "returnedOk={partial_agent} sessions={codex_sessions} result={:?} error={:?}",
            codex_after.latest_sync.as_ref().map(|sync| sync.result),
            codex_after
                .latest_sync
                .as_ref()
                .and_then(|sync| sync.error.as_ref())
                .map(|error| error.code.as_str())
        ),
    );

    fs::remove_dir_all(&repositories[REPO_COUNT - 1]).unwrap();
    let started = Instant::now();
    let partial_git = refresh_source(&database, GIT_SOURCE_ID, now + 5_100)
        .await
        .unwrap();
    let refreshed = partial_git
        .latest_sync
        .as_ref()
        .map(|sync| {
            sync.coverage
                .iter()
                .filter(|coverage| coverage.refreshed)
                .count()
        })
        .unwrap_or(0);
    let coverage = partial_git
        .latest_sync
        .as_ref()
        .map(|sync| sync.coverage.len())
        .unwrap_or(0);
    record(
        &mut phases,
        "failure_boundary_missing_git_path",
        started,
        format!(
            "refreshed={refreshed}/{coverage} result={:?} health={:?}",
            partial_git.latest_sync.as_ref().map(|sync| sync.result),
            partial_git.health.status
        ),
    );

    let final_sources = list_sources(&database, now + 6_000).await.unwrap();
    let policy_rows: Vec<_> = final_sources
        .iter()
        .map(|source| {
            json!({
                "id": source.id,
                "refreshIntervalMs": source.refresh_interval_ms,
                "ttlMs": source.ttl_ms,
                "freshness": source.freshness,
            })
        })
        .collect();

    let summary = json!({
        "probe": "devdesk-0034",
        "fixture": {
            "repositories": REPO_COUNT,
            "commitsPerRepository": COMMITS_PER_REPO,
            "sessionsPerProvider": SESSIONS_PER_PROVIDER,
            "tasks": TASK_COUNT,
            "activityEvents": ACTIVITY_COUNT,
            "githubRepoSnapshots": 100,
        },
        "phases": phases.iter().map(|phase| json!({
            "name": phase.name,
            "ms": phase.ms,
            "detail": phase.detail.clone(),
        })).collect::<Vec<_>>(),
        "database": {
            "afterMigrations": {
                "logicalBytes": migrated_sizes.logical_bytes,
                "diskBytes": migrated_sizes.disk_bytes,
            },
            "beforeLargeTasks": {
                "logicalBytes": before_tasks.logical_bytes,
                "diskBytes": before_tasks.disk_bytes,
            },
            "afterLargeTasks": {
                "logicalBytes": after_tasks.logical_bytes,
                "diskBytes": after_tasks.disk_bytes,
            },
        },
        "sources": policy_rows,
    });
    println!("{}", serde_json::to_string_pretty(&summary).unwrap());
    database.close().await;
}
