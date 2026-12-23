---
id: 19
title: AgentSession 状态与 Activity 证据
milestone: M2
type: AFK
label: ready-for-agent
status: done
blocked_by: [9, 17]
started_at: 2026-12-23T16:43:20.257Z
completed_at: 2026-12-23T17:08:15.134Z
---

# 0019 — AgentSession 状态与 Activity 证据

## What to build

对每个已验证 Provider 以脱敏样本和测试固定原生状态到 `ACTIVE`、`COMPLETED`、`FAILED`、`UNKNOWN` 的映射；在 Agents 页面展示最近可靠观察，并把有证据的真实状态转换写入统一 Activity。状态与新鲜度叠加分离，完成不是终态，无法证明的变化不产生。

## Acceptance criteria

- [x] 每 Provider 的映射表／fixture 由真实受支持版本证据固定；`FAILED` 只在来源明确表达失败时出现，`UNKNOWN` 不等于失败，缺失状态保持 `UNKNOWN`。
- [x] 标准 AgentSession 状态只取恒定四值，不保存空值作为另一种状态；不从静默、耗时、文件缺失或名称推断完成／失败／启动。
- [x] 来源可靠证明同一 Session 从 `COMPLETED` 恢复运行时可以重新显示 `ACTIVE`；重复完成不被强制阻止，但只有证明真实状态转换才生成对应活动。
- [x] 首次采集建立基线，不把存量 Session 全标记为刚刚开始／完成；未变化扫描不重复生成事件；事件有身份、去重与批次失败回滚。
- [x] 采集失败、来源不可达或数据过期单独标记；保留上次可靠状态，不改写为 UNKNOWN；状态未知与数据新鲜度可同时正确显示。
- [x] Activity 复用时间线并能区分已知发生时间与仅检测到；历史不因后续状态改变而重写。
- [x] 测试覆盖四态、非法映射拒绝、失败≠未知、完成→恢复→再完成、初次导入、未变化、无证据标签变化与数据过期。

## Blocked by

- [0009](0009-task-activity-timeline.md)
- [0017](0017-codex-agent-metadata-slice.md)

## 依据

- [ADR-0016](../DevDesk_Documentation/adr/0016-evidence-based-session-status.md), [ADR-0008](../DevDesk_Documentation/adr/0008-evidence-backed-activity.md)
- [AGENT_ADAPTER](../DevDesk_Documentation/architecture/AGENT_ADAPTER.md)
