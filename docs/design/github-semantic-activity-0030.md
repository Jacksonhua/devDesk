# GitHub PR／Issue 语义时间活动（0030）

0030 将 0028／0029 已同步的 PR／Issue 快照变化接入统一 Activity 时间线。事件只由本地已观察到的新旧快照差异推导，不新增任何 GitHub 请求或写操作；只生成来源证据足以证明的最终变化，绝不编造发生时间或未经证实的中间事件。

## 1. 数据模型：迁移 `0013_github_activity_baselines.sql`

只新增一张表，不改 `activity_events` 结构（沿用 0007 的 `dedupe_key` 唯一索引与既有来源／时间字段）：

```sql
CREATE TABLE github_pull_request_baselines (
    repository_id TEXT PRIMARY KEY NOT NULL REFERENCES github_repos(repository_id) ON DELETE RESTRICT,
    completed_at INTEGER NOT NULL
);
```

`completed_at` 是该仓库最近一次**完整成功** PR 枚举（自然走到 `has_next=false`）的同步时间；由 PR 同步在写快照／事件的同一事务内 upsert。部分页、失败、限流、401、分页上限等不完整批次不更新基线。基线只用于判断“基线后首次出现的 PR 是否确实新开启”，避免把首次导入的历史 PR 当成刚刚开启。Issue 不需要基线表：Issue 只有已存在快照的状态／标题变化才产生事件，首次出现（旧行不存在）永不产生事件。

## 2. 事件类型与字段

只允许四种 `event_type`：

| 事件 | event_type | 产生条件 | occurred_at / time_source |
|---|---|---|---|
| PR 开启 | `GITHUB_PR_OPENED` | 旧快照无该 PR（本批前 DB 无行），已有完整 PR 枚举基线 `b`，`source_created_at = c` 且 `c > b` | `occurred_at=c`，`time_source=github_pr_created_at` |
| PR 合并 | `GITHUB_PR_MERGED` | (a) 旧行存在且旧 state ≠ MERGED、新 state = MERGED；(b) 基线后新开启的 PR 本批首次出现时已 MERGED | `occurred_at=merged_at`（可 NULL），`time_source=github_pr_merged_at` 当且仅当 merged_at 非空；否则发生时间未知 |
| PR 更新 | `GITHUB_PR_UPDATED` | 旧行存在且观察到 state／title／draft 变化（不含仅 updated_at 等非证据变化）；或合并同时观察到 title/draft 变化（另发一条） | 仅“纯 OPEN→CLOSED 状态变化、无 title/draft 变化且 closed_at 非空”取 `occurred_at=closed_at`，`time_source=github_pr_closed_at`；其他情况 NULL / NULL |
| Issue 更新 | `GITHUB_ISSUE_UPDATED` | 旧行存在且 state／title 有变化（不含仅 updated_at 等） | 仅“纯 OPEN→CLOSED 状态变化、无 title 变化且 closed_at 非空”取 `occurred_at=closed_at`，`time_source=github_issue_closed_at`；其他 NULL / NULL |

通用规则：

- `source_type='GITHUB'`、`project_id=NULL`（不猜测单一 Project；ProjectRepo 匹配可多个）、`is_backfilled=0`、`collected_at=now`（批次注入时间）、`id` 新 UUID；`source_id` 为 PR `github:pr:{repository_id}:{pull_request_id}`、Issue `github:issue:{repository_id}:{issue_id}`。
- `source_updated_at`（GitHub `updated_at`）**从不**作为 `occurred_at`；它只影响快照元数据。仅 `source_updated_at`、`html_url`、`author_login`、`closed_at`、`merged_at` 单独变化而 state/title/draft 无变化 → **不产生事件**。Issue 的“可见状态”只有 `state` 与 `title`。
- 首次导入／首次 0030 同步（无基线）时新 PR、新 Issue 只建快照；已有旧快照的后续变化可以产生事件（前后两个快照都已观察）。PR 基线后的新 PR 仅当 `created_at > baseline` 才产生 OPENED；`created_at` 缺失或 `<= baseline` 不产生（不把历史对象伪装成新开启）。
- 不扩展事件类型：Issue 没有 OPENED／CLOSED 专用类型；Issue 重开（CLOSED→OPEN）使用 `GITHUB_ISSUE_UPDATED`、occurred_at NULL；PR 关闭／重开／标题／草稿变化使用 `GITHUB_PR_UPDATED`；不生成 `GITHUB_PR_CLOSED` 等。
- 不重建中间过程：只基于当前旧快照与新快照的可见差异。OPEN→MERGED 只发 MERGED（不额外发 CLOSED 事件）；基线时 OPEN、之后只见 MERGED → 只有 MERGED。基线后新开启且本批已 MERGED 的 PR 记录 `GITHUB_PR_OPENED`（`created_at` 必须存在，occurred_at=created_at）与 `GITHUB_PR_MERGED`（`merged_at` 存在时 occurred_at=merged_at；否则 occurred_at 为 NULL、time_source 为 NULL、仅检测到）——不是推测中间状态；新开启但已 CLOSED（未合并）只发 OPENED，不扩展关闭事件类型。同一批同一 PR 同时合并并有 title/draft 变化：发一条 MERGED（merged_at 或有则 NULL）加一条独立的 UPDATED（NULL，仅列 title/draft 变化），不把合并时间套给标题变化。同一批同一 PR 的其他多个变化合成一条 UPDATED（changed 数组列出 state/title/draft）；Issue 合成一条 UPDATED（state/title）。
- `time_source` 只在 `occurred_at` 非空时取上表对应值；`occurred_at=NULL` 时 `time_source=NULL`。无对应语义时间时绝不填 collected_at 或 updated_at。
- `dedupe_key`：语义时间事件为 `github:pr:{repo}:{prId}:opened:{created_at}`、`github:pr:{repo}:{prId}:merged:{merged_at_or_now}`、`github:pr:{repo}:{prId}:closed:{closed_at}`、`github:issue:{repo}:{issueId}:closed:{closed_at}`；仅检测到的变化为 `github:pr:{repo}:{prId}:updated:{event_uuid}`、`github:issue:{repo}:{issueId}:updated:{event_uuid}`（每个实际转换独占 UUID，避免同一 PR 生命周期内多次更新或同一毫秒内多次转换冲突）。事件只在真实差异上生成；304、重复 200 相同快照、无变化同步不会再次生成。`activity_events.dedupe_key` 唯一索引冲突会使包含它的事务回滚。

### 标题／描述／payload

- 存储标题（非 TASK 由 Activity 直接显示为 headline）：`PR {repository_full_name} #{number} 已开启：{title}`、`PR {repository_full_name} #{number} 已合并：{title}`、`PR {repository_full_name} #{number} 已更新：{title}`、`Issue {repository_full_name} #{number} 已更新：{title}`（`title` 为新快照标题）。
- `description` 为固定中文说明：列出实际观察到的变化（如 `状态 OPEN → CLOSED`、`标题已更新`、`草稿状态已更新`）并说明时间语义；`occurred_at=NULL` 必须明确“发生时间未知，仅检测到”，有语义来源时说明取 `created_at`／`merged_at`／`closed_at`。`description` 可空但实际非空。
- `payload_json` 为受控 camelCase JSON，只含稳定外部标识与差异：`repositoryId`、`repositoryFullName`、`number`、`pullRequestId`（或 `issueId`）、`previousState`（新 PR 为 null）、`state`、`changed`（数组：`state`／`title`／`draft`；新 PR 开启可为 `opened`，合并为 `state`）；不含 token、原始响应体或完整历史数据。`repository_full_name` 使用当前仓库名（改名后显示新名）；`number` 仅显示用途。

## 3. 推导与同步事务接线

`github_activity.rs` 提供纯函数 `derive_pull_request_events(previous, snapshot, repository_id, repository_full_name, previous_complete_enumeration_at, now)` 与 `derive_issue_events(previous, snapshot, repository_id, repository_full_name, now)`：

- PR：`previous=None` 走基线新开启规则（见上）；`previous=Some(old)` 比较 `state`／`title`／`draft`。合并转移优先产生 MERGED；如同时 title/draft 变化附加一条检测到 UPDATED；其他非合并变化列出 changed，为空则不产生；纯 OPEN→CLOSED 且 `changed==["state"]` 且 closed_at 有值取 closed_at 为 occurred_at，否则 NULL。永不比较 source_updated_at。
- Issue：`previous=None` 返回空；`previous=Some(old)` 比较 `state`／`title`；纯 OPEN→CLOSED（无 title 变化）且 closed_at 有值取 closed_at；否则 NULL；为空不产生。

同步协调器（`github_pull_request.rs` / `github_issue.rs`）保持既有分页／ETag／coverage／错误语义不变，只增加：

1. **只读预取阶段**：按仓库读取 `github_pull_request_baselines`（仅 PR）与既有快照记录（按 repository 过滤）。每次 200 页的 item 在写入计划前用旧记录＋基线推导事件；304／失败／限流／401／分页上限不推导。每批每个外部对象最多推导一次（防止异常重复项），dedupe_key 用集合去重。
2. **原有唯一事务**：在 `insert_sync_in` 后（快照 upsert／304 确认／page state／missing 标记／prune 等既有写入任一顺序）调用 `insert_events_in(&mut transaction, &planned_events, now)`；PR 每个 `completed`（完整成功枚举）仓库再 `record_pull_request_baseline_in(..., now)`。事件写入、基线更新与快照／SyncRecord／coverage／健康一并提交或回滚；任何 insert 失败都通过 `?` 回滚整批。旧行未变化时不会计划事件；304 从不推导。
3. 部分页成功（PARTIAL）：只有成功 200 页里已证实的变化产生事件，与其快照一同提交；失败页／未覆盖对象没有事件；不完整仓库不更新基线。后续完整成功才推进基线。整批失败或无成功页的 401 不产生事件；中途 401 时先前成功 200 页的已证实变化随批提交，但当前尚未完整枚举的仓库不更新基线。missing/不可访问/移出选择不产生事件，也不删除旧活动历史。PR 同步只写 PR 三种事件，Issue 同步只写 ISSUE_UPDATED；仓库同步（0026）不写 activity_events。

`insert_events_in` 写入 `activity_events`：`source_type='GITHUB'`、`project_id=NULL`、`is_backfilled=0`、`collected_at=now`、`occurred_at` 按规则、`time_source` 按规则、`dedupe_key`、`payload_json`、`description`。活动事件不改变 PR/Issue 的视图 DTO、SyncResult、coverage 计数或 Source 鲜度。ActivityRepository 原默认可见性（GITHUB 始终可见）与排序（已知发生时间优先、`occurred_at DESC`、`collected_at DESC`、`id ASC`，未知发生时间在后）直接复用，无需改动查询。

## 4. 前端 Activity 时间线

`ActivityPage` 已读取所有来源并按 `occurredAt` 分本地日历日；`occurredAt=null` 的事件被放到独立“发生时间未知 · 仅检测到”区（即使 `collectedAt` 在今天也不进入 Today）。0030 不改变该日期／排序语义，也不改 `occurredAt` 值；只为 GitHub 来源的 `time_source` 增加可读后缀：

- `github_pr_created_at` → `（PR 创建时间）`
- `github_pr_merged_at` → `（PR 合并时间）`
- `github_pr_closed_at` → `（PR 关闭时间）`
- `github_issue_closed_at` → `（Issue 关闭时间）`
- `user_operation` 仍为 `（用户操作）`；未知 time_source 不加后缀，仍显示 raw。

非 TASK 事件的 headline 保持存储的 `title` 原样（不套用 Task 的解释）；description 显示在卡片；卡片仍显示 raw `eventType`、来源 `GitHub`、`sourceId`、时间字段与 time_source 原文＋后缀。已确认发生的 GITHUB 事件进入对应日期；`occurredAt=null` 的只进入“发生时间未知 · 仅检测到”，用 collected_at 显示检测到时间并带“发生时间未知 · 仅检测到”徽章。与 TASK／GIT 事件混合时沿用现有统一排序。无新增页面、路由、IPC 命令或 API 类型。

## 5. 测试与边界

- 后端：`github_activity.rs` 纯函数矩阵单测 + `tests/github_pull_requests.rs` / `tests/github_issues.rs` 中新集成场景（复用既有 Harness）：首次导入不产生事件（历史 PR/Issue 只建基线）、重复同步／304 不重复；基线后新 PR 产生 `GITHUB_PR_OPENED`（occurred_at=created_at，仅 c>b）；OPEN→MERGED 只产生一条 `GITHUB_PR_MERGED`（occurred_at=merged_at，time_source 正确，不用 updated_at）；标题／草稿变化产生 `GITHUB_PR_UPDATED` occurred_at NULL、time_source NULL；只改 updated_at 不产生事件；纯 OPEN→CLOSED 且 closed_at 有值的 PR／Issue 用 closed_at + 对应 time_source；重开／同时标题变化为 NULL；合并与标题同时变化产生 MERGED + UPDATED 两条且时间语义不混；Issue 首次发觉不产生，标题／状态变化产生一条 `GITHUB_ISSUE_UPDATED`；多步只见最终只记录已证实最终变化；部分页成功只提交成功页事件且不推进基线，后续完整成功推进基线；事件写入／基线失败使整批回滚（非空证），重试成功且不重复；失败页／缺失／404 不产生事件不删历史；only GITHUB 事件/现有 ActivityRepository 可读并按既有排序；迁移 version 13 与 `github_pull_request_baselines` 表清单断言。既有 0028／0029 测试中因新规则合法的活动断言按实际事件更新（如 First→Second 标题变化现在产生 UPDATED），其余仍断言 0，不删除有意义的断言。
- 前端 `Activity.test.tsx`（或新增 GitHub 场景测试）：已知 occurredAt 的 GITHUB 事件在 Today 列表并使用 occurredAt／collectedAt 分列展示、raw eventType、来源 GitHub、time_source raw＋中文后缀；`GITHUB_PR_UPDATED` occurredAt=NULL 只在“仅检测到”区、不进入 Today，有“发生时间未知 · 仅检测到”徽章与 collectedAt 检测到时间；`GITHUB_ISSUE_UPDATED` 使用 `github_issue_closed_at` 后缀；与 TASK 混合排序不回归；既有 Activity 测试全通过。
- **不做**：GitHub 网络额外请求或写入；不引入事件历史 API；不生成 Review／Branch／Commit 事件（0010 负责 Git）；不修改 TaskLink（0031）、Overview、Needs Attention、通知；不删除或重写已有 ActivityEvent；不把 missing/404 当删除证明；不把 `updated_at` 当发生时间；不把未观察的中间状态拼成事件。首次基线后新 Issue 不产生 OPENED（无此类型，不把 ISSUE_UPDATED 冒充创建）。完整时间语义与边界以本文件和实现为准。
