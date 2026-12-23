# 0018 — AgentSession 项目关联与 Codex 来源项目分组

- 日期：2026-12-24（Asia/Shanghai）
- 范围：以来源工作目录与已确认 ProjectPath 做关联、歧义候选与用户确认；并在 Agents 页展示 Codex 自带项目分组。
- 不做：外部打开/启动 Codex 或 Project 点击跳转（0057）、状态变化 Activity（0019）、从正文推断内容。

## 数据与匹配

- Migration `0016_agent_project_associations.sql` 增加：`working_directory_canonical`（扫描时可解析时的规范化目录身份）、`project_association_source`（`AUTO`／`USER`，可空）、`project_association_updated_at`、`source_group_key`／`source_group_label`。
- 自动关联只考虑 ACTIVE 且未合并的 Project，以及其未移除的 ProjectPath。匹配前通过 `canonical_fs_path` 解析工作目录、软链接/junction 与实际大小写；不使用裸字符串相等作为自动关联依据。相同路径同时属于多个 Project 时只给候选，不自动选；相同 Git common dir 是弱证据，只进入候选列表。
- 匹配优先级：唯一精确命中（或唯一 Project 的祖先根命中）→ 自动关联；多个精确命中→仅候选；无精确命中但有多个祖先命中→仅候选；没有任何已确认路径命中时才检查共享 Git common dir，命中者只作为候选。工作目录缺失或当前/Git 无可验证身份时不猜测；已有规范化身份的自动关联不因路径暂时不可访问而丢失（除非 ProjectPath 变更后的重新匹配无法唯一证明）。
- 用户选择通过 `assign_agent_session_project` 持久化为 `USER`：有 Project 表示用户确认，`project_id = NULL` 表示用户明确“保持未关联”，不会再反复弹出候选。只能选 ACTIVE 且未合并的 Project；Session 至多直接归属一个 Project。用户确认/修改不会修改来源目录、Codex 或外部项目。
- 自动关联在 Agent 扫描事务内（与快照、Sync Record、coverage 同一提交）以及 Project 增删路径/合并/拆分/启停后的协调步骤中刷新；`USER` 决策永不被自动覆盖。Project 合并沿用 0014：所有 AgentSession 归到 keeper，Activity 历史不改写；Project 归档后已有关联保留并显示归档状态，不会换猜另一个 Project，也不会删除 Session。
- 来源项目分组：Codex 的 `state_5.sqlite` 只读打开，读取其 `projects` 与 `project_roots`，按项目根对每个会话的 `cwd` 做规范化路径匹配。一个根对应一个 Codex 项目时才分组；未命中多个项目根的统一进入“未归类”，不猜测。`threads.project_id` 为空也不影响；`titles`、`name`、正文等不进入本项目。

## 页面

- Agents 会话区按 Codex 来源项目分组，每组有项目名与会话数；`未归类`固定排在最后。组内仍按来源时间排序，保留原有标题空缺、UNKNOWN 状态、工作目录与来源时间。
- 会话行新增“项目”列，明确显示 `自动关联`／`候选待确认`／`用户确认`／`未关联`；候选不是事实，未确认时候选只展示、数据库 `project_id` 仍为空。
- 行内提供“选择项目/更改项目”下拉框与对应“保持未关联/解除关联”按钮；失败显示在对应会话行的 `role=alert`，不丢当前快照。项目归档时保留其名字和“已归档”标签。
- 仅复用现有 Graphite Ledger / Daylight Paper tokens、共享控件与主应用壳；窄屏下各行堆叠，分组标题与项目操作仍可操作。

## 边界与测试

- 不写 ActivityEvent，不读正文/工具输出或自动处理标题；Codex 原生项目分组只读取它自己的项目/根目录名称，不读取会话 preview/first message。
- 测试覆盖：精确与唯一祖先自动关联、缺失/未关联、共享根候选、用户选择项目/更改/保持未关联、归档项目不可选、任务式合并转移、软链接与大小写规范化、worktree 独立与共享 common dir 仅候选、Codex 原生项目/未归类、旧迁移 16 断言。

## 最终验证（2026-12-24）

- main 最终树全量 Rust 测试通过；`pnpm --dir apps/desktop exec vitest run --maxWorkers=2 --testTimeout=20000`
  通过（33 文件 / 472 项）；`pnpm --dir apps/desktop build` 通过；`cargo fmt --all -- --check` 与
  `cargo clippy --all-targets -- -D warnings` 通过。
- 用真实本机 `CODEX_HOME` 做只读探测：内置 CLI 探测为 `AVAILABLE` / `0.180.0-alpha.5`；
  本次共有 67 个 rollout 全部解析成功，Codex 原生项目分组可用，7 个分组、8 个未归类。
  未读取正文或工具输出，未把真实会话 ID 写入仓库。
- 本轮尝试启动 0018 的 QA 真实窗口时，桌面控制工具的系统授权请求超时并按工具要求停止重试，
  因此本轮没有额外的 0018 真实窗口截图；UI 行为由 React 测试覆盖，后端真实数据由上述只读探测覆盖。
