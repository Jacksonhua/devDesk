use std::fs;
use std::path::Path;

use devdesk_lib::logging::{format_utc_timestamp, Logger, LOG_FILE_NAME, REDACTED, REDACTED_PATH};
use serde_json::Value;
use tempfile::tempdir;

fn read_records(path: &Path) -> Vec<Value> {
    let raw = fs::read_to_string(path).expect("log file is readable");
    raw.lines()
        .map(|line| serde_json::from_str::<Value>(line).expect("every physical line is valid JSON"))
        .collect()
}

fn all_string_values<'a>(value: &'a Value, out: &mut Vec<&'a str>) {
    match value {
        Value::String(text) => out.push(text),
        Value::Array(items) => items.iter().for_each(|item| all_string_values(item, out)),
        Value::Object(map) => map.values().for_each(|item| all_string_values(item, out)),
        _ => {}
    }
}

#[test]
fn utc_timestamps_are_iso_8601_with_milliseconds() {
    assert_eq!(format_utc_timestamp(0), "1970-01-01T00:00:00.000Z");
    assert_eq!(
        format_utc_timestamp(1_704_164_645_678),
        "2024-01-02T03:04:05.678Z"
    );
    assert_eq!(
        format_utc_timestamp(1_797_610_000_000),
        "2026-12-18T16:06:40.000Z"
    );
}

#[test]
fn log_writes_one_structured_json_record_per_event_with_context() {
    let log_dir = tempdir().unwrap();
    let app_data = tempdir().unwrap();
    let logger = Logger::open(log_dir.path(), Some(app_data.path()), "9.9.9-test");
    assert!(logger.is_file_backed());

    logger.info(
        "startup.started",
        &[("phase", "init"), ("durationMs", "12")],
    );
    logger.error(
        "database.initialization_failed",
        &[
            ("phase", "migrate"),
            ("reasonCode", "migration-failed"),
            (
                "reason",
                "error returned from database: (code: 1) table persistence_checks already exists",
            ),
        ],
    );

    let raw = fs::read_to_string(log_dir.path().join(LOG_FILE_NAME)).unwrap();
    assert_eq!(raw.lines().count(), 2, "one physical line per record");
    let records = read_records(&log_dir.path().join(LOG_FILE_NAME));
    assert_eq!(records.len(), 2);

    let start = &records[0];
    assert_eq!(start["level"], "info");
    assert_eq!(start["event"], "startup.started");
    assert_eq!(start["app"], "devdesk");
    assert_eq!(start["appVersion"], "9.9.9-test");
    assert!(start["ts"].as_str().unwrap().ends_with('Z'));
    assert!(start["tsMs"].as_i64().unwrap() > 0);
    assert_eq!(start["context"]["phase"], "init");
    assert_eq!(start["context"]["durationMs"], "12");

    let failed = &records[1];
    assert_eq!(failed["level"], "error");
    assert_eq!(failed["event"], "database.initialization_failed");
    assert_eq!(failed["context"]["phase"], "migrate");
    assert_eq!(failed["context"]["reasonCode"], "migration-failed");
    assert_eq!(
        failed["context"]["reason"],
        "error returned from database: (code: 1) table persistence_checks already exists"
    );
}

#[test]
fn reopening_the_logger_appends_and_never_truncates_previous_records() {
    let log_dir = tempdir().unwrap();
    {
        let logger = Logger::open(log_dir.path(), None, "9.9.9-test");
        logger.info("startup.started", &[("session", "first")]);
    }
    {
        let logger = Logger::open(log_dir.path(), None, "9.9.9-test");
        logger.info("startup.started", &[("session", "second")]);
    }
    let records = read_records(&log_dir.path().join(LOG_FILE_NAME));
    assert_eq!(records.len(), 2);
    assert_eq!(records[0]["context"]["session"], "first");
    assert_eq!(records[1]["context"]["session"], "second");
}

#[test]
fn credential_like_fields_are_redacted_and_never_reach_the_file() {
    let log_dir = tempdir().unwrap();
    let logger = Logger::open(log_dir.path(), None, "9.9.9-test");
    let credentials = [
        ("password", "CREDENTIAL-MARKER-PASSWORD-111"),
        ("passwd", "CREDENTIAL-MARKER-PASSWD-222"),
        ("pwd", "CREDENTIAL-MARKER-PWD-333"),
        ("apiKey", "CREDENTIAL-MARKER-APIKEY-444"),
        ("api_key", "CREDENTIAL-MARKER-APIKEY-555"),
        ("access_token", "CREDENTIAL-MARKER-ACCESS-666"),
        ("refreshToken", "CREDENTIAL-MARKER-REFRESH-777"),
        ("clientSecret", "CREDENTIAL-MARKER-CLIENTSECRET-888"),
        ("Authorization", "CREDENTIAL-MARKER-AUTH-999"),
        ("cookie", "CREDENTIAL-MARKER-COOKIE-000"),
        ("credential", "CREDENTIAL-MARKER-CRED-121"),
        ("private_key", "CREDENTIAL-MARKER-PRIVATEKEY-232"),
        ("passphrase", "CREDENTIAL-MARKER-PASSPHRASE-343"),
        ("bearer", "CREDENTIAL-MARKER-BEARER-454"),
    ];

    for (key, value) in credentials {
        logger.info(
            "test.credentials",
            &[("safeField", "kept-value"), (key, value)],
        );
    }

    let raw = fs::read_to_string(log_dir.path().join(LOG_FILE_NAME)).unwrap();
    for (key, value) in credentials {
        assert!(
            !raw.contains(value),
            "credential value for {key} leaked into the log"
        );
        assert!(!value.contains(REDACTED));
    }
    let records = read_records(&log_dir.path().join(LOG_FILE_NAME));
    assert_eq!(records.len(), credentials.len());
    for record in &records {
        assert_eq!(record["context"]["safeField"], "kept-value");
        assert_eq!(records[0]["context"]["password"], REDACTED);
    }
}

#[test]
fn agent_conversation_tool_output_and_transcript_fields_never_reach_the_file() {
    let log_dir = tempdir().unwrap();
    let logger = Logger::open(log_dir.path(), None, "9.9.9-test");
    let agent_fields = [
        ("conversation", "AGENT-CONVERSATION-MARKER-111"),
        ("messages", "AGENT-MESSAGES-MARKER-222"),
        ("prompt", "AGENT-PROMPT-MARKER-333"),
        ("transcript", "AGENT-TRANSCRIPT-MARKER-444"),
        ("toolOutput", "AGENT-TOOLOUTPUT-MARKER-555"),
        ("tool_output", "AGENT-TOOL-OUTPUT-MARKER-666"),
        ("toolResult", "AGENT-TOOLRESULT-MARKER-777"),
        ("stdout", "AGENT-STDOUT-MARKER-888"),
        ("stderr", "AGENT-STDERR-MARKER-999"),
        ("content", "AGENT-CONTENT-MARKER-000"),
        ("summary", "AGENT-SUMMARY-MARKER-121"),
        ("completion", "AGENT-COMPLETION-MARKER-232"),
        ("response", "AGENT-RESPONSE-MARKER-343"),
        ("reasoning", "AGENT-REASONING-MARKER-454"),
        ("output", "AGENT-OUTPUT-MARKER-565"),
    ];

    for (key, value) in agent_fields {
        logger.warn(
            "test.agent_content",
            &[("sourceKey", "codex"), (key, value)],
        );
    }

    let raw = fs::read_to_string(log_dir.path().join(LOG_FILE_NAME)).unwrap();
    for (key, value) in agent_fields {
        assert!(
            !raw.contains(value),
            "agent content for {key} leaked into the log"
        );
    }
    let records = read_records(&log_dir.path().join(LOG_FILE_NAME));
    assert_eq!(records.len(), agent_fields.len());
    for record in &records {
        let context = record["context"].as_object().unwrap();
        assert_eq!(context["sourceKey"], "codex");
        for (key, value) in context {
            if key != "sourceKey" {
                assert_eq!(
                    value, REDACTED,
                    "agent content field {key} must be redacted"
                );
            }
        }
    }
}

#[test]
fn credential_shapes_inside_a_safe_field_are_scrubbed_before_writing() {
    let log_dir = tempdir().unwrap();
    let logger = Logger::open(log_dir.path(), None, "9.9.9-test");
    let reasons = [
        ("reason", "Authorization: Bearer CREDENTIAL-MARKER-BEARER-111"),
        ("reason", "request failed with password=CREDENTIAL-MARKER-PASSWORD-222 and api_key=CREDENTIAL-MARKER-APIKEY-333"),
        ("reason", "connect postgres://alice:CREDENTIAL-MARKER-URLPASS-444@db.example.test/devdesk"),
        ("reason", "upstream rejected ghp_CREDENTIALMARKERGITHUBTOKEN555555555555"),
        ("reason", "upstream rejected github_pat_11CREDENTIAL-MARKER-GITHUB-PAT-666"),
        ("reason", "upstream rejected sk-CREDENTIAL-MARKER-SK-777"),
        ("reason", "upstream rejected eyJhbGciOiJIUzI1NiJ9.CREDENTIALMARKERJWT888.signature"),
        ("reason", "upstream rejected AKIACREDENTIALMARKERAWSKEY999"),
    ];
    for (key, value) in reasons {
        logger.warn("test.credential_shapes", &[(key, value)]);
    }

    let raw = fs::read_to_string(log_dir.path().join(LOG_FILE_NAME)).unwrap();
    for marker in [
        "CREDENTIAL-MARKER-BEARER-111",
        "CREDENTIAL-MARKER-PASSWORD-222",
        "CREDENTIAL-MARKER-APIKEY-333",
        "CREDENTIAL-MARKER-URLPASS-444",
        "CREDENTIALMARKERGITHUBTOKEN555555555555",
        "CREDENTIAL-MARKER-GITHUB-PAT-666",
        "CREDENTIAL-MARKER-SK-777",
        "CREDENTIALMARKERJWT888",
        "CREDENTIALMARKERAWSKEY999",
    ] {
        assert!(!raw.contains(marker), "credential shape leaked: {marker}");
    }
    assert!(raw.contains(REDACTED));
}

#[test]
fn absolute_local_paths_are_replaced_by_placeholders_not_logged_verbatim() {
    let log_dir = tempdir().unwrap();
    let app_data = tempdir().unwrap();
    let logger = Logger::open(log_dir.path(), Some(app_data.path()), "9.9.9-test");
    let data_file = app_data.path().join("data").join("devdesk.db");
    let log_file = log_dir.path().join("devdesk.log");
    let data_file_text = data_file.to_string_lossy().into_owned();
    let log_file_text = log_file.to_string_lossy().into_owned();
    logger.info(
        "test.paths",
        &[
            ("dataFile", data_file_text.as_str()),
            ("logFile", log_file_text.as_str()),
            (
                "foreignWindowsPath",
                r"C:\Users\Alice Secret\Documents\private-notes.db",
            ),
            ("foreignUnixPath", "/home/alice/private/notes.db"),
            (
                "foreignUncPath",
                r"\\fileserver\private-share\alice\notes.db",
            ),
        ],
    );

    let raw = fs::read_to_string(&log_file).unwrap();
    assert!(
        !raw.contains("Alice"),
        "user name from a foreign path leaked: {raw}"
    );
    assert!(!raw.contains("private-notes.db"));
    assert!(!raw.contains("private-share"));
    assert!(!raw.contains(&app_data.path().to_string_lossy().replace('\\', "\\\\")));
    assert!(!raw.contains(&log_dir.path().to_string_lossy().replace('\\', "\\\\")));

    let record = &read_records(&log_file)[0];
    assert_eq!(record["context"]["dataFile"], "<APP_DATA>/data/devdesk.db");
    assert_eq!(record["context"]["logFile"], "<APP_LOG>/devdesk.log");
    assert_eq!(record["context"]["foreignWindowsPath"], REDACTED_PATH);
    assert_eq!(record["context"]["foreignUnixPath"], REDACTED_PATH);
    assert_eq!(record["context"]["foreignUncPath"], REDACTED_PATH);
}

#[test]
fn multiline_values_cannot_forge_extra_log_records_and_long_values_are_truncated() {
    let log_dir = tempdir().unwrap();
    let logger = Logger::open(log_dir.path(), None, "9.9.9-test");
    let long_value = "x".repeat(5_000);
    logger.warn(
        "test.framing",
        &[
            ("reason", "first line\n{\"event\":\"forged\"}\r\nthird line"),
            ("longValue", long_value.as_str()),
        ],
    );
    let raw = fs::read_to_string(log_dir.path().join(LOG_FILE_NAME)).unwrap();
    assert_eq!(
        raw.lines().count(),
        1,
        "a value cannot inject a second record"
    );
    let record = &read_records(&log_dir.path().join(LOG_FILE_NAME))[0];
    assert!(record["context"]["reason"]
        .as_str()
        .unwrap()
        .contains("first line"));
    assert!(!record["context"]["reason"].as_str().unwrap().contains('\n'));
    let long = record["context"]["longValue"].as_str().unwrap();
    assert!(long.len() < 1_000, "long values are bounded");
    assert!(long.ends_with("[truncated]"));
}

#[test]
fn values_never_contain_the_user_profile_or_temp_root() {
    let log_dir = tempdir().unwrap();
    let app_data = tempdir().unwrap();
    let logger = Logger::open(log_dir.path(), Some(app_data.path()), "9.9.9-test");
    logger.info(
        "test.clean",
        &[
            ("dataFile", "<APP_DATA>/data/devdesk.db"),
            ("logFile", "<APP_LOG>/devdesk.log"),
        ],
    );
    let record = &read_records(&log_dir.path().join(LOG_FILE_NAME))[0];
    let mut values = Vec::new();
    all_string_values(record, &mut values);
    for value in values {
        if let Ok(username) = std::env::var("USERNAME") {
            if username.len() > 2 {
                assert!(!value.contains(&username), "user name leaked in {value}");
            }
        }
        assert!(!value.contains("AppData\\Local\\Temp"));
    }
}

#[test]
fn logger_falls_back_without_panicking_when_the_log_directory_cannot_be_created() {
    let blocker = tempdir().unwrap();
    let not_a_directory = blocker.path().join("not-a-directory");
    fs::write(&not_a_directory, b"a regular file, not a directory").unwrap();

    let logger = Logger::open(&not_a_directory.join("logs"), None, "9.9.9-test");
    assert!(!logger.is_file_backed());
    assert!(!logger.log_location().contains("C:"));
    // Logging must stay safe even when nothing can be persisted.
    logger.error(
        "startup.failed",
        &[("phase", "migrate"), ("reason", "disk full")],
    );
}
