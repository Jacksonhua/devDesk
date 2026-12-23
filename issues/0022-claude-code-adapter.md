---
id: 22
title: Claude Code Adapter
milestone: M2
type: AFK
label: ready-for-agent
status: done
blocked_by: [21]
started_at: 2026-12-23T17:49:18.360Z
completed_at: 2026-12-23T18:06:16.888Z
---

# 0022 — Claude Code Adapter

## What to build

将第三个已验证的 Agent 来源 Claude Code 接到共用的 metadata-only 核心与现有 Agents／Project／Activity 体验。其记录可能把元数据与消息／工具内容交织；只提取来源明确给出的元数据、显式标题和引用，任何必须瞬时解码的正文立即丢弃，绝不保留、记录或展示。

## Acceptance criteria

- [x] 识别受支持的本地记录版本与位置；未知版本／结构不猜测映射，报告 Source Health 原因，其他 Provider 不受影响。
- [x] 以最小读取范围摄取元数据；如解析正文与元数据交织的记录，只保留允许字段和立即丢弃的正文处理，不写日志／数据库／UI；可用部分扫描时优先降低暴露。
- [x] 稳定 Session 标识按来源验证去重；时间字段区分内容时间与 DevDesk 采集确认时间，缺失保持空，不根据文件名或首条内容推断标题。
- [x] 只有来源显式可验证的状态才映射到标准四值，否则 UNKNOWN；不从会话结束记录、时间或缺失推断完成／失败，模拟 fixture 证明真实转换规则。
- [x] 复用 Source 实例状态、Agents 列表、Project 关联／歧义确认与 TaskLink；不为 Claude Code 加页面特判。
- [x] 脱敏合成 fixture 覆盖多版本、缺失标题／工作目录／状态、损坏／截断行及包含正文探针；证明探针值不进入数据库、日志、UI。
- [x] 幂等、增量、失败批次回滚与首次无活动均符合共用约定；不把 DSH 或其他未验证来源一并扩展。

## Blocked by

- [0021](0021-opencode-adapter.md)

## 依据

- [Agent Adapter：Claude Code 第三验证目标](../DevDesk_Documentation/architecture/AGENT_ADAPTER.md)
- [ADR-0011](../DevDesk_Documentation/adr/0011-metadata-only-agent-collection.md), [ADR-0016](../DevDesk_Documentation/adr/0016-evidence-based-session-status.md)
