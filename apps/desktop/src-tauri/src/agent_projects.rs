//! AgentSession ↔ Project association derived from source-explicit working
//! directories and user-confirmed ProjectPaths.
//!
//! Automatic matching only considers active, non-alias Projects and active
//! ProjectPaths. The working directory is canonicalized on the filesystem; a
//! raw string comparison is never enough to create an automatic association.
//! Ambiguous matches and shared-Git-common-dir evidence remain candidates
//! until the user explicitly chooses a Project or keeps the session unlinked.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};

use serde::Serialize;
use sqlx::sqlite::{SqliteConnection, SqlitePool};
use sqlx::Row;
use tokio::task::JoinSet;

use crate::agent_repository::AgentSessionRow;
use crate::database::Database;
use crate::domain::{Project, ProjectError, ProjectStatus};
use crate::git::{canonical_fs_path, run_git_safe};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum AgentProjectAssociation {
    Auto,
    Candidate,
    User,
    Unassociated,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentProjectRef {
    pub id: String,
    pub name: String,
    pub status: ProjectStatus,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentProjectCandidate {
    pub id: String,
    pub name: String,
    /// Why this Project was surfaced as a candidate. Deterministic path evidence
    /// can be confirmed by the user (and is auto-persisted when unique); Git
    /// common-dir evidence is weak and is only ever advisory.
    pub basis: AgentProjectBasis,
    /// The Project path that produced the match; display evidence only.
    pub matched_path: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum AgentProjectBasis {
    /// The session working directory is exactly this Project path root.
    PathRoot,
    /// The session working directory sits inside this Project path.
    PathAncestor,
    /// Only a shared Git common directory: weak evidence, never auto-linked.
    GitCommon,
}

impl AgentProjectBasis {
    pub fn is_deterministic(self) -> bool {
        !matches!(self, Self::GitCommon)
    }
}

#[derive(Debug, Clone)]
struct CandidateHit {
    project: AgentProjectRef,
    basis: AgentProjectBasis,
    matched_path: String,
}

#[derive(Debug, Clone)]
pub(crate) struct ActiveRoot {
    pub(crate) project: AgentProjectRef,
    pub(crate) root_key: String,
}

#[derive(Debug, Clone)]
struct ProjectState {
    status: ProjectStatus,
    merged_into: Option<String>,
}

pub(crate) fn path_key(path: &str) -> String {
    let value = path.trim();
    let unverbatim = if let Some(rest) = value.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = value.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        value.to_string()
    };
    let mut normalized = unverbatim.replace('/', "\\");
    while normalized.len() > 3 && normalized.ends_with('\\') {
        normalized.pop();
    }
    if cfg!(windows) {
        normalized.to_lowercase()
    } else {
        normalized
    }
}

fn is_ancestor_key(root_key: &str, cwd_key: &str) -> bool {
    cwd_key.len() > root_key.len()
        && cwd_key.starts_with(root_key)
        && cwd_key.as_bytes().get(root_key.len()) == Some(&b'\\')
}

/// Canonicalize a source-explicit working directory when it is currently
/// accessible. Symlinks/junctions and Windows casing are resolved by the file
/// system, never by lowercasing the raw string alone.
pub fn canonical_working_directory(raw: Option<&str>) -> Option<String> {
    let raw = raw?.trim();
    if raw.is_empty() {
        return None;
    }
    canonical_fs_path(Path::new(raw))
        .ok()
        .map(|path| path.to_string_lossy().into_owned())
}

fn session_canonical(row: &AgentSessionRow) -> Option<String> {
    row.working_directory_canonical
        .clone()
        .or_else(|| canonical_working_directory(row.working_directory.as_deref()))
}

pub(crate) fn active_roots(projects: &[Project]) -> Vec<ActiveRoot> {
    let mut roots = Vec::new();
    for project in projects {
        if project.status != ProjectStatus::Active || project.merged_into_project_id.is_some() {
            continue;
        }
        for path in &project.paths {
            roots.push(ActiveRoot {
                project: AgentProjectRef {
                    id: project.id.clone(),
                    name: project.name.clone(),
                    status: ProjectStatus::Active,
                },
                root_key: path_key(&path.root_path),
            });
        }
    }
    roots
}

fn match_by_path(
    cwd: &str,
    roots: &[ActiveRoot],
) -> (
    BTreeMap<String, CandidateHit>,
    BTreeMap<String, CandidateHit>,
) {
    let cwd_key = path_key(cwd);
    let mut exact = BTreeMap::new();
    let mut ancestors = BTreeMap::new();
    for root in roots {
        if cwd_key == root.root_key {
            exact
                .entry(root.project.id.clone())
                .or_insert_with(|| CandidateHit {
                    project: root.project.clone(),
                    basis: AgentProjectBasis::PathRoot,
                    matched_path: root.root_key.clone(),
                });
        } else if is_ancestor_key(&root.root_key, &cwd_key) {
            ancestors
                .entry(root.project.id.clone())
                .or_insert_with(|| CandidateHit {
                    project: root.project.clone(),
                    basis: AgentProjectBasis::PathAncestor,
                    matched_path: root.root_key.clone(),
                });
        }
    }
    (exact, ancestors)
}

fn candidate_list(values: impl IntoIterator<Item = CandidateHit>) -> Vec<AgentProjectCandidate> {
    let mut candidates: Vec<_> = values
        .into_iter()
        .map(|hit| AgentProjectCandidate {
            id: hit.project.id,
            name: hit.project.name,
            basis: hit.basis,
            matched_path: Some(hit.matched_path),
        })
        .collect();
    candidates.sort_by(|left, right| {
        left.name
            .to_lowercase()
            .cmp(&right.name.to_lowercase())
            .then_with(|| left.id.cmp(&right.id))
    });
    candidates.dedup_by(|left, right| left.id == right.id);
    candidates
}

async fn git_common_key_uncached(path: &str) -> Option<String> {
    let output = run_git_safe(Path::new(path), &["rev-parse", "--git-common-dir"])
        .await
        .ok()?;
    if !output.success {
        return None;
    }
    let raw = String::from_utf8_lossy(&output.stdout);
    let text = raw.lines().next()?.trim();
    if text.is_empty() || text.len() > 1024 {
        return None;
    }
    let common = PathBuf::from(text);
    let absolute = if common.is_absolute() {
        common
    } else {
        Path::new(path).join(common)
    };
    canonical_fs_path(&absolute)
        .ok()
        .map(|path| path_key(&path.to_string_lossy()))
}

async fn git_common_key(path: &str, cache: &mut HashMap<String, Option<String>>) -> Option<String> {
    if let Some(cached) = cache.get(path) {
        return cached.clone();
    }
    let result = git_common_key_uncached(path).await;
    cache.insert(path.to_string(), result.clone());
    result
}

/// Upper bound on concurrent `git rev-parse --git-common-dir` probes.
const GIT_COMMON_PROBE_CONCURRENCY: usize = 8;

/// Prefetch the Git-common-dir probes that [`resolve_session_association`] would
/// otherwise run one after another while resolving weak candidates.
///
/// Only unassociated sessions that match no active Project path consult Git. Their
/// unique working directories and the active Project roots are probed in bounded
/// batches and stored in the same caches the resolver already uses, so the result
/// (including every failure and non-Git `None`) is exactly the same as before; only
/// the wall-clock cost of the sequential process spawns disappears.
pub(crate) async fn prefetch_git_common_keys<'a>(
    sessions: impl IntoIterator<Item = &'a AgentSessionRow>,
    projects: &[Project],
    roots: &[ActiveRoot],
    root_common_cache: &mut HashMap<String, Option<String>>,
    cwd_common_cache: &mut HashMap<String, Option<String>>,
) {
    let mut paths = Vec::new();
    let mut seen = HashSet::new();
    for row in sessions {
        if row.project_id.is_some() || row.project_association_source.as_deref() == Some("USER") {
            continue;
        }
        let Some(cwd) = session_canonical(row) else {
            continue;
        };
        let (exact, ancestors) = match_by_path(&cwd, roots);
        if !exact.is_empty() || !ancestors.is_empty() {
            continue;
        }
        if cwd_common_cache.contains_key(&cwd) {
            continue;
        }
        if seen.insert(cwd.clone()) {
            paths.push(cwd);
        }
    }
    if paths.is_empty() {
        return;
    }
    // Active Project roots are compared against the cwd's common dir only for the
    // weak-candidate check; include them in the same bounded batch.
    for project in projects {
        if project.status != ProjectStatus::Active || project.merged_into_project_id.is_some() {
            continue;
        }
        for path in &project.paths {
            if root_common_cache.contains_key(&path.root_path) {
                continue;
            }
            if seen.insert(path.root_path.clone()) {
                paths.push(path.root_path.clone());
            }
        }
    }
    for chunk in paths.chunks(GIT_COMMON_PROBE_CONCURRENCY) {
        let mut set = JoinSet::new();
        for path in chunk {
            let path = path.clone();
            set.spawn(async move {
                let key = git_common_key_uncached(&path).await;
                (path, key)
            });
        }
        while let Some(joined) = set.join_next().await {
            if let Ok((path, key)) = joined {
                cwd_common_cache.insert(path.clone(), key.clone());
                root_common_cache.insert(path, key);
            }
        }
    }
}

/// Build the visible association state for one AgentSession. `USER` is the
/// explicit, persisted decision; ambiguous or weak evidence yields candidates
/// and never a guessed Project.
pub(crate) async fn resolve_session_association(
    row: &AgentSessionRow,
    projects: &[Project],
    roots: &[ActiveRoot],
    root_common_cache: &mut HashMap<String, Option<String>>,
    cwd_common_cache: &mut HashMap<String, Option<String>>,
) -> Result<(AgentProjectAssociation, Vec<AgentProjectCandidate>), ProjectError> {
    if row.project_id.is_some() {
        let association = if row.project_association_source.as_deref() == Some("USER") {
            AgentProjectAssociation::User
        } else {
            AgentProjectAssociation::Auto
        };
        return Ok((association, Vec::new()));
    }
    if row.project_association_source.as_deref() == Some("USER") {
        return Ok((AgentProjectAssociation::Unassociated, Vec::new()));
    }
    let Some(cwd) = session_canonical(row) else {
        return Ok((AgentProjectAssociation::Unassociated, Vec::new()));
    };
    let (exact, ancestors) = match_by_path(&cwd, roots);
    if exact.len() > 1 {
        return Ok((
            AgentProjectAssociation::Candidate,
            candidate_list(exact.into_values()),
        ));
    }
    if exact.is_empty() && ancestors.len() > 1 {
        return Ok((
            AgentProjectAssociation::Candidate,
            candidate_list(ancestors.into_values()),
        ));
    }
    if !exact.is_empty() || !ancestors.is_empty() {
        // A unique match is normally persisted by reconcile. If a caller
        // supplied a row before that projection ran, never auto-write on read:
        // present it as a confirmable candidate instead of silently selecting.
        let candidate = exact
            .into_values()
            .next()
            .or_else(|| ancestors.into_values().next());
        return Ok((
            AgentProjectAssociation::Candidate,
            candidate_list(candidate),
        ));
    }

    // No confirmed path matched. A shared Git common directory is weak
    // evidence: only surface the matching Projects as candidates.
    let Some(cwd_common) = git_common_key(&cwd, cwd_common_cache).await else {
        return Ok((AgentProjectAssociation::Unassociated, Vec::new()));
    };
    let mut weak = Vec::new();
    for project in projects {
        if project.status != ProjectStatus::Active || project.merged_into_project_id.is_some() {
            continue;
        }
        let mut matches = false;
        for path in &project.paths {
            if let Some(common) = git_common_key(&path.root_path, root_common_cache).await {
                if common == cwd_common {
                    matches = true;
                    break;
                }
            }
        }
        if matches {
            weak.push(CandidateHit {
                project: AgentProjectRef {
                    id: project.id.clone(),
                    name: project.name.clone(),
                    status: ProjectStatus::Active,
                },
                basis: AgentProjectBasis::GitCommon,
                matched_path: cwd_common.clone(),
            });
        }
    }
    if weak.is_empty() {
        Ok((AgentProjectAssociation::Unassociated, Vec::new()))
    } else {
        Ok((AgentProjectAssociation::Candidate, candidate_list(weak)))
    }
}

async fn load_active_roots_in(
    connection: &mut SqliteConnection,
) -> Result<(Vec<ActiveRoot>, HashMap<String, ProjectState>), sqlx::Error> {
    let project_rows = sqlx::query("SELECT id, name, status, merged_into_project_id FROM projects")
        .fetch_all(&mut *connection)
        .await?;
    let mut states = HashMap::new();
    for row in &project_rows {
        let id: String = row.try_get("id")?;
        let status_text: String = row.try_get("status")?;
        let status = if status_text == "ARCHIVED" {
            ProjectStatus::Archived
        } else {
            ProjectStatus::Active
        };
        states.insert(
            id.clone(),
            ProjectState {
                status,
                merged_into: row.try_get("merged_into_project_id")?,
            },
        );
    }
    let root_rows = sqlx::query(
        "SELECT p.id, p.name, pp.root_path FROM projects p \
         JOIN project_paths pp ON pp.project_id = p.id \
         WHERE p.status = 'ACTIVE' AND p.merged_into_project_id IS NULL \
           AND pp.removed_at IS NULL \
         ORDER BY p.id, pp.id",
    )
    .fetch_all(&mut *connection)
    .await?;
    let roots = root_rows
        .iter()
        .filter_map(|row| {
            let id: String = row.try_get("id").ok()?;
            let name: String = row.try_get("name").ok()?;
            let root_path: String = row.try_get("root_path").ok()?;
            Some(ActiveRoot {
                project: AgentProjectRef {
                    id,
                    name,
                    status: ProjectStatus::Active,
                },
                root_key: path_key(&root_path),
            })
        })
        .collect();
    Ok((roots, states))
}

fn automatic_match(cwd: &str, roots: &[ActiveRoot]) -> Option<String> {
    let (exact, ancestors) = match_by_path(cwd, roots);
    if exact.len() == 1 {
        return exact.into_keys().next();
    }
    if exact.is_empty() && ancestors.len() == 1 {
        return ancestors.into_keys().next();
    }
    None
}

/// Recompute automatic associations on a caller-owned transaction connection.
/// USER decisions are never touched. Existing associations on an archived or
/// alias Project are kept (archive is user intent, not proof the link is
/// wrong); a missing canonical directory also keeps the previous evidence.
pub(crate) async fn reconcile_auto_associations_in(
    connection: &mut SqliteConnection,
    now: i64,
) -> Result<(), sqlx::Error> {
    let (roots, states) = load_active_roots_in(&mut *connection).await?;
    let sessions =
        crate::agent_repository::AgentRepository::list_all_sessions_in(&mut *connection).await?;
    for row in sessions {
        if row.project_association_source.as_deref() == Some("USER") {
            continue;
        }
        if let Some(project_id) = row.project_id.as_deref() {
            if let Some(state) = states.get(project_id) {
                if state.status == ProjectStatus::Archived || state.merged_into.is_some() {
                    continue;
                }
            }
        }
        let Some(cwd) = session_canonical(&row) else {
            continue;
        };
        if row.working_directory_canonical.is_none() {
            sqlx::query("UPDATE agent_sessions SET working_directory_canonical = ? WHERE id = ?")
                .bind(&cwd)
                .bind(&row.id)
                .execute(&mut *connection)
                .await?;
        }
        let wanted = automatic_match(&cwd, &roots);
        let current_project = row.project_id.as_deref();
        let current_source = row.project_association_source.as_deref();
        match wanted {
            Some(project_id) => {
                if current_project != Some(project_id.as_str()) || current_source != Some("AUTO") {
                    sqlx::query(
                        "UPDATE agent_sessions \
                         SET project_id = ?, project_association_source = 'AUTO', \
                             project_association_updated_at = ? \
                         WHERE id = ?",
                    )
                    .bind(&project_id)
                    .bind(now)
                    .bind(&row.id)
                    .execute(&mut *connection)
                    .await?;
                }
            }
            None => {
                if current_source == Some("AUTO") && current_project.is_some() {
                    sqlx::query(
                        "UPDATE agent_sessions \
                         SET project_id = NULL, project_association_source = NULL, \
                             project_association_updated_at = ? \
                         WHERE id = ?",
                    )
                    .bind(now)
                    .bind(&row.id)
                    .execute(&mut *connection)
                    .await?;
                }
            }
        }
    }
    Ok(())
}

/// Public transaction wrapper used after Project mutations.
pub async fn reconcile_auto_associations(pool: &SqlitePool, now: i64) -> Result<(), ProjectError> {
    let mut transaction = pool.begin().await?;
    reconcile_auto_associations_in(&mut transaction, now).await?;
    transaction.commit().await?;
    Ok(())
}

/// Explicit user decision for one AgentSession. Passing `None` records the
/// user's choice to keep the session unassociated and suppresses candidates
/// from being re-suggested. Only active, non-alias Projects are assignable.
pub async fn assign_session_project(
    database: &Database,
    session_id: &str,
    project_id: Option<&str>,
    now: i64,
) -> Result<(), ProjectError> {
    let mut transaction = database.pool().begin().await?;
    let exists: Option<i64> = sqlx::query_scalar("SELECT 1 FROM agent_sessions WHERE id = ?")
        .bind(session_id)
        .fetch_optional(&mut *transaction)
        .await?;
    if exists.is_none() {
        return Err(ProjectError::new(
            "agent-session-not-found",
            "找不到这个 AgentSession。",
        ));
    }
    if let Some(project_id) = project_id {
        let project =
            sqlx::query("SELECT status, merged_into_project_id FROM projects WHERE id = ?")
                .bind(project_id)
                .fetch_optional(&mut *transaction)
                .await?;
        let Some(project) = project else {
            return Err(ProjectError::new(
                "project-not-found",
                "找不到选择的 Project，请刷新后重试。",
            ));
        };
        let status: String = project.try_get("status")?;
        let merged: Option<String> = project.try_get("merged_into_project_id")?;
        if status != "ACTIVE" || merged.is_some() {
            return Err(ProjectError::new(
                "project-not-active",
                "只能把 AgentSession 关联到活跃且未合并的 Project。",
            ));
        }
    }
    sqlx::query(
        "UPDATE agent_sessions \
         SET project_id = ?, project_association_source = 'USER', \
             project_association_updated_at = ? \
         WHERE id = ?",
    )
    .bind(project_id)
    .bind(now)
    .bind(session_id)
    .execute(&mut *transaction)
    .await?;
    transaction.commit().await?;
    Ok(())
}

/// Recompute automatic associations after a Project mutation. Exporting this
/// helper keeps all callers on the same matching rules while USER links stay
/// untouched.
pub async fn reconcile_after_project_change(
    database: &Database,
    now: i64,
) -> Result<(), ProjectError> {
    reconcile_auto_associations(database.pool(), now).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn key_helpers_handle_windows_prefix_case_and_boundaries() {
        assert_eq!(path_key(r"\\?\F:\codex\测试"), path_key("f:/codex/测试/"));
        assert!(is_ancestor_key(
            &path_key(r"F:\work\app"),
            &path_key(r"F:\work\app\packages\api")
        ));
        assert!(!is_ancestor_key(
            &path_key(r"F:\work\app"),
            &path_key(r"F:\work\app2")
        ));
    }
}
