import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runGit } from '../git.mjs';
import { createWorkflow } from '../workflow.mjs';
import { startServer } from '../server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const sourceIssues = path.resolve(here, '../../../issues');

function git(root, args) {
  const result = runGit(root, args);
  assert.equal(result.status, 0, `git ${args.join(' ')} failed: ${result.stderr} ${result.stdout}`);
  return result.stdout;
}

test('loopback board API: new, start, criteria, errors and complete all write through', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'devdesk-board-server-'));
  const root = path.join(tmp, 'repo');
  fs.mkdirSync(path.join(root, 'issues'), { recursive: true });
  fs.writeFileSync(path.join(root, '.gitignore'), '.worktrees/\n');
  for (const id of ['0001', '0002', '0003']) {
    const filename = fs.readdirSync(sourceIssues).find((name) => name.startsWith(`${id}-`));
    fs.copyFileSync(path.join(sourceIssues, filename), path.join(root, 'issues', filename));
  }
  git(root, ['init', '-b', 'main']);
  git(root, ['config', 'user.name', 'Board Server Test']);
  git(root, ['config', 'user.email', 'board-server@example.invalid']);
  git(root, ['config', 'core.autocrlf', 'false']);
  git(root, ['add', '.']);
  git(root, ['commit', '-q', '-m', 'test baseline']);
  const clock = () => new Date('2026-12-19T02:30:00.000Z');
  const wf = createWorkflow({ repoRoot: root, now: clock });
  wf.rebuild();
  const srv = await startServer({ repoRoot: root, port: 0, quiet: true });
  t.after(async () => {
    await srv.close();
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  });
  const base = srv.url;
  assert.match(base, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  const headers = { 'Content-Type': 'application/json', 'X-DevDesk-Board': '1' };
  const post = (route, body = {}, requestHeaders = headers) => fetch(base.slice(0, -1) + route, {
    method: 'POST', headers: requestHeaders, body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  const json = async (response) => ({ status: response.status, payload: await response.json() });

  const page = await fetch(base);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /^text\/html/);
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
  assert.match(page.headers.get('content-security-policy'), /connect-src 'self'/);
  const html = await page.text();
  assert.match(html, /data-live="true"/);
  assert.match(html, /id="open-new-task"/);
  assert.match(html, /data-action="start"/);
  assert.equal(html.includes('https://'), false);

  assert.equal((await fetch(base + 'api/tasks/0001/start')).status, 404);
  assert.equal((await post('/api/tasks/0001/start', {}, { 'Content-Type': 'application/json' })).status, 403);
  assert.equal((await post('/api/tasks/0001/start', {}, { ...headers, Origin: 'https://evil.example' })).status, 403);
  assert.equal((await post('/api/tasks/0001/start', {}, { ...headers, 'Content-Type': 'text/plain' })).status, 415);
  const badJson = await post('/api/tasks', '{');
  assert.equal(badJson.status, 400);
  assert.match((await badJson.json()).error, /合法 JSON/);
  const tooLarge = await post('/api/tasks', JSON.stringify({ x: 'a'.repeat(70000) }));
  assert.equal(tooLarge.status, 413);

  const created = await json(await post('/api/tasks', {
    title: 'HTTP-created task', slug: 'http-created', milestone: 'M1', type: 'AFK',
    summary: 'Created via **HTTP**.', criteria: ['Returns 201', 'Writes Markdown'], blocked_by: [],
  }));
  assert.equal(created.status, 201);
  assert.equal(created.payload.ok, true);
  const newTask = created.payload.view.tasks.find((item) => item.id === 4);
  assert.equal(newTask.status, 'open');
  assert.equal(newTask.slug, 'http-created');
  assert.equal(fs.existsSync(path.join(root, 'issues/0004-http-created.md')), true);
  assert.equal(git(root, ['branch', '--list', newTask.branch]), '');
  assert.equal(fs.existsSync(newTask.worktreePath), false);

  const badStart = await json(await post('/api/tasks/0001/start', {}));
  assert.equal(badStart.status, 200);
  const startedTask = badStart.payload.view.tasks.find((item) => item.id === 1);
  assert.equal(startedTask.status, 'in_progress');
  assert.equal(fs.existsSync(startedTask.worktreePath), true);
  assert.equal(git(startedTask.worktreePath, ['branch', '--show-current']), startedTask.branch);
  assert.equal((await json(await post('/api/tasks/9999/start', {}))).status, 404);
  assert.equal((await json(await post('/api/tasks/0001/start', {}))).status, 409);
  assert.equal((await json(await post('/api/tasks/0001/criteria/0', {}))).status, 400);
  const oneChecked = await json(await post('/api/tasks/0001/criteria/0', { checked: true }));
  assert.equal(oneChecked.status, 200);
  assert.equal(oneChecked.payload.view.tasks.find((item) => item.id === 1).criteria[0].checked, true);
  const markdown = fs.readFileSync(path.join(root, 'issues/0001-desktop-walking-skeleton.md'), 'utf8');
  assert.match(markdown, /^- \[x\] 全新环境首次启动/m);
  const tooEarly = await json(await post('/api/tasks/0001/complete', {}));
  assert.equal(tooEarly.status, 409);
  assert.match(tooEarly.payload.error, /验收项未勾选/);

  for (let index = 1; index < startedTask.criteria.length; index += 1) wf.setCriterion(1, index, true);
  fs.writeFileSync(path.join(startedTask.worktreePath, 'built.txt'), 'verified\n');
  git(startedTask.worktreePath, ['add', 'built.txt']);
  git(startedTask.worktreePath, ['commit', '-q', '-m', 'feat: implement 0001']);
  const unmerged = await json(await post('/api/tasks/0001/complete', {}));
  assert.equal(unmerged.status, 409);
  assert.match(unmerged.payload.error, /尚未合入 main/);
  git(root, ['merge', '--no-ff', '-q', '-m', 'merge 0001', startedTask.branch]);
  const completed = await json(await post('/api/tasks/0001/complete', {}));
  assert.equal(completed.status, 200);
  assert.equal(completed.payload.view.tasks.find((item) => item.id === 1).status, 'done');
  assert.equal(git(root, ['status', '--porcelain']), '');
  const refreshed = await (await fetch(base)).text();
  assert.match(refreshed, /<strong>1<\/strong><span class="total">\/ 4<\/span>/);
});
