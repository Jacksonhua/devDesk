---
id: 61
title: "加速启动与页面进入的来源刷新"
milestone: M1
type: AFK
label: ready-for-agent
status: done
blocked_by: []
started_at: 2026-12-25T11:43:11.204Z
completed_at: 2026-12-25T12:23:18.821Z
---

# 0061 — 加速启动与页面进入的来源刷新

## What to build

0060 之后，冷启动首帧前要等首轮来源刷新结束，但这一轮把所有来源串行刷新，本机实测一次约 5–6 秒（project_scanner、git、Claude Code、Codex、DeepSeek Harness、OpenCode、GitHub repos/PRs/issues 逐个 await）。每次进入页面/应用都能看到这段扫描等待，用户反馈太慢。

目标：在保持来源独立、失败隔离、数据正确与外部只读边界不变的前提下，让刷新明显变快：
- 前端 refreshDataForScope 把互不依赖的刷新并发执行；保留 project_scanner → git 与 GitHub repos → PRs → issues 这两条共享状态链路的顺序。
- 页面进入自动刷新只刷新过期的来源：freshness 仍为 FRESH 且最近同步成功的来源跳过重复扫描（手动刷新始终照常）。STALE/UNVERIFIED 或最近同步失败/部分完成仍刷新。
- 若并发需要，修正相关 SQLite 写事务的并发安全（如读取后写入的 deferred 事务改为 BEGIN IMMEDIATE），并加 Rust 并发刷新回归测试，确认不会 SQLITE_BUSY 或丢失覆盖/重复事件。

只改刷新调度与必要的持久化并发安全、测试与文档；不改 TTL 默认值、外部读取边界或页面展示语义。

## Acceptance criteria

- [x] refreshDataForScope 不再逐个 await 互不依赖的来源：独立来源并发刷新，project_scanner → git 与 GitHub repos → PRs → issues 两条共享写入链路保持顺序；本机实测冷启动首轮刷新等待从约 6 秒降到约 2 秒量级。
- [x] 自动刷新跳过 freshness 为 FRESH 且最近同步成功的来源，STALE/UNVERIFIED 或最近同步非成功的来源仍会刷新；手动刷新按钮始终照常执行。
- [x] 并发刷新下 SQLite 写入安全：相关事务不会因并发产生 SQLITE_BUSY/SQLITE_BUSY_SNAPSHOT 失败；新增 Rust 并发刷新测试证明多个来源同时刷新全部成功，覆盖与事件无丢失/重复。
- [x] 单个来源或 GitHub 同步失败仍被隔离，不取消其他来源的刷新，失败真实记录到各自 Source。
- [x] 0060 的冷启动门控、/→/overview 重定向、/tasks 不等待、失败释放门控、StrictMode/可见性/10 分钟刷新与后续路由静默刷新行为不回退。
- [x] 受影响的 Rust 测试、前端聚焦测试、前端全量测试与 `pnpm --dir apps/desktop build` 通过。
- [x] 更新 docs/design/overview-refresh-and-ui-fixes-2026-12-25.md（及必要设计说明）记录并发的刷新调度与 FRESH 跳过规则。

## Blocked by

None - can start immediately.
