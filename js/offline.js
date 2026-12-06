// Working with no signal: registers the service worker that keeps the app's
// files on the device, and shows a banner when the app is showing saved copies.

import { net } from './supabase.js?v=43';
import { ukDate, ukTime, ukDateTime, esc, friendlyError } from './utils.js?v=43';
import { outbox, flushOutbox, discardItem } from './outbox.js?v=43';

export function initOffline(onBackOnline) {
  registerWorker();
  const banner = document.getElementById('netBanner');

  const paint = () => {
    const offline = net.offline || !navigator.onLine;
    const waiting = outbox.mine.length;
    const failed = outbox.mine.filter((i) => i.error).length;
    document.body.classList.toggle('is-offline', offline);
    const entries = (n) => (n === 1 ? '1 entry' : `${n} entries`);
    const review = '<button type="button" class="net-btn" data-act="review">Review</button>';

    if (offline) {
      let when = '';
      if (net.savedAt) {
        const d = new Date(net.savedAt);
        const today = new Date().toDateString() === d.toDateString();
        when = ` Showing what this device saved ${today ? 'at' : 'on'} ${today ? ukTime(d) : `${ukDate(d)}, ${ukTime(d)}`}.`;
      }
      const tail = waiting
        ? ` <b>${entries(waiting)}</b> saved here will send when you're back on signal.`
        : ' New handovers and reports are kept on this device until there\'s signal.';
      banner.innerHTML = `<span class="net-dot" aria-hidden="true"></span><span class="net-text"><b>You're offline.</b>${when}${tail}</span>${waiting ? review : ''}`;
    } else if (outbox.sending) {
      banner.innerHTML = `<span class="net-dot sending" aria-hidden="true"></span><span class="net-text">Sending ${entries(waiting)} saved on this device…</span>`;
    } else if (waiting) {
      banner.innerHTML = `<span class="net-dot" aria-hidden="true"></span><span class="net-text"><b>${entries(waiting)}</b> ${failed ? 'couldn\'t be sent yet' : 'waiting to send'}.</span>
        <button type="button" class="net-btn" data-act="send">Send now</button>${review}`;
    } else {
      banner.hidden = true;
      document.body.classList.remove('net-shown');
      return;
    }
    banner.hidden = false;
    document.body.classList.add('net-shown');
    document.body.style.setProperty('--net-h', `${banner.offsetHeight}px`);
  };

  banner.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'send') flushOutbox();
    if (act === 'review') openReview();
  });
  window.addEventListener('outbox-change', paint);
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

// The list of entries waiting on this device, with the option to delete one.
function openReview() {
  const box = document.createElement('div');
  box.className = 'qs';
  const draw = () => {
    if (!outbox.mine.length) { box.remove(); return; }
    box.innerHTML = `
      <div class="qs-panel outbox-panel" role="dialog" aria-modal="true" aria-label="Waiting to send">
        <div class="outbox-head"><h2>Waiting to send</h2><button type="button" class="qs-close" data-act="close" aria-label="Close"><span class="qs-close-key">Esc</span><span class="qs-close-x" aria-hidden="true">✕</span></button></div>
        <p class="muted">These were saved on this device while there was no signal. They send by themselves once there's signal${navigator.onLine ? '' : ' again'}.</p>
        <ul class="outbox-list">${outbox.mine.map((i) => `
          <li>
            <div><b>${esc(i.kind === 'handover' ? i.label : `Fault: ${i.label}`)}</b>
              <div class="muted">Written ${ukDateTime(i.createdAt)}${i.kind === 'issue' && i.photos.length ? `, ${i.photos.length} photo${i.photos.length === 1 ? '' : 's'}` : ''}${i.issueId ? ', report sent, photos still to go' : ''}</div>
              ${i.error ? `<div class="outbox-error">Couldn't send: ${esc(friendlyError(new Error(i.error)))}</div>` : ''}</div>
            <button type="button" class="btn small secondary" data-del="${i.ref}">Delete</button>
          </li>`).join('')}</ul>
        ${navigator.onLine ? '<p><button type="button" class="btn" data-act="send">Send now</button></p>' : ''}
      </div>`;
  };
  const close = () => { box.remove(); window.removeEventListener('outbox-change', draw); };
  box.addEventListener('click', async (e) => {
    if (e.target === box || e.target.closest('[data-act=close]')) return close();
    if (e.target.closest('[data-act=send]')) return flushOutbox();
    const ref = e.target.closest('[data-del]')?.dataset.del;
    if (ref && confirm('Delete this entry? It hasn\'t been sent, so it will be lost.')) await discardItem(ref);
  });
  box.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  window.addEventListener('outbox-change', draw);
  draw();
  document.body.appendChild(box);
  box.querySelector('[data-act=close]')?.focus();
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
