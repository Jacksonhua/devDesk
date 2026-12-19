---
id: 6
title: Task 看板与原子活动写入
milestone: M1
type: AFK
label: ready-for-agent
status: done
blocked_by: [3]
started_at: 2026-12-19T06:31:36.306Z
completed_at: 2026-12-19T07:10:07.659Z
---

# 0006 — Task 看板与原子活动写入

## What to build

个人 Task 的第一个可用看板：用户可以创建、编辑标题与描述、选择至多一个 Project（或未关联），并在 `BACKLOG`、`TODO`、`IN_PROGRESS`、`REVIEW`、`DONE`、`CANCELLED` 六列间移动。按既定语义维护 `completed_at` 并记录真实 Task 活动。它是 DevDesk 内部工作项，不是 AgentSession 或 GitHub Issue。

## Acceptance criteria

- [x] 用户从看板创建 Task，打开并可修改标题、描述、Project 归属；Task 直接归属至多一个 Project，未关联合法。
- [x] 六个固定状态均有真实列／详情控制，箭头只是建议顺序；普通 Task 可以移动到任意状态。
- [x] 进入 DONE 写入 `completed_at`，DONE → 任意非 DONE 状态清空；CANCELLED 不写完成时间，也不视为完成。
- [x] 创建、状态变更、完成生成对应内部 `TASK_*` ActivityEvent；Task 当前状态写入、事件与必要关联校验在同一数据库事务提交。注入任一写入失败时两者一起回滚，不出现单边更新。
- [x] Task 活动发生时间为 DevDesk 直接确认的用户操作时间，`collected_at` 另存确认时间；不靠定时扫描 Task 表生成事件。
- [x] 新 Task 的优先级／截止日期为未设置；刷新或重启后看板数据、状态与完成时间保持。
- [x] 无外部 Agent 或 GitHub 数据时页面也可用；不根据 Session／PR 状态自动改 Task，不实现逻辑删除（由 0008 负责）或 TaskLink（由 0020 开始）。
- [x] 覆盖创建、编辑、归属、任意流转、重复流转、完成时间与事务回滚测试；界面有基本 Loading／Empty／Error。

## Blocked by

- [0003](0003-confirm-local-git-project.md)

## 依据

- [PRD Tasks](../DevDesk_Documentation/product/PRD.md)
- [Task 与 ActivityEvent 模型](../DevDesk_Documentation/architecture/DATA_MODEL.md)
- [ADR-0017](../DevDesk_Documentation/adr/0017-task-lifecycle-and-atomic-activity.md)
