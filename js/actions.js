// Actions: jobs people give each other, with or without a handover.
// Anyone can assign an action to a colleague (or to anyone), with a priority and an
// optional due date. Actions written in handovers show here too. The person it's for
// sees it on their dashboard and in the menu badge, and gets a phone alert if they've
// turned those on.

import { rpc } from './supabase.js?v=47';
import { newRef } from './outbox.js?v=47';
import { esc, toast, friendlyError, ukDate, ukDateTime, PRIORITY_LABELS, priorityBadge, isManagerRole } from './utils.js?v=47';

const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const londonToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(new Date());
const addDays = (iso, n) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const firstName = (name) => String(name || '').split(' ')[0];

const TABS = [['mine', 'For me'], ['given', "I've assigned"], ['all', 'Everyone'], ['done', 'Done recently']];

export async function viewActions(el, rest, me) {
  const tabKey = TABS.some(([k]) => k === rest[0]) ? rest[0] : null;
  el.innerHTML = `
    <div class="page-head"><h1>Actions</h1></div>
    <form id="newAction" class="panel act-new" autocomplete="off">
      <div class="panel-head"><h2>Assign an action</h2></div>
      <div class="panel-body">
        <label for="naDesc" class="sr-only">What needs doing?</label>
        <textarea id="naDesc" rows="2" maxlength="500" required placeholder="What needs doing? e.g. Chase the plumber about the spa shower quote"></textarea>
        <div class="act-new-row">
          <div><label for="naWho">For</label><select id="naWho"><option value="">Anyone</option></select></div>
          <div><label for="naPri">Priority</label><select id="naPri">${Object.entries(PRIORITY_LABELS).map(([k, l]) => `<option value="${k}" ${k === 'medium' ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
          <div class="act-due"><label for="naDue">Due <span class="muted">(optional)</span></label>
            <input id="naDue" type="date" min="${londonToday()}" max="${addDays(londonToday(), 366)}">
            <div class="chips quick-dates" role="group" aria-label="Quick due dates">
              <button type="button" class="chip" data-due="0" aria-pressed="false">Today</button>
              <button type="button" class="chip" data-due="1" aria-pressed="false">Tomorrow</button>
              <button type="button" class="chip" data-due="7" aria-pressed="false">In a week</button>
            </div></div>
          <button class="btn" type="submit" id="naSave">Assign</button>
        </div>
      </div>
    </form>
    <nav class="tabs" aria-label="Action views" id="actTabs"></nav>
    <div id="actBody"><p class="muted">Loading…</p></div>`;

  const body = el.querySelector('#actBody');
  let open, done = null, staff;
  try {
    [open, staff] = await Promise.all([rpc('app_actions_open', { p_mine: false }), rpc('app_staff_list')]);
  } catch (err) { body.innerHTML = `<div class="alert error">${esc(friendlyError(err))}</div>`; return; }
  staff = staff.filter((s) => s.active);

  // --- the assign form
  const who = el.querySelector('#naWho');
  who.innerHTML += staff.map((s) => `<option value="${s.id}">${esc(s.full_name || s.username)}${s.id === me.id ? ' (me)' : ''}</option>`).join('');
  const due = el.querySelector('#naDue');
  const chips = [...el.querySelectorAll('.act-new .chip')];
  const syncChips = () => chips.forEach((c) => c.setAttribute('aria-pressed', String(due.value === addDays(londonToday(), Number(c.dataset.due)))));
  chips.forEach((c) => c.onclick = () => {
    const v = addDays(londonToday(), Number(c.dataset.due));
    due.value = due.value === v ? '' : v; syncChips();
  });
  due.addEventListener('input', syncChips);
  let ref = newRef();
  el.querySelector('#newAction').onsubmit = async (e) => {
    e.preventDefault();
    const btn = el.querySelector('#naSave');
    btn.disabled = true;
    try {
      await rpc('app_action_create', {
        p_ref: ref, p_description: el.querySelector('#naDesc').value, p_assignee: who.value || null,
        p_priority: el.querySelector('#naPri').value, p_due: due.value || null,
      });
      const person = staff.find((s) => s.id === who.value);
      toast(!person ? 'Action added for anyone to pick up.' : person.id === me.id ? 'Action added to your list.' : `Action assigned to ${firstName(person.full_name)}.`);
      ref = newRef();
      e.target.reset(); syncChips();
      open = await rpc('app_actions_open', { p_mine: false });
      done = null;
      draw(person && person.id !== me.id ? 'given' : tab);
    } catch (err) { toast(friendlyError(err), 'error'); }
    btn.disabled = false;
  };

  // --- the lists
  const canEdit = (a) => !a.handover_id && (a.created_by === me.id || isManagerRole(me.role));
  const canDelete = (a) => isManagerRole(me.role) || (!a.handover_id && a.created_by === me.id);
  const groups = () => ({
    mine: open.filter((a) => a.assignee_id === me.id),
    given: open.filter((a) => (a.assigned_by === me.id || a.created_by === me.id) && a.assignee_id !== me.id),
    all: open,
  });
  let tab = tabKey || (groups().mine.length ? 'mine' : 'all');

  async function draw(next = tab) {
    tab = next;
    const g = groups();
    const count = { mine: g.mine.length, given: g.given.length, all: g.all.length };
    el.querySelector('#actTabs').innerHTML = TABS.map(([k, l]) =>
      `<a href="#/actions/${k}" data-tab="${k}" class="${k === tab ? 'active' : ''}" ${k === tab ? 'aria-current="page"' : ''}>${l}${count[k] ? ` <span class="tab-count">${count[k]}</span>` : ''}</a>`).join('');
    if (tab === 'done') {
      if (!done) {
        body.innerHTML = '<p class="muted">Loading…</p>';
        try { done = await rpc('app_actions_done', { p_days: 7 }); } catch (err) { body.innerHTML = `<div class="alert error">${esc(friendlyError(err))}</div>`; return; }
      }
      body.innerHTML = done.length
        ? panel(`Done in the last 7 days`, done)
        : '<div class="all-clear">Nothing ticked off in the last 7 days.</div>';
    } else {
      const items = g[tab];
      if (!items.length) {
        body.innerHTML = `<div class="all-clear">${{
          mine: '✓ Nothing assigned to you. Use the form above to give someone an action.',
          given: "You haven't assigned any open actions to anyone else.",
          all: '✓ No open actions.',
        }[tab]}</div>`;
      } else if (tab === 'all') {
        const unassigned = items.filter((a) => !a.assignee_id);
        const assigned = items.filter((a) => a.assignee_id);
        body.innerHTML = (unassigned.length ? panel('For anyone to pick up', unassigned) : '') + (assigned.length ? panel('Assigned to someone', assigned) : '');
      } else {
        const overdue = items.filter((a) => a.overdue);
        const rest = items.filter((a) => !a.overdue);
        body.innerHTML = (overdue.length ? panel('Overdue', overdue, 'act-overdue') : '') + (rest.length ? panel(overdue.length ? 'Still to do' : tab === 'mine' ? 'Assigned to you' : 'Waiting on others', rest) : '');
      }
    }
    bind();
  }

  const panel = (title, items, cls = '') => `
    <div class="panel ${cls}"><div class="panel-head"><h2>${title}</h2><span class="muted">${plural(items.length, 'action')}</span></div>
      <div class="panel-body"><ul class="actions">${items.map(row).join('')}</ul></div></div>`;

  function dueLabel(a) {
    if (!a.due_date) return '';
    const today = londonToday();
    if (a.status === 'done') return `<span>Was due ${ukDate(a.due_date)}</span>`;
    if (a.due_date < today) return `<span class="due-late">Overdue, was due ${ukDate(a.due_date)}</span>`;
    if (a.due_date === today) return '<span class="due-today">Due today</span>';
    if (a.due_date === addDays(today, 1)) return '<span>Due tomorrow</span>';
    return `<span>Due ${ukDate(a.due_date)}</span>`;
  }

  function row(a) {
    const isDone = a.status === 'done';
    const from = a.handover_id
      ? `<a href="#/handovers/${a.handover_id}">From ${esc(firstName(a.handover_author))}'s handover, ${ukDate(a.shift_date)}</a>`
      : a.assigned_by_name && a.assignee_id
        ? `<span>Assigned by ${a.assigned_by === me.id ? 'you' : esc(a.assigned_by_name)}</span>`
        : a.created_by_name ? `<span>Added by ${a.created_by === me.id ? 'you' : esc(a.created_by_name)}</span>` : '';
    return `
      <li class="action ${isDone ? 'done' : ''} ${a.overdue ? 'is-overdue' : ''}" data-id="${a.id}">
        <label class="tick" title="${isDone ? 'Mark as not done' : 'Mark as done'}">
          <input type="checkbox" class="a-done" ${isDone ? 'checked' : ''} aria-label="Done: ${esc(a.description)}">
        </label>
        <div class="action-main">
          <div class="action-text">${esc(a.description)}</div>
          <div class="action-meta">
            ${priorityBadge(a.priority)}
            ${dueLabel(a)}
            ${isDone ? `<span>Done by ${a.completed_by === me.id ? 'you' : esc(a.completed_by_name || 'someone')} ${ukDateTime(a.completed_at)}</span>` : ''}
            ${from}
          </div>
          <div class="act-edit" hidden></div>
        </div>
        ${isDone ? '' : `
        <div class="act-side">
          <label class="sr-only" for="who-${a.id}">For</label>
          <select id="who-${a.id}" class="a-who" title="Who it's for">
            <option value="">Anyone</option>
            ${staff.map((s) => `<option value="${s.id}" ${s.id === a.assignee_id ? 'selected' : ''}>${esc(s.full_name || s.username)}${s.id === me.id ? ' (me)' : ''}</option>`).join('')}
            ${a.assignee_id && !staff.some((s) => s.id === a.assignee_id) ? `<option value="${a.assignee_id}" selected>${esc(a.assignee_name || 'Former member')}</option>` : ''}
          </select>
          ${canEdit(a) || canDelete(a) ? `<div class="act-btns">
            ${canEdit(a) ? '<button type="button" class="btn small secondary a-edit">Edit</button>' : ''}
            ${canDelete(a) ? '<button type="button" class="btn small secondary a-del">Delete</button>' : ''}
          </div>` : ''}
        </div>`}
      </li>`;
  }

  const find = (li) => [...open, ...(done || [])].find((x) => x.id === li.dataset.id);
  async function refresh(nextTab) {
    open = await rpc('app_actions_open', { p_mine: false });
    if (done) done = await rpc('app_actions_done', { p_days: 7 });
    draw(nextTab);
  }

  function bind() {
    body.querySelectorAll('.a-done').forEach((cb) => cb.onchange = async () => {
      const a = find(cb.closest('li'));
      try {
        await rpc('app_action_update', { p_id: a.id, p_status: cb.checked ? 'done' : 'open', p_assignee: a.assignee_id, p_priority: null });
        toast(cb.checked ? 'Action done.' : 'Action reopened.');
        if (cb.checked) done = null;
        await refresh();
      } catch (err) { cb.checked = !cb.checked; toast(friendlyError(err), 'error'); }
    });
    body.querySelectorAll('.a-who').forEach((sel) => sel.onchange = async () => {
      const a = find(sel.closest('li'));
      try {
        await rpc('app_action_update', { p_id: a.id, p_status: null, p_assignee: sel.value || null, p_priority: null });
        const person = staff.find((s) => s.id === sel.value);
        toast(!person ? 'Now for anyone to pick up.' : person.id === me.id ? 'Assigned to you.' : `Assigned to ${firstName(person.full_name)}.`);
        await refresh();
      } catch (err) { toast(friendlyError(err), 'error'); sel.value = a.assignee_id || ''; }
    });
    body.querySelectorAll('.a-del').forEach((btn) => btn.onclick = async () => {
      const a = find(btn.closest('li'));
      if (!confirm(a.handover_id ? 'Delete this action? It will also be removed from the handover.' : 'Delete this action?')) return;
      try { await rpc('app_action_delete', { p_id: a.id }); toast('Action deleted.'); await refresh(); }
      catch (err) { toast(friendlyError(err), 'error'); }
    });
    body.querySelectorAll('.a-edit').forEach((btn) => btn.onclick = () => {
      const li = btn.closest('li');
      const a = find(li);
      const box = li.querySelector('.act-edit');
      if (!box.hidden) { box.hidden = true; box.innerHTML = ''; return; }
      box.hidden = false;
      box.innerHTML = `
        <form class="act-edit-form">
          <label class="sr-only" for="ed-${a.id}">Action</label>
          <textarea id="ed-${a.id}" rows="2" maxlength="500" required>${esc(a.description)}</textarea>
          <div class="act-edit-row">
            <select class="e-pri" aria-label="Priority">${Object.entries(PRIORITY_LABELS).map(([k, l]) => `<option value="${k}" ${k === a.priority ? 'selected' : ''}>${l}</option>`).join('')}</select>
            <input class="e-due" type="date" aria-label="Due date" value="${a.due_date || ''}" max="${addDays(londonToday(), 366)}">
            <button class="btn small" type="submit">Save</button>
            <button class="btn small secondary e-cancel" type="button">Cancel</button>
          </div>
        </form>`;
      box.querySelector('textarea').focus();
      box.querySelector('.e-cancel').onclick = () => { box.hidden = true; box.innerHTML = ''; };
      box.querySelector('form').onsubmit = async (e) => {
        e.preventDefault();
        try {
          await rpc('app_action_edit', { p_id: a.id, p_description: box.querySelector('textarea').value,
            p_priority: box.querySelector('.e-pri').value, p_due: box.querySelector('.e-due').value || null });
          toast('Action updated.');
          await refresh();
        } catch (err) { toast(friendlyError(err), 'error'); }
      };
    });
    el.querySelectorAll('#actTabs a').forEach((a) => a.onclick = (e) => {
      e.preventDefault();
      history.replaceState(null, '', a.getAttribute('href'));
      draw(a.dataset.tab);
    });
  }

  draw();
}
