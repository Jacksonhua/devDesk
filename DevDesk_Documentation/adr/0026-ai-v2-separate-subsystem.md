# ADR-0026：AI V2 是独立、增量的只读分析子系统

- **状态：** Accepted
- **日期：** 2026-12-24
- **相关：** ADR-0004、ADR-0008、ADR-0011、ADR-0017、ADR-0019、ADR-0025

## 背景与决定

DevDesk 要在不改变一期核心方向的前提下提供 AI 分析与最小记忆。一期已经规定 Agent 采集为 metadata-only，ActivityEvent 只记录有证据的外部变化，Needs Attention 只按确定性规则，Task 是一期用户管理的工作项。把 AI 输出混入这些事实源会破坏它们的含义。

因此：

1. V2 AI 由独立的 Rust AI 模块、`ai_*` 增量表、独立 Tauri IPC 和现有 AppShell 内的一个 AI 工作台构成。它不成为新的 Source、Collector、AgentProvider 或 ActivityEvent 生产者。
2. V1 的 Project、Source、Task、TaskLink、Activity、AgentSession、GitHub 同步、Needs Attention 规则及已发布 migration 不变。AI 不修改用户项目文件，不写 Task，不调用 GitHub，不执行 Git 写操作。Provider 的运行能力状态属于 AI 域，不借用 Source Health。
3. AI 会话是用户与模型的对话，不是 AgentSession；不从一期 AgentSession 元数据生成对话正文、摘要或标题。ADR-0011 的 metadata-only 边界不被放宽。
4. AI 的“今日关注”是独立建议报告，不进入 Needs Attention、不增加通知，不改变其计数与排序。
5. 未来如要加自动记忆、写 Task、读文件、Diff／Review 或调度，必须先另行确认数据授权／边界并更新相应 ADR，不能用“AI 特性”绕过本决定。

## 后果

- V2 的代码和迁移可以独立启用、停用或失败，不改变一期采集与展示。
- 所有跨域集成通过独立只读查询／服务及显式 UI 入口完成；不为了“顺手”重构一期业务服务。
- 备份恢复必须覆盖整个数据库，包括新增 `ai_*` 数据；不能因只恢复旧表而丢会话或留下悬空引用。
