//! ProjectRepo ↔ GitHubRepo candidate matching and explicit confirmation (0027).
//!
//! A confirmed match is stored with the existing reserved columns:
//! `project_repos.provider = 'github'` and
//! `project_repos.external_repo_id = github_repos.repository_id`. No new table or migration
//! is needed. A normalized URL only proposes candidates: string equality is never treated
//! as identity, and listing never writes. `github_repos.repository_id` is the stable
//! external identity, so a GitHub rename/transfer keeps the relation while the displayed
//! metadata is read fresh from `github_repos`.

use crate::database::Database;
use crate::domain::ProjectError;
use crate::git::normalize_remote_locator;
use crate::github_repo_repository::{GitHubRepoRecord, GitHubRepoStore};
use crate::project_repository::{ProjectRepository, RepoGithubLinkOutcome};
use crate::projects;

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ProjectRepoGithubMatchState {
    Unlinked,
    Candidates,
    Confirmed,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubRepoMatchInfo {
    pub repository_id: String,
    pub owner_login: String,
    pub name: String,
    pub full_name: String,
    pub html_url: String,
    pub private: bool,
    pub archived: bool,
    pub last_confirmed_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectRepoGithubMatch {
    pub project_repo_id: String,
    pub state: ProjectRepoGithubMatchState,
    pub linked_repo: Option<GitHubRepoMatchInfo>,
    pub candidates: Vec<GitHubRepoMatchInfo>,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectRepoGithubMatchesView {
    pub project: crate::domain::Project,
    pub matches: Vec<ProjectRepoGithubMatch>,
}

fn project_not_found() -> ProjectError {
    ProjectError::new("project-not-found", "找不到这个已确认的 Project。")
}

fn repo_not_found() -> ProjectError {
    ProjectError::new(
        "repo-not-found",
        "找不到这个 ProjectRepo 关联，可能已被解除。",
    )
}

fn github_repo_not_found() -> ProjectError {
    ProjectError::new(
        "github-repo-not-found",
        "找不到这个已同步的 GitHubRepo；请先在 GitHub 页面同步该仓库。",
    )
}

/// Reduces an already-normalized network locator to the lowercase candidate-comparison key
/// for a `github.com/<owner>/<repo>` repository.
///
/// Only the exact `github.com` host with an `owner/repo` path (exactly two non-empty
/// segments) participates. Other hosts (`gitlab.com/...`) and the other normalized families
/// (`local:...`, `raw:...`) produce `None`. This key is only a candidate hint; it is never
/// persisted as an identity and never proves that two URLs are the same repository.
pub fn normalized_github_match_key(normalized_locator: &str) -> Option<String> {
    let lowered = normalized_locator.to_lowercase();
    let path = lowered.strip_prefix("github.com/")?;
    let mut segments = path.split('/');
    let owner = segments.next()?;
    let name = segments.next()?;
    if segments.next().is_some() || owner.is_empty() || name.is_empty() {
        return None;
    }
    Some(format!("github.com/{owner}/{name}"))
}

fn github_repo_match_key(record: &GitHubRepoRecord) -> Option<String> {
    normalize_remote_locator(&format!("https://github.com/{}", record.full_name))
        .and_then(|normalized| normalized_github_match_key(&normalized.locator))
}

fn match_info(record: &GitHubRepoRecord) -> GitHubRepoMatchInfo {
    GitHubRepoMatchInfo {
        repository_id: record.repository_id.clone(),
        owner_login: record.owner_login.clone(),
        name: record.name.clone(),
        full_name: record.full_name.clone(),
        html_url: record.html_url.clone(),
        private: record.private,
        archived: record.archived,
        last_confirmed_at: record.last_confirmed_at,
    }
}

fn build_matches(
    repos: &[crate::domain::ProjectRepo],
    github_repos: &[GitHubRepoRecord],
) -> Vec<ProjectRepoGithubMatch> {
    repos
        .iter()
        .map(|repo| {
            // The linked metadata always comes from the current `github_repos` row, so a
            // rename/transfer is shown immediately without rewriting the relation. A dangling
            // external id (abnormal data) is treated as unconfirmed, never fabricated.
            let linked_repo = if repo.provider == "github" {
                repo.external_repo_id
                    .as_deref()
                    .and_then(|external_id| {
                        github_repos
                            .iter()
                            .find(|record| record.repository_id == external_id)
                    })
                    .map(match_info)
            } else {
                None
            };
            let candidates: Vec<GitHubRepoMatchInfo> =
                match normalized_github_match_key(&repo.normalized_repo_url) {
                    Some(key) => github_repos
                        .iter()
                        .filter(|record| {
                            github_repo_match_key(record).as_deref() == Some(key.as_str())
                        })
                        .map(match_info)
                        .collect(),
                    None => Vec::new(),
                };
            let state = if linked_repo.is_some() {
                ProjectRepoGithubMatchState::Confirmed
            } else if !candidates.is_empty() {
                ProjectRepoGithubMatchState::Candidates
            } else {
                ProjectRepoGithubMatchState::Unlinked
            };
            ProjectRepoGithubMatch {
                project_repo_id: repo.id.clone(),
                state,
                linked_repo,
                candidates,
            }
        })
        .collect()
}

/// Lists the GitHubRepo match state for every active ProjectRepo of one Project.
///
/// Read-only: it never writes a link, modifies a Project or ProjectRepo, or calls GitHub.
/// Candidates include every synced `github_repos` row whose normalized `github.com` URL
/// matches the ProjectRepo's normalized locator, even when the ProjectRepo is already
/// confirmed (so the caller can show other candidates for an explicit re-match).
pub async fn list_project_repo_github_matches(
    database: &Database,
    project_id: &str,
) -> Result<Vec<ProjectRepoGithubMatch>, ProjectError> {
    let repository = ProjectRepository::new(database.pool());
    let project = repository
        .get_project(project_id)
        .await?
        .ok_or_else(project_not_found)?;
    let github_repos = GitHubRepoStore::new(database.pool()).list().await?;
    Ok(build_matches(&project.repos, &github_repos))
}

async fn matches_view(
    database: &Database,
    project_id: &str,
) -> Result<ProjectRepoGithubMatchesView, ProjectError> {
    // `projects::get_project` returns the enriched read model (including `repoCandidates`)
    // and re-reads the provider/external fields after the write.
    let project = projects::get_project(database, project_id).await?;
    let matches = list_project_repo_github_matches(database, project_id).await?;
    Ok(ProjectRepoGithubMatchesView { project, matches })
}

/// Explicitly confirms (or re-matches) one active ProjectRepo with one synced GitHubRepo.
///
/// The Project must exist and the target must already be present in `github_repos` (a row
/// that exists only in `github_sync_repositories` is rejected). Any synced GitHubRepo may
/// be chosen explicitly (not only a current URL candidate), which supports correcting a
/// stale or renamed locator. Multiple ProjectRepos and Projects may link the same
/// GitHubRepo. Only DevDesk's internal `project_repos.provider` / `external_repo_id` (and
/// `updated_at` bookkeeping) change; the locator, GitHub data and all history are retained.
pub async fn link_project_repo_github_repo(
    database: &Database,
    project_id: &str,
    repo_id: &str,
    github_repository_id: &str,
    now: i64,
) -> Result<ProjectRepoGithubMatchesView, ProjectError> {
    let repository = ProjectRepository::new(database.pool());
    if repository.get_project(project_id).await?.is_none() {
        return Err(project_not_found());
    }
    let target = GitHubRepoStore::new(database.pool())
        .get(github_repository_id)
        .await?;
    if target.is_none() {
        return Err(github_repo_not_found());
    }
    match repository
        .set_repo_github_link(project_id, repo_id, github_repository_id, now)
        .await?
    {
        RepoGithubLinkOutcome::Updated | RepoGithubLinkOutcome::Unchanged => {}
        RepoGithubLinkOutcome::NotFound => return Err(repo_not_found()),
    }
    matches_view(database, project_id).await
}

/// Explicitly clears the GitHubRepo match of one active ProjectRepo.
///
/// Only `provider` / `external_repo_id` are reset (back to `'local'` / `NULL`); the
/// ProjectRepo row, its locator, the GitHubRepo snapshot and all history are preserved.
/// Unlinking an already unlinked association is an idempotent no-op. The returned view is
/// fresh: if the locator still matches synced repos the state is `CANDIDATES`, otherwise
/// `UNLINKED`.
pub async fn unlink_project_repo_github_repo(
    database: &Database,
    project_id: &str,
    repo_id: &str,
    now: i64,
) -> Result<ProjectRepoGithubMatchesView, ProjectError> {
    let repository = ProjectRepository::new(database.pool());
    if repository.get_project(project_id).await?.is_none() {
        return Err(project_not_found());
    }
    match repository
        .clear_repo_github_link(project_id, repo_id, now)
        .await?
    {
        RepoGithubLinkOutcome::Updated | RepoGithubLinkOutcome::Unchanged => {}
        RepoGithubLinkOutcome::NotFound => return Err(repo_not_found()),
    }
    matches_view(database, project_id).await
}
