//! Shared TaskLink read/create/unlink boundary.
//!
//! TaskLink references stable internal object identities. This slice accepts only
//! AGENT_SESSION targets; the table reserves typed target identities for the
//! later GitHub PR/Issue slice. Links never alter Task status, Task Activity or
//! an external Agent. A missing/unavailable target keeps the link and is shown
//! as such instead of being deleted.

use std::collections::HashMap;

use serde::Serialize;
use sqlx::Row;
use uuid::Uuid;

use crate::agent_projects::AgentProjectRef;
use crate::agent_repository::AgentSessionStatus;
use crate::agents::{self, AgentProviderView, AgentSessionView};
use crate::database::Database;
use crate::domain::TaskError;
use crate::sources::{SourceHealthStatus, SourceView, SyncResult};

pub const AGENT_SESSION_TARGET_TYPE: &str = "AGENT_SESSION";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum TaskLinkAvailability {
    Available,
    Unavailable,
    Missing,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskLinkView {
    pub id: String,
    pub task_id: String,
    pub target_type: String,
    pub target_id: String,
    pub created_at: i64,
    pub availability: TaskLinkAvailability,
    pub unavailable_code: Option<String>,
    pub unavailable_message: Option<String>,
    pub agent_session: Option<TaskLinkAgentSessionView>,
}

/// The linked AgentSession's current read model. It is deliberately metadata
/// only: no message, reasoning or tool output ever crosses this boundary.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskLinkAgentSessionView {
    pub id: String,
    pub provider_key: String,
    pub provider_name: String,
    pub external_session_id: String,
    pub title: Option<String>,
    pub working_directory: Option<String>,
    pub status: AgentSessionStatus,
    pub started_at: Option<i64>,
    pub collected_at: i64,
    pub project: Option<AgentProjectRef>,
}

struct AgentTargetContext {
    session: AgentSessionView,
    provider_key: String,
    provider_name: String,
    source: SourceView,
}

fn db_error() -> TaskError {
    TaskError::new(
        "database-error",
        "本地 TaskLink 数据读取或保存失败，请重试。",
    )
}

fn task_not_found() -> TaskError {
    TaskError::new("task-not-found", "这个 Task 不存在或已删除。")
}

async fn ensure_live_task(
    connection: &mut sqlx::SqliteConnection,
    task_id: &str,
) -> Result<bool, sqlx::Error> {
    let found: Option<i64> =
        sqlx::query_scalar("SELECT 1 FROM tasks WHERE id = ? AND deleted_at IS NULL")
            .bind(task_id)
            .fetch_optional(&mut *connection)
            .await?;
    Ok(found.is_some())
}

fn unavailable(
    code: &str,
    message: &str,
) -> (TaskLinkAvailability, Option<String>, Option<String>) {
    (
        TaskLinkAvailability::Unavailable,
        Some(code.to_string()),
        Some(message.to_string()),
    )
}

fn availability_for(
    context: &AgentTargetContext,
) -> (TaskLinkAvailability, Option<String>, Option<String>) {
    let source = &context.source;
    if !source.enabled {
        return unavailable(
            "source-disabled",
            "该 Agent 来源已停用；关联仍保留，但目标当前不可用。",
        );
    }
    if source.health.status != SourceHealthStatus::Available {
        return unavailable(
            "source-unavailable",
            "Agent 来源当前不可用；关联仍保留，目标将在来源恢复后继续可用。",
        );
    }
    let Some(sync) = source.latest_sync.as_ref() else {
        return unavailable(
            "source-unverified",
            "Agent 来源尚未完成同步确认；关联仍保留。",
        );
    };
    match sync.result {
        SyncResult::Failed => unavailable(
            "source-sync-failed",
            "Agent 来源最近一次同步失败；关联仍保留，目标当前不可用。",
        ),
        SyncResult::Succeeded if context.session.collected_at < sync.finished_at => unavailable(
            "target-not-observed",
            "最近一次成功扫描未发现这个 Agent 会话；关联仍保留。",
        ),
        _ => (TaskLinkAvailability::Available, None, None),
    }
}

fn agent_targets(providers: Vec<AgentProviderView>) -> HashMap<String, AgentTargetContext> {
    let mut contexts = HashMap::new();
    for provider in providers {
        let provider_key = provider.provider_key;
        let provider_name = provider.display_name;
        let source = provider.source;
        for session in provider.sessions {
            let id = session.id.clone();
            contexts.insert(
                id,
                AgentTargetContext {
                    session,
                    provider_key: provider_key.clone(),
                    provider_name: provider_name.clone(),
                    source: source.clone(),
                },
            );
        }
    }
    contexts
}

/// Current links for one live Task, ordered deterministically by creation time,
/// with current AgentSession metadata and availability. Reading never removes a
/// link. Dangling targets are still returned with `missing`/`unavailable`.
pub async fn list_task_links(
    database: &Database,
    task_id: &str,
    now: i64,
) -> Result<Vec<TaskLinkView>, TaskError> {
    let mut connection = database.pool().acquire().await.map_err(|_| db_error())?;
    if !ensure_live_task(&mut connection, task_id)
        .await
        .map_err(|_| db_error())?
    {
        return Err(task_not_found());
    }
    drop(connection);

    let rows = sqlx::query(
        "SELECT id, task_id, target_type, target_id, created_at \
         FROM task_links WHERE task_id = ? ORDER BY created_at ASC, id ASC",
    )
    .bind(task_id)
    .fetch_all(database.pool())
    .await
    .map_err(|_| db_error())?;
    let links: Vec<TaskLinkRecord> = rows
        .iter()
        .map(task_link_from_row)
        .collect::<Result<_, _>>()
        .map_err(|_| db_error())?;

    let needs_agent = links
        .iter()
        .any(|link| link.target_type == AGENT_SESSION_TARGET_TYPE);
    let contexts = if needs_agent {
        let providers = agents::list_agents(database, now)
            .await
            .map_err(|_| db_error())?;
        agent_targets(providers)
    } else {
        HashMap::new()
    };
    let mut views = Vec::with_capacity(links.len());
    for link in links {
        if link.target_type != AGENT_SESSION_TARGET_TYPE {
            views.push(TaskLinkView {
                id: link.id,
                task_id: link.task_id,
                target_type: link.target_type,
                target_id: link.target_id,
                created_at: link.created_at,
                availability: TaskLinkAvailability::Unavailable,
                unavailable_code: Some("target-type-not-supported".to_string()),
                unavailable_message: Some(
                    "当前版本尚未支持显示这个 TaskLink 目标；链接仍保留。".to_string(),
                ),
                agent_session: None,
            });
            continue;
        }
        let context = contexts.get(&link.target_id);
        if let Some(context) = context {
            let (availability, code, message) = availability_for(context);
            views.push(TaskLinkView {
                id: link.id,
                task_id: link.task_id,
                target_type: link.target_type,
                target_id: link.target_id.clone(),
                created_at: link.created_at,
                availability,
                unavailable_code: code,
                unavailable_message: message,
                agent_session: Some(TaskLinkAgentSessionView {
                    id: link.target_id.clone(),
                    provider_key: context.provider_key.clone(),
                    provider_name: context.provider_name.clone(),
                    external_session_id: context.session.external_session_id.clone(),
                    title: context.session.title.clone(),
                    working_directory: context.session.working_directory.clone(),
                    status: context.session.status,
                    started_at: context.session.started_at,
                    collected_at: context.session.collected_at,
                    project: context.session.project.clone(),
                }),
            });
        } else {
            // The stale link is preserved as a first-class result. Do not
            // delete it because the target row is not visible in the index.
            views.push(TaskLinkView {
                id: link.id,
                task_id: link.task_id,
                target_type: link.target_type,
                target_id: link.target_id,
                created_at: link.created_at,
                availability: TaskLinkAvailability::Missing,
                unavailable_code: Some("target-missing".to_string()),
                unavailable_message: Some(
                    "关联的 Agent 会话已不存在于本地索引；链接仍保留，可手动解除。".to_string(),
                ),
                agent_session: None,
            });
        }
    }
    Ok(views)
}

struct TaskLinkRecord {
    id: String,
    task_id: String,
    target_type: String,
    target_id: String,
    created_at: i64,
}

fn task_link_from_row(row: &sqlx::sqlite::SqliteRow) -> Result<TaskLinkRecord, sqlx::Error> {
    Ok(TaskLinkRecord {
        id: row.try_get("id")?,
        task_id: row.try_get("task_id")?,
        target_type: row.try_get("target_type")?,
        target_id: row.try_get("target_id")?,
        created_at: row.try_get("created_at")?,
    })
}

/// Idempotently link a live Task to a known internal AgentSession identity.
/// `target_type` is validated explicitly: this slice accepts only
/// `AGENT_SESSION`. Duplicate creation returns the existing link and preserves
/// its original id/created_at. No Task/Activity timestamp or external state is
/// modified.
pub async fn create_task_link(
    database: &Database,
    task_id: &str,
    target_type: &str,
    target_id: &str,
    now: i64,
) -> Result<Vec<TaskLinkView>, TaskError> {
    let target_type = target_type.trim();
    if target_type != AGENT_SESSION_TARGET_TYPE {
        return Err(TaskError::new(
            "task-link-target-type-unsupported",
            "本工单只支持把 Task 关联到 Agent 会话目标。",
        ));
    }
    let target_id = target_id.trim();
    if target_id.is_empty() || target_id.len() > 128 {
        return Err(TaskError::new(
            "invalid-input",
            "请选择一个已同步的 Agent 会话。",
        ));
    }
    let mut transaction = database
        .pool()
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|_| db_error())?;
    if !ensure_live_task(&mut transaction, task_id)
        .await
        .map_err(|_| db_error())?
    {
        let _ = transaction.rollback().await;
        return Err(task_not_found());
    }
    let target_exists: Option<i64> =
        sqlx::query_scalar("SELECT 1 FROM agent_sessions WHERE id = ?")
            .bind(target_id)
            .fetch_optional(&mut *transaction)
            .await
            .map_err(|_| db_error())?;
    if target_exists.is_none() {
        let _ = transaction.rollback().await;
        return Err(TaskError::new(
            "task-link-target-not-found",
            "要关联的 Agent 会话不存在。",
        ));
    }
    let existing: Option<String> = sqlx::query_scalar(
        "SELECT id FROM task_links WHERE task_id = ? AND target_type = ? AND target_id = ?",
    )
    .bind(task_id)
    .bind(target_type)
    .bind(target_id)
    .fetch_optional(&mut *transaction)
    .await
    .map_err(|_| db_error())?;
    if existing.is_none() {
        sqlx::query(
            "INSERT INTO task_links (id, task_id, target_type, target_id, created_at) \
             VALUES (?, ?, ?, ?, ?)",
        )
        .bind(Uuid::new_v4().to_string())
        .bind(task_id)
        .bind(target_type)
        .bind(target_id)
        .bind(now)
        .execute(&mut *transaction)
        .await
        .map_err(|_| db_error())?;
    }
    transaction.commit().await.map_err(|_| db_error())?;
    list_task_links(database, task_id, now).await
}

/// Explicitly unlink one TaskLink from a live Task. Repeated unlink is a benign
/// no-op and returns the current list. Task rows/history and the target session
/// are never changed.
pub async fn unlink_task_link(
    database: &Database,
    task_id: &str,
    link_id: &str,
    now: i64,
) -> Result<Vec<TaskLinkView>, TaskError> {
    let mut transaction = database
        .pool()
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|_| db_error())?;
    if !ensure_live_task(&mut transaction, task_id)
        .await
        .map_err(|_| db_error())?
    {
        let _ = transaction.rollback().await;
        return Err(task_not_found());
    }
    sqlx::query("DELETE FROM task_links WHERE id = ? AND task_id = ?")
        .bind(link_id)
        .bind(task_id)
        .execute(&mut *transaction)
        .await
        .map_err(|_| db_error())?;
    transaction.commit().await.map_err(|_| db_error())?;
    list_task_links(database, task_id, now).await
}
