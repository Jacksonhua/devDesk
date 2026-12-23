---
id: 18
title: AgentSession 项目关联与歧义确认
milestone: M2
type: AFK
label: ready-for-agent
status: done
blocked_by: [4, 17]
started_at: 2026-12-23T15:40:45.583Z
completed_at: 2026-12-23T16:09:53.281Z
---

# 0018 — AgentSession 项目关联与歧义确认

## What to build

用来源明确提供的工作目录与用户已确认的 ProjectPath 作匹配：精确命中或唯一归属于一个已确认根目录时可以自动关联 Session 到那个 Project；命中多个 Project 或只能从共享 Git 仓库弱推断时显示候选，由用户选定一个或保持未关联。AgentSession 最多直接归属一个 Project；ProjectPath 可由多个 Project 显式共享不改变此规则。

## Acceptance criteria

- [x] 精确 Path 命中唯一归属时能自动关联；唯一祖先命中（例如 monorepo 子目录属于唯一已确认根）可建立关联。
- [x] 路径属于多个 Project、共享 common Git dir、没有唯一祖先或其他弱证据时绝不自动选择，显示可确认候选让用户选一个或保持未关联。
- [x] monorepo 子目录不创建新 ProjectPath；工作目录缺失不猜测，保持未关联。
- [x] 用户可以修正不合意的机械关联或为未关联 Session 选一个有权限的 Project；Session 的直接归属始终至多一个。
- [x] 路径暂时不可访问、Project 归档或 Project 经非破坏性合并后不回退成猜测；合并后的历史保留与别名遵循 0014，不删除 Session。
- [x] 关联是 DevDesk 内部元数据，不修改 Agent 源或外部项目；匹配测试覆盖普通路径、大小写／符号链接、唯一祖先、共享根、worktree 与多候选。
- [x] UI 能区分“自动关联”“候选待确认”“用户确认”“未关联”，不把候选当事实。

## Blocked by

- [0004](0004-project-path-identity-and-lifecycle.md)
- [0017](0017-codex-agent-metadata-slice.md)

## 依据

- [ADR-0014](../DevDesk_Documentation/adr/0014-canonical-project-paths-and-availability.md), [ADR-0016](../DevDesk_Documentation/adr/0016-evidence-based-session-status.md)
- [Agent Adapter 项目关联](../DevDesk_Documentation/architecture/AGENT_ADAPTER.md)
