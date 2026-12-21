# Tasks 详情抽屉状态只读（0050）

- 日期：2026-12-21
- 反馈：打开任务详情后，状态只需要展示，不在抽屉内修改。
- 范围：只改 Tasks 详情抽屉的状态展示与状态移动入口；不改 API / IPC、数据库、状态业务或排序。

## 1. 改动

### 抽屉：状态只读

- 移除详情抽屉的「状态」下拉框，属性区改为带状态点的只读文本（例如 `待办 · TODO`）；抽屉顶部的状态点、中文状态与状态码保留。
- 抽屉仍提供编辑 Task、删除 Task、只读的项目/优先级/截止日期/创建时间/完成时间；编辑表单本身不包含状态字段。

### 替代入口：更多菜单 →「移动到…」

为了不让状态修改只剩拖拽，卡片 `…` 更多菜单新增「移动到…」入口（带可访问名称 `移动 Task「标题」`）。打开独立的 **移动 Task** 模态框：

- 列出六个固定状态；当前状态禁用并标注「当前」，其他状态为可点击按钮；
- 打开后焦点进入第一个可用状态按钮；`Escape` / 取消 / 背景点击关闭（保存中不关闭），关闭后把焦点还给该 Task 卡片的更多按钮，即使 Task 已换列也按 `data-task-id` 找到新卡片；
- 点击其他状态复用既有 `moveTask` / `setTaskStatus`：等待中禁用所有选项与取消（文案「正在保存状态…」）；不做乐观移动；失败时模态框保持打开，原位显示真实 `移动失败：…`，可重试；同状态 no-op；成功后模态框关闭，卡片更新到目标列，并显示既有状态通知；
- 既有拖拽跨列、整卡拖影、原生横向自动滚动与指针位置命中保持不变；抽屉不再承担状态修改。

## 2. 测试（先红后绿）

- 更新旧测试：原来通过抽屉 `<select>` 移动的用例，现在通过更多菜单 →「移动到…」模态框操作；仍覆盖六种状态任意跳转、刷新后持久化、等待中禁用、失败不移动并重试、重新排序等断言。
- 只读断言：六个状态的详情抽屉均 `queryByRole('combobox') === null`，并显示 `待办 · TODO` 等只读文本；抽屉内不存在「移动 Task」控件。
- 新增键盘/焦点用例：当前状态按钮 disabled、六个状态按钮都在、打开后焦点在移动对话框内、`Escape` 关闭并把焦点还给更多按钮，不调用 `setTaskStatus`。
- 聚焦：`pnpm exec vitest run src/pages/taskViewModel.test.ts src/Tasks.test.tsx --maxWorkers=2 --testTimeout=20000` → **2 文件 / 42 项通过**。
- `pnpm exec tsc --noEmit`、`pnpm build` 通过（仅既有 >500kB chunk 提示）。

## 3. 真实 Tauri 预览检查

- 用 0050 分支重建只替换临时预览 exe（`%TEMP%\devdesk-targets\preview-0045-open\debug\devdesk.exe`），保留预览配置的 `dragDropEnabled: false` 与隔离的 WebView localData；未替换安装版。
- 在 1440×960 真实 WebView2 通过 CDP DOM 交互（不写生产数据）：打开 `test2` 详情 → `selects=0 / comboboxes=0`，属性区只读「待办 · TODO」；关闭后更多菜单包含「移动 Task」「编辑」「删除」；打开「移动 Task」模态框 → 六项 275×42px，当前 TODO disabled 且有「当前」，焦点在「待整理 BACKLOG」，无菜单遗留、无横向页面溢出；取消后模态关闭、焦点回到 `更多操作：test2`，数据状态保持 `test2: TODO` 未变。
- 截图：
  - [只读状态详情抽屉](evidence/tasks-readonly-drawer-0050.png)
  - [更多菜单中的「移动到…」](evidence/tasks-more-menu-move-0050.png)
  - [移动 Task 模态框](evidence/tasks-move-dialog-0050.png)

## 4. 最终门禁 / 边界

- 合入最新 main 后的最终树：`pnpm exec vitest run --maxWorkers=2 --testTimeout=20000` → **28 文件 / 407 项通过**；`pnpm build` 通过（仅既有 >500kB chunk 提示）；`git diff --check` 通过。
- 仅前端 UI 与测试、文档变化；未改 API / IPC / 数据库，未运行或修改 Rust 逻辑，未安装/替换安装版，未 push。
- 拖拽仍是主要路径；更多菜单的移动模态框是键盘、触屏和需要精确选择目标状态时的替代入口，避免为抽屉保留会误触的状态下拉框。
