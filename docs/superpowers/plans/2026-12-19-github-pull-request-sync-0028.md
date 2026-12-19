# GitHubPullRequest 只读同步实施计划（0028）

**Goal:** 只对 0025 选中且可调度的仓库，通过只读 GitHub REST `GET /repos/{owner}/{name}/pulls` 分页同步 Pull Request 快照；以（仓库外部 ID，PR 外部 ID）为稳定身份；分页级 ETag／304 作增量；每页一个 coverage scope，部分页失败不覆盖旧快照且未覆盖对象保留旧确认时间；不生成 GitHub ActivityEvent（0030 负责）；不采集 Review、远端 Branch，不提供任何 GitHub 写入口；GitHub 页面有 PR 列表和详情，显示 loading／empty／error／部分覆盖／鲜度。

**Architecture:** 新迁移 `0010_github_pull_requests.sql` 新增 `github_pull_requests` 快照表与 `github_pull_request_pages` 分页游标表；`github_pull_request_api.rs` 是 GET-only PR 列表客户端（独立 trait `GitHubPullRequestApi`，不破坏 0026 的 `GitHubRepoApi`）；`github_pull_request_repository.rs` 负责快照／分页游标／查询；`github_pull_request.rs` 是同步协调器与视图 DTO。同步先只读取数全部计划分页（含有限重试与逐页 ETag），再在同一个 SQLite 事务里提交所有成功分页的快照／确认／分页游标、一条 GitHub Source SyncRecord 与 coverage、SourceHealth；401 与其他错误规则沿用 0026。前端在唯一 AppShell 下新增 `/github/pull-requests` 与 `/github/pull-requests/:repositoryId/:pullRequestId` 真实页面，并从 GitHub 页链接进入。

**Tech Stack:** Rust 2021、SQLx SQLite、reqwest、serde、async-trait；Tauri 2；React 19 + TypeScript + Vitest + Testing Library。

## Global Constraints

- 仅同步 `github_sync::active_sync_repositories(database, now)` 当前返回的显式选中且可调度的仓库的 PR；未选中/停用/未连接不请求、不写。仅 `GET /repos/{owner}/{name}/pulls`（列表，分页参数 `state=all&per_page=100&page=N&sort=created&direction=asc`），无任何 GitHub mutation、评论、合并、Review、修改标题、触发 Workflow 等入口。不调用 `/issues` 或 PR 详情端点。
- PR 身份 = `(github_pull_requests.repository_id, pull_request_id)` 复合主键；`repository_id` 是 GitHub 外部 Repository ID，`pull_request_id` 是 GitHub 外部 PR `id` 的十进制 TEXT；`number` 仅在仓库内唯一（`UNIQUE(repository_id, number)`），不是跨仓库身份。同 number 不同仓库是不同行。PR 与 Issue 分表：0028 不创建 Issue 表也不把 PR 写进任何 Issue 列表；0029 负责过滤 issues 端点里的 pull_request 项；本任务只走 pulls 端点，从源头不会把 PR 当 Issue 重复展示。
- 只保存 PR 最小真实字段：标题、状态（OPEN/CLOSED/MERGED）、仓库、number、html_url、author login、draft、created_at/updated_at/merged_at/closed_at 作 `source_*` 来源元数据时间。缺失的可选字段保持 NULL，不编造；不保存 body、评论、Review、审查请求、head/base 的远端 Branch、commit、checks、labels 等。`updated_at` 只作来源元数据，不当作事件发生时间；本任务不写 ActivityEvent（0030 处理语义时间活动）。
- 所有写在同一事务：成功页的快照 upsert、分页游标/ETag/成员更新、304 确认、缺失标记、SyncRecord+全部 coverage、SourceHealth 更新；任何一步失败全部回滚，游标不推进。失败/部分失败不覆盖旧快照、不推进失败页的 ETag 或确认时间；未确认 PR 的 `last_confirmed_at` 保留旧值，并在视图中 `refreshedInLatest=false`。
- 不新增 ActivityEvent、Review、Branch、Issue 表；不新增依赖（沿用 reqwest/time/serde）；不提交真实 token；错误信息固定中文、绝不包含 token/响应体/本地路径。不修改已发布 migration 0001–0009。
- 不推送 main；实现提交在 `feature/M3/0028-github-pull-request-sync`；不提交 `.sdd/` 报告与临时文件。新迁移是 0010，现有测试中迁移版本/表清单断言全部更新到 10（见 Task 1 末尾）。
- TTL 沿用 GitHub Source 的暂定内部值 `sources::GITHUB_TTL_MS`（15 分钟；0034 校准），PR 视图的 `freshness = evaluate_freshness(now, Some(last_confirmed_at), GITHUB_TTL_MS)`；同步失败不会立即把仍在 TTL 内数据变 STALE，只体现为 SyncResult/coverage/gap。

## 接口契约（后端 ↔ 前端必须一致）

新增 `apps/desktop/src-tauri/src/github_pull_request.rs` 公共项：

```rust
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum GitHubPullRequestState { Open, Closed, Merged }

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubPullRequestView {
    pub repository_id: String,
    pub repository_full_name: String, // 当前 github_repos.full_name（改名/转移后显示新名）
    pub pull_request_id: String,
    pub number: i64,
    pub title: String,
    pub state: GitHubPullRequestState,
    pub html_url: String,
    pub author_login: Option<String>,
    pub draft: Option<bool>,
    pub source_created_at: Option<i64>,
    pub source_updated_at: Option<i64>,
    pub merged_at: Option<i64>,
    pub closed_at: Option<i64>,
    pub first_seen_at: i64,
    pub last_synced_at: i64,
    pub last_confirmed_at: i64,
    pub missing_at: Option<i64>,
    pub freshness: crate::sources::DataFreshness,
    pub refreshed_in_latest: bool,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubPullRequestsView {
    pub pull_requests: Vec<GitHubPullRequestView>,
    /// 最近一条“带 PR coverage scope（前缀 github_prs:）”的 GitHub Source SyncRecord；
    /// 不受其后的 repo/auth-only sync 记录影响；无 PR 同步历史时为 None。
    pub latest_sync: Option<crate::sources::SyncRecordView>,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubPullRequestSyncOutcome {
    pub source: crate::sources::SourceView,
    pub view: GitHubPullRequestsView,
    pub refreshed_pages: usize,
    pub failed_pages: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitHubPullRequestSyncPolicy {
    pub max_attempts: u32,      // 包含首次尝试的总次数；默认 2
    pub retry_backoff_ms: u64,  // 默认 300；测试传 0
    pub max_pages: u32,         // 每仓库单次最多请求页数；默认 50
}
impl Default for GitHubPullRequestSyncPolicy { /* 2, 300, 50 */ }

pub fn pr_page_scope_key(repository_id: &str, page: u32) -> String; // "github_prs:{repository_id}:page:{page}"
pub fn pr_page_scope_label(full_name: &str, page: u32) -> String;   // "GitHub PR · {full_name} · 第 {page} 页"

pub async fn list_github_pull_requests(database: &Database, now: i64) -> Result<GitHubPullRequestsView, ProjectError>;
pub async fn get_github_pull_request(database: &Database, repository_id: &str, pull_request_id: &str, now: i64) -> Result<GitHubPullRequestView, ProjectError>; // 不存在 → ProjectError code "github-pull-request-not-found", message "找不到这个已同步的 GitHub Pull Request。"
pub async fn sync_selected_github_pull_requests(
    database: &Database,
    auth: &GitHubAuthService<'_>,
    api: &dyn GitHubPullRequestApi,
    now: i64,
    policy: &GitHubPullRequestSyncPolicy,
) -> Result<GitHubPullRequestSyncOutcome, ProjectError>;
```

Tauri commands（`commands.rs`，`lib.rs` 注册；均用 `state.database().map_err(|_| database_unavailable())?` 和 `application::unix_time_ms()`）：
- `list_github_pull_requests(state) -> Result<GitHubPullRequestsView, ProjectError>`，前端 `listGithubPullRequests(): Promise<GitHubPullRequestsView>`，invoke `list_github_pull_requests` 无参数。
- `get_github_pull_request(repository_id: String, pull_request_id: String, state) -> Result<GitHubPullRequestView, ProjectError>`，前端 `getGithubPullRequest(repositoryId: string, pullRequestId: string): Promise<GitHubPullRequest>`，invoke `get_github_pull_request` args `{ repositoryId, pullRequestId }`。
- `sync_github_pull_requests(state) -> Result<GitHubPullRequestSyncOutcome, ProjectError>`：构造 `OsCredentialStore`、`HttpGitHubTransport`、`HttpGitHubPullRequestApi`、`GitHubAuthService` 后调用协调器；前端 `syncGithubPullRequests(): Promise<GitHubPullRequestSyncOutcome>`。

`api.ts` 类型：`GitHubPullRequestState = 'OPEN' | 'CLOSED' | 'MERGED'`；`GitHubPullRequest`（对应 Rust View 全字段 camelCase；可空字段 `| null`；`freshness: DataFreshness`；`refreshedInLatest: boolean`）；`GitHubPullRequestsView { pullRequests: GitHubPullRequest[]; latestSync: SourceSyncRecord | null }`；`GitHubPullRequestSyncOutcome { source: Source; view: GitHubPullRequestsView; refreshedPages: number; failedPages: number }`。

## 迁移 `0010_github_pull_requests.sql`

```sql
CREATE TABLE github_pull_requests (
    repository_id TEXT NOT NULL REFERENCES github_repos(repository_id) ON DELETE RESTRICT,
    pull_request_id TEXT NOT NULL,
    number INTEGER NOT NULL CHECK (number > 0),
    title TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('OPEN','CLOSED','MERGED')),
    html_url TEXT NOT NULL,
    author_login TEXT,
    draft INTEGER CHECK (draft IN (0,1)),
    source_created_at INTEGER,
    source_updated_at INTEGER,
    merged_at INTEGER,
    closed_at INTEGER,
    first_seen_at INTEGER NOT NULL,
    last_synced_at INTEGER NOT NULL,
    last_confirmed_at INTEGER NOT NULL,
    last_confirmed_sync_id TEXT,   -- 最近一次覆盖/确认该 PR 的 PR-sync SyncRecord id；视图 refreshedInLatest 用
    missing_at INTEGER,            -- 完整成功枚举后当前列表不再返回它时为 now；历史行保留
    PRIMARY KEY (repository_id, pull_request_id),
    UNIQUE (repository_id, number)
);
CREATE INDEX idx_github_pull_requests_order ON github_pull_requests(repository_id, number);
CREATE INDEX idx_github_pull_requests_updated ON github_pull_requests(repository_id, source_updated_at DESC, number DESC);

CREATE TABLE github_pull_request_pages (
    repository_id TEXT NOT NULL REFERENCES github_repos(repository_id) ON DELETE RESTRICT,
    page INTEGER NOT NULL CHECK (page >= 1),
    etag TEXT,
    pull_request_ids TEXT NOT NULL, -- JSON array（TEXT）该页最近一次 200 返回的 pull_request_id 列表；304 沿用
    has_next INTEGER NOT NULL CHECK (has_next IN (0,1)),
    last_confirmed_at INTEGER NOT NULL,
    PRIMARY KEY (repository_id, page)
);
```
不要外键指向 `github_sync_repositories`（已移出同步范围的历史 PR 仍在），也不建 Review / Issue / Branch 表。迁移文件注释说明 PR 与 Issue 分表、number 仓库内唯一、`last_confirmed_sync_id`/`missing_at` 用途。

## 只读 API 客户端 `github_pull_request_api.rs`

类型/接口（名称固定，供协调器与测试使用）：

```rust
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GitHubPullRequestFetchErrorKind { Unauthorized, PermissionDenied, RateLimited, NotFound, Network, Server, Protocol }
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitHubPullRequestFetchError { pub kind: GitHubPullRequestFetchErrorKind, pub retry_after_seconds: Option<u64> }
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitHubPullRequestSnapshot {
    pub pull_request_id: String, pub number: i64, pub title: String,
    pub state: GitHubPullRequestState, pub html_url: String,
    pub author_login: Option<String>, pub draft: Option<bool>,
    pub source_created_at: Option<i64>, pub source_updated_at: Option<i64>,
    pub merged_at: Option<i64>, pub closed_at: Option<i64>,
}
#[derive(Debug, Clone)]
pub struct GitHubPullRequestPageFetch { pub not_modified: bool, pub etag: Option<String>, pub items: Vec<GitHubPullRequestSnapshot>, pub has_next: bool }

#[async_trait]
pub trait GitHubPullRequestApi: Send + Sync {
    async fn list_pull_requests(&self, access_token: &str, owner: &str, name: &str, page: u32, etag: Option<&str>)
        -> Result<GitHubPullRequestPageFetch, GitHubPullRequestFetchError>;
}
pub struct HttpGitHubPullRequestApi; // new() -> Result<Self, ProjectError>; with_base(impl Into<String>) -> Result<Self, ProjectError> (或与 0026 相同的 with_base 签名，测试可用 loopback)
```
- 仅 GET `{base}/repos/{encoded owner}/{encoded name}/pulls?state=all&per_page=100&page={page}&sort=created&direction=asc`（owner/name path-segment encode；page ≥1）。Bearer token 仅用于 Authorization header；Accept `application/vnd.github+json`；User-Agent `DevDesk/{version}`；超时 15s；有 etag 时带 `If-None-Match`。
- 200 JSON 数组：`id`（正 i64 → 十进制 TEXT），`number`（正 i64），`title`（非空；缺/空 → Protocol），`state`（`open`/`closed` 大小写不敏感，其他 → Protocol），`html_url`（非空），`user.login` 可选非空 string（缺失/null → None），`draft` 可选 bool（缺失 → None，不编造），`created_at`/`updated_at`/`closed_at`/`merged_at` 可选 ISO-8601 → UTC 毫秒（`time` 解析；非法 → Protocol；null/缺 → None），`merged_at.is_some()` ⇒ `Merged`，否则 `state=="closed"` ⇒ `Closed`，否则 `Open`。body 等未列字段忽略。
- 200 `has_next`：解析 `Link` 响应头，存在 `rel="next"` 为 true；若 Link 头缺失而返回项数 ≥ 100 也视作可能还有下一页（保守继续翻页）；否则 false。响应 ETag 存 `etag`（可为 None）。`not_modified=false`、items 为解析后的列表（空页允许）。
- 304：`not_modified=true, items=[], has_next=false（由调用方用已存 page state.has_next 判断）`, etag 取响应（可空）。
- 401→Unauthorized；403 且 `x-ratelimit-remaining == "0"` 或有 `retry-after` → RateLimited，否则 PermissionDenied；404→NotFound；429→RateLimited；5xx→Server；传输/超时→Network；其他状态/JSON 解析/字段校验失败→Protocol。尽量解析 `retry-after` 整数秒。错误对象不含 token/响应体/URL。
- 可把 0026 的 `encode_path_segment`、`parse_github_timestamp`、header helper 改成 `pub(crate)` 共享（或复制最少必要私有 helper；避免重复太多）。不能修改 `GitHubRepoApi`/`GitHubRepoFetchError` 的既有公共形状或行为。

## 同步授权、分页、游标、事务（`github_pull_request.rs`）

`sync_selected_github_pull_requests(db, auth, api, now, policy)`：
1. `selected = github_sync::active_sync_repositories(db, now).await?`；空 → `Err(ProjectError::new("github-no-active-repositories", "没有可同步的 GitHub 仓库：请先在 Settings 选择仓库，并确认 GitHub 已连接且来源已启用。"))`（不写 SyncRecord、不调用 API）。
2. `access_token = auth.ensure_access_token(now).await?`（只一次；可能刷新，0024 自己记录）。
3. 逐仓库、逐页**只读预取**：读 `github_pull_request_pages` 的 `(etag, pull_request_ids, has_next)`，调用 `api.list_pull_requests(&token, &repo.owner_login, &repo.name, page, etag)`；Network/Server 按 `policy.max_attempts.max(1)` 有界重试，间隔 `policy.retry_backoff_ms`（测试 0）；其他错误不重试。
   - 200：计划快照页：items 全部 upsert；分页状态写 etag（可为 None）、`pull_request_ids`=items 的 pull_request_id JSON 数组、`has_next`=fetch.has_next、last_confirmed_at=now；coverage 该页 `refreshed=true, confirmed_at=Some(now)`。若 `has_next` 且 `page >= policy.max_pages.max(1)`：追加一个 failed coverage：page+1 的 scope、code `github-pr-pagination-limit`、message `已达到单次同步的分页上限（最多 {max_pages} 页），仍有后续 Pull Request 未覆盖。`；该仓库不完整（不标 missing，不删后续分页游标）；停止此仓库。否则 has_next 继续 page+1，不 has_next 则此仓库完整成功，记 `last_page=page`。
   - 304：调用方用已存 state。state 不存在 → failed coverage 该页 `github-pr-cursor-missing` (`GitHub 返回内容未变化，但本地没有这一页的游标；本次未确认该页。`)，停止此仓库（不完整）。存在 → 计划确认页：更新该页 etag=COALESCE(response etag, stored etag)、`last_confirmed_at=now`，成员（stored pull_request_ids）中各 PR `last_confirmed_at=now`（且它们已存在快照）；coverage 该页 refreshed=true confirmed_at=now；`has_next` 用 stored.has_next；若 true 且 page < max_pages 继续下一页（下一页可能无 state/旧 state），若 page >= max_pages 且 stored.has_next true → 追加 max_pages+1 failed `github-pr-pagination-limit`，不完整停止；否则完整成功（last_page=page）。304 不覆盖快照内容、不推进 `last_synced_at`、不改变 missing_at（membership 只可能来自上次 200 的现有 PR）；若成员 id 在 `github_pull_requests` 已不存在（异常状态）→ 忽略该 id 的确认更新即可（不创建行）；page state 仍确认。
   - 失败：
     * `Unauthorized`（401）：立即 `auth.handle_api_unauthorized(now).await?`（清本机凭据、连接 REAUTH_REQUIRED、SourceHealth PERMISSION_DENIED、reason `github-authorization-revoked`）；当前页追加 failed coverage 该页 reason `github-authorization-revoked`；对其后所有未请求的 selected 仓库各追加 page 1 failed coverage 同 reason；结束所有请求。本批已成功页的快照/确认保留在批次里；批次结果按覆盖算（PARTIAL/FAILED），**不再写 AVAILABLE**；事务提交 batch 后返回 `Err(ProjectError::new("github-authorization-revoked", "GitHub 授权已失效或已被撤销，请重新连接 GitHub 后再同步。"))`。不允许后续任何请求。
     * `RateLimited`（429/403限流）：当前页 failed coverage `github-rate-limited`（有 retry_after_seconds 时 message `GitHub 请求被限流，请在 {seconds} 秒后重试。`，否则 `GitHub 请求被限流，请稍后重试。`）；不自动重试、停止当前仓库后续页；对之后未请求的 selected 仓库各追加 page 1 failed coverage 同 reason（不再发请求）；结束。链接状态/SourceHealth 不因限流变 PERMISSION_DENIED。
     * `PermissionDenied`（403 非限流）：当前页 failed coverage `github-permission-denied`；停止当前仓库后续页，继续下一个 selected 仓库；不撤销连接/不改 SourceHealth。
     * `NotFound`（404）：当前页 failed coverage `github-repository-not-found`；停止当前仓库后续页，继续下一个仓库；**不删 PR 行、不改 missing_at、不撤权**。
     * `Network` → `github-network-error`；`Server` → `github-server-error`；`Protocol` → `github-protocol-error`：当前页 failed coverage，停止当前仓库后续页，继续下一仓库（Network/Server 已重试到上限）。失败页不产生 page-state 更新、不推进任何游标/确认；其 PR 保留旧行。
   - 不要把未知页面/未请求页面写成 coverage；`refreshedInLatest` 会标出未确认对象。
4. **一个事务**（`let mut tx = db.pool().begin().await?`）内按下列顺序应用全部计划（使用 `SqliteConnection` 的 helper）：
   a. 调用 `insert_sync_in(&mut tx, &sync)` 得到 `sync_id`（同步记录含全部 coverage，顺序=仓库/页顺序；source_id=`GITHUB_SOURCE_ID`；started_at=finished_at=now；result：全部 coverage refreshed→SUCCEEDED；无 refreshed→FAILED 且 error=首个未刷新 reason 或 fallback `github-pr-sync-failed`/`这次 Pull Request 同步没有成功覆盖任何分页。`；否则 PARTIAL 且 error=None）。
   b. 对每个 200 页的 item：`INSERT INTO github_pull_requests (...) VALUES (...) ON CONFLICT(repository_id,pull_request_id) DO UPDATE SET number=excluded.number,title=excluded.title,state=excluded.state,html_url=excluded.html_url,author_login=excluded.author_login,draft=excluded.draft,source_created_at=excluded.source_created_at,source_updated_at=excluded.source_updated_at,merged_at=excluded.merged_at,closed_at=excluded.closed_at,last_synced_at=excluded.last_synced_at,last_confirmed_at=excluded.last_confirmed_at,last_confirmed_sync_id=excluded.last_confirmed_sync_id,missing_at=NULL`（保留 first_seen_at）。`last_confirmed_sync_id=Some(sync_id)`。
   c. 200 页 upsert `github_pull_request_pages`（etag, pull_request_ids JSON, has_next, last_confirmed_at=now）；304 页更新 etag=COALESCE(new,etag)、last_confirmed_at=now，保留 membership 与 has_next；并 UPDATE 该页 membership 的现有 PR 行 `last_confirmed_at=now, last_confirmed_sync_id=?`（只更新存在行；不改 `last_synced_at`、不改内容、不清 missing_at）。
   d. 对“完整成功”的仓库（last_page 已知）：收集本次该仓库所有成功页（200 items + 304 memberships）的 pull_request_id 集合；对仓库内不在集合的现有 PR 行 `SET missing_at=COALESCE(missing_at, now)`（保留 last_confirmed_at、last_synced_at、快照）；删除 `github_pull_request_pages` 中 `repository_id=? AND page>last_page` 的过时游标行。只对完整成功仓库执行；失败/部分/达到上限/限流停止的仓库完全不执行 d。
   e. 若 `refreshed_pages > 0 && !unauthorized`：`record_health_in(&mut tx, GITHUB_SOURCE_ID, SourceHealthStatus::Available, None, now, now)`（401 已把 health 置 PERMISSION_DENIED，绝不能被后面的 AVAILABLE 覆盖；全部失败且非 401 不改 health）。
   f. `tx.commit().await?`。若事务失败，任何快照/ETag/确认/SyncRecord/health 都不变；返回 Err。
5. 提交后若 unauthorized → 返回 Err `github-authorization-revoked`（覆盖已提交）。否则返回 `GitHubPullRequestSyncOutcome { source: sources::get_source(db, GITHUB_SOURCE_ID, now).await?, view: list_github_pull_requests(db, now).await?, refreshed_pages, failed_pages }`（计数=本批 coverage 中 refreshed true/false 的数量）。
6. 不写 `activity_events`；不写 `github_repos`（仓库改名由 0026 管）；不改变 `github_sync_repositories`；不调用 0026 的 `sync_selected_github_repos`。

说明：每个页面是一个 coverage scope（`github_prs:{repository_id}:page:{page}`，label `GitHub PR · {full_name} · 第 {page} 页`）。GitHub Source 的 `SourceView.scopes` 仍只保留 0026 的仓库 scope（不要改 `build_source_view` 的 scopes 语义、不破坏既有测试）；PR 覆盖历史显示在 PR 视图的 `latestSync.coverage` 与 PR 页面诊断中；`scope_confirmations` 会自动纳入 PR scope 确认，无副作用。`sync` 成功但部分页失败时 Source `latest_sync` 是这条 PR 记录（带 coverage），`result=PARTIAL`。

存储 helper：`github_pull_request_repository.rs` 提供（供协调器与视图用；名称可微调但保持清晰）：
```rust
pub struct GitHubPullRequestRecord { /* 所有列含 last_confirmed_sync_id */ }
pub struct GitHubPullRequestPageState { pub repository_id: String, pub page: u32, pub etag: Option<String>, pub pull_request_ids: Vec<String>, pub has_next: bool, pub last_confirmed_at: i64 }
pub struct GitHubPullRequestStore<'a> { .. }
impl GitHubPullRequestStore<'a> {
  pub fn new(pool: &'a SqlitePool) -> Self;
  pub async fn list_with_repository(&self) -> Result<Vec<(GitHubPullRequestRecord, String /*repository_full_name*/)>, sqlx::Error>; // join github_repos, 排序
  pub async fn get(&self, repository_id: &str, pull_request_id: &str) -> Result<Option<(GitHubPullRequestRecord, String)>, sqlx::Error>;
  pub async fn list_page_states(&self, repository_id: &str) -> Result<Vec<GitHubPullRequestPageState>, sqlx::Error>;
  pub async fn get_page_state(&self, repository_id: &str, page: u32) -> Result<Option<PageState>, sqlx::Error>;
  pub async fn apply_snapshot_page_in(conn: &mut SqliteConnection, sync_id: &str, repository_id: &str, page: u32, etag: Option<&str>, items: &[Snapshot], has_next: bool, now: i64) -> Result<(), sqlx::Error>;
  pub async fn confirm_page_in(conn, sync_id, repository_id, page, etag: Option<&str>, state: &PageState, now) -> Result<(), sqlx::Error>;
  pub async fn mark_missing_in(conn, repository_id, seen_ids: &HashSet<String>, now) -> Result<(), sqlx::Error>;
  pub async fn prune_pages_after_in(conn, repository_id, last_page: u32) -> ...
}
```
必须让所有 DB 写入走调用者的事务连接（`&mut SqliteConnection`），不要在 helper 内部 `pool.begin()`（0026 的教训）；视图读取可以用 pool。`SourceRepository` 添加 `pub async fn latest_sync_for_scope_prefix(&self, source_id: &str, scope_prefix: &str) -> Result<Option<SyncRecordView>, sqlx::Error>`：先 `SELECT r.id,... FROM source_sync_records r WHERE r.source_id=? AND EXISTS (SELECT 1 FROM source_sync_coverage c WHERE c.sync_id=r.id AND c.scope_key LIKE ? || '%') ORDER BY r.started_at DESC, r.rowid DESC LIMIT 1` 再取其 coverage（按 position），映射与 `list_history` 一致；`list_github_pull_requests` 用它以 `"github_prs:"` 取 `latest_sync`。`refreshed_in_latest = latest_sync.as_ref().map(|s| row.last_confirmed_sync_id.as_deref() == Some(s.id.as_str())).unwrap_or(false)`。`latest_sync` 的 coverage 全为该前缀（PR sync 记录只写 PR pages），无覆盖细节问题。`freshness = evaluate_freshness(now, Some(last_confirmed_at), GITHUB_TTL_MS)`。

## Task 1（后端）— 文件与测试

**文件（仅后端；不改前端/README/docs/tracker）：**
- Create `apps/desktop/src-tauri/migrations/0010_github_pull_requests.sql`
- Create `apps/desktop/src-tauri/src/github_pull_request_api.rs`
- Create `apps/desktop/src-tauri/src/github_pull_request_repository.rs`
- Create `apps/desktop/src-tauri/src/github_pull_request.rs`
- Modify `apps/desktop/src-tauri/src/source_repository.rs`（`latest_sync_for_scope_prefix`；必要时把 0026 共享 helper 的可见性调整）
- Modify `apps/desktop/src-tauri/src/github_repo_api.rs`（如需把 encode/timestamp/header 改 `pub(crate)`，不改行为）
- Modify `apps/desktop/src-tauri/src/commands.rs`、`lib.rs`（3 命令 + `pub mod github_pull_request; pub mod github_pull_request_api; pub mod github_pull_request_repository;` + invoke_handler 注册）
- Create `apps/desktop/src-tauri/tests/github_pull_requests.rs`
- Modify **所有** 既有 Rust 测试中受 0010 影响的迁移版本/迁移数量/迁移列表/表清单断言（`tests/database.rs`、`diagnostics.rs`、`projects.rs`、`project_path_lifecycle.rs`、`project_repo_associations.rs`、`tasks.rs`、`github_repos.rs`、`github_matching.rs` 等，先 `grep`：`migration_version, 9`、`migrations.len(), 9`、`vec![1, 2, 3, 4, 5, 6, 7, 8, 9]`、`"9"` context、`migrationVersion`、schema 表清单（`github_sync_repositories` 在断言中出现的行）。改成 10/加 10，并在表清单中按字母序加 `github_pull_request_pages`、`github_pull_requests`；更新相关 message 文案。`database.rs` 逐条迁移断言加第 9 项 version 10 success。不要删除有意义的断言。

后端测试 `tests/github_pull_requests.rs`（真实临时 SQLite + 内存凭据/连接 fixture；fake `GitHubPullRequestApi` 记录调用并发响应；无真实网络；可参考 0026 的 `tests/github_repos.rs`/`tests/github_matching.rs` helper，写最小独立 helper 即可）至少覆盖：
1. `only_selected_repos_are_synced_and_first_page_saves_real_fields`：选 2 个仓库 seeded（github_repos + active selection），未选中的仓库不调用；返回 200 一页含多条 PR（合并/关闭/打开、author、draft、时间），断言 github_pull_requests 字段、state 映射、PK 复合、number、html_url、first_seen/last_synced/last_confirmed、缺失可选字段为 NULL；page state etag/members/has_next 正确；coverage 页 scope key/label；SyncResult SUCCEEDED、SourceHealth AVAILABLE、ActivityEvent 计数 0；未选中仓库无 PR 行。
2. `pagination_collects_all_pages_and_counter_handles_empty_state`：3 页（第 3 页空/最后 has_next false）；验证发给 fake 的 page 顺序 1,2,3 与 etag（首轮 None），coverage 3 个按序、所有 PR 保存；再次同步所有页 304（fake 验证传入了对应 stored etag），结果 SUCCEEDED、snapshots 不变（仅 last_confirmed_at 前进、last_synced_at 不变）、`refreshedInLatest=true`、ActivityEvent 0；空仓库（200 [] has_next false）得 SUCCEEDED 单 coverage、无行。
3. `http_client_is_get_only_conditional_and_maps_statuses`（loopback mock server，可拆 2-3 tests）：请求只能 GET `/repos/acme/alpha/pulls`，query `state=all&per_page=100&page=2&sort=created&direction=asc`；Bearer、Accept、User-Agent、If-None-Match；200 解析 id/number/title/state/merged_at 推导 MERGED、author nullable、draft nullable、时间→Unix ms；Link rel="next" → has_next true；无 Link 且 <100 → false；304 not_modified + etag；401/403(rate vs permission)/404/429(Retry-After)/500 分类与 retry_after_seconds；请求/错误绝无 token 泄漏。
4. `partial_page_failure_keeps_old_snapshot_etag_and_confirmation`：初始 2 页成功；改标题/状态 并让第 1 页 200、第 2 页 Server 500（policy max_attempts=1 或 2 断言重试）；result PARTIAL，page1 coverage refreshed true confirmedAt=now2，page2 failed reason `github-server-error`；page1 行更新（last_synced_at=now2,last_confirmed_at=now2,refreshedInLatest=true），page2 行旧快照/旧 last_synced_at/旧 last_confirmed_at/refreshedInLatest=false 保留；page 2 state etag/members/last_confirmed 未推进；完整成功前不标 missing；下一次只失败 Page2 成功 → page2 更新/确认、恢复 SUCCEEDED，行数/ID 不重复。
5. `failed_or_limited_first_page_preserves_history_and_health_rules`：全部失败（404 或 403 permission）→ FAILED 且 error 取 reason，SourceHealth 不被失败改写（seed UNKNOWN/AVAILABLE 断言不变），连接仍 CONNECTED；PR 行（旧）保留、page state 不变、`missing_at` 不变；TTL 内 freshness 仍由旧 last_confirmed 决定，now 超过 TTL → STALE。403 非限流只影响该仓库继续下一个仓库的 page1（fake 调用次数）。
6. `rate_limit_stops_batch_and_reports_retry_hint`：两仓库；repo A page1 200，page2 429 Retry-After 120 → page1 保存，page2 failed `github-rate-limited` message 含 120，repo A 不重试 page2；repo B page1 failed 同类同 hint 且不请求；401/REAUTH 不出现；连接仍 CONNECTED；结果 PARTIAL；后续再同步（now2）A page1 304/page2 200、B page1 200 恢复成功。
7. `unauthorized_stops_batch_keeps_auth_authoritative`：A page1 200（已有 PR），B page1 401（或 A page2 401，覆盖两类）→ `handle_api_unauthorized` 状态：连接 REAUTH_REQUIRED、SourceHealth PERMISSION_DENIED + reason `github-authorization-revoked`，无后续请求（包括 B 之后 repos）；coverage A page1 refreshed、当前失败页 failed revoked、后续 repos page1 failed revoked；批记录已提交（PARTIAL/视情况），绝不 afterwards 写 AVAILABLE；返回 Err code `github-authorization-revoked`；已成功页数据保留。401 首次请求也要处理。
8. `bounded_retries_for_transient_errors_only`：Server 两次然后失败（max_attempts=2, backoff 0）→ 调用恰 2；Network 同；第二次成功只保存一次成功；RateLimited/PermissionDenied/Protocol/Unauthorized 不重试（调用 1 次）；max_attempts=0 也至少尝试 1 次。
9. `pagination_limit_marks_uncovered_without_false_complete`：policy max_pages=1，fake 返回 has_next true → page1 已确认/保存，coverage 额外 page2 failed `github-pr-pagination-limit`，result PARTIAL，未 mark missing（旧 PR 行即使未被列出也不设 missing_at）、旧 page2 游标不删；TTL 规则不变。
10. `missing_rows_are_retained_marked_and_can_return`：首轮 page 有 PR A/B；第二轮完整成功列表只剩 A → B 的 `missing_at=now2`（last_confirmed_at 仍 old、快照保留、`get` 仍可读取返回 missingAt，列表仍包含并带标记），A 正常；第三轮（部分失败）B 保持 missing；第四轮 B 回来 → 行不新增、missing_at 清空、快照更新；`page` 游标裁剪（若页数减少，旧 page state 被删；有 old page > last 的行不误删）。`304` 不会清 missing_at。
11. `same_pr_number_in_two_repositories_is_not_collapsed_and_pr_not_issue`：两个 repo 各 number=7、不同外部 PR id（或同 number 两行）→ 两行都保存；PK/UNIQUE 断言；`get` 以 (repoId, pullRequestId) 精确取；仓库改名（github_repos.full_name 更新）后列表 repositoryFullName 显示新名；不存在组合 → `github-pull-request-not-found`；无 `/issues` 等调用（fake 只实现 pulls）。可以补：ActivityEvent 仍为 0。
12. `batch_transaction_rolls_back_everything_on_coverage_failure`：构造 trigger 让 `source_sync_coverage` 对第二条 coverage insert 失败（或唯一约束/触发器 `RAISE(ABORT)`），同步返回 Err；断言 github_pull_requests 快照/新行、page states/etag/last_confirmed、source_sync_records/coverage 计数、SourceHealth 全部回滚到同步前；移除 trigger 后重试成功。至少覆盖一个 200 页 + 一个 304 确认（先成功一次、改标题/确认后注入失败）或两页。验证单个事务（不要 helper 内部自行 commit）。
13. `view_freshness_paths_and_pr_latest_sync_isolation`：`list` 排序、freshness FRESH/STALE/UNVERIFIED（用一个 last_confirmed_at 超过 TTL 的旧行/合理 now）、`refreshedInLatest` true/false/无 PR sync record false；插入/真实执行一条后续 GitHub repo/auth sync record（例如直接用 `SourceRepository::insert_sync` 写 repo scope 记录、同 now）后 `list_github_pull_requests().latest_sync` 仍是 PR 记录（scope 前缀查询/rowid 顺序）；`get_github_pull_request` 精确和 not found；序列化 camelCase（`repositoryFullName`、`pullRequestId`、`refreshedInLatest`、`latestSync`、`refreshedPages` 等，若成本低）。
14. Schema/migration：`health.migration_version=10`、`migrations.len()=10`、versions 1..10；schema list 含 `github_pull_request_pages`、`github_pull_requests` 且无 Review/Branch 新表（由既有列表测试更新体现）；所有现有 Rust 测试通过。

验证命令：`$env:CARGO_TARGET_DIR='C:/Users/asd11/AppData/Local/Temp/devdesk-0024-target'`；`cargo fmt --manifest-path <wt>/apps/desktop/src-tauri/Cargo.toml`；`cargo test --manifest-path ... --test github_pull_requests -j 4`；全量 `cargo test --manifest-path ... -j 4`（cmd 重定向 C 盘日志）；`cargo clippy --manifest-path ... --all-targets`（若可行）。TDD 先 red 后 green（报告记录）。完成后只 `git add` 自己后端文件并提交（不要 add -A，不要包含前端并发修改、docs、.sdd、看板）。

## Task 2（前端）— 文件与测试

**文件（仅 `apps/desktop/src/**`；不改 Rust/docs/README/tracker）：**
- Modify `apps/desktop/src/api.ts`（上述 types + 3 个 DesktopApi/tauriApi 方法）
- Create `apps/desktop/src/pages/GitHubPullRequestsPage.tsx`
- Create `apps/desktop/src/pages/GitHubPullRequestDetailPage.tsx`
- 可选 Create `apps/desktop/src/pages/useGithubPullRequests.ts`（加载/同步状态＋generation 守卫；或写在 page 内）
- Modify `apps/desktop/src/App.tsx`（加上述两条 route；保留现有 `/github` 与 `/github/:repositoryId` 路由；route 顺序让 `/github/pull-requests` 命中 PR 页而不是被 `/github/:repositoryId` 捕获——React Router v7 会按静态段优先，但请用测试确认）
- Modify `apps/desktop/src/pages/GitHubPage.tsx`（header actions 加链接 `<Link className="ui-link-button" to="/github/pull-requests">查看 Pull Requests</Link>`，保留现有同步/诊断/仓库列表行为与测试；可在合适位置也加一句说明）
- Modify `apps/desktop/src/pages/GitHubRepoDetailPage.tsx`（可选：加“查看 Pull Requests”链接到列表页；若加，尽量不破坏现有测试）
- Modify `apps/desktop/src/styles.css`（PR 页面/卡片样式，复用 tokens、`Button/StatusBadge/StatePanel/ui.tsx`、`sourceFormat.ts`、`projectFormat.ts`，响应式、focus-visible、不做新设计变量/远程资源）
- Create `apps/desktop/src/GitHubPullRequests.test.tsx`
- Modify **所有** 现有完整 `DesktopApi` fixture（grep `syncGithubRepos:` / `clearGitHubCredentials:` / `removeProjectRepo:` in `apps/desktop/src/**/*.test.tsx`，含 `GitHubRepoMatching.test.tsx`、`GitHubRepos.test.tsx` 等）添加 `listGithubPullRequests: vi.fn()`（默认 resolved `{ pullRequests: [], latestSync: null }`）、`getGithubPullRequest: vi.fn()`、`syncGithubPullRequests: vi.fn()` 默认；不要弱化旧测试。可能也有局部 `as unknown as DesktopApi` fake 不要求补全，但 build 时 TS 必须通过。

UI 行为：
- **`GitHubPullRequestsPage`（`/github/pull-requests`）**：挂载并发 `api.listGithubPullRequests()` + `api.listSources()`（`allSettled`）；初始 loading `StatePanel kind="loading"`；`listGithubPullRequests` 拒绝 → error StatePanel + 真实 message + 重试按钮；`listSources` 拒绝 → 保留列表/最新 PR sync 诊断并显示单独 `role=alert` 提示来源状态无法读取（不伪造健康）；source 不存在时显示诚实提示“GitHub 来源尚未初始化或尚未连接，请先到 Settings → GitHub 连接并选择仓库”。从 sources 找 id `github`。PageHeader 可访问，标题 `Pull Requests` / eyebrow `CONNECTIONS / GITHUB / PULL REQUESTS`；动作有 `同步 Pull Requests` 按钮（busy/loading 禁用，文本“正在同步…”）。
  - 诊断区：用 **`view.latestSync`**（PR 同步记录）展示最近 PR 同步结果（raw + `SOURCE_SYNC_LABEL` 中文）、`startedAt/finishedAt`、error；列出 `latestSync.coverage` 中 `refreshed=false` 的 gap（scopeLabel、reason.message、reason.code）和总页数/已覆盖数；没有 PR 同步记录 → “尚无 Pull Request 同步记录。”；`latestSync.coverage.length===0` 不冒充无缺口（虽然 PR 记录总有 coverage；防御式文案）。GitHub Source 健康（source.health.status + 中文 + reason；`source.enabled===false` 提示停用；无 source 不显示伪造 health）、source freshness/lastSuccessAt 可显示但不要和 PR 的 `latestSync` 混淆；显示内部 TTL（`formatSourceTtl(source.ttlMs)`）或说明。loading/error 时不要显示未匹配结论式的虚假状态。
  - 列表：只来自 `view.pullRequests`。空态：`StatePanel kind="empty"` 标题“还没有同步的 Pull Request”，说明到 Settings 选择仓库并点同步，不显示虚构数字（若已有失败 latestSync 仍显示诊断区）。有数据时按视图顺序列出，每项 `<article>`/`li` key `${repositoryId}:${pullRequestId}`：标题、`#number`、`repositoryFullName`、state 徽章（OPEN→`开放`，CLOSED→`已关闭`，MERGED→`已合并`，并显示原始枚举或清晰状态文字；不只靠颜色）、`authorLogin ?? '未知作者'`（不编造）、draft 若 true 显示“草稿”（null 不显示或“草稿：未提供”）、`freshness` 原始+中文、`lastConfirmedAt` 用 `<time dateTime={isoDateTime(...)}>` 本地显示、`sourceUpdatedAt`/`mergedAt` 如有可显示；`missingAt !== null` 显示 `当前 GitHub 列表未返回 · 历史保留`（不清除行）；`view.latestSync` 存在且 `!refreshedInLatest` 显示 `最近一次同步未覆盖` 标记（即使缺失也说明）；详情 `<Link to={`/github/pull-requests/${repositoryId}/${pullRequestId}`}>查看 Pull Request 详情</Link>`（aria-label 可含标题/编号）。外部 `htmlUrl` 可给 `<a target="_blank" rel="noreferrer">` 仅链接（非 GitHub mutation），但不强制。
  - 同步动作：`api.syncGithubPullRequests()`；成功用 `outcome.view` 与 `outcome.source` 更新页面（并更新 sources 中 github 的 source 或直接使用 outcome.source）；提示例如 `已刷新 ${refreshedPages} 页 Pull Requests${failedPages>0 ? `，${failedPages} 页未覆盖` : ''}。`（`role=status` / `form-message is-saved`）；若返回 ProjectError（`github-authorization-revoked` / `github-no-active-repositories` / auth refresh failure 等）显示 `role=alert` 真实 `errorMessage`，保留旧数据，并做一次有界 `listGithubPullRequests()` + `listSources()` 刷新（不循环重试）。busy 锁防重复点击；旧请求响应不得覆盖新 sync 结果（用 generation/mounted 或等价的简化 guard，至少覆盖“初始 list 未完成时 sync 完成/错误 reload”的乱序）。不要自动定时同步/网络访问。
- **`GitHubPullRequestDetailPage`（`/github/pull-requests/:repositoryId/:pullRequestId`）**：`useParams` 取两参数（decode 由 router）；`api.getGithubPullRequest(repoId, prId)` + `api.listSources()` 并发；loading/error/retry（`StatePanel`）；not found error message 直接显示；参数变化旧请求结果不得串页（generation/requestId 守卫），卸载清理。展示所有字段并清楚标注：repositoryFullName（可链接 `/github/:repositoryId`）、repositoryId、pullRequestId（稳定身份：`GitHub Pull Request ID`）、number（仅仓库内编号）、title、state 原始+中文、htmlUrl（外部链接，文本 URL）、authorLogin（null→`未提供`/`未知作者`）、draft（null→`未提供`）、sourceCreatedAt/sourceUpdatedAt（明确 `来源更新时间（元数据，不是事件时间）`）/mergedAt/closedAt（null→`未提供`，不编造）、firstSeenAt、lastSyncedAt、lastConfirmedAt、freshness 原始+中文、`refreshedInLatest` 显示“最近一次 PR 同步：已确认 / 未覆盖”（`latest_sync` 如有可显示 PR 同步诊断：result、gaps；也可用 listGithubPullRequests 获取 latestSync，但至少展示 refreshedInLatest 与源/确认信息）、missingAt 非空显示“当前 GitHub 列表未返回该 PR · 历史快照保留”；GitHub Source 健康/已同步来源可显示但失败不伪造 fresh；返回列表链接。无任何写按钮/评论/修改/合并/Review 链接；`updated_at` 只作元数据，不显示为事件时间；无 token。
- **路由与导航**：`App.tsx` 添加两条 `<Route path="github/pull-requests" ...>`、`<Route path="github/pull-requests/:repositoryId/:pullRequestId" ...>`；`/github`、`/github/:repositoryId` 保持工作（`/github/pull-requests` 必须命中 PR 列表而非被 repo detail 捕获；用 MemoryRouter/ApplicationRoutes 测试）。导航 active 现有 AppShell 以 `/github` 前缀即覆盖 PR 子路由；若实现方式依赖精确 path，确保 PR 详情/列表时 GitHub nav 仍 active。不要新增顶层导航项（保持 GitHub 入口）。
- **测试 `GitHubPullRequests.test.tsx`**（MemoryRouter/ApplicationRoutes + mock DesktopApi；参考 GitHubRepoMatching.test.tsx / GitHubRepos.test.tsx；可用 helper makePr/makeView/makeSource）：
  1. loading first then list with real fields: state badges OPEN/CLOSED/MERGED + Chinese, numbers, repo name, author, draft, freshness, lastConfirmedAt `<time dateTime>`, link to detail route; no mutation buttons (comments/merge/review absent).
  2. empty state honest + Settings route hint; no fake stats.
  3. list error → `role=alert` real message + retry → success; sources error keeps list + inline alert; source missing shows honest notice.
  4. partial/latestSync diagnostics: PARTIAL/FAILED result + gap scopeLabel/message/code, lastSuccess / health / freshness separate; a PR `refreshedInLatest=false` shows `最近一次同步未覆盖`, missing PR shows history-retained marker; `refreshedInLatest=true` no gap badge.
  5. sync busy disable, success applies outcome view/source + notice counts (0 failed vs some failed); sync error shows alert, keeps old list, triggers one bounded reload and not loops (assert calls); race: pending initial load resolving after sync result does not overwrite (deferred test) if hook guard implemented.
  6. detail loading → real fields: all IDs, title, author null→未提供, draft null→未提供, branch/future fields not shown, sourceUpdatedAt label says metadata / not event time, times `<time>`, missingAt marker, refreshedInLatest false note, GitHub link href; back link; no mutation controls.
  7. detail error/not-found/retry and route id change stale response ignored (deferred test); source error still shows detail.
  8. routes: `/github/pull-requests` shows PR page not repo detail; `/github/pull-requests/42/9001` detail; GitHubPage has `查看 Pull Requests` link navigating/visiting; nav GitHub active on PR pages (if AppShell route tested).
- Run `pnpm --dir <wt>/apps/desktop test` full and `pnpm --dir <wt>/apps/desktop build`; fix all TS/test failures/warnings/noise, don't weaken existing tests. TDD red first where practical.

## Task 3（controller）：文档、整合、验收

- controller 写 `docs/design/github-pull-request-sync-0028.md`（数据模型两张表、复合身份、PR vs Issue 分表/本任务只走 pulls、分页/ETag/游标/事务、status mapping、错误/clamp、PR TTL、页面/路由/诊断），更新 `README.md` 设计文档导航、`GITHUB_INTEGRATION.md` §3/§6/§7/§9 适当加 0028 实现段（说明 0028 不写 ActivityEvent，语义时间活动由 0030）、`DATA_MODEL.md` 加 0028 实现段（§2.8 下）。
- 独立 reviewer subagent 按计划审查后端/前端任务 diff，Critical/Important 修复并重审；最后全分支 review（含与 main 0009 并发合并）。
- 合并前在 feature merge main（若有并发提交），解决冲突重跑全量 Rust 测试、fmt check、前端 test/build；`git merge --no-ff feature/M3/0028-github-pull-request-sync`；用 main 看板 API 按真实证据逐项勾 0028 的 7 条并 complete；**绝不 push main**。
