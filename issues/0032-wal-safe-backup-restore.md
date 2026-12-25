---
id: 32
title: WAL 安全的备份、校验与恢复
milestone: M4
type: AFK
label: ready-for-agent
status: done
blocked_by: [31]
started_at: 2026-12-25T15:04:12.725Z
completed_at: 2026-12-25T15:32:49.258Z
---

# 0032 — WAL 安全的备份、校验与恢复

## What to build

为用户提供本地数据库备份、完整性校验与恢复的端到端能力，正确包含 SQLite WAL 中已经提交但尚未 checkpoint 的数据。备份与恢复在桌面应用内有明确入口、进度、错误和确认；它服务故障恢复，不是清理数据的功能。

## Acceptance criteria

- [x] 手工备份使用 SQLite Online Backup API 或等价的一致性机制，覆盖主库与 WAL 中已提交内容；在活跃 WAL 写入时创建的备份经过校验并在隔离实例恢复出相同数据。
- [x] 备份先被完整写入并做 SQLite 完整性校验，成功后才向用户报告可用；不完整的临时产出不被标成可恢复备份。
- [x] 恢复是明确且可确认的操作，说明会以备份替换当前本地数据，并安全协调现有连接／WAL 与重启；恢复失败不破坏当前库，成功后可查询到备份时数据与 Migration 版本。
- [x] 损坏、非本应用／不兼容备份被拒绝并给出可理解原因，不用部分文件覆盖当前数据库；不自动上传到云或记录敏感数据。
- [x] V1 不自动按期限删除旧备份或历史；备份文件可由用户明确管理，没有自动清理或清空历史入口。
- [x] UI 提供备份目的地／最后结果／校验信息与恢复入口；诊断只报告体积或异常，不把存储体积直接视作健康故障。
- [x] 自动测试使用临时数据库覆盖 WAL 活跃时备份、校验失败、恢复成功／失败、WAL 残留及重启后数据；日志不泄露数据库路径敏感内容。

## Blocked by

- [0031](0031-task-link-github-objects.md)

## 依据

- [PRD 数据与隐私要求](../DevDesk_Documentation/product/PRD.md), [DATA_MODEL 生命周期](../DevDesk_Documentation/architecture/DATA_MODEL.md)
- [架构 SQLite 配置](../DevDesk_Documentation/architecture/ARCHITECTURE.md)
