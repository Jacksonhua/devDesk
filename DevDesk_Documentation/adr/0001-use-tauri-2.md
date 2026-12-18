# ADR-0001：采用 Tauri 2

- **状态：** Accepted
- **日期：** 2026-12-18

## 背景与决策

DevDesk 是 Windows 优先的桌面应用，需要本地能力和轻量分发。V1 采用 Tauri 2 + React/TypeScript + Rust。后果是需要维护 Tauri IPC 和 Windows 打包流程。
