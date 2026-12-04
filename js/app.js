// Duty Handover – app entry point.
// Step 1: logins, roles, app layout, team admin and email recipients.
// Handovers, maintenance and the dashboard are filled in by later steps.

import { supabase, isConfigured } from './supabase.js';
import { APP_NAME, SITE_NAME } from './config.js';
import { esc, toast, friendlyError, ukDateTime, ROLE_LABELS } from './utils.js';

const app = document.getElementById('app');

// Invite and password-reset emails land with "#access_token=…&type=invite|recovery".
// Note the type before Supabase reads and clears the address bar.
const pendingAuthType = /type=(invite|recovery)/.exec(location.hash)?.[1] ?? null;

const state = { session: null, profile: null, mustSetPassword: !!pendingAuthType };

// ---------------------------------------------------------------- Startup
async function start() {
  if (!isConfigured) return renderNotConfigured();

  supabase.auth.onAuthStateChange((event, session) => {
    state.session = session;
    if (event === 'PASSWORD_RECOVERY') state.mustSetPassword = true;
    if (event === 'SIGNED_OUT') { state.profile = null; render(); }
  });

  const { data } = await supabase.auth.getSession();
  state.session = data.session;
  if (state.session) await loadProfile();
  if (pendingAuthType) history.replaceState(null, '', location.pathname + '#/');
  window.addEventListener('hashchange', render);
  render();
}

async function loadProfile() {
  const { data, error } = await supabase.from('profiles').select('*').eq('id', state.session.user.id).single();
  if (error) { toast(friendlyError(error), 'error'); state.profile = null; return; }
  if (!data.active) {
    await supabase.auth.signOut();
    state.session = null;
    toast('Your account has been deactivated. Please speak to an admin.', 'error');
    return;
  }
  state.profile = data;
}

const isAdmin = () => state.profile?.role === 'admin';
const isManager = () => ['admin', 'duty_manager'].includes(state.profile?.role);

// ---------------------------------------------------------------- Router
const routes = {
  '/': { title: 'Dashboard', view: viewDashboard },
  '/handovers': { title: 'Handovers', view: () => comingSoon('Shift handovers', 'Step 2') },
  '/maintenance': { title: 'Maintenance', view: () => comingSoon('Maintenance log and flagging', 'Step 3') },
  '/history': { title: 'History', view: () => comingSoon('History and search', 'Step 4') },
  '/account': { title: 'My account', view: viewAccount },
  '/admin/team': { title: 'Team', view: viewTeam, admin: true },
  '/admin/recipients': { title: 'Email alerts', view: viewRecipients, admin: true },
};

function currentPath() {
  const raw = location.hash.replace(/^#/, '') || '/';
  if (raw.includes('access_token')) return '/';
  const base = '/' + raw.split('/').filter(Boolean).slice(0, 2).join('/');
  if (routes[base]) return base;
  const top = '/' + (raw.split('/').filter(Boolean)[0] ?? '');
  return routes[top] ? top : '/';
}

function render() {
  if (!state.session || !state.profile) return renderLogin();
  if (state.mustSetPassword) return renderSetPassword();

  const path = currentPath();
  const route = routes[path];
  if (route.admin && !isAdmin()) { location.hash = '#/'; return; }

  document.title = `${route.title} · ${APP_NAME}`;
  app.innerHTML = shell(path);
  bindShell();
  route.view(document.getElementById('view'));
}

function shell(path) {
  const link = (href, label) => `<a href="#${href}" class="${path === href ? 'active' : ''}">${label}</a>`;
  return `
    <header class="topbar">
      <button class="menu-btn" id="menuBtn" aria-label="Menu">☰</button>
      <a class="brand" href="#/">${esc(APP_NAME)} · ${esc(SITE_NAME)}</a>
      <span class="who">${esc(state.profile.full_name || state.profile.email)} · ${ROLE_LABELS[state.profile.role]}</span>
      <button class="btn small secondary" id="signOut">Sign out</button>
    </header>
    <div class="shell">
      <nav class="sidenav" id="sidenav">
        ${link('/', 'Dashboard')}
        ${link('/handovers', 'Handovers')}
        ${link('/maintenance', 'Maintenance')}
        ${link('/history', 'History')}
        ${link('/account', 'My account')}
        ${isAdmin() ? `<div class="section">Admin</div>${link('/admin/team', 'Team')}${link('/admin/recipients', 'Email alerts')}` : ''}
      </nav>
      <main id="view"></main>
    </div>`;
}

function bindShell() {
  document.getElementById('signOut').onclick = () => supabase.auth.signOut();
  const nav = document.getElementById('sidenav');
  document.getElementById('menuBtn').onclick = () => nav.classList.toggle('open');
  nav.querySelectorAll('a').forEach((a) => a.addEventListener('click', () => nav.classList.remove('open')));
}

// ---------------------------------------------------------------- Auth screens
function renderLogin(mode = 'login') {
  document.title = `Sign in · ${APP_NAME}`;
  const forgot = mode === 'forgot';
  app.innerHTML = `
    <div class="auth-page">
      <div class="card auth-card">
        <h1>${esc(APP_NAME)}</h1>
        <p class="sub">${esc(SITE_NAME)} · ${forgot ? 'Reset your password' : 'Sign in to continue'}</p>
        <form id="authForm">
          <label for="email">Email</label>
          <input id="email" type="email" autocomplete="username" required>
          ${forgot ? '' : `
          <label for="password">Password</label>
          <input id="password" type="password" autocomplete="current-password" required>`}
          <div id="authMsg"></div>
          <p><button class="btn block" type="submit">${forgot ? 'Send reset link' : 'Sign in'}</button></p>
        </form>
        <p style="text-align:center"><a href="#" id="switchMode">${forgot ? 'Back to sign in' : 'Forgotten your password?'}</a></p>
        <p class="muted" style="text-align:center;font-size:.85rem">No account? Ask an admin to invite you.</p>
      </div>
    </div>`;

  document.getElementById('switchMode').onclick = (e) => { e.preventDefault(); renderLogin(forgot ? 'login' : 'forgot'); };

  document.getElementById('authForm').onsubmit = async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button');
    const msg = document.getElementById('authMsg');
    const email = document.getElementById('email').value.trim();
    btn.disabled = true; msg.innerHTML = '';

    if (forgot) {
      const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
      msg.innerHTML = error
        ? `<div class="alert error">${esc(friendlyError(error))}</div>`
        : `<div class="alert info">If that email has an account, a reset link is on its way.</div>`;
      btn.disabled = false;
      return;
    }

    const { data, error } = await supabase.auth.signInWithPassword({ email, password: document.getElementById('password').value });
    if (error) {
      msg.innerHTML = `<div class="alert error">${esc(friendlyError(error))}</div>`;
      btn.disabled = false;
      return;
    }
    state.session = data.session;
    await loadProfile();
    location.hash = '#/';
    render();
  };
}

function renderSetPassword() {
  document.title = `Set password · ${APP_NAME}`;
  const welcome = pendingAuthType === 'invite';
  app.innerHTML = `
    <div class="auth-page">
      <div class="card auth-card">
        <h1>${welcome ? 'Welcome!' : 'New password'}</h1>
        <p class="sub">${welcome ? 'Set your name and a password to finish setting up your account.' : 'Choose a new password.'}</p>
        <form id="pwForm">
          ${welcome ? `<label for="name">Your name</label><input id="name" required value="${esc(state.profile.full_name)}">` : ''}
          <label for="pw1">New password</label>
          <input id="pw1" type="password" autocomplete="new-password" minlength="8" required>
          <label for="pw2">Confirm password</label>
          <input id="pw2" type="password" autocomplete="new-password" minlength="8" required>
          <div id="pwMsg"></div>
          <p><button class="btn block" type="submit">Save</button></p>
        </form>
      </div>
    </div>`;

  document.getElementById('pwForm').onsubmit = async (e) => {
    e.preventDefault();
    const msg = document.getElementById('pwMsg');
    const pw = document.getElementById('pw1').value;
    if (pw !== document.getElementById('pw2').value) { msg.innerHTML = '<div class="alert error">Passwords don\'t match.</div>'; return; }
    const { error } = await supabase.auth.updateUser({ password: pw });
    if (error) { msg.innerHTML = `<div class="alert error">${esc(friendlyError(error))}</div>`; return; }
    if (welcome) {
      const full_name = document.getElementById('name').value.trim();
      await supabase.from('profiles').update({ full_name }).eq('id', state.profile.id);
      state.profile.full_name = full_name;
    }
    state.mustSetPassword = false;
    toast('Password saved.');
    render();
  };
}

function renderNotConfigured() {
  app.innerHTML = `
    <div class="auth-page"><div class="card auth-card">
      <h1>Almost there</h1>
      <p>The app isn't connected to Supabase yet. Open <code>js/config.js</code> and add your project URL and anon key (see the README).</p>
    </div></div>`;
}

// ---------------------------------------------------------------- Views
function comingSoon(name, step) {
  return (el) => { el.innerHTML = `<h1>${esc(name)}</h1><div class="card placeholder">Coming in ${esc(step)} of the build.</div>`; };
}

function viewDashboard(el) {
  const first = (state.profile.full_name || '').split(' ')[0];
  el.innerHTML = `
    <h1>Hello${first ? `, ${esc(first)}` : ''}</h1>
    <p class="muted">Signed in as ${ROLE_LABELS[state.profile.role]}.</p>
    <div class="grid">
      <div class="card"><h2>Latest handover</h2><p class="muted">Arrives in Step 2.</p></div>
      <div class="card"><h2>Open actions</h2><p class="muted">Arrives in Step 2.</p></div>
      <div class="card"><h2>Maintenance &amp; flagged issues</h2><p class="muted">Arrives in Step 3.</p></div>
    </div>`;
}

function viewAccount(el) {
  el.innerHTML = `
    <h1>My account</h1>
    <div class="card">
      <form id="nameForm">
        <label for="fullName">Name</label>
        <input id="fullName" required value="${esc(state.profile.full_name)}">
        <label>Email</label>
        <input value="${esc(state.profile.email)}" disabled>
        <label>Role</label>
        <input value="${ROLE_LABELS[state.profile.role]}" disabled>
        <p><button class="btn" type="submit">Save name</button></p>
      </form>
    </div>
    <div class="card">
      <h2>Change password</h2>
      <form id="pwForm">
        <label for="pw">New password</label>
        <input id="pw" type="password" autocomplete="new-password" minlength="8" required>
        <p><button class="btn" type="submit">Update password</button></p>
      </form>
    </div>`;

  el.querySelector('#nameForm').onsubmit = async (e) => {
    e.preventDefault();
    const full_name = el.querySelector('#fullName').value.trim();
    const { error } = await supabase.from('profiles').update({ full_name }).eq('id', state.profile.id);
    if (error) return toast(friendlyError(error), 'error');
    state.profile.full_name = full_name;
    toast('Name saved.');
    render();
  };
  el.querySelector('#pwForm').onsubmit = async (e) => {
    e.preventDefault();
    const { error } = await supabase.auth.updateUser({ password: el.querySelector('#pw').value });
    if (error) return toast(friendlyError(error), 'error');
    e.target.reset();
    toast('Password updated.');
  };
}

async function viewTeam(el) {
  el.innerHTML = `
    <h1>Team</h1>
    <div class="alert info">
      <strong>Adding someone:</strong> in Supabase go to <em>Authentication → Users → Add user → Send invitation</em> and enter their email.
      They'll get an email to set their name and password, then appear here as Staff. Change their role below.
    </div>
    <div class="card table-wrap"><p class="muted">Loading…</p></div>`;

  const { data, error } = await supabase.from('profiles').select('*').order('full_name');
  const box = el.querySelector('.card');
  if (error) { box.innerHTML = `<div class="alert error">${esc(friendlyError(error))}</div>`; return; }

  box.innerHTML = `
    <table class="list">
      <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th>Added</th></tr></thead>
      <tbody>${data.map((p) => `
        <tr data-id="${p.id}">
          <td>${esc(p.full_name || '—')}</td>
          <td>${esc(p.email)}</td>
          <td><select class="role" ${p.id === state.profile.id ? 'disabled title="You can\'t change your own role"' : ''}>
            ${Object.entries(ROLE_LABELS).map(([v, l]) => `<option value="${v}" ${p.role === v ? 'selected' : ''}>${l}</option>`).join('')}
          </select></td>
          <td>${p.id === state.profile.id ? '<span class="badge ok">Active</span>' :
            `<button class="btn small ${p.active ? 'secondary' : ''} toggle">${p.active ? 'Deactivate' : 'Reactivate'}</button>`}</td>
          <td class="muted">${ukDateTime(p.created_at)}</td>
        </tr>`).join('')}
      </tbody>
    </table>`;

  box.querySelectorAll('select.role').forEach((sel) => sel.onchange = async () => {
    const id = sel.closest('tr').dataset.id;
    const { error } = await supabase.from('profiles').update({ role: sel.value }).eq('id', id);
    toast(error ? friendlyError(error) : 'Role updated.', error ? 'error' : 'info');
  });
  box.querySelectorAll('button.toggle').forEach((btn) => btn.onclick = async () => {
    const id = btn.closest('tr').dataset.id;
    const person = data.find((p) => p.id === id);
    if (person.active && !confirm(`Deactivate ${person.full_name || person.email}? They won't be able to sign in.`)) return;
    const { error } = await supabase.from('profiles').update({ active: !person.active }).eq('id', id);
    if (error) return toast(friendlyError(error), 'error');
    viewTeam(el);
  });
}

async function viewRecipients(el) {
  el.innerHTML = `
    <h1>Email alerts</h1>
    <p class="muted">When a maintenance issue is flagged, an email goes to everyone active on this list
      (for example you, the maintenance operative and the assistant general manager).</p>
    <div class="card">
      <h2>Add a recipient</h2>
      <form id="addForm" class="grid">
        <div><label for="rName">Name</label><input id="rName" required></div>
        <div><label for="rEmail">Email</label><input id="rEmail" type="email" required></div>
        <div><label for="rJob">Job title</label><input id="rJob" placeholder="e.g. Maintenance Operative"></div>
        <div style="align-self:end"><button class="btn block" type="submit">Add</button></div>
      </form>
    </div>
    <div class="card table-wrap" id="list"><p class="muted">Loading…</p></div>`;

  el.querySelector('#addForm').onsubmit = async (e) => {
    e.preventDefault();
    const row = {
      name: el.querySelector('#rName').value.trim(),
      email: el.querySelector('#rEmail').value.trim(),
      job_title: el.querySelector('#rJob').value.trim(),
    };
    const { error } = await supabase.from('notification_recipients').insert(row);
    if (error) return toast(friendlyError(error), 'error');
    toast(`${row.name} added.`);
    viewRecipients(el);
  };

  const { data, error } = await supabase.from('notification_recipients').select('*').order('name');
  const box = el.querySelector('#list');
  if (error) { box.innerHTML = `<div class="alert error">${esc(friendlyError(error))}</div>`; return; }
  if (!data.length) { box.innerHTML = '<p class="muted">No one yet. Add at least one person so flagged issues get emailed.</p>'; return; }

  box.innerHTML = `
    <table class="list">
      <thead><tr><th>Name</th><th>Job title</th><th>Email</th><th>Receives alerts</th><th></th></tr></thead>
      <tbody>${data.map((r) => `
        <tr data-id="${r.id}">
          <td>${esc(r.name)}</td><td>${esc(r.job_title)}</td><td>${esc(r.email)}</td>
          <td><button class="btn small ${r.active ? '' : 'secondary'} toggle">${r.active ? 'Yes' : 'Paused'}</button></td>
          <td><button class="btn small secondary remove">Remove</button></td>
        </tr>`).join('')}
      </tbody>
    </table>`;

  box.querySelectorAll('button.toggle').forEach((btn) => btn.onclick = async () => {
    const r = data.find((x) => x.id === btn.closest('tr').dataset.id);
    const { error } = await supabase.from('notification_recipients').update({ active: !r.active }).eq('id', r.id);
    if (error) return toast(friendlyError(error), 'error');
    viewRecipients(el);
  });
  box.querySelectorAll('button.remove').forEach((btn) => btn.onclick = async () => {
    const r = data.find((x) => x.id === btn.closest('tr').dataset.id);
    if (!confirm(`Remove ${r.name} from email alerts?`)) return;
    const { error } = await supabase.from('notification_recipients').delete().eq('id', r.id);
    if (error) return toast(friendlyError(error), 'error');
    viewRecipients(el);
  });
}

start();
