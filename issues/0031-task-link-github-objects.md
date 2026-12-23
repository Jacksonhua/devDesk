---
id: 31
title: TaskLink 到 GitHub PR／Issue
milestone: M3
type: AFK
label: ready-for-agent
status: done
blocked_by: [20, 28, 29]
started_at: 2026-12-23T18:25:03.740Z
completed_at: 2026-12-23T18:41:36.102Z
---

# 0031 — TaskLink 到 GitHub PR／Issue

## What to build

在现有 TaskLink 能力上加入 GitHubPullRequest、GitHubIssue 两种稳定目标，让用户把 Task 显式关联到实际同步的 PR／Issue，跨 Project 时显示目标所属 Project。关联跟对象身份，不因改名／转移／授权失效自动丢失；不存在 Branch 链接，不把关联解释成状态同步。

## Acceptance criteria

- [x] 只允许链接到已存在的内部 GitHubPullRequest／GitHubIssue 对象身份，按所属仓库＋外部 ID 等稳定引用，不以仓库内 number 或标题作全局键。
- [x] 用户可从 Task 详情建立、查看、解除链接；重复同目标幂等；可跨 Project 并显示目标 Project／仓库上下文。
- [x] PR／Issue 改名、转移、授权撤销、同步失败或来源不可见时不静默删链接，仍显示关联与不可用／目标缺失；链接本身可被用户明确解除。
- [x] 与 AgentSession 共用 TaskLink 模型、约束和 UI；不设 Branch 目标、Review 对象或其他可变名称，不迁移为多个直接 Project 归属。
- [x] Task 逻辑删除／恢复保留链接并随 Task 隐藏／显示；不自动完成 Task、不把 PR 合并当 Task 完成、不产生外部写入。
- [x] 有稳定身份、跨 Project、目标缺失、重复、删除恢复和显示上下文测试；不重新实现一套与 0020 冲突的链接机制。

## Blocked by

- [0020](0020-task-link-agent-session.md)
- [0028](0028-github-pull-request-sync.md)
- [0029](0029-github-issue-sync.md)

## 依据

- [TaskLink 数据模型](../DevDesk_Documentation/architecture/DATA_MODEL.md), [ADR-0017](../DevDesk_Documentation/adr/0017-task-lifecycle-and-atomic-activity.md), [ADR-0015](../DevDesk_Documentation/adr/0015-observed-remote-association-and-github-identity.md)
