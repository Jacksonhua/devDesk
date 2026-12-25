---
id: 62
title: "界面文案与窄列诊断收口、Activity 单日标题去重"
milestone: M1
type: AFK
label: ready-for-agent
status: done
blocked_by: []
started_at: 2026-12-25T13:37:05.683Z
completed_at: 2026-12-25T13:59:47.800Z
---

# 0062 — 界面文案与窄列诊断收口、Activity 单日标题去重

## What to build

处理 2026-12-25 复核确认的展示层 UI 问题，不改数据库、API/IPC、Rust、采集或 Activity 时间语义：

1. TaskLinksSection.tsx 底部说明直出「内部身份关联」「不改写 Task 状态或 Activity」等内部术语/架构边界。改成普通用户可读的说明，保留“只建立关联，不改变任务、项目文件或对话内容”的承诺。
2. DiagnosticsPage.tsx hero 的「本地优先，从可信的底层开始」「这是 DevDesk 的最小桌面壳……没有隐藏的业务仪表盘」是 0001 残留，PAGE_AUDIT ST-02（PAGE_AUDIT.md:357-364）已记录。h1 改为 Settings/设置，lede 改为「管理连接、数据来源与本地诊断」；保留现有健康状态与全部真实诊断功能。仅收口旧宣言，不做 UX-03 的完整 Settings tab/GitHub 入口重排。
3. agentsPage.css 的 .agents-diagnostics-grid 在 4 列 provider 卡（约 1280 宽）下每格约 100px；StatusBadge 已 nowrap，但旁边「可用/新鲜/完整成功」等中文 span 会被拆字。让诊断网格自适应（如 auto-fit/minmax 或按需单列），只对状态标签做 nowrap（允许徽章与标签整体折行）；不要给所有 dd 加 nowrap，以免 .agents-diagnostics-reason 与 .agents-diagnostics-sub 不换行溢出。
4. 今天/昨天/自定义单日时，ActivityPage 摘要行与 ActivityTimeline 唯一日分组头重复显示相同日期与数量。保留摘要行（范围 + aria-live 总数），单日范围隐藏可见日分组头但保留 sr-only h2/aria-labelledby；本周、跨日自定义范围与未知时间分区保持现状。

参考：docs/ux-audit/PAGE_AUDIT.md:357-364（ST-02）、docs/ux-audit/UX_IMPROVEMENT_PLAN.md:101-121（UX-03）。

## Acceptance criteria

- [x] TaskLinksSection 底部说明改成普通用户可读的中文，不再出现「内部身份关联」及 Task/Activity 英文内部术语；仍明确说明不会更改任务、项目文件或读取对话内容。
- [x] Settings 页不再出现「本地优先，从可信的底层开始」「最小桌面壳」「没有隐藏的业务仪表盘」旧宣言；h1 为 Settings 或 设置，副标题说明用途；数据库健康、Migration、探针、GitHub 连接与来源诊断既有功能仍可访问。
- [x] Agents 展开的「诊断」在 1280 宽四列 provider 卡及 760 最小窗宽下，状态徽章与中文标签（可用/新鲜/完整成功等）不把词拆成两行，不与相邻列或卡片重叠，不产生横向溢出。
- [x] Agents 诊断修复不把 .agents-diagnostics-reason 长错误说明或 .agents-diagnostics-sub 时间文本设为 nowrap；这些内容仍能正常换行。
- [x] Activity 在今天/昨天/自定义单日范围只显示一处日期与数量：摘要行保留，唯一日分组头不再重复可见；分组仍有可访问 heading。
- [x] Activity 本周/跨日自定义范围的多日分组头、发生时间未知分区、筛选计数与 occurredAt/collectedAt 语义保持不变。
- [x] 更新受影响的旧测试并新增覆盖（TaskLinks 文案、Activity 单日/多日标题、Agents 诊断不换行规则等）；运行直接受影响测试、pnpm --dir apps/desktop build 与类型检查通过。
- [x] 用真实运行窗口抽查 1280 与 760（或最小窗宽）下 Settings、Agents 诊断、TaskLinks 与 Activity，确认无溢出、无重复标题；记录截图或检查结果。

## Blocked by

None - can start immediately.
