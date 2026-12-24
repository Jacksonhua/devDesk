use std::fs;
use std::path::{Path, PathBuf};

use devdesk_lib::agents::AgentAdapter;
use devdesk_lib::dsh::DshAdapter;
use devdesk_lib::sources::SourceHealthStatus;
use serde_json::{json, Value};
use tempfile::tempdir;

const CWD_ALPHA: &str = r"C:\work\alpha";
const CWD_BETA: &str = r"C:\work\beta";

fn header(id: &str, cwd: &str, created_at: i64, origin: Option<&str>) -> Value {
    let mut value = json!({
        "type": "session",
        "version": 4,
        "id": id,
        "createdAt": created_at,
        "cwd": cwd,
        "isSeeded": false,
        "agentPreset": "standard",
    });
    if let Some(origin) = origin {
        value["origin"] = json!(origin);
    }
    value
}

fn write_zstd_session(root: &Path, workspace: &str, session_id: &str, lines: &[Value]) -> PathBuf {
    let dir = root.join("sessions").join(workspace).join(session_id);
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join("session.v4.jsonl.zstd");
    let text = format!(
        "{}\n",
        lines
            .iter()
            .map(|line| serde_json::to_string(line).unwrap())
            .collect::<Vec<_>>()
            .join("\n")
    );
    fs::write(&path, zstd::encode_all(text.as_bytes(), 0).unwrap()).unwrap();
    path
}

fn write_projection(home: &Path, session_id: &str, title: Value, last_prompt_at: Value) {
    let dir = home
        .join("storages")
        .join("session_projcache")
        .join("sessions");
    fs::create_dir_all(&dir).unwrap();
    let document = json!({
        "version": 7,
        "record": {
            "identity": {"formatVersion": 7, "createdAt": 1_i64, "cwd": CWD_ALPHA},
            "rows": {
                "title": {"ver": 1, "seq": 3, "val": title},
                "titleInput": {
                    "ver": 1,
                    "seq": 2,
                    "val": {
                        "first": {"seq": 1, "text": "TITLE-INPUT-PROBE-NEVER-STORE"},
                        "count": 1,
                        "lastSeq": 1
                    }
                },
                "preview": {"ver": 1, "seq": 1, "val": "PREVIEW-PROBE-NEVER-STORE"},
                "sessionListMetadata": {
                    "ver": 1,
                    "seq": 3,
                    "val": {"blank": false, "lastPromptAt": last_prompt_at}
                }
            }
        }
    });
    fs::write(
        dir.join(format!("{session_id}.json")),
        serde_json::to_vec(&document).unwrap(),
    )
    .unwrap();
}

#[tokio::test]
async fn reads_only_whitelisted_dsh_metadata_and_excludes_subagent_sessions() {
    let root = tempdir().unwrap();
    let created = 1_798_000_000_000_i64;
    let latest_prompt = created + 5_000;
    let body_probe = json!({
        "type": "event",
        "seq": 2,
        "data": {"content": "BODY-PROBE-NEVER-STORE", "toolOutput": "TOOL-OUTPUT-PROBE"}
    });
    let root_path = write_zstd_session(
        root.path(),
        "--C-work-alpha--",
        "session-root",
        &[
            header("session-root", CWD_ALPHA, created, None),
            body_probe.clone(),
            json!({"type": "event", "seq": 3, "data": {"content": "TITLE-INPUT-PROBE-NEVER-STORE"}}),
        ],
    );
    let subagent_path = write_zstd_session(
        root.path(),
        "--C-work-alpha--",
        "subagent-child",
        &[
            header("subagent-child", CWD_ALPHA, created + 1, Some("subagent")),
            body_probe.clone(),
        ],
    );
    let side_path = write_zstd_session(
        root.path(),
        "--C-work-beta--",
        "side-conversation",
        &[
            header("side-conversation", CWD_BETA, created + 2, Some("side")),
            body_probe,
        ],
    );
    write_projection(
        root.path(),
        "session-root",
        json!("  Explicit DSH title  "),
        json!(latest_prompt),
    );
    write_projection(
        root.path(),
        "subagent-child",
        json!("Hidden child title"),
        Value::Null,
    );
    write_projection(
        root.path(),
        "side-conversation",
        json!("Hidden side title"),
        Value::Null,
    );
    let before = fs::read(&root_path).unwrap();

    let adapter =
        DshAdapter::with_paths(root.path().to_path_buf(), PathBuf::from("unused-dsh.cmd"));
    let scan = adapter.scan().await.unwrap();

    assert_eq!(scan.files_seen, 3);
    assert_eq!(scan.failed_files, 0);
    assert_eq!(
        scan.sessions.len(),
        1,
        "subagent and side sessions are not sidebar rows"
    );
    let session = &scan.sessions[0];
    assert_eq!(session.external_session_id, "session-root");
    assert_eq!(session.title.as_deref(), Some("Explicit DSH title"));
    assert_eq!(session.working_directory.as_deref(), Some(CWD_ALPHA));
    assert_eq!(session.source_group_label.as_deref(), Some("alpha"));
    assert_eq!(session.source_group_key.as_deref(), Some(r"c:\work\alpha"));
    assert_eq!(session.started_at, Some(created));
    assert_eq!(session.last_activity_at, Some(latest_prompt));
    assert_eq!(session.ended_at, None);
    assert!(session.status_observations.is_empty());
    assert!(session.status_scan_complete);
    assert!(session
        .source_reference
        .as_deref()
        .unwrap()
        .ends_with("session.v4.jsonl.zstd"));

    let debug = format!("{scan:?}");
    for probe in [
        "BODY-PROBE-NEVER-STORE",
        "TOOL-OUTPUT-PROBE",
        "TITLE-INPUT-PROBE-NEVER-STORE",
        "PREVIEW-PROBE-NEVER-STORE",
        "Hidden child title",
        "Hidden side title",
    ] {
        assert!(!debug.contains(probe), "scan output leaked {probe}");
    }

    assert_eq!(
        fs::read(&root_path).unwrap(),
        before,
        "scan never edits DSH files"
    );
    assert!(subagent_path.exists() && side_path.exists());
}

#[tokio::test]
async fn missing_or_invalid_projection_cache_leaves_session_untitled_without_dropping_it() {
    let root = tempdir().unwrap();
    let created = 1_798_000_000_000_i64;
    write_zstd_session(
        root.path(),
        "--C-work-alpha--",
        "no-cache",
        &[header("no-cache", CWD_ALPHA, created, None)],
    );
    write_zstd_session(
        root.path(),
        "--C-work-alpha--",
        "bad-title",
        &[header("bad-title", CWD_ALPHA, created + 1, None)],
    );
    write_projection(root.path(), "bad-title", json!(42), json!(created + 2));
    fs::write(
        root.path()
            .join("storages/session_projcache/sessions/bad-title.json"),
        b"{\"version\":7,\"record\":{\"rows\":{\"title\":{\"val\":\"unterminated",
    )
    .unwrap();

    let adapter =
        DshAdapter::with_paths(root.path().to_path_buf(), PathBuf::from("unused-dsh.cmd"));
    let scan = adapter.scan().await.unwrap();
    assert_eq!(scan.failed_files, 0);
    assert_eq!(scan.sessions.len(), 2);
    for session in &scan.sessions {
        assert_eq!(session.title, None);
        assert_eq!(session.last_activity_at, None);
        assert!(session.status_observations.is_empty());
    }
}

#[tokio::test]
async fn invalid_or_unsupported_session_files_are_partial_and_do_not_hide_valid_metadata() {
    let root = tempdir().unwrap();
    let created = 1_798_000_000_000_i64;
    write_zstd_session(
        root.path(),
        "--C-work-alpha--",
        "valid",
        &[header("valid", CWD_ALPHA, created, None)],
    );
    let mut unsupported = header("unsupported", CWD_ALPHA, created, None);
    unsupported["version"] = json!(3);
    write_zstd_session(
        root.path(),
        "--C-work-alpha--",
        "unsupported",
        &[unsupported],
    );
    write_zstd_session(
        root.path(),
        "--C-work-alpha--",
        "wrong-type",
        &[json!({"type": "event", "id": "wrong-type", "version": 4})],
    );
    let corrupt_dir = root.path().join("sessions/--C-work-alpha--/corrupt");
    fs::create_dir_all(&corrupt_dir).unwrap();
    fs::write(corrupt_dir.join("session.v4.jsonl.zstd"), b"not zstd bytes").unwrap();

    let adapter =
        DshAdapter::with_paths(root.path().to_path_buf(), PathBuf::from("unused-dsh.cmd"));
    let scan = adapter.scan().await.unwrap();
    assert_eq!(scan.files_seen, 4);
    assert_eq!(scan.failed_files, 3);
    assert_eq!(scan.sessions.len(), 1);
    assert_eq!(scan.sessions[0].external_session_id, "valid");
    let error = scan.error.expect("partial scan reports its first reason");
    assert!(
        [
            "dsh-record-version-unsupported",
            "dsh-session-invalid",
            "dsh-session-unreadable"
        ]
        .contains(&error.code.as_str()),
        "unexpected error code {}",
        error.code
    );
}

#[tokio::test]
async fn missing_sessions_directory_is_reported_without_inventing_sessions() {
    let root = tempdir().unwrap();
    let adapter =
        DshAdapter::with_paths(root.path().to_path_buf(), PathBuf::from("unused-dsh.cmd"));
    assert_eq!(adapter.detect().health, SourceHealthStatus::Unavailable);
    assert_eq!(
        adapter.detect().reason.unwrap().code,
        "dsh-sessions-unavailable"
    );
    let error = adapter.scan().await.unwrap_err();
    assert_eq!(error.code, "dsh-sessions-unavailable");
}

#[cfg(windows)]
#[tokio::test]
async fn detects_the_verified_dsh_version_and_rejects_unverified_ones() {
    let root = tempdir().unwrap();
    fs::create_dir_all(root.path().join("sessions")).unwrap();
    let fake = root.path().join("fake-dsh.cmd");
    fs::write(&fake, "@echo off\r\necho 0.3.0-rc.4\r\n").unwrap();
    let adapter = DshAdapter::with_paths(root.path().to_path_buf(), fake.clone());
    let detection = adapter.detect();
    assert_eq!(detection.health, SourceHealthStatus::Available);
    assert_eq!(detection.version.as_deref(), Some("0.3.0-rc.4"));

    fs::write(&fake, "@echo off\r\necho 0.3.1\r\n").unwrap();
    let detection = adapter.detect();
    assert_eq!(detection.health, SourceHealthStatus::Unsupported);
    assert_eq!(detection.reason.unwrap().code, "dsh-version-unsupported");

    let missing = DshAdapter::with_paths(
        root.path().to_path_buf(),
        root.path().join("missing-dsh.cmd"),
    );
    let detection = missing.detect();
    assert_eq!(detection.health, SourceHealthStatus::Unavailable);
    assert_eq!(detection.reason.unwrap().code, "dsh-cli-missing");
}
