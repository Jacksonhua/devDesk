# Tasks 中屏六列自适应看板（0054）

- 日期：2026-12-22
- 范围：仅 Tasks 看板的中屏宽度；不改数据、任务状态、API、持久化、拖拽/折叠/菜单/抽屉逻辑。
- 相关样式：[apps/desktop/src/styles.css](../../apps/desktop/src/styles.css) 的 `0054 — Medium windows` 媒体查询。
- 规则测试：[apps/desktop/src/Tasks.responsive.test.ts](../../apps/desktop/src/Tasks.responsive.test.ts)。

## 目标与边界

用户确认的方案限定在 **1200–1899px** 的窗口宽度（CSS viewport）：

- 六列同时可见，不出现横向滚动；列宽随窗口在约 140–220px 之间弹性变化。
- **≥1900px** 保持原有 full-screen 布局：页面加宽到最多 1720px、六列固定 `260px`、`16px` 间距，列头仍显示英文状态码。
- **<1200px**（包含窄屏）完全保持原行为：固定 260px 列，原有 `overflow-x: auto` 横向滚动、英文状态码与字号均不改。

## 实现

在样式表末尾、原 full-screen 媒体查询之前增加：

```css
@media (min-width: 1200px) and (max-width: 1899px) {
  .task-board-scroll { overflow-x: hidden; }
  .task-board { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 12px; width: 100%; min-width: 0; }
  .task-column { width: auto; min-width: 0; max-width: none; padding: 8px 8px 9px; }
  .task-status-code { display: none; }
  .task-card { padding: 9px 8px 8px 9px; }
  .task-card-title { font-size: 13.5px; letter-spacing: 0; }
  .task-card-description { font-size: 11.5px; }
  .task-card-meta { gap: 3px 6px; }
  .task-due { max-width: 100%; flex-wrap: wrap; white-space: normal; row-gap: 1px; }
}
```

- 原 `.task-board` 的 `display:flex; width:max-content` 与 `.task-column` 的 `width/min-width/max-width:260px` 只在全屏和窄屏生效；中屏由六等分 grid 接管，因此不改变其他宽度。
- 中屏隐藏 `.task-status-code`（视觉列头只剩中文状态、数量、可折叠列的箭头）；列头 `h2` 原有的 `aria-label="<中文状态> <原始状态>"` 保留完整。状态码节点仍在 DOM，抽屉/无障碍名称不受影响。
- 标题保持 `.task-card-title` 的 `overflow-wrap:anywhere`，中屏降低到 13.5px 以适配窄轨；长标题换行而不是横向撑破列。描述保持两行截断，字号 11.5px。
- 项目名复用 `.task-card-project span` 原有 `overflow:hidden; text-overflow:ellipsis`；中屏只收紧 meta 间距。`task-due` 原先 `white-space:nowrap`，中屏允许在自身内换行，避免“已逾期 · 12月20日”在有逾期前缀时溢出。日期/优先级信息不隐藏。
- 没有 JS/状态变更：拖拽落点、折叠、更多菜单、只读/编辑抽屉等继续使用原实现。

## 真实窗口验证

用任务 worktree 的 Vite 前端 + 已构建的 Tauri dev shell，在真实 WebView2 窗口通过 DevTools Protocol 设置 CSS viewport 并测量 DOM 边界（DPR=1，theme=dark）：

| viewport 宽 | 布局 / gap | 六列可见 | 每列宽（含 border） | scroller client/scroll | `overflow-x` | 英文状态码 | 卡片/页面横向溢出 |
|---:|---|---|---:|---:|---|---|---|
| 1200 | grid / 12px | 是 | 140.0px | 904 / 904 | hidden | 隐藏 | 0 / 0 |
| 1280 | grid / 12px | 是 | 153.3px | 984 / 984 | hidden | 隐藏 | 0 / 0 |
| 1440 | grid / 12px | 是 | 180.0px | 1144 / 1144 | hidden | 隐藏 | 0 / 0 |
| 1899 | grid / 12px | 是 | 219.3px | 1380 / 1380 | hidden | 隐藏 | 0 / 0 |
| 1900 | flex / 16px | 是 | 260.0px | 1644 / 1644 | auto | 显示 | 0 / 0 |
| 1920 | flex / 16px | 是 | 260.0px | 1644 / 1644 | auto | 显示 | 0 / 0 |
| 1199 | flex / 16px | 否（横向滚动） | 260.0px | 888 / 1644 | auto | 显示 | 0 / 0 |
| 1024 | flex / 16px | 否（横向滚动） | 260.0px | 713 / 1644 | auto | 显示 | 0 / 0 |
| 760 | flex / 16px | 否（横向滚动） | 260.0px | 713 / 1644 | auto | 显示 | 0 / 0 |

- 1200–1899：六列宽度完全相等，所有列 `left/right` 落在 scroller 可视范围内；列头 `scrollWidth-clientWidth=0`；卡片/元信息无横向溢出。
- 1200px 下逐项验证：DONE 列折叠按钮 `aria-expanded` 从 true → false → true 切换；REVIEW 列更多菜单完整落在视口内（`left=692, right=850, top=309, bottom=420`，菜单项为 移动到… / 编辑 / 删除）；打开任务详情抽屉标题 `test1`、关闭按钮自动获得焦点、抽屉 `fullyVisible=true`、关闭后无残留 dialog。
- 1200px 下用临时 DOM 文本压力检查（只改页面 DOM，已恢复，不写数据库）：34 个中文字符的标题自动换成 7 行，标题/卡片横向溢出均为 0，卡片高度 254px 仍完整在列内；长项目名 `devdesk-github-test-very-long-project-name` 被省略号截断且不超出卡片。
- 1900px 与 1920px 保持固定 260px 列、16px gap 和英文状态码；1199px/1024px/760px 保持 `flex` + `260px` + 横向滚动 + 英文状态码，未引入窄屏规则。

## 验证结果

- `pnpm --dir apps/desktop exec tsc --noEmit`：通过。
- `pnpm --dir apps/desktop exec vitest run src/Tasks.responsive.test.ts`：3 项通过。
- `pnpm --dir apps/desktop exec vitest run src/Tasks.test.tsx`：38 项通过。

## 证据截图（真实应用，非概念稿）

![Tasks 中屏 1280px：六列全部可见](evidence/tasks-medium-1280.png)

![Tasks 中屏 1440px](evidence/tasks-medium-1440.png)

![Tasks 中屏 1200px 下限](evidence/tasks-medium-1200.png)

![Tasks 全屏 1920px：保持原布局](evidence/tasks-medium-1920.png)

![Tasks 1199px：保持原横向滚动布局](evidence/tasks-medium-1199-scroll.png)
