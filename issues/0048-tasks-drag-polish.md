---
id: 48
title: "优化 Tasks 拖拽手感：完整卡片拖影与边缘自动横滚"
milestone: M1
type: AFK
label: ready-for-agent
status: done
blocked_by: []
started_at: 2026-12-21T14:52:14.891Z
completed_at: 2026-12-21T14:59:17.597Z
---

# 0048 — 优化 Tasks 拖拽手感：完整卡片拖影与边缘自动横滚

## What to build

优化 Tasks 看板拖拽手感（0047 已确认真实拖动可用）：(1) 拖拽时用整张任务卡作为 drag image，并按按下点计算偏移，替换当前从透明覆盖按钮产生的近乎空的默认拖影；(2) 指针靠近看板可视区左右边缘时自动横向滚动，便于在 1440/1008/760 宽度到达屏外状态列，到边界停止；(3) 给目标列高亮增加克制的 120ms 过渡并保留 reduced-motion；(4) 用测试覆盖自定义拖影参数与边缘滚动辅助函数，重建预览验证。不改任何数据/API/DB/状态语义，不替换已安装客户端。

## Acceptance criteria

- [x] 拖拽开始调用 setDragImage，以整张 .task-card 为拖影，按拖拽起始坐标计算偏移；保留 text/plain 数据与现有拖拽语义，jsdom 下安全降级。
- [x] 指针距看板滚动视口左右边缘 56px 内时按方向自动横向滚动（按距离加速或固定步长均可），滚动量被夹在 0..scrollWidth-clientWidth，看板无溢出时 no-op；离开边缘或拖拽结束不继续滚动。
- [x] 目标列高亮过渡 120ms 且不影响 reduced-motion；已有整卡拖拽、列间/空白落点、失败不乐观移动、键盘/触屏抽屉替代路径不回归。
- [x] 运行聚焦测试、TypeScript、构建与隔离/预览实机检查；保留 dragDropEnabled=false，未替换安装版，未改数据库/API/IPC。

## Blocked by

None - can start immediately.
