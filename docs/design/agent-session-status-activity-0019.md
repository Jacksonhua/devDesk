# 0019 — AgentSession 状态证据与 Activity

- 日期：2026-12-24（Asia/Shanghai）
- 范围：已验证 Codex 会话的生命周期证据 → 四态映射、最近可靠观察、真实转换 Activity；不读取正文、推理或工具输出。

## 映射（仅在声明支持的文件版本上解析）

| Codex `event_msg.payload.type` | 标准状态 | `status_native` | 说明 |
|---|---|---|---|
| `task_started` | `ACTIVE` | `task_started` | 一次 Codex 回合开始；也证明已完成/失败的 Session 重新进入运行 |
| `task_complete`，无 `error` | `COMPLETED` | `task_complete` | 完成不是终态；之后 `task_started` 可重新变为 `ACTIVE` |
| `task_complete`，有非空 `error` | `FAILED` | `task_complete:error` | 只在来源明确带错误对象时失败；不读取或保存 error 内容 |
| `turn_aborted` | `UNKNOWN` | `turn_aborted` | 回合被中断，不把中断推断为成功或失败 |
| 其他事件 / 无生命周期观察 | 保留状态或 `UNKNOWN` | 无 | `token_count`、`item_completed`、正文、工具输出等不进入映射 |

每个观察只用白名单元数据：`type`、`payload.type`、`turn_id`、`started_at`、`completed_at`、`error` 是否存在。`turn_id` 加事件类型构成该会话内的不透明事件身份；没有有效身份的已识别生命周期行视为不完整，不猜测映射。顶级 `session_meta` 仍只接受已验证 `cli_version`。`serde` 解析时其他字段（消息、reasoning、工具输出等）直接丢弃，不落库、不写日志。

时间：`started_at` 或 `completed_at` 已验证为 Unix 秒时乘以 1000 写入 `occurred_at`；`time_source` 分别记 `codex_turn_started_at`／`codex_turn_completed_at`。字段缺失或不可信时不写发生时间（NULL），`collected_at` 只代表 DevDesk 检测/记录时间；Activity 时间线显示为“仅检测到”。

## 持久化与转换

- Migration 0017 增加 `status_native`、`status_observed_at`、`status_cursor`、`status_processed_count`。标准 `status` 仍只允许 `ACTIVE`／`COMPLETED`／`FAILED`／`UNKNOWN`（0015 CHECK）。
- 一次完整的有序观察列表首次扫描（或升级前旧行的首次扫描）写入当前状态和游标作为基线：**不生成 ActivityEvent**。
- 之后只在游标匹配的前缀后读取新观察；每遇到标准状态变化写一条 ActivityEvent（`source_type='AGENT'`、`source_id` 为内部 AgentSession id、项目归因取事件时的 `project_id`），同一扫描循环可得到 `COMPLETED → ACTIVE → COMPLETED` 两条真实转换。
- Activity 类型：`AGENT_SESSION_STARTED`、`AGENT_SESSION_COMPLETED`、`AGENT_SESSION_FAILED`、`AGENT_SESSION_INTERRUPTED`。payload 只含 `fromStatus`／`toStatus`／`nativeStatus`／`evidenceAt`。事件 UUID、唯一确定性的 `dedupe_key`、`occurred_at`/`collected_at`/`time_source`、`is_backfilled=0`。
- 同一状态重复观察不产生新事件；`UNKNOWN → 已知` 的首次观察记录状态但不伪造旧的转换历史；基线数据保留实际最后状态。Activity 历史行不随后续项目变更、合并、后续状态而改写。
- 状态写入、事件写入、状态游标与 Sync Record 在同一事务提交；任何事件插入失败整体回滚，游标不前进、重试不会丢转换。`ON CONFLICT(dedupe_key) DO NOTHING` 保护重放。
- 文件解析失败／截断／超长或游标不再匹配：不把缺失当转换，**保留上次 status、native、status_observed_at 与游标**；该次同步记录 `PARTIAL` 或 `FAILED`，来源健康/新鲜度单独显示。成功但未变化的扫描推进 `collected_at` 与 `status_observed_at`，不改 `updated_at`。`STALE` 只是来源新鲜度，不会改写会话状态。

## UI

- Agents 会话状态列显示标准状态 badge（颜色＋文字），并在下方显示来源原生标记（如 `task_complete · 完成`）和 `最近观察 <time>`；无状态证据时显示“尚无状态证据”，标准状态保持 `UNKNOWN`，不是失败。
- Activity 复用现有时间线／详情抽屉／筛选；新增四类事件的中文类型与图标、状态变更 `X → Y`、时间来源中文提示；已知 `occurred_at` 进日期桶，缺失进“发生时间未知”仅检测区。
- 不新增 Activity 页导航或第二套时间线；不把会话完成、失败或中断联动到 Task。

## 测试与真实数据

- 脱敏 fixture：`tests/fixtures/codex/rollout-0.180.0-alpha.5-status.jsonl`，含四态、多次开始/完成、错误、中断、无关 `event_msg` 与 BODY-PROBE 正文/工具探针；断言探针不出现在解析结果。
- 测试覆盖：四态映射、缺失/未知事件保持 UNKNOWN、非法映射行使本次状态观察不完整、初次导入无事件、未变化不重复、`COMPLETED→ACTIVE→COMPLETED`、错误→FAILED 与中断→UNKNOWN、事件失败回滚、去重、失败/不可达/过期保留上次状态、无 `occurred_at` 的仅检测事件。
- 2026-12-24 本机只读探测：Codex CLI `0.180.0-alpha.5` 为 AVAILABLE；67 个 rollout 全部解析，`failed_files=0`、`status_scan_complete=true`，共 608 条生命周期观察（56 COMPLETED / 9 FAILED / 2 UNKNOWN 最终状态，无 ACTIVE）；未读取或输出正文，未输出真实会话 ID。
