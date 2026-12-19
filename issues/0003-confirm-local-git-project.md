---
id: 3
title: 确认本地 Git 工作副本为 Project
milestone: M1
type: AFK
label: ready-for-agent
status: done
blocked_by: [1, 37]
started_at: 2026-12-19T03:25:36.732Z
completed_at: 2026-12-19T04:05:52.724Z
---

# 0003 — 确认本地 Git 工作副本为 Project

## What to build

用户指定一个本地扫描目录，DevDesk 只读发现其中的 Git 工作副本并提出 Candidate Project。用户确认后才成为 Project；项目列表与详情显示规范化工作副本根、当前分支、工作区状态、观察到的时间与 remote 信息。相同 remote 只提出合并建议，不静默合并；重复扫描不重复创建 Project／Path。首次发现只建立基线，不生成 ActivityEvent。Git 读取采用最小副作用的只读方式，不改变源码、暂存区、引用、分支或远端。

## Acceptance criteria

- [x] 用户能通过界面指定目录、触发扫描、看到候选；确认前候选不是已确认 Project，不能悄悄进入正式列表。
- [x] 每个候选只来自一个实际发现的本地工作副本；两个相同 remote 的副本仍是两个候选，最多显示合并建议。
- [x] Git 来源的 ProjectPath 是规范化工作树顶层，不是 monorepo 子目录；对同一工作副本重复扫描不新增记录。
- [x] 详情显示真实分支、工作区状态、最近提交摘要和读到的 remote；不可读取时说明原因，不编造值。
- [x] 扫描前后可验证 Git 语义状态未变化；已知的允许工具缓存副作用与避免方式有记录和测试。
- [x] 扫描失败不删除已有 Project／历史；首次确认不产生伪造的“刚发现／刚提交”活动。
- [x] 本工单不实现跨 Project 共享根、worktree 纠正、远程同步、Agent 或 GitHub 采集。

## Blocked by

- [0001](0001-desktop-walking-skeleton.md)

## 依据

- [PRD Projects 与 P1](../DevDesk_Documentation/product/PRD.md)
- [ADR-0004](../DevDesk_Documentation/adr/0004-read-only-collection.md), [ADR-0010](../DevDesk_Documentation/adr/0010-semantic-read-only.md), [ADR-0012](../DevDesk_Documentation/adr/0012-project-as-user-curated-workstream.md)
