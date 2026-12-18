---
id: 1
title: Tauri 桌面壳、SQLite 初始化与重启持久化
milestone: M0
type: AFK
label: ready-for-agent
status: done
blocked_by: []
started_at: 2026-12-18T17:57:21.049Z
completed_at: 2026-12-18T18:36:33.738Z
---

# 0001 — Tauri 桌面壳、SQLite 初始化与重启持久化

## What to build

一个可启动的 Windows Tauri 2 桌面应用：前端使用 React + TypeScript，后端使用 Rust + SQLx + SQLite。首次启动在 Tauri 应用数据目录初始化数据库并执行 Migration；应用能通过 Tauri IPC 读取实际数据库位置／Migration 状态并显示最小健康页，输入可持久化数据后关闭并重新打开仍存在。配置启用外键与 WAL；数据库路径不硬编码。建立最基本的测试与格式／构建检查。

## Acceptance criteria

- [x] 全新环境首次启动自动创建应用数据目录中的 SQLite 数据库并成功执行 Migration，数据库版本被记录。
- [x] 外键与 WAL 配置生效；数据库不在硬编码绝对路径或项目源码目录中。
- [x] 刷新页面或完全退出后重新启动，应用与已保存的验证数据仍存在。
- [x] UI 不直接访问数据库；数据经 Tauri IPC → Application → Repository → SQLite。
- [x] 最小健康页显示真实数据库路径／健康／Migration 版本，不展示占位业务统计或虚假数据。
- [x] 未配置任何外部来源时，窗口能正常启动且不崩溃；日志不泄露凭据或原始对话。
- [x] 本地开发、测试、格式化和构建命令可重复执行，并有 Migration／重启持久化自动化测试。
- [x] 本工单不实现业务模块、通知、外部来源采集或后续里程碑能力。

## Blocked by

None - can start immediately.

## 依据

- [PRD P0](../DevDesk_Documentation/product/PRD.md#8-验收标准)
- [架构：存储与分层](../DevDesk_Documentation/architecture/ARCHITECTURE.md)
- [ADR-0001](../DevDesk_Documentation/adr/0001-use-tauri-2.md), [ADR-0002](../DevDesk_Documentation/adr/0002-use-sqlite.md)
