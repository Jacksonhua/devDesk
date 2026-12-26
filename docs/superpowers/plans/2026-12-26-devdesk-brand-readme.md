# DevDesk 品牌与双语产品首页 README Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 以附件 2 重新设计 DevDesk 正式品牌标志并同步到桌面应用，把根 README 升级为 Graphite Ledger 风格的中英双语产品官网式首页。

**Architecture:** 从同一份矢量母版生成品牌横幅、应用图标与侧栏资产；在真实 Tauri 应用中重新捕获当前 Graphite Ledger 界面后，以两张本地品牌海报和六张真实截图组织双语 README。所有事实性文案由仓库现状与 GitHub API 核对，不增加产品功能。

**Tech Stack:** SVG、PNG、Google Chrome headless、Tauri 2 icon CLI、React 19 + TypeScript + Vite、Vitest、Markdown、GitHub-flavored Markdown 渲染、Node.js 24。

**Spec:** `docs/superpowers/specs/2026-12-26-devdesk-brand-readme-design.md`

## Global Constraints

- 任务 worktree：`F:\AI_space\devdesk\.worktrees\M4\0071-brand-readme-landing`，分支 `feature/M4/0071-brand-readme-landing`。
- 只改本任务实现与资产；不得编辑 `issues/*.md`、`issues/README.md`、`board.html`（由 main 看板写入）。
- 品牌标志：炭黑圆角底板 `#161a20`，三片珊瑚 `#ff6854` / `#ffb9ad` / `#ff8b78`；珊瑚只用于品牌标志/横幅，不替换 Muted Indigo 交互色。
- 品牌横幅是固定的 1600×600 深色海报；README 主体跟随 GitHub 浅/深主题；不使用远程字体、脚本或以远程图片作为首屏主体。
- README 不得出现 License 徽章或开源许可声明；不得写死 `v1.0.0`、任何尚不存在的 Release、安装包名或 SHA-256。
- 下载入口固定指 `https://github.com/Jacksonhua/devDesk/releases/latest`，保留 `SHA256SUMS.txt` 与“尚无 Release 时可从源码运行/构建”的兜底；更新日志指 `https://github.com/Jacksonhua/devDesk/releases`。
- 截图必须来自品牌更新后的真实 Tauri 应用；只用已有演示数据或已出现在仓库 docs 证据里的内容，不显示凭据或未脱敏日志。
- 不改产品功能、数据库、IPC 与安全边界；不升版本、不打 tag、不 push、不创建 Release。
- 截图/走查启动的 `tauri dev` 进程必须在结束前停止；不复用共享可变 Cargo target 给并行任务。
- 每个任务结束只提交明确路径；每次提交前检查 `git status --short` 与 `git diff --check`。

---

### Task 1: 品牌母版、双语品牌横幅与应用图标

**Files:**
- Create: `tools/brand/test/brand-assets.test.mjs`
- Create: `docs/assets/brand/devdesk-mark.svg`
- Create: `docs/assets/brand/devdesk-mark-1024.png`
- Create: `docs/assets/brand/hero.zh.svg`
- Create: `docs/assets/brand/hero.en.svg`
- Create: `docs/assets/readme/hero.zh.png`
- Create: `docs/assets/readme/hero.en.png`
- Create: `apps/desktop/src/assets/devdesk-mark.svg`（母版逐字节副本）
- Modify: `apps/desktop/app-icon.png`
- Modify: `apps/desktop/src-tauri/icons/**`（由 Tauri CLI 生成完整图标集）

**Interfaces:**
- Consumes: 附件 2 的三面围合结构与图形约束；`docs/assets/brand/` 作为唯一母版位置。
- Produces: `docs/assets/brand/devdesk-mark.svg`、`docs/assets/readme/hero.{zh,en}.png`、有效 Tauri 图标集，供 Task 2/4 和 README 使用。

- [ ] **Step 1: 安装 worktree 前端依赖并确认图标工具**

Run:
```powershell
pnpm --dir apps/desktop install --frozen-lockfile
pnpm --dir apps/desktop exec tauri icon --help | Select-Object -First 8
```
Expected: 依赖安装成功，帮助输出包含 `INPUT`（PNG/SVG）与 `--output`。

- [ ] **Step 2: 先写品牌资产验证测试**

创建 `tools/brand/test/brand-assets.test.mjs`：

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../../..');
const read = (rel) => fs.readFileSync(path.join(root, rel));
const pngSize = (rel) => {
  const b = read(rel);
  assert.equal(b.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${rel} 不是 PNG`);
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20), bytes: b.length };
};

test('brand master is a self-contained 1024px vector and matches its app copy', () => {
  const svg = read('docs/assets/brand/devdesk-mark.svg').toString('utf8');
  assert.match(svg, /viewBox="0 0 1024 1024"/);
  for (const token of ['#161a20', '#ff6854', '#ffb9ad', '#ff8b78', '#2a3038']) {
    assert.ok(svg.includes(token), `missing ${token}`);
  }
  assert.doesNotMatch(svg, /https?:\/\/|<image|<script/);
  assert.deepEqual(read('apps/desktop/src/assets/devdesk-mark.svg'), read('docs/assets/brand/devdesk-mark.svg'));
});

test('brand PNG and bilingual hero renders have exact expected dimensions', () => {
  const mark = pngSize('docs/assets/brand/devdesk-mark-1024.png');
  assert.equal(mark.width, 1024);
  assert.equal(mark.height, 1024);
  assert.ok(mark.bytes > 1000);
  for (const lang of ['zh', 'en']) {
    const hero = pngSize(`docs/assets/readme/hero.${lang}.png`);
    assert.equal(hero.width, 1600);
    assert.equal(hero.height, 600);
    assert.ok(hero.bytes > 1000);
    const svg = read(`docs/assets/brand/hero.${lang}.svg`).toString('utf8');
    assert.match(svg, /viewBox="0 0 1600 600"/);
    assert.doesNotMatch(svg, /https?:\/\/|<script/);
  }
});

test('application and Tauri icon sets are populated by the new master', () => {
  assert.equal(pngSize('apps/desktop/app-icon.png').width, 1024);
  const expected = new Map([
    ['apps/desktop/src-tauri/icons/32x32.png', 32],
    ['apps/desktop/src-tauri/icons/128x128.png', 128],
    ['apps/desktop/src-tauri/icons/128x128@2x.png', 256],
    ['apps/desktop/src-tauri/icons/icon.png', 512],
  ]);
  for (const [rel, size] of expected) {
    const info = pngSize(rel);
    assert.equal(info.width, size, rel);
    assert.equal(info.height, size, rel);
    assert.ok(info.bytes > 500, `${rel} unexpectedly small`);
  }
  for (const rel of ['apps/desktop/src-tauri/icons/icon.ico', 'apps/desktop/src-tauri/icons/icon.icns']) {
    assert.ok(read(rel).length > 500, `${rel} unexpectedly small`);
  }
});
```

- [ ] **Step 3: 运行测试确认按预期失败**

Run: `node --test tools/brand/test/brand-assets.test.mjs`
Expected: FAIL，报告 `docs/assets/brand/devdesk-mark.svg` 或相关资产不存在。

- [ ] **Step 4: 写入母版 SVG 与两张本地 SVG 品牌海报**

`docs/assets/brand/devdesk-mark.svg` 的形状基准（1024 坐标系，全部是圆角多边形，圆角半径 42，每个顶点用二次曲线连接前后两条边）：

- 炭黑底板：`rect x=20 y=20 width=984 height=984 rx=224 fill=#161a20`，发丝线 `rect x=24 y=24 width=976 height=976 rx=220 fill=none stroke=#2a3038 stroke-width=5`。
- 上主面（`#ff6854`）：顶点 `(300,168) (724,168) (914,474) (110,474)`。
- 左下浅面（`#ffb9ad`）：顶点 `(104,532) (410,532) (490,652) (338,858) (302,882)`。
- 右下中面（`#ff8b78`）：顶点 `(606,532) (892,532) (788,838) (756,882) (336,882)`。

SVG 外层必须有 `xmlns`、`viewBox="0 0 1024 1024"`、`width="1024"`、`height="1024"`，没有外部字体/图片/脚本。三条路径用圆角多边形 helper 生成（例如按上列坐标逐角输出 `L` 到入角点、`Q` 顶点、到出角点，最后 `Z`）。

`docs/assets/brand/hero.zh.svg` 与 `hero.en.svg` 是 1600×600 海报：

- 外层 `viewBox="0 0 1600 600"`；圆角 30 的 `#14171c` 底板，`#2a3038` 2px 边框裁在 2,2,1596,596 内。
- 左上/右上各两条短账本线（`M86 96 H300`、`M86 106 H190`，右侧对称；下方 y≈500/510 对称）；上角各一个 `#5967c4` 10×10 圆角小方块，下角各一个 `#ff6854` r=4 小圆点。
- 顶部居中放缩小到 `translate(730 48) scale(0.13671875)` 的同一母版（底板+三面都显示）。
- 居中字标：`DevDesk`，`Segoe UI, Inter, Helvetica Neue, Arial, sans-serif`，126px、600、`letter-spacing="-5"`、`#eef1f4`，基线 y=330。
- 中文 tagline `把本地项目、任务和开发动态，收进一张桌面工作台。`，36px、`#c4cbd4`、基线 y=405；小字 `Windows 10/11  ·  本地 SQLite  ·  外部只读`，23px、`#838d99`、基线 y=465。
- 英文 tagline `Your projects, tasks, and development activity — in one desktop workspace.`，36px；小字 `Windows 10/11  ·  Local SQLite  ·  Read-only by design`，23px。中文字体栈 `Microsoft YaHei UI, Microsoft YaHei, Noto Sans SC, Segoe UI, sans-serif`。

用 Chrome headless 将 SVG 渲染为透明背景 PNG（每张先 `Start-Sleep -Milliseconds 500` 等文件出现；若本机没有 Chrome，则用 Edge 同参数）：

```powershell
$chrome = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
$root = 'F:\AI_space\devdesk\.worktrees\M4\0071-brand-readme-landing'
$url = 'file:///' + ($root -replace '\\','/')
& $chrome --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=1 --window-size=1024,1024 --default-background-color=00000000 --screenshot="$root\docs\assets\brand\devdesk-mark-1024.png" "$url/docs/assets/brand/devdesk-mark.svg"
foreach ($lang in @('zh','en')) {
  & $chrome --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=1 --window-size=1600,600 --default-background-color=00000000 --screenshot="$root\docs\assets\readme\hero.$lang.png" "$url/docs/assets/brand/hero.$lang.svg"
}
```

Expected: 三个 PNG 生成且尺寸分别为 1024×1024、1600×600、1600×600。用 `read_image` 检查母版在 1024 下清楚、横幅在两个语言下无文字溢出。若字形溢出，只调整列出的字号/文字 x/y，不改结构。

- [ ] **Step 5: 复制 app 侧栏母版并生成 Tauri 图标集**

Run:
```powershell
$root = 'F:\AI_space\devdesk\.worktrees\M4\0071-brand-readme-landing'
New-Item -ItemType Directory -Force -Path "$root\apps\desktop\src\assets" | Out-Null
Copy-Item -LiteralPath "$root\docs\assets\brand\devdesk-mark.svg" -Destination "$root\apps\desktop\src\assets\devdesk-mark.svg" -Force
Copy-Item -LiteralPath "$root\docs\assets\brand\devdesk-mark-1024.png" -Destination "$root\apps\desktop\app-icon.png" -Force
pnpm --dir apps/desktop exec tauri icon "$root\docs\assets\brand\devdesk-mark-1024.png" --output "$root\apps\desktop\src-tauri\icons"
```
Expected: 生成 `32x32.png`、`128x128.png`、`128x128@2x.png`、`icon.png`、`icon.ico`、`icon.icns` 等；`git status --short` 只显示本任务图标/母版文件，没有 `.gitignore` 外的临时产物。

- [ ] **Step 6: 运行资产测试并人工检查小尺寸**

Run: `node --test tools/brand/test/brand-assets.test.mjs`
Expected: 3 个测试 PASS。额外用 Pillow 把 `devdesk-mark-1024.png` 缩到 16/32/128 查看，三面与负空间仍可辨；将临时缩略图放在忽略目录，不提交。

- [ ] **Step 7: 提交品牌资产（只 add 明确路径）**

```powershell
git add -- docs/assets/brand docs/assets/readme/hero.zh.png docs/assets/readme/hero.en.png apps/desktop/src/assets/devdesk-mark.svg apps/desktop/app-icon.png apps/desktop/src-tauri/icons tools/brand/test/brand-assets.test.mjs
git commit -m "feat(brand): introduce the DevDesk mark and bilingual mastheads"
```

---

### Task 2: AppShell 侧栏换成新品牌标志并更新 DESIGN.md

**Files:**
- Create: `apps/desktop/src/BrandLockup.test.tsx`
- Modify: `apps/desktop/src/AppShell.tsx`
- Modify: `apps/desktop/src/styles.css`（仅 `.brand-mark` 相关规则）
- Modify: `DESIGN.md`（新增品牌标志章节并保留现有 tokens 规则）

**Interfaces:**
- Consumes: `apps/desktop/src/assets/devdesk-mark.svg`（Task 1）。
- Produces: `.brand-mark` 成为真正的装饰性图像（`<img alt="" aria-hidden="true">`），`.brand-name` 仍为唯一可读品牌名。

- [ ] **Step 1: 先写会失败的 BrandLockup 测试**

创建 `apps/desktop/src/BrandLockup.test.tsx`：

```tsx
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { BrandLockup } from './AppShell';

describe('BrandLockup', () => {
  it('renders the graphic brand mark alongside the readable product name', () => {
    const { container } = render(<BrandLockup />);
    const mark = container.querySelector('img.brand-mark');
    expect(mark).not.toBeNull();
    expect(mark?.getAttribute('alt')).toBe('');
    expect(mark?.getAttribute('aria-hidden')).toBe('true');
    expect(mark?.getAttribute('src')).toMatch(/devdesk-mark.*\.svg/);
    expect(mark?.textContent).toBe('');
    expect(container.querySelector('.brand-name')?.textContent).toBe('DevDesk');
    expect(container.querySelector('.brand-subtitle')?.textContent).toBe('本地开发者工作台');
  });
});
```

Run: `pnpm --dir apps/desktop exec vitest run src/BrandLockup.test.tsx`
Expected: FAIL，`img.brand-mark` 为 `null`（当前是字母 D 的 span）。

- [ ] **Step 2: 修改 AppShell.tsx 与 styles.css**

`AppShell.tsx` 顶部增加 `import devdeskMarkUrl from './assets/devdesk-mark.svg';`，把 `<span className="brand-mark" aria-hidden="true">D</span>` 替换为：

```tsx
<img className="brand-mark" src={devdeskMarkUrl} alt="" aria-hidden="true" />
```

`styles.css` 将 `.brand-mark` 规则改为：

```css
.brand-mark { display: block; width: 26px; height: 26px; flex: none; object-fit: contain; }
```

删除该规则中旧有 `display:grid; place-items:center; border-radius:7px; background:var(--primary); color:...; font-size...; font-weight...;` 等字母方块样式。保留 `.brand-lockup .brand-mark { width: 27px; height: 27px; }`；不改变 `.brand-lockup`、`.brand-name`、`.brand-subtitle` 或响应式规则。

- [ ] **Step 3: 补 DESIGN.md 品牌标志规则**

在视觉原则之后新增 `## 品牌标志` 小节，写明：

- 母版位置 `docs/assets/brand/devdesk-mark.svg`，应用副本 `apps/desktop/src/assets/devdesk-mark.svg` 必须逐字节一致；
- 炭黑底板 `#161a20`、三面珊瑚 `#ff6854` / `#ffb9ad` / `#ff8b78`、发丝线 `#2a3038`；珊瑚是品牌标志/品牌横幅专用，不取代 Muted Indigo 的链接、选中、主按钮语义；
- 不拉伸、旋转、拆分三面、重新着色或添加渐变/光晕；最小使用 16px，保留 16px 栅格负空间；
- 应用图标通过 `pnpm --dir apps/desktop exec tauri icon docs/assets/brand/devdesk-mark-1024.png --output apps/desktop/src-tauri/icons` 从母版重新生成；README 用 `docs/assets/readme/hero.{zh,en}.png`。

- [ ] **Step 4: 运行聚焦测试 + 构建**

Run:
```powershell
pnpm --dir apps/desktop exec vitest run src/BrandLockup.test.tsx src/App.navigation.test.tsx
pnpm --dir apps/desktop build
```
Expected: 两个测试文件 PASS；`tsc --noEmit && vite build` 成功。若 `devdesk-mark.svg` 导入类型报错，确认 `apps/desktop/src/vite-env.d.ts` 仍有 `/// <reference types="vite/client" />`，不要添加 any 或关闭 strict。

- [ ] **Step 5: 提交代码**

```powershell
git add -- apps/desktop/src/AppShell.tsx apps/desktop/src/styles.css apps/desktop/src/BrandLockup.test.tsx DESIGN.md
git commit -m "feat(desktop): use the new DevDesk brand mark in the app shell"
```

---

### Task 3: 重新捕获品牌更新后的真实界面截图

**Files:**
- Replace: `docs/assets/readme/overview-graphite.png`（新建，现无）
- Replace: `docs/assets/readme/projects-graphite.png`
- Replace: `docs/assets/readme/tasks-graphite.png`
- Replace: `docs/assets/readme/agents-graphite.png`
- Replace: `docs/assets/readme/activity-graphite.png`（新建，现无）
- Create: `docs/assets/readme/github-graphite.png`（若当前本地数据无法呈现已连接 GitHub 页面，则捕获 GitHub 页面真实的已连接/空状态并在图注中如实说明，不能伪造数据）

**Interfaces:**
- Consumes: Task 2 的新 AppShell brand mark、已有本机 `%APPDATA%\com.devdesk.desktop\data\devdesk.db` 中已经在 docs 证据出现过的演示数据。
- Produces: 六张当前 Graphite Ledger 界面截图（1280 / 1440 等窗口宽度，PNG，保留应用真实 UI，只做必要外框/压缩）。

- [ ] **Step 1: 确认进程与目标目录后再启动唯一 dev 实例**

先检查当前运行的 dev/tauri 进程与端口 1420，避免同一 worktree 同时起来两个实例。设置本任务独立 target（目录为空则接受首次编译；若本机已有可复用且没有进程占用的缓存，记录其路径与 `libsqlite3-sys/out/bindgen.rs` 存在后再复用）：

```powershell
$env:CARGO_TARGET_DIR = 'C:\Users\asd11\AppData\Local\Temp\devdesk-targets\0071-brand-readme'
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-port=9223'
pnpm --dir apps/desktop tauri dev
```

把它作为托管后台工作启动；等到 Vite `http://127.0.0.1:1420` 与 WebView 调试端口 `http://127.0.0.1:9223/json` 可用。

- [ ] **Step 2: 通过真实运行界面捕获六页**

用 CUA（先加载 `computer-use` skill）或 WebView2 CDP 连接该真实应用窗口，逐个切换侧栏：

1. `Overview`：Graphite Ledger 深色主题；若当前是 Daylight，先用右上主题 toggle 切回深色。
2. `Projects`：显示项目卡片与本地 Git 状态/关联 GitHub 证据。
3. `Tasks`：六列看板与卡片；必要时把窗口/视口设为 1440×960 左右，避免六列横向遮挡；不能使用假数据。
4. `Activity`：带日期与来源的统一时间线（真实数据）。
5. `Agents`：来源状态与会话元数据区域（不截取敏感内容；避免个人会话标题新暴露）。
6. `GitHub`：真实连接状态或已同步仓库/PR/Issue 页面；若显示空/未连接状态，保留其真实说明，不造一个已连接页面。

每页确认侧栏出现**新图标**，等待加载与字体稳定后截图。保存到 `docs/assets/readme/{overview,projects,tasks,activity,agents,github}-graphite.png`。可用原有 `docs/assets/readme` 的尺寸作为参考，但内容必须是当前应用。若图片带浏览器窗口边框且包含无意义的标题栏，可按现有 README 风格仅裁掉外部窗口 chrome；不要编辑 UI 控件、文字或数据；不做合成/重绘。截图过重时只用无损 PNG 优化或合理压缩，保持文字清晰。

- [ ] **Step 3: 停止自己启动的 dev 进程**

用 `job_output`/`job_kill` 或停止对应进程树结束该 `tauri dev`；确认端口 1420 不再由本任务进程监听。不得留下后台 Vite/Tauri。不要杀其他会话的进程。

- [ ] **Step 4: 人工检查截图内容与隐私**

用 `read_image` 逐张查看：重点核对新侧栏标志、Graphite Ledger 深色、各模块真实内容、无真实凭据/路径秘密/私人会话正文。检查 Git 状态仅有本次截图变化（可提交）和可能的忽略目录；不要提交临时截图或调试日志。

- [ ] **Step 5: 提交截图**

```powershell
git add -- docs/assets/readme/overview-graphite.png docs/assets/readme/projects-graphite.png docs/assets/readme/tasks-graphite.png docs/assets/readme/activity-graphite.png docs/assets/readme/agents-graphite.png docs/assets/readme/github-graphite.png
git commit -m "docs(readme): refresh product screenshots after the brand update"
```

---

### Task 4: 写入双语产品首页 README

**Files:**
- Modify: `README.md`
- Create: `README.en.md`

**Interfaces:**
- Consumes: Task 1 hero PNGs、Task 3 六张截图、现有文档路径与发布事实。
- Produces: 两页可独立阅读的 GitHub 产品首页，共享 `#quick-start`、`#preview`、`#features`、`#tech` 锚点；顶部互链。

- [ ] **Step 1: 写入中文 `README.md` 的结构与文案**

按已确认 spec 执行。页面精确组织为：

```markdown
<!-- 顶部居中语言切换：简体中文（当前） · English 链接到 README.en.md；然后是 <h1 align="center"> 包裹 hero.zh.png 的图片（alt 完整写出产品名与定位；不放重复的大号 Markdown H1） -->

<!-- 徽章行：本地 SVG 或 shields.io flat-square：V1 / Windows 10/11 / Local SQLite / External sources · read-only；Stars / Forks 用 shields.io；不出现 License / Release 版本 -->
<!-- 五入口：下载最新版 · 开始使用 · 界面预览 · 特性 · 更新日志 -->
<a id="preview"></a>
## 界面预览
<!-- Overview 截图一次：overview-graphite.png；图注与 alt 中文 -->
### Projects · 项目、分支与工作区
<!-- projects-graphite.png + 说明 -->
### Tasks · 任务由你掌握
<!-- tasks-graphite.png + 说明 -->
### Activity · 有来源，才进入时间线
<!-- activity-graphite.png + 说明 -->
### Agents · 只见证，不读取对话
<!-- agents-graphite.png + 说明 -->
### GitHub · 只读，且只读你选定的仓库
<!-- github-graphite.png + 说明 -->
<a id="features"></a>
## 特性
<!-- 七模块简表：Overview / Projects / Tasks / Activity / Agents / GitHub / Settings，全部使用当前 README 已交付事实 -->
<!-- 三个短段：项目为先 / 证据说话 / 本地优先 -->
<a id="quick-start"></a>
## 开始使用
<!-- Latest Release 下载与 SHA256SUMS 说明 + 无 Release 兜底 + 前置条件 + 源码运行 + 构建 + 未签名/SmartScreen/产物位置 -->
## 本地优先与只读边界
<!-- 数据路径/脱敏日志/备份恢复 + 6 条产品边界 -->
<a id="tech"></a>
## 技术信息
<!-- 技术栈 + 两主题 + 文档入口：PRD/ARCHITECTURE/DATA_MODEL/GLOSSARY/apps/desktop/README.md/docs/workflows/release.md/docs/README.md -->
<!-- 页脚：重复语言切换 + 单用户、单机、Windows 优先 -->
```

文字要求：

- 首屏准确出现已锁定定位：**“把本地项目、任务和开发动态，收进一张桌面工作台。”**
- 定位下的一句解释沿用当前 README 事实，精简为面向用户的问题与价值；不写“最好/唯一/全自动”等无证据营销词。
- 截图 alt 与每节一句说明具体、可读，不写“图片”“截图如下”。
- 页面要看起来像产品首页，不是接口文档：多短段落、截图主导，只有七模块表保留表格结构；不要用大量 `---`、emoji 或全大写英文 eyebrow。
- 徽章安排：建议用 shields.io 的 flat-square 本地 badge URL（labelColor=161a20、color=5967c4 等）。Stars 与 Forks URL 用 `https://img.shields.io/github/stars/Jacksonhua/devDesk?style=flat-square&labelColor=161a20&color=5967c4` 和 `.../forks/...`。徽章本身必须有可读 alt，徽章行不能包含 License。
- 下载导航链接必须点击到 `https://github.com/Jacksonhua/devDesk/releases/latest`，更新日志到 `https://github.com/Jacksonhua/devDesk/releases`。安装段保留“若尚未发布任何 Release，也可以直接按下面的源码步骤运行或构建”的兜底，不写“v1.0.0 尚未发布，暂无下载”。
- 全部内部链接使用相对路径；显式锚点用 `<a id="preview"></a>` 等；不要在中文页使用自动生成的中文标题 slug。

- [ ] **Step 2: 写入 English `README.en.md`**

逐节对应中文页，使用同组 hero.en.png、六张截图、锚点 ID 与外部 URL，语言自然、不逐字硬译：

- 锁定英文定位：**“Your projects, tasks, and development activity — in one desktop workspace.”**
- 顶部语言切换：`简体中文` 链接到 `README.md` · `English`（当前）。
- 章节名建议：`Interface preview`、`Features`、`Getting started`、`Local-first & read-only by design`、`Technical notes`、`Documentation`，对应锚点 `preview`/`features`/`quick-start`/`tech`。
- 六模块截图图注、alt、七模块表、边界、发布兜底、前置条件、命令、路径与文档链接与中文页一一对应；确保没有英文页遗漏 License 禁止项/Release 现实说明。
- 页脚与中文页互相链接，不引入内部工单作为首屏导航。

- [ ] **Step 3: 运行一次本地链接/锚点/资产检查**

用 Node 一次性检查（可写入 `.worktrees/_scratch/0071/check-readme.mjs`，不提交）：

```js
import fs from 'node:fs';
import path from 'node:path';
const root = process.cwd();
for (const file of ['README.md', 'README.en.md']) {
  const text = fs.readFileSync(path.join(root, file), 'utf8');
  const ids = new Set([...text.matchAll(/<a\s+id="([^"]+)"/g)].map((m) => m[1]));
  for (const m of text.matchAll(/!?\[[^\]]*\]\(([^)]+)\)/g)) {
    const target = m[1].trim();
    if (/^https?:/.test(target)) continue;
    const [rel, hash] = target.split('#');
    if (rel) {
      const clean = decodeURIComponent(rel.replace(/^<|>$/g, ''));
      if (!fs.existsSync(path.resolve(root, path.dirname(file), clean))) throw new Error(`${file}: missing ${target}`);
    } else if (hash && !ids.has(hash)) throw new Error(`${file}: missing anchor #${hash}`);
  }
}
console.log('README links and anchors OK');
```
Run: `node F:\AI_space\devdesk\.worktrees\_scratch\0071\check-readme.mjs`（工作目录设为本任务根 `F:\AI_space\devdesk\.worktrees\M4\0071-brand-readme-landing`）。
Expected: `README links and anchors OK`。自动跳过外部 URL；另用 GitHub API/HTTP 抽查 `releases/latest` 当前 404 是未发布 Release 的预期事实，不据此写成已发布。

- [ ] **Step 4: 提交 README**

```powershell
git add -- README.md README.en.md
git commit -m "docs(readme): publish the bilingual product landing page"
```

---

### Task 5: GitHub 风格渲染预览、最终回归与证据

**Files:**
- Create（可选证据）: `docs/design/evidence/readme-0071-zh-dark.png`、`docs/design/evidence/readme-0071-en-light.png`、`docs/design/evidence/readme-0071-zh-narrow.png`
- No product code beyond Task 1/2.

**Interfaces:**
- Consumes: 完整 README、全部资产。
- Produces: 可核验的渲染证据、聚焦测试与构建通过记录。

- [ ] **Step 1: 本地生成 GitHub 风格预览**

在忽略目录 `F:\AI_space\devdesk\.worktrees\_scratch\0071-preview` 安装临时 Markdown 渲染依赖（如 `marked@16`）。用 `marked.parse()` 将两份 README 转 HTML，套一个与 GitHub 内容列类似的 `max-width: 1012px` 预览壳（页面背景浅 `#ffffff` / 深 `#0d1117`；正文宽度约 880px，字体 `-apple-system, "Segoe UI", ...`；图片最大宽度 100%、表格 border-collapse、代码块灰底）。通过本机静态服务器提供任务根目录（不提交预览 HTML/依赖），让相对图片/文件路径可解析。

用 Chrome/CDP 或临时 Playwright 截图：
- 中文桌面：1280×?（viewport 1280×1000，另滚动/长图）深色宿主；
- 英文桌面：1280 宽浅色宿主；
- 中文窄屏：约 430 宽浅色宿主。
检查除首屏和每张 section 的截图：hero 完整、徽章与五入口一行/合理换行、图片不溢出、表格可读、文字无截断/重叠。若发现实际视觉问题，只调整 README 结构或资产（不改全局产品 UI）。

- [ ] **Step 2: 把预览证据放到 docs/design/evidence（可选但推荐）**

将至少三张最终预览图保存为 `docs/design/evidence/readme-0071-zh-dark.png`、`readme-0071-en-light.png`、`readme-0071-zh-narrow.png`（控制在合理体积；如文件太大用 PNG 优化，不提交临时 HTML/依赖）。用 `read_image` 再打开每张确认。

- [ ] **Step 3: 事实与资产复检**

Run：
```powershell
node --test tools/brand/test/brand-assets.test.mjs
pnpm --dir apps/desktop exec vitest run src/BrandLockup.test.tsx src/App.navigation.test.tsx
```
核对：无 `License` 徽章/开源许可声明；无写死的 Release 版本或 SHA-256；README 中两个语言版核心定位、下载、更新日志、文件路径齐全；图标文件 16/32/128/1024 可辨；`git diff --check` 无空白错误。

- [ ] **Step 4: 架构/工程门禁（当前任务不涉及 Rust 改动）**

Run:
```powershell
pnpm --dir apps/desktop build
git status --short --branch
```
Expected: 构建 PASS。记录本次未改 Rust/数据库/migration/DesktopApi，因此不重复全量 Rust/clippy；若实现过程出现任何 Rust 改动，则增加 `cargo fmt --all -- --check`、`cargo clippy --all-targets -- -D warnings` 与相关 Rust 测试，不得跳过。运行前检查 CPU/内存与后台高负载进程（可用 `tasklist`、`Get-Process`；若环境阻塞则在报告中说明），不要与全量 test 并发。

- [ ] **Step 5: 提交预览证据与收尾**

```powershell
git add -- docs/design/evidence/readme-0071-zh-dark.png docs/design/evidence/readme-0071-en-light.png docs/design/evidence/readme-0071-zh-narrow.png
git commit -m "docs(readme): record bilingual rendering evidence"
```
确保任务 worktree `git status --porcelain` 为空；把临时预览目录、scratch、dev 进程清理好（忽略目录不进入提交）。

---

### Task 6: 合入 main、按真实证据更新看板并完成任务

**Files:**
- Tracker changes（仅由 main 看板/HTTP API 写入，不在 worktree 编辑）：`issues/0071-brand-readme-landing.md`、`issues/README.md`、`board.html`

**Interfaces:**
- Consumes: 任务 worktree 干净、分支全部提交、测试/构建/预览证据完成。
- Produces: `main` 上的实现与任务状态 `done`，feature worktree 保留。

- [ ] **Step 1: 合并前检查**

```powershell
git -C F:\AI_space\devdesk\.worktrees\M4\0071-brand-readme-landing status --short --branch
git -C F:\AI_space\devdesk status --short --branch
git -C F:\AI_space\devdesk log -3 --oneline
```
Expected: 两个工作树干净；main 无未提交改动。若 main 有并发新提交，先在任务 worktree 正常 merge main 解决冲突，再重跑受影响测试/build；不 force push。

- [ ] **Step 2: 正常合并 feature 到 main**

```powershell
git -C F:\AI_space\devdesk merge --no-ff feature/M4/0071-brand-readme-landing -m "merge task 0071 brand and bilingual README"
```
Expected: 合并成功。随后在合并后的最终树（main）运行一次构建与聚焦测试（不得与全量 test 并发）：
```powershell
pnpm --dir apps/desktop build
pnpm --dir apps/desktop exec vitest run src/BrandLockup.test.tsx src/App.navigation.test.tsx
node --test tools/brand/test/brand-assets.test.mjs
```
Expected: 全部 PASS；记录退出码、测试数与结果。若需要全量前端 test，则按 `--maxWorkers=2 --testTimeout=20000` 受控运行并记录原因/耗时；不重复无意义的全量。

- [ ] **Step 3: 逐项勾选验收（只通过 main 看板 API）**

使用 `http://127.0.0.1:4317/api/tasks/0071/criteria/<index>`，`POST` JSON `{ "checked": true }`，Headers `x-devdesk-board: 1`，Content-Type `application/json`，只对已获得真实证据的验收项逐条勾选（index 从 0 开始，共 7 条）。检查接口返回 `ok: true`。不要手工编辑 tracker 文件。

- [ ] **Step 4: 完成前确认条件并标记 done**

```powershell
git -C F:\AI_space\devdesk\.worktrees\M4\0071-brand-readme-landing status --porcelain
git -C F:\AI_space\devdesk merge-base --is-ancestor feature/M4/0071-brand-readme-landing main
```
Expected: worktree 无输出；`merge-base` 退出码 0。然后 `POST http://127.0.0.1:4317/api/tasks/0071/complete`（Headers 同上，body `{}`），确认返回任务 `status=done` 且 main tracker 被看板更新。保留 feature 分支和 worktree，不删除；不要 push。

- [ ] **Step 5: 记录已知事项**

最终报告列出：commit、实际测试/构建/预览结果、release 当前尚无的状态、License 尚未选择、截图/数据来源、任何未能执行的外部步骤。确认工作树、看板、临时进程收尾。
