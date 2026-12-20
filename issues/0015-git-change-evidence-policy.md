---
id: 15
title: Git 分支与工作区变化证据规则
milestone: M1
type: HITL
label: ready-for-human
status: done
blocked_by: [10]
started_at: 2026-12-20T03:53:03.860Z
completed_at: 2026-12-20T04:06:28.683Z
---

# 0015 — Git 分支与工作区变化证据规则

## What to build

这是产品决定，不是功能实现。基于已落地的 Git 只读能力与 0010 的提交证据，由用户确认一张 Git 分支／工作区变化到 ActivityEvent 的映射表：哪些变化成立、用什么来源证据证明、能使用什么发生时间、何时只能记“检测到”，以及去重／对象身份规则。结论写入权威文档和必要 ADR 后才解锁 0016；不得由实现者自行猜。

## Acceptance criteria

- [x] 明确 V1 要产生的分支／工作区事件类型及边界（例如分支切换、引用新目标、工作区状态变化中哪些在范围内）；不把每次状态字段抖动都当事件。
- [x] 对每种变化写明来源证据、事件主体身份、是否存在严格对应的发生时间来源；没有证据时 `occurred_at` 保持未知或不算变化，不用采集时间填充。
- [x] 明确 reflog、提交谱系、目录时间、当前分支字符串等候选证据哪些可采用、哪些不足以证明用户可观察变化或发生时间。
- [x] 保持既有约束：首次仅基线，不把未发现解释为删除，成功未变化扫描不产生活动，committer 时间的 Git 提交回填不重开。
- [x] 写清去重键／同一变化重复观测、工作区瞬时状态是否持久化，以及回填与实时“检测到”的区分。
- [x] 结论落实到 PRD／架构／DATA_MODEL／COLLECTOR 相关权威定义与 ADR；用户确认后才关闭本工单。
- [x] 本工单不编写事件采集实现，不扩成 Notifications 或 AI 推断。

## Blocked by

- [0010](0010-git-commit-history-events.md)

## 依据

- [ADR-0008](../DevDesk_Documentation/adr/0008-evidence-backed-activity.md), [ADR-0010](../DevDesk_Documentation/adr/0010-semantic-read-only.md)
- [Git 与 Activity 尚待映射的需求](../DevDesk_Documentation/product/PRD.md)
