# GitHub 同步仓库的显式选择（0025）

0025 连接 0024 的单账号 GitHub App 授权：读取 App 已安装且当前账号可访问的仓库供用户查看，只有用户逐个／批量明确加入的仓库才成为后续同步目标。初始同步范围为空；读取目录、刷新或扫描绝不自动加入仓库。

本任务**不实现** Repo/PR/Issue 内容同步，**不修改** GitHub App 安装范围：只读 `GET /user/installations` 与 `GET /user/installations/{installation_id}/repositories`，绝不调用 `PUT/DELETE /user/installations/.../repositories/...` 或其他 GitHub mutation 接口。

## 1. GitHub API 客户端与错误

`github_repository_api.rs` 定义只读 trait `GitHubRepositoryApi` 与生产 `HttpGitHubRepositoryApi`：

- 基址 `https://api.github.com`（测试可注入 loopback base）；`GET /user/installations?per_page=100&page=N`，返回 installation `id`、账号 login（缺失时用 slug／name fallback）、`repository_selection`、`suspended_at != null`（存为 `suspended`）。
- 目录读取同时用只读 `GET /user` 读取当前令牌所属账号的 login，作为目录 DTO 的 `viewerLogin` 供 Settings 展示；读取失败（非 401）时该字段为 `null`，不回退到仓库 owner 或 installation 账号，也不阻塞可访问仓库目录。
- 对每个非 suspended installation：`GET /user/installations/{installation_id}/repositories?per_page=100&page=N`，标准化 repo：`repository_id`（GitHub 外部 Repository ID 的十进制 TEXT，避免 JavaScript 数字精度丢失）、`installation_id`、`owner_login`、`name`、`full_name`、`html_url`、`private`。
- 每页最多 100，最多 50 页；`total_count` 达到或本页不足 100 即停。只解析最小字段，不保存 API 原始 body。
- 请求 header：`Authorization: Bearer <ensure_access_token 返回的 token>`、`Accept: application/vnd.github+json`、固定 User-Agent、15 秒超时。access token 只在进程内用于 header，不进入返回 DTO、DB、UI 或错误。`ensure_access_token` 会按 0024 规则刷新过期 token；401 的 reauth 处理见下。

HTTP status → `GitHubRepositoryApiErrorKind`：

| HTTP／情况 | kind | project code | 含义与恢复 |
|---|---|---|---|
| 401 | `Unauthorized` | `github-authorization-revoked` | access token 被 GitHub 拒绝。调用 `handle_api_unauthorized` 清本机凭据、置 `REAUTH_REQUIRED`，SourceHealth `PERMISSION_DENIED`，写失败 SyncResult；之后无自动重试 |
| 403 且 `x-ratelimit-remaining == 0` 或存在 `retry-after` | `RateLimited` | `github-rate-limited` | 限流不是授权失效；保持连接与 SourceHealth |
| 其他 403 | `AccessBlocked` | `github-installation-access-blocked` | 消息明确包含“可能仍在等待组织批准、权限不足或安装受限”，并提示到 GitHub 检查 App 安装与组织审批后重试。GitHub REST 没有稳定的独立“审批 pending”错误码，因此这是真实可恢复的诊断而不是伪造 pending 状态 |
| 404 | `NotFound` | `github-installation-not-found` | 安装可能卸载、撤销或当前账号无权访问；提示去 GitHub 检查安装 |
| 429 | `RateLimited` | `github-rate-limited` | 非授权失效 |
| 5xx | `Server` | `github-server-error` | 提示稍后重试 |
| 网络／解析失败 | `Network`／`Protocol` | `github-network-error`／`github-protocol-error` | 不改变凭据或 SourceHealth |

`list_available_repositories` 对全局限流／网络／5xx 直接返回对应 `ProjectError`；对单个 installation 的非 401 失败写入 `GitHubRepositoryProblem { code, message, installationId }` 并继续处理其它 installation，成功结果不被吞掉。成功列表按 `lower(full_name), repository_id` 排序并按 repository_id 去重。读取目录不写选择表。

## 2. 选择数据模型

迁移 `0008_github_sync_repositories.sql`：

| 列 | 含义 |
|---|---|
| `repository_id` | 主键；GitHub 外部 Repository ID 十进制 TEXT（稳定身份） |
| `installation_id` | GitHub App 安装 ID（TEXT） |
| `owner_login`、`name`、`full_name`、`html_url`、`private` | 显示与后续匹配所需的最小非秘密元数据 |
| `selected_at` | 该行首次被明确加入（或从软移除恢复）的时间 |
| `removed_at` | 可空；软移除时间。非空行不参与 `active_sync_repositories` |
| `updated_at` | 最后元数据／状态更新时间 |

`github_sync_repository.rs`：

- `upsert_many` 在事务中按 repository_id upsert。已处于 active 的同 id 行保留原 `selected_at`，只刷新元数据；被软移除的行重选时 `removed_at=NULL`、`selected_at=now`；从不新增第二行。元数据来自刚通过 API 校验的目录项。
- `remove_many` 在事务中仅把 `removed_at = COALESCE(removed_at, now)` 并更新 `updated_at`；行、`selected_at` 及未来的 Repo／PR／Issue 历史都不删除；未知 id 或重复移除幂等忽略。
- `list_active` 仅返回 `removed_at IS NULL` 的行（按 full_name 排序）。这就是用户界面可见的当前同步范围。

## 3. 明确加入与 active 同步目标

`github_sync.rs` 应用服务：

1. `list_selected_repositories(db)`：只读本地 DB；不调用 GitHub、不受连接状态影响，断开时也能看到并管理已选范围。
2. `list_available_repositories(db, auth, api, now)`：调用 `auth.ensure_access_token(now)` 取进程内 token，再读 installations → 各 installation 的 repos；**只读、不写选择表**。401 时 `auth.handle_api_unauthorized(now)` 后返回 `github-authorization-revoked`。
3. `add_sync_repositories(db, auth, api, ids, now)`：去重；空请求→`github-no-repositories-selected`。重新拉取只读目录验证每个 id；只对确实出现在 available 的 id 调 `upsert_many`。不在目录中的 id 生成 `github-repository-not-available` problem（可能未安装 App、无权限或组织审批未完成），不写入；同时返回目录中的 installation problems。这是一个显式用户动作。
4. `remove_sync_repositories(db, ids, now)`：只做本地软移除，不需要已连接，返回最新 active 列表。
5. `active_sync_repositories(db, now)` 是 0026–0029 的调度入口：仅当存在 `github_connection`、状态为 `CONNECTED`、`now < refresh_expires_at`、GitHub Source 存在且 `enabled=1` 时，才返回 `list_active`；否则返回空列表。**不发起网络**。因此断开、撤销导致 `REAUTH_REQUIRED`、refresh 到期或 GitHub Source 停用后不会产生可调度目标；已选行保留，重新授权/启用后可恢复。

因此：`available`（当前可访问）和 `active`（用户已选）是独立集合；未选中的可见仓库不进入同步计划。隐藏页面不会清空选择；用户只能通过明确移除缩小范围。

## 4. Settings UI

`GitHubRepositorySelection` 渲染在 `GitHubConnectionPanel` 的连接卡之后，作为同一 Settings 流程的一部分，复用 `Button`／`StatePanel`／现有 tokens：

- 已连接：挂载/变为 `CONNECTED` 时同时读本地 selected 与只读可访问目录。可访问但未选的仓库以未勾选 checkbox 列表呈现；用户逐行勾选（默认全不选），再点“将选中的 N 个仓库加入同步”批量调用 `addGithubSyncRepositories(ids)`；也可只选一个（逐个）。显式加入返回后更新已选区，已选仓库从可勾选列表移除。
- 空状态：`已选同步范围（0）` + “尚未选择任何同步仓库。”；目录为空时显示“未发现 App 已安装且当前账号可访问的仓库”，并提示去 GitHub 检查 App 安装范围、仓库访问权限或组织审批。不会自动加入任何仓库。
- 已选区：每个仓显示 full_name、私有/公开、选择时间；每行“移除”（`aria-label="移除 owner/repo"`）。移除成功 notice 明确“历史数据保留”；API 返回的新 active 列表更新 UI；仍在目录中的被移除仓库会回到可勾选列表。若已选仓库不在最新目录中，UI 提示“当前未出现在可访问仓库列表中，可能需要检查 App 安装、仓库权限或组织审批”，但不自动删除。
- 连接为 `DISCONNECTED`／`REAUTH_REQUIRED`：仍读取本地已选列表并允许本地移除；显示后台同步已暂停、重新授权可继续；**不调用目录 API、不显示可用仓库 checkbox**。
- 目录加载/刷新错误：错误 `StatePanel` + “重试读取可用仓库”；目录问题（403 审批、404、suspended 等）用带 code 的 `role=alert` 列表显示，同时保留其他可选项。加入返回的 problems 同样显示；失败不清空已选区。若返回 `github-authorization-revoked` 等认证错误，调用父组件的 `onConnectionRefresh` 让连接卡刷新为 `REAUTH_REQUIRED`。
- 所有按钮禁用态覆盖 busy/未勾选/未连接；无 token/PAT 输入，无自动重试、无静默选择、无安装范围修改控件。

## 5. 验证与边界

- Rust `tests/github_sync.rs`：显式初始空集且目录读取不自动选择；单选/批量只让已选进入 `active_sync_repositories`；未选可见仓库永不入 active；软移除后行/`selected_at` 保留，重选同 id 不重复且 `selected_at` 更新；`AccessBlocked`（含组织审批文案）、`NotFound`、suspended 的 problems 与其它成功结果共存；不在目录中的 id 被拒绝 (`github-repository-not-available`)；限流/网络/服务端错误不撤销凭据且连接仍 CONNECTED；401 触发 `handle_api_unauthorized`（清 OS 凭据、`REAUTH_REQUIRED`、SourceHealth `PERMISSION_DENIED`、无进一步网络重试、active 为空）；`clear_credentials` 后 active 为空但选择保留，重新授权后恢复；停用 GitHub Source 后 active 为空；本地 mock HTTP 验证只发 GET、Bearer header、分页路径与仓库 id 转 TEXT。
- 前端 `GitHubRepositorySelection.test.tsx`：断开时仅本地已选/暂停/可移除，不请求目录；连接初始空集、可见未选不自动加入；勾选两项后批量调用一次 `addGithubSyncRepositories([id1,id2])` 并更新已选区；移除→重新可勾选→重选；组织审批 problem 与可用项共存；目录错误重试；`github-authorization-revoked` 触发 `onConnectionRefresh`；加入 problems 不伪造成功；已选但不在最新目录显示提示；无 token 输入。
- 不包含 0026 的 GitHubRepo 快照/分页同步、0027 的 ProjectRepo 匹配、0028–0030 的 PR/Issue/Activity，也不改变 GitHub App 的安装仓库范围。
- REST API 没有独立稳定的“组织审批 pending”状态；非限流 403 以 `AccessBlocked` 提示审批作为可恢复原因之一，不伪装成已确认 pending。真实网络联调不属于自动测试（由 0035 人工验收），自动测试全部使用 fake API／本机 mock HTTP。
