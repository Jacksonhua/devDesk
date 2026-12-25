---
id: 34
title: 性能、资源与 TTL／周期校准
milestone: M4
type: AFK
label: ready-for-agent
status: done
blocked_by: [31]
started_at: 2026-12-25T15:04:16.749Z
completed_at: 2026-12-25T15:48:25.577Z
---

# 0034 — 性能、资源与 TTL／周期校准

## What to build

以真实规模的可重复负载测量各来源采集、数据库事务与界面开销，据此校准每个来源的内部固定刷新周期与 TTL 默认值。把建议值与经过验证的声明策略区分开，不把轮询频率直接当过期阈值，也不在 V1 暴露可编辑设置。

## Acceptance criteria

- [x] 用可重复的合成／脱敏数据集测量启动、首次扫描、增量无变化扫描、有变化扫描、较大的 Task／Activity 集与界面响应，记录耗时、CPU／内存、数据库增长及失败边界。
- [x] 逐来源声明最终内部刷新周期与 TTL 默认值及理由；两者的取值可以不同，不强加未经验证的比例，TTL 不是由定时频率自动推导。
- [x] 以可注入时钟验证 `UNVERIFIED`／`FRESH`／`STALE` 边界及部分同步覆盖；成功未变化确认重置 TTL 计时而不产生活动、同步失败不即时篡改鲜度。
- [x] Settings 不新增频率／TTL 编辑项；保留启用／停用与手动刷新。任何建议轮询值不被称为 SLA／TTL。
- [x] 实测结果与最终默认值写入来源配置与权威文档；任何性能或资源异常进入修复／复测，不用编造历史或跳过来源失败来“优化”。
- [x] 需要更精细计时／设置或新需求的争议不在本工单自行实现；当前范围沿用已接受 ADR。

## Blocked by

- [0031](0031-task-link-github-objects.md)

## 依据

- [ADR-0009](../DevDesk_Documentation/adr/0009-separate-health-sync-freshness.md), [ADR-0019](../DevDesk_Documentation/adr/0019-source-instance-and-sync-ownership.md)
- [COLLECTOR_SPEC 调度与资源控制](../DevDesk_Documentation/architecture/COLLECTOR_SPEC.md)
