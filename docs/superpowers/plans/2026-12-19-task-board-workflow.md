# DevDesk Task Board & Worktree Workflow Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 35 张 Markdown 工单变成可交互、与 Git 状态严格同步的本地 HTML 看板，并让任务实现始终发生在独立分支与 worktree 中。

**Architecture:** Node.js 原生工具读取 main 上唯一的 `issues/*.md`，由服务层执行受 Git 前置条件保护的状态变更，再重建静态 `board.html` 与工单索引并提交到 main。浏览器交互由仅监听回环地址的本地 HTTP 服务提供，离线 HTML 只是只读快照。所有代码先在 0036 的 feature worktree 中完成。

**Tech Stack:** Node.js 24 ESM、原生 `node:test`、原生 HTTP/HTML/CSS/JavaScript、Git CLI；无第三方运行时依赖。视觉唯一依据是 Awesome Design MD 的 `linear.app` 风格。

**Spec:** [2026-12-19-task-board-workflow-design.md](../specs/2026-12-19-task-board-workflow-design.md)

## Global Constraints

- `issues/*.md` 是唯一 tracker 事实源；main 独占其写入；feature worktree 不改 `issues/`、`issues/README.md`、`board.html`。
- 每个任务最多一个活动 worktree；分支为 `feature/<M0..M4>/<NNNN>-<slug>`，目录为 `.worktrees/<M0..M4>/<NNNN>-<slug>`，且 `.worktrees/` 必须被忽略。
- 状态单调 `open → in_progress → done`；只有 in_progress 可勾选验收项；完成任务要求验收全选、任务 worktree 干净、分支已合入 main、main 干净。
- 开始任务才建分支/worktree；新建任务不建；不自动合并、不自动删除分支/worktree、不修改全局 DSH 设置。
- 新建任务表单的标题、里程碑、类型、slug、目标、验收条件、阻塞任务经服务验证；HTML 输出必须转义用户文本。
- 服务仅监听 `127.0.0.1`；没有外部字体／脚本／网络调用；离线 `board.html` 不显示假装可写的控件。
- 失败必须回滚 tracker 文件且不改用户业务提交；所有 Git 操作通过参数数组调用，不拼接 shell。
- 本次只实现工作流工具和 0036；0001–0035 保持 open，不改产品范围。

## File Map

- `.gitignore`：忽略 `.worktrees/` 与本地临时文件。
- `package.json`：提供 `board`、`board:build`、`test:board` 命令。
- `tools/task-board/issue.mjs`：Markdown/YAML 工单解析、校验、字段与 checkbox 写回、索引生成。
- `tools/task-board/git.mjs`：安全 Git 子进程封装。
- `tools/task-board/workflow.mjs`：查看派生状态；new/start/check/complete 及回滚。
- `tools/task-board/render.mjs`：静态/交互看板 HTML 渲染。
- `tools/task-board/server.mjs`：本地回环 HTTP 与同源 JSON API。
- `tools/task-board/cli.mjs`：重建快照入口与友好错误。
- `tools/task-board/test/*.test.mjs`：纯函数、临时 Git 仓库工作流、HTTP 端到端测试。
- `AGENTS.md`、`DESIGN.md`、`docs/workflows/task-board.md`：新会话与 UI 约束。
- `board.html`、`issues/README.md`：生成物，只在 main 更新。

## Task 1: 建立 0036 工单与隔离工作树

- [ ] 在干净 main 创建 `issues/0036-task-board-workflow.md`，`status: in_progress`、M0/AFK、无阻塞、带 `started_at` 与实现验收项；更新索引为 36 项。
- [ ] 提交 main：`chore(tasks): start 0036 task-board workflow`。
- [ ] 验证 main 干净且 `git ls-remote` 基线存在，然后执行 `git worktree add -b feature/M0/0036-task-board-workflow .worktrees/M0/0036-task-board-workflow main`。
- [ ] 在 worktree 中先写 `.gitignore`（`.worktrees/`）与 `core.autocrlf=false`，确认 `git check-ignore .worktrees/` 成功，后续实现步骤均以 worktree 为当前目录。

## Task 2: Issue Store

**Files:** `tools/task-board/issue.mjs`, `tools/task-board/test/issue.test.mjs`

**Interfaces:**
- `parseIssue(text, filename) -> Issue`，Issue 含 `id`、`title`、`milestone`、`type`、`label`、`status`、`blocked_by`、`criteria[{text, checked}]`、`summary`、`raw`。
- `withStatus(text, status, timestamp?) -> string`；`withCriterion(text, index, checked) -> string`；`renderNewIssue(input, filenamesById) -> {filename,text}`；`renderIssueIndex(issues) -> string`。

- [ ] 先写失败测试：解析真实 0003 与 0015；CRLF/LF 文本；中文/引号/HTML 字符保留；只改目标 checkbox 或 frontmatter 字段，正文逐字不变。
- [ ] 测试拒绝：重复编号、非法里程碑/状态/type/label、缺失阻塞目标、自阻塞、重复/非法 slug 与非单调状态更新。
- [ ] 实现宽松但确定的 YAML 子集解析器（标量、数字列表、可选引号字符串）及验证；不要引入 YAML 依赖。
- [ ] 实现 `withCriterion`：只允许 in_progress；越界拒绝；idempotent；保留换行风格与原文本。
- [ ] 实现新任务渲染：下一编号零填充、ASCII slug `^[a-z0-9]+(?:-[a-z0-9]+)*$`、安全引号标题、至少一条验收项、阻塞链接使用真实文件名。
- [ ] 实现索引渲染：从 issues 计算数量、里程碑与状态分组，替换旧 `issues/README.md` 的派生内容仍保留“不在工单中”的边界说明。
- [ ] 运行 `node --test tools/task-board/test/issue.test.mjs`，全部通过后提交 `feat(board): add issue store`。

## Task 3: Git 与 Workflow Service

**Files:** `tools/task-board/git.mjs`, `tools/task-board/workflow.mjs`, `tools/task-board/test/workflow.test.mjs`

**Interfaces:**
- `createWorkflow({repoRoot, now}) -> {getView, createTask, startTask, setCriterion, completeTask, rebuild}`。
- `getView()` 返回 issues 与对每项评估的 `{canStart, startBlockers, canComplete, completeBlockers, branch, worktree, whyBlocked}`；投影只读不写。
- 失败抛 `WorkflowError(code,message)`，HTTP 层可映射 400/409。

- [ ] 在测试临时目录初始化 Git 仓库和最小 issue fixture（复制真实 issue schema），设置本地 user.name/email，创建独立 main 基线。
- [ ] 先测主分支守卫：主工作树非 main、linked worktree 调用、脏 main、都是拒绝；新任务提交产生真实 main commit 且 worktree/branch 都不存在。测试编号递增、slug 清理、派生索引/HTML 同步。
- [ ] 测开始：阻塞未完成/脏 main/分支或目录已存在拒绝；成功后 issue `in_progress` + started_at、分支存在于新渲染的 HEAD、worktree 存在且干净、main clean并已提交。注入 worktree-add 失败验证 tracker 提交与分支回退。
- [ ] 测勾选：open/done 拒绝、越界拒绝、检查某项后 main commit 的 issue 精确变异、重复相同 set 为幂等无多余提交。
- [ ] 测完成：未勾完、worktree 脏、未合入、分支祖先失败均明确拒绝且状态仍 in_progress；普通 `git merge --no-ff` 合入后、清理改动并勾完，才 done 且 completed_at、HTML 同步、worktree 保留。完成后再次操作拒绝。
- [ ] 实现 Git 封装使用 `spawnSync('git', args, {cwd,...})`，utf8、不抛未处理错误而是返回 status/stdout/stderr；用 `--porcelain`、`for-each-ref`/`show-ref`、`merge-base --is-ancestor`、`worktree list --porcelain` 等。
- [ ] 实现每操作前 `assertPrimaryMainClean`；写 files 用临时文件 rename；保存原内容，commit 失败恢复。开始失败只回滚本服务刚做且 preflight 保证 clean 的 tracker 提交（`git reset --hard <preHead>`），清理本次新建的 worktree/branch；绝不动任务 worktree 用户改动。
- [ ] 提交 `feat(board): implement guarded task workflow`。

## Task 4: 看板投影

**Files:** `tools/task-board/render.mjs`, `tools/task-board/test/render.test.mjs`, `board.html`

**Interfaces:** `renderBoard(view, {live = false}) -> string`；输出 self-contained HTML；`live=false` 无 API 表单、无写控件；`live=true` 有可写控件和脚本。

- [ ] 先写 renderer 失败测试：展示 done/total、五个里程碑计数、状态/验收进度；转义标题/正文/验收文本的 `<script>`；静态模式不出现 start/complete 按钮，live 模式出现；用户文本中的链接属性（若支持）安全。
- [ ] 实现从 view 派生进度；输出可读的 milestone 分组、每任务 `<details>`、阻塞链接、branch/worktree 路径与原因文本。
- [ ] 实现同源 fetch UI：状态/里程碑/类型/搜索过滤；新建任务 dialog 提交 JSON；开始、完成任务调用 API；验收 checkbox POST；成功后重载并 `?focus=<id>` 展开目标，失败 `role=alert`。
- [ ] 实现 Awesome Design MD `linear.app` 风格：`#010102` 画布、`#0f1011` 表面、`#23252a` 细线、`#f7f8f8/#d0d6e0/#8a8f98` 文本、`#5e6ad2` 主 CTA/focus/link、`#27a644` 完成态；负字距大号进度，等宽 ID，禁外部资源、禁渐变。响应式 ≤820px 单列，焦点可见，状态文字+颜色。
- [ ] 实现 `rebuild()`/CLI 更新 `board.html`；测试静态快照与 `getView` 同步；真实浏览器检查（本地服务打开）布局、过滤、新建/开始/勾选/完成/错误提示、静态只读。
- [ ] 提交 `feat(board): render Linear-style task dashboard`。

## Task 5: HTTP 服务、CLI 与项目说明

**Files:** `tools/task-board/server.mjs`, `tools/task-board/cli.mjs`, `tools/task-board/test/server.test.mjs`, `package.json`, `.gitignore`, `AGENTS.md`, `DESIGN.md`, `docs/workflows/task-board.md`

- [ ] 先写 HTTP 集成测试：`GET /` live HTML；`POST /api/tasks` 新建；`POST /api/tasks/:id/start`；`POST /api/tasks/:id/criteria/:index`；`POST /api/tasks/:id/complete`；无效 JSON、缺 header、越界 id、错误前置条件返回 JSON + 正确状态，不修改状态；静态文件离线无 API。
- [ ] 实现 `startServer({port, repoRoot})` 回环绑定、路径严格匹配、请求体上限、自定义 `X-DevDesk-Board: 1` 防跨站、错误映射；打印真实 URL，优雅 SIGINT。
- [ ] 实现 CLI `build` 重建 `board.html` 与索引（只能在 main 协调树）；提供 `pnpm board` / `pnpm board:build` / `pnpm test:board`。
- [ ] 写 `AGENTS.md`：main 不开发；新会话从看板开始任务的 worktree 打开并检查分支；feature worktree 不编辑 tracker；不能绕过前置条件；`DESIGN.md` 路由指定 Awesome Design MD `linear.app` 与本地约束；`docs/workflows/task-board.md` 给命令、完整开始/验收/合并/完成步骤与故障处理。
- [ ] 写 `.gitignore` `.worktrees/`；确认 `git check-ignore .worktrees/`。
- [ ] 运行 `pnpm test:board`、`pnpm board:build`；测试数据不污染真实任务。提交 `feat(board): add local board server and workflow docs`。

## Task 6: 自举验收与交付

- [ ] 在 feature worktree 做最终 diff/测试；提交后从 main 用 `git merge --no-ff feature/M0/0036-task-board-workflow -m ...` 合入（保留祖先关系），确认 main clean。
- [ ] 在 main 启动 `pnpm board`（本地地址），通过其 API/界面逐项核验 0036 验收条件；验证 35 个原任务 open、0036 done；HTML 显示 1/36 与各里程碑进度；离线打开快照只读。
- [ ] 若 UI 或验收失败，在 main 回退/不标 done，回到 feature worktree 修复、再提交/合并，直到通过。
- [ ] `git push -u origin main`（如远端可快进；如遭遇新远程提交，不 force，先审阅）；核对远程 refs 和工作区状态。
- [ ] 最终交付：`pnpm board` 启动方式、静态 HTML 路径、分支/worktree 约定、测试结果、已知限制。
