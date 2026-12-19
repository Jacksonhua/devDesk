---
id: 9
title: Task 活动时间线
milestone: M1
type: AFK
label: ready-for-agent
status: done
blocked_by: [6]
started_at: 2026-12-19T10:32:46.685Z
completed_at: 2026-12-19T11:06:55.551Z
---

# 0009 — Task 活动时间线

## What to build

用户可浏览由真实 Task 操作生成的只读时间线，看到创建、状态变更、完成等事项及来源／项目上下文，并能区分事项发生时间与 DevDesk 检测／确认时间。按 Today、Yesterday、This Week 和自定义日期范围浏览；初始接入 Task 事件，为 0010 的 Git 事件与后续来源复用同一时间线。

## Acceptance criteria

- [x] 时间线只读展示真实 `TASK_*` 事件，包含可理解标题、来源／项目（有则）、发生时间与采集／确认时间；不明来源不编造。
- [x] 已确认发生时间的事件按 `occurred_at` 进入相应本地日期／范围；未知 `occurred_at` 的事件不会放入“已确认发生于今天”的分组，而是有独立“检测到”表达。
- [x] Task 事件的 `occurred_at` 与 `collected_at` 分别显示（详情可找到采集时间）；不会用采集时间填充发生时间。
- [x] 状态变更前后的含义可理解，重复查询不生成重复事件；逻辑删除 Task 的历史按 0008 约定隐藏并可恢复。
- [x] 空状态说明没有符合证据／范围的记录，不等于“没有发生”；Loading／Error 有真实恢复／说明。
- [x] 这一工单不把 Project 首次确认、未变化扫描、首次导入当活动，也不添加 AI 摘要／优先级评分。
- [x] 排序、日期分桶、空值与去重有测试；时间线读取不直接访问 SQLite。

## Blocked by

- [0006](0006-task-kanban-slice.md)

## 依据

- [PRD Activity](../DevDesk_Documentation/product/PRD.md), [UI Activity](../DevDesk_Documentation/design/UI_UX_SPEC.md)
- [ADR-0008](../DevDesk_Documentation/adr/0008-evidence-backed-activity.md), [ADR-0017](../DevDesk_Documentation/adr/0017-task-lifecycle-and-atomic-activity.md)
