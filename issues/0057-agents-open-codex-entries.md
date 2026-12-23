---
id: 57
title: "Agents 外部打开入口：会话、工作目录与项目"
milestone: M2
type: AFK
label: ready-for-agent
status: done
blocked_by: [17, 18]
started_at: 2026-12-23T18:06:23.677Z
completed_at: 2026-12-23T18:24:56.385Z
---

# 0057 — Agents 外部打开入口：会话、工作目录与项目

## What to build

在 Agents 页面增加经用户显式触发的外部打开入口，并沿用已确认的 Graphite Ledger / Daylight Paper 概念稿与现有 Source / AgentSession 数据。

- Provider 卡片：刷新来源、启用／停用、打开 Codex 应用。
- 会话行：把 Session ID 降为次要元数据；提供“在 Codex 中打开会话”。
- 工作目录：提供启动 Codex 到该目录；存在已确认的 Project 关联时提供跳转到 Project 详情，未关联、候选待确认或歧义时不得猜测。

这属于放宽“DevDesk 不启动 Agent”边界的变更：实施前先新增 ADR，限定为用户显式点击、通过受控 Tauri 命令启动已验证的 Codex CLI／桌面应用，只传递已验证的 session id 或目录；不自动运行任务、不发送提示词、不读取或写入对话正文、不修改 Agent 状态或 Git 状态。未知参数、版本不匹配、缺失路径或权限错误必须禁用或显示真实错误，不得回退到其他目录或会话；自动测试不得真的启动 Codex。

## Acceptance criteria

- [x] 先新增 ADR，明确放宽“不启动 Agent”边界的用户触发范围、只读语义、受控进程启动与参数验证；之后才改实现。
- [x] Provider 卡片集中提供刷新来源、启用／停用和打开 Codex 应用；忙碌、失败、停用时有明确状态，不重复 Source 运行时状态。
- [x] 会话行把 Session ID 降为次要元数据，并提供用户触发的“在 Codex 中打开会话”；版本不支持、会话缺失或打开失败时显示真实错误，不猜测会话。
- [x] 工作目录提供“用 Codex 打开目录”；路径缺失、无权限或不是目录时禁用并说明原因，仅向受控启动命令传递已验证的目录，不拼接 shell 命令行。
- [x] 当 AgentSession 已有 0018 的已确认 Project 直接关联时，工作目录提供跳转到对应 Project 详情；未关联、候选待确认、歧义或 Project 不可用时不可点击，不猜测。
- [x] 所有打开／启动入口仅由用户显式点击触发；加载页面、刷新来源或同步不会启动或控制 Agent，不传提示词，不修改源码、Git、会话或 Agent 状态。
- [x] 测试覆盖会话／目录打开命令的参数校验、缺失路径与不支持版本的错误、刷新与启停，以及项目跳转的已关联／未关联／候选差异；前端覆盖可访问名称、禁用原因和键盘操作，测试中不真实启动 Codex。
- [x] 页面继续使用 Graphite Ledger / Daylight Paper tokens、主题切换与窄屏布局，不引入新的视觉体系；打开失败不改变既有会话快照与来源状态。

## Blocked by

- [0017](0017-codex-agent-metadata-slice.md)
- [0018](0018-agent-session-project-association.md)
