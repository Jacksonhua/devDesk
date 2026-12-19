---
id: 11
title: Source 健康、同步结果、覆盖与鲜度
milestone: M1
type: AFK
label: ready-for-agent
status: done
blocked_by: [3]
started_at: 2026-12-19T05:42:57.531Z
completed_at: 2026-12-19T06:07:13.340Z
---

# 0011 — Source 健康、同步结果、覆盖与鲜度

## What to build

一个可解释的 Source 诊断体验：Project Scanner、Git 等独立采集身份各有一个唯一 Source 实例，用户能启用／停用、手动刷新，并看到健康、最近同步的结果与覆盖范围，以及数据鲜度。三个维度可同时成立、分别展示；先服务首个切片，后续 Agent／GitHub 来源复用同一模型。

## Acceptance criteria

- [x] 每个独立采集身份恰有一个唯一 Source 实例；启用配置、Source Health、Sync Result、同步历史与 Data Freshness 都由它持有。Provider 静态注册信息不重复保存运行状态。
- [x] 启用／停用是独立配置标记：可叠加在最后已知健康上，允许停用来源保留诊断，不把 `DISABLED` 写入健康枚举；停用不删除历史。
- [x] Source Health 仅取 `AVAILABLE`、`UNAVAILABLE`、`PERMISSION_DENIED`、`UNSUPPORTED`、`ERROR`、`UNKNOWN`；瞬时检测 `DETECTED` 不持久化成健康值，未安装／不可达显示 `UNAVAILABLE` 并附原因。
- [x] 同步可记录完整成功、部分完成、失败／取消及实际覆盖范围；部分完成只刷新成功覆盖对象，未刷新对象保留旧确认时间并指出缺口。请求／限流失败属于 Sync Result，不自动改写健康；只有健康检查也确认不可访问才改变健康。
- [x] Data Freshness 仅取 `UNVERIFIED`／`FRESH`／`STALE`，由“当前时间－最近一次成功确认时间”与来源声明的内部 TTL 比较；无确认、边界内、超界均有用可注入时钟的测试。
- [x] 成功但未变化的扫描重置确认时间与覆盖信息，不推进内容变化时间，不生成 ActivityEvent；同步失败本身不会立即让仍在 TTL 内的数据变 `STALE`。
- [x] V1 只提供启用／停用和手动刷新，TTL／刷新周期是内部固定默认值；不出现可编辑频率／TTL 设置，不把轮询建议当 TTL／SLA。
- [x] 界面分别展示健康、失败／部分完成、未覆盖范围、最后成功确认与鲜度；无来源数据时不以“正常／最新”伪装。

## Blocked by

- [0003](0003-confirm-local-git-project.md)

## 依据

- [ADR-0009](../DevDesk_Documentation/adr/0009-separate-health-sync-freshness.md), [ADR-0019](../DevDesk_Documentation/adr/0019-source-instance-and-sync-ownership.md)
- [Collector 规范](../DevDesk_Documentation/architecture/COLLECTOR_SPEC.md)
