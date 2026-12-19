# GitHubRepo 基础同步与稳定身份实施计划（0026）

**Goal:** 只对 0025 明确选择且当前可调度的 GitHub 仓库，通过只读 GitHub API 同步 Repository 基础快照；以 GitHub 外部 Repository ID 为稳定身份处理改名／转移；用 ETag 条件请求、逐 repo 覆盖、部分失败保留旧快照和 Source 诊断，并提供 GitHub 页面列表与详情。

**Architecture:** `github_repo_api.rs` 定义只读 `GitHubRepoApi` GET 客户端（可注入 loopback base）；`github_repo_repository.rs` 负责 `github_repos` 快照与选择元数据更新的短事务；`github_repo.rs` 是同步协调器、视图 DTO 与 `sync_selected_github_repos`。同步是 0025 的 `active_sync_repositories` → `GitHubAuthService::ensure_access_token(now)` → 逐 repo 条件 GET → 写快照/确认 → 汇总为一条 GitHub Source SyncRecord（每 repo 一个 coverage scope）。新 `GitHubPage`/`GitHubRepoDetailPage` 在唯一 `AppShell` 中替换 `/github` 占位页。

**Tech Stack:** Rust 2021、SQLx SQLite、reqwest、async-trait、time（仅解析 GitHub ISO-8601 时间）、Tauri 2、React 19 + TypeScript + Vitest + Testing Library。

## Global Constraints

- 只读 GitHub API：仅 `GET /repos/{owner}/{repo}`（同步阶段）；无 GitHub mutation，不创建／编辑仓库、Issue、PR、Review、Workflow。
- 只同步 `github_sync_repositories.removed_at IS NULL` 且 `active_sync_repositories` 当前返回的仓库；不因可见就同步，不把 GitHub 目录里未选中的仓库抓取或落库。
- GitHubRepo 的主键是 GitHub 外部 Repository ID（十进制 TEXT）。`full_name`、`owner/name`、URL、number 都不能替代身份；SSH/HTTPS 差异不产生新对象。
- 成功响应中的 `id` 必须等于请求的已选 repository_id，否则视为身份不匹配失败，不覆盖快照。
- Token 只在进程内由 `GitHubAuthService::ensure_access_token(now)` 取得并用于请求 header；DTO、DB、日志、UI、错误都不含 token。API 401 必须调用 `GitHubAuthService::handle_api_unauthorized(now)` 并停止本批后续请求；403 非限流、404、429、5xx、网络错误不是授权失效，不自动改连接状态。
- 失败或部分分页不覆盖上次成功快照；未成功 scope 的 coverage `refreshed=false`、`confirmed_at=NULL`、带固定原因；不推进该 repo 的 etag／游标。
- 首次发现只建立基线，不写 ActivityEvent；GitHub `updated_at` 只作为来源元数据保存（`source_updated_at`），不作为事件发生时间。本任务不实现 GitHub Activity。
- 数据鲜度仍用 0011 的 `evaluate_freshness(now, last_confirmed, ttl)`；默认使用 `sources::GITHUB_TTL_MS`（15 分钟暂定，0034 校准）。同步失败只进 SyncResult/Coverage；不立即把仍在 TTL 内的鲜度改 STALE。
- 新迁移只能追加：当前最新是 `0008_github_sync_repositories.sql`，本次新增 `0009_github_repos.sql`；不得修改既有 migration。
- 不推送 main，不提交 `.sdd` 报告或临时文件；实现提交到 `feature/M3/0026-github-repo-sync`。

## 接口契约（Task 1 与 Task 2 必须一致）

Rust `github_repo.rs` 公共项：

```rust
pub fn repo_scope_key(repository_id: &str) -> String; // "github_repo:{repository_id}"
pub fn repo_scope_label(full_name: &str) -> String;   // "GitHub 仓库 · {full_name}"

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitHubRepoSyncPolicy { pub max_attempts: u32, pub retry_backoff_ms: u64 }
impl Default for GitHubRepoSyncPolicy { /* max_attempts: 2, retry_backoff_ms: 300 */ }

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubRepoView {
    pub repository_id: String,
    pub installation_id: String,
    pub owner_login: String,
    pub name: String,
    pub full_name: String,
    pub html_url: String,
    pub description: Option<String>,
    pub private: bool,
    pub fork: bool,
    pub archived: bool,
    pub visibility: String,
    pub default_branch: Option<String>,
    pub source_created_at: Option<i64>,
    pub source_updated_at: Option<i64>,
    pub source_pushed_at: Option<i64>,
    pub first_seen_at: i64,
    pub last_synced_at: i64,
    pub last_confirmed_at: i64,
    pub freshness: crate::sources::DataFreshness,
    pub last_sync_result: Option<crate::sources::SyncResult>,
    pub last_sync_error: Option<crate::sources::SourceReason>,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubRepoSyncOutcome {
    pub source: crate::sources::SourceView,
    pub repos: Vec<GitHubRepoView>,
    pub refreshed: usize,
    pub failed: usize,
}

pub async fn list_github_repos(database: &Database, now: i64) -> Result<Vec<GitHubRepoView>, ProjectError>;
pub async fn get_github_repo(database: &Database, repository_id: &str, now: i64) -> Result<GitHubRepoView, ProjectError>; // 不存在 → code "github-repo-not-found"
pub async fn sync_selected_github_repos(
    database: &Database,
    auth: &GitHubAuthService<'_>,
    api: &dyn GitHubRepoApi,
    now: i64,
    policy: &GitHubRepoSyncPolicy,
) -> Result<GitHubRepoSyncOutcome, ProjectError>;
```

Tauri commands／`api.ts`（camelCase）：

- `list_github_repos`（无参数）→ `Vec<GitHubRepoView>`，前端 `listGithubRepos(): Promise<GitHubRepo[]>`。
- `get_github_repo(repository_id)` → `GitHubRepoView`，前端 `getGithubRepo(repositoryId: string): Promise<GitHubRepo>`，invoke arg `{ repositoryId }`。
- `sync_github_repos`（无参数）→ `GitHubRepoSyncOutcome`，前端 `syncGithubRepos(): Promise<GitHubRepoSyncOutcome>`。

`api.ts` 的 `GitHubRepo` 字段与 `GitHubRepoView` 的 camelCase 一一对应，`GitHubRepoSyncOutcome` 同 Rust serde 输出（`source: Source; repos: GitHubRepo[]; refreshed: number; failed: number`）。

## Task 1（后端）：API 客户端、迁移、快照仓储、同步协调器、Source 集成、commands、测试

**Files（可微调命名但保持公共接口）：**
- Create: `apps/desktop/src-tauri/migrations/0009_github_repos.sql`
- Create: `apps/desktop/src-tauri/src/github_repo_api.rs`
- Create: `apps/desktop/src-tauri/src/github_repo_repository.rs`
- Create: `apps/desktop/src-tauri/src/github_repo.rs`
- Modify: `apps/desktop/src-tauri/Cargo.toml`（如加 `time = { version = "0.3", features = ["parsing"] }` 及更新 lock）
- Modify: `apps/desktop/src-tauri/src/sources.rs`（GitHub Source 当前 scope 列表）、`source_repository.rs`（必要时暴露 pool 或读取 scope 数据）、`github_sync_repository.rs`（如需更新 identity metadata）
- Modify: `apps/desktop/src-tauri/src/commands.rs`、`lib.rs`
- Create: `apps/desktop/src-tauri/tests/github_repos.rs`
- Modify: 所有既有 Rust 测试中迁移版本/schema 表列表断言（`database.rs`、`diagnostics.rs`、`projects.rs`、`project_path_lifecycle.rs`、`project_repo_associations.rs`、`tasks.rs`、`github_sync.rs`、`github_auth.rs` 等，按实际需要）。

### 1.1 迁移 `0009_github_repos.sql`

`github_repos`：`repository_id TEXT PRIMARY KEY NOT NULL`；`installation_id TEXT NOT NULL`；`owner_login`、`name`、`full_name`、`html_url` 均 `TEXT NOT NULL`；`description TEXT`；`private INTEGER NOT NULL CHECK (private IN (0,1))`；`fork INTEGER NOT NULL CHECK (fork IN (0,1))`；`archived INTEGER NOT NULL CHECK (archived IN (0,1))`；`visibility TEXT NOT NULL`；`default_branch TEXT`；`source_created_at INTEGER`；`source_updated_at INTEGER`；`source_pushed_at INTEGER`；`etag TEXT`；`first_seen_at INTEGER NOT NULL`；`last_synced_at INTEGER NOT NULL`；`last_confirmed_at INTEGER NOT NULL`。建立 `idx_github_repos_full_name ON github_repos(lower(full_name))`。不建立 ActivityEvent、Review、PR 或 Issue 表。

### 1.2 只读 `GitHubRepoApi`

```rust
pub enum GitHubRepoFetchErrorKind { Unauthorized, PermissionDenied, RateLimited, NotFound, Network, Server, Protocol }
pub struct GitHubRepoFetchError { pub kind: GitHubRepoFetchErrorKind, pub retry_after_seconds: Option<u64> }
pub struct GitHubRepoSnapshot { /* 除 installation_id/etag/first_seen 等本地列外的 GitHub 字段 */ }
pub struct GitHubRepoFetch { pub not_modified: bool, pub etag: Option<String>, pub snapshot: Option<GitHubRepoSnapshot> }
#[async_trait] pub trait GitHubRepoApi: Send + Sync {
    async fn get_repository(&self, access_token: &str, owner: &str, name: &str, etag: Option<&str>)
        -> Result<GitHubRepoFetch, GitHubRepoFetchError>;
}
pub struct HttpGitHubRepoApi; // new() -> Result<Self, ProjectError>; with_base(base) 供测试 loopback
```

- `GET {base}/repos/{owner}/{name}`；`owner`/`name` 做 path segment encode（不可把 `/` 原样拼进 path）。
- header：`Authorization: Bearer <token>`、`Accept: application/vnd.github+json`、User-Agent、超时 15 秒；有 etag 时 `If-None-Match`。
- 304 → `not_modified=true`、`snapshot=None`，读取响应 ETag（可空）；200 → 解析最小 JSON 快照；401→Unauthorized；403 且 `x-ratelimit-remaining=="0"` 或 `retry-after` 存在→RateLimited，否则 PermissionDenied；404→NotFound；429→RateLimited；5xx→Server；网络→Network；其余非 2xx／解析失败→Protocol。RateLimited／Server 尽量从 `retry-after` 解析整数秒到 `retry_after_seconds`；429 时 `retry-after` 优先。
- 解析 `id`（i64 → decimal string）、`node_id` 不需要、`owner.login`、`name`、`full_name`、`html_url`、`description`（可空）、`private`、`fork`、`archived`、`visibility`、`default_branch`（可空）、`created_at`/`updated_at`/`pushed_at`（可空 ISO-8601 → UTC ms；可加 `time` crate）。`created_at` 缺失可空；`updated_at` 仅作来源元数据。缺必填字段或 id 非法→Protocol。
- `fetch` 不写库；不记录 token/body。

### 1.3 `github_repo_repository.rs`

- `GitHubRepoRecord`（内部含 etag 及上表全部列）。
- `GitHubRepoStore::new(pool)`：`list()`（按 `lower(full_name), repository_id`）、`get(id)`。
- `save_snapshot(snapshot, installation_id, etag: Option<&str>, now)`（建议 `&GitHubRepoSnapshot, &str, Option<&str>, i64`）：单事务 upsert `github_repos`；已有行保留 `first_seen_at`；更新当前 owner/name/full_name/html_url/description/private/fork/archived/visibility/default_branch/来源时间，`etag = COALESCE(new, old)`（200 通常有新 ETag）、`last_synced_at=now`、`last_confirmed_at=now`；同时在**同一事务**把 `github_sync_repositories` 中同 `repository_id` 的 `owner_login/name/full_name/html_url/updated_at` 更新为新身份元数据（不改 `selected_at`/`removed_at`/`installation_id`），以便改名后后续请求和设置页仍使用新名字。冲突只按 `repository_id`，不按 full_name。
- `mark_confirmed(repository_id, etag: Option<&str>, now)`（304 路径）：要求已有行，否则返回 `Ok(false)` 或独立错误由服务转成失败原因 `github-repo-snapshot-missing`；更新 `etag=COALESCE(new,etag)`、`last_confirmed_at=now`；不更新 `last_synced_at`，不覆盖快照、`first_seen_at`。
- 都使用短事务；200 写失败时整个事务回滚（etag 不推进）。

### 1.4 `github_repo.rs` 同步协调器

- `list_github_repos(db, now)`：读 `GitHubRepoStore.list()`；用 `SourceRepository::new(pool).list_history(GITHUB_SOURCE_ID, 20)`（或更多，但足够找到每个 repo 最近一条带 coverage 的记录）为每个 repo 找最近一次 `github_repo:<id>` coverage，得到 `last_sync_result = Some(if coverage.refreshed { SUCCEEDED } else { FAILED })`（或可表达 PARTIAL 的 source 结果无需 per-repo；per-repo 状态就 success/failed；若记录 result=PARTIAL 且本 scope 未刷新仍 FAILED 语义）、`last_sync_error = (!refreshed).then(reason)`；`freshness = evaluate_freshness(now, Some(last_confirmed_at), GITHUB_TTL_MS)`。不读网络。
- `get_github_repo(db, id, now)`：同上找对应项；不存在 → `ProjectError::new("github-repo-not-found", "找不到这个已同步的 GitHub 仓库。")`。
- `sync_selected_github_repos(db, auth, api, now, policy)`：
  1. `let selected = github_sync::active_sync_repositories(db, now).await?;` 空 → `Err(ProjectError::new("github-no-active-repositories", "没有可同步的 GitHub 仓库：请先在 Settings 选择仓库，并确认 GitHub 已连接且来源已启用。"))`，不写 SyncRecord。
  2. `let token = auth.ensure_access_token(now).await?;`（可能刷新；错误直接向上传递，由 0024 已记录失败）。
  3. 依次对每个 selected 调 `api.get_repository(&token, &selected.owner_login, &selected.name, current_etag)`。`current_etag` 来自当前 `github_repos` 行的 `etag`（首次 None）。
  4. 对每个 repo 应用有界重试：仅对 `Network` / `Server` 重试，总尝试次数 `policy.max_attempts.max(1)`；每次失败后 `tokio::time::sleep(Duration::from_millis(policy.retry_backoff_ms))`（测试传 0）；RateLimited 不自动长睡／重试，直接记失败并把 `retry_after_seconds` 包含在固定 message（"GitHub 请求被限流，请在 N 秒后重试。"／无值则通用文案）；Unauthorized 不重试，马上 `auth.handle_api_unauthorized(now).await?`，当前 repo 与剩余未请求 repo 都写 `refreshed=false` coverage 原因 `github-authorization-revoked`，结束循环；PermissionDenied/NotFound/Protocol 不重试。
  5. 每次成功 fetch：
     - 200 且 `snapshot.repository_id == selected.repository_id`：`save_snapshot(snapshot, &selected.installation_id, fetch.etag.as_deref(), now)` → coverage refreshed=true confirmed_at=now。
     - 200 但 id 不匹配：不写快照，coverage false 原因 `github-repo-identity-mismatch`，message 固定（防止旧名称指向新仓库时覆盖旧身份）；etag 不变。
     - 304：`mark_confirmed(...)` 成功 → coverage refreshed=true confirmed_at=now（快照保留）；若没有已存快照 → coverage false 原因 `github-repo-snapshot-missing`。
     - 失败错误 reason code：Unauthorized→`github-authorization-revoked`；PermissionDenied→`github-permission-denied`；RateLimited→`github-rate-limited`；NotFound→`github-repository-not-found`；Network→`github-network-error`；Server→`github-server-error`；Protocol→`github-protocol-error`。message 固定中文，不含 token/body/本地绝对路径（rate limit 的 retry 秒数可含数字）。
  6. 所有 coverage 排序与 selected 一致（selected 已按 full_name 排序）；一条 `NewSyncRecord { source_id: GITHUB_SOURCE_ID, started_at: now, finished_at: now, result, error, coverage }` 用 `SourceRepository.insert_sync` 写入。result：全部 refreshed=true→`Succeeded`；部分→`Partial`；没有刷新→`Failed`。`error`：Failed 时取第一个未刷新 reason（否则固定 `github-repo-sync-failed`）；Succeeded/Partial 为 None。
  7. 如果至少一个 refreshed=true，用 `SourceRepository.record_health(GITHUB_SOURCE_ID, SourceHealthStatus::Available, None, now, now)` 把 Source Health 置 AVAILABLE（仅健康证据；部分失败不改写）；全部失败且不是 401 时**不改 SourceHealth**。401 已由 `handle_api_unauthorized` 置 `PERMISSION_DENIED` + 失败历史（可能多一条 0024 失败记录；允许，说明里注记）。
  8. 返回 `GitHubRepoSyncOutcome { source: get_source(db, GITHUB_SOURCE_ID, now).await?, repos: list_github_repos(db, now).await?, refreshed, failed }`。注意 401 情况在写 coverage 后返回 `Err(ProjectError::new("github-authorization-revoked", ...))`（UI 会重新加载状态）；其余单个 repo 失败不返回 Err，而从 outcome/coverage 可见。
  9. 不动 ActivityEvent（不写任何行）；不改 selected 表除了 200 成功时 `save_snapshot` 同步 identity 元数据；不物理删除任何旧快照/选择/历史。

### 1.5 Source 当前 scope 集成

`sources.rs::build_source_view` 的 GitHub 分支目前为空（只有 Agent|GitHub => {}）。在 `SourceType::GitHub` 分支为 `github_sync_repository` 的 `list_active()` 的每个活跃选择构造 `SourceScopeView`：`scope_key=repo_scope_key(&repository.repository_id)`、`scope_label=repo_scope_label(&repository.full_name)`、`last_confirmed_at=confirmations.get(&key).copied()`、`freshness=evaluate_freshness(now, last_confirmed_at, row.refresh_ttl_ms)`、`refreshed_in_latest=latest_sync.and_then(find coverage).map(|c| c.refreshed).unwrap_or(false)`、`reason=...`（未刷新取 coverage.reason，刷新取 None）。这需要 `build_source_view` 能访问 SqlitePool：可在 `SourceRepository` 加 `pub fn pool(&self) -> &SqlitePool`，或在 `build_source_view` 接收额外 db 参数（保持简单）。确保 `cargo check` 无循环依赖问题（同 crate 模块互引合法）。若 0024 auth-only 的新 sync 记录（coverage 为空）为最新，`refreshed_in_latest` 全 false / reason None，source 汇总鲜度仍由 scope confirmations 的最弱值决定；`latest_sync` 维持 0011 现状。

### 1.6 Commands & lib

在 `commands.rs` 加 3 个 `#[tauri::command]`：
- `list_github_repos(state) -> Result<Vec<GitHubRepoView>, ProjectError>`：db，`application::unix_time_ms()`。
- `get_github_repo(repository_id: String, state) -> Result<GitHubRepoView, ProjectError>`。
- `sync_github_repos(state) -> Result<GitHubRepoSyncOutcome, ProjectError>`：db；`OsCredentialStore::new()`；`HttpGitHubTransport::new()?`；`HttpGitHubRepoApi::new()?`；`GitHubAuthService::new(&database, &store, &auth_transport, state.github_flows())`；`github_repo::sync_selected_github_repos(&database, &auth, &api, now, &GitHubRepoSyncPolicy::default()).await`。
`lib.rs` 注册 `pub mod github_repo; pub mod github_repo_api; pub mod github_repo_repository;` 与三个 command。

### 1.7 Rust 测试（`tests/github_repos.rs`，使用 fake API + 内存凭据库 + 注入 now；按需复制 0025 的最小 fake auth/connection helper，不要依赖真实网络）

至少覆盖：
1. `only_selected_repos_are_synced_and_initial_save_is_identity_based`：两个 selected，未选中的同 owner repo 不在 active；第 1 次 GET 200（无 If-None-Match）→ 两行 `github_repos`、字段正确、`last_confirmed_at=now`、coverage 两个 refreshed、source latest `SUCCEEDED`；ActivityEvent 表计数 0；选表行数未增。
2. `etag_304_confirms_without_overwriting_snapshot`：先 200 存快照，改 fake 返回 304（同 ETag），同步后数据快照字段／`last_synced_at` 不变，`last_confirmed_at=now2`，第二次请求带 `If-None-Match` 之前 ETag，coverage refreshed，result SUCCEEDED，重复运行计数不增；在 TTL 边界内 FRESH、超过 STALE（用 now 注入）。
3. `rename_or_transfer_same_id_updates_in_place_and_sync_keeps_one_identity`：先 `old-owner/old-name` id 42 200 → 后同 id 但 `new-owner/new-name`、新 html_url（模拟改名／转移后 redirect 返回）→ 仍只 1 行，owner/name/full_name/html_url 更新，id 不变；`github_sync_repositories` 同 id 的 identity 元数据也更新（selected_at 不变）；不按 full_name 新建行；若有人用 200 返回不同 id 对应旧名 → 失败 coverage `github-repo-identity-mismatch` 不覆盖原快照。
4. `failure_and_partial_page_keep_old_snapshots_and_only_advance_refreshed_scopes`：selected A/B；A 200 成功，B 500（或 404）→ result PARTIAL，A 新确认，B 保留旧 `last_confirmed_at`/旧快照/旧 ETag 且 coverage false + reason；source health 仍 AVAILABLE；第二次仅 B 成功 → result PARTIAL，B 恢复；全部失败（无成功）→ result FAILED，SourceHealth 不被请求失败改写，TTL 内 freshness 仍 FRESH，TTL 过后 STALE。
5. `bounded_retries_for_transient_errors_but_no_limit_hammering`：Server 连续失败时调用次数 ≤ max_attempts（测试 policy max_attempts=2, backoff 0），最终失败；成功在第二次尝试时只一次 save；RateLimited with retry_after_seconds → 请求 1 次即失败（不自动长重试），coverage reason 含 `github-rate-limited` 且 message 含秒数；429 不标 reauth；401 → 调用 `handle_api_unauthorized` 一次、后续剩余 repo 不再请求、coverage 全部失败原因 `github-authorization-revoked`、连接 REAUTH_REQUIRED、SourceHealth PERMISSION_DENIED、返回 Err code `github-authorization-revoked`；403 非限流 PermissionDenied 只是该 repo 失败，不撤销连接。
6. `only_active_targets_are_syncable_and_disconnect_blocks_sync`：无选中／未连接／Source disabled → sync Err `github-no-active-repositories` 且 API 调用 0；断开时 list_github_repos 仍显示历史（本地），选表保留。
7. `dir_views_provide_freshness_and_last_sync_diagnostics`：`list_github_repos`/`get_github_repo` 返回正确 freshness、last_sync_result/last_sync_error（最近 coverage）；不存在的 id → `github-repo-not-found`；`list_sources` 的 GitHub source scopes 包含每个活跃选择的 `github_repo:<id>` 与 freshness。
8. `http_repo_api_is_get_only_conditional_and_maps_statuses`：本机 loopback mock server 捕获请求：path `/repos/acme/alpha`，Bearer header、Accept、If-None-Match（有 etag 时），仅 GET；200 解析 id 42→"42"、时间→unix ms、private/fork/archived/description；304 返回 not_modified 与 response ETag；401/403(rate vs permission)/404/429(retry-after)/500 映射到 kinds；请求绝不会带 client_secret；可分成 2-3 个测试。
9. 迁移版本/Schema 断言：全库版本 9、迁移数 9，各表列表含 `github_repos`（其他表保留）；不引入 PR/Issue/Review/Activity 新表。

运行/验证（后端 agent）：`cargo fmt --manifest-path ...`；`CARGO_TARGET_DIR=C:/Users/asd11/AppData/Local/Temp/devdesk-0024-target cargo test --manifest-path ... --test github_repos -j 4`；全量 `cargo test --manifest-path ... -j 4`（不要用 F 盘 target 编译 C）；不得在报告中写出真实 token。

## Task 2（前端）：`api.ts` 类型、GitHub 页面与详情、路由、测试、样式

依赖 Task 1 的接口契约；实现可与 Task 1 独立写，但最终整合后跑测试。读 `apps/desktop/src/App.tsx`、`AppShell.tsx`、`navigation.ts`、现有页面/测试风格。

**Files：**
- Modify `apps/desktop/src/api.ts`：加 `GitHubRepo`、`GitHubRepoSyncOutcome` 类型及 `listGithubRepos`、`getGithubRepo`、`syncGithubRepos` 三个方法（tauriApi 映射命令名及 `{ repositoryId }`）。
- Create `apps/desktop/src/pages/GitHubPage.tsx`、`apps/desktop/src/pages/GitHubRepoDetailPage.tsx`。
- Modify `apps/desktop/src/App.tsx`：从 `PLACEHOLDER_KEYS` 移除 `github`，加 `github` 与 `github/:repositoryId` 路由；`AppShell.tsx` 导航 active 对 `github` 子路由保持（与 projects 同样处理）。
- Modify `apps/desktop/src/styles.css`：GitHub 页面样式，复用 tokens。
- Create `apps/desktop/src/GitHubRepos.test.tsx`。
- Modify 所有测试文件的 `makeApi`/`DesktopApi` fixtures（需要 `listGithubRepos`、`getGithubRepo`、`syncGithubRepos` 的必填方法；搜索 `clearGitHubCredentials` 附近补全 3 个方法）。检查 `App.navigation.test.tsx` 中 `/github` 占位断言需更新为真实页面；`App.tsx` PLACEHOLDER_KEYS 类型调整。

**行为：**
- `/github`（`GitHubPage`）：
  - 挂载并发 `listGithubRepos()` 与 `listSources()`；loading 用 `StatePanel kind=loading`；加载错误显示真实 message + 重试（`role=alert`）；保持已有数据可选。
  - 空仓库：`StatePanel kind=empty` 诚实说明还没有同步的 GitHub 仓库，并提示到 Settings → “GitHub 连接 / 同步仓库范围”选择仓库，然后回来点击同步；不显示虚构统计。若 GitHub Source 不存在（未连接过）也给出未连接提示，不伪造健康状态。
  - 源诊断摘要：从 `listSources()` 找 id `'github'`，展示健康状态（原始 status + 中文）、最新同步结果（SUCCEEDED/PARTIAL/FAILED/... + 中文）、错误/未覆盖 coverage 列表（若 latestSync 有未 refreshed 的 coverage，显示 scopeLabel 与 reason.message）、最后成功确认时间与鲜度（source.freshness）、同步历史数量（可选显示最近几条）。不复用整张多来源 `SourcesPanel`（避免无关来源噪音）但可使用简单组件。
  - 同步按钮：“同步所选仓库”调用 `syncGithubRepos()`；busy 时禁用并显示“正在同步…”；成功返回 `GitHubRepoSyncOutcome` 用其 `repos`、`source` 更新页面，并用 status notice 显示 `已同步 N 个仓库，M 个失败`（0 失败则成功文案）；若返回 Error（如 401/未连接/无选中）显示 `role=alert` 真实 error.message，并重新 `listGithubRepos/listSources` 刷新（如果 api 可重试）；不自动无限重试。
  - 仓库列表：每行/卡显示 `fullName`、`description ?? '（无描述）'`、私有/公开 badge、`archived`/`fork` 标记（如有）、freshness（原始+中文）、最近确认时间（localTimestamp + `<time dateTime=ISO>`）、最近单 repo 同步结果（若有）和错误原因（若有）；`<Link to={`/github/${repositoryId}`}>查看详情</Link>`。每行 key repositoryId。
  - 真实数据为空/错误/部分/鲜度（FRESH/STALE/UNVERIFIED）均可见；不加入 review、PR、Issue、token、写操作。
  - 详情路由 `/github/:repositoryId`（`GitHubRepoDetailPage`）：`useParams` 取 id，`getGithubRepo(id)` + `listSources()`；加载、错误、重试；展示全字段：fullName、repositoryId（稳定身份）、installationId、ownerLogin、name、htmlUrl 链接、description、visibility/private、archive/fork、defaultBranch（null 显示“未提供/未知”而不是编造）、sourceCreatedAt/sourceUpdatedAt/sourcePushedAt（null 显示“未提供”，Unix ms 本地显示；`updated_at` 只标为来源元数据，不作为事件时间）、firstSeenAt、lastSyncedAt、lastConfirmedAt、freshness、lastSyncResult、lastSyncError；返回 `/github` 链接。同步按钮可选（若加调用 `syncGithubRepos` 后重新取详情），不必须。不得提供任何写操作。
- 路由与导航：保留唯一 AppShell；`HashRouter` 内；移除 github placeholder；`/github` 与 `/github/:repositoryId` 命中新页面，其他占位导航不受影响。导航激活状态包含子路由。
- 样式：与 Settings 的 GitHub 卡片一致（`.github-connection-section` 等已有样式可参考）；使用 `--canvas/--surface-*/--ink-*/--hairline/--primary`；响应式；focus-visible 可见；状态不只靠颜色。
- `GitHubRepos.test.tsx`（用 `MemoryRouter`/`ApplicationRoutes` 或直接页面 + mock DesktopApi，尽量跟现有测试模式）：加载中→仓库列表真实数据；空列表提示设置路径；列表显示 freshness/诊断/PARTIAL coverage gap；同步按钮调用并更新、错误保留旧仓库并显示 alert/重新加载；详情加载真实字段与稳定 id、unknown 字段不编造、未找到错误+重试；`/github` 不再显示占位；导航子路由 active 可选。所有 `show`/按钮有 accessible name；`role=alert`/`status`。

验证（前端 agent）：`pnpm --dir apps/desktop build`（tsc + vite）、`pnpm --dir apps/desktop test`；只改前端文件，不改 `src-tauri`。若接口 Rust 端还没合入，测试 mock 即可，但 TypeScript 类型必须与契约一致。

## Task 3（review / docs / 整合）

- 每个实现任务后由独立 reviewer subagent 按 plan 和 diff 审查（spec compliance + code quality），发现 Critical/Important 由原 implementer/fix agent 修并重审。最后由 controller 做全量测试、检查 secret/日志、review final diff，更新 `README.md` 导航 + `GITHUB_INTEGRATION.md` 0026 实现段 + `DATA_MODEL.md` 新表说明 + 新增 `docs/design/github-repo-sync-0026.md`（可由小文档任务或 controller 做）。
- 合入 main：在 worktree 中先 commit 全部实现与文档、worktree clean；main 若有并发任务（0007 等）先 `git merge main` 到 feature 解冲突并重跑测试；main `git merge --no-ff feature/M3/0026-github-repo-sync`；通过 main task board API 逐项按真实证据勾选 0026 的 7 条验收并 complete；**不执行 push**。
