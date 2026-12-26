# DevDesk UI Design Direction

本仓库所有用户界面统一使用 **Awesome Design MD** 作为设计参考库。当前选定的风格是 **`linear.app`**（密集任务面板参考），原始样式依据位于：

`C:\Users\asd11\.agents\skills\awesome-design-md\design-md\linear.app\DESIGN.md`

本文件是项目级路由与约束，不复制整份样式库。实现前先读所选风格的 `DESIGN.md`，本文件的约束优先。0041 起产品桌面端使用 **Graphite Ledger** 设计系统，线性工具的结构感保留，但不再使用大面积纯黑画布。

## 视觉原则

- 画布 `#14171c`，侧栏 `#101317`，主表面 `#1a1e24`，抬起表面 `#20252c`，账本/内嵌表面 `#161a20`；用低对比细线（`#2a3038` / `#3a424d`）和细微明度差表达深度，不用大气渐变、光斑或厚重阴影。
- 主文字 `#eef1f4`，次级 `#c4cbd4`，弱化 `#949da8`，时间/短元数据 `#838d99`；保证关键文字在表面上的对比度 ≥4.5:1。
- **唯一品牌强调色**是 Muted Indigo：`#8b99e4` 用于链接、选中与进行中，主实心按钮 `#5967c4`（hover `#5060bf`）。Sage `#8db8a4` 仅用于正常/干净/可用，Warm Amber `#d7b384` 用于提醒/变更/过期，Red `#d98b85` 仅用于错误、冲突与严重异常。
- 标题使用较紧的负字距和 500–600 字重；项目名、任务标题、事件内容优先于技术元数据。编号、分支、短哈希、时间才使用等宽字体，不再让所有辅助文案变成小号 monospace，也不再使用装饰性全大写英文 eyebrow。采用本地／回退字体，不依赖远程字体。
- 卡片、输入和按钮使用克制圆角（6–14px）；不用胶囊主按钮、不使用大面积彩色 Badge。信息层级来自表面、间距、字重与留白，不靠装饰。
- 动效克制：只给 hover、焦点、展开等必要反馈。尊重 `prefers-reduced-motion`。
- 深色背景和文本、按钮要核对对比度；状态始终配合文字或图标，焦点环清晰可见。

## 品牌标志

- 矢量母版是 [docs/assets/brand/devdesk-mark.svg](docs/assets/brand/devdesk-mark.svg)；应用侧栏引用 [apps/desktop/src/assets/devdesk-mark.svg](apps/desktop/src/assets/devdesk-mark.svg)，两者必须保持逐字节一致。
- 标志由炭黑圆角底板（`#161a20`）与三片珊瑚面（`#ff6854` / `#ffb9ad` / `#ff8b78`）构成，底板发丝线为 `#2a3038`。珊瑚色是品牌标志及 README 品牌横幅的专用品牌色，不替代 Muted Indigo 的链接、选中态与主按钮语义。
- 不拉伸、旋转、拆分三片面、重新着色，不添加渐变、光晕或投影。最小使用尺寸为 16px，并保留 16px 栅格中的负空间；带字标组合时保留安全空间。
- 应用图标从 1024px 母版 `docs/assets/brand/devdesk-mark-1024.png` 经 `pnpm --dir apps/desktop exec tauri icon docs/assets/brand/devdesk-mark-1024.png --output apps/desktop/src-tauri/icons` 重新生成，`apps/desktop/app-icon.png` 使用同一母版渲染。README 品牌横幅使用 `docs/assets/readme/hero.zh.png` 与 `hero.en.png`，其 SVG 源位于 `docs/assets/brand/`。

## 双主题：Graphite Ledger / Daylight Paper

- **Graphite Ledger** 是默认暗色主题。**Daylight Paper** 是 0042 新增的浅色主题：暖米色画布、柔白表面、深蓝灰文字、低饱和蓝主交互和暖琥珀提醒，参考用户提供的暖色工作台色系，但不照搬其布局或组件。
- 主题切换入口是页面 Header 右上角操作区的紧凑图标按钮（34×34，太阳/月亮，仅图标，`aria-label` 说明目标主题）：Overview 的 `.ov-header-actions`、共享 `PageHeader` 的 `.ui-page-actions` 及 Settings 顶部状态卡的操作组渲染同一个 `ThemeToggleButton`；侧栏不再放主题切换行。点击即切换整个文档，无需刷新。选择写入 `localStorage` 的 `devdesk.theme`，重启和刷新后恢复。默认仍为 Graphite 暗色主题；存储不可用时回退到暗色且不阻止本次切换。
- 所有主题色由 `apps/desktop/src/design-tokens.css` 的语义 Token 管理；`document.documentElement.dataset.theme` 在 `dark` / `light` 间切换，`color-scheme` 同步切换。旧页面与新 Overview 都使用同一套语义 Token，不允许在组件中写死颜色。
- Daylight 关键色：画布 `#f1f0e8`、侧栏 `#eceae1`、主表面 `#faf9f4`、抬起表面 `#ffffff`、账本表面 `#edebe2`、发丝线 `#dfddd4` / `#c8c7bc`；主文字 `#1c2637`、次级 `#3d4859`、弱化 `#596575`、时间 `#5d6875`；主交互 `#2a5bb5`（hover `#1c4693`，实心 `#2d5fc3`，soft `#e6ecff`）；正常 Sage `#46715c`、提醒 Amber `#8f5a19`、错误 Red `#a34740`。关键文字在表面上的对比度均 ≥4.5:1，详细校验见 0042 文档与 `designTokens.test.ts`。
- 主题相关文件：`theme.ts`（读取/应用/持久化与切换）、`ThemeToggleButton.tsx`（紧凑按钮）、`ui.tsx`（PageHeader 自动加入按钮）、`OverviewPage.tsx` / `DiagnosticsPage.tsx`（各自 Header 操作区）、`main.tsx`（首屏前应用已保存主题）。完整规范见 [docs/design/daylight-paper-0042.md](docs/design/daylight-paper-0042.md)。

## 看板布局

- 桌面：顶栏 → 双列 hero（左标题，右总体进度）→ 五个里程碑进度 → 带筛选与搜索的任务账本。任务以密集行呈现，展开后左侧为描述与验收项、右侧为工作树／操作或阻断原因。
- ≤820px：hero 单列、里程碑两列、任务行减少次要列、详情纵向排列；主要可点击目标约 40–44px。
- 新建任务使用模态表单，保留清晰的标签、错误提示、焦点行为和 Escape 关闭能力。
- 颜色不是唯一状态线索；禁用按钮必须说明原因，不伪造可操作控件。

## 离线与组件

- 看板是自包含 HTML/CSS/JS；无远程图片、字体、脚本或 CDN。
- 静态 HTML 快照是只读的，不显示写入入口。通过本地看板服务访问时才提供可写操作。
- 产品 UI 的公式化 tokens 以 `apps/desktop/src/design-tokens.css` 为单一源（Graphite/Slate 色彩、字体、间距、圆角、兼容别名）；旧页面未重排的部分继续通过兼容别名读取，不再新增一套色板。本地工作流看板的对应 tokens 在 `tools/task-board/render.mjs`。

## 产品应用壳与共享控件

- 0037 已落地：左导航按「工作台 / 连接 / 系统」分组、统一 Lucide 图标；内容区只保留一个当前上下文，不叠加重复顶部操作栏。窄屏下导航变为换行标签，不移出视野。
- 所有业务页面使用 `apps/desktop/src/AppShell.tsx`、`pages/`、`ui.tsx` 和 `ui.css`；路由与文案元数据集中在 `navigation.ts`。不要为某个页面再建独立侧栏或复制一套 tokens。
- 共用基础：`Button`（primary／quiet／ghost）、`StatusBadge`（neutral／success／attention／info）、`PageHeader`、`StatePanel`（loading／empty／error／unavailable／permission-denied）、`TextField`、`SearchField`、`SelectField`、`TextAreaField`、`Modal`。原生控件通过 shared 风格类和焦点环保持一致。
- Overview 使用 `apps/desktop/src/overview/OverviewComponents.tsx` 的展示组件：`SectionHeader`、`StatusIndicator`、`ProjectItem`、`TaskItem`、`ActivityItem`、`EmptyState`、`SourceStatus`；只负责展示，不访问 API 或修改真实数据。完整规范见 [docs/design/overview-graphite-ledger-0041.md](docs/design/overview-graphite-ledger-0041.md)。
- Activity 使用 `apps/desktop/src/activity/` 的展示组件：`ActivityEventIcon`、`ActivityTimeline`、`ActivityDetailDrawer` 与纯 helper `activityPresentation.ts`。页面为日期分组平面台账行 + 右侧只读详情抽屉；保留原 `activityModel.ts` / `activityFormat.ts` 的范围、排序和时间真实性。完整规范见 [docs/design/activity-graphite-ledger-0052.md](docs/design/activity-graphite-ledger-0052.md)。
- 完整规范与扩展示例见 [docs/design/ui-foundation.md](docs/design/ui-foundation.md)。

## 外部设计参考

- **视频：**《为什么你用 AI 做出来的后台，总有一股模板味？》（阿帅实验室）— [用户分享链接](https://v.douyin.com/7x0yyFRDu68/)。它是启发材料，不是项目规范。
- 可借鉴的方向：左侧导航先统一图标、再按功能分组；精简顶部操作栏，减少重复页面入口，把全局搜索／消息／头像放到清晰位置；靠信息层级而不是装饰堆叠，去除“后台模板味”。
- 视频把具体行高、图标尺寸等作为它的示例；这些数值不强制照搬。与 `linear.app` 视觉依据或本文件冲突时，以本项目规范为准。吸收这些原则的工单是 0037。
