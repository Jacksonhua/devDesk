# V2-006 — 只读工具注册表与本地数据查询工具

- **版本：** V2
- **里程碑：** V2-M1 — 有据可查的 AI 工作台
- **类型：** AFK
- **状态：** 规划草案（未进入看板，不可开始）
- **阻塞：** V2-004、V2-005

## What to build

建立静态、只读、有 schema 的 AI 工具注册表及第一批本地查询工具，使模型能取得已采集项目、Git 活动、GitHub PR／Issue、Task、TaskLink 与来源覆盖证据。工具只读 SQLite 中已有的 DevDesk 数据；不访问网络、项目文件或任意 SQL。

## Acceptance criteria

- [ ] 注册至少 `list_available_projects`、`get_project_overview`、Git 提交／活动查询、GitHub PR／Issue 查询、Task 查询、Source 覆盖查询；每个工具有明确 JSON Schema、分页／时间范围与结果上限。
- [ ] 工具在服务端强制当前 GLOBAL／PROJECT 范围、Project AI 开关与未归档身份；关闭、范围外或不存在的 Project 返回稳定拒绝，不返回名称、计数或数据。
- [ ] 无 Shell、SQL 透传、任意 URL、文件读取、Git 命令、GitHub API、刷新或写工具。模型给出的文本即使包含 Prompt Injection，也不能改变白名单、参数校验或放行范围。
- [ ] 成功返回携带稳定内部 ID、类型、允许字段、`occurred_at`／`collected_at`、回填标记、相关来源／新鲜度／覆盖；未知发生时间保持空值。失败与“成功但没有条目”可区分，并提供足够信息让上层显示缺口。
- [ ] Task 默认排除逻辑删除项并遵循 TaskLink 的不可用语义；超限结果明确标记 truncated／next 参数，不能无提示地省掉数据。Task 描述等短文本只返回允许字段。
- [ ] 契约测试与临时数据库集成测试覆盖关闭 Project、跨 Project 猜 ID、时间过滤、空结果、查询失败、逻辑删除 Task、畸形参数、超大输出、注入文本不升级为指令。

## 不在本工单范围

- 真实模型调用、对话／作业管理、引用展示、文件／Diff 读取或任何写入工具。

## 依据

- [V2 技术设计 · 只读工具](../../../DevDesk_Documentation/ai/V2_ARCHITECTURE.md)
- [ADR-0029](../../../DevDesk_Documentation/adr/0029-evidence-grounded-read-only-ai.md)
