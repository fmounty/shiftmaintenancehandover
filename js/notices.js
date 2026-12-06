// Notice board: managers post notices, everyone confirms they've read them.

import { rpc } from './supabase.js?v=48';
import { esc, toast, friendlyError, ukDate, ukDateTime, isManagerRole, SENSITIVE_NOTE_SHORT } from './utils.js?v=48';

const isManager = (me) => isManagerRole(me.role);
const londonToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(new Date());

export function viewNotices(el, rest, me) {
  const [first, second] = rest;
  if (first === 'new' && isManager(me)) return formView(el, me, null);
  if (second === 'edit' && isManager(me)) return formView(el, me, first);
  return listView(el, me, first === 'all' ? 'all' : 'current');
}

// One notice card. Used on this page and on the dashboard.
export function noticeCard(n, me, { compact = false } = {}) {
  const readLine = isManager(me)
    ? `<button type="button" class="link-btn readers" data-id="${n.id}">Read by ${n.read_count} of ${n.staff_count}</button>`
    : '';
  return `
    <article class="notice ${n.important ? 'important' : ''} ${n.read_by_me ? 'read' : 'unread'} ${n.expired ? 'expired' : ''}" data-id="${n.id}">
      <div class="notice-top">
        <h3>${n.pinned ? '<span class="pin" title="Pinned">📌</span>' : ''}${esc(n.title)}</h3>
        ${n.important ? '<span class="badge urgent">Important</span>' : ''}
        ${n.expired ? '<span class="badge">Expired</span>' : ''}
      </div>
      ${n.body ? `<p class="notice-body">${esc(n.body)}</p>` : ''}
      <div class="notice-meta">
        <span>${esc(n.author_name)}, ${ukDate(n.created_at)}${n.expires_on ? `. Until ${ukDate(n.expires_on)}` : ''}</span>
        ${compact ? '' : readLine}
      </div>
      <div class="notice-actions">
        ${n.read_by_me ? '<span class="read-tick">✓ You\'ve read this</span>' : '<button type="button" class="btn small got-it">Got it</button>'}
        ${!compact && n.can_edit ? `<a class="btn small secondary" href="#/notices/${n.id}/edit">Edit</a><button type="button" class="btn small secondary del">Delete</button>` : ''}
      </div>
      <div class="readers-box" hidden></div>
    </article>`;
}

// Wire up buttons inside any container holding notice cards.
export function bindNoticeCards(root, list, reload) {
  root.querySelectorAll('.notice .got-it').forEach((b) => b.onclick = async () => {
    const card = b.closest('.notice');
    b.disabled = true;
    try {
      await rpc('app_notice_read', { p_id: card.dataset.id });
      card.classList.remove('unread'); card.classList.add('read', 'just-read');
      b.outerHTML = '<span class="read-tick">✓ You\'ve read this</span>';
      setTimeout(reload, 700);
    } catch (err) { b.disabled = false; toast(friendlyError(err), 'error'); }
  });
  root.querySelectorAll('.notice .del').forEach((b) => b.onclick = async () => {
    const n = list.find((x) => x.id === b.closest('.notice').dataset.id);
    if (!confirm(`Delete "${n.title}"? To take it down but keep a record, edit it and set "Show until" to yesterday instead.`)) return;
    try { await rpc('app_notice_delete', { p_id: n.id }); toast('Notice deleted.'); reload(); }
    catch (err) { toast(friendlyError(err), 'error'); }
  });
  root.querySelectorAll('.notice .readers').forEach((b) => b.onclick = async () => {
    const box = b.closest('.notice').querySelector('.readers-box');
    if (!box.hidden) { box.hidden = true; return; }
    try {
      const r = await rpc('app_notice_readers', { p_id: b.dataset.id });
      box.innerHTML = `
        <div><b>Read</b><ul>${r.read.map((x) => `<li>${esc(x.full_name)} <span class="muted">${ukDateTime(x.read_at)}</span></li>`).join('') || '<li class="muted">No one yet</li>'}</ul></div>
        <div><b>Not read yet</b><ul>${r.not_read.map((x) => `<li>${esc(x)}</li>`).join('') || '<li class="muted">Everyone has read it</li>'}</ul></div>`;
      box.hidden = false;
    } catch (err) { toast(friendlyError(err), 'error'); }
  });
}

async function listView(el, me, scope) {
  el.innerHTML = `
    <div class="page-head">
      <div>
        <h1>Notice board</h1>
        <p class="muted" style="margin:0">Announcements for the team. Tap "Got it" once you've read each one.</p>
      </div>
      ${isManager(me) ? '<a class="btn" href="#/notices/new">Post a notice</a>' : ''}
    </div>
    <nav class="tabs" aria-label="Notices">
      <a href="#/notices" class="${scope === 'current' ? 'active' : ''}">Current</a>
      <a href="#/notices/all" class="${scope === 'all' ? 'active' : ''}">All, including expired</a>
    </nav>
    <div id="notices"><p class="muted">Loading…</p></div>`;
  const box = el.querySelector('#notices');
  let list;
  try { list = await rpc('app_notice_list', { p_scope: scope }); } catch (err) { box.innerHTML = `<div class="alert error">${esc(friendlyError(err))}</div>`; return; }
  if (!list.length) {
    box.innerHTML = `<div class="all-clear">✓ No ${scope === 'current' ? 'current ' : ''}notices.</div>`;
    return;
  }
  // unread first, then pinned/important/newest (already sorted that way by the database)
  list.sort((a, b) => Number(a.read_by_me) - Number(b.read_by_me));
  box.innerHTML = `<div class="notice-list">${list.map((n) => noticeCard(n, me)).join('')}</div>`;
  bindNoticeCards(box, list, () => listView(el, me, scope));
}

async function formView(el, me, id) {
  el.innerHTML = '<p class="muted">Loading…</p>';
  let n = { title: '', body: '', important: false, pinned: false, expires_on: '' };
  if (id) {
    try { n = (await rpc('app_notice_list', { p_scope: 'all' })).find((x) => x.id === id); } catch (err) { el.innerHTML = `<div class="alert error">${esc(friendlyError(err))}</div>`; return; }
    if (!n) { el.innerHTML = '<div class="alert error">That notice no longer exists.</div>'; return; }
  }
  el.innerHTML = `
    <p class="crumb"><a href="#/notices">Notice board</a></p>
    <h1>${id ? 'Edit notice' : 'Post a notice'}</h1>
    <form id="noticeForm" class="ho-form">
      <div class="panel"><div class="panel-body">
        <label for="title" style="margin-top:0">Headline</label>
        <input id="title" required maxlength="140" value="${esc(n.title)}" placeholder="e.g. Pool closed Sunday 09:00–12:00 for swim gala">
        <label for="body">Details <span class="muted">(optional)</span></label>
        <p class="field-hint">${esc(SENSITIVE_NOTE_SHORT)}</p>
        <textarea id="body" rows="5" maxlength="5000" placeholder="What staff need to know or do">${esc(n.body)}</textarea>
        <label for="expires">Show until <span class="muted">(optional)</span></label>
        <input id="expires" type="date" min="${londonToday()}" value="${esc(n.expires_on || '')}" style="max-width:14rem">
        <p class="muted" style="margin:.35rem 0 0;font-size:.9rem">After this date it moves to "All, including expired". Leave blank to keep it up until you remove it.</p>
        <div class="check-row">
          <label class="check"><input type="checkbox" id="important" ${n.important ? 'checked' : ''}><span><b>Important</b><br><span class="muted">Shown in red and at the top of everyone's dashboard until they've read it.</span></span></label>
          <label class="check"><input type="checkbox" id="pinned" ${n.pinned ? 'checked' : ''}><span><b>Pin to the top</b><br><span class="muted">Keeps it above newer notices.</span></span></label>
        </div>
      </div></div>
      <div class="form-foot">
        <button class="btn" type="submit" id="saveBtn">${id ? 'Save changes' : 'Post notice'}</button>
        <a class="btn secondary" href="#/notices">Cancel</a>
      </div>
    </form>`;
  if (id) el.querySelector('#expires').removeAttribute('min');

  el.querySelector('#noticeForm').onsubmit = async (e) => {
    e.preventDefault();
    const btn = el.querySelector('#saveBtn');
    btn.disabled = true;
    try {
      await rpc('app_notice_save', {
        p_id: id, p_title: el.querySelector('#title').value, p_body: el.querySelector('#body').value,
        p_important: el.querySelector('#important').checked, p_pinned: el.querySelector('#pinned').checked,
        p_expires_on: el.querySelector('#expires').value || null,
      });
      toast(id ? 'Notice updated.' : 'Notice posted. It\'s now on everyone\'s dashboard.');
      location.hash = '#/notices';
    } catch (err) { btn.disabled = false; toast(friendlyError(err), 'error'); }
  };
}
