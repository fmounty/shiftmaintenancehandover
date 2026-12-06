// Monthly report for the GM: one page per month, compared with the month before.
// Prints to A4 or saves as a PDF from the browser's print dialog.

import { rpc } from './supabase.js?v=48';
import { esc, friendlyError, ukDate, ukDateTime, AREA_LABELS, PRIORITY_LABELS } from './utils.js?v=48';

const monthName = (iso) => new Date(`${iso.slice(0, 7)}-15T12:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const shortMonth = (iso) => new Date(`${iso.slice(0, 7)}-15T12:00:00Z`).toLocaleDateString('en-GB', { month: 'long', timeZone: 'UTC' });
const addMonths = (iso, n) => { const d = new Date(`${iso.slice(0, 7)}-01T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 10); };
const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '–');
const dayNum = (n) => (n == null ? '–' : n < 1 ? '<1' : String(n));
const days = (n) => (n == null ? '–' : n < 1 ? 'under a day' : `${n} day${n === 1 ? '' : 's'}`);

// "4 more than October" / "Same as October". Neutral wording: more reports isn't automatically bad.
function change(now, before, prevLabel) {
  if (now == null || before == null) return '';
  const d = Number(now) - Number(before);
  if (d === 0) return `Same as ${prevLabel}`;
  return `${Math.abs(d)} ${d > 0 ? 'more' : 'fewer'} than ${prevLabel}`;
}

export async function viewReport(el, rest, me) {
  const month = /^\d{4}-\d{2}$/.test(rest[0] || '') ? `${rest[0]}-01` : null;
  el.innerHTML = '<p class="muted">Putting the report together…</p>';
  let r;
  try { r = await rpc('app_monthly_report', { p_month: month }); }
  catch (err) { el.innerHTML = `<div class="alert error">${esc(friendlyError(err))}</div>`; return; }

  const s = r.stats;
  const p = r.prev;
  const prevLabel = shortMonth(addMonths(r.month, -1));
  const thisMonth = r.month.slice(0, 7);
  // Months to choose from: since records began, at most the last two years.
  const today = new Date().toISOString().slice(0, 10);
  const earliest = addMonths(today, -23) > r.first_month ? addMonths(today, -23) : r.first_month;
  const options = [];
  for (let m = earliest.slice(0, 7); m <= today.slice(0, 7); m = addMonths(`${m}-01`, 1).slice(0, 7)) options.push(m);
  if (!options.includes(thisMonth)) options.unshift(thisMonth);
  const canPrev = thisMonth > options[0];
  const canNext = thisMonth < options[options.length - 1];

  const tile = (value, label, sub) => `
    <div class="rep-tile"><div class="rep-num">${value}</div><div class="rep-label">${label}</div>${sub ? `<div class="rep-sub">${sub}</div>` : ''}</div>`;

  const maxArea = Math.max(1, ...r.by_area.map((a) => Math.max(a.reported, a.fixed)));
  const areaRows = r.by_area.map((a) => `
    <tr>
      <th scope="row">${esc(AREA_LABELS[a.area] || a.area)}</th>
      <td class="num">${a.reported}<span class="rep-bar" style="--w:${(a.reported / maxArea) * 100}%"></span></td>
      <td class="num">${a.fixed}</td>
      <td class="num">${a.open_at_end}</td>
      <td class="num">${dayNum(a.median_fix_days)}</td>
    </tr>`).join('');

  const section = (title, body, cls = '') => `<section class="rep-section ${cls}"><h2>${title}</h2>${body}</section>`;
  const none = (t) => `<p class="muted">${t}</p>`;
  const asOf = r.is_current ? ` (so far, to ${ukDate(new Date().toISOString())})` : '';

  el.innerHTML = `
    <div class="print-only print-head">
      <div><b>Management Hub</b>, David Lloyd Newbury</div>
      <div>Monthly report</div>
    </div>
    <div class="page-head no-print-gap">
      <div>
        <h1>Monthly report</h1>
        <p class="muted" style="margin:0">Maintenance, handovers and planned jobs for the month, compared with the month before.</p>
      </div>
      <div class="row no-print rep-controls">
        <button class="btn secondary small" id="prevM" ${canPrev ? '' : 'disabled'} aria-label="Previous month">‹</button>
        <select id="pickM" aria-label="Month">${options.slice().reverse().map((m) => `<option value="${m}" ${m === thisMonth ? 'selected' : ''}>${monthName(`${m}-01`)}</option>`).join('')}</select>
        <button class="btn secondary small" id="nextM" ${canNext ? '' : 'disabled'} aria-label="Next month">›</button>
        <button class="btn" id="printRep">Print or save as PDF</button>
      </div>
    </div>

    <article class="report card">
      <header class="rep-head">
        <h2 class="rep-month">${monthName(r.month)}${r.is_current ? ' <span class="pill off">Month in progress</span>' : ''}</h2>
        <p class="muted">David Lloyd Newbury${asOf}. Comparisons are with ${prevLabel}.</p>
      </header>

      <div class="rep-tiles">
        ${tile(s.reported, 'issues reported', change(s.reported, p.reported, prevLabel))}
        ${tile(s.fixed, 'issues fixed', change(s.fixed, p.fixed, prevLabel))}
        ${tile(s.median_fix_days == null ? '–' : s.median_fix_days, 'median days to fix', s.median_fix_days != null && p.median_fix_days != null ? `${prevLabel}: ${p.median_fix_days}` : '')}
        ${tile(s.flagged, 'flagged', change(s.flagged, p.flagged, prevLabel))}
        ${tile(s.handovers, 'handovers written', `${pct(s.handovers_read, s.handovers)} read by the next shift`)}
        ${tile(s.pm_done, 'planned jobs done', s.pm_done ? `${pct(s.pm_on_time, s.pm_done)} on time` : '')}
      </div>

      ${section('Maintenance by area', r.by_area.length ? `
        <div class="table-wrap"><table class="rep-table">
          <thead><tr><th scope="col">Area</th><th scope="col" class="num">Reported</th><th scope="col" class="num">Fixed</th>
            <th scope="col" class="num" title="Open at the end of the month">Still open</th><th scope="col" class="num">Median days to fix</th></tr></thead>
          <tbody>${areaRows}</tbody>
          <tfoot><tr><th scope="row">All areas</th><td class="num">${s.reported}</td><td class="num">${s.fixed}</td><td class="num">${s.open_at_end}</td><td class="num">${dayNum(s.median_fix_days)}</td></tr></tfoot>
        </table></div>` : none('No maintenance activity this month.'))}

      <div class="rep-cols">
        ${section('Flagged this month', r.flagged_list.length ? `<ul class="rep-list">${r.flagged_list.map((i) => `
          <li><a href="#/maintenance/${i.id}">${esc(i.title)}</a>
            <span class="muted">${esc(AREA_LABELS[i.area] || i.area)}, flagged ${ukDate(i.flagged_at)}, ${i.status === 'resolved' ? `fixed in ${days(i.fix_days)}` : 'still open'}</span></li>`).join('')}</ul>`
          : none('Nothing was flagged.'))}
        ${section(r.is_current ? 'Longest open right now' : 'Still open at month end', r.still_open.length ? `<ul class="rep-list">${r.still_open.map((i) => `
          <li><a href="#/maintenance/${i.id}">${i.flagged ? '⚑ ' : ''}${esc(i.title)}</a>
            <span class="muted">${esc(AREA_LABELS[i.area] || i.area)}, ${esc(PRIORITY_LABELS[i.priority] || i.priority)}, open ${days(i.days)}</span></li>`).join('')}</ul>`
          : none('Nothing left open.'))}
      </div>

      ${r.repeat_spots.length ? section('Reported more than once', `<p class="muted" style="margin-top:0">Same area and location, worth a closer look.</p>
        <ul class="rep-list">${r.repeat_spots.map((x) => `<li><b>${esc(x.location)}</b> <span class="muted">${esc(AREA_LABELS[x.area] || x.area)}, ${x.count} reports</span></li>`).join('')}</ul>`) : ''}

      <div class="rep-cols">
        ${section('Handovers', `
          <dl class="rep-facts">
            <div><dt>Written</dt><dd>${s.handovers} <span class="muted">(${prevLabel}: ${p.handovers})</span></dd></div>
            <div><dt>Read by the next shift</dt><dd>${pct(s.handovers_read, s.handovers)}</dd></div>
            ${s.mx_count ? `<div><dt>Average member experience score</dt><dd>${s.mx_avg}%${p.mx_count ? ` <span class="muted">(${prevLabel}: ${p.mx_avg}%)</span>` : ''}</dd></div>` : ''}
            <div><dt>Health & safety notes</dt><dd>${s.incidents}</dd></div>
            ${s.first_aid ? `<div><dt>First aid given (older form)</dt><dd>${s.first_aid}</dd></div>` : ''}
            <div><dt>Follow-up actions</dt><dd>${s.actions_new} added, ${s.actions_done} done</dd></div>
          </dl>
          ${r.handover_authors.length ? `<p class="muted rep-authors">Written by ${r.handover_authors.map((a) => `${esc(a.name)} (${a.count})`).join(', ')}.</p>` : ''}`)}
        ${section('Planned maintenance', `
          <dl class="rep-facts">
            <div><dt>Jobs done</dt><dd>${s.pm_done} <span class="muted">(${prevLabel}: ${p.pm_done})</span></dd></div>
            <div><dt>Done on or before the due date</dt><dd>${s.pm_done ? pct(s.pm_on_time, s.pm_done) : '–'}</dd></div>
            ${r.pm_overdue_now != null ? `<div><dt>Overdue right now</dt><dd>${r.pm_overdue_now}</dd></div>` : ''}
            <div><dt>Notices posted</dt><dd>${s.notices}</dd></div>
          </dl>`)}
      </div>

      ${section('Health & safety', r.incidents.length ? (() => {
        const anyFirstAid = r.incidents.some((h) => h.first_aid);
        return `
        <div class="table-wrap"><table class="rep-table rep-incidents">
          <thead><tr><th scope="col">Date</th><th scope="col">What was noted</th>${anyFirstAid ? '<th scope="col">First aid</th>' : ''}<th scope="col">Written by</th></tr></thead>
          <tbody>${r.incidents.map((h) => `<tr>
            <td data-label="Date"><a href="#/handovers/${h.id}">${ukDate(h.shift_date)}</a></td>
            <td data-label="What was noted">${esc(h.incident) || '<span class="muted">–</span>'}</td>
            ${anyFirstAid ? `<td data-label="First aid">${esc(h.first_aid) || '<span class="muted">–</span>'}</td>` : ''}
            <td data-label="Written by">${esc(h.author)}</td></tr>`).join('')}</tbody>
        </table></div>
        <p class="muted rep-note">Taken from the Health & Safety section of handovers. Keep printed copies secure.</p>`;
      })() : none('Nothing was recorded under Health & Safety in handovers.'), 'rep-break')}

      <footer class="rep-foot muted">Produced by ${esc(r.generated_by)} on ${ukDateTime(r.generated_at)} from Management Hub.</footer>
    </article>`;

  const go = (m) => { location.hash = `#/report/${m}`; };
  el.querySelector('#pickM').onchange = (e) => go(e.target.value);
  el.querySelector('#prevM').onclick = () => go(addMonths(r.month, -1).slice(0, 7));
  el.querySelector('#nextM').onclick = () => go(addMonths(r.month, 1).slice(0, 7));
  el.querySelector('#printRep').onclick = () => {
    const stamp = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', dateStyle: 'short', timeStyle: 'short' }).format(new Date());
    document.body.dataset.printFooter = `Printed ${stamp} by ${me.full_name || me.username}`;
    const old = document.title;
    document.title = `Monthly report ${monthName(r.month)} - Newbury`; // becomes the PDF file name
    window.print();
    setTimeout(() => { document.title = old; }, 1000);
  };
}
