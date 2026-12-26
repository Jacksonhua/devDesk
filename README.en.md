<div align="center">
  <a href="README.md">简体中文</a> · <strong>English</strong>
</div>

<h1 align="center">
  <img src="docs/assets/readme/hero.en.png" alt="DevDesk — Your projects, tasks, and development activity — in one desktop workspace." width="100%">
</h1>

<p align="center">
  <img alt="V1 · Windows 10/11" src="https://img.shields.io/badge/V1-Windows%2010%2F11-5967c4?style=flat-square&amp;labelColor=161a20">
  <img alt="Local SQLite" src="https://img.shields.io/badge/storage-Local%20SQLite-2a3038?style=flat-square&amp;labelColor=161a20">
  <img alt="External sources read-only" src="https://img.shields.io/badge/external%20sources-read--only-2a3038?style=flat-square&amp;labelColor=161a20">
  <a href="https://github.com/Jacksonhua/devDesk"><img alt="GitHub Stars" src="https://img.shields.io/github/stars/Jacksonhua/devDesk?style=flat-square&amp;label=Stars&amp;labelColor=161a20&amp;color=5967c4"></a>
  <a href="https://github.com/Jacksonhua/devDesk"><img alt="GitHub Forks" src="https://img.shields.io/github/forks/Jacksonhua/devDesk?style=flat-square&amp;label=Forks&amp;labelColor=161a20&amp;color=5967c4"></a>
</p>

<p align="center">
  <a href="https://github.com/Jacksonhua/devDesk/releases/latest"><strong>Download latest</strong></a>
  &nbsp;·&nbsp; <a href="#quick-start">Get started</a>
  &nbsp;·&nbsp; <a href="#preview">Interface preview</a>
  &nbsp;·&nbsp; <a href="#features">Features</a>
  &nbsp;·&nbsp; <a href="https://github.com/Jacksonhua/devDesk/releases">Changelog</a>
</p>

<a id="preview" name="preview"></a>

## Interface preview

<img src="docs/assets/readme/overview-graphite.png" alt="DevDesk Overview: a project-first workspace with recently active projects, today's tasks, recent activity, and items that need attention." width="100%">

<div align="center"><sub><strong>Overview</strong> — See what needs your attention first, then what is on deck for today.</sub></div>

DevDesk is a local-first personal developer workspace for Windows. It does not replace your IDE, terminal, Git client, or AI coding agent. It brings together local projects and Git, your own tasks, verified AI coding session metadata, and the GitHub repositories you choose to sync — so what is moving, what needs attention, and what to do next are visible in one place.

### Projects · Projects, branches, and working trees

<img src="docs/assets/readme/projects-graphite.png" alt="DevDesk Projects: project cards showing local branches, working tree status, and linked GitHub repositories." width="100%">

<div align="center"><sub><strong>Projects</strong> — Local Git stays read-only; every Project, path, and repository link is confirmed by you.</sub></div>

### Tasks · A six-column kanban for your own work

<img src="docs/assets/readme/tasks-graphite.png" alt="DevDesk Tasks: a six-column personal kanban with task cards, projects, priority, and due dates." width="100%">

<div align="center"><sub><strong>Tasks</strong> — From Backlog to Done, priority, due date, and task details live on the same board.</sub></div>

### Activity · Evidence first, then the timeline

<img src="docs/assets/readme/activity-graphite.png" alt="DevDesk Activity: a cross-source timeline grouped by date, showing occurred time, collected time, and project attribution." width="100%">

<div align="center"><sub><strong>Activity</strong> — Occurred time and collected time are shown separately; unknown times, historical backfill, and detected-only changes are labelled.</sub></div>

### Agents · Session metadata, never the conversation

<img src="docs/assets/readme/agents-graphite.png" alt="DevDesk Agents: read-only source health, sync results, and session metadata for Codex and other verified AI coding tools." width="100%">

<div align="center"><sub><strong>Agents</strong> — Read-only session metadata from Codex, OpenCode, Claude Code, and DeepSeek Harness. Conversation content and tool output are not stored.</sub></div>

### GitHub · Read-only, and only the repositories you choose

<img src="docs/assets/readme/github-graphite.png" alt="DevDesk GitHub Pull Requests: a read-only view of synced pull requests, sync coverage, and local snapshot status." width="100%">

<div align="center"><sub><strong>GitHub</strong> — One GitHub App connection, only the repositories you explicitly select, and read-only access to PR, Issue, and change details.</sub></div>

<a id="features" name="features"></a>

## Features

| Module | What you can see |
| --- | --- |
| **Overview** | Recently active projects, today's tasks, recent activity, items that need attention, and source status — see what needs you first. |
| **Projects** | Read-only branches, working trees, latest commits, and remotes; confirm paths and repository links; archive, restore, and merge or split non-destructively. |
| **Tasks** | Six-column personal kanban with create, edit, drag between statuses, priority, local calendar due dates, search/filter, details drawer, soft delete and restore, and TaskLinks to Agent sessions, GitHub PRs, and Issues. |
| **Activity** | A cross-source timeline for Tasks, Git, GitHub, and Agents; occurred time and collected time are separate, with unknown times, historical backfill, and detected-only changes clearly marked. |
| **Agents** | Read-only metadata for Codex, OpenCode, Claude Code, and DeepSeek Harness (DSH) sessions, with compatibility checked against the detected version. |
| **GitHub** | One `github.com` account connected through GitHub App device flow; sync only the repositories you explicitly select and browse PR, Issue, and detail data read-only. |
| **Settings** | Database health, source status, and sync diagnostics; enable or disable sources and refresh manually; manual backup, integrity check, and confirmed restore. |

### Project-first

DevDesk organises work around Projects instead of mixing paths, repositories, and tasks into one pile. Discovery only proposes candidates. You decide what to confirm, how paths belong, and when to merge or split.

### Evidence-backed

The timeline only records occurrences or changes that a source can prove. Unknown occurrence times stay unknown, while historical backfill, detected-only changes, and source state keep their evidence semantics.

### Local-first

Your data lives in local SQLite. There is no DevDesk cloud account, cloud sync, analytics, telemetry, or auto-update. Needs Attention is a passive, explainable set of items — not a notification system.

<a id="quick-start" name="quick-start"></a>

## Getting started

Download the latest Windows x64 installer (NSIS) and `SHA256SUMS.txt` from the [Latest Release](https://github.com/Jacksonhua/devDesk/releases/latest). Check the download with `Get-FileHash <installer> -Algorithm SHA256` against the checksum file. If no Release has been published yet, you can run or build from source using the steps below.

**Prerequisites:** Windows 10/11, WebView2 Runtime, Rust stable (MSVC toolchain), Visual Studio Build Tools (C++), Node.js 24+, and pnpm.

### Run from source

```powershell
pnpm --dir apps/desktop install --frozen-lockfile
pnpm desktop:dev
```

### Build the Windows installer

```powershell
pnpm desktop:build
pnpm desktop:verify:bundle
```

`pnpm desktop:build` runs the TypeScript check, Vite production build, and Cargo release build, then produces the NSIS installer. `pnpm desktop:test` runs the frontend and Rust tests. By default the output is under `apps/desktop/src-tauri/target/release/bundle/nsis/` (under the matching `release/` directory when `CARGO_TARGET_DIR` is set). The installer is per-user and unsigned, so Windows SmartScreen may warn about an unknown publisher. Verify the SHA-256 you built and use only trusted artifacts.

See the [desktop application guide](apps/desktop/README.md) for dependencies, build caches, install/uninstall, logs, and recovery.

## Local-first & read-only by design

### Your data stays on your machine

- Data is stored by default in local SQLite at `%APPDATA%\com.devdesk.desktop\data\devdesk.db` (WAL/SHM live beside it). Logs are written to `%LOCALAPPDATA%\com.devdesk.desktop\logs\devdesk.log` after redaction.
- There is no DevDesk cloud account, cloud sync, analytics, telemetry, or auto-update. DevDesk only accesses GitHub's read-only API when you connect or sync GitHub; GitHub App tokens live in the operating system credential store.
- A Settings backup is a SQLite-consistent snapshot that includes committed WAL content. A backup can only be restored after it is completely written and verified. Restore asks for confirmation and keeps the original database on failure. Backups are never uploaded and old backups are not deleted automatically.
- Archiving a Project and deleting a Task are recoverable internal operations. V1 has no physical history purge or automatic retention cleanup.

### DevDesk does not act on external systems

- **Semantic read-only.** It never modifies source, staged content, Git refs/branches/remotes, or working trees, and never runs commit, push, merge, or rebase.
- **GitHub read-only.** It does not call GitHub write APIs or create, comment on, close, or merge Issues/PRs. Sync scope contains only the repositories you choose.
- **Agent metadata only.** It does not store or display conversation content or tool output, generate summaries, or infer titles from content. It never starts, controls, or orchestrates agents.
- **No automatic state linkage.** Completing an Agent session or merging a PR never completes a Task automatically. You keep control of task state.
- **No built-in generative AI workflow.** V1 does not provide AI summaries, AI chat, automatic planning, or automatic task execution.
- **Passive attention, not notifications.** Needs Attention only shows deterministic items with a source, reason, and time. V1 has no system notifications, push, or rules engine.

<a id="tech" name="tech"></a>

## Technical notes

- **Stack:** Tauri 2 · React · TypeScript · Rust · SQLite/SQLx.
- **Platform:** Windows 10/11 first, currently single-user and single-machine.
- **Themes:** Graphite Ledger (dark, default) and Daylight Paper (light).
- **External systems:** Semantically read-only; each source reports health, sync result, and data freshness independently.

### Further reading

- [Desktop application guide](apps/desktop/README.md): development commands, installer, data locations, diagnostics, and recovery.
- [Product requirements](DevDesk_Documentation/product/PRD.md): positioning, scope, and behaviour boundaries.
- [Architecture](DevDesk_Documentation/architecture/ARCHITECTURE.md) and [data model](DevDesk_Documentation/architecture/DATA_MODEL.md)
- [Glossary](GLOSSARY.md)
- [Release workflow](docs/workflows/release.md): version fields, tags, automated builds, Release assets, and retry handling.
- [Internal documentation index](docs/README.md): design iterations, decision records, and development workflows for contributors and maintainers.

---

<div align="center">
  <a href="README.md">简体中文</a> · <strong>English</strong>
</div>

<div align="center"><sub>DevDesk is Windows-first, currently single-user and single-machine.</sub></div>
