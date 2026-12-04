// Shared helpers: UK date formats, HTML escaping, labels and toasts.

const TZ = 'Europe/London';

export function ukDate(value) {
  if (!value) return '';
  const d = typeof value === 'string' && value.length === 10 ? new Date(value + 'T12:00:00') : new Date(value);
  return d.toLocaleDateString('en-GB', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric' });
}

export function ukTime(value) {
  if (!value) return '';
  if (/^\d{2}:\d{2}/.test(value)) return value.slice(0, 5); // a Postgres "time" value
  return new Date(value).toLocaleTimeString('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false });
}

export function ukDateTime(value) {
  return value ? `${ukDate(value)} ${ukTime(value)}` : '';
}

export function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export const ROLE_LABELS = { staff: 'Staff', duty_manager: 'Duty Manager', admin: 'Admin' };
export const PRIORITY_LABELS = { low: 'Low', medium: 'Medium', high: 'High', urgent: 'Urgent' };
export const STATUS_LABELS = { open: 'Open', in_progress: 'In Progress', resolved: 'Resolved' };
export const AREA_LABELS = {
  gym_floor: 'Gym Floor', pools: 'Pools', spa: 'Spa', courts: 'Courts',
  changing_rooms: 'Changing Rooms', cafe: 'Café', plant_room: 'Plant Room', other: 'Other',
};

export function priorityBadge(p) {
  const cls = p === 'urgent' ? 'urgent' : p === 'high' ? 'high' : '';
  return `<span class="badge ${cls}">${esc(PRIORITY_LABELS[p] ?? p)}</span>`;
}

let toastTimer;
export function toast(message, type = 'info') {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.className = type === 'error' ? 'error' : '';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 4000);
}

export function friendlyError(error) {
  const msg = error?.message ?? String(error);
  if (/Invalid login credentials/i.test(msg)) return 'Email or password is incorrect.';
  if (/Email not confirmed/i.test(msg)) return 'Please confirm your email address first (check your inbox).';
  if (/row-level security/i.test(msg)) return "You don't have permission to do that.";
  return msg;
}
