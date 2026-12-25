//! Explicit GitHub repository sync-scope selection.
//!
//! The catalog is the current intersection of this GitHub App installation and
//! the user's accessible repositories. Reading the catalog never selects a
//! repository. Only an explicit add, validated against that read-only catalog,
//! persists a sync target. Selection is intentionally separate from installation
//! state: DevDesk never calls GitHub APIs that change installation access.

use std::collections::{HashMap, HashSet};

use serde::Serialize;

use crate::database::Database;
use crate::domain::ProjectError;
use crate::github_auth::{GitHubAuthService, GitHubConnectionState};
use crate::github_auth_repository::GitHubAuthRepository;
use crate::github_repository_api::{
    GitHubInstallation, GitHubRepositoryApi, GitHubRepositoryApiErrorKind, GitHubRepositoryInfo,
};
use crate::github_sync_repository::{GitHubSyncRepository, GitHubSyncRepositoryStore};
use crate::source_repository::SourceRepository;
use crate::sources::GITHUB_SOURCE_ID;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubRepositoryProblem {
    pub code: String,
    pub message: String,
    pub installation_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubRepositoryCatalog {
    /// App-installed repositories the current user can access. Selecting the
    /// catalog never writes `github_sync_repositories`.
    pub available: Vec<GitHubRepositoryInfo>,
    pub problems: Vec<GitHubRepositoryProblem>,
    pub fetched_at: i64,
    /// Login of the GitHub account that owns this access token, when readable.
    /// `None` means the optional profile read failed; it is never guessed from
    /// a repository owner or installation account.
    pub viewer_login: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubRepositorySelectionResult {
    pub selected: Vec<GitHubSyncRepository>,
    pub problems: Vec<GitHubRepositoryProblem>,
}

fn dedupe_ids(repository_ids: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut ordered = Vec::new();
    for id in repository_ids {
        let id = id.trim();
        if !id.is_empty() && seen.insert(id.to_string()) {
            ordered.push(id.to_string());
        }
    }
    ordered
}

fn suspended_problem(installation: &GitHubInstallation) -> GitHubRepositoryProblem {
    GitHubRepositoryProblem {
        code: "github-installation-suspended".to_string(),
        message: format!(
            "{} 的 GitHub App 安装已被暂停，请到 GitHub 恢复后再刷新。",
            installation.account_login
        ),
        installation_id: Some(installation.id.clone()),
    }
}

fn installation_problem(
    kind: GitHubRepositoryApiErrorKind,
    installation: &GitHubInstallation,
) -> GitHubRepositoryProblem {
    let account = &installation.account_login;
    let message = match kind {
        GitHubRepositoryApiErrorKind::AccessBlocked => format!(
            "{account} 的 GitHub App 安装当前不可访问：可能仍在等待组织批准、权限不足或安装受限。请在 GitHub 检查 App 安装与组织审批后重试。"
        ),
        GitHubRepositoryApiErrorKind::NotFound => format!(
            "找不到 {account} 的 GitHub App 安装，可能已卸载、撤销或当前账号无权访问。请在 GitHub 检查安装后重试。"
        ),
        GitHubRepositoryApiErrorKind::RateLimited => kind.message().to_string(),
        GitHubRepositoryApiErrorKind::Network
        | GitHubRepositoryApiErrorKind::Server
        | GitHubRepositoryApiErrorKind::Protocol => format!("{account}：{}", kind.message()),
        GitHubRepositoryApiErrorKind::Unauthorized => kind.message().to_string(),
    };
    GitHubRepositoryProblem {
        code: kind.code().to_string(),
        message,
        installation_id: Some(installation.id.clone()),
    }
}

fn global_api_error(kind: GitHubRepositoryApiErrorKind) -> ProjectError {
    ProjectError::new(kind.code(), kind.message())
}

async fn map_unauthorized(
    auth: &GitHubAuthService<'_>,
    kind: GitHubRepositoryApiErrorKind,
    now: i64,
) -> Result<ProjectError, ProjectError> {
    if kind == GitHubRepositoryApiErrorKind::Unauthorized {
        auth.handle_api_unauthorized(now).await?;
    }
    Ok(global_api_error(kind))
}

/// Read the current App-installed, user-accessible repository catalog. This
/// function never writes the selection table and never calls any GitHub write
/// endpoint. Partial installation failures are reported as problems while the
/// successful installations' repositories remain visible.
pub async fn list_available_repositories(
    _database: &Database,
    auth: &GitHubAuthService<'_>,
    api: &dyn GitHubRepositoryApi,
    now: i64,
) -> Result<GitHubRepositoryCatalog, ProjectError> {
    let token = auth.ensure_access_token(now).await?;
    let viewer_login = match api.authenticated_login(&token).await {
        Ok(login) => Some(login),
        Err(error) if error.kind == GitHubRepositoryApiErrorKind::Unauthorized => {
            return Err(map_unauthorized(auth, error.kind, now).await?);
        }
        Err(_) => None,
    };
    let installations = match api.list_installations(&token).await {
        Ok(installations) => installations,
        Err(error) => return Err(map_unauthorized(auth, error.kind, now).await?),
    };

    let mut available = Vec::new();
    let mut problems = Vec::new();
    for installation in installations {
        if installation.suspended {
            problems.push(suspended_problem(&installation));
            continue;
        }
        match api
            .list_installation_repositories(&token, &installation.id)
            .await
        {
            Ok(repositories) => {
                for mut repository in repositories {
                    // The route's installation is authoritative for grouping and
                    // later diagnostics even if a response omitted the field.
                    repository.installation_id = installation.id.clone();
                    available.push(repository);
                }
            }
            Err(error) if error.kind == GitHubRepositoryApiErrorKind::Unauthorized => {
                return Err(map_unauthorized(auth, error.kind, now).await?);
            }
            Err(error) => problems.push(installation_problem(error.kind, &installation)),
        }
    }

    let mut seen = HashSet::new();
    available.retain(|repository| seen.insert(repository.repository_id.clone()));
    available.sort_by(|left, right| {
        left.full_name
            .to_lowercase()
            .cmp(&right.full_name.to_lowercase())
            .then_with(|| left.repository_id.cmp(&right.repository_id))
    });

    Ok(GitHubRepositoryCatalog {
        available,
        problems,
        fetched_at: now,
        viewer_login,
    })
}

pub async fn list_selected_repositories(
    database: &Database,
) -> Result<Vec<GitHubSyncRepository>, ProjectError> {
    Ok(GitHubSyncRepositoryStore::new(database.pool())
        .list_active()
        .await?)
}

/// Explicitly add one or a batch of repositories to the sync scope. The ids
/// are re-validated against a fresh read-only catalog; ids that are not
/// currently App-installed and user-accessible are never persisted and become
/// visible problems. Existing active rows keep their original `selected_at`.
pub async fn add_sync_repositories(
    database: &Database,
    auth: &GitHubAuthService<'_>,
    api: &dyn GitHubRepositoryApi,
    repository_ids: &[String],
    now: i64,
) -> Result<GitHubRepositorySelectionResult, ProjectError> {
    let requested = dedupe_ids(repository_ids);
    if requested.is_empty() {
        return Err(ProjectError::new(
            "github-no-repositories-selected",
            "请选择至少一个要加入同步的仓库。",
        ));
    }

    let catalog = list_available_repositories(database, auth, api, now).await?;
    let by_id: HashMap<&str, &GitHubRepositoryInfo> = catalog
        .available
        .iter()
        .map(|repository| (repository.repository_id.as_str(), repository))
        .collect();
    let mut to_add = Vec::new();
    let mut problems = catalog.problems;
    for repository_id in &requested {
        if let Some(repository) = by_id.get(repository_id.as_str()) {
            to_add.push((*repository).clone());
        } else {
            problems.push(GitHubRepositoryProblem {
                code: "github-repository-not-available".to_string(),
                message: "该仓库不在当前 App 安装且你可访问的仓库中，未加入同步。请在 GitHub 检查 App 安装、仓库访问权限或组织审批后重试。".to_string(),
                installation_id: None,
            });
        }
    }

    let store = GitHubSyncRepositoryStore::new(database.pool());
    if !to_add.is_empty() {
        store.upsert_many(&to_add, now).await?;
    }
    Ok(GitHubRepositorySelectionResult {
        selected: store.list_active().await?,
        problems,
    })
}

/// Soft-remove explicit selections. This is local configuration and remains
/// available when the GitHub account is disconnected, so users can always
/// narrow their scope. No saved repository/PR/Issue history is touched.
pub async fn remove_sync_repositories(
    database: &Database,
    repository_ids: &[String],
    now: i64,
) -> Result<Vec<GitHubSyncRepository>, ProjectError> {
    let ids = dedupe_ids(repository_ids);
    let store = GitHubSyncRepositoryStore::new(database.pool());
    store.remove_many(&ids, now).await?;
    Ok(store.list_active().await?)
}

/// The only list 0026–0029 should consume when planning sync work. An active
/// selection is eligible only while the single GitHub account is CONNECTED,
/// its refresh token has not expired by the injected clock, and the GitHub
/// Source is enabled. Disconnected/reauth-required/expired accounts therefore
/// yield no targets even though the user's selection rows are retained.
pub async fn active_sync_repositories(
    database: &Database,
    now: i64,
) -> Result<Vec<GitHubSyncRepository>, ProjectError> {
    let Some(connection) = GitHubAuthRepository::new(database.pool())
        .get_connection()
        .await?
    else {
        return Ok(Vec::new());
    };
    if connection.status != GitHubConnectionState::Connected || now >= connection.refresh_expires_at
    {
        return Ok(Vec::new());
    }
    let Some(source) = SourceRepository::new(database.pool())
        .get_row(GITHUB_SOURCE_ID)
        .await?
    else {
        return Ok(Vec::new());
    };
    if !source.enabled {
        return Ok(Vec::new());
    }
    Ok(GitHubSyncRepositoryStore::new(database.pool())
        .list_active()
        .await?)
}
