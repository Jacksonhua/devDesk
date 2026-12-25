---
id: 68
title: "页面进入自动刷新：15 分钟内已有数据直接复用"
milestone: M4
type: AFK
label: ready-for-agent
status: done
blocked_by: []
started_at: 2026-12-25T15:51:24.296Z
completed_at: 2026-12-25T15:58:55.216Z
---

# 0068 — 页面进入自动刷新：15 分钟内已有数据直接复用

## What to build

用户反馈进入页面时即使数据还新也会重新刷新获取，等待和开销明显。当前 AutoRefreshProvider 在每次实际路由进入（含冷启动第一个可刷新路由）调用 refreshDataForScope，按 Source 的 refreshIntervalMs（Git／四个 Agent 为 5 分钟）判断，所以 5–15 分钟内的数据仍会在进入页面时重新 refreshSource / syncGithubRepos / syncGithubPullRequests / syncGithubIssues；ProjectDetailPage 每次进入也都无条件 refreshProject。

目标：新增“页面进入复用窗口 = 15 分钟”。进入页面时，只有相关 Source 当前所有 scope 的最早成功确认（lastConfirmedAt；没有 scope 时退回 lastSuccessAt）距今不足 15 分钟、且最近一次同步不是失败／部分完成，才跳过该 Source 的获取与 GitHub 同步；没有任何确认、任一当前 scope 未确认、年龄 ≥15 分钟或最近同步 FAILED/PARTIAL 时仍按现有规则刷新（失败重试不丢）。被跳过时冷启动门控不得等待刷新，只做必要的本地读取后立即放行页面；useAfterAutoRefresh 的既有静默重读不变。Project 详情进入的自动本地观察同理：所有 ProjectPath 的 lastVerifiedAt 均在 15 分钟内时跳过该次 refreshProject，否则照旧一次；手动「刷新观察」永远执行。

只改前端刷新调度与相关测试、文档：不改 Source 的 refreshIntervalMs／TTL 默认值、不动后端命令／schema／migration、不改变外部只读边界。背景 10 分钟定时刷新、窗口重新可见、手动刷新按钮沿用既有到期规则（按 Source 周期，失败仍重试），不应用 15 分钟页面进入窗口。不新增缓存持久化、来源设置项或页面数据缓存层。

## Acceptance criteria

- [x] 进入页面（路由进入，含冷启动首个可刷新路由）时，相关 Source 的当前数据全部成功确认不足 15 分钟且最近同步成功时，不调用 refreshSource / syncGithubRepos / syncGithubPullRequests / syncGithubIssues（agents、github-*、all 三个 scope 均覆盖）；页面不被刷新门控阻塞。
- [x] 缺少确认、任一当前 scope 未确认、最老成功确认年龄 ≥15 分钟（边界：14:59.999 跳过、15:00 刷新）或 latestSync 为 FAILED/PARTIAL 时，进入页面仍按既有规则刷新该 Source。
- [x] 15 分钟窗口只用于页面进入：10 分钟定时器、visibilitychange 回到窗口与手动刷新仍按原 Source refreshIntervalMs／无条件规则工作，行为不回退；TTL、refreshIntervalMs、Source 默认值与后端契约不变。
- [x] Project 详情进入页：所有 ProjectPath 的 lastVerifiedAt 都在 15 分钟以内时跳过自动 refreshProject；任一缺失或过旧时仍自动观察一次；手动「刷新观察」及失败重试不变；既有自动观察加载、竞态保护与错误展示不回退。
- [x] 新增聚焦前端回归测试覆盖 15 分钟边界、scope 过滤、最近同步失败不顺延复用、冷启动门控立即放行与仍需等待、定时器仍按周期刷新、Project 详情跳过与过期仍刷新；直接受影响的既有 autoRefresh／startupRefresh／Projects 等测试通过。
- [x] 文档记录页面进入复用窗口的判定、边界与不适用范围；`pnpm --dir apps/desktop build`、前端全量测试与 `cargo fmt --all -- --check`（如无 Rust 改动可注明）通过，并如实列出验证结果。

## Blocked by

None - can start immediately.
