# DevDesk 数据模型设计

**版本：** 1.4-draft  
**数据库：** SQLite（V1）

## 1. 设计原则

- 内部主键使用 UUID。
- 外部系统 ID 单独保存，不直接作为内部主键。
- 时间统一存储 UTC Unix 毫秒（INTEGER）。
- 外部快照与内部业务数据分开建模。
- 事件尽量追加，不覆盖历史事件。
- 所有 Collector 写入支持幂等。
- 一个 Project 可有多个本地路径和远程仓库关联。
- Agent Session 完成与 Task 完成相互独立。
- V1 仅保存 Agent Metadata；原始对话、工具输出与摘要不进入数据库。

## 2. 核心实体

### 2.1 Project

Project 是用户确认的工作流／分组容器，不是本地路径、Clone、Git 仓库或 GitHub 仓库。自动发现只产生 Candidate Project；相同 remote 只给合并建议，不能静默合并。Project 及其关联属于 DevDesk 内部元数据，可以由用户编辑，不构成外部写入。

| 字段 | 类型建议 | 说明 |
|---|---|---|
| id | TEXT | UUID 主键 |
| name | TEXT | 项目名称 |
| description | TEXT | 可空 |
| status | TEXT | ACTIVE / ARCHIVED，只表达用户意图 |
| merged_into_project_id | TEXT | 可空；合并后被合并 Project 作为归档别名指向保留的 Project |
| created_at | INTEGER | UTC Unix 毫秒 |
| updated_at | INTEGER | UTC Unix 毫秒 |

合并由用户选择保留的 Project；被合并者不物理删除，而成为指向保留者的别名。已确认关联以及当前 Task／AgentSession 转入保留者；历史 ActivityEvent 保留原始 `project_id` 归因，查询时可通过别名解析到保留者。拆分只移动用户明确选择的关联或条目，不改变其余对象，不删除历史。

### 2.2 ProjectPath

保存 Project 关联的一个规范化本地工作副本根。Git 来源取工作树顶层，每个 linked worktree 各自独立；非 Git 来源取用户确认的项目根。路径大小写、软链接／junction 按实际文件系统身份归一，不能只做字符串比较。

关键字段：`id`、`project_id`、`root_path`、`canonical_path_hash`、`is_primary`、`last_scanned_at`、`last_verified_at`、`availability_state`、`created_at`。

同一 Project 内对规范化根路径建立唯一约束；唯一性是 `(project_id, canonical_path_hash)`，不是全局路径唯一。一个目录可由用户显式加入多个 Project。`availability_state`（如可访问／暂不可访问）是独立观察结果，不能写入用户的归档意图；路径失联不归档、不删除 Project，下次成功验证可恢复。每个 linked worktree 是不同 ProjectPath，不能因共享 common Git dir 而自动视为同一路径。

### 2.3 ProjectRepo

Project 与远程仓库之间经用户确认的关联。关键字段：`id`、`project_id`、`provider`、`external_repo_id`、`repo_url`、`created_at`。

一个 Project 可关联多个 Repo；同一个远程 Repo 也可能被多个本地 Project / Clone 使用。
本地 ProjectPath 读到的 Git remote URL 只是观察证据；ProjectRepo 是用户确认的关联；GitHubRepo 是稳定远程对象的同步记录。对 GitHub，关联以 GitHub 外部 Repository ID 为准，`repo_url` 只用于展示和缓存，不具身份唯一性；SSH／HTTPS 等 URL 规范化只能提出候选，仓库改名或转移沿同一外部 ID 更新而不生成新关联。V1 对非 GitHub remote 不做远程同步，只保留本地观察。

### 2.4 AgentProvider

仅保存 Agent 工具的静态注册信息：`id`、`provider_key`、`display_name`、`adapter_key`。它不拥有运行时启用开关、Source Health、同步记录或鲜度；这些由对应唯一 Source 实例持有，不重复保存 `enabled`／健康。

建议 `provider_key` 使用稳定标识，例如 `codex`、`claude_code`、`opencode`、`dsh`。

### 2.5 AgentSession

| 字段 | 类型建议 | 说明 |
|---|---|---|
| id | TEXT | 内部 UUID |
| provider_id | TEXT | AgentProvider 外键 |
| external_session_id | TEXT | 来源 Session ID |
| project_id | TEXT | 最多直接归属一个 Project，可为空；按下方规则自动关联或由用户确认 |
| title | TEXT | 可空 |
| working_directory | TEXT | 可空；来源明确给出的工作目录，不等于必然等于 ProjectPath，注意隐私 |
| source_reference | TEXT | 可空；来源文件或记录定位引用，敏感，不含正文 |
| status | TEXT | 最近一次可靠观察：ACTIVE / COMPLETED / FAILED / UNKNOWN；来源暂不可达不覆盖上次可靠观察 |
| status_native | TEXT | 可空；已验证 Provider 的原生状态／事件映射依据（例如 Codex 的 task_started、task_complete、task_complete:error、turn_aborted），不替代标准 status |
| status_observed_at | INTEGER | 可空；DevDesk 最近一次成功确认状态证据的时间，与 collected_at、Source 新鲜度分开；未变化的成功扫描可推进 |
| started_at | INTEGER | 可空 |
| ended_at | INTEGER | 可空 |
| last_activity_at | INTEGER | 可空 |
| collected_at | INTEGER | 最近一次成功确认的时间；未变化的成功扫描也可以推进 |
| created_at | INTEGER | 首次入库时间 |
| updated_at | INTEGER | DevDesk 中记录内容最近变化的时间，不由未变化的时间戳确认推进 |

唯一约束：`UNIQUE(provider_id, external_session_id)`。

0019 实现（migration 0017）另存内部 `status_cursor` 与 `status_processed_count`：按文件顺序读取的已验证生命周期观察只在游标后缀上处理，不在每次扫描重放历史。首次完整状态扫描（或既有旧行的首次升级扫描）建立基线：保存当前观察状态但不生成 ActivityEvent；后续扫描仅对新的、来源明确证明的状态转换生成 `AGENT_SESSION_STARTED`／`AGENT_SESSION_COMPLETED`／`AGENT_SESSION_FAILED`／`AGENT_SESSION_INTERRUPTED`，`occurred_at` 只在来源事件提供有效时间时填写，缺失时保持 NULL（仅检测到，collected_at 不代替 occurred_at）。文件被截断、解析失败、超长或游标不再匹配时保留上次可靠状态与观察时间，并把该次来源同步标为部分失败，不猜测回退。Codex 0.180.0-alpha.5 已验证映射：`task_started`→ACTIVE；`task_complete`（无 error）→COMPLETED；`task_complete` 带非空 `error`→FAILED；`turn_aborted`→UNKNOWN（原生标记单独保留）；其他事件与缺失证据不改变状态。此路径不保存或记录任何消息、推理或工具输出。

V1 不保存摘要、对话正文或工具输出，不从内容推断标题；只保存来源明确提供的元数据、显式标题和来源引用。状态只使用四个标准化值：`ACTIVE`、`COMPLETED`、`FAILED`、`UNKNOWN`；`FAILED` 仅当来源明确表达失败，`UNKNOWN` 不是失败。`COMPLETED` 非终态，来源之后可靠证明同一 Session 恢复运行时可再次变为 `ACTIVE`，只有证据证明真实状态转换时才生成事件；不能从静默、时间流逝或文件消失推断。每个 Provider 的映射必须由其脱敏样本与测试固定。来源暂时不可达时保留上次可靠状态并单独显示新鲜度／不可达，不能将“数据过期”当作“会话状态未知”。

**0021 实现（migration 0019）：** 除 Codex 外新增静态 Provider `opencode` 与唯一 Source `agent_opencode`。OpenCode 2.4.1 读取 `session_v2` 元数据与 `project` 上下文的只读 WAL 数据；`directory/title/time_created/time_updated` 映射 working_directory/title/started_at/last_activity_at，空闲时 `time_idle` 映射 ended_at；`time_busy > time_idle` → ACTIVE，空闲 `idle_outcome` succeeded/failed/interrupted → COMPLETED/FAILED/UNKNOWN（中断不当作失败）；无 outcome 不推断。其状态是 snapshot：`status_processed_count=0` 保留游标语义，首次完整扫描建基线无 Activity，之后只在实际状态转换时写同一套 `AGENT_SESSION_*` Activity。来源自带 project id 写 source_group_key／label（仅显示标签，不创建 DevDesk Project）。详见 [OpenCode Adapter（0021）](../../docs/design/opencode-adapter-0021.md)。

**0022 实现（migration 0020）：** 新增静态 Provider `claude_code` 与唯一 Source `agent_claude_code`。Claude Code 2.1.185 的 JSONL 只读取白名单元数据 `sessionId/cwd/version/timestamp/aiTitle`；message/tool/attachment/lastPrompt/error 文本不进入 AgentSession（`aiTitle` 为显式来源标题）；最早时间戳→started_at、最新→last_activity_at，无可靠 ended_at。已验证记录没有会话级显式状态，全部保持 UNKNOWN 且不生成 AGENT Activity。`version` 缺失/未验证的会话跳过并报部分失败；损坏行跳过但保留其他有效记录。详见 [Claude Code Adapter（0022）](../../docs/design/claude-code-adapter-0022.md)。

**DSH 实现（migration 0021）：** 新增静态 Provider `dsh`（显示名 DeepSeek Harness）与唯一 Source `agent_dsh`。DSH Desktop 0.3.0-rc.4 的会话文件位于 `~/.dsh/sessions/<encoded-workspace>/<id>/session.v4.jsonl.zstd`，只解码首条 `type="session"`、`version=4` 的会话头（`id`、`createdAt`、`cwd`、`origin`）；`origin=subagent|side` 的子会话不进入用户 AgentSession 列表，与 DSH 自身侧栏一致。标题与最近活动只读 `storages/session_projcache/sessions/<id>.json` 的 `rows.title.val` 和 `rows.sessionListMetadata.val.lastPromptAt`（DSH 已接受的客户端标题、最近人工 prompt 时间）；`titleInput`、preview、消息/工具投影不读取。`cwd`→working_directory，`createdAt`→started_at，来源分组键/标签由显式 `cwd` 派生（只作显示标签）。已验证格式没有统一会话级状态证据，全部保持 `UNKNOWN` 且不产生 AGENT Activity。版本/格式不匹配的文件跳过并报部分失败；缓存缺失只令标题/最近活动为空，不丢会话。打开方式为**默认桌面应用**；DSH 的 CLI 继续入口与指定目录打开暂未验证，后端如实返回 `dsh-cli-desktop-managed` / `agent-directory-unsupported`，详情仍展示两个打开通道。详见 [DSH Adapter](../../docs/design/dsh-adapter.md) 与 [ADR-0025](../adr/0025-dsh-metadata-only-agent-provider.md)。

`working_directory` 与 ProjectPath 匹配时，精确命中或唯一归属于一个已确认根路径可自动关联；命中多个 Project，或只能依靠共同 Git 仓库推断时必须保持候选／由用户确认；无候选则保持未关联。monorepo 子目录不创建新 ProjectPath。

### 2.6 Task

DevDesk 自己维护的个人任务，是唯一由用户管理的工作项。

字段建议：`id`、`title`、`description`、`status`、`priority`、`due_date`、`project_id`、`created_at`、`updated_at`、`completed_at`、`deleted_at`。`project_id` 最多指向一个 Project（可空），跨项目引用通过 TaskLink 表达。

固定状态：`BACKLOG`、`TODO`、`IN_PROGRESS`、`REVIEW`、`DONE`、`CANCELLED`。箭头只代表建议看板顺序，不是严格状态机，普通 Task 可移动到任意状态。进入 DONE 写 `completed_at`，离开 DONE 清空，CANCELLED 不写完成时间。删除为逻辑删除：写 `deleted_at`，默认看板、待办计数和 Needs Attention 排除，TaskLink 与 Activity 历史保留并随 Task 隐藏；恢复时保留原链接和历史。

`priority` 可空，允许值仅为 `LOW`、`MEDIUM`、`HIGH`、`URGENT`；默认空（未设置），排序与权重为 `URGENT > HIGH > MEDIUM > LOW > NULL`，V1 不支持自定义优先级。`due_date` 可空，是 TEXT 类型的人工校准本机日历日期（如 `YYYY-MM-DD`），不是 UTC Unix 毫秒瞬间；不含具体时刻、不做时区换算、不用于截止时间型提醒。事件／创建／完成／确认时间仍统一为 UTC Unix 毫秒。

### 2.7 TaskLink

可选关联任务与已同步的稳定对象：`task_id`、`target_type`、`target_id`、`created_at`。V1 `target_type` 仅允许 AgentSession、GitHubPullRequest、GitHubIssue，`target_id` 指向目标内部对象身份并保留仓库上下文；Branch 不进入 V1 TaskLink。允许跨 Project 链接并显示目标 Project；关联本身不意味着自动同步状态。目标因授权撤销、同步失败或删除暂不可用时，链接保留并显示“不可用／目标缺失”，不静默删除；多态外键的具体约束方式仍待定。

**0020 实现（migration 0018）：** 新表 `task_links(id, task_id REFERENCES tasks ON DELETE RESTRICT, target_type, target_id, created_at)`，唯一 `(task_id,target_type,target_id)`，类型 CHECK 预留 `AGENT_SESSION`／`GITHUB_PULL_REQUEST`／`GITHUB_ISSUE`；本工单服务只接受 `AGENT_SESSION`，并以内部 `agent_sessions.id` 校验目标存在，不接受 external id、标题、路径或 Branch。读取通过 AgentSession 读取模型补全当前元数据与 Project，不保存快照；Task 无状态变化或 Activity 写入、`tasks.updated_at` 不因链接改变。Task 逻辑删除后链接随 Task 隐藏且恢复后保留；目标缺失／来源不可用／停用／同步失败／最近成功扫描未再观察时链接保留并明确显示不可用或目标缺失，只有用户显式解除才删除 link。取消 Project 关联只让目标 Project 为空，绝不让链接失效或删除。详见 [TaskLink 到 AgentSession（0020）](../../docs/design/task-link-agent-session-0020.md)。

**0031 实现（复用 migration 0018 的预留类型，无新 migration）：** `task_links.target_type` 的既有 CHECK 现在接受 `GITHUB_PULL_REQUEST`、`GITHUB_ISSUE`，共用同一张表、唯一键、Task 逻辑删除/恢复与 UI，不设 Branch/Review。GitHub 目标的 `target_id` 是内部的稳定复合身份 `repositoryId:objectId`（`pull_request_id` 或 `issue_id`，均为 GitHub 外部数字 ID；不是仓库内 number、标题或 URL）。创建事务验证内部行存在且 `missing_at IS NULL`，重复同目标幂等；读取只从本地 PR/Issue 同步快照和 `github_repos` 投影当前标题/仓库名/状态/作者，`github_repos.repository_id` 重命名或转移不改变身份，`github_target.projects` 只列显式 active `project_repos(provider='github', external_repo_id=repository_id)` 对应 Project，可为多个或空，绝不猜 Task 自己的 Project。GitHub 来源未配置/停用/健康非 AVAILABLE、PR 或 Issue scope 最近同步失败/取消、目标 `missing_at` 非空或本地目标行缺失时链接仍返回并标不可用/目标缺失；`freshness` 独立显示提示。链接不修改 Task 状态、Activity、GitHub 或 Agent。详见 [TaskLink 到 GitHub PR／Issue（0031）](../../docs/design/task-link-github-objects-0031.md)。

### 2.8 GitHubRepo / GitHubPullRequest / GitHubIssue

保存 GitHub 只读同步对象。GitHubRepo 以 GitHub 外部 Repository ID 为稳定身份；PullRequest／Issue 保留外部 ID、仓库 ID、编号、URL、标题、状态、更新时间和最近确认时间。SSH／HTTPS 等 URL 规范化只用于候选匹配，仓库改名或转移沿同一外部 ID 更新，不生成新对象或新 ProjectRepo 关联。

外部 ID 建立唯一约束；不要将 GitHub number 当作跨仓库全局唯一键。

### 2.9 ActivityEvent

统一活动事件，只记录来源证据能够证明的已发生事项或变化。首次发现某对象只建立实体快照，不生成历史 ActivityEvent。

| 字段 | 类型建议 | 说明 |
|---|---|---|
| id | TEXT | UUID |
| project_id | TEXT | 可空 |
| source_type | TEXT | AGENT / GIT / GITHUB / TASK / SYSTEM |
| source_id | TEXT | 来源对象内部或外部标识 |
| event_type | TEXT | 事件类型 |
| title | TEXT | 展示标题 |
| description | TEXT | 可空 |
| payload_json | TEXT | 有限、可控的扩展数据 |
| occurred_at | INTEGER | 可空；来源证据证明的实际发生时间，未知则为空，不得用采集时间填充 |
| collected_at | INTEGER | DevDesk 检测到或确认该事件的 UTC Unix 毫秒 |
| time_source | TEXT | 可空；`occurred_at` 的来源／精度（如 Git committer 时间、Provider 显式语义时间），不得含糊 |
| is_backfilled | INTEGER | 0/1；是否为首次接入时导入的 Historical Backfill，不与实时发生混淆 |
| dedupe_key | TEXT | 幂等去重键 |

建议对 `dedupe_key` 建立唯一索引（允许空值按 SQLite 语义处理），并对 `project_id + occurred_at`、`source_type + occurred_at` 建立查询索引。

首次观察、初始历史导入、以及成功但没有变化的扫描不得产生“刚刚发生”的活动。两次轮询之间只见最终快照时，只记录证据能证明的最终变化；若来源本身提供有时间的活动历史，可以按该证据导入，但仍必须保留发生时间与来源精度。`occurred_at` 为空的记录只能在“检测到”的时间语义下展示，不能进入已确认发生的 Today／This Week 分桶。

Git 首次登记时，有限最近窗口内的本地提交可作为明确标记的 Historical Backfill 导入为 `GIT_COMMIT_CREATED`：`occurred_at` 取 committer 时间（不是 author 时间），`collected_at` 取首次导入时间，`time_source` 标明 commit 证据，`is_backfilled=1`；窗口与条数有界。GitHub 只取与事件严格对应的语义时间（如 `created_at`、`merged_at`）作为 `occurred_at`；通用 `updated_at` 不是事件发生时间。仅由轮询快照推断且无对应事件时间的变化，`occurred_at` 保持 NULL。

**Git 分支／工作区变化（0015 已确认，ADR-0022）：** V1 只生产 `GIT_CHECKOUT_CHANGED` 与 `GIT_WORKTREE_CHANGED`（以及既有的 `GIT_COMMIT_CREATED`），不生产 `GIT_BRANCH_CREATED`／`GIT_BRANCH_UPDATED`。两者的 `source_type='GIT'`、`source_id=projectPathId`、`project_id` 为观察时所属 Project；`occurred_at=NULL`、`time_source=NULL`、`collected_at` 为第二次完整观察确认新状态的时间、`is_backfilled=0`。当前检出身份只比较命名分支名或 `detached`（忽略同分支 OID、unborn 与分离 HEAD 的 OID 差异）；工作区只比较 `CONFLICTED`（conflicted>0）、`CLEAN`（clean 且计数全零）、其余 `CHANGES` 的粗类别。`payload_json` 仅含粗状态证据（事件种类、前后身份／类别），不含文件路径、diff、内容、mtime 或命令输出。只比较同一 Project 中同一 ProjectPath 的相邻完整成功观察；首次观察、任何观察链中断后的首次恢复观察只更新持久化的可比较基线，不产生事件。持久化至少需要每 ProjectPath 的可比较基线、有效／失效状态、单调转换序号／generation 与同步确认信息；具体表结构由 0016 以追加 migration 定义，0015 不新增表。每条事件对应一次确认的净转换而非永久状态对，事件、新基线／转换序号及对应 Git 同步批次原子提交；重试与并发陈旧计划不得重复写入。缺失路径／分支不被解释为删除或切换。

事件类型示例：

- `AGENT_SESSION_STARTED`
- `AGENT_SESSION_UPDATED`
- `AGENT_SESSION_COMPLETED`
- `GIT_COMMIT_CREATED`
- `GIT_CHECKOUT_CHANGED`
- `GIT_WORKTREE_CHANGED`
- `GITHUB_PR_OPENED`
- `GITHUB_PR_UPDATED`
- `GITHUB_PR_MERGED`
- `GITHUB_ISSUE_UPDATED`
- `TASK_CREATED`
- `TASK_COMPLETED`
- `TASK_STATUS_CHANGED`
- `TASK_DELETED`、`TASK_RESTORED` 等逻辑删除生命周期事件（如产生）

事件只能在来源证据足够时产生。不能仅因一次扫描没看到某对象，就推断对象已删除或完成。

Task 当前状态表是事实源。Task Service 处理创建、状态变更、完成、逻辑删除／恢复等写入时，与对应内部 `TASK_*` ActivityEvent 在同一数据库事务原子提交，不由定时扫描反推。Task 操作发生时 DevDesk 直接知道时间：`occurred_at` 为该操作时间，`collected_at` 为 DevDesk 接收／确认该操作的时间。合并 Project 不改写历史 ActivityEvent 的原始 `project_id`；查询通过别名解析保留者可访问范围。

### 2.10 Source / SyncRecord

- `Source`：Project Scanner、Git、每个 Agent Provider、GitHub 等每个独立采集身份各有一个唯一运行时实例，持有来源类型、可选 `provider_id`、启用配置、Source Health、错误摘要、最近成功信息等运行状态。
- `SyncRecord`：记录每次同步的开始/结束、游标、结果数量、状态和错误。

首轮 grill 后，状态与新鲜度必须分别建模，而不是塞进一个枚举：

- **Source Health**：只取 `AVAILABLE`、`UNAVAILABLE`、`PERMISSION_DENIED`、`UNSUPPORTED`、`ERROR`、`UNKNOWN`。启用／停用是独立配置叠加层，不是健康值；`DETECTED` 只是瞬时检测结果，未安装或暂不可达为 `UNAVAILABLE` 并附原因。限流或请求失败属于 Sync Result，只有健康检查也确认不可访问时才改变 Source Health。
- **Sync Result**：一次同步运行的结果（完整成功、部分完成、失败、取消等）和覆盖范围；部分分页失败时须能指出未覆盖范围。
- **Data Freshness**：数据按来源声明的 TTL 被成功确认的程度，取值为 `UNVERIFIED`、`FRESH`、`STALE`。`STALE` 只是数据上的叠加标志，不等于 `AVAILABLE` 的替代值。

鲜度纯粹比较“当前时间－最近一次成功确认时间”和来源声明的 TTL：无成功确认时为 `UNVERIFIED`；成功但未变化的扫描重置计时，不推进内容变化时间，也不生成活动事件。同步失败属于 Sync Result，本身不会立即把仍在 TTL 内的数据改为 `STALE`，到期后由时间与 TTL 判定；部分同步按实际覆盖范围／对象分别判断。V1 的刷新周期与 TTL 都是按来源声明的内部固定默认值，Settings 不暴露可编辑项；0034 已以真实可重复测量校准，最终值见 [性能、资源与 TTL／周期校准（0034）](../../docs/design/performance-ttl-calibration-0034.md)。

**0011 实现：** 新增 `sources`、`source_sync_records`、`source_sync_coverage` 三张表。`sources` 以 `id` 为主键，并用 `(source_type, COALESCE(provider_key, ''))` 唯一索引保证每个采集身份一个实例；`enabled` 与六值 `health` 分列。每次同步及其全部 coverage 在同一事务写入；coverage 仅对实际刷新的 scope 写 `confirmed_at`，失败／未覆盖 scope 保留原因并继续使用历史成功确认。Git 以每个活跃 Git ProjectPath 为 scope，Project Scanner 以上次成功扫描根为当前 scope；Source 汇总鲜度取当前 scope 的最弱值。实现与内部默认 TTL 见 [Source 健康、同步结果、覆盖与鲜度（0011）](../../docs/design/sources-0011.md)。

**0034 实现：** migration `0024_source_refresh_calibration.sql` 给 `sources` 增加只读内部字段 `refresh_interval_ms`，并把已有 Project Scanner／Git／四个 Agent Source 以及惰性创建的 GitHub Source 的 TTL 更新为实测校准值；不删除或重写历史、确认、启用、健康与配置。`SourcePolicy` 同时声明 `refresh_interval_ms` 与 `ttl_ms`，前端 `Source.refreshIntervalMs` 读取持久化值决定自动刷新到期，TTL 只用于 `UNVERIFIED`／`FRESH`／`STALE` 显示与 Needs Attention。详见 [性能、资源与 TTL／周期校准（0034）](../../docs/design/performance-ttl-calibration-0034.md)。

**0024 实现：** 新增单行 `github_connection` 表（主键固定 `primary`、provider 固定 `github.com`）：只保存 `credential_ref`、`CONNECTED`／`REAUTH_REQUIRED`、授权／刷新过期时间、最后刷新时间与固定脱敏错误；不保存 token、refresh token、device_code、client secret 或私钥。OS 凭据库中的单个条目保存 token bundle；数据库、日志、IPC 与 UI 只见可引用身份或必要元数据。GitHub Source 在首次成功授权时惰性创建，0024 只写空 coverage 的凭据健康检查 SyncRecord，数据鲜度保持 `UNVERIFIED`。状态机、刷新边界、清除语义与错误映射见 [GitHub device flow 与令牌生命周期（0024）](../../docs/design/github-device-flow-0024.md)。

**0025 实现：** 新增 `github_sync_repositories`：`repository_id`（GitHub 外部 Repository ID 十进制 TEXT）为主键，存 `installation_id`、`owner_login`、`name`、`full_name`、`html_url`、`private`、`selected_at`、`removed_at`、`updated_at`。仅显式加入写入；移除软写 `removed_at` 不物理删除，重选复用同一行。GitHub 安装范围仍由 GitHub 侧管理；可见但未选中的仓库不进入同步计划。`active_sync_repositories` 只在连接 `CONNECTED`、refresh 未过期且 GitHub Source 启用时返回选择；断开／撤销后选择保留但不可调度。详见 [GitHub 同步仓库的显式选择（0025）](../../docs/design/github-sync-repository-selection-0025.md)。

**0026 实现：** 新增 `github_repos` 快照表，主键为 GitHub 外部 Repository ID 的十进制 TEXT；保存当前 owner/name、full_name、html_url、description、private、fork、archived、visibility、default_branch、来源时间（`source_created_at`／`source_updated_at`／`source_pushed_at`，仅元数据，不作事件时间）、条件请求 `etag`、`first_seen_at`、`last_synced_at`（仅 200 快照推进）与 `last_confirmed_at`（200／304 成功确认推进）。200 同 id 快照按主键原地更新，并在同事务同步 `github_sync_repositories` 的 identity 元数据；304 只确认，不覆盖快照；不按 full_name／URL 建对象。同步批次在一个事务中提交快照／确认、选择元数据、GitHub Source SyncRecord／coverage 与健康证据，失败回滚且 ETag／确认不前进；每选中 repo 为 `github_repo:<id>` coverage scope，Source 鲜度按 scope 确认时间与暂定 TTL 分别判断。详见 [GitHubRepo 基础同步与稳定身份（0026）](../../docs/design/github-repo-sync-0026.md)。

**0027 实现：** 不新增表或 migration，复用 `project_repos.provider`／`external_repo_id`：用户显式确认匹配后 `provider='github'`、`external_repo_id` 指向 `github_repos.repository_id`（GitHub 外部 Repository ID 十进制 TEXT）。`external_repo_id` 是应用层引用，目标必须存在于 `github_repos`；同一 GitHubRepo 可被多个 ProjectRepo／Project 共用（不建唯一约束），一个 ProjectRepo 只存一个匹配。URL 只用于按 `github.com/<owner>/<repo>` 规范化键生成候选，不自动确认、不充当身份；未同步仓库不可匹配。修正 ProjectRepo locator 的 `update_repo` 保留 provider／external_repo_id；`unlink` 仅清匹配字段并保留 ProjectRepo、GitHubRepo 与历史。详见 [ProjectRepo ↔ GitHubRepo 匹配和确认（0027）](../../docs/design/github-repo-matching-0027.md)。

**0028 实现：** 新增 `github_pull_requests`：复合主键 `(repository_id, pull_request_id)`（GitHub 外部 Repository ID／PR 外部 `id` 的十进制 TEXT），`UNIQUE(repository_id, number)` 仅仓库内编号；保存 title、state（`OPEN`／`CLOSED`／`MERGED`）、html_url、可空 author_login／draft、来源时间 source_created_at／source_updated_at／merged_at／closed_at（仅元数据，`updated_at` 不作事件时间）、first_seen_at、last_synced_at（仅 200 快照写入推进）、last_confirmed_at（200／304 成功确认）、last_confirmed_sync_id（`refreshedInLatest` 精确比较最近 PR 同步记录）与 missing_at（仅完整成功枚举不再返回时标记，历史保留）。新增 `github_pull_request_pages`：每仓库每页 ETag、pull_request_ids（200 返回成员 JSON）、has_next 与 last_confirmed_at 作分页游标。并发的 200 快照 upsert／304 确认／分页游标／missing 标记／GitHub Source SyncRecord+coverage（每页 scope `github_prs:<repoId>:page:<n>`）／health 在同一事务，失败回滚且游标不前进。PR 与 Issue 分表（0029 不把 PR 写入 Issue）；不新增 Review／Branch 表，不写 ActivityEvent（0030）。详见 [GitHubPullRequest 只读同步（0028）](../../docs/design/github-pull-request-sync-0028.md)。

**0029 实现：** 新增 `github_issues`：复合主键 `(repository_id, issue_id)`（GitHub 外部 Repository ID／Issue 外部 `id` 的十进制 TEXT），`UNIQUE(repository_id, number)` 仅仓库内编号；保存 title、state（`OPEN`／`CLOSED`）、html_url、可空 author_login、来源时间 source_created_at／source_updated_at／closed_at（仅元数据，`updated_at` 不作事件时间）、first_seen_at、last_synced_at（仅 200 快照写入推进）、last_confirmed_at（200／304 成功确认）、last_confirmed_sync_id（`refreshedInLatest` 精确比较最近 Issue 同步记录）与 missing_at（仅完整成功枚举不再返回时标记，历史保留）。新增 `github_issue_pages`：每仓库每页 ETag、过滤 PR 后的 issue_ids 成员 JSON、has_next 与 last_confirmed_at 作分页游标。并发的 200 快照 upsert／304 确认／分页游标／missing 标记／GitHub Source SyncRecord+coverage（每页 scope `github_issues:<repoId>:page:<n>`）／health 在同一事务，失败回滚且游标不前进。Issue 与 PR 分表：issues 端点返回的带非空 `pull_request` 字段项在 API 客户端被跳过，不写入本表，PR 仍由 `github_pull_requests`（0028）管理；不新增 Review／Branch 表，不写 ActivityEvent（0030）。详见 [GitHubIssue 只读同步（0029）](../../docs/design/github-issue-sync-0029.md)。

**0030 实现：** 新增迁移 `0013_github_activity_baselines.sql` 的 `github_pull_request_baselines(repository_id PK REFERENCES github_repos, completed_at)`，仅完整成功 PR 枚举在快照事务内更新；`activity_events` 结构不变（既有 `dedupe_key` 唯一索引）。PR／Issue 同步在只读预取时对比旧快照与新 200 快照，推导事件与快照／分页游标／missing／SyncRecord+coverage／健康／PR 基线在**同一事务**原子提交；304／失败／缺失不产生事件，部分页仅成功页事件随 PARTIAL 提交且不推进基线。事件 `source_type='GITHUB'`、`project_id=NULL`、`collected_at=now`、`is_backfilled=0`：`GITHUB_PR_OPENED`（旧无行 + 已有完整基线 + created_at > baseline → occurred_at=created_at）、`GITHUB_PR_MERGED`（非 MERGED→MERGED → occurred_at=merged_at 或 NULL）、`GITHUB_PR_UPDATED`（state/title/draft 变化；仅纯 OPEN→CLOSED 且 closed_at 有值 → occurred_at=closed_at，其他 NULL）、`GITHUB_ISSUE_UPDATED`（已有 Issue 的 state/title 变化；仅纯关闭且 closed_at 有值 → occurred_at=closed_at，其他 NULL）。`updated_at` 永不作为 occurred_at；首次发现／无变化／仅 updated_at 变化不产生事件；`dedupe_key` 以外部对象＋事件证据／时间（检测到用 UUID）幂等，冲突回滚。ActivityRepository 既有可见性与排序直接复用，ActivityPage 增加 GitHub `time_source` 中文后缀并保持未知发生时间只进“仅检测到”区。详见 [GitHub PR／Issue 语义时间活动（0030）](../../docs/design/github-semantic-activity-0030.md)。

**0014 实现：** 不新增 migration，复用 `projects.merged_into_project_id`（直接别名指针）与 `status`：合并 source 成为 `ARCHIVED` 别名并指向 keeper，保留原 id／名称；`Project` 读模型新增 `mergedIntoProjectId`。只有 ACTIVE 且未合并的 Project 可合并；`set_project_archived` 把守卫读取与状态写入放在同一个 `BEGIN IMMEDIATE` 事务中，原子拒绝直接把别名恢复为活跃（`project-merged-alias`，无写入）；手动归档／恢复非别名行为不变。合并事务内把 source 的 active ProjectPath（若 keeper 有同 `canonical_path_hash` 任意行则 source 行软移除去重；否则 `project_id=keeper` 并统一调整 primary 保证 keeper 至多一个 active primary，快照与 Git 提交 cursor/anchor 随 path id 保留）、active ProjectRepo（同 locator active 重复则软移除 source 行；keeper local 且 source 有 GitHub 匹配时把 provider/external_repo_id 转到 keeper；否则 `project_id=keeper`）、全部 Task（含逻辑删除，`project_id=keeper` 仅此字段变化，状态／优先级／due_date／completed_at／deleted_at 等保留）迁入 keeper；source 置归档别名、keeper 更新 updated_at。**所有 ActivityEvent 的原始 `project_id` 不变**；不修改任何 `project_path_git_snapshots`／`project_path_git_commit_cursors`／`project_path_git_commit_baseline_anchors`／`github_*`。别名链由 `resolve_project_root_id` 沿 `merged_into_project_id` 解析并检测循环／悬空。拆分（`split_project`）只移动显式勾选的 active paths／repos／source 的 Tasks（含已删除 Task），仅更新归属及必要 primary/updated_at，未选项保持原归属；目标可为另一 ACTIVE root 或解析根为 source 的归档别名（后者恢复为 ACTIVE 并清空 merged_into）；归属校验、路径／仓库唯一冲突或任意失败使整个 `BEGIN IMMEDIATE` 事务回滚，不删除任何历史行、不写 ActivityEvent。ProjectDetail 显示归档别名 banner 与保留者链接（不提供恢复／合并／拆分给别名），为 ACTIVE 项目提供合并／拆分确认弹窗；详情页活动历史区按别名 root 聚合默认可见事件、保持原始归因标签与发生／仅检测到展示。AgentSession／TaskLink 尚不存在，未来落地必须按同一别名规则迁移当前归属并保留历史。详见 [Project 非破坏性合并与拆分（0014）](../../docs/design/project-merge-split-0014.md)。

**0013 实现：** 无新表／无 migration／无持久化通知或 Needs Attention 实体；Needs Attention 是 Overview 每次从既有 `listSources()`／`listTasks()`／`listProjects()` 读取后在纯函数 `buildNeedsAttention(sources, tasks, projects, todayKey)` 中派生的被动视图。规则：仅 `enabled=true` 的 Source 按优先级 health（`PERMISSION_DENIED`／`UNSUPPORTED`／`ERROR`／`UNAVAILABLE`）> `latestSync.result='PARTIAL'` > `freshness='STALE'` 每 Source 至多一条（`UNKNOWN`／`AVAILABLE`／TTL 内 `FRESH`／仅一次 `FAILED`／停用不触发；不按 sourceType/providerKey 特判，未来 Source 自动适用）；Task 仅 `deleted_at IS NULL`、状态非 `DONE`／`CANCELLED`、`due_date IS NOT NULL` 且 `due_date < todayKey`（本机日历日字符串比较，不换算 UTC 时间戳）产生 `task-overdue` 项；`due_date` 等于今天／未来不算。Item 含稳定 id（`source:<id>`／`task:<id>`）、来源 `sourceId/sourceType/sourceName/healthStatus/freshness/reasonCode`／Task `taskId/title/status/priority/dueDate/projectId/projectName`、原因与时间（`health.checkedAt`／`latestSync.finishedAt`／`lastSuccessAt`／dueDate；缺失诚实留空）；确定性排序、按 id 去重、不修改输入、不写任何表、不执行动作；`OverviewPage` 新增 `listSources()` 并行读取并保留独立 loading/error/旧数据；数据不完整时不显示虚假的 0／全部正常。详见 [Needs Attention 两类确定规则（0013）](../../docs/design/needs-attention-0013.md)。

`Notification` 完全不属于 V1：不建立通知实体、通知表、通知中心或规则引擎。Dashboard 的被动 Needs Attention 是应用查询结果，每项带来源、原因和时间。通知只有作为独立后续项目重新决策后才进入范围。

## 3. 关系概览

- Project 1:N ProjectPath
- Project 1:N ProjectRepo
- Project 1:N AgentSession（可空关联）
- Project 1:N Task（可空关联）
- Project 1:N ActivityEvent（可空关联）
- Project 归档别名：被合并 Project 的 `merged_into_project_id` 指向保留 Project；历史保留原始归因并按别名解析
- AgentProvider 1:N AgentSession
- AgentProvider 1:1 Source（Agent 来源的运行实例；Source 持有 enabled、健康与同步历史）
- Task 1:N TaskLink
- ProjectRepo N:1 GitHubRepo（仅确认的 GitHub 仓库关联；以外部 Repository ID 统一身份）
- GitHubRepo 1:N GitHubPullRequest
- GitHubRepo 1:N GitHubIssue
- Source 1:N SyncRecord

## 4. SQLite 类型与约束

- UUID：TEXT。
- 时间：INTEGER，UTC Unix 毫秒。
- 例外：Task `due_date` 是 TEXT 的本机日历日期，不是 UTC 瞬间；不得用时间戳字段承载。
- Task `priority`、`status` 是受限 TEXT 枚举；`priority` 可空，空表示未设置而非 LOW。
- ActivityEvent 的 `occurred_at` 允许未知（NULL）；未知不是零点，也不是 `collected_at` 的副本。
- 布尔：INTEGER 0 / 1。
- 枚举：TEXT，应用层校验。
- JSON：TEXT，必须限制用途、大小并做版本兼容。
- 外键：启用 `PRAGMA foreign_keys = ON`。
- 常用查询字段建立索引，避免对 JSON payload 做核心查询。

## 5. 数据生命周期

- Agent Session 和 GitHub 对象保存最近状态快照；成功但未变化的确认只推进确认／同步时间，不伪装成内容更新。
- ActivityEvent 保存可追溯的活动历史或明确标注发生时间未知的观察变化；V1 不做自动保留期清理。
- SyncRecord 在 V1 不做自动期限清理；未来保留期清理须单独决策，并保留足够诊断信息。
- Source 失效或用户停用不删除历史数据；启用／停用只是配置叠加层，不写进 Source Health。
- Project 合并、拆分是非破坏性重分组：旧 Project 保留为别名，历史保留原始归因；归档可恢复且保留全部数据，V1 不做级联硬删除或物理清除。
- 移除 ProjectPath／ProjectRepo 关联只解除关联，不删除 Session、Task 或 Activity；本地路径失效应标记不可访问，不归档、不删除 Project，下次成功扫描可恢复可访问状态。
- Task 逻辑删除后保留记录、TaskLink 与 Activity 历史，默认查询、看板与 Needs Attention 一致排除，可恢复。
- 目标 AgentSession／GitHub PR／Issue 暂不可用或缺失时保留 TaskLink 并标为不可用，不把它当删除证明。
- V1 不做自动保留期清理，不提供 Project／Task／ActivityEvent 物理删除或清空历史入口；归档、逻辑删除与未验证目标都保留数据，ActivityEvent 继续追加。存储诊断仅报告体积异常；未来保留期或彻底删除须另行决策，并明确 WAL、备份、同步记录与关联数据的处理。
- 数据库备份必须考虑 WAL。**0032 实现（无新 migration／表）：** 手工备份、校验和恢复只作用于本地应用数据库，沿用现有 `_sqlx_migrations` 作为兼容性证据；不新增备份记录表、历史表或自动保留策略。备份由 SQLite 一致性快照（`VACUUM INTO`）生成，包含 WAL 中已提交数据；临时产出完整写入、SQLite 完整性／外键检查和 Migration 版本／checksum 校验通过后才成为可恢复文件，并返回 SHA-256。恢复不修改原备份，先复制到应用数据目录并再次校验；确认后关闭连接池、把原库及 `-wal`／`-shm`／`-journal` 移至同目录回滚位置，再以备份副本重新初始化／应用旧备份缺少的 Migration。成功清理回滚临时文件并替换运行时数据库句柄，失败还原原文件并重开原库；磁盘上的用户备份从不被自动清理。体积仅作诊断，不影响数据库健康或 Source Health。详见 [WAL 安全的备份、校验与恢复（0032）](../../docs/design/database-backup-restore-0032.md)。

## 6. 尚待细化

- TaskLink 的多态外键／完整性策略与跨 Project 展示细节。
- ActivityEvent 去重键生成规则。
- 各 Provider 状态到 ACTIVE／COMPLETED／FAILED／UNKNOWN 的具体映射，需以脱敏样本与测试固定。
- GitHub Review 只有在未来重新纳入范围时才定义实体与存储；V1 不实现。
- 除已确认的 Project 归档／别名与 Task 逻辑删除外，其余表的保留与清理策略。
- DSH 后续版本与其他 Provider 新版本的迁移/状态证据映射；当前只固定已测版本。
- V1 不涉及 Notification 数据模型；不得添加占位通知表或未评审的规则引擎。
