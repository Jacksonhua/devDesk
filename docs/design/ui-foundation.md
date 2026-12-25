# DevDesk 应用导航壳与共用 UI 基座（0037）

本文件记录产品界面的已落地基座，供 0003 之后的页面切片直接复用。视觉来源统一为 Awesome Design MD 的 `linear.app`；项目约束见 [DESIGN.md](../../DESIGN.md)，信息架构与状态原则见 [UI_UX_SPEC.md](../../DevDesk_Documentation/design/UI_UX_SPEC.md)。

## 1. 范围与边界

- **唯一应用壳：** `apps/desktop/src/AppShell.tsx`。左侧是持久导航，右侧是 `Outlet`；不在业务页面内再造第二套侧栏、全局头部或独立主题。
- **路由：** `apps/desktop/src/App.tsx` 用 `HashRouter` 承载，打包后的 Tauri 本地页面也稳定。`navigation.ts` 是路径、标签、图标、描述的单一注册表。
- **真实数据边界：** Settings 诊断页调用 0001/0002 的真实 IPC；`/projects` 与 `/projects/:projectId` 已由 0003 接入真实 Projects 数据；`/tasks` 已由 0006 接入真实 Task 看板数据（另见第 11–13 节）；`/activity` 已由 0009 接入只读 Activity 时间线（第 14 节）；`/github` 已由 0024–0026 接入真实的 GitHub 连接、同步范围选择与仓库快照；`/overview` 已由 0012 接入真实的 Project／Task／Activity 只读汇总与诚实的 GitHub／Agent 状态（第 16 节）。仅 Agents 仍诚实显示“尚未接入”，不调用数据库、不展示假统计、不从 mock 初始化 UI。
- **不是业务实现：** 这里不实现来源聚合业务逻辑；0003 的 Projects 内容渲染进这个壳并复用控件（见第 8 节），0006 的 Tasks 内容同样渲染进这个壳（第 11 节），0012 的 Overview 聚合与页面见第 16 节。

## 2. 导航与窗口

| 分组 | 路由 | 标签 | 图标（lucide-react） | 当前状态 |
|---|---|---|---|---|
| 工作台 | `#/overview` | Overview | `LayoutDashboard` | 0012 真实页面：Project／Task／Activity 只读汇总、预留 Needs Attention 与诚实上游状态 |
| 工作台 | `#/projects` | Projects | `FolderKanban` | 0003 真实页面：扫描本地 Git 工作副本、候选、显式确认、列表与详情 |
| 工作台 | `#/tasks` | Tasks | `SquareCheckBig` | 0006 真实页面：个人 Task 看板、六状态自由流转、创建／编辑与原子 `TASK_*` 活动 |
| 工作台 | `#/activity` | Activity | `Activity` | 0009 真实页面：只读证据时间线、本地日期范围、发生／确认时间与未知发生时间分区 |
| 连接 | `#/agents` | Agents | `Bot` | 未接入 |
| 连接 | `#/github` | GitHub | `GitPullRequest` | 0024–0026 真实页面：只读 GitHub 连接、同步范围与仓库快照 |
| 系统 | `#/settings` | Settings | `Settings2` | 0001 数据库健康与持久化探针 |

根路径与未知路径现在重定向到 `#/overview`（2026-12-25 起；Overview 已接入真实 Project/Task/Activity/GitHub/Agent 数据与 Needs Attention）；原 `/settings` 仍是显式导航入口。当前激活导航用 `aria-current="page"` 与淡紫蓝左边线 / 底部线同时提示。

- 桌面默认 1280×860，侧栏 236px；主内容最大 1280px（页面内部可更窄保持可读行长）。
- ≤980px：侧栏 204px，品牌说明收起。
- ≤760px：侧栏变顶部品牌行＋可换行标签导航；所有七个入口仍可见可操作，不用隐藏菜单或横向滚动赌用户发现。500px 走查通过。

### 设计参考

用户分享的[参考视频](https://v.douyin.com/7x0yyFRDu68/)提到左侧导航分组、精简顶部操作栏与信息层级。只吸收这些可验证原则：统一图标、分组、减少重复入口、让内容成为主焦点。视频里的行高／像素是示例，不覆盖 `linear.app` 与 DESIGN.md 的规范。没有搬运视频内的具体后台布局或数据。

## 3. Tokens

产品 tokens 在 `apps/desktop/src/styles.css` 的 `:root`，避免每个组件硬编码：

| 用途 | Token | 值 |
|---|---|---|
| 画布 | `--canvas` | `#010102` |
| 表面 1／2／3 | `--surface-1/2/3` | `#0f1011`／`#141516`／`#18191a` |
| 主／次级／弱文字 | `--ink`／`--ink-muted`／`--ink-subtle` | `#f7f8f8`／`#d0d6e0`／`#8a8f98` |
| 轻线／强调线 | `--hairline`／`--hairline-strong` | `#23252a`／`#34343a` |
| 唯一强调 | `--primary` | `#5e6ad2`（hover `#828fff`） |
| 成功 | `--success` | `#27a644`，只搭配文字／图标使用 |
| 错误文字 | `--danger` | `#d76b63` |
| 字体 | `--sans`／`--mono` | 本地／回退无衬线；等宽用于 ID、路径、状态或元数据 |

- 半径：控件 7–8px，面板／模态 12–16px；不用胶囊主按钮。
- 字号：页面标题 `clamp(40px, 5vw, 64px)`，负字距 -.052em（Settings 带侧栏时更克制，使用 38–58px）；面板标题 20–22px；正文 13–15px；等宽标签 9–11px。
- 间距以 4 为基准；常见卡片内边距 16–24px，页面外边距 24–32px（窄屏 18px）。
- 全站不使用外网字体／图片／CDN；Lucide 图标本地打包。
- `focus-visible` 统一 2px 淡紫蓝强调；悬停只改变表面或边框，没有必需靠 hover 才能完成的操作。
- 状态永远同时有文字与颜色（软件状态用 `StatusBadge` 或 `StatePanel`，不用仅靠色点）。
- 工作流看板的独立 HTML 保留自己的 tokens，值与此处同源（`tools/task-board/render.mjs`）；不要合并两套实现或引入远程依赖。

## 4. 共享组件 API

所有组件从 `apps/desktop/src/ui.tsx` 导出；样式由 `ui.css` 提供。使用原生属性和 `aria-*`，不要基于页面重新包装一套语义。

| 组件 | 用途 | 关键用法 |
|---|---|---|
| `Button` | primary／quiet／ghost 操作 | `variant` 默认 `primary`；默认 `type="button"`，表单提交需显式 `type="submit"`；禁用时不能仅靠不可用颜色，旁边说明原因 |
| `StatusBadge` | 紧凑状态标记 | `tone="neutral" \| "success" \| "attention" \| "info"`，children 为文字 |
| `PageHeader` | 页面标题区 | `eyebrow`、`title`、`description`、可选 `actions`；产生唯一 `h1` |
| `StatePanel` | 模块或局部统一状态 | `kind="loading" \| "empty" \| "error" \| "unavailable" \| "permission-denied"`；可覆盖 `title`、`description`，可传恢复动作 `action`；loading/empty/unavailable 为 status，error/permission-denied 为 alert |
| `TextField`／`TextAreaField` | 带标签输入／多行文本 | 必填 `label`，可选 `hint`；自动关联 `htmlFor`／`aria-describedby` |
| `SearchField` | 搜索输入 | 与 TextField 一样有可见标签与放大镜，不靠 placeholder 代替 label |
| `SelectField` | 下拉选择 | 标签＋原生 select，children 为 options |
| `Modal` | 对话框 | `open`、`title`、`onClose`、`width="moderate" \| "wide"`；Escape 与点击遮罩关闭，`role=dialog` 与 `aria-modal` |

### 扩展示例

新增业务页面（示例，不是当前实现）：

```tsx
<div className="page-frame">
  <PageHeader eyebrow="WORKSPACE / PROJECTS" title="Projects" description="……" />
  <StatePanel kind="empty" action={<Button>添加工作副本</Button>} />
</div>
```

在 `App.tsx` 的路由表把既有占位路由换成真实页面；在 `navigation.ts` 修改文案或图标仍只有一处。若需要新增基础控件，先看 `ui.tsx` 有无可复用者；新组件须有键盘、aria 和状态测试，并把 tokens 保留在 CSS 变量。

## 5. 状态语义与诚实原则

| 类型 | 什么时候用 | 不可做什么 |
|---|---|---|
| Loading | 正在通过真实 API 读取 | 没有请求也显示假 spinner，或用很久的 spinner 遮盖确定的错误 |
| Empty | 已成功读到范围，但结果为空 | 把读取失败或未接入当成空 |
| Error | 读取／写入实际失败 | 把错误吞掉当成功；显示“READY” |
| Permission Denied | 已探测到权限问题 | 与普通网络／路径错误混成同一句模糊提示 |
| Unavailable | 功能尚未实现或来源不可用（未接入是其中一种原因） | 编造统计、假数据、假活动或暗示功能已可用 |

0001 的健康页保留其真实状态判定：只有 SQLite migration 成功、WAL、外键通过时才显示基础链路就绪；浏览器绕过 Tauri 直接打开 Vite 页面时，Settings 会真实显示无法读取本地状态，并提到可能是 IPC／数据库／权限问题。

## 6. 验证与相关文件

- `apps/desktop/src/App.navigation.test.tsx`：七个导航项顺序／href、根重定向、Overview 与 Agents 两条真实未接入路由、Projects／Tasks／Activity／GitHub 真实路由（不再显示占位页）、导航切换、占位页不调用 IPC。
- `apps/desktop/src/ui.test.tsx`：五类状态，aria role，按钮禁用，字段标签与交互，模态打开／Escape 关闭。
- `apps/desktop/src/App.test.tsx`：0001 原健康页的 loading／error／attention／持久化探针测试保持通过。
- 走查：1440px Projects 占位、1024px Settings 真实错误、500px 导航换行、1280×860 Tauri 真窗口 Settings 真实数据库与持久化探针。
- 相关实现：`AppShell.tsx`、`navigation.ts`、`ui.tsx`、`ui.css`、`pages/DiagnosticsPage.tsx`、`pages/ModulePlaceholder.tsx`；入口与完整命令见 [apps/desktop/README.md](../../apps/desktop/README.md)。

## 7. 0002 补充：启动失败恢复界面

`src/StartupGate.tsx` 在渲染 `AppShell` 前读取真实的 Rust 启动状态。数据库打开或 Migration 失败时显示 `src/pages/StartupRecovery.tsx`（全屏，不显示主导航或任何 READY）；它不是第二套导航或设计系统：

- 复用 `PageHeader`、`StatePanel kind="error"`、`Button`、`StatusBadge` 与 `styles.css` / `ui.css` 的既有 tokens；`.recovery-*` 仅做布局，状态色沿用已允许的 `--danger` / 提示色，不新增色值体系。
- 980px 以下恢复页改单列；诊断 `<pre>` 可聚焦（`tabIndex=0`）、可选择、可滚动，复制成功与失败分别用 `role="status"` / `role="alert"` 的文本反馈，不只靠颜色。
- 复制优先走 Tauri clipboard-manager 插件，逐级回退到 Web Clipboard 与 `execCommand`；全部失败时明确提示手动选择复制，诊断文本始终保留。
- `src/StartupRecovery.test.tsx` 覆盖：不调用健康查询／不显示 READY、复制精确的脱敏文本、复制失败的手动路径、重试仍失败显示新原因、重试 IPC 错误，以及启动状态 RPC 本身失败时由 Settings 显示真实读取错误。

## 8. 0003 补充：Projects 真实页面

- `/projects` 由 `src/pages/ProjectsPage.tsx` 渲染：复用 `PageHeader`、`StatePanel`、`Button`、`TextField`、`StatusBadge` 与共享 tokens；扫描期间显示真实 loading，候选（未确认）与已确认项目分区展示；只有用户点击“确认为 Project”才会调用确认 IPC。`/projects/:projectId` 由 `ProjectDetailPage.tsx` 渲染，仍使用唯一 AppShell；`AppShell.tsx` 仅让 Projects 导航在详情子路由保持当前（`end={key !== 'projects'}`），其他导航行为不变。
- 详情展示规范工作树根、真实分支/分离 HEAD、工作区计数/干净状态、最近提交（真实短哈希/主题/committer 时间）、观察时间、观察到的 remotes、可访问性与原因；remote 只是观察证据，UI 明确说明不会创建 ProjectRepo 关联或同步 GitHub。不可访问时保留上次成功快照并明确标注不代表当前状态；无快照则显示原因而不编造字段。
- 视觉只用 `styles.css` 已有固定色值/tokens 和 `ui.css` 共享控件；新增 `.projects-page`／`.project-*` 仅为布局。证据网格 ≤980px 单列、扫描表单和卡片头尾 ≤760px 换行/单列；链接和控件有可见 `:focus-visible`，错误/状态有 `role=alert`/`role=status`，候选 article 有 accessible name。
- 完整行为、schema、只读 Git 方法/限制、测试命令见 [projects-0003.md](projects-0003.md) 与 [apps/desktop/README.md](../../apps/desktop/README.md)。

## 9. 0004 补充：ProjectPath 生命周期交互

- `ProjectsPage` 的已确认区域增加 `显示项目` 筛选（`SelectField`，默认只显示活跃；可查看已归档／全部并带真实计数）；`ProjectDetailPage` 增加 `管理路径`（`添加路径…`／`共享已登记的路径…`）、`归档 Project`／`恢复为活跃 Project` 与每路径 `移除关联…`。这些确认弹窗全部复用 `Modal`、`Button`、`SelectField`、`TextField`、`StatePanel`、`StatusBadge` 与既有 tokens（实现位于 `pages/ProjectLifecycleModals.tsx`），没有新增设计系统；窄屏下筛选、弹窗操作与添加路径字段纵向堆叠。
- `Modal` 补强键盘焦点：打开时记录打开前焦点并聚焦弹窗内首个可聚焦控件；Tab／Shift+Tab 在弹窗内循环；Escape／关闭后把焦点还给仍然存在的打开者。`role=dialog`、`aria-modal`、`aria-labelledby` 保持不变。完整语义、状态与边界见 [project-path-lifecycle-0004.md](project-path-lifecycle-0004.md)。

## 10. 0005 补充：ProjectRepo 关联区块

- `ProjectDetailPage` 新增 `ProjectRepoSection`（`pages/ProjectRepoSection.tsx`）：在唯一 AppShell 内用既有 `panel`、`StatusBadge`、`Button` 与 tokens 分区显示「已确认的 ProjectRepo 关联」与「remote 候选证据」，常驻 `远程同步未实现` 徽标；未确认候选的 `确认关联…`、已确认行的 `修正关联…`／`解除关联…` 分别打开 `pages/ProjectRepoModals.tsx` 中的确认／修正／解除弹窗（`Modal`、`SelectField`、`TextField`、`Button`、`StatusBadge`）。未新增导航、设计系统、远程资源或新色值；样式 `.project-repo-*` 仅布局，窄屏下卡片与操作按钮收敛／伸展。完整行为与测试见 [project-repo-association-0005.md](project-repo-association-0005.md)。

## 11. 0006 补充：Tasks 真实页面

- `/tasks` 由 `src/pages/TasksPage.tsx` 渲染，仍在唯一 AppShell 与既有导航项内；`App.tsx` 的 `PLACEHOLDER_KEYS` 缩减为 `overview / activity / agents / github`，`navigation.ts` 未增删入口。页面复用 `PageHeader`、`StatePanel`、`Modal`、`TextField`、`TextAreaField`、`SelectField`、`Button`、`StatusBadge` 与既有 `styles.css` tokens；只新增 `.tasks-page`／`.task-*` 布局规则，无第二套设计系统、无新色值体系、无远程资源。
- 看板六列固定顺序 `BACKLOG / TODO / IN_PROGRESS / REVIEW / DONE / CANCELLED`，列头同时显示原始状态、中文标签与真实计数；卡片 `article` 以标题 `h3` 命名，显示标题、描述、Project 名称或「未关联」、`StatusBadge`（`<raw> · <中文标签>`），DONE 显示完成时间，CANCELLED 不显示。每张卡片的 `SelectField` 标签为 `移动 Task「<标题>」`，含全部六值且可访问名称含 Task 标题；移动不靠拖拽或颜色，任何状态可移动到任意状态。等待期间禁用状态选择／编辑并显示 `aria-busy`／「正在保存状态…」；失败留在原持久化列并显示 `role=alert`，可重试；成功显示 `role=status` 反馈。
- 创建／编辑弹窗基于共享 `Modal`（既有焦点陷阱、Escape、焦点归还）与字段控件；打开时聚焦标题。标题空白本地提示且不调用 API；Project 选择可选「未关联」或任何已确认 Project（归档项标注「（已归档）」，空列表有提示；读取失败让整页显示诚实错误）；失败保留草稿可重试，pending 中字段与动作禁用且取消／Escape 不关闭；取消／Escape 丢弃草稿、不调用 API。响应式：1280 为 6 列，≤1180px 3 列、≤860px 2 列、≤560px 1 列，500px 无横向文档溢出。
- 加载／空／错误为共享 `StatePanel` 真实状态；空看板仍渲染六列并显示 `empty` 面板；Task 或 Project 任一读取失败都显示 `error` + 「重试」。持久化／事件语义、schema 与测试见 [task-kanban-0006.md](task-kanban-0006.md)；任务状态与 `completed_at`、ActivityEvent 原子写入的完整说明以该文档和代码为准。

## 12. 0007 补充：Task 优先级、本机日历截止日期与稳定排序

- `/tasks` 的创建／编辑弹窗继续使用共享 `Modal`、`SelectField`、`TextField` 与 `Button`：新增「优先级」原生 select（「未设置」+ `LOW · 低` / `MEDIUM · 中` / `HIGH · 高` / `URGENT · 紧急`）与「截止日期」`type="date"` 输入和可见的「清空日期」按钮；字段有 label、hint、禁用与错误保留草稿行为。日期值按 `YYYY-MM-DD` 字符串传递与显示，不经 `Date`。
- 每张 Task 卡片显示「优先级」与「截止日期」元数据行，未设置显示「未设置」；日期使用 `<time dateTime="YYYY-MM-DD">` 原样显示，无时刻／时区／剩余天数／逾期提醒。新增样式只做布局，沿用既有 tokens 与共享焦点环。
- 列内展示顺序与 `list_tasks` 相同：优先级权重降序（URGENT > HIGH > MEDIUM > LOW > 未设置）→ 截止日期升序（未设置最后）→ `createdAt` → `id`；六列状态顺序不变，加载／创建／编辑／状态移动／重挂载后都重排。完整校验、API 与测试见 [task-priority-due-date-0007.md](task-priority-due-date-0007.md)。

## 13. 0008 补充：Task 逻辑删除与恢复

- `/tasks` 不新增导航或路由：卡片操作区在「编辑」旁新增 ghost 按钮「删除」（可访问名称 `删除 Task「<标题>」`），点击打开共享 `Modal`（「删除 Task？」）说明可恢复、Activity 历史保留，仅「取消」／「删除 Task」；pending 禁用并阻止 Escape／遮罩关闭，失败保留弹窗与卡片可重试，成功后卡片与 live 计数同步移除。
- 页头操作区新增 quiet 按钮「已删除 Task…」，打开共享 `Modal`（wide，标题「已删除 Task」）按需调用 `listDeletedTasks()`：loading／error+重试／empty 都使用共享 `StatePanel`；非空行显示标题、原状态 `StatusBadge`、优先级／截止日期／Project、`删除于` 时间与可访问名称 `恢复 Task「<标题>」` 的恢复按钮。pending 中按钮名称变 `正在恢复 Task「<标题>」` 并阻止关闭；失败保留条目与 `role="alert"` 错误可重试；成功后条目离开已删除列表，同一 Task 回到原状态列与排序位置，live 计数更新。面板没有任何物理删除／清理入口。
- 复用 `Modal` 的焦点陷阱／Escape／焦点归还、共享 `Button`、`StatePanel`、`StatusBadge` 与既有 tokens；新增 `.task-lifecycle-*`／`.task-deleted-*` 仅做布局，`ui-page-actions` 可换行、≤560px 头部按钮与恢复按钮纵向铺满。完整语义、Activity 可见性契约、schema 决策与测试见 [task-soft-delete-0008.md](task-soft-delete-0008.md)。

## 14. 0009 补充：只读 Activity 时间线

- `/activity` 由 `src/pages/ActivityPage.tsx` 渲染真实只读时间线；`App.tsx` 的 `PLACEHOLDER_KEYS` 与 `navigation.ts` 的 `PlaceholderKey` 只剩 `overview / agents`。仍使用唯一 AppShell／既有导航项，不新增入口、第二套壳、设计系统或远程资源；页面只调用 `api.listActivityEvents()`（新 typed IPC，后端复用 0008 可见性查询）与 `api.listProjects()`（Project 上下文），没有写入 API、没有事件生产者、没有 SQLite 直访。
- 范围控件是 `role="group"` 内的原生 `Button`（今天／昨天／本周／自定义范围，`aria-pressed` 标示当前范围），自定义日期复用 `TextField type="date"`。Today／Yesterday 是本地日历日 00:00 至次日 00:00；This Week 是本地周一 00:00 至下周一 00:00（周一为起点、整周包含本周未来日期）；Custom 起止日期均包含，空值／畸形／反向范围用 `role="alert"` 报错且不显示结果。所有边界用本地 `Date` 字段与本地日历加减（DST 安全），不用 UTC 日期键；当前范围、本地时区与范围语义在可见摘要中说明。
- 已知 `occurredAt` 的事件按本地日期分组，日期组新→旧，组内 `occurredAt DESC → collectedAt DESC → id ASC`；未知 `occurredAt` 的事件**不进入任何日期桶、不填充 occurredAt**，在所有有效范围内显示于独立的「发生时间未知 · 仅检测到」分区，按 `collectedAt DESC → id ASC` 排序；其卡片 `发生时间` 只有“发生时间未知”文本（无 `<time>`），`检测到（DevDesk 确认时间）` 才显示 `collectedAt`。确认计数只统计范围内已知事件；无已知记录时共享 `StatePanel kind="empty"` 明确“所选范围内没有已确认发生时间的记录／这不代表没有发生”，有未知观察时说明其数量且不计入范围。
- 卡片复用 `StatusBadge`／共享 tokens（回填与未知均是文字徽标）；显示来源标签＋raw sourceType、Project（归档追加「（已归档）」、null 为「未关联 Project」、找不到为「未知 Project」且事件不消失）、raw eventType、`发生时间`、`DevDesk 确认时间`（未知时「检测到（DevDesk 确认时间）」）、可选 `timeSource`、来源对象 ID；`isBackfilled` 显示「历史回填」并说明不是刚观察到。Task 事件五种受控类型显示创建初始状态／状态变更双方本地化／完成 from→DONE／删除（可恢复）时状态／恢复时状态；畸形 payload、未知 `TASK_*` 与非 TASK 未来来源只降级到标题＋原始类型（非 TASK 只用存储标题／来源／类型／描述），不显示原始 JSON、不编造状态或含义。`listActivityEvents()` 或 `listProjects()` 任一失败显示真实错误＋重试（`StatePanel kind="error"`），不会渲染缺 Project 归因的事件。
- 加载／错误／空使用共享 `StatePanel`；页头 quiet/ghost「刷新 Activity」只重读；卡片与列表内没有任何按钮。范围按钮、日期输入是原生可聚焦控件；`h1` 唯一，日期组 `h2`、卡片 `h3`；事件卡 `article` 的 `aria-label` 含动作、标题、来源与发生时间，同一 Task 标题的多条事件仍可区分；列表 key 为事件 UUID。新增 `.activity-*` 规则只做布局，沿用 `styles.css` tokens 与既有 attention 文字色，且状态均有文字；≤760px／≤560px 下标题、元数据、时间 `flex-wrap`，长值 `overflow-wrap:anywhere`，自定义日期单列，无固定宽度横向溢出（CSS 规则＋jsdom 结构测试；真实 500px 窗口走查由控制器合并后执行）。
- 完整范围语义、未知时间处理、事件映射、API／查询复用、测试与限制见 [task-activity-timeline-0009.md](task-activity-timeline-0009.md)。

## 15. 0010 补充：本地 Git 提交活动进入只读 Activity

- `/activity` 仍是唯一 AppShell 内的 0009 只读页面，没有新增导航、路由、按钮、写 API、颜色、tokens、依赖或远程资源。真实 `GIT_COMMIT_CREATED` 事件由 0010 的 Git Source 刷新产生，0009 的通用卡片（标题、来源/原始类型、Project、发生/确认时间、回填徽标与说明）已能完整显示；仅 `pages/activityFormat.ts` 增加一个聚焦映射：`sourceType === 'GIT' && eventType === 'GIT_COMMIT_CREATED'` 时标题为 `提交「<存储主题>」`、详情为 `提交哈希 <sourceId 前 8 位>`（仅合法 40/64 位 hex 才生成，否则 detail 为 null）；空标题用 `（无标题）`，其余来源与其他 Git 事件类型保持原通用降级，Task / payload / 未知发生时间规则不变。
- 回填提交显示「历史回填」及来源历史说明，按 committer `occurredAt` 的本地日期分桶，与 `collectedAt`（DevDesk 导入/确认时间）分列；真实新提交（`isBackfilled=false`）不显示历史徽标。Project 名称仍通过真实 `listProjects()` 解析（归档／缺失不隐藏），不显示原始 payload。无新组件或布局变更；完整 0010 语义见 [git-commit-history-0010.md](git-commit-history-0010.md)。

## 16. 0012 补充：Overview 真实数据 Dashboard

- `/overview` 不再渲染 `ModulePlaceholder`：`src/pages/OverviewPage.tsx` 在唯一 `AppShell`／既有导航内复用 `PageHeader`、`Button`、`StatePanel`、`StatusBadge` 与既有 tokens；`App.tsx` 的 `PLACEHOLDER_KEYS` 与 `navigation.ts` 的 `PlaceholderKey` 只剩 `agents`，导航入口未增删。没有新后端命令、迁移、写 API、依赖、远程资源或第二套壳。
- 真实只读来源（2026-12-25 更新）：`listProjects()`（仅已确认、活跃且至少一个可访问路径、且有真实证据的最近项目，按提交／活动／确认证据排序，最多 4 个；排除计数如实显示）、`listTasks()`（今日 = 本机日历日到期或创建，排除 `deletedAt`；状态分布覆盖全部未删除 Task 的六状态并显示 raw＋中文＋真实计数）、`listActivityEvents()`（复用 0009 的格式／比较器：已知与未知发生时间分开、最多 5＋3 条、按 id 去重、回填徽标与发生／确认分列保留）、`getGitHubConnection()`（真实连接状态；不虚构 PR／Issue 数量）、`listAgents()`（已启用 Provider 的最近 3 条真实会话，显示标题／Provider／时间；空态才显示“尚未接入 Agent 数据”）。
- 每个来源是独立面板：挂载即 `Promise.allSettled` 读取；初始 loading／error＋“重试”用共享 `StatePanel`；刷新失败保留上次成功数据并显示页级与面板级 `role="alert"` 过期提示，不清空成 0／空状态；GitHub/Agent 状态失败只影响它自己的面板。页头“刷新 Overview”在读取中 disabled，完成后可再次手动刷新；“本次读取完成于 …”是 UI 读取时间，不是数据新鲜度。2026-12-25 起默认 `App` 外挂 `AutoRefreshProvider`：冷启动时先等当前路由首轮刷新结束（期间显示“正在刷新最新数据…”）再挂载页面，避免闪现旧“数据已过期”条目；之后进入 Overview 刷新相关 Source 后静默重读，后台每 10 分钟再次刷新。自动刷新并发执行独立来源、保持 scanner→git 与 GitHub PR→Issue→Repo 链，且跳过仍为 FRESH 且最近同步成功的来源；手动刷新不受限，详见 [overview-refresh-and-ui-fixes-2026-12-25.md](overview-refresh-and-ui-fixes-2026-12-25.md)。
- 语义：唯一 `h1`，各面板 `section[aria-labelledby]`（`region`）、面板 `h2`／列表 `h3`、具名列表与可访问状态文字；全部交互为原生按钮／真实 `href` 链接。新增 `.overview-*` 仅做布局；980px 以下单列，760px 以下沿用窄屏规则，420px 以下状态分布单列。
- 完整定义、排序／截断规则、刷新与部分失败语义、测试与限制见 [overview-0012.md](overview-0012.md)；实现测试为 `overviewModel.test.ts`（20）、`Overview.test.tsx`（8）与更新后的 `App.navigation.test.tsx`（9）。
