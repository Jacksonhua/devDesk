# V2-003 — 完整实现 Anthropic Messages Adapter

- **版本：** V2
- **里程碑：** V2-M0 — 安全模型通道
- **类型：** AFK
- **状态：** 规划草案（未进入看板，不可开始）
- **阻塞：** V2-001

## What to build

基于统一契约实现 Anthropic Messages API 的完整 Adapter，覆盖系统指令、流式消息、工具调用与结果、结构化最终化、用量、取消和统一错误。Anthropic 的专有字段不得泄漏到上层业务。

## Acceptance criteria

- [ ] 系统指令以协议要求的形式发送；普通内容块、增量事件、`tool_use`／`tool_result` 的对应、参数分片重组、停止原因与用量都正确映射。
- [ ] 实现结构化最终化，不把自由文本当机器格式；输出上限等必需参数合法传递，失败有稳定错误。
- [ ] 流式可中断、取消会中止等待中的请求；协议异常、429、超时、鉴权错误等分类清楚，原始响应体不进 UI 与诊断。
- [ ] 不把隐藏推理块作为用户可见结论或保存为会话／日志；只保留用户需要的结果与必要用量。
- [ ] 通过 V2-001 的同一契约测试及 Anthropic 专项边界测试；测试只用本地假服务与合成数据。
- [ ] 与 OpenAI-compatible Adapter 并存时，上层业务、模式选择或测试不需要出现 Provider 名称特判。

## 不在本工单范围

- OpenAI-compatible Adapter（V2-002）、Provider 设置 UI、Project 数据工具、记忆、报告界面。

## 依据

- [V2 技术设计 · Adapter](../../../DevDesk_Documentation/ai/V2_ARCHITECTURE.md)
- [ADR-0027](../../../DevDesk_Documentation/adr/0027-model-agnostic-adapters.md)
