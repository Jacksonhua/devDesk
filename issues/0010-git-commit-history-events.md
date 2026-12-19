---
id: 10
title: Git 提交回填与新提交活动
milestone: M1
type: AFK
label: ready-for-agent
status: done
blocked_by: [3, 9]
started_at: 2026-12-19T11:54:39.811Z
completed_at: 2026-12-19T13:52:14.500Z
---

# 0010 — Git 提交回填与新提交活动

## What to build

从只读本地 Git 提交记录产生有证据的 `GIT_COMMIT_CREATED` 活动，并进入已有 Activity 时间线。首次为仓库导入提交历史时，只回填有限的最近窗口，明确标成 Historical Backfill；发生时间用 commit 的 committer 时间，而不是 author 时间。后续同步能识别有证据的新出现提交，不重复旧事件。

## Acceptance criteria

- [x] 首次成功采集某仓库提交历史时只回填有界窗口／条数内的可达提交；限制为明确的内部声明值，不无界导入全部历史。
- [x] 回填的 `occurred_at` 是 committer 时间，`collected_at` 是首次导入时间；在数据与界面中标记历史回填，旧提交不显示为“刚刚发生”。
- [x] author 时间较新／较旧、committer 时间不同、时区偏移的 fixture 都按 committer 时间解释；不凭 author 时间猜测提交何时进入仓库。
- [x] 后续重复扫描幂等，不重复事件；能记录新观察到的真实提交；成功但无新提交只推进确认信息，不产生活动。
- [x] 时间线可显示这些提交，按发生日期分桶并说明历史证据；未知时间规则仍适用，未来分支／工作区变化不在此工单配额。
- [x] 失败或中断的写入回滚批次且不推进游标；后续重试不丢不重；不修改源码、暂存、引用、分支或远端。
- [x] 解析器、窗口边界、committer／author 差异、回填标记、幂等与中断测试完整；数据来自合成 Git 仓库。

## Blocked by

- [0003](0003-confirm-local-git-project.md)
- [0009](0009-task-activity-timeline.md)

## 依据

- [ADR-0021](../DevDesk_Documentation/adr/0021-git-history-backfill-uses-committer-time.md), [ADR-0008](../DevDesk_Documentation/adr/0008-evidence-backed-activity.md)
- [Collector 采集与失败规则](../DevDesk_Documentation/architecture/COLLECTOR_SPEC.md)
