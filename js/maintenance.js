// Step 3 – maintenance log: report, track Open → In Progress → Resolved, comment, flag (emails managers).

import { rpc, notifyFlaggedIssue } from './supabase.js?v=47';
import { queueIssue, isOfflineError, newRef } from './outbox.js?v=47';
import { photoPicker, uploadPhoto, preparePhoto, openViewer, thumbsHtml, MAX_PHOTOS } from './photos.js?v=47';
import { esc, toast, friendlyError, ukDate, ukDateTime, AREA_LABELS, PRIORITY_LABELS, STATUS_LABELS, priorityBadge, SENSITIVE_NOTE_SHORT } from './utils.js?v=47';

const FILTERS = [['open', 'Open'], ['flagged', 'Flagged'], ['resolved', 'Resolved'], ['all', 'All']];
const STEPS = ['open', 'in_progress', 'resolved'];

function ago(iso) {
  const days = Math.floor((Date.now() - new Date(iso)) / 86400000);
  if (days < 1) {
    const hours = Math.floor((Date.now() - new Date(iso)) / 3600000);
    return hours < 1 ? 'just now' : `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`;
  }
  return `${days} ${days === 1 ? 'day' : 'days'} ago`;
}

function statusPill(s) {
  return `<span class="pill ${s}">${STATUS_LABELS[s]}</span>`;
}

// Flag, then send the email, and tell the person exactly what happened.
// Every new issue is emailed to the Alerts list. Flagged ones get the red "Flagged" email.
async function emailIssue(id, { flagged = false, isNew = false } = {}) {
  const res = await notifyFlaggedIssue(id);
  const lead = flagged ? 'Flagged' : isNew ? 'Issue reported' : 'Email sent';
  const people = (n) => `${n} ${n === 1 ? 'person' : 'people'}`;
  if (res.ok) toast(lead === 'Email sent' ? `Email sent to ${people(res.sentTo.length)}.` : `${lead}. Email sent to ${people(res.sentTo.length)}.`);
  else toast(`${lead}, but the email didn't send: ${res.reason}`, 'error');
}

export function viewMaintenance(el, rest, me) {
  const [first, second] = rest;
  if (!first) return listView(el, me, {});
  if (first === 'area') return listView(el, me, { area: second });
  if (first === 'new') return formView(el, me, null);
  if (second === 'edit') return formView(el, me, first);
  return detailView(el, me, first);
}

function errorBox(el, err) {
  el.innerHTML = `<div class="alert error">${esc(friendlyError(err))}</div><p><a href="#/maintenance">Back to the maintenance log</a></p>`;
}

// ---------------------------------------------------------------- List
async function listView(el, me, { area }) {
  const state = { filter: 'open', area: AREA_LABELS[area] ? area : '' };

  el.innerHTML = `
    <div class="page-head">
      <h1>Maintenance log</h1>
      <a class="btn" href="#/maintenance/new">Report an issue</a>
    </div>
    <div class="filters">
      <div class="chips" role="group" aria-label="Show">
        ${FILTERS.map(([v, l]) => `<button type="button" class="chip" data-f="${v}" aria-pressed="${v === state.filter}">${l}</button>`).join('')}
      </div>
      <select id="areaFilter" aria-label="Area">
        <option value="">All areas</option>
        ${Object.entries(AREA_LABELS).map(([v, l]) => `<option value="${v}" ${v === state.area ? 'selected' : ''}>${l}</option>`).join('')}
      </select>
    </div>
    <div id="issues"><p class="muted">Loading…</p></div>`;

  const box = el.querySelector('#issues');
  async function load() {
    el.querySelectorAll('.chip').forEach((c) => c.setAttribute('aria-pressed', c.dataset.f === state.filter));
    box.innerHTML = '<p class="muted">Loading…</p>';
    let list;
    try { list = await rpc('app_issue_list', { p_filter: state.filter, p_area: state.area || null }); } catch (err) { return errorBox(box, err); }
    if (!list.length) {
      const where = state.area ? ` in ${AREA_LABELS[state.area]}` : '';
      const msg = { open: 'No open issues', flagged: 'No flagged issues', resolved: 'No resolved issues yet', all: 'No issues logged yet' }[state.filter];
      box.innerHTML = `<div class="all-clear">✓ ${msg}${where}.</div>`;
      return;
    }
    box.innerHTML = `<div class="issue-list">${list.map((i) => `
      <a class="issue ${i.flagged ? 'flagged' : ''} ${i.status}" href="#/maintenance/${i.id}">
        <div class="issue-area">${esc(AREA_LABELS[i.area])}</div>
        <div class="issue-main">
          <div class="issue-title">${i.flagged ? '<span class="flag-mark" title="Flagged">⚑</span>' : ''}${esc(i.title)}</div>
          <div class="issue-meta">
            ${statusPill(i.status)} ${priorityBadge(i.priority)}
            ${i.location ? `<span>${esc(i.location)}</span>` : ''}
            <span>${i.status === 'resolved' ? `Fixed ${ukDate(i.resolved_at)}` : `Reported ${ago(i.created_at)} by ${esc(i.reporter_name)}`}</span>
            ${i.comment_count ? `<span>${i.comment_count} ${i.comment_count === 1 ? 'comment' : 'comments'}</span>` : ''}
            ${i.photo_count ? `<span>${i.photo_count} ${i.photo_count === 1 ? 'photo' : 'photos'}</span>` : ''}
          </div>
        </div>
      </a>`).join('')}</div>`;
  }

  el.querySelectorAll('.chip').forEach((c) => c.onclick = () => { state.filter = c.dataset.f; load(); });
  el.querySelector('#areaFilter').onchange = (e) => { state.area = e.target.value; load(); };
  load();
}

// ---------------------------------------------------------------- Detail
async function detailView(el, me, id) {
  el.innerHTML = '<p class="muted">Loading…</p>';
  let i;
  try { i = await rpc('app_issue_get', { p_id: id }); } catch (err) { return errorBox(el, err); }
  const reload = () => detailView(el, me, id);
  const stepIdx = STEPS.indexOf(i.status);

  el.innerHTML = `
    <p class="crumb"><a href="#/maintenance">Maintenance log</a></p>
    <div class="page-head">
      <div>
        <div class="muted">${esc(AREA_LABELS[i.area])}${i.location ? `, ${esc(i.location)}` : ''}</div>
        <h1>${esc(i.title)}</h1>
        <div class="issue-meta">${priorityBadge(i.priority)} <span>Reported by ${esc(i.reporter_name)}${i.handover_id ? ` in <a href="#/handovers/${i.handover_id}">their handover</a>` : ''} ${ukDateTime(i.written_offline_at || i.created_at)}${i.written_offline_at ? ` <span class="offline-note">(written with no signal, sent ${ukDateTime(i.created_at)})</span>` : ''}</span></div>
      </div>
      <div class="row">
        ${i.can_edit ? `<a class="btn secondary" href="#/maintenance/${i.id}/edit">Edit</a>` : ''}
        ${i.can_delete ? '<button class="btn secondary" id="delBtn">Delete</button>' : ''}
      </div>
    </div>

    ${i.flagged ? `
      <div class="flag-bar">
        <div><strong>⚑ Flagged by ${esc(i.flagger_name || 'someone')}</strong> ${ukDateTime(i.flagged_at)}${i.flag_reason ? `<div>${esc(i.flag_reason)}</div>` : ''}</div>
        <div class="row">
          <button class="btn small secondary" id="resendBtn">Send the email again</button>
          <button class="btn small secondary" id="unflagBtn">Remove flag</button>
        </div>
      </div>` : ''}

    <div class="dash-cols">
      <div>
        <div class="panel">
          <div class="panel-head"><h2>Progress</h2></div>
          <div class="panel-body">
            <ol class="steps">
              ${STEPS.map((s, n) => `<li class="${n < stepIdx ? 'past' : n === stepIdx ? 'now' : ''}">
                <button type="button" data-s="${s}" ${n === stepIdx ? 'disabled aria-current="step"' : ''}>${STATUS_LABELS[s]}</button></li>`).join('')}
            </ol>
            <label for="statusNote" class="sr-only">Note with the status change</label>
            <input id="statusNote" placeholder="Optional note, e.g. contractor booked for Tuesday, or what was done to fix it">
            ${i.status === 'resolved' ? `<p class="muted" style="margin:.75rem 0 0">Fixed ${ukDateTime(i.resolved_at)}.</p>` : ''}
          </div>
        </div>

        <div class="panel">
          <div class="panel-head"><h2>Details</h2></div>
          <div class="panel-body ho-body"><p>${esc(i.description) || '<span class="muted">No extra details.</span>'}</p></div>
        </div>

        <div class="panel">
          <div class="panel-head"><h2>Photos</h2><span class="muted">${i.photos.length ? `${i.photos.length} of ${MAX_PHOTOS}` : ''}</span></div>
          <div class="panel-body">
            ${i.photos.length ? `<div class="photo-grid">${thumbsHtml(i.photos)}</div>` : '<p class="muted" style="margin-top:0">No photos yet. A quick picture helps whoever fixes it.</p>'}
            ${i.photos.length < MAX_PHOTOS ? `
              <label class="btn secondary small photo-add">
                <input type="file" accept="image/*" multiple hidden id="addPhotos">
                <span>Add photos</span>
              </label>` : ''}
          </div>
        </div>

        ${!i.flagged && i.status !== 'resolved' ? `
          <div class="panel">
            <div class="panel-head"><h2>Flag this issue</h2></div>
            <div class="panel-body">
              <p class="muted" style="margin-top:0">Flagging sends an urgent email and phone alerts to the maintenance team. Use it for anything that affects safety, closes an area or needs fixing today.</p>
              <form id="flagForm" class="row">
                <input id="flagReason" placeholder="Why it needs attention" style="flex:1;min-width:14rem">
                <button class="btn danger" type="submit">Flag as urgent</button>
              </form>
            </div>
          </div>` : ''}
      </div>

      <div>
        <div class="panel">
          <div class="panel-head"><h2>Updates</h2></div>
          <div class="panel-body">
            <ol class="timeline">${i.timeline.map(timelineItem).join('')}</ol>
            <form id="commentForm" class="comment-form">
              <label for="comment">Add an update</label>
              <textarea id="comment" rows="2" required placeholder="What's happened, who's been called, what's next"></textarea>
              <p><button class="btn" type="submit">Post update</button></p>
            </form>
          </div>
        </div>

        ${i.emails ? `
          <div class="panel">
            <div class="panel-head"><h2>Email alerts</h2></div>
            <div class="panel-body">
              ${i.emails.length ? `<ul class="readers">${i.emails.map((m) => `<li>
                <span>${m.success ? `Sent to ${esc(m.recipients.join(', '))}` : `<span style="color:var(--rope)">Not sent</span> ${esc(m.detail || '')}`}</span>
                <span class="muted">${ukDateTime(m.sent_at)}</span></li>`).join('')}</ul>`
                : '<p class="muted">No alerts sent for this issue.</p>'}
            </div>
          </div>` : ''}
      </div>
    </div>`;

  el.querySelectorAll('.photo-open').forEach((b) => b.onclick = () => {
    const p = i.photos.find((x) => x.id === b.closest('.photo').dataset.id);
    openViewer(p, i.photos);
  });
  el.querySelectorAll('.photo .photo-del').forEach((b) => b.onclick = async () => {
    if (!confirm('Delete this photo?')) return;
    try { await rpc('app_issue_photo_delete', { p_id: b.closest('.photo').dataset.id }); toast('Photo deleted.'); reload(); }
    catch (err) { toast(friendlyError(err), 'error'); }
  });
  el.querySelector('#addPhotos')?.addEventListener('change', async (e) => {
    const files = [...e.target.files].slice(0, MAX_PHOTOS - i.photos.length);
    const label = e.target.closest('label').querySelector('span');
    let added = 0;
    for (const [n, f] of files.entries()) {
      label.textContent = `Uploading ${n + 1} of ${files.length}…`;
      try { await uploadPhoto(i.id, await preparePhoto(f)); added++; }
      catch (err) { toast(friendlyError(err), 'error'); }
    }
    if (added) { toast(added === 1 ? 'Photo added.' : `${added} photos added.`); reload(); }
    else label.textContent = 'Add photos';
  });

  el.querySelectorAll('.steps button[data-s]').forEach((b) => b.onclick = async () => {
    try {
      await rpc('app_issue_set_status', { p_id: i.id, p_status: b.dataset.s, p_note: el.querySelector('#statusNote').value });
      if (b.dataset.s === 'resolved') {
        const res = await notifyFlaggedIssue(i.id, 'resolved');
        const people = (n) => `${n} ${n === 1 ? 'person' : 'people'}`;
        if (res.ok) toast(`Marked as resolved. Email sent to ${people(res.sentTo.length)}.`);
        else toast(`Marked as resolved, but the email didn't send: ${res.reason}`, 'error');
      } else toast(`Moved to ${STATUS_LABELS[b.dataset.s]}.`);
      reload();
    } catch (err) { toast(friendlyError(err), 'error'); }
  });

  el.querySelector('#flagForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    e.target.querySelector('button').disabled = true;
    try {
      await rpc('app_issue_flag', { p_id: i.id, p_flag: true, p_reason: el.querySelector('#flagReason').value });
      await emailIssue(i.id, { flagged: true });
      reload();
    } catch (err) { e.target.querySelector('button').disabled = false; toast(friendlyError(err), 'error'); }
  });

  el.querySelector('#unflagBtn')?.addEventListener('click', async () => {
    try { await rpc('app_issue_flag', { p_id: i.id, p_flag: false, p_reason: '' }); toast('Flag removed.'); reload(); }
    catch (err) { toast(friendlyError(err), 'error'); }
  });

  el.querySelector('#resendBtn')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    await emailIssue(i.id);
    reload();
  });

  el.querySelector('#delBtn')?.addEventListener('click', async () => {
    if (!confirm(`Delete "${i.title}"? This removes the issue and all its updates. To close a fixed issue, mark it as Resolved instead.`)) return;
    try { await rpc('app_issue_delete', { p_id: i.id }); toast('Issue deleted.'); location.hash = '#/maintenance'; }
    catch (err) { toast(friendlyError(err), 'error'); }
  });

  el.querySelector('#commentForm').onsubmit = async (e) => {
    e.preventDefault();
    try { await rpc('app_issue_comment', { p_id: i.id, p_body: el.querySelector('#comment').value }); toast('Update posted.'); reload(); }
    catch (err) { toast(friendlyError(err), 'error'); }
  };
}

function timelineItem(c) {
  const who = esc(c.author_name || 'Someone');
  let what;
  switch (c.kind) {
    case 'created': what = `<b>${who}</b> reported this`; break;
    case 'edited': what = `<b>${who}</b> edited the details`; break;
    case 'flag': what = `<b>${who}</b> flagged this`; break;
    case 'unflag': what = `<b>${who}</b> removed the flag`; break;
    case 'photo': what = `<b>${who}</b> added a photo`; break;
    case 'status': {
      const [s, ...note] = c.body.split('\n');
      what = `<b>${who}</b> moved it to ${STATUS_LABELS[s] || esc(s)}${note.length ? `<p>${esc(note.join('\n'))}</p>` : ''}`;
      return `<li class="tl-${c.kind} tl-${s}"><div>${what}</div><time>${ukDateTime(c.created_at)}</time></li>`;
    }
    default: what = `<b>${who}</b><p>${esc(c.body)}</p>`;
  }
  const extra = c.kind === 'flag' && c.body ? `<p>${esc(c.body)}</p>` : '';
  return `<li class="tl-${c.kind}"><div>${what}${extra}</div><time>${ukDateTime(c.created_at)}</time></li>`;
}

// ---------------------------------------------------------------- Report / edit
async function formView(el, me, id) {
  el.innerHTML = '<p class="muted">Loading…</p>';
  let i = null;
  if (id) {
    try { i = await rpc('app_issue_get', { p_id: id }); } catch (err) { return errorBox(el, err); }
    if (!i.can_edit) return errorBox(el, new Error('forbidden'));
  }
  const v = i || { area: '', priority: 'medium' };

  el.innerHTML = `
    <p class="crumb"><a href="${id ? `#/maintenance/${id}` : '#/maintenance'}">${id ? 'Back to issue' : 'Maintenance log'}</a></p>
    <h1>${id ? 'Edit issue' : 'Report an issue'}</h1>
    <form id="issueForm" class="ho-form">
      <div class="panel"><div class="panel-body">
        <fieldset class="area-pick">
          <legend>Where is it?</legend>
          ${Object.entries(AREA_LABELS).map(([k, l]) => `
            <label><input type="radio" name="area" value="${k}" ${v.area === k ? 'checked' : ''} required><span>${l}</span></label>`).join('')}
        </fieldset>
        <label for="location">Exact spot <span class="muted">(optional)</span></label>
        <input id="location" value="${esc(v.location || '')}" placeholder="e.g. Treadmill 4, ladies' changing shower 2">
        <label for="title">What's wrong?</label>
        <input id="title" required maxlength="140" value="${esc(v.title || '')}" placeholder="e.g. Belt slipping when running fast">
        <label for="description">More detail <span class="muted">(optional)</span></label>
        <p class="field-hint">${esc(SENSITIVE_NOTE_SHORT)}</p>
        <textarea id="description" rows="4" placeholder="When it started, whether it's taped off or out of use, anything already tried">${esc(v.description || '')}</textarea>
        <fieldset class="seg">
          <legend>How urgent?</legend>
          ${Object.entries(PRIORITY_LABELS).map(([k, l]) => `
            <label class="p-${k}"><input type="radio" name="priority" value="${k}" ${v.priority === k ? 'checked' : ''}><span>${l}</span></label>`).join('')}
        </fieldset>
      </div></div>

      ${!id ? `
        <div class="panel">
          <div class="panel-head"><h2>Photos <span class="muted" style="font-weight:400">(optional)</span></h2></div>
          <div class="panel-body" id="picker"></div>
        </div>
        <div class="panel flag-panel"><div class="panel-body">
          <div class="flag-row">
            <label class="flag-toggle" title="Flag as urgent"><input type="checkbox" id="flag" aria-describedby="flagHelp" ${v.priority === 'urgent' ? 'checked' : ''}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 21V4"/><path class="fl" d="M5 4h11.5l-2.2 4.2 2.2 4.3H5z"/></svg></label>
            <label class="flag-row-text" for="flag"><b id="flagTitle">Flag as urgent</b><br>
              <span class="muted" id="flagHelp">Every report is emailed to the maintenance team automatically. Flag anything that affects safety, closes an area or needs fixing today: it's marked Urgent and also sends phone alerts.</span></label>
          </div>
        </div></div>` : ''}

      <div class="form-foot">
        <button class="btn" type="submit" id="saveBtn">${id ? 'Save changes' : 'Report issue'}</button>
        <a class="btn secondary" href="${id ? `#/maintenance/${id}` : '#/maintenance'}">Cancel</a>
      </div>
    </form>`;

  const picker = id ? null : photoPicker(el.querySelector('#picker'));
  const ref = newRef(); // lets a repeated send be stored once
  const photoRefs = [];
  const flag = el.querySelector('#flag');
  // The flag means urgent: flagging picks Urgent, unflagging steps back to High,
  // and picking a priority sets the flag to match.
  const priRadio = (k) => el.querySelector(`input[name=priority][value=${k}]`);
  const showFlag = () => { el.querySelector('#flagTitle').textContent = flag.checked ? 'Flagged as urgent' : 'Flag as urgent'; };
  flag?.addEventListener('change', () => {
    if (flag.checked) priRadio('urgent').checked = true;
    else if (priRadio('urgent').checked) priRadio('high').checked = true;
    showFlag();
  });
  if (flag) el.querySelectorAll('input[name=priority]').forEach((r) => r.addEventListener('change', () => { flag.checked = r.value === 'urgent' && r.checked; showFlag(); }));

  el.querySelector('#issueForm').onsubmit = async (e) => {
    e.preventDefault();
    const btn = el.querySelector('#saveBtn');
    btn.disabled = true;
    const flagged = !!flag?.checked;
    const params = {
      p_area: el.querySelector('input[name=area]:checked').value,
      p_location: el.querySelector('#location').value, p_title: el.querySelector('#title').value,
      p_description: el.querySelector('#description').value,
      p_priority: el.querySelector('input[name=priority]:checked').value,
      p_flag: flagged, p_flag_reason: '',
    };
    const photos = (picker?.photos ?? []).map((ph, n) => ({ ...ph, ref: photoRefs[n] ??= newRef() }));
    const keepForLater = async (issueId = null, remaining = photos) => {
      await queueIssue({ ref, params, photos: remaining, flagged, issueId });
      toast(issueId
        ? "The report is in, but there's no signal for the photos. They'll upload by themselves when you're back on signal."
        : `No signal, so your report is saved on this device. It'll send by itself, and email the maintenance team, when you're back on signal.`);
      location.hash = issueId ? `#/maintenance/${issueId}` : '#/maintenance';
    };
    let newId = null;
    try {
      if (!id && !navigator.onLine) return await keepForLater();
      newId = id
        ? await rpc('app_issue_save', { p_id: id, ...params })
        : await rpc('app_issue_save_ref', { p_ref: ref, p_written_at: null, ...params });
      for (const [n, ph] of photos.entries()) {
        btn.textContent = `Uploading photo ${n + 1} of ${photos.length}…`;
        try {
          await rpc('app_issue_photo_add_ref', { p_ref: ph.ref, p_issue: newId, p_mime: 'image/jpeg',
            p_data: ph.full.slice(ph.full.indexOf(',') + 1), p_thumb: ph.thumb.slice(ph.thumb.indexOf(',') + 1) });
        } catch (err) {
          if (isOfflineError(err)) return await keepForLater(newId, photos.slice(n)); // flag email goes with them
          toast(`A photo didn't upload: ${friendlyError(err)}`, 'error');
        }
      }
      if (!id) await emailIssue(newId, { flagged, isNew: true });
      else toast('Changes saved.');
      location.hash = `#/maintenance/${newId}`;
    } catch (err) {
      if (!id && isOfflineError(err)) {
        try { return await keepForLater(newId); } catch { /* storage failed: say so below */ }
      }
      btn.disabled = false;
      btn.textContent = 'Report issue';
      toast(friendlyError(err), 'error');
    }
  };
}
