// Phone notifications (Web Push).
// My account: each person turns alerts on for each of their devices and picks what they want.
// Alerts page: an admin turns the feature on with a key pair made in their own browser.

import { rpc, callFunction } from './supabase.js?v=38';
import { esc, toast, friendlyError } from './utils.js?v=38';

const KINDS = [
  ['want_flags', 'Flagged maintenance issues', 'The moment someone flags a problem.'],
  ['want_handovers', 'New handovers', 'When the last shift finishes their handover.'],
  ['want_notices', 'Important notices', 'When a manager posts something marked important.'],
];

const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isInstalled = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

function deviceName() {
  const ua = navigator.userAgent;
  const kind = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) || (isIos() && !/iPhone/.test(ua)) ? 'iPad'
    : /Android/.test(ua) ? 'Android phone' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows PC' : 'Device';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  return isInstalled() ? `${kind} (home-screen app)` : `${kind}${browser ? ` (${browser})` : ''}`;
}

const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64url = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));

async function currentSubscription() {
  const reg = await navigator.serviceWorker.ready;
  return { reg, sub: await reg.pushManager.getSubscription() };
}

// ---------------------------------------------------------------- My account card
export async function accountPushCard(box) {
  box.innerHTML = '<h2>Phone notifications</h2><p class="muted">Checking this device…</p>';
  const head = '<h2>Phone notifications</h2>';

  if (!supported()) {
    if (isIos() && !isInstalled()) {
      box.innerHTML = `${head}
        <p>On iPhone and iPad, notifications only work from the home-screen app.</p>
        <ol class="steps-list">
          <li>In Safari, tap the Share button, then <b>Add to Home Screen</b>.</li>
          <li>Open Management Hub from your home screen and sign in.</li>
          <li>Come back to My account and turn notifications on.</li>
        </ol>
        <p class="muted">Needs iOS 16.4 or newer.</p>`;
    } else {
      box.innerHTML = `${head}<p class="muted">This browser can't show notifications. Try Chrome, Edge, Firefox or Safari, or the home-screen app on your phone.</p>`;
    }
    return;
  }

  let status;
  try { status = await rpc('app_push_status'); } catch (err) { box.innerHTML = `${head}<div class="alert error">${esc(friendlyError(err))}</div>`; return; }
  if (!status.public_key) {
    box.innerHTML = `${head}<p class="muted">Not switched on for the club yet. An admin can turn it on from Admin, Alerts.</p>`;
    return;
  }

  let { sub } = await currentSubscription().catch(() => ({ sub: null }));
  // A subscription made with an old key no longer works.
  if (sub && sub.options?.applicationServerKey && b64url(sub.options.applicationServerKey) !== status.public_key) {
    await sub.unsubscribe().catch(() => {});
    sub = null;
  }
  const mine = sub && status.devices.find((d) => d.endpoint === sub.endpoint);
  const others = status.devices.filter((d) => !sub || d.endpoint !== sub.endpoint);
  const blocked = Notification.permission === 'denied';

  const othersLine = others.length
    ? `<p class="muted" style="margin-bottom:0">Also on: ${others.map((d) => esc(d.device || 'another device')).join(', ')}.</p>` : '';

  if (!mine) {
    box.innerHTML = `${head}
      <p class="muted" style="margin-top:0">Get an alert on this device when something needs you, even when the app is closed.</p>
      ${blocked
        ? `<div class="alert error">Notifications are blocked for this site. Allow them in your ${isIos() ? 'iPhone Settings, Notifications, Mgmt Hub' : 'browser\'s site settings'}, then come back here.</div>`
        : '<p><button class="btn" id="pushOn">Turn on for this device</button></p>'}
      ${othersLine}`;
    box.querySelector('#pushOn')?.addEventListener('click', async (e) => {
      e.target.disabled = true;
      try {
        await subscribe(status.public_key, { want_flags: true, want_handovers: true, want_notices: true });
        toast('Notifications are on for this device.');
        accountPushCard(box);
        sendTest();
      } catch (err) {
        e.target.disabled = false;
        toast(err.message === 'denied' ? 'Notifications were not allowed.' : friendlyError(err), 'error');
      }
    });
    return;
  }

  box.innerHTML = `${head}
    <p class="muted" style="margin-top:0">On for <b>${esc(mine.device || 'this device')}</b>. Choose what this device alerts you about:</p>
    <div class="push-kinds">
      ${KINDS.map(([k, label, hint]) => `
        <label class="check"><input type="checkbox" data-kind="${k}" ${mine[k] ? 'checked' : ''}>
          <span><b>${label}</b><br><span class="muted">${hint}</span></span></label>`).join('')}
    </div>
    <div class="row" style="margin-top:1rem">
      <button class="btn secondary" id="pushTest">Send a test</button>
      <button class="btn secondary" id="pushOff">Turn off for this device</button>
    </div>
    ${othersLine}`;

  box.querySelectorAll('input[data-kind]').forEach((cb) => cb.onchange = async () => {
    const prefs = Object.fromEntries([...box.querySelectorAll('input[data-kind]')].map((i) => [i.dataset.kind, i.checked]));
    try { await saveSub(sub, prefs); toast('Saved.'); } catch (err) { cb.checked = !cb.checked; toast(friendlyError(err), 'error'); }
  });
  box.querySelector('#pushTest').onclick = sendTest;
  box.querySelector('#pushOff').onclick = async () => {
    try {
      await rpc('app_push_unsubscribe', { p_endpoint: sub.endpoint });
      await sub.unsubscribe().catch(() => {});
      toast('Notifications are off for this device.');
      accountPushCard(box);
    } catch (err) { toast(friendlyError(err), 'error'); }
  };
}

async function subscribe(publicKey, prefs) {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('denied');
  const { reg } = await currentSubscription();
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromB64url(publicKey) });
  await saveSub(sub, prefs);
}

async function saveSub(sub, prefs) {
  const j = sub.toJSON();
  await rpc('app_push_subscribe', {
    p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth, p_device: deviceName(),
    p_flags: prefs.want_flags, p_handovers: prefs.want_handovers, p_notices: prefs.want_notices,
  });
}

async function sendTest() {
  const r = await callFunction('push-notify', { test: true });
  if (r.ok) toast(r.data.sent ? 'Test sent. It should appear in a few seconds.' : 'No devices to send to.');
  else toast(r.reason, 'error');
}

// ---------------------------------------------------------------- Admin: turning it on
export async function adminPushCard(box) {
  let status;
  try { status = await rpc('app_push_status'); } catch (err) { box.innerHTML = `<div class="alert error">${esc(friendlyError(err))}</div>`; return; }
  const head = '<h2>Phone notifications</h2>';

  if (status.public_key) {
    box.innerHTML = `${head}
      <p><span class="pill ok">On</span> ${status.total_devices} ${status.total_devices === 1 ? 'device has' : 'devices have'} signed up.
        Each person turns it on in My account.</p>
      <p class="muted">Alerts go out for flagged issues, new handovers and important notices. Nobody is alerted about something they did themselves.</p>
      <details class="danger-zone"><summary>Make new keys or turn off</summary>
        <p class="muted">Either one signs every device out of notifications. People will need to turn them on again in My account.</p>
        <div class="row"><button class="btn secondary" id="pushRekey">Make new keys</button>
        <button class="btn secondary" id="pushDisable">Turn off for everyone</button></div>
      </details>`;
    box.querySelector('#pushRekey').onclick = () => {
      if (confirm('Make new keys? Every device will need to turn notifications on again.')) startSetup(box);
    };
    box.querySelector('#pushDisable').onclick = async () => {
      if (!confirm('Turn off phone notifications for everyone?')) return;
      try { await rpc('app_push_set_key', { p_public_key: null }); toast('Phone notifications are off.'); adminPushCard(box); }
      catch (err) { toast(friendlyError(err), 'error'); }
    };
    return;
  }

  box.innerHTML = `${head}
    <p class="muted" style="margin-top:0">Lets staff get alerts on their phones for flagged issues, new handovers and important notices.
      Turning it on takes about two minutes and one visit to Supabase.</p>
    <p><button class="btn" id="pushSetup">Set up phone notifications</button></p>`;
  box.querySelector('#pushSetup').onclick = () => startSetup(box);
}

async function startSetup(box) {
  // The key pair is made here, in this browser. The private half is shown once
  // so it can be pasted into Supabase, and is never sent anywhere by the app.
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const publicKey = b64url(await crypto.subtle.exportKey('raw', kp.publicKey));
  const privateKey = (await crypto.subtle.exportKey('jwk', kp.privateKey)).d;

  box.innerHTML = `
    <h2>Set up phone notifications</h2>
    <ol class="steps-list">
      <li>Copy this private key. It's only shown once, so do the next step straight away.
        <div class="key-box"><code id="privKey">${esc(privateKey)}</code><button class="btn small secondary" id="copyKey" type="button">Copy</button></div></li>
      <li>In Supabase, open your project, then <b>Edge Functions</b>, then <b>Secrets</b>. Add a secret named
        <code>VAPID_PRIVATE_KEY</code>, paste the key as its value and save.</li>
      <li><label class="check"><input type="checkbox" id="savedIt"><span>I've saved it in Supabase</span></label></li>
    </ol>
    <div class="row"><button class="btn" id="finish" disabled>Turn on notifications</button>
      <button class="btn secondary" id="cancel">Cancel</button></div>`;

  box.querySelector('#copyKey').onclick = async () => {
    try { await navigator.clipboard.writeText(privateKey); toast('Key copied.'); }
    catch { getSelection().selectAllChildren(box.querySelector('#privKey')); toast('Select the key and copy it.'); }
  };
  box.querySelector('#savedIt').onchange = (e) => { box.querySelector('#finish').disabled = !e.target.checked; };
  box.querySelector('#cancel').onclick = () => adminPushCard(box);
  box.querySelector('#finish').onclick = async () => {
    try {
      await rpc('app_push_set_key', { p_public_key: publicKey });
      toast('Phone notifications are on. Turn them on for your own phone in My account.');
      adminPushCard(box);
    } catch (err) { toast(friendlyError(err), 'error'); }
  };
}
