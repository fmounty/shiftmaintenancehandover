// Planned maintenance: recurring jobs (e.g. "clean strainer baskets every 2 weeks").

import { rpc } from './supabase.js?v=20';
import { esc, toast, friendlyError, ukDate, ukDateTime, AREA_LABELS } from './utils.js?v=20';

const UNITS = { day: ['day', 'days'], week: ['week', 'weeks'], month: ['month', 'months'] };
const GROUPS = [['overdue', 'Overdue'], ['today', 'Due today'], ['soon', 'Due in the next 7 days'], ['later', 'Later'], ['paused', 'Paused']];
const isManager = (me) => ['admin', 'duty_manager'].includes(me.role);
const londonToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(new Date());

const every = (t) => (t.every_n === 1 ? `Every ${UNITS[t.unit][0]}` : `Every ${t.every_n} ${UNITS[t.unit][1]}`);
export function dueText(t) {
  const n = t.days_until;
  if (!t.active) return 'Paused';
  if (n < 0) return `${-n} ${n === -1 ? 'day' : 'days'} overdue`;
  if (n === 0) return 'Due today';
  if (n === 1) return 'Due tomorrow';
  return `Due ${new Date(t.next_due + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}`;
}

export function viewPlanned(el, rest, me) {
  const [first, second] = rest;
  if (first === 'new' && isManager(me)) return formView(el, me, null);
  if (second === 'edit' && isManager(me)) return formView(el, me, first);
  if (first) return detailView(el, me, first);
  return listView(el, me);
}

// One job card, with an inline "Mark done" that can take a note.
export function jobCard(t, { compact = false } = {}) {
  return `
    <article class="job ${t.state}" data-id="${t.id}">
      <div class="job-main">
        <div class="job-title"><a href="#/planned/${t.id}">${esc(t.title)}</a></div>
        <div class="job-meta">
          <span class="due ${t.state}">${dueText(t)}</span>
          <span>${esc(AREA_LABELS[t.area])}${t.location ? `, ${esc(t.location)}` : ''}</span>
          ${compact ? '' : `<span>${every(t)}</span>`}
          ${!compact && t.last_done ? `<span>Last done ${ukDate(t.last_done.at)} by ${esc(t.last_done.by)}</span>` : ''}
        </div>
      </div>
      ${t.active ? `
        <div class="job-do">
          <button type="button" class="btn small done-btn">Mark done</button>
          <form class="done-form" hidden>
            <input placeholder="Note (optional)" aria-label="Note">
            <button class="btn small" type="submit">Save</button>
            <button class="btn small secondary cancel" type="button">Cancel</button>
          </form>
        </div>` : ''}
    </article>`;
}

export function bindJobCards(root, onDone) {
  root.querySelectorAll('.job').forEach((card) => {
    const btn = card.querySelector('.done-btn');
    const form = card.querySelector('.done-form');
    if (!btn) return;
    btn.onclick = () => { btn.hidden = true; form.hidden = false; form.querySelector('input').focus(); };
    form.querySelector('.cancel').onclick = () => { form.hidden = true; btn.hidden = false; };
    form.onsubmit = async (e) => {
      e.preventDefault();
      form.querySelector('button[type=submit]').disabled = true;
      try {
        const t = await rpc('app_pm_done', { p_id: card.dataset.id, p_note: form.querySelector('input').value });
        toast(`Done. Next due ${ukDate(t.next_due)}.`);
        card.classList.add('just-done');
        setTimeout(onDone, 500);
      } catch (err) { form.querySelector('button[type=submit]').disabled = false; toast(friendlyError(err), 'error'); }
    };
  });
}

export function plannedPanelHtml(list) {
  const due = list.filter((t) => t.state === 'overdue' || t.state === 'today');
  const soon = list.filter((t) => t.state === 'soon').length;
  if (!list.length) return '';
  return `
    <div class="panel">
      <div class="panel-head"><h2>Planned maintenance</h2><a href="#/planned">All jobs</a></div>
      <div class="panel-body">
        ${due.length ? `<div class="job-list compact">${due.map((t) => jobCard(t, { compact: true })).join('')}</div>`
          : '<div class="all-clear">✓ Nothing due today.</div>'}
        ${soon ? `<p class="muted" style="margin:.6rem 0 0">${soon} more due in the next 7 days.</p>` : ''}
      </div>
    </div>`;
}

async function listView(el, me) {
  el.innerHTML = `
    <div class="page-head">
      <div>
        <h1>Planned maintenance</h1>
        <p class="muted" style="margin:0">Recurring jobs. Mark each one done and the next date is set for you.</p>
      </div>
      ${isManager(me) ? '<a class="btn" href="#/planned/new">Add a job</a>' : ''}
    </div>
    <div id="jobs"><p class="muted">Loading…</p></div>`;
  const box = el.querySelector('#jobs');
  let list;
  try { list = await rpc('app_pm_list'); } catch (err) { box.innerHTML = `<div class="alert error">${esc(friendlyError(err))}</div>`; return; }
  if (!list.length) {
    box.innerHTML = `<div class="empty"><p>No planned jobs yet. Add the recurring work you do, such as cleaning strainer baskets every 2 weeks or servicing gym equipment monthly, and the app will tell you when each is due.</p>
      ${isManager(me) ? '<a class="btn" href="#/planned/new">Add the first job</a>' : ''}</div>`;
    return;
  }
  box.innerHTML = GROUPS.map(([state, label]) => {
    const items = list.filter((t) => t.state === state);
    if (!items.length) return '';
    return `<section class="job-group ${state}"><h2>${label} <span class="muted">${items.length}</span></h2>
      <div class="job-list">${items.map((t) => jobCard(t)).join('')}</div></section>`;
  }).join('');
  bindJobCards(box, () => listView(el, me));
}

async function detailView(el, me, id) {
  el.innerHTML = '<p class="muted">Loading…</p>';
  let t, hist;
  try {
    const [list, h] = await Promise.all([rpc('app_pm_list'), rpc('app_pm_history', { p_id: id })]);
    t = list.find((x) => x.id === id); hist = h;
  } catch (err) { el.innerHTML = `<div class="alert error">${esc(friendlyError(err))}</div>`; return; }
  if (!t) { el.innerHTML = '<div class="alert error">That job no longer exists.</div>'; return; }

  el.innerHTML = `
    <p class="crumb"><a href="#/planned">Planned maintenance</a></p>
    <div class="page-head">
      <div>
        <div class="muted">${esc(AREA_LABELS[t.area])}${t.location ? `, ${esc(t.location)}` : ''}</div>
        <h1>${esc(t.title)}</h1>
        <div class="job-meta"><span class="due ${t.state}">${dueText(t)}</span><span>${every(t)}</span></div>
      </div>
      ${t.can_edit ? `<div class="row"><a class="btn secondary" href="#/planned/${t.id}/edit">Edit</a><button class="btn secondary" id="del">Delete</button></div>` : ''}
    </div>
    ${t.notes ? `<div class="panel"><div class="panel-body ho-body"><p>${esc(t.notes)}</p></div></div>` : ''}
    ${t.active ? `<div class="job-list" style="margin-bottom:1.25rem">${jobCard(t, { compact: true })}</div>` : ''}
    <div class="panel">
      <div class="panel-head"><h2>History</h2></div>
      <div class="panel-body">
        ${hist.length ? `<ul class="readers">${hist.map((h) => `
          <li><span><b>${esc(h.by)}</b>${h.late_days ? ` <span class="badge high">${h.late_days} ${h.late_days === 1 ? 'day' : 'days'} late</span>` : ''}${h.note ? `<br><span class="muted">${esc(h.note)}</span>` : ''}</span>
          <span class="muted">${ukDateTime(h.done_at)}</span></li>`).join('')}</ul>`
          : '<p class="muted" style="margin:0">Not done yet.</p>'}
      </div>
    </div>`;
  bindJobCards(el, () => detailView(el, me, id));
  el.querySelector('#del')?.addEventListener('click', async () => {
    if (!confirm(`Delete "${t.title}" and its history? To stop it for now, edit it and untick "In use" instead.`)) return;
    try { await rpc('app_pm_delete', { p_id: t.id }); toast('Job deleted.'); location.hash = '#/planned'; }
    catch (err) { toast(friendlyError(err), 'error'); }
  });
}

async function formView(el, me, id) {
  el.innerHTML = '<p class="muted">Loading…</p>';
  let t = { title: '', area: '', location: '', notes: '', every_n: 1, unit: 'week', next_due: londonToday(), active: true };
  if (id) {
    try { t = (await rpc('app_pm_list')).find((x) => x.id === id); } catch (err) { el.innerHTML = `<div class="alert error">${esc(friendlyError(err))}</div>`; return; }
    if (!t) { el.innerHTML = '<div class="alert error">That job no longer exists.</div>'; return; }
  }
  el.innerHTML = `
    <p class="crumb"><a href="${id ? `#/planned/${id}` : '#/planned'}">${id ? 'Back to job' : 'Planned maintenance'}</a></p>
    <h1>${id ? 'Edit job' : 'Add a planned job'}</h1>
    <form id="pf" class="ho-form">
      <div class="panel"><div class="panel-body">
        <label for="title" style="margin-top:0">What needs doing</label>
        <input id="title" required maxlength="140" value="${esc(t.title)}" placeholder="e.g. Clean pool strainer baskets">
        <div class="two">
          <div><label for="area">Area</label><select id="area" required><option value="">Choose…</option>${Object.entries(AREA_LABELS).map(([k, l]) => `<option value="${k}" ${t.area === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
          <div><label for="location">Exact spot <span class="muted">(optional)</span></label><input id="location" value="${esc(t.location)}" placeholder="e.g. Plant room"></div>
        </div>
        <div class="three" style="grid-template-columns:1fr 1fr 1.4fr">
          <div><label for="every">Repeat every</label><input id="every" type="number" min="1" max="365" required value="${t.every_n}"></div>
          <div><label for="unit">&nbsp;</label><select id="unit">${Object.entries(UNITS).map(([k, [one, many]]) => `<option value="${k}" ${t.unit === k ? 'selected' : ''}>${many}</option>`).join('')}</select></div>
          <div><label for="due">Next due</label><input id="due" type="date" required value="${t.next_due}"></div>
        </div>
        <label for="notes">How to do it <span class="muted">(optional)</span></label>
        <textarea id="notes" rows="3" placeholder="Steps, parts, who to call">${esc(t.notes)}</textarea>
        <label class="check" style="margin-top:.9rem"><input type="checkbox" id="active" ${t.active ? 'checked' : ''}><span><b>In use</b><br><span class="muted">Untick to pause it without losing its history.</span></span></label>
      </div></div>
      <div class="form-foot"><button class="btn" type="submit">${id ? 'Save changes' : 'Add job'}</button><a class="btn secondary" href="${id ? `#/planned/${id}` : '#/planned'}">Cancel</a></div>
    </form>`;
  el.querySelector('#pf').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const newId = await rpc('app_pm_save', {
        p_id: id, p_title: el.querySelector('#title').value, p_area: el.querySelector('#area').value, p_location: el.querySelector('#location').value,
        p_notes: el.querySelector('#notes').value, p_every: Number(el.querySelector('#every').value), p_unit: el.querySelector('#unit').value,
        p_next_due: el.querySelector('#due').value, p_active: el.querySelector('#active').checked,
      });
      toast(id ? 'Job updated.' : 'Job added.');
      location.hash = `#/planned/${newId}`;
    } catch (err) { toast(friendlyError(err), 'error'); }
  };
}
