# Daylight Paper：可切换的暖色浅色主题（0042）

> 0043 细化：主题切换从侧栏整行导航项移除，改为页面 Header 右上角操作区的 34×34 紧凑图标按钮；Overview、共享 `PageHeader` 页面与 Settings 均已接入，见本文第 2 节与第 5 节。

- 日期：2026-12-20
- 参考：用户提供的暖米色 / 柔白卡片 / 深蓝灰文字 / 低饱和蓝主交互 / 暖琥珀提醒的 Dashboard 色系。
- 范围：主题 Token、全局主题切换与持久化、共享 CSS 状态色迁移、Overview 与共用应用壳的浅色适配、测试与真实运行截图。
- 未修改数据库、Migration、Rust、API/IPC、数据采集或业务数据语义；所有页面继续使用原有入口与只读数据。

## 1. 两套主题

| 角色 | Graphite Ledger（默认暗色） | Daylight Paper（浅色） |
|---|---|---|
| 页面画布 | `#14171c` | `#f1f0e8` |
| 侧栏 | `#101317` | `#eceae1` |
| 主表面 | `#1a1e24` | `#faf9f4` |
| 抬起表面 / hover | `#20252c` | `#ffffff` |
| 账本 / 内嵌表面 | `#161a20` | `#edebe2` |
| 发丝线 / 强调线 | `#2a3038` / `#3a424d` | `#dfddd4` / `#c8c7bc` |
| 主 / 次 / 弱化 / 时间文字 | `#eef1f4` / `#c4cbd4` / `#949da8` / `#838d99` | `#1c2637` / `#3d4859` / `#596575` / `#5d6875` |
| 主交互（链接/选中） | `#8b99e4` / `#a8b4f5` | `#2a5bb5` / `#1c4693` |
| 主交互实心底 | `#5967c4` / `#5060bf` | `#2d5fc3` / `#234ea6` |
| 主交互 soft | `rgba(139,153,228,.14)` | `#e6ecff` |
| 正常 Sage | `#8db8a4` | `#46715c` |
| 提醒 Amber | `#d7b384` | `#8f5a19` |
| 错误 Red | `#d98b85` | `#a34740` |

浅色主题的语义背景也有对应值：Attention `#faf1df`、Danger `#fbecea` / `#f6ddd9`、Sage `#e8f1e9` / `#b7cfb9`、Amber `#faf0dd` / `#fcf4e5`。两套主题使用**相同语义变量名**，因此组件和页面不需要主题条件分支。

`designTokens.test.ts` 会从 `design-tokens.css?raw` 读取两套主题，并校验：画布不是纯黑/纯白、两套语义色名一致、主/次/弱化文字在画布/表面/账本上 ≥4.5:1、主按钮文字、accent、sage/amber/red 及其 soft 背景组合均 ≥4.5:1。

## 2. 主题切换与持久化

- `apps/desktop/src/theme.ts`：
  - `readStoredTheme(storage)`：读取 `localStorage['devdesk.theme']`，只有 `'light'` 开启浅色；缺省/未知值回退 `'dark'`。
  - `applyStoredTheme()`：在 `main.tsx` 首屏渲染前把已存主题写入 `document.documentElement.dataset.theme`，避免浅色偏好先闪一帧暗色。
  - `applyTheme(theme)` / `persistTheme(theme)` / `nextTheme(theme)`：切换、应用、持久化；读取/写入 localStorage 都有 try/catch，存储不可用不会阻塞切换。
- `ThemeToggleButton.tsx` 是唯一的紧凑图标按钮：34×34px，只显示目标主题图标（暗色时太阳 /「切换到浅色主题」，浅色时月亮 /「切换到深色模式」），带 `title` 与 `aria-label`，hover/focus 使用共享 token。它出现在 Overview Header 右上角、共享 `PageHeader` 的右上操作区（通过 `ui.tsx` 自动加入）以及 Settings 顶部状态卡右上角操作组；侧栏与顶部换行导航不再有主题切换行。
- 切换只修改 `data-theme` / `color-scheme`，无需刷新页面；已通过真实 WebView2 的点击、刷新后恢复、再切回暗色验证。
- 默认仍为 Graphite 暗色，不自动跟随系统偏好；用户的选择在下次启动/刷新后保留。

## 3. 共享样式迁移

为避免浅色下只换背景而留下暗色块，以下 CSS 中的硬编码颜色都迁移成语义 token：

- `styles.css`：所有旧状态字面量（Success `#8acb95` / `#9ce0a6`、Warning `#e6b889` / `#d5a36f`、Danger `#e8a79f` / `#f1b1aa`、Saved 背景、警告/失联/GitHub scope 背景和边框、Saved 状态边框等）替换为 `--ds-sage` / `--ds-amber` / `--ds-red` 与对应 `*-bg` / `*-border`；主按钮和品牌图标使用 `--ds-on-accent`。
- `ui.css`：StatePanel 错误/权限态背景、Modal scrim 与阴影改为 `--ds-danger-bg*` / `--ds-attention-bg` / `--ds-scrim` / `--ds-shadow`。
- `overview.css`：Attention/错误背景、项目/任务/AI/Activity 分隔线、Activity 时间线轨道、错误表面、任务状态环改为语义 token（`--ds-attention-bg`、`--ds-danger-bg*`、`--ds-border-soft`、`--ds-border-faint`、`--ds-rail`、`--ds-task-progress-border`、`--ds-task-review-border`）。
- 检查结果：`apps/desktop/src` 下 CSS 的剩余字面量颜色只存在于 `design-tokens.css` 的主题定义；其他组件样式不再写死颜色。
- 紧凑 `theme-toggle` 使用 `ui.css` 中的共享图标按钮样式（34×34、8px 圆角、表面色与细边框）；窄屏 Header 操作区自动换行，按钮仍留在内容顶部操作区，不进入或挤压侧栏。

## 4. 自动测试与构建

- `pnpm --dir apps/desktop exec vitest run src/theme.test.ts src/ThemeToggle.test.tsx src/designTokens.test.ts`：**3 files / 8 tests passed**。
- 全量前端：`pnpm --dir apps/desktop exec vitest run --maxWorkers=2 --testTimeout=20000`：**26 files / 375 tests passed**。
- `pnpm --dir apps/desktop build`：TypeScript + Vite 生产构建通过（仅既有 >500kB chunk 提示）。
- `pnpm --dir apps/desktop tauri build --no-bundle`：release 构建通过（复用 `0016-release-fresh` release target，构建前确认 `libsqlite3-sys/out/bindgen.rs` 存在且无其他任务使用该 target）。
- 两处旧的 GitHub PR / Issue 测试使用了“页面上所有 button”的精确数组断言；因新增全局主题按钮，改为过滤导航 `.theme-toggle` 后断言页面自身的同步按钮，保留原页面行为验证。
- 未修改 Rust，因此没有重复运行全量 Rust 套件；任务看板工具测试的既有 `0003` CRLF fixture 失败与 0042 无关（0041 已确认并在 main 复现）。

## 5. 真实运行验证

使用最终 release exe 启动真实 Tauri 应用，WebView2 通过独立临时 profile 和 CDP 仅用于读取布局与截图；数据来自真实数据库。过程中实际点击全局主题切换按钮：

- **切换行为**：暗色 → 点击 → `data-theme=light`、`localStorage['devdesk.theme']='light'`、按钮变为「切换到深色主题」；刷新页面后仍为 light；再切回暗色刷新仍为 dark；最终恢复 light 用于 Daylight 截图。
- **Daylight Overview 宽桌面**（外宽 1440×1200 / WebView 内宽 1424×1161）：`overflowX=false`，画布 `rgb(241,240,232)`、文字 `rgb(28,38,55)`，页面完整无溢出。
- **Daylight Overview 窄窗口**（外宽 760×2030 / WebView 内宽 744×1991）：`overflowX=false`，单栏顺序与三行 Activity 布局正常，主题切换图标按钮位于 Header 的更新/刷新操作区。
- **其他页面回归抽查**：Daylight 下 Projects、Settings、Tasks、Activity 均无大面积残留暗色块；Settings/Tasks/Activity 的大面积暗背景扫描结果为空。
- **真实数据**：截图时本机有 3 个活跃项目、5 个今日未完成任务、2 条 Needs Attention 提醒、5 条可见 Recent Activity（今天 5 条；另有 94 条更早记录）；GitHub 已连接，AI Coding 仍诚实显示无 Session 数据。没有为截图注入数据。

真实截图：

- [Daylight Overview 宽桌面（1424×1161）](evidence/daylight-overview-desktop.png)
- [Daylight Overview 窄窗口（744×1991）](evidence/daylight-overview-narrow.png)
- [Header 右上角紧凑主题按钮真实截图裁剪（2× 放大）](evidence/daylight-theme-toggle-crop.png)

## 6. 已知边界

- 当前仅提供手动主题切换与本地持久化，不自动跟随系统外观。
- 浅色主题沿用 Daylight Paper 的暖色参考色系而非纯白；如需更低/更高对比度，应修改 `design-tokens.css` 的语义 token，不应在页面里写死颜色。
- Overview 的业务规则与布局未因本任务改变；浅色主题只替换 Token 和共享样式颜色。
