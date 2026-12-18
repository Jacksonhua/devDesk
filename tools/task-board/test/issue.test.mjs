import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertValidIssueSet,
  parseIssue,
  renderIssueIndex,
  renderNewIssue,
  taskIdentity,
  withCriterion,
  withStatus,
  WorkflowError,
} from '../issue.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const issuesDir = path.join(root, 'issues');
const read = (filename) => fs.readFileSync(path.join(issuesDir, filename), 'utf8');

function issueSet() {
  return fs.readdirSync(issuesDir)
    .filter((name) => /^\d{4}-.+\.md$/.test(name))
    .map((filename) => parseIssue(read(filename), filename));
}

function miniIssue(overrides = {}) {
  return {
    id: 1,
    slug: 'first',
    filename: '0001-first.md',
    title: 'First',
    milestone: 'M0',
    type: 'AFK',
    label: 'ready-for-agent',
    status: 'open',
    blocked_by: [],
    started_at: null,
    completed_at: null,
    criteria: [{ text: 'works', checked: false }],
    summary: 'Build it.',
    raw: '',
    ...overrides,
  };
}

test('parses real issues without touching their text', () => {
  for (const filename of ['0003-confirm-local-git-project.md', '0015-git-change-evidence-policy.md', '0036-task-board-workflow.md']) {
    const text = read(filename);
    const issue = parseIssue(text, filename);
    assert.equal(issue.filename, filename);
    assert.equal(issue.raw, text);
    assert.ok(issue.criteria.length >= 7);
    assert.ok(issue.summary.length > 20);
    assert.equal(issue.criteria.every((criterion) => criterion.checked === false), true);
  }
});

test('validates the full real issue graph and identifies derived names', () => {
  const issues = issueSet();
  assert.equal(issues.length >= 36, true);
  assert.doesNotThrow(() => assertValidIssueSet(issues));
  const three = issues.find((issue) => issue.id === 3);
  assert.deepEqual(taskIdentity(three), {
    pad: '0003',
    stem: '0003-confirm-local-git-project',
    branch: 'feature/M1/0003-confirm-local-git-project',
    worktreeRelative: '.worktrees/M1/0003-confirm-local-git-project',
  });
});

test('round-trips CRLF and changes only the intended status and checkbox lines', () => {
  const original = read('0003-confirm-local-git-project.md').replace(/\n/g, '\r\n');
  const started = withStatus(original, 'in_progress', new Date('2026-12-19T01:00:00.000Z'));
  assert.equal(started.includes('\r\n'), true);
  assert.equal(/(^|[^\r])\n/.test(started), false);
  assert.match(started, /\r\nstatus: in_progress\r\n/);
  assert.match(started, /\r\nstarted_at: 2026-12-19T01:00:00.000Z\r\n/);
  assert.equal(started.replace('\r\nstatus: in_progress\r\n', '\r\nstatus: open\r\n')
    .replace(/\r\nstarted_at: [^\r]+\r\n/, '\r\n').replace(/\r\n/g, '\n'), read('0003-confirm-local-git-project.md'));
  const checked = withCriterion(started, 2, true);
  assert.equal(checked, started.replace('- [ ] Git 来源的 ProjectPath 是规范化工作树顶层，不是 monorepo 子目录；对同一工作副本重复扫描不新增记录。', '- [x] Git 来源的 ProjectPath 是规范化工作树顶层，不是 monorepo 子目录；对同一工作副本重复扫描不新增记录。'));
  assert.equal(withCriterion(checked, 2, true), checked);
  assert.equal(withCriterion(checked, 2, false), started);
});

test('status is monotonic and timestamps are added by the transition', () => {
  const original = read('0001-desktop-walking-skeleton.md');
  const started = withStatus(original, 'in_progress', new Date('2026-12-19T01:02:03.000Z'));
  const done = withStatus(started, 'done', new Date('2026-12-19T02:03:04.000Z'));
  assert.match(done, /^status: done$/m);
  assert.match(done, /^completed_at: 2026-12-19T02:03:04\.000Z$/m);
  assert.equal(withStatus(done, 'done', new Date('2030-01-01T00:00:00Z')), done);
  assert.throws(() => withStatus(original, 'done'), (error) => error instanceof WorkflowError && error.code === 'INVALID_TRANSITION');
  assert.throws(() => withStatus(started, 'open'), (error) => error.code === 'INVALID_TRANSITION');
  assert.throws(() => withStatus(done, 'in_progress'), (error) => error.code === 'INVALID_TRANSITION');
});

test('criterion changes require in_progress and validate index', () => {
  const original = read('0003-confirm-local-git-project.md');
  assert.throws(() => withCriterion(original, 0, true), (error) => error.code === 'TASK_NOT_IN_PROGRESS');
  const started = withStatus(original, 'in_progress');
  assert.throws(() => withCriterion(started, -1, true), (error) => error.code === 'INVALID_CRITERION');
  assert.throws(() => withCriterion(started, 999, true), (error) => error.code === 'INVALID_CRITERION');
  assert.throws(() => withCriterion(started, 1.5, true), (error) => error.code === 'INVALID_CRITERION');
});

test('new tasks get next id, safe quoted title, matching label and blocker links', () => {
  const issues = [miniIssue({ id: 7, slug: 'alpha', filename: '0007-alpha.md', status: 'done' })];
  const result = renderNewIssue({
    title: 'A "quoted": task',
    slug: 'new-task',
    milestone: 'M2',
    type: 'HITL',
    summary: 'Do the thing.\n\nKeep paragraphs.',
    criteria: ['First criterion', 'Second criterion'],
    blocked_by: [7],
  }, issues);
  assert.equal(result.filename, '0008-new-task.md');
  const parsed = parseIssue(result.text, result.filename);
  assert.equal(parsed.title, 'A "quoted": task');
  assert.equal(parsed.milestone, 'M2');
  assert.equal(parsed.type, 'HITL');
  assert.equal(parsed.label, 'ready-for-human');
  assert.equal(parsed.status, 'open');
  assert.deepEqual(parsed.blocked_by, [7]);
  assert.equal(parsed.criteria.length, 2);
  assert.match(result.text, /\[0007\]\(0007-alpha\.md\)/);
  assert.equal(withStatus(result.text, 'in_progress', new Date('2026-12-19T00:00:00Z')).includes('status: in_progress'), true);
});

test('rejects malformed new-task input without fabricating content', () => {
  const issues = [miniIssue({ slug: 'taken', filename: '0001-taken.md' })];
  const base = { title: 'Valid', slug: 'valid', milestone: 'M1', type: 'AFK', summary: 'Do it', criteria: ['Works'], blocked_by: [] };
  const badCases = [
    [{ ...base, slug: 'Bad Slug' }, 'INVALID_SLUG'],
    [{ ...base, slug: '../escape' }, 'INVALID_SLUG'],
    [{ ...base, slug: 'taken' }, 'DUPLICATE_SLUG'],
    [{ ...base, milestone: 'M9' }, 'INVALID_INPUT'],
    [{ ...base, type: 'OTHER' }, 'INVALID_INPUT'],
    [{ ...base, criteria: [] }, 'INVALID_INPUT'],
    [{ ...base, criteria: ['same', 'same'] }, 'INVALID_INPUT'],
    [{ ...base, blocked_by: [999] }, 'MISSING_BLOCKER'],
    [{ ...base, title: 'line\nbreak' }, 'INVALID_INPUT'],
    [{ ...base, summary: '   ' }, 'INVALID_INPUT'],
  ];
  for (const [input, code] of badCases) {
    assert.throws(() => renderNewIssue(input, issues), (error) => error.code === code, `${JSON.stringify(input)} should be ${code}`);
  }
});

test('issue-set validation catches duplicate ids, missing blockers, self-blockers and cycles', () => {
  assert.throws(() => assertValidIssueSet([miniIssue(), miniIssue()]), (error) => error.code === 'DUPLICATE_ID');
  assert.throws(() => assertValidIssueSet([miniIssue({ blocked_by: [99] })]), (error) => error.code === 'MISSING_BLOCKER');
  assert.throws(() => assertValidIssueSet([miniIssue({ blocked_by: [1] })]), (error) => error.code === 'SELF_BLOCK');
  assert.throws(() => assertValidIssueSet([
    miniIssue({ blocked_by: [2] }),
    miniIssue({ id: 2, slug: 'second', filename: '0002-second.md', blocked_by: [1] }),
  ]), (error) => error.code === 'BLOCKER_CYCLE');
  assert.throws(() => parseIssue(read('0001-desktop-walking-skeleton.md').replace('status: open', 'status: unknown'), '0001-desktop-walking-skeleton.md'), (error) => error.code === 'INVALID_ISSUE');
});

test('index is derived from the issues and includes status and blockers', () => {
  const issues = [
    miniIssue({ slug: 'alpha', filename: '0001-alpha.md', title: 'Pipe | title', status: 'done' }),
    miniIssue({ id: 2, slug: 'beta', filename: '0002-beta.md', title: 'Beta', status: 'in_progress', blocked_by: [1] }),
  ];
  const index = renderIssueIndex(issues);
  assert.match(index, /共 5 个里程碑、2 个任务；已完成 1／进行中 1／待开始 0/);
  assert.match(index, /0001 \| \[Pipe \\\| title\]\(0001-alpha\.md\) \| M0 \| AFK \| done \| 无/);
  assert.match(index, /0002 \| \[Beta\]\(0002-beta\.md\) \| M0 \| AFK \| in_progress \| 0001/);
});
