---
id: 20
title: TaskLink 到 AgentSession
milestone: M2
type: AFK
label: ready-for-agent
status: done
blocked_by: [6, 8, 17]
started_at: 2026-12-23T17:08:21.730Z
completed_at: 2026-12-23T17:26:02.121Z
---

# 0020 — TaskLink 到 AgentSession

## What to build

用户可在 Task 与一个已同步 AgentSession 之间建立或解除 TaskLink，链接以 DevDesk 内部对象身份为准，可跨 Project 并显示目标归属。目标之后不可用或缺失时保留链接并明确标为不可用；链接不意味着 Task 和 Session 状态联动。它是共享 TaskLink 能力的第一个目标类型。

## Acceptance criteria

- [x] 用户可从 Task 详情选择真实存在的 AgentSession 建立链接、查看与解除；重复同目标建立幂等，不生成重复链接。
- [x] 目标按内部对象身份引用，不按标题、路径、时间或外部显示名匹配；允许跨 Project 并显示目标所属 Project。
- [x] 取消 Project 关联、来源暂时不可用、Session 从来源缺失或授权收回时链接仍存在并显示不可用／目标缺失，不静默删链接、不据此推断 Task 完成。
- [x] Task 逻辑删除时其链接随 Task 默认隐藏，恢复后保留原链接；目标自身隐藏或不可用与 Task 被删除分开表达。
- [x] 链接本身不改写 Activity 发生时间、不自动改变 Task 状态，也不产生自动外部写入。
- [x] 本工单只接受 AgentSession 目标；为 GitHub PR／Issue 扩展留出受约束的稳定身份模型，不提前加入 Branch 或其他可变名称链接。
- [x] 创建／解除／级联视图边界与不可用展示有测试，且查询遵守不直接访问 DB 的分层。

## Blocked by

- [0006](0006-task-kanban-slice.md)
- [0008](0008-task-soft-delete-restore.md)
- [0017](0017-codex-agent-metadata-slice.md)

## 依据

- [TaskLink 数据模型](../DevDesk_Documentation/architecture/DATA_MODEL.md), [ADR-0017](../DevDesk_Documentation/adr/0017-task-lifecycle-and-atomic-activity.md)
