# 0038 — Projects 原生目录选择器与扫描表单对齐

本工单修复 0003 Projects 页的用户反馈：扫描表单的按钮看起来是歪的，且用户希望在 Windows 资源管理器里选目录，而不是只能手输路径。0003 的扫描、候选与显式确认语义不变。

## 目录选择交互

- `ProjectsPage` 的“选择目录”调用 `DesktopApi.pickProjectDirectory()`，其 Tauri 实现使用官方 `@tauri-apps/plugin-dialog` 的 `open({ directory: true, multiple: false, title: '选择要扫描的目录' })`。
- 这是 Windows 原生目录选择窗口（资源管理器式文件夹选择器），由用户在选择器里浏览与点击选择；DevDesk 不自动打开任意路径。
- 选择器只返回一个目录路径并回填“扫描目录”输入框；**不自动开始扫描**，不确认候选，不改变已确认项目。
- 取消（返回 `null`）保持原输入、已有候选和已确认项目。选择器打开期间，目录输入、选择与扫描按钮不可用并显示“正在打开目录…”；完成／取消／失败后恢复。
- 选择器发生错误时显示 `无法打开目录选择器：<detail>`（`role=alert`），保留输入和已有数据，不触发扫描。
- 用户仍可手动输入完整路径，行为与 0003 相同。

## 表单对齐

- 原布局把字段的提示文本放在 `TextField` 控件列内部，再用 `align-items: end` 对齐按钮，结果按钮对齐的是提示文案的底部，而不是输入框，看起来“歪”。
- 新布局：`扫描目录` 字段 + 选择／扫描操作区位于同一行网格（`align-items: end`）。操作区包含“选择目录”与“扫描工作副本”，两者统一 38px 高度，与输入框等高且底部对齐。
- 字段提示与表单级说明移到控件行外，使用 `project-scan-hint` 独占整行（说明可手输或选择目录）；提示、错误与结果区域在下方按顺序排布。网格仍保留 `minmax(0, 1fr)`，窄屏（≤760px）切换单列，两个按钮等宽换行。
- 视觉依据仍是 [DESIGN.md](../../DESIGN.md) / [UI 基座](ui-foundation.md) 的 `linear.app`：主按钮为 `Button` primary，选择器按钮为共享 `Button` ghost 样式（`ui.css` 的 `.ghost-button`，与已有设计 tokens 一致），图标使用本地打包的 `FolderOpen`。

## 权限

- Rust 启动时注册 `tauri_plugin_dialog::init()`。
- `src-tauri/capabilities/default.json` 只为 `main` 窗口追加 `dialog:allow-open`；不授予保存、确认、消息或 `dialog:default` 等未用权限；原有 `core:default` 与 `clipboard-manager:allow-write-text` 保留。
- 插件仅提供原生目录选择能力；不会自行扫描文件、写数据库或收集数据。Rust 守卫 `tests/dialog_permission.rs` 断言 capability 的最小权限边界。

## 测试

- `src/Projects.test.tsx` 增加 4 个测试：选择器打开→暂不自动扫描→回填路径→等待用户显式扫描；取消保持输入和已有 Projects；选择器失败保留状态并显示可读错误；提示位于表单控件之外并正确关联 `aria-describedby`。
- 既有 0003 的扫描、候选、确认、详情与错误测试保留。
- 验证命令：`pnpm --dir apps/desktop test`、`pnpm --dir apps/desktop build`、`cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --test dialog_permission`（及完整 Rust 套件）、`cargo fmt --check`、`cargo clippy --all-targets -- -D warnings`。
- 真实 Tauri 验收覆盖：点击“选择目录”打开原生选择器、选择真实目录、取消、回填后手动扫描、桌面／窄屏布局。
