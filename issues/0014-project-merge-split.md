---
id: 14
title: Project 非破坏性合并与拆分
milestone: M1
type: AFK
label: ready-for-agent
status: done
blocked_by: [3, 4, 6, 9]
started_at: 2026-12-19T15:22:54.256Z
completed_at: 2026-12-19T15:59:26.052Z
---

# 0014 — Project 非破坏性合并与拆分

## What to build

让用户纠正误分的 Project：合并时选择保留的 Project，被合并者成为可解析的归档别名，不物理删除；关联和当前工作项转入保留者，历史归因不改写。拆分时用户只勾选要移动的关联／条目，其余不动。

## Acceptance criteria

- [x] 合并前明确选择保留者、展示将迁移的关联，并经确认执行；被合并者显示为归档别名而非消失或重复活跃项目。
- [x] 已确认 ProjectPath、ProjectRepo 与当前 Task／AgentSession 转入保留者；旧 Project 身份仍可解析到保留者。
- [x] 同一保留项目内不会因合并产生重复的有意义关联；合并保留 Task 的状态、优先级、日期、完成／删除时间，不删除也不重开 Task。
- [x] 既有 ActivityEvent 的原始 Project 归因保持不变，通过别名从保留者下可访问全部历史；不伪造它“一直属于保留者”。
- [x] 拆分只移动明确勾选的关联或条目，未选项保持原归属；Task 的单个直接 Project 归属更新后其 Activity 历史仍可追溯，不删除历史。
- [x] 路径／仓库唯一性、别名链／归档状态一致、跨事务失败回滚；不删除 Session、Task、Activity 或产生孤立引用。
- [x] 后续实现的 TaskLink、Session 归属与 Overview 查询遵守别名与归档规则；V1 不提供硬删除、历史清除或与 0008 冲突的物理操作。

## Blocked by

- [0003](0003-confirm-local-git-project.md)
- [0004](0004-project-path-identity-and-lifecycle.md)
- [0006](0006-task-kanban-slice.md)
- [0009](0009-task-activity-timeline.md)

## 依据

- [ADR-0013](../DevDesk_Documentation/adr/0013-non-destructive-project-merge.md), [ADR-0012](../DevDesk_Documentation/adr/0012-project-as-user-curated-workstream.md)
- [PRD Projects](../DevDesk_Documentation/product/PRD.md)
