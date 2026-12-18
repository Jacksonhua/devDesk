# ADR-0006：Agent 使用独立 Adapter

- **状态：** Accepted
- **日期：** 2026-12-18

## 背景与决策

不同 Agent 使用独立 Adapter，输出统一会话元数据模型；每个 Adapter 独立检测、解析和报告状态。
