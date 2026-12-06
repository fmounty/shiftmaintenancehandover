// Quick search: Cmd/Ctrl+K (or "/") from anywhere. Finds handovers, issues,
// notices and planned jobs, and jumps straight to common actions.

import { rpc } from './supabase.js?v=48';
import { esc, ukDate, AREA_LABELS, STATUS_LABELS, isManagerRole, isAdminRole } from './utils.js?v=48';
import { setThemePref } from './theme.js?v=48';

const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const shortcutLabel = isMac ? '⌘K' : 'Ctrl K';

function commands(me) {
  const mgr = isManagerRole(me.role);
  return [
    ['Start my shift', '#/briefing'], ['Write a handover', '#/handovers/new'], ['Report an issue', '#/maintenance/new'],
    ['Dashboard', '#/'], ['Handovers', '#/handovers'], ['Actions', '#/actions'], ['Assign an action', '#/actions'], ['Maintenance log', '#/maintenance'],
    ['Planned jobs', '#/planned'], mgr && ['Add a planned job', '#/planned/new'], ['Notice board', '#/notices'],
    mgr && ['Post a notice', '#/notices/new'], ['History and search', '#/history'], ['Lend a key', '#/keys/lend'], ['Contractor keys', '#/keys'], mgr && ['Insights', '#/insights'], mgr && ['Monthly report', '#/report'],
    ['My account', '#/account'], isAdminRole(me.role) && ['Team', '#/admin/team'], isAdminRole(me.role) && ['Alerts (email and phone)', '#/admin/recipients'],
    ['Switch to night mode', () => setThemePref('dark')], ['Switch to light mode', () => setThemePref('light')],
  ].filter(Boolean).map(([label, go]) => ({ kind: 'Go to', label, go }));
}

let open = false;

export function initSearch(getMe) {
  document.addEventListener('keydown', (e) => {
    const me = getMe();
    if (!me || open) return;
    const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName) || document.activeElement?.isContentEditable;
    if ((e.key === 'k' && (e.metaKey || e.ctrlKey)) || (e.key === '/' && !typing)) {
      e.preventDefault();
      openSearch(me);
    }
  });
}

export function openSearch(me) {
  if (open) return;
  open = true;
  const prevFocus = document.activeElement;
  const box = document.createElement('div');
  box.className = 'qs';
  box.innerHTML = `
    <div class="qs-panel" role="dialog" aria-modal="true" aria-label="Quick search">
      <div class="qs-input">
        <span aria-hidden="true">⌕</span>
        <input type="search" placeholder="Search everything or jump to a page" autocomplete="off" aria-label="Search" aria-controls="qsResults">
        <button type="button" class="qs-close" aria-label="Close search"><span class="qs-close-key">Esc</span><span class="qs-close-x" aria-hidden="true">✕</span></button>
      </div>
      <ul class="qs-results" id="qsResults" role="listbox"></ul>
    </div>`;
  document.body.appendChild(box);
  document.body.style.overflow = 'hidden';
  const input = box.querySelector('input');
  const ul = box.querySelector('.qs-results');
  const cmds = commands(me);
  let items = [];
  let sel = 0;
  let seq = 0;
  let cache = null; // notices and planned jobs, fetched once per opening

  const close = () => {
    if (!box.isConnected) return;
    open = false; box.remove(); document.body.style.overflow = '';
    prevFocus?.focus?.();
  };
  const go = (it) => {
    close();
    if (typeof it.go === 'function') it.go(); else location.hash = it.go;
  };

  function draw() {
    if (!items.length) { ul.innerHTML = `<li class="qs-empty">${input.value.trim().length >= 2 ? 'Nothing found.' : 'Type to search.'}</li>`; return; }
    let lastKind = '';
    ul.innerHTML = items.map((it, i) => {
      const head = it.kind !== lastKind ? `<li class="qs-group" role="presentation">${esc(it.kind)}</li>` : '';
      lastKind = it.kind;
      return `${head}<li role="option" id="qs${i}" class="qs-item ${i === sel ? 'sel' : ''}" aria-selected="${i === sel}" data-i="${i}">
        <span class="qs-label">${esc(it.label)}</span>${it.meta ? `<span class="qs-meta">${esc(it.meta)}</span>` : ''}</li>`;
    }).join('');
    input.setAttribute('aria-activedescendant', `qs${sel}`);
    ul.querySelectorAll('.qs-item').forEach((li) => {
      li.onclick = () => go(items[Number(li.dataset.i)]);
      li.onmousemove = () => { if (sel !== Number(li.dataset.i)) { sel = Number(li.dataset.i); draw(); } };
    });
    ul.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
  }

  async function search() {
    const q = input.value.trim();
    const ql = q.toLowerCase();
    const mySeq = ++seq;
    const cmdHits = cmds.filter((c) => !ql || c.label.toLowerCase().includes(ql)).slice(0, ql ? 5 : 8);
    items = cmdHits; sel = 0; draw();
    if (q.length < 2) return;

    try {
      cache ??= await Promise.all([rpc('app_notice_list', { p_scope: 'all' }).catch(() => []), rpc('app_pm_list').catch(() => [])]);
      const [hos, iss] = await Promise.all([
        rpc('app_search_handovers', { p_q: q, p_from: null, p_to: null, p_person: null }).catch(() => []),
        rpc('app_search_issues', { p_q: q, p_from: null, p_to: null, p_person: null, p_area: null, p_status: null }).catch(() => []),
      ]);
      if (mySeq !== seq || !open) return;
      const [notices, jobs] = cache;
      const has = (...xs) => xs.some((x) => (x || '').toLowerCase().includes(ql));
      items = [
        ...iss.slice(0, 5).map((i) => ({ kind: 'Maintenance', label: i.title, meta: `${AREA_LABELS[i.area]}${i.location ? `, ${i.location}` : ''}. ${STATUS_LABELS[i.status]}`, go: `#/maintenance/${i.id}` })),
        ...hos.slice(0, 5).map((h) => ({ kind: 'Handovers', label: `${ukDate(h.shift_date)}, ${h.author_name}`, meta: (h.summary || '').slice(0, 90), go: `#/handovers/${h.id}` })),
        ...jobs.filter((j) => has(j.title, j.location, j.notes)).slice(0, 4).map((j) => ({ kind: 'Planned jobs', label: j.title, meta: `${AREA_LABELS[j.area]}. Next due ${ukDate(j.next_due)}`, go: `#/planned/${j.id}` })),
        ...notices.filter((n) => has(n.title, n.body)).slice(0, 4).map((n) => ({ kind: 'Notices', label: n.title, meta: ukDate(n.created_at), go: '#/notices/all' })),
        ...cmdHits,
      ];
      sel = 0; draw();
    } catch { /* keep the commands */ }
  }

  let t;
  input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(search, 220); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(items.length - 1, sel + 1); draw(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); draw(); }
    else if (e.key === 'Enter') { e.preventDefault(); if (items[sel]) go(items[sel]); }
    else if (e.key === 'Escape') { e.preventDefault(); close(); }
  });
  box.addEventListener('mousedown', (e) => { if (e.target === box) close(); });
  box.querySelector('.qs-close').addEventListener('click', close);
  box.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } });
  input.focus();
  search();
}
