export const MILESTONES = ['M0', 'M1', 'M2', 'M3', 'M4'];
export const STATUSES = ['open', 'in_progress', 'done'];
export const TYPES = ['AFK', 'HITL'];
export const LABEL_BY_TYPE = { AFK: 'ready-for-agent', HITL: 'ready-for-human' };

const MILESTONE_META = {
  M0: ['可靠桌面地基', '可启动、持久化、可安装的 Windows 桌面壳', '重启仍有数据，有可安装构建，日志不泄密；任务看板工作流可用'],
  M1: ['首个可用纵向切片', 'Project／Git／Task／Activity／Overview 的真实闭环', '不接 Agent／GitHub 也能真实使用；首要交付目标'],
  M2: ['Agent 元数据', 'Codex → OpenCode → Claude Code 逐个接入同一链路', '仅采集来源明确提供的元数据，证据状态与关联可用'],
  M3: ['GitHub 只读', '单 github.com 账号、用户选定仓库的 Repo／PR／Issue', '只读同步、部分覆盖、语义时间、Project 关联、TaskLink'],
  M4: ['V1 加固与验收', '备份、跨来源演练、性能／TTL 校准、人工验收', 'V1 候选版通过人工验收'],
};

export class WorkflowError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'WorkflowError';
    this.code = code;
  }
}

const ID_FILENAME = /^(\d{4})-([a-z0-9]+(?:-[a-z0-9]+)*)\.md$/;
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function eolOf(text) {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

function splitLines(text) {
  return text.split(/\r\n|\n/);
}

function decodeScalar(raw) {
  const value = raw.trim();
  if (value.startsWith('"') && value.endsWith('"')) {
    try {
      return JSON.parse(value);
    } catch {
      throw new WorkflowError('INVALID_FRONTMATTER', '工单头部有无法解析的带引号字符串');
    }
  }
  return value;
}

function parseBlocked(raw) {
  const value = raw.trim();
  if (!value.startsWith('[') || !value.endsWith(']')) {
    throw new WorkflowError('INVALID_FRONTMATTER', 'blocked_by 必须是编号列表');
  }
  const inside = value.slice(1, -1).trim();
  if (!inside) return [];
  const parts = inside.split(',').map((part) => part.trim());
  if (parts.some((part) => !/^\d+$/.test(part))) {
    throw new WorkflowError('INVALID_FRONTMATTER', 'blocked_by 只能包含任务编号');
  }
  const ids = parts.map(Number);
  if (new Set(ids).size !== ids.length) {
    throw new WorkflowError('INVALID_FRONTMATTER', 'blocked_by 不应重复编号');
  }
  return ids;
}

export function parseFrontmatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
  if (!match) throw new WorkflowError('INVALID_ISSUE', '工单缺少 YAML 头部');
  const fields = {};
  for (const line of splitLines(match[1])) {
    if (!line.trim()) continue;
    const kv = /^([a-zA-Z_][a-zA-Z0-9_]*):\s*(.*)$/.exec(line);
    if (!kv) throw new WorkflowError('INVALID_FRONTMATTER', `无法解析工单头字段：${line}`);
    if (Object.hasOwn(fields, kv[1])) {
      throw new WorkflowError('INVALID_FRONTMATTER', `工单头字段重复：${kv[1]}`);
    }
    fields[kv[1]] = kv[1] === 'blocked_by'
      ? parseBlocked(kv[2])
      : decodeScalar(kv[2]);
  }
  return { fields, headerEnd: match[0].length };
}

function sectionRange(lines, heading) {
  const start = lines.findIndex((line) => line.trim() === heading);
  if (start === -1) return null;
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^##\s/.test(lines[index])) {
      end = index;
      break;
    }
  }
  return [start, end];
}

function parseCriteria(lines) {
  const range = sectionRange(lines, '## Acceptance criteria');
  if (!range) throw new WorkflowError('INVALID_ISSUE', '工单缺少 Acceptance criteria 段');
  const criteria = [];
  for (let index = range[0] + 1; index < range[1]; index += 1) {
    const match = /^- \[([ xX])\] (.*)$/.exec(lines[index]);
    if (match) criteria.push({ text: match[2], checked: match[1] !== ' ' });
  }
  return criteria;
}

function getSummary(lines) {
  const range = sectionRange(lines, '## What to build');
  if (!range) throw new WorkflowError('INVALID_ISSUE', '工单缺少 What to build 段');
  return lines.slice(range[0] + 1, range[1]).join('\n').trim();
}

function requireString(fields, key) {
  if (typeof fields[key] !== 'string' || !fields[key].trim()) {
    throw new WorkflowError('INVALID_ISSUE', `工单字段 ${key} 缺失或为空`);
  }
  return fields[key].trim();
}

export function parseIssue(text, filename) {
  const name = ID_FILENAME.exec(filename);
  if (!name) throw new WorkflowError('INVALID_FILENAME', `工单文件名非法：${filename}`);
  const { fields } = parseFrontmatter(text);
  const idText = fields.id;
  if (!/^\d+$/.test(String(idText ?? '')) || Number(idText) < 1) {
    throw new WorkflowError('INVALID_ISSUE', `${filename} 的 id 非法`);
  }
  const id = Number(idText);
  if (name[1] !== String(id).padStart(4, '0')) {
    throw new WorkflowError('INVALID_ISSUE', `${filename} 的 id 与文件名不一致`);
  }
  const title = requireString(fields, 'title');
  const milestone = requireString(fields, 'milestone');
  const type = requireString(fields, 'type');
  const label = requireString(fields, 'label');
  const status = requireString(fields, 'status');
  if (!MILESTONES.includes(milestone)) throw new WorkflowError('INVALID_ISSUE', `${filename} 的里程碑非法`);
  if (!TYPES.includes(type)) throw new WorkflowError('INVALID_ISSUE', `${filename} 的类型非法`);
  if (label !== LABEL_BY_TYPE[type]) throw new WorkflowError('INVALID_ISSUE', `${filename} 的类型标签不匹配`);
  if (!STATUSES.includes(status)) throw new WorkflowError('INVALID_ISSUE', `${filename} 的状态非法`);
  if (!Array.isArray(fields.blocked_by)) throw new WorkflowError('INVALID_ISSUE', `${filename} 缺少 blocked_by 列表`);
  const lines = splitLines(text);
  return {
    id,
    slug: name[2],
    filename,
    title,
    milestone,
    type,
    label,
    status,
    blocked_by: [...fields.blocked_by],
    started_at: typeof fields.started_at === 'string' && fields.started_at ? fields.started_at : null,
    completed_at: typeof fields.completed_at === 'string' && fields.completed_at ? fields.completed_at : null,
    criteria: parseCriteria(lines),
    summary: getSummary(lines),
    raw: text,
  };
}

export function assertValidIssueSet(issues) {
  const ids = new Map();
  for (const issue of issues) {
    if (ids.has(issue.id)) throw new WorkflowError('DUPLICATE_ID', `工单编号重复：${issue.id}`);
    ids.set(issue.id, issue);
  }
  for (const issue of issues) {
    for (const blocker of issue.blocked_by) {
      if (blocker === issue.id) throw new WorkflowError('SELF_BLOCK', `${issue.id} 不能阻塞自己`);
      if (!ids.has(blocker)) throw new WorkflowError('MISSING_BLOCKER', `${issue.id} 的阻塞任务 ${blocker} 不存在`);
    }
  }
  const visiting = new Set();
  const visited = new Set();
  const visit = (issue) => {
    if (visiting.has(issue.id)) throw new WorkflowError('BLOCKER_CYCLE', '工单阻塞关系存在环');
    if (visited.has(issue.id)) return;
    visiting.add(issue.id);
    for (const blocker of issue.blocked_by) visit(ids.get(blocker));
    visiting.delete(issue.id);
    visited.add(issue.id);
  };
  for (const issue of issues) visit(issue);
}

export function withFrontmatter(text, updates) {
  const eol = eolOf(text);
  const { fields, headerEnd } = parseFrontmatter(text);
  const headerBlock = text.slice(0, headerEnd);
  const headerLines = headerBlock.split(/\r\n|\n/);
  const start = 1;
  let end = headerLines.length - 2;
  const lines = headerLines.slice(start, end);
  for (const [key, value] of Object.entries(updates)) {
    if (!Object.hasOwn(fields, key)) lines.push(`${key}: ${value}`);
    else {
      const at = lines.findIndex((line) => line.startsWith(`${key}:`));
      lines[at] = `${key}: ${value}`;
    }
  }
  const prefix = `---${eol}${lines.join(eol)}${eol}---${eol}`;
  return prefix + text.slice(headerEnd);
}

export function withStatus(text, nextStatus, now = new Date()) {
  const current = parseFrontmatter(text).fields.status;
  if (current === nextStatus) return text;
  const allowed = { open: ['in_progress'], in_progress: ['done'] };
  if (!(allowed[current] ?? []).includes(nextStatus)) {
    throw new WorkflowError('INVALID_TRANSITION', `不允许从 ${current} 变为 ${nextStatus}`);
  }
  if (nextStatus === 'in_progress') {
    return withFrontmatter(text, { status: 'in_progress', started_at: now.toISOString() });
  }
  return withFrontmatter(text, { status: 'done', completed_at: now.toISOString() });
}

export function withCriterion(text, index, checked) {
  if (!Number.isInteger(index) || index < 0) {
    throw new WorkflowError('INVALID_CRITERION', '验收项序号非法');
  }
  const current = parseFrontmatter(text).fields.status;
  if (current !== 'in_progress') {
    throw new WorkflowError('TASK_NOT_IN_PROGRESS', '只有进行中的任务可以修改验收项');
  }
  const eol = eolOf(text);
  const lines = splitLines(text);
  const range = sectionRange(lines, '## Acceptance criteria');
  if (!range) throw new WorkflowError('INVALID_ISSUE', '工单缺少 Acceptance criteria 段');
  const indices = [];
  for (let line = range[0] + 1; line < range[1]; line += 1) {
    if (/^- \[[ xX]\] /.test(lines[line])) indices.push(line);
  }
  if (index >= indices.length) throw new WorkflowError('INVALID_CRITERION', '验收项序号超出范围');
  const at = indices[index];
  const match = /^- \[([ xX])\] (.*)$/.exec(lines[at]);
  const wasChecked = match[1] !== ' ';
  if (wasChecked === Boolean(checked)) return text;
  lines[at] = `- [${checked ? 'x' : ' '}] ${match[2]}`;
  return lines.join(eol);
}

function cleanInline(value, label, max = 200) {
  if (typeof value !== 'string') throw new WorkflowError('INVALID_INPUT', `${label}必须是文本`);
  const valueText = value.trim();
  if (!valueText) throw new WorkflowError('INVALID_INPUT', `${label}不能为空`);
  if (valueText.length > max) throw new WorkflowError('INVALID_INPUT', `${label}过长`);
  if (/[\r\n]/.test(valueText)) throw new WorkflowError('INVALID_INPUT', `${label}不能包含换行`);
  return valueText;
}

function normalizeInput(input, issues) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new WorkflowError('INVALID_INPUT', '新任务数据必须是对象');
  }
  const title = cleanInline(input.title, '标题', 160);
  const slug = cleanInline(input.slug, 'slug', 60);
  if (!SLUG_PATTERN.test(slug)) {
    throw new WorkflowError('INVALID_SLUG', 'slug 只能使用小写英文字母、数字和单个连字符');
  }
  if (!MILESTONES.includes(input.milestone)) throw new WorkflowError('INVALID_INPUT', '里程碑只能是 M0–M4');
  if (!TYPES.includes(input.type)) throw new WorkflowError('INVALID_INPUT', '类型只能是 AFK 或 HITL');
  if (typeof input.summary !== 'string' || !input.summary.trim()) {
    throw new WorkflowError('INVALID_INPUT', '必须填写 What to build');
  }
  const summary = input.summary.trim();
  if (summary.length > 12000) throw new WorkflowError('INVALID_INPUT', 'What to build 过长');
  if (!Array.isArray(input.criteria) || input.criteria.length < 1) {
    throw new WorkflowError('INVALID_INPUT', '至少需要一条验收条件');
  }
  if (input.criteria.length > 50) throw new WorkflowError('INVALID_INPUT', '验收条件不能超过 50 条');
  const criteria = input.criteria.map((line, index) => cleanInline(String(line).replace(/^\s*-\s*\[[ xX]\]\s*/, ''), `验收条件 ${index + 1}`, 600));
  if (new Set(criteria).size !== criteria.length) throw new WorkflowError('INVALID_INPUT', '验收条件不能重复');
  const blockersRaw = input.blocked_by ?? [];
  if (!Array.isArray(blockersRaw)) throw new WorkflowError('INVALID_INPUT', '阻塞任务必须是列表');
  const blocked = blockersRaw.map(Number);
  if (blocked.some((id) => !Number.isInteger(id) || id < 1)) throw new WorkflowError('INVALID_INPUT', '阻塞任务编号非法');
  if (new Set(blocked).size !== blocked.length) throw new WorkflowError('INVALID_INPUT', '阻塞任务重复');
  const known = new Set(issues.map((issue) => issue.id));
  if (blocked.some((id) => !known.has(id))) throw new WorkflowError('MISSING_BLOCKER', '阻塞任务不存在');
  if (issues.some((issue) => issue.slug === slug)) throw new WorkflowError('DUPLICATE_SLUG', 'slug 已被其他工单占用');
  return { title, slug, milestone: input.milestone, type: input.type, summary, criteria, blocked_by: blocked.sort((a, b) => a - b) };
}

export function renderNewIssue(input, issues) {
  const value = normalizeInput(input, issues);
  const id = Math.max(0, ...issues.map((issue) => issue.id)) + 1;
  const pad = String(id).padStart(4, '0');
  const filename = `${pad}-${value.slug}.md`;
  const lines = [
    '---',
    `id: ${id}`,
    `title: ${JSON.stringify(value.title)}`,
    `milestone: ${value.milestone}`,
    `type: ${value.type}`,
    `label: ${LABEL_BY_TYPE[value.type]}`,
    'status: open',
    `blocked_by: [${value.blocked_by.join(', ')}]`,
    '---',
    '',
    `# ${pad} — ${value.title}`,
    '',
    '## What to build',
    '',
    value.summary,
    '',
    '## Acceptance criteria',
    '',
    ...value.criteria.map((criterion) => `- [ ] ${criterion}`),
    '',
    '## Blocked by',
    '',
  ];
  if (value.blocked_by.length === 0) lines.push('None - can start immediately.');
  else {
    for (const blockerId of value.blocked_by) {
      const blocker = issues.find((issue) => issue.id === blockerId);
      lines.push(`- [${String(blocker.id).padStart(4, '0')}](${blocker.filename})`);
    }
  }
  lines.push('');
  return { filename, text: lines.join('\n') };
}

function mdCell(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ');
}

export function renderIssueIndex(issues) {
  const sorted = [...issues].sort((a, b) => a.id - b.id);
  const total = sorted.length;
  const completed = sorted.filter((issue) => issue.status === 'done').length;
  const inProgress = sorted.filter((issue) => issue.status === 'in_progress').length;
  const lines = [
    '# DevDesk V1 本地工单',
    '',
    `本文件由任务看板从 issues/*.md 生成。共 5 个里程碑、${total} 个任务；已完成 ${completed}／进行中 ${inProgress}／待开始 ${total - completed - inProgress}。初始 V1 范围为 35 项，0036 是本地任务看板工作流。状态由 pnpm board／pnpm board:build 维护，不要手工改这张表。`,
    '',
    '范围以 [V1 基线决定](../DevDesk_Documentation/README.md) 为准，术语以 [GLOSSARY](../GLOSSARY.md) 为准，阶段目标以 [开发计划](../DevDesk_Documentation/development/DEVELOPMENT_PLAN.md) 为准。',
    '',
    '## 标签与约定',
    '',
    '- `AFK` / `ready-for-agent`：产品决定已足够，可被实现者领取；仍须等 `blocked_by` 全部 done。',
    '- `HITL` / `ready-for-human`：需要人做产品决定、外部操作或人工验收。',
    '- 状态单调：`open` → `in_progress` → `done`；只有进行中可勾选验收项。',
    '- 每个新会话在独立 worktree 中工作；分支为 `feature/<里程碑>/<编号>-<slug>`，目录为 `.worktrees/<里程碑>/<编号>-<slug>`。',
    '- main 独占 tracker 写入；完成后请按 `docs/workflows/task-board.md` 合入 main。',
    '',
    '## 里程碑',
    '',
    '| 里程碑 | 目标 | 工单 | 完成标志 |',
    '|---|---|---|---|',
  ];
  for (const milestone of MILESTONES) {
    const [name, goal, outcome] = MILESTONE_META[milestone];
    const subset = sorted.filter((issue) => issue.milestone === milestone);
    const idText = subset.map((issue) => `[${String(issue.id).padStart(4, '0')}](${issue.filename})`).join(', ') || '—';
    lines.push(`| ${milestone} — ${name} | ${goal} | ${idText} | ${outcome} |`);
  }
  lines.push(
    '',
    '## 工单总表',
    '',
    '| # | 工单 | 里程碑 | 类型 | 状态 | Blocked by |',
    '|---|---|---|---|---|---|',
  );
  for (const issue of sorted) {
    const id = String(issue.id).padStart(4, '0');
    const blockers = issue.blocked_by.length ? issue.blocked_by.map((value) => String(value).padStart(4, '0')).join(', ') : '无';
    lines.push(`| ${id} | [${mdCell(issue.title)}](${issue.filename}) | ${issue.milestone} | ${issue.type} | ${issue.status} | ${blockers} |`);
  }
  lines.push(
    '',
    '## 不在工单中',
    '',
    'DSH、GitHub Review 状态／请求、远端 Branch 快照、Notifications、系统推送、自动保留期清理、物理清空历史不属于当前 V1。未验证的 DSH 只保留候选插槽，不是可领取的实现任务。',
    '',
  );
  return lines.join('\n');
}

export function taskIdentity(issue) {
  const pad = String(issue.id).padStart(4, '0');
  const stem = `${pad}-${issue.slug}`;
  return {
    pad,
    stem,
    branch: `feature/${issue.milestone}/${stem}`,
    worktreeRelative: `.worktrees/${issue.milestone}/${stem}`,
  };
}
