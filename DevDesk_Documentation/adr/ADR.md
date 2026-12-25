# DevDesk 架构决策记录（ADR）

本目录记录影响产品边界、技术选型和系统演进的重要决策。每项决策以独立编号文件为准，本文件只作索引，不重复决策正文。

| 编号 | 决策 | 状态 |
|---|---|---|
| [ADR-0001](0001-use-tauri-2.md) | 采用 Tauri 2 | Accepted |
| [ADR-0002](0002-use-sqlite.md) | SQLite 作为 V1 唯一数据库 | Accepted |
| [ADR-0003](0003-local-first.md) | 采用 Local-first 混合模式 | Accepted |
| [ADR-0004](0004-read-only-collection.md) | 外部系统只读采集 | Accepted |
| [ADR-0005](0005-project-centric.md) | 以 Project 为中心组织信息 | Accepted |
| [ADR-0006](0006-agent-adapter.md) | Agent 使用独立 Adapter | Accepted |
| [ADR-0007](0007-no-raw-agent-conversations.md) | 默认不保存 Agent 原始对话 | Superseded in part by ADR-0011 |
| [ADR-0008](0008-evidence-backed-activity.md) | Activity 只记录有证据的发生与变化 | Accepted |
| [ADR-0009](0009-separate-health-sync-freshness.md) | 分离来源健康、同步结果与数据新鲜度 | Accepted |
| [ADR-0010](0010-semantic-read-only.md) | 只读按语义边界判断 | Accepted |
| [ADR-0011](0011-metadata-only-agent-collection.md) | V1 的 Agent 采集严格限定为元数据 | Accepted |
| [ADR-0012](0012-project-as-user-curated-workstream.md) | Project 是用户确认的工作流容器 | Accepted |
| [ADR-0013](0013-non-destructive-project-merge.md) | Project 合并与拆分是非破坏性的重分组 | Accepted |
| [ADR-0014](0014-canonical-project-paths-and-availability.md) | ProjectPath 以规范化的工作副本根为身份，访问状态独立 | Accepted |
| [ADR-0015](0015-observed-remote-association-and-github-identity.md) | 区分本地 remote 证据、ProjectRepo 关联与 GitHubRepo | Accepted |
| [ADR-0016](0016-evidence-based-session-status.md) | AgentSession 状态来自证据且完成不是终态 | Accepted |
| [ADR-0017](0017-task-lifecycle-and-atomic-activity.md) | Task 可自由流转，活动事件与变更原子提交，删除为逻辑删除 | Accepted |
| [ADR-0018](0018-github-app-device-authorization.md) | GitHub 使用 GitHub App 与 device flow，且只连 github.com 单账号 | Accepted |
| [ADR-0019](0019-source-instance-and-sync-ownership.md) | 运行状态归属唯一 Source 实例，Collector 不拥有持久化 | Accepted |
| [ADR-0020](0020-task-due-date-is-calendar-date.md) | Task 截止日期是本机日历日期，不是时间戳 | Accepted |
| [ADR-0021](0021-git-history-backfill-uses-committer-time.md) | 首次登记 Git 仓库时有限回填提交历史，使用 committer 时间 | Accepted |
| [ADR-0022](0022-git-change-events-from-observed-net-differences.md) | Git 分支／工作区变化只从相邻完整观察的净差异进入 Activity，发生时间未知 | Accepted |
| [ADR-0023](0023-explicit-user-triggered-codex-open.md) | 用户显式触发的 Codex 外部打开 | Superseded by ADR-0024 |
| [ADR-0024](0024-provider-independent-explicit-open.md) | 所有已接入 Provider 的用户显式外部打开 | Accepted |
| [ADR-0025](0025-dsh-metadata-only-agent-provider.md) | DeepSeek Harness（DSH）只读 Agent Provider | Accepted |
| [ADR-0026](0026-ai-v2-separate-subsystem.md) | AI V2 是独立、增量的只读分析子系统 | Accepted |
| [ADR-0027](0027-model-agnostic-adapters.md) | AI 使用协议适配器保持模型无关 | Accepted |
| [ADR-0028](0028-ai-data-egress-and-forgetting.md) | AI 数据出口默认按 Project 开放，遗忘不承诺擦除备份 | Accepted |
| [ADR-0029](0029-evidence-grounded-read-only-ai.md) | AI 只读本地事实并输出经校验的证据化结论 | Accepted |
| [ADR-0030](0030-explicit-memory-and-knowledge.md) | V2 记忆只保存用户确认的项目知识与会话历史 | Accepted |
| [ADR-0031](0031-user-triggered-ai-jobs.md) | AI 生成是用户触发、可取消、可恢复的独立作业 | Accepted |
| [ADR-0032](0032-github-issue-pr-detail-fields.md) | GitHub Issue / PR 详情字段只读扩展（仅现有列表响应字段） | Accepted |
| [ADR-0033](0033-github-detail-data-and-ci-permission.md) | GitHub Issue / PR 深度详情只读采集（含 CI 所需追加只读权限） | Accepted |
