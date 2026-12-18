import test from 'node:test';
import assert from 'node:assert/strict';
import { escapeHtml, inlineMarkdown, renderBoard } from '../render.mjs';

function task(overrides) {
  return {
    id: 1,
    slug: 'first',
    filename: '0001-first.md',
    title: 'First task',
    milestone: 'M0',
    type: 'AFK',
    label: 'ready-for-agent',
    status: 'open',
    blocked_by: [],
    started_at: null,
    completed_at: null,
    criteria: [{ text: 'Works', checked: false }],
    summary: 'Build it.',
    branch: 'feature/M0/0001-first',
    worktreeRelative: '.worktrees/M0/0001-first',
    worktreePath: 'C:\\repo\\.worktrees\\M0\\0001-first',
    canStart: true,
    startBlockers: [],
    canComplete: false,
    completeBlockers: [],
    ...overrides,
  };
}

function sampleView() {
  return {
    repoRoot: 'C:\\repo',
    generatedAt: '2026-12-19T02:00:00.000Z',
    mainClean: true,
    tasks: [
      task({
        id: 1, filename: '0001-alpha.md', slug: 'alpha', title: 'Escaped <script>alert(1)</script> & "quote"',
        status: 'done', criteria: [{ text: 'Works <img src=x onerror=alert(1)>', checked: true }],
        completed_at: '2026-12-19T01:59:00.000Z', started_at: '2026-12-19T01:00:00.000Z', canStart: false,
        canComplete: false, worktreePath: 'C:\\repo\\.worktrees\\M0\\0001-alpha',
      }),
      task({
        id: 2, filename: '0002-beta.md', slug: 'beta', title: 'In progress', milestone: 'M1',
        status: 'in_progress', criteria: [{ text: 'First', checked: true }, { text: 'Second', checked: false }],
        canStart: false, canComplete: false, completeBlockers: ['还有 1 条验收项未勾选', '任务分支尚未合入 main'],
        worktreePath: 'C:\\repo\\.worktrees\\M1\\0002-beta', started_at: '2026-12-19T01:01:00.000Z',
      }),
      task({
        id: 3, filename: '0003-gamma.md', slug: 'gamma', title: 'Waiting task', milestone: 'M1',
        status: 'open', blocked_by: [2], canStart: false, canComplete: false,
        startBlockers: ['先完成任务 0002：In progress'],
      }),
    ],
  };
}

test('escapes untrusted text and renders safe inline formatting', () => {
  const escaped = escapeHtml('<img src=x onerror="alert(1)"> & \'x\'');
  assert.equal(escaped, '&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; &#39;x&#39;');
  assert.equal(inlineMarkdown('`<tag>` **safe**'), '<code>&lt;tag&gt;</code> <strong>safe</strong>');
});

test('static snapshot contains real progress, chosen style tokens, and no mutation controls', () => {
  const view = sampleView();
  const html = renderBoard(view, { live: false });
  assert.match(html, /<strong>1<\/strong><span class="total">\/ 3<\/span>/);
  assert.match(html, /--canvas:#010102/);
  assert.match(html, /--primary:#5e6ad2/);
  assert.match(html, /--surface-1:#0f1011/);
  assert.match(html, /--hairline-tertiary:#3e3e44/);
  assert.match(html, /\.criterion input\{[^}]*background:var\(--surface-3\)/);
  assert.match(html, /data-live="false"/);
  assert.match(html, /静态快照/);
  assert.match(html, /data-status="done"/);
  assert.match(html, /data-status="in_progress"/);
  assert.match(html, /data-milestone="M1"/);
  assert.equal(html.includes('Escaped <script>alert(1)</script>'), false);
  assert.equal(html.includes('Works <img src=x onerror='), false);
  assert.ok(html.includes('Escaped &lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;quote&quot;'));
  assert.ok(html.includes('Works &lt;img src=x onerror=alert(1)&gt;'));
  assert.equal(html.includes('data-action="start"'), false);
  assert.equal(html.includes('data-action="complete"'), false);
  assert.equal(html.includes('id="new-task-dialog"'), false);
  assert.equal(html.includes('https://'), false);
  assert.equal(html.includes('http://'), false);
  assert.equal((html.match(/class="task-card"/g) ?? []).length, 3);
});

test('live board exposes controls, disabled reasons, worktree path and safe dialog', () => {
  const view = sampleView();
  const html = renderBoard(view, { live: true });
  assert.match(html, /data-live="true"/);
  assert.match(html, /id="new-task-dialog"/);
  assert.match(html, /id="new-task-form"/);
  assert.match(html, /data-action="complete" data-task="0002" disabled/);
  assert.match(html, /data-action="start" data-task="0003" disabled/);
  assert.match(html, /还有 1 条验收项未勾选/);
  assert.match(html, /先完成任务 0002：In progress/);
  assert.match(html, /C:\\repo\\\.worktrees\\M1\\0002-beta/);
  assert.match(html, /class="crit-toggle" data-task="0002" data-index="1"/);
  assert.match(html, /data-copy=/);
  assert.ok(html.includes('Escaped &lt;script&gt;alert(1)&lt;/script&gt;'));
});
