//! Read-only GitHub REST client for one page of Issues.
//!
//! Only `GET /repos/{owner}/{name}/issues` is issued. The access token is used
//! only in the Authorization header and never appears in an error, log or DTO.
//! A conditional request sends the previously stored page ETag as
//! `If-None-Match`; a 304 response carries no items. Response bodies are never
//! logged and never included in errors.
//!
//! GitHub's issues list endpoint also returns Pull Requests. Each raw array
//! element is inspected before it is parsed: an element whose `pull_request`
//! field is present and non-null is a PR and is skipped entirely (it is not an
//! error and never becomes an Issue snapshot). Only a missing or `null`
//! `pull_request` is treated as an Issue.

use async_trait::async_trait;
use reqwest::header::{ACCEPT, AUTHORIZATION, ETAG, IF_NONE_MATCH, LINK, RETRY_AFTER};
use serde::Deserialize;
use serde_json::Value;

use crate::domain::ProjectError;
use crate::github_issue::GitHubIssueState;
use crate::github_repo_api::{
    encode_path_segment, header_string, parse_github_timestamp_value, parse_retry_after_seconds,
    ACCEPT_GITHUB_JSON, API_TIMEOUT,
};
use crate::github_repository_api::GITHUB_API_BASE;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GitHubIssueFetchErrorKind {
    Unauthorized,
    PermissionDenied,
    RateLimited,
    NotFound,
    Network,
    Server,
    Protocol,
}

/// Secret-free fetch failure. `retry_after_seconds` is only populated from an
/// integer `Retry-After` response header; it never contains response bodies,
/// URLs or tokens.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitHubIssueFetchError {
    pub kind: GitHubIssueFetchErrorKind,
    pub retry_after_seconds: Option<u64>,
}

impl GitHubIssueFetchError {
    pub fn new(kind: GitHubIssueFetchErrorKind) -> Self {
        Self {
            kind,
            retry_after_seconds: None,
        }
    }
}

/// Normalized subset of one GitHub Issue. Only the minimal real fields are
/// kept; optional fields that the response omits or nulls stay `None`.
/// `source_updated_at` is source metadata and never an event time. There are
/// deliberately no PR-only fields (draft/merged_at) here.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitHubIssueSnapshot {
    pub issue_id: String,
    pub number: i64,
    pub title: String,
    pub state: GitHubIssueState,
    pub html_url: String,
    pub author_login: Option<String>,
    pub source_created_at: Option<i64>,
    pub source_updated_at: Option<i64>,
    pub closed_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitHubIssuePageFetch {
    pub not_modified: bool,
    pub etag: Option<String>,
    pub items: Vec<GitHubIssueSnapshot>,
    pub has_next: bool,
}

#[async_trait]
pub trait GitHubIssueApi: Send + Sync {
    async fn list_issues(
        &self,
        access_token: &str,
        owner: &str,
        name: &str,
        page: u32,
        etag: Option<&str>,
    ) -> Result<GitHubIssuePageFetch, GitHubIssueFetchError>;
}

pub struct HttpGitHubIssueApi {
    client: reqwest::Client,
    api_base: String,
}

impl HttpGitHubIssueApi {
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
        page: u32,
        etag: Option<&str>,
    ) -> Result<GitHubIssuePageFetch, GitHubIssueFetchError> {
        if page < 1 {
            return Err(protocol_error());
        }
        let url = format!(
            "{}/repos/{}/{}/issues?state=all&per_page=100&page={}&sort=created&direction=asc",
            self.api_base,
            encode_path_segment(owner),
            encode_path_segment(name),
            page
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
            .map_err(|_| GitHubIssueFetchError::new(GitHubIssueFetchErrorKind::Network))?;
        let status = response.status().as_u16();
        let response_etag = header_string(&response, ETAG);
        let link_header = response
            .headers()
            .get(LINK)
            .and_then(|value| value.to_str().ok())
            .map(str::to_string);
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
                let raw: Vec<Value> = response.json().await.map_err(|_| protocol_error())?;
                let raw_len = raw.len();
                let mut items = Vec::new();
                for value in raw {
                    // Filter before parsing: a PR item (non-null `pull_request`)
                    // is skipped entirely, even if some PR-only fields would
                    // not fit the Issue shape. Missing or null is an Issue.
                    if value
                        .as_object()
                        .and_then(|object| object.get("pull_request"))
                        .is_some_and(|pull_request| !pull_request.is_null())
                    {
                        continue;
                    }
                    let raw_issue: RawIssue =
                        serde_json::from_value(value).map_err(|_| protocol_error())?;
                    items.push(raw_issue.into_snapshot()?);
                }
                let has_next = match link_header.as_deref() {
                    Some(link) => link_has_next(link),
                    None => raw_len >= 100,
                };
                Ok(GitHubIssuePageFetch {
                    not_modified: false,
                    etag: response_etag,
                    items,
                    has_next,
                })
            }
            304 => Ok(GitHubIssuePageFetch {
                not_modified: true,
                etag: response_etag,
                items: Vec::new(),
                has_next: false,
            }),
            401 => Err(GitHubIssueFetchError {
                kind: GitHubIssueFetchErrorKind::Unauthorized,
                retry_after_seconds: retry_after,
            }),
            403 => Err(GitHubIssueFetchError {
                kind: if rate_limit_exhausted || has_retry_after {
                    GitHubIssueFetchErrorKind::RateLimited
                } else {
                    GitHubIssueFetchErrorKind::PermissionDenied
                },
                retry_after_seconds: retry_after,
            }),
            404 => Err(GitHubIssueFetchError {
                kind: GitHubIssueFetchErrorKind::NotFound,
                retry_after_seconds: retry_after,
            }),
            429 => Err(GitHubIssueFetchError {
                kind: GitHubIssueFetchErrorKind::RateLimited,
                retry_after_seconds: retry_after,
            }),
            500..=599 => Err(GitHubIssueFetchError {
                kind: GitHubIssueFetchErrorKind::Server,
                retry_after_seconds: retry_after,
            }),
            _ => Err(GitHubIssueFetchError {
                kind: GitHubIssueFetchErrorKind::Protocol,
                retry_after_seconds: None,
            }),
        }
    }
}

#[async_trait]
impl GitHubIssueApi for HttpGitHubIssueApi {
    async fn list_issues(
        &self,
        access_token: &str,
        owner: &str,
        name: &str,
        page: u32,
        etag: Option<&str>,
    ) -> Result<GitHubIssuePageFetch, GitHubIssueFetchError> {
        self.fetch(access_token, owner, name, page, etag).await
    }
}

fn protocol_error() -> GitHubIssueFetchError {
    GitHubIssueFetchError::new(GitHubIssueFetchErrorKind::Protocol)
}

/// GitHub emits RFC 8288 Link headers with quoted `rel` parameters. `rel=next`
/// unquoted is accepted as well; any `rel="next"` part makes another page
/// possible.
fn link_has_next(value: &str) -> bool {
    value.split(',').any(|entry| {
        entry.split(';').skip(1).any(|parameter| {
            let parameter = parameter.trim().to_ascii_lowercase();
            parameter == "rel=\"next\"" || parameter == "rel=next"
        })
    })
}

fn non_empty(value: String) -> Result<String, GitHubIssueFetchError> {
    if value.trim().is_empty() {
        Err(protocol_error())
    } else {
        Ok(value)
    }
}

#[derive(Deserialize)]
struct RawUser {
    #[serde(default)]
    login: Option<String>,
}

#[derive(Deserialize)]
struct RawIssue {
    id: i64,
    number: i64,
    title: String,
    state: String,
    html_url: String,
    #[serde(default)]
    user: Option<RawUser>,
    #[serde(default)]
    created_at: Option<String>,
    #[serde(default)]
    updated_at: Option<String>,
    #[serde(default)]
    closed_at: Option<String>,
}

impl RawIssue {
    fn into_snapshot(self) -> Result<GitHubIssueSnapshot, GitHubIssueFetchError> {
        if self.id <= 0 || self.number <= 0 {
            return Err(protocol_error());
        }
        let title = non_empty(self.title)?;
        let html_url = non_empty(self.html_url)?;
        let closed_at = parse_github_timestamp_value(self.closed_at.as_deref())
            .map_err(|_| protocol_error())?;
        let source_created_at = parse_github_timestamp_value(self.created_at.as_deref())
            .map_err(|_| protocol_error())?;
        let source_updated_at = parse_github_timestamp_value(self.updated_at.as_deref())
            .map_err(|_| protocol_error())?;
        let state = if self.state.eq_ignore_ascii_case("open") {
            GitHubIssueState::Open
        } else if self.state.eq_ignore_ascii_case("closed") {
            GitHubIssueState::Closed
        } else {
            return Err(protocol_error());
        };
        let author_login = self
            .user
            .and_then(|user| user.login)
            .map(|login| login.trim().to_string())
            .filter(|login| !login.is_empty());
        Ok(GitHubIssueSnapshot {
            issue_id: self.id.to_string(),
            number: self.number,
            title,
            state,
            html_url,
            author_login,
            source_created_at,
            source_updated_at,
            closed_at,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::link_has_next;

    #[test]
    fn link_header_next_detection_is_case_and_quote_tolerant() {
        assert!(link_has_next(
            "<https://api.github.com/x?page=2>; rel=\"next\", <https://api.github.com/x?page=9>; rel=\"last\""
        ));
        assert!(link_has_next("<https://api.github.com/x?page=2>; rel=next"));
        assert!(!link_has_next(
            "<https://api.github.com/x?page=1>; rel=\"prev\", <https://api.github.com/x?page=1>; rel=\"first\""
        ));
        assert!(!link_has_next(""));
    }
}
