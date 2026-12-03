// Presentational helpers for the mentee portal redesign: inline SVG icons,
// small card headers and empty states. No data access here.
import { esc } from '../../shared/esc.js';

const PATHS = {
  home: '<path d="M3.5 10.5 12 3.5l8.5 7"/><path d="M5.5 9v11h13V9"/><path d="M10 20v-5.5h4V20"/>',
  checkin: '<rect x="5" y="4" width="14" height="17" rx="2.5"/><path d="M9 3.5h6v3H9z"/><path d="m8.75 13 2.25 2.25 4.25-4.5"/>',
  leads: '<circle cx="9" cy="8.5" r="3.25"/><path d="M3 20c.7-3.3 3.1-5.25 6-5.25s5.3 1.95 6 5.25"/><path d="M16.5 5.6a3 3 0 0 1 0 5.8M18 14.9c1.7.8 2.7 2.5 3 5.1"/>',
  sessions: '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/><path d="M8 14h3M13 14h3M8 17h3"/>',
  feedback: '<path d="M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H9l-5 4z"/>',
  help: '<circle cx="12" cy="12" r="8.5"/><path d="M9.6 9.4a2.5 2.5 0 1 1 3.5 2.3c-.7.35-1.1.9-1.1 1.7v.3"/><path d="M12 16.8h.01"/>',
  account: '<circle cx="12" cy="8.5" r="3.75"/><path d="M4.5 20.5c1-3.9 3.9-6 7.5-6s6.5 2.1 7.5 6"/>',
  more: '<circle cx="5.5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="18.5" cy="12" r="1.4"/>',
  star: '<path d="m12 3.5 2.6 5.4 5.9.8-4.3 4.1 1.1 5.9L12 16.9l-5.3 2.8 1.1-5.9-4.3-4.1 5.9-.8z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  phone: '<path d="M5.5 4h3l1.5 4-2 1.3a11 11 0 0 0 6.7 6.7L16 14l4 1.5v3a1.5 1.5 0 0 1-1.6 1.5A16 16 0 0 1 4 5.6 1.5 1.5 0 0 1 5.5 4z"/>',
  mail: '<rect x="3.5" y="5.5" width="17" height="13" rx="2.5"/><path d="m4.5 7.5 7.5 5.5 7.5-5.5"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  flag: '<path d="M5.5 21V4"/><path d="M5.5 4.5h11l-2 4 2 4h-11"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  back: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  spark: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M5.6 18.4l2.8-2.8M15.6 8.4l2.8-2.8"/>',
  trophy: '<path d="M7 4h10v4.5a5 5 0 0 1-10 0z"/><path d="M7 6H4.5a2.5 2.5 0 0 0 2.7 3M17 6h2.5a2.5 2.5 0 0 1-2.7 3"/><path d="M12 13.5V17M8.5 20h7M9.5 17h5v3h-5z"/>',
  target: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r="1"/>',
  chat: '<path d="M20.5 12a8 8 0 0 1-11.6 7.1L4 20.5l1.4-4.6A8 8 0 1 1 20.5 12z"/>',
  signout: '<path d="M14 4.5H6.5A1.5 1.5 0 0 0 5 6v12a1.5 1.5 0 0 0 1.5 1.5H14"/><path d="M10 12h10M16.5 8.5 20 12l-3.5 3.5"/>',
  edit: '<path d="M4 20h4L19.5 8.5a2.1 2.1 0 0 0-3-3L5 17z"/><path d="m14.5 6.5 3 3"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  key: '<circle cx="8" cy="14" r="4"/><path d="m11 11 8.5-8.5M16 6l2.5 2.5M18.5 3.5 21 6"/>',
};

export function icon(name, cls = '') {
  const p = PATHS[name] || '';
  return `<svg class="mp-icon ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${p}</svg>`;
}

export function initials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '•';
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

// Small uppercase eyebrow + title row used at the top of cards.
export function cardHead({ iconName, eyebrow, title, aside = '', tone = '' }) {
  return `
    <div class="mp-card-head">
      <div class="mp-card-head-main">
        ${iconName ? `<span class="mp-icon-tile ${tone}" aria-hidden="true">${icon(iconName)}</span>` : ''}
        <div class="min-w-0">
          ${eyebrow ? `<div class="mp-eyebrow">${esc(eyebrow)}</div>` : ''}
          ${title ? `<h3 class="mp-card-title">${esc(title)}</h3>` : ''}
        </div>
      </div>
      ${aside ? `<div class="mp-card-head-aside">${aside}</div>` : ''}
    </div>`;
}

// Friendly empty state with an icon, a title, a line of copy and an optional action (trusted HTML).
export function emptyState({ iconName = 'spark', title, body = '', action = '' }) {
  return `
    <div class="mp-empty">
      <span class="mp-empty-icon" aria-hidden="true">${icon(iconName)}</span>
      <div class="mp-empty-title">${esc(title)}</div>
      ${body ? `<p class="mp-empty-body">${esc(body)}</p>` : ''}
      ${action ? `<div class="mp-empty-action">${action}</div>` : ''}
    </div>`;
}
