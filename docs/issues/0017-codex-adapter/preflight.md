# 0017 开工前预检：Codex 纯元数据来源

- **日期：** 2026-12-23（Asia/Shanghai）
- **状态：** 只读预检；未开始 0017 实现，未改看板或验收项。
- **范围：** 仅核验本机 Codex 安装形态与会话文件的元数据结构，不把个人字段值
  写入仓库、数据库、日志或报告。

## 1. 版本与安装形态

- Codex 是 MSIX 桌面应用，不在 PATH；实际可执行文件是随包版本变化路径下的
  `app\resources\codex.exe`。数据目录为 `%USERPROFILE%\.codex`。
- 预检期间桌面包从 `26.1215.9514.0` 自动更新到 `26.1218.5643.0`；内置 CLI
  从 `codex-cli 0.179.0` 变为 `0.180.0-alpha.5`。另有一个独立包
  `OpenAI.CodexPrimaryRuntime` `26.1221.1159.0`，状态为 `NotAvailable`。
- **不要用 MSIX 包版本代替 CLI 版本。** 版本会随自动更新变化，支持范围必须由
  实际 CLI 版本与 fixture 固定，不能把某个 WindowsApps 路径写死。

## 2. 会话来源与记录形态

本次只读扫描了 `sessions/**/rollout-*.jsonl[.zst]` 的结构：

- 70 个会话文件：68 个 `.zst`（每个都是单帧 zstd）、2 个 `.jsonl`；合计
  31,357 条非空 JSONL 记录，JSON 解析失败 0。没有把任何字段值写进本报告。
- 每行的公共顶层键都是 `timestamp`、`ordinal`、`type`、`payload`；70 个文件
  的首条记录都是 `session_meta`。顶层 record type 包含 `response_item`、
  `event_msg`、`turn_context`、`token_usage_record`、`world_state`、`compacted`
  等。
- `response_item`／`event_msg` 的 payload type 包含 `message`、`reasoning`、
  `function_call`、`function_call_output`、`custom_tool_call_output` 等。**正文、
  推理和工具输出与会话元数据混在同一批文件里**，必须按白名单读取；不能整行
  日志化，不能把错误原文或 `payload` 原样带入数据库/日志/UI。
- Rust 依赖清单目前没有 `zstd` crate；支持 `.zst` 来源需要新增经过评估的解压
  依赖（只解压进受控的内存/流，不落盘）。

## 3. 会话身份、标题和状态

- `session_meta.payload` 有 `id`、`session_id`、`timestamp`、`cwd`、
  `cli_version`、`source`、`originator`、`git`、`parent_thread_id` 等字段。
- **`id` 是每个 rollout 文件的稳定标识**：70/70 的文件名含 `payload.id`；
  `session_id` 只在 33 个根文件等于 `id`。37 个文件同时有 `parent_thread_id`
  与 `agent_nickname`，其 `id != session_id`，文件名仍使用 `id`。因此唯一键的
  外部 ID 应取 `payload.id`，不能用会重复的 `session_id`，否则子线程会被合并。
  是否把子线程作为独立 AgentSession 展示，需要实现前明确，但身份不能丢。
- `session_index.jsonl` 只有 33 行，键为 `id`、`thread_name`、`updated_at`；
  文件 mtime 是 11-27，而最新会话文件是 12-17，且它只覆盖 33 个根线程，不覆盖
  37 个子线程。**它不能作为枚举来源**。`thread_name` 不在 `session_meta` 中，
  其语义/是否由内容生成尚未确认；在确认为来源明确显式标题前，不映射到 `title`。
- 会话级 `title`、`status`、`outcome`、`ended_at` 在 `session_meta`／
  `turn_context` 中**不存在**。`title` 只出现在工具参数的路径
  `event_msg/item_completed/payload.item.arguments.title`；`status` 也只出现在
  tool/message/item 或 `world_state` 中。`task_started`、`task_complete`、
  `turn_aborted` 是回合/任务级事件，不能直接等同于会话级状态。
- 因此按当前证据，未验证的会话字段应保持空，**会话状态保持 `UNKNOWN`**；不可
  用最后一条记录时间推断结束，也不可从正文、工具参数或索引缓存推断标题。

## 4. 版本覆盖与下一步

- 70 个文件里 `session_meta.cli_version` 有 8 个旧值：
  `0.163.0-alpha.10.2`(34)、`0.145.0-alpha.18`(16)、`0.148.0-alpha.9`(6)、
  `0.145.0-alpha.30`(5)、`0.146.0-alpha.3.1`(3)、`0.171.0-alpha.13.2`(3)、
  `0.135.0-alpha.1`(2)、`0.146.0-alpha.3`(1)。
- **没有**当前已安装 `0.180.0-alpha.5` 生成的样本。上面的结构可用于建立脱敏
  fixture 和解析骨架，但不能据此宣称当前版本已通过真实版本验证。下一步需用
  隔离的 `CODEX_HOME` 与当前 CLI 产生最小非敏感会话，固定该版本的 fixture 与
  支持范围；未验证的版本必须按工单报告 `UNSUPPORTED`，不能猜测解析。
- 工单 0017 明确不实现状态变化事件（0019）、Project 关联确认 UI（0018），且
  产品边界禁止启动或控制 Agent。用户后来提出的“从会话/项目打开 Codex”属于
  新的启动能力需求，应先单独做规格/ADR 决策，不纳入 0017 的实现。
- 页面视觉概念见 [Agents 概念稿](../../ux-audit/concepts/agents-graphite-ledger-notes.md)；
  仍是待确认的视觉稿，不改变工单范围。
