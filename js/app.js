// Management Hub – app entry point.
// Step 1: username + password logins, roles, app layout, team admin and email recipients.
// Handovers, maintenance and the dashboard are filled in by later steps.

import { rpc, getToken, setToken, isConfigured, callFunction } from './supabase.js?v=48';
import { APP_NAME, SITE_NAME } from './config.js?v=48';
import { viewHandovers } from './handovers.js?v=48';
import { viewMaintenance } from './maintenance.js?v=48';
import { viewNotices, noticeCard, bindNoticeCards } from './notices.js?v=48';
import { viewBriefing } from './briefing.js?v=48';
import { viewInsights } from './insights.js?v=48';
import { viewPlanned, plannedPanelHtml, bindJobCards } from './planned.js?v=48';
import { initSearch, openSearch, shortcutLabel } from './search.js?v=48';
import { viewHistory } from './history.js?v=48';
import { getThemePref, setThemePref } from './theme.js?v=48';
import { initOffline } from './offline.js?v=48';
import { viewReport } from './report.js?v=48';
import { viewKeys, keysPanelHtml } from './keys.js?v=48';
import { viewActions } from './actions.js?v=48';
import { setOutboxUser, flushOutbox, outbox } from './outbox.js?v=48';
import { accountPushCard, adminPushCard } from './push.js?v=48';
import { esc, toast, friendlyError, ukDate, ukTime, ukDateTime, ROLE_LABELS, AREA_LABELS, PRIORITY_LABELS, isManagerRole, isAdminRole } from './utils.js?v=48';

const app = document.getElementById('app');
const state = { me: null, pulse: null, pulseTimer: null };

// ---------------------------------------------------------------- Startup
async function start() {
  if (!isConfigured) return renderNotConfigured();

  window.addEventListener('signed-out', () => {
    if (state.me) toast('Your session has ended. Please sign in again.', 'error');
    state.me = null;
    render();
  });
  window.addEventListener('hashchange', render);
  initSearch(() => (state.me && !state.me.must_change_password ? state.me : null));

  initOffline(backOnline);

  if (getToken()) {
    try {
      state.me = await rpc('app_whoami');
      if (!state.me) setToken(null);
    } catch {
      state.me = null; // offline with nothing saved: keep the session for when signal returns
    }
  }
  render();
  startPulse();
}

// Signal is back: catch up without throwing away anything half-typed.
async function backOnline() {
  if (!state.me && getToken()) {
    try { state.me = await rpc('app_whoami'); } catch { /* still not reachable */ }
    if (state.me) return render();
  }
  if (!state.me) return;
  refreshQuietly();
  pulse();
}

// ---------------------------------------------------------------- Live updates
// Every 45 seconds (and when the app comes back to the front) ask the database
// whether anything has changed. Menu badges always update. The dashboard and the
// page for a single issue, handover or planned job refresh themselves in place,
// unless the person has started typing there. Lists keep their filters and just
// show the new data the next time they're opened.
function startPulse() {
  clearInterval(state.pulseTimer);
  state.pulseTimer = setInterval(pulse, 45000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) pulse(); });
  window.addEventListener('focus', pulse);
  pulse();
}

// Has the person typed, picked or drawn anything on this page since it opened?
let pageTouched = false;
['input', 'change'].forEach((t) => document.addEventListener(t, (e) => { if (e.target.closest?.('#view')) pageTouched = true; }, true));
document.addEventListener('pointerdown', (e) => { if (e.target.closest?.('#view canvas')) pageTouched = true; }, true);

const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
let refreshing = false;
async function refreshQuietly() {
  const view = document.getElementById('view');
  if (!view || refreshing) return;
  const { path, rest } = currentPath();
  if (path === '/') return routes['/'].view(view, []);
  const single = ['/maintenance', '/handovers', '/planned'].includes(path) && rest.length === 1 && ID_RE.test(rest[0]);
  const busy = pageTouched || view.contains(document.activeElement) && document.activeElement.matches('input, textarea, select, [contenteditable]');
  if (!single || busy || document.querySelector('.qs:not([hidden])')) return;
  // Build the new page out of sight, then swap it in, so there's no "Loading…" flash or jump.
  refreshing = true;
  const hash = location.hash, y = window.scrollY;
  const fresh = view.cloneNode(false);
  try {
    await routes[path].view(fresh, rest);
    for (let n = 0; n < 40 && /Loading…/.test(fresh.textContent) && fresh.textContent.length < 40; n++) await new Promise((r) => setTimeout(r, 100));
    if (location.hash === hash && document.getElementById('view') === view && !pageTouched && !/Loading…/.test(fresh.textContent.slice(0, 40))) {
      view.replaceWith(fresh);
      window.scrollTo(0, y);
    }
  } catch { /* keep the page as it is */ }
  refreshing = false;
}

let pulsing = false;
async function pulse() {
  if (pulsing || document.hidden || !state.me || state.me.must_change_password) return;
  pulsing = true;
  try {
    const p = await rpc('app_pulse');
    if (outbox.mine.length) flushOutbox();
    const changed = state.pulse && p.sig !== state.pulse.sig;
    state.pulse = p;
    paintBadges();
    if (changed) refreshQuietly();
  } catch { /* offline or signed out: try again next time */ }
  pulsing = false;
}

function paintBadges() {
  const p = state.pulse;
  if (!p) return;
  const set = (key, value, red = false) => {
    const b = document.querySelector(`.nav-badge[data-badge="${key}"]`);
    if (!b) return;
    b.hidden = !value;
    b.textContent = value === true ? 'New' : value;
    b.classList.toggle('red', red);
  };
  set('handovers', p.unread_handover);
  set('actions', p.my_actions);
  set('notices', p.unread_notices);
  set('maintenance', p.flagged, true);
  set('planned', p.pm_due);
  set('keys', p.keys_overdue || p.keys_out, Boolean(p.keys_overdue));
  // the home-screen icon badge, where the device supports it
  const total = (p.unread_handover ? 1 : 0) + p.unread_notices + p.flagged + (p.pm_due || 0) + (p.keys_overdue || 0);
  try { total ? navigator.setAppBadge?.(total) : navigator.clearAppBadge?.(); } catch { /* not supported */ }
}

function signedIn(result) {
  setToken(result.token);
  state.me = result.staff;
  state.pulse = null;
  location.hash = '#/';
  render();
  pulse();
}

async function signOut() {
  const waiting = outbox.mine.length;
  if (waiting && !confirm(`${waiting === 1 ? '1 entry hasn\'t' : `${waiting} entries haven't`} been sent yet. `
    + 'It stays on this device and sends next time you sign in here. Sign out anyway?')) return;
  try { await rpc('app_logout'); } catch { /* already gone */ }
  setToken(null);
  state.me = null;
  render();
}

const isAdmin = () => isAdminRole(state.me?.role);
const isManager = () => isManagerRole(state.me?.role);

// ---------------------------------------------------------------- Router
const routes = {
  '/': { title: 'Dashboard', view: viewDashboard },
  '/handovers': { title: 'Handovers', view: (el, rest) => viewHandovers(el, rest, state.me) },
  '/actions': { title: 'Actions', view: (el, rest) => viewActions(el, rest, state.me) },
  '/maintenance': { title: 'Maintenance', view: (el, rest) => viewMaintenance(el, rest, state.me) },
  '/history': { title: 'History', view: (el, rest) => viewHistory(el, rest, state.me) },
  '/briefing': { title: 'Start my shift', view: (el, rest) => viewBriefing(el, rest, state.me) },
  '/planned': { title: 'Planned maintenance', view: (el, rest) => viewPlanned(el, rest, state.me) },
  '/insights': { title: 'Insights', view: (el, rest) => viewInsights(el, rest, state.me), manager: true },
  '/keys': { title: 'Contractor keys', view: (el, rest) => viewKeys(el, rest, state.me) },
  '/report': { title: 'Monthly report', view: (el, rest) => viewReport(el, rest, state.me), manager: true },
  '/notices': { title: 'Notice board', view: (el, rest) => viewNotices(el, rest, state.me) },
  '/account': { title: 'My account', view: viewAccount },
  '/admin/team': { title: 'Team', view: viewTeam, admin: true },
  '/admin/recipients': { title: 'Alerts', view: viewRecipients, admin: true },
};

function currentPath() {
  const parts = location.hash.replace(/^#/, '').split('/').filter(Boolean);
  const two = '/' + parts.slice(0, 2).join('/');
  if (routes[two]) return { path: two, rest: parts.slice(2) };
  const one = '/' + (parts[0] ?? '');
  return routes[one] ? { path: one, rest: parts.slice(1) } : { path: '/', rest: [] };
}

let lastRenderedHash = null;
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';

function render() {
  setOutboxUser(state.me && !state.me.must_change_password ? state.me : null);
  if (!state.me) return renderSignIn();
  if (state.me.must_change_password) return renderForcedPasswordChange();

  const { path, rest } = currentPath();
  const route = routes[path];
  pageTouched = false;
  if (route.admin && !isAdmin()) { location.hash = '#/'; return; }
  if (route.manager && !isManager()) { location.hash = '#/'; return; }

  document.title = `${route.title} – ${APP_NAME}`;
  // Keep the top bar and menu in place when moving between pages, so the menu
  // doesn't flash and the item under the pointer stays highlighted. The whole
  // shell is only rebuilt when it isn't there yet or the person's details changed.
  const shellKey = `${state.me.id}|${state.me.role}|${state.me.full_name}`;
  const oldView = document.getElementById('view');
  if (oldView && app.dataset.shell === shellKey) {
    document.querySelectorAll('#sidenav a').forEach((a) => {
      const on = a.getAttribute('href') === `#${path}`;
      a.classList.toggle('active', on);
      if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    oldView.replaceWith(oldView.cloneNode(false)); // a clean page area: drops the old page and its listeners
    pageTouched = false;
    if (location.hash !== lastRenderedHash) { lastRenderedHash = location.hash; window.scrollTo(0, 0); }
    paintBadges();
    route.view(document.getElementById('view'), rest);
    return;
  }
  app.dataset.shell = shellKey;
  app.innerHTML = shell(path);
  // A different page starts at the top (the old page's scroll position isn't kept).
  if (location.hash !== lastRenderedHash) {
    lastRenderedHash = location.hash;
    window.scrollTo(0, 0);
  }
  bindShell();
  paintBadges();
  route.view(document.getElementById('view'), rest);
}

function shell(path) {
  const link = (href, label, badge = '') => `<a href="#${href}" class="${path === href ? 'active' : ''}" ${path === href ? 'aria-current="page"' : ''}>${label}${badge ? `<span class="nav-badge" data-badge="${badge}" hidden></span>` : ''}</a>`;
  return `
    <header class="topbar">
      <button class="menu-btn" id="menuBtn" aria-label="Menu" aria-expanded="false" aria-controls="sidenav">☰</button>
      <a class="brand" href="#/">${esc(APP_NAME)} <span>${esc(SITE_NAME)}</span></a>
      <button class="search-btn" id="searchBtn" type="button" aria-label="Search"><span aria-hidden="true">⌕</span><span class="sb-text">Search</span><kbd>${shortcutLabel}</kbd></button>
      <span class="who">${esc(state.me.full_name || state.me.username)}, ${ROLE_LABELS[state.me.role] || ''}</span>
      <button class="btn small secondary" id="signOut">Sign out</button>
    </header>
    <div class="shell">
      <div class="nav-scrim" id="navScrim" hidden></div>
      <nav class="sidenav" id="sidenav">
        ${link('/', 'Dashboard')}
        ${link('/handovers', 'Handovers', 'handovers')}
        ${link('/actions', 'Actions', 'actions')}
        ${link('/maintenance', 'Maintenance', 'maintenance')}
        ${link('/planned', 'Planned jobs', 'planned')}
        ${link('/keys', 'Keys', 'keys')}
        ${link('/notices', 'Notice board', 'notices')}
        ${link('/history', 'History')}
        ${isManager() ? link('/insights', 'Insights') : ''}
        ${isManager() ? link('/report', 'Monthly report') : ''}
        ${link('/account', 'My account')}
        ${isAdmin() ? `<div class="section">Admin</div>${link('/admin/team', 'Team')}${link('/admin/recipients', 'Alerts')}` : ''}
      </nav>
      <main id="view"></main>
    </div>`;
}

function bindShell() {
  document.getElementById('signOut').onclick = signOut;
  document.getElementById('searchBtn').onclick = () => openSearch(state.me);
  const nav = document.getElementById('sidenav');
  const scrim = document.getElementById('navScrim');
  const menuBtn = document.getElementById('menuBtn');
  const setMenu = (open) => {
    nav.classList.toggle('open', open);
    scrim.hidden = !open;
    menuBtn.setAttribute('aria-expanded', String(open));
    document.body.classList.toggle('menu-open', open);
  };
  menuBtn.onclick = () => setMenu(!nav.classList.contains('open'));
  scrim.onclick = () => setMenu(false); // tapping beside the menu closes it
  nav.querySelectorAll('a').forEach((a) => a.addEventListener('click', () => setMenu(false)));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && nav.classList.contains('open')) setMenu(false); });
  // Keep the menu lined up under the top bar, whatever its height on this phone.
  const topbar = document.querySelector('.topbar');
  const syncTop = () => document.documentElement.style.setProperty('--topbar-h', `${topbar.offsetHeight}px`);
  syncTop();
  if (!window.__topbarObserved) { window.__topbarObserved = true; window.addEventListener('resize', () => { const t = document.querySelector('.topbar'); if (t) document.documentElement.style.setProperty('--topbar-h', `${t.offsetHeight}px`); }); }
}

// ---------------------------------------------------------------- Sign-in screens
function authPage(title, sub, body) {
  delete app.dataset.shell;
  app.innerHTML = `
    <div class="auth-page">
      <div class="card auth-card">
        <div class="lane-rope"></div>
        <div class="auth-body">
          <h1>${esc(title)}</h1>
          <p class="sub">${sub}</p>
          ${body}
        </div>
      </div>
    </div>`;
}

async function renderSignIn() {
  document.title = `Sign in · ${APP_NAME}`;
  let setupNeeded = false;
  try { setupNeeded = await rpc('app_setup_needed', {}, { auth: false }); } catch { /* show normal sign-in */ }
  if (setupNeeded) return renderFirstAdmin();

  authPage(APP_NAME, `${esc(SITE_NAME)} shift handover and maintenance log`, `
    <form id="signInForm">
      <label for="username">Username</label>
      <input id="username" autocomplete="username" autocapitalize="none" spellcheck="false" required>
      <label for="password">Password</label>
      <input id="password" type="password" autocomplete="current-password" required>
      <div id="msg"></div>
      <p><button class="btn block" type="submit">Sign in</button></p>
    </form>
    <p class="auth-note">For maintenance updates and need-to-know shift information only. Don't record sensitive or personal information: report it through the club's proper process.</p>
    <p class="foot">Forgotten your password or need an account? Ask an admin.</p>`);

  document.getElementById('username').focus();
  document.getElementById('signInForm').onsubmit = async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button');
    const msg = document.getElementById('msg');
    btn.disabled = true; msg.innerHTML = '';
    try {
      const result = await rpc('app_login', {
        p_username: document.getElementById('username').value,
        p_password: document.getElementById('password').value,
      }, { auth: false });
      if (result.error) throw new Error(result.error);
      signedIn(result);
    } catch (err) {
      msg.innerHTML = `<div class="alert error">${esc(friendlyError(err))}</div>`;
      btn.disabled = false;
    }
  };
}

function renderFirstAdmin() {
  document.title = `Set up · ${APP_NAME}`;
  authPage('Welcome', 'No accounts exist yet. Create the first admin account – this screen only appears once.', `
    <form id="setupForm">
      <label for="fullName">Your name</label>
      <input id="fullName" autocomplete="name" required>
      <label for="username">Username</label>
      <input id="username" autocomplete="username" autocapitalize="none" spellcheck="false" required
             pattern="[a-zA-Z0-9._\\-]{2,30}" title="2–30 letters, numbers, dots, dashes or underscores">
      <label for="pw1">Password</label>
      <input id="pw1" type="password" autocomplete="new-password" minlength="8" maxlength="72" required>
      <label for="pw2">Confirm password</label>
      <input id="pw2" type="password" autocomplete="new-password" minlength="8" maxlength="72" required>
      <div id="msg"></div>
      <p><button class="btn block" type="submit">Create admin account</button></p>
    </form>`);

  document.getElementById('setupForm').onsubmit = async (e) => {
    e.preventDefault();
    const msg = document.getElementById('msg');
    const pw = document.getElementById('pw1').value;
    if (pw !== document.getElementById('pw2').value) { msg.innerHTML = '<div class="alert error">Passwords don\'t match.</div>'; return; }
    try {
      signedIn(await rpc('app_setup_first_admin', {
        p_username: document.getElementById('username').value,
        p_full_name: document.getElementById('fullName').value,
        p_password: pw,
      }, { auth: false }));
      toast('Admin account created. Welcome!');
    } catch (err) {
      msg.innerHTML = `<div class="alert error">${esc(friendlyError(err))}</div>`;
    }
  };
}

function renderForcedPasswordChange() {
  document.title = `Choose a password · ${APP_NAME}`;
  authPage(`Hi${state.me.full_name ? ' ' + state.me.full_name.split(' ')[0] : ''}`,
    'You signed in with a temporary password. Please choose your own to continue.', `
    <form id="pwForm">
      <input type="text" autocomplete="username" value="${esc(state.me.username)}" hidden>
      <label for="cur">Temporary password</label>
      <input id="cur" type="password" autocomplete="current-password" required>
      <label for="pw1">New password</label>
      <input id="pw1" type="password" autocomplete="new-password" minlength="8" maxlength="72" required>
      <label for="pw2">Confirm new password</label>
      <input id="pw2" type="password" autocomplete="new-password" minlength="8" maxlength="72" required>
      <div id="msg"></div>
      <p><button class="btn block" type="submit">Save password</button></p>
    </form>
    <p style="text-align:center"><a href="#" id="cancel">Sign out</a></p>`);

  document.getElementById('cancel').onclick = (e) => { e.preventDefault(); signOut(); };
  document.getElementById('pwForm').onsubmit = async (e) => {
    e.preventDefault();
    const msg = document.getElementById('msg');
    const pw = document.getElementById('pw1').value;
    if (pw !== document.getElementById('pw2').value) { msg.innerHTML = '<div class="alert error">Passwords don\'t match.</div>'; return; }
    try {
      await rpc('app_change_password', { p_current: document.getElementById('cur').value, p_new: pw });
      state.me.must_change_password = false;
      toast('Password saved.');
      render();
    } catch (err) {
      msg.innerHTML = `<div class="alert error">${esc(friendlyError(err))}</div>`;
    }
  };
}

function renderNotConfigured() {
  authPage('Almost there', '', `<p>The app isn't connected to Supabase yet. Add your project URL and key to <code>js/config.js</code>.</p>`);
}

// ---------------------------------------------------------------- Views
function comingSoon(name, step) {
  return (el) => { el.innerHTML = `<h1>${esc(name)}</h1><div class="card placeholder">Coming in ${esc(step)} of the build.</div>`; };
}

let clockTimer;

function londonNow() {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit', hour12: false,
    weekday: 'long', day: 'numeric', month: 'long',
  }).formatToParts(new Date()).map((p) => [p.type, p.value]));
  return { hh: parts.hour, mm: parts.minute, day: parts.weekday, date: `${parts.day} ${parts.month}`, hour: Number(parts.hour) };
}

function initials(name) {
  return (name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
}

async function viewDashboard(el) {
  const first = (state.me.full_name || state.me.username).split(' ')[0];
  const now = londonNow();
  const greeting = now.hour < 12 ? 'Good morning' : now.hour < 18 ? 'Good afternoon' : 'Good evening';

  el.innerHTML = `
    <section class="dash-hero">
      <div class="dash-hero-inner">
        <div>
          <div class="clock" id="clock" aria-label="Current time">${now.hh}<span class="colon">:</span>${now.mm}</div>
          <div class="hero-when"><strong id="heroDay">${now.day}</strong> ${now.date}</div>
        </div>
        <div class="hero-right">
          <h1>${greeting}, ${esc(first)}</h1>
          <p id="heroLine">Checking what's happened since the last shift…</p>
          <div class="hero-actions">
            <a class="btn" href="#/briefing">Start my shift</a>
            <a class="btn secondary" href="#/handovers/new">Write handover</a>
            <a class="btn secondary" href="#/maintenance/new">Report an issue</a>
          </div>
        </div>
      </div>
      <div class="lane-rope"></div>
    </section>
    <div id="dashBody"><p class="muted">Loading…</p></div>`;

  clearInterval(clockTimer);
  clockTimer = setInterval(() => {
    const c = document.getElementById('clock');
    if (!c) return clearInterval(clockTimer);
    const t = londonNow();
    c.innerHTML = `${t.hh}<span class="colon">:</span>${t.mm}`;
  }, 15000);

  let d, notices = [], planned = [], keysOut = [];
  try {
    [d, notices, planned, keysOut] = await Promise.all([
      rpc('app_dashboard'),
      rpc('app_notice_list', { p_scope: 'current' }).catch(() => []),
      rpc('app_pm_list').catch(() => []),
      rpc('app_keys_out').catch(() => []),
    ]);
  }
  catch (err) { el.querySelector('#dashBody').innerHTML = `<div class="alert error">${esc(friendlyError(err))}</div>`; return; }
  if (!document.body.contains(el)) return;

  const h = d.latest_handover;
  const keysLate = keysOut.some((l) => l.overdue); // an overdue key moves up next to the handover
  const flagged = d.attention.filter((i) => i.flagged).length;
  const urgent = d.attention.filter((i) => i.priority === 'urgent').length;

  // One line that says what matters most right now.
  const unread = notices.filter((n) => !n.read_by_me);
  const unreadImportant = unread.find((n) => n.important);
  let line;
  if (unreadImportant) line = `New important notice: <b>${esc(unreadImportant.title)}</b>`;
  else if (h && !h.is_mine && !h.acknowledged_by_me) line = `${esc(h.author_name)} left a handover. Read it before you start.`;
  else if (keysLate) {
    const late = keysOut.filter((l) => l.overdue);
    line = late.length === 1 ? `The <b>${esc(late[0].key_label)}</b> key is overdue back from ${esc(late[0].contractor)}.` : `${late.length} contractor keys are overdue back.`;
  }
  else if (flagged || urgent) line = `${flagged + urgent} maintenance ${flagged + urgent === 1 ? 'issue needs' : 'issues need'} attention today.`;
  else if (d.my_actions) line = `You have ${d.my_actions} open ${d.my_actions === 1 ? 'action' : 'actions'} assigned to you.`;
  else line = 'Nothing waiting on you. Have a good shift.';
  el.querySelector('#heroLine').innerHTML = line;

  const stat = (href, n, label, cls = '') => `<a href="${href}"><div class="stat ${n ? cls : ''}"><b>${n}</b><span>${label}</span></div></a>`;

  const handoverPanel = h ? `
    <div class="panel handover-latest ${h.is_mine || h.acknowledged_by_me ? '' : 'unread'}">
      <div class="panel-head"><h2>Latest handover</h2><a href="#/handovers">All handovers</a></div>
      <div class="panel-body">
        <div class="handover-meta">From ${esc(h.author_name)}, ${ukDate(h.shift_date)}${h.shift_start ? `, ${ukTime(h.shift_start)}–${ukTime(h.shift_end)}` : ''}</div>
        <p class="handover-summary">${esc(h.summary) || '<span class="muted">No summary written.</span>'}</p>
        <div class="row">
          <a class="btn" href="#/handovers/${h.id}">${h.is_mine || h.acknowledged_by_me ? 'Open handover' : 'Read and acknowledge'}</a>
          <span class="muted">${h.open_actions ? `${h.open_actions} open ${h.open_actions === 1 ? 'action' : 'actions'}, ` : ''}read by ${h.ack_count} ${h.ack_count === 1 ? 'person' : 'people'}</span>
        </div>
      </div>
    </div>` : `
    <div class="panel">
      <div class="panel-head"><h2>Latest handover</h2></div>
      <div class="panel-body">
        <div class="empty">
          <p>No handovers yet. The first one will appear here for whoever's on next.</p>
          <a class="btn" href="#/handovers/new">Write the first handover</a>
        </div>
      </div>
    </div>`;

  const attentionPanel = `
    <div class="panel">
      <div class="panel-head"><h2>Needs attention</h2><a href="#/maintenance">Maintenance log</a></div>
      <div class="panel-body">
        ${d.attention.length ? `<ul class="attn">${d.attention.map((i) => `
          <li>
            <span class="dot ${i.flagged ? 'flag' : i.priority}"></span>
            <div>
              <div class="t"><a href="#/maintenance/${i.id}">${esc(i.title)}</a></div>
              <div class="m">${esc(AREA_LABELS[i.area])}${i.location ? `, ${esc(i.location)}` : ''}. ${i.flagged ? 'Flagged' : PRIORITY_LABELS[i.priority] + ' priority'}, reported ${ukDate(i.created_at)}</div>
            </div>
          </li>`).join('')}</ul>`
        : `<div class="all-clear">✓ No flagged, urgent or high-priority issues.</div>`}
      </div>
    </div>`;

  const counts = d.issues_by_area;
  const clubPanel = `
    <div class="panel">
      <div class="panel-head"><h2>Open issues around the club</h2></div>
      <div class="panel-body">
        <div class="club">${Object.entries(AREA_LABELS).map(([key, label]) => {
          const n = counts[key] || 0;
          return `<a class="area ${n >= 3 ? 'busy' : n ? 'has' : ''}" href="#/maintenance/area/${key}">${esc(label)}<em>${n}</em></a>`;
        }).join('')}</div>
      </div>
    </div>`;

  const crewPanel = `
    <div class="panel">
      <div class="panel-head"><h2>Signed in today</h2></div>
      <div class="panel-body">
        ${d.on_today.length ? `<div class="crew">${d.on_today.map((p) => `<span><i class="${p.role}">${esc(initials(p.full_name))}</i>${esc(p.full_name)}</span>`).join('')}</div>`
          : '<p class="muted">No one yet today.</p>'}
      </div>
    </div>`;

  const isMgr = isManagerRole(state.me.role);
  const read = notices.filter((n) => n.read_by_me);
  const noticePanel = `
    <div class="panel">
      <div class="panel-head"><h2>Notice board</h2><a href="#/notices">All notices</a></div>
      <div class="panel-body">
        ${read.length ? `<ul class="notice-mini">${read.slice(0, 4).map((n) => `
          <li><a href="#/notices">${n.pinned ? '📌 ' : ''}${esc(n.title)}</a><span class="muted">${ukDate(n.created_at)}</span></li>`).join('')}</ul>`
          : `<p class="muted" style="margin-top:0">${unread.length ? 'New notices are shown at the top of the page.' : 'No current notices.'}</p>`}
        ${isMgr ? '<a class="btn small secondary" href="#/notices/new">Post a notice</a>' : ''}
      </div>
    </div>`;

  el.querySelector('#dashBody').innerHTML = `
    ${unread.length ? `
      <section class="new-notices" aria-label="New notices">
        <h2>${unread.length === 1 ? 'New notice' : `${unread.length} new notices`}</h2>
        <div class="notice-list">${unread.map((n) => noticeCard(n, state.me, { compact: true })).join('')}</div>
      </section>` : ''}
    <div class="pulse">
      ${stat('#/maintenance', flagged, flagged === 1 ? 'Flagged issue' : 'Flagged issues', 'hot')}
      ${stat('#/maintenance', d.open_issues, d.open_issues === 1 ? 'Open maintenance issue' : 'Open maintenance issues')}
      ${stat('#/actions', d.my_actions, d.my_actions === 1 ? 'Action assigned to you' : 'Actions assigned to you', 'warm')}
      ${stat('#/history/maintenance', d.resolved_this_week, 'Fixed in the last 7 days')}
    </div>
    <div class="dash-cols" id="dashCols">
      <div class="dash-col">${handoverPanel}${keysLate ? keysPanelHtml(keysOut) : ''}${attentionPanel}${keysLate ? '' : keysPanelHtml(keysOut)}${plannedPanelHtml(planned)}${clubPanel}${noticePanel}${crewPanel}</div>
      <div class="dash-col"></div>
    </div>`;
  balanceDashboard();
  bindNoticeCards(el.querySelector('#dashBody'), unread, () => viewDashboard(el));
  bindJobCards(el.querySelector('#dashBody'), () => viewDashboard(el));
}

// Spread the dashboard panels over the two columns so neither runs much longer
// than the other. Panels keep their order of importance: each one goes into
// whichever column is shorter at that point, then the last panel in each column
// stretches so both columns finish level. One column on narrow screens.
function balanceDashboard() {
  const wrap = document.getElementById('dashCols');
  if (!wrap) return;
  const [left, right] = wrap.querySelectorAll(':scope > .dash-col');
  const panels = [...wrap.querySelectorAll(':scope > .dash-col > .panel')];
  panels.forEach((p) => { p.classList.remove('dash-fill'); left.appendChild(p); });
  // How far down a column its panels reach (the columns themselves stretch to match).
  const filled = (c) => (c.lastElementChild ? c.lastElementChild.getBoundingClientRect().bottom - c.getBoundingClientRect().top : 0);
  const twoCols = getComputedStyle(wrap).gridTemplateColumns.split(' ').length > 1;
  if (twoCols) {
    panels.forEach((p) => left.removeChild(p));
    panels.forEach((p, i) => {
      const target = i === 0 ? left : (filled(left) <= filled(right) ? left : right);
      target.appendChild(p);
    });
  }
  [left, right].forEach((c) => c.lastElementChild?.classList.add('dash-fill'));
}
let dashResizeTimer;
window.addEventListener('resize', () => { clearTimeout(dashResizeTimer); dashResizeTimer = setTimeout(balanceDashboard, 150); });

function viewAccount(el) {
  const pref = getThemePref();
  el.innerHTML = `
    <h1>My account</h1>
    <div class="card">
      <h2>Appearance</h2>
      <p class="muted" style="margin-top:0">Night mode is easier on the eyes on late shifts. This is saved on this device.</p>
      <div class="theme-pick" role="radiogroup" aria-label="Appearance">
        ${[['auto', 'Automatic', 'Follows your device'], ['light', 'Light', 'Always light'], ['dark', 'Night', 'Always dark']].map(([v, l, d]) => `
          <label><input type="radio" name="theme" value="${v}" ${pref === v ? 'checked' : ''}><span>${l}<small>${d}</small></span></label>`).join('')}
      </div>
    </div>
    <div class="card">
      <form id="nameForm">
        <label for="fullName">Name</label>
        <input id="fullName" required value="${esc(state.me.full_name)}">
        <label>Username</label>
        <input value="${esc(state.me.username)}" disabled>
        <label>Role</label>
        <input value="${ROLE_LABELS[state.me.role] || ''}" disabled>
        <p><button class="btn" type="submit">Save name</button></p>
      </form>
    </div>
    <div class="card" id="pushCard"></div>
    <div class="card">
      <h2>Change password</h2>
      <form id="pwForm">
        <input type="text" autocomplete="username" value="${esc(state.me.username)}" hidden>
        <label for="cur">Current password</label>
        <input id="cur" type="password" autocomplete="current-password" required>
        <label for="pw">New password</label>
        <input id="pw" type="password" autocomplete="new-password" minlength="8" maxlength="72" required>
        <p><button class="btn" type="submit">Update password</button></p>
        <p class="muted" style="font-size:.9rem">Changing your password signs you out on other devices.</p>
      </form>
    </div>`;

  el.querySelectorAll('input[name=theme]').forEach((r) => r.onchange = () => setThemePref(r.value));
  accountPushCard(el.querySelector('#pushCard'));
  el.querySelector('#nameForm').onsubmit = async (e) => {
    e.preventDefault();
    const full_name = el.querySelector('#fullName').value.trim();
    try {
      await rpc('app_update_my_name', { p_full_name: full_name });
      state.me.full_name = full_name;
      toast('Name saved.');
      render();
    } catch (err) { toast(friendlyError(err), 'error'); }
  };
  el.querySelector('#pwForm').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await rpc('app_change_password', { p_current: el.querySelector('#cur').value, p_new: el.querySelector('#pw').value });
      e.target.reset();
      toast('Password updated.');
    } catch (err) { toast(friendlyError(err), 'error'); }
  };
}

// Random temporary password, e.g. "kite-4827-mango"
function tempPassword() {
  const words = ['amber', 'birch', 'cedar', 'delta', 'ember', 'fern', 'grove', 'harbor', 'iris', 'juniper', 'kite', 'lemon', 'maple', 'nova', 'olive', 'pebble', 'quartz', 'river', 'sage', 'tide'];
  const n = new Uint32Array(3); crypto.getRandomValues(n);
  return `${words[n[0] % words.length]}-${1000 + (n[1] % 9000)}-${words[n[2] % words.length]}`;
}

function showTempPassword(name, username, pw) {
  const box = document.getElementById('tempBox');
  box.innerHTML = `
    <div class="alert info">
      <strong>${esc(name || username)}</strong> can now sign in with<br>
      Username: <code>${esc(username)}</code><br>
      Temporary password: <code>${esc(pw)}</code><br>
      <span style="font-size:.9rem">Give them this in person. They'll choose their own password when they first sign in. It won't be shown again.</span>
    </div>`;
  box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

async function viewTeam(el) {
  el.innerHTML = `
    <h1>Team</h1>
    <div class="card">
      <h2>Add a team member</h2>
      <form id="addForm" class="grid">
        <div><label for="nName">Name</label><input id="nName" required placeholder="e.g. John S"></div>
        <div><label for="nUser">Username</label>
          <input id="nUser" required autocapitalize="none" spellcheck="false" placeholder="e.g. johns"
                 pattern="[a-zA-Z0-9._\\-]{2,30}" title="2–30 letters, numbers, dots, dashes or underscores"></div>
        <div><label for="nRole">Role</label><select id="nRole">
          ${Object.entries(ROLE_LABELS).map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select></div>
        <div style="align-self:end"><button class="btn block" type="submit">Add</button></div>
      </form>
      <div id="tempBox"></div>
    </div>
    <div class="card table-wrap" id="list"><p class="muted">Loading…</p></div>`;

  const nameInput = el.querySelector('#nName');
  const userInput = el.querySelector('#nUser');
  nameInput.addEventListener('input', () => {
    if (userInput.dataset.touched) return;
    const parts = nameInput.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    // First name plus the first letter of the surname: "Mia H" or "Mia Hughes" -> "miah".
    const clean = (t) => t.replace(/[^a-z0-9]/g, '');
    const first = clean(parts[0] ?? '');
    const initial = parts.length > 1 ? clean(parts[parts.length - 1]).charAt(0) : '';
    userInput.value = first + initial;
  });
  userInput.addEventListener('input', () => { userInput.dataset.touched = '1'; });

  el.querySelector('#addForm').onsubmit = async (e) => {
    e.preventDefault();
    const pw = tempPassword();
    const name = nameInput.value.trim();
    const username = userInput.value.trim().toLowerCase();
    try {
      await rpc('app_staff_create', { p_username: username, p_full_name: name, p_role: el.querySelector('#nRole').value, p_temp_password: pw });
      e.target.reset(); delete userInput.dataset.touched;
      await loadList();
      showTempPassword(name, username, pw);
    } catch (err) { toast(friendlyError(err), 'error'); }
  };

  let people = [];
  async function loadList() {
    const box = el.querySelector('#list');
    try { people = await rpc('app_staff_list'); } catch (err) { box.innerHTML = `<div class="alert error">${esc(friendlyError(err))}</div>`; return; }
    box.innerHTML = `
      <table class="list">
        <thead><tr><th>Name</th><th>Username</th><th>Role</th><th>Last sign-in</th><th></th></tr></thead>
        <tbody>${people.map((p) => {
          const self = p.id === state.me.id;
          return `
          <tr data-id="${p.id}" ${p.active ? '' : 'style="opacity:.55"'}>
            <td>${esc(p.full_name || '—')}${p.active ? '' : ' <span class="badge">Inactive</span>'}</td>
            <td><code>${esc(p.username)}</code></td>
            <td><select class="role" ${self ? 'disabled title="You can\'t change your own role"' : ''}>
              ${Object.entries(ROLE_LABELS).map(([v, l]) => `<option value="${v}" ${p.role === v ? 'selected' : ''}>${l}</option>`).join('')}
            </select></td>
            <td class="muted">${p.last_login_at ? ukDateTime(p.last_login_at) : 'Never'}</td>
            <td><div class="row">
              <button class="btn small secondary reset">Reset password</button>
              ${self ? '' : `<button class="btn small secondary toggle">${p.active ? 'Deactivate' : 'Reactivate'}</button>`}
            </div></td>
          </tr>`; }).join('')}
        </tbody>
      </table>`;

    const find = (node) => people.find((x) => x.id === node.closest('tr').dataset.id);
    const save = (p, changes) => rpc('app_staff_update', {
      p_id: p.id, p_full_name: p.full_name, p_role: changes.role ?? p.role, p_active: changes.active ?? p.active,
    });

    box.querySelectorAll('select.role').forEach((sel) => sel.onchange = async () => {
      try { await save(find(sel), { role: sel.value }); toast('Role updated.'); await loadList(); }
      catch (err) { toast(friendlyError(err), 'error'); }
    });
    box.querySelectorAll('button.toggle').forEach((btn) => btn.onclick = async () => {
      const p = find(btn);
      if (p.active && !confirm(`Deactivate ${p.full_name || p.username}? They'll be signed out and won't be able to sign in. Their past entries are kept.`)) return;
      try { await save(p, { active: !p.active }); await loadList(); }
      catch (err) { toast(friendlyError(err), 'error'); }
    });
    box.querySelectorAll('button.reset').forEach((btn) => btn.onclick = async () => {
      const p = find(btn);
      if (!confirm(`Give ${p.full_name || p.username} a new temporary password? Their current password will stop working.`)) return;
      const pw = tempPassword();
      try { await rpc('app_staff_reset_password', { p_id: p.id, p_temp_password: pw }); showTempPassword(p.full_name, p.username, pw); }
      catch (err) { toast(friendlyError(err), 'error'); }
    });
  }
  loadList();
}

async function viewRecipients(el) {
  el.innerHTML = `
    <h1>Email and phone alerts</h1>
    <p class="muted">Every new maintenance issue is emailed to everyone with issue emails switched on in this list
      (for example you, the maintenance operative and the assistant general manager). Flagged issues get an urgent email.
      People with Daily summary on also get a round-up of the last 24 hours at 07:00 every morning.</p>
    <div class="card">
      <h2>Add a recipient</h2>
      <form id="addForm" class="grid">
        <div><label for="rName">Name</label><input id="rName" required></div>
        <div><label for="rEmail">Email</label><input id="rEmail" type="email" required></div>
        <div><label for="rJob">Job title</label><input id="rJob" placeholder="e.g. Maintenance Operative"></div>
        <div style="align-self:end"><button class="btn block" type="submit">Add</button></div>
      </form>
    </div>
    <div class="card table-wrap" id="list"><p class="muted">Loading…</p></div>
    <div class="card" id="summaryCard"><h2>Daily summary</h2><p class="muted">Loading…</p></div>
    <div class="card" id="adminPush"><h2>Phone notifications</h2><p class="muted">Loading…</p></div>`;

  summaryCard(el.querySelector('#summaryCard'));
  adminPushCard(el.querySelector('#adminPush'));

  el.querySelector('#addForm').onsubmit = async (e) => {
    e.preventDefault();
    const name = el.querySelector('#rName').value.trim();
    try {
      await rpc('app_recipient_save', {
        p_id: null, p_name: name, p_email: el.querySelector('#rEmail').value, p_job_title: el.querySelector('#rJob').value, p_active: true,
      });
      toast(`${name} added.`);
      viewRecipients(el);
    } catch (err) { toast(friendlyError(err), 'error'); }
  };

  const box = el.querySelector('#list');
  let data;
  try { data = await rpc('app_recipients_list'); } catch (err) { box.innerHTML = `<div class="alert error">${esc(friendlyError(err))}</div>`; return; }
  if (!data.length) { box.innerHTML = '<p class="muted">No one yet. Add at least one person so new issues get emailed.</p>'; return; }

  box.innerHTML = `
    <table class="list">
      <thead><tr><th>Name</th><th>Job title</th><th>Email</th><th>Issue emails</th><th>Daily summary</th><th></th></tr></thead>
      <tbody>${data.map((r) => `
        <tr data-id="${r.id}">
          <td>${esc(r.name)}</td><td>${esc(r.job_title)}</td><td>${esc(r.email)}</td>
          <td><button class="btn small ${r.active ? '' : 'secondary'} toggle">${r.active ? 'Yes' : 'Paused'}</button></td>
          <td><button class="btn small ${r.active && r.daily_summary ? '' : 'secondary'} summary" ${r.active ? '' : 'disabled title="Switch alerts on first"'}>${r.daily_summary ? 'Yes' : 'No'}</button></td>
          <td><button class="btn small secondary remove">Remove</button></td>
        </tr>`).join('')}
      </tbody>
    </table>`;

  const find = (node) => data.find((x) => x.id === node.closest('tr').dataset.id);
  box.querySelectorAll('button.toggle').forEach((btn) => btn.onclick = async () => {
    const r = find(btn);
    try {
      await rpc('app_recipient_save', { p_id: r.id, p_name: r.name, p_email: r.email, p_job_title: r.job_title, p_active: !r.active });
      viewRecipients(el);
    } catch (err) { toast(friendlyError(err), 'error'); }
  });
  box.querySelectorAll('button.summary').forEach((btn) => btn.onclick = async () => {
    const r = find(btn);
    try { await rpc('app_recipient_set_summary', { p_id: r.id, p_on: !r.daily_summary }); viewRecipients(el); }
    catch (err) { toast(friendlyError(err), 'error'); }
  });
  box.querySelectorAll('button.remove').forEach((btn) => btn.onclick = async () => {
    const r = find(btn);
    if (!confirm(`Remove ${r.name} from email alerts?`)) return;
    try { await rpc('app_recipient_delete', { p_id: r.id }); viewRecipients(el); }
    catch (err) { toast(friendlyError(err), 'error'); }
  });
}

async function summaryCard(box) {
  let st;
  try { st = await rpc('app_daily_summary_status'); } catch (err) { box.innerHTML = `<h2>Daily summary</h2><div class="alert error">${esc(friendlyError(err))}</div>`; return; }
  box.innerHTML = `
    <div class="summary-box">
      <div>
        <h2>Daily summary</h2>
        <p class="muted" style="margin:0">${st.scheduled ? '<span class="pill ok">On</span> Sends at 07:00 every day' : '<span class="pill off">Not scheduled</span>'}:
          handovers, new and fixed issues, anything flagged or urgent, overdue planned jobs and new notices.</p>
      </div>
      <button class="btn secondary" id="sendNow">Send it now</button>
    </div>
    ${st.recent.length ? `<ul class="summary-recent">${st.recent.map((r) => `
      <li>${r.success ? '✓' : '✗'} ${ukDateTime(r.sent_at)}, ${r.success ? `sent to ${r.count} ${r.count === 1 ? 'person' : 'people'}` : esc(r.detail.replace(/^Daily summary[^:]*: /, ''))}</li>`).join('')}</ul>` : ''}`;
  box.querySelector('#sendNow').onclick = async (e) => {
    e.target.disabled = true;
    const r = await callFunction('daily-summary');
    if (r.ok) toast(`Summary sent to ${r.data.sent_to.length} ${r.data.sent_to.length === 1 ? 'person' : 'people'}.`);
    else toast(r.reason, 'error');
    summaryCard(box);
  };
}

start();
