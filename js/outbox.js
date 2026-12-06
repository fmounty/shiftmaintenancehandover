// Saving with no signal.
// A new handover or fault report written without signal is kept on this device
// (photos included) and sent by itself as soon as there's signal again.
// Every entry carries a reference made here, so the database stores it once
// even if a send is repeated after the signal drops halfway.

import { rpc, notifyFlaggedIssue } from './supabase.js?v=47';
import { toast } from './utils.js?v=47';

const DB = 'mh-outbox';
const STORE = 'items';
let user = null;      // who is signed in on this device right now
let flushing = null;  // the send in progress, if any

// What the banner shows.
export const outbox = { mine: [], others: 0, sending: false };

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'ref' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run(mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => { db.close(); resolve(req?.result); };
    tx.onerror = () => { db.close(); reject(tx.error); };
    tx.onabort = () => { db.close(); reject(tx.error || new Error('Storage is full')); };
  });
}

const allItems = () => run('readonly', (s) => s.getAll()).then((a) => a || []).catch(() => []);
const put = (item) => run('readwrite', (s) => s.put(item));
const remove = (ref) => run('readwrite', (s) => s.delete(ref));

async function refresh() {
  const items = await allItems();
  // Oldest first, and a handover before anything written with it (its issues link to it).
  outbox.mine = items.filter((i) => user && i.staffId === user.id)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || (a.kind === 'handover' ? -1 : 0) - (b.kind === 'handover' ? -1 : 0));
  outbox.others = items.length - outbox.mine.length;
  window.dispatchEvent(new Event('outbox-change'));
}

export function setOutboxUser(me) {
  if ((me?.id ?? null) === (user?.id ?? null)) return;
  user = me ? { id: me.id, name: me.full_name } : null;
  refresh().then(() => { if (user) flushOutbox(); });
}

export const newRef = () => crypto.randomUUID();

// True when a save failed only because there's no signal.
export const isOfflineError = (err) => err?.message === 'offline_write' || !navigator.onLine;

export async function queueHandover({ ref, data, actions }) {
  await put({
    ref, kind: 'handover', staffId: user.id, createdAt: new Date().toISOString(),
    label: `Handover for ${data.shift_date ? data.shift_date.split('-').reverse().join('/') : 'today'}`,
    data, actions, error: null,
  });
  await refresh();
}

// `issueId` is set when the issue itself got through but some photos didn't.
export async function queueIssue({ ref, params, photos = [], flagged, issueId = null, handoverRef = null }) {
  await put({
    ref, kind: 'issue', staffId: user.id, createdAt: new Date().toISOString(),
    label: params.p_title || 'Fault report',
    params, photos, flagged, issueId, handoverRef, emailed: false, error: null,
  });
  await refresh();
}

export async function discardItem(ref) {
  await remove(ref);
  await refresh();
}

// Send everything this person has waiting. Safe to call as often as you like.
export function flushOutbox() {
  if (flushing) return flushing;
  flushing = (async () => {
    await refresh();
    if (!user || !outbox.mine.length || !navigator.onLine) return;
    outbox.sending = true;
    window.dispatchEvent(new Event('outbox-change'));
    let sent = 0;
    for (const item of outbox.mine) {
      try {
        await send(item);
        await remove(item.ref);
        sent++;
      } catch (err) {
        if (isOfflineError(err) || /not_signed_in/.test(err?.message)) break; // try again later
        item.error = err?.message || 'Something went wrong';
        await put(item).catch(() => {});
      }
    }
    outbox.sending = false;
    await refresh();
    if (sent) toast(sent === 1 ? 'Your saved entry has been sent.' : `Your ${sent} saved entries have been sent.`);
  })().finally(() => { flushing = null; });
  return flushing;
}

async function send(item) {
  if (item.kind === 'handover') {
    await rpc('app_handover_save_ref', {
      p_ref: item.ref, p_written_at: item.createdAt, p_data: item.data, p_new_actions: item.actions,
    });
    return;
  }
  if (!item.issueId) {
    item.issueId = await rpc('app_issue_save_ref', {
      p_ref: item.ref, p_written_at: item.createdAt, ...item.params, ...(item.handoverRef ? { p_handover_ref: item.handoverRef } : {}),
    });
    await put(item);
  }
  while (item.photos.length) {
    const ph = item.photos[0];
    try {
      await rpc('app_issue_photo_add_ref', {
        p_ref: ph.ref, p_issue: item.issueId, p_mime: 'image/jpeg',
        p_data: ph.full.slice(ph.full.indexOf(',') + 1), p_thumb: ph.thumb.slice(ph.thumb.indexOf(',') + 1),
      });
    } catch (err) {
      if (isOfflineError(err) || /not_signed_in/.test(err?.message)) throw err;
      // a photo the database won't take (too many, too big) shouldn't hold up the report
    }
    item.photos.shift();
    await put(item);
  }
  if (!item.emailed) { // every new issue is emailed to the Alerts list
    const res = await notifyFlaggedIssue(item.issueId);
    if (!res.ok && !navigator.onLine) throw new Error('offline_write');
    item.emailed = true;
  }
}

window.addEventListener('online', () => setTimeout(flushOutbox, 1500));
setInterval(() => { if (outbox.mine.length) flushOutbox(); }, 60_000);
