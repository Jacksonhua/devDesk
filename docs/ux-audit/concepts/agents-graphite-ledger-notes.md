# Agents 页面概念稿 — Graphite Ledger / Daylight Paper

- 日期：2026-12-23
- 状态：视觉概念，待确认；未改产品源码，未开始 0017。
- 主预览：[暗色 1440×900](agents-graphite-ledger-dark.png) ·
  [浅色 1440×900](agents-graphite-ledger-light.png) ·
  [窄屏 760×1400](agents-graphite-ledger-narrow.png) ·
  [状态板 1440×1160](agents-graphite-ledger-states.png)
- 可交互预览：[主页面 HTML](agents-graphite-ledger.html)（主题切换按钮、`?theme=light`）·
  [状态 HTML](agents-graphite-ledger-states.html)

## 方向

沿用当前 Graphite Ledger / Daylight Paper 的语义 token、236px 侧栏、紧凑的页头、
低对比发丝线和「来源状态账本 + 明细行」的信息组织。主动不采用大号营销标题、
渐变、光斑、厚阴影或每会话一张大卡片。

1. **页头**：标题、单行说明、最近更新时间、主题切换和「刷新来源」，与
   Activity、Project detail 的页头节奏一致。
2. **Provider 来源卡**：Codex 图标、版本来源、启用状态；四项事实横排为
   来源健康 / 数据鲜度 / 最近同步 / 最近成功确认。保留原始枚举中文案，例如
   `FRESH / 新鲜`、`SUCCEEDED / 完整成功`，状态没有只用颜色区分。
3. **已同步会话账本**：列头是会话、工作目录、来源时间、状态。会话 ID 放在等宽
   字体里作为身份锚点；没有显式标题的行诚实显示「未提供显式标题」。状态使用
   中性 `UNKNOWN`，不借健康色表现失败。
4. **边界说明**：卡片底部说明只读元数据；列表下方说明空标题、`UNKNOWN` 和
   Project/摘要相关推断不在这一页发生。没有 Project 关联 UI、打开 Codex 按钮或
   对话内容。

## 状态板覆盖

状态板演示四种需要分开的状态：

- **可用但空**：`AVAILABLE` + `FRESH` + `SUCCEEDED`，会话数 0；说明「已确认为空」，
  不是不可用。
- **来源不可访问**：`UNAVAILABLE` + `UNVERIFIED` + `FAILED`，显示具体原因与重试
  入口。
- **版本不支持**：`UNSUPPORTED` 为中性；显示「不解析，不猜测」，不展示未验证格式
  的会话。
- **部分完成 + 已过期**：健康仍 `AVAILABLE`，同时 `PARTIAL` 和 `STALE`；说明保留
  上次成功快照，不把鲜度混写进健康或同步结果。

`PERMISSION_DENIED`、`ERROR`、`CANCELLED` 使用与现有 Settings 来源面板一致的
既有语义映射；本页不另建状态色板。颜色始终辅以原始枚举 + 中文解释。

## 实施前要确认的取舍

- 采用这种「Provider 状态卡 + 会话账本」，还是希望会话做成更大的卡片？
- Codex 没有显式标题时，以会话 ID + 工作目录作为主要识别信息是否可接受？
- 0017 的会话列表是否只需要这页展示，还是需要额外的详情抽屉？（当前概念未设计
  抽屉，避免暗示超出本工单的字段或交互。）
- 「从会话/项目打开 Codex」仍应另开任务与规格，不进入这个页面概念。
