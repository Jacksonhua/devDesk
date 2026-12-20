---
id: 16
title: Git 分支与工作区变化接入 Activity
milestone: M1
type: AFK
label: ready-for-agent
status: done
blocked_by: [10, 15]
started_at: 2026-12-20T04:08:36.066Z
completed_at: 2026-12-20T05:22:17.171Z
---

# 0016 — Git 分支与工作区变化接入 Activity

## What to build

按 0015 已确认的证据映射，实现 Git 分支／工作区变化事件，并接入同一 Activity 时间线。只记录证据证明的变化；发生时间未知的差异保持未知并呈现“检测到”，首次观测只建基线，未变化或无法判断时不编造活动。

## Acceptance criteria

- [x] 实现范围、对象身份、时间来源与去重完全匹配 0015 的决策表；未获证据支持的状态不强行映射成事件。
- [x] 首次扫描建立基线不产生“刚创建／刚切换”的历史；成功但内容未变的扫描只推进确认信息。
- [x] 两次成功观测间发生的变化可证明时进入时间线；仅有快照差异而无对应事件时间时 `occurred_at` 为空并通过检测／确认时间展示。
- [x] 缺失一次观测、路径失联、权限不足或格式不支持不推断删除、完成、切换或新事件；恢复后不补造未证明的中间过程。
- [x] 可追溯来源为本地 Git 记录；幂等重试不重复事件，批次与游标在失败时回滚，不修改外部 Git 状态。
- [x] 时间线按发生日期放置已知时间事件，未知时间另按“检测到”语义呈现；测试覆盖基线、未变化、有证据转换、检测到、缺失与重复扫描。
- [x] 不扩展到 AgentSession、GitHub、主动提醒或自动动作。

## Blocked by

- [0010](0010-git-commit-history-events.md)
- [0015](0015-git-change-evidence-policy.md)

## 依据

- [0015 决策](0015-git-change-evidence-policy.md)
- [ADR-0008](../DevDesk_Documentation/adr/0008-evidence-backed-activity.md), [COLLECTOR_SPEC](../DevDesk_Documentation/architecture/COLLECTOR_SPEC.md)
