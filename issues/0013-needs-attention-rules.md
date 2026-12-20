---
id: 13
title: Needs Attention 两类确定规则
milestone: M1
type: AFK
label: ready-for-agent
status: done
blocked_by: [7, 11, 12]
started_at: 2026-12-20T03:50:06.594Z
completed_at: 2026-12-20T04:01:04.361Z
---

# 0013 — Needs Attention 两类确定规则

## What to build

Dashboard 上一个被动的 Needs Attention 列表，精确实现两类可证明事项：已启用 Source 的异常／部分同步／TTL 过期，以及超过本机截止日期的活跃 Task。每项带来源、原因、时间，条件解除即消失；不做通知或自动动作。

## Acceptance criteria

- [x] Source 类只包含已启用 Source 的 `PERMISSION_DENIED`、`UNSUPPORTED`、`ERROR`、`UNAVAILABLE`，最近同步部分完成，或数据 `STALE`；`UNKNOWN`、TTL 内 FRESH、仅一次请求失败未证实不可达不触发源警报。
- [x] 已停用 Source 不产生任何 Needs Attention；停用／解决原因后对应条目从结果消失，恢复后可重新出现，不依赖持久化通知实体。
- [x] Task 类仅包含：未逻辑删除、状态不是 DONE 或 CANCELLED，且本机 `due_date` 早于本机今天的 Task；due_date 为空、今天到期或未来到期不算逾期。
- [x] 逾期判定纯用本机日历日期，不用 UTC 时间戳换算；测试今天边界、跨日、时区变化、删除／恢复、取消／完成与清空日期。
- [x] 每项呈现来源／涉及 Project 或 Task、可理解原因及时间；同一事实不重复刷多条，原始来源可追溯。
- [x] 此工单不做 AI 推断、PR 优先级评分、待处理积压预测、临近截止提醒、任意逾期通知、系统通知或后台推送。
- [x] 预留通用接入点让后续 Agent／GitHub Source 自动遵守同一规则；不写 Provider 特判。

## Blocked by

- [0007](0007-task-priority-and-due-date.md)
- [0011](0011-source-health-sync-freshness.md)
- [0012](0012-overview-real-data.md)

## 依据

- [PRD Needs Attention](../DevDesk_Documentation/product/PRD.md), [ADR-0009](../DevDesk_Documentation/adr/0009-separate-health-sync-freshness.md), [ADR-0020](../DevDesk_Documentation/adr/0020-task-due-date-is-calendar-date.md)
