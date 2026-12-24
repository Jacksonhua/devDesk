# Agents 工作区整改（2026-12-24）

本次只调整 Agents 页面的信息呈现与操作入口，不改变 Provider 采集、0017 会话模型、0018 关联规则或外部只读边界。

## 1. 关联状态与统计口径

- 关联状态唯一来源是 `AgentSession.projectAssociation`，四值互斥：`AUTO`（自动关联）、`USER`（用户确认）、`CANDIDATE`（候选待确认）、`UNASSOCIATED`（未关联）。页面不按 `projectId` 是否为空推断归属，因此“待确认”虽然数据库 `project_id=NULL`，也单独计入候选桶，不会被算进未关联。
- 统计条展示四个桶与总数，四桶由同一枚举累加，`AUTO + USER + CANDIDATE + UNASSOCIATED === 总数` 在渲染前校验（不一致直接抛错而不是展示矛盾数字）。
- 待确认面板、筛选和行内徽标使用同一枚举，文案一致。

## 2. 生命周期状态与关联状态分离

- 行内“状态”列只显示 `AgentSession.status`（`ACTIVE` / `COMPLETED` / `FAILED` / `UNKNOWN`），其来源是 Provider 明确给出的生命周期证据；没有证据时为 `UNKNOWN`，详情抽屉显示“来源未提供会话级状态”。
- 页面不读取消息、文件时间或静默来推断完成/失败；Codex、OpenCode 的映射沿用 0019/0021，Claude Code 保持 `UNKNOWN`（0022）。
- 关联状态独立成列与抽屉徽标，两者互不覆盖。

## 3. 候选关联展示

- `AgentProjectCandidate` 新增只读字段 `basis` 与 `matchedPath`，由既有 `match_by_path` 与 Git common-dir 比较直接得出：
  - `PATH_ROOT`：工作目录正好是 Project 路径根（确定性）；
  - `PATH_ANCESTOR`：工作目录位于 Project 路径内（确定性）；
  - `GIT_COMMON`：仅共享 Git common dir（弱证据）。
- 确定性证据在唯一匹配时才由既有 reconcile 自动写入；页面对候选只展示“推荐 + 依据 + 匹配路径”，弱证据显式标注“弱证据”，确认或保持未关联都必须由用户点击。弱证据永远不会触发自动写入。
- “保持未关联”调用既有 `assignAgentSessionProject(null)`，写入 `USER` 决策，后续自动同步不会重新弹出同一候选。

## 4. Session 操作与详情

- 主操作：Provider 支持精确会话唤起的（当前为 Codex，且 readiness 通过）显示“打开”，点击调用既有受控命令；readiness 未通过时按钮禁用并在 `title`/抽屉中给出后端原因；不支持的 Provider 不渲染打开入口，主按钮退化为“详情”。
- 更多菜单：查看详情、修改项目归属、用 Codex 打开目录（Codex 且目录可用）、确认关联到推荐 Project、解除关联/保持未关联。解除关联仍走 `assignAgentSessionProject(null)`。
- Project 跳转：仅当关联为 `AUTO`/`USER`、Project 存在且为 active 时显示 “Project 详情” 链接（沿用 0057 规则）。
- 详情抽屉保留：Session ID、Provider、工作目录、来源时间、状态证据、项目归属与匹配依据，以及打开、修改归属、解除关联；不展示正文或内部排查信息。

## 5. 验证

- `apps/desktop/src-tauri/tests/agent_projects.rs`：同根候选带 `PATH_ROOT`，弱证据候选带 `GIT_COMMON`，且均带匹配路径；用户确认/保持未关联与自动同步不覆盖行为不变。
- `apps/desktop/src/AgentsPage.test.tsx`：四桶互斥合计、生命周期与关联独立、弱/强证据展示与两个动作、打开与降级、菜单与抽屉、筛选分页、刷新失败保留数据、错误重试。
- 前端构建与全量测试、Rust 相关测试见任务报告。
