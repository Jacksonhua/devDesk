# Tasks 拖拽落点修复（0046）

- 日期：2026-12-21
- 背景：0045 的拖拽在合成测试与按列表头拖放中成功，但真实使用时仍觉得「拖不动」。
- 范围：Tasks 看板拖拽命中范围、列高和拖拽提示；不改状态业务、API / IPC / 数据库与排序。

## 1. 根因（已复现）

1. **空列只有内容高度。** 真实窗口里 5 个 Task 都在 BACKLOG，其余五列围绕「暂无任务」只有约 **93px** 高（BACKLOG 为 461px）。用户拖往空列中部／下方时，指针常落在列下方的 `.task-board` 空白区，列上的 `dragover` / `drop` 接收不到，于是没有任何反馈。
2. **看板容器没有拖放处理。** `.task-board` 的 16px 列间距、列下空白没有 `dragover` / `drop` 处理器。即使指针在列边界，进入空白区只触发 `dragenter` 后被浏览器拒绝，后续落列也不会发生。
3. **进入新区域的第一拍是 `dragenter`。** 只在 `dragover` 调用 `preventDefault()` 时，指针从列体进入列间空隙的 `dragenter` 没有被取消，真实 WebView2 中浏览器不会继续派发 `dragover`，导致列间空隙无法落列。该点已用当前运行窗口的实际事件序列复现并修正。

## 2. 修复

- **列等高于看板可用高度。** `.task-board` 改为 `align-items: stretch` 并设 `min-height: clamp(280px, calc(100vh - 292px), 760px)`；`.task-column` 纵向拉伸。空列因此也提供完整高度的落点，列头与卡片集中在上方，不从事务内容撑高。`DONE` / `CANCELLED` 折叠时仍回到内容高度（实测 44px），计数不变。
- **拖放提升到整个看板。** 移除列级 `dragover` / `drop`，在 `.task-board` 统一处理 `onDragEnter` / `onDragOver` / `onDrop`：
  - 指针落在某列（含其后代）→ 该列；
  - 指针在列间空隙或看板空白区 → 按指针横坐标取水平中心最近的列；平手取更靠前的看板列。
  - 纯函数 `resolveDropStatus(columns, pointerX)` 位于 `taskViewModel.ts`，有独立单测。
- **入口即允许拖放。** 看板 `dragenter` 与 `dragover` 共用同一解析并调用 `preventDefault()`，修复真实 WebView2 中从列进入 16px 间距时只有 `dragenter` / `dragleave`、没有后续 `dragover` 的问题。
- 可发现性：卡片打开按钮的 `title` 为「打开任务详情；拖到其他列可修改状态」，按钮悬停光标为 `grab`、按下时为 `grabbing`（仅样式与提示，不增常驻拖拽按钮）。

保留 0045 语义：只有目标状态 != 原状态时才调用既有 `setTaskStatus`；不乐观移动、失败留在原列并显示真实错误、成功后才更新完成时间与排序；不写回列内顺序；抽屉状态选择仍可供键盘与触屏使用。

## 3. 自动测试

- `src/pages/taskViewModel.test.ts` 新增 `resolveDropStatus` 单测：列内、空隙、两侧边缘、看板外、空列集合。
- `src/Tasks.test.tsx` 新增 2 项组件测试：
  - 在列间空隙 `dragenter` / `dragover` / `drop` 时取消默认并解析到最近列，调用一次 `setTaskStatus`；
  - 在空列下方看板空白区拖放时也解析到对应列并落列；
  - 原有跨列拖拽、同列 no-op、pending、失败保留原列并重试、抽屉焦点/Escape 等测试全部保留。
- `pnpm exec vitest run src/pages/taskViewModel.test.ts src/Tasks.test.tsx --maxWorkers=2 --testTimeout=20000`：**2 文件 / 38 项通过**。
- `pnpm exec tsc --noEmit`：通过。
- 最终树（合入最新 main 后）：`pnpm exec vitest run --maxWorkers=2 --testTimeout=20000`：**28 文件 / 403 项通过**；`pnpm build` 通过（仅既有 >500kB chunk 提示）；`git diff --check` 通过。

## 4. 真实 Tauri / WebView2 验证

隔离 QA 构建：`com.devdesk.desktop.qa0046`、`appDirectoriesOverride=%TEMP%\devdesk-0046-qa-app`、`CARGO_TARGET_DIR=%TEMP%\devdesk-targets\0046-qa-debug`、`CARGO_PROFILE_DEV_DEBUG=0`、CDP 9227。启动前把本机真实 DB 复制到 QA 临时目录，**生产数据库保持原 5 个 BACKLOG 任务不变**。

- 初始 1920×1080：六列均为 **260 × 760px**，全部等高；看板宽 1640px，无页面级横向溢出，页面无多余纵向滚动。
- 旧问题位置（TODO 列下方 y=board.top+500）现在 `elementFromPoint` 命中 `SECTION.task-column[data-status="TODO"]`，不再是空白 `.task-board`。
- 用 CDP 实际鼠标按下（停留 120ms）/ 连续移动 / 释放完成 5 次拖放，全部 `ok=true`，拖拽中有 `.is-dragging` 及对应 `.is-drop-target`：
  1. `test2` → TODO（空列下方空白区）；
  2. `test3` → IN_PROGRESS（TODO / IN_PROGRESS 的 16px 列间空隙，按最近列落入 IN_PROGRESS）；
  3. `test4` → REVIEW（空列下方空白区）；
  4. `64s` → DONE（空列下方空白区，DONE 记录完成，概览已完成=1）；
  5. `test2` → CANCELLED（空列下方空白区）。
- 拖后刷新窗口：落列结果、计数（全部 5 / 未完成 3 / 已完成 1 / 已取消 1）保持不变，证明走真实 `setTaskStatus` 持久化而非内存占位。
- DONE 折叠：列回到 44px 高、卡片 0、计数 1；展开恢复 1 张。
- 响应式复验：1440×960 列高 668px；1008×820 列高 528px；744×900 列高 608px、页面自然纵向滚动。所有宽度列宽均保持 260px，页面无横向溢出，看板内部横向滚动。

实机截图（隔离 QA 数据副本）：

- [修复后初始全屏：六列等高](evidence/tasks-drag-hit-area-initial.png)
- [空白区与间隙拖放后的全屏](evidence/tasks-drag-hit-area-fixed.png)
- [1440×960](evidence/tasks-drag-hit-area-1440.png)
- [744×900](evidence/tasks-drag-hit-area-narrow.png)

## 5. 边界

- 仅在现代 Chromium/WebView2 的原生 HTML5 拖拽上使用；不需要新库或新 API。
- 看板空白区的拖放按横坐标取最近列，不改变任务所属列之外的任何字段；不提供列内重排。
- 拖拽仍是增强路径，键盘/触屏通过抽屉状态下拉完成同样状态变更。
