---
id: 33
title: 跨来源故障、升级与恢复演练
milestone: M4
type: AFK
label: ready-for-agent
status: done
blocked_by: [31]
started_at: 2026-12-25T15:47:30.271Z
completed_at: 2026-12-25T16:12:04.939Z
---

# 0033 — 跨来源故障、升级与恢复演练

## What to build

在真实 Project／Git／Task／Agent／GitHub 全链路已可用后，做系统级故障与升级演练，找并修复跨切片缺陷。重点不是重复单测，而是多个来源同时存在时的隔离、失败回滚、部分覆盖、历史保留与恢复，形成可检查的 V1 质量证据。

## Acceptance criteria

- [x] 演练覆盖来源缺失、权限拒绝、损坏单条记录、版本／格式不支持、网络 5xx、429 限流、401／403 授权失效与刷新失败；一个来源故障不阻塞其他来源，不崩 UI。
- [x] Git／GitHub 分页或批次中途失败、应用关闭、数据库写失败时验证原子提交、游标仅成功后推进、部分覆盖正确；重试不丢不重。
- [x] 从上一 Migration 版本升级到当前版本保留已有数据并成功记录；不直接修改已发布 Migration。升级／恢复故障不留下不可启动或半升级数据库。
- [x] 用 0032 的 WAL 安全备份在隔离实例恢复，核对 Project、Task、AgentSession、GitHub 快照、ActivityEvent、链接与来源状态等已持久数据一致。
- [x] 验证成功的未变化扫描不生成事件、未发现不被当删除、历史导入不伪装实时、逻辑删除／合并／归档不丢关联历史；问题若源于代码应修复并加回归测试。
- [x] 保留演练记录：环境／脱敏 fixture、注入故障、预期、实际、缺陷／修复与复测结果；不含真实令牌、私密对话或完整敏感路径。
- [x] 结果应作为 0035 人工验收的证据输入；若发现需要产品新决定的问题，停止猜规则、回写未决事项，不自行扩大 V1 范围。

## Blocked by

- [0031](0031-task-link-github-objects.md)

## 依据

- [跨阶段质量门槛与 V1 完成定义](../DevDesk_Documentation/development/DEVELOPMENT_PLAN.md)
- [Collector 失败与测试要求](../DevDesk_Documentation/architecture/COLLECTOR_SPEC.md)
