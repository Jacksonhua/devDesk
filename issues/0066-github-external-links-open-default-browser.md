---
id: 66
title: "修复 GitHub 外部链接点击无反应：改为在系统默认浏览器打开"
milestone: M3
type: AFK
label: ready-for-agent
status: done
blocked_by: []
started_at: 2026-12-25T14:44:27.025Z
completed_at: 2026-12-25T15:09:32.773Z
---

# 0066 — 修复 GitHub 外部链接点击无反应：改为在系统默认浏览器打开

## What to build

用户反馈：多个 GitHub 外链点击后没有任何反应。已确认的现场包括：项目详情的「去 GitHub 允许读取这个 GitHub 仓库」、GitHubRepo 详情的「在 GitHub 查看仓库」与 htmlUrl、PR 详情的「在 GitHub 查看 Pull Request」；排查后不止这些：`target="_blank"` 的外链共 15 处，还覆盖 GitHub 页的仓库外链、「去 GitHub 选择仓库」、Settings/GitHub 连接面板的安装/选择仓库链接与 device flow 的 verificationUri、Issue 详情「在 GitHub 查看 Issue」、Issue/PR 的评论、Review、Commit、CI Check 链接。全部是普通 `<a target="_blank">`，没有任何点击处理；当前 Tauri 窗口配置没有 onNewWindow，Tauri 2 `WindowConfig` 默认 `OnNewWindow::Deny`，`config_new_window_handler` 返回 None，wry 在 WebView2 的 `NewWindowRequested` 回调里直接 `SetHandled(true)`，于是新窗口请求被静默吞掉，既不开系统浏览器也不报错。仓库里也没有 opener 插件或打开 URL 的命令，现有测试只断言 href/target，从未验证点击后的结果。

需要做的修复：
1. 新增后端命令 `open_external_url(url)`（纯用户点击触发的 handoff，不读写数据库，不访问 GitHub API，不改变任何外部状态），严格解析并只允许 `https://github.com/...`（必须是 https、主机恰为 github.com、无 userinfo、无自定义端口；拒绝 http、其他 host/scheme、凭据、端口、空值与非法 URL）。Windows 用系统默认浏览器打开，优先使用已缓存的 `windows-sys` ShellExecuteW（不新增无法离线获取的依赖；不允许 shell 拼接），启动失败返回带上下文的错误。
2. 前端集中一个 ExternalLink 组件或等价单一入口，替换全部 15 个 `target="_blank"` 外链：点击时 preventDefault 后调用该命令；保留 `href`、`target="_blank"`、原有 rel/className/aria 属性与键盘可达性；命令失败要在界面显示可读的错误（role="alert"），不能再静默无反应。
3. 顺带修复 Project 详情页 GitHub 状态行：当前 `<a href="#project-github-section">` 在 HashRouter 下会把路由 hash 改掉（落到 `#project-github-section`，被 catch-all 送去 Overview），而不是滚到当前页的 GitHub 仓库区。改为阻止改址并滚动到 `#project-github-section`（保留可聚焦、键盘/Enter 可触发），补回归测试。
4. 保持外部只读与最小改动：不新增 GitHub 读取请求、mutation、凭据/数据库/同步变更；不改目录打开、Agent 打开等其他入口。补专注回归测试：组件点击调用命令并阻止默认新窗口；失败有 alert 文案；后端 URL 白名单/拒绝用例；Project 详情状态链接不再把 HashRouter 路由改走。最后跑聚焦测试、类型检查/前端构建、cargo fmt --check 与 clippy（含测试 target）。真实 Tauri 窗口验证：若 CUA 授权不可用，如实记录未验证，不宣称通过。

## Acceptance criteria

- [x] 全部 15 个 GitHub 外部链接（Project 卡片 / GitHub 页 / Settings 连接面板与 device flow verificationUri / GitHubRepo 详情两处 / PR 与 Issue 详情及其评论、Review、Commit、CI Check）都走统一入口，不再用裸 target="_blank" 新窗口请求；点击后调用系统默认浏览器打开对应 GitHub HTTPS URL。
- [x] 后端 open_external_url 只接受 https://github.com/...（默认端口、无 userinfo）；拒绝 http、其他主机/协议、凭据、自定义端口与非法 URL，并以 Rust 单元测试证明被拒绝的输入不会触达浏览器启动路径。
- [x] 浏览器启动失败时界面显示可读的 role="alert" 错误，不静默无反应；成功路径不渲染错误。不存在任何 shell 命令拼接或新增 GitHub 读取/mutation/数据库写入。
- [x] 链接仍保留可访问性：有 href、target="_blank"、原 rel/className/aria 属性，键盘 Enter 激活也会走同一打开路径；相关既有测试通过。
- [x] 新增专注前端回归测试证明点击外链会 preventDefault 并调用 open_external_url（失败有可见错误），不是只断言 href/target 属性。
- [x] Project 详情页 GitHub 状态行点击后不再改变 HashRouter 的 location hash / 跳到 Overview，而是滚动到当前页 #project-github-section；有回归测试，键盘可达。
- [x] 受影响旧测试、前端 typecheck/build、cargo fmt --all -- --check 与 cargo clippy --all-targets -- -D warnings 通过；报告如实列出未完成的真实窗口验证（若无法授权）与任何限制。

## Blocked by

None - can start immediately.
