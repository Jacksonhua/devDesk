//! Application service for confirming, observing and managing local Projects and their
//! ProjectPath associations.
//!
//! The service reads Git through the read-only adapter, persists confirmed Projects and
//! their snapshot/lifecycle state through `ProjectRepository`, and never writes to a
//! working copy or any other external directory. Discovery only returns candidates; the
//! only ways a Project or a ProjectPath comes into existence are explicit user actions.
//!
//! 0004 adds: explicit Git/non-Git roots on an existing Project, explicit sharing of an
//! already registered root with another Project, archive/restore of user intent, and
//! non-destructive association removal (soft state; Project and history are retained).

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;

use crate::database::Database;
use crate::domain::{
    AlreadyConfirmedPath, ObservedHead, PathAvailability, PathIssue, Project, ProjectCandidate,
    ProjectError, ProjectPath, ProjectPathKind, ProjectRepo, ProjectRepoCandidate,
    RemoteLocatorKind, RepoEvidence, ScanCoverage, ScanResult, ScanWarning,
};
use crate::git::{
    attach_shared_remote_hints, canonical_fs_path, canonical_path_hash, find_worktree_directories,
    issue_from_error, normalize_remote_locator, observe_worktree, probe_git_worktree,
    sanitize_confirmed_locator, WorktreeWalk, MAX_SCAN_WARNINGS,
};
use crate::git_change::GitChangeObservation;
use crate::git_change_repository::{invalidate_baseline, invalidate_baselines_for_project};
use crate::logging::Logger;
use crate::project_repository::{
    AddProjectPathInput, NewProjectInput, ProjectRepository, RemoveRepoResult,
    SetProjectArchivedOutcome, UpdateRepoResult,
};

#[derive(Debug)]
pub struct ConfirmOutcome {
    pub project: Project,
    pub created: bool,
}

/// Result of explicitly adding or sharing a root on an existing Project.
///
/// `added == false` means the root was already an active ProjectPath of that Project (for
/// example a monorepo subdirectory that resolves to the already registered Git top-level,
/// or a repeated share); only its latest observation was refreshed and no duplicate row
/// was created.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AddProjectPathOutcome {
    pub project: Project,
    pub added: bool,
}

/// Result of explicitly confirming one ProjectRepo candidate.
///
/// `created == false` means an identical active association already existed (repeated or
/// concurrent confirmation); no duplicate row was created and the confirmed locator was
/// not rewritten. `created == true` covers a new row and a soft-removed row revived in
/// place (same id, preserving `created_at`).
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfirmProjectRepoOutcome {
    pub project: Project,
    pub repo: ProjectRepo,
    pub created: bool,
}

struct ConfirmedPath {
    path: ProjectPath,
    project_id: String,
    project_name: String,
}

fn not_found() -> ProjectError {
    ProjectError::new("project-not-found", "找不到这个已确认的 Project。")
}

fn path_not_found() -> ProjectError {
    ProjectError::new(
        "path-not-found",
        "找不到这个 ProjectPath 关联，可能已被移除。",
    )
}

fn blank_path_error() -> ProjectError {
    ProjectError::new("invalid-input", "请输入要添加的目录路径。")
}

fn repo_not_found() -> ProjectError {
    ProjectError::new(
        "repo-not-found",
        "找不到这个 ProjectRepo 关联，可能已被解除。",
    )
}

fn repo_exists_error() -> ProjectError {
    ProjectError::new(
        "project-repo-exists",
        "这个 Project 已经确认过相同规范化地址的 ProjectRepo 关联；请先修正或解除已有那条关联。",
    )
}

fn invalid_repo_locator_error() -> ProjectError {
    ProjectError::new("invalid-input", "请输入或选择一个 remote 地址。")
}

fn unreadable_repo_locator_error() -> ProjectError {
    ProjectError::new("invalid-input", "无法识别这个 remote 地址。")
}

fn non_git_unavailable_issue() -> PathIssue {
    PathIssue::new("path-unavailable", "目录不存在或当前不可访问。")
}

fn non_git_not_directory_issue() -> PathIssue {
    PathIssue::new("path-not-a-directory", "路径不是目录。")
}

fn identity_changed_issue(kind: ProjectPathKind) -> PathIssue {
    match kind {
        ProjectPathKind::Git => PathIssue::new(
            "worktree-root-changed",
            "Git 工作树顶层已不同于已确认的路径；已保留原 ProjectPath，未自动改写。",
        ),
        ProjectPathKind::NonGit => PathIssue::new(
            "path-identity-changed",
            "目录的真实路径已不同于已确认的根；已保留原 ProjectPath，未自动改写。",
        ),
    }
}

fn suggested_name(root: &Path) -> String {
    root.file_name()
        .and_then(|name| name.to_str())
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| root.to_string_lossy().into_owned())
}

fn relative_directory(scan_root: &Path, directory: &Path) -> String {
    let relative = directory.strip_prefix(scan_root).unwrap_or(directory);
    let text = relative.to_string_lossy().replace('\\', "/");
    if text.is_empty() {
        ".".to_string()
    } else {
        text
    }
}

fn comparison_path(path: &str) -> String {
    let mut value = path.replace('\\', "/");
    while value.len() > 1 && value.ends_with('/') {
        value.pop();
    }
    if cfg!(windows) {
        value = value.to_lowercase();
    }
    value
}

/// True when a stored confirmed root is at or below the scanned directory. This is only
/// used to decide which confirmed paths to re-verify during a scan; it never creates or
/// removes Projects.
fn is_within_scan_root(root_path: &str, scan_root: &str) -> bool {
    let root = comparison_path(root_path);
    let scan = comparison_path(scan_root);
    if root == scan {
        return true;
    }
    if scan == "/" {
        return root.starts_with('/');
    }
    root.strip_prefix(&scan)
        .map(|rest| rest.starts_with('/'))
        .unwrap_or(false)
}

fn push_warning(warnings: &mut Vec<ScanWarning>, warnings_omitted: &mut u32, warning: ScanWarning) {
    if warnings.len() >= MAX_SCAN_WARNINGS {
        *warnings_omitted = warnings_omitted.saturating_add(1);
        return;
    }
    warnings.push(warning);
}

fn extend_already_confirmed(
    already_confirmed: &mut Vec<AlreadyConfirmedPath>,
    seen: &mut HashSet<(String, String)>,
    entries: &[AlreadyConfirmedPath],
    hash: &str,
) {
    for entry in entries {
        if seen.insert((entry.project_id.clone(), hash.to_string())) {
            already_confirmed.push(entry.clone());
        }
    }
}

/// Outcome of one path validation. The path availability and snapshot are
/// already persisted; the outcome lets the caller attribute the observation to
/// the Git Source's sync coverage without re-reading the database.
#[derive(Debug, Clone)]
pub(crate) struct PathValidationOutcome {
    pub success: bool,
    pub issue: Option<PathIssue>,
    /// HEAD commit captured by the successful Git observation; `None` for an unborn HEAD
    /// or a failed/non-Git validation. Commit history collection uses this exact revision.
    pub observed_head_oid: Option<String>,
    /// Coarse checkout/worktree evidence from the same validated snapshot. `None` on a
    /// failed/non-Git validation or when the working-tree fields contradict each other.
    pub change_observation: Option<GitChangeObservation>,
}

fn validation_success(
    observed_head_oid: Option<String>,
    change_observation: Option<GitChangeObservation>,
) -> PathValidationOutcome {
    PathValidationOutcome {
        success: true,
        issue: None,
        observed_head_oid,
        change_observation,
    }
}

fn validation_failure(issue: PathIssue) -> PathValidationOutcome {
    PathValidationOutcome {
        success: false,
        issue: Some(issue),
        observed_head_oid: None,
        change_observation: None,
    }
}

struct CandidateGroup {
    normalized_locator: String,
    locator_kind: RemoteLocatorKind,
    evidence: Vec<RepoEvidence>,
}

fn locator_kind_rank(kind: RemoteLocatorKind) -> u8 {
    match kind {
        RemoteLocatorKind::Network => 0,
        RemoteLocatorKind::Local => 1,
        RemoteLocatorKind::Generic => 2,
    }
}

/// Derives candidate ProjectRepo suggestions from local Git snapshot remotes only.
///
/// * Only Git ProjectPaths with a snapshot contribute; a NonGit root never does.
/// * Equivalent normalized locator forms observed on any remote name or path are grouped
///   into one suggestion that keeps every evidence item (path, remote name, raw sanitized
///   URL, observed time, availability).
/// * Evidence from a currently unavailable path is retained from its last successful
///   snapshot and flagged `path_available = false`, so callers label it as stale.
/// * Matching an active confirmed association by normalized locator only sets
///   `confirmed`; it never creates, removes or rewrites an association, and the same
///   locator confirmed by another Project is never considered here.
fn compute_repo_candidates(
    paths: &[ProjectPath],
    repos: &[ProjectRepo],
) -> Vec<ProjectRepoCandidate> {
    let mut groups: Vec<CandidateGroup> = Vec::new();
    let mut by_key: HashMap<(RemoteLocatorKind, String), usize> = HashMap::new();
    for path in paths {
        if path.kind != ProjectPathKind::Git {
            continue;
        }
        let Some(snapshot) = path.snapshot.as_ref() else {
            continue;
        };
        let path_available = path.availability == PathAvailability::Available;
        for remote in &snapshot.remotes {
            let Some(normalized) = normalize_remote_locator(&remote.url) else {
                continue;
            };
            let key = (normalized.kind, normalized.locator.clone());
            let index = match by_key.get(&key) {
                Some(index) => *index,
                None => {
                    groups.push(CandidateGroup {
                        normalized_locator: normalized.locator.clone(),
                        locator_kind: normalized.kind,
                        evidence: Vec::new(),
                    });
                    by_key.insert(key, groups.len() - 1);
                    groups.len() - 1
                }
            };
            let evidence = RepoEvidence {
                project_path_id: path.id.clone(),
                root_path: path.root_path.clone(),
                remote_name: remote.name.clone(),
                observed_url: remote.url.clone(),
                redacted: remote.redacted,
                observed_at: snapshot.observed_at,
                path_available,
            };
            let group = &mut groups[index];
            let already_recorded = group.evidence.iter().any(|existing| {
                existing.project_path_id == evidence.project_path_id
                    && existing.remote_name == evidence.remote_name
                    && existing.observed_url == evidence.observed_url
            });
            if !already_recorded {
                group.evidence.push(evidence);
            }
        }
    }
    groups.sort_by(|left, right| {
        locator_kind_rank(left.locator_kind)
            .cmp(&locator_kind_rank(right.locator_kind))
            .then_with(|| left.normalized_locator.cmp(&right.normalized_locator))
    });
    groups
        .into_iter()
        .map(|group| ProjectRepoCandidate {
            confirmed: repos.iter().any(|repo| {
                repo.locator_kind == group.locator_kind
                    && repo.normalized_repo_url == group.normalized_locator
            }),
            normalized_locator: group.normalized_locator,
            locator_kind: group.locator_kind,
            evidence: group.evidence,
        })
        .collect()
}

/// Fills the read-time derived `repo_candidates` of a Project. Candidates are never
/// persisted; the only persisted evidence of a confirmed association is `project.repos`.
fn enrich_project(mut project: Project) -> Project {
    project.repo_candidates = compute_repo_candidates(&project.paths, &project.repos);
    project
}

fn enrich_projects(projects: Vec<Project>) -> Vec<Project> {
    projects.into_iter().map(enrich_project).collect()
}

/// Re-validates one active confirmed ProjectPath according to how it was confirmed.
///
/// * Git roots are re-read through the read-only Git adapter; a changed top-level or a
///   failed read records availability without rewriting the stored root or its snapshot.
/// * Non-Git roots are validated with filesystem metadata only; a successful validation
///   never touches the Git snapshot table, so no branch/commit/remote data is invented.
///
/// Availability is an observation independent of the Project's ACTIVE/ARCHIVED intent.
pub(crate) async fn validate_confirmed_path(
    repository: &ProjectRepository<'_>,
    path: &ProjectPath,
    now: i64,
) -> Result<PathValidationOutcome, ProjectError> {
    match path.kind {
        ProjectPathKind::Git => match observe_worktree(Path::new(&path.root_path), now).await {
            Ok(observation) => {
                let observed_hash = canonical_path_hash(&observation.canonical_root);
                if observed_hash != path.canonical_path_hash {
                    // The stored ProjectPath is canonical and is not silently rewritten.
                    let issue = identity_changed_issue(ProjectPathKind::Git);
                    repository
                        .record_observation_failure(&path.id, now, &issue)
                        .await?;
                    Ok(validation_failure(issue))
                } else {
                    let observed_head_oid = match &observation.snapshot.head {
                        ObservedHead::Branch { oid, .. } => oid.clone(),
                        ObservedHead::Detached { oid } => Some(oid.clone()),
                    };
                    repository
                        .record_observation_success(&path.id, now, &observation.snapshot)
                        .await?;
                    let change_observation =
                        GitChangeObservation::from_snapshot(&observation.snapshot);
                    Ok(validation_success(observed_head_oid, change_observation))
                }
            }
            Err(error) => {
                // Keep the last good snapshot; availability and last_scanned_at record the
                // failed read and its reason.
                let issue = issue_from_error(&error);
                repository
                    .record_observation_failure(&path.id, now, &issue)
                    .await?;
                Ok(validation_failure(issue))
            }
        },
        ProjectPathKind::NonGit => match canonical_fs_path(Path::new(&path.root_path)) {
            Ok(canonical_root) => {
                if canonical_path_hash(&canonical_root) != path.canonical_path_hash {
                    let issue = identity_changed_issue(ProjectPathKind::NonGit);
                    repository
                        .record_observation_failure(&path.id, now, &issue)
                        .await?;
                    Ok(validation_failure(issue))
                } else {
                    match fs::metadata(&canonical_root) {
                        Ok(metadata) if metadata.is_dir() => {
                            repository
                                .record_path_validation_success(&path.id, now)
                                .await?;
                            Ok(validation_success(None, None))
                        }
                        Ok(_) => {
                            let issue = non_git_not_directory_issue();
                            repository
                                .record_observation_failure(&path.id, now, &issue)
                                .await?;
                            Ok(validation_failure(issue))
                        }
                        Err(_) => {
                            let issue = non_git_unavailable_issue();
                            repository
                                .record_observation_failure(&path.id, now, &issue)
                                .await?;
                            Ok(validation_failure(issue))
                        }
                    }
                }
            }
            Err(_) => {
                let issue = non_git_unavailable_issue();
                repository
                    .record_observation_failure(&path.id, now, &issue)
                    .await?;
                Ok(validation_failure(issue))
            }
        },
    }
}

struct ScanExecution {
    result: ScanResult,
    git_validations: Vec<crate::sources::GitPathRefreshRecord>,
}

/// Scans a user-chosen directory for actual Git working copies. It never creates a
/// Project and never deletes anything. Confirmed paths inside the scan scope are
/// re-validated (success updates the observation, failure marks the path unavailable
/// while preserving the snapshot); all other confirmed Projects are left untouched.
///
/// The successful result and its uncovered gaps are recorded against the unique
/// Project Scanner Source. Confirmed Git paths re-observed during the scan are
/// recorded as their own Git Source batch when at least one such path exists.
pub async fn scan_directory(
    database: &Database,
    root: &str,
    now: i64,
) -> Result<ScanResult, ProjectError> {
    match scan_directory_inner(database, root, now).await {
        Ok(execution) => {
            if let Err(error) =
                crate::sources::record_project_scanner_success(database, &execution.result, now)
                    .await
            {
                for record in &execution.git_validations {
                    invalidate_baseline(database.pool(), &record.project_id, &record.path_id, now)
                        .await?;
                }
                return Err(error);
            }
            if !execution.git_validations.is_empty() {
                crate::sources::record_git_path_refresh(database, &execution.git_validations, now)
                    .await?;
            }
            Ok(execution.result)
        }
        Err(error) => {
            // The scan did not complete observation for the confirmed Git paths in its
            // declared scope: void their comparable baselines so a later scan only
            // re-establishes them. Paths outside the scan scope are unaffected.
            let projects = ProjectRepository::new(database.pool())
                .list_projects()
                .await?;
            let scan_scope = root.trim();
            for project in &projects {
                for path in &project.paths {
                    if path.kind == ProjectPathKind::Git
                        && !scan_scope.is_empty()
                        && is_within_scan_root(&path.root_path, scan_scope)
                    {
                        invalidate_baseline(database.pool(), &project.id, &path.id, now).await?;
                    }
                }
            }
            // Best effort: a failed attempt is useful history, but recording it
            // must not replace the real scan error returned to the caller.
            let _ =
                crate::sources::record_project_scanner_failure(database, root, &error, now).await;
            Err(error)
        }
    }
}

async fn scan_directory_inner(
    database: &Database,
    root: &str,
    now: i64,
) -> Result<ScanExecution, ProjectError> {
    let trimmed = root.trim();
    if trimmed.is_empty() {
        return Err(ProjectError::new(
            "invalid-input",
            "请输入要扫描的目录路径。",
        ));
    }
    let canonical_root = canonical_fs_path(Path::new(trimmed)).map_err(|_| {
        ProjectError::new(
            "scan-root-unavailable",
            "无法访问扫描目录：目录不存在或不可读取。",
        )
    })?;
    if !canonical_root.is_dir() {
        return Err(ProjectError::new(
            "scan-root-not-directory",
            "扫描路径不是目录。",
        ));
    }
    let display_root = canonical_root.to_string_lossy().into_owned();
    let repository = ProjectRepository::new(database.pool());
    let existing_projects = repository.list_projects().await?;
    let confirmed_paths: Vec<ConfirmedPath> = existing_projects
        .iter()
        .flat_map(|project| {
            project.paths.iter().map(|path| ConfirmedPath {
                path: path.clone(),
                project_id: project.id.clone(),
                project_name: project.name.clone(),
            })
        })
        .collect();
    // One canonical root may be shared by several Projects. Every sharing Project is
    // reported in `already_confirmed`; the root is never proposed again as a candidate.
    let mut confirmed_by_hash: HashMap<String, Vec<AlreadyConfirmedPath>> = HashMap::new();
    for confirmed in &confirmed_paths {
        confirmed_by_hash
            .entry(confirmed.path.canonical_path_hash.clone())
            .or_default()
            .push(AlreadyConfirmedPath {
                project_id: confirmed.project_id.clone(),
                project_name: confirmed.project_name.clone(),
                root_path: confirmed.path.root_path.clone(),
            });
    }

    let WorktreeWalk {
        directories: walk_directories,
        warnings: walk_warnings,
        visited_directories,
        filtered_directories,
        skipped_links,
        limit_hits,
        warnings_omitted: walk_warnings_omitted,
    } = find_worktree_directories(&canonical_root);
    let mut warnings: Vec<ScanWarning> = walk_warnings;
    let mut warnings_omitted = walk_warnings_omitted;

    let mut already_confirmed: Vec<AlreadyConfirmedPath> = Vec::new();
    let mut already_confirmed_keys: HashSet<(String, String)> = HashSet::new();
    let mut candidate_directories: Vec<(std::path::PathBuf, String)> = Vec::new();
    let mut seen_candidate_hashes: HashSet<String> = HashSet::new();
    for directory in &walk_directories {
        match canonical_fs_path(directory) {
            Ok(canonical) => {
                let hash = canonical_path_hash(&canonical);
                if let Some(entries) = confirmed_by_hash.get(&hash) {
                    extend_already_confirmed(
                        &mut already_confirmed,
                        &mut already_confirmed_keys,
                        entries,
                        &hash,
                    );
                } else if seen_candidate_hashes.insert(hash.clone()) {
                    candidate_directories.push((directory.clone(), hash));
                }
            }
            Err(_) => push_warning(
                &mut warnings,
                &mut warnings_omitted,
                ScanWarning {
                    directory: relative_directory(&canonical_root, directory),
                    code: "worktree-unavailable".to_string(),
                    message: "无法解析此目录的真实路径，已跳过。".to_string(),
                },
            ),
        }
    }

    // Re-validate every already-confirmed path in the scanned scope, including a path whose
    // directory was deleted (it is not discovered by the walk but is still verified so its
    // availability is honest). Failures never delete a Project/ProjectPath or snapshot.
    let mut git_validations: Vec<crate::sources::GitPathRefreshRecord> = Vec::new();
    for confirmed in &confirmed_paths {
        if is_within_scan_root(&confirmed.path.root_path, &display_root) {
            let outcome = validate_confirmed_path(&repository, &confirmed.path, now).await?;
            if confirmed.path.kind == ProjectPathKind::Git {
                git_validations.push(crate::sources::GitPathRefreshRecord {
                    project_id: confirmed.project_id.clone(),
                    project_name: confirmed.project_name.clone(),
                    path_id: confirmed.path.id.clone(),
                    root_path: confirmed.path.root_path.clone(),
                    success: outcome.success,
                    issue: outcome.issue,
                    observed_head_oid: outcome.observed_head_oid,
                    change_observation: outcome.change_observation,
                });
            }
        }
    }

    let mut candidates: Vec<ProjectCandidate> = Vec::new();
    let mut candidate_hashes: HashSet<String> = HashSet::new();
    for (directory, expected_hash) in &candidate_directories {
        match observe_worktree(directory, now).await {
            Ok(observation) => {
                let hash = canonical_path_hash(&observation.canonical_root);
                if hash != *expected_hash {
                    // The directory changed while scanning. Re-check against confirmed
                    // paths before offering it as a candidate.
                    if let Some(entries) = confirmed_by_hash.get(&hash) {
                        extend_already_confirmed(
                            &mut already_confirmed,
                            &mut already_confirmed_keys,
                            entries,
                            &hash,
                        );
                        continue;
                    }
                    if !candidate_hashes.insert(hash.clone()) {
                        continue;
                    }
                } else {
                    candidate_hashes.insert(hash.clone());
                }
                candidates.push(ProjectCandidate {
                    root_path: observation.canonical_root.to_string_lossy().into_owned(),
                    canonical_path_hash: hash,
                    suggested_name: suggested_name(&observation.canonical_root),
                    git: observation.snapshot,
                    shared_remote_hints: Vec::new(),
                });
            }
            Err(error) => push_warning(
                &mut warnings,
                &mut warnings_omitted,
                ScanWarning {
                    directory: relative_directory(&canonical_root, directory),
                    code: error.code.clone(),
                    message: error.message.clone(),
                },
            ),
        }
    }

    candidates.sort_by(|left, right| left.root_path.cmp(&right.root_path));
    already_confirmed.sort_by(|left, right| left.root_path.cmp(&right.root_path));
    attach_shared_remote_hints(&mut candidates);

    Ok(ScanExecution {
        result: ScanResult {
            scan_root: display_root,
            scanned_at: now,
            candidates,
            already_confirmed,
            warnings,
            coverage: ScanCoverage {
                visited_directories,
                filtered_directories,
                skipped_links,
                limit_hits,
                warnings_omitted,
            },
        },
        git_validations,
    })
}

/// Explicitly confirms a real Git worktree. The canonical Git top-level is persisted, not
/// a subdirectory or a caller-supplied path string. Persistence is atomic (Project,
/// ProjectPath, snapshot in one transaction) and idempotent by canonical path hash for
/// active associations: a duplicate or concurrent confirm returns the already-created
/// Project unchanged. It never adds the root to another Project; that is an explicit share.
pub async fn confirm_candidate(
    database: &Database,
    root_path: &str,
    now: i64,
) -> Result<ConfirmOutcome, ProjectError> {
    let trimmed = root_path.trim();
    if trimmed.is_empty() {
        return Err(ProjectError::new(
            "invalid-input",
            "请选择一个 Git 工作副本目录。",
        ));
    }
    let metadata = fs::metadata(Path::new(trimmed)).map_err(|_| {
        ProjectError::new("worktree-unavailable", "工作副本目录不存在或当前不可访问。")
    })?;
    if !metadata.is_dir() {
        return Err(ProjectError::new(
            "worktree-unavailable",
            "工作副本路径不是目录。",
        ));
    }
    let observation = observe_worktree(Path::new(trimmed), now).await?;
    let canonical_root = observation.canonical_root;
    let canonical_hash = canonical_path_hash(&canonical_root);
    let root_text = canonical_root.to_string_lossy().into_owned();
    let name = suggested_name(&canonical_root);
    let repository = ProjectRepository::new(database.pool());
    let (project_id, created) = repository
        .confirm_project(&NewProjectInput {
            name: &name,
            root_path: &root_text,
            canonical_path_hash: &canonical_hash,
            snapshot: &observation.snapshot,
            now,
        })
        .await?;
    let project = repository.get_project(&project_id).await?.ok_or_else(|| {
        ProjectError::new("database-error", "已确认的 Project 无法重新读取，请重试。")
    })?;
    crate::agent_projects::reconcile_after_project_change(database, now).await?;
    Ok(ConfirmOutcome {
        project: enrich_project(project),
        created,
    })
}

pub async fn list_projects(database: &Database) -> Result<Vec<Project>, ProjectError> {
    let projects = ProjectRepository::new(database.pool())
        .list_projects()
        .await?;
    Ok(enrich_projects(projects))
}

pub async fn get_project(database: &Database, project_id: &str) -> Result<Project, ProjectError> {
    let project = ProjectRepository::new(database.pool())
        .get_project(project_id)
        .await?
        .ok_or_else(not_found)?;
    Ok(enrich_project(project))
}

/// Manually refreshes every active ProjectPath of one Project. Individual read/validation
/// failures are recorded as availability issues and leave the last successful snapshot in
/// place. The returned detail always reflects what was actually persisted.
pub async fn refresh_project(
    database: &Database,
    project_id: &str,
    now: i64,
) -> Result<Project, ProjectError> {
    let repository = ProjectRepository::new(database.pool());
    let project = match repository.get_project(project_id).await {
        Ok(Some(project)) => project,
        Ok(None) => return Err(not_found()),
        Err(error) => {
            invalidate_baselines_for_project(database.pool(), project_id, now).await?;
            return Err(error.into());
        }
    };
    let mut git_validations = Vec::new();
    for path in &project.paths {
        let outcome = match validate_confirmed_path(&repository, path, now).await {
            Ok(outcome) => outcome,
            Err(error) => {
                // The project refresh aborted before recording its Git batch; no path of
                // this Project may keep a comparable baseline across that gap.
                invalidate_baselines_for_project(database.pool(), &project.id, now).await?;
                return Err(error);
            }
        };
        if path.kind == ProjectPathKind::Git {
            git_validations.push(crate::sources::GitPathRefreshRecord {
                project_id: project.id.clone(),
                project_name: project.name.clone(),
                path_id: path.id.clone(),
                root_path: path.root_path.clone(),
                success: outcome.success,
                issue: outcome.issue,
                observed_head_oid: outcome.observed_head_oid,
                change_observation: outcome.change_observation,
            });
        }
    }
    if !git_validations.is_empty() {
        crate::sources::record_git_path_refresh(database, &git_validations, now).await?;
    }
    let refreshed = repository
        .get_project(project_id)
        .await?
        .ok_or_else(not_found)?;
    Ok(enrich_project(refreshed))
}

async fn require_project(
    repository: &ProjectRepository<'_>,
    project_id: &str,
) -> Result<(), ProjectError> {
    if repository.get_project(project_id).await?.is_none() {
        return Err(not_found());
    }
    Ok(())
}

/// Explicitly adds a Git working copy root to an existing Project.
///
/// The read-only Git adapter resolves the real worktree top-level (a subdirectory or
/// monorepo package resolves to the same top-level root and therefore never creates a new
/// ProjectPath). The identity is normalized via `canonical_fs_path` + `canonical_path_hash`;
/// the same root already active on this Project is refreshed, not duplicated, while another
/// Project's active association is never touched (sharing is a separate explicit action).
pub async fn add_git_root(
    database: &Database,
    project_id: &str,
    root_path: &str,
    now: i64,
) -> Result<AddProjectPathOutcome, ProjectError> {
    let trimmed = root_path.trim();
    if trimmed.is_empty() {
        return Err(blank_path_error());
    }
    let repository = ProjectRepository::new(database.pool());
    require_project(&repository, project_id).await?;
    let observation = match observe_worktree(Path::new(trimmed), now).await {
        Ok(observation) => observation,
        Err(error) => {
            // The explicit add attempt failed to observe. Conservatively void this
            // Project's comparable baselines before returning the observation error.
            invalidate_baselines_for_project(database.pool(), project_id, now).await?;
            return Err(error);
        }
    };
    let canonical_root = observation.canonical_root;
    let canonical_hash = canonical_path_hash(&canonical_root);
    let root_text = canonical_root.to_string_lossy().into_owned();
    let result = repository
        .add_or_update_path(&AddProjectPathInput {
            project_id,
            root_path: &root_text,
            canonical_path_hash: &canonical_hash,
            kind: ProjectPathKind::Git,
            snapshot: Some(&observation.snapshot),
            issue: None,
            now,
        })
        .await?;
    let project = repository
        .get_project(project_id)
        .await?
        .ok_or_else(not_found)?;
    crate::agent_projects::reconcile_after_project_change(database, now).await?;
    Ok(AddProjectPathOutcome {
        project: enrich_project(project),
        added: result.added,
    })
}

/// Explicitly confirms a non-Git root on an existing Project.
///
/// This is the only way a non-Git directory becomes a ProjectPath: scanning never proposes
/// non-Git directories. The directory itself (canonicalized) is the root. It is refused
/// when Git reports that it lies inside a working copy (for example a monorepo package),
/// so a subdirectory can never masquerade as an independent non-Git root. If Git cannot be
/// asked at all, the probe error is returned rather than guessing.
pub async fn add_non_git_root(
    database: &Database,
    project_id: &str,
    root_path: &str,
    now: i64,
) -> Result<AddProjectPathOutcome, ProjectError> {
    let trimmed = root_path.trim();
    if trimmed.is_empty() {
        return Err(blank_path_error());
    }
    let repository = ProjectRepository::new(database.pool());
    require_project(&repository, project_id).await?;
    let metadata = fs::metadata(Path::new(trimmed))
        .map_err(|_| ProjectError::new("path-unavailable", "目录不存在或当前不可访问。"))?;
    if !metadata.is_dir() {
        return Err(ProjectError::new("path-not-a-directory", "路径不是目录。"));
    }
    let canonical_root = canonical_fs_path(Path::new(trimmed))
        .map_err(|_| ProjectError::new("path-unavailable", "目录不存在或当前不可访问。"))?;
    if probe_git_worktree(&canonical_root).await?.is_some() {
        return Err(ProjectError::new(
            "git-worktree-root-required",
            "该目录位于 Git 工作副本内。Git 工作副本请使用 Git 根（会登记工作树顶层）；非 Git 根只能选择不属于任何 Git 工作副本的独立目录。",
        ));
    }
    let canonical_hash = canonical_path_hash(&canonical_root);
    let root_text = canonical_root.to_string_lossy().into_owned();
    let result = repository
        .add_or_update_path(&AddProjectPathInput {
            project_id,
            root_path: &root_text,
            canonical_path_hash: &canonical_hash,
            kind: ProjectPathKind::NonGit,
            snapshot: None,
            issue: None,
            now,
        })
        .await?;
    let project = repository
        .get_project(project_id)
        .await?
        .ok_or_else(not_found)?;
    crate::agent_projects::reconcile_after_project_change(database, now).await?;
    Ok(AddProjectPathOutcome {
        project: enrich_project(project),
        added: result.added,
    })
}

/// Explicitly shares a root that is already registered on one Project with another Project.
///
/// The source association is located by its ProjectPath id and is never moved, rewritten
/// or removed. The target Project gets its own per-Project association for the same
/// canonical identity (creating one, refreshing an active one, or reviving a previously
/// removed one). The filesystem is only re-validated: a currently unavailable root still
/// gets the explicit association, recorded as UNAVAILABLE until a later validation
/// recovers; a root whose real identity changed is recorded as unavailable, not rewritten.
pub async fn share_registered_path(
    database: &Database,
    source_path_id: &str,
    target_project_id: &str,
    now: i64,
) -> Result<AddProjectPathOutcome, ProjectError> {
    let repository = ProjectRepository::new(database.pool());
    let projects = repository.list_projects().await?;
    let target = projects
        .iter()
        .find(|project| project.id == target_project_id)
        .ok_or_else(not_found)?;
    let source = projects
        .iter()
        .flat_map(|project| project.paths.iter().map(move |path| (project, path)))
        .find(|(_, path)| path.id == source_path_id);
    let Some((source_project, source_path)) = source else {
        return Err(path_not_found());
    };
    if source_project.id == target.id {
        return Err(ProjectError::new(
            "invalid-input",
            "该路径已属于这个 Project，无需再共享。",
        ));
    }

    if source_path.kind == ProjectPathKind::Git {
        // Sharing re-observes (or fails to observe) the source root without recording a
        // Git Source refresh. That is an observation-chain boundary for the source path:
        // void its comparable baseline before any fallible target write.
        invalidate_baseline(database.pool(), &source_project.id, &source_path.id, now).await?;
    }

    // Re-validate the registered root's real identity without ever rewriting the source.
    // Availability is an observation: a currently missing directory does not block the
    // explicit association, it is recorded as unavailable with its stable issue.
    let mut root_text = source_path.root_path.clone();
    let mut snapshot = None;
    let mut issue = None;
    match source_path.kind {
        ProjectPathKind::Git => {
            match observe_worktree(Path::new(&source_path.root_path), now).await {
                Ok(observation) => {
                    if canonical_path_hash(&observation.canonical_root)
                        != source_path.canonical_path_hash
                    {
                        issue = Some(identity_changed_issue(ProjectPathKind::Git));
                    } else {
                        root_text = observation.canonical_root.to_string_lossy().into_owned();
                        snapshot = Some(observation.snapshot);
                    }
                }
                Err(error) => {
                    issue = Some(issue_from_error(&error));
                }
            }
        }
        ProjectPathKind::NonGit => match canonical_fs_path(Path::new(&source_path.root_path)) {
            Ok(canonical_root)
                if canonical_path_hash(&canonical_root) == source_path.canonical_path_hash =>
            {
                match fs::metadata(&canonical_root) {
                    Ok(metadata) if metadata.is_dir() => {
                        root_text = canonical_root.to_string_lossy().into_owned();
                    }
                    Ok(_) => issue = Some(non_git_not_directory_issue()),
                    Err(_) => issue = Some(non_git_unavailable_issue()),
                }
            }
            Ok(_) => issue = Some(identity_changed_issue(ProjectPathKind::NonGit)),
            Err(_) => issue = Some(non_git_unavailable_issue()),
        },
    }

    let result = repository
        .add_or_update_path(&AddProjectPathInput {
            project_id: &target.id,
            root_path: &root_text,
            canonical_path_hash: &source_path.canonical_path_hash,
            kind: source_path.kind,
            snapshot: snapshot.as_ref(),
            issue: issue.as_ref(),
            now,
        })
        .await?;
    let project = repository
        .get_project(&target.id)
        .await?
        .ok_or_else(not_found)?;
    crate::agent_projects::reconcile_after_project_change(database, now).await?;
    Ok(AddProjectPathOutcome {
        project: enrich_project(project),
        added: result.added,
    })
}

/// Non-destructively removes one ProjectPath association from a Project.
///
/// The association row is soft-removed (`removed_at`) and its snapshot row is retained;
/// the Project itself, its ACTIVE/ARCHIVED intent, its other paths and all history are
/// kept. Removing the last path leaves the Project with zero active paths. If the primary
/// path is removed, the earliest remaining active path is promoted atomically. The
/// filesystem and Git repositories are never touched.
pub async fn remove_project_path(
    database: &Database,
    project_id: &str,
    path_id: &str,
    now: i64,
) -> Result<Project, ProjectError> {
    let repository = ProjectRepository::new(database.pool());
    let found = repository.remove_path(project_id, path_id, now).await?;
    if !found {
        if repository.get_project(project_id).await?.is_none() {
            return Err(not_found());
        }
        return Err(path_not_found());
    }
    let project = repository
        .get_project(project_id)
        .await?
        .ok_or_else(not_found)?;
    crate::agent_projects::reconcile_after_project_change(database, now).await?;
    Ok(enrich_project(project))
}

/// Archives or restores a Project. This only flips the user's intent
/// (`ACTIVE` <-> `ARCHIVED`) and `updated_at`; every path, snapshot, availability
/// observation and all other data are retained untouched (and nothing is re-validated).
pub async fn set_project_archived(
    database: &Database,
    project_id: &str,
    archived: bool,
    now: i64,
) -> Result<Project, ProjectError> {
    let repository = ProjectRepository::new(database.pool());
    // The alias guard and the status write share one repository transaction so a concurrent
    // merge cannot interleave between them.
    match repository
        .set_project_archived_state(project_id, archived, now)
        .await?
    {
        SetProjectArchivedOutcome::Completed => {}
        SetProjectArchivedOutcome::NotFound => return Err(not_found()),
        SetProjectArchivedOutcome::AliasRestoreRejected => {
            return Err(ProjectError::new(
                "project-merged-alias",
                "这个 Project 是已合并的归档别名，不能直接恢复为活跃 Project。请从保留的 Project 中拆分需要移回的关联。",
            ))
        }
    }
    let project = repository
        .get_project(project_id)
        .await?
        .ok_or_else(not_found)?;
    crate::agent_projects::reconcile_after_project_change(database, now).await?;
    Ok(enrich_project(project))
}

/// Explicitly confirms ONE exact observed remote candidate as a ProjectRepo association.
///
/// The caller supplies the candidate identity pair `(locator_kind, normalized_locator)`
/// exactly as derived by `compute_repo_candidates` (and shown as that candidate's kind
/// badge + normalized locator in the UI). The normalized locator is matched **verbatim**
/// against the candidates of this Project and is deliberately NOT re-parsed or
/// re-normalized here: an already-normalized network key containing an explicit port
/// (for example `example.com:2222/team/mirror`) would otherwise look like SCP-like input
/// for a different candidate (`example.com/2222/team/mirror`). The kind is also part of
/// the identity, so two candidate families with the same locator string stay distinct.
///
/// Confirmation only writes DevDesk metadata: it never adds a Git remote, modifies a
/// Project name/status/ProjectPath, reads the network or talks to GitHub. It does advance
/// the association's and owning Project's `updated_at` bookkeeping. Repeating an
/// already-active confirmation returns the existing row with `created = false`; the
/// confirmed locator is not rewritten.
pub async fn confirm_project_repo(
    database: &Database,
    project_id: &str,
    locator_kind: RemoteLocatorKind,
    normalized_locator: &str,
    now: i64,
) -> Result<ConfirmProjectRepoOutcome, ProjectError> {
    let locator = normalized_locator.trim();
    if locator.is_empty() {
        return Err(invalid_repo_locator_error());
    }
    let repository = ProjectRepository::new(database.pool());
    let project = repository
        .get_project(project_id)
        .await?
        .ok_or_else(not_found)?;
    let candidates = compute_repo_candidates(&project.paths, &project.repos);
    let matches_exact_candidate = candidates.iter().any(|candidate| {
        candidate.locator_kind == locator_kind && candidate.normalized_locator == locator
    });
    if !matches_exact_candidate {
        return Err(ProjectError::new(
            "repo-candidate-not-found",
            "这个地址不是此 Project 当前或最近一次成功观察到的 Git remote 候选。请刷新观察后从候选中确认。",
        ));
    }
    let outcome = repository
        .confirm_repo(project_id, locator_kind, locator, locator, now)
        .await?
        .ok_or_else(not_found)?;
    let refreshed = repository
        .get_project(project_id)
        .await?
        .ok_or_else(not_found)?;
    Ok(ConfirmProjectRepoOutcome {
        project: enrich_project(refreshed),
        repo: outcome.repo,
        created: outcome.created,
    })
}

/// Corrects the user-confirmed locator of one active ProjectRepo in place.
///
/// The row id and `created_at` are kept. The new locator is explicit user input (it may
/// be chosen from observed evidence or edited by hand); it is sanitized (credential-like
/// userinfo/query/fragment removed as documented on `sanitize_confirmed_locator`) and
/// normalized together with its kind. Nothing here validates reachability, changes a
/// Project's name/status or ProjectPath, rewrites snapshots / Git configuration or touches
/// the network; the association and Project `updated_at` bookkeeping advance on an actual
/// change. Colliding with another active association of the same candidate identity
/// (`locator_kind` + normalized locator) in the same Project returns `project-repo-exists`.
pub async fn update_project_repo(
    database: &Database,
    project_id: &str,
    repo_id: &str,
    locator: &str,
    now: i64,
) -> Result<Project, ProjectError> {
    let trimmed = locator.trim();
    if trimmed.is_empty() {
        return Err(invalid_repo_locator_error());
    }
    let confirmed_locator = sanitize_confirmed_locator(trimmed);
    let Some(normalized) = normalize_remote_locator(&confirmed_locator) else {
        return Err(unreadable_repo_locator_error());
    };
    let repository = ProjectRepository::new(database.pool());
    require_project(&repository, project_id).await?;
    match repository
        .update_repo(
            project_id,
            repo_id,
            normalized.kind,
            &confirmed_locator,
            &normalized.locator,
            now,
        )
        .await?
    {
        UpdateRepoResult::Updated(_) | UpdateRepoResult::Unchanged(_) => {}
        UpdateRepoResult::NotFound => return Err(repo_not_found()),
        UpdateRepoResult::Duplicate => return Err(repo_exists_error()),
    }
    let project = repository
        .get_project(project_id)
        .await?
        .ok_or_else(not_found)?;
    Ok(enrich_project(project))
}

/// Non-destructively unlinks one ProjectRepo association from a Project.
///
/// Only the internal association is soft-removed (`removed_at`): the Project, its paths,
/// snapshots and other associations, other Projects' associations, future Activity
/// history and the filesystem / Git repositories are untouched. Removing an already
/// removed association is an idempotent no-op. Unknown Project → `project-not-found`;
/// unknown association (or one belonging to another Project) → `repo-not-found`.
pub async fn remove_project_repo(
    database: &Database,
    project_id: &str,
    repo_id: &str,
    now: i64,
) -> Result<Project, ProjectError> {
    let repository = ProjectRepository::new(database.pool());
    if repository.get_project(project_id).await?.is_none() {
        return Err(not_found());
    }
    match repository.remove_repo(project_id, repo_id, now).await? {
        RemoveRepoResult::Removed | RemoveRepoResult::AlreadyRemoved => {}
        RemoveRepoResult::NotFound => return Err(repo_not_found()),
    }
    let refreshed = repository
        .get_project(project_id)
        .await?
        .ok_or_else(not_found)?;
    Ok(enrich_project(refreshed))
}

/// Logs scan context via the existing redacted logger. Only counts, booleans, stable
/// reason codes and a UUID are logged; never a local path, remote or Git stderr.
pub fn log_scan(logger: &Logger, outcome: &Result<ScanResult, ProjectError>, duration_ms: i64) {
    let duration = duration_ms.max(0).to_string();
    match outcome {
        Ok(result) => {
            let candidates = result.candidates.len().to_string();
            let confirmed = result.already_confirmed.len().to_string();
            let warnings = result.warnings.len().to_string();
            let visited = result.coverage.visited_directories.to_string();
            let filtered = result.coverage.filtered_directories.to_string();
            let skipped_links = result.coverage.skipped_links.to_string();
            let warnings_omitted = result.coverage.warnings_omitted.to_string();
            let limit_kinds = result
                .coverage
                .limit_hits
                .iter()
                .map(|hit| hit.kind.code())
                .collect::<Vec<_>>()
                .join(",");
            logger.info(
                "projects.scan_completed",
                &[
                    ("candidateCount", candidates.as_str()),
                    ("alreadyConfirmedCount", confirmed.as_str()),
                    ("warningCount", warnings.as_str()),
                    ("warningsOmitted", warnings_omitted.as_str()),
                    ("visitedDirectoryCount", visited.as_str()),
                    ("filteredDirectoryCount", filtered.as_str()),
                    ("skippedLinkCount", skipped_links.as_str()),
                    ("limitKinds", limit_kinds.as_str()),
                    ("durationMs", duration.as_str()),
                ],
            );
        }
        Err(error) => {
            logger.warn(
                "projects.scan_failed",
                &[
                    ("reasonCode", error.code.as_str()),
                    ("durationMs", duration.as_str()),
                ],
            );
        }
    }
}

/// Logs confirm context without a path or credentials. `created=false` is a normal
/// duplicate-confirm result.
pub fn log_confirm(
    logger: &Logger,
    outcome: &Result<ConfirmOutcome, ProjectError>,
    duration_ms: i64,
) {
    let duration = duration_ms.max(0).to_string();
    match outcome {
        Ok(result) => {
            let created = result.created.to_string();
            logger.info(
                "projects.confirm_completed",
                &[
                    ("projectId", result.project.id.as_str()),
                    ("created", created.as_str()),
                    ("durationMs", duration.as_str()),
                ],
            );
        }
        Err(error) => {
            logger.warn(
                "projects.confirm_failed",
                &[
                    ("reasonCode", error.code.as_str()),
                    ("durationMs", duration.as_str()),
                ],
            );
        }
    }
}

pub fn log_refresh(logger: &Logger, outcome: &Result<Project, ProjectError>, duration_ms: i64) {
    let duration = duration_ms.max(0).to_string();
    match outcome {
        Ok(project) => {
            let path_count = project.paths.len().to_string();
            logger.info(
                "projects.refresh_completed",
                &[
                    ("projectId", project.id.as_str()),
                    ("pathCount", path_count.as_str()),
                    ("durationMs", duration.as_str()),
                ],
            );
        }
        Err(error) => {
            logger.warn(
                "projects.refresh_failed",
                &[
                    ("reasonCode", error.code.as_str()),
                    ("durationMs", duration.as_str()),
                ],
            );
        }
    }
}
