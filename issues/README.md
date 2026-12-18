# DevDesk V1 本地工单

本目录是 2026-12-19 经用户批准的 V1 开发任务分解，也是当前唯一工单跟踪入口。共 5 个里程碑、36 个纵向切片（原 V1 范围 35 项，0036 是本次工作流工具）。它是本地 Markdown，不是 GitHub Issues、Jira 或任何在线发布；没有指定负责人、日期或工时估算。

范围以 [V1 基线决定](../DevDesk_Documentation/README.md) 为准，术语以 [GLOSSARY](../GLOSSARY.md) 为准，阶段目标以 [开发计划](../DevDesk_Documentation/development/DEVELOPMENT_PLAN.md) 为准。工单不重新定义这些范围；若实现与它们冲突，应先指出并更新权威文档／ADR，而不是在代码或本目录静默改规则。

## 标签与约定

- `AFK` / `ready-for-agent`：产品决定已足够，可由实现者拿取，用测试与可演示行为验收。被阻塞的 AFK 工单要等所有 `blocked_by` 完成。
- `HITL` / `ready-for-human`：需要人做产品决定、外部账号操作或最终验收，不能由实现代理代替签署。
- `status`：`open`、`in_progress`、`done`。批准时全部为 `open`。
- `blocked_by`：直接前置工单编号；完成一项工单还隐式满足其所有前置条件。
- `milestone`：归属的交付阶段。M0＋M1 是第一个可用纵向切片；M2、M3 按顺序接入；M4 只做跨来源加固与发布验收。
- 后续状态和验收记录直接更新对应工单；验收项勾选必须基于真实运行、测试或明确的人工验收证据。

## 里程碑

| 里程碑 | 目标 | 工单 | 完成标志 |
|---|---|---|---|
| M0 — 可靠桌面地基 | 可启动、持久化、可安装的 Windows 桌面壳 | [0001](0001-desktop-walking-skeleton.md), [0002](0002-windows-install-diagnostics.md), [0036](0036-task-board-workflow.md) | 重启仍有数据，有可安装构建，日志不泄密；任务看板工作流可用 |
| M1 — 首个可用纵向切片 | Project／Git／Task／Activity／Overview 的真实闭环 | [0003](0003-confirm-local-git-project.md) – [0016](0016-git-branch-worktree-activity.md) | 不接 Agent／GitHub 也能真实使用；首要交付目标 |
| M2 — Agent 元数据 | Codex → OpenCode → Claude Code 逐个接入同一链路 | [0017](0017-codex-agent-metadata-slice.md) – [0022](0022-claude-code-adapter.md) | 仅采集来源明确提供的元数据，证据状态与关联可用 |
| M3 — GitHub 只读 | 单 github.com 账号、用户选定仓库的 Repo／PR／Issue | [0023](0023-github-app-readonly-prerequisites.md) – [0031](0031-task-link-github-objects.md) | 只读同步、部分覆盖、语义时间、Project 关联、TaskLink |
| M4 — V1 加固与验收 | 备份、跨来源演练、性能／TTL 校准、人工验收 | [0032](0032-wal-safe-backup-restore.md) – [0035](0035-v1-human-acceptance.md) | V1 候选版通过人工验收 |

## 工单总表

| # | 工单 | 里程碑 | 类型 | Blocked by |
|---|---|---|---|---|
| 0001 | [Tauri 桌面壳、SQLite 初始化与重启持久化](0001-desktop-walking-skeleton.md) | M0 | AFK | 无 |
| 0002 | [Windows 可安装包与脱敏诊断日志](0002-windows-install-diagnostics.md) | M0 | AFK | 0001 |
| 0003 | [确认本地 Git 工作副本为 Project](0003-confirm-local-git-project.md) | M1 | AFK | 0001 |
| 0004 | [ProjectPath 身份、共享根、失联与归档](0004-project-path-identity-and-lifecycle.md) | M1 | AFK | 0003 |
| 0005 | [从本地 remote 证据确认 ProjectRepo 关联](0005-project-repo-association.md) | M1 | AFK | 0003 |
| 0006 | [Task 看板与原子活动写入](0006-task-kanban-slice.md) | M1 | AFK | 0003 |
| 0007 | [Task 优先级、本机截止日期与排序](0007-task-priority-and-due-date.md) | M1 | AFK | 0006 |
| 0008 | [Task 逻辑删除、恢复与历史保留](0008-task-soft-delete-restore.md) | M1 | AFK | 0006 |
| 0009 | [Task 活动时间线](0009-task-activity-timeline.md) | M1 | AFK | 0006 |
| 0010 | [Git 提交回填与新提交活动](0010-git-commit-history-events.md) | M1 | AFK | 0003, 0009 |
| 0011 | [Source 健康、同步结果、覆盖与鲜度](0011-source-health-sync-freshness.md) | M1 | AFK | 0003 |
| 0012 | [Overview 使用真实 Project、Task 与 Activity](0012-overview-real-data.md) | M1 | AFK | 0006, 0009, 0010 |
| 0013 | [Needs Attention 两类确定规则](0013-needs-attention-rules.md) | M1 | AFK | 0007, 0011, 0012 |
| 0014 | [Project 非破坏性合并与拆分](0014-project-merge-split.md) | M1 | AFK | 0003, 0004, 0006, 0009 |
| 0015 | [Git 分支与工作区变化证据规则](0015-git-change-evidence-policy.md) | M1 | HITL | 0010 |
| 0016 | [Git 分支与工作区变化接入 Activity](0016-git-branch-worktree-activity.md) | M1 | AFK | 0010, 0015 |
| 0017 | [Codex Adapter 完整纵向切片](0017-codex-agent-metadata-slice.md) | M2 | AFK | 0003, 0011 |
| 0018 | [AgentSession 项目关联与歧义确认](0018-agent-session-project-association.md) | M2 | AFK | 0004, 0017 |
| 0019 | [AgentSession 状态与 Activity 证据](0019-agent-session-status-activity.md) | M2 | AFK | 0009, 0017 |
| 0020 | [TaskLink 到 AgentSession](0020-task-link-agent-session.md) | M2 | AFK | 0006, 0008, 0017 |
| 0021 | [OpenCode Adapter](0021-opencode-adapter.md) | M2 | AFK | 0017, 0018, 0019 |
| 0022 | [Claude Code Adapter](0022-claude-code-adapter.md) | M2 | AFK | 0021 |
| 0023 | [GitHub App 最小只读权限与测试仓库前置](0023-github-app-readonly-prerequisites.md) | M3 | HITL | 无 |
| 0024 | [GitHub device flow、令牌刷新与撤销](0024-github-device-flow-token-lifecycle.md) | M3 | AFK | 0011, 0023 |
| 0025 | [由用户选择要同步的 GitHub 仓库](0025-select-github-sync-repositories.md) | M3 | AFK | 0024 |
| 0026 | [GitHubRepo 基础同步与稳定身份](0026-github-repo-sync.md) | M3 | AFK | 0025 |
| 0027 | [ProjectRepo 与 GitHubRepo 匹配和确认](0027-project-repo-github-repo-matching.md) | M3 | AFK | 0005, 0026 |
| 0028 | [GitHubPullRequest 只读同步](0028-github-pull-request-sync.md) | M3 | AFK | 0026 |
| 0029 | [GitHubIssue 只读同步](0029-github-issue-sync.md) | M3 | AFK | 0026 |
| 0030 | [GitHub PR／Issue 语义时间活动](0030-github-semantic-time-activity.md) | M3 | AFK | 0009, 0028, 0029 |
| 0031 | [TaskLink 到 GitHub PR／Issue](0031-task-link-github-objects.md) | M3 | AFK | 0020, 0028, 0029 |
| 0032 | [WAL 安全的备份、校验与恢复](0032-wal-safe-backup-restore.md) | M4 | AFK | 0031 |
| 0033 | [跨来源故障、升级与恢复演练](0033-cross-source-failure-drills.md) | M4 | AFK | 0031 |
| 0034 | [性能、资源与 TTL／周期校准](0034-performance-ttl-calibration.md) | M4 | AFK | 0031 |
| 0035 | [V1 候选版人工验收与签署](0035-v1-human-acceptance.md) | M4 | HITL | 0032, 0033, 0034 |
| 0036 | [任务看板与 Git worktree 工作流](0036-task-board-workflow.md) | M0 | AFK | 无 |

## 不在工单中

不创建 DSH、GitHub Review 状态／请求、远端 Branch 快照、Notifications、系统推送、自动保留期清理、物理清空历史的工单：它们不属于当前 V1。未验证的 DSH 只保留候选插槽，不是可领取的实现任务。
