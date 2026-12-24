# V2-004 — Provider 配置、系统凭据与模型能力用途

- **版本：** V2
- **里程碑：** V2-M0 — 安全模型通道
- **类型：** AFK
- **状态：** 规划草案（未进入看板，不可开始）
- **阻塞：** V2-001、V2-002、V2-003

## What to build

提供完整、安全的模型服务设置：多条 Provider 配置、私有 API Key 存储、协议／模型连通性与必需能力测试、全局默认与三个用途（基础问答、日报／关注、会话摘要）的模型选择。本工单交付可真实使用的设置体验，不发送任何 Project 数据。

## Acceptance criteria

- [ ] 用户可新增、编辑、删除多条 Provider 配置，选择 OpenAI-compatible 或 Anthropic Messages，填写名称、Base URL、Model 与 API Key；可设全局默认和三个用途的可选模型，未设用途时用默认。
- [ ] API Key 只写不读，按配置隔离存入操作系统凭据库；测试实现可注入内存凭据库。Key 不出现在 SQLite、React 状态回显、Tauri 返回、日志、错误文本、URL 和诊断中；删除配置会清理对应秘密。
- [ ] Base URL 只接受 HTTPS，回环地址可按策略允许 HTTP；拒绝 URL 内嵌凭据，不向跨源重定向发送鉴权；连不上、证书错误、限流、鉴权失败均有可理解且脱敏的提示。
- [ ] 用户点击测试能真实验证两类已实现协议的流式、工具调用和结构化最终化等必需能力；探测只用合成消息，不读 Project 数据、不创建报告或记忆，并记录结果与检查时间。
- [ ] 能保存未验证配置，但未验证或缺少用途必需能力的模型不能用于有据问答／日报；缺能力时显示原因，不能静默降级成拼提示词；编辑协议、地址或模型后旧能力结论失效。
- [ ] 删除 Provider 不删历史会话／报告，但后续使用需要选择可用模型；设置页在既有 AppShell／共享 UI tokens 内可访问，键盘焦点、错误与加载状态清楚；相关旧测试和构建通过。

## 不在本工单范围

- 提问、报告、会话、工具与记忆；高级自定义参数矩阵（V2 仅做必需且有边界的设置）。
- 真实 Provider 验收（最终人工验收 V2-017）。

## 依据

- [V2 产品 · Provider 设置](../../../DevDesk_Documentation/ai/V2_PRODUCT.md)
- [V2 技术设计 · Adapter 与 Provider](../../../DevDesk_Documentation/ai/V2_ARCHITECTURE.md)
- [ADR-0027](../../../DevDesk_Documentation/adr/0027-model-agnostic-adapters.md)、[ADR-0028](../../../DevDesk_Documentation/adr/0028-ai-data-egress-and-forgetting.md)
