---
id: 30
title: GitHub PR／Issue 语义时间活动
milestone: M3
type: AFK
label: ready-for-agent
status: done
blocked_by: [9, 28, 29]
started_at: 2026-12-19T13:05:34.051Z
completed_at: 2026-12-19T15:14:25.497Z
---

# 0030 — GitHub PR／Issue 语义时间活动

## What to build

将已同步 GitHub PR／Issue 的真实变化接入统一 Activity 时间线。只为证据支持的状态变化产生事件；只有与具体事件严格对应的来源时间才作为 `occurred_at`，通用 `updated_at` 仅作刷新参考。没有对应事件时间的快照差异标为“检测到”，不编造实际发生时间或中间过程。

## Acceptance criteria

- [x] 常见且证据明确的事件（如 PR 开启、合并，及经核实可用的 Issue 状态变化）按统一模型产生；不从未经证明的字段语义扩展事件。
- [x] `occurred_at` 只能取严格对应事件的来源语义时间，例如适用时的 `created_at`、`merged_at`；通用 `updated_at` 不作为任何状态变化的发生时间。
- [x] 两次同步间只观察到最终快照且无对应事件时间时，可记录被证明的最终状态变化但 `occurred_at` 为空；UI 用 `collected_at` 展示“检测到”，不放入已确认发生日期分桶。
- [x] 首次导入及初次发现历史对象只建快照基线，不生成伪“旧 PR 刚刚开启”活动；成功未变化同步不产生事件。
- [x] 多步变化仅见最终结果时不重建未证实的中间事件；来源明确事件历史若引入须保留逐条事件时间与精度，不能拿快照平均分摊。
- [x] 去重以来源对象／事件证据为准，重复同步不重复活动；失败批次不提交错误事件，历史不因不可访问而被删。
- [x] 时间线与后续 Overview 复用统一排序和发生／检测展示；测试覆盖 opened／merged、无时间差异、updated_at 干扰、首次导入与重复。

## Blocked by

- [0009](0009-task-activity-timeline.md)
- [0028](0028-github-pull-request-sync.md)
- [0029](0029-github-issue-sync.md)

## 依据

- [ADR-0008](../DevDesk_Documentation/adr/0008-evidence-backed-activity.md)
- [GitHub 集成 Activity 与错误处理](../DevDesk_Documentation/architecture/GITHUB_INTEGRATION.md)
