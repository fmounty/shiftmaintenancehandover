// Talks to the database. Logins are the app's own (username + password),
// not Supabase Auth, so every call goes through an app_* database function
// with the session token. Tables can't be read directly with the public key.

import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js?v=4';

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
});

export const isConfigured = !SUPABASE_URL.includes('YOUR-PROJECT') && !SUPABASE_ANON_KEY.startsWith('YOUR-');

const TOKEN_KEY = 'duty-handover-token';

export function getToken() {
  try { return localStorage.getItem(TOKEN_KEY); } catch { return null; }
}

export function setToken(token) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch { /* storage unavailable: stays signed in for this page only */ }
}

// Call an app_* function. Adds the session token unless { auth: false }.
export async function rpc(name, params = {}, { auth = true } = {}) {
  const args = auth ? { p_token: getToken(), ...params } : params;
  const { data, error } = await supabase.rpc(name, args);
  if (error) {
    if (/not_signed_in/.test(error.message)) {
      setToken(null);
      window.dispatchEvent(new Event('signed-out'));
    }
    throw error;
  }
  return data;
}

// Call the flagged-issue email function (used from Step 3).
export async function notifyFlaggedIssue(issueId) {
  const { data, error } = await supabase.functions.invoke('notify-flagged-issue', {
    body: { token: getToken(), issue_id: issueId },
  });
  if (error) throw error;
  return data;
}
