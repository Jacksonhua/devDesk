//! Read-only GitHub REST clients for Issue / Pull Request detail data.
//!
//! Only GET requests are issued. Tokens appear only in the Authorization
//! header, never in errors or logs. Review / comment / commit / file endpoints
//! use the already-granted Pull requests: Read and Issues: Read App
//! permissions. CI check-runs and commit statuses require the App to have
//! Checks: Read and Commit statuses: Read; a missing grant is reported as an
//! ordinary per-area permission failure, not hidden.

use std::time::Duration;

use async_trait::async_trait;
use reqwest::header::{ACCEPT, AUTHORIZATION, LINK, RETRY_AFTER};
use serde::de::DeserializeOwned;
use serde::Deserialize;

use crate::domain::ProjectError;
use crate::github_detail_types::{
    GitHubIssueComment, GitHubPullRequestCheck, GitHubPullRequestCommit, GitHubPullRequestFile,
    GitHubPullRequestReview, GitHubPullRequestReviewComment,
};
use crate::github_repo_api::{
    encode_path_segment, parse_github_timestamp_value, parse_retry_after_seconds,
    ACCEPT_GITHUB_JSON, API_TIMEOUT,
};
use crate::github_repository_api::GITHUB_API_BASE;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GitHubDetailFetchErrorKind {
    Unauthorized,
    PermissionDenied,
    RateLimited,
    NotFound,
    Network,
    Server,
    Protocol,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitHubDetailFetchError {
    pub kind: GitHubDetailFetchErrorKind,
    pub retry_after_seconds: Option<u64>,
}

impl GitHubDetailFetchError {
    pub fn new(kind: GitHubDetailFetchErrorKind) -> Self {
        Self {
            kind,
            retry_after_seconds: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitHubDetailPage<T> {
    pub items: Vec<T>,
    pub has_next: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitHubPullRequestDetailSnapshot {
    pub mergeable: Option<bool>,
    pub head_sha: Option<String>,
}

#[async_trait]
pub trait GitHubIssueDetailApi: Send + Sync {
    async fn list_comments(
        &self,
        access_token: &str,
        owner: &str,
        name: &str,
        issue_number: i64,
        page: u32,
    ) -> Result<GitHubDetailPage<GitHubIssueComment>, GitHubDetailFetchError>;
}

#[async_trait]
pub trait GitHubPullRequestDetailApi: Send + Sync {
    async fn get_pull_request(
        &self,
        access_token: &str,
        owner: &str,
        name: &str,
        pull_request_number: i64,
    ) -> Result<GitHubPullRequestDetailSnapshot, GitHubDetailFetchError>;

    async fn list_reviews(
        &self,
        access_token: &str,
        owner: &str,
        name: &str,
        pull_request_number: i64,
        page: u32,
    ) -> Result<GitHubDetailPage<GitHubPullRequestReview>, GitHubDetailFetchError>;

    async fn list_conversation_comments(
        &self,
        access_token: &str,
        owner: &str,
        name: &str,
        pull_request_number: i64,
        page: u32,
    ) -> Result<GitHubDetailPage<GitHubIssueComment>, GitHubDetailFetchError>;

    async fn list_review_comments(
        &self,
        access_token: &str,
        owner: &str,
        name: &str,
        pull_request_number: i64,
        page: u32,
    ) -> Result<GitHubDetailPage<GitHubPullRequestReviewComment>, GitHubDetailFetchError>;

    async fn list_commits(
        &self,
        access_token: &str,
        owner: &str,
        name: &str,
        pull_request_number: i64,
        page: u32,
    ) -> Result<GitHubDetailPage<GitHubPullRequestCommit>, GitHubDetailFetchError>;

    async fn list_files(
        &self,
        access_token: &str,
        owner: &str,
        name: &str,
        pull_request_number: i64,
        page: u32,
    ) -> Result<GitHubDetailPage<GitHubPullRequestFile>, GitHubDetailFetchError>;

    async fn list_check_runs(
        &self,
        access_token: &str,
        owner: &str,
        name: &str,
        head_sha: &str,
        page: u32,
    ) -> Result<GitHubDetailPage<GitHubPullRequestCheck>, GitHubDetailFetchError>;

    async fn get_commit_status(
        &self,
        access_token: &str,
        owner: &str,
        name: &str,
        head_sha: &str,
    ) -> Result<Vec<GitHubPullRequestCheck>, GitHubDetailFetchError>;
}

fn build_client() -> Result<reqwest::Client, ProjectError> {
    reqwest::Client::builder()
        .timeout(API_TIMEOUT)
        .user_agent(format!("DevDesk/{}", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|_| {
            ProjectError::new(
                "github-client-unavailable",
                "无法初始化 GitHub API 客户端。",
            )
        })
}

fn protocol_error() -> GitHubDetailFetchError {
    GitHubDetailFetchError::new(GitHubDetailFetchErrorKind::Protocol)
}

fn link_has_next(value: &str) -> bool {
    value.split(',').any(|entry| {
        entry.split(';').skip(1).any(|parameter| {
            let parameter = parameter.trim().to_ascii_lowercase();
            parameter == "rel=\"next\"" || parameter == "rel=next"
        })
    })
}

fn page<T>(items: Vec<T>, link: Option<&str>) -> GitHubDetailPage<T> {
    let len = items.len();
    let has_next = link.map(link_has_next).unwrap_or(len >= 100);
    GitHubDetailPage { items, has_next }
}

fn timestamp(value: Option<&str>) -> Result<Option<i64>, GitHubDetailFetchError> {
    parse_github_timestamp_value(value).map_err(|_| protocol_error())
}

fn non_empty(value: String) -> Result<String, GitHubDetailFetchError> {
    let value = value.trim().to_string();
    if value.is_empty() {
        Err(protocol_error())
    } else {
        Ok(value)
    }
}

fn optional_non_empty(value: Option<String>) -> Option<String> {
    value
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn optional_login(value: Option<RawUser>) -> Option<String> {
    optional_non_empty(value.and_then(|user| user.login))
}

async fn fetch_json<T: DeserializeOwned>(
    client: &reqwest::Client,
    access_token: &str,
    url: &str,
) -> Result<(T, Option<String>), GitHubDetailFetchError> {
    let mut attempt = 0;
    loop {
        attempt += 1;
        let response = match client
            .get(url)
            .header(AUTHORIZATION, format!("Bearer {access_token}"))
            .header(ACCEPT, ACCEPT_GITHUB_JSON)
            .send()
            .await
        {
            Ok(response) => response,
            Err(_) if attempt < 2 => {
                tokio::time::sleep(Duration::from_millis(200)).await;
                continue;
            }
            Err(_) => {
                return Err(GitHubDetailFetchError::new(
                    GitHubDetailFetchErrorKind::Network,
                ))
            }
        };
        let status = response.status().as_u16();
        let retry_after_header = response
            .headers()
            .get(RETRY_AFTER)
            .and_then(|value| value.to_str().ok())
            .map(str::to_string);
        let retry_after_seconds = retry_after_header
            .as_deref()
            .and_then(parse_retry_after_seconds);
        let rate_limit_exhausted = response
            .headers()
            .get("x-ratelimit-remaining")
            .and_then(|value| value.to_str().ok())
            == Some("0");
        let link = response
            .headers()
            .get(LINK)
            .and_then(|value| value.to_str().ok())
            .map(str::to_string);

        if status == 200 {
            let value = response.json::<T>().await.map_err(|_| protocol_error())?;
            return Ok((value, link));
        }
        if (500..=599).contains(&status) && attempt < 2 {
            tokio::time::sleep(Duration::from_millis(200)).await;
            continue;
        }
        let kind = match status {
            401 => GitHubDetailFetchErrorKind::Unauthorized,
            403 if rate_limit_exhausted || retry_after_header.is_some() => {
                GitHubDetailFetchErrorKind::RateLimited
            }
            403 => GitHubDetailFetchErrorKind::PermissionDenied,
            404 => GitHubDetailFetchErrorKind::NotFound,
            429 => GitHubDetailFetchErrorKind::RateLimited,
            500..=599 => GitHubDetailFetchErrorKind::Server,
            _ => GitHubDetailFetchErrorKind::Protocol,
        };
        return Err(GitHubDetailFetchError {
            kind,
            retry_after_seconds,
        });
    }
}

fn page_url(path: &str, page: u32) -> String {
    format!("{path}?per_page=100&page={page}")
}

// ---------------------------------------------------------------------------
// Issue comments HTTP client
// ---------------------------------------------------------------------------

pub struct HttpGitHubIssueDetailApi {
    client: reqwest::Client,
    api_base: String,
}

impl HttpGitHubIssueDetailApi {
    pub fn new() -> Result<Self, ProjectError> {
        Self::with_base(GITHUB_API_BASE)
    }

    pub fn with_base(api_base: impl Into<String>) -> Result<Self, ProjectError> {
        Ok(Self {
            client: build_client()?,
            api_base: api_base.into().trim_end_matches('/').to_string(),
        })
    }
}

#[async_trait]
impl GitHubIssueDetailApi for HttpGitHubIssueDetailApi {
    async fn list_comments(
        &self,
        access_token: &str,
        owner: &str,
        name: &str,
        issue_number: i64,
        page_number: u32,
    ) -> Result<GitHubDetailPage<GitHubIssueComment>, GitHubDetailFetchError> {
        if page_number < 1 || issue_number < 1 {
            return Err(protocol_error());
        }
        let url = page_url(
            &format!(
                "{}/repos/{}/{}/issues/{issue_number}/comments",
                self.api_base,
                encode_path_segment(owner),
                encode_path_segment(name),
            ),
            page_number,
        );
        let (raw, link) = fetch_json::<Vec<RawComment>>(&self.client, access_token, &url).await?;
        let items = raw
            .into_iter()
            .map(RawComment::into_normalized)
            .collect::<Result<Vec<_>, _>>()?;
        Ok(page(items, link.as_deref()))
    }
}

// ---------------------------------------------------------------------------
// Pull Request detail HTTP client
// ---------------------------------------------------------------------------

pub struct HttpGitHubPullRequestDetailApi {
    client: reqwest::Client,
    api_base: String,
}

impl HttpGitHubPullRequestDetailApi {
    pub fn new() -> Result<Self, ProjectError> {
        Self::with_base(GITHUB_API_BASE)
    }

    pub fn with_base(api_base: impl Into<String>) -> Result<Self, ProjectError> {
        Ok(Self {
            client: build_client()?,
            api_base: api_base.into().trim_end_matches('/').to_string(),
        })
    }

    fn repo_url(&self, owner: &str, name: &str) -> String {
        format!(
            "{}/repos/{}/{}",
            self.api_base,
            encode_path_segment(owner),
            encode_path_segment(name)
        )
    }
}

#[async_trait]
impl GitHubPullRequestDetailApi for HttpGitHubPullRequestDetailApi {
    async fn get_pull_request(
        &self,
        access_token: &str,
        owner: &str,
        name: &str,
        pull_request_number: i64,
    ) -> Result<GitHubPullRequestDetailSnapshot, GitHubDetailFetchError> {
        if pull_request_number < 1 {
            return Err(protocol_error());
        }
        let url = format!("{}/pulls/{pull_request_number}", self.repo_url(owner, name));
        let (raw, _) = fetch_json::<RawPullRequestDetail>(&self.client, access_token, &url).await?;
        Ok(GitHubPullRequestDetailSnapshot {
            mergeable: raw.mergeable,
            head_sha: raw
                .head
                .and_then(|head| head.sha)
                .map(|sha| sha.trim().to_string())
                .filter(|sha| !sha.is_empty()),
        })
    }

    async fn list_reviews(
        &self,
        access_token: &str,
        owner: &str,
        name: &str,
        pull_request_number: i64,
        page_number: u32,
    ) -> Result<GitHubDetailPage<GitHubPullRequestReview>, GitHubDetailFetchError> {
        if page_number < 1 || pull_request_number < 1 {
            return Err(protocol_error());
        }
        let url = page_url(
            &format!(
                "{}/pulls/{pull_request_number}/reviews",
                self.repo_url(owner, name)
            ),
            page_number,
        );
        let (raw, link) = fetch_json::<Vec<RawReview>>(&self.client, access_token, &url).await?;
        let items = raw
            .into_iter()
            .map(RawReview::into_normalized)
            .collect::<Result<Vec<_>, _>>()?;
        Ok(page(items, link.as_deref()))
    }

    async fn list_conversation_comments(
        &self,
        access_token: &str,
        owner: &str,
        name: &str,
        pull_request_number: i64,
        page_number: u32,
    ) -> Result<GitHubDetailPage<GitHubIssueComment>, GitHubDetailFetchError> {
        if page_number < 1 || pull_request_number < 1 {
            return Err(protocol_error());
        }
        // Conversation comments on a PR live on the issues comments endpoint.
        let url = page_url(
            &format!(
                "{}/issues/{pull_request_number}/comments",
                self.repo_url(owner, name)
            ),
            page_number,
        );
        let (raw, link) = fetch_json::<Vec<RawComment>>(&self.client, access_token, &url).await?;
        let items = raw
            .into_iter()
            .map(RawComment::into_normalized)
            .collect::<Result<Vec<_>, _>>()?;
        Ok(page(items, link.as_deref()))
    }

    async fn list_review_comments(
        &self,
        access_token: &str,
        owner: &str,
        name: &str,
        pull_request_number: i64,
        page_number: u32,
    ) -> Result<GitHubDetailPage<GitHubPullRequestReviewComment>, GitHubDetailFetchError> {
        if page_number < 1 || pull_request_number < 1 {
            return Err(protocol_error());
        }
        let url = page_url(
            &format!(
                "{}/pulls/{pull_request_number}/comments",
                self.repo_url(owner, name)
            ),
            page_number,
        );
        let (raw, link) =
            fetch_json::<Vec<RawReviewComment>>(&self.client, access_token, &url).await?;
        let items = raw
            .into_iter()
            .map(RawReviewComment::into_normalized)
            .collect::<Result<Vec<_>, _>>()?;
        Ok(page(items, link.as_deref()))
    }

    async fn list_commits(
        &self,
        access_token: &str,
        owner: &str,
        name: &str,
        pull_request_number: i64,
        page_number: u32,
    ) -> Result<GitHubDetailPage<GitHubPullRequestCommit>, GitHubDetailFetchError> {
        if page_number < 1 || pull_request_number < 1 {
            return Err(protocol_error());
        }
        let url = page_url(
            &format!(
                "{}/pulls/{pull_request_number}/commits",
                self.repo_url(owner, name)
            ),
            page_number,
        );
        let (raw, link) = fetch_json::<Vec<RawCommit>>(&self.client, access_token, &url).await?;
        let items = raw
            .into_iter()
            .map(RawCommit::into_normalized)
            .collect::<Result<Vec<_>, _>>()?;
        Ok(page(items, link.as_deref()))
    }

    async fn list_files(
        &self,
        access_token: &str,
        owner: &str,
        name: &str,
        pull_request_number: i64,
        page_number: u32,
    ) -> Result<GitHubDetailPage<GitHubPullRequestFile>, GitHubDetailFetchError> {
        if page_number < 1 || pull_request_number < 1 {
            return Err(protocol_error());
        }
        let url = page_url(
            &format!(
                "{}/pulls/{pull_request_number}/files",
                self.repo_url(owner, name)
            ),
            page_number,
        );
        let (raw, link) = fetch_json::<Vec<RawFile>>(&self.client, access_token, &url).await?;
        let items = raw
            .into_iter()
            .map(RawFile::into_normalized)
            .collect::<Result<Vec<_>, _>>()?;
        Ok(page(items, link.as_deref()))
    }

    async fn list_check_runs(
        &self,
        access_token: &str,
        owner: &str,
        name: &str,
        head_sha: &str,
        page_number: u32,
    ) -> Result<GitHubDetailPage<GitHubPullRequestCheck>, GitHubDetailFetchError> {
        if page_number < 1 || head_sha.trim().is_empty() {
            return Err(protocol_error());
        }
        let url = page_url(
            &format!(
                "{}/commits/{}/check-runs",
                self.repo_url(owner, name),
                encode_path_segment(head_sha)
            ),
            page_number,
        );
        let (raw, link) =
            fetch_json::<RawCheckRunsResponse>(&self.client, access_token, &url).await?;
        let items = raw
            .check_runs
            .into_iter()
            .map(RawCheckRun::into_normalized)
            .collect::<Result<Vec<_>, _>>()?;
        Ok(page(items, link.as_deref()))
    }

    async fn get_commit_status(
        &self,
        access_token: &str,
        owner: &str,
        name: &str,
        head_sha: &str,
    ) -> Result<Vec<GitHubPullRequestCheck>, GitHubDetailFetchError> {
        if head_sha.trim().is_empty() {
            return Err(protocol_error());
        }
        let url = format!(
            "{}/commits/{}/status",
            self.repo_url(owner, name),
            encode_path_segment(head_sha)
        );
        let (raw, _) = fetch_json::<RawCombinedStatus>(&self.client, access_token, &url).await?;
        raw.statuses
            .into_iter()
            .map(RawStatus::into_normalized)
            .collect::<Result<Vec<_>, _>>()
    }
}

// ---------------------------------------------------------------------------
// Raw response shapes and normalization
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
struct RawUser {
    #[serde(default)]
    login: Option<String>,
}

#[derive(Deserialize)]
struct RawComment {
    id: i64,
    #[serde(default)]
    user: Option<RawUser>,
    body: String,
    #[serde(default)]
    created_at: Option<String>,
    #[serde(default)]
    updated_at: Option<String>,
    #[serde(default)]
    html_url: Option<String>,
}

impl RawComment {
    fn into_normalized(self) -> Result<GitHubIssueComment, GitHubDetailFetchError> {
        if self.id <= 0 {
            return Err(protocol_error());
        }
        Ok(GitHubIssueComment {
            id: self.id.to_string(),
            author_login: optional_login(self.user),
            body: self.body,
            created_at: timestamp(self.created_at.as_deref())?,
            updated_at: timestamp(self.updated_at.as_deref())?,
            html_url: optional_non_empty(self.html_url),
        })
    }
}

#[derive(Deserialize)]
struct RawReview {
    id: i64,
    #[serde(default)]
    user: Option<RawUser>,
    state: String,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    submitted_at: Option<String>,
    #[serde(default)]
    commit_id: Option<String>,
    #[serde(default)]
    html_url: Option<String>,
}

impl RawReview {
    fn into_normalized(self) -> Result<GitHubPullRequestReview, GitHubDetailFetchError> {
        if self.id <= 0 {
            return Err(protocol_error());
        }
        Ok(GitHubPullRequestReview {
            id: self.id.to_string(),
            author_login: optional_login(self.user),
            state: non_empty(self.state)?.to_ascii_uppercase(),
            body: self.body,
            submitted_at: timestamp(self.submitted_at.as_deref())?,
            commit_id: optional_non_empty(self.commit_id),
            html_url: optional_non_empty(self.html_url),
        })
    }
}

#[derive(Deserialize)]
struct RawReviewComment {
    id: i64,
    #[serde(default)]
    user: Option<RawUser>,
    body: String,
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    line: Option<i64>,
    #[serde(default)]
    created_at: Option<String>,
    #[serde(default)]
    updated_at: Option<String>,
    #[serde(default)]
    html_url: Option<String>,
    #[serde(default)]
    pull_request_review_id: Option<i64>,
    #[serde(default)]
    in_reply_to_id: Option<i64>,
}

impl RawReviewComment {
    fn into_normalized(self) -> Result<GitHubPullRequestReviewComment, GitHubDetailFetchError> {
        if self.id <= 0 || self.line.is_some_and(|line| line < 1) {
            return Err(protocol_error());
        }
        Ok(GitHubPullRequestReviewComment {
            id: self.id.to_string(),
            review_id: self.pull_request_review_id.map(|id| id.to_string()),
            in_reply_to_id: self.in_reply_to_id.map(|id| id.to_string()),
            author_login: optional_login(self.user),
            body: self.body,
            path: optional_non_empty(self.path),
            line: self.line,
            created_at: timestamp(self.created_at.as_deref())?,
            updated_at: timestamp(self.updated_at.as_deref())?,
            html_url: optional_non_empty(self.html_url),
        })
    }
}

#[derive(Deserialize)]
struct RawCommitPerson {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    date: Option<String>,
}

#[derive(Deserialize)]
struct RawCommitDetail {
    message: String,
    #[serde(default)]
    author: Option<RawCommitPerson>,
    #[serde(default)]
    committer: Option<RawCommitPerson>,
}

#[derive(Deserialize)]
struct RawCommit {
    sha: String,
    #[serde(default)]
    html_url: Option<String>,
    #[serde(default)]
    author: Option<RawUser>,
    commit: RawCommitDetail,
}

impl RawCommit {
    fn into_normalized(self) -> Result<GitHubPullRequestCommit, GitHubDetailFetchError> {
        let author_name = self
            .commit
            .author
            .as_ref()
            .and_then(|person| person.name.clone())
            .map(|name| name.trim().to_string())
            .filter(|name| !name.is_empty());
        let committed_at_text = self
            .commit
            .committer
            .as_ref()
            .and_then(|person| person.date.clone())
            .or_else(|| {
                self.commit
                    .author
                    .as_ref()
                    .and_then(|person| person.date.clone())
            });
        Ok(GitHubPullRequestCommit {
            sha: non_empty(self.sha)?,
            message: self.commit.message,
            author_login: optional_login(self.author),
            author_name,
            committed_at: timestamp(committed_at_text.as_deref())?,
            html_url: optional_non_empty(self.html_url),
        })
    }
}

#[derive(Deserialize)]
struct RawFile {
    filename: String,
    #[serde(default)]
    previous_filename: Option<String>,
    status: String,
    additions: i64,
    deletions: i64,
    changes: i64,
}

impl RawFile {
    fn into_normalized(self) -> Result<GitHubPullRequestFile, GitHubDetailFetchError> {
        if self.additions < 0 || self.deletions < 0 || self.changes < 0 {
            return Err(protocol_error());
        }
        Ok(GitHubPullRequestFile {
            filename: non_empty(self.filename)?,
            previous_filename: optional_non_empty(self.previous_filename),
            status: non_empty(self.status)?.to_ascii_lowercase(),
            additions: self.additions,
            deletions: self.deletions,
            changes: self.changes,
        })
    }
}

#[derive(Deserialize)]
struct RawPullRequestDetail {
    #[serde(default)]
    mergeable: Option<bool>,
    #[serde(default)]
    head: Option<RawHead>,
}

#[derive(Deserialize)]
struct RawHead {
    #[serde(default)]
    sha: Option<String>,
}

#[derive(Deserialize)]
struct RawApp {
    #[serde(default)]
    name: Option<String>,
}

#[derive(Deserialize)]
struct RawCheckRun {
    id: i64,
    name: String,
    status: String,
    #[serde(default)]
    conclusion: Option<String>,
    #[serde(default)]
    details_url: Option<String>,
    #[serde(default)]
    app: Option<RawApp>,
    #[serde(default)]
    started_at: Option<String>,
    #[serde(default)]
    completed_at: Option<String>,
}

impl RawCheckRun {
    fn into_normalized(self) -> Result<GitHubPullRequestCheck, GitHubDetailFetchError> {
        if self.id <= 0 {
            return Err(protocol_error());
        }
        Ok(GitHubPullRequestCheck {
            id: format!("check-run:{}", self.id),
            kind: "CHECK_RUN".to_string(),
            name: non_empty(self.name)?,
            status: Some(non_empty(self.status)?.to_ascii_lowercase()),
            conclusion: optional_non_empty(self.conclusion).map(|value| value.to_ascii_lowercase()),
            details_url: optional_non_empty(self.details_url),
            app_name: self
                .app
                .and_then(|app| app.name)
                .map(|name| name.trim().to_string())
                .filter(|name| !name.is_empty()),
            started_at: timestamp(self.started_at.as_deref())?,
            completed_at: timestamp(self.completed_at.as_deref())?,
        })
    }
}

#[derive(Deserialize)]
struct RawCheckRunsResponse {
    #[serde(default)]
    check_runs: Vec<RawCheckRun>,
}

#[derive(Deserialize)]
struct RawStatus {
    context: String,
    state: String,
    #[serde(default)]
    target_url: Option<String>,
    #[serde(default)]
    created_at: Option<String>,
    #[serde(default)]
    updated_at: Option<String>,
}

impl RawStatus {
    fn into_normalized(self) -> Result<GitHubPullRequestCheck, GitHubDetailFetchError> {
        let context = non_empty(self.context)?;
        let state = non_empty(self.state)?.to_ascii_lowercase();
        Ok(GitHubPullRequestCheck {
            id: format!("status:{context}"),
            kind: "COMMIT_STATUS".to_string(),
            name: context,
            status: Some(state),
            conclusion: None,
            details_url: optional_non_empty(self.target_url),
            app_name: None,
            started_at: timestamp(self.created_at.as_deref())?,
            completed_at: timestamp(self.updated_at.as_deref())?,
        })
    }
}

#[derive(Deserialize)]
struct RawCombinedStatus {
    #[serde(default)]
    statuses: Vec<RawStatus>,
}

#[cfg(test)]
mod tests {
    use super::{link_has_next, RawComment, RawReview, RawStatus};

    #[test]
    fn link_header_next_detection_matches_existing_clients() {
        assert!(link_has_next(
            "<https://api.github.com/x?page=2>; rel=\"next\""
        ));
        assert!(link_has_next("<https://api.github.com/x?page=2>; rel=next"));
        assert!(!link_has_next(
            "<https://api.github.com/x?page=1>; rel=\"prev\""
        ));
    }

    #[test]
    fn raw_comment_normalizes_body_author_and_timestamps() {
        let value = serde_json::json!({
            "id": 9,
            "user": { "login": "alice" },
            "body": "Hello **there**",
            "created_at": "2026-12-01T10:00:00Z",
            "updated_at": null,
            "html_url": "https://github.com/acme/alpha/issues/1#issuecomment-9"
        });
        let comment = serde_json::from_value::<RawComment>(value)
            .unwrap()
            .into_normalized()
            .unwrap();
        assert_eq!(comment.id, "9");
        assert_eq!(comment.author_login.as_deref(), Some("alice"));
        assert_eq!(comment.body, "Hello **there**");
        assert!(comment.created_at.is_some());
        assert_eq!(comment.updated_at, None);
    }

    #[test]
    fn raw_review_uppercases_state_and_keeps_missing_body_empty() {
        let value = serde_json::json!({
            "id": 10,
            "state": "changes_requested",
            "body": null,
            "submitted_at": null
        });
        let review = serde_json::from_value::<RawReview>(value)
            .unwrap()
            .into_normalized()
            .unwrap();
        assert_eq!(review.state, "CHANGES_REQUESTED");
        assert_eq!(review.body, None);
        assert_eq!(review.submitted_at, None);
    }

    #[test]
    fn raw_commit_status_maps_to_check_with_status_state() {
        let value = serde_json::json!({
            "context": "ci/build",
            "state": "failure",
            "target_url": "https://ci.example/1"
        });
        let check = serde_json::from_value::<RawStatus>(value)
            .unwrap()
            .into_normalized()
            .unwrap();
        assert_eq!(check.kind, "COMMIT_STATUS");
        assert_eq!(check.id, "status:ci/build");
        assert_eq!(check.status.as_deref(), Some("failure"));
    }
}
