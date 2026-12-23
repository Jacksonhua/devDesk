---
id: 21
title: OpenCode Adapter
milestone: M2
type: AFK
label: ready-for-agent
status: done
blocked_by: [17, 18, 19]
started_at: 2026-12-23T17:26:08.571Z
completed_at: 2026-12-23T17:48:07.042Z
---

# 0021 — OpenCode Adapter

## What to build

将第二个已验证的 Agent 来源 OpenCode 接到现有 Adapter 核心、Source 状态、Agents 页面、项目关联与 Activity 链路。按其实际本地数据模式和受支持版本使用只读连接／适合活动 WAL 的一致性读取，只取元数据白名单，不用未知 Schema 推断状态或内容。

## Acceptance criteria

- [x] 对实际安装版本建立探测与支持矩阵；只读打开本地数据库（正确处理 live WAL，不能仅复制主文件后当完整数据），不写入源库或运行迁移。
- [x] 采集只查询经过验证的元数据白名单与必要关联，不查消息／内容表，不保存正文、工具输出、摘要或推断标题。
- [x] 标准 Session 身份／标题／工作目录／时间按验证样本映射；缺失和不可靠语义保持为空或 UNKNOWN，不把内部忙碌／空闲字段未经证明就解释成完成或失败。
- [x] 若存在可验证生命周期证据，加入已固定映射与真实转换活动测试；无可靠证据则如实返回 UNKNOWN，不强行凑状态。
- [x] 复用唯一 Source 的运行状态、幂等、批次事务与鲜度；不新增重复 Provider 开关。
- [x] 复用 Agents 列表、项目关联／歧义确认与 TaskLink，不添加 UI Provider 特判；合成脱敏 fixture 覆盖多个来源版本、缺失字段、损坏／截断记录和大记录。
- [x] 首次同步只建基线；重复扫描、增量更新、版本不支持、数据库锁与只读失败均不污染其他来源。

## Blocked by

- [0017](0017-codex-agent-metadata-slice.md)
- [0018](0018-agent-session-project-association.md)
- [0019](0019-agent-session-status-activity.md)

## 依据

- [Agent Adapter：OpenCode 第二验证目标](../DevDesk_Documentation/architecture/AGENT_ADAPTER.md)
- [ADR-0016](../DevDesk_Documentation/adr/0016-evidence-based-session-status.md), [ADR-0019](../DevDesk_Documentation/adr/0019-source-instance-and-sync-ownership.md)
