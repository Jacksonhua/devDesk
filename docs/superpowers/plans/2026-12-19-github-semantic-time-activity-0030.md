# GitHub PR／Issue 语义时间活动实施计划（0030）

**Goal:** 把已同步 GitHub PR／Issue 的**有证据的观察变化**接入统一 Activity 时间线：可为证实的 PR 开启／合并、PR 其他可见更新、Issue 状态／标题更新生成 `activity_events`；`occurred_at` 只取与事件严格对应的来源语义时间（PR `created_at`／`merged_at`／纯关闭的 `closed_at`、Issue 纯关闭的 `closed_at`），其余快照差异 `occurred_at=NULL`（仅检测到，`collected_at` 展示）；首次导入、无变化同步、仅 `updated_at` 变化、消失/不可访问、失败批次不产生伪事件；事件与 PR／Issue 快照、覆盖、游标同事务原子提交且幂等去重；Activity 时间线现有排序＋发生／检测分区直接复用并展示。

**Architecture:** 新迁移 `0013_github_activity_baselines.sql` 只加一张 `github_pull_request_baselines` 表（记录每仓库最近一次**完整成功** PR 枚举时间，用来判定“基线后新出现的 PR 确实新开启”，防止首次导入历史 PR 伪造 OPENED）。新模块 `github_activity.rs` 持有纯事件推导规则、基线读写与事务内事件插入 helper；`github_pull_request.rs` 与 `github_issue.rs` 同步协调器在只读预取阶段读取旧快照并推导事件计划，在原有唯一事务中写入 `activity_events`（PR 完整成功时更新基线）。不新增 Tauri 命令／IPC 类型；Activity 页面已能读所有来源并按 `occurredAt` 分桶/把 `occurredAt=null` 放“仅检测到”区，只需少量 time_source 显示完善与测试。

**Tech Stack:** Rust 2021、SQLx SQLite、serde_json、uuid、sha2（如需）；Tauri 2；React 19 + TypeScript + Vitest，无新依赖。

## Global Constraints

- 只读 GitHub 语义不变：不调用任何 GitHub 写 API；事件完全由 0028／0029 已同步的本地快照变化推导。不修改 GitHub 数据、不新增 GitHub 请求。
- **事件类型只允许** `GITHUB_PR_OPENED`、`GITHUB_PR_UPDATED`、`GITHUB_PR_MERGED`、`GITHUB_ISSUE_UPDATED`；不发明 `GITHUB_PR_CLOSED`、`GITHUB_ISSUE_OPENED` 等新类型，不生成 Review／Branch／Commit 等 0030 范围外事件。
- **时间语义（核心验收）：**
  - `occurred_at` 只能是严格对应事件的来源语义时间：
    - `GITHUB_PR_OPENED`：`source_created_at`（GitHub PR `created_at`，PR 开启时间），`time_source="github_pr_created_at"`。
    - `GITHUB_PR_MERGED`：`merged_at`（`time_source="github_pr_merged_at"`）；缺失则 `occurred_at=NULL`、`time_source=NULL`。
    - PR `GITHUB_PR_UPDATED` 仅在“纯 OPEN→CLOSED 状态变化（同时无标题/草稿变化）且 `closed_at` 有值”时取 `occurred_at=closed_at`、`time_source="github_pr_closed_at"`；其余（标题、草稿、重开、混合变化）`occurred_at=NULL`、`time_source=NULL`。
    - `GITHUB_ISSUE_UPDATED` 仅在“纯 OPEN→CLOSED 状态变化（同时无标题变化）且 `closed_at` 有值”时取 `occurred_at=closed_at`、`time_source="github_issue_closed_at"`；其余（重开 CLOSED→OPEN、标题、混合变化）`occurred_at=NULL`、`time_source=NULL`。
  - **`source_updated_at`／GitHub `updated_at` 绝不能作为 `occurred_at`**，也不能仅因它变化（或仅 `html_url`／`author_login`／`closed_at`／`merged_at` 数值变化而 state/title/draft 无变化）产生事件。`occurred_at=NULL` 的事件由 UI 用 `collected_at` 显示“检测到”，不进入已确认发生日期分桶。
- **首次导入基线：** 新表无行（首次 0030 同步）时，新 PR/Issue 只保存快照，不产生 OPENED/UPDATED；已有旧快照的后续变化可以产生事件（因为前后快照均已观察到）。PR `GITHUB_PR_OPENED` 仅当：此前该仓库已有**完整成功** PR 枚举基线 `baseline_at`，该 PR 在旧快照中不存在（无行），且 `source_created_at` 存在且**严格大于** `baseline_at`。否则不产生（历史对象／证据不足）。基线不因部分／失败／401 批次推进，只在仓库完整成功枚举（自然走到 `has_next=false`）的事务内更新为 `now`。
- Issue 首次出现（旧无行）永不产生事件（没有 GITHUB_ISSUE_OPENED 类型；不把 ISSUE_UPDATED 冒充创建）。Issue 事件只来自旧行与新快照的 state／title 观察差异。故 Issue 无需基线表。
- **多步变化只见最终状态：** 只基于旧快照→新快照的可见差异产生最终事件，不推测未观察到的中间状态（例如 OPEN→MERGED 不额外生成 CLOSED 事件；CLOSED→OPEN 只是重开更新，不伪造关闭再开启时间线）。一个批次同一 PR 同时有合并与标题/草稿变化：产生 `GITHUB_PR_MERGED`（按 merged_at）和单独的 `GITHUB_PR_UPDATED`（按上述规则，通常 occurred_at=NULL）各一条，不能把合并时间当标题变化时间；同一 PR 的非合并状态/标题/草稿多个变化合成**一条** `GITHUB_PR_UPDATED`。Issue 同一批多个可见变化合成一条 `GITHUB_ISSUE_UPDATED`。
- **原子与幂等：** 所有事件与快照 upsert／304 确认／page state／missing/prune／SyncRecord+coverage／健康／PR 基线都在**同一个 SQLite 事务**。事务失败回滚全部（不留下事件或新快照/基线）。304 不新推导事件。部分页 200 成功页的已证实变化可随该 PARTIAL 批次提交（事件与快照一致）；失败的页／未覆盖对象不产生事件。不更新 missing 为事件（消失、404、不可访问、未选择都不产生事件，也不删除旧事件历史）。重复同步（304 或 200 相同快照）不产生重复事件；`activity_events.dedupe_key` 唯一索引仍作护栏，插入冲突让事务失败回滚。
- **事件字段：** `source_type='GITHUB'`、`project_id=NULL`（不猜测单一 Project；ProjectRepo 匹配可为多个）、`is_backfilled=0`、`collected_at=now`；`source_id`：PR `github:pr:{repository_id}:{pull_request_id}`、Issue `github:issue:{repository_id}:{issue_id}`；`payload_json` 为有限受控字段（见下），不得包含 token／原始响应体；`id` 为新 UUID。标题／描述为中文可读的存储标题（UI 对非 TASK 原样显示 title）。`time_source` 仅在 `occurred_at` 非空时填上述对应字符串，否则 NULL。
- **不修改** 0001–0012 已发布 migration；新迁移为 0013（合入 0010 的 `0012_git_commit_history.sql` 后从原 0012 重编号）。现有 Rust 测试全部迁移版本/数量/列表/schema 表清单断言更新到 13，并添加 `github_pull_request_baselines`（字母序）。不删除有意义断言。不要修改 ActivityRepository 的可见性/排序规则（GITHUB 已始终可见）；不改变 ActivityPage 的日期/未知时间语义。
- 不推送 main；实现提交到 `feature/M3/0030-github-semantic-time-activity`；不提交 `.sdd/` 报告或临时文件；不提交真实凭据。

## 迁移 `0013_github_activity_baselines.sql`

```sql
-- 0030: last completely successful PR enumeration per repository. Used only to prove
-- that a previously absent PR (created_at > baseline) is newly opened after a known
-- baseline. Never advanced by partial/failed/401 syncs. Issues need no baseline: their
-- events come only from transitions of already-known snapshot rows.
CREATE TABLE github_pull_request_baselines (
    repository_id TEXT PRIMARY KEY NOT NULL REFERENCES github_repos(repository_id) ON DELETE RESTRICT,
    completed_at INTEGER NOT NULL
);
```
不要给 `activity_events` 增列/改表；现有 `dedupe_key` 唯一索引沿用。

## 新模块 `github_activity.rs`（事件推导与存储）

公共/可见项（名称固定，供 PR/Issue 协调器与测试使用）：

```rust
pub const GITHUB_PR_OPENED: &str = "GITHUB_PR_OPENED";
pub const GITHUB_PR_UPDATED: &str = "GITHUB_PR_UPDATED";
pub const GITHUB_PR_MERGED: &str = "GITHUB_PR_MERGED";
pub const GITHUB_ISSUE_UPDATED: &str = "GITHUB_ISSUE_UPDATED";
pub const GITHUB_PR_CREATED_AT_SOURCE: &str = "github_pr_created_at";
pub const GITHUB_PR_MERGED_AT_SOURCE: &str = "github_pr_merged_at";
pub const GITHUB_PR_CLOSED_AT_SOURCE: &str = "github_pr_closed_at";
pub const GITHUB_ISSUE_CLOSED_AT_SOURCE: &str = "github_issue_closed_at";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewGitHubActivityEvent {
    pub event_type: String,
    pub title: String,
    pub description: Option<String>,
    pub payload_json: String,
    pub occurred_at: Option<i64>,
    pub time_source: Option<String>,
    pub dedupe_key: String,
    pub source_id: String,
    pub repository_id: String,   // 仅用于构造 payload / 测试，不一定入库独立列
    pub repository_full_name: String,
    pub number: i64,
    pub pull_request_id: Option<String>,
    pub issue_id: Option<String>,
}

/// 读取该仓库最近一次完整成功 PR 枚举的基线时间（无则 None）。
pub async fn pull_request_baseline(pool: &sqlx::SqlitePool, repository_id: &str) -> Result<Option<i64>, sqlx::Error>;

/// 事务内 upsert 完整成功 PR 枚举基线。
pub(crate) async fn record_pull_request_baseline_in(
    connection: &mut sqlx::sqlite::SqliteConnection,
    repository_id: &str,
    completed_at: i64,
) -> Result<(), sqlx::Error>;

/// 事务内把事件写入 activity_events（source_type='GITHUB', project_id=NULL,
/// collected_at=now, is_backfilled=0）。所有事件先全部 insert；任何失败向调用者返回 Err
/// （由外层事务回滚）。
pub(crate) async fn insert_events_in(
    connection: &mut sqlx::sqlite::SqliteConnection,
    events: &[NewGitHubActivityEvent],
    now: i64,
) -> Result<(), sqlx::Error>;

pub fn derive_pull_request_events(
    previous: Option<&crate::github_pull_request_repository::GitHubPullRequestRecord>,
    snapshot: &crate::github_pull_request_api::GitHubPullRequestSnapshot,
    repository_id: &str,
    repository_full_name: &str,
    previous_complete_enumeration_at: Option<i64>,
    now: i64,
) -> Vec<NewGitHubActivityEvent>;

pub fn derive_issue_events(
    previous: Option<&crate::github_issue_repository::GitHubIssueRecord>,
    snapshot: &crate::github_issue_api::GitHubIssueSnapshot,
    repository_id: &str,
    repository_full_name: &str,
    now: i64,
) -> Vec<NewGitHubActivityEvent>;
```
（可增私有 helper；函数签名若需微调保持语义，报告说明。）

### PR 事件推导（精确规则）

`source_id = github:pr:{repository_id}:{pull_request_id}`；event type 见常量。

**A. `previous == None`（本批首次见到该 PR）：**
- 若 `previous_complete_enumeration_at = Some(b)` 且 `snapshot.source_created_at = Some(c)` 且 `c > b`：
  - 发 `GITHUB_PR_OPENED`：`occurred_at=Some(c)`、`time_source=Some("github_pr_created_at")`；`dedupe_key = github:pr:{repo}:{pr_id}:opened:{c}`。
  - 若 `snapshot.state == GitHubPullRequestState::Merged`：再发 `GITHUB_PR_MERGED`：`occurred_at=snapshot.merged_at`（可为 Some/None）、`time_source=Some("github_pr_merged_at")` 当且仅当 merged_at Some；`dedupe_key = github:pr:{repo}:{pr_id}:merged:{merged_at.unwrap_or(now)}`。这是两次同步间创建并合并：两个来源语义时间都明确，非编造中间事件，记录两事件。
  - `snapshot.state == Closed`（未合并）时只发 OPENED，不额外发事件（不扩展 CLOSED 事件类型）。
- 否则（无基线、created_at 缺失或 `c <= b`）：**不发任何事件**（首次基线／历史对象）。`c == b` 也不发（严格大于）。

**B. `previous == Some(old)`（已存在快照，比较可见字段）：**
- `title_changed = old.title != snapshot.title`；`draft_changed = old.draft != snapshot.draft`；`state_changed = old.state != snapshot.state`。忽略 `source_updated_at`、`html_url`、`author_login`、`closed_at`/`merged_at` 单独变化（不构成可见事件证据）。
- 合并转移：若 `old.state != Merged && snapshot.state == Merged`：
  - 发 `GITHUB_PR_MERGED`：`occurred_at=snapshot.merged_at`（可 None）、`time_source=Some("github_pr_merged_at")` 当且仅当 merged_at Some；`dedupe_key = github:pr:{repo}:{pr_id}:merged:{merged_at.unwrap_or(now)}`。
  - 若 `title_changed || draft_changed` 同时为真：另发一条 `GITHUB_PR_UPDATED`，`occurred_at=None,time_source=None`，`changed` 仅包含 title/draft 的实际变化，`dedupe_key = github:pr:{repo}:{pr_id}:updated:{Uuid::new_v4()}`；描述明确“与合并同时观察到的标题/草稿变化，发生时间未知，仅检测到”。
  - 合并事件本身不因 title/draft 变化延后或使用合并时间给标题变化。若只有合并转移无标题/草稿变化，仅 1 条 MERGED。
- 非合并转移（含 old.state==Merged、new.state==Merged 的标题/草稿变化；旧 OPEN→CLOSED；CLOSED→OPEN；Merged→其他；以及若某种状态未变仅 title/draft 变化）：
  - `changed = []`；若 state_changed 加入 `"state"`，若 title_changed 加入 `"title"`，若 draft_changed 加入 `"draft"`（固定顺序 state,title,draft）。若 `changed` 为空 → **不发事件**（只有 updated_at 等非证据变化不算）。
  - 若 `old.state == Open && snapshot.state == Closed && changed == ["state"] && snapshot.closed_at = Some(c)`：`occurred_at=Some(c)`、`time_source=Some("github_pr_closed_at")`、`dedupe_key = github:pr:{repo}:{pr_id}:closed:{c}`。
  - 其他：`occurred_at=None`、`time_source=None`、`dedupe_key = github:pr:{repo}:{pr_id}:updated:{Uuid::new_v4()}`。
  - 发**一条** `GITHUB_PR_UPDATED`；title 用新快照标题；description 列出实际 changes（如 `状态 OPEN → CLOSED`、`标题已更新`、`草稿状态已更新`）并说明发生时间来源或“发生时间未知，仅检测到”；`payload_json` 含 `repositoryId`、`repositoryFullName`、`number`、`pullRequestId`、`previousState`、`state`、`changed`（数组）。

### Issue 事件推导（精确规则）

`source_id = github:issue:{repository_id}:{issue_id}`。
- `previous == None` → 永远 `vec![]`（首次发现只建基线；Issue 无 OPENED 类型）。
- `previous == Some(old)`：
  - `state_changed = old.state != snapshot.state`；`title_changed = old.title != snapshot.title`；忽略 `source_updated_at`、`author_login`、`html_url`、`closed_at` 单独变化。
  - `changed=[]`；state_changed→`"state"`，title_changed→`"title"`；空 → 不发事件。
  - 若 `old.state == Open && snapshot.state == Closed && !title_changed && snapshot.closed_at = Some(c)`：`occurred_at=Some(c)`、`time_source=Some("github_issue_closed_at")`、`dedupe_key = github:issue:{repo}:{issue_id}:closed:{c}`。
  - 否则 `occurred_at=None`、`time_source=None`、`dedupe_key = github:issue:{repo}:{issue_id}:updated:{Uuid::new_v4()}`。
  - 发一条 `GITHUB_ISSUE_UPDATED`（即使变化只是状态/标题；CLOSED→OPEN 重开 occurred_at=NULL）；title 用新快照标题；description 列出 changes 与时间说明；payload 含 `repositoryId`、`repositoryFullName`、`number`、`issueId`、`previousState`、`state`、`changed`。

### 标题／描述／payload 约定（测试断言可依据）

- 存储标题（Activity 卡片 headline，非 TASK 原样显示）：
  - `GITHUB_PR_OPENED`: `PR {repository_full_name} #{number} 已开启：{new_title}`
  - `GITHUB_PR_MERGED`: `PR {repository_full_name} #{number} 已合并：{new_title}`
  - `GITHUB_PR_UPDATED`: `PR {repository_full_name} #{number} 已更新：{new_title}`
  - `GITHUB_ISSUE_UPDATED`: `Issue {repository_full_name} #{number} 已更新：{new_title}`
- `description`：简洁中文说明实际观察到的变化与时间语义，例如 `观察到的变化：状态 OPEN → MERGED。发生时间取 GitHub merged_at。` / `观察到的变化：标题已更新。没有与这些变化严格对应的来源时间，发生时间未知，仅检测到。` / 新 PR `在最近一次完整 PR 枚举之后出现；发生时间取 GitHub created_at。` 等等。`occurred_at=NULL` 的描述必须明确“发生时间未知，仅检测到”；不得暗示精确发生时间。description 可空但建议非空。
- `payload_json`：稳定可解析 JSON（serde_json），无 token/原始响应体；上述字段 camelCase；`previousState` 对 new PR 为 null，`state` 为新状态，`changed` 数组元素为 `"state"`/`"title"`/`"draft"`（new PR opened 可用 `["opened"]`，merged `["state"]`，同时 title/draft 更新事件按其 changed）。`title` 不入 payload（避免重复/膨胀）。
- `dedupe_key` 格式：语义事件使用对象外部 ID + 事件种类 + 语义时间（如 `github:pr:1001:91:merged:1700000000000`）；检测到的事件使用对象外部 ID + `updated`（或 issue 同）+ `Uuid::new_v4()`。所有 key 全局唯一（PR/Issue 前缀不同）。唯一约束冲突必须让事务失败回滚，不 swallow。

## 同步协调器接线

### `github_pull_request.rs`
- 每个仓库预取前：`let baseline = github_activity::pull_request_baseline(database.pool(), &repository.repository_id).await?;`；并读取该仓库已有 PR 记录（可在循环外 `let existing = store.list_with_repository().await?` 过滤成 `HashMap<(String,String), GitHubPullRequestRecord>`；或每仓库 `list_by_repository`——若新增只读方法可保持原方法不变）。
- 200 分支：在把 `fetch.items` move 进 `PlannedPageWrite::Snapshot` 前，对每个 item 用 `existing` 里对应旧记录 + `baseline` + `repository.full_name` + now 调 `derive_pull_request_events`；把返回事件加入 `planned_events`。同一 `(repo, pr_id)` 每批最多推导一次（可用 HashSet 防重复，避免异常重复页）；`planned_event_keys: HashSet<String>` 防同 key 重复（不应发生）。
- 304 分支：不推导事件。失败/限流/401/上限分支：不推导事件。
- 事务内（`insert_sync_in` 后，快照/确认 page-state/missing-prune 之后或任意顺序均可，但全在 commit 前）：`github_activity::insert_events_in(&mut transaction, &planned_events, now).await?;`；对每个 `completed` 仓库（完整成功枚举）`github_activity::record_pull_request_baseline_in(&mut transaction, &repo.repository_id, now).await?;`。部分/失败/401 仓库不更新基线。任何 insert 失败 → `?` 使事务回滚。
- 已有行为（coverage/result/health/401/retries/missing/prune）不得改变；仅新增事件+基线。事件不进入 SyncRecord coverage 计数。

### `github_issue.rs`
- 每个仓库预取前读取该仓库已有 Issue 记录（同法 `list_with_repository` 过滤 map 或新增按仓库读取方法）。
- 200 items：对每个 item 取旧记录（可能 None）→ `derive_issue_events(previous, item, repo_id, full_name, now)` 加 `planned_events`；不推导基线（Issue 无基线）。304/失败分支不推导。
- 事务内（commit 前）`github_activity::insert_events_in(&mut transaction, &planned_events, now).await?;`。不改变其他逻辑。

### `lib.rs` / 模块注册
- `pub mod github_activity;`；不新增 Tauri 命令，不改 `commands.rs`、不改 `api.ts`、不改 PR/Issue view DTO。`activity_events` 已由 0009 的 ActivityPage/`ActivityRepository` 读取（`source_type='GITHUB'` 始终可见）；无需改 ActivityRepository/ActivityPage 的查询与日期语义。

## Task 1（后端）— 文件与测试

**Files：** Create `migrations/0013_github_activity_baselines.sql`、`src/github_activity.rs`；Modify `src/github_pull_request.rs`、`src/github_issue.rs`、`src/lib.rs`；Modify `tests/github_pull_requests.rs`、`tests/github_issues.rs`（新增 0030 场景 + 调整受新事件影响的既有断言）；Modify 全部既有 Rust 测试迁移 12 断言（`tests/database.rs`、`diagnostics.rs`、`projects.rs`、`project_path_lifecycle.rs`、`project_repo_associations.rs`、`tasks.rs`、`github_repos.rs`、`github_matching.rs`、`github_pull_requests.rs`、`github_issues.rs`：grep `migration_version, 11`、`migrations.len(), 11`、`vec![1..11]`、`"11"` context、schema 表清单含 `github_issue_pages`/`github_issues`，更新到 12 并加 `github_pull_request_baselines`；`database.rs` 逐条迁移断言加 12；message 文案更新）。不改前端/README/docs/tracker/.sdd 提交。

**新测试（尽量复用现有 `tests/github_pull_requests.rs`、`tests/github_issues.rs` 里的 Harness/queue/ok_page 等 helper，不要复制整套 4000 行 harness 到新文件；可在 `github_activity.rs` 里加 `#[cfg(test)]` 纯函数矩阵单测）**：
1. **PR 首次基线/重复：** 首次完整同步已有 OPEN PR（created_at 早于任何基线）→ activity_events 0；`github_pull_request_baselines` 行 = (repo, now)；重复 304/200 相同快照 → 仍 0；仅 `source_updated_at`／html_url 变化 → 0；不产生 OPENED/UPDATED。
2. **PR_OPENED：** 基线存在后，新 PR 出现在 200 页且 `created_at > baseline`、state OPEN → 恰一条 `GITHUB_PR_OPENED`，`occurred_at=created_at`，time_source `github_pr_created_at`，collected_at=now，source_type GITHUB，project_id NULL，is_backfilled false，source_id、title、description、可控 payload；无 OPENED 的 `updated_at` 干扰；`created_at <= baseline` 或缺失 → 0；无基线（首同步新 PR）→ 0。
3. **PR_MERGED：** 旧 OPEN→新 MERGED，merged_at = T_m，updated_at=另一个值 → 恰一条 GITHUB_PR_MERGED，occurred_at=merged_at，time_source `github_pr_merged_at`，description/payload 合理，无多余 PR_UPDATED（若 title/draft 不变）；重复同步不重复；batch 同事务；历史里 `ActivityRepository::list_visible_events` 能读到；CLOSED→MERGED 也在已存在行上产生 MERGED。
4. **PR_UPDATED 检测到：** 已有 PR 改标题（updated_at 设为任意值）→ 一条 GITHUB_PR_UPDATED，occurred_at NULL，time_source NULL，collected_at=now，description 含“仅检测到”，changed ["title"]；draft 变化同；updated_at 单独变化 → 0；纯 OPEN→CLOSED 且 closed_at Some → GITHUB_PR_UPDATED occurred_at=closed_at time_source `github_pr_closed_at` changed ["state"]；OPEN→CLOSED 同时标题变化 → occurred_at NULL；CLOSED→OPEN 重开 → occurred_at NULL；同一 PR 多个变化合一条 UPDATED；MERGED 同时标题变化 → 一条 MERGED（merged_at）+ 一条 UPDATED（NULL，changed ["title"]）。
5. **多步只见最终：** 基线时 OPEN 的 PR，下次看到 MERGED → 仅 MERGED（无 CLOSED 中间事件、无额外 UPDATED）；OPEN→CLOSED→OPEN 两次同步各自检测（CLOSED 纯关闭有 closed_at；重开 NULL）；无未证实中间事件。
6. **Issue：** 首同步 OPEN Issue → 0 event；标题变化（updated_at 变更）→ 一条 GITHUB_ISSUE_UPDATED occurred_at NULL time_source NULL changed ["title"]；纯 OPEN→CLOSED closed_at Some → occurred_at=closed_at time_source `github_issue_closed_at` changed ["state"]；CLOSED→OPEN → NULL；同时标题变化 → NULL；仅 updated_at→0；新 Issue 首次出现（即使 baseline/created_at 新）→ 0；重复不重复。
7. **首次导入历史对象：** PR/Issue 存在历史 created_at/updated_at 很早，第一次 0030 同步不产生任何事件；baseline None 时新 merged PR 也不产生事件；凭空仅 updated_at 不产生。
8. **完整性/失败：** 部分页成功：page1 200 新 PR（基线存在 created_at > b）/标题变化产生对应事件并随 PARTIAL 批提交；page2 失败未观察对象无事件；部分批不更新 baseline（仍旧）；后续完整成功才把 baseline 更新 now。注入失败（如 trigger 在 `activity_events` 插入失败 / baseline upsert 失败 / 已有覆盖 later failure）→ 快照、page state、ETag、事件、SyncRecord/coverage、Health、baseline 全部回滚；去掉 trigger 重试成功恰好一条事件（无重复）。全集失败/401 不产生事件不更新 baseline（可用已有失败路径或新测试）。删除/缺失（missing_at 标记）不产生事件；重现 unchanged 也不产生事件。
9. **隔离与集成：** PR 同步只写 PR 事件类型，Issue 同步只写 ISSUE_UPDATED；repo sync（0026）不改 activity_events；活动事件不改变 PR/Issue view、SyncResult/coverage 数量；`activity::list_visible_activity_events`（或 ActivityRepository）能返回 GITHUB 事件（task visibility 过滤不影响）；按 occurredAt 已知在前/未知在后的既有排序成立（可纯查 repository）。
10. **既有测试修正：** 更新 `tests/github_pull_requests.rs`、`tests/github_issues.rs` 中因 0030 变为合法的活动断言：例如旧 `count(activity_events)==0` 出现在“标题从 First→Second”“state/closed 变化”等已存在行变化的场景，应改为精确断言新增的事件（event_type、occurred_at、count）；仅首同步/重复/重命名等仍应 0。更新注释不要声称“no ActivityEvent ever”。不要删除/弱化其他断言。既有测试总测试数不得减少。
11. **迁移/schema：** 全新数据库 migration_version=13、migrations.len=13、版本列表 1..13；schema 表清单含 `github_pull_request_baselines`，无 Review/Branch 等新表；`github_pull_requests`/`github_issues` 表结构不变（无新列）。

**后端验证（为节省时间，实现者只跑聚焦测试，不跑全量 Rust 套件）：** `$env:CARGO_TARGET_DIR='C:/Users/asd11/AppData/Local/Temp/devdesk-0024-target'`；`cargo fmt --manifest-path <wt>/apps/desktop/src-tauri/Cargo.toml`；`cargo test --manifest-path ... --lib -j 4`（若有 lib unit tests）；`cargo test --manifest-path ... --test github_pull_requests --test github_issues -j 4`；`cargo clippy --all-targets`；最终 controller 会跑全量一次。若测试暴露其他既有测试受 0012 迁移版本影响失败，用 `cargo test --test <affected> ...` 修复；不需要反复全量。TDD 优先（红→绿记录在报告）。报告 `.sdd/reports/0030-task1-implementer.md`。

## Task 2（前端，小任务）

**Files（仅 `apps/desktop/src/**`）：** 修改 `pages/ActivityPage.tsx` 的 time source 后缀映射（不改变日期/排序规则）；可在 `pages/activityFormat.ts` 加 GitHub event type 可读映射（可选，不破坏非 TASK 保留 raw `eventType` 的既有测试与契约）；新增测试到 `Activity.test.tsx`（或新 `GitHubActivity.test.tsx`）。不改 `api.ts` 类型/DesktopApi（0030 无新命令）；若新测试文件复用 Activity.test 的 makeApi 可导入其本地 helper 不方便则写最小 `as unknown as DesktopApi` 局部 mock；完整 DesktopApi fixture 无需新增方法（无新 API）。

行为/测试：
- `timeSourceSuffix` 对已知 GitHub time source 增加中文后缀（保留 raw `timeSource` 文本在 `<code>` 中及原有 `user_operation` → `（用户操作）`）：`github_pr_created_at`→`（PR 创建时间）`、`github_pr_merged_at`→`（PR 合并时间）`、`github_pr_closed_at`→`（PR 关闭时间）`、`github_issue_closed_at`→`（Issue 关闭时间）`；未知来源不加后缀，仍显示 raw。不要改 `occurredAt` 为空的既有语义。
- 测试至少覆盖（使用 `ActivityEvent` sourceType `'GITHUB'` 的真实形状，标题如 `PR acme/widget #7 已合并：...`）：
  1. 已确认发生时间的 GITHUB 事件（occurredAt today + collectedAt 不同）出现在 Today 日期列表（`<time>` 展示 occurredAt，另有 collectedAt），显示来源 `GitHub`、eventType `GITHUB_PR_MERGED`、time_source 原文与后缀 `（PR 合并时间）`，不被当作 TASK。
  2. `GITHUB_PR_UPDATED` with occurredAt null / timeSource null（标题如 `... 已更新：...`，description 含发生时间未知）只出现在“发生时间未知 · 仅检测到”区，即使 collectedAt 今天也不进 Today bucket；有“发生时间未知 · 仅检测到”标记与检测到（collectedAt）时间。
  3. 可加 `GITHUB_ISSUE_UPDATED` known closed_at → suffix `（Issue 关闭时间）`；or all four suffixes via render.
  4. 与 TASK 事件混合时既有排序保持（known events newest first，unknown last）；不回归现有 Activity 测试。
- 运行 `pnpm --dir <wt>/apps/desktop test`（17 files/当前 255 tests + 新增）与 `pnpm --dir <wt>/apps/desktop build`。不改 Rust。报告 `.sdd/reports/0030-task2-implementer.md`。

## Task 3（controller）：文档、整合、验收（较 0028/0029 提速）

- controller 在后台实现期间写 `docs/design/github-semantic-activity-0030.md`（新表/基线、事件类型矩阵与精确规则、时间语义、原子性/去重、不生成/不删历史、UI/排序/检测到、测试），更新 README 导航、`GITHUB_INTEGRATION.md` §9 追加 0030 实现段、`DATA_MODEL.md` §2.9 后加 0030 实现段（可注明 0028/0029 原“不写 ActivityEvent”已由 0030 替代）。若 main 上的 0010 提交合并进来，先 `git merge main` 解冲突（重点 ActivityPage/activityFormat/Activity.test.tsx/styles/tests），保留 0010 的 Git 事件行为。
- 独立 reviewer subagent 审查后端 diff（重点核对事件规则/时间语义/原子性/基线/已有测试更新是否有意义）与前端小任务（可用 final review 兼顾或独立）；Critical/Important 修复后重审；最后全分支 review（含 main 合并）。
- **效率约定：** 实现者只跑聚焦测试（不算全量）；controller 在最终合并树只跑一次全量 Rust `cargo test -j 4` + 前端 test/build + fmt check。若全量遇到明显与本次无关的已知 `tests/projects.rs` 时序 flake，单独复跑该测试并记录，不反复全量。避免实现者为了全量多跑两次。
- 合并：若 main 前进先 merge 到 feature 解冲突重跑全量；`git merge --no-ff feature/M3/0030-github-semantic-time-activity`；通过 main 看板 API 按真实证据勾 0030 的 7 条并 complete；**绝不 push main**；清理 `.sdd` 报告后 worktree 干净。
