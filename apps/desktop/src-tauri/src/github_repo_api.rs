//! Read-only GitHub REST client for one repository snapshot.
//!
//! Only `GET /repos/{owner}/{name}` is issued. The access token is used only in
//! the Authorization header and never appears in an error, log or DTO. A
//! conditional request sends the previously stored ETag as `If-None-Match`; a
//! 304 response carries no snapshot. Request bodies are never logged and are
//! never included in errors.

use std::time::Duration;

use async_trait::async_trait;
use reqwest::header::{ACCEPT, AUTHORIZATION, ETAG, IF_NONE_MATCH, RETRY_AFTER};
use serde::Deserialize;
use time::format_description::well_known::Rfc3339;
use time::OffsetDateTime;

use crate::domain::ProjectError;
use crate::github_repository_api::GITHUB_API_BASE;

pub(crate) const API_TIMEOUT: Duration = Duration::from_secs(15);
pub(crate) const ACCEPT_GITHUB_JSON: &str = "application/vnd.github+json";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GitHubRepoFetchErrorKind {
    Unauthorized,
    PermissionDenied,
    RateLimited,
    NotFound,
    Network,
    Server,
    Protocol,
}

/// Secret-free fetch failure. `retry_after_seconds` is only populated when the
/// response carried an integer `Retry-After` header for a RateLimited/Server
/// outcome; it never contains response bodies or headers other than that delay.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitHubRepoFetchError {
    pub kind: GitHubRepoFetchErrorKind,
    pub retry_after_seconds: Option<u64>,
}

impl GitHubRepoFetchError {
    pub fn new(kind: GitHubRepoFetchErrorKind) -> Self {
        Self {
            kind,
            retry_after_seconds: None,
        }
    }
}

/// Normalized subset of GitHub's repository response. Every field is metadata
/// only; `source_updated_at` is a source timestamp and never an event time.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitHubRepoSnapshot {
    pub repository_id: String,
    pub owner_login: String,
    pub name: String,
    pub full_name: String,
    pub html_url: String,
    pub description: Option<String>,
    pub private: bool,
    pub fork: bool,
    pub archived: bool,
    pub visibility: String,
    pub default_branch: Option<String>,
    pub source_created_at: Option<i64>,
    pub source_updated_at: Option<i64>,
    pub source_pushed_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitHubRepoFetch {
    pub not_modified: bool,
    pub etag: Option<String>,
    pub snapshot: Option<GitHubRepoSnapshot>,
}

#[async_trait]
pub trait GitHubRepoApi: Send + Sync {
    async fn get_repository(
        &self,
        access_token: &str,
        owner: &str,
        name: &str,
        etag: Option<&str>,
    ) -> Result<GitHubRepoFetch, GitHubRepoFetchError>;
}

pub struct HttpGitHubRepoApi {
    client: reqwest::Client,
    api_base: String,
}

impl HttpGitHubRepoApi {
    pub fn new() -> Result<Self, ProjectError> {
        Self::with_base(GITHUB_API_BASE)
    }

    /// Production always targets api.github.com; tests point the same GET-only
    /// client at a loopback mock server.
    pub fn with_base(api_base: impl Into<String>) -> Result<Self, ProjectError> {
        let client = reqwest::Client::builder()
            .timeout(API_TIMEOUT)
            .user_agent(format!("DevDesk/{}", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|_| {
                ProjectError::new(
                    "github-client-unavailable",
                    "无法初始化 GitHub API 客户端。",
                )
            })?;
        Ok(Self {
            client,
            api_base: api_base.into().trim_end_matches('/').to_string(),
        })
    }

    async fn fetch(
        &self,
        access_token: &str,
        owner: &str,
        name: &str,
        etag: Option<&str>,
    ) -> Result<GitHubRepoFetch, GitHubRepoFetchError> {
        let url = format!(
            "{}/repos/{}/{}",
            self.api_base,
            encode_path_segment(owner),
            encode_path_segment(name)
        );
        let mut request = self
            .client
            .get(url)
            .header(AUTHORIZATION, format!("Bearer {access_token}"))
            .header(ACCEPT, ACCEPT_GITHUB_JSON);
        if let Some(etag) = etag.filter(|value| !value.is_empty()) {
            request = request.header(IF_NONE_MATCH, etag);
        }
        let response = request
            .send()
            .await
            .map_err(|_| GitHubRepoFetchError::new(GitHubRepoFetchErrorKind::Network))?;
        let status = response.status().as_u16();
        let response_etag = header_string(&response, ETAG);
        let retry_after = response
            .headers()
            .get(RETRY_AFTER)
            .and_then(|value| value.to_str().ok())
            .and_then(parse_retry_after_seconds);
        let has_retry_after = response.headers().contains_key(RETRY_AFTER);
        let rate_limit_exhausted = response
            .headers()
            .get("x-ratelimit-remaining")
            .and_then(|value| value.to_str().ok())
            == Some("0");

        match status {
            200 => {
                let raw: RawRepository = response
                    .json()
                    .await
                    .map_err(|_| GitHubRepoFetchError::new(GitHubRepoFetchErrorKind::Protocol))?;
                let snapshot = raw.into_snapshot()?;
                Ok(GitHubRepoFetch {
                    not_modified: false,
                    etag: response_etag,
                    snapshot: Some(snapshot),
                })
            }
            304 => Ok(GitHubRepoFetch {
                not_modified: true,
                etag: response_etag,
                snapshot: None,
            }),
            401 => Err(GitHubRepoFetchError {
                kind: GitHubRepoFetchErrorKind::Unauthorized,
                retry_after_seconds: retry_after,
            }),
            403 => Err(GitHubRepoFetchError {
                kind: if rate_limit_exhausted || has_retry_after {
                    GitHubRepoFetchErrorKind::RateLimited
                } else {
                    GitHubRepoFetchErrorKind::PermissionDenied
                },
                retry_after_seconds: retry_after,
            }),
            404 => Err(GitHubRepoFetchError {
                kind: GitHubRepoFetchErrorKind::NotFound,
                retry_after_seconds: retry_after,
            }),
            429 => Err(GitHubRepoFetchError {
                kind: GitHubRepoFetchErrorKind::RateLimited,
                retry_after_seconds: retry_after,
            }),
            500..=599 => Err(GitHubRepoFetchError {
                kind: GitHubRepoFetchErrorKind::Server,
                retry_after_seconds: retry_after,
            }),
            _ => Err(GitHubRepoFetchError {
                kind: GitHubRepoFetchErrorKind::Protocol,
                retry_after_seconds: None,
            }),
        }
    }
}

#[async_trait]
impl GitHubRepoApi for HttpGitHubRepoApi {
    async fn get_repository(
        &self,
        access_token: &str,
        owner: &str,
        name: &str,
        etag: Option<&str>,
    ) -> Result<GitHubRepoFetch, GitHubRepoFetchError> {
        self.fetch(access_token, owner, name, etag).await
    }
}

pub(crate) fn header_string(
    response: &reqwest::Response,
    header: reqwest::header::HeaderName,
) -> Option<String> {
    response
        .headers()
        .get(header)
        .and_then(|value| value.to_str().ok())
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

pub(crate) fn parse_retry_after_seconds(value: &str) -> Option<u64> {
    value.trim().parse::<u64>().ok()
}

/// RFC 3986 path-segment encoding. `/` and any other reserved byte is
/// percent-encoded so an owner/name can never alter the request path.
pub(crate) fn encode_path_segment(value: &str) -> String {
    let mut encoded = String::with_capacity(value.len());
    for byte in value.as_bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                encoded.push(*byte as char);
            }
            other => {
                encoded.push('%');
                encoded.push_str(&format!("{other:02X}"));
            }
        }
    }
    encoded
}

#[derive(Deserialize)]
struct RawOwner {
    login: String,
}

#[derive(Deserialize)]
struct RawRepository {
    id: i64,
    owner: RawOwner,
    name: String,
    full_name: String,
    html_url: String,
    #[serde(default)]
    description: Option<String>,
    private: bool,
    fork: bool,
    archived: bool,
    visibility: String,
    #[serde(default)]
    default_branch: Option<String>,
    #[serde(default)]
    created_at: Option<String>,
    #[serde(default)]
    updated_at: Option<String>,
    #[serde(default)]
    pushed_at: Option<String>,
}

fn protocol_error() -> GitHubRepoFetchError {
    GitHubRepoFetchError::new(GitHubRepoFetchErrorKind::Protocol)
}

fn non_empty(value: String) -> Result<String, GitHubRepoFetchError> {
    if value.trim().is_empty() {
        Err(protocol_error())
    } else {
        Ok(value)
    }
}

/// Parse an optional GitHub ISO-8601 timestamp into UTC Unix milliseconds.
/// Shared with the PR client, whose error type is independent of the repo
/// client's `GitHubRepoFetchError`.
pub(crate) fn parse_github_timestamp_value(value: Option<&str>) -> Result<Option<i64>, ()> {
    let Some(value) = value.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(None);
    };
    let parsed = OffsetDateTime::parse(value, &Rfc3339).map_err(|_| ())?;
    let millis = parsed.unix_timestamp_nanos() / 1_000_000;
    i64::try_from(millis).map(Some).map_err(|_| ())
}

fn parse_github_timestamp(value: Option<&str>) -> Result<Option<i64>, GitHubRepoFetchError> {
    parse_github_timestamp_value(value).map_err(|_| protocol_error())
}

impl RawRepository {
    fn into_snapshot(self) -> Result<GitHubRepoSnapshot, GitHubRepoFetchError> {
        if self.id <= 0 {
            return Err(protocol_error());
        }
        let repository_id = self.id.to_string();
        let owner_login = non_empty(self.owner.login)?;
        let name = non_empty(self.name)?;
        let full_name = non_empty(self.full_name)?;
        let html_url = non_empty(self.html_url)?;
        let visibility = non_empty(self.visibility)?;
        let source_created_at = parse_github_timestamp(self.created_at.as_deref())?;
        let source_updated_at = parse_github_timestamp(self.updated_at.as_deref())?;
        let source_pushed_at = parse_github_timestamp(self.pushed_at.as_deref())?;
        Ok(GitHubRepoSnapshot {
            repository_id,
            owner_login,
            name,
            full_name,
            html_url,
            description: self.description,
            private: self.private,
            fork: self.fork,
            archived: self.archived,
            visibility,
            default_branch: self.default_branch,
            source_created_at,
            source_updated_at,
            source_pushed_at,
        })
    }
}
