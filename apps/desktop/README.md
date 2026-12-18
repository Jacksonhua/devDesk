# DevDesk Desktop — Walking Skeleton (0001)

这是 DevDesk 的第一个可运行桌面切片：Tauri 2 + React + TypeScript + Rust + SQLx/SQLite。它只提供数据库基础与最小健康页，不包含 Overview、Project、Task 等业务 UI。

## 前置环境

- Windows 10/11，已安装 WebView2 Runtime；
- Rust stable（MSVC 工具链）与 Visual Studio Build Tools（含 C++ 工具）；
- Node.js 24+ 与 pnpm。

## 命令

在仓库根目录：

```powershell
pnpm desktop:dev       # Vite 开发服务 + Tauri 桌面窗口
pnpm desktop:test      # Vitest 前端测试 + Cargo 数据库测试
pnpm desktop:build     # 构建桌面可执行文件（--no-bundle；安装包由 0002 负责）
pnpm test              # 看板测试 + 桌面测试
```

首次使用前端依赖时在 `apps/desktop` 运行 `pnpm install`。`pnpm desktop:build` 运行前会先做 TypeScript 检查和 Vite 生产构建，然后编译 Rust；不需要 `/no-bundle` 之外的打包工具。

## 最小健康页

页面真实读取当前本地状态：

- 数据库文件的真实路径（由 Tauri `app.path().app_data_dir()` 派生）；
- SQLite 版本、`journal_mode`、`PRAGMA foreign_keys`；
- SQLx Migration 记录、当前 schema 版本与成功标记；
- **持久化探针**：写入一条诊断文本，完全退出桌面程序再打开后验证记录仍存在。它不是用户 Task，也不属于未来看板业务数据。

READY 只在 migration 成功、WAL 开启、外键启用时显示；错误显示真实消息，不展示伪造的“正常”。

## 分层

```
React App（只调用 typed invoke 包装）
  → Tauri IPC commands
    → application（健康检查 / 探针验证 / UTC 毫秒）
      → repositories（参数化 SQL）
        → SQLite（应用数据目录的 data/devdesk.db）
```

- `src-tauri/src/database.rs`：创建应用数据目录、SQLite 连接池、SQLx Migrator。
- `src-tauri/src/repositories.rs`：查询健康指标与持久化探针。
- `src-tauri/src/application.rs`：健康判定、输入验证与业务编排。
- `src-tauri/src/commands.rs`：IPC 适配；`lib.rs` 组装 Tauri 与启动初始化。
- `migrations/0001_initial.sql`：`persistence_checks` 表。Migration 已发布后只能追加，不修改历史。
- `src/api.ts`：前端唯一 IPC 入口；`src/App.tsx` 只依赖 `DesktopApi`，可独立做组件测试。

## 本地数据

数据库路径从 `app.path().app_data_dir()` 得到，再加 `data/devdesk.db`。本次 Windows 实机运行的位置是：

`%APPDATA%\com.devdesk.desktop\data\devdesk.db`

WAL／SHM 文件由 SQLite 管理。不要硬编码此路径；不要只复制主 DB 文件当作备份。V1 后续的 WAL 安全备份由 0032 负责。

## UI 约束

[`DESIGN.md`](../../DESIGN.md) 与 [`UI_UX_SPEC.md`](../../DevDesk_Documentation/design/UI_UX_SPEC.md) 约束页面：Awesome Design MD 的 `linear.app` 风格、深色表面、淡紫蓝主操作、文字和颜色双重状态表达、无远程字体或 CDN。此尺寸的窗口为 1280×860，最小 760×560，窄屏布局在 760px 以下切换单列。

## 本切片边界

- 没有外部项目、Git、GitHub 或 Agent 采集。
- 没有业务 Tasks、通知、AI 摘要或 Dashboard 指标。
- 不进安装器、升级或备份恢复：这些属于 0002／0032 等后续任务。
- 不修改全局 DSH 设置；本任务本身仍在自己的 worktree 开发与合并。
