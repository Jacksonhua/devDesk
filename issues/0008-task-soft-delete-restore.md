---
id: 8
title: Task 逻辑删除、恢复与历史保留
milestone: M1
type: AFK
label: ready-for-agent
status: done
blocked_by: [6]
started_at: 2026-12-19T09:52:28.260Z
completed_at: 2026-12-19T10:25:18.513Z
---

# 0008 — Task 逻辑删除、恢复与历史保留

## What to build

Task 删除成为可撤销的逻辑删除。用户从默认看板与列表隐藏 Task 后可在恢复入口找回；原数据、链接与活动历史仍保留并随 Task 隐藏／重新显示。V1 没有物理删除或清空历史入口。

## Acceptance criteria

- [x] 删除写入逻辑删除时间／标记而不是物理移除；Task 行仍在 SQLite 中。
- [x] 默认看板、列表、待办计数、后续 Overview 与 Needs Attention 一致排除逻辑删除 Task；不出现一个页面隐藏而另一个计数仍包含的漂移。
- [x] 有可发现的已删除 Task 恢复入口；恢复保留原状态、归属、优先级、日期、完成时间与关联历史，不生成重复 Task。
- [x] 与 Task 相关的 Activity 历史继续存储；默认时间线随 Task 隐藏，恢复后同一历史可重新看到，不修改原发生时间。
- [x] 删除／恢复若产生内部 `TASK_*` 事件，与状态修改原子提交；测试覆盖事务失败。
- [x] 重复删除、重复恢复幂等且有明确结果；不提供硬删除、清空或自动保留期清理。
- [x] 后续新增的 TaskLink 查询必须遵守同一隐藏／恢复语义；本工单不提前创建 TaskLink 目标类型。

## Blocked by

- [0006](0006-task-kanban-slice.md)

## 依据

- [ADR-0017](../DevDesk_Documentation/adr/0017-task-lifecycle-and-atomic-activity.md)
- [数据生命周期](../DevDesk_Documentation/architecture/DATA_MODEL.md#5-数据生命周期)
