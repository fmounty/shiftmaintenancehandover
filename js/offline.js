// Working with no signal: registers the service worker that keeps the app's
// files on the device, and shows a banner when the app is showing saved copies.

import { net } from './supabase.js?v=18';
import { ukDate, ukTime } from './utils.js?v=18';

export function initOffline(onBackOnline) {
  registerWorker();
  const banner = document.getElementById('netBanner');

  const paint = () => {
    const offline = net.offline || !navigator.onLine;
    document.body.classList.toggle('is-offline', offline);
    if (!offline) { banner.hidden = true; return; }
    let when = '';
    if (net.savedAt) {
      const d = new Date(net.savedAt);
      const today = new Date().toDateString() === d.toDateString();
      when = ` Showing what this device saved ${today ? 'at' : 'on'} ${today ? ukTime(d) : `${ukDate(d)}, ${ukTime(d)}`}.`;
    }
    banner.innerHTML = `<span class="net-dot" aria-hidden="true"></span><span><b>You're offline.</b>${when} New entries need signal to save.</span>`;
    banner.hidden = false;
  };

  window.addEventListener('net-change', paint);
  window.addEventListener('offline', paint);
  window.addEventListener('online', () => {
    net.offline = false;
    net.savedAt = null;
    paint();
    onBackOnline?.();
  });
  paint();
}

async function registerWorker() {
  if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
  try {
    const v = new URL(import.meta.url).searchParams.get('v') || '0';
    const reg = await navigator.serviceWorker.register(`./sw.js?v=${v}`, { scope: './' });
    await navigator.serviceWorker.ready;
    // Hand over the files this page already loaded, so they're kept too.
    const urls = [location.href.split('#')[0], ...performance.getEntriesByType('resource').map((e) => e.name)];
    (reg.active || navigator.serviceWorker.controller)?.postMessage({ type: 'warm', urls });
  } catch { /* not supported here: the app still works online */ }
}
