# Tasks 轻量看板重构与拖拽改状态（0045）

- 日期：2026-12-21
- 依据：已确认的 [Tasks 视觉重构概念](../ux-audit/concepts/tasks-redesign-board.html)（含全屏六列修正）。
- 范围：桌面端 Tasks 看板页的页头、工具栏、状态概览、六列看板、任务卡、详情抽屉、列折叠与拖拽状态交互。
- 未改动：数据库与 Migration、API / IPC、Rust、六状态定义、默认排序规则、创建/编辑/删除/恢复业务、归档 Project 关联与 Activity 写入。

## 1. 信息架构与工具栏

- **页头**：`Tasks`、`管理你的个人任务。`、34px 级主题切换图标、已删除 Task 恢复入口与唯一主按钮「新建 Task」。没有 eyebrow、长排序说明或规则段落。
- **工具栏**：任务搜索（标题 + 描述，大小写不敏感）、项目筛选（全部 / 未关联 / 真实 Project 列表）、优先级筛选（全部 / 未设置 / 四级）、排序菜单。筛选有值才出现「清除筛选」。
- **默认排序**仍为原四级比较器：优先级（URGENT > HIGH > MEDIUM > LOW > 未设置）→ 本地日历截止日期（早→晚，未设置在后）→ 创建时间 → ID。菜单另提供「截止日期优先」与「最近创建」，只改变当前视图顺序，不回写任何数据。
- **状态概览**是当前视图的轻量计数：全部任务、未完成任务（排除 DONE 与 CANCELLED）、已完成任务，另以低权重补充已取消。
- 纯函数：`apps/desktop/src/pages/taskViewModel.ts`；测试：`taskViewModel.test.ts`。

## 2. 看板与卡片

- 六列固定顺序与可读列宽：每列 **260px**，列距 **16px**，看板容器内部横向滚动。CSS 视口 `≥1900px` 时页面最大宽度放宽到 1720px，**1920×1080 全屏六列完整显示**；1440 / 1008 / 744 等较窄视口保持 260px 列宽并横向滚动，不产生页面级横向溢出。
- 每列随页面自然向下延伸；空列只显示一句「暂无任务」，不是虚线大容器。DONE 与 CANCELLED 的列头有折叠／展开按钮，折叠只隐藏列内容，列头计数不变。
- 卡片只保留：标题（14px / 600）、可选描述（最多两行）、项目（未关联明确显示）、优先级（只显示非空值）、截止日期（本地日历短日期，已过期用 Amber 标注「已逾期 · 日期」）与更多按钮。状态由所属列表达，卡片不再重复 Badge、状态下拉或独立编辑／删除按钮。
- 整卡点击区域是覆盖在卡片上的可聚焦「打开 Task 详情」按钮；更多按钮位于其上，互不抢占点击。更多菜单包含编辑与删除，保留逻辑删除确认与恢复。
- 所有原任务表单字段、归档 Project 标注、未知 Project 保留、优先级/日期清空能力、创建/编辑 pending 与错误保留草稿等行为保持不变。

## 3. 详情抽屉、编辑与列折叠

- 点卡片或菜单「编辑」打开右侧 **440px 内**详情抽屉。展示标题、完整描述、Project、优先级、状态下拉、截止日期（原始本地日期 `YYYY-MM-DD`）、创建时间；仅在 DONE 时显示完成时间。
- 抽屉内「编辑 Task」将同一抽屉切换为现有表单字段；提交仍调用 `updateTask`。pending 时不能关闭、取消、修改字段，失败保留草稿与错误供重试。关闭/取消后焦点回到打开它的控件（如果仍存在）。
- 抽屉内状态下拉包含全部六个现有状态，调用既有 `setTaskStatus`，任意跳转保持自由；等待中禁用，失败保留原状态并显示 `移动失败：…`，成功后重排当前列并更新概览。
- 抽屉是模态表面：打开后焦点落入关闭按钮；Tab 在抽屉内循环；Escape 关闭（等待提交时不关闭）；确认删除弹窗在上层时，不让抽屉的键盘处理抢走焦点。

## 4. 拖拽修改状态

- 采用 HTML5 原生拖拽（无新依赖）：整卡可拖拽（含覆盖的打开按钮），更多按钮保持可点击且不触发拖拽。拖动时卡片 `aria-busy=true` 并显示「正在保存状态…」。
- 拖入**另一状态列**时高亮目标列；drop 只调用现有 `setTaskStatus(task.id, target)`。**同列或拖回原列不发请求**；不提供列内重排，不写出自定排序。
- **不乐观移动**：请求未完成前卡片留在原列；成功后才按服务端返回更新状态、完成时间、默认排序与计数；失败时卡片留在原列并显示真实错误，可重试。
- 拖拽是增强能力；键盘与触屏使用抽屉里的 `移动 Task「标题」` 状态选择，所有功能不依赖拖拽。
- 自动测试覆盖：跨列 drop、同列 no-op、失败留在原列与重试；真实 Tauri/WebView2 中用 CDP 实际鼠标事件拖拽 5 次均成功（见验证）。

## 5. 自动测试与构建

- 新增 `taskViewModel.test.ts`：4 项（原四级排序、另两种排序、搜索/组合筛选、未完成/取消/完成计数）。
- 更新 `Tasks.test.tsx`：原 25 项测试全部保留业务含义并适配新 UI（抽屉、菜单、紧凑卡片），新增 6 项重构与拖拽交互测试；最终 `Tasks.test.tsx` + `taskViewModel.test.ts`：**2 文件 / 35 项通过**。
- 受影响旧测试：`App.navigation.test.tsx`、`ThemeToggle.test.tsx` 连同上述 2 文件一起运行：**4 文件 / 46 项通过**。
- `pnpm exec tsc --noEmit`：通过；`pnpm build`（`tsc --noEmit && vite build`）：通过；仅有既有 >500kB chunk 提示。
- 未改 Rust / Migration / 数据库，因此没有重复跑 Rust 测试。
- 最终树（已合入最新 main）：`pnpm exec tsc --noEmit` 通过；`pnpm build` 通过；`pnpm exec vitest run --maxWorkers=2 --testTimeout=20000`：**28 文件 / 400 项通过**；`git diff --check` 通过。

## 6. 真实 Tauri / WebView2 验证

用隔离 QA 配置构建 debug exe：`identifier=com.devdesk.desktop.qa0045`、`appDirectoriesOverride=%TEMP%\devdesk-0045-qa-app`、`CARGO_TARGET_DIR=%TEMP%\devdesk-targets\0045-qa-debug`、`CARGO_PROFILE_DEV_DEBUG=0`、附加 `--remote-debugging-port=9225`。启动前把本机真实 DB 复制到 QA 临时目录；**生产数据库未被修改**。

初始真实数据为 5 个 BACKLOG Task（`test1`、`test2`、`test3`、`test4`、`64s`；仅 `test1` 有 LOW 优先级、过去截止日期与 Project）。通过实际 WebView2 页面读取：

- 1920×1080 全屏：六列宽度均为 260px，看板内容宽 1644px，可完全展示，`document.documentElement.scrollWidth=1920`、无页面级溢出。
- 1440×960：布局视口 1440，六列仍 260px，看板内部 `1144/1644`（内部横向滚动），页面无横向溢出。
- 1008×820 与 744×900：六列仍各 260px，看板内部 `712/1644`，页面无横向溢出。
- 搜索 `test1` 只显示 test1；清除后回到 5 项；优先级 LOW 筛选只显示 test1；排序菜单切到「截止日期优先」生效。
- 打开 `test1` 抽屉：完整显示项目 `devdesk-github-test`、`LOW · 低`、`BACKLOG · 待整理`、截止日期 `2026-12-20` 与创建时间 `2026/12/20 16:24:33`；焦点落在「关闭任务详情」按钮。
- **真实鼠标拖拽**：通过 CDP 鼠标按下/移动/释放，而非直接调用 API，依次将 `test2→TODO`、`test3→IN_PROGRESS`、`test4→REVIEW`、`64s→DONE`，均成功落列；拖拽中观察到 `.is-dragging` 与目标列的 `.is-drop-target`。
- 在隔离 QA 中通过现有「新建 Task」表单创建第 6 个真实 Task「整理开发文档」（描述、HIGH、2026-12-25），再拖拽到 CANCELLED。最终六列各 1 项；概览：全部 6、未完成 4、已完成 1、已取消 1（未完成不含 DONE/CANCELLED），DONE 的 `64s` 仍不显示在卡片完成时间，CANCELLED 不显示完成时间。
- DONE 折叠后列内卡片为 0、计数仍为 1；重新展开恢复 1 张。
- 主题切换 dark → light → dark 工作正常；浅色下背景、卡片、列与文字均由语义 tokens 驱动，无残留暗色块。

真实运行截图（均来自上述隔离 Tauri QA 窗口）：

- [初始真实 5 个任务（全屏）](evidence/tasks-redesign-real-initial.png)
- [真实拖拽与新建后的六列全屏](evidence/tasks-redesign-real-filled.png)
- [任务详情抽屉](evidence/tasks-redesign-real-drawer.png)
- [1440×960](evidence/tasks-redesign-real-1440.png)
- [1008×820](evidence/tasks-redesign-real-medium.png)
- [744×900](evidence/tasks-redesign-real-narrow.png)
- [Daylight Paper 浅色](evidence/tasks-redesign-real-light.png)

说明：全屏概念板使用的是带多状态任务的示意数据；实现截图里的任务数据来自复制的真实数据及 QA 副本内经由真实 UI 创建/拖拽的结果，没有 Mock API、没有注入假接口。QA 进程、QA target 与临时 profile 在验证后清理。

## 7. 边界

- 不新增 Task API、数据库列、事件类型或依赖。搜索、项目/优先级筛选与可选排序在 `listTasks()` 内存结果上完成；状态写入仍使用 `setTaskStatus`。
- Project 归属为空时卡片显示「未关联」；Project 读取失败时仍和原行为一样不渲染看板，只显示真实错误与重试。
- 卡片显示的已过期标签只依据本地日历日期，不发送提醒，不改变 Task 状态与原有 Needs Attention 规则。
- 拖拽不提供列内排序；默认/视图排序规则未改变。
