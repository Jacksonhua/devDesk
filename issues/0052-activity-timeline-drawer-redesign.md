---
id: 52
title: "Activity：时间线与只读详情抽屉重构"
milestone: M1
type: AFK
label: ready-for-agent
status: done
blocked_by: []
started_at: 2026-12-21T15:37:03.739Z
completed_at: 2026-12-21T16:05:41.064Z
---

# 0052 — Activity：时间线与只读详情抽屉重构

## What to build

按已确认的 Graphite Ledger Activity 概念稿实施：保留 Activity 标题、短中文描述、刷新及现有时间范围与 occurredAt/collectedAt 语义；把逐事件大卡片改为按日期分组的平面时间线，增加展示层搜索/事件类型/项目筛选，点击记录打开右侧只读详情抽屉保留完整元数据与原始事件信息。不修改数据库、API/IPC、Rust、采集或时间真实性逻辑，复用统一 tokens、主题切换与抽屉交互习惯。

## Acceptance criteria

- [x] Activity 头部与紧凑工具栏：保留标题、短中文描述、刷新、今天/昨天/本周/自定义范围，新增展示层搜索、事件类型、项目筛选且沿用现有范围/排序逻辑。
- [x] 时间线改为按本地日期分组的平面台账行，展示来源图标、标题、关键变化、项目与发生时间；不显示 UUID、完整 OID、原始 eventType/timeSource 等重复技术元数据。
- [x] 未知发生时间始终独立分区、只显示检测时间且不计入范围；回填/历史发生时间按真实 occurredAt 归组；每种来源与已知/未知 TASK、Git、GitHub 类型都有诚实图标/描述与 fallback。
- [x] 点击任意活动打开右侧只读详情抽屉，保留事件类型、来源、项目、发生与记录/确认时间、timeSource、Source Object ID、Event ID、dedupeKey、原始标题/描述/payload；含遮罩、关闭按钮、Escape、焦点进入/恢复与 Tab trap。
- [x] 共用 Graphite/Daylight 语义 tokens 与主题切换，减少大卡片、重阴影、重复说明；宽度适配（宽屏/窄屏）无横向溢出。
- [x] 不修改数据库结构、API/IPC、Rust、采集、事件真实性判定或时间语义；不删除原始事件信息，不使用 Mock 数据生产页面。
- [x] 更新/保留有意义的旧测试，新增筛选与抽屉交互测试，全量前端测试与构建通过，并用真实运行截图验证。

## Blocked by

None - can start immediately.
