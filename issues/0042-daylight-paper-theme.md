---
id: 42
title: "Daylight Paper：可切换的暖色浅色主题"
milestone: M1
type: AFK
label: ready-for-agent
status: done
blocked_by: []
started_at: 2026-12-20T15:33:53.083Z
completed_at: 2026-12-20T15:46:20.321Z
---

# 0042 — Daylight Paper：可切换的暖色浅色主题

## What to build

参考用户提供的暖米色/柔白/深蓝灰/低饱和蓝参考色，新增可持久化的 Daylight 浅色主题，并与现有 Graphite 暗色主题切换。主题切换入口在所有页面可见；共享 tokens 与既有页面硬编码状态色迁移为可主题化语义 token，Overview 与共用应用壳在浅色下保持真实数据、可读对比与响应式布局，不改数据库、API/IPC、Rust 或采集逻辑。

## Acceptance criteria

- [x] 新增 Daylight 浅色主题 tokens：暖米色画布、柔白表面、深蓝灰文字、低饱和蓝主交互、暖琥珀提醒，保留可读对比度。
- [x] 在当前 Graphite 暗色主题与 Daylight 浅色主题间提供可发现的切换入口，支持所有页面与窄屏，主题选择可持久化并在重新打开后恢复。
- [x] Overview 的 Header、Attention、主工作台、Recently Activity、Source Footer 在浅色下层级、对比度、真实数据与响应式与暗色一致。
- [x] 共享应用壳、按钮、状态提示、表单、弹窗及其他页面的硬编码状态色改为可主题化 tokens，浅色下无残留暗色块或不可读文字。
- [x] 不修改数据库结构、API/IPC、Rust、采集逻辑或业务数据语义；保留所有现有入口与测试语义。
- [x] 新增主题切换与恢复测试、浅色 token/contrast 校验，受影响旧测试和前端全量测试通过。
- [x] 用真实运行截图验证 Daylight 浅色主题的 Overview 宽屏/窄屏、切换开关与暗色回归。

## Blocked by

None - can start immediately.
