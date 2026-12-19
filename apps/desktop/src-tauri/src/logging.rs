//! Local-only structured diagnostic logging with explicit redaction.
//!
//! The logger deliberately has no dependency on the database or any network stack: it can
//! record database initialization and migration failures before a usable database exists.
//! Every record is one JSON object on one physical line in `<APP_LOG>/devdesk.log`.
//!
//! Redaction is enforced here, at the write boundary, instead of trusting call sites:
//! * fields whose names look like credentials are written as `[REDACTED]`;
//! * fields whose names look like Agent conversation / prompt / tool output / transcript
//!   content are written as `[REDACTED]` (they are never inspected or copied);
//! * credential-shaped values inside other string fields are scrubbed;
//! * the app data / log roots become `<APP_DATA>` / `<APP_LOG>`, and any other absolute
//!   local path becomes `<redacted-path>` from that point to the end of the value;
//! * control characters become spaces, values are length-bounded and each record is one line.
//!
//! The guarantees are deliberately conservative: over-redaction is preferred to leaking a
//! secret or a personal path. See `apps/desktop/README.md` for the documented rules.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{Map, Value};

pub const LOG_FILE_NAME: &str = "devdesk.log";
pub const ROTATED_LOG_FILE_NAME: &str = "devdesk.log.1";
pub const MAX_LOG_BYTES: u64 = 1_048_576;
pub const MAX_FIELD_CHARS: usize = 600;

pub const REDACTED: &str = "[REDACTED]";
pub const REDACTED_PATH: &str = "<redacted-path>";
pub const APP_DATA_PLACEHOLDER: &str = "<APP_DATA>";
pub const APP_LOG_PLACEHOLDER: &str = "<APP_LOG>";
pub const LOG_FILE_PLACEHOLDER: &str = "<APP_LOG>/devdesk.log";
pub const LOG_UNAVAILABLE_PLACEHOLDER: &str = "<unavailable: log file could not be opened>";

const TRUNCATION_SUFFIX: &str = "[truncated]";

/// Credential-like field names, compared against a compact lowercase form of the key
/// (separators removed): `access_token`, `accessToken`, `access-token` all compact to
/// `accesstoken`, which contains `token`.
const CREDENTIAL_KEY_PARTS: &[&str] = &[
    "password",
    "passwd",
    "passphrase",
    "pwd",
    "secret",
    "token",
    "apikey",
    "authorization",
    "cookie",
    "credential",
    "privatekey",
    "accesskey",
    "sessionkey",
    "bearer",
];

/// Content that must never be collected or logged, even if a future caller tries: Agent
/// prompts / conversations / transcripts / messages, tool results and process output,
/// summaries and generated completions.
const AGENT_CONTENT_KEY_PARTS: &[&str] = &[
    "prompt",
    "message",
    "conversation",
    "transcript",
    "tooloutput",
    "toolresult",
    "stdout",
    "stderr",
    "content",
    "summary",
    "completion",
    "response",
    "reasoning",
    "output",
    "assistant",
    "dialogue",
    "instruction",
    "chat",
    "body",
];

const CREDENTIAL_ASSIGNMENT_NEEDLES: &[&str] = &[
    "access_token",
    "refresh_token",
    "client_secret",
    "private_key",
    "api_key",
    "apikey",
    "authorization",
    "passphrase",
    "password",
    "passwd",
    "credential",
    "cookie",
    "secret",
    "token",
    "pwd",
];

const CREDENTIAL_TOKEN_PREFIXES: &[&str] = &[
    "github_pat_",
    "ghp_",
    "gho_",
    "ghu_",
    "ghs_",
    "ghr_",
    "sk-",
    "xoxb-",
    "xoxp-",
    "AKIA",
    "eyJ",
];

const AUTH_SCHEMES: &[&str] = &["bearer ", "basic "];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LogLevel {
    Info,
    Warn,
    Error,
}

impl LogLevel {
    fn as_str(self) -> &'static str {
        match self {
            Self::Info => "info",
            Self::Warn => "warn",
            Self::Error => "error",
        }
    }
}

enum Sink {
    File(PathBuf),
    /// Fallback when the log directory/file cannot be opened. No panic, no crash.
    Stderr,
}

struct LoggerInner {
    sink: Sink,
    app_version: String,
    roots: Vec<(String, String)>,
}

/// Cheap-to-clone, thread-safe logger. Clones share the same sink, so records from the
/// startup path and any later producer cannot interleave mid-line.
#[derive(Clone)]
pub struct Logger {
    inner: Arc<Mutex<LoggerInner>>,
}

impl Logger {
    /// Opens (or creates) `<log_dir>/devdesk.log` in append mode for the lifetime of the
    /// process. Never panics: if the file cannot be opened, records go to stderr instead and
    /// `log_location()` reports that no log file is available.
    pub fn open(log_dir: &Path, app_data_root: Option<&Path>, app_version: &str) -> Self {
        let log_path = log_dir.join(LOG_FILE_NAME);
        let sink = match prepare_log_file(log_dir, &log_path) {
            Ok(()) => Sink::File(log_path),
            Err(error) => {
                // Deliberately only the error kind: the full IO error can contain a path.
                eprintln!(
                    "[devdesk] diagnostic log file unavailable ({}); falling back to stderr",
                    error.kind()
                );
                Sink::Stderr
            }
        };

        let roots = root_replacements(app_data_root, Some(log_dir));
        let logger = Self {
            inner: Arc::new(Mutex::new(LoggerInner {
                sink,
                app_version: sanitize_with_roots(app_version, &[]),
                roots,
            })),
        };

        if !logger.is_file_backed() {
            // Kept as structured data on stderr as well; never includes the absolute path.
            logger.warn("logger.file_unavailable", &[("fallback", "stderr")]);
        }

        logger
    }

    pub fn info(&self, event: &str, fields: &[(&str, &str)]) {
        self.log(LogLevel::Info, event, fields);
    }

    pub fn warn(&self, event: &str, fields: &[(&str, &str)]) {
        self.log(LogLevel::Warn, event, fields);
    }

    pub fn error(&self, event: &str, fields: &[(&str, &str)]) {
        self.log(LogLevel::Error, event, fields);
    }

    pub fn log(&self, level: LogLevel, event: &str, fields: &[(&str, &str)]) {
        let inner = match self.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        let record = build_record(level, event, fields, &inner.app_version, &inner.roots);
        let line = match serde_json::to_string(&record) {
            Ok(line) => line,
            Err(_) => return,
        };
        match &inner.sink {
            Sink::File(path) => {
                if let Err(error) = append_line(path, &line) {
                    eprintln!(
                        "[devdesk] diagnostic log write failed ({}); record dropped",
                        error.kind()
                    );
                }
            }
            Sink::Stderr => eprintln!("{line}"),
        }
    }

    pub fn is_file_backed(&self) -> bool {
        match self.inner.lock() {
            Ok(inner) => matches!(inner.sink, Sink::File(_)),
            Err(poisoned) => matches!(poisoned.into_inner().sink, Sink::File(_)),
        }
    }

    /// A placeholder safe to show in the UI or copy into a diagnostic report.
    pub fn log_location(&self) -> &'static str {
        if self.is_file_backed() {
            LOG_FILE_PLACEHOLDER
        } else {
            LOG_UNAVAILABLE_PLACEHOLDER
        }
    }
}

/// Rotates a diagnostic log that grew past one MiB (keeping one previous file), then
/// reopens the active file in append mode. This is diagnostic-log rotation only; it never
/// touches user data or the database.
fn prepare_log_file(log_dir: &Path, path: &Path) -> std::io::Result<()> {
    fs::create_dir_all(log_dir)?;
    if let Ok(metadata) = fs::metadata(path) {
        if metadata.len() >= MAX_LOG_BYTES {
            let rotated = log_dir.join(ROTATED_LOG_FILE_NAME);
            if rotated.exists() {
                let _ = fs::remove_file(&rotated);
            }
            let _ = fs::rename(path, &rotated);
        }
    }
    OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .map(|_| ())
}

fn append_line(path: &Path, line: &str) -> std::io::Result<()> {
    let mut file = OpenOptions::new().create(true).append(true).open(path)?;
    file.write_all(line.as_bytes())?;
    file.write_all(b"\n")?;
    file.flush()
}

fn unix_time_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or_default()
}

/// Formats Unix milliseconds as UTC ISO-8601 with millisecond precision, without pulling in
/// a date/time dependency. Civil-date conversion follows Howard Hinnant's algorithm.
pub fn format_utc_timestamp(unix_ms: i64) -> String {
    let total_ms = unix_ms.max(0);
    let total_seconds = total_ms / 1_000;
    let millis = total_ms % 1_000;
    let days = total_seconds / 86_400;
    let seconds_of_day = total_seconds % 86_400;
    let (year, month, day) = civil_from_days(days);
    let hour = seconds_of_day / 3_600;
    let minute = (seconds_of_day % 3_600) / 60;
    let second = seconds_of_day % 60;
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
}

fn civil_from_days(days_since_epoch: i64) -> (i64, u32, u32) {
    let z = days_since_epoch + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let day_of_era = (z - era * 146_097) as u64; // [0, 146096]
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let year = year_of_era as i64 + era * 400;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_prime = (5 * day_of_year + 2) / 153;
    let day = (day_of_year - (153 * month_prime + 2) / 5 + 1) as u32;
    let month = if month_prime < 10 {
        month_prime + 3
    } else {
        month_prime - 9
    } as u32;
    let year = if month <= 2 { year + 1 } else { year };
    (year, month, day)
}

fn build_record(
    level: LogLevel,
    event: &str,
    fields: &[(&str, &str)],
    app_version: &str,
    roots: &[(String, String)],
) -> Value {
    let now = unix_time_ms();
    let mut context = Map::new();
    for (key, value) in fields {
        let Some(clean_key) = sanitize_key(key) else {
            continue;
        };
        let cleaned_value = if is_sensitive_field(key) {
            REDACTED.to_string()
        } else {
            sanitize_with_roots(value, roots)
        };
        context.insert(clean_key, Value::String(cleaned_value));
    }

    let mut record = Map::new();
    record.insert("ts".to_string(), Value::String(format_utc_timestamp(now)));
    record.insert("tsMs".to_string(), Value::from(now));
    record.insert(
        "level".to_string(),
        Value::String(level.as_str().to_string()),
    );
    record.insert("event".to_string(), Value::String(sanitize_event(event)));
    record.insert("app".to_string(), Value::String("devdesk".to_string()));
    record.insert(
        "appVersion".to_string(),
        Value::String(app_version.to_string()),
    );
    record.insert(
        "os".to_string(),
        Value::String(std::env::consts::OS.to_string()),
    );
    record.insert("context".to_string(), Value::Object(context));
    Value::Object(record)
}

fn sanitize_event(event: &str) -> String {
    let cleaned: String = event
        .chars()
        .filter(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | '-')
        })
        .take(80)
        .collect();
    if cleaned.is_empty() {
        "log.unknown".to_string()
    } else {
        cleaned
    }
}

fn sanitize_key(key: &str) -> Option<String> {
    let cleaned: String = key
        .chars()
        .filter(|character| !character.is_control())
        .map(|character| {
            if character.is_ascii_alphanumeric() || matches!(character, '_' | '.' | '-') {
                character
            } else {
                '_'
            }
        })
        .take(64)
        .collect();
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

fn compact_key(key: &str) -> String {
    key.chars()
        .filter(|character| character.is_ascii_alphanumeric())
        .map(|character| character.to_ascii_lowercase())
        .collect()
}

/// Returns true for field names that must always be replaced with `[REDACTED]`.
/// This covers both credential-like names and Agent conversation / tool output / transcript
/// content names. Text that merely appears in an allowed field value is handled separately
/// by the value scrubbers.
pub fn is_sensitive_field(key: &str) -> bool {
    let compact = compact_key(key);
    CREDENTIAL_KEY_PARTS
        .iter()
        .any(|part| compact.contains(part))
        || AGENT_CONTENT_KEY_PARTS
            .iter()
            .any(|part| compact.contains(part))
}

fn root_replacements(
    app_data_root: Option<&Path>,
    log_dir: Option<&Path>,
) -> Vec<(String, String)> {
    let mut roots: Vec<(String, String)> = Vec::new();
    let mut add = |root: &Path, placeholder: &str| {
        let text = root.to_string_lossy().into_owned();
        let trimmed = text.trim_end_matches(['\\', '/']);
        if trimmed.len() < 3 || trimmed == "/" {
            return;
        }
        let with_backslash = trimmed.to_string();
        let with_slash = trimmed.replace('\\', "/");
        for needle in [with_backslash, with_slash] {
            if !roots.iter().any(|(existing, _)| existing == &needle) {
                roots.push((needle, placeholder.to_string()));
            }
        }
    };
    if let Some(root) = app_data_root {
        add(root, APP_DATA_PLACEHOLDER);
    }
    if let Some(root) = log_dir {
        add(root, APP_LOG_PLACEHOLDER);
    }
    // Longest first so a log directory nested inside the app data root wins.
    roots.sort_by(|left, right| right.0.len().cmp(&left.0.len()));
    roots
}

/// Sanitizes an arbitrary string for a diagnostic field using the given local roots.
/// Used by the startup path for error reasons and the copyable diagnostic text.
pub fn sanitize_text(text: &str, app_data_root: Option<&Path>, log_dir: Option<&Path>) -> String {
    let roots = root_replacements(app_data_root, log_dir);
    sanitize_with_roots(text, &roots)
}

fn sanitize_with_roots(value: &str, roots: &[(String, String)]) -> String {
    // One record is one line: control characters (including CR/LF/tab) become spaces.
    let mut text: String = value
        .chars()
        .map(|character| {
            if character.is_control() {
                ' '
            } else {
                character
            }
        })
        .collect();

    for (needle, placeholder) in roots {
        if needle.is_empty() || !text.contains(needle.as_str()) {
            continue;
        }
        text = text.replace(needle.as_str(), placeholder);
    }
    text = normalize_placeholder_paths(&text);

    text = scrub_url_credentials(&text);
    text = scrub_auth_schemes(&text);
    text = scrub_key_value_assignments(&text);
    text = scrub_prefixed_tokens(&text);
    if let Some(start) = first_absolute_path_byte(&text) {
        text.truncate(start);
        text.push_str(REDACTED_PATH);
    }

    truncate_chars(&text, MAX_FIELD_CHARS)
}

/// After a known root was replaced, render the remaining separators of that path with `/`
/// so `<APP_DATA>/data/devdesk.db` reads consistently regardless of the host separator.
fn normalize_placeholder_paths(text: &str) -> String {
    let mut text = text.to_string();
    for placeholder in [APP_DATA_PLACEHOLDER, APP_LOG_PLACEHOLDER] {
        let mut from = 0usize;
        while let Some(relative) = text[from..].find(placeholder) {
            let start = from + relative + placeholder.len();
            let bytes = text.as_bytes();
            let mut end = start;
            while end < bytes.len()
                && !bytes[end].is_ascii_whitespace()
                && !matches!(
                    bytes[end],
                    b'"' | b'\'' | b',' | b';' | b')' | b']' | b'}' | b'<' | b'>'
                )
            {
                end += 1;
            }
            if text[start..end].contains('\\') {
                let normalized = text[start..end].replace('\\', "/");
                text.replace_range(start..end, &normalized);
            }
            from = end.max(from + relative + placeholder.len());
            if from >= text.len() {
                break;
            }
        }
    }
    text
}

fn is_word_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_'
}

fn is_value_delimiter(byte: u8) -> bool {
    byte.is_ascii_whitespace()
        || matches!(
            byte,
            b'&' | b';' | b',' | b')' | b']' | b'}' | b'<' | b'>' | b'"' | b'\''
        )
}

fn scrub_url_credentials(input: &str) -> String {
    let mut text = input.to_string();
    let mut search_from = 0usize;
    loop {
        let Some(relative) = text[search_from..].find("://") else {
            break;
        };
        let authority_start = search_from + relative + 3;
        let bytes = text.as_bytes();
        let mut authority_end = authority_start;
        while authority_end < bytes.len()
            && !bytes[authority_end].is_ascii_whitespace()
            && !matches!(
                bytes[authority_end],
                b'/' | b'?' | b'#' | b'"' | b'\'' | b'>' | b')' | b']'
            )
        {
            authority_end += 1;
        }
        let authority = &text[authority_start..authority_end];
        if let Some(at) = authority.rfind('@') {
            text.replace_range(authority_start..authority_start + at, REDACTED);
            search_from = authority_start + REDACTED.len() + 1;
        } else if authority_end > authority_start {
            search_from = authority_end;
        } else {
            search_from = authority_start;
        }
    }
    text
}

fn scrub_auth_schemes(input: &str) -> String {
    let mut text = input.to_string();
    for scheme in AUTH_SCHEMES {
        let mut from = 0usize;
        loop {
            let lower = text.to_ascii_lowercase();
            let Some(relative) = lower[from..].find(scheme) else {
                break;
            };
            let start = from + relative;
            let bytes = lower.as_bytes();
            if start > 0 && is_word_byte(bytes[start - 1]) {
                from = start + 1;
                continue;
            }
            let value_start = start + scheme.len();
            let mut value_end = value_start;
            let original = text.as_bytes();
            while value_end < original.len() && !is_value_delimiter(original[value_end]) {
                value_end += 1;
            }
            if value_end == value_start {
                from = value_start;
                continue;
            }
            text.replace_range(value_start..value_end, REDACTED);
            from = value_start + REDACTED.len();
        }
    }
    text
}

fn scrub_key_value_assignments(input: &str) -> String {
    let mut text = input.to_string();
    let mut search_from = 0usize;
    loop {
        let lower = text.to_ascii_lowercase();
        let bytes = lower.as_bytes();
        let mut next: Option<(usize, usize)> = None; // (needle start, value start)

        for needle in CREDENTIAL_ASSIGNMENT_NEEDLES {
            let mut from = search_from;
            while let Some(relative) = lower[from..].find(needle) {
                let start = from + relative;
                let end = start + needle.len();
                let before_ok = start == 0 || !is_word_byte(bytes[start - 1]);
                let after_ok = end == bytes.len() || !is_word_byte(bytes[end]);
                if before_ok && after_ok {
                    let mut cursor = end;
                    while cursor < bytes.len() && matches!(bytes[cursor], b' ' | b'\t') {
                        cursor += 1;
                    }
                    if cursor < bytes.len() && matches!(bytes[cursor], b'=' | b':') {
                        cursor += 1;
                        while cursor < bytes.len() && matches!(bytes[cursor], b' ' | b'\t') {
                            cursor += 1;
                        }
                        if next.map_or(true, |(existing_start, _)| start < existing_start) {
                            next = Some((start, cursor));
                        }
                        break;
                    }
                }
                from = start + 1;
                if from >= lower.len() {
                    break;
                }
            }
        }

        let Some((_, value_start)) = next else {
            break;
        };
        let bytes = text.as_bytes();
        let value_end = if value_start < bytes.len()
            && (bytes[value_start] == b'"' || bytes[value_start] == b'\'')
        {
            let quote = bytes[value_start];
            let mut cursor = value_start + 1;
            while cursor < bytes.len() && bytes[cursor] != quote {
                cursor += 1;
            }
            cursor
        } else {
            let mut cursor = value_start;
            while cursor < bytes.len() && !is_value_delimiter(bytes[cursor]) {
                cursor += 1;
            }
            cursor
        };
        text.replace_range(value_start..value_end, REDACTED);
        search_from = value_start + REDACTED.len();
    }
    text
}

fn scrub_prefixed_tokens(input: &str) -> String {
    let mut text = input.to_string();
    let mut search_from = 0usize;
    loop {
        let bytes = text.as_bytes();
        let mut earliest: Option<(usize, usize)> = None; // (start, prefix length)
        for prefix in CREDENTIAL_TOKEN_PREFIXES {
            let Some(relative) = text[search_from..].find(prefix) else {
                continue;
            };
            let start = search_from + relative;
            let before_ok = start == 0 || {
                let previous = bytes[start - 1];
                !is_word_byte(previous) && previous != b'-' && previous != b'/'
            };
            if !before_ok {
                continue;
            }
            if earliest.map_or(true, |(existing, _)| start < existing) {
                earliest = Some((start, prefix.len()));
            }
        }
        let Some((start, _)) = earliest else {
            break;
        };
        let bytes = text.as_bytes();
        let mut end = start;
        while end < bytes.len() {
            let byte = bytes[end];
            if byte.is_ascii_alphanumeric()
                || matches!(byte, b'_' | b'-' | b'.' | b'+' | b'/' | b'=')
            {
                end += 1;
            } else {
                break;
            }
        }
        text.replace_range(start..end, REDACTED);
        search_from = start + REDACTED.len();
    }
    text
}

/// Returns the byte index of the first absolute local path outside the known app roots,
/// or None. Once found, callers redact from there to the end of the value (conservative:
/// paths can contain spaces, so re-emitting the remainder is not safe).
fn first_absolute_path_byte(text: &str) -> Option<usize> {
    let bytes = text.as_bytes();
    for index in 0..bytes.len() {
        if !text.is_char_boundary(index) {
            continue;
        }
        let byte = bytes[index];
        let previous = if index == 0 {
            None
        } else {
            Some(bytes[index - 1])
        };

        // Windows drive path, e.g. C:\Users\name\file.db (also C:/Users/name/file.db).
        if byte.is_ascii_alphabetic()
            && index + 2 < bytes.len()
            && bytes[index + 1] == b':'
            && (bytes[index + 2] == b'\\' || bytes[index + 2] == b'/')
            && previous.map_or(true, |value| !value.is_ascii_alphanumeric())
        {
            return Some(index);
        }

        // UNC path, e.g. \\fileserver\share\file.
        if byte == b'\\'
            && index + 1 < bytes.len()
            && bytes[index + 1] == b'\\'
            && previous.map_or(true, |value| value != b'\\')
        {
            return Some(index);
        }

        // Home-directory style paths on Unix-like hosts.
        if byte == b'/'
            && previous.map_or(true, |value| {
                !value.is_ascii_alphanumeric() && value != b':'
            })
        {
            let rest = &text[index..];
            if ["/Users/", "/home/", "/root/", "/var/folders/", "/tmp/"]
                .iter()
                .any(|prefix| rest.starts_with(prefix))
            {
                return Some(index);
            }
        }
    }
    None
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        text.to_string()
    } else {
        let mut truncated: String = text.chars().take(max_chars).collect();
        truncated.push_str(TRUNCATION_SUFFIX);
        truncated
    }
}
