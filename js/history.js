// Step 4 – history and search across handovers and maintenance, plus an activity log for managers.

import { rpc } from './supabase.js?v=47';
import { esc, friendlyError, ukDate, ukTime, ukDateTime, AREA_LABELS, STATUS_LABELS, PRIORITY_LABELS, priorityBadge, isManagerRole } from './utils.js?v=47';

const TABS = [['handovers', 'Handovers'], ['maintenance', 'Maintenance'], ['activity', 'Activity']];

// Filters survive switching tabs and coming back from a record.
const filters = { q: '', from: '', to: '', person: '', area: '', status: '' };

const londonToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(new Date());
const daysAgo = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(d); };

const TABLE_NAMES = {
  handovers: 'Handover', handover_actions: 'Action', maintenance_issues: 'Maintenance issue',
  staff: 'Team member', notification_recipients: 'Email alert recipient',
};
const FIELD_NAMES = {
  status: 'status', priority: 'priority', assignee_id: 'assignee', flagged: 'flag', flag_reason: 'flag reason',
  summary: 'summary', title: 'title', description: 'details', area: 'area', location: 'location', role: 'role',
  active: 'active', password_hash: 'password', must_change_password: 'password', full_name: 'name', email: 'email',
  shift_date: 'date', shift_start: 'start time', shift_end: 'end time', on_duty: 'who was on duty',
  actions_completed: 'done this shift', member_incidents: 'member incidents', first_aid: 'first aid',
  pool_checks: 'pool checks', opening_closing_checks: 'opening and closing checks', other_notes: 'other notes',
  star_of_shift: 'star of the shift', health_safety: 'health & safety', club_walks: 'club walks', cleaning_standards: 'cleaning & standards',
  pools_spa: 'pools & spa', gym_groupex: 'gym & groupex', maintenance_notes: 'maintenance notes', deliveries: 'deliveries',
  member_experience_score: 'member experience score', member_experience_notes: 'member experience', energy_utilities: 'energy & utilities',
  completed_by: 'completed', completed_at: 'completed', resolved_at: 'resolved', flagged_by: 'flag', flagged_at: 'flag',
  job_title: 'job title', name: 'name', due_date: 'due date', assigned_by: 'assignee',
};

let staffCache;

export async function viewHistory(el, rest, me) {
  const isManager = isManagerRole(me.role);
  const tabs = TABS.filter(([k]) => k !== 'activity' || isManager);
  const tab = tabs.some(([k]) => k === rest[0]) ? rest[0] : 'handovers';

  if (!staffCache) { try { staffCache = await rpc('app_staff_list'); } catch { staffCache = []; } }

  el.innerHTML = `
    <div class="page-head">
      <div>
        <h1>History and search</h1>
        <p class="muted" style="margin:0">Find past handovers and maintenance issues${isManager ? ', or see who changed what' : ''}.</p>
      </div>
      <button class="btn secondary" id="csvBtn" type="button" disabled>Download CSV</button>
    </div>
    <nav class="tabs" aria-label="History views">
      ${tabs.map(([k, l]) => `<a href="#/history/${k}" class="${k === tab ? 'active' : ''}">${l}</a>`).join('')}
    </nav>
    <form class="search-bar" id="filters" role="search">
      ${tab !== 'activity' ? `
        <div class="search-q">
          <label for="q">Search</label>
          <input id="q" type="search" value="${esc(filters.q)}" placeholder="${tab === 'handovers' ? 'e.g. first aid, chlorine, fire alarm' : 'e.g. treadmill, leak, contractor'}">
        </div>` : ''}
      <div><label for="from">From</label><input id="from" type="date" value="${filters.from}"></div>
      <div><label for="to">To</label><input id="to" type="date" value="${filters.to}"></div>
      <div><label for="person">${tab === 'handovers' ? 'Written by' : tab === 'maintenance' ? 'Reported by' : 'Changed by'}</label>
        <select id="person"><option value="">Anyone</option>${staffCache.map((s) =>
          `<option value="${s.id}" ${s.id === filters.person ? 'selected' : ''}>${esc(s.full_name || s.username)}</option>`).join('')}</select></div>
      ${tab === 'maintenance' ? `
        <div><label for="area">Area</label><select id="area"><option value="">All areas</option>${Object.entries(AREA_LABELS).map(([k, l]) =>
          `<option value="${k}" ${k === filters.area ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        <div><label for="status">Status</label><select id="status"><option value="">Any status</option>${Object.entries(STATUS_LABELS).map(([k, l]) =>
          `<option value="${k}" ${k === filters.status ? 'selected' : ''}>${l}</option>`).join('')}</select></div>` : ''}
    </form>
    <div class="quick-dates">
      <span class="muted">Quick dates:</span>
      <button type="button" class="chip" data-range="7">Last 7 days</button>
      <button type="button" class="chip" data-range="30">Last 30 days</button>
      <button type="button" class="chip" data-range="90">Last 3 months</button>
      <button type="button" class="chip" data-range="">Any time</button>
    </div>
    <div id="results"><p class="muted">Searching…</p></div>`;

  const out = el.querySelector('#results');
  const csvBtn = el.querySelector('#csvBtn');
  let rows = [];
  let seq = 0;

  async function run() {
    const mySeq = ++seq;
    ['q', 'from', 'to', 'person', 'area', 'status'].forEach((k) => { const f = el.querySelector('#' + k); if (f) filters[k] = f.value; });
    out.innerHTML = '<p class="muted">Searching…</p>';
    const common = { p_from: filters.from || null, p_to: filters.to || null, p_person: filters.person || null };
    try {
      if (tab === 'handovers') rows = await rpc('app_search_handovers', { p_q: filters.q, ...common });
      else if (tab === 'maintenance') rows = await rpc('app_search_issues', { p_q: filters.q, ...common, p_area: filters.area || null, p_status: filters.status || null });
      else rows = await rpc('app_activity', common);
    } catch (err) { out.innerHTML = `<div class="alert error">${esc(friendlyError(err))}</div>`; return; }
    if (mySeq !== seq || !document.body.contains(out)) return;

    csvBtn.disabled = !rows.length;
    const count = `<p class="result-count">${rows.length >= (tab === 'handovers' ? 200 : 300) ? 'Showing the most recent ' : ''}${rows.length} ${rows.length === 1 ? 'result' : 'results'}</p>`;
    if (!rows.length) { out.innerHTML = '<div class="empty"><p>Nothing matches. Try fewer words or a wider date range.</p></div>'; return; }
    if (tab === 'handovers') out.innerHTML = count + handoverResults(rows, filters.q);
    else if (tab === 'maintenance') out.innerHTML = count + issueResults(rows, filters.q);
    else out.innerHTML = count + activityResults(rows);
  }

  let timer;
  const later = () => { clearTimeout(timer); timer = setTimeout(run, 300); };
  el.querySelector('#filters').addEventListener('input', later);
  el.querySelector('#filters').addEventListener('submit', (e) => { e.preventDefault(); run(); });
  el.querySelectorAll('.quick-dates .chip').forEach((b) => b.onclick = () => {
    el.querySelector('#from').value = b.dataset.range ? daysAgo(Number(b.dataset.range)) : '';
    el.querySelector('#to').value = b.dataset.range ? londonToday() : '';
    run();
  });
  csvBtn.onclick = () => downloadCsv(tab, rows);
  run();
}

// Wrap matches of the search words in <mark>, on already-escaped text.
function highlight(text, q) {
  const safe = esc(text);
  const word = (q || '').trim();
  if (!word) return safe;
  const pattern = esc(word).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return safe.replace(new RegExp(pattern, 'gi'), (m) => `<mark>${m}</mark>`);
}

function handoverResults(rows, q) {
  return `<div class="ho-list">${rows.map((h) => `
    <a class="ho-item" href="#/handovers/${h.id}">
      <div class="ho-date">
        <b>${new Date(h.shift_date + 'T12:00:00').getDate()}</b>
        <span>${new Date(h.shift_date + 'T12:00:00').toLocaleDateString('en-GB', { month: 'short' })}</span>
        <span>${new Date(h.shift_date + 'T12:00:00').getFullYear()}</span>
      </div>
      <div class="ho-main">
        <div class="ho-title">${esc(h.author_name)}${h.shift_start ? `<span class="muted">, ${ukTime(h.shift_start)}–${ukTime(h.shift_end)}</span>` : ''}</div>
        <p class="ho-snippet">${highlight(h.summary, q) || '<span class="muted">No summary</span>'}</p>
        <div class="ho-tags">
          ${h.total_actions ? `<span class="badge">${h.total_actions} ${h.total_actions === 1 ? 'action' : 'actions'}, ${h.open_actions} open</span>` : ''}
          <span class="muted">Read by ${h.ack_count}</span>
          ${q && !(h.summary || '').toLowerCase().includes(q.trim().toLowerCase()) ? '<span class="muted">Match is in the full handover</span>' : ''}
        </div>
      </div>
    </a>`).join('')}</div>`;
}

function issueResults(rows, q) {
  return `<div class="issue-list">${rows.map((i) => `
    <a class="issue ${i.flagged ? 'flagged' : ''} ${i.status}" href="#/maintenance/${i.id}">
      <div class="issue-area">${esc(AREA_LABELS[i.area])}</div>
      <div class="issue-main">
        <div class="issue-title">${i.flagged ? '<span class="flag-mark">⚑</span>' : ''}${highlight(i.title, q)}</div>
        <div class="issue-meta">
          <span class="pill ${i.status}">${STATUS_LABELS[i.status]}</span> ${priorityBadge(i.priority)}
          ${i.location ? `<span>${highlight(i.location, q)}</span>` : ''}
          <span>Reported ${ukDate(i.created_at)} by ${esc(i.reporter_name)}</span>
          ${i.resolved_at ? `<span>Fixed ${ukDate(i.resolved_at)}</span>` : ''}
        </div>
      </div>
    </a>`).join('')}</div>`;
}

function describe(a) {
  const thing = TABLE_NAMES[a.table] || a.table;
  if (a.action === 'INSERT') return `added ${thing.toLowerCase()}`;
  if (a.action === 'DELETE') return `deleted ${thing.toLowerCase()}`;
  let fields = [...new Set((a.changed || []).map((f) => FIELD_NAMES[f] || f.replace(/_/g, ' ')))];
  // "resolved"/"completed" just follow a status change, so don't list them twice.
  if (fields.includes('status')) fields = fields.filter((f) => f !== 'resolved' && f !== 'completed');
  if (fields.length === 0) fields = ['details'];
  const list = fields.length > 1 ? `${fields.slice(0, -1).join(', ')} and ${fields.at(-1)}` : fields[0];
  return `updated the ${list} on ${thing.toLowerCase()}`;
}

function activityLink(a) {
  if (a.action === 'DELETE') return null;
  if (a.table === 'handover_actions') return a.link_id ? `#/handovers/${a.link_id}` : '#/actions';
  if (a.table === 'handovers') return `#/handovers/${a.link_id}`;
  if (a.table === 'maintenance_issues') return `#/maintenance/${a.link_id}`;
  if (a.table === 'staff') return '#/admin/team';
  if (a.table === 'notification_recipients') return '#/admin/recipients';
  return null;
}

function activityResults(rows) {
  let lastDay = '';
  return `<ol class="activity">${rows.map((a) => {
    const day = ukDate(a.at);
    const head = day !== lastDay ? `<li class="day">${new Date(a.at).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</li>` : '';
    lastDay = day;
    const link = activityLink(a);
    const label = a.label ? (link ? `<a href="${link}">${esc(a.label)}</a>` : `<span>${esc(a.label)}</span>`) : '';
    return `${head}<li class="act act-${a.action.toLowerCase()}">
      <time>${ukTime(a.at)}</time>
      <div><b>${esc(a.who || 'System')}</b> ${describe(a)}${label ? `: ${label}` : ''}</div>
    </li>`;
  }).join('')}</ol>`;
}

// ---------------------------------------------------------------- CSV
function csvCell(v) {
  const s = v == null ? '' : String(v);
  // Stop spreadsheet apps treating text as a formula.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

function downloadCsv(tab, rows) {
  let header, lines;
  if (tab === 'handovers') {
    header = ['Date', 'Start', 'End', 'Written by', 'Summary', 'Open actions', 'Total actions', 'Read by'];
    lines = rows.map((h) => [ukDate(h.shift_date), ukTime(h.shift_start), ukTime(h.shift_end), h.author_name, h.summary, h.open_actions, h.total_actions, h.ack_count]);
  } else if (tab === 'maintenance') {
    header = ['Reported', 'Area', 'Location', 'Issue', 'Details', 'Priority', 'Status', 'Flagged', 'Reported by', 'Fixed'];
    lines = rows.map((i) => [ukDateTime(i.created_at), AREA_LABELS[i.area], i.location, i.title, i.description,
      PRIORITY_LABELS[i.priority], STATUS_LABELS[i.status], i.flagged ? 'Yes' : 'No', i.reporter_name, i.resolved_at ? ukDateTime(i.resolved_at) : '']);
  } else {
    header = ['When', 'Who', 'What', 'Record'];
    lines = rows.map((a) => [ukDateTime(a.at), a.who || 'System', describe(a), a.label]);
  }
  const csv = '﻿' + [header, ...lines].map((r) => r.map(csvCell).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: `management-hub-${tab}-${londonToday()}.csv` });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
