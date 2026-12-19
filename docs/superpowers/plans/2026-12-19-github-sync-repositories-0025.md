# GitHub 同步仓库显式选择实施计划（0025）

**Goal:** 连接 0024 的单账号 GitHub App 后，列出 App 实际安装且账号可访问的仓库；初始同步范围为空，用户逐个／批量明确加入，可软移除并幂等重选；任何授权／安装／审批／可见性错误都有真实原因和恢复动作，断连或撤销后不产生可调度目标。

**Architecture:** 新增 `GitHubRepositoryApi`（只读 `GET /user/installations` 与 `/user/installations/{id}/repositories`，带用户 access token，分页）和 `github_sync` 应用服务；`github_sync_repository` 只持久化选择（外部 repository_id 为稳定键，`removed_at` 软移除）。选择时重新读取安装／可访问目录做校验，绝不自选；`active_sync_repositories(db, now)` 仅在 GitHub 连接为 `CONNECTED`、刷新令牌未过期且 GitHub Source 启用时返回活跃选择，供 0026–0029 使用。

**Tech Stack:** Rust、SQLx SQLite、reqwest、async-trait、Tauri、React 19/TypeScript/Vitest。

## Global Constraints

- 只读 GitHub API：绝不调用 `PUT/DELETE /user/installations/{id}/repositories/{repo_id}`、安装修改、仓库设置、Issue／PR 写接口。
- 仅 `github.com` 单账号；token 只由 `GitHubAuthService::ensure_access_token` 在进程内取用，不进入响应／日志／DB／UI。
- 初始选择集必须为空；读取到可访问仓库不得自动加入。
- 只把「当前 App 安装且账号可访问」的仓库加入；未选中的可见仓库不进入 `active_sync_repositories`。
- 移除只写 `removed_at`，不删行；再次显式加入复用同一 `repository_id` 行。
- 断连／撤销／refresh 到期后 `active_sync_repositories` 返回空；选择记录保留为不可调度状态。
- 不实现 Repo 快照、PR、Issue 或 Activity 同步。
- 不推送 main；实现只在 `feature/M3/0025-select-github-sync-repositories` worktree 提交。

## 文件结构

- 新增 `apps/desktop/src-tauri/migrations/0008_github_sync_repositories.sql`：`github_sync_repositories`。
- 新增 `apps/desktop/src-tauri/src/github_repository_api.rs`：`GitHubInstallation`、`GitHubRepositoryInfo`、`GitHubRepositoryApiErrorKind`、`GitHubRepositoryApi` trait、`HttpGitHubRepositoryApi`（分页、错误分类、不记录 body）。
- 新增 `apps/desktop/src-tauri/src/github_sync_repository.rs`：`GitHubSyncRepository`、`list_active`、`upsert_many`、`remove_many`（soft）。
- 新增 `apps/desktop/src-tauri/src/github_sync.rs`：`GitHubRepositoryProblem`、`GitHubRepositoryCatalog`、`GitHubRepositorySelectionResult`、`list_selected_repositories`、`list_available_repositories`、`add_sync_repositories`、`remove_sync_repositories`、`active_sync_repositories`。
- 修改 `github_auth.rs`：新增 `GitHubAuthService::handle_api_unauthorized(now)`（401 时清 OS 凭据、标记 REAUTH_REQUIRED、SourceHealth PERMISSION_DENIED、记录失败 SyncResult；不重复重试）。
- 修改 `commands.rs` / `lib.rs`：四个 Tauri command：`list_github_sync_repositories`、`list_github_available_repositories`、`add_github_sync_repositories`、`remove_github_sync_repositories`。
- 修改 `apps/desktop/src/api.ts`：`GitHubAvailableRepository`、`GitHubRepositoryProblem`、`GitHubRepositoryCatalog`、`GitHubSyncRepository`、`GitHubRepositorySelectionResult` 及四个 `DesktopApi` 方法。
- 新增 `apps/desktop/src/pages/GitHubRepositorySelection.tsx`：挂在 `GitHubConnectionPanel` 已加载 connection 后；列已选范围、可勾选可用仓库、批量加入、逐行移除、刷新、错误／空／暂停状态。
- 修改 `GitHubConnectionPanel.tsx`：连接卡之后渲染 `GitHubRepositorySelection`，传入 `connection` 与 `onConnectionRefresh={() => void loadConnection()}`；保留 0024 所有行为。
- 新增 `apps/desktop/src/GitHubRepositorySelection.test.tsx`，更新四个既有 `makeApi` fixtures 与 `GitHubConnectionPanel.test.tsx` 的默认 API 方法；更新迁移版本断言为 7 及 schema 表列表新增 `github_sync_repositories`。
- 新增 `docs/design/github-sync-repository-selection-0025.md`，更新 README 导航、`GITHUB_INTEGRATION.md` 第 3 节、`DATA_MODEL.md`。

## Task 1：GitHub Repository API 客户端

- [ ] 新增 `github_repository_api.rs` 和 `tests/github_sync.rs` 的 `http_repository_api_uses_bearer_and_read_only_endpoints`（本机 mock server，只出现 GET）。
- [ ] `GitHubRepositoryApi` trait：
  - `list_installations(&self, access_token: &str) -> Result<Vec<GitHubInstallation>, GitHubRepositoryApiError>`
  - `list_installation_repositories(&self, access_token: &str, installation_id: &str) -> Result<Vec<GitHubRepositoryInfo>, GitHubRepositoryApiError>`
- [ ] `GitHubRepositoryApiErrorKind`：`Unauthorized`、`AccessBlocked`、`RateLimited`、`NotFound`、`Network`、`Server`、`Protocol`。`GitHubRepositoryApiError { kind }` 只带固定 kind，不带 body。
- [ ] `HttpGitHubRepositoryApi::with_base(api_base)`（生产默认 `https://api.github.com`；`new()` 失败返回 `github-client-unavailable`）：`reqwest` GET，`Authorization: Bearer <token>`、`Accept: application/vnd.github+json`、User-Agent、15 秒超时；401→Unauthorized；403 且 `x-ratelimit-remaining == "0"` 或存在 `retry-after`→RateLimited，否则 AccessBlocked；404→NotFound；429→RateLimited；5xx→Server；其他非 2xx→Protocol；网络错误→Network。
- [ ] 分页：`GET /user/installations?per_page=100&page=N`、`GET /user/installations/{installation_id}/repositories?per_page=100&page=N`；直到满 100 或累计达到 `total_count`；有上限（如 20 页）防失控。
- [ ] 解析最小字段：installation `id`, account.login（或 slug/name fallback）, `repository_selection`, `suspended_at != null`；repo `id`, `name`, `full_name`, `html_url`, `private`, `owner.login`，并标上 `installation_id`。id 转十进制 TEXT；不解析或保存无关 payload。

## Task 2：选择持久化与同步目标

- [ ] `0008_github_sync_repositories.sql`：
  `github_sync_repositories(repository_id TEXT PRIMARY KEY, installation_id TEXT NOT NULL, owner_login TEXT NOT NULL, name TEXT NOT NULL, full_name TEXT NOT NULL, html_url TEXT NOT NULL, private INTEGER NOT NULL CHECK(private IN (0,1)), selected_at INTEGER NOT NULL, removed_at INTEGER, updated_at INTEGER NOT NULL)`；`CREATE INDEX ... WHERE removed_at IS NULL`；没有 `ON DELETE` 依赖、没有物理删除入口。
- [ ] `github_sync_repository.rs`：`GitHubSyncRepository`（camelCase：`repositoryId`, `installationId`, `ownerLogin`, `name`, `fullName`, `htmlUrl`, `private`, `selectedAt`）。
  - `list_active`：`removed_at IS NULL ORDER BY lower(full_name), repository_id`。
  - `upsert_many` 在事务中 upsert：已 active 的行保留原 `selected_at`、刷新非秘密元数据；`removed_at` 行重新设 `selected_at=now`、`removed_at=NULL`；同一 id 不新增第二行。
  - `remove_many` 在事务中 `removed_at = COALESCE(removed_at, now)`、更新 `updated_at`；未知／已移除 id 幂等忽略。
- [ ] `active_sync_repositories(database, now)`：读取 `github_connection`；不存在／`status != CONNECTED`／`now >= refresh_expires_at` → 空；读取 `sources('github')`，不存在或 `enabled=0` → 空；否则返回 `list_active`。**不触发网络**；供 0026–0029 的调度读取。成功返回仅包含明确选中的活跃 repo，不含可见未选中的。 
- [ ] Rust 测试（fake API、注入 now）：`explicit_selection_starts_empty_and_only_selected_enters_active_targets`：catalog 返回 A/B/C，初始 selected/active 都空且未调用 add；`add(["A"])` 后 active 仅 A；`add(["B","C"])` 后 A/B/C；未选的 D 永不进入。

## Task 3：目录查询、校验与错误诊断

- [ ] `github_sync.rs` DTO：
  - `GitHubRepositoryProblem { code, message, installationId: Option<String> }`
  - `GitHubRepositoryCatalog { available: Vec<GitHubRepositoryInfo>, problems: Vec<GitHubRepositoryProblem>, fetchedAt: i64 }`
  - `GitHubRepositorySelectionResult { selected: Vec<GitHubSyncRepository>, problems: Vec<GitHubRepositoryProblem> }`
- [ ] `list_available_repositories(database, auth: &GitHubAuthService, api: &dyn GitHubRepositoryApi, now)`：
  1. `auth.ensure_access_token(now)`（复用 0024 刷新／reauth；错误原样返回）。
  2. `api.list_installations`；`Unauthorized` → `auth.handle_api_unauthorized(now)` 后返回 `Err(github-authorization-revoked)`；其他全局错误 → 固定 ProjectError（`github-access-blocked`、`github-rate-limited`、`github-network-error`、`github-server-error`、`github-protocol-error` 等）。
  3. 对每个 installation：`suspended` → problem `github-installation-suspended`（提示去 GitHub 恢复）并跳过；否则拉该 installation 的 repos。成功则加 available；`Unauthorized` 立即 handle 并返回 Err；其他错误 → problem（含 installation_id / 原因文案）并继续其它 installation，不丢弃已成功的结果。
  4. 可见仓库 dedupe 后按 `lower(full_name), repository_id` 排序；**不写 `github_sync_repositories`**。空 installations 返回 available=[]、problems=[]。
- [ ] `add_sync_repositories(database, auth, api, repository_ids, now)`：先去重非空；空输入→`github-no-repositories-selected`。调用 `list_available_repositories` 取目录（这一步同时验证 access token/安装）；只把确实出现在 available 的 id upsert（bulk，一次事务）；不在目录的 id 生成 `github-repository-not-available` problem（消息说明可能未安装 App、无权访问或组织审批未完成），不加入。合并目录 problems 返回 `GitHubRepositorySelectionResult`。**不调用任何 GitHub 写接口**。
- [ ] `remove_sync_repositories(database, ids, now)`：仅本地 soft remove，不要求已连接；返回最新 active selected。
- [ ] 错误文案/测试：
  - `installation_access_error_surfaces_org_approval_and_keeps_other_results`：一个 installation 成功、另一个 AccessBlocked；catalog.available 含成功项；problems 有 `github-installation-access-blocked` 且消息含“组织审批”“请在 GitHub 检查”可恢复动作；没有自动选择、未改连接。
  - `suspended_installation_is_not_listed_as_selectable`：suspended 项 problem code `github-installation-suspended`，其 repos 不被拉取。
  - `rate_limit_network_and_server_errors_do_not_revoke_credentials`：catalog 调用分别模拟 RateLimited/Network/Server → 对应 ProjectError codes；连接仍 CONNECTED、OS 凭据仍在、`handle_api_unauthorized` 未被触发。
  - `unauthorized_catalog_marks_reauth_clears_secret_and_blocks_sync`：API 返回 Unauthorized/401 → `handle_api_unauthorized` 清 OS 凭据、连接 REAUTH_REQUIRED、SourceHealth `PERMISSION_DENIED`（`github-authorization-revoked`），返回 `github-authorization-revoked`；`active_sync_repositories` 为空；之后 add/list 不再用旧 token。
  - `catalog_fetch_does_not_auto_select_or_expand_scope`：list_available 返回 A/B 后 selected/active 仍空。

## Task 4：移除、重选、断连

- [ ] `remove_is_soft_and_reselect_is_idempotent`：加入 A（记录原 selected_at）→ remove → active 空、list_selected 空；`SELECT removed_at` 非空且行仍存在；稍后 add A → 同一行数、selected_at=新 now、removed_at NULL、active 再含 A；重复 remove 幂等。
- [ ] `disconnect_or_reauth_blocks_active_targets_but_keeps_selection`：加入 A；`auth.clear_credentials(now)` → list_selected 仍 A、active 空、add/list_available 返回 `github-not-connected`；用 fake auth server 重新 device flow 成功后 active 恢复 A（单账号）；无效 refresh → `REAUTH_REQUIRED` → active 空；`set_source_enabled('github', false)` → active 空、enable 后恢复（可选）。
- [ ] `GitHubAuthService::handle_api_unauthorized(now)`：只在仍 CONNECTED 时执行一次：删除 OS 条目、`mark_reauth_required(github-authorization-revoked)`、SourceHealth PERMISSION_DENIED、写失败 SyncResult；已 REAUTH_REQUIRED/无连接幂等不重复写历史。

## Task 5：Tauri commands 与前端

- [ ] `commands.rs` / `lib.rs` 注册：
  - `list_github_sync_repositories() -> Vec<GitHubSyncRepository>`（本地）
  - `list_github_available_repositories() -> GitHubRepositoryCatalog`（需认证，走 API）
  - `add_github_sync_repositories(repository_ids: Vec<String>) -> GitHubRepositorySelectionResult`
  - `remove_github_sync_repositories(repository_ids: Vec<String>) -> Vec<GitHubSyncRepository>`
  每个联网命令构造 `OsCredentialStore`、`HttpGitHubTransport`、`HttpGitHubRepositoryApi`、`DeviceFlowRegistry` 与 `GitHubAuthService`；不返回 token。
- [ ] `api.ts` 可选：定义 `GitHubAvailableRepository`（repositoryId, installationId, ownerLogin, name, fullName, htmlUrl, private）、`GitHubRepositoryProblem`、`GitHubRepositoryCatalog`、`GitHubSyncRepository`、`GitHubRepositorySelectionResult` 与四个方法；对 `listGithub...` 命名与 Tauri command 映射一致。
- [ ] 先写 `GitHubRepositorySelection.test.tsx`（render 组件直接）：
  - 已连接且首次加载：selected 空、available A/B 渲染；未触发 add；每行 checkbox 默认未勾选；显示“尚未选择”空态。
  - 勾选 A+B 后点“将选中的仓库加入同步”→ `addGithubSyncRepositories(['repo-a','repo-b'])` 仅调用一次；返回 selected 后已选区显示 A/B，可用区不再提供它们；未选的 C 仍在 available 但不进 active（UI 通过 selected 列表体现）。
  - 单选逐个加入：勾选 C → add(['repo-c'])。
  - 已选区逐行“移除”→ `removeGithubSyncRepositories(['repo-a'])`；后 API 返回减少；A 重新出现在可用区（若在 catalog）并显示“已移除…历史数据保留” notice。
  - catalog problems（组织审批/AccessBlocked/suspended）在可用列表旁显示 message/code，且 other available 仍可选；不显示“已连接”误报。
  - catalog 错误：网络错误显示 error+重试；`github-authorization-revoked` 时调用 `onConnectionRefresh` 并显示原因。
  - 连接为 DISCONNECTED/REAUTH_REQUIRED：仍加载本地 selected；显示暂停说明，不调用 available API，不渲染可用仓库 checkbox；允许本地移除已选；不显示可加入按钮。
  - add 返回 problems 或 reject：显示在卡片内 `role=alert`，保留已有 selected；不自动重试。
  - 刷新按钮调用 `listGithubAvailableRepositories` 重新读取；空 catalog 显示明确“未发现 App 已安装的可访问仓库”+ 到 GitHub 检查安装/仓库访问/组织审批提示。
- [ ] 实现 `GitHubRepositorySelection.tsx`：自有 loading/error/空/暂停状态；`useEffect` 在 mount 和 `connection.state` 变化时加载 selected（始终）及 catalog（仅 CONNECTED）；`onConnectionRefresh` 在认证错误时调用；checkbox 与按钮、分组标题、table/list 语义、error 用 alert、notice 用 status；无 token/PAT/写 API 控件；不自动选择、不自动重试。
- [ ] 修改 `GitHubConnectionPanel.tsx`：已连接/已断开/需重新授权时在连接卡下方渲染 `GitHubRepositorySelection`（传 `connection` 与 `onConnectionRefresh`）。
- [ ] 更新 `GitHubConnectionPanel.test.tsx` 的 `makeApi` 默认方法（`listGithubSyncRepositories`、`listGithubAvailableRepositories`、`addGithubSyncRepositories`、`removeGithubSyncRepositories`）；更新 4 个既有 App/Projects 测试 fixtures 的 `DesktopApi`。
- [ ] 样式加 `styles.css`：同步范围区、仓库列表、checkbox、问题提示，沿用 tokens，响应式单列；无新设计变量。

## Task 6：文档、全量验证、提交与验收

- [ ] 新增 `docs/design/github-sync-repository-selection-0025.md`：API endpoints（GET only）、数据表与软移除、active_sync_repositories 的连接/过期/Source enabled 条件、错误种类与文案（AccessBlocked 涵盖组织审批待定、NotFound 安装卸载/不可访问、403 限流 vs 普通、401→reauth）、UI、测试清单、已知限制（不修改 GitHub 安装范围；审批 pending 无专用 REST 状态，由 403 可恢复提示表达；无 Repo/PR/Issue 同步）。
- [ ] 更新 README 导航、`GITHUB_INTEGRATION.md` 第 3 节（显式选择、初始空集、只读不修改安装）以及 `DATA_MODEL.md`（`github_sync_repositories`）。
- [ ] 跑 `cargo fmt --check`、全量 Rust 测试、`pnpm --dir apps/desktop test`、`pnpm --dir apps/desktop build`；`pnpm test:board` 记录既有失败。确保新测试覆盖迁移版本 7、schema 列表含 `github_sync_repositories`。
- [ ] 检查无 token／凭据／原始响应日志；worktree clean；提交 feature 分支。
- [ ] `git merge --no-ff` 到本地 main（若 main 有并发任务先 merge main 到 feature 并解冲突、重跑测试）；看板逐项勾选 0025 验收并完成；**不推送 main**。
