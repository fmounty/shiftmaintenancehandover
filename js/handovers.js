// Step 2 – shift handovers: list, write/edit, read and acknowledge, open actions.

import { rpc, notifyFlaggedIssue } from './supabase.js?v=36';
import { queueHandover, queueIssue, isOfflineError, newRef } from './outbox.js?v=36';
import { photoPicker } from './photos.js?v=36';
import { esc, toast, friendlyError, ukDate, ukTime, ukDateTime, PRIORITY_LABELS, priorityBadge, isManagerRole, sensitiveNotice, AREA_LABELS, STATUS_LABELS, SENSITIVE_NOTE_SHORT } from './utils.js?v=36';

// The handover's sections, in the order they appear. 'maintenance_notes' sits with the
// maintenance issue cards; 'member_experience_notes' sits with the % score.
const SECTIONS = [
  ['star_of_shift', 'Star of the shift', 'A team member who went above and beyond, and what they did'],
  ['health_safety', 'Health & Safety', 'Accidents, first aid, hazards, alarms or drills. A brief note only, e.g. "Slip on poolside, no injury, incident form done". No names or medical details.'],
  ['club_walks', 'Hourly club walks & findings', 'What you found on your walks and what you did about it'],
  ['cleaning_standards', 'Cleaning & Club Standards', 'Areas not up to standard, cleaning missed or done, presentation'],
  ['pools_spa', 'Pools & Spa', 'Readings, closures, temperatures, anything unusual'],
  ['gym_groupex', 'Gym & GroupEx', 'Classes cancelled or covered, busy times, equipment out of use'],
  ['maintenance_notes', 'Maintenance', 'Anything maintenance-related the next shift should know. Report faults below so they go on the Maintenance log.'],
  ['deliveries', 'Deliveries', "What arrived, what's still expected, and where it's been put"],
  ['member_experience_notes', 'Member Experience', 'Feedback, compliments, complaints (no names)'],
  ['energy_utilities', 'Energy & Utilities', 'Meter readings, lights or heating left on, anything wasting energy'],
];
// Boxes from before December 2026. Older handovers still show them.
const LEGACY_SECTIONS = [
  ['actions_completed', 'Done this shift'],
  ['member_incidents', 'Member incidents'],
  ['first_aid', 'First aid given'],
  ['pool_checks', 'Pool checks'],
  ['opening_closing_checks', 'Opening and closing checks'],
  ['other_notes', 'Anything else to know'],
];
const SECTION = Object.fromEntries(SECTIONS.map(([k, l, h]) => [k, { label: l, hint: h }]));

const londonToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(new Date());
const londonTimeNow = () => new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());
// Club shift patterns, UK time. Weekend = Saturday and Sunday.
const SHIFTS = {
  weekday: { early: ['05:30', '14:00'], late: ['14:00', '22:00'] },
  weekend: { early: ['06:30', '14:30'], late: ['13:00', '21:00'] },
};
const isWeekend = (iso) => [0, 6].includes(new Date(`${iso}T12:00:00Z`).getUTCDay());
const shiftTimes = (iso, which) => SHIFTS[isWeekend(iso) ? 'weekend' : 'weekday'][which];
const toMins = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const dayBefore = (iso) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); };

// Which shift is probably being handed over, from when the handover is written.
// Closer to the early shift's finish than the late shift's: early. After midnight
// (before 04:00): the previous day's late shift.
function guessShift() {
  const now = toMins(londonTimeNow());
  let date = londonToday();
  if (now < 4 * 60) return { date: dayBefore(date), which: 'late' };
  const p = SHIFTS[isWeekend(date) ? 'weekend' : 'weekday'];
  const midpoint = (toMins(p.early[1]) + toMins(p.late[1])) / 2;
  return { date, which: now < midpoint ? 'early' : 'late' };
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

let staffCache;
async function staffList() {
  if (!staffCache) staffCache = (await rpc('app_staff_list')).filter((s) => s.active);
  return staffCache;
}

export function viewHandovers(el, rest, me) {
  const [first, second] = rest;
  if (!first) return listView(el, me, 'handovers');
  if (first === 'actions') return listView(el, me, 'actions');
  if (first === 'new') return formView(el, me, null);
  if (second === 'edit') return formView(el, me, first);
  return detailView(el, me, first);
}

function errorBox(el, err) {
  el.innerHTML = `<div class="alert error">${esc(friendlyError(err))}</div><p><a href="#/handovers">Back to handovers</a></p>`;
}

// ---------------------------------------------------------------- List
async function listView(el, me, tab) {
  el.innerHTML = `
    <div class="page-head">
      <h1>Handovers</h1>
      <a class="btn" href="#/handovers/new">Write handover</a>
    </div>
    <nav class="tabs" aria-label="Handover views">
      <a href="#/handovers" class="${tab === 'handovers' ? 'active' : ''}">Handovers</a>
      <a href="#/handovers/actions" class="${tab === 'actions' ? 'active' : ''}">Open actions</a>
    </nav>
    <div id="listBody"><p class="muted">Loading…</p></div>`;
  const body = el.querySelector('#listBody');

  if (tab === 'actions') return actionsList(body, me);

  let list;
  try { list = await rpc('app_handover_list', { p_limit: 50, p_offset: 0 }); } catch (err) { return errorBox(body, err); }
  if (!list.length) {
    body.innerHTML = `<div class="empty"><p>No handovers yet. Write one at the end of your shift so the next person knows where things stand.</p>
      <a class="btn" href="#/handovers/new">Write the first handover</a></div>`;
    return;
  }

  body.innerHTML = `<div class="ho-list">${list.map((h) => {
    const unread = !h.is_mine && !h.acknowledged_by_me;
    return `
      <a class="ho-item ${unread ? 'unread' : ''}" href="#/handovers/${h.id}">
        <div class="ho-date">
          <b>${esc(new Date(h.shift_date + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric' }))}</b>
          <span>${esc(new Date(h.shift_date + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'short' }))}</span>
          <span>${esc(new Date(h.shift_date + 'T12:00:00').toLocaleDateString('en-GB', { month: 'short' }))}</span>
        </div>
        <div class="ho-main">
          <div class="ho-title">${esc(h.author_name)}${h.shift_start ? `<span class="muted">, ${ukTime(h.shift_start)}–${ukTime(h.shift_end)}</span>` : ''}</div>
          <p class="ho-snippet">${esc(h.summary) || '<span class="muted">No summary</span>'}</p>
          <div class="ho-tags">
            ${unread ? '<span class="badge high">Not read by you</span>' : ''}
            ${h.open_actions ? `<span class="badge">${plural(h.open_actions, 'open action', 'open actions')}</span>` : ''}
            <span class="muted">Read by ${plural(h.ack_count, 'person', 'people')}</span>
          </div>
        </div>
      </a>`;
  }).join('')}</div>`;
}

async function actionsList(body, me) {
  let all;
  try { all = await rpc('app_actions_open', { p_mine: false }); } catch (err) { return errorBox(body, err); }
  if (!all.length) { body.innerHTML = '<div class="all-clear">✓ No open actions. Everything from previous handovers is done.</div>'; return; }
  const mine = all.filter((a) => a.assignee_id === me.id);
  const others = all.filter((a) => a.assignee_id !== me.id);
  const section = (title, items) => items.length ? `
    <div class="panel"><div class="panel-head"><h2>${title}</h2></div>
      <div class="panel-body"><ul class="actions">${items.map((a) => actionRow(a, { showSource: true })).join('')}</ul></div></div>` : '';
  body.innerHTML = section('Assigned to you', mine) + section(mine.length ? 'Everyone else' : 'All open actions', others);
  bindActionRows(body, me, () => actionsList(body, me), all);
}

// ---------------------------------------------------------------- Actions (shared)
function actionRow(a, { showSource = false, canDelete = false } = {}) {
  const done = a.status === 'done';
  return `
    <li class="action ${done ? 'done' : ''}" data-id="${a.id}">
      <label class="tick" title="${done ? 'Mark as not done' : 'Mark as done'}">
        <input type="checkbox" ${done ? 'checked' : ''} aria-label="Done: ${esc(a.description)}">
      </label>
      <div class="action-main">
        <div class="action-text">${esc(a.description)}</div>
        <div class="action-meta">
          ${priorityBadge(a.priority)}
          ${a.assignee_name ? `<span>For ${esc(a.assignee_name)}</span>` : '<span>Anyone</span>'}
          ${done ? `<span>Done by ${esc(a.completed_by_name || 'someone')} ${ukDateTime(a.completed_at)}</span>` : ''}
          ${showSource ? `<a href="#/handovers/${a.handover_id}">From ${esc(a.handover_author)}'s handover, ${ukDate(a.shift_date)}</a>` : ''}
        </div>
      </div>
      ${canDelete ? '<button class="btn small secondary remove" title="Delete action">Delete</button>' : ''}
    </li>`;
}

function bindActionRows(root, me, reload, actions) {
  root.querySelectorAll('li.action input[type=checkbox]').forEach((cb) => cb.onchange = async () => {
    const li = cb.closest('li');
    const id = li.dataset.id;
    const a = actions?.find((x) => x.id === id);
    try {
      await rpc('app_action_update', {
        p_id: id, p_status: cb.checked ? 'done' : 'open',
        p_assignee: a ? a.assignee_id : null, p_priority: null,
      });
      toast(cb.checked ? 'Action marked as done.' : 'Action reopened.');
      reload();
    } catch (err) { cb.checked = !cb.checked; toast(friendlyError(err), 'error'); }
  });
  root.querySelectorAll('li.action button.remove').forEach((btn) => btn.onclick = async () => {
    if (!confirm('Delete this action? It will be removed from the handover.')) return;
    try { await rpc('app_action_delete', { p_id: btn.closest('li').dataset.id }); toast('Action deleted.'); reload(); }
    catch (err) { toast(friendlyError(err), 'error'); }
  });
}


// ---------------------------------------------------------------- Detail
async function detailView(el, me, id) {
  el.innerHTML = '<p class="muted">Loading…</p>';
  let h, staff;
  try { [h, staff] = await Promise.all([rpc('app_handover_get', { p_id: id }), staffList()]); } catch (err) { return errorBox(el, err); }

  const needsAck = !h.is_mine && !h.acknowledged_by_me;
  const isManager = isManagerRole(me.role);
  const has = (k) => Boolean((h[k] || '').toString().trim());
  const sectionHtml = SECTIONS.filter(([k]) => has(k) || (k === 'member_experience_notes' && h.member_experience_score != null)).map(([k, label]) => {
    if (k === 'member_experience_notes') {
      return `<section class="ntk"><h3>${label}</h3>
        ${h.member_experience_score != null ? `<p class="mx-score"><b>${h.member_experience_score}%</b> <span class="muted">score</span></p>` : ''}
        ${has(k) ? `<p>${esc(h[k])}</p>` : ''}</section>`;
    }
    return `<section class="ntk${k === 'star_of_shift' ? ' star' : ''}"><h3>${k === 'star_of_shift' ? '★ ' : ''}${label}</h3><p>${esc(h[k])}</p></section>`;
  }).join('');
  const legacyHtml = LEGACY_SECTIONS.filter(([k]) => has(k)).map(([k, label]) => `<section class="ntk"><h3>${label}</h3><p>${esc(h[k])}</p></section>`).join('');

  el.innerHTML = `
    <div class="print-only print-head">
      <div><b>Management Hub</b>, David Lloyd Newbury</div>
      <div>Shift handover</div>
    </div>
    <p class="crumb"><a href="#/handovers">Handovers</a></p>
    <div class="page-head">
      <div>
        <h1>${esc(new Date(h.shift_date + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }))}</h1>
        <p class="muted" style="margin:0">
          Written by ${esc(h.author_name)}${h.shift_start ? `, shift ${ukTime(h.shift_start)}–${ukTime(h.shift_end)}` : ''}.
          ${h.written_offline_at ? `<span class="offline-note">Written with no signal at ${ukDateTime(h.written_offline_at)}, sent ${ukDateTime(h.created_at)}.</span>` : ''}
          Saved ${ukDateTime(h.created_at)}${h.edited ? `, edited ${ukDateTime(h.updated_at)}` : ''}.
        </p>
      </div>
      <div class="row no-print">
        <button class="btn secondary" id="printBtn" type="button">Print or save as PDF</button>
        ${h.can_edit ? `<a class="btn secondary" href="#/handovers/${h.id}/edit">Edit</a>` : ''}
      </div>
    </div>

    ${needsAck ? `
      <div class="ack-bar">
        <div><strong>Please read this handover.</strong> Confirm when you've read it so ${esc(h.author_name.split(' ')[0])} knows it's been picked up.</div>
        <button class="btn" id="ackBtn">I've read this</button>
      </div>` : ''}

    <div class="dash-cols">
      <div>
        <div class="panel"><div class="panel-body ho-body">
          ${h.on_duty ? `<section><h3>On duty</h3><p>${esc(h.on_duty)}</p></section>` : ''}
          <section><h3>Summary of the shift</h3><p>${esc(h.summary) || '<span class="muted">No summary written.</span>'}</p></section>
        </div></div>

        <div class="panel">
          <div class="panel-head"><h2>Handover</h2></div>
          <div class="panel-body ho-body">
            ${sectionHtml || legacyHtml ? sectionHtml + legacyHtml : '<p class="muted">Nothing else recorded.</p>'}
          </div>
        </div>
      </div>

      <div>
        ${h.issues?.length ? `
        <div class="panel">
          <div class="panel-head"><h2>Maintenance issues</h2><a href="#/maintenance">Maintenance log</a></div>
          <div class="panel-body">
            <ul class="ho-issues">${h.issues.map((i) => `
              <li><a href="#/maintenance/${i.id}">${i.flagged ? '<span class="flag-mark" title="Flagged">⚑</span> ' : ''}<b>${esc(i.title)}</b></a>
                <span class="muted">${esc(AREA_LABELS[i.area] || i.area)}${i.location ? `, ${esc(i.location)}` : ''}</span>
                <span class="ho-issue-meta">${priorityBadge(i.priority)} <span class="pill ${i.status === 'resolved' ? 'ok' : 'off'}">${esc(STATUS_LABELS[i.status] || i.status)}</span></span></li>`).join('')}
            </ul>
          </div>
        </div>` : ''}
        <div class="panel">
          <div class="panel-head"><h2>Outstanding actions</h2><span class="muted">${h.open_actions} open</span></div>
          <div class="panel-body">
            ${h.actions.length ? `<ul class="actions">${h.actions.map((a) => actionRow(a, { canDelete: isManager })).join('')}</ul>` : '<p class="muted">No actions on this handover.</p>'}
            <details class="add-action">
              <summary>Add an action</summary>
              <form id="addAction" class="action-form">
                <label for="aDesc">What needs doing</label>
                <input id="aDesc" required>
                <div class="two">
                  <div><label for="aWho">Who</label>${assigneeSelect('aWho', staff, '')}</div>
                  <div><label for="aPri">Priority</label>${prioritySelect('aPri', 'medium')}</div>
                </div>
                <p><button class="btn" type="submit">Add action</button></p>
              </form>
            </details>
          </div>
        </div>

        <div class="panel">
          <div class="panel-head"><h2>Read by</h2></div>
          <div class="panel-body">
            ${h.acknowledgements.length ? `<ul class="readers">${h.acknowledgements.map((a) => `<li><b>${esc(a.full_name)}</b><span class="muted">${ukDateTime(a.acknowledged_at)}</span></li>`).join('')}</ul>`
              : '<p class="muted">No one has confirmed reading this yet.</p>'}
          </div>
        </div>
      </div>
    </div>`;

  const reload = () => detailView(el, me, id);
  el.querySelector('#printBtn').onclick = () => {
    const stamp = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', dateStyle: 'short', timeStyle: 'short' }).format(new Date());
    document.body.dataset.printFooter = `Printed ${stamp} by ${me.full_name || me.username}`;
    const old = document.title;
    document.title = `Handover ${ukDate(h.shift_date).replace(/\//g, '-')} ${h.author_name}`; // becomes the PDF file name
    window.print();
    setTimeout(() => { document.title = old; }, 1000);
  };
  el.querySelector('#ackBtn')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    try { await rpc('app_handover_acknowledge', { p_id: h.id }); toast('Thanks, marked as read.'); reload(); }
    catch (err) { e.target.disabled = false; toast(friendlyError(err), 'error'); }
  });
  bindActionRows(el, me, reload, h.actions);
  el.querySelector('#addAction').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await rpc('app_action_add', {
        p_handover: h.id, p_description: el.querySelector('#aDesc').value,
        p_assignee: el.querySelector('#aWho').value || null, p_priority: el.querySelector('#aPri').value,
      });
      toast('Action added.');
      reload();
    } catch (err) { toast(friendlyError(err), 'error'); }
  };
}

function assigneeSelect(id, staff, selected) {
  return `<select id="${id}" class="${id}"><option value="">Anyone</option>${staff.map((s) =>
    `<option value="${s.id}" ${s.id === selected ? 'selected' : ''}>${esc(s.full_name || s.username)}</option>`).join('')}</select>`;
}

function prioritySelect(id, selected) {
  return `<select id="${id}" class="${id}">${Object.entries(PRIORITY_LABELS).map(([v, l]) =>
    `<option value="${v}" ${v === selected ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
}

// ---------------------------------------------------------------- Write / edit
async function formView(el, me, id) {
  el.innerHTML = '<p class="muted">Loading…</p>';
  const draftKey = `mh-handover-draft-${me.id}`;
  const ref = newRef(); // lets a repeated send be stored once
  let h = null, staff;
  try {
    [h, staff] = await Promise.all([id ? rpc('app_handover_get', { p_id: id }) : null, staffList()]);
  } catch (err) { return errorBox(el, err); }
  if (h && !h.can_edit) return errorBox(el, new Error('forbidden'));

  let draft = null;
  if (!id) { try { draft = JSON.parse(localStorage.getItem(draftKey) || 'null'); } catch { draft = null; } }
  const guess = guessShift();
  const [gStart, gEnd] = shiftTimes(guess.date, guess.which);
  const v = h || draft?.data || { shift_date: guess.date, shift_start: gStart, shift_end: gEnd, on_duty: me.full_name };
  const val = (k) => esc(v[k] ?? '');
  const time = (k) => esc((v[k] || '').slice(0, 5));
  const sectionBox = (k) => `
      <div class="panel ho-sec">
        <div class="panel-head"><h2>${k === 'star_of_shift' ? '★ ' : ''}${SECTION[k].label}</h2></div>
        <div class="panel-body">
          <label for="${k}" class="sr-only">${SECTION[k].label}</label>
          <textarea id="${k}" rows="2" placeholder="${esc(SECTION[k].hint)}">${val(k)}</textarea>
        </div>
      </div>`;

  el.innerHTML = `
    <p class="crumb"><a href="${id ? `#/handovers/${id}` : '#/handovers'}">${id ? 'Back to handover' : 'Handovers'}</a></p>
    <h1>${id ? 'Edit handover' : 'Write handover'}</h1>
    ${draft && !id ? `<div class="alert info row" style="justify-content:space-between">Picked up your unsaved draft from ${ukDateTime(draft.savedAt)}.
      <button class="btn small secondary" id="discard" type="button">Start again</button></div>` : ''}
    <form id="hoForm" class="ho-form">
      <div class="panel"><div class="panel-body">
        <div class="three">
          <div><label for="shift_date">Date</label><input id="shift_date" type="date" required value="${val('shift_date')}"></div>
          <div><label for="shift_start">Shift start</label><input id="shift_start" type="time" value="${time('shift_start')}"></div>
          <div><label for="shift_end">Shift end</label><input id="shift_end" type="time" value="${time('shift_end')}"></div>
        </div>
        <div class="chips shift-chips" role="group" aria-label="Shift">
          <button type="button" class="chip" data-shift="early" aria-pressed="false">Early shift</button>
          <button type="button" class="chip" data-shift="late" aria-pressed="false">Late shift</button>
        </div>
        <label for="on_duty">Who was on duty</label>
        <input id="on_duty" value="${val('on_duty')}" placeholder="e.g. Fin M (DM), Josh S, Alice P">
        <label for="summary">Summary of the shift</label>
        <textarea id="summary" required rows="5" placeholder="How did it go? What should the next person know first?">${val('summary')}</textarea>
      </div></div>

      ${sensitiveNotice()}
      ${['star_of_shift', 'health_safety', 'club_walks', 'cleaning_standards', 'pools_spa', 'gym_groupex'].map((k) => sectionBox(k)).join('')}

      <div class="panel ho-sec">
        <div class="panel-head"><h2>${SECTION.maintenance_notes.label}</h2></div>
        <div class="panel-body">
          <label for="maintenance_notes">Notes for the handover</label>
          <textarea id="maintenance_notes" rows="2" placeholder="${esc(SECTION.maintenance_notes.hint)}">${val('maintenance_notes')}</textarea>
          <h3 class="ho-sub">Report maintenance issues</h3>
          ${id ? `<p class="muted" style="margin:0">To report a new fault, use <a href="#/maintenance/new">Report an issue</a>.</p>` : `
          <p class="muted" style="margin-top:0">When you save, each one goes on the Maintenance log and is emailed to the maintenance team. Tick Flag for anything that needs attention straight away.</p>
          <div id="newIssues"></div>
          <button class="btn secondary small" type="button" id="addIssue">Add a maintenance issue</button>`}
        </div>
      </div>

      ${sectionBox('deliveries')}

      <div class="panel ho-sec">
        <div class="panel-head"><h2>${SECTION.member_experience_notes.label}</h2></div>
        <div class="panel-body">
          <div class="mx-row">
            <div><label for="member_experience_score">Score</label>
              <div class="pct-input"><input id="member_experience_score" type="number" inputmode="numeric" min="0" max="100" step="1" value="${val('member_experience_score')}" placeholder="0–100"><span aria-hidden="true">%</span></div></div>
            <div><label for="member_experience_notes">Notes</label>
              <textarea id="member_experience_notes" rows="2" placeholder="${esc(SECTION.member_experience_notes.hint)}">${val('member_experience_notes')}</textarea></div>
          </div>
        </div>
      </div>

      ${sectionBox('energy_utilities')}

      <div class="panel">
        <div class="panel-head"><h2>${id ? 'Add outstanding actions' : 'Outstanding actions'}</h2></div>
        <div class="panel-body">
          ${id && h.actions.length ? `<p class="muted">This handover already has ${plural(h.actions.length, 'action', 'actions')}. Tick, reassign or delete them from the handover page.</p>` : ''}
          <div id="newActions"></div>
          <button class="btn secondary small" type="button" id="addRow">Add an action</button>
        </div>
      </div>

      <div class="form-foot">
        <button class="btn" type="submit" id="saveBtn">${id ? 'Save changes' : 'Save handover'}</button>
        <a class="btn secondary" href="${id ? `#/handovers/${id}` : '#/handovers'}">Cancel</a>
        ${!id ? '<span class="muted" id="draftNote">Your draft saves on this device as you type.</span>' : ''}
      </div>
    </form>`;

  const rows = el.querySelector('#newActions');
  const addRow = (a = {}) => {
    const div = document.createElement('div');
    div.className = 'action-row';
    div.innerHTML = `
      <input class="desc" placeholder="What needs doing" value="${esc(a.description || '')}" aria-label="Action">
      ${assigneeSelect('who', staff, a.assignee_id || '')}
      ${prioritySelect('pri', a.priority || 'medium')}
      <button type="button" class="btn small secondary" aria-label="Remove this action">Remove</button>`;
    div.querySelectorAll('select').forEach((sel) => sel.removeAttribute('id'));
    div.querySelector('button').onclick = () => { div.remove(); saveDraft(); };
    rows.appendChild(div);
    return div;
  };
  (draft && !id ? draft.actions : []).forEach(addRow);
  if (!id && !rows.children.length) addRow();
  el.querySelector('#addRow').onclick = () => addRow().querySelector('.desc').focus();

  // Maintenance issues written as part of the handover.
  const issueBox = el.querySelector('#newIssues');
  const issueRows = []; // { el, picker, ref }
  let issueSeq = 0;
  const renumber = () => issueRows.forEach((r, n) => { r.el.querySelector('.ho-issue-n').textContent = `Issue ${n + 1}`; });
  const addIssue = (v = {}) => {
    const n = ++issueSeq;
    const div = document.createElement('div');
    div.className = 'ho-issue';
    div.innerHTML = `
      <div class="ho-issue-head"><b class="ho-issue-n"></b><button type="button" class="btn small secondary i-remove">Remove</button></div>
      <div class="two">
        <div><label for="iArea${n}">Area</label>
          <select id="iArea${n}" class="i-area"><option value="">Choose an area</option>${Object.entries(AREA_LABELS).map(([k, l]) =>
            `<option value="${k}" ${v.area === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        <div><label for="iLoc${n}">Exact spot <span class="muted">(optional)</span></label>
          <input id="iLoc${n}" class="i-loc" maxlength="200" value="${esc(v.location || '')}" placeholder="e.g. Treadmill 4"></div>
      </div>
      <label for="iTitle${n}">What's wrong?</label>
      <input id="iTitle${n}" class="i-title" maxlength="200" value="${esc(v.title || '')}" placeholder="e.g. Belt slipping when running fast">
      <label for="iDesc${n}">More detail <span class="muted">(optional)</span></label>
      <p class="field-hint">${esc(SENSITIVE_NOTE_SHORT)}</p>
      <textarea id="iDesc${n}" class="i-desc" rows="2" placeholder="When it started, whether it's taped off or out of use">${esc(v.description || '')}</textarea>
      <div class="two ho-issue-opts">
        <div><label for="iPri${n}">How urgent?</label>${prioritySelect(`iPri${n}`, v.priority || 'medium').replace(`class="iPri${n}"`, 'class="i-pri"')}</div>
        <div class="ho-issue-flag">
          <label class="check"><input type="checkbox" class="i-flag" ${v.flag ? 'checked' : ''}><span><b>Flag it</b>: needs attention now</span></label>
        </div>
      </div>
      <div class="i-flag-why" ${v.flag ? '' : 'hidden'}>
        <label for="iWhy${n}">Why does it need attention now? <span class="muted">(optional)</span></label>
        <input id="iWhy${n}" class="i-why" maxlength="300" value="${esc(v.flag_reason || '')}" placeholder="e.g. Pool may need to close">
      </div>
      <div class="i-photos"></div>`;
    issueBox.appendChild(div);
    const row = { el: div, picker: photoPicker(div.querySelector('.i-photos')), ref: newRef() };
    issueRows.push(row);
    const flag = div.querySelector('.i-flag');
    flag.onchange = () => { div.querySelector('.i-flag-why').hidden = !flag.checked; div.classList.toggle('is-flagged', flag.checked); };
    div.classList.toggle('is-flagged', flag.checked);
    div.querySelector('.i-remove').onclick = () => {
      issueRows.splice(issueRows.indexOf(row), 1); div.remove(); renumber(); saveDraft();
    };
    renumber();
    return div;
  };
  if (issueBox) {
    (draft?.issues || []).forEach(addIssue);
    el.querySelector('#addIssue').onclick = () => addIssue().querySelector('.i-area').focus();
  }
  const collectIssues = () => issueRows.map((r) => {
    const q = (c) => r.el.querySelector(c);
    return {
      ref: r.ref, area: q('.i-area').value, location: q('.i-loc').value.trim(), title: q('.i-title').value.trim(),
      description: q('.i-desc').value.trim(), priority: q('.i-pri').value, flag: q('.i-flag').checked, flag_reason: q('.i-why').value.trim(),
      photos: r.picker.photos, photoRefs: (r.photoRefs ||= []), el: r.el,
    };
  });

  const fields = ['shift_date', 'shift_start', 'shift_end', 'on_duty', 'summary', ...SECTIONS.map(([k]) => k), 'member_experience_score'];
  const collect = () => ({
    data: Object.fromEntries(fields.map((f) => [f, el.querySelector('#' + f).value])),
    actions: [...rows.querySelectorAll('.action-row')].map((r) => ({
      description: r.querySelector('.desc').value.trim(), assignee_id: r.querySelector('.who').value || null, priority: r.querySelector('.pri').value,
    })),
  });

  let draftTimer;
  function saveDraft() {
    if (id) return;
    clearTimeout(draftTimer);
    draftTimer = setTimeout(() => {
      // Photos are too big for the draft, so only the words are kept.
      const issues = collectIssues().map(({ photos, photoRefs, el: _el, ref: _ref, ...rest }) => rest);
      try { localStorage.setItem(draftKey, JSON.stringify({ ...collect(), issues, savedAt: new Date().toISOString() })); } catch { /* no storage */ }
    }, 400);
  }
  // Early / Late buttons fill in that shift's times for the chosen date.
  const dateIn = el.querySelector('#shift_date');
  const startIn = el.querySelector('#shift_start');
  const endIn = el.querySelector('#shift_end');
  const chips = [...el.querySelectorAll('[data-shift]')];
  const markChip = () => {
    const d = dateIn.value;
    chips.forEach((c) => {
      const [a, b] = d ? shiftTimes(d, c.dataset.shift) : [];
      c.setAttribute('aria-pressed', String(Boolean(d) && startIn.value === a && endIn.value === b));
    });
  };
  const applyShift = (which) => {
    if (!dateIn.value) return;
    [startIn.value, endIn.value] = shiftTimes(dateIn.value, which);
    markChip();
    saveDraft();
  };
  chips.forEach((c) => c.onclick = () => applyShift(c.dataset.shift));
  // Changing the date keeps the same shift but uses that day's times (weekday or weekend).
  dateIn.addEventListener('change', () => {
    const on = chips.find((c) => c.getAttribute('aria-pressed') === 'true');
    if (on) applyShift(on.dataset.shift); else markChip();
  });
  [startIn, endIn].forEach((i) => i.addEventListener('input', markChip));
  markChip();

  el.querySelector('#hoForm').addEventListener('input', saveDraft);
  el.querySelector('#discard')?.addEventListener('click', () => {
    try { localStorage.removeItem(draftKey); } catch { /* ignore */ }
    formView(el, me, null);
  });

  el.querySelector('#hoForm').onsubmit = async (e) => {
    e.preventDefault();
    const btn = el.querySelector('#saveBtn');
    btn.disabled = true;
    const { data, actions } = collect();
    const newActions = actions.filter((a) => a.description);

    // Maintenance issues: skip empty cards; a card with words needs an area and what's wrong.
    const issues = collectIssues().filter((i) => i.title || i.area || i.location || i.description || i.photos.length);
    const incomplete = issues.find((i) => !i.title || !i.area);
    if (incomplete) {
      btn.disabled = false;
      incomplete.el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      (incomplete.el.querySelector(!incomplete.area ? '.i-area' : '.i-title')).focus();
      toast(`Each maintenance issue needs ${!incomplete.area ? 'an area' : 'a line saying what\'s wrong'}.`, 'error');
      return;
    }
    const issueParams = (i) => ({
      p_area: i.area, p_location: i.location, p_title: i.title, p_description: i.description,
      p_priority: i.priority, p_flag: i.flag, p_flag_reason: i.flag ? i.flag_reason : '',
    });
    const photosWithRefs = (i) => i.photos.map((ph, n) => ({ ...ph, ref: (i.photoRefs ||= [])[n] ||= newRef() }));
    const queueIssueLater = (i, issueId = null, remaining = null) => queueIssue({
      ref: i.ref, params: issueParams(i), photos: remaining ?? photosWithRefs(i), flagged: i.flag, issueId, handoverRef: ref,
    });

    const keepForLater = async () => {
      await queueHandover({ ref, data, actions: newActions });
      for (const i of issues) await queueIssueLater(i); // sent after the handover, in order
      clearTimeout(draftTimer);
      try { localStorage.removeItem(draftKey); } catch { /* ignore */ }
      toast(`No signal, so your handover${issues.length ? ' and maintenance issues are' : ' is'} saved on this device. It'll send by itself when you're back on signal.`);
      location.hash = '#/handovers';
    };

    // Report the handover's issues one by one. If the signal goes part-way, the rest wait on the device.
    async function reportIssues() {
      const result = { reported: 0, flagged: 0, emailed: 0, waiting: 0, problems: [] };
      for (let k = 0; k < issues.length; k++) {
        const i = issues[k];
        btn.textContent = `Reporting issue ${k + 1} of ${issues.length}…`;
        let issueId = null;
        try {
          issueId = await rpc('app_issue_save_ref', { p_ref: i.ref, p_written_at: null, ...issueParams(i), p_handover_ref: ref });
          const photos = photosWithRefs(i);
          for (let n = 0; n < photos.length; n++) {
            const ph = photos[n];
            try {
              await rpc('app_issue_photo_add_ref', { p_ref: ph.ref, p_issue: issueId, p_mime: 'image/jpeg',
                p_data: ph.full.slice(ph.full.indexOf(',') + 1), p_thumb: ph.thumb.slice(ph.thumb.indexOf(',') + 1) });
            } catch (err) {
              if (isOfflineError(err)) throw Object.assign(err, { remaining: photos.slice(n) });
              result.problems.push(`A photo on "${i.title}" didn't upload`);
            }
          }
          result.reported++;
          if (i.flag) result.flagged++;
          const res = await notifyFlaggedIssue(issueId);
          if (res.ok) result.emailed++;
          else result.problems.push(`The email for "${i.title}" didn't send: ${res.reason}`);
        } catch (err) {
          if (!isOfflineError(err)) { result.problems.push(`"${i.title}" wasn't reported: ${friendlyError(err)}`); continue; }
          await queueIssueLater(i, issueId, err.remaining ?? null);
          for (const rest of issues.slice(k + 1)) await queueIssueLater(rest);
          result.waiting = issues.length - k;
          break;
        }
      }
      return result;
    }

    try {
      if (!id && !navigator.onLine) return await keepForLater();
      const newId = id
        ? await rpc('app_handover_save', { p_id: id, p_data: data, p_new_actions: newActions })
        : await rpc('app_handover_save_ref', { p_ref: ref, p_written_at: null, p_data: data, p_new_actions: newActions });
      clearTimeout(draftTimer);
      if (!id) { try { localStorage.removeItem(draftKey); } catch { /* ignore */ } }
      if (id) { toast('Changes saved.'); location.hash = `#/handovers/${newId}`; return; }

      const r = issues.length ? await reportIssues() : null;
      let msg = 'Handover saved. The next person will see it when they sign in.';
      if (r) {
        const bits = [];
        if (r.reported) bits.push(`${plural(r.reported, 'maintenance issue', 'maintenance issues')} reported${r.emailed === r.reported ? ' and emailed' : ''}`);
        if (r.flagged) bits.push(`${r.flagged} flagged`);
        if (r.waiting) bits.push(`${r.waiting} waiting for signal`);
        if (bits.length) msg = `Handover saved, ${bits.join(', ')}.`;
      }
      toast(msg);
      if (r?.problems.length) setTimeout(() => toast(r.problems.join('. ') + '.', 'error'), 600);
      location.hash = `#/handovers/${newId}`;
    } catch (err) {
      if (!id && isOfflineError(err)) {
        try { return await keepForLater(); } catch { /* storage failed: fall through and say so */ }
      }
      btn.disabled = false;
      toast(friendlyError(err), 'error');
    }
  };
}

