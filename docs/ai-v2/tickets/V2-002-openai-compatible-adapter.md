# V2-002 — 完整实现 OpenAI-compatible Adapter

- **版本：** V2
- **里程碑：** V2-M0 — 安全模型通道
- **类型：** AFK
- **状态：** 规划草案（未进入看板，不可开始）
- **阻塞：** V2-001

## What to build

基于统一契约实现 OpenAI-compatible 聊天与工具调用的完整 Adapter，面向用户可配置的 Base URL、模型与 API Key。它应覆盖常见兼容端点，但只有实际验证的端点与能力才被标记可用。

## Acceptance criteria

- [ ] 实现普通消息、SSE 流式文本、流式工具调用（含参数分片与完整重组）、工具结果回传、终止原因、用量和结构化最终化；不依赖自由文本解析 JSON。
- [ ] Base URL、路径与模型可配置；正确处理服务错误、429 限流、超时、断网、截断或畸形流，并映射到统一错误／状态，不把异常当空结果。
- [ ] 取消能中止正在等待的网络流，不继续发出后续工具或续写请求；无鉴权泄漏到日志、错误、URL 或重定向。
- [ ] 通过 V2-001 的同一契约测试及 OpenAI-compatible 专项边界测试（跨 chunk 的 UTF-8、args 拆分、多个工具调用、无用量、异常结束）；测试只访问本地假服务。
- [ ] 不声称所有“兼容”服务都可接入；未实测的能力不写入已支持状态。

## 不在本工单范围

- Anthropic Messages 协议（V2-003）、Provider 设置 UI、Project 数据工具与任何业务提示词。
- 非流式的“未来再做”占位。

## 依据

- [V2 技术设计 · Adapter](../../../DevDesk_Documentation/ai/V2_ARCHITECTURE.md)
- [ADR-0027](../../../DevDesk_Documentation/adr/0027-model-agnostic-adapters.md)
