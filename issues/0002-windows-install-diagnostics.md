---
id: 2
title: Windows 可安装包与脱敏诊断日志
milestone: M0
type: AFK
label: ready-for-agent
status: done
blocked_by: [1]
started_at: 2026-12-19T02:16:16.658Z
completed_at: 2026-12-19T03:18:09.740Z
---

# 0002 — Windows 可安装包与脱敏诊断日志

## What to build

从干净的可重复构建产出可安装并启动的 Windows DevDesk 包；建立结构化日志、可读的启动失败界面与脱敏边界。安装／升级不得误清用户数据。诊断日志有定位所需上下文，但不含 Token、凭据、Agent 正文、工具输出、摘要或完整敏感路径。

## Acceptance criteria

- [x] 在干净 Windows 环境按文档完成构建、安装、启动；应用数据目录中的数据库被正确使用。
- [x] 卸载、重新安装与普通升级不导致应用写入错误位置，也不静默删除用户历史数据；数据保留／清理的未决政策不被临时实现。
- [x] 日志是结构化的，包含可定位的上下文与错误原因；测试证明凭据字段和 Agent 正文／工具输出不进入日志。
- [x] 数据库打开或 Migration 失败时显示可执行的恢复提示和可复制的脱敏诊断，不白屏、不吞错。
- [x] 启动失败不会伪造“初始化成功”或健康状态。
- [x] 相关构建／测试命令重复执行稳定；本工单不引入自动更新、云服务或分析上报。

## Blocked by

- [0001](0001-desktop-walking-skeleton.md)

## 依据

- [开发计划 Phase 0 验收](../DevDesk_Documentation/development/DEVELOPMENT_PLAN.md#2-phase-0工程初始化与基础设施)
- [ADR-0010](../DevDesk_Documentation/adr/0010-semantic-read-only.md), [ADR-0011](../DevDesk_Documentation/adr/0011-metadata-only-agent-collection.md)
