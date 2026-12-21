# Tasks 筛选下拉双重焦点框（0051）

- 日期：2026-12-21
- 反馈：选择下拉后，框有问题。
- 范围：仅 Tasks 筛选下拉的焦点描边；不改筛选逻辑、下拉选项、键盘操作、API / IPC、数据库或其它控件。

## 1. 根因（真实预览复现）

在 1440×960 的真实 WebView2 预览中，用鼠标点击「全部优先级」下拉：

- `.tasks-index-page select:focus-visible` 给内部 `<select>` 画了 `outline: 2px solid var(--ds-accent-hover); outline-offset: 2px`；
- 同时 `.task-filter:focus-within` 已给外层圆角筛选框画了同样的 2px 焦点环；
- 于是原生下拉列表打开时，筛选框和透明 select 各出现一层蓝色框，看上去是双层／过厚焦点边框。点击后 `s.matches(':focus-visible') === true`，两层 outline 的 computed style 都是 `2px solid`；并非下拉选项或过滤值的问题。

## 2. 修复

在 `apps/desktop/src/styles.css` 紧接现有 focus visibility 规则添加：

```css
.tasks-index-page .task-filter select:focus-visible {
  outline: none;
}
```

- 保留外层 `.task-filter:focus-within` 的 8px 圆角框与 2px accent 焦点环（唯一的焦点可见反馈）；
- 平台原生 `<select>` 在点击时仍保持实际焦点与 `:focus-visible` 语义，只是不再重复描边，因此键盘 Tab 到筛选框仍有外框焦点环；
- 不改变 native select 的尺寸、透明背景、选项、筛选值或过滤结果。

## 3. 测试

- `apps/desktop/src/Tasks.test.tsx` 新增 CSS 回归断言 `uses one focus ring on the filter frame and does not outline the native select too`：外层 `.task-filter:focus-within` 仍有 2px outline，`.tasks-index-page .task-filter select:focus-visible` 必须 `outline: none`。先写测试看到按预期失败（未加规则时 regex 不匹配），加规则后通过。
- `pnpm exec vitest run src/Tasks.test.tsx --maxWorkers=2 --testTimeout=20000`：**38 项通过**。
- `pnpm exec tsc --noEmit`、`pnpm build` 通过（仅既有 >500kB chunk 提示）。

## 4. 真实 Tauri / WebView2 检查

- 用 0051 分支重新构建临时预览（保留 `dragDropEnabled: false`、隔离的 WebView localData 与临时 exe），未替换安装版。
- 鼠标点击优先级筛选打开原生列表后，computed style：
  - 外层 `.task-filter`：`outline: 2px solid rgb(168, 180, 245)`、`outline-offset: 2px`、`border-radius: 8px`；
  - 内部 select：outline style 为 `none`（不再画线），`focus-visible` 仍为 true 且是 activeElement。
- 选择 `HIGH`（页面只读过滤为「高」）后同样只有外层单层焦点框；清空回 `all` 后卡片恢复 5 条，无页面横向溢出（`document.scrollWidth=1425`，视口 1440）。过滤前后数据未修改。
- 截图：
  - [修复前：打开优先级下拉，双层焦点框（真实预览）](evidence/tasks-filter-focus-before-0051.png)
  - [修复后：打开优先级下拉，只有外层单层圆角焦点框](evidence/tasks-filter-focus-after-0051.png)
  - [修复后：选择「高」筛选，仍只保留外层焦点框](evidence/tasks-filter-high-after-0051.png)

## 5. 最终门禁 / 边界

- 合入最新 main 后的最终树：`pnpm exec vitest run --maxWorkers=2 --testTimeout=20000` → **28 文件 / 408 项通过**；`pnpm build` 通过（仅既有 >500kB chunk 提示）；`git diff --check` 通过。
- 只改 CSS、Tasks 测试与文档；未改 API / IPC / 数据库；未替换已安装客户端，未 push。
