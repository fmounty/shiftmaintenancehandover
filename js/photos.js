// Photos: shrink in the browser before upload so they're quick on mobile data,
// then show them as thumbnails with a full-screen viewer.

import { rpc } from './supabase.js?v=28';
import { toast, friendlyError } from './utils.js?v=28';

export const MAX_PHOTOS = 6;

async function loadBitmap(file) {
  try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch {
    // Older browsers: fall back to an <img>
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      return img;
    } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
  }
}

function toJpeg(src, maxSide, quality) {
  const w = src.width, h = src.height;
  const scale = Math.min(1, maxSide / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', quality);
}

// File → { full, thumb } as data URLs (JPEG, max 1600px and 360px).
export async function preparePhoto(file) {
  if (!file.type.startsWith('image/')) throw new Error('That file isn\'t a photo.');
  const bmp = await loadBitmap(file);
  let full = toJpeg(bmp, 1600, 0.8);
  if (full.length > 1_900_000) full = toJpeg(bmp, 1280, 0.7); // keep well under the 1.5MB limit
  const thumb = toJpeg(bmp, 360, 0.7);
  bmp.close?.();
  return { full, thumb };
}

const b64 = (dataUrl) => dataUrl.slice(dataUrl.indexOf(',') + 1);

export async function uploadPhoto(issueId, prepared) {
  return rpc('app_issue_photo_add', { p_issue: issueId, p_mime: 'image/jpeg', p_data: b64(prepared.full), p_thumb: b64(prepared.thumb) });
}

// Full-screen viewer. Loads the big version on demand.
export async function openViewer(photo, all = [photo]) {
  let index = Math.max(0, all.findIndex((p) => p.id === photo.id));
  const box = document.createElement('div');
  box.className = 'viewer';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-label', 'Photo');
  box.innerHTML = `
    <button class="viewer-close" aria-label="Close">✕</button>
    ${all.length > 1 ? '<button class="viewer-prev" aria-label="Previous photo">‹</button><button class="viewer-next" aria-label="Next photo">›</button>' : ''}
    <figure><img alt=""><figcaption></figcaption></figure>`;
  document.body.appendChild(box);
  document.body.style.overflow = 'hidden';
  const img = box.querySelector('img');
  const cap = box.querySelector('figcaption');
  const cache = new Map();

  async function show() {
    const p = all[index];
    img.src = `data:${p.mime};base64,${p.thumb}`; // instant blurry preview
    img.classList.add('loading');
    cap.textContent = `${p.by ? `Added by ${p.by}` : ''}${all.length > 1 ? `  ·  ${index + 1} of ${all.length}` : ''}`;
    try {
      if (!cache.has(p.id)) cache.set(p.id, await rpc('app_issue_photo_get', { p_id: p.id }));
      if (all[index] !== p) return;
      const f = cache.get(p.id);
      img.src = `data:${f.mime};base64,${f.data}`;
    } catch (err) { toast(friendlyError(err), 'error'); }
    img.classList.remove('loading');
  }
  const close = () => { box.remove(); document.body.style.overflow = ''; document.removeEventListener('keydown', onKey); };
  const step = (d) => { index = (index + d + all.length) % all.length; show(); };
  const onKey = (e) => { if (e.key === 'Escape') close(); if (e.key === 'ArrowRight') step(1); if (e.key === 'ArrowLeft') step(-1); };
  box.addEventListener('click', (e) => { if (e.target === box || e.target.tagName === 'FIGURE') close(); });
  box.querySelector('.viewer-close').onclick = close;
  box.querySelector('.viewer-prev')?.addEventListener('click', () => step(-1));
  box.querySelector('.viewer-next')?.addEventListener('click', () => step(1));
  document.addEventListener('keydown', onKey);
  box.querySelector('.viewer-close').focus();
  show();
}

// A photo picker that shows previews before the form is saved.
export function photoPicker(container, { max = MAX_PHOTOS } = {}) {
  const picked = [];
  container.innerHTML = `
    <div class="photo-grid" aria-live="polite"></div>
    <label class="btn secondary small photo-add">
      <input type="file" accept="image/*" multiple hidden>
      <span>Add photos</span>
    </label>
    <span class="muted photo-hint">Up to ${max}. Take one now or choose from your photos.</span>`;
  const grid = container.querySelector('.photo-grid');
  const input = container.querySelector('input');
  const addBtn = container.querySelector('.photo-add');

  function draw() {
    grid.innerHTML = picked.map((p, n) => `
      <div class="photo">
        <img src="${p.thumb}" alt="Photo ${n + 1}">
        <button type="button" class="photo-del" data-n="${n}" aria-label="Remove photo ${n + 1}">✕</button>
      </div>`).join('');
    grid.querySelectorAll('.photo-del').forEach((b) => b.onclick = () => { picked.splice(Number(b.dataset.n), 1); draw(); });
    addBtn.hidden = picked.length >= max;
  }

  input.onchange = async () => {
    const files = [...input.files].slice(0, max - picked.length);
    input.value = '';
    addBtn.querySelector('span').textContent = 'Preparing…';
    for (const f of files) {
      try { picked.push(await preparePhoto(f)); draw(); }
      catch (err) { toast(err.message || 'Couldn\'t read that photo.', 'error'); }
    }
    addBtn.querySelector('span').textContent = 'Add photos';
  };
  draw();
  return { get photos() { return picked; } };
}

export function thumbsHtml(photos) {
  return photos.map((p, n) => `
    <div class="photo" data-id="${p.id}">
      <button type="button" class="photo-open" aria-label="Open photo ${n + 1}"><img src="data:${p.mime};base64,${p.thumb}" alt=""></button>
      ${p.can_delete ? `<button type="button" class="photo-del" aria-label="Delete photo ${n + 1}">✕</button>` : ''}
    </div>`).join('');
}

