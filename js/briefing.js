// "Start my shift": one guided pass through everything the incoming manager needs.

import { rpc } from './supabase.js?v=15';
import { esc, toast, friendlyError, ukDate, ukTime, ukDateTime, AREA_LABELS, PRIORITY_LABELS, priorityBadge } from './utils.js?v=15';
import { runStatus } from './checklists.js?v=15';

const NTK = [['member_incidents', 'Member incidents'], ['first_aid', 'First aid given'], ['pool_checks', 'Pool checks'],
  ['opening_closing_checks', 'Opening and closing checks'], ['other_notes', 'Anything else']];

export async function viewBriefing(el, rest, me) {
  el.innerHTML = '<div class="brief-loading"><div class="lane-rope"></div><p>Getting your shift ready…</p></div>';
  let d, notices, actions, checks, h = null;
  try {
    [d, notices, actions, checks] = await Promise.all([
      rpc('app_dashboard'), rpc('app_notice_list', { p_scope: 'current' }), rpc('app_actions_open', { p_mine: false }), rpc('app_checklists_today'),
    ]);
    if (d.latest_handover) h = await rpc('app_handover_get', { p_id: d.latest_handover.id });
  } catch (err) { el.innerHTML = `<div class="alert error">${esc(friendlyError(err))}</div>`; return; }

  const mine = actions.filter((a) => a.assignee_id === me.id || !a.assignee_id);
  const steps = [
    { key: 'handover', title: 'Latest handover', render: () => handoverStep(h, me) },
    { key: 'notices', title: 'Notices', render: () => noticesStep(notices.filter((n) => !n.read_by_me)) },
    { key: 'actions', title: 'Your actions', render: () => actionsStep(mine, me) },
    { key: 'issues', title: 'Maintenance', render: () => issuesStep(d) },
    { key: 'checks', title: 'Checks', render: () => checksStep(checks) },
  ];
  let at = 0;

  function draw() {
    const step = steps[at];
    el.innerHTML = `
      <div class="brief">
        <div class="brief-head">
          <div>
            <p class="muted" style="margin:0">Start my shift</p>
            <h1>${esc(step.title)}</h1>
          </div>
          <a class="btn secondary small" href="#/">Skip to dashboard</a>
        </div>
        <ol class="brief-steps" aria-label="Steps">
          ${steps.map((s, n) => `<li class="${n < at ? 'past' : n === at ? 'now' : ''}"><button type="button" data-n="${n}" ${n === at ? 'aria-current="step"' : ''}>${esc(s.title)}</button></li>`).join('')}
        </ol>
        <div class="brief-body" id="body">${step.render()}</div>
        <div class="brief-foot">
          ${at > 0 ? '<button class="btn secondary" id="back">Back</button>' : '<span></span>'}
          <button class="btn" id="next">${at === steps.length - 1 ? 'Finish' : 'Next'}</button>
        </div>
      </div>`;
    bind(step.key);
    el.querySelectorAll('.brief-steps button').forEach((b) => b.onclick = () => { at = Number(b.dataset.n); draw(); });
    el.querySelector('#back')?.addEventListener('click', () => { at--; draw(); });
    el.querySelector('#next').onclick = () => {
      if (at < steps.length - 1) { at++; draw(); window.scrollTo({ top: 0 }); }
      else finish();
    };
  }

  function finish() {
    el.innerHTML = `
      <div class="brief brief-done">
        <div class="done-mark" aria-hidden="true">✓</div>
        <h1>You're all set${me.full_name ? `, ${esc(me.full_name.split(' ')[0])}` : ''}</h1>
        <p class="muted">Have a good shift. When it ends, write your handover so the next person is just as ready.</p>
        <div class="row" style="justify-content:center">
          <a class="btn" href="#/">Go to dashboard</a>
          <a class="btn secondary" href="#/checks">Open checks</a>
        </div>
      </div>`;
  }

  function bind(key) {
    const body = el.querySelector('#body');
    if (key === 'handover' && h) {
      body.querySelector('#ack')?.addEventListener('click', async (e) => {
        e.target.disabled = true;
        try { await rpc('app_handover_acknowledge', { p_id: h.id }); h.acknowledged_by_me = true; toast('Marked as read.'); at++; draw(); }
        catch (err) { e.target.disabled = false; toast(friendlyError(err), 'error'); }
      });
    }
    if (key === 'notices') {
      body.querySelectorAll('.got-it').forEach((b) => b.onclick = async () => {
        const id = b.closest('[data-id]').dataset.id;
        b.disabled = true;
        try {
          await rpc('app_notice_read', { p_id: id });
          notices.find((n) => n.id === id).read_by_me = true;
          b.outerHTML = '<span class="read-tick">✓ Read</span>';
        } catch (err) { b.disabled = false; toast(friendlyError(err), 'error'); }
      });
    }
    if (key === 'actions') {
      body.querySelectorAll('input[type=checkbox]').forEach((cb) => cb.onchange = async () => {
        const a = mine.find((x) => x.id === cb.closest('[data-id]').dataset.id);
        try {
          await rpc('app_action_update', { p_id: a.id, p_status: cb.checked ? 'done' : 'open', p_assignee: a.assignee_id, p_priority: null });
          cb.closest('li').classList.toggle('done', cb.checked);
        } catch (err) { cb.checked = !cb.checked; toast(friendlyError(err), 'error'); }
      });
    }
    if (key === 'checks') {
      body.querySelectorAll('.start').forEach((b) => b.onclick = async () => {
        b.disabled = true;
        try { location.hash = `#/checks/run/${await rpc('app_checklist_start', { p_template: b.dataset.id })}`; }
        catch (err) { b.disabled = false; toast(friendlyError(err), 'error'); }
      });
    }
  }

  draw();
}

function handoverStep(h, me) {
  if (!h) return '<div class="all-clear">✓ No handovers written yet.</div>';
  const notes = NTK.filter(([k]) => (h[k] || '').trim());
  return `
    <div class="panel"><div class="panel-body ho-body">
      <p class="muted" style="margin-bottom:.8rem">From ${esc(h.author_name)}, ${ukDate(h.shift_date)}${h.shift_start ? `, ${ukTime(h.shift_start)}–${ukTime(h.shift_end)}` : ''}</p>
      <section><h3>Summary</h3><p>${esc(h.summary) || '<span class="muted">No summary.</span>'}</p></section>
      ${notes.map(([k, l]) => `<section class="ntk"><h3>${l}</h3><p>${esc(h[k])}</p></section>`).join('')}
    </div></div>
    <div class="row">
      ${h.is_mine ? '<span class="muted">You wrote this one.</span>'
        : h.acknowledged_by_me ? '<span class="read-tick">✓ You\'ve read this</span>'
        : '<button class="btn" id="ack">I\'ve read this</button>'}
      <a class="link-btn" href="#/handovers/${h.id}">Open the full handover</a>
    </div>`;
}

function noticesStep(unread) {
  if (!unread.length) return '<div class="all-clear">✓ No new notices.</div>';
  return `<div class="notice-list">${unread.map((n) => `
    <article class="notice unread ${n.important ? 'important' : ''}" data-id="${n.id}">
      <div class="notice-top"><h3>${esc(n.title)}</h3>${n.important ? '<span class="badge urgent">Important</span>' : ''}</div>
      ${n.body ? `<p class="notice-body">${esc(n.body)}</p>` : ''}
      <div class="notice-meta"><span>${esc(n.author_name)}, ${ukDate(n.created_at)}</span></div>
      <div class="notice-actions"><button class="btn small got-it">Got it</button></div>
    </article>`).join('')}</div>`;
}

function actionsStep(list, me) {
  if (!list.length) return '<div class="all-clear">✓ No open actions for you.</div>';
  return `
    <p class="muted">Actions assigned to you, plus anything left for anyone. Tick them off as you go.</p>
    <ul class="actions panel" style="padding:.25rem 1.1rem">${list.map((a) => `
      <li class="action" data-id="${a.id}">
        <label class="tick"><input type="checkbox" aria-label="Done: ${esc(a.description)}"></label>
        <div class="action-main">
          <div class="action-text">${esc(a.description)}</div>
          <div class="action-meta">${priorityBadge(a.priority)}<span>${a.assignee_id === me.id ? 'For you' : 'Anyone'}</span>
            <a href="#/handovers/${a.handover_id}">From ${esc(a.handover_author)}, ${ukDate(a.shift_date)}</a></div>
        </div>
      </li>`).join('')}</ul>`;
}

function issuesStep(d) {
  if (!d.attention.length) return `<div class="all-clear">✓ Nothing flagged, urgent or high priority.</div>
    <p class="muted">${d.open_issues ? `${d.open_issues} other open ${d.open_issues === 1 ? 'issue' : 'issues'} in the <a href="#/maintenance">maintenance log</a>.` : ''}</p>`;
  return `
    <ul class="attn panel" style="padding:.5rem 1.1rem">${d.attention.map((i) => `
      <li><span class="dot ${i.flagged ? 'flag' : i.priority}"></span>
        <div><div class="t"><a href="#/maintenance/${i.id}">${esc(i.title)}</a></div>
        <div class="m">${esc(AREA_LABELS[i.area])}${i.location ? `, ${esc(i.location)}` : ''}. ${i.flagged ? 'Flagged' : `${PRIORITY_LABELS[i.priority]} priority`}, reported ${ukDate(i.created_at)}</div></div>
      </li>`).join('')}</ul>`;
}

function checksStep(templates) {
  if (!templates.length) return '<p class="muted">No checklists set up.</p>';
  return `<div class="check-cards">${templates.map((t) => {
    const last = t.runs[t.runs.length - 1];
    const st = last ? runStatus(last) : null;
    return `<section class="check-card">
      <div class="check-card-head"><h2>${esc(t.name)}</h2>${st ? `<span class="chk ${st.cls}">${esc(st.text)}</span>` : '<span class="chk todo">Not started</span>'}</div>
      <div class="row">${last && !last.completed_at ? `<a class="btn" href="#/checks/run/${last.id}">Continue</a>` : `<button class="btn ${last ? 'secondary' : ''} start" data-id="${t.id}">${last ? 'Start another' : 'Start'}</button>`}</div>
    </section>`;
  }).join('')}</div>`;
}
