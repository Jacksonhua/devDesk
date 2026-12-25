//! Read-only GitHub REST API client for discovering repositories that are
//! already accessible through the user's GitHub App installations.
//!
//! Every request is a GET with the user's access token. This module never adds
//! or removes repositories from an installation, changes repository settings,
//! or calls any Issue/PR write endpoint. Tokens are used only in the
//! Authorization header and are never included in errors, logs, or DTOs.

use std::time::Duration;

use async_trait::async_trait;
use reqwest::header::{ACCEPT, AUTHORIZATION, RETRY_AFTER};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use crate::domain::ProjectError;

pub const GITHUB_API_BASE: &str = "https://api.github.com";
const API_PER_PAGE: usize = 100;
const MAX_API_PAGES: usize = 50;
const API_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitHubInstallation {
    pub id: String,
    pub account_login: String,
    pub repository_selection: String,
    pub suspended: bool,
}

/// Non-secret repository metadata returned by the accessible-repositories
/// endpoint. The numeric GitHub repository id is carried as decimal TEXT so the
/// stable identity never passes through a JavaScript number.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubRepositoryInfo {
    pub repository_id: String,
    pub installation_id: String,
    pub owner_login: String,
    pub name: String,
    pub full_name: String,
    pub html_url: String,
    pub private: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GitHubRepositoryApiErrorKind {
    Unauthorized,
    AccessBlocked,
    RateLimited,
    NotFound,
    Network,
    Server,
    Protocol,
}

impl GitHubRepositoryApiErrorKind {
    pub fn code(self) -> &'static str {
        match self {
            Self::Unauthorized => "github-authorization-revoked",
            Self::AccessBlocked => "github-installation-access-blocked",
            Self::RateLimited => "github-rate-limited",
            Self::NotFound => "github-installation-not-found",
            Self::Network => "github-network-error",
            Self::Server => "github-server-error",
            Self::Protocol => "github-protocol-error",
        }
    }

    pub fn message(self) -> &'static str {
        match self {
            Self::Unauthorized => "GitHub 授权已失效，请重新授权。",
            Self::AccessBlocked => {
                "GitHub 拒绝访问：App 可能尚未获得组织批准、权限不足或安装被限制。请在 GitHub 检查 App 安装与组织审批后重试。"
            }
            Self::RateLimited => "GitHub 请求被限流，请稍后重试。",
            Self::NotFound => {
                "找不到对应的 GitHub App 安装，可能已卸载、撤销或当前账号无权访问。请在 GitHub 检查安装后重试。"
            }
            Self::Network => "GitHub 网络请求失败，请稍后重试。",
            Self::Server => "GitHub 服务暂时不可用，请稍后重试。",
            Self::Protocol => "GitHub 返回了无法识别的仓库目录响应。",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GitHubRepositoryApiError {
    pub kind: GitHubRepositoryApiErrorKind,
}

impl GitHubRepositoryApiError {
    pub fn new(kind: GitHubRepositoryApiErrorKind) -> Self {
        Self { kind }
    }
}

#[async_trait]
pub trait GitHubRepositoryApi: Send + Sync {
    /// Read-only `GET /user`: the login of the account that authorized this token.
    async fn authenticated_login(
        &self,
        access_token: &str,
    ) -> Result<String, GitHubRepositoryApiError>;

    async fn list_installations(
        &self,
        access_token: &str,
    ) -> Result<Vec<GitHubInstallation>, GitHubRepositoryApiError>;

    async fn list_installation_repositories(
        &self,
        access_token: &str,
        installation_id: &str,
    ) -> Result<Vec<GitHubRepositoryInfo>, GitHubRepositoryApiError>;
}

pub struct HttpGitHubRepositoryApi {
    client: reqwest::Client,
    api_base: String,
}

impl HttpGitHubRepositoryApi {
    pub fn new() -> Result<Self, ProjectError> {
        Self::with_base(GITHUB_API_BASE)
    }

    /// The production base is api.github.com; tests can point the same HTTP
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

    async fn get_json<T: DeserializeOwned>(
        &self,
        access_token: &str,
        path_and_query: &str,
    ) -> Result<T, GitHubRepositoryApiError> {
        let response = self
            .client
            .get(format!("{}{}", self.api_base, path_and_query))
            .header(AUTHORIZATION, format!("Bearer {access_token}"))
            .header(ACCEPT, "application/vnd.github+json")
            .send()
            .await
            .map_err(|_| GitHubRepositoryApiError::new(GitHubRepositoryApiErrorKind::Network))?;

        let status = response.status().as_u16();
        if status == 403 {
            let exhausted = response
                .headers()
                .get("x-ratelimit-remaining")
                .and_then(|value| value.to_str().ok())
                == Some("0");
            let retry_after = response.headers().contains_key(RETRY_AFTER);
            return Err(GitHubRepositoryApiError::new(if exhausted || retry_after {
                GitHubRepositoryApiErrorKind::RateLimited
            } else {
                // GitHub's REST API does not expose a dedicated pending-approval
                // state here. A non-rate-limit 403 is surfaced with a message
                // that includes organization approval as one recoverable cause.
                GitHubRepositoryApiErrorKind::AccessBlocked
            }));
        }
        match status {
            401 => {
                return Err(GitHubRepositoryApiError::new(
                    GitHubRepositoryApiErrorKind::Unauthorized,
                ));
            }
            404 => {
                return Err(GitHubRepositoryApiError::new(
                    GitHubRepositoryApiErrorKind::NotFound,
                ));
            }
            429 => {
                return Err(GitHubRepositoryApiError::new(
                    GitHubRepositoryApiErrorKind::RateLimited,
                ));
            }
            500..=599 => {
                return Err(GitHubRepositoryApiError::new(
                    GitHubRepositoryApiErrorKind::Server,
                ));
            }
            200..=299 => {}
            _ => {
                return Err(GitHubRepositoryApiError::new(
                    GitHubRepositoryApiErrorKind::Protocol,
                ));
            }
        }

        response
            .json::<T>()
            .await
            .map_err(|_| GitHubRepositoryApiError::new(GitHubRepositoryApiErrorKind::Protocol))
    }
}

#[derive(Default, Deserialize)]
struct RawAccount {
    #[serde(default)]
    login: Option<String>,
    #[serde(default)]
    slug: Option<String>,
    #[serde(default)]
    name: Option<String>,
}

impl RawAccount {
    fn label(&self) -> String {
        self.login
            .clone()
            .or_else(|| self.slug.clone())
            .or_else(|| self.name.clone())
            .unwrap_or_else(|| "GitHub 账号".to_string())
    }
}

#[derive(Deserialize)]
struct RawInstallation {
    id: i64,
    account: RawAccount,
    #[serde(default)]
    repository_selection: Option<String>,
    #[serde(default)]
    suspended_at: Option<String>,
}

#[derive(Deserialize)]
struct RawInstallationsPage {
    total_count: i64,
    installations: Vec<RawInstallation>,
}

#[derive(Deserialize)]
struct RawViewer {
    login: Option<String>,
}

#[derive(Deserialize)]
struct RawRepository {
    id: i64,
    name: String,
    full_name: String,
    html_url: String,
    private: bool,
    owner: RawAccount,
}

#[derive(Deserialize)]
struct RawRepositoriesPage {
    total_count: i64,
    repositories: Vec<RawRepository>,
}

#[async_trait]
impl GitHubRepositoryApi for HttpGitHubRepositoryApi {
    async fn authenticated_login(
        &self,
        access_token: &str,
    ) -> Result<String, GitHubRepositoryApiError> {
        let viewer: RawViewer = self.get_json(access_token, "/user").await?;
        let login = viewer.login.unwrap_or_default();
        let login = login.trim();
        if login.is_empty() {
            return Err(GitHubRepositoryApiError::new(
                GitHubRepositoryApiErrorKind::Protocol,
            ));
        }
        Ok(login.to_string())
    }

    async fn list_installations(
        &self,
        access_token: &str,
    ) -> Result<Vec<GitHubInstallation>, GitHubRepositoryApiError> {
        let mut installations = Vec::new();
        for page in 1..=MAX_API_PAGES {
            let response: RawInstallationsPage = self
                .get_json(
                    access_token,
                    &format!("/user/installations?per_page={API_PER_PAGE}&page={page}"),
                )
                .await?;
            let received = response.installations.len();
            installations.extend(response.installations.into_iter().map(|installation| {
                GitHubInstallation {
                    id: installation.id.to_string(),
                    account_login: installation.account.label(),
                    repository_selection: installation.repository_selection.unwrap_or_default(),
                    suspended: installation.suspended_at.is_some(),
                }
            }));
            if received < API_PER_PAGE || installations.len() as i64 >= response.total_count {
                return Ok(installations);
            }
        }
        Ok(installations)
    }

    async fn list_installation_repositories(
        &self,
        access_token: &str,
        installation_id: &str,
    ) -> Result<Vec<GitHubRepositoryInfo>, GitHubRepositoryApiError> {
        if installation_id.is_empty()
            || !installation_id
                .chars()
                .all(|character| character.is_ascii_digit())
        {
            return Err(GitHubRepositoryApiError::new(
                GitHubRepositoryApiErrorKind::Protocol,
            ));
        }

        let mut repositories = Vec::new();
        for page in 1..=MAX_API_PAGES {
            let response: RawRepositoriesPage = self
                .get_json(
                    access_token,
                    &format!(
                        "/user/installations/{installation_id}/repositories?per_page={API_PER_PAGE}&page={page}"
                    ),
                )
                .await?;
            let received = response.repositories.len();
            repositories.extend(response.repositories.into_iter().map(|repository| {
                GitHubRepositoryInfo {
                    repository_id: repository.id.to_string(),
                    installation_id: installation_id.to_string(),
                    owner_login: repository.owner.label(),
                    name: repository.name,
                    full_name: repository.full_name,
                    html_url: repository.html_url,
                    private: repository.private,
                }
            }));
            if received < API_PER_PAGE || repositories.len() as i64 >= response.total_count {
                return Ok(repositories);
            }
        }
        Ok(repositories)
    }
}
