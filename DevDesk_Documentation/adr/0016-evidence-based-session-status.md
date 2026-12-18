# ADR-0016：AgentSession 状态来自证据且完成不是终态

- **状态：** Accepted
- **日期：** 2026-12-18

## 背景与决策

不同 Agent 来源的生命周期语义不同，不能把缺失、静默或超时当作失败或完成。V1 只标准化来源证据支持的 `ACTIVE`、`COMPLETED`、`FAILED`、`UNKNOWN`：`FAILED` 只在来源明确表达失败时使用，`UNKNOWN` 不表示失败。`COMPLETED` 不是终态；来源之后可靠证明同一 Session 恢复运行时，可以再次变为 `ACTIVE`，且只有证据证明真实状态转换时才生成事件。每个 Provider 的状态映射必须由其脱敏样本和解析测试固定，不能从时间流逝、静默或文件消失推断。

## 后果

Provider 的原生状态与统一状态需分别保留映射依据；没有可靠映射的来源只能显示 `UNKNOWN`。Session 状态永远不能触发 Task 完成。
