# 0020 — TaskLink 到 AgentSession

- 日期：2026-12-24（Asia/Shanghai）
- 范围：Task 详情显式关联／查看／解除已同步 AgentSession；共享 TaskLink 表与稳定内部身份；目标投影与可用性；不联动状态、不写 Activity。

## 数据模型（migration 0018）

`task_links(id, task_id, target_type, target_id, created_at)`：

- 主键 UUID；`task_id` 外键 `RESTRICT`（Task 只做逻辑删除，不物理删除）；`UNIQUE(task_id, target_type, target_id)`。
- `target_type` 表级约束仅允许已规划的稳定类型 `AGENT_SESSION`／`GITHUB_PULL_REQUEST`／`GITHUB_ISSUE`；本工单的应用服务**只接受 `AGENT_SESSION`**，其他类型返回 `task-link-target-type-unsupported`，不提供 Branch、名称或路径目标。
- `target_id` 指向内部对象身份（本工单为 `agent_sessions.id`），不是 external session id、标题、路径或时间。创建时在事务内校验 Task 未删除且 AgentSession 行确实存在；不存在返回 `task-link-target-not-found`。
- 创建同目标幂等：返回既有 link 和原 `created_at`，不生成新行。无 Task 状态、`tasks.updated_at` 或 ActivityEvent 写入。
- Task 逻辑删除时列表默认隐藏（`list_task_links` 对已删除 Task 返回 `task-not-found`），任务行删除标记不会删除 task_links；恢复后同一 link 原样回到列表。目标缺失不会删除 link，只有用户显式解除才删除该 link。

## 读取模型与可用性

TaskLink 本身不保存标题、状态或路径快照；每次读取通过现有 Agent 读取模型关联当前 AgentSession 元数据（provider 显示名、external id、显式标题、工作目录、规范状态、来源时间、最近确认时间、所属 Project）。Project 归属来自 0018 的持久化关联，因此取消／更改 Project 不会删除链接，只会改变显示；跨 Project 合法且明确显示目标 Project（归档 Project 也保留名称并标记）。

`availability` 只有 `available`／`unavailable`／`missing`；原因是可显示的受控代码和文案，不写回：

- `available`：来源启用、Source Health 为 `AVAILABLE`、有最近同步且目标仍存在（`target-not-observed` 规则除外）。
- `source-disabled`／`source-unavailable`／`source-sync-failed`／`source-unverified`：link 仍返回，保留目标上次缓存元数据（若有）并显示“不可用”。
- `target-not-observed`：最近一次**成功**扫描没有更新这个会话（`collected_at < latestSync.finishedAt`）；部分／失败扫描不推断“缺失”，保留上次可靠信息。
- `missing`／`target-missing`：本地索引中找不到 target 行；link 仍在、显示目标缺失与内部 id，可手动解除。
- 未知／尚未支持的 target_type 只有预先保留的种类可写；读取时不会猜测，标为不可用且保留。

UI 不使用 DB 或 Provider 特判，只调用 `listTaskLinks`／`createTaskLink`／`unlinkTaskLink`；读取函数不修改 Task、Activity 或外部系统。状态变更、会话完成、目标不可用都不导致 Task 自动完成或状态变化。

## Task 详情 UI

- `TasksPage` 非编辑详情在属性列表下渲染 `TaskLinksSection`；取消链接加载或编辑器切换不会阻塞原 Task 编辑／移动／删除 / 恢复。
- 展示“关联的 Agent 会话”计数与列表：provider、external session id、标题（显式缺失时明确“未提供显式标题”）、工作目录、标准状态 badge、来源时间、最近确认时间、目标 Project／未关联项目、可用性标签。不可用／缺失时显示原因或内部目标 id，仍提供解除按钮。
- 表单使用标签“关联 Agent 会话”的原生 select（真实 `listAgents()` 返回的已同步会话，排除已经关联的内部 id）与“建立关联”按钮；提交传 task id、`AGENT_SESSION`、内部 session id。成功用返回值更新列表；失败在区块内 `role=alert` 显示并保留上次数据，可重试；读取链接错误与候选列表错误分开展示。
- 复用现有抽屉 tokens、Button／StatusBadge 与 Graphite Ledger / Daylight Paper；窄屏操作纵向排列，焦点样式保留。没有新增 Task mutation 或 Activity 入口。

## 测试

- 后端 `tests/task_links.rs`：内部身份不按标题／路径匹配（同标题同目录两个 session、external id 不能链接）、跨 Project 显示、重复创建幂等且不新增 Activity／不改 Task、解除与重复解除、错误目标类型／空目标／缺失 Task、DB 非法类型与唯一约束、逻辑删除隐藏与恢复后同 link、Source disabled／unavailable／sync failed／target not observed、取消 Project 关联仍保留可用 link 且项目为空、删除 target 行后 missing 仍保留并可解除。
- 前端 `TaskLinksSection.test.tsx`：加载链接元数据／Project／可用性；按内部 session id 创建、成功后排除候选、显式解除；不可用／缺失仍显示并可解除；列表加载失败重试、操作失败保留上次数据、候选加载失败与重试。
- migration 18 断言随新增表全局更新，运行 database、diagnostics、tasks、projects 等相关旧测试。
