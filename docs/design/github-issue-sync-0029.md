# GitHubIssue 只读同步（0029）

0029 只对 0025 明确选中、且 GitHub 连接可调度的仓库，通过只读 GitHub REST `GET /repos/{owner}/{name}/issues` 分页同步 Issue 快照，并在 GitHub 页面的 Issue 列表与详情中展示。只保存必要最小 Issue 字段：不保存 body／labels／assignees／milestone／comments／state_reason，不采集 Review、远端 Branch 或 PR 审查信息，不提供任何 GitHub 写入口（创建、编辑、关闭、评论、标签、指派等均无）。本任务**不写 ActivityEvent**；GitHub Issue 的语义时间活动由 0030 实现。

## 1. 数据模型：迁移 `0011_github_issues.sql`

### 1.1 `github_issues`（Issue 快照）

| 列 | 说明 |
|---|---|
| `repository_id` | GitHub 外部 Repository ID（十进制 TEXT），`REFERENCES github_repos(repository_id) ON DELETE RESTRICT` |
| `issue_id` | GitHub 外部 Issue `id` 的十进制 TEXT（**不是 number**） |
| `number` | 仓库内 Issue 编号（展示／定位；`UNIQUE(repository_id, number)`，仅仓库内唯一） |
| `title`、`state`、`html_url` | 真实只读字段；`state` 只有 `OPEN`／`CLOSED`（GitHub list 返回 `open`/`closed`，大小写不敏感映射，其他 → Protocol） |
| `author_login` | 可空（`user.login`；缺失／null → NULL，UI 不编造） |
| `source_created_at`、`source_updated_at`、`closed_at` | GitHub ISO-8601 → UTC Unix 毫秒，可空；仅来源元数据，`updated_at` **不是事件发生时间** |
| `first_seen_at` | 本地首次见到该 Issue 快照的时间，后续 upsert 保留 |
| `last_synced_at` | 最近一次保存 200 快照内容的时间；304／失败不推进 |
| `last_confirmed_at` | 最近一次成功确认（200 或 304）的时间；用于每 Issue 鲜度 |
| `last_confirmed_sync_id` | 最近一次确认／覆盖该 Issue 的 Issue-sync SyncRecord id；`refreshedInLatest` 用它精确比较最近一条 Issue 同步记录，不依赖时间戳 |
| `missing_at` | 仅当某仓库一次**完整成功枚举**（从第 1 页正常走到最后页）不再返回该 Issue 时写 `now`；保留整行历史、不删、不推进确认；部分失败／限流／上限不标记。Issue 再次出现在后续 200 页时清空并更新。304 不清除也不设置 |

**稳定身份**是主键 `(repository_id, issue_id)`：同 number 在两个仓库各自是一行；改名／转移后仓库仍用同一外部 repository id，Issue 行和 `repository_id` 不变，`repositoryFullName` 通过 join `github_repos.full_name` 显示当前名称。Issue 与 PR **分表**：本表只由 0029 的 Issue 同步写入；`github_pull_requests` 继续由 0028 管理，这里不读不写。外键不指向 `github_sync_repositories`：移出同步范围后历史 Issue 仍保留。

### 1.2 `github_issue_pages`（分页游标）

每个已同步仓库每页一行：`repository_id`、`page`（≥1）、`etag`（可空）、`issue_ids`（JSON 数组 TEXT：最近一次 200 返回、**过滤 PR 后**的 Issue 外部 ID 列表，304 沿用）、`has_next`（最近 200 的 Link 分页状态，304 沿用以继续走链）、`last_confirmed_at`。主键 `(repository_id, page)`。页面构成变化会改变该页 ETag → 200 重取；未变化页 304 用成员列表确认既有 Issue，不覆盖快照内容。完整成功后删除 `page > last_page` 的过时游标行；失败／部分不删。

## 2. 只读 API 客户端（`github_issue_api.rs`）

`GitHubIssueApi::list_issues(access_token, owner, name, page, etag) -> Result<GitHubIssuePageFetch, GitHubIssueFetchError>`；生产实现 `HttpGitHubIssueApi`：

- 仅 GET `{https://api.github.com}/repos/{owner}/{name}/issues?state=all&per_page=100&page={page}&sort=created&direction=asc`；owner/name 按 path segment 编码；Bearer token 只出现在 Authorization；`Accept: application/vnd.github+json`、固定 User-Agent、15 秒超时；有已存 ETag 时带 `If-None-Match`。无 issue 详情、comments、labels、mutation 端点；不调用 `/pulls`。
- 200 JSON 数组逐项先检查 **`pull_request` 字段：存在且非 null → 该项是 Pull Request，整个跳过（不解析、不进入 items、不视为错误）**；`pull_request` 缺失或 null 才按 Issue 解析。GitHub issues list 端点会混合返回 PR，这是必要过滤，PR 不进入 `github_issues`／page membership；`github_pull_requests` 完全不受影响。全 PR 页是成功的空 Issue 页（coverage refreshed）。
- Issue 字段：`id`（正数 → 十进制 TEXT）、`number`（正数）、`title`（非空）、`state`（`open`／`closed`）、`html_url`（非空）、`user.login`（缺失/null → NULL）、`created_at`/`updated_at`/`closed_at`（可空 ISO-8601 → ms，非法 → Protocol）。body／labels／assignees／milestone／comments／state_reason 等忽略不入库。
- `has_next`：`Link` 头存在 `rel="next"` 为 true；无 Link 且**原始响应数组长度**≥100（过滤 PR 前）时保守为 true；否则 false。空页／全 PR 页允许。响应 ETag 保存（可空）。
- 304 → `not_modified=true, items=[], etag`；调用方用已存的 page state 判断 `has_next` 与成员。
- 状态映射：200 正常；401 `Unauthorized`；403 且 `x-ratelimit-remaining=="0"` 或有 `retry-after` → `RateLimited`，否则 `PermissionDenied`；404 `NotFound`；429 `RateLimited`；5xx `Server`；网络／超时 `Network`；其余状态或解析／字段校验失败 `Protocol`。`retry-after` 整数秒尽量解析。错误只含 kind 与 retry_after_seconds，不含 token／响应体／真实路径。

## 3. 同步协调器（`github_issue.rs`）

入口 `sync_selected_github_issues(db, auth, api, now, policy)`；`GitHubIssueSyncPolicy { max_attempts: 2, retry_backoff_ms: 300, max_pages: 50 }`（`max_attempts` 为含首次的总次数，最少 1；`max_pages` 最少 1；测试可注入 0 backoff 和更小上限）。

1. 目标只来自 `github_sync::active_sync_repositories(db, now)`（0025 中 active 选择 + 连接 CONNECTED、refresh 未过期、GitHub Source 启用）。为空 → `github-no-active-repositories`，不写 SyncRecord、不调用 API。未选中／停用／未连接的仓库绝不请求或写入。
2. `auth.ensure_access_token(now)` 只取一次进程内 token（必要时按 0024 刷新；错误向上传播）。
3. **只读预取阶段**逐仓库、逐页请求（page 从 1 开始）；读 `github_issue_pages` 的 etag/has_next/membership 决定条件请求与 304 语义；不写任何表。
   - Network／Server：最多 `max_attempts.max(1)` 次，仅在两次尝试之间 sleep `retry_backoff_ms`（最后一次失败后不再等待）；仍失败记该页失败。其他错误不重试。
   - 200：计划该页 Issue 快照 upsert（`items` 已过滤 PR）、page state 写入（etag、issue_ids=items 的 ID JSON 数组、has_next、last_confirmed_at=now）；该页 coverage `refreshed=true, confirmed_at=Some(now)`；所有 item 的 `last_synced_at=last_confirmed_at=now`、`last_confirmed_sync_id=sync_id`、`missing_at=NULL`。若 `has_next` 继续到下一页。若 `page >= max_pages` 且 has_next 仍 true → 追加 page `max_pages+1` 的 failed coverage，code `github-issue-pagination-limit`，message `已达到单次同步的分页上限（最多 N 页），仍有后续 Issue 未覆盖。`，仓库记为**不完整**（不标 missing、不删旧游标），停止该仓库。
   - 304：必须有已存 page state，否则该页 failed coverage `github-issue-cursor-missing`（`GitHub 返回内容未变化，但本地没有这一页的游标；本次未确认该页。`，不创建游标），停止该仓库。有 state → 计划确认：更新 page state etag（响应新值优先，否则保留）、last_confirmed_at=now；membership 中各现存 Issue `last_confirmed_at=now, last_confirmed_sync_id=sync_id`（不覆盖快照、不推进 `last_synced_at`、不清 missing_at）；coverage 该页 refreshed=true；`has_next` 取 stored.has_next，继续下一页；若在 `page >= max_pages` 时仍有 next → 同上 pagination-limit。链结束（has_next=false）→ 仓库完整成功。
   - 401 `Unauthorized`：立即 `auth.handle_api_unauthorized(now)`（清除本机 OS 凭据、连接 REAUTH_REQUIRED、SourceHealth PERMISSION_DENIED + `github-authorization-revoked`）；当前页 failed coverage `github-authorization-revoked`，当前仓库之前成功页仍计划写入；其后所有未请求 selected 仓库各追加 page 1 failed 同 reason；**停止所有请求**。批末尾提交后返回 `Err(ProjectError)` code `github-authorization-revoked`，消息“GitHub 授权已失效或已被撤销，请重新连接 GitHub 后再同步。”；绝不事后写 AVAILABLE 覆盖 PERMISSION_DENIED。
   - `RateLimited`（429／403 限流）：当前页 failed coverage `github-rate-limited`（有 retry_after 秒数则消息 `GitHub 请求被限流，请在 {seconds} 秒后重试。`，否则通用）；不重试、停止该仓库后续页；其后所有未请求 selected 仓库各追加 page 1 failed 同 reason（不再请求）；结束批。连接／健康不因此变权限拒绝。后续同步可恢复。
   - `PermissionDenied`（403 非限流）→ 当前页 failed `github-permission-denied`；`NotFound`（404）→ failed `github-repository-not-found`；`Network` → `github-network-error`；`Server` → `github-server-error`；`Protocol` → `github-protocol-error`。只停止当前仓库后续页，继续下一个 selected 仓库；不撤销连接／不改 SourceHealth；**404 不删行、不改 missing_at**。失败页不产生 page-state 更新、不推进 ETag／确认／游标；旧 Issue 行保留。
   - 不把未请求页面写成 coverage；每页在 coverage 中恰一条（scope_key 唯一约束）。
4. **一个 SQLite 事务**应用全部计划：
   - `insert_sync_in(&mut tx, &sync)` 得到 `sync_id`（`NewSyncRecord { source_id: github, started_at=finished_at=now, result, error, coverage }`，coverage 顺序=仓库／页顺序）。`result`：全部 coverage refreshed → `SUCCEEDED`；0 → `FAILED` 且 `error`=首个未刷新 reason 或 fallback `github-issue-sync-failed`（“这次 Issue 同步没有成功覆盖任何分页。”）；否则 `PARTIAL` 且 `error=None`。`refreshedPages` / `failedPages` = 本批 coverage 中 true/false 数量。
   - 应用全部 200 upsert（`ON CONFLICT(repository_id, issue_id)` 更新快照字段、`last_synced_at`、`last_confirmed_at`、`last_confirmed_sync_id=sync_id`、`missing_at=NULL`，保留 `first_seen_at`）与 304 确认（仅更新既有行的 `last_confirmed_at`、`last_confirmed_sync_id`，不更新内容／`last_synced_at`／missing）。
   - 200 page-state upsert（etag 可空、membership JSON、has_next、confirmed_at=now）；304 page-state 更新（etag=COALESCE(new, old)、last_confirmed_at=now，membership 与 has_next 不变）；并按 membership 更新 Issue 确认。
   - 对**完整成功仓库**（自然走到 has_next=false）：seen_ids=本次该仓库所有成功页（200 items + 304 memberships）的 Issue ID 集合；该仓库 `github_issues` 中 `issue_id NOT IN seen_ids AND missing_at IS NULL` → `missing_at=now`（保留旧 last_confirmed_at／last_synced_at／快照）；删除该仓库 `page > last_page` 的过时 page-state 行。未完整仓库绝不执行此步。
   - 若 `refreshed_pages > 0 && !unauthorized` → `record_health_in(... AVAILABLE ...)`；全部失败且非 401 不改 SourceHealth；401 的 PERMISSION_DENIED 不被覆盖。
   - `tx.commit()`；任何写入失败整个事务回滚（快照／ETag／确认／游标／SyncRecord／coverage／health 均不部分提交），返回 Err。所有写 helper 使用调用者的 `&mut SqliteConnection`，不在内部自行开启事务／commit。
5. 提交后若 401 → 返回 Err `github-authorization-revoked`（成功页已随同提交，coverage 记录可见）；否则返回 `GitHubIssueSyncOutcome { source, view, refreshed_pages, failed_pages }`，`source=sources::get_source(github)`，`view=list_github_issues(db, now)`。
6. 不写 `activity_events`（首次导入只建 Issue 基线，无变化扫描无活动；0030 才实现语义时间活动）；不写 `github_repos`／`github_sync_repositories`／`github_pull_requests`。

### 覆盖 scope、鲜度与视图

- 每页一个 Source `github` coverage scope：`issue_page_scope_key(repository_id, page) = "github_issues:{repository_id}:page:{page}"`；label `"GitHub Issue · {full_name} · 第 {page} 页"`。`source_sync_coverage` 的 `UNIQUE(sync_id, scope_key)` 保证每批每页一条。GitHub `SourceView.scopes` 仍只由 0026 的仓库 scope 组成（不改 `build_source_view`）；PR 与 Issue 的覆盖分别在各自页面诊断中展示。
- `list_github_issues(db, now) -> GitHubIssuesView { issues, latest_sync }`；`latest_sync` 是 `SourceRepository::latest_sync_for_scope_prefix("github", "github_issues:")` 取出的最近一条带 Issue coverage 的 GitHub Source SyncRecord（精确前缀；按 `started_at DESC, rowid DESC`），因此其后的 repo/PR/auth-only sync 记录不会遮盖它（`github_prs:` 记录也不算 Issue 记录）；无 Issue 同步历史为 None。`coverage` 为这条记录的 Issue 页 coverage。
- `GitHubIssueView` 字段：`repositoryId`、`repositoryFullName`（当前 `github_repos.full_name`，改名／转移后显示新名）、`issueId`、`number`、`title`、`state`（`OPEN`／`CLOSED`）、`htmlUrl`、`authorLogin`、`sourceCreatedAt`、`sourceUpdatedAt`、`closedAt`、`firstSeenAt`、`lastSyncedAt`、`lastConfirmedAt`、`missingAt`、`freshness`、`refreshedInLatest`（`row.last_confirmed_sync_id == latest_sync.id`；无 Issue sync 记录为 false）。可空字段全部如实为 null。
- `freshness = evaluate_freshness(now, Some(last_confirmed_at), sources::GITHUB_TTL_MS)`（0034 最终 GitHub Source TTL 30 分钟）。TTL 内失败不立即变 STALE，仅 `refreshedInLatest=false`／SyncResult／coverage 显示未覆盖；超过 TTL 后为 STALE。`get_github_issue(repository_id, issue_id, now)` 不存在 → `github-issue-not-found`（“找不到这个已同步的 GitHub Issue。”）；缺失历史行仍可读并带 `missingAt`。
- 列表排序：`lower(github_repos.full_name), repository_id, number, issue_id`。与 0028 相同：PR 或 Issue 同步后 GitHub Source 的 `latest_sync` 会是对应批次记录，repo scopes 在该非 repo 批次的 `refreshedInLatest` 为 false（真实 scope 结果），仓库 `lastConfirmedAt`/freshness 不受影响；Issue 页面只用 `view.latestSync` 与每 Issue `refreshedInLatest`。

## 4. 命令与前端类型

Tauri commands（`commands.rs`，`lib.rs` 注册）：`list_github_issues()`、`get_github_issue(repository_id, issue_id)`、`sync_github_issues()`。`list/get` 只读本地 SQLite，不联网；`sync` 构造 `OsCredentialStore`、`HttpGitHubTransport`、`HttpGitHubIssueApi`、`GitHubAuthService` 后调用协调器（默认 policy）。错误为 ProjectError code/message，无 token。

`api.ts`：`GitHubIssueState = 'OPEN' | 'CLOSED'`；`GitHubIssue`（对应 Rust View 全字段 camelCase）；`GitHubIssuesView { issues; latestSync: SourceSyncRecord | null }`；`GitHubIssueSyncOutcome { source; view; refreshedPages; failedPages }`；`DesktopApi`／`tauriApi` 方法 `listGithubIssues()`、`getGithubIssue(repositoryId, issueId)`（args `{ repositoryId, issueId }`）、`syncGithubIssues()`。

## 5. 前端页面与路由

- `App.tsx` 新增真实路由 `/github/issues`（`GitHubIssuesPage`）与 `/github/issues/:repositoryId/:issueId`（`GitHubIssueDetailPage`）；保留 `/github`、`/github/:repositoryId`、`/github/pull-requests` 及 PR 详情。`GitHubPage` header actions 在既有 `查看 Pull Requests` 旁新增 `查看 Issues` 链接；GitHub 导航在 Issue 子路由仍 active。
- **Issue 列表页**：并发 `listGithubIssues()` + `listSources()`；loading `StatePanel`；列表读取失败 → error StatePanel + 真实消息 + 重试；来源读取失败 → 保留 Issue 列表与 Issue 诊断，并单独 `role=alert` 提示来源状态无法读取；来源不存在 → 诚实未初始化／未连接提示；来源停用有提示。诊断区用 `view.latestSync`（Issue 同步记录）显示最近 result（raw + 中文）、error、开始／结束时间、未覆盖 coverage 的 scopeLabel/message/code 与覆盖页计数；无 Issue 同步记录显示“尚无 Issue 同步记录。”；空 coverage 显示“未记录范围”，不冒充无缺口。GitHub Source 健康（raw+中文）与鲜度、最后成功、内部 TTL 单独展示，不与 Issue 同步结果混淆。
  - Issue 卡片：标题（纯文本 heading）、`#number`、`repositoryFullName`、state 原始徽章+中文（`OPEN` 开放 / `CLOSED` 已关闭）、`authorLogin ?? '未知作者'`、每 Issue freshness 原始+中文、`lastConfirmedAt` `<time dateTime=ISO>` 本地显示、可用时显示 `sourceUpdatedAt`/`closedAt`、`missingAt !== null` 显示 `当前 GitHub 列表未返回 · 历史保留`、有 `latestSync` 且 `!refreshedInLatest` 显示 `最近一次同步未覆盖`；卡片底部“查看 Issue 详情”链接到 `/github/issues/{repositoryId}/{issueId}`（aria-label 含标题/编号）。不显示 draft/merged 等 PR 专属字段。空态：`还没有同步的 Issue`，提示到 Settings 选择仓库并同步，不显示虚假数量。
  - 同步按钮 `同步 Issues`：调用 `syncGithubIssues()`，busy/loading 禁用（`正在同步…`）；成功用 `outcome.view` + `outcome.source` 更新并显示 `已刷新 N 页 Issues[，M 页未覆盖]。`；ProjectError 时 `role=alert` 真实消息，保留旧数据，做**一次**有界 `listGithubIssues`+`listSources` 刷新（不循环重试）。`useGithubIssues` 的 generation/mounted/sync-in-flight 守卫防止旧加载响应覆盖较新的同步结果；无 GitHub 写／评论／关闭／标签／Review 控件／token UI。
- **Issue 详情页**：`useParams` 取 `repositoryId`、`issueId`；并发 `getGithubIssue` + `listSources`；loading/error/retry（错误含真实消息，如未找到）；路由参数变化或卸载时旧响应不得串页（generation + 请求 id 守卫）。展示所有保存字段并标注：repositoryFullName（link `/github/:repositoryId`）、repositoryId、issueId（GitHub Issue 稳定身份）、number（仓库内编号）、title、state（raw+中文）、htmlUrl（外部链接）、authorLogin（null → 未提供）、sourceCreatedAt、`sourceUpdatedAt · 来源更新时间（元数据，不是事件时间）`、closedAt（null → 未提供）、firstSeenAt、lastSyncedAt、lastConfirmedAt、freshness（raw+中文）、`refreshedInLatest`（最近一次 Issue 同步：已确认／未覆盖）、missingAt 缺失标记（非空显示“当前 GitHub 列表未返回该 Issue · 历史快照保留”；为 null 只显示中性“未标记缺失”并说明仅完整成功枚举未返回才标记、未覆盖不能说明仍存在或 GitHub 当前返回了它）、GitHub Source 健康与来源读取错误提示；返回 `/github/issues` 链接。无任何写按钮、评论、修改、关闭、标签、Review 链接。
- 样式复用 `ui.tsx`/`styles.css` tokens、既有 `.github-*`/`.github-issue-*` 与 `sourceFormat.ts` / `projectFormat.ts`；无新设计变量或远程资源；焦点可见、状态不只靠颜色、响应式。

## 6. 测试与边界

- 后端 `tests/github_issues.rs` 24 个集成测试（含 loopback HTTP 与回滚）：仅选中仓库；分页顺序与空页；200 字段/状态/缺失 null/created、updated、closed 时间；HTTP GET-only、query、Bearer/Accept/UA/If-None-Match、Link/304、PR 过滤（混合页跳过 PR、全 PR 页成功空页、`pull_request:null` 当 Issue、原始满页 has_next）、`github_pull_requests` 不变、状态分类与 retry_after、无 token 泄漏；ETag 304 链只确认不覆盖快照／不推进 last_synced；标题/状态更新原地 upsert；部分页失败保留旧快照/ETag/确认并恢复；全部失败不误改 health／连接且有 TTL 边界；限流 429 停止整批与 retry hint、后续恢复；401 首请求或先前成功后出现 → REAUTH_REQUIRED、PERMISSION_DENIED、revoked coverage、剩余仓库未请求、批后 Err、不会事后 AVAILABLE；403 非限流只影响该仓库并继续下一仓库；404 保留历史；Network/Server 有界重试、其他不重试、max_attempts 至少 1；分页上限 partial 不误标 missing/prune；missing 标记历史保留与回归；同 number 两仓库／复合键 get／仓库改名后新 fullName；单事务回滚（后置触发失败回滚已写快照/游标/确认/missing/health；304 确认与 health 触发回滚）；早完成仓库与后失败仓库混合批次；`latestSync` 精确前缀隔离（repo/PR/auth-only 记录不遮盖，`github_prs:` 与 decoy 不算 Issue 记录）；同 now 的 `refreshedInLatest` 精确 sync id 判断；字段 camelCase 序列化；迁移版本 11 与表清单更新。
- 前端 `GitHubIssues.test.tsx` 25 个测试：列表 loading/error/retry/empty/source missing/source error；真实字段/state 中文/freshness/时间/详情链接/无写控件；PARTIAL/FAILED gaps、覆盖页计数、`最近一次同步未覆盖` 与 missing 历史保留标记、空 coverage 文案；来源健康/鲜度/TTL 独立；同步 busy/成功计数（含部分失败）/错误保留旧数据与单次有界 reload／旧初始加载晚到不覆盖 sync 结果；详情 loading/全部字段/null 诚实（作者/closedAt 未提供）、`sourceUpdatedAt` 明确非事件时间、`refreshedInLatest`、missing 非空与 `{missingAt:null, refreshedInLatest:false}` 中性文案；详情错误/未找到/重试、路由切换旧响应不串页；`/github/issues` 命中 Issue 列表而非 repo detail、详情路由、PR 路由仍工作、GitHubPage 两个链接与导航 active；无写／评论／关闭／标签／Review 控件。
- **不做**：GitHub mutation／创建／编辑／关闭／评论／标签／指派；Issue body／labels／assignees／milestone／comments／state_reason 采集与展示；GitHub PR（0028 独立）；Review／远端 Branch；ActivityEvent 写入（0030 负责语义时间活动）；TaskLink（0031）；真实 GitHub 网络自动测试（0035）。PR 与 Issue 共用的仓库 scope 在非 repo 批次的 `refreshedInLatest=false` 是真实定位；0034 最终 TTL 与 Source 周期见 [校准记录](performance-ttl-calibration-0034.md)。
