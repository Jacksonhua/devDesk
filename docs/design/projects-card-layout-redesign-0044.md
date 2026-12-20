# Projects 轻量项目卡片重构（0044）

- 日期：2026-12-21
- 依据：已确认的 [Projects 卡片布局概念](../ux-audit/concepts/projects-card-redesign-board.html)。
- 范围：桌面端 Projects 列表页的页头、发现工具栏、项目筛选与已确认项目卡片布局／展示逻辑；扫描结果、候选确认卡片及 Project 详情页保持不变。
- 未改动：数据库、Migration、Rust、API / IPC、项目扫描、显式确认、归档／恢复／合并／拆分逻辑。

## 1. 信息层级

1. **页头**只保留 `Projects` 与一句 `管理你的本地开发项目。`；移除 eyebrow、长说明和旧的大号页头。主题切换沿用 0043 的 `ThemeToggleButton`，放在页头右上角。
2. **发现工具栏**收进一个浅表面：`扫描目录` 输入、`选择目录`、`扫描`。只读安全说明缩成一句，完整扫描边界放在原生 `<details>`「扫描说明」中；摘要 `aria-describedby` 仍指向安全说明。
3. **筛选**由原下拉框改为 `全部项目 / 活跃项目 / 已归档` 三个 Tab 与数量：
   - 语义仍为 `all / active / archived`，默认仍是 `active`；
   - 支持点击、左右方向键、Home、End 与 roving `tabIndex`；
   - 面板通过 `role="tabpanel"` + `aria-labelledby` 关联当前 Tab。
4. **卡片的四层信息**：项目图标 → 名称与可选描述（`Project.description`，最多两行，空值不渲染）→ Git 分支与工作区状态 → 最近活动时间。整张卡片是 `react-router` `Link`，保留 hover 背景变化与键盘焦点环。
5. 已确认卡片不再展示完整路径、确认时间、最近扫描时间、重复「已确认」Badge 或冗长 Git 说明。归档状态与归档别名以一行安静文字保留：
   - `已归档 · 打开详情可恢复`
   - `归档别名 · 已合并至「<root name>」`

## 2. 卡片模型与真实证据

纯函数：`apps/desktop/src/pages/projectCardModel.ts`；测试：`projectCardModel.test.ts`。

- 选择代表路径的顺序：可用且有快照的 Git 路径（主路径优先）→ 有保留快照的 Git 路径 → 可用非 Git 路径 → 其他。
- 分支名沿用真实 `ObservedHead`；detached HEAD 使用 `分离 HEAD @ <shortHash>`，不伪造分支。不可用时仍可显示上次观察的分支，但工作区状态优先显示 `暂不可访问`，绝不把旧快照标成当前「干净」。
- 工作区状态：`有冲突`（red）→ `暂不可访问`（amber，空心点）→ `非 Git 目录` → `尚无 Git 观察` → `干净`（sage 点）→ `有未提交变更`（amber）→ `状态待确认`。状态都有文字，不只依赖颜色。
- **最近活动**只取真实内容证据：既有 `ActivityEvent.occurredAt`（仅已知发生时间，未知值忽略）与路径 `recentCommit.committedAt` 中较新者。`updatedAt`、`createdAt`、扫描、成功验证与 `observedAt` 均不参与；无证据显示 `暂无活动`。
  - keeper 的活动范围包含解析到同一根的归档别名事件；归档别名卡片只使用归因到自身的活动，避免把 keeper 的无关活动标到别名上。
  - 不需要改 API/IPC：复用既有只读 `listActivityEvents()`。
- 活动记录读取失败时：已读取的 Project 仍正常渲染，最近活动暂按最近提交显示，并显示可重试的安静告警；不把失败当空数据。

## 3. 视觉与响应式

- 全部颜色使用 `design-tokens.css` 现有语义变量；同时适配 Graphite Ledger 与 Daylight Paper，没有页面级颜色分支。
- 卡片：背景 `--ds-surface`，画布 `--ds-bg-canvas`，1px `--ds-border` 发丝线，12px 圆角，无阴影、渐变或发光。
- Hover 只改变 `.project-tile` 背景到 `--ds-surface-raised`；无位移、缩放或 border 变化。
- 网格断点（CSS 视口宽度）：
  - `≥1260px`：3 列；`900–1259px`：2 列；`≤899px`：1 列。
  - 760px 及以下沿用现有 AppShell 顶部换行导航；工具栏窄屏可自然收束，窄于 620px 时折为两行。

## 4. 验证（2026-12-21，Asia/Shanghai）

### 自动测试与构建

- 新增 `projectCardModel.test.ts`：9 项；覆盖路径选择、不可用快照、干净／变更／冲突／非 Git／无快照、描述裁剪、detached HEAD、活动证据取舍与别名树规则。
- `pnpm exec vitest run src/pages/projectCardModel.test.ts src/Projects.test.tsx src/ProjectGrouping.test.tsx --maxWorkers=2 --testTimeout=20000`：**3 文件 / 72 项通过**。
- 受影响旧测试加验：`Projects.test.tsx`、`ProjectGrouping.test.tsx`、`projectCardModel.test.ts`、`App.navigation.test.tsx`、`ThemeToggle.test.tsx`：**5 文件 / 83 项通过**。
- `pnpm exec tsc --noEmit`：通过。
- `pnpm build`（`tsc --noEmit && vite build`）：通过；只有既有 >500kB chunk 提示。
- 合入最新 main 后的最终树：`pnpm exec vitest run --maxWorkers=2 --testTimeout=20000`：**27 文件 / 390 项通过**；`pnpm build` 再次通过；`git diff --check` 通过。
- 未改 Rust、Migration 或数据库，因此未重复跑 Rust 套件。

### 真实 Tauri 窗口

使用隔离 QA 配置构建 debug Tauri exe：`com.devdesk.desktop.qa0044`、`appDirectoriesOverride` 指向临时目录、`CARGO_TARGET_DIR=C:\Users\asd11\AppData\Local\Temp\devdesk-targets\0044-qa-debug`、`CARGO_PROFILE_DEV_DEBUG=0`；将真实本地数据库复制到临时 QA 数据目录后启动。真实 WebView2 页面通过 CDP 读取布局并截图，生产数据库未被写入。

- 宽屏（外宽约 1440，WebView 1440×960）：3 列、卡片宽 369px、`scrollWidth=1440`，无横向溢出。
- 常用窄一点的桌面宽度（模拟 CSS 视口 1264px）：3 列、卡片宽 311px，无横向溢出。
- 中等宽度（CSS 视口 1008px）：2 列、卡片宽 346px，无横向溢出。
- 最小窗口（CSS 视口 744px）：1 列、卡片宽 708px，无横向溢出；顶部导航可见主题切换。
- 真实页面数据：3 个活跃项目、0 个已归档；卡片显示 `carr_demo: master / 有未提交变更`、`devdesk-github-test: test-2 / 干净`、`todo: main / 有未提交变更`；活动分别为 8月17日 00:10、昨天 16:24、12月3日 23:46（`devdesk-github-test` 的 16:24 来自已知发生时间的活动事件）。
- 点击主题切换：dark → light → dark 生效，按钮无障碍名称对应切换；浅色下卡片和工具栏均无残留暗色块。
- 点击「已归档」Tab：显示诚实的空态并选中 Tab；切回「全部项目」为 3 项；点击首张卡片跳到对应 `/projects/:id` 详情。
- 展开「扫描说明」：完整边界文案可见，无横向溢出。

真实运行截图：

- [宽屏 1440（3 列）](evidence/projects-card-redesign-wide.png)
- [常用桌面宽度 1264（3 列）](evidence/projects-card-redesign-1280.png)
- [中等宽度 1008（2 列）](evidence/projects-card-redesign-medium.png)
- [最小宽度 744（1 列）](evidence/projects-card-redesign-narrow.png)
- [Daylight Paper 浅色主题](evidence/projects-card-redesign-light.png)
- [扫描说明展开态](evidence/projects-card-redesign-help.png)

## 5. 边界与已知说明

- 现有 Projects 没有项目搜索控件；本任务按已确认概念没有新增搜索，扫描目录输入并不是搜索。
- 多路径 Project 的卡片使用代表路径给出一个分支／状态摘要，完整路径与全部证据仍在详情页。
- 扫描候选、扫描摘要、警告、覆盖上限、显式确认与确认通知沿用原有交互和数据；本次只调整了该区域的默认占位与视觉入口。
