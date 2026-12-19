# GitHub device flow 与令牌生命周期实施计划（0024）

**Goal:** 为 `github.com` 单一账号实现 GitHub App device flow、OS 凭据库中的短期 user access token／refresh token、按需刷新、撤销／清除与 Source 诊断接入。

**Architecture:** 新模块 `github_auth` 是授权状态机与凭据生命周期的应用服务；`GitHubAuthTransport` 抽象 OAuth HTTP，`CredentialStore` 抽象 OS 凭据库，`DeviceFlowRegistry` 只在内存保存进行中的一次性 flow。新表 `github_connection` 只存凭据引用与非秘密元数据；secret 只写 `keyring` 的 Windows 凭据项。GitHub Source 在首次连接成功时惰性创建，健康／同步历史仍走 0011 的 `sources` 模型。Settings 新增 `GitHubConnectionPanel` 发起、轮询、取消、刷新、重新授权和清除。

**Tech Stack:** Rust、SQLx SQLite、`reqwest`（native-tls、form、json）、`keyring`（Windows native）、Tauri commands、React 19 + TypeScript + Vitest。

## Global Constraints

- 仅 `github.com`、仅 GitHub App device flow；不请求 OAuth App scope、不提供 PAT 输入、不增加第二个账号回退。
- device code 请求只带 `client_id` 与 `scope=offline_access`；不持有或使用 client secret、私钥、PAT。
- 不打印、不持久化、不返回给 UI：device_code、access_token、refresh_token。UI 只收 user_code／verification URI／过期时间／连接元数据。
- access token、refresh token 只写入 OS 凭据库；数据库只存引用、过期时间、错误码、同步记录。
- 只有 device flow 成功响应通过校验且凭据成功落入 OS 库后，才写连接状态和 Source Health。
- 失败不无限重试；授权失效后停止后续自动请求，提示重新授权。
- 不调用 GitHub mutation API；本机清除凭据不改写 GitHub 端授权，提示用户可到 GitHub 撤销。
- 自动化测试不访问真实 GitHub 或真实 OS 凭据库；使用 fake transport、内存凭据库与注入时钟。
- 不推送 main；实现只在 `feature/M3/0024-github-device-flow-token-lifecycle` worktree 提交。

## 文件结构

- 新增 `apps/desktop/src-tauri/migrations/0006_github_auth.sql`：`github_connection` 单行表（`provider='github.com'`、`credential_ref`、`status=CONNECTED|REAUTH_REQUIRED`、过期时间、last error、时间戳）。
- 新增 `apps/desktop/src-tauri/src/credential_store.rs`：`CredentialStore` trait、`CredentialStoreError`、`MemoryCredentialStore`（测试）、`OsCredentialStore`（keyring Entry）。
- 新增 `apps/desktop/src-tauri/src/github_auth.rs`：`OAuthPayload`、`GitHubAuthTransport`、`HttpGitHubTransport`、`GitHubAuthService`、DTO、flow 状态机、错误分类。
- 新增 `apps/desktop/src-tauri/src/github_auth_repository.rs`：连接元数据 CRUD、凭据引用常量、created/updated SQL；Source 状态通过 `SourceRepository` 既有方法写入。
- 修改 `sources.rs` / `source_repository.rs`：`GITHUB_SOURCE_ID`、`GITHUB_TTL_MS`（暂定 15 分钟，0034 校准）、惰性 ensure GitHub Source；`refresh_source('github')` 明确返回由授权服务管理的错误，避免误写 UNSUPPORTED；`SourceRepository::ensure_source` 新增。
- 修改 `lib.rs`：注册模块、`AppState.github_flows: DeviceFlowRegistry`、注册六个 GitHub command。
- 修改 `commands.rs`：`get_github_connection`、`begin_github_device_flow`、`poll_github_device_flow`、`cancel_github_device_flow`、`refresh_github_credentials`、`clear_github_credentials`；只构造生产依赖并调用服务，不暴露 token。
- 修改 `apps/desktop/src/api.ts`：`GitHubConnection`、`GitHubDeviceFlow`、`GitHubDeviceFlowPoll` 等类型与六个 `DesktopApi` 方法。
- 新增 `apps/desktop/src/pages/GitHubConnectionPanel.tsx`，在 `DiagnosticsPage` 内渲染；新增 `GitHubConnectionPanel.test.tsx`；`SourcesPanel.tsx` 对 GitHub 来源不提供手动刷新按钮，显示由连接面板管理。
- 修改四个现有前端 `makeApi` fixtures 增加六个方法；新增 Rust `tests/github_auth.rs`。
- 新增 `docs/design/github-device-flow-0024.md`，更新 `README.md` 导航、`GITHUB_INTEGRATION.md` 授权实现段落、`docs/design/sources-0011.md` TTL 表。

## Task 1：凭据存储抽象与 fake 测试设施

- [ ] 写 `tests/github_auth.rs` 的 `os_credential_store_contract_is_not_exercised_against_real_os`／内存 store 往返测试；凭据 JSON round-trip 只在内存 store，确认 `Debug` 输出不含 token（`OAuthPayload` 自定义 Debug 或已脱敏）。
- [ ] 新增 `credential_store.rs`：
  - `CredentialStoreError { message: String }`（固定文案，不含 secret）。
  - `trait CredentialStore: Send + Sync { fn load(&self) -> Result<Option<String>, CredentialStoreError>; fn store(&self, secret: &str) -> Result<(), CredentialStoreError>; fn delete(&self) -> Result<(), CredentialStoreError>; }`
  - `MemoryCredentialStore { inner: Mutex<Option<String>> }` 供测试。
  - `OsCredentialStore`：`keyring::Entry::new(CREDENTIAL_SERVICE, CREDENTIAL_ACCOUNT)`；`NoEntry` → `Ok(None)`；save `set_password`；delete `delete_credential` 且 NoEntry → Ok。
  - 常量：service `com.devdesk.desktop.github`、account `github.com/user-access`、ref `github.com/user-access`。
- [ ] `Cargo.toml` 增加 `keyring = { version = "3.6.3", default-features = false, features = ["windows-native"] }`、`reqwest = { version = "0.13.5", default-features = false, features = ["json","native-tls","form"] }`、`async-trait = "0.1"`、`tokio` 增加 `net`/`io-util`（若测试需要）；使用共享 C 盘 target 目录构建。

## Task 2：OAuth transport 与 device flow 状态机

- [ ] `github_auth.rs` 定义 `OAuthPayload`（所有字段公开，`Default + Deserialize + Clone`，自定义 `Debug` 隐藏 token），`GitHubTransportError`（`Network`、`RateLimited`、`Server`、`Protocol`，Display 固定文案），`#[async_trait] trait GitHubAuthTransport` 三方法：`request_device_code(client_id)`、`poll_access_token(client_id, device_code)`、`refresh_access_token(client_id, refresh_token)`。
- [ ] `HttpGitHubTransport::new()` 使用 `reqwest::Client`（15s 超时、User-Agent），`oauth_base` 可注入；`POST {base}/login/device/code` form `client_id + scope=offline_access`；`POST {base}/login/oauth/access_token` form 分别为 `client_id + device_code + grant_type=urn:ietf:params:oauth:grant-type:device_code` 和 `client_id + refresh_token + grant_type=refresh_token`；不发送 client_secret。非 2xx：429 → RateLimited、5xx → Server、其他尝试 JSON 或 Protocol；不记录请求体／响应体。
- [ ] `GITHUB_CLIENT_ID = "Iv23liMYJd5Ovjjl3CAg"`（0023 记录的非秘密值）、`GITHUB_OAUTH_BASE = "https://github.com"`。
- [ ] `DeviceFlowRegistry`：`Mutex<Option<PendingDeviceFlow>>`，字段 `flow_id, device_code, user_code, verification_uri, expires_at, interval_seconds`；replace/get/clear_if/update_interval；不序列化、不打印。
- [ ] DTO：`GitHubDeviceFlowView { flowId,userCode,verificationUri,expiresAt,intervalSeconds }`；`GitHubDeviceFlowStatus { PENDING,SLOW_DOWN,CONNECTED,EXPIRED,DENIED,ERROR }`；`GitHubDeviceFlowPoll { status,intervalSeconds,reason,connection }`；`GitHubConnectionView { state:DISCONNECTED|CONNECTED|REAUTH_REQUIRED, connectedAt, accessExpiresAt, refreshExpiresAt, lastRefreshedAt, lastError: SourceReason|null, needsRefresh }`。
- [ ] `begin_device_flow(now)`：已连接（有效或待刷新）→错误 `github-already-connected`；transport 校验 `device_code/user_code/verification_uri/expires_in>0/interval>0`；写 registry；返回 view（无 device_code）。HTTP/错误 payload → 固定 ProjectError code/message。
- [ ] `poll_device_flow(flow_id, now)`：无匹配 flow → `github-flow-not-found`；`now >= expires_at` 本地过期并清 flow；`authorization_pending` → PENDING；`slow_down` → 新 interval = payload.interval 或旧+5，更新 registry 并返回 SLOW_DOWN；`expired_token` → EXPIRED；`access_denied` → DENIED；`device_flow_disabled` 等 → ERROR；成功必须先校验 token_type=bearer、非空 access/refresh、`expires_in>0`、`refresh_token_expires_in>0`，再走本计划 Task 3 的持久化，成功才清 flow 并返回 CONNECTED。

## Task 3：持久化、Source 接入与刷新／撤销

- [ ] Migration `0006_github_auth.sql`：`github_connection` 单行 `id='primary'`、provider CHECK `github.com`、credential_ref、status CHECK CONNECTED/REAUTH_REQUIRED、connected_at/access_expires_at/refresh_expires_at NOT NULL、last_refreshed_at、last_error_code/message、updated_at。
- [ ] `github_auth_repository.rs`：`get_connection`、`save_connected`（upsert，connected_at 仅首次或重新授权时设为 now，新 expiry、清 error）、`mark_reauth_required`、`mark_transient_error`（保留状态和过期信息，仅 last error + updated_at）、`delete_connection`；所有查询只映射非秘密列。
- [ ] `sources.rs` 增 `GITHUB_SOURCE_ID = "github"`、`GITHUB_TTL_MS = 900_000`；`SourceRepository::ensure_source` 用 `INSERT OR IGNORE` 创建（首次默认 enabled=1、health UNKNOWN），保留既有 enabled；`refresh_source` 对 GITHUB 在健康检查前返回 `source-managed-by-github-auth`。
- [ ] `GitHubAuthService` 方法（生产依赖：DB、`&dyn CredentialStore`、`&dyn GitHubAuthTransport`、`&DeviceFlowRegistry`、client_id）：
  - `connection(now)`：读连接行 + store；无行 → DISCONNECTED；REAUTH_REQUIRED → REAUTH_REQUIRED；credential 缺失／JSON 损坏 → 计算 REAUTH_REQUIRED（必要时确保 `github_connection` 状态与 Source Health 更新：缺失 → SourceHealth UNAVAILABLE/reason `github-credential-missing`）；`now >= refresh_expires_at` → REAUTH_REQUIRED/reason `github-credential-expired`、SourceHealth PERMISSION_DENIED、记录失败 SyncResult `github-credential-expired`；`now >= access_expires_at` → CONNECTED + needsRefresh=true；否则 CONNECTED。
  - 成功连接／重新授权：保存 OS credential 后写连接元数据、ensure GitHub Source、`record_health(AVAILABLE, checked_at=now)`、写一个无 coverage 的 SUCCEEDED SyncRecord（0024 仅凭据检查，不宣称 Repo 数据 FRESH）。DB 失败时尽量删除刚写入的 OS secret。
  - `ensure_access_token(now) -> Result<String, ProjectError>`：无连接→`github-not-connected`；REAUTH_REQUIRED→`github-reauth-required`（不再发请求）；store 缺失／损坏→状态改 REAUTH_REQUIRED、SourceHealth UNAVAILABLE、失败 SyncResult→Err `github-credential-missing`；refresh expiry 到→REAUTH_REQUIRED、SourceHealth PERMISSION_DENIED、失败 SyncResult、删除 stale secret→Err `github-credential-expired`；access 未过期→返回当前 access token；过期→调 `refresh_access_token(client_id, refresh_token)`。
  - 刷新成功必须：校验新 payload（同 device flow）→ 保存新 credential（覆盖唯一 OS 条目）→ 更新连接 metadata（新 expiries、last_refreshed_at、清 error、CONNECTED）→ SourceHealth AVAILABLE + 无 coverage SUCCEEDED 同步。旧 token 不再在 store；旧的 access/refresh 不应出现在 DB 或响应里。
  - 刷新返回 `bad_refresh_token`（也处理 401 类未授权响应）→ 删除 OS secret，连接 REAUTH_REQUIRED + last_error `github-authorization-revoked`，SourceHealth PERMISSION_DENIED + 记录 FAILED SyncResult；返回 Err `github-reauth-required`，之后无自动重试。网络／429／5xx → 保留 store 与连接状态，只记录 FAILED SyncResult（`github-network-error`/`github-rate-limited`/`github-server-error`）且**不改 SourceHealth**，返回对应 ProjectError，UI 保留已连接数据。
  - `refresh_credentials(now)`：调用 `ensure_access_token`；错误原样返回，成功返回 `connection(now)`。
  - `clear_credentials(now)`：删除 OS secret（NoEntry 也成功）、删除 `github_connection` 行、SourceHealth 改 UNKNOWN + reason `github-disconnected`（不删 source、不删 sync 历史、不远程撤销）；返回 DISCONNECTED view。幂等。
  - `classify_github_http_failure(status: u16, rate_limited: bool) -> GitHubHttpFailureKind`：401→Unauthorized；403+rate_limited→RateLimited、否则 PermissionDenied；429→RateLimited；5xx→Server；其他→Other；用于区分限流／普通失败与授权失效（至少测试）。
- [ ] `tests/github_auth.rs` 用 `FakeGitHubAuthServer`（`VecDeque<Result<OAuthPayload, GitHubTransportError>>` 队列 + 调用日志）和 `MemoryCredentialStore`、注入时间，覆盖：
  - 起始 flow 只返回 user code 等非秘密字段；未成功 poll 前连接 DISCONNECTED、无 GitHub Source。
  - pending→slow_down→success；失败／过期／拒绝不标 connected；取消后 poll 返回 flow-not-found；已连接再次 begin 返回 already-connected。
  - 成功 token 只进内存 store；`connection`/`poll`/`SourceView` 的 JSON 和 SQLite 文件字节（WAL checkpoint 后）不含 access/refresh/device token。
  - 访问 token 过期边界触发 refresh；新 token 覆盖旧 token；旧 token 从 store 消失；expires 更新。
  - 刷新网络／限流错误保留凭据、连接与 SourceHealth，只留下 FAILED SyncResult；无 reauth。
  - `bad_refresh_token` 清凭据、REAUTH_REQUIRED、SourceHealth PERMISSION_DENIED、SyncResult 失败；之后 ensure 不发新请求（无无限重试）；重新授权成功恢复。
  - 本地 refresh expiry 到期 → 无网络、REAUTH_REQUIRED/`github-credential-expired`、SourceHealth PERMISSION_DENIED；缺失凭据 → REAUTH_REQUIRED/`github-credential-missing`、SourceHealth UNAVAILABLE。
  - clear 幂等：OS 无凭据、连接行删除、SourceHealth UNKNOWN/`github-disconnected`，Source 和同步历史保留。
  - HTTP failure classifier：403 rate-limited 与普通 403 区分，429/5xx 不判 auth revoked。

## Task 4：Tauri commands、API 与 Settings UI

- [ ] `AppState` 加 `github_flows: DeviceFlowRegistry`（默认 new）；`lib.rs` 注册新模块与六个 command：
  `get_github_connection`、`begin_github_device_flow`、`poll_github_device_flow`、`cancel_github_device_flow`、`refresh_github_credentials`、`clear_github_credentials`。
  每个 command 从 `state.database()`、`OsCredentialStore`、`HttpGitHubTransport`、`state.github_flows()` 构造 service；耗时用 `application::unix_time_ms()`；返回 ProjectError 固定文案，无 token。
- [ ] `api.ts` 类型与方法：`GitHubConnectionState`、`GitHubConnection`、`GitHubDeviceFlow`、`GitHubDeviceFlowStatus`、`GitHubDeviceFlowPoll`；六个 invoke（camelCase args `flowId`）。
- [ ] 先写 `GitHubConnectionPanel.test.tsx`，使用 fake timers 与 mock API：
  - 初始 DISCONNECTED：显示「连接 GitHub」、只读权限/单账号边界说明；点击后展示 userCode、verificationUri、有效期时间、等待状态和取消按钮；未成功 poll 不显示已连接。
  - poll PENDING 保持等待；SLOW_DOWN 的 intervalSeconds 改变下一次调度；CONNECTED 后才切换为已连接并展示到期时间；EXPIRED/DENIED/ERROR 清掉一次性码并显示原因和可重试按钮。
  - 取消调用 cancelGitHubDeviceFlow(flowId) 并清除 pending；重新授权可再次 begin。
  - CONNECTED 显示单账号、access/refresh 到期时间、needsRefresh 提示；点击刷新调用 refreshGitHubCredentials；错误时保留连接信息并显示 `role=alert`。
  - REAUTH_REQUIRED 显示 lastError + 「重新授权」+「清除本机凭据」；clear 调用 clearGitHubCredentials 并变回 DISCONNECTED；提示“只清除本机凭据，不替用户在 GitHub 撤销”。
  - 不渲染 token 或任何 token 输入框（无 PAT 输入）；列表加载错误有重试。
- [ ] 实现 `GitHubConnectionPanel.tsx`：挂载 load；begin->flow state；setTimeout 递归轮询（用 returned intervalSeconds，慢速时重排；unmount/cancel 清理；网络错误停止并提示）；状态切换只以 poll CONNECTED 或 get connection 返回为准；显示本地化时间（复用 `projectFormat`）；`role=status`/`role=alert`、键盘可用、复用 `Button`/`StatePanel`/`StatusBadge` 与现有 tokens；`verificationUri` 用 `target=_blank rel=noreferrer` 链接；「取消等待」「复制配对码」（用现有 clipboard helper）可选。
- [ ] `DiagnosticsPage.tsx` 在 SourcesPanel 上方/下方渲染 `<GitHubConnectionPanel api={api} />`；`SourcesPanel` 对 `sourceType === 'GITHUB'` 不渲染手动刷新按钮（显示“授权与刷新由 GitHub 连接管理”）；补充/调整 SourcesPanel 测试与四个既有 makeApi fixtures。
- [ ] `styles.css` 增 GitHub 连接面板样式，沿用现有 tokens；响应式。

## Task 5：文档与完整验证

- [ ] 新增 `docs/design/github-device-flow-0024.md`：授权流、OS 凭据引用与 JSON 布局（不写真实 token）、连接状态/错误码表、Source Health 映射、device flow 轮询/取消/expiry 边界、刷新轮换、撤销/清除语义、单账号约束、HTTP 分类、UI 与测试清单、已知限制（无真实 GitHub 自动测试、无 repo sync、无远端 revoke、无自动重试）。
- [ ] 更新 `README.md` 导航、`GITHUB_INTEGRATION.md` 第 2 节（具体实现+链接）、`docs/design/sources-0011.md`（GitHub Source 惰性创建、TTL 暂定 15 分钟）。
- [ ] 跑 `cargo fmt --check`、全量 Rust 测试、`pnpm --dir apps/desktop test`、`pnpm --dir apps/desktop build`、`pnpm test:board`（记录已有失败）。
- [ ] 检查 git status clean，提交到 feature 分支；main 合并前先合并 main 最新（处理 0006 等并发任务冲突），重新跑测试；`git merge --no-ff` 合入 main；仅通过看板逐项验收并完成 0024；**不推送 main**。
