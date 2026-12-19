//! Application service for confirming and observing local Git working copies as Projects.
//!
//! The service reads Git through the read-only adapter, persists confirmed Projects and
//! their snapshot state through `ProjectRepository`, and never writes to a working copy.
//! Discovery only returns candidates; the only way a Project is created is an explicit
//! `confirm_candidate` call.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;

use crate::database::Database;
use crate::domain::{
    AlreadyConfirmedPath, PathIssue, Project, ProjectCandidate, ProjectError, ProjectPath,
    ScanResult, ScanWarning,
};
use crate::git::{
    attach_shared_remote_hints, canonical_fs_path, canonical_path_hash, find_worktree_directories,
    issue_from_error, observe_worktree, MAX_SCAN_WARNINGS,
};
use crate::logging::Logger;
use crate::project_repository::{NewProjectInput, ProjectRepository};

#[derive(Debug)]
pub struct ConfirmOutcome {
    pub project: Project,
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
/// deletes Projects and does not implement cross-Project sharing/repair.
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

fn push_warning(warnings: &mut Vec<ScanWarning>, truncated: &mut bool, warning: ScanWarning) {
    if warnings.len() >= MAX_SCAN_WARNINGS {
        *truncated = true;
        return;
    }
    warnings.push(warning);
}

async fn observe_confirmed_path(
    repository: &ProjectRepository<'_>,
    path: &ProjectPath,
    now: i64,
) -> Result<(), ProjectError> {
    match observe_worktree(Path::new(&path.root_path), now).await {
        Ok(observation) => {
            let observed_hash = canonical_path_hash(&observation.canonical_root);
            if observed_hash != path.canonical_path_hash {
                // The stored ProjectPath is canonical and is not silently rewritten. The
                // user may fix path associations in the later path-repair slice (0004).
                let issue = PathIssue::new(
                    "worktree-root-changed",
                    "Git 工作树顶层已不同于已确认的路径；已保留原 ProjectPath，未自动改写。",
                );
                repository
                    .record_observation_failure(&path.id, now, &issue)
                    .await?;
            } else {
                repository
                    .record_observation_success(&path.id, now, &observation.snapshot)
                    .await?;
            }
        }
        Err(error) => {
            // Keep the last good snapshot; availability and last_scanned_at record the
            // failed read and its reason.
            repository
                .record_observation_failure(&path.id, now, &issue_from_error(&error))
                .await?;
        }
    }
    Ok(())
}

/// Scans a user-chosen directory for actual Git working copies. It never creates a
/// Project and never deletes anything. Confirmed paths inside the scan scope are
/// re-observed (success updates the snapshot, failure marks the path unavailable while
/// preserving the snapshot); all other confirmed Projects are left untouched.
pub async fn scan_directory(
    database: &Database,
    root: &str,
    now: i64,
) -> Result<ScanResult, ProjectError> {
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
    let mut confirmed_by_hash: HashMap<String, (String, String)> = HashMap::new();
    for confirmed in &confirmed_paths {
        confirmed_by_hash
            .entry(confirmed.path.canonical_path_hash.clone())
            .or_insert_with(|| (confirmed.project_id.clone(), confirmed.project_name.clone()));
    }

    let walk = find_worktree_directories(&canonical_root);
    let mut warnings: Vec<ScanWarning> = walk.warnings;
    let mut truncated = walk.truncated;

    let mut already_confirmed: Vec<AlreadyConfirmedPath> = Vec::new();
    let mut already_confirmed_hashes: HashSet<String> = HashSet::new();
    let mut candidate_directories: Vec<(std::path::PathBuf, String)> = Vec::new();
    let mut seen_candidate_hashes: HashSet<String> = HashSet::new();
    for directory in &walk.directories {
        match canonical_fs_path(directory) {
            Ok(canonical) => {
                let hash = canonical_path_hash(&canonical);
                if let Some((project_id, project_name)) = confirmed_by_hash.get(&hash) {
                    if already_confirmed_hashes.insert(hash) {
                        let stored_root = confirmed_paths
                            .iter()
                            .find(|confirmed| {
                                confirmed.path.canonical_path_hash
                                    == canonical_path_hash(&canonical)
                            })
                            .map(|confirmed| confirmed.path.root_path.clone())
                            .unwrap_or_else(|| canonical.to_string_lossy().into_owned());
                        already_confirmed.push(AlreadyConfirmedPath {
                            project_id: project_id.clone(),
                            project_name: project_name.clone(),
                            root_path: stored_root,
                        });
                    }
                } else if seen_candidate_hashes.insert(hash.clone()) {
                    candidate_directories.push((directory.clone(), hash));
                }
            }
            Err(_) => push_warning(
                &mut warnings,
                &mut truncated,
                ScanWarning {
                    directory: relative_directory(&canonical_root, directory),
                    code: "worktree-unavailable".to_string(),
                    message: "无法解析此目录的真实路径，已跳过。".to_string(),
                },
            ),
        }
    }

    // Re-observe every already-confirmed path in the scanned scope, including a path whose
    // directory was deleted (it is not discovered by the walk but is still verified so its
    // availability is honest). Failures never delete a Project/ProjectPath or snapshot.
    for confirmed in &confirmed_paths {
        if is_within_scan_root(&confirmed.path.root_path, &display_root) {
            observe_confirmed_path(&repository, &confirmed.path, now).await?;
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
                    if let Some((project_id, project_name)) = confirmed_by_hash.get(&hash) {
                        if already_confirmed_hashes.insert(hash.clone()) {
                            already_confirmed.push(AlreadyConfirmedPath {
                                project_id: project_id.clone(),
                                project_name: project_name.clone(),
                                root_path: observation
                                    .canonical_root
                                    .to_string_lossy()
                                    .into_owned(),
                            });
                        }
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
                &mut truncated,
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

    Ok(ScanResult {
        scan_root: display_root,
        scanned_at: now,
        candidates,
        already_confirmed,
        warnings,
        truncated,
    })
}

/// Explicitly confirms a real Git worktree. The canonical Git top-level is persisted, not
/// a subdirectory or a caller-supplied path string. Persistence is atomic (Project,
/// ProjectPath, snapshot in one transaction) and idempotent by canonical path hash: a
/// duplicate or concurrent confirm returns the already-created Project unchanged.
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
    Ok(ConfirmOutcome { project, created })
}

pub async fn list_projects(database: &Database) -> Result<Vec<Project>, ProjectError> {
    Ok(ProjectRepository::new(database.pool())
        .list_projects()
        .await?)
}

pub async fn get_project(database: &Database, project_id: &str) -> Result<Project, ProjectError> {
    ProjectRepository::new(database.pool())
        .get_project(project_id)
        .await?
        .ok_or_else(not_found)
}

/// Manually refreshes every confirmed ProjectPath of one Project. Individual Git read
/// failures are recorded as availability issues and leave the last successful snapshot in
/// place. The returned detail always reflects what was actually persisted.
pub async fn refresh_project(
    database: &Database,
    project_id: &str,
    now: i64,
) -> Result<Project, ProjectError> {
    let repository = ProjectRepository::new(database.pool());
    let project = repository
        .get_project(project_id)
        .await?
        .ok_or_else(not_found)?;
    for path in &project.paths {
        observe_confirmed_path(&repository, path, now).await?;
    }
    repository
        .get_project(project_id)
        .await?
        .ok_or_else(not_found)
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
            let truncated = result.truncated.to_string();
            logger.info(
                "projects.scan_completed",
                &[
                    ("candidateCount", candidates.as_str()),
                    ("alreadyConfirmedCount", confirmed.as_str()),
                    ("warningCount", warnings.as_str()),
                    ("truncated", truncated.as_str()),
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
