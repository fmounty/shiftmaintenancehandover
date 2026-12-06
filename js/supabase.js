// Talks to the database. Logins are the app's own (username + password),
// not Supabase Auth, so every call goes through an app_* database function
// with the session token. Tables can't be read directly with the public key.

import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js?v=45';

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
});

export const isConfigured = !SUPABASE_URL.includes('YOUR-PROJECT') && !SUPABASE_ANON_KEY.startsWith('YOUR-');

const TOKEN_KEY = 'duty-handover-token';

export function getToken() {
  try { return localStorage.getItem(TOKEN_KEY); } catch { return null; }
}

export function setToken(token) {
  // A new sign-in or a sign-out wipes what the last person's session saved.
  if (token !== getToken()) clearOfflineCache();
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch { /* storage unavailable: stays signed in for this page only */ }
}

// ---------------------------------------------------------------- Offline copies
// Pages that only read data keep their last answer on this device, so the
// dashboard, handovers and maintenance log still open with no signal.
// Saving anything needs a connection. The copies are cleared on sign-out.
const CACHE_PREFIX = 'mh-cache:';
const CACHE_MAX_ENTRIES = 80;
const CACHE_MAX_CHARS = 400_000;
const READS = new Set([
  'app_whoami', 'app_dashboard', 'app_notice_list', 'app_pm_list', 'app_pm_history',
  'app_handover_list', 'app_handover_get', 'app_actions_open', 'app_issue_list',
  'app_issue_get', 'app_staff_list', 'app_insights', 'app_push_status',
  'app_key_board', 'app_keys_out', 'app_key_loan_get', 'app_monthly_report',
]);

// What the network is doing, for the offline banner.
export const net = { offline: false, savedAt: null };

function setNet(offline, savedAt = null) {
  const changed = net.offline !== offline || net.savedAt !== savedAt;
  net.offline = offline;
  net.savedAt = savedAt;
  if (changed) window.dispatchEvent(new Event('net-change'));
}

function cacheKey(name, params) {
  return CACHE_PREFIX + name + ':' + JSON.stringify(params);
}

function cacheWrite(key, data) {
  try {
    const text = JSON.stringify({ t: Date.now(), data });
    if (text.length > CACHE_MAX_CHARS) return;
    localStorage.setItem(key, text);
    const keys = Object.keys(localStorage).filter((k) => k.startsWith(CACHE_PREFIX));
    if (keys.length > CACHE_MAX_ENTRIES) {
      keys.map((k) => [k, JSON.parse(localStorage.getItem(k)).t])
        .sort((a, b) => a[1] - b[1])
        .slice(0, keys.length - CACHE_MAX_ENTRIES)
        .forEach(([k]) => localStorage.removeItem(k));
    }
  } catch { /* storage full or unavailable: just don't keep a copy */ }
}

function cacheRead(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}

export function clearOfflineCache() {
  try {
    Object.keys(localStorage).filter((k) => k.startsWith(CACHE_PREFIX)).forEach((k) => localStorage.removeItem(k));
  } catch { /* nothing to clear */ }
}

const isNetworkError = (e) => !navigator.onLine || /Failed to fetch|NetworkError|Load failed|network/i.test(e?.message ?? '');

// Call an app_* function. Adds the session token unless { auth: false }.
export async function rpc(name, params = {}, { auth = true } = {}) {
  const args = auth ? { p_token: getToken(), ...params } : params;
  const key = READS.has(name) ? cacheKey(name, params) : null;
  let result;
  try {
    result = await supabase.rpc(name, args);
  } catch (e) {
    result = { error: e };
  }
  const { data, error } = result;
  if (error) {
    if (/not_signed_in/.test(error.message)) {
      setToken(null);
      window.dispatchEvent(new Event('signed-out'));
      throw error;
    }
    if (isNetworkError(error)) {
      const saved = key && cacheRead(key);
      if (saved) { setNet(true, saved.t); return saved.data; }
      setNet(true, net.savedAt);
      throw new Error(key ? 'offline_read' : 'offline_write');
    }
    throw error;
  }
  if (key) cacheWrite(key, data);
  if (net.offline) setNet(false);
  return data;
}

window.addEventListener('offline', () => setNet(true, net.savedAt));

// Ask the email function to send the flagged-issue alert.
// Resolves to { ok: true, sentTo: [...] } or { ok: false, reason: '...' } – never throws.
export async function notifyFlaggedIssue(issueId, event = '') {
  try {
    const { data, error } = await supabase.functions.invoke('notify-flagged-issue', {
      body: { token: getToken(), issue_id: issueId, ...(event ? { event } : {}) },
    });
    if (error) {
      let reason = error.message;
      try { const body = await error.context.json(); reason = body.error || reason; } catch { /* keep message */ }
      return { ok: false, reason };
    }
    return { ok: true, sentTo: data?.sent_to ?? [] };
  } catch (e) {
    return { ok: false, reason: e.message };
  }
}

// Run one of the app's edge functions with the session token.
// Resolves to { ok: true, data } or { ok: false, reason } – never throws.
export async function callFunction(name, body = {}) {
  try {
    const { data, error } = await supabase.functions.invoke(name, { body: { token: getToken(), ...body } });
    if (error) {
      let reason = error.message;
      try { const b = await error.context.json(); reason = b.error || reason; } catch { /* keep message */ }
      return { ok: false, reason };
    }
    return { ok: true, data };
  } catch (e) {
    return { ok: false, reason: e.message };
  }
}
