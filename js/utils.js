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

// Roles in the order they're offered on the Team page. The old Staff role is no longer offered.
export const ROLE_LABELS = {
  duty_manager: 'Duty Manager',
  general_manager: 'General Manager',
  assistant_general_manager: 'Assistant General Manager',
  health_safety_manager: 'Health and Safety Manager',
  clubroom_manager: 'Clubroom Manager',
  activities_manager: 'Activities Manager',
  maintenance_operative: 'Maintenance Operative',
  operations_supervisor: 'Operations Supervisor',
  admin: 'Admin',
};
// Admin-level roles can manage the team and alerts. Every role here can do what a duty manager can.
export const ADMIN_ROLES = ['admin', 'maintenance_operative', 'assistant_general_manager', 'operations_supervisor'];
export const isAdminRole = (role) => ADMIN_ROLES.includes(role);
export const isManagerRole = (role) => role in ROLE_LABELS;
export const PRIORITY_LABELS = { low: 'Low', medium: 'Medium', high: 'High', urgent: 'Urgent' };
export const STATUS_LABELS = { open: 'Open', in_progress: 'In Progress', resolved: 'Resolved' };
export const AREA_LABELS = {
  gym_floor: 'Gym Floor', pools: 'Pools', spa: 'Spa', courts: 'Courts',
  changing_rooms: 'Changing Rooms', clubroom: 'Clubroom', plant_room: 'Plant Room', reception: 'Reception', outdoor: 'Outdoor Areas', other: 'Other',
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

const ERRORS = {
  invalid_login: 'Username or password is incorrect.',
  locked: 'Too many attempts. Please wait 5 minutes and try again.',
  not_signed_in: 'Your session has ended. Please sign in again.',
  offline_read: "You're offline and this page hasn't been opened on this device before. It'll load once you're back on signal.",
  offline_write: "You're offline, so this wasn't saved. Try again once you're back on signal.",
  wrong_password: 'Your current password is incorrect.',
  bad_password: 'Passwords must be 8–72 characters long.',
  bad_username: 'Usernames must be 2–30 characters: lowercase letters, numbers, dots, dashes or underscores.',
  username_taken: 'That username is already in use.',
  forbidden: "You don't have permission to do that.",
  cannot_change_self: "You can't take away your own admin access or deactivate yourself.",
  already_set_up: 'The app has already been set up. Please sign in.',
  bad_request: 'Please check the details and try again.',
  key_out: "That key is already out. Sign it back in before lending it again.",
  key_retired: 'That key is marked as not in use.',
  already_returned: 'That key has already been signed back in.',
  bad_due: 'Pick a due-back time in the future (up to 30 days ahead).',
  bad_score: 'The member experience score needs to be a number from 0 to 100.',
  push_not_set_up: "Phone notifications aren't switched on for the club yet.",
  not_found: 'That record no longer exists.',
  too_many_photos: 'That issue already has the maximum of 6 photos.',
};

export function friendlyError(error) {
  const msg = error?.message ?? String(error);
  const code = Object.keys(ERRORS).find((k) => msg.includes(k));
  if (code) return ERRORS[code];
  if (/Failed to fetch|NetworkError/i.test(msg)) return "Can't reach the server. Check your connection.";
  return msg;
}

// Shown wherever people write free text. The app is for maintenance updates and
// need-to-know shift information, not for personal or sensitive records.
export const SENSITIVE_NOTE_SHORT = 'Keep it to maintenance and need-to-know shift information. Don\'t record full names, contact details, medical details or other personal information about members or staff.';
export function sensitiveNotice(extra = '') {
  return `<aside class="data-notice" role="note">
    <span class="data-notice-icon" aria-hidden="true">!</span>
    <div><b>Don't record sensitive information here.</b> This app is for maintenance updates and need-to-know information between shifts.
      First names are fine where they help (a compliment, a member to follow up with), but leave out surnames, contact details, membership numbers, medical details, and anything about safeguarding, complaints against people, or HR matters.
      Report those through the club's proper process (accident and incident forms, safeguarding procedure, or your line manager)
      and, if useful, just note here that it's been reported.${extra}</div>
  </aside>`;
}
