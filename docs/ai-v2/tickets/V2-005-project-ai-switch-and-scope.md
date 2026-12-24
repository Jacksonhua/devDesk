# V2-005 — Project AI 使用开关与服务端范围守卫

- **版本：** V2
- **里程碑：** V2-M1 — 有据可查的 AI 工作台
- **类型：** AFK
- **状态：** 规划草案（未进入看板，不可开始）
- **阻塞：** V2-004

## What to build

实现“所有非归档 Project 默认允许 AI、每个 Project 可单独关闭”的持久配置及后端强制范围守卫，并让入口／设置页真实显示和操作它。它是数据出口控制，不是 Source 采集开关。

## Acceptance criteria

- [ ] 既有和新确认的未归档 Project 默认被允许；用户可在 AI 设置／工作台看到每个 Project 的当前状态并关闭或重新开启，持久化且重启后保留。归档／合并别名不进入默认全局范围。
- [ ] 开关与 `sources.enabled` 完全独立：切换 AI 开关不改变 Source、Project、GitHub、Task、Activity、Needs Attention 的数据、状态或正常页面。
- [ ] 全局范围只取未归档且允许的 Project；Project 请求在关闭后拒绝新模型调用，并在上下文构建、工具查询和无效／猜测 ID 服务端检查中一致强制，不只依赖前端禁用控件。
- [ ] 关闭后既有会话／报告可见；不能继续用该项目发送新请求。重新开启后可以继续；已完成历史不因切换被删除或改写。
- [ ] 关闭 Project 不影响其他 Project 的允许范围；全局请求、Project 工具参数和跨项目 TaskLink 摘要都不泄露关闭 Project 的内容。
- [ ] 后端临时数据库集成测试覆盖默认开启、迁移、关闭、重开、无效 ID、归档别名；界面有真实状态、操作错误与读屏名称，不显示假的关闭结果。

## 不在本工单范围

- 新增 Project 创建流程里的额外必填步骤；沿用默认开启与可关闭规则即可。
- 任何工具实现、模型调用或会话 UI（后续工单）。

## 依据

- [V2 产品 · 数据出口](../../../DevDesk_Documentation/ai/V2_PRODUCT.md)
- [ADR-0028](../../../DevDesk_Documentation/adr/0028-ai-data-egress-and-forgetting.md)
