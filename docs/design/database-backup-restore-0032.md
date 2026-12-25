# WAL 安全的本地备份、校验与恢复（0032）

## 目标与边界

Settings 现在提供手工数据库备份、完整性校验与恢复。这个能力用于故障恢复，不是清理数据的功能：

- 只读写本机文件；不联网、不上传、不调用云服务，也不写入备份清单或额外历史表。
- 不新增 migration／表；保持 `data/devdesk.db` 的位置（0034 追加 migration 后当前 schema 为 v24）。
- 不自动按期限删除旧备份，也不提供清空备份历史入口。备份文件由用户在文件系统中明确管理。
- 不改变 Source Health、Needs Attention 或留存策略。文件体积只作为存储诊断显示，不触发健康故障。
- 只处理 DevDesk 当前应用数据目录中的数据库；不修改项目源码、Git、Agent 或 GitHub 状态。

实现位于 `apps/desktop/src-tauri/src/backup.rs`；IPC 由 `AppState` 方法暴露，界面位于
`apps/desktop/src/pages/DatabaseBackupPanel.tsx` 并嵌入 Settings（`DiagnosticsPage`）。

## 创建备份

1. 后端在用户选择的目录内（默认 `<APP_DATA>/backups/`）生成临时文件路径。
2. 通过打开数据库连接池执行 `VACUUM INTO ?`。它是 SQLite 的一致性快照机制，读取一个完整事务视图，包含主库与 WAL 中已经提交的内容；备份期间其他连接仍可写入，但快照不会混入未提交或只复制到一半的事务。产物是自包含的单个文件，不依赖原 `-wal`／`-shm`。
3. 完成后对临时文件执行 `sync_all`，再用只读、`immutable` 连接运行以下检查：
   - `PRAGMA integrity_check` 必须只有一行 `ok`；
   - `PRAGMA foreign_key_check` 不得有违规行；
   - 必须存在 `_sqlx_migrations`、`persistence_checks`、`projects`、`tasks`、`activity_events`；
   - `_sqlx_migrations` 必须是从内嵌 migration 序列开头开始的连续前缀，版本、成功标记和 SQLx checksum 必须一致。未知／更新的版本、篡改的 checksum 或缺失的中间版本都属于不兼容。
4. 校验通过后计算整文件 SHA-256，记录文件体积、SQLite 完整性结论、备份／当前 schema 版本和校验时间，最后把临时文件重命名为唯一的时间戳文件名（`devdesk-backup-YYYYMMDD-HHMMSSmmm-<suffix>.db`）。
5. 任何写入、同步或校验失败都会删除临时产出，不发布最终 `.db`，UI 不会把它标成“可恢复”。旧备份不会因为新备份失败而受影响或删除。

备份管理器与恢复互斥（进程内异步锁），但备份不阻塞普通数据库写入。备份文件只存在本机，不记录路径或文件名到诊断日志；日志只写 `sizeBytes`、`schemaVersion`、`durationMs` 和失败 `reasonCode`。

## 校验已有备份

`validate_database_backup` 用只读／`immutable` 连接验证所选文件，绝不写入或修复原文件。损坏或非 SQLite 文件返回 `backup-corrupt`；可读但不是 DevDesk 数据库返回 `backup-not-devdesk`；Migration 历史与当前内嵌序列不兼容返回 `backup-incompatible`；文件不可访问返回 `backup-not-found`／`backup-unreadable`。错误消息为固定中文说明，不包含本地路径。

旧版 DevDesk 的 Migration 前缀被视为兼容：恢复时由正常 SQLx 初始化把副本升级到当前 schema。来自更新版本、checksum 不一致或缺失中间 migration 的备份被拒绝。

## 恢复与失败回滚

恢复必须由用户在 UI 的确认弹窗中明确确认；确认文案说明“以备份替换当前本地数据”、备份之后写入的变化会消失，以及会关闭当前连接并处理旧 WAL/SHM。

1. **当前池尚未关闭前：** 先完整验证用户文件，再把其字节复制到数据库目录下的隐藏暂存文件（原始备份从不移动、改写或删除）。对暂存副本再次校验，并比较 SHA-256 与原文件一致，防止校验后被替换。任何这一步的失败都不会改变当前数据库，当前连接保持可用。
2. **取得恢复互斥锁并关闭当前池：** `SqlitePool::close()` 等待已借出的连接归还；之后新命令不能通过旧池写入。关闭完成后再进行文件交换，避免在活跃 WAL／SHM 上直接覆盖。
3. **停用旧文件：** 将当前 `devdesk.db` 及存在的 `-wal`、`-shm`、`-journal` 重命名到同目录的隐藏 `.pre-restore-<nonce>*` 回滚位置。随后把已校验的暂存副本原子重命名到 `devdesk.db`。旧 WAL/SHM 与新库绝不混用。
4. **重新初始化：** 调用正常 `initialize_database(app_data_root)`，以全新的连接池打开还原副本并执行尚未应用的 Migration。
5. **成功：** 清理隐藏的回滚旧文件与暂存文件，更新 `AppState` 的数据库为新的真实连接句柄，设置 StartupStatus 为 Ready；返回备份校验信息、恢复后的 Migration 版本和校验时间。UI 随即重新读取 Settings 的数据库健康与持久化探针。因为当前进程内的池已被替换，不需要手动覆盖文件；刷新或重新进入其他页面即可读取恢复后的数据，完全重启后仍然存在。
6. **失败：** 删除失败初始化留下的新库／新 WAL/SHM，把旧主库和所有旧 sidecar 移回原位；随后 `AppState` 通过正常启动路径重新打开原数据库并向 UI 返回错误。若文件回滚本身失败，返回 `restore-rollback-failed` 并明确要求停止继续写入、保留数据目录。

交换过程中任何阶段的失败都不会把半成品当作成功库。进程被强制终止或机器断电发生在交换窗口内时不在自动恢复保证内；此时数据目录可能保留 `.restore-*` 或 `.pre-restore-*` 隐藏临时文件，备份原件与用户其他文件不受自动删除。该路径没有自动上传、遥测或云端副本。

## 界面与诊断信息

Settings 的“本地备份与恢复”面板显示：

- 默认备份目录、默认目录内备份数量／总字节、当前数据库与 WAL 文件体积；
- 可直接输入或通过本机目录选择器修改的目的地，以及“创建并校验备份”的进行中／成功／失败状态；
- 上次备份结果的路径、文件名、完整性结论、schema 兼容性、体积、校验时间与完整 SHA-256；
- “选择备份并检查”、校验详情和“恢复到这份备份…”确认弹窗；失败时用 `role=alert` 说明原因并保持面板可重试；
- 不自动删除旧备份、不上传、存储体积不是健康故障的明确说明。

`BackupApi` 是 `api.ts` 中独立的域接口，经 `DesktopApi.backup` 注入；生产 `tauriApi` 始终提供。旧测试的 `DesktopApi` mock 可省略该属性，不调用真实 IPC；备份面板测试通过真实 React 组件与 mock 的 `BackupApi` 边界验证行为。目录／文件选择复用现有 `dialog:allow-open` 权限，不新增加能力。

## 错误码

| code | 含义 |
|---|---|
| `database-unavailable` | 当前数据库尚未就绪 |
| `backup-destination-unavailable` | 目标目录不可创建／不可访问 |
| `backup-failed` | SQLite 无法完成一致性备份或同步临时文件 |
| `backup-validation-failed` | 新临时产出未通过校验，已删除 |
| `backup-not-found` | 所选文件不存在或不是普通文件 |
| `backup-unreadable` | 备份文件无法读取 |
| `backup-corrupt` | 非 SQLite、完整性／外键校验失败 |
| `backup-not-devdesk` | 缺少 DevDesk 结构／Migration 标记 |
| `backup-incompatible` | 版本更新、Migration 记录缺失／不匹配 |
| `backup-changed` | 校验后备份发生变化，暂存暂未替换当前库 |
| `restore-staging-failed` | 无法复制／同步恢复暂存文件 |
| `restore-failed` | 交换或重新初始化失败，旧文件已还原 |
| `restore-rollback-failed` | 恢复失败且文件回滚未完全成功 |

所有恢复／备份错误只携带固定文案，不包含绝对路径。成功与失败日志只记录操作类别、体积、schema／migration 版本、耗时与错误码。

## 验证覆盖

- Rust 集成测试 `tests/backup_restore.rs` 使用真实临时 SQLite：在活跃 WAL 写入并发时备份，确认自包含备份包含 WAL 中已提交数据，在隔离实例恢复并与备份快照逐条比较，再关闭重开验证持久化。
- 同一组测试验证损坏文件、非 DevDesk SQLite 文件、更高／不兼容 schema 与篡改的 Migration checksum 均被拒绝，当前库数据与健康状态不变，原备份文件不被删除。
- 恢复测试先保留活跃 WAL 中备份之后写入的数据，再执行恢复，确认旧 WAL/SHM 残留不会应用、备份后数据消失、schema 回到当前 v24、无隐藏交换文件残留，并验证重启后仍只有备份数据。
- `backup.rs` 单元测试验证：校验失败时临时产出被删除且最终文件不发布；交换后初始化失败时旧主库与 `-wal`／`-shm`／`-journal` 全部还原；兼容的旧 schema 备份先通过校验，再在恢复时升级到当前 v24 并保留原数据。
- 前端 `DatabaseBackupPanel.test.tsx` 验证目的地／体积显示、进行中状态、成功必须带校验、失败不显示可恢复、损坏备份不出现恢复按钮、确认弹窗明确替换后果、取消安全、成功回调与失败重试。
- 无新增 migration；直接受影响的 Rust `--lib`、`database`、`diagnostics` 测试与前端 `App.test.tsx` 回归覆盖原有启动、诊断、健康契约。

## 明确限制

- 不提供自动计划备份、保留期、云同步、加密备份或备份文件管理 UI；用户可通过文件资源管理器管理备份。
- 只识别 DevDesk 当前内嵌 Migration 前缀；任意第三方 SQLite 或改造过的 Migration 记录被拒绝。
- 恢复期间没有跨进程文件锁协议；如外部进程占用数据库导致 Windows 文件重命名失败，恢复会安全返回错误并保留原库，需要先退出占用进程。强制终止进程的交换窗口不保证自动恢复。
- 不清理用户手动放进默认目录之外或旧版本留下的其他文件；默认目录统计只识别本功能命名的 `devdesk-backup-*.db`。
