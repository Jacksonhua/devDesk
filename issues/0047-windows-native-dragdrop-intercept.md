---
id: 47
title: "修复 Windows 原生拖放处理拦截 Tasks HTML5 拖拽"
milestone: M1
type: HITL
label: ready-for-human
status: done
blocked_by: []
started_at: 2026-12-21T14:34:40.508Z
completed_at: 2026-12-21T14:52:00.898Z
---

# 0047 — 修复 Windows 原生拖放处理拦截 Tasks HTML5 拖拽

## What to build

真实鼠标在 Windows 预览窗口内仍无法拖动 Tasks 卡片。根因已从 Tauri 2.13 的配置 schema 确认：窗口默认 dragDropEnabled=true 会替换 WebView2 拖放处理器，Windows 上必须设为 false 才允许前端 HTML5 drag/drop；CDP 注入的拖拽绕过该原生层，导致此前验证假阳性。将 apps/desktop/src-tauri/tauri.conf.json 主窗口设为 dragDropEnabled=false（已核对源码未使用 Tauri DragDropEvent / 原生文件拖放入口），并在 installer_config Rust 测试中锁定该配置；重开重建的预览窗口验证任务可在真实桌面上拖拽。不改 API/IPC/DB/业务逻辑。

## Acceptance criteria

- [x] Tauri 主窗口配置 `dragDropEnabled: false`，以解除 Windows 上 WebView2 原生拖放处理器对前端 HTML5 drag/drop 的拦截；确认没有既有 Tauri 文件拖放功能依赖被移除。
- [x] 在 Rust installer_config 测试中新增断言：主窗口存在且 `dragDropEnabled === false`，防止配置回归；该测试直接在受影响环境通过。
- [x] 重现预览构建并打开真实 Tauri 窗口后，Tasks 的卡片在物理拖拽场景不再被原生层拦截（由用户实际拖动确认）；已有空白区、列间、同列、失败回滚与键盘状态变更语义不变。
- [x] 运行受影响测试/配置测试与前端构建，工作区干净；只改 Tauri 窗口配置与测试/说明，不替换已安装客户端、不改 API/IPC/数据库。

## Blocked by

None - can start immediately.
