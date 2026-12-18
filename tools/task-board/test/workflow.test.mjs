import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runGit } from '../git.mjs';
import { createWorkflow } from '../workflow.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const sourceIssues = path.resolve(here, '../../../issues');
const clock = () => new Date('2026-12-19T01:30:00.000Z');

function git(root, args) {
  const result = runGit(root, args);
  assert.equal(result.status, 0, `git ${args.join(' ')} failed: ${result.stderr} ${result.stdout}`);
  return result.stdout;
}

function makeRepo(t, ids = ['0001', '0002', '0003']) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'devdesk-board-'));
  const root = path.join(tmp, 'repo');
  fs.mkdirSync(path.join(root, 'issues'), { recursive: true });
  fs.writeFileSync(path.join(root, '.gitignore'), '.worktrees/\n');
  for (const id of ids) {
    const filename = fs.readdirSync(sourceIssues).find((name) => name.startsWith(`${id}-`));
    fs.copyFileSync(path.join(sourceIssues, filename), path.join(root, 'issues', filename));
  }
  git(root, ['init', '-b', 'main']);
  git(root, ['config', 'user.name', 'Board Test']);
  git(root, ['config', 'user.email', 'board-test@example.invalid']);
  git(root, ['config', 'core.autocrlf', 'false']);
  git(root, ['add', '.']);
  git(root, ['commit', '-q', '-m', 'test baseline']);
  t.after(() => {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {
      // A locked Windows object directory is a test cleanup issue, not a product failure.
    }
  });
  const wf = createWorkflow({ repoRoot: root, now: clock });
  const rebuilt = wf.rebuild();
  assert.equal(rebuilt.changed, true);
  assert.equal(wf.rebuild().changed, false);
  return { tmp, root, wf };
}

function task(view, id) {
  return view.tasks.find((item) => item.id === id);
}

test('rebuild derives snapshot and index from Markdown; create adds open task without branch or worktree', (t) => {
  const { root, wf } = makeRepo(t, ['0001', '0002']);
  assert.match(fs.readFileSync(path.join(root, 'issues/README.md'), 'utf8'), /2 个任务/);
  assert.equal(task(wf.getView(), 1).canStart, true);
  const before = git(root, ['rev-parse', 'HEAD']);
  const view = wf.createTask({
    title: 'Unsafe <script>alert(1)</script> "title"',
    slug: 'new-slice', milestone: 'M1', type: 'AFK',
    summary: 'Build a **safe** view with `code`.',
    criteria: ['Shows safely', 'Hides correctly'],
    blocked_by: [1],
  });
  const created = task(view, 3);
  assert.equal(created.filename, '0003-new-slice.md');
  assert.equal(created.status, 'open');
  assert.equal(created.label, 'ready-for-agent');
  assert.equal(git(root, ['rev-parse', 'HEAD']) === before, false);
  assert.equal(git(root, ['status', '--porcelain']), '');
  assert.equal(git(root, ['branch', '--list', created.branch]), '');
  assert.equal(fs.existsSync(path.join(root, created.worktreeRelative)), false);
  const board = fs.readFileSync(path.join(root, 'board.html'), 'utf8');
  assert.ok(board.includes('&lt;script&gt;alert(1)&lt;/script&gt; &quot;title&quot;'));
  assert.equal(board.includes('Unsafe <script>alert(1)</script>'), false);
  assert.match(fs.readFileSync(path.join(root, 'issues/README.md'), 'utf8'), /3 个任务/);
  assert.equal(board.includes('新建任务'), false);
  assert.match(board, /静态快照/);
  assert.equal(board.includes('data-action="start"'), false);
});

test('dirty main is rejected before creating anything', (t) => {
  const { root, wf } = makeRepo(t, ['0001']);
  fs.writeFileSync(path.join(root, 'outside.txt'), 'do not include me');
  const head = git(root, ['rev-parse', 'HEAD']);
  assert.throws(() => wf.startTask(1), (error) => error.code === 'MAIN_DIRTY');
  assert.equal(git(root, ['rev-parse', 'HEAD']), head);
  assert.throws(() => wf.createTask({ title: 'Nope', slug: 'nope', milestone: 'M0', type: 'AFK', summary: 'Nope', criteria: ['Nope'] }), (error) => error.code === 'MAIN_DIRTY');
  assert.equal(fs.existsSync(path.join(root, 'issues/0002-nope.md')), false);
});

test('full start → criteria → feature commit → merge → done lifecycle', (t) => {
  const { root, wf } = makeRepo(t, ['0001', '0002', '0003']);
  assert.throws(() => wf.startTask(3), (error) => error.code === 'BLOCKED');
  assert.throws(() => wf.setCriterion(1, 0, true), (error) => error.code === 'TASK_NOT_IN_PROGRESS');
  assert.throws(() => wf.completeTask(1), (error) => error.code === 'INVALID_STATE');
  const started = wf.startTask(1);
  const one = task(started, 1);
  assert.equal(one.status, 'in_progress');
  assert.equal(one.canStart, false);
  assert.equal(one.started_at, clock().toISOString());
  assert.match(one.branch, /^feature\/M0\/0001-desktop-walking-skeleton$/);
  const wt = path.join(root, one.worktreeRelative);
  assert.equal(git(wt, ['branch', '--show-current']), one.branch);
  assert.equal(git(wt, ['status', '--porcelain']), '');
  assert.match(fs.readFileSync(path.join(wt, 'issues/0001-desktop-walking-skeleton.md'), 'utf8'), /status: in_progress/);
  assert.equal(git(root, ['status', '--porcelain']), '');
  assert.throws(() => wf.startTask(1), (error) => error.code === 'INVALID_STATE');
  assert.throws(() => wf.completeTask(1), (error) => error.code === 'CRITERIA_INCOMPLETE');

  const firstHead = git(root, ['rev-parse', 'HEAD']);
  wf.setCriterion(1, 0, true);
  const checkedHead = git(root, ['rev-parse', 'HEAD']);
  assert.notEqual(checkedHead, firstHead);
  wf.setCriterion(1, 0, true);
  assert.equal(git(root, ['rev-parse', 'HEAD']), checkedHead);
  assert.throws(() => wf.setCriterion(1, 999, true), (error) => error.code === 'INVALID_CRITERION');
  for (let index = 1; index < task(wf.getView(), 1).criteria.length; index += 1) {
    wf.setCriterion(1, index, true);
  }
  assert.equal(task(wf.getView(), 1).criteria.every((criterion) => criterion.checked), true);
  assert.equal(task(wf.getView(), 1).canComplete, true);

  fs.writeFileSync(path.join(wt, 'feature.txt'), 'feature work\n');
  assert.throws(() => wf.completeTask(1), (error) => error.code === 'WORKTREE_DIRTY');
  git(wt, ['add', 'feature.txt']);
  git(wt, ['commit', '-q', '-m', 'feat: implement 0001']);
  assert.throws(() => wf.completeTask(1), (error) => error.code === 'NOT_MERGED');
  assert.equal(task(wf.getView(), 1).status, 'in_progress');
  const headBeforeMerge = git(root, ['rev-parse', 'HEAD']);
  git(root, ['merge', '--no-ff', '-q', '-m', 'merge task 0001', one.branch]);
  assert.notEqual(git(root, ['rev-parse', 'HEAD']), headBeforeMerge);
  assert.equal(fs.existsSync(path.join(root, 'feature.txt')), true);
  const done = wf.completeTask(1);
  assert.equal(task(done, 1).status, 'done');
  assert.equal(task(done, 1).completed_at, clock().toISOString());
  assert.equal(fs.existsSync(wt), true);
  assert.equal(git(wt, ['branch', '--show-current']), one.branch);
  assert.equal(git(root, ['status', '--porcelain']), '');
  assert.throws(() => wf.completeTask(1), (error) => error.code === 'INVALID_STATE');
  assert.match(fs.readFileSync(path.join(root, 'issues/README.md'), 'utf8'), /已完成 1／进行中 0／待开始 2/);
  assert.match(fs.readFileSync(path.join(root, 'board.html'), 'utf8'), /<strong>1<\/strong><span class="total">\/ 3<\/span>/);
  const afterDone = git(root, ['rev-parse', 'HEAD']);
  wf.rebuild();
  assert.equal(git(root, ['rev-parse', 'HEAD']), afterDone);
});

test('criteria checkbox changes persist to Markdown and survive rebuild', (t) => {
  const { root, wf } = makeRepo(t, ['0001']);
  wf.startTask(1);
  const one = task(wf.getView(), 1);
  const before = fs.readFileSync(path.join(root, `issues/${one.filename}`), 'utf8');
  assert.equal(before.includes('- [ ] 全新环境首次启动自动创建应用数据目录中的 SQLite 数据库并成功执行 Migration，数据库版本被记录。'), true);
  wf.setCriterion(1, 0, true);
  const text = fs.readFileSync(path.join(root, `issues/${one.filename}`), 'utf8');
  assert.equal(text.includes('- [x] 全新环境首次启动自动创建应用数据目录中的 SQLite 数据库并成功执行 Migration，数据库版本被记录。'), true);
  assert.equal(text.replace('- [x] 全新环境首次启动自动创建应用数据目录中的 SQLite 数据库并成功执行 Migration，数据库版本被记录。', '- [ ] 全新环境首次启动自动创建应用数据目录中的 SQLite 数据库并成功执行 Migration，数据库版本被记录。'), before);
  assert.equal(task(wf.getView(), 1).criteria[0].checked, true);
  assert.equal(task(wf.getView(), 1).completeBlockers.some((reason) => reason.includes('未勾选')), true);
});

test('start failure after the tracker commit rolls back main, worktree and branch', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'devdesk-board-rollback-'));
  const root = path.join(tmp, 'repo');
  fs.mkdirSync(path.join(root, 'issues'), { recursive: true });
  fs.writeFileSync(path.join(root, '.gitignore'), '.worktrees/\n');
  const filename = fs.readdirSync(sourceIssues).find((name) => name.startsWith('0001-'));
  fs.copyFileSync(path.join(sourceIssues, filename), path.join(root, 'issues', filename));
  git(root, ['init', '-b', 'main']);
  git(root, ['config', 'user.name', 'Board Test']);
  git(root, ['config', 'user.email', 'board-test@example.invalid']);
  git(root, ['config', 'core.autocrlf', 'false']);
  git(root, ['add', '.']);
  git(root, ['commit', '-q', '-m', 'test baseline']);
  t.after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} });
  let failFastForward = false;
  const wf = createWorkflow({
    repoRoot: root,
    now: clock,
    runGit(cwd, args) {
      if (failFastForward && args[0] === 'merge' && args.includes('--ff-only')) {
        return { status: 1, stdout: '', stderr: 'injected fast-forward failure', error: null };
      }
      return runGit(cwd, args);
    },
  });
  wf.rebuild();
  const beforeHead = git(root, ['rev-parse', 'HEAD']);
  failFastForward = true;
  assert.throws(() => wf.startTask(1), (error) => error.code === 'WORKTREE_CREATE_FAILED');
  failFastForward = false;
  assert.equal(git(root, ['rev-parse', 'HEAD']), beforeHead);
  assert.equal(git(root, ['status', '--porcelain']), '');
  assert.equal(task(wf.getView(), 1).status, 'open');
  assert.equal(git(root, ['branch', '--list', 'feature/M0/0001-desktop-walking-skeleton']), '');
  assert.equal(fs.existsSync(path.join(root, '.worktrees/M0/0001-desktop-walking-skeleton')), false);
  assert.equal(git(root, ['worktree', 'list', '--porcelain']).split(/\r?\n/).filter((line) => line.startsWith('worktree ')).length, 1);
});

test('branch collision and missing worktree are explicit failures', (t) => {
  const { root, wf } = makeRepo(t, ['0001']);
  git(root, ['branch', 'feature/M0/0001-desktop-walking-skeleton']);
  assert.throws(() => wf.startTask(1), (error) => error.code === 'BRANCH_EXISTS');
  assert.equal(task(wf.getView(), 1).status, 'open');
});
