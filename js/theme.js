// Light / night appearance. 'auto' follows the device setting.

const KEY = 'mh-theme';
const media = window.matchMedia('(prefers-color-scheme: dark)');

export function getThemePref() {
  try { return localStorage.getItem(KEY) || 'auto'; } catch { return 'auto'; }
}

export function applyTheme(pref = getThemePref()) {
  const dark = pref === 'dark' || (pref === 'auto' && media.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}

export function setThemePref(pref) {
  try { localStorage.setItem(KEY, pref); } catch { /* not saved, still applied */ }
  applyTheme(pref);
}

media.addEventListener?.('change', () => applyTheme());
applyTheme();
