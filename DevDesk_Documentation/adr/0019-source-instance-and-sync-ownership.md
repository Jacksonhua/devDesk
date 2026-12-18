# ADR-0019：运行状态归属唯一 Source 实例，Collector 不拥有持久化

- **状态：** Accepted
- **日期：** 2026-12-19

## 背景与决策

Provider 注册表、通用 DataSource、Collector 与服务各自持有一部分状态，会让启用、健康和同步互相冲突。系统为每个独立采集身份（Project Scanner、Git、每个 Agent Provider、GitHub）建立唯一 Source 实例，由它拥有启用配置、Source Health、Sync Result、同步记录和 Data Freshness。AgentProvider 只保留 provider key、显示名和 Adapter 映射，不再重复保存 enabled 或健康。

Collector／Connector 只负责检测、只读获取、标准化并返回结果，不自行写库、不依赖 UI。Application Service 或由其负责的同步协调器统一验证结果，通过 Repository 写入快照与 ActivityEvent、记录 SyncRecord／覆盖范围与游标。每个明确的批次把该批次的变更、事件、覆盖信息与游标在一个事务中原子提交；失败批次回滚且游标不前进，成功批次才计入覆盖范围。

## 后果

启用／停用是 Source 的配置叠加层，不是 Source Health 值。Source Health 只取 `AVAILABLE`、`UNAVAILABLE`、`PERMISSION_DENIED`、`UNSUPPORTED`、`ERROR`、`UNKNOWN`；`DETECTED` 是瞬时检测结果，未安装或暂时不可达为 `UNAVAILABLE` 并附原因。限流或请求失败记录于 Sync Result，只有健康检查也确认不可访问时才改变 Source Health。
