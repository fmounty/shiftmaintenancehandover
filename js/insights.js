// Insights: how the club is doing over time. Charts are plain SVG.

import { rpc } from './supabase.js?v=40';
import { esc, friendlyError, ukDate, AREA_LABELS } from './utils.js?v=40';

const PERIODS = [[30, 'Last 30 days'], [90, 'Last 3 months'], [365, 'Last 12 months']];
let period = 90;

function duration(hours) {
  if (hours == null) return '–';
  const h = Number(hours);
  if (h < 1) return `${Math.max(1, Math.round(h * 60))} min`;
  if (h < 48) return `${h.toFixed(h < 10 ? 1 : 0).replace(/\.0$/, '')} h`;
  return `${(h / 24).toFixed(1).replace(/\.0$/, '')} days`;
}
const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '–');

export async function viewInsights(el, rest, me) {
  el.innerHTML = `
    <div class="page-head">
      <div>
        <h1>Insights</h1>
        <p class="muted" style="margin:0">How maintenance and handovers are going over time.</p>
      </div>
      <div class="chips" role="group" aria-label="Period">
        ${PERIODS.map(([d, l]) => `<button type="button" class="chip" data-d="${d}" aria-pressed="${d === period}">${l}</button>`).join('')}
      </div>
    </div>
    <div id="ins"><p class="muted">Crunching the numbers…</p></div>`;
  el.querySelectorAll('.chip').forEach((c) => c.onclick = () => { period = Number(c.dataset.d); viewInsights(el, rest, me); });

  let d;
  try { d = await rpc('app_insights', { p_days: period }); } catch (err) { el.querySelector('#ins').innerHTML = `<div class="alert error">${esc(friendlyError(err))}</div>`; return; }
  const box = el.querySelector('#ins');
  const iss = d.issues, ho = d.handovers, ac = d.actions;

  const tile = (value, label, note = '') => `<div class="stat ins-stat"><b>${value}</b><span>${label}</span>${note ? `<small>${note}</small>` : ''}</div>`;

  box.innerHTML = `
    <div class="ins-tiles">
      ${tile(iss.reported, 'Issues reported', `${iss.flagged} flagged`)}
      ${tile(iss.fixed, 'Issues fixed', `${iss.open} still open`)}
      ${tile(duration(iss.median_fix_hours), 'Typical time to fix', 'Median, report to resolved')}
      ${tile(pct(ho.acknowledged, ho.written), 'Handovers read', `${ho.acknowledged} of ${ho.written}${ho.median_hours_to_read != null ? `, typically within ${duration(ho.median_hours_to_read)}` : ''}`)}
      ${tile(pct(ac.done, ac.created), 'Actions completed', `${ac.open} open now`)}
    </div>

    <div class="panel viz">
      <div class="panel-head"><h2>Reported and fixed each week</h2><span class="muted">Last 12 weeks</span></div>
      <div class="panel-body">
        <div class="legend"><span><i class="sw s1"></i>Reported</span><span><i class="sw s2"></i>Fixed</span></div>
        <div class="chart" id="weekly"></div>
        <details class="as-table"><summary>Show as a table</summary>
          <table class="list"><thead><tr><th>Week starting</th><th>Reported</th><th>Fixed</th></tr></thead>
          <tbody>${d.weekly.map((w) => `<tr><td>${ukDate(w.week)}</td><td>${w.reported}</td><td>${w.fixed}</td></tr>`).join('')}</tbody></table>
        </details>
      </div>
    </div>

    <div class="dash-cols">
      <div>
        <div class="panel viz">
          <div class="panel-head"><h2>Time to fix by area</h2><span class="muted">Median</span></div>
          <div class="panel-body" id="fixArea"></div>
        </div>
        <div class="panel">
          <div class="panel-head"><h2>Problem spots</h2><span class="muted">The same place reported 2+ times</span></div>
          <div class="panel-body">
            ${d.repeat_spots.length ? `<ul class="spots">${d.repeat_spots.map((s) => `
              <li>
                <div class="spot-count"><b>${s.count}</b><span>times</span></div>
                <div>
                  <div class="t">${esc(s.location)} <span class="muted">${esc(AREA_LABELS[s.area])}</span></div>
                  <div class="m">${s.titles.map(esc).join('; ')}</div>
                  <div class="m">${s.open ? `<span class="badge urgent">${s.open} open</span> ` : ''}Last reported ${ukDate(s.last)}</div>
                </div>
              </li>`).join('')}</ul>`
              : '<div class="all-clear">✓ No repeat problem spots in this period.</div>'}
            <p class="muted" style="font-size:.88rem;margin:.75rem 0 0">Spots are matched on the "exact spot" field, so filling it in consistently (e.g. "Treadmill 4") makes this more useful.</p>
          </div>
        </div>
      </div>
      <div>
        <div class="panel viz">
          <div class="panel-head"><h2>Open issues right now</h2></div>
          <div class="panel-body" id="openArea"></div>
        </div>
        <div class="panel viz">
          <div class="panel-head"><h2>Handovers written</h2><span class="muted">By person</span></div>
          <div class="panel-body" id="authors"></div>
        </div>
      </div>
    </div>`;

  weeklyChart(box.querySelector('#weekly'), d.weekly);
  hbars(box.querySelector('#fixArea'), [...d.fix_by_area].sort((a, b) => b.median_hours - a.median_hours)
    .map((x) => ({ label: AREA_LABELS[x.area], value: Number(x.median_hours), text: duration(x.median_hours), tip: `${x.fixed} fixed` })),
    'No issues fixed in this period yet.');
  hbars(box.querySelector('#openArea'), Object.entries(d.open_by_area).sort((a, b) => b[1] - a[1])
    .map(([k, v]) => ({ label: AREA_LABELS[k], value: v, text: String(v), href: `#/maintenance/area/${k}` })),
    '✓ Nothing open.');
  hbars(box.querySelector('#authors'), ho.by_author.map((a) => ({ label: a.name, value: a.count, text: String(a.count) })),
    'No handovers in this period yet.');
}

// Grouped bars: reported vs fixed per week, with a hover tooltip per week.
function weeklyChart(host, weeks) {
  const W = 760, H = 240, padL = 34, padR = 8, padT = 10, padB = 28;
  const max = Math.max(4, ...weeks.flatMap((w) => [w.reported, w.fixed]));
  const step = max <= 6 ? 1 : max <= 12 ? 2 : Math.ceil(max / 5);
  const top = Math.ceil(max / step) * step;
  const y = (v) => padT + (H - padT - padB) * (1 - v / top);
  const band = (W - padL - padR) / weeks.length;
  const bw = Math.min(18, (band - 10) / 2);
  const ticks = [];
  for (let v = 0; v <= top; v += step) ticks.push(v);
  const bar = (x, v, cls) => {
    if (!v) return `<rect class="${cls} zero" x="${x}" y="${y(0) - 1.5}" width="${bw}" height="1.5" rx="0.75"/>`;
    const h = y(0) - y(v), r = Math.min(4, h, bw / 2);
    // rounded data end, square at the baseline
    return `<path class="${cls}" d="M${x},${y(0)} v${-(h - r)} q0,${-r} ${r},${-r} h${bw - 2 * r} q${r},0 ${r},${r} v${h - r} z"/>`;
  };
  host.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Issues reported and fixed per week for the last 12 weeks">
      ${ticks.map((v) => `<line class="grid" x1="${padL}" x2="${W - padR}" y1="${y(v)}" y2="${y(v)}"/><text class="ax" x="${padL - 8}" y="${y(v) + 4}" text-anchor="end">${v}</text>`).join('')}
      ${weeks.map((w, i) => {
        const cx = padL + band * i + band / 2;
        const lab = new Date(w.week + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
        return `<g class="wk" data-i="${i}">
          <rect class="hit" x="${padL + band * i}" y="${padT}" width="${band}" height="${H - padT - padB}"/>
          ${bar(cx - bw - 1, w.reported, 's1')}${bar(cx + 1, w.fixed, 's2')}
          ${i % 2 === weeks.length % 2 ? '' : `<text class="ax" x="${cx}" y="${H - 8}" text-anchor="middle">${lab}</text>`}
        </g>`;
      }).join('')}
    </svg>
    <div class="tip" hidden></div>`;
  const tip = host.querySelector('.tip');
  host.querySelectorAll('.wk').forEach((g) => {
    const show = () => {
      const w = weeks[Number(g.dataset.i)];
      host.querySelectorAll('.wk').forEach((x) => x.classList.toggle('on', x === g));
      tip.innerHTML = `<b>Week of ${ukDate(w.week)}</b><span><i class="sw s1"></i>${w.reported} reported</span><span><i class="sw s2"></i>${w.fixed} fixed</span>`;
      tip.hidden = false;
      const r = g.querySelector('.hit').getBoundingClientRect(), hr = host.getBoundingClientRect();
      const left = Math.min(Math.max(r.left - hr.left + r.width / 2, 70), hr.width - 70);
      tip.style.left = `${left}px`;
    };
    g.addEventListener('mouseenter', show);
    g.addEventListener('click', show);
  });
  host.addEventListener('mouseleave', () => { tip.hidden = true; host.querySelectorAll('.wk').forEach((x) => x.classList.remove('on')); });
}

// Horizontal bars, one series, value at the end of each bar.
function hbars(host, rows, empty) {
  if (!rows.length) { host.innerHTML = `<p class="muted" style="margin:0">${esc(empty)}</p>`; return; }
  const max = Math.max(...rows.map((r) => r.value), 1);
  host.innerHTML = `<ul class="hbars">${rows.map((r) => {
    const inner = `<span class="hb-label">${esc(r.label)}</span>
      <span class="hb-track"><span class="hb-bar" style="width:${Math.max(2, (r.value / max) * 100)}%"></span></span>
      <span class="hb-val">${esc(r.text)}</span>`;
    return `<li ${r.tip ? `title="${esc(r.tip)}"` : ''}>${r.href ? `<a href="${r.href}">${inner}</a>` : inner}</li>`;
  }).join('')}</ul>`;
}
