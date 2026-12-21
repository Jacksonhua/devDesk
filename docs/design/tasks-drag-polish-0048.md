# Tasks 拖拽手感优化（0048）

- 日期：2026-12-21
- 背景：0047 关闭 Tauri Windows 原生拖放处理器后，用户确认真实拖动可用，但反馈「有点不顺畅」。
- 范围：拖拽视觉反馈与横向可发现性；不改状态语义、API / IPC / 数据库、排序或 0047 的窗口配置。
- 保持：`apps/desktop/src-tauri/tauri.conf.json` 主窗口仍为 `dragDropEnabled: false`。

## 1. 手感问题与处理

1. **拖影几乎是空的。** 卡片上的可拖拽点击区域是透明覆盖按钮（`.task-card-open`），浏览器默认会抓这个不可见按钮的截图作为 drag image，用户拖动时看不到完整卡片跟随指针。
   - 修复：`handleCardDragStart` 读取按下的整张 `.task-card` 与其 bounding rect，调用 `dataTransfer.setDragImage(card, offsetX, offsetY)`，偏移按真实按下点 clamp 在卡片内；仍然使用 `text/plain` 传递 task id，并保留 ref 兜底。若宿主没有 `setDragImage` 或调用失败，拖拽照常继续。
   - 状态更新在设置拖影之后，避免拖影快照套用 `.is-dragging` 的淡化样式。
2. **边缘没有自动横向滚动。** 在 1440 / 1008 / 760 宽度下后面的状态列在视口外，拖到右边缘仍需先放下鼠标滚轮再拖，打断连续操作。
   - 修复：看板滚动容器通过 ref 暴露；`dragover` 在距可见边缘 56px 内时，启动单个 `requestAnimationFrame` 循环，按距离比例每帧最多 10px 连续滚动 `scrollLeft`，到 `scrollWidth-clientWidth` 边界自动停止。指针回到中间、离开看板或拖拽结束时立即取消帧，不留下定时器。视口太窄或没有横向溢出时不滚动。
   - 纯函数 `dragEdgeScrollStep` 位于 `apps/desktop/src/pages/taskViewModel.ts`。
3. **高亮切换偏生硬。**
   - 修复：目标列的背景/边框仅增加 **120ms** 的过渡；`prefers-reduced-motion: reduce` 下关闭。没有阴影、发光或位移。
4. 已有 `cursor: grab` / `grabbing` 与 `title="打开任务详情；拖到其他列可修改状态"` 保留。

## 2. 自动测试

- `taskViewModel.test.ts`：新增 `dragEdgeScrollStep` 边界、左右方向、偏移视口坐标、过窄视口 no-op 断言。
- `Tasks.test.tsx`：新增两项测试：
  - `setDragImage` 收到**整张 card**，而不是打开按钮；指针偏移为 `60,24`，`setData` 仍为 `text/plain → task id`。
  - 右侧边缘 `dragover` 触发递增、中间停止、左侧反向、两端 clamp、离开看板停止动画。
- `pnpm exec vitest run src/pages/taskViewModel.test.ts src/Tasks.test.tsx --maxWorkers=2 --testTimeout=20000`：**2 文件 / 41 项通过**。
- `pnpm exec tsc --noEmit`：通过。
- 最终树（合入最新 main 后）：`pnpm exec vitest run --maxWorkers=2 --testTimeout=20000`：**28 文件 / 406 项通过**；`pnpm build` 通过（仅既有 >500kB chunk 提示）；`git diff --check` 通过。

## 3. 预览实机检查

- 用 0048 分支 + 0047 的 `dragDropEnabled: false` 构建预览（隔离 WebView localData，保留真实 app data；未替换安装版），窗口 1920×1061，Tasks 页面正常。
- **自定义拖影**为浏览器原生 drag image，不出现在页面截图中；通过真实数据下的拖拽代码路径与上面的参数单测验证。
- 通过 CDP 在 1008×820 布局视口（看板可滚动宽度 1644 / 可见宽度 697）做只读拖拽手感检查：将 `test2` 从待整理拖到右侧 56px 边缘带后，`scrollLeft` 从 0→99→742 连续增长（约 500ms 内），目标高亮跟随；随后移回中间、滚回 0 并在原列松开（同列 no-op，无状态写入）。拖拽结束后 `dragging=false`、无抽屉、无自动滚动残留，并恢复为 1920×1061 窗口。
- 0047 已确认真实 Tauri 窗口中的物理跨列拖动可用；此任务没有重新引入原生拖放拦截。

## 4. 已知限制

- 自动横向滚动使用 `dragover` + `requestAnimationFrame` 连续滚动，仅在看板可横向滚动且指针位于 56px 边缘带内生效；到边界自动停止。
- 不提供列内重排；跨列后仍按既有默认规则排序，提交仍只调用 `setTaskStatus` 且不乐观移动。
- 触摸与键盘继续使用抽屉里的状态下拉，不依赖 HTML5 拖拽。
