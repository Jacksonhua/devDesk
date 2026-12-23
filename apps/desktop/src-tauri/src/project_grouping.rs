//! Non-destructive Project merge / split (ticket 0014, ADR-0013).
//!
//! Everything here is metadata-only and reuses the existing `projects.merged_into_project_id`
//! and `projects.status` columns: no migration is needed. A merge makes the source an
//! archived alias of the keeper and moves its active path/repo associations and ALL of its
//! Tasks. A split moves only the explicitly selected items to another root Project or to an
//! archived alias whose chain resolves back to the source (reactivating that alias).
//!
//! Historical attribution is never rewritten: `activity_events.project_id`, Git snapshots,
//! commit cursors and baseline anchors stay attached to their original rows/IDs. Each write
//! runs in one `BEGIN IMMEDIATE` transaction, so any validation failure or database error
//! (including injected triggers) rolls back the whole operation.

use std::collections::HashSet;

use sqlx::sqlite::SqliteConnection;
use sqlx::Row;

use crate::database::Database;
use crate::domain::{Project, ProjectError, ProjectStatus};
use crate::git_change_repository::invalidate_project_in;
use crate::projects;

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectMergeOutcome {
    /// Refreshed source Project (ARCHIVED alias).
    pub source: Project,
    /// Refreshed keeper Project.
    pub keeper: Project,
    pub moved_paths: usize,
    pub deduplicated_paths: usize,
    pub moved_repos: usize,
    pub deduplicated_repos: usize,
    pub moved_tasks: usize,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSplitOutcome {
    /// Refreshed source Project (the Project the items were moved out of).
    pub source: Project,
    /// Refreshed target Project (possibly a reactivated alias).
    pub target: Project,
    pub moved_paths: usize,
    pub moved_repos: usize,
    pub moved_tasks: usize,
}

fn not_found() -> ProjectError {
    ProjectError::new("project-not-found", "找不到这个已确认的 Project。")
}

fn merge_self() -> ProjectError {
    ProjectError::new("project-merge-self", "不能把 Project 合并到它自己。")
}

fn merge_not_active() -> ProjectError {
    ProjectError::new(
        "project-merge-not-active",
        "只有活跃且未合并的 Project 才能作为合并的来源或保留者。",
    )
}

fn split_empty() -> ProjectError {
    ProjectError::new(
        "project-split-empty",
        "请至少选择一个要拆分的路径、仓库关联或 Task。",
    )
}

fn split_self() -> ProjectError {
    ProjectError::new("project-split-self", "不能把 Project 拆分到它自己。")
}

fn split_source_not_active() -> ProjectError {
    ProjectError::new(
        "project-split-source-not-active",
        "只有活跃且未合并的 Project 才能作为拆分来源。",
    )
}

fn split_target_not_allowed() -> ProjectError {
    ProjectError::new(
        "project-split-target-not-allowed",
        "拆分目标必须是另一个活跃的 Project，或解析到当前来源的归档别名。",
    )
}

fn split_path_not_found() -> ProjectError {
    ProjectError::new(
        "project-split-path-not-found",
        "所选路径中有不属于此 Project 或已被移除的关联。",
    )
}

fn split_repo_not_found() -> ProjectError {
    ProjectError::new(
        "project-split-repo-not-found",
        "所选仓库关联中有不属于此 Project 或已被解除的关联。",
    )
}

fn split_task_not_found() -> ProjectError {
    ProjectError::new(
        "project-split-task-not-found",
        "所选 Task 中有不属于此 Project 的工作项。",
    )
}

fn split_path_conflict() -> ProjectError {
    ProjectError::new(
        "project-split-path-conflict",
        "拆分目标已存在相同路径的关联（包括已移除的历史行），无法拆分所选的路径。",
    )
}

fn split_repo_conflict() -> ProjectError {
    ProjectError::new(
        "project-split-repo-conflict",
        "拆分目标已存在相同地址的活跃仓库关联，无法拆分所选的仓库。",
    )
}

fn alias_invalid() -> ProjectError {
    ProjectError::new(
        "project-alias-invalid",
        "Project 别名链损坏或指向不存在的 Project。",
    )
}

fn alias_cycle() -> ProjectError {
    ProjectError::new("project-alias-cycle", "Project 别名链存在循环。")
}

struct ProjectState {
    status: String,
    merged_into: Option<String>,
}

impl ProjectState {
    fn is_active_root(&self) -> bool {
        self.status == ProjectStatus::Active.as_db_str() && self.merged_into.is_none()
    }
}

async fn load_project_state(
    connection: &mut SqliteConnection,
    project_id: &str,
) -> Result<Option<ProjectState>, sqlx::Error> {
    let row = sqlx::query("SELECT status, merged_into_project_id FROM projects WHERE id = ?")
        .bind(project_id)
        .fetch_optional(&mut *connection)
        .await?;
    match row {
        None => Ok(None),
        Some(row) => Ok(Some(ProjectState {
            status: row.try_get("status")?,
            merged_into: row.try_get("merged_into_project_id")?,
        })),
    }
}

/// Follows `merged_into_project_id` on an already-open connection until a root. Used by the
/// public resolver and by split target validation so no nested pool transaction is started.
async fn resolve_root_on_connection(
    connection: &mut SqliteConnection,
    project_id: &str,
) -> Result<String, ProjectError> {
    let mut visited: HashSet<String> = HashSet::new();
    let mut current = project_id.to_string();
    let mut first = true;
    loop {
        if !visited.insert(current.clone()) {
            return Err(alias_cycle());
        }
        let merged: Option<Option<String>> =
            sqlx::query_scalar("SELECT merged_into_project_id FROM projects WHERE id = ?")
                .bind(&current)
                .fetch_optional(&mut *connection)
                .await?;
        let Some(merged) = merged else {
            if first {
                return Err(not_found());
            }
            return Err(alias_invalid());
        };
        match merged {
            None => return Ok(current),
            Some(next) => {
                current = next;
                first = false;
            }
        }
    }
}

/// Resolves a Project id through the `merged_into_project_id` chain to its root. A root may
/// be active or manually archived. Unknown starting id → `project-not-found`; a dangling
/// pointer → `project-alias-invalid`; a cycle → `project-alias-cycle`.
pub async fn resolve_project_root_id(
    database: &Database,
    project_id: &str,
) -> Result<String, ProjectError> {
    let mut connection = database.pool().acquire().await?;
    resolve_root_on_connection(&mut connection, project_id).await
}

/// Ensures a Project with any active path has exactly one active primary: the existing one
/// is preserved, otherwise the earliest active path (`created_at ASC, id ASC`) is promoted.
async fn ensure_primary(
    connection: &mut SqliteConnection,
    project_id: &str,
) -> Result<(), sqlx::Error> {
    let has_primary: Option<i64> = sqlx::query_scalar(
        "SELECT 1 FROM project_paths \
         WHERE project_id = ? AND removed_at IS NULL AND is_primary = 1 LIMIT 1",
    )
    .bind(project_id)
    .fetch_optional(&mut *connection)
    .await?;
    if has_primary.is_some() {
        return Ok(());
    }
    let earliest: Option<String> = sqlx::query_scalar(
        "SELECT id FROM project_paths \
         WHERE project_id = ? AND removed_at IS NULL \
         ORDER BY created_at ASC, id ASC LIMIT 1",
    )
    .bind(project_id)
    .fetch_optional(&mut *connection)
    .await?;
    if let Some(path_id) = earliest {
        sqlx::query("UPDATE project_paths SET is_primary = 1 WHERE id = ?")
            .bind(path_id)
            .execute(&mut *connection)
            .await?;
    }
    Ok(())
}

struct MergeCounts {
    moved_paths: usize,
    deduplicated_paths: usize,
    moved_repos: usize,
    deduplicated_repos: usize,
    moved_tasks: usize,
}

async fn merge_in_transaction(
    connection: &mut SqliteConnection,
    source_id: &str,
    keeper_id: &str,
    now: i64,
) -> Result<MergeCounts, ProjectError> {
    if source_id == keeper_id {
        return Err(merge_self());
    }
    let source = load_project_state(connection, source_id)
        .await?
        .ok_or_else(not_found)?;
    let keeper = load_project_state(connection, keeper_id)
        .await?
        .ok_or_else(not_found)?;
    if !source.is_active_root() || !keeper.is_active_root() {
        return Err(merge_not_active());
    }

    let mut counts = MergeCounts {
        moved_paths: 0,
        deduplicated_paths: 0,
        moved_repos: 0,
        deduplicated_repos: 0,
        moved_tasks: 0,
    };

    // ProjectPath: only source's active rows are candidates. A keeper row with the same
    // canonical hash (active OR soft-removed, because the table-wide UNIQUE covers both)
    // deduplicates the source row by soft-removing it and keeping its snapshots/anchors.
    let source_paths: Vec<(String, String)> = sqlx::query_as::<_, (String, String)>(
        "SELECT id, canonical_path_hash FROM project_paths \
         WHERE project_id = ? AND removed_at IS NULL \
         ORDER BY created_at ASC, id ASC",
    )
    .bind(source_id)
    .fetch_all(&mut *connection)
    .await?;
    for (path_id, canonical_hash) in &source_paths {
        let keeper_has_same_hash: Option<i64> = sqlx::query_scalar(
            "SELECT 1 FROM project_paths \
             WHERE project_id = ? AND canonical_path_hash = ? LIMIT 1",
        )
        .bind(keeper_id)
        .bind(canonical_hash)
        .fetch_optional(&mut *connection)
        .await?;
        if keeper_has_same_hash.is_some() {
            sqlx::query("UPDATE project_paths SET removed_at = ?, is_primary = 0 WHERE id = ?")
                .bind(now)
                .bind(path_id)
                .execute(&mut *connection)
                .await?;
            counts.deduplicated_paths += 1;
        } else {
            sqlx::query("UPDATE project_paths SET project_id = ?, is_primary = 0 WHERE id = ?")
                .bind(keeper_id)
                .bind(path_id)
                .execute(&mut *connection)
                .await?;
            counts.moved_paths += 1;
        }
    }
    ensure_primary(connection, keeper_id).await?;

    // ProjectRepo: only source's active rows; dedupe against keeper's ACTIVE locator key.
    let source_repos: Vec<(String, String, Option<String>, String, String)> =
        sqlx::query_as::<_, (String, String, Option<String>, String, String)>(
            "SELECT id, provider, external_repo_id, locator_kind, normalized_repo_url \
             FROM project_repos \
             WHERE project_id = ? AND removed_at IS NULL \
             ORDER BY created_at ASC, id ASC",
        )
        .bind(source_id)
        .fetch_all(&mut *connection)
        .await?;
    for (repo_id, provider, external_repo_id, locator_kind, normalized_repo_url) in &source_repos {
        let keeper_duplicate: Option<(String, String)> = sqlx::query_as::<_, (String, String)>(
            "SELECT id, provider FROM project_repos \
             WHERE project_id = ? AND locator_kind = ? AND normalized_repo_url = ? \
             AND removed_at IS NULL LIMIT 1",
        )
        .bind(keeper_id)
        .bind(locator_kind)
        .bind(normalized_repo_url)
        .fetch_optional(&mut *connection)
        .await?;
        if let Some((keeper_repo_id, keeper_provider)) = keeper_duplicate {
            sqlx::query("UPDATE project_repos SET removed_at = ?, updated_at = ? WHERE id = ?")
                .bind(now)
                .bind(now)
                .bind(repo_id)
                .execute(&mut *connection)
                .await?;
            counts.deduplicated_repos += 1;
            // Preserve a confirmed GitHub link when the keeper's duplicate is not linked yet.
            if keeper_provider != "github" && provider == "github" {
                if let Some(external_repo_id) = external_repo_id {
                    sqlx::query(
                        "UPDATE project_repos \
                         SET provider = 'github', external_repo_id = ?, updated_at = ? \
                         WHERE id = ?",
                    )
                    .bind(external_repo_id)
                    .bind(now)
                    .bind(&keeper_repo_id)
                    .execute(&mut *connection)
                    .await?;
                }
            }
        } else {
            sqlx::query("UPDATE project_repos SET project_id = ?, updated_at = ? WHERE id = ?")
                .bind(keeper_id)
                .bind(now)
                .bind(repo_id)
                .execute(&mut *connection)
                .await?;
            counts.moved_repos += 1;
        }
    }

    // Every Task of the source moves, including logically deleted ones. Only `project_id`
    // is touched: status, priority, due date, completion, deletion and updated_at stay put.
    let moved_tasks = sqlx::query("UPDATE tasks SET project_id = ? WHERE project_id = ?")
        .bind(keeper_id)
        .bind(source_id)
        .execute(&mut *connection)
        .await?;
    counts.moved_tasks = moved_tasks.rows_affected() as usize;
    // AgentSession direct project attribution moves to the keeper as well.
    // ActivityEvent attribution stays untouched.
    sqlx::query(
        "UPDATE agent_sessions \
         SET project_id = ?, project_association_updated_at = ? \
         WHERE project_id = ?",
    )
    .bind(keeper_id)
    .bind(now)
    .bind(source_id)
    .execute(&mut *connection)
    .await?;

    sqlx::query(
        "UPDATE projects \
         SET status = 'ARCHIVED', merged_into_project_id = ?, updated_at = ? WHERE id = ?",
    )
    .bind(keeper_id)
    .bind(now)
    .bind(source_id)
    .execute(&mut *connection)
    .await?;
    sqlx::query(
        "UPDATE projects \
         SET status = 'ACTIVE', merged_into_project_id = NULL, updated_at = ? WHERE id = ?",
    )
    .bind(now)
    .bind(keeper_id)
    .execute(&mut *connection)
    .await?;

    // Merge changes Project attribution/eligibility for the keeper and the archived alias.
    // Every baseline under either Project is void; the first later complete observation
    // only re-establishes a baseline (no diff across the transformation).
    invalidate_project_in(connection, source_id, now).await?;
    invalidate_project_in(connection, keeper_id, now).await?;

    Ok(counts)
}

/// Merges `source_project_id` into `keeper_project_id` in one `BEGIN IMMEDIATE` transaction.
/// The source becomes an archived alias; active relations and all Tasks move to the keeper
/// (duplicates are soft-removed / linked, never hard-deleted). Activity events, snapshots,
/// commit cursors and anchors are never rewritten.
pub async fn merge_projects(
    database: &Database,
    source_project_id: &str,
    keeper_project_id: &str,
    now: i64,
) -> Result<ProjectMergeOutcome, ProjectError> {
    if source_project_id == keeper_project_id {
        return Err(merge_self());
    }
    let mut transaction = database.pool().begin_with("BEGIN IMMEDIATE").await?;
    let counts =
        match merge_in_transaction(&mut transaction, source_project_id, keeper_project_id, now)
            .await
        {
            Ok(counts) => counts,
            Err(error) => {
                let _ = transaction.rollback().await;
                return Err(error);
            }
        };
    transaction.commit().await?;
    crate::agent_projects::reconcile_after_project_change(database, now).await?;

    let source = projects::get_project(database, source_project_id).await?;
    let keeper = projects::get_project(database, keeper_project_id).await?;
    Ok(ProjectMergeOutcome {
        source,
        keeper,
        moved_paths: counts.moved_paths,
        deduplicated_paths: counts.deduplicated_paths,
        moved_repos: counts.moved_repos,
        deduplicated_repos: counts.deduplicated_repos,
        moved_tasks: counts.moved_tasks,
    })
}

struct SplitCounts {
    moved_paths: usize,
    moved_repos: usize,
    moved_tasks: usize,
}

fn dedupe_ids(ids: &[String]) -> Vec<String> {
    let mut seen: HashSet<String> = HashSet::new();
    let mut result = Vec::new();
    for id in ids {
        if seen.insert(id.clone()) {
            result.push(id.clone());
        }
    }
    result
}

async fn split_in_transaction(
    connection: &mut SqliteConnection,
    source_id: &str,
    target_id: &str,
    path_ids: &[String],
    repo_ids: &[String],
    task_ids: &[String],
    now: i64,
) -> Result<SplitCounts, ProjectError> {
    let path_ids = dedupe_ids(path_ids);
    let repo_ids = dedupe_ids(repo_ids);
    let task_ids = dedupe_ids(task_ids);

    if path_ids.is_empty() && repo_ids.is_empty() && task_ids.is_empty() {
        return Err(split_empty());
    }
    if source_id == target_id {
        return Err(split_self());
    }

    let source = load_project_state(connection, source_id)
        .await?
        .ok_or_else(not_found)?;
    let target = load_project_state(connection, target_id)
        .await?
        .ok_or_else(not_found)?;
    if !source.is_active_root() {
        return Err(split_source_not_active());
    }

    let target_is_alias = target.merged_into.is_some();
    if target_is_alias {
        // Only an archived alias that resolves back to this source may be a split target;
        // it is reactivated below. A cycle/dangling chain reports the alias error itself.
        if target.status != ProjectStatus::Archived.as_db_str() {
            return Err(split_target_not_allowed());
        }
        let root = resolve_root_on_connection(connection, target_id).await?;
        if root != source_id {
            return Err(split_target_not_allowed());
        }
    } else if target.status != ProjectStatus::Active.as_db_str() {
        return Err(split_target_not_allowed());
    }

    // ---- Validation phase: every selected id and every conflict check happens before
    // any write, so a failing selection leaves the database untouched.
    let mut selected_paths: Vec<String> = Vec::with_capacity(path_ids.len());
    for path_id in &path_ids {
        let canonical_hash: Option<String> = sqlx::query_scalar(
            "SELECT canonical_path_hash FROM project_paths \
             WHERE id = ? AND project_id = ? AND removed_at IS NULL",
        )
        .bind(path_id)
        .bind(source_id)
        .fetch_optional(&mut *connection)
        .await?;
        let Some(canonical_hash) = canonical_hash else {
            return Err(split_path_not_found());
        };
        // A keeper row with the same hash would hit UNIQUE(project_id, canonical_path_hash)
        // even if that target row is itself soft-removed, so ANY target row conflicts.
        let conflict: Option<i64> = sqlx::query_scalar(
            "SELECT 1 FROM project_paths \
             WHERE project_id = ? AND canonical_path_hash = ? LIMIT 1",
        )
        .bind(target_id)
        .bind(&canonical_hash)
        .fetch_optional(&mut *connection)
        .await?;
        if conflict.is_some() {
            return Err(split_path_conflict());
        }
        selected_paths.push(path_id.clone());
    }

    let mut selected_repos: Vec<String> = Vec::with_capacity(repo_ids.len());
    for repo_id in &repo_ids {
        let locator: Option<(String, String)> = sqlx::query_as::<_, (String, String)>(
            "SELECT locator_kind, normalized_repo_url FROM project_repos \
             WHERE id = ? AND project_id = ? AND removed_at IS NULL",
        )
        .bind(repo_id)
        .bind(source_id)
        .fetch_optional(&mut *connection)
        .await?;
        let Some((locator_kind, normalized_repo_url)) = locator else {
            return Err(split_repo_not_found());
        };
        let conflict: Option<i64> = sqlx::query_scalar(
            "SELECT 1 FROM project_repos \
             WHERE project_id = ? AND locator_kind = ? AND normalized_repo_url = ? \
             AND removed_at IS NULL LIMIT 1",
        )
        .bind(target_id)
        .bind(&locator_kind)
        .bind(&normalized_repo_url)
        .fetch_optional(&mut *connection)
        .await?;
        if conflict.is_some() {
            return Err(split_repo_conflict());
        }
        selected_repos.push(repo_id.clone());
    }

    // Tasks may be logically deleted and still be moved; deleted rows keep `deleted_at`.
    for task_id in &task_ids {
        let exists: Option<i64> =
            sqlx::query_scalar("SELECT 1 FROM tasks WHERE id = ? AND project_id = ?")
                .bind(task_id)
                .bind(source_id)
                .fetch_optional(&mut *connection)
                .await?;
        if exists.is_none() {
            return Err(split_task_not_found());
        }
    }

    // ---- Write phase (all inside the same transaction).
    let mut counts = SplitCounts {
        moved_paths: 0,
        moved_repos: 0,
        moved_tasks: 0,
    };

    for path_id in &selected_paths {
        let result = sqlx::query(
            "UPDATE project_paths SET project_id = ?, is_primary = 0 \
             WHERE id = ? AND project_id = ? AND removed_at IS NULL",
        )
        .bind(target_id)
        .bind(path_id)
        .bind(source_id)
        .execute(&mut *connection)
        .await?;
        if result.rows_affected() != 1 {
            return Err(split_path_not_found());
        }
        counts.moved_paths += 1;
    }

    for repo_id in &selected_repos {
        let result = sqlx::query(
            "UPDATE project_repos SET project_id = ?, updated_at = ? \
             WHERE id = ? AND project_id = ? AND removed_at IS NULL",
        )
        .bind(target_id)
        .bind(now)
        .bind(repo_id)
        .bind(source_id)
        .execute(&mut *connection)
        .await?;
        if result.rows_affected() != 1 {
            return Err(split_repo_not_found());
        }
        counts.moved_repos += 1;
    }

    for task_id in &task_ids {
        // Only project_id changes: status, priority, due date, completion, deletion and
        // updated_at are all preserved exactly.
        let result = sqlx::query("UPDATE tasks SET project_id = ? WHERE id = ? AND project_id = ?")
            .bind(target_id)
            .bind(task_id)
            .bind(source_id)
            .execute(&mut *connection)
            .await?;
        if result.rows_affected() != 1 {
            return Err(split_task_not_found());
        }
        counts.moved_tasks += 1;
    }

    ensure_primary(connection, source_id).await?;
    ensure_primary(connection, target_id).await?;

    sqlx::query("UPDATE projects SET updated_at = ? WHERE id = ?")
        .bind(now)
        .bind(source_id)
        .execute(&mut *connection)
        .await?;
    if target_is_alias {
        // Splitting back into the alias restores it as an active root. Aliases below it now
        // resolve to it instead of the old source.
        sqlx::query(
            "UPDATE projects \
             SET status = 'ACTIVE', merged_into_project_id = NULL, updated_at = ? WHERE id = ?",
        )
        .bind(now)
        .bind(target_id)
        .execute(&mut *connection)
        .await?;
    } else {
        sqlx::query("UPDATE projects SET updated_at = ? WHERE id = ?")
            .bind(now)
            .bind(target_id)
            .execute(&mut *connection)
            .await?;
    }

    // Split moves ProjectPath rows to another Project (and may reactivate an alias).
    // Baselines under both Projects are void; first later complete observation rebaselines.
    invalidate_project_in(connection, source_id, now).await?;
    invalidate_project_in(connection, target_id, now).await?;

    Ok(counts)
}

/// Splits explicitly selected ProjectPath, ProjectRepo and Task ids out of `source_project_id`
/// into `target_project_id` in one `BEGIN IMMEDIATE` transaction. Unselected items stay on
/// the source. A target that is an archived alias of the source is reactivated; any
/// validation failure, conflict or database error rolls back the entire operation.
pub async fn split_project(
    database: &Database,
    source_project_id: &str,
    target_project_id: &str,
    path_ids: &[String],
    repo_ids: &[String],
    task_ids: &[String],
    now: i64,
) -> Result<ProjectSplitOutcome, ProjectError> {
    let mut transaction = database.pool().begin_with("BEGIN IMMEDIATE").await?;
    let counts = match split_in_transaction(
        &mut transaction,
        source_project_id,
        target_project_id,
        path_ids,
        repo_ids,
        task_ids,
        now,
    )
    .await
    {
        Ok(counts) => counts,
        Err(error) => {
            let _ = transaction.rollback().await;
            return Err(error);
        }
    };
    transaction.commit().await?;
    crate::agent_projects::reconcile_after_project_change(database, now).await?;

    let source = projects::get_project(database, source_project_id).await?;
    let target = projects::get_project(database, target_project_id).await?;
    Ok(ProjectSplitOutcome {
        source,
        target,
        moved_paths: counts.moved_paths,
        moved_repos: counts.moved_repos,
        moved_tasks: counts.moved_tasks,
    })
}
