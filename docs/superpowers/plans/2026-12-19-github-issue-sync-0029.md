# GitHubIssue 只读同步实施计划（0029）

**Goal:** 只对 0025 选中且可调度的仓库，通过只读 GitHub REST `GET /repos/{owner}/{name}/issues` 分页同步 Issue 快照到 GitHub 页面列表与详情；以（仓库外部 ID，Issue 外部 ID）为稳定身份；分页级 ETag／304 作增量；每页一个 coverage scope，部分页失败不覆盖旧快照且未覆盖对象保留旧确认时间；**明确过滤 issues 端点返回的 Pull Request（`pull_request` 字段）不写入 Issue 表**；不生成 ActivityEvent（0030 负责）；不采集 Review、远端 Branch，不提供任何 GitHub 写入口。

**Architecture:** 与 0028（已合入的 `github_pull_request*.rs`、`GitHubPullRequest*.tsx`）同构但不共享数据表／scope：新迁移 `0011_github_issues.sql` 新增 `github_issues` 与 `github_issue_pages`；`github_issue_api.rs` 是 GET-only Issue 列表客户端（独立 trait `GitHubIssueApi`；解析响应时跳过带非空 `pull_request` 的项）；`github_issue_repository.rs` 负责快照／分页游标／查询（事务内 helper 使用调用者 `&mut SqliteConnection`）；`github_issue.rs` 是同步协调器与视图 DTO。先只读取数全部页面（ETag、有限重试），再在同一个 SQLite 事务中提交所有成功页快照／确认／游标、missing 标记、一条 GitHub Source SyncRecord 与 Issue 页 coverage、SourceHealth。前端在唯一 AppShell 下新增 `/github/issues` 与 `/github/issues/:repositoryId/:issueId` 真实页面，并从 GitHub 页链接进入。

**Tech Stack:** Rust 2021、SQLx SQLite、reqwest、serde、async-trait；Tauri 2；React 19 + TypeScript + Vitest + Testing Library。

## Global Constraints

- 仅同步 `github_sync::active_sync_repositories(database, now)` 当前返回的显式选中且可调度的仓库的 Issue；未选中／停用／未连接不请求、不写。只调用 `GET /repos/{owner}/{name}/issues`（`state=all&per_page=100&page=N&sort=created&direction=asc`），无任何 GitHub mutation API（创建、编辑、关闭、评论、标签、指派人、触发 Workflow 等均无入口）；不调用 `/issues/{number}` 详情、`/pulls` 或 issue comments 端点。全部只读。
- **PR 过滤是核心验收项：** GitHub issues list 端点会同时返回 Pull Request。解析每一项时：若 JSON 含非空 `pull_request` 字段（对象）→ 该项是 PR，必须**跳过**：不得进入 `GitHubIssueSnapshot.items`、不得写入 `github_issues`，也不得更新／删除已有 `github_pull_requests`。`pull_request` 缺失或为 null 才当作 Issue。页面即使全部是 PR，也仍是成功的空 Issue 页（coverage refreshed=true）。PR 对应的 `github_pull_requests` 行由 0028 管理，本任务不读写该表。Issue 与 PR 分表；绝不把 PR 行写入 Issue 列表。
- Issue 身份 = `(github_issues.repository_id, issue_id)` 复合主键；`repository_id` 是 GitHub 外部 Repository ID，`issue_id` 是 GitHub 外部 Issue `id` 的十进制 TEXT；`number` 仅在仓库内唯一（`UNIQUE(repository_id, number)`），不是跨仓库身份。同 number 不同仓库是不同行。
- 保存必要真实只读字段：仓库、number、外部 issue id、标题、状态（`OPEN`/`CLOSED`）、html_url、author login、source_created_at/source_updated_at/closed_at（来源 ISO-8601 → UTC ms，可空）。缺失可选字段保持 NULL，不编造；不保存 body／labels／assignees／milestone／comments／state_reason／Review／Branch／PR 审查信息（不在本切片最小范围）。`updated_at` 只作来源元数据，不当作事件时间；本任务**不写 ActivityEvent**（首次导入只建基线；0030 实现语义时间活动）。
- 所有写在同一事务：成功页快照 upsert、分页游标/ETag/成员更新、304 确认、missing 标记/prune、SyncRecord+全部 coverage、SourceHealth；任何一步失败全部回滚，游标不推进。失败/部分失败不覆盖旧快照、不推进失败页 ETag 或确认时间；未确认 Issue 保留旧 `last_confirmed_at` 并在视图 `refreshedInLatest=false`。
- 沿用 0028 已验证的严格规则：304 只确认既有成员（不覆盖快照、不推进 last_synced、不清 missing）；304 无游标 `github-issue-cursor-missing`；`max_pages` 上限 `github-pr...`→本任务 `github-issue-pagination-limit`；401 清凭据+REAUTH_REQUIRED+PERMISSION_DENIED 停批，绝不事后写 AVAILABLE；429／限流带 retry-after 停止整批并填充剩余仓库 page1 failed；403 非限流／404／Network／Server／Protocol 只影响当前仓库并继续下一仓库；Network/Server 才有界重试（总尝试 `max_attempts.max(1)`，仅重试之间 sleep `retry_backoff_ms`）；404/失败不删历史。不要从 0028 复制 PR 专属字段（draft、merged_at、MERGED）。
- 不新增 Review／Branch／PR 表；不改 0028 的 PR 表/schema/行为（不改 `github_pull_request*` 模块，除非仅抽取无行为变化的共享私有 helper 且需谨慎）。不新增依赖（沿用现有 reqwest/time/serde）。不提交真实 token；错误为固定中文且不含 token／响应体／本地路径。不修改已发布 migration 0001–0010。
- 新迁移是 **0011**；现有 Rust 测试中迁移版本／数量／列表／表清单断言全部更新到 11（见 Task 1 末尾）。不推送 main；实现提交到 `feature/M3/0029-github-issue-sync`；不提交 `.sdd/` 报告与临时文件。
- TTL 沿用 `sources::GITHUB_TTL_MS`（暂定 15 分钟；0034 校准）与 `evaluate_freshness(now, Some(last_confirmed_at), GITHUB_TTL_MS)`；失败不立即把 TTL 内数据变 STALE。

## 接口契约（后端 ↔ 前端必须一致）

新增 `apps/desktop/src-tauri/src/github_issue.rs` 公共项：

```rust
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum GitHubIssueState { Open, Closed }

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubIssueView {
    pub repository_id: String,
    pub repository_full_name: String, // 当前 github_repos.full_name（改名/转移后显示新名）
    pub issue_id: String,             // GitHub 外部 Issue ID 十进制 TEXT（不是 number）
    pub number: i64,
    pub title: String,
    pub state: GitHubIssueState,
    pub html_url: String,
    pub author_login: Option<String>,
    pub source_created_at: Option<i64>,
    pub source_updated_at: Option<i64>,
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
pub struct GitHubIssuesView {
    pub issues: Vec<GitHubIssueView>,
    /// 最近一条带 Issue coverage scope（精确前缀 github_issues:）的 GitHub Source SyncRecord；
    /// 不受其后的 repo/PR/auth-only sync 记录影响；无 Issue 同步历史时为 None。
    pub latest_sync: Option<crate::sources::SyncRecordView>,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubIssueSyncOutcome {
    pub source: crate::sources::SourceView,
    pub view: GitHubIssuesView,
    pub refreshed_pages: usize,
    pub failed_pages: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitHubIssueSyncPolicy {
    pub max_attempts: u32,     // 含首次的总次数；默认 2
    pub retry_backoff_ms: u64, // 默认 300；测试传 0
    pub max_pages: u32,        // 每仓库单次最多请求页数；默认 50
}
impl Default for GitHubIssueSyncPolicy { /* 2, 300, 50 */ }

pub fn issue_page_scope_key(repository_id: &str, page: u32) -> String; // "github_issues:{repository_id}:page:{page}"
pub fn issue_page_scope_label(full_name: &str, page: u32) -> String;   // "GitHub Issue · {full_name} · 第 {page} 页"

pub async fn list_github_issues(database: &Database, now: i64) -> Result<GitHubIssuesView, ProjectError>;
pub async fn get_github_issue(database: &Database, repository_id: &str, issue_id: &str, now: i64) -> Result<GitHubIssueView, ProjectError>; // 不存在 → ProjectError code "github-issue-not-found", message "找不到这个已同步的 GitHub Issue。"
pub async fn sync_selected_github_issues(
    database: &Database,
    auth: &GitHubAuthService<'_>,
    api: &dyn GitHubIssueApi,
    now: i64,
    policy: &GitHubIssueSyncPolicy,
) -> Result<GitHubIssueSyncOutcome, ProjectError>;
```

Tauri commands（`commands.rs`，`lib.rs` 注册；`state.database().map_err(...)` + `application::unix_time_ms()`；结构参照 0028 PR 三个命令）：
- `list_github_issues(state) -> Result<GitHubIssuesView, ProjectError>`，前端 `listGithubIssues(): Promise<GitHubIssuesView>`，invoke `list_github_issues` 无参数。
- `get_github_issue(repository_id: String, issue_id: String, state) -> Result<GitHubIssueView, ProjectError>`，前端 `getGithubIssue(repositoryId: string, issueId: string): Promise<GitHubIssue>`，invoke `get_github_issue` args `{ repositoryId, issueId }`。
- `sync_github_issues(state) -> Result<GitHubIssueSyncOutcome, ProjectError>`：构造 `OsCredentialStore`、`HttpGitHubTransport`、`HttpGitHubIssueApi`、`GitHubAuthService` 后调用协调器；前端 `syncGithubIssues(): Promise<GitHubIssueSyncOutcome>`。

`api.ts` 类型：`GitHubIssueState = 'OPEN' | 'CLOSED'`；`GitHubIssue`（对应 Rust View 全字段 camelCase；可空字段 `| null`；`freshness: DataFreshness`；`refreshedInLatest: boolean`）；`GitHubIssuesView { issues: GitHubIssue[]; latestSync: SourceSyncRecord | null }`；`GitHubIssueSyncOutcome { source: Source; view: GitHubIssuesView; refreshedPages: number; failedPages: number }`。

## 迁移 `0011_github_issues.sql`

```sql
CREATE TABLE github_issues (
    repository_id TEXT NOT NULL REFERENCES github_repos(repository_id) ON DELETE RESTRICT,
    issue_id TEXT NOT NULL,
    number INTEGER NOT NULL CHECK (number > 0),
    title TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('OPEN','CLOSED')),
    html_url TEXT NOT NULL,
    author_login TEXT,
    source_created_at INTEGER,
    source_updated_at INTEGER,
    closed_at INTEGER,
    first_seen_at INTEGER NOT NULL,
    last_synced_at INTEGER NOT NULL,
    last_confirmed_at INTEGER NOT NULL,
    last_confirmed_sync_id TEXT,
    missing_at INTEGER,
    PRIMARY KEY (repository_id, issue_id),
    UNIQUE (repository_id, number)
);
CREATE INDEX idx_github_issues_order ON github_issues(repository_id, number);
CREATE INDEX idx_github_issues_updated ON github_issues(repository_id, source_updated_at DESC, number DESC);

CREATE TABLE github_issue_pages (
    repository_id TEXT NOT NULL REFERENCES github_repos(repository_id) ON DELETE RESTRICT,
    page INTEGER NOT NULL CHECK (page >= 1),
    etag TEXT,
    issue_ids TEXT NOT NULL,   -- JSON array（TEXT）该页最近一次 200 返回且过滤掉 PR 后的 issue_id 列表；304 沿用
    has_next INTEGER NOT NULL CHECK (has_next IN (0,1)),
    last_confirmed_at INTEGER NOT NULL,
    PRIMARY KEY (repository_id, page)
);
```
迁移注释说明：Issue 与 PR 分表，PR 项不进此表；`number` 仓库内唯一；`last_confirmed_sync_id`/`missing_at` 语义同 0028；`issue_ids` membership 只含 Issue（PR 不占成员）。不要外键指向 `github_sync_repositories`；不建 Review/Branch 表。

## 只读 API 客户端 `github_issue_api.rs`

```rust
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GitHubIssueFetchErrorKind { Unauthorized, PermissionDenied, RateLimited, NotFound, Network, Server, Protocol }
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitHubIssueFetchError { pub kind: GitHubIssueFetchErrorKind, pub retry_after_seconds: Option<u64> }
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitHubIssueSnapshot {
    pub issue_id: String, pub number: i64, pub title: String,
    pub state: GitHubIssueState, pub html_url: String,
    pub author_login: Option<String>,
    pub source_created_at: Option<i64>, pub source_updated_at: Option<i64>, pub closed_at: Option<i64>,
}
#[derive(Debug, Clone)]
pub struct GitHubIssuePageFetch { pub not_modified: bool, pub etag: Option<String>, pub items: Vec<GitHubIssueSnapshot>, pub has_next: bool }

#[async_trait]
pub trait GitHubIssueApi: Send + Sync {
    async fn list_issues(&self, access_token: &str, owner: &str, name: &str, page: u32, etag: Option<&str>)
        -> Result<GitHubIssuePageFetch, GitHubIssueFetchError>;
}
pub struct HttpGitHubIssueApi; // new() -> Result<Self, ProjectError>; with_base(impl Into<String>) -> Result<Self, ProjectError>（可参照 0028 的 HttpGitHubPullRequestApi）
```
- 仅 GET `{base}/repos/{encoded owner}/{encoded name}/issues?state=all&per_page=100&page={page}&sort=created&direction=asc`；Bearer token 仅 Authorization header；`Accept: application/vnd.github+json`；User-Agent `DevDesk/{version}`；15s 超时；有 etag 时带 `If-None-Match`。
- 200 JSON 数组：每个原始项先检查 `pull_request` 字段：**存在且非 null → 是 PR，跳过该项（不解析、不进入 items，不视为错误）**；缺失／null → 按 Issue 解析。Issue：`id`（正 i64 → 十进制 TEXT），`number`（正 i64），`title`（非空），`state`（`open`/`closed` 大小写不敏感，其他 → Protocol），`html_url`（非空），`user.login`（缺失/null → None），`created_at`/`updated_at`/`closed_at` 可选 ISO-8601 → UTC ms（非法 → Protocol；缺失/null → None）。`body`、`labels`、`assignees`、`milestone`、`comments`、`state_reason`、`pull_request` 等不入库。忽略未知字段。
- `has_next`：`Link` 响应头存在 `rel="next"` 为 true；无 Link 但**过滤后** items 长度 ≥100? 原响应项数量是 100（含 PR）时仍可能有下一页；建议用原始数组长度 ≥100 判断（而非过滤后长度），或只看 Link 头（GitHub 一定给 Link）；实现可记录原始项数。测试覆盖含 PR 的满页。保守规则：Link 头 `rel="next"` 为 true → true；Link 头缺失且原始数组长度 ≥100 → true；否则 false。304 → `not_modified=true, items=[], etag`。
- 状态映射同 0028：401 Unauthorized；403 且 `x-ratelimit-remaining=="0"` 或有 `retry-after` → RateLimited 否则 PermissionDenied；404 NotFound；429 RateLimited；5xx Server；网络/超时 Network；其他状态/解析/字段失败 Protocol。`retry-after` 整数秒解析。错误只含 kind/retry_after，不含 token／响应体／真实路径。304 不解析 body。
- 可复用 0028 的 `pub(crate)` helper（encode_path_segment、parse_github_timestamp、header 读取等），但不得改变 0028 的公共类型或行为。

## 同步协调器（`github_issue.rs`）——严格镜像 0028 的已验证语义，替换为 Issue

复制 0028 `github_pull_request.rs` 的结构（`PlannedPageWrite`、`CompletedRepository`、`fetch_with_bounded_retries` 等）并逐项改为 Issue；**不要**引入 PR 专用字段，也不要修改 PR 模块。逐条要求：
1. `selected = github_sync::active_sync_repositories(db, now)`；空 → `Err(ProjectError::new("github-no-active-repositories", "没有可同步的 GitHub 仓库：请先在 Settings 选择仓库，并确认 GitHub 已连接且来源已启用。"))`，不写 SyncRecord、不调用 API。
2. `access_token = auth.ensure_access_token(now).await?` 只一次。
3. 逐仓库逐页只读预取（page 从 1）：读 `github_issue_pages` state 的 etag/has_next/membership → `api.list_issues(&token, owner, name, page, etag)`；仅 Network/Server 按 `max_attempts.max(1)` 重试，重试之间 sleep `retry_backoff_ms`（最后一次失败后不 sleep）；其他不重试。
   - 200：计划该页 Issue 快照 upsert（`items` 已是过滤 PR 后的 Issue）、page state etag/membership=items 的 `issue_id` JSON 数组/has_next/last_confirmed_at=now；该页 coverage `refreshed=true, confirmed_at=Some(now)`；该页 item Issue `last_synced_at=last_confirmed_at=now`、`last_confirmed_sync_id=sync_id`、`missing_at=NULL`。若 `has_next` 且 `page >= max_pages.max(1)` → 追加 page+1 failed coverage，code `github-issue-pagination-limit`，message `已达到单次同步的分页上限（最多 {max_pages} 页），仍有后续 Issue 未覆盖。`，仓库不完整（不标 missing、不删旧游标）；否则 has_next 继续下一页；has_next=false 仓库完整成功 `last_page=page`。
   - 304：无 stored state → failed coverage 该页 `github-issue-cursor-missing`（`GitHub 返回内容未变化，但本地没有这一页的游标；本次未确认该页。`），停止此仓库；有 state → 计划确认：page state etag=COALESCE(response etag, stored etag)、last_confirmed_at=now；membership 中各现存 Issue `last_confirmed_at=now, last_confirmed_sync_id=sync_id`（不覆盖快照、不推进 last_synced_at、不清 missing_at）；coverage 该页 refreshed=true；has_next=stored.has_next；若仍有 next 且已到 max_pages → 追加 max_pages+1 failed `github-issue-pagination-limit`；否则继续或完整成功。
   - 401：`auth.handle_api_unauthorized(now).await?`；当前页 failed coverage `github-authorization-revoked`（当前仓库先前成功页仍写入）；其后剩余 selected 仓库各追加 page1 failed 同 reason；停止所有请求；事务提交批后返回 `Err(ProjectError::new("github-authorization-revoked", "GitHub 授权已失效或已被撤销，请重新连接 GitHub 后再同步。"))`；绝不事后写 AVAILABLE（health 保持 PERMISSION_DENIED）。
   - RateLimited：当前页 failed `github-rate-limited`（`GitHub 请求被限流，请在 {seconds} 秒后重试。`/`GitHub 请求被限流，请稍后重试。`）；不重试；停止当前仓库后续页；剩余 selected 仓库各追加 page1 failed 同 reason 且不再请求；结束批；连接/健康不变；后续可恢复。
   - PermissionDenied→`github-permission-denied`；NotFound→`github-repository-not-found`；Network→`github-network-error`；Server→`github-server-error`；Protocol→`github-protocol-error`：当前页 failed coverage，停止当前仓库后续页，继续下一 selected 仓库；不改 auth/SourceHealth；404 不删行、不改 missing_at。失败页不产生 page-state 更新、不推进 ETag/确认/游标；旧 Issue 行保留。
   - 不把未请求页面写 coverage；每个 page 每批唯一 scope。**注意 304 的 stored membership 只含 Issue（不含 PR）。**
4. 一个 SQLite 事务：`insert_sync_in(&mut tx, &sync)` 得 sync_id（sync 结果/错误/fallback 同 0028：全 refreshed SUCCEEDED；无 refreshed FAILED 且 error=首个 reason 或 `github-issue-sync-failed`/“这次 Issue 同步没有成功覆盖任何分页。”；否则 PARTIAL error=None；`refreshed_pages`/`failed_pages` 为本批 coverage true/false 计数），然后按计划 apply 全部 200 upsert（ON CONFLICT(repository_id, issue_id) 更新快照字段、`last_synced_at`、`last_confirmed_at`、`last_confirmed_sync_id=sync_id`、`missing_at=NULL`，保留 `first_seen_at`）与 304 确认（只更新既有行 `last_confirmed_at`/`last_confirmed_sync_id`，不改内容/last_synced/missing）；200/304 page-state 写入/更新与成员确认；对**完整成功仓库**（自然走到 has_next=false）：seen_ids=本次该仓库所有成功页（200 items + 304 memberships）的 issue_id 集合；仓库内不在集合且 `missing_at IS NULL` 的既有 Issue `missing_at=now`（保留旧确认/快照/last_synced），删除 `page > last_page` 的 page-state；未完整仓库不做；若 `refreshed_pages>0 && !unauthorized` 则 `record_health_in(...AVAILABLE...)`；全部失败非 401 不改 health；`tx.commit()`。任何错误回滚全部。所有写 helper 接收 `&mut SqliteConnection`、不在内部 commit。
5. 提交后若 unauthorized → Err `github-authorization-revoked`（已成功页已随批提交、coverage 可见）；否则返回 outcome `{ source: get_source(github), view: list_github_issues(db, now), refreshed_pages, failed_pages }`。
6. 不写 `activity_events`；不写 `github_repos`／`github_sync_repositories`／`github_pull_requests`；未选中仓库不请求不写。

### 覆盖 scope、鲜度与视图

- scope key `issue_page_scope_key(repository_id, page) = "github_issues:{repository_id}:page:{page}"`；label `"GitHub Issue · {full_name} · 第 {page} 页"`；GitHub Source `SourceView.scopes` 仍只保留 0026 的仓库 scope（不改 `build_source_view`；PR 与 Issue 覆盖都在各自视图 `latestSync.coverage` 中展示）。`latest_sync` 用现有 `SourceRepository::latest_sync_for_scope_prefix("github", "github_issues:")`（精确前缀）取出最近带 Issue coverage 的 GitHub Source SyncRecord，按 `started_at DESC, rowid DESC`；其后的 repo/PR/auth-only 记录不会遮盖它；无 Issue 同步历史为 None。`refreshedInLatest = row.last_confirmed_sync_id == latest_sync.id`。PR 记录的 `github_prs:` scopes 不会被误当作 Issue 记录（前缀精确匹配）。
- `GitHubIssueView` 字段与上表一致；`repository_full_name` join 当前 `github_repos.full_name`（改名／转移后显示新名）；`freshness = evaluate_freshness(now, Some(last_confirmed_at), GITHUB_TTL_MS)`；列表排序 `lower(github_repos.full_name), repository_id, number, issue_id`；`get_github_issue` 不存在 → `github-issue-not-found`；missing 历史行仍可读并带 missingAt。
- 0028 的共享后果仍适用：PR 或 Issue 同步后 GitHub Source 的 `latest_sync` 会是相应记录（各 SourceView.scopes 的仓库 scope 在非 repo 批次刷新时 `refreshedInLatest` 可能 false，但 lastConfirmedAt/freshness 不受影响）；Issue 页面只使用 `view.latestSync` 与每 Issue `refreshedInLatest`。设计文档须注明。

## Task 1（后端）— 文件与测试

**文件（仅后端；不改前端/README/docs/tracker）：** Create `apps/desktop/src-tauri/migrations/0011_github_issues.sql`、`src/github_issue_api.rs`、`src/github_issue_repository.rs`、`src/github_issue.rs`；Modify `src/commands.rs`、`src/lib.rs`（模块 + 3 命令注册）；如必要仅以无行为变化方式复用 `github_pull_request_api.rs` helper（不要改 PR 行为）；Create `tests/github_issues.rs`；更新**所有**既有 Rust 测试中受 0011 影响的迁移版本/数量/列表/表清单断言（grep：`migration_version, 10`、`migrations.len(), 10`、`vec![1, 2, 3, 4, 5, 6, 7, 8, 9, 10]`、`"10"` context、`github_pull_request_pages` 所在表清单断言、schema 相关 message；改为 11/加 11/字母序加 `github_issue_pages`、`github_issues`；`database.rs` 逐条迁移列表加 version 11 项）。不要删有意义断言。

后端测试 `tests/github_issues.rs`（真实临时 SQLite；seed `github_repos` + active selection + fake auth；fake `GitHubIssueApi` 记录调用；loopback HTTP；参考 0028 tests 结构）覆盖参照 0028 的 14 类场景，Issue 特化要求：
1. 仅选中仓库（未选中不请求不写）；首个 200 页保存多条 Issue 的 title/state/number/url/author null/时间；缺失可选字段 NULL；不写 ActivityEvent；page state membership 仅 Issue。
2. 多页分页顺序、空页、最后 has_next false；首轮请求 etag=None；次轮 304 使用 stored etag、只确认成员不改快照/last_synced、refreshedInLatest=true、后续新 Issue 页 200；空仓库成功无行。
3. **HTTP 客户端 GET-only + PR 过滤 + 状态分类（loopback）：** 请求仅 GET `/repos/acme/alpha/issues`，query `state=all&per_page=100&page=2&sort=created&direction=asc`；Bearer/Accept/UA/If-None-Match；响应混合 Issue 与带 `pull_request` 对象的 PR → API items 只含 Issue（PR 被跳过，不是 Protocol 错误）；全 PR 页 items=[] 仍成功；`pull_request: null` 视为 Issue；200 解析 id/number/title/state open/closed/html_url/author nullable/时间 ms/closed_at；Link rel=next → has_next；无 Link 且原始长度≥100 保守 true（若实现如此）；304；401/403 rate vs permission/404/429 Retry-After/500 映射与 retry_after；请求/错误无 token。可再测 `github_pull_requests` 中已有 PR 行在 Issue 同步后完全不变（或在本任务 fake 同步测试中 seed 一行 PR 断言不变）。
4. 初始 2+ 页成功；改 Issue 标题/状态/关闭时间并让第 1 页 200、第 2 页 Server 500（max_attempts 设置）→ PARTIAL、page1 coverage refreshed/confirmed at now2、page2 failed `github-server-error`；page1 Issue 更新（last_synced/confirmed=now2、refreshedInLatest=true），page2 Issue 旧快照/旧 last_synced/旧 last_confirmed/refreshedInLatest=false 保留；page2 state 必须不变；未完整成功不标 missing/prune；后续 page2 成功恢复 SUCCEEDED 不重复行。
5. 全部失败（404 或 403 permission）→ FAILED error 取 reason；SourceHealth 不被失败改写（seed UNKNOWN/AVAILABLE）、连接不变；旧 Issue/page state/missing 保留；TTL 内 freshness 仍按旧确认，now 超 TTL → STALE；403 非限流只失败该仓库并继续下一仓库 page1。
6. 限流：A page1 200、page2 429 Retry-After 120 → page1 保存，page2 failed `github-rate-limited` 消息含 120；A 不重试 page2；B page1 failed 同 reason 且未请求；连接不 REAUTH；PARTIAL；下一次恢复。
7. 401：A page1 200 后 B page1 401（或 A page2 401）→ 连接 REAUTH_REQUIRED、SourceHealth PERMISSION_DENIED + `github-authorization-revoked`，后续仓库不请求，当前失败页+剩余仓库 page1 failed revoked，先前成功页数据保留并提交，批记录 PARTIAL/FAILED，事后绝无 AVAILABLE，返回 Err `github-authorization-revoked`；401 首次请求同。
8. 有界重试：仅 Network/Server，max_attempts=2 → 调用恰 2（backoff 0），第二次成功只保存一次；RateLimited/PermissionDenied/NotFound/Protocol/Unauthorized 调用 1 次；max_attempts=0 至少 1 次。
9. max_pages=1 且 has_next true → page1 确认+保存，page2 failed `github-issue-pagination-limit`，PARTIAL，未标 missing/prune，旧 page2 游标保留。
10. missing：首轮 A/B；第二轮完整成功列表只有 A → B `missing_at=now2`、旧确认/快照保留、get/列表仍可读；第三轮部分失败 B 保持 missing；第四轮 B 回归 → 不新增行、missing_at 清空更新；页数减少时完整成功才 prune；304 不清 missing。
11. 同 number 两个仓库两行/复合键 get；仓库改名后 repositoryFullName 显示新名；不存在组合 → `github-issue-not-found`；PR 行不受 Issue 同步影响（count/字段不变）；无 `/issues/{n}` 等调用；ActivityEvent=0。
12. 事务回滚：用 trigger 在**已发生部分写入之后**失败（如 page2 page-state upsert 失败、以及另一测试在 `sources` health AVAILABLE 更新失败）→ 断言已写 Issue 快照/标题/时间、page1 ETag/membership/last_confirmed、missing 标记、sync/coverage/health 都回滚；去掉 trigger 重试成功（非空证；不要只在 insert_sync_in 阶段失败的 vacuous 测试）。
13. 前仓库完整成功后仓库失败：alpha 完整成功（旧 Issue 标 missing、后页游标 prune），beta page1 404 → PARTIAL；alpha 完成语义保留、beta 旧数据/游标不动。
14. 视图：`latest_sync` 前缀隔离（其后插入 repo 或 PR 同步记录不影响 Issue latestSync；`github_prs:` 记录不算 Issue 记录）；`refreshedInLatest` 精确判断（同 now 重复同步不误判）；freshness 边界；camelCase 序列化（issueId/repositoryFullName/refreshedInLatest/latestSync/refreshedPages 等）；迁移 11/schema 断言（由既有测试更新体现）。

环境：`$env:CARGO_TARGET_DIR='C:/Users/asd11/AppData/Local/Temp/devdesk-0024-target'`；`cargo fmt`；`cargo test --manifest-path <wt>/apps/desktop/src-tauri/Cargo.toml --test github_issues -j 4`；全量 `cargo test ... -j 4`（cmd 重定向 C 盘日志）；clippy --all-targets。TDD 优先；完成后只 add 后端文件提交；不要 add -A、不要包含前端并发修改／docs/.sdd/看板。

## Task 2（前端）— 文件与测试

**文件（仅 `apps/desktop/src/**`；不改 Rust/docs/README/tracker）：** Modify `api.ts`（上述 types + 3 方法）；Create `pages/GitHubIssuesPage.tsx`、`pages/GitHubIssueDetailPage.tsx`（可选 `useGithubIssues.ts`、`githubIssueFormat.ts` 或复用现有 PR hook 结构；可参考 `useGithubPullRequests.ts`、`GitHubPullRequestsPage.tsx`、`GitHubPullRequestDetailPage.tsx`、`sourceFormat.ts`/`projectFormat.ts`）；Modify `App.tsx`（加 `github/issues`、`github/issues/:repositoryId/:issueId` routes；现有 GitHub 路由与 PR 路由不变）；Modify `pages/GitHubPage.tsx`（在现有 `查看 Pull Requests` 旁加 `<Link className="ui-link-button" to="/github/issues">查看 Issues</Link>`，保留原有文本/测试）；可选修改 `GitHubRepoDetailPage`/`GitHubPullRequestsPage` 添加 Issue 链接（若破坏旧测试可不加）；`styles.css`（复用既有 `.github-pr-*`/`.github-*` tokens 或新 `.github-issue-*` 类，响应式/焦点可见/无新 token/远程资源）；Create `GitHubIssues.test.tsx`；更新**所有**现有完整 `DesktopApi` fixture（grep `syncGithubPullRequests:`／`listGithubPullRequests:`／`removeProjectRepo:` across `apps/desktop/src/**/*.test.tsx`，包括 0028 的 `GitHubPullRequests.test.tsx`、`Activity.test.tsx` 等）添加 `listGithubIssues: vi.fn().mockResolvedValue({ issues: [], latestSync: null })`、`getGithubIssue: vi.fn()`、`syncGithubIssues: vi.fn()`；不得弱化旧测试。

UI 行为（镜像 0028 PR 页面的设计，替换为 Issue）：
- **`GitHubIssuesPage`（`/github/issues`）**：并发 `listGithubIssues()` + `listSources()`；loading `StatePanel`；列表错误 → error StatePanel + 真实消息 + 重试；来源错误 → 保留列表/Issue 诊断 + 单独 `role=alert` 提示；source 缺失诚实提示“GitHub 来源尚未初始化或尚未连接…”；source 停用提示。诊断区用 **`view.latestSync`**（Issue 同步记录）展示最近 result raw+中文、error、startedAt/finishedAt、未覆盖 coverage 的 scopeLabel/message/code 与覆盖页数；无 Issue 同步记录显示“尚无 Issue 同步记录。”；`latestSync.coverage.length===0` 不冒充无缺口。GitHub Source 健康 raw+中文、source freshness/lastSuccessAt、内部 TTL 单独显示，不与 Issue latestSync 混淆。
  - Issue 卡片：标题（纯文本 heading）、`#number`、`repositoryFullName`、state 徽章（`OPEN` 开放 / `CLOSED` 已关闭，原始+中文）、`authorLogin ?? '未知作者'`、`freshness` 原始+中文、`lastConfirmedAt` `<time dateTime={isoDateTime}>`、可用时显示 `sourceUpdatedAt`/`closedAt`；`missingAt !== null` 显示 `当前 GitHub 列表未返回 · 历史保留`；`view.latestSync` 存在且 `!refreshedInLatest` 显示 `最近一次同步未覆盖`；卡片底部 `查看 Issue 详情` 链接到 `/github/issues/${repositoryId}/${issueId}`（aria-label 含标题/编号）。不显示 draft/merged 等 PR 专属字段。空态：“还没有同步的 Issue”，提示到 Settings 选择仓库并点同步，不显示虚假数字。
  - 同步按钮 `同步 Issues`（或“同步所选 Issues”与 PR 对齐；测试可接受等价文案，优先 `同步 Issues`）：调用 `syncGithubIssues()` 一次，busy/loading 禁用（`正在同步…`）；成功用 `outcome.view` + `outcome.source` 更新并提示 `已刷新 N 页 Issues[，M 页未覆盖]。`；ProjectError 时 `role=alert` 真实 errorMessage，保留旧数据，做**一次**有界 reload（list + sources，不循环重试）；generation/mounted/sync-in-flight 守卫防止旧初始加载响应覆盖较新同步结果（参照 0028 hook 已验证做法）。无任何 GitHub 写／评论／关闭／标签／Review 控件／token UI。
- **`GitHubIssueDetailPage`（`/github/issues/:repositoryId/:issueId`）**：`useParams` 取两参数；并发 `getGithubIssue(repoId, issueId)` + `listSources()`；loading/error/retry（含 not found 真实消息）；参数变化／卸载时旧响应不串页（generation + requested ids 守卫）。展示全部字段并清楚标注：repositoryFullName（可 link `/github/:repositoryId`）、repositoryId、issueId（GitHub Issue ID 稳定身份）、number（仓库内编号）、title、state raw+中文、htmlUrl（外部链接）、authorLogin（null → 未提供）、sourceCreatedAt、`sourceUpdatedAt · 来源更新时间（元数据，不是事件时间）`、closedAt（null → 未提供）、firstSeenAt、lastSyncedAt、lastConfirmedAt、freshness（raw+中文）、`refreshedInLatest`（最近一次 Issue 同步：已确认／未覆盖）、missingAt 非空显示“当前 GitHub 列表未返回该 Issue · 历史快照保留”；为 null 时只显示中性“未标记缺失”并说明仅完整成功枚举未返回才标记、未覆盖不能说明仍存在或 GitHub 当前返回了它（不要声称“仍返回”，参考 0028 已修正文案）；GitHub Source 健康/来源读取错误提示；返回 `/github/issues` 链接。无写／评论／修改／关闭／标签／Review 控件；`updated_at` 只作元数据；无 token。
- **路由/导航：** `App.tsx` 加两条 Issue routes；`/github/issues` 必须命中 Issue 列表而非 `/github/:repositoryId`，`/github/issues/:repositoryId/:issueId` 命中 Issue 详情（React Router 静态段优先；用 MemoryRouter/ApplicationRoutes 测试）；现有 `/github`、`/github/:repositoryId`、`/github/pull-requests` 与 PR 详情保持工作；GitHub nav 在 Issue 子路由 active（现有前缀逻辑）；GitHubPage 同时有“查看 Pull Requests”和“查看 Issues”链接且旧测试仍过。
- **`GitHubIssues.test.tsx`** 覆盖（用 MemoryRouter/ApplicationRoutes + mock DesktopApi；参考 GitHubPullRequests.test.tsx 23 个测试）：列表 loading→真实字段/state 中文/freshness/lastConfirmedAt `<time>`/详情链接/无写按钮；空态+Settings 提示；列表错误→alert+retry；source 错误保留列表+alert；source 缺失诚实提示；partial/latestSync diagnostics（PARTIAL/FAILED、gaps、counts、health/freshness 分离）；`refreshedInLatest=false` gap 标记与 missing 历史保留标记；sync busy/成功计数（含部分失败）/同步错误保留旧数据且单次 bounded reload（断言调用次数）；旧初始加载 late resolve 不覆盖 sync 结果（deferred）；详情 loading/全部字段/null 诚实（author null→未提供、closedAt null→未提供、sourceUpdatedAt 明确非事件时间）/`refreshedInLatest`/missing 非空与 `{missingAt:null,refreshedInLatest:false}` 诚实文案/链接/back；详情错误/未找到/重试/参数切换 stale 忽略（deferred）；路由区分 `/github/issues` 与 `/github/:repositoryId`、PR 路由仍工作、GitHub nav active、GitHubPage 两个链接。
- 运行 `pnpm --dir <wt>/apps/desktop test` full 与 `pnpm --dir <wt>/apps/desktop build`；修全部 TS/test 失败警告；不要弱化旧测试。

## Task 3（controller）：文档、整合、验收

- controller 写 `docs/design/github-issue-sync-0029.md`（迁移两张表、复合身份、PR 过滤、分页/ETag/游标/事务、status mapping/错误、scope、PR TTL、UI/路由、测试），更新 `README.md` 设计文档导航、`GITHUB_INTEGRATION.md` §3/§6/§7/§9 加 0029 实现（说明 issues 端点过滤 PR、0029 不写 ActivityEvent，语义活动由 0030）、`DATA_MODEL.md` 加 0029 实现段（§2.8 下）。
- 独立 reviewer subagent 审查后端/前端 diff；Critical/Important 修复并重审；最终全分支 review（含与 main 上并发的 0010 变更合并，若有冲突解决、重跑测试）。
- 合并前在 feature merge main（若 main 前进），解决冲突重跑全量 Rust 测试、fmt check、前端 test/build；`git merge --no-ff feature/M3/0029-github-issue-sync`；用 main 看板 API 逐项勾 0029 的 7 条并 complete；**绝不 push main**。
