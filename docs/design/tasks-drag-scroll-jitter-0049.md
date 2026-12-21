# Tasks 拖拽边缘抖动修复（0049）

- 日期：2026-12-21
- 背景：0048 添加边缘自动滚动后，用户反馈「有的地方一拖，整个页面都震动」。
- 根因复现：0048 自定义 `requestAnimationFrame` 边缘滚动与 Chromium 原生拖拽自动滚动叠加，实测看板横向速度约 **1300px/s**；并且滚动时命中解析先读 `event.target.closest('.task-column')`，原生自动滚动后该目标会滞留，旧列高亮不跟随当前指针下的列，drop 也可能被解析到旧列。
- 修复范围：Tasks 拖拽自动滚动与命中/高亮解析；不改数据、API / IPC、数据库或状态语义。保留 0047 的 Windows `dragDropEnabled: false` 与 0048 的整卡拖影、120ms 高亮过渡。

## 1. 修复

1. **移除自定义 rAF 滚动**：删除 `dragEdgeScrollStep`、`scrollBoardDuringDrag`、动画帧 ref 与清理 effect；不再由应用代码写 `scrollLeft`，完全交由 Chromium 原生拖拽自动滚动处理 `.task-board-scroll`（它本身已有 `overflow-x: auto`）。
2. **命中只按指针 + 当前列矩形**：`dropStatusAtPointer(board, pointerX)` 读取每列实时的 `getBoundingClientRect()`（会扣除当前 `scrollLeft`），调用既有 `resolveDropStatus` 找列；`dropStatusFor` 先按指针位置解析，只有布局宽度全为 0 的无布局环境（jsdom）才回退 `event.target.closest()`，真实浏览器中不信任可能滞留的 `event.target`。
3. **滚动时同步高亮**：`.task-board-scroll` 的 `onScroll` 调用 `handleBoardScroll`，在拖拽中读取最后保存的 `dragPointerXRef`，按当前列位置重新解析目标并更新 `dragOverStatus`，所以原生滚动经过列/间隙时高亮会跟随指针下当前列。
4. `handleBoardDragOver` 不再调用自定义滚动，仅记录指针 X、用 X 解析 target、设置 dropEffect 与高亮；`handleBoardDrop` 同样用 X 解析最终列，避免浏览器把 drop 送到滚动前旧 column。
5. 看板高度、整卡 `setDragImage`（含按下偏移）、列目标 120ms 过渡与 `prefers-reduced-motion` 支持保持不变。

## 2. 自动测试

- 删除已过时的 `dragEdgeScrollStep` 单测与 0048 的“自定义自动滚动”单测（该行为已被移除，不再是有意义的需求）。
- 新增 2 项 `Tasks.test.tsx` 断言：
  - `leaves drag auto-scroll to the browser...`：右边缘 `dragover` 后等待 40ms，`scrollLeft` 保持不变（证明应用不再额外滚动；原生滚动在 jsdom 中不存在）。
  - `resolves the target from pointer x as the board scrolls...`：dragover → TODO，模拟原生滚动 `scrollLeft=276` + `scroll` 事件后，高亮从 TODO 切换到 IN_PROGRESS；再模拟 drop 送到旧 TODO 元素但指针 X=400，仍调用 `setTaskStatus('task-1','IN_PROGRESS')`。
- 保留 0046/0048 的整卡拖影、空白/列间落点、同列 no-op、pending、失败保留原列重试、抽屉焦点、Tauri 配置测试等。
- `pnpm exec vitest run src/pages/taskViewModel.test.ts src/Tasks.test.tsx --maxWorkers=2 --testTimeout=20000`：**2 文件 / 41 项通过**；`pnpm exec tsc --noEmit` 通过。

## 3. 真实 Tauri / WebView2 QA（隔离副本）

隔离配置：`com.devdesk.desktop.qa0049`、`appDirectoriesOverride=%TEMP%\devdesk-0049-qa-app`、`dragDropEnabled:false`、CDP 9228；启动前复制真实 DB 到 QA 目录，生产库未写入（QA 脚本只操作副本）。

在 1008×820 CSS 视口（看板可滚动宽 1644 / 客户端宽 697，maxScroll=947）用真实 WebView2 的原生拖拽 + 指针停在右边缘：

| 项目 | 0048 修复前 | 0049 修复后 |
|---|---|---|
| 横向滚动来源 | 自定义 rAF + Chromium 原生叠加 | 仅 Chromium 原生 |
| 实测速度 | 约 1320 px/s | **约 781 px/s** |
| scrollLeft 单调性 | 单调但过快 | 0→234，单调，无回退 |
| 页面/窗口滚动 | 无 | `window.scroll`、`document.scroll` 均保持 0 |
| 滚动后高亮 | 停在旧列 IN_PROGRESS | 目标列 REVIEW 与 `elementFromPoint` 一致（1 个 16ms 过渡帧后稳定） |
| 滚动后直接在边缘松开 | 可能丢到旧列 | **`test3` 从 TODO 落到指针所在 REVIEW，并写入 `状态已更新：REVIEW · 待评审`** |

- 真实拖拽观测采样约 1 秒：无 `scrollLeft` 回退、无窗口/文档滚动、无自定义残余动画；`scrollLeft` 从 0 到 234 后稳定。
- 释放落列后 DOM 状态、概览与通知一致；写入调用仍为既有 `setTaskStatus`。
- 生产数据未由 QA 触碰；验证结束后恢复 QA 清理窗口数据，再以真实 app data 重建预览。

## 4. 最终门禁

- 最终树（合入最新 main 后）：`pnpm exec vitest run --maxWorkers=2 --testTimeout=20000`：**28 文件 / 406 项通过**；`pnpm build` 通过（仅既有 >500kB chunk 提示）；`git diff --check` 通过。
- 未改 Rust/数据库；0047 的 `cargo test --test installer_config` 结论仍有效。
- 未替换已安装客户端；未 push。
