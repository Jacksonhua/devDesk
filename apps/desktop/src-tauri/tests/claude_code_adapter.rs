use std::fs;
use std::path::{Path, PathBuf};

use devdesk_lib::agents::AgentAdapter;
use devdesk_lib::claude_code::ClaudeCodeAdapter;
use serde_json::{json, Value};
use tempfile::tempdir;

fn line(value: Value) -> String {
    serde_json::to_string(&value).unwrap()
}

fn record(kind: &str, session: &str, timestamp: &str, cwd: &str, version: &str) -> String {
    line(json!({
        "type": kind,
        "sessionId": session,
        "timestamp": timestamp,
        "cwd": cwd,
        "version": version,
        "uuid": format!("uuid-{timestamp}"),
        "message": {
            "role": if kind == "assistant" { "assistant" } else { "user" },
            "content": [{"type": "text", "text": "BODY-PROBE-NEVER-STORE"}]
        }
    }))
}

fn write_jsonl(path: &Path, lines: &[String]) {
    fs::write(path, format!("{}\n", lines.join("\n"))).unwrap();
}

#[tokio::test]
async fn reads_only_whitelisted_claude_metadata_and_keeps_status_unknown() {
    let root = tempdir().unwrap();
    let home = root.path().join("claude-home");
    let project = home.join("projects").join("encoded-project");
    fs::create_dir_all(&project).unwrap();
    let path = project.join("not-the-session-id.jsonl");
    let cwd = r"C:\work\claude-demo";
    let session = "session-from-record";
    let lines = vec![
        record("user", session, "2026-12-19T05:08:29.539Z", cwd, "2.1.185"),
        line(json!({
            "type": "assistant", "sessionId": session,
            "timestamp": "2026-12-19T05:09:00.000Z", "cwd": cwd, "version": "2.1.185",
            "message": {"role": "assistant", "content": [{"type": "tool_use", "input": "TOOL-OUTPUT-PROBE"}], "stop_reason": "end_turn"}
        })),
        line(json!({
            "type": "system", "subtype": "turn_duration", "sessionId": session,
            "timestamp": "2026-12-19T05:09:30.000Z", "cwd": cwd, "version": "2.1.185",
            "content": "BODY-PROBE-NEVER-STORE", "isMeta": true
        })),
        line(json!({
            "type": "ai-title", "sessionId": session, "aiTitle": "Explicit source title"
        })),
        line(json!({"type": "file-history-snapshot", "messageId": "m1", "snapshot": {}})),
        line(json!({
            "type": "assistant", "sessionId": session,
            "timestamp": "2026-12-19T05:10:00.000Z", "cwd": cwd, "version": "2.1.185",
            "isApiErrorMessage": true, "error": "BODY-PROBE-NEVER-STORE",
            "message": {"role": "assistant", "content": "API probe"}
        })),
        line(json!({
            "type": "last-prompt", "sessionId": session, "lastPrompt": "BODY-PROBE-NEVER-STORE"
        })),
    ];
    write_jsonl(&path, &lines);
    let before = fs::read(&path).unwrap();
    let adapter = ClaudeCodeAdapter::with_paths(home, PathBuf::from("unused-claude.exe"));
    let scan = adapter.scan().await.unwrap();
    assert_eq!(scan.files_seen, 1);
    assert_eq!(scan.failed_files, 0);
    assert_eq!(scan.sessions.len(), 1);
    let session = &scan.sessions[0];
    assert_eq!(session.external_session_id, "session-from-record");
    assert_eq!(session.title.as_deref(), Some("Explicit source title"));
    assert_eq!(session.working_directory.as_deref(), Some(cwd));
    assert_eq!(session.source_group_label.as_deref(), Some("claude-demo"));
    assert_eq!(
        session.source_group_key.as_deref(),
        Some(r"c:\work\claude-demo")
    );
    assert_eq!(session.started_at, Some(1_797_656_909_539));
    assert_eq!(session.last_activity_at, Some(1_797_657_000_000));
    assert!(session.status_observations.is_empty());
    assert!(session.status_scan_complete);
    assert_eq!(session.ended_at, None);
    assert!(session.last_activity_at > session.started_at);
    let serialized = format!("{scan:?}");
    assert!(!serialized.contains("BODY-PROBE-NEVER-STORE"));
    assert!(!serialized.contains("TOOL-OUTPUT-PROBE"));
    assert_eq!(
        fs::read(&path).unwrap(),
        before,
        "scan never edits Claude files"
    );
}

#[tokio::test]
async fn malformed_or_truncated_lines_are_partial_but_do_not_drop_valid_metadata() {
    let root = tempdir().unwrap();
    let home = root.path().join("claude-home");
    let project = home.join("projects").join("encoded-project");
    fs::create_dir_all(&project).unwrap();
    let path = project.join("partial.jsonl");
    let cwd = r"C:\work\claude-partial";
    let session = "session-partial";
    let huge_content = "P".repeat(500_000);
    let lines = vec![
        record("user", session, "2026-12-19T05:00:00.000Z", cwd, "2.1.185"),
        "{\"type\":\"assistant\",\"sessionId\":\"session-partial\",".to_string(),
        line(json!({
            "type": "assistant", "sessionId": session,
            "timestamp": "2026-12-19T05:01:00.000Z", "cwd": cwd, "version": "2.1.185",
            "message": {"role": "assistant", "content": [{"type": "text", "text": huge_content}]}
        })),
        line(
            json!({"type": "ai-title", "sessionId": session, "aiTitle": "Title after corrupt line"}),
        ),
        record("user", session, "2026-12-19T05:02:00.000Z", cwd, "2.1.185"),
        "{\"type\":\"user\",\"sessionId\":\"session-partial\",".to_string(),
    ];
    write_jsonl(&path, &lines);
    let adapter = ClaudeCodeAdapter::with_paths(home, PathBuf::from("unused-claude.exe"));
    let scan = adapter.scan().await.unwrap();
    assert_eq!(scan.failed_files, 1);
    assert_eq!(
        scan.error.as_ref().unwrap().code,
        "claude-transcript-partial"
    );
    assert_eq!(scan.sessions.len(), 1);
    let session = &scan.sessions[0];
    assert_eq!(session.external_session_id, "session-partial");
    assert_eq!(session.title.as_deref(), Some("Title after corrupt line"));
    assert!(session.started_at.is_some());
    assert!(session.last_activity_at > session.started_at);
    assert_eq!(session.status_observations.len(), 0);
    assert!(!format!("{scan:?}").contains("PPPPPPPP"));
}

#[tokio::test]
async fn missing_metadata_and_unsupported_record_versions_are_handled_honestly() {
    let root = tempdir().unwrap();
    let home = root.path().join("claude-home");
    let project = home.join("projects").join("encoded-project");
    fs::create_dir_all(&project).unwrap();
    let path = project.join("versions.jsonl");
    let lines = vec![
        line(json!({"type": "user", "sessionId": "session-minimal", "version": "2.1.185"})),
        line(json!({
            "type": "user", "sessionId": "session-unsupported",
            "cwd": r"C:\work\old", "version": "2.1.184",
            "timestamp": "2026-12-19T05:00:00.000Z"
        })),
        line(json!({
            "type": "user", "sessionId": "session-version-unknown",
            "cwd": r"C:\work\unknown", "timestamp": "2026-12-19T05:00:00.000Z"
        })),
    ];
    write_jsonl(&path, &lines);
    let adapter = ClaudeCodeAdapter::with_paths(home, PathBuf::from("unused-claude.exe"));
    let scan = adapter.scan().await.unwrap();
    assert_eq!(scan.sessions.len(), 1);
    let session = &scan.sessions[0];
    assert_eq!(session.external_session_id, "session-minimal");
    assert_eq!(session.title, None);
    assert_eq!(session.working_directory, None);
    assert_eq!(session.source_group_key, None);
    assert_eq!(session.started_at, None);
    assert_eq!(session.last_activity_at, None);
    assert_eq!(scan.failed_files, 1);
    assert_eq!(
        scan.error.as_ref().unwrap().code,
        "claude-record-version-unsupported"
    );
}
