# DevDesk AI V2 工单草案

- **日期：** 2026-12-24
- **状态：** 规划工单，**尚未进入看板**；不能当作 `open`／可领取任务，不产生分支或 worktree
- **范围：** 4 个 V2 里程碑、17 张产品工单，加 1 张看板版本化前置工具工单
- **依据：** [V2 产品边界](../../../DevDesk_Documentation/ai/V2_PRODUCT.md)、[V2 技术设计](../../../DevDesk_Documentation/ai/V2_ARCHITECTURE.md)

## 为什么不在 `issues/`

现有看板只接受 V1 的 `M0–M4`，`issues/*.md`、`issues/README.md` 与 `board.html` 只由 main 的看板服务写。本轮不改看板、不手写 tracker，也不把 V2 混进 V1 进度。这里用独立的 **V2-xxx 计划编号**；进入 live tracker 后，由看板分配真实编号、状态和分支，不沿用 V1 里程碑统计。

先完成 [V2-000 看板版本与 V2 里程碑支持](V2-000-board-version-support.md)，再通过看板正式导入或创建这些工单；在此之前它们只供评审。任务开始仍须经看板取得独立 worktree，并按 `AGENTS.md` 实现、测试、提交和合并。

## 里程碑

| 里程碑 | 目标 | 工单 |
|---|---|---|
| **V2-M0 — 安全模型通道** | 协议适配器、多条 Provider 配置、系统凭据、能力验证与用途模型 | [V2-001](V2-001-adapter-contract.md), [V2-002](V2-002-openai-compatible-adapter.md), [V2-003](V2-003-anthropic-adapter.md), [V2-004](V2-004-provider-settings-and-credentials.md) |
| **V2-M1 — 有据可查的 AI 工作台** | Project 开关与范围守卫、只读工具、作业与流式、证据／引用、统一工作台、日报与今日关注 | [V2-005](V2-005-project-ai-switch-and-scope.md), [V2-006](V2-006-readonly-tools.md), [V2-007](V2-007-ai-jobs-and-conversations.md), [V2-008](V2-008-evidence-and-structured-answers.md), [V2-009](V2-009-ai-workspace-ui.md), [V2-010](V2-010-daily-and-focus-reports.md) |
| **V2-M2 — 最小项目记忆** | 用户确认的项目知识、版本与遗忘、检索与上下文透明、确认保存、会话摘要 | [V2-011](V2-011-project-memory-store.md), [V2-012](V2-012-memory-context-and-ui.md), [V2-013](V2-013-ai-proposed-memory-confirmation.md), [V2-014](V2-014-on-demand-conversation-summary.md) |
| **V2-M3 — 加固与验收** | 隐私与出口验证、预算／故障／恢复加固、打包应用端到端人工验收 | [V2-015](V2-015-privacy-egress-hardening.md), [V2-016](V2-016-budget-concurrency-recovery.md), [V2-017](V2-017-v2-acceptance.md) |

**前置工具工单（不属于 V2 产品能力）：** [V2-000 看板版本与 V2 里程碑支持](V2-000-board-version-support.md)。它只改开发看板，不改 V1 产品实现或既有任务。

## 依赖总览

- V2-001 是 Adapter 契约；V2-002、V2-003 依赖 001；V2-004 依赖 001–003。
- V2-005 依赖 004，V2-006 依赖 004、005，V2-007 依赖 001、004、005、006。
- V2-008 依赖 006、007；V2-009 依赖 008；V2-010 依赖 008、009。
- V2-011 依赖 004；V2-012 依赖 009、010、011；V2-013 依赖 009、011；V2-014 依赖 007、011。
- V2-015 依赖 004、006–014；V2-016 依赖 007、008、010、014；V2-017 依赖 015、016。

具体依赖与每张工单的非目标见各文件。

## 关闭规则

1. V2 实现不得从 main 直接开始；通过后续支持 V2 的看板领取并建立独立 worktree。
2. 每张工单按验收标准取得真实测试／运行证据；不得用假数据、占位页面、todo 表或放宽断言完成。
3. migration 是全局序列，只新增、不改已发布；实现前核对 main 与活跃 worktree。
4. 本文中的 `只读`、`默认开启`、`遗忘`、`证据` 等术语以 [V2 产品边界](../../../DevDesk_Documentation/ai/V2_PRODUCT.md) 与 ADR-0026 至 ADR-0031 为准。
5. 本文件中的勾选框是验收条件占位；**不要在看板外手动勾选或修改状态**。

## 后续路线

V2 之后的项目文件索引、Reader、Diff／PR Review 与自动化能力见 [AI 后续路线](../../../DevDesk_Documentation/ai/ROADMAP.md)。它们不是 V2 工单，也不得作为 V2 未完成项目的隐藏范围。
