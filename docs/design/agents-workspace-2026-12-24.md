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

## 6. 追加：对齐概念图的布局与筛选（同一工作树）

- 页头补上 `连接 · AGENTS` eyebrow 与全量“刷新来源”按钮：依次调用既有 `refreshSource` 刷新每个已启用来源，全部结束后重新读取 `listAgents` / `listProjects` / `getCodexOpenReadiness`；部分来源失败时在对应 Provider 卡片显示真实错误并保留其他结果，不打开任何外部应用。移除了仅用于调试的“更新时间”文字。
- 概览收敛为概念图的三张卡：已连接 Provider（已启用且健康）、已采集 Session（按 Provider 分列）、待确认关联（同时列出自动关联 / 用户确认 / 未关联并写明“四类互斥 · 合计 = 全部会话”）。四项计数仍由同一个 `projectAssociation` 枚举累加并校验和。
- Provider 卡片改成概念图的三段式：图标+名称+可用状态、最近同步时间与启用开关，底部为刷新/打开应用/诊断操作；健康与鲜度诊断默认折叠，点“诊断”才展开。未接入精确打开能力的 Provider 只提供实际存在的操作。
- Session 工作区新增 **Provider 筛选**、**Project 筛选**（未分配 Project，含候选待确认）与**关联状态筛选**，三者与搜索、排序、分页组合；提供“最近活动 / 最早活动 / 来源时间”排序与“清除筛选”。“只看待确认”或空待确认区的“查看未关联”会同时重置其它筛选条件。会话计数在筛选时显示 `命中数 / 全量`。
- Project 列改为“文件夹图标 + Project 名”作为 Project 详情链接（仅 `AUTO`/`USER` 且 Project 为 active）；无链接的归档/候选/未关联仅展示文字，不再堆叠第二个链接文字。行内“状态”列始终是生命周期状态，关联徽标独立一列。
- `apps/desktop/src/AgentsPage.test.tsx` 追加 Provider/Project 组合筛选、清除筛选、待确认快捷筛选、三种排序、页头批量刷新与部分失败、Provider 开关、诊断展开、应用打开失败、Project 链接条件等回归用例；真实窗口验证 Provider 筛选后只显示该 Provider 的会话并显示 `命中数 / 全量`。

## 7. 最终整改：全 Provider 打开、最高版本 Codex、移除 Session 生命周期状态展示

本节取代前文第 2、4 节及第 6 节中关于“仅 Codex 可打开”“按元数据版本白名单禁用打开”“表格/抽屉展示生命周期状态”的描述。

- **所有已接入 Provider 均可打开**：后端 `external_open` 改为 Provider 注册表/启动计划。Agents 的卡片统一显示“打开应用”，行内的“打开”与菜单中的“用 {Provider} 打开目录”对所有 Provider 开放，是否可用完全由 `get_agent_open_readiness` 按 `providerKey` 返回的 `app / sessions / directory` 决定；UI 不再出现 `providerKey === 'codex'` 分支。新增 Provider 只实现采集 Adapter 并在后端注册启动计划，未注册时卡片/筛选/统计仍正常，打开按钮不可用并显示后端原因。
  - Codex：`codex.exe app`；会话 `codex.exe resume --all <id>`；目录 `codex.exe app <dir>`。
  - OpenCode：`OpenCode.exe`（桌面应用）；会话 `opencode-cli.exe --session <id>`；目录 `opencode-cli.exe`，`current_dir` 为已校验目录，新控制台。
  - Claude Code：`claude.exe`（交互模式）；会话 `claude.exe --resume <id>`；目录 `claude.exe`，`current_dir` 为已校验目录，新控制台。
  - 详见 [ADR-0024](../../DevDesk_Documentation/adr/0024-provider-independent-explicit-open.md)。命令重命名为 `get_agent_open_readiness` / `open_agent_app(providerKey)` / `open_agent_session(sessionId)` / `open_agent_session_directory(sessionId)`；旧 Codex 专用命令移除。
- **Codex 不再按版本来判断能否打开**：`agent_open_readiness` 不调用 `AgentDetection` 或 CLI `--version`；`launchers_for_key("codex")` 直接选择本机最高已安装的 `OpenAI.Codex_*` 包（列出全部已安装包，在 Rust 中按数值版本比较，读取不到目录时回退到 `Get-AppxPackage` 全量列表），解析其 `app/resources/codex.exe`。元数据解析/同步的受支持版本白名单只影响 Source Health 与解析，不再拦住打开。找不到应用才禁用；启动失败 `agent-open-failed` 在卡片/行/抽屉显示真实错误。
- **概览口径**：“已连接 PROVIDER” 按 `source.enabled` 计数，健康状态另列（`healthy / enabled`），避免“元数据格式未验证但应用可打开”的 Codex 被误认为未连接；“已采集 SESSION / 待确认关联 / 自动 / 用户确认 / 未关联”均仍来自同一批 Session 枚举。
- **不再展示 Session 生命周期状态**：Agents 表格去掉“状态”列与徽标，详情抽屉去掉状态徽标与“状态证据”；Project 详情的 Agent 会话列表与 Task 关联区块也移除了状态徽标。后端 `status/status_native/status_observed_at` 与既有采集/Activity 规则不动，只是 UI 不再把各 Provider 语义不一致的状态呈现为统一结论。关联状态（AUTO/USER/CANDIDATE/UNASSOCIATED）保持独立，仍是唯一用于概览统计的枚举。
- **测试**：`external_open.rs` 6 个单测覆盖三 Provider 的应用/会话/目录计划、参数固定性、未知 Provider、无效 ID/目录、只读 readiness（不启动真实进程）；`AgentsPage.test.tsx` 15 个用例更新为全 Provider 打开、禁用原因、缺省/不可用 readiness；状态展示相关断言改为“不展示”。全量前端测试与 Rust 测试、构建结果见最终汇报。
- **真实检查边界**：不点击会真正启动三个应用的按钮；验证通过构建后的真实页面确认三个 Provider 卡片都有“打开应用”、Codex 来源健康仍为 `UNSUPPORTED` 但打开 readiness 不再受版本白名单影响（真实调用 `get_agent_open_readiness` 并核对页面按钮状态）。实际启动状态由 `open_agent_*` 返回 `agent-open-failed` 时在 UI 展示。

## 8. 最终口径：桌面应用优先 + 详情 Drawer 双通道

- **默认规则（所有已接入 Provider，含未来接入）**：有桌面应用的 Provider 默认打开桌面应用；只有没有桌面应用的 Provider 才默认 CLI。`ProviderOpenReadiness.defaultMethod` 由后端能力决定：Codex、OpenCode 为 `desktop`，Claude Code 为 `cli`。Provider 声明提供桌面应用但其桌面目标缺失时，默认仍为 `desktop` 并显示 `desktop-app-not-found` 原因，不静默回退到 CLI；CLI 只在详情里作为独立通道按自身可用性显示。
- `open_agent_app(providerKey)` 使用默认应用通道；`open_agent_session(sessionId, method?)` 不传 method 使用默认通道，传入 `desktop` 或 `cli` 可显式选择；`open_agent_session_directory(sessionId)` 使用默认通道。`api.ts` 的 `openAgentSession(sessionId, method?)` 按此传参（不传时 Tauri 参数中无 `method`）。
- **卡片 / 会话行**：卡片仍只有一个“打开应用”；列表行仍只有一个“打开”。两者都走 `defaultMethod`。Codex/OpenCode 行内打开为桌面应用（不定位到具体会话），Claude Code 行内打开为 CLI 新控制台。可用 `title` 说明所选默认方式；不可用时按钮禁用并显示真实原因。
- **详情 Drawer「打开方式」**：同时显示两种入口并标记“默认”：`打开 {Provider} 桌面应用` 与 `在终端中继续会话（CLI）`。每个入口有自己的可用性/原因与错误提示；桌面入口说明“打开桌面应用本身，不会定位到这条会话”，CLI 入口说明“将在新终端中精确恢复这条会话”。Claude Code 的桌面入口禁用并显示“Claude Code 未提供桌面应用，请使用 CLI。”；CLI 标记默认且启用。
- **打开目录**：默认通道为桌面时使用桌面方式（Codex `codex app <dir>`；OpenCode 桌面深链 `opencode://open-project?directory=<percent-encoded>`，由已安装 `OpenCode.exe` 接收，不附加 prompt），默认通道为 CLI 时（Claude Code）在对应目录启动 CLI。
- **只读/不扩采集不变**：仍只做参数计划与 spawn，不读取正文、不写库、不按元数据版本拦截打开。以上为最终 UI/UX 口径，覆盖第 7 节中与本节不一致的默认通道描述。

## 9. 2026-12-24 追加：Codex 显式标题、Codex 版本健康与工作区折叠恢复

- **OpenCode 标题**来自其数据库 `session_v2.title`（显式列）；Claude 标题来自 `ai-title` 记录；完整不缺。**Codex rollout 的 `session_meta` 没有标题字段**，Codex Desktop 显示的多数标题来自对话内容（实测 `state_5.sqlite.threads.title` 有 55/70 等于 `first_user_message`，长度最长 2613 字符）。按 metadata-only/不读正文约束，不读取 `title`、`preview`、`first_user_message`、任何 message 内容，也不从它们生成标题。
- Codex 还存在单独的显式名称元数据 `session_index.jsonl`（`id` + `thread_name`）。适配器只读这个文件名下的 `id`/`thread_name`：trim、非空、≤512 字符、无控制字符、最后一条同 id 生效；文件缺失/坏行/无匹配忽略。本机 33 条名称中 30 条匹配已同步 Codex 会话，因此这 30 条会显示显式名称，其余仍显示“未提供会话标题”。这是为什么有些 Codex 会话没有标题：来源没有给出显式名称，而桌面应用里的自动标题不应由 DevDesk 读取正文获得。
- **Codex 健康不再显示不支持**：已将本机安装的 `0.180.0-alpha.5.1` 加入 `SUPPORTED_CODEX_CLI_VERSIONS`（与已验证的 `.5` 同一补丁分支）；逐 rollout 的 `cli_version` 仍必须在该白名单内，Codex 不再因为 CLI 小版本升级导致 Source Health `UNSUPPORTED`。刷新后 Source Health 为 AVAILABLE，按真实 rollout 数据同步；打开入口自 ADR-0024 起已不使用该白名单。
- **恢复会话块内的工作区折叠分组**：在 “会话” 面板内按 `providerKey + sourceGroupKey` 分组，标题显示 `Provider / 工作区名称 · N 个会话`，点击 chevron 折叠/展开该组（`aria-expanded`、`aria-controls`），未命中工作区的归入“未归类”；组内仍按当前排序、过滤、搜索后的结果展示，行内仍保留 Project/Provider/最近活动/关联/操作列。**所有工作区默认折叠**：首次加载/刷新页面时只显示组头与会话数量，不渲染任何组内会话行；只有用户显式点击的组才展开，展开状态按组 key 保留，筛选或刷新不会重置用户选择。分页按整组划分（超大组独占一页，组不会被拆到两页）；折叠组只占一个分页位，展开组按该组会话数占位，本页计数按该页包含的组会话总数显示。筛选/搜索不会丢失分组，组标题仍可由键盘操作。对应样式 `.agents-workspace-*`、测试 `groups sessions into collapsible per-provider workspace blocks`。

## 10. 2026-12-24 最终界面：移除三张概览汇总卡，Provider 卡片宽屏四列

- 用户确认移除原先的三张汇总面板（已连接 PROVIDER / 已采集 SESSION / 待确认关联）。它们与下方信息重复：Provider 名称、健康状态、会话数与最近同步已在每张 Provider 卡片中；全部会话数在“会话”标题和筛选命中 `命中 / 全量` 中；待确认项目关联在待确认面板标题中；各行保留自己的关联徽标。本节的移除口径覆盖第 6、7 节中关于三张概览卡的布局描述。
- 保留 `PendingPanel` 的待确认列表/空态与 `查看未关联` 动作、Provider 卡片与全部筛选/排序/分页能力；`AgentsPage` 不再渲染 `StatsBar` / `.agents-stats`，也不再单独展示四类关联的全局汇总数字。`pendingEntries` 仍按 `projectAssociation === CANDIDATE` 筛出；`source.enabled` 与 Source health 仍只影响真实卡片的显示与操作。
- Provider 卡片网格改为宽屏四列一排（默认 `repeat(4, minmax(0, 1fr))`）；视口 ≤1239px 时两列，≤900px 时单列，≤760px 的移动布局沿用原规则。为让 1265px 宽窗口下的四张卡不换行、不溢出，卡片头部、三列事实与底部操作使用紧凑间距和字号；名称过长时单行省略，时钟文本不换行。窗口较窄时回退两列，不强行压缩可读性。
- 测试更新：原先的“四桶互斥汇总”用例改为断言旧的概览区域与文案不存在，同时继续断言每行恰好一个互斥的关联徽标、Provider 卡片与会话标题仍在；空 Provider 摘要仍断言“会话0”。真实窗口检查覆盖四张卡同一行、无横向溢出、移除汇总卡后的首屏高度。
