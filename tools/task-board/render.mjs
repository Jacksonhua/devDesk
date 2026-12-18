const MILESTONES = {
  M0: ['可靠桌面地基', '桌面运行、数据与开发工作流的最底层保障'],
  M1: ['首个可用纵向切片', '从 Project 到 Task、Activity 与 Overview 的首个真实闭环'],
  M2: ['Agent 元数据', '把已验证的本地会话证据带进同一个工作视角'],
  M3: ['GitHub 只读', '只读、可追溯地看用户选定仓库的协作状态'],
  M4: ['V1 加固与验收', '让备份、故障、性能与发布签署都有据可查'],
};

const STATUS_LABEL = { open: '待开始', in_progress: '进行中', done: '已完成' };

export function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function inlineMarkdown(value) {
  return escapeHtml(value)
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
}

function padId(id) {
  return String(id).padStart(4, '0');
}

function paragraphs(text) {
  return text.split(/\n{2,}/).map((part) => `<p>${inlineMarkdown(part.replace(/\n/g, ' '))}</p>`).join('');
}

function renderCriteria(task, live) {
  const editable = live && task.status === 'in_progress';
  return task.criteria.map((criterion, index) => `
    <li class="criterion">
      <label>
        <input type="checkbox" class="crit-toggle" data-task="${padId(task.id)}" data-index="${index}"
          ${criterion.checked ? 'checked' : ''} ${editable ? '' : 'disabled'} />
        <span>${inlineMarkdown(criterion.text)}</span>
      </label>
    </li>`).join('');
}

function renderActionArea(task, live) {
  const reasons = task.status === 'open' ? task.startBlockers : task.status === 'in_progress' ? task.completeBlockers : [];
  const reasonsHtml = reasons.length
    ? `<ul class="reasons">${reasons.map((reason) => `<li>${escapeHtml(reason)}</li>`).join('')}</ul>`
    : '';
  const pathBox = task.status !== 'open'
    ? `<div class="path-box">
        <span class="field-label">${task.status === 'done' ? '保留的任务 worktree' : '新会话从这里开始'}</span>
        <code>${escapeHtml(task.worktreePath)}</code>
        ${live ? `<button class="ghost-button copy-button" type="button" data-copy="${escapeHtml(task.worktreePath)}">复制路径</button>` : ''}
      </div>`
    : `<div class="branch-preview"><span class="field-label">开始后创建</span><code>${escapeHtml(task.branch)}</code></div>`;
  let actions = '';
  if (live) {
    if (task.status === 'open') {
      actions = `<button class="primary-button" type="button" data-action="start" data-task="${padId(task.id)}" ${task.canStart ? '' : 'disabled'}>开始任务 <span aria-hidden="true">→</span></button>`;
    } else if (task.status === 'in_progress') {
      actions = `<button class="primary-button" type="button" data-action="complete" data-task="${padId(task.id)}" ${task.canComplete ? '' : 'disabled'}>完成任务 <span aria-hidden="true">✓</span></button>`;
    } else {
      actions = `<span class="done-stamp">已合入并验收</span>`;
    }
  }
  return `<div class="action-area">
      ${pathBox}
      ${reasonsHtml}
      ${live ? `<div class="action-row">${actions}</div><div class="inline-error" role="alert" id="error-${padId(task.id)}" hidden></div>` : ''}
    </div>`;
}

function renderTask(task, live) {
  const doneCriteria = task.criteria.filter((criterion) => criterion.checked).length;
  const totalCriteria = task.criteria.length;
  const blockers = task.blocked_by.length
    ? task.blocked_by.map((id) => `<a href="#task-${padId(id)}">${padId(id)}</a>`).join(' ')
    : '无';
  const search = `${padId(task.id)} ${task.title} ${task.summary} ${task.milestone} ${task.type} ${task.status}`.toLowerCase();
  const id = padId(task.id);
  return `<article class="task-card" id="task-${id}" data-task="${id}" data-status="${task.status}" data-milestone="${task.milestone}" data-type="${task.type}" data-search="${escapeHtml(search)}">
    <details class="task-details">
      <summary class="task-row">
        <span class="task-id">${id}</span>
        <span class="task-main">
          <span class="task-title">${escapeHtml(task.title)}</span>
          <span class="task-meta-mobile">${task.milestone} · ${task.type}</span>
        </span>
        <span class="type-badge" title="${task.type === 'AFK' ? '可直接实现与测试' : '需要人工决定或验收'}">${task.type}</span>
        <span class="task-milestone">${task.milestone}</span>
        <span class="criteria-fraction" title="${doneCriteria} / ${totalCriteria} 条验收项已完成">${doneCriteria}<span>/${totalCriteria}</span></span>
        <span class="status status-${task.status}"><i aria-hidden="true"></i>${STATUS_LABEL[task.status]}</span>
        <span class="chevron" aria-hidden="true"><svg viewBox="0 0 16 16" width="14" height="14" fill="none"><path d="M4 6l4 4 4-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></span>
      </summary>
      <div class="task-panel">
        <div class="task-panel-main">
          <div class="panel-label">What to build</div>
          <div class="summary-copy">${paragraphs(task.summary)}</div>
          <div class="criteria-heading"><span class="panel-label">Acceptance criteria</span><span class="criteria-count">${doneCriteria} / ${totalCriteria}</span></div>
          <div class="criteria-progress"><span style="width:${totalCriteria ? (doneCriteria / totalCriteria) * 100 : 0}%"></span></div>
          <ol class="criterion-list">${renderCriteria(task, live)}</ol>
          <div class="detail-foot">
            <span>Blocked by: ${blockers}</span>
            ${task.started_at ? `<span>Started <time datetime="${escapeHtml(task.started_at)}">${escapeHtml(task.started_at.replace('T', ' ').replace('.000Z', ' UTC'))}</time></span>` : ''}
            ${task.completed_at ? `<span>Completed <time datetime="${escapeHtml(task.completed_at)}">${escapeHtml(task.completed_at.replace('T', ' ').replace('.000Z', ' UTC'))}</time></span>` : ''}
          </div>
        </div>
        ${renderActionArea(task, live)}
      </div>
    </details>
  </article>`;
}

function statPill(status, count) {
  return `<div class="stat-pill"><span class="status status-${status}"><i aria-hidden="true"></i>${STATUS_LABEL[status]}</span><strong>${count}</strong></div>`;
}

function scripts(live) {
  return `<script>
(() => {
  const live = ${live ? 'true' : 'false'};
  const cards = Array.from(document.querySelectorAll('.task-card'));
  const groups = Array.from(document.querySelectorAll('.milestone-group'));
  const visibleCount = document.getElementById('visible-count');
  const emptyFilter = document.getElementById('empty-filter');
  const state = { status: 'all', milestone: 'all', type: 'all', query: '' };
  const criteriaFor = (card) => card.querySelector('.criteria-fraction');
  function applyFilters() {
    let visible = 0;
    for (const card of cards) {
      const query = state.query.trim().toLowerCase();
      const match = (state.status === 'all' || card.dataset.status === state.status)
        && (state.milestone === 'all' || card.dataset.milestone === state.milestone)
        && (state.type === 'all' || card.dataset.type === state.type)
        && (!query || card.dataset.search.includes(query));
      card.hidden = !match;
      if (match) visible += 1;
    }
    for (const group of groups) {
      const has = Array.from(group.querySelectorAll('.task-card')).some((card) => !card.hidden);
      group.hidden = !has;
      const count = group.querySelector('.group-visible');
      if (count) count.textContent = String(Array.from(group.querySelectorAll('.task-card')).filter((card) => !card.hidden).length);
    }
    if (visibleCount) visibleCount.textContent = String(visible);
    if (emptyFilter) emptyFilter.hidden = visible !== 0;
  }
  document.querySelectorAll('[data-status-filter]').forEach((button) => {
    button.addEventListener('click', () => {
      state.status = button.dataset.statusFilter;
      document.querySelectorAll('[data-status-filter]').forEach((item) => item.setAttribute('aria-pressed', String(item === button)));
      applyFilters();
    });
  });
  document.getElementById('filter-milestone')?.addEventListener('change', (event) => { state.milestone = event.target.value; applyFilters(); });
  document.getElementById('filter-type')?.addEventListener('change', (event) => { state.type = event.target.value; applyFilters(); });
  document.getElementById('filter-query')?.addEventListener('input', (event) => { state.query = event.target.value; applyFilters(); });
  document.getElementById('reset-filters')?.addEventListener('click', () => {
    Object.assign(state, { status: 'all', milestone: 'all', type: 'all', query: '' });
    document.querySelectorAll('[data-status-filter]').forEach((item) => item.setAttribute('aria-pressed', String(item.dataset.statusFilter === 'all')));
    for (const id of ['filter-milestone', 'filter-type', 'filter-query']) {
      const field = document.getElementById(id);
      if (field) field.value = id === 'filter-query' ? '' : 'all';
    }
    applyFilters();
  });
  function openFocus() {
    const params = new URLSearchParams(location.search);
    const focus = params.get('focus');
    if (!focus) return;
    const target = document.getElementById('task-' + String(focus).padStart(4, '0'));
    if (!target) return;
    const details = target.querySelector('details');
    if (details) details.open = true;
    target.scrollIntoView({ block: 'center' });
  }
  document.querySelectorAll('.blocker-link, .detail-foot a[href^="#task-"]').forEach((link) => {
    link.addEventListener('click', () => {
      const target = document.querySelector(link.getAttribute('href'));
      if (target) target.querySelector('details').open = true;
    });
  });
  openFocus();
  applyFilters();
  if (!live) return;

  const errorFor = (id, message) => {
    const box = document.getElementById('error-' + id);
    if (!box) return;
    box.textContent = message;
    box.hidden = !message;
  };
  async function api(url, body) {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-DevDesk-Board': '1' },
      body: JSON.stringify(body ?? {}),
    });
    let payload;
    try { payload = await response.json(); } catch { payload = { ok: false, error: '服务返回了无法解析的响应' }; }
    if (!response.ok || !payload.ok) throw new Error(payload.error || '操作未完成');
    return payload;
  }
  function reloadFocused(id) {
    const target = document.getElementById('task-' + id);
    if (target) target.querySelector('details').open = true;
    history.replaceState(null, '', '/?focus=' + id);
    location.reload();
  }
  document.addEventListener('click', async (event) => {
    const copy = event.target.closest('[data-copy]');
    if (copy) {
      try { await navigator.clipboard.writeText(copy.dataset.copy); copy.textContent = '已复制'; }
      catch { copy.textContent = '无法访问剪贴板'; }
      return;
    }
    const button = event.target.closest('[data-action]');
    if (!button) return;
    const id = button.dataset.task;
    const action = button.dataset.action;
    button.disabled = true;
    errorFor(id, '');
    const previous = button.textContent;
    button.textContent = action === 'start' ? '正在创建 worktree…' : '正在校验…';
    try {
      await api('/api/tasks/' + id + '/' + action, {});
      reloadFocused(id);
    } catch (error) {
      errorFor(id, error.message);
      button.disabled = false;
      button.textContent = previous;
    }
  });
  document.querySelectorAll('.crit-toggle').forEach((checkbox) => {
    checkbox.addEventListener('change', async () => {
      checkbox.disabled = true;
      const id = checkbox.dataset.task;
      errorFor(id, '');
      try {
        await api('/api/tasks/' + id + '/criteria/' + checkbox.dataset.index, { checked: checkbox.checked });
        reloadFocused(id);
      } catch (error) {
        checkbox.checked = !checkbox.checked;
        checkbox.disabled = false;
        errorFor(id, error.message);
      }
    });
  });
  const dialog = document.getElementById('new-task-dialog');
  document.getElementById('open-new-task')?.addEventListener('click', () => {
    errorForDialog('');
    dialog.showModal();
  });
  document.getElementById('close-new-task')?.addEventListener('click', () => dialog.close());
  document.getElementById('cancel-new-task')?.addEventListener('click', () => dialog.close());
  function errorForDialog(message) {
    const box = document.getElementById('new-task-error');
    box.textContent = message;
    box.hidden = !message;
  }
  document.getElementById('new-task-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const criteria = String(data.get('criteria') || '').split(/\\r?\\n/).map((line) => line.trim()).filter(Boolean);
    const blocked = Array.from(document.getElementById('new-task-blocked').selectedOptions).map((option) => Number(option.value));
    const submit = form.querySelector('button[type="submit"]');
    submit.disabled = true;
    errorForDialog('');
    try {
      const payload = await api('/api/tasks', {
        title: data.get('title'), milestone: data.get('milestone'), type: data.get('type'), slug: data.get('slug'),
        summary: data.get('summary'), criteria, blocked_by: blocked,
      });
      const maxId = Math.max(...payload.view.tasks.map((task) => task.id));
      dialog.close();
      reloadFocused(String(maxId).padStart(4, '0'));
    } catch (error) {
      errorForDialog(error.message);
      submit.disabled = false;
    }
  });
})();
</script>`;
}

const STYLE = `<style>
:root{color-scheme:dark;--canvas:#010102;--surface-1:#0f1011;--surface-2:#141516;--surface-3:#18191a;--surface-4:#191a1b;--ink:#f7f8f8;--ink-muted:#d0d6e0;--ink-subtle:#8a8f98;--ink-tertiary:#62666d;--hairline:#23252a;--hairline-strong:#34343a;--primary:#5e6ad2;--primary-hover:#828fff;--primary-focus:#5e69d1;--success:#27a644;--radius:12px;--mono:"JetBrains Mono","Cascadia Code",ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;--sans:"Geist","Segoe UI Variable Display","Segoe UI",system-ui,-apple-system,sans-serif}
*{box-sizing:border-box}html{background:var(--canvas);scroll-behavior:smooth}body{margin:0;background:var(--canvas);color:var(--ink);font-family:var(--sans);font-size:15px;line-height:1.5;-webkit-font-smoothing:antialiased}a{color:var(--primary-hover);text-decoration:none}a:hover{text-decoration:underline}button,input,select,textarea{font:inherit}button{cursor:pointer}button:disabled{cursor:not-allowed}button:focus-visible,a:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible,summary:focus-visible{outline:2px solid var(--primary-hover);outline-offset:3px}[hidden]{display:none!important}.mono{font-family:var(--mono)}
.topbar{border-bottom:1px solid var(--hairline);background:var(--canvas)}.topbar-inner,.shell{max-width:1280px;margin:0 auto;padding-left:32px;padding-right:32px}.topbar-inner{height:62px;display:flex;align-items:center;justify-content:space-between;gap:20px}.brand{display:flex;align-items:center;gap:11px;color:var(--ink);font-size:15px;font-weight:600;letter-spacing:-.02em}.brand-mark{width:25px;height:25px;border-radius:7px;background:var(--primary);display:grid;place-items:center;color:#fff;font-weight:700;font-size:13px;letter-spacing:-.08em}.brand-sub{color:var(--ink-subtle);font-weight:400;margin-left:3px}.nav-right{display:flex;align-items:center;gap:16px}.mode-chip{display:inline-flex;align-items:center;gap:7px;font-size:12px;color:var(--ink-subtle);white-space:nowrap}.dot{width:6px;height:6px;border-radius:50%;background:var(--ink-tertiary);display:inline-block}.mode-live .dot{background:var(--success)}.nav-link{font-size:13px;color:var(--ink-subtle)}.nav-link:hover{color:var(--ink)}
.shell{padding-top:58px;padding-bottom:72px}.hero{display:grid;grid-template-columns:minmax(0,1.12fr) minmax(360px,.88fr);align-items:end;gap:56px;margin-bottom:52px}.eyebrow,.panel-label{font-family:var(--mono);font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.11em;color:var(--ink-subtle)}.eyebrow{display:flex;align-items:center;gap:10px;margin:0 0 19px}.eyebrow b{color:var(--ink-muted);font-weight:500}.eyebrow:before{content:"";display:block;width:23px;height:1px;background:var(--primary)}h1{font-size:clamp(44px,5.5vw,76px);font-weight:600;line-height:1.03;letter-spacing:-.055em;margin:0;max-width:760px}.h1-muted{color:var(--ink-subtle)}.lede{max-width:510px;color:var(--ink-subtle);font-size:16px;line-height:1.65;margin:24px 0 0}.progress-card{border:1px solid var(--hairline);border-radius:16px;background:var(--surface-1);padding:25px 26px 22px;box-shadow:inset 0 1px 0 rgba(255,255,255,.035);min-width:0}.pc-top{display:flex;justify-content:space-between;align-items:center;margin-bottom:9px}.pc-top span:last-child{font-family:var(--mono);font-size:11px;color:var(--ink-tertiary)}.progress-number{display:flex;align-items:baseline;gap:10px;line-height:1;margin:12px 0 20px;font-variant-numeric:tabular-nums}.progress-number strong{font-size:78px;font-weight:600;letter-spacing:-.07em;color:var(--ink)}.progress-number .total{font-size:26px;font-weight:500;letter-spacing:-.04em;color:var(--ink-subtle)}.progress-number .percent{margin-left:auto;font-family:var(--mono);font-size:15px;color:var(--ink-subtle)}.bar{height:7px;background:var(--surface-3);border-radius:99px;overflow:hidden}.bar>span{display:block;height:100%;background:var(--primary);border-radius:inherit}.pc-stats{display:flex;flex-wrap:wrap;gap:18px;border-top:1px solid var(--hairline);margin-top:21px;padding-top:15px}.stat-pill{display:flex;align-items:center;justify-content:space-between;gap:8px;flex:1;min-width:100px}.stat-pill strong{font-family:var(--mono);font-weight:400;font-size:13px;color:var(--ink-muted)}.status{display:inline-flex;align-items:center;gap:6px;font-size:12px;white-space:nowrap}.status i{display:block;width:6px;height:6px;border-radius:50%;background:var(--ink-tertiary)}.status-open{color:var(--ink-subtle)}.status-in_progress{color:#aab1ff}.status-in_progress i{background:var(--primary-hover)}.status-done{color:#7fcb8f}.status-done i{background:var(--success)}
.milestones{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:10px;margin-bottom:54px}.milestone-card{border:1px solid var(--hairline);border-radius:10px;background:var(--surface-1);padding:16px 16px 14px;min-width:0}.mc-head{display:flex;justify-content:space-between;align-items:center;margin-bottom:11px}.mc-code{font-family:var(--mono);font-size:12px;color:var(--ink-subtle);font-weight:600;letter-spacing:.04em}.mc-fraction{font-family:var(--mono);font-size:11px;color:var(--ink-tertiary)}.mc-name{font-size:13px;color:var(--ink-muted);margin:0 0 15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.mc-bar{height:3px;background:var(--surface-3);border-radius:99px;overflow:hidden;margin-bottom:9px}.mc-bar span{display:block;height:100%;background:var(--ink-tertiary);border-radius:inherit}.milestone-card.is-complete .mc-bar span{background:var(--success)}
.ledger-head{display:flex;justify-content:space-between;align-items:flex-end;gap:24px;margin-bottom:17px}.ledger-head h2{font-size:26px;font-weight:600;letter-spacing:-.035em;margin:0}.ledger-sub{color:var(--ink-subtle);font-size:13px;margin:5px 0 0}.ledger-count{font-family:var(--mono);font-size:12px;color:var(--ink-subtle);white-space:nowrap}.ledger-count strong{color:var(--ink-muted);font-weight:400}.toolbar{display:flex;align-items:center;flex-wrap:wrap;gap:9px;border-top:1px solid var(--hairline);border-bottom:1px solid var(--hairline);padding:12px 0;margin-bottom:2px}.segmented{display:flex;gap:3px;padding:3px;background:var(--surface-1);border:1px solid var(--hairline);border-radius:8px}.segmented button{border:0;border-radius:5px;background:transparent;color:var(--ink-subtle);font-size:12px;padding:5px 11px;line-height:1.4}.segmented button:hover{color:var(--ink)}.segmented button[aria-pressed="true"]{background:var(--surface-3);color:var(--ink)}.field{border:1px solid var(--hairline);border-radius:8px;background:var(--surface-1);color:var(--ink);font-size:12px;padding:7px 10px;line-height:1.4;min-height:34px}.field>option{background:var(--surface-1);color:var(--ink)}.field::placeholder{color:var(--ink-tertiary)}#filter-query{flex:1;min-width:150px}.toolbar-spacer{flex:1}.text-button{border:0;background:transparent;color:var(--ink-subtle);padding:6px 5px;font-size:12px}.text-button:hover{color:var(--ink)}.milestone-group{padding-top:32px}.group-head{display:flex;justify-content:space-between;align-items:end;margin-bottom:11px;gap:16px}.group-title-wrap{display:flex;align-items:baseline;gap:11px;min-width:0}.group-code{font-family:var(--mono);font-size:12px;font-weight:600;color:var(--primary-hover);white-space:nowrap}.group-title{font-size:15px;font-weight:500;letter-spacing:-.01em;margin:0}.group-desc{font-size:12px;color:var(--ink-tertiary);margin:2px 0 0}.group-visible{font-family:var(--mono);font-size:11px;color:var(--ink-tertiary);white-space:nowrap}.task-list{display:flex;flex-direction:column;gap:6px}
.task-card{border:1px solid var(--hairline);border-radius:10px;background:var(--surface-1);transition:border-color .16s ease,background .16s ease}.task-card:hover{border-color:var(--hairline-strong);background:var(--surface-2)}.task-card details[open]{border-color:var(--hairline-strong)}.task-row{list-style:none;display:grid;grid-template-columns:58px minmax(0,1fr) 45px 42px 47px 78px 20px;align-items:center;column-gap:14px;padding:15px 18px;cursor:pointer;border-radius:10px}.task-row::-webkit-details-marker{display:none}.task-details[open] .task-row{border-bottom:1px solid var(--hairline);border-bottom-left-radius:0;border-bottom-right-radius:0}.task-id{font-family:var(--mono);font-size:12px;color:var(--ink-tertiary);letter-spacing:.01em}.task-main{display:flex;flex-direction:column;min-width:0}.task-title{font-size:14px;font-weight:500;color:var(--ink);letter-spacing:-.01em;line-height:1.45}.task-meta-mobile{display:none}.type-badge{font-family:var(--mono);font-size:10px;letter-spacing:.03em;color:var(--ink-subtle);border:1px solid var(--hairline);background:var(--surface-2);border-radius:4px;text-align:center;padding:2px 0;width:43px}.task-milestone{font-family:var(--mono);font-size:11px;color:var(--ink-tertiary)}.criteria-fraction{font-family:var(--mono);font-size:11px;color:var(--ink-muted);text-align:right}.criteria-fraction span{color:var(--ink-tertiary)}.chevron{color:var(--ink-tertiary);display:grid;place-items:center;transition:transform .18s ease}.task-details[open] .chevron{transform:rotate(180deg)}.task-panel{padding:25px 24px 26px 26px;display:grid;grid-template-columns:minmax(0,1fr) 310px;gap:40px}.panel-label{margin-bottom:11px}.summary-copy{color:var(--ink-muted);font-size:14px;line-height:1.75;max-width:780px}.summary-copy p{margin:0 0 11px}.summary-copy code,.criterion code{font-family:var(--mono);font-size:.9em;color:#c5c9ff;background:var(--surface-3);border:1px solid var(--hairline);border-radius:4px;padding:1px 4px;overflow-wrap:anywhere}.summary-copy strong{font-weight:600;color:var(--ink)}.criteria-heading{display:flex;justify-content:space-between;align-items:baseline;margin-top:27px}.criteria-heading .panel-label{margin-bottom:9px}.criteria-count{font-family:var(--mono);font-size:11px;color:var(--ink-tertiary)}.criteria-progress{height:2px;background:var(--surface-3);margin-bottom:15px;border-radius:99px;overflow:hidden}.criteria-progress span{display:block;height:100%;background:var(--success)}.criterion-list{list-style:none;padding:0;margin:0;display:flex;flex-direction:column;gap:3px}.criterion label{display:grid;grid-template-columns:18px minmax(0,1fr);align-items:start;gap:10px;padding:6px 7px;margin:0 -7px;border-radius:6px;color:var(--ink-muted);font-size:13px;line-height:1.62}.criterion label:has(input:not(:disabled)){cursor:pointer}.criterion label:has(input:not(:disabled)):hover{background:var(--surface-3);color:var(--ink)}.criterion input{appearance:none;-webkit-appearance:none;margin:4px 0 0;width:15px;height:15px;flex:none;border:1px solid var(--hairline-tertiary);border-radius:4px;background:var(--surface-2);position:relative;cursor:inherit}.criterion input:checked{background:var(--success);border-color:var(--success)}.criterion input:checked:after{content:"";position:absolute;left:4px;top:1px;width:5px;height:9px;border:solid #07140b;border-width:0 1.7px 1.7px 0;transform:rotate(44deg)}.criterion input:disabled{opacity:.7}.criterion input:checked+span{color:var(--ink-subtle);text-decoration:line-through;text-decoration-color:var(--ink-tertiary)}.detail-foot{display:flex;flex-wrap:wrap;gap:8px 21px;border-top:1px solid var(--hairline);margin-top:19px;padding-top:14px;color:var(--ink-tertiary);font-size:11px}.detail-foot a{font-family:var(--mono);font-size:11px}.action-area{min-width:0;padding-top:1px}.path-box,.branch-preview{border:1px solid var(--hairline);border-radius:8px;background:var(--surface-2);padding:12px 22px 12px 13px;margin-bottom:13px;position:relative}.field-label{display:block;font-family:var(--mono);font-size:10px;color:var(--ink-tertiary);text-transform:uppercase;letter-spacing:.05em;margin-bottom:5px}.path-box code,.branch-preview code{font-family:var(--mono);font-size:10.5px;line-height:1.6;color:var(--ink-subtle);display:block;overflow-wrap:anywhere}.copy-button{position:absolute!important;right:7px;top:7px}.reason-list,.reasons{margin:0 0 12px;padding:0 0 0 16px;color:var(--ink-subtle);font-size:12px;line-height:1.65}.reasons li::marker{color:var(--ink-tertiary)}.action-row{display:flex;gap:8px}.primary-button{display:inline-flex;align-items:center;gap:7px;justify-content:center;border:1px solid transparent;border-radius:8px;background:var(--primary);color:#fff;font-size:13px;font-weight:500;padding:8px 14px;min-height:37px;line-height:1.2;transition:background .16s ease}.primary-button:hover:not(:disabled){background:var(--primary-hover)}.primary-button:active:not(:disabled){background:var(--primary-focus)}.primary-button:disabled{background:var(--surface-3);color:var(--ink-tertiary)}.ghost-button{border:1px solid var(--hairline);border-radius:6px;background:var(--surface-1);color:var(--ink-muted);font-size:11px;padding:4px 8px;min-height:28px}.ghost-button:hover{color:var(--ink);border-color:var(--hairline-strong)}.inline-error,.form-error{font-size:12px;color:#ffb2ad;background:#2a1515;border:1px solid #5c2b2b;border-radius:7px;padding:9px 11px;margin-top:10px;overflow-wrap:anywhere}.done-stamp{display:inline-flex;align-items:center;color:#7fcb8f;font-size:12px;gap:6px}.done-stamp:before{content:"✓";font-weight:600}.empty-filter{border:1px dashed var(--hairline-strong);border-radius:10px;padding:36px 20px;text-align:center;color:var(--ink-subtle);margin-top:30px;font-size:14px}.footer{margin-top:64px;display:flex;justify-content:space-between;gap:20px;flex-wrap:wrap;border-top:1px solid var(--hairline);padding-top:18px;color:var(--ink-tertiary);font-size:11px}.footer code{font-family:var(--mono);color:var(--ink-subtle)}
.snapshot-note,.live-note{border:1px solid var(--hairline);background:var(--surface-1);border-radius:8px;padding:10px 13px;font-size:12px;color:var(--ink-subtle);margin-bottom:28px}.snapshot-note code{font-family:var(--mono);color:var(--ink-muted)}.live-note{display:flex;align-items:center;gap:8px}.live-note:before{content:"";width:5px;height:5px;border-radius:50%;background:var(--success)}
dialog{color:var(--ink);background:var(--surface-1);border:1px solid var(--hairline-strong);border-radius:16px;padding:0;width:min(680px,calc(100vw - 28px));max-height:calc(100vh - 40px);box-shadow:0 24px 90px rgba(0,0,0,.65)}dialog::backdrop{background:rgba(0,0,0,.75)}.dialog-head{display:flex;justify-content:space-between;align-items:center;padding:22px 24px 15px;border-bottom:1px solid var(--hairline)}.dialog-head h2{font-size:20px;font-weight:600;letter-spacing:-.03em;margin:0}.dialog-close{border:0;background:transparent;color:var(--ink-subtle);font-size:21px;line-height:1;padding:4px 8px}.form-body{padding:20px 24px 23px;display:grid;grid-template-columns:1fr 1fr;gap:14px}.form-field{display:flex;flex-direction:column;gap:6px}.form-field.wide{grid-column:1/-1}.form-field label,.form-field .form-label{font-size:12px;color:var(--ink-muted)}.form-field input,.form-field select,.form-field textarea{width:100%;border:1px solid var(--hairline-strong);border-radius:8px;background:var(--canvas);color:var(--ink);padding:9px 10px;font-size:13px;min-height:38px}.form-field textarea{resize:vertical;min-height:90px;line-height:1.55}.form-hint{font-size:11px;color:var(--ink-tertiary);line-height:1.45}.form-error{grid-column:1/-1;margin-top:0}.dialog-foot{grid-column:1/-1;display:flex;justify-content:flex-end;gap:8px;padding-top:3px}
@media(max-width:1000px){.hero{gap:30px}.milestones{grid-template-columns:repeat(3,minmax(0,1fr))}.task-panel{grid-template-columns:minmax(0,1fr) 260px;gap:25px}.task-row{grid-template-columns:50px minmax(0,1fr) 42px 40px 45px 70px 16px;column-gap:9px;padding-left:14px;padding-right:14px}}
@media(max-width:820px){.topbar-inner,.shell{padding-left:18px;padding-right:18px}.hero{grid-template-columns:1fr;gap:28px;margin-bottom:33px}.lede{font-size:14px}.progress-number strong{font-size:62px}.milestones{grid-template-columns:repeat(2,minmax(0,1fr));margin-bottom:38px}.ledger-head{align-items:start;flex-direction:column;gap:7px}.task-row{grid-template-columns:42px minmax(0,1fr) 78px 16px;column-gap:9px;padding:13px 12px}.task-row .task-milestone,.task-row .type-badge,.task-row .criteria-fraction{display:none}.task-meta-mobile{display:block;font-family:var(--mono);font-size:10px;color:var(--ink-tertiary);margin-top:3px}.task-id{font-size:11px;align-self:start;margin-top:3px}.task-title{font-size:13px}.task-panel{display:block;padding:19px 15px 20px}.action-area{margin-top:22px;padding-top:17px;border-top:1px solid var(--hairline)}.nav-link{display:none}.toolbar{align-items:stretch}.segmented{flex:1;justify-content:space-between}#filter-query{flex-basis:100%;order:5}.toolbar-spacer{display:none}.dialog-head{padding:18px}.form-body{padding:17px;grid-template-columns:1fr}.footer{margin-top:45px}.criterion label{font-size:12px}.group-desc{display:none}.shell{padding-top:36px}}
@media(max-width:460px){.milestones{grid-template-columns:1fr 1fr}.mc-name{font-size:12px}.hero{gap:22px}.topbar-inner{height:56px}.mode-chip{font-size:11px}.brand-sub{display:none}h1{font-size:44px}.progress-card{padding:21px}.pc-stats{gap:10px}.stat-pill{min-width:85px}.task-row{grid-template-columns:39px minmax(0,1fr) 72px 14px;padding-left:9px;padding-right:9px}.status{font-size:11px}.group-title-wrap{gap:7px}.toolbar{gap:6px}.segmented button{padding-left:8px;padding-right:8px}}
@media(prefers-reduced-motion:reduce){*,*:before,*:after{scroll-behavior:auto!important;transition:none!important}}
</style>`;
const STYLE_WITH_FIX = STYLE
  .replace('--primary:#5e6ad2;', '--hairline-tertiary:#3e3e44;--primary:#5e6ad2;')
  .replace('border-radius:4px;background:var(--surface-2);position:relative;cursor:inherit', 'border-radius:4px;background:var(--surface-3);position:relative;cursor:inherit');

function renderNewTaskDialog(tasks) {
  const options = tasks
    .slice()
    .sort((a, b) => a.id - b.id)
    .map((task) => `<option value="${task.id}">${padId(task.id)} · ${escapeHtml(task.title)} · ${task.status}</option>`)
    .join('');
  return `<dialog id="new-task-dialog" aria-labelledby="new-task-title">
    <div class="dialog-head"><h2 id="new-task-title">新建任务</h2><button class="dialog-close" type="button" id="close-new-task" aria-label="关闭">×</button></div>
    <form id="new-task-form" class="form-body">
      <div class="form-field wide"><label for="new-title">标题</label><input id="new-title" name="title" required maxlength="160" autocomplete="off" placeholder="例如：实现 Project 扫描的首个切片" /></div>
      <div class="form-field"><label for="new-milestone">里程碑</label><select id="new-milestone" name="milestone" required><option value="M0">M0 · 可靠桌面地基</option><option value="M1">M1 · 首个可用纵向切片</option><option value="M2">M2 · Agent 元数据</option><option value="M3">M3 · GitHub 只读</option><option value="M4">M4 · V1 加固与验收</option></select></div>
      <div class="form-field"><label for="new-type">类型</label><select id="new-type" name="type" required><option value="AFK">AFK · 可直接实现</option><option value="HITL">HITL · 需要人工决定</option></select></div>
      <div class="form-field wide"><label for="new-slug">ASCII slug</label><input id="new-slug" name="slug" required maxlength="60" pattern="[a-z0-9]+(-[a-z0-9]+)*" autocomplete="off" placeholder="例如：project-scan-slice" /><span class="form-hint">小写字母、数字与连字符；用于文件名和未来的 feature 分支。</span></div>
      <div class="form-field wide"><label for="new-summary">What to build</label><textarea id="new-summary" name="summary" required rows="4"></textarea></div>
      <div class="form-field wide"><label for="new-criteria">验收条件 · 每行一条</label><textarea id="new-criteria" name="criteria" required rows="5" placeholder="描述可观察结果、边界与验证方式"></textarea><span class="form-hint">至少一条。创建后状态为 open，不会立即创建分支。</span></div>
      <div class="form-field wide"><label for="new-task-blocked">Blocked by · 可选</label><select id="new-task-blocked" name="blocked_by" multiple size="5">${options}</select><span class="form-hint">按住 Ctrl 或 Command 可选择多个前置任务。</span></div>
      <div class="form-error" id="new-task-error" role="alert" hidden></div>
      <div class="dialog-foot"><button class="ghost-button" type="button" id="cancel-new-task">取消</button><button class="primary-button" type="submit">创建任务</button></div>
    </form>
  </dialog>`;
}

export function renderBoard(view, { live = false } = {}) {
  const tasks = view.tasks;
  const total = tasks.length;
  const count = (status) => tasks.filter((task) => task.status === status).length;
  const completed = count('done');
  const inProgress = count('in_progress');
  const open = count('open');
  const percent = total ? Math.round((completed / total) * 100) : 0;
  const generated = view.generatedAt ?? new Date().toISOString();
  const readLabel = live ? '本地服务 · 可写' : '静态快照 · 只读';
  const milestoneCards = Object.entries(MILESTONES).map(([code, [name]]) => {
    const subset = tasks.filter((task) => task.milestone === code);
    const done = subset.filter((task) => task.status === 'done').length;
    const pct = subset.length ? Math.round((done / subset.length) * 100) : 0;
    return `<div class="milestone-card${subset.length && done === subset.length ? ' is-complete' : ''}"><div class="mc-head"><span class="mc-code">${code}</span><span class="mc-fraction">${done} / ${subset.length}</span></div><p class="mc-name">${name}</p><div class="mc-bar"><span style="width:${pct}%"></span></div></div>`;
  }).join('');
  const groups = Object.entries(MILESTONES).map(([code, [name, description]]) => {
    const subset = tasks.filter((task) => task.milestone === code).sort((a, b) => a.id - b.id);
    const done = subset.filter((task) => task.status === 'done').length;
    return `<section class="milestone-group" data-group="${code}">
      <div class="group-head"><div class="group-title-wrap"><span class="group-code">${code}</span><div><h3 class="group-title">${name}</h3><p class="group-desc">${description}</p></div></div><span class="group-visible">${done} / ${subset.length} 完成</span></div>
      <div class="task-list">${subset.map((task) => renderTask(task, live)).join('')}</div>
    </section>`;
  }).join('\n');
  const options = Object.entries(MILESTONES).map(([code, [name]]) => `<option value="${code}">${code} · ${name}</option>`).join('');
  const mode = live
    ? `<div class="live-note">本地服务已连接：状态修改会写回 issues/ 并提交到 main。</div>`
    : `<div class="snapshot-note">这是生成的静态快照。运行 <code>pnpm board</code> 打开可写看板；离线文件不会修改任何任务。</div>`;
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="color-scheme" content="dark" />
  <title>DevDesk · V1 任务看板</title>
  ${STYLE_WITH_FIX}
</head>
<body class="${live ? 'mode-live' : 'mode-snapshot'}" data-live="${live}">
  <header class="topbar"><div class="topbar-inner"><a class="brand" href="#top" aria-label="DevDesk 任务看板"><span class="brand-mark">D</span><span>DevDesk</span><span class="brand-sub">/ Task ledger</span></a><div class="nav-right"><span class="mode-chip"><i class="dot"></i>${readLabel}</span><span class="nav-link">V1 · LOCAL-FIRST</span>${live ? '<button class="primary-button" id="open-new-task" type="button">新建任务 <span aria-hidden="true">＋</span></button>' : ''}</div></div></header>
  <main class="shell" id="top">
    ${mode}
    <section class="hero" aria-labelledby="board-title">
      <div><p class="eyebrow"><b>DEV DESK</b> / V1 DELIVERY LEDGER</p><h1 id="board-title">把每个切片，<br /><span class="h1-muted">推进到已完成。</span></h1><p class="lede">一个从 Markdown 工单生长出来的本地看板。每条进度都有证据，每个实现都在自己的分支与 worktree 里。</p></div>
      <div class="progress-card" aria-label="总体进度"><div class="pc-top"><span class="panel-label">Overall progress</span><span>${total} TASKS</span></div><div class="progress-number"><strong>${completed}</strong><span class="total">/ ${total}</span><span class="percent">${percent}%</span></div><div class="bar" role="progressbar" aria-valuenow="${completed}" aria-valuemin="0" aria-valuemax="${total}" aria-label="已完成任务数"><span style="width:${percent}%"></span></div><div class="pc-stats">${statPill('open', open)}${statPill('in_progress', inProgress)}${statPill('done', completed)}</div></div>
    </section>
    <section class="milestones" aria-label="里程碑进度">${milestoneCards}</section>
    <section aria-labelledby="ledger-title">
      <div class="ledger-head"><div><h2 id="ledger-title">任务账本</h2><p class="ledger-sub">按里程碑推进，按证据验收。展开任何一行查看验收条件与该任务的工作区。</p></div><span class="ledger-count">显示 <strong id="visible-count">${total}</strong> / ${total} 个任务</span></div>
      <div class="toolbar" role="search" aria-label="筛选任务">
        <div class="segmented" role="group" aria-label="按状态筛选"><button type="button" data-status-filter="all" aria-pressed="true">全部</button><button type="button" data-status-filter="open" aria-pressed="false">待开始</button><button type="button" data-status-filter="in_progress" aria-pressed="false">进行中</button><button type="button" data-status-filter="done" aria-pressed="false">已完成</button></div>
        <select id="filter-milestone" class="field" aria-label="按里程碑筛选"><option value="all">全部里程碑</option>${options}</select>
        <select id="filter-type" class="field" aria-label="按类型筛选"><option value="all">全部类型</option><option value="AFK">AFK</option><option value="HITL">HITL</option></select>
        <input id="filter-query" class="field" type="search" placeholder="筛选编号、标题或内容…" autocomplete="off" aria-label="搜索任务" />
        <button class="text-button" id="reset-filters" type="button">重置</button>
      </div>
      ${groups}
      <div class="empty-filter" id="empty-filter" hidden>没有符合当前筛选条件的任务。清除搜索或重置筛选再看一次。</div>
    </section>
    <footer class="footer"><span>Source of truth <code>issues/*.md</code> on main</span><span>Snapshot <time datetime="${generated}">${generated.replace('T', ' ').replace(/\.\d+Z$/, ' UTC')}</time></span></footer>
  </main>
  ${live ? renderNewTaskDialog(tasks) : ''}
  ${scripts(live)}
</body>
</html>
`;
}
