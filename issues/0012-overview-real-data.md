---
id: 12
title: Overview 使用真实 Project、Task 与 Activity
milestone: M1
type: AFK
label: ready-for-agent
status: done
blocked_by: [6, 9, 10]
started_at: 2026-12-19T15:09:52.927Z
completed_at: 2026-12-19T15:37:44.399Z
---

# 0012 — Overview 使用真实 Project、Task 与 Activity

## What to build

Dashboard／Overview 作为信息入口，从真实本地数据汇总：需要处理的事项优先、最近变化、个人 Task 与少量有意义概览。首版使用已存在的 Project、Git 提交活动、Task 和时间线；Agent／GitHub 区域在来源未接入时如实说明未连接或暂无数据，不显示假统计。之后接入的新来源应复用同一展示，而不是另建平行 Overview。

## Acceptance criteria

- [x] 最近项目来自真实已确认 Project 与其活动证据；不把失联、归档或仅候选对象伪装为活跃已确认项目。
- [x] 今日 Task 与状态分布来自事实源，逻辑删除 Task 不被计入；无 Task／无活动时有可行动的空状态。
- [x] 最近活动来自 0009／0010 的真实时间线，保留发生／检测区分，不把旧回填显示成刚刚发生，也不重复计数。
- [x] 未接入 Agent／GitHub 时显示诚实的未连接／空状态，不创建假 Session、假 PR、假 Needs Attention 或占位指标。
- [x] 后续 Task／活动变更和手动同步会反映到 Overview；界面 Loading／Error 不覆盖已有真实数据成误导性默认值。
- [x] 信息密度克制，优先待关注与最近变化，不堆砌无意义统计卡；Needs Attention 容器留给 0013 接入。
- [x] 查询经 Application Service／Repository，不让 React 直读 SQLite；对排序和聚合有测试。

## Blocked by

- [0006](0006-task-kanban-slice.md)
- [0009](0009-task-activity-timeline.md)
- [0010](0010-git-commit-history-events.md)

## 依据

- [PRD Dashboard 与 P4](../DevDesk_Documentation/product/PRD.md), [UI Dashboard](../DevDesk_Documentation/design/UI_UX_SPEC.md)
