//! Read-only GitHub REST client for one page of Pull Requests.
//!
//! Only `GET /repos/{owner}/{name}/pulls` is issued. The access token is used
//! only in the Authorization header and never appears in an error, log or DTO.
//! A conditional request sends the previously stored page ETag as
//! `If-None-Match`; a 304 response carries no items. Response bodies are never
//! logged and never included in errors.

use async_trait::async_trait;
use reqwest::header::{ACCEPT, AUTHORIZATION, ETAG, IF_NONE_MATCH, LINK, RETRY_AFTER};
use serde::Deserialize;

use crate::domain::ProjectError;
use crate::github_pull_request::GitHubPullRequestState;
use crate::github_repo_api::{
    encode_path_segment, header_string, parse_github_timestamp_value, parse_retry_after_seconds,
    ACCEPT_GITHUB_JSON, API_TIMEOUT,
};
use crate::github_repository_api::GITHUB_API_BASE;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GitHubPullRequestFetchErrorKind {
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
pub struct GitHubPullRequestFetchError {
    pub kind: GitHubPullRequestFetchErrorKind,
    pub retry_after_seconds: Option<u64>,
}

impl GitHubPullRequestFetchError {
    pub fn new(kind: GitHubPullRequestFetchErrorKind) -> Self {
        Self {
            kind,
            retry_after_seconds: None,
        }
    }
}

/// Normalized subset of one GitHub Pull Request. Only the minimal real fields
/// are kept; optional fields that the response omits or nulls stay `None`.
/// `source_updated_at` is source metadata and never an event time.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitHubPullRequestSnapshot {
    pub pull_request_id: String,
    pub number: i64,
    pub title: String,
    pub state: GitHubPullRequestState,
    pub html_url: String,
    pub author_login: Option<String>,
    pub draft: Option<bool>,
    pub source_created_at: Option<i64>,
    pub source_updated_at: Option<i64>,
    pub merged_at: Option<i64>,
    pub closed_at: Option<i64>,
    /// PR body (Markdown text kept verbatim; never rendered as raw HTML).
    pub body: Option<String>,
    /// Source branch (`head.ref`); `None` when the response omitted it.
    pub source_branch: Option<String>,
    /// Target branch (`base.ref`); `None` when the response omitted it.
    pub target_branch: Option<String>,
    /// GitHub's mergeability when the list response actually supplies it.
    /// List responses frequently return null (computed lazily per-PR); null is
    /// kept as unknown and never presented as "not mergeable".
    pub mergeable: Option<bool>,
    /// Count of issue-style comments on the PR when supplied by the response.
    pub comments_count: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitHubPullRequestPageFetch {
    pub not_modified: bool,
    pub etag: Option<String>,
    pub items: Vec<GitHubPullRequestSnapshot>,
    pub has_next: bool,
}

#[async_trait]
pub trait GitHubPullRequestApi: Send + Sync {
    async fn list_pull_requests(
        &self,
        access_token: &str,
        owner: &str,
        name: &str,
        page: u32,
        etag: Option<&str>,
    ) -> Result<GitHubPullRequestPageFetch, GitHubPullRequestFetchError>;
}

pub struct HttpGitHubPullRequestApi {
    client: reqwest::Client,
    api_base: String,
}

impl HttpGitHubPullRequestApi {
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
    ) -> Result<GitHubPullRequestPageFetch, GitHubPullRequestFetchError> {
        if page < 1 {
            return Err(protocol_error());
        }
        let url = format!(
            "{}/repos/{}/{}/pulls?state=all&per_page=100&page={}&sort=created&direction=asc",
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
        let response = request.send().await.map_err(|_| {
            GitHubPullRequestFetchError::new(GitHubPullRequestFetchErrorKind::Network)
        })?;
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
                let raw: Vec<RawPullRequest> =
                    response.json().await.map_err(|_| protocol_error())?;
                let items = raw
                    .into_iter()
                    .map(RawPullRequest::into_snapshot)
                    .collect::<Result<Vec<_>, _>>()?;
                let has_next = match link_header.as_deref() {
                    Some(link) => link_has_next(link),
                    None => items.len() >= 100,
                };
                Ok(GitHubPullRequestPageFetch {
                    not_modified: false,
                    etag: response_etag,
                    items,
                    has_next,
                })
            }
            304 => Ok(GitHubPullRequestPageFetch {
                not_modified: true,
                etag: response_etag,
                items: Vec::new(),
                has_next: false,
            }),
            401 => Err(GitHubPullRequestFetchError {
                kind: GitHubPullRequestFetchErrorKind::Unauthorized,
                retry_after_seconds: retry_after,
            }),
            403 => Err(GitHubPullRequestFetchError {
                kind: if rate_limit_exhausted || has_retry_after {
                    GitHubPullRequestFetchErrorKind::RateLimited
                } else {
                    GitHubPullRequestFetchErrorKind::PermissionDenied
                },
                retry_after_seconds: retry_after,
            }),
            404 => Err(GitHubPullRequestFetchError {
                kind: GitHubPullRequestFetchErrorKind::NotFound,
                retry_after_seconds: retry_after,
            }),
            429 => Err(GitHubPullRequestFetchError {
                kind: GitHubPullRequestFetchErrorKind::RateLimited,
                retry_after_seconds: retry_after,
            }),
            500..=599 => Err(GitHubPullRequestFetchError {
                kind: GitHubPullRequestFetchErrorKind::Server,
                retry_after_seconds: retry_after,
            }),
            _ => Err(GitHubPullRequestFetchError {
                kind: GitHubPullRequestFetchErrorKind::Protocol,
                retry_after_seconds: None,
            }),
        }
    }
}

#[async_trait]
impl GitHubPullRequestApi for HttpGitHubPullRequestApi {
    async fn list_pull_requests(
        &self,
        access_token: &str,
        owner: &str,
        name: &str,
        page: u32,
        etag: Option<&str>,
    ) -> Result<GitHubPullRequestPageFetch, GitHubPullRequestFetchError> {
        self.fetch(access_token, owner, name, page, etag).await
    }
}

fn protocol_error() -> GitHubPullRequestFetchError {
    GitHubPullRequestFetchError::new(GitHubPullRequestFetchErrorKind::Protocol)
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

fn non_empty(value: String) -> Result<String, GitHubPullRequestFetchError> {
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
struct RawRef {
    #[serde(rename = "ref", default)]
    name: Option<String>,
}

#[derive(Deserialize)]
struct RawPullRequest {
    id: i64,
    number: i64,
    title: String,
    state: String,
    html_url: String,
    #[serde(default)]
    user: Option<RawUser>,
    #[serde(default)]
    draft: Option<bool>,
    #[serde(default)]
    created_at: Option<String>,
    #[serde(default)]
    updated_at: Option<String>,
    #[serde(default)]
    closed_at: Option<String>,
    #[serde(default)]
    merged_at: Option<String>,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    head: Option<RawRef>,
    #[serde(default)]
    base: Option<RawRef>,
    #[serde(default)]
    mergeable: Option<bool>,
    #[serde(default)]
    comments: Option<i64>,
}

impl RawPullRequest {
    fn into_snapshot(self) -> Result<GitHubPullRequestSnapshot, GitHubPullRequestFetchError> {
        if self.id <= 0 || self.number <= 0 {
            return Err(protocol_error());
        }
        let title = non_empty(self.title)?;
        let html_url = non_empty(self.html_url)?;
        let merged_at = parse_github_timestamp_value(self.merged_at.as_deref())
            .map_err(|_| protocol_error())?;
        let closed_at = parse_github_timestamp_value(self.closed_at.as_deref())
            .map_err(|_| protocol_error())?;
        let source_created_at = parse_github_timestamp_value(self.created_at.as_deref())
            .map_err(|_| protocol_error())?;
        let source_updated_at = parse_github_timestamp_value(self.updated_at.as_deref())
            .map_err(|_| protocol_error())?;
        let raw_state_is_open = self.state.eq_ignore_ascii_case("open");
        let raw_state_is_closed = self.state.eq_ignore_ascii_case("closed");
        if !raw_state_is_open && !raw_state_is_closed {
            return Err(protocol_error());
        }
        let state = if merged_at.is_some() {
            GitHubPullRequestState::Merged
        } else if raw_state_is_closed {
            GitHubPullRequestState::Closed
        } else {
            GitHubPullRequestState::Open
        };
        let author_login = self
            .user
            .and_then(|user| user.login)
            .map(|login| login.trim().to_string())
            .filter(|login| !login.is_empty());
        if self.comments.is_some_and(|count| count < 0) {
            return Err(protocol_error());
        }
        let branch = |value: Option<RawRef>| {
            value
                .and_then(|reference| reference.name)
                .map(|name| name.trim().to_string())
                .filter(|name| !name.is_empty())
        };
        Ok(GitHubPullRequestSnapshot {
            pull_request_id: self.id.to_string(),
            number: self.number,
            title,
            state,
            html_url,
            author_login,
            draft: self.draft,
            source_created_at,
            source_updated_at,
            merged_at,
            closed_at,
            body: self.body,
            source_branch: branch(self.head),
            target_branch: branch(self.base),
            mergeable: self.mergeable,
            comments_count: self.comments,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::{link_has_next, RawPullRequest};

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

    #[test]
    fn raw_pull_request_parses_branches_body_mergeable_and_comment_count() {
        let value = serde_json::json!({
            "id": 21,
            "number": 7,
            "title": "Rich PR",
            "state": "open",
            "html_url": "https://github.com/acme/alpha/pull/7",
            "user": { "login": "octocat" },
            "head": { "ref": " feature/pr-view " },
            "base": { "ref": "main" },
            "body": "PR body from GitHub",
            "mergeable": false,
            "comments": 2
        });
        let snapshot = serde_json::from_value::<RawPullRequest>(value)
            .unwrap()
            .into_snapshot()
            .unwrap();
        assert_eq!(snapshot.source_branch.as_deref(), Some("feature/pr-view"));
        assert_eq!(snapshot.target_branch.as_deref(), Some("main"));
        assert_eq!(snapshot.body.as_deref(), Some("PR body from GitHub"));
        assert_eq!(snapshot.mergeable, Some(false));
        assert_eq!(snapshot.comments_count, Some(2));
    }

    #[test]
    fn raw_pull_request_keeps_null_mergeable_unknown_not_false() {
        let value = serde_json::json!({
            "id": 22,
            "number": 8,
            "title": "PR with lazy mergeability",
            "state": "closed",
            "html_url": "https://github.com/acme/alpha/pull/8",
            "head": { "ref": "" },
            "base": null,
            "mergeable": null
        });
        let snapshot = serde_json::from_value::<RawPullRequest>(value)
            .unwrap()
            .into_snapshot()
            .unwrap();
        assert_eq!(snapshot.source_branch, None);
        assert_eq!(snapshot.target_branch, None);
        assert_eq!(snapshot.mergeable, None);
        assert_eq!(snapshot.comments_count, None);
        assert_eq!(snapshot.body, None);
    }
}
