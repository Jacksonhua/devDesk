---
id: 17
title: Codex Adapter 完整纵向切片
milestone: M2
type: AFK
label: ready-for-agent
status: done
blocked_by: [3, 11]
started_at: 2026-12-23T13:19:17.721Z
completed_at: 2026-12-23T14:05:43.161Z
---

# 0017 — Codex Adapter 完整纵向切片

## What to build

第一个经真实版本验证的 Agent 来源：检测本地 Codex 的版本与可用性，以只读方式取得允许的会话元数据，把来源明确给出的显式标题、工作目录与时间映射为 AgentSession，去重持久化并通过 Agents 页面显示。建立每个 Provider 独立 Source 的运行状态，保持严格 metadata-only，不把本地观察到的内部 Schema 当永久契约。

## Acceptance criteria

- [x] 能检测支持范围内的 Codex 版本和只读来源；版本不匹配／来源不可访问报告为相应 Source Health，不以猜测解析。支持范围由已验证版本与 fixture 固定。
- [x] 采集使用最小权限只读访问；只在元数据白名单中取需求允许的字段，不读会话正文或工具输出，不生成摘要、不从首条提示或最后回复推断标题。
- [x] 显式 Session ID、标题、工作目录、可可靠映射的时间被保存；缺失字段保持空，不编造状态、起止时间或 Project 关联。Provider 的 UNKNOWN 不是失败。
- [x] 重复扫描按 provider＋外部 Session ID 幂等，不产生重复 Session；未变化只推进确认信息，成功提交的同步结果／覆盖可追溯。
- [x] Agents 页面按 Provider 列出真实已同步 Session 与来源，显示最近成功确认、Source Health、同步结果和鲜度且不互相覆盖；无数据与不可用分别表达。
- [x] Codex 的 Source 有唯一运行实例并由 Source 持有 enabled 与健康；代码不针对页面堆特例，核心可与后续 Adapter 复用。
- [x] 脱敏 fixture 与解析／去重／不支持版本测试包含正文和工具输出探针：确认它们没有进入数据库、日志或 UI；不提交真实 Token、个人数据或完整对话。
- [x] 首次采集只建立基线，不生成历史活动；本工单不实现 Project 关联确认 UI（0018）或状态变化事件（0019）。

## Blocked by

- [0003](0003-confirm-local-git-project.md)
- [0011](0011-source-health-sync-freshness.md)

## 依据

- [Agent Adapter 规范](../DevDesk_Documentation/architecture/AGENT_ADAPTER.md)
- [ADR-0006](../DevDesk_Documentation/adr/0006-agent-adapter.md), [ADR-0011](../DevDesk_Documentation/adr/0011-metadata-only-agent-collection.md), [ADR-0016](../DevDesk_Documentation/adr/0016-evidence-based-session-status.md)
