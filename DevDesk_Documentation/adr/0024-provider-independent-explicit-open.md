# ADR-0024：所有已接入 Provider 的用户显式外部打开

- **状态：** Accepted
- **日期：** 2026-12-24
- **取代：** ADR-0023 的“仅 Codex”与“打开前按元数据版本白名单校验”两项限制；保留其仅用户显式触发、受控参数、不改外部数据的原则。

## 背景

Agents 页最初只为 Codex 提供外部打开入口，并在打开前复用元数据解析的精确版本白名单。这带来两个问题：CLI 小版本升级（本机 `0.180.0-alpha.5` → `0.180.0-alpha.5.1`）会连带禁用本来可用的打开入口；OpenCode、Claude Code 等已接入 Provider 也无法按其自身 CLI 精确恢复会话。用户明确要求所有已安装的 Provider 应用默认可打开，Codex 选择本机最高已安装版本，打开动作不再按元数据版本判断。

## 决定

### Provider 独立的受控打开

- `external_open` 提供与 Provider 无关的受控打开入口：
  - `open_agent_app(providerKey)`：打开该 Provider 已安装的应用；
  - `open_agent_session(sessionId, method?)`：按 DevDesk 内部 session id 找到其所属 Provider；不传 `method` 使用默认通道，详情页可显式传 `desktop`（打开桌面应用）或 `cli`（在终端精确恢复该会话）；
  - `open_agent_session_directory(sessionId)`：用该会话的显式工作目录在对应应用/CLI 中打开；
  - `agent_open_readiness()`：只读预检，按 `providerKey` 返回 `app / defaultMethod / desktop` 与每个 session 的 `defaultMethod / desktop / cli / directory` 可用性；不启动任何进程。
- **默认策略：桌面应用优先，只有没有桌面应用的 Provider 才默认 CLI。** `defaultMethod` 由 Provider 能力决定：Codex、OpenCode、DeepSeek Harness (DSH) 为 `desktop`；Claude Code 没有桌面应用，为 `cli`。Provider 声明提供桌面应用时，即使本机桌面目标缺失，也返回 `desktop-app-not-found` 并保持默认 `desktop`，不静默回退到 CLI；CLI 仍作为独立的详情入口显示自身可用性。未知 Provider 返回 `provider-open-unsupported`，不会拼一条未知命令。
- **详情 Drawer 双通道：** 进入某条会话详情后同时展示“打开桌面应用”和“在终端中继续会话（CLI）”两个入口（各自真实可用性与原因），并标记默认通道，由用户明确选择；列表行主按钮只调用默认通道。桌面按钮明确说明打开应用本身、不定位到具体会话；CLI 精确恢复已有会话。新增 Provider 同样按此模型接入，不在 UI 写 Provider 特判。
- 四个已接入 Provider 的固定启动计划：

| Provider | 打开应用 | 精确会话 | 工作目录 |
|---|---|---|---|
| Codex | **默认桌面**：最高版本已安装 `codex.exe app`；CLI 通道另用 `codex.exe`（无参数，新控制台） | `codex.exe resume --all <externalSessionId>`（新控制台，CLI 选项） | `codex.exe app <absoluteDirectory>`（默认桌面） |
| OpenCode | **默认桌面**：已安装 `OpenCode.exe`；无桌面包装时不回退 CLI，报 `desktop-app-not-found` | CLI 选项 `opencode-cli.exe --session <externalSessionId>`（新控制台）；默认会话动作是桌面应用 | 桌面深链 `OpenCode.exe opencode://open-project?directory=<percent-encoded directory>`（打开 Project 并新建会话；不附加 prompt）；无桌面时不回退 CLI |
| Claude Code | 没有桌面应用，**默认 CLI**：`claude.exe`（新控制台交互模式） | `claude.exe --resume <externalSessionId>`（新控制台，默认） | `claude.exe`，`current_dir=<directory>`（新控制台，默认） |
| DeepSeek Harness (DSH) | **默认桌面**：已安装的 `DeepSeek Harness.exe`（无参数、无控制台） | 目前没有经过验证的 CLI 继续入口；后端返回 `dsh-cli-desktop-managed`（DSH desktop profile 由 Electron 应用独占管理），不自造参数 | 暂未验证/不支持：返回 `agent-directory-unsupported` |

- 只使用上述固定参数数组，不通过 shell、不拼接命令行字符串、不传 prompt、模型、沙箱或审批选项，也不复用 `-p/--print` 等非交互路径。会话/目录启动在目录可用时设置进程 cwd；目录不存在时不阻止仅按稳定 id 恢复会话（不产生伪造路径）。目录操作本身要求绝对、存在、可读的目录。
- 交互式 CLI 继承终端 I/O 并请求新控制台；桌面应用 handoff 使用关闭的 stdio 与无窗口标志。启动成功只表示 OS 接受进程创建；不等待、不捕获输出、不解析退出码，不据此推断 Agent 状态。

### 版本与身份

- **打开不再调用元数据版本白名单，也不调用 CLI `--version`。** Codex 通过已安装 Windows 包版本选择最高版本（查询全部已安装包并在 Rust 中比较版本号，读取可访问目录作为补充），随后直接使用其 `app/resources/codex.exe`。元数据 Adapter 自己的受支持版本白名单只用于同步解析与 Source Health，不得连带关闭打开入口。
- 会话必须存在于 DevDesk 数据库并通过内部 id 解析出所属 Provider；external session id 只作为单个 argv 元素，须为 1–128 个 ASCII 字母/数字/`-_.` 且不以 `-` 开头。缺失会话或非法 id 明确失败，不回退到其他会话。
- UI 必须显示实际不可用原因（应用未安装、ID 无效、目录缺失等）与启动失败信息；不使用静态假可用状态。

### 只读语义与不变式

- 只有用户点击触发的打开命令会创建进程；页面加载、刷新、轮询、同步与 Project 切换不会调用 `open_agent_*`。启动函数不写数据库、Source、Activity、Project、Task、会话快照、外部 Agent 原始数据或配置/凭据。
- 自动测试只构建并断言启动计划、参数与校验结果，不调用真实进程启动；真实窗口验收默认不点击会实际打开应用的按钮，除非人工明确确认。
- 会话生命周期状态（`agent_sessions.status / status_native`）仍由既有采集逻辑保存，但不再在 Agents/Session/Project/TaskLink 的 UI 中以统一状态徽标展示：各 Provider 的状态语义不一致，且 DevDesk 不读取正文，无法据此断言真实会话结果。关联状态与生命周期是不同维度；关联统计仍只使用 `projectAssociation`。

## 后果

- 新增 Provider 时，只需实现其采集 Adapter 并在 `external_open` 注册启动计划；未注册前 UI 仍能显示卡片、筛选、统计并可对其会话做 Project 管理，但打开入口按其后端 readiness 显示不可用原因，不出现 Codex 专属分支。
- `get_codex_open_readiness / open_codex_*` 旧命令被通用 `get_agent_open_readiness / open_agent_*` 取代，`api.ts` 与测试 mock 使用同一通用模型。
- 打开最高版本可能包含尚未验证元数据格式的 CLI；这只影响交互式衔接，不改变元数据解析仍只接受已验证版本的 Source 语义。
