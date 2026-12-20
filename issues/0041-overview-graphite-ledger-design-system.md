---
id: 41
title: "Overview Graphite Ledger：设计系统与视觉重构"
milestone: M1
type: AFK
label: ready-for-agent
status: done
blocked_by: []
started_at: 2026-12-20T15:04:03.424Z
completed_at: 2026-12-20T15:23:04.370Z
---

# 0041 — Overview Graphite Ledger：设计系统与视觉重构

## What to build

按已确认的 Graphite Ledger 概念稿与 Design System 方案实施 Overview 视觉重构。建立 Graphite/Slate/Indigo/Sage/Amber tokens 与 ProjectItem、TaskItem、ActivityItem、StatusIndicator、SectionHeader、EmptyState、SourceStatus 展示组件；保留真实数据读取、过滤、排序、刷新与错误语义，不修改数据库、API/IPC、Rust 或采集逻辑。

## Acceptance criteria

- [x] 建立统一 Design Tokens（Graphite/Slate 色彩、字体、间距、圆角），取消纯黑画布并收敛状态色。
- [x] 建立并复用 SectionHeader、StatusIndicator、ProjectItem、TaskItem、ActivityItem、EmptyState、SourceStatus 展示组件。
- [x] Overview 采用确认稿布局：顶部日期欢迎语与刷新、紧凑 Needs Attention、左侧我的项目、右侧今日任务与紧凑 AI Coding、底部单行账本式最近动态与数据源状态。
- [x] My Projects 每条保留项目名、分支与工作区状态、最近提交摘要和详情入口，字号与行距按确认稿放松并保持最多 5 项。
- [x] 保留今日最多 3 条未完成任务、真实日期分组/倒序/去重/发生与检测区分、回填与未知时间、无提醒紧凑态、无 Agent 紧凑态及全部现有入口。
- [x] 不修改数据库、API/IPC、Rust、采集逻辑或其他页面业务逻辑；继续只使用真实只读数据和既有错误/重试语义。
- [x] 受影响前端测试、全量前端测试与构建通过，并截取真实桌面与缩窄窗口运行截图。

## Blocked by

None - can start immediately.
