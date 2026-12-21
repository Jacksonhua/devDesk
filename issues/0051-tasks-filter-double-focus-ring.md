---
id: 51
title: "修复 Tasks 筛选下拉双重焦点框"
milestone: M1
type: AFK
label: ready-for-agent
status: done
blocked_by: []
started_at: 2026-12-21T15:25:16.040Z
completed_at: 2026-12-21T15:28:14.790Z
---

# 0051 — 修复 Tasks 筛选下拉双重焦点框

## What to build

反馈：Tasks 选择下拉后框有问题。当前预览真实点击优先级筛选复现：外层 .task-filter:focus-within 与内部原生 select:focus-visible 同时绘制 2px accent outline，导致选择下拉时框出现双层/过厚焦点环。修复：保留外层筛选框作为唯一的圆角焦点环，抑制 .tasks-index-page .task-filter select:focus-visible 的第二层 outline；下拉本身、过滤逻辑和键盘可访问性不变。加 CSS 回归断言并在真实预览重新截图验证。

## Acceptance criteria

- [x] 复现并确认根因：Tasks 筛选下拉获得焦点时外层筛选框与内部 select 同时有 outline，出现双重焦点框。
- [x] 保留 .task-filter:focus-within 的外层单层圆角焦点环，并移除内部 select 的 focus-visible outline；不隐藏筛选控件、不改变下拉/键盘焦点可见性。
- [x] 添加回归测试锁定单层焦点环；运行 Tasks 聚焦测试、TypeScript、构建。
- [x] 重建并重开预览，真实 WebView2 用鼠标点击优先级/项目筛选确认只有单层焦点框且界面正常；不改 API/IPC/数据库，不替换安装版。

## Blocked by

None - can start immediately.
