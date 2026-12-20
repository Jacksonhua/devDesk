---
id: 39
title: "Overview V2：优化为简洁实用的开发者工作台"
milestone: M1
type: AFK
label: ready-for-agent
status: done
blocked_by: []
started_at: 2026-12-20T06:40:48.453Z
completed_at: 2026-12-20T07:05:37.969Z
---

# 0039 — Overview V2：优化为简洁实用的开发者工作台

## What to build

仅优化 Overview 页面。保留 Header、横向 Needs Attention、左右双栏、Today's Tasks、Agent Sessions、Recent Work 与底部来源状态；不修改数据库、API/IPC、数据采集、既有过滤排序规则或产品定位。复用真实数据，将项目做为核心、活动按日期分组、今日任务精简为最多 3 条，并压缩无关注事项和无 Agent 数据时的占用。

## Acceptance criteria

- [x] My Projects 以项目名为视觉重点，展示 Git 分支、工作区状态、最近提交摘要、最近活动时间和详情跳转，最多 5 项。
- [x] Recent Work 展示真实 Git、Task、GitHub、Agent 动态，按本地日期分组，组内按事件时间倒序，区分发生与检测时间，去重且不生成虚假事件。
- [x] Today's Tasks 展示今日数量、未完成任务、状态与截止时间，最多 3 条，保留 Tasks／Kanban 入口，移除首页完整状态分布统计。
- [x] Agent Sessions 无数据时使用紧凑空状态并保留 Agents 入口；Needs Attention 无事项时压缩为简洁状态，有事项时可进入对应详情。
- [x] 统一卡片内边距、减少边框嵌套和重复说明，保持暗色主题与桌面窗口缩放适配。
- [x] 仅使用真实数据，不修改数据库结构、API/IPC、采集逻辑或非 Overview 页面。
- [x] 真实运行截取桌面与缩窄窗口画面，受影响前端测试及构建通过。

## Blocked by

None - can start immediately.
