---
id: 58
title: "AgentSession 项目关联可见性：分组折叠与 Projects 标记"
milestone: M2
type: AFK
label: ready-for-agent
status: done
blocked_by: [18]
started_at: 2026-12-23T16:27:47.881Z
completed_at: 2026-12-23T16:43:11.289Z
---

# 0058 — AgentSession 项目关联可见性：分组折叠与 Projects 标记

## What to build

补齐 0018 的关系在现有页面里的可见性和入口，不改变来源只读边界。

- Agents 页按 Codex 原生项目分组的标题改为可折叠／展开，保留项目名与会话数；支持键盘、aria-expanded，收起后不丢失当前页面数据；“未归类”也可折叠。
- Projects 列表与 Project 详情展示真实的 AgentSession 直接关联：列表有明确计数或标记；详情有“Agent 会话”区块，列出 AUTO 或 USER 已确认关联的 Session。未关联与候选待确认不算已关联，不在 Project 侧当作事实展示。
- 项目详情中的会话保持 metadata-only：显示显式标题（缺失留空）、Session ID／工作目录／来源时间／UNKNOWN 状态等现有字段，不读取或展示正文、推理或工具输出；给出空白态和不可用态。
- 关联在 Agents 修改、解除或项目合并/归档后，Projects 的计数与列表按持久化结果重新读取一致；不新增 ActivityEvent、不改外部项目。
- 复用 Graphite Ledger / Daylight Paper tokens、共享控件、主题与窄屏布局；补组件测试、关联计数/过滤测试，并确认不修改 Codex 或其他外部系统。

## Acceptance criteria

- [x] Agents 的每个 Codex 项目分组（含未归类）可点击折叠/展开，显示会话数，键盘可操作且 aria-expanded 正确；收起时本组会话行不可见。
- [x] Projects 列表为存在已确认 AgentSession 直接关联的项目显示真实计数或明确标记；没有关联的不显示假计数。
- [x] Project 详情展示“Agent 会话”区块，只列出 project_id 指向该项目且关联来源为 AUTO/USER 的真实 Session，候选待确认与未关联不会出现在 Project 侧。
- [x] Project 侧的会话条目仅使用既有 metadata-only 字段（显式标题为空就留空，状态 UNKNOWN 不表示失败），包含空态／不可用态，不读取会话正文、推理或工具输出。
- [x] 在 Agents 更改或解除关联、项目合并或归档后重新读取 Projects 时，计数与列表与数据库持久化结果一致；不新增 ActivityEvent。
- [x] 页面沿用 Graphite Ledger / Daylight Paper tokens、主题切换和窄屏布局；补 Agents 折叠、Projects 列表/详情关联展示以及不误算候选的测试。

## Blocked by

- [0018](0018-agent-session-project-association.md)
