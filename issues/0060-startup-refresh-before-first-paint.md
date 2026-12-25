---
id: 60
title: "冷启动首页等待首轮刷新完成后再显示，避免闪现过期提醒"
milestone: M1
type: AFK
label: ready-for-agent
status: done
blocked_by: []
started_at: 2026-12-25T11:27:04.953Z
completed_at: 2026-12-25T11:34:18.266Z
---

# 0060 — 冷启动首页等待首轮刷新完成后再显示，避免闪现过期提醒

## What to build

用户在刚打开 DevDesk 时，首页 Overview 会先显示上一次会话留下的过期来源状态（例如“数据已过期「Claude Code」”“数据已过期「Codex」”，最近成功确认时间还是上一次打开的时间），随后自动刷新完成才跳成最新状态。

根因：StartupGate 放行后 OverviewPage 立即挂载并 loadOverview()，在 AutoRefreshProvider 的首轮 refreshDataForScope 完成前读取并渲染了旧数据；首轮刷新结束只递增 revision 触发一次静默重读。

期望：冷启动（含 `/` → `/overview` 重定向和已知深链接）进入需要刷新的页面时，等待该路由的首轮自动刷新结束（成功或失败）后再首次挂载/读取页面，首次呈现就是刷新后的结果。刷新期间显示明确的加载状态，不能显示旧数据的 Needs Attention。`/tasks` 等无刷新范围页面不被阻塞；完成首轮启动刷新之后的页面切换保持现有静默刷新行为。只改前端（autoRefresh、相关测试与文档），不改后端契约、TTL、刷新范围与外部只读边界。

## Acceptance criteria

- [x] 冷启动（含 `/` → `/overview` 重定向与已知深链接）进入需要刷新的页面时，首轮刷新完成或失败之前不挂载页面、不读取也不渲染旧数据（如基于旧 listSources 的“数据已过期「Claude Code」”条目），显示明确的首次刷新加载状态。
- [x] 首轮刷新完成后页面才首次挂载并读取数据，首次显示即刷新后的状态，不再出现“先渲染旧 STALE 再跳成新状态”的闪变。
- [x] 不在刷新范围的页面（如 `/tasks`）不被等待；完成首轮启动刷新后的后续路由切换保持现有静默刷新与 useAfterAutoRefresh 行为。
- [x] 首轮刷新失败（含 listSources 读取失败或单个 refreshSource 失败）会结束等待并显示真实数据/错误状态，不无限停留在加载态；单个来源失败不阻塞其它来源。
- [x] 自动刷新 10 分钟计时、窗口重新可见时刷新、StrictMode 不重复刷新、手动刷新等既有行为不回退。
- [x] 新增回归测试覆盖冷启动等待顺序、重定向/深链接、无刷新范围页面、失败结束等待；直接受影响的既有测试通过，`pnpm --dir apps/desktop build` 通过。
- [x] 更新 docs/design/overview-refresh-and-ui-fixes-2026-12-25.md（及必要设计说明）记录冷启动首轮刷新等待行为。

## Blocked by

None - can start immediately.
