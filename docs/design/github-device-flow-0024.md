# GitHub device flow 与令牌生命周期（0024）

0024 为 `github.com` 上的单个 GitHub App 账号建立授权与凭据生命周期。它只做授权和凭据维护，不执行仓库／PR／Issue 同步（0025–0030），因此 GitHub Source 的 `history` 只记录授权检查，当前 coverage 为空，Data Freshness 保持 `UNVERIFIED`。

## 1. 非秘密配置与边界

- Client ID：`Iv23liMYJd5Ovjjl3CAg`（0023 记录；客户端公开标识，不是凭据）。App 为 DevDesk-Jacksonhua，只使用 `github.com`。
- OAuth 基址固定为 `https://github.com`；不提供 OAuth App、PAT 输入、第二个账号或 GitHub Enterprise Server 回退。
- Device code 请求只发送 `client_id` 与 `scope=offline_access`；该 scope 是 GitHub App 唯一支持的值，确保返回过期 user access token 与 refresh token。权限由 App 注册的 Metadata／Pull requests／Issues 只读集合控制，客户端不传其他 scope。
- Token、refresh token、device_code 不进入 SQLite、配置、日志、UI 或任何 IPC 返回值。`device_code` 只在进程内 `DeviceFlowRegistry` 中；access／refresh token 只进入 OS 凭据库。

## 2. 凭据存储

`credential_store.rs` 定义 `CredentialStore` trait：`load -> Option<secret>`、`store(secret)`、`delete()`，错误只带固定文案，不含 secret。

- 生产 `OsCredentialStore`：`keyring 3.6.3` 的 `windows-native` 后端（Windows Credential Manager）。条目 service=`com.devdesk.desktop.github`，account=`github.com/user-access`；数据库中保存同名的非秘密 `credential_ref`。
- 测试 `MemoryCredentialStore`：一个 `Mutex<Option<String>>` 插槽；所有自动化测试使用它，不访问真实 OS 凭据库。
- OS 条目内容是私有 `StoredCredential` JSON：`version`、`access_token`、`refresh_token`、`access_expires_at`、`refresh_expires_at`（UTC Unix 毫秒）。它不实现 `Debug`；`github_connection` 仅保存过期时间、状态与错误码。删除凭据使用 `delete_credential`，`NoEntry` 视为已删除。
- OAuth 请求使用 `reqwest 0.13`（native-tls、form、json），15 秒超时、固定 User-Agent；不把请求／响应体或 token 写入日志。`OAuthPayload` 的 `Debug` 只显示字段有无与过期秒数。

## 3. 数据库

迁移 `0006_github_auth.sql` 新增单行表 `github_connection`：

| 列 | 含义 |
|---|---|
| `id` | 固定 `'primary'`；`CHECK` 保证最多一个账号 |
| `provider` | 固定 `'github.com'` |
| `credential_ref` | OS 凭据条目引用，非秘密 |
| `status` | `CONNECTED`／`REAUTH_REQUIRED` |
| `connected_at` | 本次授权完成时间 |
| `access_expires_at`、`refresh_expires_at` | 由 OAuth 响应 `expires_in`、`refresh_token_expires_in` 换算的绝对时间 |
| `last_refreshed_at` | 最近一次成功刷新时间，可空 |
| `last_error_code`、`last_error_message` | 固定、脱敏的最后失败；不存 token |
| `updated_at` | 最后状态变化时间 |

不在此表保存 token、client secret、私钥或 PAT。

## 4. Device flow 状态机

`begin_device_flow(now)`：

1. 若当前连接为 `CONNECTED`（包括访问令牌过期但刷新令牌仍有效），返回 `github-already-connected`；必须先清除本机凭据，保证只有一个已连接账号。
2. 调 `GitHubAuthTransport::request_device_code(client_id)`；校验 `device_code`、`user_code`、`verification_uri`、`expires_in > 0`、`interval > 0`。
3. 在 `DeviceFlowRegistry` 保存 `flow_id`、`device_code`、`expires_at`、`interval_seconds`；只向 UI 返回 `flowId`、`userCode`、`verificationUri`、`expiresAt`、`intervalSeconds`，不返回 `device_code`。

`poll_device_flow(flow_id, now)` 每次只询问一次（UI／调用方按返回的 interval 调度，不无限循环）：

- `flow_id` 不匹配或不存在 → `github-flow-not-found`。
- `now >= expires_at` → 本地判定 `EXPIRED`（不访问服务器）；清理 flow。
- `authorization_pending` → `PENDING`，保留 flow。
- `slow_down` → 新 interval 取响应 `interval` 或旧值 + 5 秒；返回 `SLOW_DOWN`，保留 flow。
- `expired_token` → `EXPIRED`；`access_denied` → `DENIED`；设备流程被禁用等其他 OAuth 错误 → `ERROR`；均清理 flow，不创建连接。
- 成功响应必须先通过过期令牌契约：`token_type=bearer`、非空 access／refresh、`expires_in > 0`、`refresh_token_expires_in > 0`。缺任一项返回 `ERROR`（`github-invalid-token-response`），不落盘、不连接、不回退长期令牌。
- 校验成功后先把 `StoredCredential` 写入 OS 存储，再写 `github_connection`（同日 `connected_at=now`）；然后 ensure GitHub Source、写 `AVAILABLE` 健康与无 coverage 的 `SUCCEEDED` SyncRecord；最后清 flow、返回 `CONNECTED` + 非秘密连接 view。若数据库写入失败则尽量删除刚写 OS 凭据，不把状态留在“已连接”。

`cancel_device_flow(flow_id)` 只清匹配的内存 flow；不删除已连接凭据、不调用 GitHub。

终端状态（`EXPIRED`／`DENIED`／`ERROR`）由 `GitHubDeviceFlowPoll.reason` 给出固定文案；前端清除一次性码并回到可重新开始的未连接状态。只有 `status=CONNECTED` 且返回 connection 才显示“已连接”。

## 5. 刷新、授权失效与清除

`ensure_access_token(now)` 是未来只读采集器使用的进程内方法（不是 IPC 命令，返回值含 token）：

1. 无 `github_connection` → `github-not-connected`。
2. 已是 `REAUTH_REQUIRED` → 直接返回最后错误，**不发起网络请求**（不无限重试）。
3. OS 凭据缺失／无法解析 → 清 OS 条目、连接转 `REAUTH_REQUIRED`、SourceHealth→`UNAVAILABLE`、写失败 SyncResult（`github-credential-missing`／`github-credential-unreadable`），返回对应错误。
4. `now >= refresh_expires_at` → 不访问网络；清 stale 凭据、转 `REAUTH_REQUIRED`、SourceHealth→`PERMISSION_DENIED`、写失败 SyncResult（`github-credential-expired`）。
5. `now < access_expires_at` → 直接返回当前 access token（不刷新）。
6. 否则只调用一次 `refresh_access_token(client_id, refresh_token)`（device flow 生成的令牌刷新不需要 client secret）：
   - 成功：校验新 token 契约；把新 access／refresh 写入同一 OS 条目（覆盖旧值，旧 token 随即不再存在于本机）；`save_refreshed` 更新过期时间并保留 `connected_at`、设置 `last_refreshed_at`；SourceHealth→`AVAILABLE`，写无 coverage 的 `SUCCEEDED` SyncResult；返回新 access token。
   - `bad_refresh_token`：删除 OS 凭据、连接转 `REAUTH_REQUIRED`、SourceHealth→`PERMISSION_DENIED`、写 `FAILED` SyncResult（`github-authorization-revoked`），返回 `github-authorization-revoked`。后续 `ensure_access_token` 不联网。
   - 网络／429／5xx／协议错误：保留当前凭据与 `CONNECTED` 状态，`last_error` 记固定错误，SourceHealth **不变**，只写一个 `FAILED` SyncResult（`github-network-error`／`github-rate-limited`／`github-server-error`／`github-protocol-error`）；返回错误。后续可显式重试。
   - 其他 OAuth 错误同样按 transient 记录（不误判为 revoked）；无效的刷新响应（缺过期字段等）清凭据并要求重新授权并记 `ERROR`。

`refresh_credentials(now)` 调 `ensure_access_token(now)`，成功时返回新的非秘密 `GitHubConnectionView`；错误经 Tauri `ProjectError` 返回，前端重新读取连接以反映可能已落库的 `REAUTH_REQUIRED`。

`connection(now)` 是读取 + 惰性收敛：

- 无行 → `DISCONNECTED`（无连接、无 GitHub Source）。
- `REAUTH_REQUIRED` → 直接返回；不重复追加失败历史。
- `CONNECTED` 但 OS 凭据缺失或不可解析 → 按缺失处理并转为 `REAUTH_REQUIRED`（`UNAVAILABLE`，`github-credential-*`，写失败 SyncResult）。
- `now >= refresh_expires_at` → 本地过期，清凭据、`REAUTH_REQUIRED`（`PERMISSION_DENIED`，`github-credential-expired`，写失败 SyncResult）。
- 凭据存在且刷新令牌未过期 → `CONNECTED`；`needs_refresh = now >= access_expires_at`，不隐藏该事实、不自动无限刷新。

`clear_credentials(now)` 是本机的“撤销／清除”：删除 OS 条目（不存在也成功）、删除 `github_connection` 行；若已有 GitHub Source 则将其健康置 `UNKNOWN`、原因 `github-disconnected`，**不删除 Source 或 sync 历史**；不调用 GitHub API，因此不会代替用户在 GitHub 端撤销授权，UI 明确提示可到 GitHub Settings 撤销。

## 6. Source 与三轴映射

- GitHub Source 在首次成功授权时惰性创建（`id='github'`、`type=GITHUB`；0034 终值为刷新周期 15 分钟、TTL 30 分钟，已存在时既有的 enabled 不被覆盖）。`sources` 仍只有一行的唯一身份；Provider 静态信息不重复保存运行状态。
- `refresh_source('github')` 由 0024 的授权服务管理；通用 0011 手动刷新在健康检查前返回 `source-managed-by-github-auth`，不会写入误导性的 `UNSUPPORTED` 或空覆盖。Settings 的 GitHub Source 卡片不显示“手动刷新”，改为提示到“GitHub 连接”管理。0011 的 Source Health／Sync Result／历史模型不变。
- 0024 的 GitHub `SUCCEEDED` SyncRecord coverage 为空，仅表示凭据健康检查完成；不把任何 Repo／PR／Issue 范围标为已确认，Data Freshness 仍为 `UNVERIFIED`，Source 汇总不为“新鲜”。

| 情况 | Source Health | 最新 Sync Result | 连接状态 |
|---|---|---|---|
| 连接／刷新成功 | `AVAILABLE` | `SUCCEEDED`（coverage 空） | `CONNECTED` |
| OS 凭据缺失／不可读 | `UNAVAILABLE`，`github-credential-missing`／`unreadable` | `FAILED` | `REAUTH_REQUIRED` |
| refresh 到期（本地时钟） | `PERMISSION_DENIED`，`github-credential-expired` | `FAILED` | `REAUTH_REQUIRED` |
| 刷新被 GitHub 拒绝（`bad_refresh_token`） | `PERMISSION_DENIED`，`github-authorization-revoked` | `FAILED` | `REAUTH_REQUIRED` |
| 网络／429／5xx／协议失败 | **不变** | `FAILED`（`github-network-error`／`github-rate-limited`／`github-server-error`／`github-protocol-error`） | 保持 `CONNECTED`，`last_error` 记录 |
| 用户本机清除 | `UNKNOWN`，`github-disconnected` | 历史保留，不新增 | `DISCONNECTED` |

只读 API 的 HTTP 分类器 `classify_github_http_failure(status, rate_limited)`：401→`Unauthorized`；403 且请求命中限流→`RateLimited`，普通 403→`PermissionDenied`；429→`RateLimited`；5xx→`Server`；其他→`Other`。因此限流／普通请求失败不被当作“授权失效”；后续把该分类接入 Source 时仍需遵守 0011 的“请求失败只属于 Sync Result、不自动改健康”规则。外部在 GitHub 端撤销后，若当前 access token 尚未过期，下一步需要真实只读 API 调用；0024 没有该调用，故会在下一次刷新（access 到期后）以 `bad_refresh_token` 发现。

## 7. Settings UI

`GitHubConnectionPanel` 位于 Settings，独立于数据库健康与 Source 列表加载／报错：

- `DISCONNECTED`：显示未连接、单账号／最小只读说明与“连接 GitHub”。
- 发起后显示一次性 `userCode`、`verification_uri` 链接、`expiresAt` 本地时间、等待状态或 `slow_down` 提示，以及“取消等待”。前端按后端返回的 `intervalSeconds` 递归 `setTimeout` 轮询，不并发多个；取消、终端结果、出错或卸载时停止并清定时器；取消竞态用 active flow id 防护。
- 仅 `poll` 返回 `CONNECTED` 或重新读取到 `CONNECTED` 时才切换为已连接；显示访问令牌有效期、刷新令牌有效期、最近刷新和“访问令牌已过期，需要刷新后才能继续读取 GitHub”。可点“刷新访问令牌”触发 `ensure_access_token` 一次；失败时保留非秘密连接信息并重新读取真实状态。
- `REAUTH_REQUIRED`：显示最后错误 message + code，“重新授权”“清除本机凭据”；清除后提示已清除、可重新授权、历史快照保留，并说明本机清除不等于 GitHub 端撤销。
- 全部复用 `ui.tsx` 组件与 `styles.css` tokens；没有 token／PAT 输入、没有编辑 TTL／频率的控件、没有远程字体／脚本。错误使用 `role=alert`，等待／成功使用 `role=status`。

## 8. 验证与边界

- Rust `tests/github_auth.rs`（11 个测试，注入时钟与 fake transport／内存凭据库）：flow 未成功前不连接；pending／slow_down／成功；过期、拒绝、取消、设备流程禁用、无效过期令牌响应；访问到期边界只刷新一次、新 token 覆盖旧值、旧 token 不在 store／DB／视图；网络与限流失败保留凭据和健康但记录失败 SyncResult；`bad_refresh_token` 清凭据并进入 REAUTH_REQUIRED、之后不重试、重新授权恢复；refresh 到期本地处理且无网络；凭据缺失区分；清除幂等且保留 Source 历史；HTTP 分类；OAuth Debug 脱敏；用本机 mock HTTP 服务器验证 device flow 表单只含 `client_id`、`scope=offline_access`、正确 grant_type，且不发送 `client_secret`。
- 前端 `GitHubConnectionPanel.test.tsx`（8 个）覆盖发起/配对码/有效期/取消、pending→slow_down→CONNECTED、过期、轮询失败停止、刷新与须重新授权、清除、加载错误重试及无 token 输入；`SourcesPanel.test.tsx` 覆盖 GitHub 来源不由通用刷新按钮处理。
- 不自动连接真实 GitHub、不访问真实 OS 凭据库；真实账号 device flow 和逐端点权限验证留给 0035 人工验收。
- 0024 不含仓库选择（0025）、Repo/PR/Issue 同步（0026–0029）、真实 API 401/403 接入、自动调度、token 撤销 GitHub 端调用或对正在进行的 HTTP 请求取消。
