//! Shared TaskLink read/create/unlink boundary.
//!
//! TaskLink references stable internal object identities. This module accepts
//! AGENT_SESSION and the GitHub Pull Request / Issue target types added by 0031.
//! The table's reserved Branch-like or other mutable-name types are never
//! accepted. Links never alter Task status, Task Activity, GitHub or an external
//! Agent. A renamed/transferred target keeps its identity; a missing or
//! unavailable target keeps the link and is shown as such instead of deleted.

use std::collections::HashMap;

use serde::Serialize;
use sqlx::Row;
use uuid::Uuid;

use crate::agent_projects::AgentProjectRef;
use crate::agent_repository::AgentSessionStatus;
use crate::agents::{self, AgentProviderView, AgentSessionView};
use crate::database::Database;
use crate::domain::{ProjectStatus, TaskError};
use crate::github_issue;
use crate::github_pull_request;
use crate::sources::{
    self, DataFreshness, SourceHealthStatus, SourceView, SyncRecordView, SyncResult,
    GITHUB_SOURCE_ID,
};

pub const AGENT_SESSION_TARGET_TYPE: &str = "AGENT_SESSION";
pub const GITHUB_PULL_REQUEST_TARGET_TYPE: &str = "GITHUB_PULL_REQUEST";
pub const GITHUB_ISSUE_TARGET_TYPE: &str = "GITHUB_ISSUE";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum TaskLinkAvailability {
    Available,
    Unavailable,
    Missing,
}

/// A Project whose explicit active ProjectRepo association points at the linked
/// GitHub repository. A GitHub repository can be explicitly shared by several
/// Projects, so this is always a list and is never guessed from Task ownership.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskLinkProjectRef {
    pub id: String,
    pub name: String,
    pub status: ProjectStatus,
}

/// Current metadata for a linked GitHub Pull Request or Issue. The target
/// identity is the stable `(repositoryId, pullRequestId|issueId)` pair encoded
/// in `TaskLinkView.targetId` as `repositoryId:objectId`; `number`, title and
/// repository full name are display/context fields and are never identity keys.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskLinkGithubTargetView {
    pub repository_id: String,
    pub repository_full_name: String,
    pub object_id: String,
    pub number: i64,
    pub title: String,
    pub state: String,
    pub html_url: String,
    pub author_login: Option<String>,
    pub draft: Option<bool>,
    pub source_updated_at: Option<i64>,
    pub last_synced_at: i64,
    pub last_confirmed_at: i64,
    pub missing_at: Option<i64>,
    pub freshness: DataFreshness,
    pub refreshed_in_latest: bool,
    pub projects: Vec<TaskLinkProjectRef>,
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
    pub github_target: Option<TaskLinkGithubTargetView>,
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

struct GithubTargetContext {
    target: TaskLinkGithubTargetView,
    missing_at: Option<i64>,
    latest_sync: Option<SyncRecordView>,
}

struct GithubContexts {
    source: Option<SourceView>,
    targets: HashMap<String, GithubTargetContext>,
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

/// Encode the stable GitHub object identity used as `task_links.target_id`.
/// `repositoryId` and the external object id are decimal GitHub ids, never the
/// repository-local number. The server validates the same shape on creation.
pub fn github_task_link_target_id(repository_id: &str, object_id: &str) -> String {
    format!("{repository_id}:{object_id}")
}

fn github_id_segment(value: &str) -> bool {
    !value.is_empty() && value.len() <= 32 && value.bytes().all(|byte| byte.is_ascii_digit())
}

fn parse_github_target_id(target_id: &str) -> Option<(&str, &str)> {
    let (repository_id, object_id) = target_id.split_once(':')?;
    if object_id.contains(':') {
        return None;
    }
    (github_id_segment(repository_id) && github_id_segment(object_id))
        .then_some((repository_id, object_id))
}

fn github_target_key(target_type: &str, repository_id: &str, object_id: &str) -> String {
    format!("{target_type}:{repository_id}:{object_id}")
}

fn github_availability(
    source: Option<&SourceView>,
    latest_sync: Option<&SyncRecordView>,
    missing_at: Option<i64>,
) -> (TaskLinkAvailability, Option<String>, Option<String>) {
    let Some(source) = source else {
        return unavailable(
            "github-source-unconfigured",
            "GitHub 来源尚未连接或配置；关联仍保留。",
        );
    };
    if !source.enabled {
        return unavailable(
            "source-disabled",
            "GitHub 来源已停用；关联仍保留，但目标当前不可用。",
        );
    }
    if source.health.status != SourceHealthStatus::Available {
        return unavailable(
            "source-unavailable",
            "GitHub 来源当前不可用或授权已失效；关联仍保留，目标将在来源恢复后继续可用。",
        );
    }
    let Some(sync) = latest_sync else {
        return unavailable(
            "source-unverified",
            "GitHub 来源尚未完成此类目标的同步确认；关联仍保留。",
        );
    };
    if sync.result == SyncResult::Failed {
        return unavailable(
            "source-sync-failed",
            "GitHub 来源最近一次同步失败；关联仍保留，目标当前不可用。",
        );
    }
    if sync.result == SyncResult::Cancelled {
        return unavailable(
            "source-sync-cancelled",
            "GitHub 来源最近一次同步已取消；关联仍保留，目标当前不可用。",
        );
    }
    if missing_at.is_some() {
        return (
            TaskLinkAvailability::Missing,
            Some("target-missing".to_string()),
            Some(
                "最近一次成功的 GitHub 同步未再返回这个目标；最后快照仍保留，链接不会自动删除。"
                    .to_string(),
            ),
        );
    }
    (TaskLinkAvailability::Available, None, None)
}

async fn load_github_projects(
    database: &Database,
) -> Result<HashMap<String, Vec<TaskLinkProjectRef>>, TaskError> {
    let rows = sqlx::query(
        "SELECT pr.external_repo_id AS repository_id, p.id, p.name, p.status \
         FROM project_repos pr JOIN projects p ON p.id = pr.project_id \
         WHERE pr.provider = 'github' AND pr.removed_at IS NULL \
           AND pr.external_repo_id IS NOT NULL \
         ORDER BY p.name COLLATE NOCASE ASC, p.id ASC",
    )
    .fetch_all(database.pool())
    .await
    .map_err(|_| db_error())?;
    let mut projects: HashMap<String, Vec<TaskLinkProjectRef>> = HashMap::new();
    for row in rows {
        let repository_id: String = row.try_get("repository_id").map_err(|_| db_error())?;
        let status_text: String = row.try_get("status").map_err(|_| db_error())?;
        let status = match status_text.as_str() {
            "ACTIVE" => ProjectStatus::Active,
            "ARCHIVED" => ProjectStatus::Archived,
            _ => return Err(db_error()),
        };
        projects
            .entry(repository_id)
            .or_default()
            .push(TaskLinkProjectRef {
                id: row.try_get("id").map_err(|_| db_error())?,
                name: row.try_get("name").map_err(|_| db_error())?,
                status,
            });
    }
    Ok(projects)
}

fn push_pull_request_target(
    targets: &mut HashMap<String, GithubTargetContext>,
    view: github_pull_request::GitHubPullRequestView,
    projects: &HashMap<String, Vec<TaskLinkProjectRef>>,
    latest_sync: Option<SyncRecordView>,
) {
    let target = TaskLinkGithubTargetView {
        repository_id: view.repository_id.clone(),
        repository_full_name: view.repository_full_name,
        object_id: view.pull_request_id.clone(),
        number: view.number,
        title: view.title,
        state: view.state.as_db_str().to_string(),
        html_url: view.html_url,
        author_login: view.author_login,
        draft: view.draft,
        source_updated_at: view.source_updated_at,
        last_synced_at: view.last_synced_at,
        last_confirmed_at: view.last_confirmed_at,
        missing_at: view.missing_at,
        freshness: view.freshness,
        refreshed_in_latest: view.refreshed_in_latest,
        projects: projects
            .get(&view.repository_id)
            .cloned()
            .unwrap_or_default(),
    };
    let key = github_target_key(
        GITHUB_PULL_REQUEST_TARGET_TYPE,
        &view.repository_id,
        &view.pull_request_id,
    );
    targets.insert(
        key,
        GithubTargetContext {
            missing_at: view.missing_at,
            target,
            latest_sync,
        },
    );
}

fn push_issue_target(
    targets: &mut HashMap<String, GithubTargetContext>,
    view: github_issue::GitHubIssueView,
    projects: &HashMap<String, Vec<TaskLinkProjectRef>>,
    latest_sync: Option<SyncRecordView>,
) {
    let target = TaskLinkGithubTargetView {
        repository_id: view.repository_id.clone(),
        repository_full_name: view.repository_full_name,
        object_id: view.issue_id.clone(),
        number: view.number,
        title: view.title,
        state: view.state.as_db_str().to_string(),
        html_url: view.html_url,
        author_login: view.author_login,
        draft: None,
        source_updated_at: view.source_updated_at,
        last_synced_at: view.last_synced_at,
        last_confirmed_at: view.last_confirmed_at,
        missing_at: view.missing_at,
        freshness: view.freshness,
        refreshed_in_latest: view.refreshed_in_latest,
        projects: projects
            .get(&view.repository_id)
            .cloned()
            .unwrap_or_default(),
    };
    let key = github_target_key(
        GITHUB_ISSUE_TARGET_TYPE,
        &view.repository_id,
        &view.issue_id,
    );
    targets.insert(
        key,
        GithubTargetContext {
            missing_at: view.missing_at,
            target,
            latest_sync,
        },
    );
}

async fn load_github_contexts(
    database: &Database,
    now: i64,
    needs_pull_requests: bool,
    needs_issues: bool,
) -> Result<GithubContexts, TaskError> {
    let source = match sources::get_source(database, GITHUB_SOURCE_ID, now).await {
        Ok(source) => Some(source),
        Err(error) if error.code == "source-not-found" => None,
        Err(_) => return Err(db_error()),
    };
    let projects = load_github_projects(database).await?;
    let mut targets = HashMap::new();
    if needs_pull_requests {
        let view = github_pull_request::list_github_pull_requests(database, now)
            .await
            .map_err(|_| db_error())?;
        for pull_request in view.pull_requests {
            push_pull_request_target(
                &mut targets,
                pull_request,
                &projects,
                view.latest_sync.clone(),
            );
        }
    }
    if needs_issues {
        let view = github_issue::list_github_issues(database, now)
            .await
            .map_err(|_| db_error())?;
        for issue in view.issues {
            push_issue_target(&mut targets, issue, &projects, view.latest_sync.clone());
        }
    }
    Ok(GithubContexts { source, targets })
}

fn unsupported_target_view(link: TaskLinkRecord) -> TaskLinkView {
    TaskLinkView {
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
        github_target: None,
    }
}

fn github_link_view(link: TaskLinkRecord, contexts: Option<&GithubContexts>) -> TaskLinkView {
    let target = contexts.and_then(|contexts| {
        let (repository_id, object_id) = parse_github_target_id(&link.target_id)?;
        contexts.targets.get(&github_target_key(
            &link.target_type,
            repository_id,
            object_id,
        ))
    });
    let Some(contexts) = contexts else {
        return TaskLinkView {
            id: link.id,
            task_id: link.task_id,
            target_type: link.target_type,
            target_id: link.target_id,
            created_at: link.created_at,
            availability: TaskLinkAvailability::Unavailable,
            unavailable_code: Some("github-target-unavailable".to_string()),
            unavailable_message: Some("GitHub 目标上下文当前不可用；链接仍保留。".to_string()),
            agent_session: None,
            github_target: None,
        };
    };
    let Some(target) = target else {
        return TaskLinkView {
            id: link.id,
            task_id: link.task_id,
            target_type: link.target_type,
            target_id: link.target_id,
            created_at: link.created_at,
            availability: TaskLinkAvailability::Missing,
            unavailable_code: Some("target-missing".to_string()),
            unavailable_message: Some(
                "关联的 GitHub 目标已不在本地同步快照，或目标标识无效；链接仍保留，可手动解除。"
                    .to_string(),
            ),
            agent_session: None,
            github_target: None,
        };
    };
    let (availability, code, message) = github_availability(
        contexts.source.as_ref(),
        target.latest_sync.as_ref(),
        target.missing_at,
    );
    TaskLinkView {
        id: link.id,
        task_id: link.task_id,
        target_type: link.target_type,
        target_id: link.target_id,
        created_at: link.created_at,
        availability,
        unavailable_code: code,
        unavailable_message: message,
        agent_session: None,
        github_target: Some(target.target.clone()),
    }
}

/// Current links for one live Task, ordered deterministically by creation time,
/// with current AgentSession or GitHub PR/Issue metadata and availability.
/// Reading never removes a link. Dangling targets are still returned with
/// `missing`/`unavailable` and their stable identity.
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
    let needs_pull_requests = links
        .iter()
        .any(|link| link.target_type == GITHUB_PULL_REQUEST_TARGET_TYPE);
    let needs_issues = links
        .iter()
        .any(|link| link.target_type == GITHUB_ISSUE_TARGET_TYPE);
    let contexts = if needs_agent {
        let providers = agents::list_agents(database, now)
            .await
            .map_err(|_| db_error())?;
        agent_targets(providers)
    } else {
        HashMap::new()
    };
    let github_contexts = if needs_pull_requests || needs_issues {
        Some(load_github_contexts(database, now, needs_pull_requests, needs_issues).await?)
    } else {
        None
    };
    let mut views = Vec::with_capacity(links.len());
    for link in links {
        if link.target_type == AGENT_SESSION_TARGET_TYPE {
            if let Some(context) = contexts.get(&link.target_id) {
                let (availability, code, message) = availability_for(context);
                views.push(TaskLinkView {
                    id: link.id,
                    task_id: link.task_id,
                    target_type: link.target_type.clone(),
                    target_id: link.target_id.clone(),
                    created_at: link.created_at,
                    availability,
                    unavailable_code: code,
                    unavailable_message: message,
                    agent_session: Some(TaskLinkAgentSessionView {
                        id: link.target_id,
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
                    github_target: None,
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
                    github_target: None,
                });
            }
        } else if link.target_type == GITHUB_PULL_REQUEST_TARGET_TYPE
            || link.target_type == GITHUB_ISSUE_TARGET_TYPE
        {
            views.push(github_link_view(link, github_contexts.as_ref()));
        } else {
            views.push(unsupported_target_view(link));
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

/// Idempotently link a live Task to a known internal AgentSession, GitHub Pull
/// Request or GitHub Issue identity. `target_type` is validated explicitly.
/// Duplicate creation returns the existing link and preserves its original
/// id/created_at. No Task/Activity timestamp or external state is modified.
pub async fn create_task_link(
    database: &Database,
    task_id: &str,
    target_type: &str,
    target_id: &str,
    now: i64,
) -> Result<Vec<TaskLinkView>, TaskError> {
    let target_type = target_type.trim();
    if target_type != AGENT_SESSION_TARGET_TYPE
        && target_type != GITHUB_PULL_REQUEST_TARGET_TYPE
        && target_type != GITHUB_ISSUE_TARGET_TYPE
    {
        return Err(TaskError::new(
            "task-link-target-type-unsupported",
            "TaskLink 不支持这个目标类型；只支持 Agent 会话、GitHub Pull Request 和 GitHub Issue。",
        ));
    }
    let target_id = target_id.trim();
    if target_id.len() > 128 {
        return Err(TaskError::new("invalid-input", "要关联的目标标识无效。"));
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
    let target_exists: Option<i64> = match target_type {
        AGENT_SESSION_TARGET_TYPE => {
            if target_id.is_empty() {
                let _ = transaction.rollback().await;
                return Err(TaskError::new(
                    "invalid-input",
                    "请选择一个已同步的 Agent 会话。",
                ));
            }
            sqlx::query_scalar("SELECT 1 FROM agent_sessions WHERE id = ?")
                .bind(target_id)
                .fetch_optional(&mut *transaction)
                .await
                .map_err(|_| db_error())?
        }
        GITHUB_PULL_REQUEST_TARGET_TYPE => {
            let Some((repository_id, object_id)) = parse_github_target_id(target_id) else {
                let _ = transaction.rollback().await;
                return Err(TaskError::new(
                    "invalid-input",
                    "请选择一个已同步的 GitHub Pull Request。",
                ));
            };
            sqlx::query_scalar(
                "SELECT 1 FROM github_pull_requests \
                 WHERE repository_id = ? AND pull_request_id = ? AND missing_at IS NULL",
            )
            .bind(repository_id)
            .bind(object_id)
            .fetch_optional(&mut *transaction)
            .await
            .map_err(|_| db_error())?
        }
        GITHUB_ISSUE_TARGET_TYPE => {
            let Some((repository_id, object_id)) = parse_github_target_id(target_id) else {
                let _ = transaction.rollback().await;
                return Err(TaskError::new(
                    "invalid-input",
                    "请选择一个已同步的 GitHub Issue。",
                ));
            };
            sqlx::query_scalar(
                "SELECT 1 FROM github_issues \
                 WHERE repository_id = ? AND issue_id = ? AND missing_at IS NULL",
            )
            .bind(repository_id)
            .bind(object_id)
            .fetch_optional(&mut *transaction)
            .await
            .map_err(|_| db_error())?
        }
        _ => None,
    };
    if target_exists.is_none() {
        let _ = transaction.rollback().await;
        return Err(TaskError::new(
            "task-link-target-not-found",
            if target_type == AGENT_SESSION_TARGET_TYPE {
                "要关联的 Agent 会话不存在。"
            } else {
                "要关联的 GitHub 目标不存在。"
            },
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
/// no-op and returns the current list. Task rows/history and the target object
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
