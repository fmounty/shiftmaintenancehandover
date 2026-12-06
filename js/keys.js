// Contractor key log: lend a key, see who has it, sign it back in.
//   #/keys            keys out right now
//   #/keys/all        every key, in or out (managers add and edit keys here)
//   #/keys/history    past loans, searchable
//   #/keys/lend[/id]  lend a key (optionally a particular one)
//   #/keys/loan/id    one loan, with the contractor's signature

import { rpc } from './supabase.js?v=27';
import { esc, toast, friendlyError, ukDate, ukTime, ukDateTime, AREA_LABELS } from './utils.js?v=27';

const telHref = (p) => `tel:${String(p).replace(/[^\d+]/g, '')}`;

function span(ms) {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h${m % 60 ? ` ${m % 60}m` : ''}`;
  return `${Math.round(h / 24)} days`;
}

const whenShort = (iso) => {
  const d = new Date(iso);
  return new Date().toDateString() === d.toDateString() ? ukTime(d) : `${ukDate(d)} ${ukTime(d)}`;
};

const fob = (k) => `<span class="fob" aria-hidden="true"><span class="fob-hole"></span>${esc(k.key_tag ?? k.tag ?? '') || '🔑'}</span>`;

export function viewKeys(el, rest, me) {
  const [first, second] = rest;
  if (first === 'lend') return lendForm(el, me, second || null);
  if (first === 'loan' && second) return loanView(el, me, second);
  return boardView(el, me, first === 'all' ? 'all' : first === 'history' ? 'history' : 'out');
}

// ---------------------------------------------------------------- Dashboard panel
export function keysPanelHtml(out) {
  if (!out?.length) return '';
  const overdue = out.filter((l) => l.overdue).length;
  return `
    <div class="panel keys-panel ${overdue ? 'has-overdue' : ''}">
      <div class="panel-head"><h2>Contractor keys out${overdue ? ` <span class="badge urgent">${overdue} overdue</span>` : ''}</h2><a href="#/keys">Key log</a></div>
      <div class="panel-body">
        <ul class="key-mini">${out.map((l) => `
          <li class="${l.overdue ? 'overdue' : ''}">
            <a href="#/keys/loan/${l.id}">${fob(l)}<span><b>${esc(l.key_label)}</b> with ${esc(l.contractor)}${l.company ? `, ${esc(l.company)}` : ''}
              <small>${l.overdue ? `Overdue by ${span(Date.now() - new Date(l.due_back))}` : `Due back ${whenShort(l.due_back)}`}</small></span></a>
          </li>`).join('')}</ul>
      </div>
    </div>`;
}

// ---------------------------------------------------------------- Board
async function boardView(el, me, tab) {
  el.innerHTML = `
    <div class="page-head">
      <div>
        <h1>Contractor keys</h1>
        <p class="muted" style="margin:0">Who has which key, and when it's due back.</p>
      </div>
      <a class="btn" href="#/keys/lend">Lend a key</a>
    </div>
    <nav class="tabs" aria-label="Key views">
      <a href="#/keys" class="${tab === 'out' ? 'active' : ''}">Out now</a>
      <a href="#/keys/all" class="${tab === 'all' ? 'active' : ''}">All keys</a>
      <a href="#/keys/history" class="${tab === 'history' ? 'active' : ''}">History</a>
    </nav>
    <div id="keyBody"><p class="muted">Loading…</p></div>`;
  const body = el.querySelector('#keyBody');
  if (tab === 'history') return historyTab(body);

  let b;
  try { b = await rpc('app_key_board'); } catch (err) { body.innerHTML = `<div class="alert error">${esc(friendlyError(err))}</div>`; return; }
  const reload = () => boardView(el, me, tab);

  if (tab === 'all') return allKeysTab(body, b, reload);

  if (!b.keys.length) {
    body.innerHTML = `<div class="empty"><p>No keys have been added yet.${b.can_manage ? ' Add the keys contractors borrow, like the plant room or roof access.' : ' Ask a duty manager to add the keys contractors borrow.'}</p>
      ${b.can_manage ? '<a class="btn" href="#/keys/all">Add keys</a>' : ''}</div>`;
    return;
  }
  if (!b.out.length) {
    body.innerHTML = `<div class="all-clear">✓ All keys are in.</div>`;
    return;
  }
  body.innerHTML = `<div class="loan-list">${b.out.map(loanCard).join('')}</div>`;
  bindReturn(body, reload);
}

function loanCard(l) {
  const since = span(Date.now() - new Date(l.issued_at));
  return `
    <article class="loan-card ${l.overdue ? 'overdue' : ''}">
      <div class="loan-key">${fob(l)}<div><h2><a href="#/keys/loan/${l.id}">${esc(l.key_label)}</a></h2>
        ${l.key_area ? `<span class="muted">${esc(AREA_LABELS[l.key_area] || l.key_area)}</span>` : ''}</div></div>
      <div class="loan-who">
        <b>${esc(l.contractor)}</b>${l.company ? `, ${esc(l.company)}` : ''}
        ${l.phone ? `<a class="loan-phone" href="${telHref(l.phone)}">${esc(l.phone)}</a>` : ''}
        ${l.purpose ? `<div class="muted">${esc(l.purpose)}</div>` : ''}
        ${l.issue_id ? `<div><a href="#/maintenance/${l.issue_id}">Job: ${esc(l.issue_title || 'maintenance issue')}</a></div>` : ''}
      </div>
      <div class="loan-time">
        <div>Out since ${whenShort(l.issued_at)} <span class="muted">(${since})</span></div>
        <div class="${l.overdue ? 'due-late' : ''}">${l.overdue ? `Overdue by ${span(Date.now() - new Date(l.due_back))}, was due ${whenShort(l.due_back)}` : `Due back ${whenShort(l.due_back)}`}</div>
        <div class="muted">Lent by ${esc(l.issued_by_name)}</div>
      </div>
      <div class="loan-act">
        <button class="btn" data-return="${l.id}">Key returned</button>
      </div>
    </article>`;
}

function bindReturn(scope, reload) {
  scope.querySelectorAll('[data-return]').forEach((btn) => btn.onclick = () => {
    const act = btn.closest('.loan-act');
    act.innerHTML = `
      <label class="sr-only" for="rn-${btn.dataset.return}">Note</label>
      <input id="rn-${btn.dataset.return}" placeholder="Note (optional), e.g. room locked" maxlength="300">
      <div class="row"><button class="btn" data-confirm>Confirm returned</button><button class="btn secondary" data-cancel>Cancel</button></div>`;
    act.querySelector('input').focus();
    act.querySelector('[data-cancel]').onclick = reload;
    act.querySelector('[data-confirm]').onclick = async (e) => {
      e.target.disabled = true;
      try {
        await rpc('app_key_return', { p_loan: btn.dataset.return, p_note: act.querySelector('input').value });
        toast('Key signed back in.');
        reload();
      } catch (err) { e.target.disabled = false; toast(friendlyError(err), 'error'); }
    };
  });
}

function allKeysTab(body, b, reload) {
  const active = b.keys.filter((k) => k.active);
  const retired = b.keys.filter((k) => !k.active);
  const row = (k) => `
    <li class="key-row ${k.loan ? (k.loan.overdue ? 'is-late' : 'is-out') : ''} ${k.active ? '' : 'retired'}">
      ${fob({ tag: k.tag })}
      <div class="key-row-main">
        <b>${esc(k.label)}</b>${k.area ? ` <span class="muted">${esc(AREA_LABELS[k.area] || k.area)}</span>` : ''}
        ${k.notes ? `<div class="muted">${esc(k.notes)}</div>` : ''}
        <div>${!k.active ? '<span class="pill off">Not in use</span>'
          : k.loan ? `<span class="pill ${k.loan.overdue ? 'late' : 'out'}">${k.loan.overdue ? 'Overdue' : 'Out'}</span> with <a href="#/keys/loan/${k.loan.id}">${esc(k.loan.contractor)}</a>${k.loan.company ? `, ${esc(k.loan.company)}` : ''}`
          : '<span class="pill ok">In</span>'}</div>
      </div>
      <div class="row key-row-act">
        ${k.active && !k.loan ? `<a class="btn small" href="#/keys/lend/${k.id}">Lend</a>` : ''}
        ${b.can_manage ? `<button class="btn small secondary" data-edit="${k.id}">Edit</button>` : ''}
      </div>
    </li>`;

  body.innerHTML = `
    ${b.can_manage ? `<div class="row" style="margin-bottom:1rem"><button class="btn secondary" id="addKey">Add a key</button></div><div id="keyFormSlot"></div>` : ''}
    ${active.length ? `<ul class="key-rows">${active.map(row).join('')}</ul>` : '<div class="empty"><p>No keys yet.</p></div>'}
    ${retired.length ? `<details class="retired-keys"><summary>Keys not in use (${retired.length})</summary><ul class="key-rows">${retired.map(row).join('')}</ul></details>` : ''}`;

  const slot = body.querySelector('#keyFormSlot');
  const open = (k) => {
    slot.innerHTML = `
      <form class="card key-form" id="keyForm">
        <h2>${k ? 'Edit key' : 'Add a key'}</h2>
        <div class="key-form-grid">
          <div><label for="kLabel">What it opens</label><input id="kLabel" required maxlength="80" value="${esc(k?.label || '')}" placeholder="e.g. Plant room"></div>
          <div><label for="kTag">Fob number <span class="muted">(optional)</span></label><input id="kTag" maxlength="20" value="${esc(k?.tag || '')}" placeholder="e.g. K12"></div>
          <div><label for="kArea">Area <span class="muted">(optional)</span></label>
            <select id="kArea"><option value="">None</option>${Object.entries(AREA_LABELS).map(([v, l]) => `<option value="${v}" ${k?.area === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        </div>
        <label for="kNotes">Notes <span class="muted">(optional)</span></label>
        <input id="kNotes" maxlength="300" value="${esc(k?.notes || '')}" placeholder="e.g. Red fob, kept in the duty manager's key safe">
        ${k ? `<label class="check"><input type="checkbox" id="kActive" ${k.active ? 'checked' : ''}><span>In use (untick if the key is lost or no longer needed)</span></label>` : ''}
        <div class="row" style="margin-top:1rem"><button class="btn" type="submit">${k ? 'Save' : 'Add key'}</button><button class="btn secondary" type="button" id="kCancel">Cancel</button></div>
      </form>`;
    slot.querySelector('#kLabel').focus();
    slot.querySelector('#kCancel').onclick = () => { slot.innerHTML = ''; };
    slot.querySelector('#keyForm').onsubmit = async (e) => {
      e.preventDefault();
      try {
        await rpc('app_key_save', {
          p_id: k?.id ?? null, p_label: slot.querySelector('#kLabel').value, p_tag: slot.querySelector('#kTag').value,
          p_area: slot.querySelector('#kArea').value || null, p_notes: slot.querySelector('#kNotes').value,
          p_active: k ? slot.querySelector('#kActive').checked : true,
        });
        toast(k ? 'Key saved.' : 'Key added.');
        reload();
      } catch (err) { toast(friendlyError(err), 'error'); }
    };
    slot.scrollIntoView({ block: 'nearest' });
  };
  body.querySelector('#addKey')?.addEventListener('click', () => open(null));
  body.querySelectorAll('[data-edit]').forEach((btn) => btn.onclick = () => open(b.keys.find((k) => k.id === btn.dataset.edit)));
}

async function historyTab(body) {
  body.innerHTML = `
    <label for="kq" class="sr-only">Search</label>
    <input id="kq" type="search" placeholder="Search by contractor, company or key" autocomplete="off">
    <div id="histList" style="margin-top:1rem"><p class="muted">Loading…</p></div>`;
  const list = body.querySelector('#histList');
  let seq = 0;
  const load = async () => {
    const mine = ++seq;
    let rows;
    try { rows = await rpc('app_key_history', { p_key: null, p_q: body.querySelector('#kq').value, p_limit: 200 }); }
    catch (err) { list.innerHTML = `<div class="alert error">${esc(friendlyError(err))}</div>`; return; }
    if (mine !== seq) return;
    if (!rows.length) { list.innerHTML = '<p class="muted">No key loans found.</p>'; return; }
    list.innerHTML = `<div class="table-wrap"><table class="key-hist">
      <thead><tr><th>Key</th><th>Contractor</th><th>Out</th><th>Back</th><th>Time out</th></tr></thead>
      <tbody>${rows.map((l) => `<tr>
        <td><a href="#/keys/loan/${l.id}">${esc(l.key_label)}</a>${l.key_tag ? ` <span class="muted">${esc(l.key_tag)}</span>` : ''}</td>
        <td>${esc(l.contractor)}${l.company ? `<div class="muted">${esc(l.company)}</div>` : ''}</td>
        <td>${ukDateTime(l.issued_at)}<div class="muted">by ${esc(l.issued_by_name)}</div></td>
        <td>${l.returned_at ? `${ukDateTime(l.returned_at)}${l.returned_late ? ' <span class="pill late">Late</span>' : ''}<div class="muted">to ${esc(l.returned_to_name || '')}</div>`
          : `<span class="pill ${l.overdue ? 'late' : 'out'}">${l.overdue ? 'Overdue' : 'Still out'}</span>`}</td>
        <td>${span((l.returned_at ? new Date(l.returned_at) : Date.now()) - new Date(l.issued_at))}</td></tr>`).join('')}</tbody>
    </table></div>`;
  };
  let t;
  body.querySelector('#kq').oninput = () => { clearTimeout(t); t = setTimeout(load, 250); };
  load();
}

// ---------------------------------------------------------------- Lend
async function lendForm(el, me, keyId) {
  el.innerHTML = '<p class="muted">Loading…</p>';
  let b;
  try { b = await rpc('app_key_board'); } catch (err) { el.innerHTML = `<div class="alert error">${esc(friendlyError(err))}</div>`; return; }
  const keys = b.keys.filter((k) => k.active);
  if (!keys.length) {
    el.innerHTML = `<p class="crumb"><a href="#/keys">Contractor keys</a></p><h1>Lend a key</h1>
      <div class="empty"><p>No keys have been added yet.${b.can_manage ? '' : ' Ask a duty manager to add them.'}</p>${b.can_manage ? '<a class="btn" href="#/keys/all">Add keys</a>' : ''}</div>`;
    return;
  }

  const pad2 = (n) => String(n).padStart(2, '0');
  const toDate = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const toTime = (d) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const roundUp = (d) => { d.setMinutes(Math.ceil(d.getMinutes() / 15) * 15, 0, 0); return d; };
  const presets = [
    ['1 hour', () => roundUp(new Date(Date.now() + 3600e3))],
    ['2 hours', () => roundUp(new Date(Date.now() + 2 * 3600e3))],
    ['4 hours', () => roundUp(new Date(Date.now() + 4 * 3600e3))],
    ['End of today', () => { const d = new Date(); d.setHours(22, 0, 0, 0); return d < new Date() ? roundUp(new Date(Date.now() + 3600e3)) : d; }],
  ];
  const start = presets[1][1]();

  el.innerHTML = `
    <p class="crumb"><a href="#/keys">Contractor keys</a></p>
    <h1>Lend a key</h1>
    <form id="lendForm" class="ho-form">
      <div class="panel"><div class="panel-body">
        <fieldset class="key-pick">
          <legend>Which key?</legend>
          ${keys.map((k) => `
            <label class="${k.loan ? 'is-out' : ''}"><input type="radio" name="key" value="${k.id}" ${k.loan ? 'disabled' : ''} ${k.id === keyId ? 'checked' : ''} required>
              <span>${fob({ tag: k.tag })}<b>${esc(k.label)}</b><small>${k.loan ? `Out with ${esc(k.loan.contractor)}` : k.area ? esc(AREA_LABELS[k.area] || '') : 'Available'}</small></span></label>`).join('')}
        </fieldset>
      </div></div>

      <div class="panel"><div class="panel-body">
        <h2 class="form-h">Who's taking it?</h2>
        <label for="lName">Contractor's name</label>
        <input id="lName" required maxlength="100" list="knownContractors" autocomplete="off" placeholder="Start typing, past contractors are suggested">
        <datalist id="knownContractors">${b.contractors.map((c) => `<option value="${esc(c.contractor)}">${esc(c.company)}</option>`).join('')}</datalist>
        <div class="key-form-grid two">
          <div><label for="lCompany">Company <span class="muted">(optional)</span></label><input id="lCompany" maxlength="100" placeholder="e.g. Smith Plumbing"></div>
          <div><label for="lPhone">Mobile <span class="muted">(optional)</span></label><input id="lPhone" type="tel" maxlength="40" placeholder="So you can chase the key"></div>
        </div>
        <label for="lPurpose">What are they doing? <span class="muted">(optional)</span></label>
        <input id="lPurpose" maxlength="300" placeholder="e.g. Annual boiler service">
        ${b.open_issues.length ? `
          <label for="lIssue">For a maintenance issue? <span class="muted">(optional)</span></label>
          <select id="lIssue"><option value="">No</option>${b.open_issues.map((i) => `<option value="${i.id}">${esc(i.title)} (${esc(AREA_LABELS[i.area] || i.area)})</option>`).join('')}</select>` : ''}
      </div></div>

      <div class="panel"><div class="panel-body">
        <h2 class="form-h">Due back</h2>
        <div class="chips" role="group" aria-label="Due back">
          ${presets.map(([l], i) => `<button type="button" class="chip" data-preset="${i}" aria-pressed="${i === 1}">${l}</button>`).join('')}
        </div>
        <div class="key-form-grid two">
          <div><label for="lDate">Date</label><input id="lDate" type="date" required value="${toDate(start)}"></div>
          <div><label for="lTime">Time</label><input id="lTime" type="time" required step="300" value="${toTime(start)}"></div>
        </div>
      </div></div>

      <div class="panel"><div class="panel-body">
        <h2 class="form-h">Contractor's signature <span class="muted">(optional)</span></h2>
        <p class="muted" style="margin-top:0">Hand them the screen to sign with a finger.</p>
        <div class="sig-wrap"><canvas id="sig" class="sig" aria-label="Signature pad"></canvas><span class="sig-line" aria-hidden="true">Sign here</span></div>
        <button type="button" class="btn small secondary" id="sigClear">Clear signature</button>
      </div></div>

      <div class="row">
        <button class="btn" type="submit" id="lendBtn">Lend key</button>
        <a class="btn secondary" href="#/keys">Cancel</a>
      </div>
    </form>`;

  // Fill in company and phone for someone who's borrowed a key before.
  const name = el.querySelector('#lName');
  name.addEventListener('change', () => {
    const c = b.contractors.find((x) => x.contractor.toLowerCase() === name.value.trim().toLowerCase());
    if (!c) return;
    const co = el.querySelector('#lCompany'); const ph = el.querySelector('#lPhone');
    if (!co.value) co.value = c.company;
    if (!ph.value) ph.value = c.phone;
  });

  const setDue = (d) => { el.querySelector('#lDate').value = toDate(d); el.querySelector('#lTime').value = toTime(d); };
  el.querySelectorAll('[data-preset]').forEach((c) => c.onclick = () => {
    setDue(presets[c.dataset.preset][1]());
    el.querySelectorAll('[data-preset]').forEach((x) => x.setAttribute('aria-pressed', x === c));
  });
  ['#lDate', '#lTime'].forEach((s) => el.querySelector(s).addEventListener('input', () => el.querySelectorAll('[data-preset]').forEach((x) => x.setAttribute('aria-pressed', 'false'))));

  const sig = signaturePad(el.querySelector('#sig'));
  el.querySelector('#sigClear').onclick = sig.clear;

  el.querySelector('#lendForm').onsubmit = async (e) => {
    e.preventDefault();
    const key = el.querySelector('input[name=key]:checked');
    if (!key) { toast('Pick which key is going out.', 'error'); return; }
    const due = new Date(`${el.querySelector('#lDate').value}T${el.querySelector('#lTime').value}`);
    if (Number.isNaN(due.getTime()) || due < new Date(Date.now() - 5 * 60e3)) { toast('The due-back time has already passed. Pick a later time.', 'error'); return; }
    const btn = el.querySelector('#lendBtn');
    btn.disabled = true;
    try {
      const id = await rpc('app_key_lend', {
        p_key: key.value, p_contractor: name.value, p_company: el.querySelector('#lCompany').value,
        p_phone: el.querySelector('#lPhone').value, p_purpose: el.querySelector('#lPurpose').value,
        p_issue: el.querySelector('#lIssue')?.value || null, p_due_back: due.toISOString(), p_signature: sig.dataUrl(),
      });
      toast(`Key lent to ${name.value.trim()}. Due back ${whenShort(due)}.`);
      location.hash = `#/keys/loan/${id}`;
    } catch (err) { btn.disabled = false; toast(friendlyError(err), 'error'); }
  };
}

// A finger or mouse signature box. Returns a small PNG, or null if nothing was drawn.
function signaturePad(canvas) {
  const ctx = canvas.getContext('2d');
  let drawing = false; let drawn = false; let last = null;
  const size = () => {
    const r = canvas.getBoundingClientRect();
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(r.width * ratio); canvas.height = Math.round(r.height * ratio);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.lineWidth = 2.4; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#0e2a3b';
    drawn = false;
  };
  size();
  const pos = (e) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  canvas.addEventListener('pointerdown', (e) => { drawing = true; last = pos(e); canvas.setPointerCapture(e.pointerId); e.preventDefault(); });
  canvas.addEventListener('pointermove', (e) => {
    if (!drawing) return;
    const p = pos(e);
    ctx.beginPath(); ctx.moveTo(last.x, last.y); ctx.lineTo(p.x, p.y); ctx.stroke();
    last = p; drawn = true; canvas.parentElement.classList.add('signed');
  });
  const stop = () => { drawing = false; };
  canvas.addEventListener('pointerup', stop);
  canvas.addEventListener('pointercancel', stop);
  return {
    clear: () => { ctx.clearRect(0, 0, canvas.width, canvas.height); drawn = false; canvas.parentElement.classList.remove('signed'); },
    dataUrl: () => {
      if (!drawn) return null;
      // Shrink to at most 600px wide so it stays small.
      const scale = Math.min(1, 600 / canvas.width);
      const out = document.createElement('canvas');
      out.width = Math.round(canvas.width * scale); out.height = Math.round(canvas.height * scale);
      out.getContext('2d').drawImage(canvas, 0, 0, out.width, out.height);
      return out.toDataURL('image/png');
    },
  };
}

// ---------------------------------------------------------------- One loan
async function loanView(el, me, id) {
  el.innerHTML = '<p class="muted">Loading…</p>';
  let l;
  try { l = await rpc('app_key_loan_get', { p_id: id }); } catch (err) { el.innerHTML = `<div class="alert error">${esc(friendlyError(err))}</div>`; return; }
  const out = !l.returned_at;
  el.innerHTML = `
    <p class="crumb"><a href="#/keys">Contractor keys</a></p>
    <div class="page-head">
      <div class="loan-key big">${fob(l)}<div><h1>${esc(l.key_label)}</h1>
        <p class="muted" style="margin:0">${out ? (l.overdue ? '<span class="pill late">Overdue</span>' : '<span class="pill out">Out</span>')
          : `<span class="pill ok">Returned</span>${l.returned_late ? ' <span class="pill late">Late</span>' : ''}`}</p></div></div>
    </div>
    <div class="dash-cols">
      <div>
        <div class="panel"><div class="panel-body">
          <dl class="rep-facts">
            <div><dt>Contractor</dt><dd>${esc(l.contractor)}</dd></div>
            ${l.company ? `<div><dt>Company</dt><dd>${esc(l.company)}</dd></div>` : ''}
            ${l.phone ? `<div><dt>Mobile</dt><dd><a href="${telHref(l.phone)}">${esc(l.phone)}</a></dd></div>` : ''}
            ${l.purpose ? `<div><dt>Doing</dt><dd>${esc(l.purpose)}</dd></div>` : ''}
            ${l.issue_id ? `<div><dt>Maintenance issue</dt><dd><a href="#/maintenance/${l.issue_id}">${esc(l.issue_title || 'Open')}</a></dd></div>` : ''}
            <div><dt>Lent</dt><dd>${ukDateTime(l.issued_at)} by ${esc(l.issued_by_name)}</dd></div>
            <div><dt>Due back</dt><dd class="${l.overdue ? 'due-late' : ''}">${ukDateTime(l.due_back)}</dd></div>
            ${out ? `<div><dt>Out for</dt><dd>${span(Date.now() - new Date(l.issued_at))}</dd></div>`
              : `<div><dt>Returned</dt><dd>${ukDateTime(l.returned_at)} to ${esc(l.returned_to_name || '')}</dd></div>
                 <div><dt>Out for</dt><dd>${span(new Date(l.returned_at) - new Date(l.issued_at))}</dd></div>
                 ${l.return_note ? `<div><dt>Note</dt><dd>${esc(l.return_note)}</dd></div>` : ''}`}
          </dl>
          ${out ? '<div class="loan-act" style="margin-top:1rem"><button class="btn" data-return="' + l.id + '">Key returned</button></div>' : ''}
        </div></div>
      </div>
      <div>
        <div class="panel"><div class="panel-head"><h2>Signature</h2></div><div class="panel-body">
          ${l.signature ? `<img class="sig-img" src="${esc(l.signature)}" alt="Signature of ${esc(l.contractor)}">` : '<p class="muted">Not signed.</p>'}
        </div></div>
      </div>
    </div>`;
  bindReturn(el, () => loanView(el, me, id));
}
