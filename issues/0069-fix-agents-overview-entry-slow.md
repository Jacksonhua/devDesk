---
id: 69
title: "修复 Agents／Overview 页面进入仍等待数秒：重复静默加载、Overview 刷新态卡住、listAgents 慢探针"
milestone: M4
type: AFK
label: ready-for-agent
status: done
blocked_by: []
started_at: 2026-12-26T01:09:38.043Z
completed_at: 2026-12-26T01:33:55.903Z
---

# 0069 — 修复 Agents／Overview 页面进入仍等待数秒：重复静默加载、Overview 刷新态卡住、listAgents 慢探针

## What to build

0068 上线后用户反馈每次进入 Agents 与 Overview 仍要等好几秒，页面看起来一直在刷新。真实运行数据与代码核对发现三个叠加原因：

1) AutoRefreshProvider 在页面进入时，即使命中 15 分钟复用窗口、refreshDataForScope 没有发起任何 refreshSource / syncGithub*，finally 里仍每次递增 revision，触发 useAfterAutoRefresh 的静默重读，把刚挂载页面的非静默首次加载作废并再做一遍（同一批 listAgents 等读取重复）。OverviewPage 的 loadOverview 在 requestId 被静默加载顶掉后提前 return，且 silent 加载不会 setRefreshing(false)，导致数据已到但“正在刷新…”与禁用按钮一直保留。

2) Overview 与 Agents（还有 Projects 等）都调用 listAgents()；后端 list_agents 为了给出“共享 Git common dir”的弱候选证据，会对每个未关联且未命中路径前缀的 session 的不同 cwd（当前真实 DB 22 个）以及项目根路径逐个 spawn `git rev-parse --git-common-dir`。实测 22 个 cwd 之和约 1.06s，且每轮 listAgents 都重新 spawn。

3) Agents 页 loadAgents() 调 getAgentOpenReadiness()，其中 CodexAdapter::for_current_user() 每次都执行 find_bundled_codex_executable() 的 `powershell.exe Get-AppxPackage -Name 'OpenAI.Codex'` 查询；本机实测每次 0.8–0.9s。Codex 刷新也用同一路径。

目标：在语义不变的前提下让这两页的页面进入不再等数秒：
- refreshDataForScope 返回本轮是否真正发起过刷新/同步；Provider 仅在本轮确实发起过获取时递增 revision。纯复用命中的页面进入不再触发静默重读。
- OverviewPage 在任意一次加载结果提交后都清除 refreshing（含 silent）；被更新请求顶掉的旧请求不会留下永久的“正在刷新…”/禁用刷新按钮。
- list_agents 的 git common dir 探测按去重路径有界并发执行（结果与缓存语义不变；失败/非 Git 仍为 None，弱候选规则不变）。
- Codex bundled 可执行文件查找结果做进程内缓存（带 TTL / 命中滑动续期），避免每次 getAgentOpenReadiness 与 Codex 刷新重复起 PowerShell；安装/升级 Codex 后仍可在合理时间内被发现。

只改前端刷新/加载竞态与这两个后端读取路径的性能；不改数据库 schema、refreshIntervalMs/TTL（5/15 分钟与 15/30 分钟）、外部只读边界、候选 Project 规则，不新增持久化缓存或设置项。

## Acceptance criteria

- [x] AutoRefreshProvider 在页面进入命中 15 分钟复用窗口、refreshDataForScope 未发起任何 fetch 时不递增 revision，也不再触发 useAfterAutoRefresh 的第二次重读；确实发起过 refreshSource/syncGithub* 时仍像以前一样递增 revision 并让页面静默重读。
- [x] OverviewPage 被 silent 加载顶掉的在途非 silent 加载不再让“正在刷新…”与“刷新 Overview”禁用状态永久残留；任何一次成功提交结果（含 silent）都会清除 refreshing，并保留既有的旧数据/错误/超时语义。有确定性回归测试复现“先非静默、后被静默顶掉”的顺序。
- [x] list_agents 不再串行 spawn 每个 cwd 的 git common dir 查询：去重后的 cwd/项目根探测有界并发执行；结果与排序/弱候选（GitCommon）及既有测试一致，不把非 Git/无权限路径误当有效 Git common dir。
- [x] Agents 入口的 getAgentOpenReadiness 与 Codex 刷新不再每次支付 PowerShell Appx 查询：bundled Codex 可执行文件查找在有效期内复用（含对 None 的缓存与到期重查），不改变打开/可用性判定的结果语义。
- [x] 聚焦回归测试与受影响旧测试通过（autoRefresh、startupRefresh、Overview、Agents、Projects、Rust agent_projects 测试等），`pnpm --dir apps/desktop build`、cargo fmt/clippy（含 tests）与相关 Rust 测试通过；记录修复前后的实际 timed 证据（如页面加载耗时、调用次数、探针次数）。
- [x] 文档记录根因、修复与实测结果；不改 DB migration、来源周期/TTL、外部只读边界与页面业务语义。

## Blocked by

None - can start immediately.
