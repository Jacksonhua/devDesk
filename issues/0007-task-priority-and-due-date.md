---
id: 7
title: Task 优先级、本机截止日期与排序
milestone: M1
type: AFK
label: ready-for-agent
status: done
blocked_by: [6]
started_at: 2026-12-19T08:57:54.910Z
completed_at: 2026-12-19T09:30:52.210Z
---

# 0007 — Task 优先级、本机截止日期与排序

## What to build

为现有 Task 增加可选重要程度与可选本机日历截止日期，并在列表／看板中解释与排序。优先级只有 `LOW`、`MEDIUM`、`HIGH`、`URGENT`；空值为未设置，不是 LOW。`due_date` 是独立的本地日历日期，不是 UTC 瞬间；V1 不提供截止提醒。

## Acceptance criteria

- [x] 界面允许设置或清空优先级；存储只接受允许值及空值，默认新建为未设置，没有自定义优先级。
- [x] 排序／权重稳定为 `URGENT > HIGH > MEDIUM > LOW > 未设置`，同权时有可预测的次序；测试覆盖空值与各级。
- [x] 界面允许设置或清空本机日历日期；存储和编辑均不含具体时刻，不把日期当 UTC 午夜，也不因查看时区变化而漂移。
- [x] `due_at` 不作为日历截止字段；累计至今仍以本机日历日期展示，日期本身的语义与事件 UTC Unix 毫秒分开。
- [x] 修改优先级／日期能保存并在重启后保留；无效日期和越界值有明确错误，不存部分更新。
- [x] 本工单不产生通知、不显示“临近截止”警示、不新增后台提醒规则；Needs Attention 的逾期规则由 0013 实现。
- [x] 编辑与空值／时区边界有自动测试，新能力进入真实 Task 列表或看板控制。

## Blocked by

- [0006](0006-task-kanban-slice.md)

## 依据

- [PRD Tasks](../DevDesk_Documentation/product/PRD.md)
- [ADR-0020](../DevDesk_Documentation/adr/0020-task-due-date-is-calendar-date.md)
