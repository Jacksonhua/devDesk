# UX Audit 窗口证据

这些 PNG 用于支撑 [PAGE_AUDIT.md](../PAGE_AUDIT.md)，**不是整改后的设计，也不是要发布的 UI 资产**。

## 采集方式

- 2026-12-20，在 Windows 上通过 CUA 打开本机安装的 DevDesk 0.1.0（schema v14，`main` `d22a058` 对应的 0016 合并后安装版），逐页读取可访问性树并截图；没有修改任何设置、表单、项目、Task 或连接。
- 当时本机真实状态：`carr_demo` 是唯一已确认 Project；GitHub 已连接并已选 1 个测试仓库但尚未同步；Tasks、Activity 为空；Agents 仍为 unavailable。
- `*-desktop.png` 约 1282×892（真实窗口含标题栏）；`*-narrow.png` 约 762×933，是把 Windows 窗口拖到 **Tauri 最小宽度 760** 后重新截图，不是 DevTools 设备模拟。
- Settings 是长页，另保留了首屏、GitHub 连接、同步范围、来源状态等滚动位置截图；`settings-desktop.png` 即首屏。

## 填充状态参考

- `activity-populated-reference-0016.png`：同一 0016 构建在验收临时数据时保存的 Activity 有数据视图，用于检查卡片密度；不包含在该构建的持久用户数据里。
- `tasks-populated-reference-0007.png`：更早的 0007 验收截图，仅作为六列窄卡片密度的历史参考。当前代码已经增加逻辑删除操作，实际卡片只会更重；**不要把它当作当前版本截图或当前数据**。
- Overview 的填充状态只能用带明确 `CONCEPT · 示例数据` 标记的 [设计概念图](../concepts/overview-redesign-desktop.png)，不要当作实机现状。

## 隐私

截图来自本机真实窗口，包含本机绝对路径、`carr_demo` 和本地选择的测试仓库名等本地信息；没有显示 token 明文。交付物默认是本地审阅材料。若要提交到公开仓库或对外分享，请先脱敏／裁剪路径与仓库名，或只交付 `concepts/` 下的概念图和无路径的报告文字。
