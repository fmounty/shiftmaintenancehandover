// Shift checklists: today's checks, filling one in, history, and the admin editor.

import { rpc } from './supabase.js?v=15';
import { esc, toast, friendlyError, ukDate, ukTime, ukDateTime } from './utils.js?v=15';

const fmt = (v) => (v == null || v === '' ? '' : Number(v).toLocaleString('en-GB', { maximumFractionDigits: 2 }));
const rangeText = (min, max, unit = '') => {
  const u = unit ? ` ${unit}` : '';
  if (min != null && max != null) return `${fmt(min)}–${fmt(max)}${u}`;
  if (min != null) return `at least ${fmt(min)}${u}`;
  if (max != null) return `no more than ${fmt(max)}${u}`;
  return '';
};
const londonToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(new Date());

export function viewChecks(el, rest, me) {
  const [first, second] = rest;
  if (first === 'run' && second) return runView(el, me, second);
  if (first === 'history') return historyView(el, me);
  if (first === 'edit' && me.role === 'admin') return editorView(el, me, second || null);
  return todayView(el, me);
}

// Short status used here and on the dashboard.
export function runStatus(run) {
  const s = run.summary;
  const problems = s.out_of_range.length + s.not_done.length;
  if (run.completed_at) {
    return { cls: problems ? 'warn' : 'ok', text: problems ? `Done ${ukTime(run.completed_at)}, ${problems} to check` : `Done ${ukTime(run.completed_at)}` };
  }
  return { cls: 'progress', text: `In progress ${s.answered}/${s.total}` };
}

export function checksPanelHtml(templates) {
  if (!templates.length) return '';
  return `
    <div class="panel">
      <div class="panel-head"><h2>Today's checks</h2><a href="#/checks">All checks</a></div>
      <div class="panel-body">
        <ul class="checks-mini">${templates.map((t) => {
          const last = t.runs[t.runs.length - 1];
          const st = last ? runStatus(last) : { cls: 'todo', text: 'Not started' };
          return `<li><a href="${last && !last.completed_at ? `#/checks/run/${last.id}` : '#/checks'}">${esc(t.name)}</a>
            <span class="chk ${st.cls}">${esc(st.text)}</span></li>`;
        }).join('')}</ul>
      </div>
    </div>`;
}

// ---------------------------------------------------------------- Today
async function todayView(el, me) {
  el.innerHTML = `
    <div class="page-head">
      <div>
        <h1>Checks</h1>
        <p class="muted" style="margin:0">${new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Europe/London' })}</p>
      </div>
      <div class="row">
        <a class="btn secondary" href="#/checks/history">Past checks</a>
        ${me.role === 'admin' ? '<a class="btn secondary" href="#/checks/edit">Edit checklists</a>' : ''}
      </div>
    </div>
    <div id="list"><p class="muted">Loading…</p></div>`;
  const box = el.querySelector('#list');
  let list;
  try { list = await rpc('app_checklists_today'); } catch (err) { box.innerHTML = `<div class="alert error">${esc(friendlyError(err))}</div>`; return; }
  if (!list.length) {
    box.innerHTML = `<div class="empty"><p>No checklists set up yet.</p>${me.role === 'admin' ? '<a class="btn" href="#/checks/edit">Create a checklist</a>' : ''}</div>`;
    return;
  }

  box.innerHTML = `<div class="check-cards">${list.map((t) => {
    const open = t.runs.find((r) => !r.completed_at);
    return `
      <section class="check-card">
        <div class="check-card-head">
          <div>
            <h2>${esc(t.name)}</h2>
            ${t.description ? `<p class="muted">${esc(t.description)}</p>` : ''}
          </div>
          <span class="muted">${t.item_count} ${t.item_count === 1 ? 'item' : 'items'}</span>
        </div>
        ${t.runs.length ? `<ul class="run-list">${t.runs.map((r) => {
          const st = runStatus(r);
          return `<li><a href="#/checks/run/${r.id}">
            <span class="chk ${st.cls}">${esc(st.text)}</span>
            <span class="muted">${r.completed_at ? `by ${esc(r.completed_by)}` : `started ${ukTime(r.started_at)} by ${esc(r.started_by)}`}</span>
          </a></li>`;
        }).join('')}</ul>` : '<p class="muted not-yet">Not done yet today.</p>'}
        <div class="row">
          ${open ? `<a class="btn" href="#/checks/run/${open.id}">Continue</a>` : ''}
          <button class="btn ${open ? 'secondary' : ''} start" data-id="${t.id}">${t.runs.length ? 'Start another' : 'Start'}</button>
        </div>
      </section>`;
  }).join('')}</div>`;

  box.querySelectorAll('.start').forEach((b) => b.onclick = async () => {
    b.disabled = true;
    try { location.hash = `#/checks/run/${await rpc('app_checklist_start', { p_template: b.dataset.id })}`; }
    catch (err) { b.disabled = false; toast(friendlyError(err), 'error'); }
  });
}

// ---------------------------------------------------------------- Fill in
async function runView(el, me, id) {
  el.innerHTML = '<p class="muted">Loading…</p>';
  let run;
  try { run = await rpc('app_checklist_run_get', { p_run: id }); } catch (err) { el.innerHTML = `<div class="alert error">${esc(friendlyError(err))}</div>`; return; }
  const locked = !!run.completed_at;

  el.innerHTML = `
    <p class="crumb"><a href="#/checks">Checks</a></p>
    <div class="page-head">
      <div>
        <h1>${esc(run.template_name)}</h1>
        <p class="muted" style="margin:0">Started ${ukDateTime(run.started_at)} by ${esc(run.started_by)}${locked ? `. Completed ${ukDateTime(run.completed_at)} by ${esc(run.completed_by)}` : ''}</p>
      </div>
      ${run.can_discard ? '<button class="btn secondary" id="discard">Discard</button>' : ''}
    </div>
    ${run.description ? `<p class="muted">${esc(run.description)}</p>` : ''}
    <div class="run-progress" aria-hidden="true"><span id="bar"></span></div>
    <p class="run-count" id="count"></p>
    <ol class="check-items">${run.items.map((it) => itemHtml(it, locked)).join('')}</ol>
    ${locked ? summaryHtml(run) : `
      <div class="panel"><div class="panel-body">
        <label for="notes" style="margin-top:0">Notes <span class="muted">(optional)</span></label>
        <textarea id="notes" rows="2" placeholder="Anything the next person should know">${esc(run.notes || '')}</textarea>
      </div></div>
      <div class="form-foot"><button class="btn" id="complete">Complete checks</button><a class="btn secondary" href="#/checks">Save and finish later</a></div>`}`;

  let summary = run.summary;
  const progress = () => {
    el.querySelector('#bar').style.width = `${summary.total ? (summary.answered / summary.total) * 100 : 0}%`;
    el.querySelector('#count').textContent = `${summary.answered} of ${summary.total} done${summary.out_of_range.length ? `, ${summary.out_of_range.length} reading${summary.out_of_range.length === 1 ? '' : 's'} out of range` : ''}`;
  };
  progress();
  if (locked) return;

  async function save(li, payload) {
    li.classList.add('saving');
    try {
      const r = await rpc('app_checklist_answer', { p_run: run.id, p_item: li.dataset.id, p_note: li.querySelector('.note input')?.value || '', p_clear: false, p_done: null, p_value: null, ...payload });
      summary = r.summary;
      li.classList.toggle('oor', !!r.out_of_range);
      li.classList.add('answered');
      progress();
    } catch (err) { toast(friendlyError(err), 'error'); }
    li.classList.remove('saving');
  }

  el.querySelectorAll('.check-item').forEach((li) => {
    const kind = li.dataset.kind;
    if (kind === 'tick') {
      li.querySelectorAll('.yn button').forEach((b) => b.onclick = () => {
        const done = b.dataset.v === 'yes';
        li.querySelectorAll('.yn button').forEach((x) => x.setAttribute('aria-pressed', x === b));
        li.classList.toggle('no', !done);
        li.querySelector('.note').hidden = done && !li.querySelector('.note input').value;
        if (!done) li.querySelector('.note input').focus();
        save(li, { p_done: done });
      });
      li.querySelector('.note input').addEventListener('change', () => {
        const pressed = li.querySelector('.yn button[aria-pressed="true"]');
        if (pressed) save(li, { p_done: pressed.dataset.v === 'yes' });
      });
    } else {
      const input = li.querySelector('.reading input');
      const warn = li.querySelector('.range-warn');
      const check = () => {
        const v = input.value.trim() === '' ? null : Number(input.value.replace(',', '.'));
        const min = li.dataset.min === '' ? null : Number(li.dataset.min);
        const max = li.dataset.max === '' ? null : Number(li.dataset.max);
        const bad = v != null && ((min != null && v < min) || (max != null && v > max));
        warn.hidden = !bad;
        li.classList.toggle('oor', bad);
        return v;
      };
      input.addEventListener('input', check);
      input.addEventListener('change', () => {
        const v = check();
        if (v == null) {
          rpc('app_checklist_answer', { p_run: run.id, p_item: li.dataset.id, p_done: null, p_value: null, p_note: '', p_clear: true })
            .then((r) => { summary = r.summary; li.classList.remove('answered'); progress(); }).catch((err) => toast(friendlyError(err), 'error'));
        } else if (Number.isNaN(v)) { toast('Enter a number, e.g. 7.4', 'error'); }
        else save(li, { p_value: v });
      });
      li.querySelector('.note input').addEventListener('change', () => { const v = check(); if (v != null && !Number.isNaN(v)) save(li, { p_value: v }); });
      li.querySelector('.add-note')?.addEventListener('click', (e) => { e.target.hidden = true; li.querySelector('.note').hidden = false; li.querySelector('.note input').focus(); });
    }
  });

  el.querySelector('#discard')?.addEventListener('click', async () => {
    if (!confirm('Discard this checklist? Everything entered on it will be removed.')) return;
    try { await rpc('app_checklist_discard', { p_run: run.id }); toast('Checklist discarded.'); location.hash = '#/checks'; }
    catch (err) { toast(friendlyError(err), 'error'); }
  });

  el.querySelector('#complete').onclick = async (e) => {
    const missing = summary.total - summary.answered;
    if (missing && !confirm(`${missing} ${missing === 1 ? 'item hasn\'t' : 'items haven\'t'} been answered. Complete anyway?`)) return;
    e.target.disabled = true;
    try {
      await rpc('app_checklist_complete', { p_run: run.id, p_notes: el.querySelector('#notes').value });
      toast(summary.out_of_range.length || summary.not_done.length ? 'Checks saved. Problems are listed below.' : 'All checks complete.');
      runView(el, me, id);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) { e.target.disabled = false; toast(friendlyError(err), 'error'); }
  };
}

function itemHtml(it, locked) {
  const answered = it.kind === 'tick' ? it.done != null : it.value != null;
  const cls = ['check-item', answered ? 'answered' : '', it.out_of_range ? 'oor' : '', it.kind === 'tick' && it.done === false ? 'no' : ''].join(' ');
  const who = answered && it.answered_by ? `<span class="who">${esc(it.answered_by)} ${ukTime(it.answered_at)}</span>` : '';
  const range = rangeText(it.min, it.max, it.unit);
  if (it.kind === 'tick') {
    return `
      <li class="${cls}" data-id="${it.id}" data-kind="tick">
        <div class="ci-main">
          <div class="ci-label">${esc(it.label)}</div>
          ${it.hint ? `<div class="ci-hint">${esc(it.hint)}</div>` : ''}
          ${who}
        </div>
        <div class="yn" role="group" aria-label="${esc(it.label)}">
          <button type="button" data-v="yes" aria-pressed="${it.done === true}" ${locked ? 'disabled' : ''}>✓ Done</button>
          <button type="button" data-v="no" aria-pressed="${it.done === false}" ${locked ? 'disabled' : ''}>✕ Not done</button>
        </div>
        <div class="note" ${it.note || it.done === false ? '' : 'hidden'}>
          <input placeholder="Why not, or what's been done about it" value="${esc(it.note || '')}" ${locked ? 'disabled' : ''} aria-label="Note for ${esc(it.label)}">
        </div>
      </li>`;
  }
  return `
    <li class="${cls}" data-id="${it.id}" data-kind="reading" data-min="${it.min ?? ''}" data-max="${it.max ?? ''}">
      <div class="ci-main">
        <div class="ci-label">${esc(it.label)}</div>
        <div class="ci-hint">${range ? `Expected ${esc(range)}` : ''}${it.hint ? `${range ? '. ' : ''}${esc(it.hint)}` : ''}</div>
        ${who}
      </div>
      <div class="reading">
        <input type="text" inputmode="decimal" autocomplete="off" value="${esc(fmt(it.value))}" placeholder="–" ${locked ? 'disabled' : ''} aria-label="${esc(it.label)}${it.unit ? ` in ${esc(it.unit)}` : ''}">
        <span class="unit">${esc(it.unit || '')}</span>
      </div>
      <div class="range-warn" ${it.out_of_range ? '' : 'hidden'}>Outside the expected range. Follow your pool procedures and <a href="#/maintenance/new">report an issue</a> if needed.</div>
      ${!locked && !it.note ? '<button type="button" class="link-btn add-note">Add a note</button>' : ''}
      <div class="note" ${it.note ? '' : 'hidden'}><input placeholder="Note" value="${esc(it.note || '')}" ${locked ? 'disabled' : ''} aria-label="Note for ${esc(it.label)}"></div>
    </li>`;
}

function summaryHtml(run) {
  const s = run.summary;
  const issues = s.out_of_range.length + s.not_done.length + s.missing.length;
  return `
    <div class="panel run-summary ${issues ? 'has-issues' : 'clean'}">
      <div class="panel-body">
        ${issues ? `
          ${s.out_of_range.length ? `<h3>Out of range</h3><ul>${s.out_of_range.map((o) => `<li>${esc(o.label)}: <b>${fmt(o.value)}${o.unit ? ` ${esc(o.unit)}` : ''}</b> (expected ${esc(rangeText(o.min, o.max, o.unit))})</li>`).join('')}</ul>` : ''}
          ${s.not_done.length ? `<h3>Not done</h3><ul>${s.not_done.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
          ${s.missing.length ? `<h3>Not answered</h3><ul>${s.missing.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}`
        : '<div class="all-clear">✓ Everything checked and within range.</div>'}
        ${run.notes ? `<h3>Notes</h3><p style="white-space:pre-line;margin:0">${esc(run.notes)}</p>` : ''}
      </div>
    </div>`;
}

// Text for pasting into a handover.
export function checksSummaryText(templates) {
  const lines = { pool: [], other: [] };
  for (const t of templates) {
    const bucket = /pool|water|spa|tub/i.test(t.name) ? lines.pool : lines.other;
    if (!t.runs.length) { bucket.push(`${t.name}: not done.`); continue; }
    for (const r of t.runs) {
      const s = r.summary;
      const head = r.completed_at ? `${t.name} ${ukTime(r.completed_at)} (${r.completed_by})` : `${t.name}: started ${ukTime(r.started_at)} by ${r.started_by}, not finished (${s.answered}/${s.total})`;
      const bits = [];
      if (s.out_of_range.length) bits.push(`out of range: ${s.out_of_range.map((o) => `${o.label} ${fmt(o.value)}${o.unit ? ` ${o.unit}` : ''}`).join(', ')}`);
      if (s.not_done.length) bits.push(`not done: ${s.not_done.join(', ')}`);
      if (r.completed_at && s.missing.length) bits.push(`${s.missing.length} not answered`);
      bucket.push(`${head}${bits.length ? ` – ${bits.join('; ')}` : r.completed_at ? ' – all OK' : ''}.`);
    }
  }
  return { pool: lines.pool.join('\n'), other: lines.other.join('\n') };
}

// ---------------------------------------------------------------- History
async function historyView(el, me) {
  el.innerHTML = `
    <p class="crumb"><a href="#/checks">Checks</a></p>
    <h1>Past checks</h1>
    <form class="search-bar" id="f" style="grid-template-columns:repeat(3,minmax(0,1fr))">
      <div><label for="tpl">Checklist</label><select id="tpl"><option value="">All checklists</option></select></div>
      <div><label for="from">From</label><input id="from" type="date"></div>
      <div><label for="to">To</label><input id="to" type="date" value="${londonToday()}"></div>
    </form>
    <div id="out" style="margin-top:1rem"><p class="muted">Loading…</p></div>`;
  const today = await rpc('app_checklists_today').catch(() => []);
  el.querySelector('#tpl').insertAdjacentHTML('beforeend', today.map((t) => `<option value="${t.id}">${esc(t.name)}</option>`).join(''));
  const d = new Date(); d.setDate(d.getDate() - 14);
  el.querySelector('#from').value = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(d);

  const out = el.querySelector('#out');
  async function load() {
    let runs;
    try {
      runs = await rpc('app_checklist_runs', { p_from: el.querySelector('#from').value || null, p_to: el.querySelector('#to').value || null, p_template: el.querySelector('#tpl').value || null });
    } catch (err) { out.innerHTML = `<div class="alert error">${esc(friendlyError(err))}</div>`; return; }
    if (!runs.length) { out.innerHTML = '<div class="empty"><p>No checks in this period.</p></div>'; return; }
    let day = '';
    out.innerHTML = `<ol class="activity">${runs.map((r) => {
      const head = r.shift_date !== day ? `<li class="day">${new Date(r.shift_date + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}</li>` : '';
      day = r.shift_date;
      const st = runStatus(r);
      return `${head}<li class="act"><time>${ukTime(r.started_at)}</time>
        <div><a href="#/checks/run/${r.id}">${esc(r.template_name)}</a> <span class="chk ${st.cls}">${esc(st.text)}</span>
        <span class="muted"> ${esc(r.completed_by || r.started_by)}</span></div></li>`;
    }).join('')}</ol>`;
  }
  el.querySelector('#f').addEventListener('input', load);
  load();
}

// ---------------------------------------------------------------- Editor (admins)
async function editorView(el, me, id) {
  el.innerHTML = '<p class="muted">Loading…</p>';
  let all;
  try { all = await rpc('app_checklist_templates'); } catch (err) { el.innerHTML = `<div class="alert error">${esc(friendlyError(err))}</div>`; return; }

  if (!id) {
    el.innerHTML = `
      <p class="crumb"><a href="#/checks">Checks</a></p>
      <div class="page-head"><h1>Edit checklists</h1><a class="btn" href="#/checks/edit/new">New checklist</a></div>
      <p class="muted">Changes apply to checks started from now on. Past checks keep the items they were done with.</p>
      <div class="notice-list">${all.map((t, n) => `
        <div class="notice ${t.active ? '' : 'expired'}" data-id="${t.id}">
          <div class="notice-top"><h3>${esc(t.name)}</h3>${t.active ? '' : '<span class="badge">Switched off</span>'}</div>
          <div class="notice-meta"><span>${t.items.length} items: ${esc(t.items.slice(0, 4).map((i) => i.label).join(', '))}${t.items.length > 4 ? '…' : ''}</span></div>
          <div class="notice-actions">
            <a class="btn small" href="#/checks/edit/${t.id}">Edit</a>
            <button class="btn small secondary up" ${n === 0 ? 'disabled' : ''} aria-label="Move up">↑</button>
            <button class="btn small secondary down" ${n === all.length - 1 ? 'disabled' : ''} aria-label="Move down">↓</button>
          </div>
        </div>`).join('')}</div>`;
    const move = async (from, to) => {
      const ids = all.map((t) => t.id); const [x] = ids.splice(from, 1); ids.splice(to, 0, x);
      try { await rpc('app_checklist_template_order', { p_ids: ids }); editorView(el, me, null); } catch (err) { toast(friendlyError(err), 'error'); }
    };
    el.querySelectorAll('.notice').forEach((card, n) => {
      card.querySelector('.up').onclick = () => move(n, n - 1);
      card.querySelector('.down').onclick = () => move(n, n + 1);
    });
    return;
  }

  const t = id === 'new' ? { id: null, name: '', description: '', active: true, items: [] } : all.find((x) => x.id === id);
  if (!t) { el.innerHTML = '<div class="alert error">That checklist no longer exists.</div>'; return; }

  el.innerHTML = `
    <p class="crumb"><a href="#/checks/edit">Edit checklists</a></p>
    <h1>${t.id ? 'Edit checklist' : 'New checklist'}</h1>
    <form id="tf" class="ho-form" style="max-width:980px">
      <div class="panel"><div class="panel-body">
        <div class="two">
          <div><label for="name">Name</label><input id="name" required maxlength="80" value="${esc(t.name)}" placeholder="e.g. Pool checks"></div>
          <div><label for="desc">Short description</label><input id="desc" value="${esc(t.description)}" placeholder="e.g. Every 2 hours while the pool is open"></div>
        </div>
        <label class="check" style="margin-top:.9rem"><input type="checkbox" id="active" ${t.active ? 'checked' : ''}><span><b>In use</b><br><span class="muted">Switch off to hide it from the Checks page without losing its history.</span></span></label>
      </div></div>
      <div class="panel">
        <div class="panel-head"><h2>Items</h2><span class="muted">Tick = done or not done. Reading = a number, with an optional expected range.</span></div>
        <div class="panel-body"><ol class="item-editor" id="items"></ol>
          <div class="row"><button type="button" class="btn secondary small" id="addTick">Add a tick item</button><button type="button" class="btn secondary small" id="addReading">Add a reading</button></div>
        </div>
      </div>
      <div class="form-foot"><button class="btn" type="submit">Save checklist</button><a class="btn secondary" href="#/checks/edit">Cancel</a></div>
    </form>`;

  const list = el.querySelector('#items');
  const row = (it = { kind: 'tick' }) => {
    const li = document.createElement('li');
    li.className = `ie-row is-${it.kind}`;
    li.dataset.id = it.id || '';
    li.innerHTML = `
      <div class="ie-grip">
        <button type="button" class="ie-up" aria-label="Move up">↑</button>
        <button type="button" class="ie-down" aria-label="Move down">↓</button>
      </div>
      <div class="ie-fields">
        <input class="ie-label" placeholder="${it.kind === 'reading' ? 'e.g. Main pool – pH' : 'e.g. Fire exits clear'}" value="${esc(it.label || '')}" aria-label="Item">
        <select class="ie-kind" aria-label="Type"><option value="tick" ${it.kind === 'tick' ? 'selected' : ''}>Tick</option><option value="reading" ${it.kind === 'reading' ? 'selected' : ''}>Reading</option></select>
        <div class="ie-reading">
          <label><small>Lowest OK</small><input class="ie-min" inputmode="decimal" placeholder="None" value="${esc(fmt(it.min))}"></label>
          <label><small>Highest OK</small><input class="ie-max" inputmode="decimal" placeholder="None" value="${esc(fmt(it.max))}"></label>
          <label><small>Unit</small><input class="ie-unit" placeholder="e.g. mg/l" value="${esc(it.unit || '')}"></label>
        </div>
        <input class="ie-hint" placeholder="Hint (optional)" value="${esc(it.hint || '')}" aria-label="Hint">
      </div>
      <button type="button" class="photo-del ie-del" aria-label="Remove item">✕</button>`;
    li.querySelector('.ie-kind').onchange = (e) => { li.classList.toggle('is-reading', e.target.value === 'reading'); li.classList.toggle('is-tick', e.target.value === 'tick'); };
    li.querySelector('.ie-del').onclick = () => li.remove();
    li.querySelector('.ie-up').onclick = () => li.previousElementSibling && list.insertBefore(li, li.previousElementSibling);
    li.querySelector('.ie-down').onclick = () => li.nextElementSibling && list.insertBefore(li.nextElementSibling, li);
    list.appendChild(li);
    return li;
  };
  t.items.forEach(row);
  if (!t.items.length) row();
  el.querySelector('#addTick').onclick = () => row({ kind: 'tick' }).querySelector('.ie-label').focus();
  el.querySelector('#addReading').onclick = () => row({ kind: 'reading' }).querySelector('.ie-label').focus();

  el.querySelector('#tf').onsubmit = async (e) => {
    e.preventDefault();
    const num = (v) => (v.trim() === '' ? '' : String(Number(v.replace(',', '.'))));
    const items = [...list.children].map((li) => ({
      id: li.dataset.id || null, label: li.querySelector('.ie-label').value, kind: li.querySelector('.ie-kind').value,
      min: num(li.querySelector('.ie-min').value), max: num(li.querySelector('.ie-max').value),
      unit: li.querySelector('.ie-unit').value, hint: li.querySelector('.ie-hint').value,
    })).filter((i) => i.label.trim());
    if (items.some((i) => i.min === 'NaN' || i.max === 'NaN')) { toast('Min and max must be numbers.', 'error'); return; }
    try {
      await rpc('app_checklist_template_save', { p_id: t.id, p_name: el.querySelector('#name').value, p_description: el.querySelector('#desc').value, p_active: el.querySelector('#active').checked, p_items: items });
      toast('Checklist saved.');
      location.hash = '#/checks/edit';
    } catch (err) { toast(friendlyError(err), 'error'); }
  };
}
