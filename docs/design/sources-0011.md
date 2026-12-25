# Source 健康、同步结果、覆盖与鲜度（0011）

0011 为首个纵向切片建立独立的 Source 运行模型：Project Scanner 与 Git 各自恰有一个实例，持有启用配置、最后已知健康、同步历史／覆盖与鲜度输入。Settings 的数据库诊断后新增“来源状态”区域；不新建导航，不接入 Agent／GitHub 来源，不实现自动调度或凭据。

> **0024 后续：** GitHub Source 现在会在首次成功授权后惰性创建（`id='github'`；其授权、刷新与清除由 [GitHub device flow 与令牌生命周期（0024）](github-device-flow-0024.md) 管理）。0011 的通用 Source 视图、健康／同步／鲜度三轴和手动刷新规则不变；GitHub Source 不提供这里的通用手动刷新，以免在仓库同步（0026）之前伪造 coverage。
>
> **0034 后续：** 下文 §4 的 0011 暂定 TTL 已被 [性能、资源与 TTL／周期校准（0034）](performance-ttl-calibration-0034.md) 的实测默认值取代；每个 Source 同时持久化独立的 `refresh_interval_ms`，自动刷新不再从 TTL 推导。

> **0010 后续：** Git Source 的成功刷新现在还会在既有 snapshot 验证之后只读采集本地 Git 提交历史。`refresh_source("git")`、`refresh_project` 与扫描中已验证的 Git ProjectPath 共享 `record_git_path_refresh`：其单事务同时写提交 `ActivityEvent`、每 ProjectPath cursor／anchors、Git SyncRecord 与全部 coverage；某路径提交采集失败或游标冲突时，该路径 coverage 记为未刷新并带固定原因，只有同时完成 snapshot 验证与历史采集的路径才 `refreshed=1, confirmed_at=now`。Source health 仍只由既有健康检查／实际成功验证决定；TTL 与鲜度仍只按成功 `confirmed_at` 计算，失败／部分批次不撤销已有确认。Git Source 的 scope 仍是每个活跃 Git ProjectPath；没有新增 Source、自动调度或网络。详见 [Git 提交历史回填与新提交 Activity（0010）](git-commit-history-0010.md)。

> **0040 后续：** Project Scanner 的未覆盖 gap 现在由结构化 warning、具体上限命中（`gap:limit:<kind>:<directory>`）和未逐条列出的 warning（`gap:warnings-omitted`）组成，不再有 `gap:truncated`；纯符号链接／默认目录名过滤只是 coverage 统计，不产生 gap。详见 [project-scan-ux-0040.md](project-scan-ux-0040.md)。

## 1. 数据与唯一身份

迁移 `apps/desktop/src-tauri/migrations/0005_sources.sql` 新增：

- `sources`：`id` 主键、`source_type`（`PROJECT_SCANNER`／`GIT`／`AGENT`／`GITHUB`）、可选 `provider_key`、`display_name`、`enabled`、`health`、`health_reason_code/message`、`health_checked_at`、`config_json`、内部 `refresh_ttl_ms`、时间戳。唯一表达式索引 `(source_type, COALESCE(provider_key, ''))` 保证每个独立采集身份只有一行；`AGENT` 必须带 `provider_key`，其他类型必须为空。当前种子为 `project_scanner` 与 `git`，初始 `enabled=1`、`health=UNKNOWN`。
- `source_sync_records`：每次同步的 `source_id`、开始／结束时间、`result`（`SUCCEEDED`／`PARTIAL`／`FAILED`／`CANCELLED`）、可选错误码／固定文案。V1 无自动清理；默认视图显示最近 10 条。
- `source_sync_coverage`：一次同步中按 `position` 保存每个 `scope` 的 `refreshed`、`confirmed_at`、未覆盖原因。`CHECK` 强制仅 `refreshed=1` 时有 `confirmed_at`，且同一批次同一 `scope_key` 不重复。SyncRecord 与全部 coverage 在同一事务写入，批次失败回滚。

`config_json` 只放非秘密来源配置。Project Scanner 保存规范化后的 `lastScanRoot`；Git 目前无额外配置。凭据不得进入这些表或日志。

## 2. 启用／停用是独立配置

- `enabled` 与 `health` 分列。停用只改 `enabled`，保留最后已知健康、最后成功确认、同步历史与 scope 列表；不删除任何数据。健康 CHECK 不含 `DISABLED`，瞬时 `DETECTED` 也不持久化。
- `set_source_enabled` 只写配置。`refresh_source` 在来源停用时返回 `source-disabled`，不新增同步；启用后可以再次刷新。Projects 页面已有的显式扫描／刷新仍会作为用户动作写入对应 Source 的同步记录；本切片不实现自动调度，也不以停用隐式删除历史。
- `GET/POST` 命令只接受来源 id，不接受客户端传入的 TTL、健康或结果。

## 3. 三个维度分别成立

### Source Health

枚举固定为 `AVAILABLE`、`UNAVAILABLE`、`PERMISSION_DENIED`、`UNSUPPORTED`、`ERROR`、`UNKNOWN`，带可选固定文案 reason 和 `checked_at`。

- Git：只读执行 `git --version`，5 秒超时。可执行文件不存在 → `UNAVAILABLE`（附原因）；权限拒绝 → `PERMISSION_DENIED`；超时、非零退出或其他启动错误 → `ERROR`。
- Project Scanner：以 `config_json.lastScanRoot` 为健康检查对象。未配置 → `UNKNOWN` 并说明尚未选择目录；路径消失 → `UNAVAILABLE`；权限拒绝 → `PERMISSION_DENIED`；存在且可读 → `AVAILABLE`。成功扫描会让 Scanner 变为 `AVAILABLE` 并记住扫描根；一次失败扫描只记 SyncResult，不撤销最后健康。
- 只有健康检查（或成功扫描这个实际可访问证据）改变健康。一次同步请求失败／部分完成不修改健康；停用也不修改。

### Sync Result 与 Coverage

- **完整成功**：Git 批次每个 path 都成功，或 Scanner 扫描没有 warning 且未截断。**部分完成**：至少一个 scope 刷新、至少一个未刷新。**失败**：没有 scope 刷新或批次在采集前出错。**取消**：存储、查询和 UI 支持；当前内置的本地手动采集没有取消入口，留给后续长任务复用。
- Git 的 scope：每个活跃 Git ProjectPath 一行，`scope_key = project_path:<ProjectPath.id>`，标签为“Project 名 · root 路径”。删除的关联保留历史 coverage，但不再计入当前 scope 列表。
- Project Scanner 的当前 scope：上次成功扫描的规范化根 `scan_root:<路径>`。警告目录与截断范围作为本次批次的未覆盖 gap（`gap:<index>:<directory>:<code>` 或 `gap:truncated`）写入 coverage；它们不是可恢复的当前 scope。
- 一次 scanner 扫描成功会写入 Scanner 批次；扫描范围内被重新验证的已确认 Git path 另记一个 Git 批次（有 Git path 才记）。Projects 页 `refreshProject` 只记录本次验证的 Git path 批次。`refreshSource('git')` 验证全部活跃 Git ProjectPath；没有活跃 Git path 时只做健康检查，不伪造成功批次。
- 刷新失败的 scope `confirmed_at = NULL` 且带原因，之前的成功确认仍保留在历史行中；成功 scope 才写入新的确认时间。结果数量与 scope 数不是数据量指标。

### Data Freshness

`evaluate_freshness(now, Some(last_confirmed), ttl_ms)`：`age = now - last_confirmed`；`age <= ttl_ms` 为 `FRESH`，`age > ttl_ms` 为 `STALE`；`last_confirmed` 缺失为 `UNVERIFIED`，即使健康是 `AVAILABLE` 也不冒充最新。当前时间由命令传入 `unix_time_ms()`，集成测试使用注入的毫秒值覆盖 0、TTL 边界、TTL+1。

- 每个 scope 以自己最后一次成功 `confirmed_at` 计算鲜度；未刷新对象保留旧确认时间。Source 的汇总鲜度取当前 scope 的“最弱一环”：任一 `UNVERIFIED` → `UNVERIFIED`，否则任一 `STALE` → `STALE`，否则 `FRESH`；没有当前 scope 时由最近成功确认兜底。因此部分刷新不能用一个新鲜子集掩盖另一个过期或未确认范围。
- 成功但未变化的扫描／刷新只推进确认时间与覆盖；本切片不保存内容变化时间，不写 ActivityEvent。
- 同步失败本身不改变任何确认时间，也不会立即改变鲜度；TTL 内仍为 `FRESH`，之后按时间自然变 `STALE`。健康可同时保持 `AVAILABLE`。
- 部分同步各 scope 独立判断：一个 scope 在旧确认超过 TTL 后为 `STALE`，另一个新确认仍为 `FRESH`。

## 4. 内部刷新周期与默认 TTL（0034 最终值）

| Source | 内部刷新周期 | 默认 TTL |
|---|---:|---:|
| Project Scanner | 15 分钟（900000 ms） | 30 分钟（1800000 ms） |
| Git | 5 分钟（300000 ms） | 15 分钟（900000 ms） |
| Codex／OpenCode／Claude Code／DSH（各自独立 Source） | 5 分钟（300000 ms） | 15 分钟（900000 ms） |
| GitHub（0024 起） | 15 分钟（900000 ms） | 30 分钟（1800000 ms） |

这些是 0034 的内部固定默认值，不是 SLA。刷新周期只决定自动刷新最早何时到期；TTL 独立比较当前时间与最近成功确认，两者不是同一个值，也不存在统一换算公式。每个 Source 行在 migration `0024_source_refresh_calibration.sql` 中保存这两个值；UI 只读显示“内部刷新周期：…（只读）”与“内部 TTL：…（只读）”，不提供可编辑输入，命令行也不接收客户端 TTL／周期。自动刷新由前端协调器按各 Source 的 `refreshIntervalMs` 判断到期并保留启用／停用与手动刷新；失败只影响 Sync Result，不立即篡改 TTL 内鲜度。测量、理由与失败边界见 [0034 校准记录](performance-ttl-calibration-0034.md)。

## 5. 界面与 IPC

- Settings 原有的数据库诊断下方渲染 `SourcesPanel`，拥有独立的 loading／error／empty 状态；来源读取失败不清空数据库健康信息。
- 每张来源卡展示：名称、启用 checkbox、健康（原始枚举 + 中文 + reason + 检查时间）、鲜度（原始枚举 + 中文 + 最后成功确认）、最近同步结果（原始枚举 + 中文 + 错误 + 开始／结束）、每个当前 scope 的鲜度与最后确认、最近一次同步的“已刷新／未覆盖及原因”、可展开的同步历史，以及手动刷新按钮。刷新／切换失败在卡片内用 `role=alert` 显示并保留旧数据。
- 停用来源时健康、覆盖和历史仍可见；刷新按钮禁用并说明需先启用。状态不只靠颜色（枚举文本、中文、说明）。
- Tauri 命令：`list_sources`、`set_source_enabled(source_id, enabled)`、`refresh_source(source_id)`；`api.ts` 的 `DesktopApi` 与其镜像类型保持 camelCase IPC 形状。

## 6. 边界与后续

- 不实现自动调度、Agent／GitHub Source、凭据存储、取消长任务和 0034 的最终 TTL 校准（后续分别由各自工单实现）。
- 不引入新的外部写入；健康检查和同步仍只读。
- Provider 静态注册与运行状态不混存：`sources` 只按稳定身份存运行状态；未来 AgentProvider 仅保留 key、显示名、Adapter 映射，其 Source 仍只有一行。
- 0013 Needs Attention 可直接读取 Source 的已启用配置、健康、最近同步结果与 scope 鲜度，不需要新增通知实体。

验证：`apps/desktop/src-tauri/tests/sources.rs` 覆盖鲜度边界、唯一种子、启停保留历史、成功／部分／失败／取消、健康不变性、扫描 warning 与 truncation gap、Scanner 根消失后的 `UNAVAILABLE`、用注入时钟验证 TTL 边界；`apps/desktop/src/SourcesPanel.test.tsx` 覆盖三轴展示、覆盖缺口、启停、手动刷新、失败保留旧数据和独立读取错误。
