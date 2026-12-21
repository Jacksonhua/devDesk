# Activity Graphite Ledger：时间线与只读详情抽屉（0052）

- 日期：2026-12-21
- 依据：已确认的 [Activity 重构概念稿](../ux-audit/concepts/activity-graphite-ledger.html) 与 [审查设计说明](../ux-audit/concepts/activity-graphite-ledger-notes.md)。
- 范围：`ActivityPage.tsx`、新增 `src/activity/` 展示层与样式、Activity 测试、相关文档；未修改数据库、Migration、Rust、API/IPC、采集逻辑、其他页面业务或路由。
- 数据源：继续只调用既有 `listActivityEvents()` 与 `listProjects()`；不新增读写 API，不使用 Mock 数据运行页面。

## 1. 实现结构

| 文件 | 作用 |
|---|---|
| `pages/ActivityPage.tsx` | 页面壳、两条既有读取、加载/错误/刷新、范围状态、展示层筛选状态、只读详情抽屉开关 |
| `activity/activityPresentation.ts` | 纯展示 helper：图标/色调映射、Task/Git/GitHub 的关键变化、短 hash、项目/类型选项、展示层过滤、范围摘要、原始 payload 格式化 |
| `activity/ActivityTimeline.tsx` | 按本地日期分组的平面台账行、未知发生时间独立分区、空状态 |
| `activity/ActivityDetailDrawer.tsx` | 只读右侧抽屉；完整字段、两个时间语义、原始标题/描述/JSON、Escape/Tab/焦点恢复 |
| `activity/ActivityEventIcon.tsx` | 按事件类型映射 Lucide 图标；语义色块仅 28px |
| `activity/activity.css` | 页面范围样式；全部来自 `design-tokens.css`，无硬编码颜色；沿用 Graphite Ledger / Daylight Paper |

`activityModel.ts` 与 `activityFormat.ts` 未修改：范围计算、本地日期分桶、已知/未知排序、Task 描述与时间真实性保留原实现。

## 2. 页面和行为

### 2.1 Header 与工具栏

- `h1 Activity`（34px，本地 token），短中文描述「查看项目、任务与代码库最近发生的变化。」，右侧更新时间、`ThemeToggleButton`、刷新按钮，与 Overview/Projects 的 Header 节奏一致。去掉旧英文 eyebrow 与长说明。
- 时间范围：保留 `今天 / 昨天 / 本周 / 自定义范围`，按钮 `aria-pressed`，默认 `今天`；自定义起止日期字段、校验和错误语义沿用 `resolveActivityRange`。
- 搜索框（`搜索活动`）：匹配事件标题、原始标题、描述、展示标题、关键变化、项目名、原始 type/source 与短 hash，大小写不敏感；不改变后端查询。
- 事件类型下拉：`全部类型 / Git / Task / GitHub / Agent / System`，如读结果出现未来来源类型则自动追加并显示原值。
- 项目下拉：`全部项目` + 读结果中实际出现且可归属的项目 + `未关联项目` / `未知项目`（如存在）。归档项目标注「已归档」，不隐藏真实事件。
- 范围摘要压成一行：`本周 12月14日 – 12月20日`、`今天 12月16日` 等 + 当前已确认活动条数（`N 条活动`）。未知事件不计数在内，在独立分区标注数量与「不计入上方日期范围」。
- 所有筛选仅作用于 `ActivityView` 的副本：先由原有 `buildActivityView(events, range)` 得到范围/日期桶，再按搜索/类型/项目过滤日期桶中的事件；未知事件单独过滤后仍放在独立的「发生时间未知」区，绝不进入日期桶。输入 `ActivityView` 不被修改。

### 2.2 日期时间线

- 取消旧 `activity-card` 每事件大卡片；列表是平面行，仅极淡行分隔线与组头细线。
- 行布局：`发生时间（或 检测 HH:mm）` → 28px 图标/时间线轨道 → 标题 + 关键变化 → 项目（+ 可选 `历史回填` 与 Git 短 hash）。
- 日期组头视觉：「今天」/「昨天」/ 更早日期（短日期 + 周几），右侧真实条数；标题保留旧的 accessible name（如 `今天 · 2026-12-16`），视觉上省略 `· 2026-` 等冗余年份前缀，与概念稿一致。
- 图标映射：Git commit `git-commit`（Indigo）、checkout `git-branch`、worktree `folder-git`；Task 创建/状态变更/完成/删除/恢复分别为 plus/dot/check/trash/rotate（Sage/中性）；GitHub PR 为 pull-request/merge、Issue 关闭为 circle-check；未知/未来类型为中性 `circle-help`，不硬造语义。
- 标题由既有 `describeActivityEvent` 给出，保持 Task 原始标题快照、Git 提交主题、GitHub 共享标题与未知来源的诚实 fallback。
- 关键变化由 `describeActivityChange` 做展示层提取：Task 只使用受控/校验后的状态字段映射成中文（如 `待办 → 待评审`）；原始 payload 损坏时继续保留既有 `describeActivityEvent` 的诚实 fallback；GitHub 只从既有描述中明确前缀「观察到的变化：」提取，不从其它文字推断；Git 递归/工作区变化由既有 `describeActivityEvent` 的 detail 给出。
- 列表行不显示 UUID、完整 OID、raw `eventType`、`timeSource`、Source Object ID、dedupeKey、payload JSON、来源 raw 类型、Task payload；它们全部可在抽屉中查看。Git 仅显示既有校验过的短 hash（8 位）；Task 状态行不再重复 `IN_PROGRESS ·` 这类原值，只显示中文状态变化。
- 行是原生 `<button aria-haspopup="dialog">`，有描述标题/变化/项目/时间与「打开详情」的可访问名称，支持 Tab/Enter/Space。行 hover 有 surface 变化，无重阴影/渐变。

### 2.3 未知发生时间分区

- 沿用 `buildActivityView` 的 `unknown`：单列在日期组之后、独立标题 `发生时间未知`，说明「未确认发生时间的记录不会放入任何日期分组；这里只显示 DevDesk 检测时间。」并标注条数与「不计入上方日期范围」。
- 行内时间列显示 `检测 HH:mm`（不是 `发生于`）；图标块/时间用 Amber 语义色（不是仅颜色：有「检测」文字）。
- 自定义 / 今天 / 昨天 / 本周切换或展示层筛选都不会把未知记录放进任何 `data-date` 日期组。
- 只有已确认发生时间（在所选范围内）的条数计入摘要 `N 条活动`；没有已知事件但存在未知观察时，空态明确说明另有 N 条未知观察，且下方仍展示未知区。

### 2.4 只读详情抽屉

- 点击任意行打开右滑/右侧只读抽屉：`role=dialog`、`aria-modal=true`、`aria-labelledby`，桌面宽度 `min(468px, 100vw)`，窄屏自适应，内部滚动，无写入/修改/删除控件。
- 顶部：语义图标 + 事件类别（如 `Git · 提交`）+ 关闭按钮（`aria-label=关闭活动详情`）。标题与时间线使用同一 `describeActivityEvent` headline。
- 时间区固定两个字段：
  - **发生于**：`occurredAt` 本地完整时间 + 原始 UTC ISO；未知时显示 `发生时间未知` 与 `occurredAt = null；不能归入日期分组`，没有 `<time>`。
  - **DevDesk 记录于**：`collectedAt` 本地完整时间 + 原始 UTC ISO，标注 `collectedAt`。
  - 模型没有独立的 `recordedAt` 字段，本实现不臆造；`collectedAt` 呈现为 DevDesk 记录/确认时间。
- 回填/未知解释：历史回填显示「发生时间来自来源提供的历史记录，不代表 DevDesk 刚刚观察到它」；未知发生时间显示「仅检测到…collectedAt 仅表示 DevDesk 记录时间」。
- 「事件信息」保留：事件来源（中文+raw）、项目（真实归属）、事件类型（类别+raw）、时间来源（raw + 可选中文说明，未知/null 如实显示）、Source Object ID、Event ID、Dedupe Key。
- 「原始事件信息」保留：原始标题、原始描述（null 显示 `无（null）`，空字符串显示「（空字符串）」）、`payload_json` 只读代码块（合法 JSON 格式化展示，非法文本原样展示，null 显示 `无（null）`）。
- 交互：打开时焦点移入关闭按钮；Tab/Shift+Tab 限制在抽屉内；Escape、关闭按钮或遮罩点击关闭；关闭后触发行的焦点由清理逻辑恢复（若仍在 DOM）。
- 刷新后若当前选中事件不再存在，抽屉自动关闭；事件对象不会被写回或修改。

## 3. 设计 Tokens 与主题

- 使用 `design-tokens.css` 的 `--ds-bg-canvas`、`--ds-bg-sidebar`、`--ds-surface`、`--ds-surface-raised`、`--ds-surface-inset`、`--ds-border*`、`--ds-text*`、`--ds-accent*`、`--ds-sage/amber/red`、`--ds-sage-bg`、`--ds-attention-bg`、`--ds-border-soft/faint`、`--ds-rail`；无新增颜色变量或硬编码色值（Activity CSS 测试检查）。
- 主题切换使用共享 `ThemeToggleButton`，位于 Activity Header 操作区；Graphite（暗）与 Daylight（浅）都通过同一语义 token 切换，不需要 Activity 条件逻辑。
- 响应式：>1120px 单行工具栏 + 四列行（时间/轨道/内容/项目）；≤900px 工具栏换行（范围整行、搜索整行、类型+项目两列）；≤760px 事件行变成三行/网格区域 `time rail content` + `time rail project`；≤520px 抽屉属性列表折叠为单列、时间字段换窄列；≤380px 范围按钮换行。所有关键区域 `min-width:0` 与 `overflow-wrap:anywhere`，无横向溢出。

## 4. 测试与构建

- `pnpm --dir apps/desktop exec tsc --noEmit`：通过。
- `pnpm --dir apps/desktop exec vitest run src/activity/activityPresentation.test.ts src/Activity.test.tsx`：**2 files / 29 tests passed**（页面 21 项、展示 helper 8 项）。
- `pnpm --dir apps/desktop exec vitest run src/activityModel.test.ts src/activityFormat.test.ts`：**2 files / 29 tests passed**（旧模型/格式化测试保持通过；未修改这两个模块）。
- `pnpm --dir apps/desktop exec vitest run --maxWorkers=2 --testTimeout=20000`：**29 files / 416 tests passed**。
- `pnpm --dir apps/desktop build`：TypeScript + Vite 生产构建通过；仅有既有的 >500kB chunk 大小警告。
- `pnpm --dir apps/desktop tauri build --no-bundle`：通过（使用独立 `CARGO_TARGET_DIR=C:\Users\asd11\AppData\Local\Temp\devdesk-targets\0052-release`，release profile；原共享 target 的 `libsqlite3-sys` bindgen 文件缺失，按 0016 约束换用独立 target，未清共享目录）。
- 未修改 Rust，所以没有重复运行全量 Rust 套件。

测试覆盖（除旧 Activity model/format 原测试外）：读取与加载顺序、空状态、读错误/重试、部分来源/项目上下文失败、范围切换不重复请求、无写 API、今天/昨天/本周/自定义本地日历边界（跨午夜、周一/周日边界）、已知排序与未知排序、未知独立分区/不计范围/可行性、Task 五种事件、Git commit + 回填 + 短/长 OID、Git 检出/工作区未知时间、GitHub PR opened/merged/updated/issue closed 时间语义、未来/未知来源 fallback、搜索/类型/项目筛选、抽屉完整字段与 raw payload、Escape/Tab/焦点恢复、关闭按钮/遮罩、tokenized CSS 与窄屏规则。

## 5. 真实运行验证

使用最终 release exe（`C:\Users\asd11\AppData\Local\Temp\devdesk-targets\0052-release\release\devdesk.exe`）启动真实 Tauri 应用，独立临时 WebView2 profile + CDP 仅用于窗口尺寸、截图和点击查看；窗口启动时使用当前本机数据库，未注入数据：

- 真实本机：`activity_events` 共 131 条（其中 91 条 `GIT_COMMIT_CREATED` 均回填、32 条 `TASK_STATUS_CHANGED`、5 条 `TASK_CREATED`、3 条 `TASK_COMPLETED`），Projects 3 个；跨午夜后「昨天 12月21日」有 33 条，custom 12月19日–12月21日有 43 条、3 个日期组（12月19日有 Git 提交，12月20/21日有 Task 活动）。页面每行渲染为平面按钮，不是 `article.activity-card`。
- 在真实 WebView 点击主题按钮，Graphite ↔ Daylight 正常切换；实际筛选验证：事件类型=GIT 时今天为 0 条（空态显示），搜索 `test1` 时 9 条，切换到「昨天」显示 8 条（当时日期 12/21），自定义 12/19–12/21 显示 43 条、3 个日期组；清除筛选恢复。
- 点击真实 Git 提交行打开抽屉（event `b3702526-e9c7-493b-a47f-67d6f3974dc9`，提交 `test: update README on test-2 branch`）：显示历史回填说明、发生与记录时间不同（occurredAt 2026-12-19 13:13:04 / collectedAt 2026-12-20 19:15:35）、完整 Source Object ID、Event ID、Dedupe Key、原始标题、原始描述 `无（null）` 与 `payload_json 无（null）`；Escape 关闭后确认 `drawerOpen=false`。
- 宽窗口（外宽 1440×1200 / 内宽 1424×1161）：Daylight 与 Graphite 无横向溢出，三日期组自定义范围完整可滚；窄窗口（外宽 760×1750 / 内宽 744×1711）：单列工具栏与三行事件布局正常，`overflowX=false`。
- 截图均为真实运行画面，不是概念稿：

![Activity Daylight 宽屏真实运行](evidence/activity-daylight-desktop.png)

![Activity Graphite 宽屏真实运行](evidence/activity-graphite-desktop.png)

![Activity Daylight 只读详情抽屉真实运行](evidence/activity-daylight-drawer.png)

![Activity Daylight 窄窗口真实运行](evidence/activity-daylight-narrow.png)

## 6. 边界与说明

- 详情抽屉中「发生于」严格取 `occurredAt`；模型无 `recordedAt`，显示为「DevDesk 记录于」并标注 `collectedAt`，不冒充发生时间。
- 本机当前无 `occurredAt=null` 的 Activity 数据，未知分区的真实视觉状态用自动化测试与概念稿验证；实现和测试仍保持该分支（由既有模型测试 + 新增页面测试覆盖）。
- 因本机当前真实数据全部为 Task 活动与已回填 Git，概念稿中的混合示例事件只是静态概念；实际运行截图展示真实数据（Task 行、Git 提交抽屉与自定义范围三日期组）。
- 没有修改 Activity 的源数据、事件生产者、可见性规则或排序算法；`activityModel.ts` / `activityFormat.ts` 保留原实现，仅新增展示层 `activity/`。
