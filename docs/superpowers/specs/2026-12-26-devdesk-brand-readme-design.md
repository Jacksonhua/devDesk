# DevDesk 官方品牌标识与双语产品首页 README 设计

- **日期：** 2026-12-26
- **状态：** 方向与完整设计已获用户确认，待书面规格复核
- **任务：** 0071 — 产品官网式双语 README 与 DevDesk 品牌视觉升级
- **范围：** 品牌标志、桌面应用品牌标识、README 与展示资产；不改变产品功能、数据边界或发布事实

## 1. 目标

把 DevDesk 的 GitHub 根 README 从“结构清楚的产品说明”升级为**产品官网式入口**，同时把用户提供的附件 2 从待定图形沉淀为 DevDesk 的正式品牌标志。

成功结果是：

- 根 `README.md` 是简体中文产品首页，`README.en.md` 是结构对应的 English 首页；两页顶部都能互相切换。
- 第一屏依次建立**语言切换、品牌、定位、可信状态、明确入口、真实产品界面**的层级；访客不用先读一段长说明才看见产品。
- 新品牌不是只出现在 README：AppShell 侧栏、Windows 应用图标、Tauri 安装图标集与 README 使用同一套标志母版。
- 视觉延续产品现有 Graphite Ledger 与仓库指定的 `linear.app` 方向：炭黑画布、发丝线、克制字体层级与 Muted Indigo 交互；附件 2 的珊瑚色作为**品牌标志色**保留，而不是把整个产品改成橙红色。
- 所有状态徽章、版本、下载、许可证与产品能力陈述都可由仓库或 GitHub 当前事实核验；不重复 0065 留下的旧截图与文档化语气。

## 2. 非目标与事实边界

以下内容不属于本任务：

- 不增加、删除或修改 DevDesk 的产品功能，不改变数据库、IPC、外部只读边界或自动化流程。
- 不决定或添加 `LICENSE`。当前仓库没有许可证文件，GitHub API 返回的许可证字段为空；README 不展示 License 徽章，不把项目称为已获得某种开源许可。
- 不升版本号、不打 tag、不 push、不创建 GitHub Release、不声称已经发布可下载安装包。
- 不新建独立官网、网页服务或在线部署；产物仅是 GitHub 可渲染的 README 与仓内资产。
- 不修改 main 上的 tracker（`issues/*.md`、`issues/README.md`、`board.html`）；这些只由 main 的看板服务写入。

当前仍须如实处理的事实：

- `package.json`、`apps/desktop/package.json`、Tauri 配置当前版本均为 `0.1.0`；README 可以表达产品阶段 `V1`，但不能把它写成已经发布的 `v1.0.0`。
- GitHub 当前没有 Release。任务 0070 已约定下载入口指向 `https://github.com/Jacksonhua/devDesk/releases/latest`，并说明 Release 提供 Windows x64 安装包（NSIS）与 `SHA256SUMS.txt`；同时保留“尚无 Release 时可以从源码运行或构建”的诚实兜底说明。
- 更新日志入口指向 `https://github.com/Jacksonhua/devDesk/releases`；本任务不新建 `CHANGELOG.md`，也不编造版本记录。
- README 只能描述当前已交付能力。可沿用的模块是 Overview、Projects、Tasks、Activity、Agents、GitHub、Settings；DSH 的描述应继续限定为已验证的只读元数据来源，不扩大承诺。
- Agent 绝不展示对话正文或工具输出；截图不包含真实凭据、个人会话正文或未脱敏日志。

## 3. 品牌标志

### 3.1 设计来源与重构

附件 2 是一个由三片色块围合出的几何标志：上方大面、左下面、右下面之间以负空间分隔。新标志保留“三个互相支撑的面”这一识别线索，但不照搬它的大块白底、三档粉色、外部线性缩放或红猫截图中的背景。

新标志的构成：

- 外层是紧凑的炭黑圆角底板，圆角明显小于附件 2 的外轮廓，透明底板外区域留给操作系统图标裁切；
- 底板内是三片独立、圆角克制的珊瑚色面：暖珊瑚主面、较浅的左下面、略深的右下面，以稳定的负空间分隔；
- 不使用渐变、光晕、阴影或拟物材质；16px 和 32px 时首先读到一个完整、稳定的三面标记；
- 标志本身不包含字母 `D`、英文单词或其他小字；品牌名始终由相邻的 `DevDesk` 字标或可访问文本提供。

建议的品牌色 token（仅用于标志，不替代产品 UI 现有 token）：

| Token | 值 | 用途 |
|---|---|---|
| `brand-tile` | `#161a20` | 标志圆角底板 |
| `brand-coral` | `#ff6854` | 主面 |
| `brand-coral-light` | `#ffb9ad` | 左下面 |
| `brand-coral-mid` | `#ff8b78` | 右下面 |

产品交互色仍使用 `DESIGN.md` 中的 Muted Indigo：链接、选中态、主按钮不得改成珊瑚色。珊瑚色只允许出现在品牌标志/品牌横幅的品牌瞬间与 README 的品牌区，不成为新的通用语义色。

### 3.2 单一母版与输出

- 矢量母版保存在 `docs/assets/brand/devdesk-mark.svg`；无外部字体、脚本或位图引用。
- README 品牌区与品牌横幅使用由该母版派生的 PNG 渲染资产（保证中文/英文横幅在不同系统字体下外观稳定），源 SVG 同时保留以便维护。
- `apps/desktop/app-icon.png` 与 `apps/desktop/src-tauri/icons/` 使用同一母版经 Tauri CLI 生成的图标集；不以手工绘制一套近似值替代。
- AppShell 侧栏通过 Vite 从 `apps/desktop/src/assets/devdesk-mark.svg` 引入同一母版的矢量副本；`D` 色块删除。标志是装饰性图像（与 `DevDesk` 文本相邻），不重复给屏幕阅读器报读；品牌名称仍由 `.brand-name` 提供。
- 深浅主题下使用同一块炭黑底板版本，避免在 Daylight Paper 上改变品牌识别；底板边缘使用现有发丝线语义保持边界可见。

### 3.3 使用规则

`DESIGN.md` 增补一条品牌说明，至少包括：

- 珊瑚色是标志专用品牌色，不取代 Muted Indigo 的交互语义；
- 不拉伸、旋转、拆分三片面、重新着色、添加描边或渐变；
- 最小独立使用尺寸 16px；更小空间使用完整的 16px 栅格版本，不裁掉负空间；
- 带文字组合时保留周围安全空间，使用 README 品牌横幅作为组合示例；
- 后续替换应用图标时从同一母版重新生成。

## 4. README 信息架构

两个语言版本共享同一结构、同一组锚点与同一组截图文件，只翻译可读文案与 alt 文本。

### 4.1 首屏顺序

1. **语言切换。** 居中一行：当前语言为纯文本或加粗文本，另一语言为相对链接；中文页链到 `README.en.md`，English 页链回 `README.md`。
2. **品牌横幅。** 一张本地资产：紧凑新标志、`DevDesk` 大字字标、核心定位，以及由几根细线/小几何点构成的低对比账本边饰。横幅使用 Graphite Ledger 炭黑底与品牌珊瑚，不使用红猫的大红底、粗圆角或卡通插画。
3. **一句话定位。** 核心文案沿用并锁定为：**“把本地项目、任务和开发动态，收进一张桌面工作台。”** English 对应：**“Your projects, tasks, and development activity — in one desktop workspace.”** 其下用一句更完整的文字解释服务对象与解决的问题。
4. **状态徽章。** 仅放可验证事实：产品阶段 `V1`、`Windows 10/11`、`Local SQLite`、`External sources · read-only`，以及 shields.io 动态 `Stars`／`Forks`。不出现 License 徽章或写死的 Release 版本。采用低饱和 `flat-square` 外观；徽章是增强信息，不遮挡核心定位与截图。
5. **五个入口。** 清晰的居中导航行：`下载最新版`（Latest Release）、`开始使用`（`#quick-start`）、`界面预览`（`#preview`）、`特性`（`#features`）、`更新日志`（GitHub Releases）。不把它们做成没有链接的假按钮。
6. **首屏产品截图。** 导航行之后是显式锚点 `<a id="preview"></a>` 与 `## 界面预览` 标题，紧接着展示当前 Graphite Ledger 主题的 Overview；Overview 截图只出现一次，既是首屏产品主体也是预览区的起点。截图放在页面全宽、由发丝线或细圆角外框包住的真实容器里。

### 4.2 向下展开

**界面预览（`preview`）**

以截图为主线，每个模块一幅大图、一段短标题和一句说明，不用长段落复述所有表格字段。顺序：

1. **Overview** — 首屏已展示，不重复放第二张；说明“先看哪里需要关注，再看今天做了什么”。
2. **Projects** — 本地项目、路径、分支与关联 GitHub 仓库；显示候选由用户确认、外部 Git 只读。
3. **Tasks** — 六列看板、优先级、截止日期、搜索筛选、详情抽屉和逻辑删除/恢复。
4. **Activity** — 跨来源时间线，说明发生时间与确认时间、历史回填与“仅检测到”等证据语义。
5. **Agents** — 只读查看经验证的 Codex、OpenCode、Claude Code、DSH 会话元数据；不保存对话正文。
6. **GitHub** — 单账号、用户选定仓库、只读 PR/Issue 与代码变更详情。

截图要求：

- 全部在品牌更新后的真实运行界面中重新捕获，不从参考产品、旧版本或合成 mockup 取图；
- 使用仓库现有演示数据/已在 docs 证据中出现过的内容。若某个截屏出现新的个人信息，先在界面中用无害 demo 数据替换或裁切，不编造 UI；
- 仅做必要的窗口裁切、压缩、圆角/细边框包装和隐私脱敏；不改变应用内容、组件布局或数据；
- 每张图有中英文 alt，描述图中关键区域与产品含义，不写“image”或装饰性文案；
- 旧 `docs/assets/readme/` 截图中与新界面/新品牌不一致的版本移除或由新同名资产替换，避免死链和旧图残留。

**特性（`features`）**

- 用一张简洁的七模块表覆盖所有已交付能力：Overview、Projects、Tasks、Activity、Agents、GitHub、Settings。
- 表格下用三个短段落陈述产品原则：**项目为先**（Project 是用户确认的工作流容器）、**证据说话**（只记录来源可证明的变化与时间）、**本地优先**（SQLite 本机数据与可解释的被动 Needs Attention）。
- 技术字段、状态枚举与内部术语不堆到首页；详细内容链接到现有文档。

**开始使用（`quick-start`）**

- 前置条件沿用现有 README：Windows 10/11、WebView2 Runtime、Rust stable（MSVC）、Visual Studio Build Tools（C++）、Node.js 24+、pnpm。
- 源码运行命令保持可复制：`pnpm --dir apps/desktop install --frozen-lockfile`、`pnpm desktop:dev`。
- 构建命令保持：`pnpm desktop:build`、`pnpm desktop:verify:bundle`。
- Release 段保留 0070 的 Latest Release 与 `SHA256SUMS.txt` 链接及校验说明，并保留“尚无 Release 时按源码运行/构建”的兜底；不写“v1.0.0 尚未发布、暂无下载”的旧口径，也不新增任何不存在的安装包名或校验值。
- 安装器未签名、SmartScreen 提示、按当前用户安装、构建产物位置与 SHA-256 核对等关键事实保留；详细说明链接到 `apps/desktop/README.md`。

**本地优先与只读边界**

- 用 5–6 条紧凑说明覆盖：语义只读（不改源码、暂存、Git 引用/分支/远端，不 commit/push/merge/rebase）、GitHub 只读且只同步明确选择的仓库、Agent 仅元数据（不保存正文与工具输出、不推断标题、不启动/控制 Agent）、不做自动联动（Session 完成/PR 合并不会自动完成 Task）、V1 无内置生成式 AI 工作流、被动 Needs Attention 不是通知系统。
- 本地数据章节保留真实路径 `%APPDATA%\com.devdesk.desktop\data\devdesk.db`、脱敏日志路径、SQLite 备份/恢复与保留旧备份、无云账号/云同步/分析/遥测/自动更新等事实。所有路径与命令按仓库现状使用反引号，不新增未实现能力。

**技术信息（`tech`）**

- 简短列出 Windows 优先、Tauri 2 + React + TypeScript + Rust、SQLite + SQLx、本地优先/外部语义只读。
- 说明支持 Daylight Paper 与 Graphite Ledger；不复述完整架构说明。
- 链接深入阅读文档：PRD、ARCHITECTURE、DATA_MODEL、GLOSSARY、`apps/desktop/README.md`、`docs/workflows/release.md`、`docs/README.md`；可以保留贡献入口但不要出现内部工单索引作为首屏导航。

**页脚**

- 语言切换重复一次。
- 一句项目状态：“DevDesk 优先面向 Windows，当前为单用户、单机使用。”
- 不放 License 徽章或未决法律声明。

### 4.3 锚点与双语

- 使用显式 HTML 锚点（`<a id="preview"></a>` 等）保证两页锚点稳定；英文锚点在中文页也同样可用。
- 不使用自动翻译的标题 slug 作为导航目标，避免不同 Markdown 渲染器对中文标题的 slug 处理差异。
- English 不是逐字直译；保留同样的信息密度、命令、数字、URL、模块名与边界限定。英文首页的核心定位、图注和边界说明都要自然可读。
- 双语互链与全部文档链接使用仓库相对路径（除外部 GitHub URL）；图片全部使用仓库相对路径，以便 GitHub、IDE 与本地静态预览一致。

## 5. 视觉规范

- **底色/表面：** 品牌横幅用石墨炭黑（`#14171c` / `#161a20` 家族），细分隔线可参考 `#2a3038`；不要使用大面积渐变、光斑或投影。
- **文字：** 主文字近白灰（`#eef1f4`），次级为低对比灰；品牌横幅的中文字重/字距与 `DESIGN.md` 的紧凑标题一致。README 正文用 GitHub 宿主字体，不在仓库加载远程字体。
- **颜色层级：** 珊瑚只做品牌标志/横幅的品牌点；导航链接按 GitHub 默认主题链接色或 Muted Indigo；不要新增黄/绿/红营销色。
- **排版层级：** 由品牌横幅和真实截图制造节奏，Markdown 标题保持克制；避免全大写英文小标题、过度 emoji、胶囊按钮与花哨装饰。
- **响应式：** 所有图片按容器宽度缩放（`max-width:100%` 由 GitHub 默认保证）；避免固定像素宽度导致窄屏横向滚动。表格列数不超过 2–3 列并保持可读。
- **主题：** README 主体跟随 GitHub 浅/深主题；品牌横幅作为有自己背景的“海报”保持固定的深色版。需要本地预览浅/深两种宿主并验证文字与边框可读。

## 6. 资产与文件清单

计划新增/修改：

- `README.md` — 简体中文产品首页。
- `README.en.md` — English 产品首页。
- `docs/assets/brand/devdesk-mark.svg` — 新标志矢量母版（品牌色的唯一事实源）。
- `docs/assets/brand/devdesk-mark-1024.png` — 1024px 母版渲染（生成图标的输入/展示）。
- `docs/assets/readme/hero.zh.png` 与 `docs/assets/readme/hero.en.png` — 双语品牌横幅；可保留对应 `.svg` 源，但 README 引用稳定 PNG。
- `docs/assets/readme/overview-graphite.png`、`projects-graphite.png`、`tasks-graphite.png`、`activity-graphite.png`、`agents-graphite.png`、`github-graphite.png` — 品牌更新后的真实截图；旧资产中被替换的路径不保留死引用。
- `apps/desktop/src/assets/devdesk-mark.svg` — 供侧栏导入的母版矢量副本，内容与 `docs/assets/brand/devdesk-mark.svg` 一致。
- `apps/desktop/app-icon.png` 与 `apps/desktop/src-tauri/icons/` — 由同一母版生成的完整 Tauri 图标集。
- `apps/desktop/src/AppShell.tsx`、`apps/desktop/src/styles.css` 及必要的品牌资产/测试 — 侧栏用新标志替代 `D`，保持现有布局与可访问名称。
- `DESIGN.md` — 品牌标志与珊瑚色使用规则。
- `docs/superpowers/specs/2026-12-26-devdesk-brand-readme-design.md` 与后续 plan — 本设计与实施计划。

实现时不得触碰 tracker 文件；若需要截图脚本或临时产物，放入明确忽略的临时目录或实现后清理，不提交无用的大文件、未脱敏数据或多余草稿。

## 7. 验证

1. **链接与锚点：** 检查两页所有相对文件链接、图片路径和 `#` 锚点存在；外部 GitHub/Shields 链接的形态正确，Latest Release 链接允许在尚无 Release 时由 GitHub 返回真实 404，并在结果中记录。
2. **Markdown 渲染：** 以 GitHub 风格 Markdown 在本地预览（桌面与窄屏、浅色与深色宿主）。截图或保存预览证据；确保首屏在窄屏不横向溢出、图片有 alt、标题层级合理。
3. **事实核对：** 对比当前 README、PRD/当前交付记录与 GitHub API，确认未写入 License、未发布的版本/SHA、上线时间、用户量、Stars 虚高或未交付功能。
4. **品牌资产：** 校验母版 SVG 合法、无外部引用；检查 16/32/128/1024px 输出清晰可辨；检查 `app-icon.png` 与 Tauri 图标集尺寸/格式正确且从同一母版生成；`DESIGN.md` 与品牌色实际值一致。
5. **应用回归：** 在任务 worktree 安装前端依赖后运行直接受影响的 AppShell/导航测试；运行 `pnpm --dir apps/desktop build`。若启动真实窗口截图，使用可复用 `tauri dev` 实例（独立 `CARGO_TARGET_DIR`，不并发全量门禁），完成品牌与侧栏截图后停止自己启动的进程。不得为截图反复构建安装包。
6. **最终交付：** 提交实现 commit；主工作树合并最新 main 后，由 main 看板按真实验收证据逐项勾选并在分支/worktree 干净且已合入后完成任务。

## 8. 待用户复核

本规格把已确认的设计固化为可实现范围。用户需先复核本文件，确认后才进入 writing-plans 与代码/资产实现；任何对首屏文案、截图顺序、品牌色值或徽章取舍的调整，先在 spec 中修正再实现。
