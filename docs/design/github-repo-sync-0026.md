# GitHubRepo 基础同步与稳定身份（0026）

0026 只对 0025 明确选中、且当前连接可调度的 GitHub 仓库同步 Repository 基础快照，并建立以 GitHub 外部 Repository ID 为身份的事实源。它不实现 Pull Request、Issue、Review、远端 Branch、ProjectRepo 匹配（0027）或 GitHub Activity（0028–0030）。

## 1. 稳定身份与数据表

迁移 `apps/desktop/src-tauri/migrations/0009_github_repos.sql` 新增 `github_repos`：

| 列 | 说明 |
|---|---|
| `repository_id` | **主键**；GitHub 外部 Repository ID 的十进制 TEXT（`id`，例如 `"1296269"`），不是 `full_name` 或 URL |
| `installation_id` | 产生该快照的 GitHub App 安装 ID（TEXT） |
| `owner_login`、`name`、`full_name`、`html_url` | 当前显示身份，可随改名／转移更新 |
| `description`、`private`、`fork`、`archived`、`visibility`、`default_branch` | 只读仓库元数据；`description`／`default_branch` 可为 NULL，UI 诚实显示未知／无描述 |
| `source_created_at`、`source_updated_at`、`source_pushed_at` | GitHub 返回的语义时间，UTC Unix 毫秒、可空；仅作**来源元数据**，`updated_at` 不是事件时间，0026 不写 ActivityEvent |
| `etag` | 最近成功条件请求的校验器／等价游标；只在成功批次提交后推进 |
| `first_seen_at` | 本地首次见到该仓库快照的时间，后续更新保留 |
| `last_synced_at` | 最近一次保存 **200 快照内容**的时间；304 不推进 |
| `last_confirmed_at` | 最近一次成功确认（200 或 304）的时间，用于鲜度计时 |

`idx_github_repos_full_name` 仅用于展示排序／查询，不参与身份判断。来自 SSH／HTTPS remote 的 URL 差异不会产生对象——0026 不按 remote 建 GitHubRepo，唯一入口是已选仓库同步返回的 `repository_id`。

### 改名、转移与身份不匹配

- 若 `GET /repos/{old owner}/{old name}` 因改名／转移返回同一外部 `id` 的 200 快照：按 `repository_id` upsert 同一行，更新 owner/name/full_name/html_url 等当前元数据；并在**同一事务**更新 `github_sync_repositories` 中同 id 行的 `owner_login/name/full_name/html_url/updated_at`（保留 `selected_at`、`removed_at`、`installation_id`），后续同步和设置页随之使用新名字。不新增第二行。
- 若 200 返回的 `id` 与请求的已选 `repository_id` 不同：视为 `github-repo-identity-mismatch` 失败，不写快照、不改 ETag，防止旧名字被其他仓库复用后误覆盖原身份。
- 304 只确认既有快照：要求当前已有 `github_repos` 行，否则记为 `github-repo-snapshot-missing` 失败。304 只更新 `etag`（响应带新值时）与 `last_confirmed_at`；`last_synced_at` 与快照字段不变。

## 2. 只读 API 与状态分类

`github_repo_api.rs` 定义独立的只读 trait `GitHubRepoApi`，生产实现 `HttpGitHubRepoApi`:

- 仅发送 `GET {https://api.github.com}/repos/{owner}/{name}`（测试可注入 loopback base）；owner／name 作为 path segment 编码，仅 GET。
- header：`Authorization: Bearer <token>`（token 由 `GitHubAuthService::ensure_access_token(now)` 在进程内取得；DTO／DB／错误／日志不含 token）、`Accept: application/vnd.github+json`、固定 User-Agent、15 秒超时；已有 ETag 时带 `If-None-Match`。
- 200 → 解析最小 JSON 快照：`id`（i64 转十进制文本）、`owner.login`、`name`、`full_name`、`html_url`、`description`、`private`、`fork`、`archived`、`visibility`、`default_branch`、`created_at`／`updated_at`／`pushed_at`（ISO-8601 → UTC 毫秒；缺失保持 NULL）。缺必填字段／解析失败 → `Protocol`。
- 304 → `not_modified=true`、`snapshot=None`，读取响应 ETag（可空）。
- 401 → `Unauthorized`；403 且 `x-ratelimit-remaining == "0"` 或存在 `retry-after` → `RateLimited`，其他 403 → `PermissionDenied`；404 → `NotFound`；429 → `RateLimited`；5xx → `Server`；网络失败 → `Network`；其他非 2xx → `Protocol`。`RateLimited`／`Server` 尽量解析 `retry-after` 整数秒。

| 失败种类 | coverage reason code | 行为 |
|---|---|---|
| Unauthorized（401） | `github-authorization-revoked` | 调 `GitHubAuthService::handle_api_unauthorized(now)`（清本机 OS 凭据、连接 `REAUTH_REQUIRED`、SourceHealth `PERMISSION_DENIED`、写 0024 失败记录）；当前及剩余 scope 都记失败；本批不回写 AVAILABLE；写完本批 coverage 后返回 Err code `github-authorization-revoked`，不继续请求 |
| PermissionDenied（403 非限流） | `github-permission-denied` | 只该 repo 失败；不改连接／SourceHealth |
| RateLimited（429 或 403 限流） | `github-rate-limited` | 不自动重试；**停止本批后续请求**，剩余 scope 同样记 rate-limited；message 在可得时含“N 秒后重试” |
| NotFound（404） | `github-repository-not-found` | 只该 repo 失败，不删旧快照／不撤权 |
| Network／Server | `github-network-error`／`github-server-error` | 仅这两种做有界重试，之后只该 repo 失败 |
| Protocol | `github-protocol-error` | 只该 repo 失败 |
| 200 的 id 不等于已选 id | `github-repo-identity-mismatch` | 不覆盖快照、不推进 ETag |
| 304 但本地无快照 | `github-repo-snapshot-missing` | 不创建空快照，记失败 |

## 3. 同步协调器与批次原子性

`github_repo.rs::sync_selected_github_repos(db, auth, api, now, policy)`：

1. 目标只来自 `github_sync::active_sync_repositories(db, now)`：0025 中 `removed_at IS NULL` 的显式选择，且 GitHub 连接 `CONNECTED`、refresh 未过期、GitHub Source 启用。列表为空 → `github-no-active-repositories`，不写 SyncRecord、不调用 API。未选中的可见仓库永远不会被请求或写入。
2. `auth.ensure_access_token(now)` 取进程内 token（必要时按 0024 规则刷新；错误直接向上传递，不在本函数重试）。
3. 先**只读预取**全部选中仓库：读取当前 `github_repos` 行（若有）的 etag／是否存在快照；逐个 `api.get_repository(..., etag)`；`Network`／`Server` 按 `GitHubRepoSyncPolicy { max_attempts, retry_backoff_ms }` 重试（默认总尝试 2 次、间隔 300ms；测试传 0 间隔），其余错误不重试。所有 fetch 结果先收集，不写库。
4. 把成功结果规划为 `PlannedRepoWrite`：200 且 id 匹配 → `Snapshot`；304（已有快照）→ `Confirm`。每个 repo 产生一个 scope `github_repo:<repository_id>` 的 `NewCoverage`：成功→`refreshed=true, confirmed_at=now`；失败→`refreshed=false, confirmed_at=NULL, reason`。失败不会覆盖旧快照／旧 ETag／旧确认时间。
5. 预取结束后开启**一个** SQLite 事务：应用全部快照 upsert／304 确认、选择表 identity 元数据更新，写入一条 GitHub Source `SyncRecord` 和全部 coverage，并（若有任何 refreshed 且不是 401 路径）把 SourceHealth 置 `AVAILABLE`。`sync_selected_github_repos` 的 `insert_sync`／`record_health` 也使用事务内 helper；任何一步失败回滚整个批次，快照、ETag、确认时间与记录均不部分提交。关于 401：`handle_api_unauthorized` 的授权状态转换发生在本批事务之前（它是用户可见的 reauth 状态，必须独立持久化）；本批事务不会再用 AVAILABLE 覆盖它。
6. 结果：全部 refreshed → `SUCCEEDED`；部分 → `PARTIAL`；全部失败 → `FAILED`（error 取首个未刷新 reason 或 `github-repo-sync-failed`）。失败非 401 时**不改 SourceHealth**；Source 的健康只在有成功响应证据时置 AVAILABLE，或由 401 的 reauth 处理置 PERMISSION_DENIED。成功但未变化（304）只推进 ETag（响应带新值时）与 `last_confirmed_at` 和 coverage，不推进 `last_synced_at`、内容变化时间或 ActivityEvent。
7. 401 情况：本批所有 scope 都有失败 coverage（当前 401 与之后未请求的 scope 都是 `github-authorization-revoked`）并写入，事务提交后返回 `Err(github-authorization-revoked)`；已被 401 清掉的本机凭据不会被后续请求重新使用。
8. 返回 `GitHubRepoSyncOutcome { source, repos, refreshed, failed }`。除了 401 的 `Err`，单个 repo 失败不抛出，由 `source.latest_sync.coverage` 与每 repo 的 `lastSyncError` 展示。

### 顺序与游标

- `source_sync_records` 的同一 `started_at`（注入 `now`）并列时按 SQLite **rowid DESC**（最后插入者优先）取最新，避免 0024 在同时刻写入的无 coverage 认证记录随机盖过本批仓库 coverage；`list_history` 与 `latest_scope_coverages` 都使用 `started_at DESC, rowid DESC`，而 `scope_confirmations` 的口径是每个 scope 的 `MAX(confirmed_at)`（不依赖行顺序）。
- 200 快照事务提交时一并保存新 ETag；304 只有在该 repo 已有快照并成功提交后才更新 ETag／确认时间。失败／回滚不推进游标。
- 重复同步同一状态：按 `repository_id` upsert 幂等，不产生第二行、不产生 ActivityEvent；首次发现仅建基线。GitHub `updated_at` 只保存在 `source_updated_at` 作为来源元数据，不用于事件发生时间（本任务没有 GitHub Activity 写入）。

## 4. Source 集成与鲜度

- `sources.rs::build_source_view` 的 GitHub 分支现在为每个活跃的已选仓库生成一个 `SourceScopeView`：`scope_key=github_repo:<repository_id>`、`scope_label="GitHub 仓库 · <full_name>"`、`last_confirmed_at` 取 coverage 最新确认（scope_confirmations）、`freshness=evaluate_freshness(now, last_confirmed_at, row.refresh_ttl_ms)`（GitHub Source 惰性创建时即用 `GITHUB_TTL_MS`）、`refreshed_in_latest` 取最新 SyncRecord 中该 scope 的 `refreshed`、`reason` 为未刷新时的 coverage 原因。Source 汇总鲜度仍取当前 scope 的最弱值（任一 UNVERIFIED→UNVERIFIED；否则任一 STALE→STALE；否则 FRESH），不会让一个新鲜子集掩盖未确认或过期范围。
- 0034 终值为 `GITHUB_TTL_MS = 30 分钟`、Source 刷新周期 15 分钟（见 [0034 校准记录](performance-ttl-calibration-0034.md)），不是 SLA；`last_confirmed_at` 是新确认的 scope 计时，部分同步未刷新 scope 保留旧确认时间。
- `GitHubRepoView`（列表／详情 DTO）字段与数据库及来源对应：`freshness` 由当前 `last_confirmed_at` 与 `GITHUB_TTL_MS` 计算；`last_sync_result`／`last_sync_error` 来自该 repo scope 的最近一条 coverage（不依赖可能被认证记录插入的最新源记录）；`first_seen_at`／`last_synced_at`／`last_confirmed_at` 原样返回。`get_github_repo` 不存在时 `github-repo-not-found`。
- 同步成功后 Source Health `AVAILABLE`（除非 401），新 scope coverage `refreshed=true` 时 `FRESH` 直到超过 TTL；失败本身不立即把仍在 TTL 内数据改 `STALE`，TTL 过期后由时间自然判定。Source 的 `latest_sync` 在刷新后可能是 auth-only 记录（无 coverage），UI 的“最近一次同步”诊断在此情况明确显示“没有覆盖明细（未记录范围）”，不会冒充无缺口。 

## 5. IPC 与 Settings／GitHub 页面

Tauri commands（`commands.rs` / `lib.rs`）：
- `list_github_repos() -> Vec<GitHubRepoView>`：仅读本地 `github_repos` 与 scope coverage；不访问网络。
- `get_github_repo(repository_id) -> GitHubRepoView`。
- `sync_github_repos() -> GitHubRepoSyncOutcome`：构造 `OsCredentialStore`、`HttpGitHubTransport`、`HttpGitHubRepoApi` 与 `GitHubAuthService` 后调用同步协调器；错误 `github-no-active-repositories` / `github-authorization-revoked` 等经 ProjectError 返回，无 token。

`api.ts` 对应 camelCase 类型 `GitHubRepo`、`GitHubRepoSyncOutcome` 及 `listGithubRepos`／`getGithubRepo`／`syncGithubRepos`。

前端：
- `App.tsx` 从 `PLACEHOLDER_KEYS` 移除 `github`，新增真实路由 `/github`（`GitHubPage`）与 `/github/:repositoryId`（`GitHubRepoDetailPage`）；`AppShell` 导航在 `/github/:id` 保持 GitHub active。其他未接入导航仍是诚实占位页。
- `GitHubPage`：挂载时并发 `listGithubRepos` + `listSources`（`Promise.allSettled`）；独立 loading／error／retry／empty 状态；来源诊断区（仅取 id `github` 的 Source）分开展示健康、最新同步结果、未覆盖 coverage（scopeLabel、message、code）、最后成功确认、鲜度、历史条数（最近 5 条），无 Source 时明确“未初始化／未连接”而不伪造健康。仓库列表展示 fullName、描述或「无描述」、public/private、archived/fork、freshness（原始枚举+中文）、最近确认、单 repo 最近同步结果与错误、查看详情链接。同步按钮调用 `syncGithubRepos`，busy/loading 时禁用；成功用返回 outcome 更新 `repos` 与 `source` 并提示同步数量；错误显示 `role=alert`，保留已加载仓库并做**一次**有界 reload，不自动循环重试。空列表提示到 Settings 的 GitHub 连接／同步仓库范围选择后回来同步。
- `useGithubRepos.ts`：请求 generation／mounted／sync-in-flight 守卫，旧请求结果不会覆盖较新的同步结果或重试结果；sync 期间不会被旧 load 回写。`GitHubRepoDetailPage` 用 generation + 路由 id 守卫，参数变化后旧 id 的迟到响应不会渲染到新路由。
- `GitHubRepoDetailPage`：展示稳定身份 `repositoryId`（明确不是名称／URL）、`installationId`、ownerLogin、name、fullName、htmlUrl 链接、描述、visibility/private、archived/fork、defaultBranch（NULL→“未提供”）、sourceCreatedAt/sourceUpdatedAt（标明只作来源元数据、不是事件时间）/sourcePushedAt（NULL→未提供，不编造）、firstSeenAt/lastSyncedAt/lastConfirmedAt、freshness、lastSyncResult、lastSyncError 与 GitHub Source 健康；加载／错误／重试，返回列表。无任何写操作按钮，详情无评审／PR／Issue／token 信息。
- 样式复用共享 `ui.tsx`、`styles.css` tokens 与 `sourceFormat.ts` 共享格式映射；无远程资源。`GitHubConnectionPanel` 与 `GitHubRepositorySelection` 保留 0024／0025 行为；GitHub 页的同步动作只读，GitHub App 安装范围仍由 GitHub 侧管理。

## 6. 验证、已知边界

- Rust `tests/github_repos.rs` 18 个测试（fake API／内存凭据／注入 now，另含 loopback HTTP）：首次同步只取已选、未选中不请求；ETag 304 只确认不覆盖快照／不推进 last_synced；改名转移同 id 更新两表、不产生第二行；身份不匹配不覆盖；部分失败只刷新成功 scope、失败保留旧快照／ETag／确认；全部失败不改 SourceHealth；有限重试（Network／Server）与 RateLimit 停止后续请求；401 分批覆盖、清凭据、REAUTH_REQUIRED、PERMISSION_DENIED（含先成功后 401 回归）；403 非限流不撤销；batch 单事务与失败回滚（含 coverage 插入失败触发回滚，验证无快照／ETag／确认／选择元数据／历史部分推进）；token 刷新后的 `latest_sync` 为带 coverage 的 PARTIAL 批次（rowid 顺序）；断开／停用后无 active targets；list/get view、Source scopes 与 `github-repo-not-found`；HTTP GET-only／Bearer／If-None-Match／304／状态分类／时间解析／路径编码；迁移版本 9 与 schema 列表更新。
- 前端 `GitHubRepos.test.tsx` 18 个测试：列表 loading／错误／重试／空态／来源缺失诚实提示；来源诊断三轴与未覆盖 gaps；同步 busy／成功 outcome／部分成功／失败保留旧数据且仅一次 reload；空 coverage 不冒充无缺口；旧请求迟到不覆盖新状态；详情真实字段、稳定 ID、null 诚实显示、未找到错误与重试、路由切换旧响应不串页；导航 active；无 token／PAT 输入。
- **不做**：GitHub mutation／GitHub App 安装范围修改；PR／Issue／Review／远端 Branch；ProjectRepo ↔ GitHubRepo 匹配确认（0027）；GitHub Activity（0028–0030）；自动定时调度（当前只有用户点击的 GitHub 页手动同步；0024 的 `refresh_source('github')` 仍由 GitHub auth 管理，不用于仓库同步）；真实 GitHub 网络自动测试留给 0035 人工验收。
- 0034 起同步在 `sources::GITHUB_TTL_MS`（30 分钟）下判定鲜度，Source 刷新周期为 15 分钟。首次同步只建立基线，不写事件；`updated_at` 在此只保留为来源元数据，不是发生时间。
- 列表展示 `github_repos` 中所有已保存快照（包括用户之后从当前同步范围移除、但历史仍保留的仓库）；当前调度目标仍只来自 `active_sync_repositories`，不会继续采集已移除项。本任务未额外添加“已不在当前同步范围”的展示标记，可作为后续 UX 增强。
