# DevDesk UI Design Direction

本仓库所有用户界面统一使用 **Awesome Design MD** 作为设计参考库。当前选定的风格是 **`linear.app`**（密集任务面板参考），原始样式依据位于：

`C:\Users\asd11\.agents\skills\awesome-design-md\design-md\linear.app\DESIGN.md`

本文件是项目级路由与约束，不复制整份样式库。实现前先读所选风格的 `DESIGN.md`，本文件的约束优先。

## 视觉原则

- 画布 `#010102`，表面依次 `#0f1011`、`#141516`、`#18191a`、`#191a1b`；用细线和表面层级表达深度，不用大气渐变、光斑或厚重阴影。
- 主文字 `#f7f8f8`，次级 `#d0d6e0`，弱化 `#8a8f98`；细线 `#23252a`，强调细线 `#34343a`。
- **唯一品牌强调色**是淡紫蓝 `#5e6ad2`（hover `#828fff`），只用于主 CTA、焦点、链接和进行中强调。已完成状态可用成功绿 `#27a644` 搭配文字／图标。
- 标题使用较紧的负字距和 500–600 字重；大号进度数字是视觉焦点。编号、分支、路径用等宽字体。采用样式文档允许的本地／回退字体，不依赖远程字体。
- 卡片、输入和按钮使用克制圆角（6–16px）；不用胶囊主按钮。信息层级来自表面、间距和字重，不靠装饰。
- 动效克制：只给 hover、焦点、展开等必要反馈。尊重 `prefers-reduced-motion`。
- 深色背景和文本、按钮要核对对比度；状态始终配合文字或图标，焦点环清晰可见。

## 看板布局

- 桌面：顶栏 → 双列 hero（左标题，右总体进度）→ 五个里程碑进度 → 带筛选与搜索的任务账本。任务以密集行呈现，展开后左侧为描述与验收项、右侧为工作树／操作或阻断原因。
- ≤820px：hero 单列、里程碑两列、任务行减少次要列、详情纵向排列；主要可点击目标约 40–44px。
- 新建任务使用模态表单，保留清晰的标签、错误提示、焦点行为和 Escape 关闭能力。
- 颜色不是唯一状态线索；禁用按钮必须说明原因，不伪造可操作控件。

## 离线与组件

- 看板是自包含 HTML/CSS/JS；无远程图片、字体、脚本或 CDN。
- 静态 HTML 快照是只读的，不显示写入入口。通过本地看板服务访问时才提供可写操作。
- 更细的色值、字阶、表面和组件约定以选定的 Awesome Design MD `linear.app` 文档为依据；产品 UI 的公式化 tokens 在 `apps/desktop/src/styles.css`，本地工作流看板的对应 tokens 在 `tools/task-board/render.mjs`。

## 产品应用壳与共享控件

- 0037 已落地：左导航按「工作台 / 连接 / 系统」分组、统一 Lucide 图标；内容区只保留一个当前上下文，不叠加重复顶部操作栏。窄屏下导航变为换行标签，不移出视野。
- 所有业务页面使用 `apps/desktop/src/AppShell.tsx`、`pages/`、`ui.tsx` 和 `ui.css`；路由与文案元数据集中在 `navigation.ts`。不要为某个页面再建独立侧栏或复制一套 tokens。
- 共用基础：`Button`（primary／quiet／ghost）、`StatusBadge`（neutral／success／attention／info）、`PageHeader`、`StatePanel`（loading／empty／error／unavailable／permission-denied）、`TextField`、`SearchField`、`SelectField`、`TextAreaField`、`Modal`。原生控件通过 shared 风格类和焦点环保持一致。
- 完整规范与扩展示例见 [docs/design/ui-foundation.md](docs/design/ui-foundation.md)。

## 外部设计参考

- **视频：**《为什么你用 AI 做出来的后台，总有一股模板味？》（阿帅实验室）— [用户分享链接](https://v.douyin.com/7x0yyFRDu68/)。它是启发材料，不是项目规范。
- 可借鉴的方向：左侧导航先统一图标、再按功能分组；精简顶部操作栏，减少重复页面入口，把全局搜索／消息／头像放到清晰位置；靠信息层级而不是装饰堆叠，去除“后台模板味”。
- 视频把具体行高、图标尺寸等作为它的示例；这些数值不强制照搬。与 `linear.app` 视觉依据或本文件冲突时，以本项目规范为准。吸收这些原则的工单是 0037。
