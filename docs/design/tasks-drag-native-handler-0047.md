# Windows 下 Tasks 拖拽被 Tauri 原生处理器拦截（0047）

- 日期：2026-12-21
- 现象：0045/0046 的 HTML5 拖拽在 jsdom 与 CDP 输入下通过，但真实鼠标操作一直无法把卡片从待整理拖到其他列。
- 根因：Tauri 2 的窗口默认 `dragDropEnabled: true`。本机 `@tauri-apps/cli/config.schema.json` 对该字段的说明明确写道：Windows 上默认的原生拖放处理器会替换 WebView2 的处理器，**必须禁用后才能使用前端 HTML5 drag and drop**。CDP 注入绕过了这一原生层，因此此前的验证是假阳性。
- 修复：`apps/desktop/src-tauri/tauri.conf.json` 的唯一主窗口增加 `"dragDropEnabled": false`。全仓检索确认没有任何 `DragDropEvent` / Tauri 原生文件拖放入口依赖此能力。
- 回归保护：`apps/desktop/src-tauri/tests/installer_config.rs` 新增 `main_window_disables_tauri_native_drag_drop_for_frontend_html5_drag`，断言仅有一个 `main` 窗口且 `dragDropEnabled === false`。
- 验证：
  - 新测试在配置修改前失败（`Null != false`），修改后 `cargo test --test installer_config`：**4 passed**。
  - `cargo fmt --all -- --check` 通过。
  - 用该配置重建预览窗口后，用户实际拖动 Tasks 卡片可以跨列移动（反馈为「有点不顺畅」，确认拖动已生效）；后续手感优化由 0048 处理。
  - 未改数据库、API / IPC 或任务状态业务；未替换已安装客户端。
