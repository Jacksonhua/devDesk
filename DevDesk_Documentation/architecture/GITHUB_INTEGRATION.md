# GitHub 集成规范

**版本：** 1.3-draft  
**V1 模式：** `github.com` 单个已连接账号，用户授权后的只读同步

## 1. 目标

将用户在 `github.com` 上有权限访问且明确选择的 GitHub 仓库、Pull Request、Issue 和相关状态聚合到 DevDesk，提供个人工作视角。V1 不支持 GitHub Enterprise Server。

## 2. 权限与授权

- 仅支持 `github.com` 的单个已连接账号；使用 **GitHub App + device flow**，不以 OAuth App 宽泛 `repo` scope 或手填 PAT 作为默认路径（ADR-0018）。
- App 只安装到用户明确选择的仓库，申请读取 Repo／PR／Issue 所需的最小只读权限；0023 锁定的初始最小集合为 Repository permissions 的 Metadata、Pull requests、Issues Read-only，真实令牌的逐端点验证在 0024／0035 完成，见 [GitHub App 只读前置记录（0023）](../../docs/integrations/github-app-readonly-0023.md)。如实测需要额外权限，先回写说明并让用户确认，不能默默扩大权限。App 权限而非 scopes 决定访问范围。
- 使用短时会过期的 user access token 与 refresh token；令牌只存操作系统安全凭据存储，数据库只保存凭据引用或授权元数据，不保存明文 Token。
- 刷新令牌、撤销授权与清除本地凭据都是正常流程；授权失效时停止同步并提示用户重新授权，不无限重试。
- 0024 已实现上述 device flow 与凭据生命周期：`github_connection` 只保存凭据引用、过期时间、状态与固定错误，token／refresh token／device_code 不进入 SQLite、日志或 IPC 响应；GitHub Source 只在首次成功授权后创建，0024 只记录凭据健康检查（空 coverage，数据鲜度仍为 `UNVERIFIED`）。状态机、错误码、刷新边界与清除语义见 [GitHub device flow 与令牌生命周期（0024）](../../docs/design/github-device-flow-0024.md)。Repo／PR／Issue 同步仍由 0026–0029 实现。

## 3. V1 数据范围

- **仓库范围：** 用户在授权后明确选择的仓库。授权可见范围不等于采集范围，不自动抓取 Token 可访问的全部仓库。
- **对象范围：** 所选仓库的 Repo、Pull Request、Issue。
- **不进入 V1 验收：** Review 状态／请求与远端 Branch 快照。V1 的分支状态仅来自本地 Git；未来若重新纳入，必须另行定义实体、存储、增量与验收。
- GitHub Actions、Commit Checks 等可以后续扩展，不作为 V1 的强制项。

**0025 实现：** Settings 只读 `GET /user/installations` 与各安装的 `/repositories` 列出 App 已安装且当前账号可访问的仓库；同时用只读 `GET /user` 读取当前授权账号的 login（失败则如实标未知，不用仓库 owner 代替）。初始选择为空，只有用户逐个／批量明确加入的仓库写入 `github_sync_repositories`（`repository_id`、`installation_id` 与最小显示元数据）。移除仅写 `removed_at`，不删行；重选同 id 幂等复用。`active_sync_repositories` 只在 GitHub 连接为 `CONNECTED`、刷新令牌未过期且 GitHub Source 启用时返回活跃选择，供 0026–0029 使用。目录读取是只读 GET，不修改 GitHub 安装范围；权限／安装／组织审批等错误以可恢复问题显示。详见 [GitHub 同步仓库的显式选择（0025）](../../docs/design/github-sync-repository-selection-0025.md)。

**0026 实现：** 新增 `github_repos`（`repository_id` 为 GitHub 外部 Repository ID 十进制 TEXT 主键）与只读 `GET /repos/{owner}/{name}` 条件请求：以 ETag／If-None-Match＋304 作为增量，200 保存当前最小仓库元数据并按 id 原地更新改名／转移；`updated_at` 仅作来源元数据。只同步 `active_sync_repositories` 当前返回的显式选中仓库。每选中 repo 是 `github_repo:<id>` coverage scope；每次同步的预取结果、全部快照／ETag／确认、选择身份元数据、一条 GitHub Source SyncRecord 与全部 coverage 在一个事务提交，失败／部分失败保留旧快照且仅推进已成功 scope 的确认；401 的授权失效清凭据并停批，403（非限流）／404／429／5xx 只影响对应 SyncResult 且不误改 SourceHealth；Network／Server 有界重试，RateLimited 停止本批后续请求。GitHub 页 `/github` 与 `/github/:repositoryId` 显示真实列表／详情、稳定身份、鲜度与同步诊断，无任何 GitHub 写操作。详见 [GitHubRepo 基础同步与稳定身份（0026）](../../docs/design/github-repo-sync-0026.md)。

## 4. 只读约束

V1 只调用读取型 API：
- 不创建、编辑或关闭 Issue。
- 不创建、评论、更新或合并 PR。
- 不触发 Workflow。
- 不修改分支保护规则或仓库设置。

任何未来写操作必须单独经过产品决策、权限设计和显式用户确认。

## 5. 同步策略

初始建议：
- PR：5–10 分钟。
- Issue：10–15 分钟。
- Repository：约 30 分钟（远端 Branch 快照不在 V1 范围，分支状态来自本地 Git）。
- 用户可手动刷新。

以上是 0034 校准前的建议，不是最终默认值、SLA 或新鲜度阈值。0034 最终按唯一 GitHub Source 统一采用 15 分钟内部刷新周期与 30 分钟 TTL（Repo／PR／Issue 页面只同步当前视图相关的端点），见 [性能、资源与 TTL／周期校准（0034）](../../docs/design/performance-ttl-calibration-0034.md) 与 COLLECTOR_SPEC §5。实现仍须结合 ETag、更新时间、分页、增量游标和 API rate limit，并独立判断数据是否过期。

## 6. 增量与幂等

- 使用外部 Repository ID、PR ID、Issue ID 作为外部对象身份。
- 只对用户选定并已持久化配置的仓库建立同步范围。
- Issue number 和 PR number 仅在仓库范围内唯一。
- 使用 `updated_at`、分页游标或条件请求降低重复传输。
- 保存每个资源的最后成功同步时间和游标。
- 失败时不推进游标。
- 每个明确批次由同步协调器把快照、ActivityEvent、SyncRecord／覆盖范围与游标在一个事务中原子提交；Collector／Connector 不自行写库（ADR-0019）。
- 重复同步不得生成重复快照或 ActivityEvent。

## 7. 限流和错误处理

区分：
- 401 / 403：授权或权限问题；检查是否限流，不盲目重试。
- 404：资源不可见或不存在；不要直接据此删除本地历史。
- 429 / rate limit：遵循服务端提供的重试时间。
- 5xx / 网络错误：退避重试。
- 分页失败：保留已成功页／对象的新确认信息；未刷新范围保留上次成功数据，标记本次同步部分完成并指出未覆盖范围。

UI 应把来源健康状态、最近同步结果与覆盖范围、各范围或对象的数据是否过期分开显示。鲜度只取 `UNVERIFIED`／`FRESH`／`STALE`，按最近成功确认时间与来源声明 TTL 计算；同步失败单独显示，不立即把 TTL 内数据改为 STALE。`STALE` 不能让“来源可用”这一事实消失。

## 8. Project 与 Repository 关联

Project、ProjectRepo 与 GitHubRepo 分离建模：本地 remote URL 是观察证据，ProjectRepo 是用户确认的 Project 与远程仓库关联，GitHubRepo 以 GitHub 外部 Repository ID 为稳定身份。
- 可通过 Git remote URL 规范化提供候选关联，但 URL 本身不能决定身份。
- 以外部 Repository ID 统一同一仓库的 SSH／HTTPS 等不同 URL 形式。
- 仓库改名或转移时沿同一外部 ID 更新 URL，不生成新的 GitHubRepo 或 ProjectRepo 关联。
- 一个 Project 可关联多个 Repo。
- 同一个 Repo 可对应多个本地 Clone。
- 自动匹配不确定时由用户确认。

**0027 实现：** 复用 `project_repos.provider` 与 `external_repo_id`（无新表）：用户显式匹配确认后 `provider='github'`、`external_repo_id=github_repos.repository_id`（稳定外部 ID），一个 ProjectRepo 至多一个匹配而同一 GitHubRepo 可由多个 ProjectRepo／Project 共用。候选只由本地 ProjectRepo locator 与已同步 `github_repos` 的规范化 `github.com/<owner>/<repo>` 键比较产生（SSH／HTTPS／大小写等只提出候选），列表只读、绝不自动确认；未同步（仅有选择行）仓库既非候选也不可 link。`link`／`unlink` 为 DevDesk 内部元数据操作，不访问或改变 GitHub；改 ProjectRepo locator 不清除已确认匹配，改名／转移后仍沿同一 `external_repo_id` 显示 GitHubRepo 当前名称／URL，解除匹配只清 provider／external 字段并保留 ProjectRepo、GitHubRepo 与历史。ProjectDetail 的 ProjectRepo 卡片显示未关联／候选待确认／已确认状态，确认、改配、解除均需显式点击。详见 [ProjectRepo ↔ GitHubRepo 匹配和确认（0027）](../../docs/design/github-repo-matching-0027.md)。

**0028 实现（仅 PR 本身）：** 迁移 `0010_github_pull_requests.sql` 新增 `github_pull_requests`（复合主键 `(repository_id, pull_request_id)`，两者都是 GitHub 外部十进制 ID；`number` 仅 `UNIQUE(repository_id, number)` 仓库内编号）与 `github_pull_request_pages`（每仓每页 etag、成员 JSON、has_next、last_confirmed_at）。仅对 `active_sync_repositories` 选中仓库只读 `GET /repos/{owner}/{name}/pulls?state=all&per_page=100&page=N&sort=created&direction=asc`，绝不调用 `/issues`、PR 详情或任何 mutation；PR 与 Issue 分表，0029 才处理 `/issues` 中 PR 过滤。200 按外部 ID upsert 标题、状态（OPEN/CLOSED/MERGED，merged_at 证据）、html_url、author、draft 与来源时间（`updated_at` 仅元数据，不作事件时间）；缺失可空字段保持 NULL。分页级 ETag／If-None-Match＋304：304 用保存的成员列表确认、不覆盖快照／不推进 last_synced，has_next 走保存的页链；无水印的 304 记 `github-pr-cursor-missing`。完整成功枚举不再返回的旧 PR 仅标 `missing_at` 并保留历史／旧确认，重现时清标记；404／失败不删历史；完整成功才裁剪较后页游标。每页一个 coverage scope `github_prs:<repoId>:page:<n>`；仅全部成功（SUCCEEDED）／部分（PARTIAL）／全失败（FAILED）记入 GitHub Source SyncRecord；304 确认也会执行；网络／5xx 有界重试（默认总 2 次、300ms），429／403 限流带 retry-after 提示且停止整批后续请求，403 非限流／404／协议错误只影响当前仓库，401 走 `handle_api_unauthorized`（REAUTH_REQUIRED、PERMISSION_DENIED、清本机凭据）并停止所有请求，不事后写 AVAILABLE。成功页快照／分页游标／确认／missing 标记／SyncRecord+coverage／Health 在**同一事务**提交，失败整体回滚，游标仅在数据持久化后前进。`GitHubPullRequestsView.latestSync` 是最近一条带 `github_prs:` coverage 的 PR 同步记录（不受其后 repo/auth sync 记录影响），每 PR `refreshedInLatest` 以 `last_confirmed_sync_id` 精确判断；鲜度用 `last_confirmed_at` 与 `GITHUB_TTL_MS`（0034 最终 30 分钟）。GitHub 页新增 `/github/pull-requests` 列表与 `/github/pull-requests/:repositoryId/:pullRequestId` 详情（loading／empty／error／部分覆盖／鲜度／来源／最后确认），无评论／修改／合并／Review 入口。本任务不写 ActivityEvent（0030 负责 GitHub PR 语义时间活动）。详见 [GitHubPullRequest 只读同步（0028）](../../docs/design/github-pull-request-sync-0028.md)。

**0029 实现（仅 Issue 本身；过滤 PR）：** 迁移 `0011_github_issues.sql` 新增 `github_issues`（复合主键 `(repository_id, issue_id)` 均为 GitHub 外部十进制 ID；`number` 仅 `UNIQUE(repository_id, number)` 仓库内编号）与 `github_issue_pages`（每仓每页 etag、过滤 PR 后的 issue_ids 成员 JSON、has_next、last_confirmed_at）。仅对 `active_sync_repositories` 选中仓库只读 `GET /repos/{owner}/{name}/issues?state=all&per_page=100&page=N&sort=created&direction=asc`；**issues 端点返回的每一项若带非空 `pull_request` 字段即被客户端整项跳过**（不解析不入库不入成员；`pull_request` 缺失/null 才是 Issue；全 PR 页是成功空 Issue 页），`github_pull_requests` 表完全不受 Issue 同步影响，对应 PR 仍由 0028 管理。200 按外部 ID upsert 标题、状态（OPEN/CLOSED）、html_url、author、来源时间（source_created_at/source_updated_at/closed_at，`updated_at` 仅元数据，不作事件时间）；缺失可空字段保持 NULL；不保存 body/labels/assignees/milestone/comments/state_reason。分页级 ETag／If-None-Match＋304 用保存的 Issue 成员确认、不覆盖快照／不推进 last_synced，has_next 走保存页链，无游标 304 记 `github-issue-cursor-missing`；完整成功枚举不再返回的旧 Issue 仅标 `missing_at` 保留历史与旧确认，重现清标记；404／失败不删历史；完整成功才裁剪较后页游标；分页上限 `github-issue-pagination-limit`。每页 coverage scope `github_issues:<repoId>:page:<n>`；同步批次（快照／分页游标／确认／missing／SyncRecord+coverage／Health）在一个事务提交，失败回滚；网络/5xx 有界重试（默认总 2 次、300ms），429／403 限流带 retry-after 提示且停止整批，403 非限流／404／协议错误只影响当前仓库，401 走 `handle_api_unauthorized` 停批且绝不事后写 AVAILABLE。`GitHubIssuesView.latestSync` 只取精确 `github_issues:` 前缀的最近 Issue 同步记录（不被 repo/PR/auth-only 记录遮盖）；每 Issue `refreshedInLatest` 用 `last_confirmed_sync_id` 精确判断；鲜度用 `last_confirmed_at` 与 `GITHUB_TTL_MS`（0034 最终 30 分钟）。GitHub 页新增 `/github/issues` 列表与 `/github/issues/:repositoryId/:issueId` 详情（loading／empty／error／部分覆盖／鲜度／来源／最后确认），无创建／编辑／关闭／评论／标签／Review 入口。本任务不写 ActivityEvent（0030 负责 GitHub Issue 语义时间活动）。详见 [GitHubIssue 只读同步（0029）](../../docs/design/github-issue-sync-0029.md)。

## 9. Activity 事件

可生成：
- `GITHUB_PR_OPENED`
- `GITHUB_PR_UPDATED`
- `GITHUB_PR_MERGED`
- `GITHUB_ISSUE_UPDATED`

只有在同步结果足以证明状态变化时才生成事件。首次导入历史数据只建立基线快照，不把全部旧对象伪装成“刚刚发生”的活动。两次轮询之间只见最终状态时，只记录能够证明的最终变化；来源提供的真实事件历史可以作为证据导入，但每条时间必须保留来源与精度。实际发生时间未知时保持未知，不能以同步时间冒充 `occurred_at`。
发生时间只能取与事件严格对应的来源语义时间（如 `created_at`、`merged_at`）；通用 `updated_at` 不是事件时间，仅由轮询快照推断且无对应事件时间的变化只能按 `collected_at` 显示为“检测到”。

**0030 实现：** 迁移 `0013_github_activity_baselines.sql` 新增 `github_pull_request_baselines(repository_id PK, completed_at)`，只在仓库的 PR 任务完整成功枚举（自然走到 `has_next=false`）时于同一事务更新；部分／失败／限流／401 不推进。`github_activity.rs` 从 0028／0029 旧快照与新 200 快照的差异推导且只写四种事件：`GITHUB_PR_OPENED`（旧无行 + 基线存在 + `created_at > baseline` → occurred_at=created_at, time_source=`github_pr_created_at`）、`GITHUB_PR_MERGED`（旧行非 MERGED → 新 MERGED，occurred_at=merged_at，缺失则 NULL；基线后新 PR 本批首次出现已合并时也可有 OPENED+MERGED，两者皆来源语义时间）、`GITHUB_PR_UPDATED`（已有 PR 的 state/title/draft 可见变化；仅纯 OPEN→CLOSED 且无标题/草稿变化且 closed_at 非空时 occurred_at=closed_at, time_source=`github_pr_closed_at`，其余 NULL）、`GITHUB_ISSUE_UPDATED`（已有 Issue 的 state/title 变化；仅纯 OPEN→CLOSED 且无标题变化且 closed_at 非空时 occurred_at=closed_at, time_source=`github_issue_closed_at`，其余 NULL）。`source_updated_at`／GitHub `updated_at` 从不作 occurred_at；仅 updated_at／html_url／author／时间字段变化不产生事件；缺失可空时间为 NULL。首次导入、没有基线的历史 PR、首次出现的 Issue、无变化同步、304 均不产生事件；不生成 Review／Branch 事件或新事件类型。合并同时带标题/草稿变化时发 MERGED + 一条独立 UPDATED（NULL），不混用合并时间；同一 PR 非合并多变化合成一条 UPDATED（changed 列出 state/title/draft），Issue 多变化合成一条 ISSUE_UPDATED；不重建未证实的中间事件（仅见最终合并则只记 MERGED）。事件 `source_type='GITHUB'`、`project_id=NULL`、`is_backfilled=0`、`collected_at=now`，`source_id=github:pr:{repositoryId}:{pullRequestId}` / `github:issue:{repositoryId}:{issueId}`，`payload_json` 仅受控 camelCase 外部标识与 changed/前后状态，无 token／原始响应体；`dedupe_key` 语义事件用外部对象＋事件类型＋来源语义时间，检测到的事件用外部对象＋updated＋事件 UUID，唯一索引冲突回滚。所有事件与 PR／Issue 快照、分页游标、SyncRecord+coverage、健康、PR 基线在一个事务提交；部分页只有成功页的已证实变化随 PARTIAL 批提交且不推进基线；整批失败／无成功页的 401 不产生事件；中途 401 时先前成功 200 页的已证实变化随快照提交，当前未完整枚举仓库不推进基线；missing／404／不可访问不产生事件也不删除活动历史。`activity_events` 表结构不变；ActivityRepository/ActivityPage 既有可见性、排序与发生／检测分区直接复用，ActivityPage 仅增加 GitHub time_source 中文后缀（PR 创建／合并／关闭、Issue 关闭时间）。本任务无新 GitHub 请求、无 mutation、无新 Tauri 命令或 API 类型。详见 [GitHub PR／Issue 语义时间活动（0030）](../../docs/design/github-semantic-activity-0030.md)。

## 10. 验收

- 用户可以授权和撤销授权。
- V1 只支持 `github.com` 和单个已连接账号；授权走 GitHub App + device flow 且权限只读；过期的 user token 可刷新，OAuth App 宽泛 scope／手填 PAT 不在默认路径。
- Token 不出现在数据库明文和日志中。
- 只能同步用户明确选择的仓库，不自动拉取 Token 可见的全部仓库。
- 可同步所选仓库的 Repo、PR 和 Issue；Review 状态／请求与远端 Branch 快照不属于 V1 验收。
- 仓库改名或转移后仍以同一外部 Repository ID 识别，不产生重复对象或关联；URL 变化只用于重新计算候选。
- 部分分页失败时，成功覆盖范围可更新，未覆盖范围保留旧确认时间并显示为未刷新。
- `updated_at` 不被当作通用发生时间；没有语义时间证据的轮询差异保持 `occurred_at` 未知。
- 支持分页和增量更新。
- API 限流时能保留旧数据并显示同步状态。
- V1 不存在任何 GitHub mutation 操作入口。
