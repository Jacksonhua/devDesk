# DevDesk AI 文档

本目录是 DevDesk AI 能力的 V2 设计基线。它建立在 2026-12-23 的《DevDesk AI 功能规划与技术设计 V1.1》之上，并由 2026-12-24 的逐项边界确认收敛为实现范围。原规划中尚未承诺的后续能力集中在 [ROADMAP.md](ROADMAP.md)，不混入 V2 验收。

## 文档

| 文档 | 用途 |
|---|---|
| [V2_PRODUCT.md](V2_PRODUCT.md) | V2 的产品范围、已确认边界、用户流程和产品级验收 |
| [V2_ARCHITECTURE.md](V2_ARCHITECTURE.md) | V2 的模块边界、数据模型、调用流程、安全与可靠性实现约束 |
| [ROADMAP.md](ROADMAP.md) | V2 之后的知识索引、Reader、Diff／PR Review 与自动化候选路线 |
| [V2 工单草案](../../docs/ai-v2/tickets/README.md) | 4 个 V2 里程碑、17 张产品工单和 1 张看板前置工单 |
| [ADR 索引](../adr/ADR.md) | ADR-0026 至 ADR-0031：V2 的边界性决定 |

## 状态与边界

- **当前状态：** 设计已由用户逐项确认，可作为实现规格评审输入；尚未实现，也尚未生成看板上的可执行任务。
- **V2 的完成范围：** 安全模型通道、有据可查的 AI 工作台、最小项目记忆、加固与人工验收。
- **不是 V2：** 项目文件读取与索引、FTS5、Embedding／向量库、Project Reader、Commit／PR Diff 解释、PR Review、任务创建、定时报告、通知、MCP 和任何外部写入。
- **一期保护：** V2 是独立、增量的 AI 子系统。不修改 V1 的采集、ActivityEvent、Needs Attention、Task 写入、Project 合并拆分与迁移版本；不把 AI 对话写进 AgentSession，不把模型分析写成事实事件。
- **本地文字存储：** V2 的会话与项目知识保存在本机 SQLite，依赖 Windows 账户和文件权限保护；不新增应用层加密，不云同步。API Key 只保存在操作系统凭据库。

## 用户已确认的关键决定

1. V2 只承诺到“情报助手 + 最小记忆”；文件索引、Reader、Diff／PR Review 与自动化写入 [ROADMAP.md](ROADMAP.md)。
2. 模型接入采用统一 Adapter 架构；V2 完整交付 OpenAI-compatible 与 Anthropic Messages 两种协议适配器，支持 Base URL、API Key、Model、流式、Tool Calling、取消、统一错误处理和后续新增 Adapter。
3. 可保存多条 Provider 配置，设全局默认，并可按问答、日报／关注、会话摘要用途选择模型；缺少必需能力的模型不能静默用于有据问答或日报。
4. 所有活动 Project 默认允许 AI 使用，每个 Project 有独立开关可关闭；开关不影响一期采集和展示。V2 只发送回答所需的已采集元数据和短文本，不发送文件正文、Diff、本机绝对路径、凭据或原始日志。
5. AI 工具只读本地已采集事实与覆盖信息，不直连 GitHub，不调用 Git 命令，不写 Task／TaskLink／Git／GitHub。
6. 只在用户明确点击或发送时调用模型；不做定时、后台自动报告或在采集刷新后自动生成。
7. 报告按生成时的本机日历时区划分，冻结周期、时区、数据截止和覆盖信息；区分发生时间、期间发现和回填，不把数据沉默说成没有变化。
8. 记忆只有会话历史／按需摘要，以及用户明确创建或确认的项目说明和决策。V2 不自动从聊天提取长期记忆，不复制 Git／GitHub／Task 事实为长期记忆。
9. 删除是应用内“遗忘”：清空活动正文与摘要，只保留无正文审计痕迹；不承诺擦除旧备份、WAL 残留或模型服务端数据。
10. V2 的 AI 页面是一个统一 AI 工作台，Overview／Project 只提供带上下文的入口；“今日关注”与一期 Needs Attention 分开，不新增通知。
11. 现有看板只支持 V1 的 M0–M4。本轮只落可评审的 V2 工单文档，不改 `issues/`、`board.html` 或 V1 统计；[V2-000 工单](../../docs/ai-v2/tickets/V2-000-board-version-support.md) 是后续接入看板的前置。

## 对实现者的约束

V2 工单文件不是当前看板的可执行任务。实现前必须先完成 V2 看板版本支持，通过看板开始任务得到独立 worktree，并遵守 `AGENTS.md` 的迁移编号、测试预算和协作约定。本文不授权在 main 直接实现。
