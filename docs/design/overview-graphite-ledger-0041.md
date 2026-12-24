# Overview Graphite Ledger：设计系统与视觉重构（0041）

> 0042 为该设计系统增加了可切换的 [Daylight Paper 浅色主题](daylight-paper-0042.md)；两套主题共用同一组语义变量名。

- 日期：2026-12-20
- 依据：已确认的 [Graphite Ledger 概念稿](../ux-audit/concepts/overview-graphite-ledger.html) 与 Design System 方案。
- 范围：产品桌面端的 Design Tokens、Overview 展示组件与 Overview 页面布局/样式；未修改数据库、Migration、Rust、API/IPC、采集逻辑、其他页面业务逻辑或路由。
- 数据源：继续只调用既有五条只读 IPC —— `listProjects`、`listTasks`、`listActivityEvents`、`getGitHubConnection`、`listSources`；没有新增请求、写入或假数据。

## 1. Design Tokens

### 1.1 色彩（Graphite / Slate / Muted Indigo / Sage / Warm Amber）

Token 单一源：`apps/desktop/src/design-tokens.css`。旧页面的 `--canvas`、`--surface-*`、`--ink-*`、`--primary*`、`--success`、`--danger` 等变量改为指向新 Token 的兼容别名，因此共享控件会继承基础色值；页面布局不在本轮迁移范围。

| Token | 值 | 用途 |
|---|---|---|
| `--ds-bg-canvas` | `#14171c` | 页面画布，不再使用纯黑 |
| `--ds-bg-sidebar` | `#101317` | 侧栏 |
| `--ds-surface` | `#1a1e24` | 主工作台表面 |
| `--ds-surface-raised` | `#20252c` | 抬起表面 / hover |
| `--ds-surface-active` | `#252b34` | 兼容旧 `--surface-3` |
| `--ds-surface-inset` | `#161a20` | Recent Activity 账本带 |
| `--ds-border` / `--ds-border-strong` | `#2a3038` / `#3a424d` | 发丝线与强调分隔 |
| `--ds-border-control` | `#626e7d` | 输入/按钮控件边界 |
| `--ds-text` / `--ds-text-secondary` / `--ds-text-muted` / `--ds-text-faint` | `#eef1f4` / `#c4cbd4` / `#949da8` / `#838d99` | 主/次/辅助/弱化文字 |
| `--ds-accent` / `--ds-accent-hover` | `#8b99e4` / `#a8b4f5` | 链接、选中、焦点、进行中 |
| `--ds-accent-solid` / `--ds-accent-solid-hover` | `#5967c4` / `#5060bf` | 主按钮底色（白色文字对比度约 5.05:1） |
| `--ds-accent-soft` | `rgba(139,153,228,.14)` | 选中导航与轻量强调 |
| `--ds-sage` | `#8db8a4` | 正常 / 干净 / 可用 |
| `--ds-amber` | `#d7b384` | 提醒 / 变更 / 过期 |
| `--ds-red` | `#d98b85` | 错误 / 冲突 |

关键文字组合在 `--ds-surface` 上的对比度均超过 4.5:1（主文字约 14.76:1、次级 10.23:1、辅助 6.09:1、弱化 4.97:1、accent 6.19:1、sage 7.59:1、amber 8.50:1、red 6.36:1）。边框不承担正文对比任务。

### 1.2 字体与间距

- Sans / Display / Mono 均为本地回退栈，不加载远程字体。
- 页面欢迎语 34px/600、窄屏 30px；Section 标题 20px/600；项目名 17px/600；任务标题 15px/500；事件标题 14px/500；元数据 12–13.5px；Mono 仅用于分支/时间/数字（11–12px）。
- 中文为默认正文语言；不使用装饰性全大写英文 eyebrow。正文基色 `--ds-text-secondary`，时间/弱化信息为 faint。
- 间距为 4px 网格：4 / 8 / 12 / 16 / 20 / 24 / 32 / 40 / 48 / 64；圆角 6 / 10 / 14px，pill 仅用于兼容旧共享控件。
- 主表面无阴影、无渐变、无发光；动效仅用于容器切换/刷新指示，遵循 `prefers-reduced-motion`。

## 2. 组件系统

组件文件：`apps/desktop/src/overview/OverviewComponents.tsx`；样式：`apps/desktop/src/overview/overview.css`。它们只做展示，不读取 API，数据仍由既有 `overviewModel.ts` 的纯函数提供。

| 组件 | 职责 |
|---|---|
| `SectionHeader` | 中文标题、可选真实计数说明（如「3 个活跃项目」）、右侧文字入口；无英文装饰标签。 |
| `StatusIndicator` | 6px 状态点 + 文字，覆盖 neutral / success / attention / danger / accent；状态从不只靠颜色。 |
| `ProjectItem` | 项目名（链接）→ 分支/工作区状态 → 最近提交摘要与相对时间；**不在概览行显示短哈希、路径数量或最近活动元数据行**，保持两行、开阔行距。 |
| `TaskItem` | 状态环（待办空心、进行中靛蓝、待评审暖色）→ 任务标题 → 中文状态 + 截止日期；不展示优先级/原始状态小字。 |
| `ActivityItem` | 单行时间线：发生时间、节点、来源、标题、项目、检测时间；窄屏变为三行；保留 `data-event-id` / `data-event-type`。详情写入可访问文本与 `title`，不挤占主视觉。 |
| `EmptyState` | 单行/紧凑空状态，标题 + 一句说明 + 一个入口；不再用大号 StatePanel 填充 Agent/无活动区域。 |
| `SourceStatus` | 组分隔、来源名、状态点与状态文字；GitHub 连接可跳转 `/github`，底部保留来源设置入口。 |

## 3. Overview 布局与真实数据语义

1. **顶部 Header**：本地日期与小时级欢迎语（早上/中午/下午/晚上好），右侧「HH:mm 更新」与可键盘操作的刷新按钮。没有 `Overview` 大号标题，也没有说明性长段落。
2. **Needs Attention**：横向单条带，无卡片外壳。无事项且读取完整时收敛为一行；有事项时以扁平行展示；默认最多展示 2 条，其余通过「查看全部 N 项 / 收起」原地展开；加载中、初始失败、刷新失败不会显示「当前没有需要关注的事项」。
   - 来源提醒展示来源名、原因、时间与「查看来源」→ `/settings`；Task 提醒展示逾期标题、项目、截止日期与「查看 Task」→ `/tasks`；已解析 Project 可直接进入项目详情。
3. **主工作台**：仅使用一个表面（`--ds-surface` + 1px 边框 + 14px 圆角），内部两栏；左栏约 2/3（My Projects），右栏约 1/3（Today's Tasks + AI Coding）。宽屏高 `1424px` 窗口时内容面板宽约 1124px；在更宽窗口中内容上限为 1440px（含左右 32px padding，实际内容 1376px）。不设固定卡片高度。
4. **My Projects**：沿用原资格/排序/真实证据规则，最多 4 项（2026-12-25 由 5 收紧）；展示项目名、分支、工作区状态、最近提交摘要与时间、项目详情入口。失联/归档/无证据项目仍排除，非 Git 与未读取状态仍如实说明。
5. **Today's Tasks**：沿用「今天到期或今天创建」的本机日历日规则与未删除过滤，列表最多 3 条未完成任务；展示状态与截止日期；保留 Tasks 看板入口；空态区分无 Task、无今日 Task、今日均已结束。首页没有完整状态分布。
6. **AI Coding**：作为右栏辅助小模块（`查看 Agents →`），已接入真实 `listAgents()`：显示已启用 Provider 的最近 3 条真实会话（Provider + 时间），缺失标题显示“未提供会话标题”，不虚构状态/指标。详见 [overview-refresh-and-ui-fixes-2026-12-25.md](overview-refresh-and-ui-fixes-2026-12-25.md)。
7. **Recent Activity**：底部无圆角账本式时间线带；按本机日期分组、组内保持原有事件时间倒序，保留已知发生时间（左列）与 DevDesk 检测时间（右列）的区别、历史回填标记、未知发生时间独立分区、按 id 去重与已知 5/未知 3 的展示上限。来源使用 Task/Git/GitHub/Agent 文本，不滥用彩色 Badge。
8. **数据源状态**：底部纯文字状态行；GitHub 连接（含重新授权的真实错误）与每个真实 Source 的健康/鲜度/同步摘要紧凑展示；保持初始错误、刷新失败保旧、重试与来源设置入口。
9. **错误与刷新**：保留 `Promise.allSettled`、六条读取请求（新增 `listAgents`）各一次、旧数据保留、`role=alert`、stale 提示、刷新状态与请求序号守卫；2026-12-25 起进入页面与每 10 分钟还会静默刷新相关 Source 并重读，详见 [overview-refresh-and-ui-fixes-2026-12-25.md](overview-refresh-and-ui-fixes-2026-12-25.md)。

## 4. 响应式与可访问性

- `>1120px`：双栏主工作台（左项目、右任务/AI）。
- `≤1120px`：单栏，顺序 My Projects → Today's Tasks → AI Coding → Recent Activity → Source Footer。
- `≤960px`：Activity 从六列单行切换为「时间 + 轨道 + 标题/来源/项目/检测」三行结构。
- `≤760px`：应用壳顶部导航，页面内边距 18px，问候语 30px，所有元数据换行；`≤520px` 进一步收敛标题与操作间距。
- 焦点环 `2px --ds-accent-hover`；标题层级唯一 `h1`；每个主要区域有可访问名称；所有链接真实 `href`；状态点/状态环均带文字；关键交互目标 ≥28px（高密度桌面）并在窄屏保持可点。

## 5. 验证与真实运行证据

### 自动检查

- `pnpm --dir apps/desktop exec tsc --noEmit`：通过。
- `pnpm --dir apps/desktop exec vitest run src/Overview.test.tsx src/pages/overviewModel.test.ts src/overview/overviewFormat.test.ts`：**3 files / 46 tests passed**。
- 全量前端：`pnpm --dir apps/desktop exec vitest run --maxWorkers=2 --testTimeout=20000`：**23 files / 367 tests passed**。
- `pnpm --dir apps/desktop build`：TypeScript + Vite 构建通过；仅有既有的 >500kB chunk 体积提示。
- `pnpm --dir apps/desktop tauri build --no-bundle`：release 构建通过（`CARGO_TARGET_DIR=C:\Users\asd11\AppData\Local\Temp\devdesk-targets\0016-release-fresh`，release profile；复用前确认 target 中 `libsqlite3-sys` 的 `out/bindgen.rs` 存在，且没有其他任务正在使用此 target）。
- 未修改 Rust，因此没有重复运行全量 Rust 套件。
- `pnpm test:board`：19 项中 18 项通过；`round-trips CRLF and changes only the intended status and checkbox lines` 失败，原因是测试内 0003 的旧 fixture 与当前 main 中 0003 已 done 的真实工单不一致。已在未改动的 main 上单独复跑确认同一失败，与 0041 改动无关。

### 真实桌面窗口

使用最终 release exe 启动真实 Tauri 应用，读取本机数据库，不使用任何 Mock 或注入：

- 本机真实内容：3 个活跃项目（`devdesk-github-test`、`todo`、`carr_demo`）、1 个今日未完成任务（`test1`）、5 条可见 Recent Activity（4 条今天 + 1 条昨天，另有 90 条更早记录可按入口查看）、2 条 Needs Attention 提醒、GitHub 已连接、AI Coding 无 Session 数据。
- 桌面窗口（外宽 1440×1200，WebView 内宽 1424×1161）：无横向/纵向溢出，完整显示 Header、Attention、三项目主工作台、Activity 与数据源 Footer。
- 缩窄窗口（外宽 760×1860，WebView 内宽 744×1821）：无横向溢出，单栏阅读顺序正常，Activity 三行行式时间线与 Source Footer 自然换行。
- 额外视口检查（WebView 内宽 1784px）：页面内容居中，主工作台宽度为 1376px = 1440 − 2×32px padding，符合最大内容宽度约束。

截图：

- [桌面真实运行图](evidence/overview-graphite-ledger-desktop.png)
- [760px 外宽真实运行图](evidence/overview-graphite-ledger-narrow.png)

## 6. 已知限制与后续

- 当前没有 AgentSession 读取入口；AI Coding 模块保持真实、紧凑的 unavailable 行。接入真实 Session API 后可在同位置展示最近 2–3 条会话。
- 本轮只重排 Overview；其他页面的布局与业务逻辑不变，会通过兼容变量继承新的基础色值。旧页面中仍存在的少量硬编码状态色留待后续逐页迁移。
- 首页不提供每 Task / 每 Source 的独立详情路由；提醒按对应页面跳转（Sources → Settings，Task → Tasks 看板，Project → Project 详情），未新增路由或修改其他页面。
- 首页概览项目行按确认后的概念稿去掉了短哈希、路径数量、最近活动元数据行；这些信息仍在 Project 详情/Projects 页面与底层数据中。
- Task 状态转换等部分详情文本保留在可访问文本与 tooltip 中，完整事件证据仍可进入 Activity 页面查看。
