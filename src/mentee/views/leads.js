// Mentee lead tracker screens. Every database / user value goes through esc().
// Routes (hash): #leads, #leads/new, #leads/<id>, #leads/<id>/edit, #log[/<leadId>]
import { esc } from '../../shared/esc.js';
import { formatDate } from '../../shared/format.js';
import {
  LEAD_TYPES, LEAD_STATUSES, INTERACTION_KINDS, QUICK_FOLLOW_UPS, CLOSED_STATUSES,
  leadTypeLabel, leadStatusLabel, interactionKindLabel,
  followUpState, filterLeads, sortLeads, dueLeads, timelineFor, addDays,
} from '../../shared/leads.js';
import { m } from '../data.js';

const INPUT = 'w-full border border-navy-200 rounded-xl px-4 py-3 text-base bg-white';
const CARD = 'card p-5';

// List filters survive re-renders (module state; reset on page reload).
export const leadFilters = { type: '', status: '', due: '' };

const STATUS_CLASS = {
  new: 'bg-navy-100 text-navy-800',
  contacted: 'bg-sky-100 text-sky-800',
  nurturing: 'bg-amber-100 text-amber-800',
  appointment_set: 'bg-gold-100 text-gold-800',
  under_contract: 'bg-emerald-100 text-emerald-800',
  closed: 'bg-emerald-600 text-white',
  lost: 'bg-gray-100 text-gray-600',
};

const opts = (pairs, selected) => pairs
  .map(([v, l]) => `<option value="${esc(v)}" ${v === selected ? 'selected' : ''}>${esc(l)}</option>`).join('');

function statusBadge(status) {
  return `<span class="text-xs px-2 py-0.5 rounded-full ${STATUS_CLASS[status] || 'bg-gray-100'}">${esc(leadStatusLabel(status))}</span>`;
}

// "Overdue · Mar 3", "Due today", "Follow up Mar 9"
export function followUpBadge(lead, today) {
  const s = followUpState(lead, today);
  if (s === 'overdue') return `<span class="text-xs px-2 py-0.5 rounded-full bg-red-100 text-red-800 font-medium">Overdue · ${esc(formatDate(lead.next_follow_up_on))}</span>`;
  if (s === 'today') return '<span class="text-xs px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 font-medium">Due today</span>';
  if (s === 'upcoming') return `<span class="text-xs text-navy-700/60">Follow up ${esc(formatDate(lead.next_follow_up_on))}</span>`;
  return '';
}

function dueClass(lead, today) {
  const s = followUpState(lead, today);
  return s === 'overdue' ? 'border-l-4 border-red-500' : s === 'today' ? 'border-l-4 border-amber-400' : '';
}

function quickButtons(target, today) {
  return `
    <div class="flex flex-wrap gap-2 mt-2">
      ${QUICK_FOLLOW_UPS.map(([l, days]) => `<button type="button" data-action="quick-date" data-target="${esc(target)}" data-date="${esc(addDays(today, days))}" class="text-sm px-3 py-2 rounded-xl border border-navy-200 bg-white">${esc(l)}</button>`).join('')}
      <button type="button" data-action="quick-date" data-target="${esc(target)}" data-date="" class="text-sm px-3 py-2 rounded-xl text-navy-700/60">Clear</button>
    </div>`;
}

function unavailable() {
  return `<div class="${CARD} text-sm text-navy-700/60">The lead tracker isn’t switched on yet. Check back soon.</div>`;
}

// ---------------------------------------------------------------------------
// Home card: follow-ups due today (and overdue)
// ---------------------------------------------------------------------------
export function followUpsCard(today) {
  if (!m.leadsAvailable) return '';
  const due = dueLeads(m.leads, today);
  const overdue = due.filter(l => followUpState(l, today) === 'overdue').length;
  const shown = due.slice(0, 5);
  return `
    <div class="${CARD}" data-followups-card>
      <div class="flex items-baseline justify-between gap-2">
        <h3 class="font-medium">Follow-ups due today</h3>
        <a href="#leads" class="text-sm underline">All leads</a>
      </div>
      ${due.length ? `
        ${overdue ? `<div class="text-xs text-red-700 mt-1">${esc(overdue)} overdue</div>` : ''}
        <ul class="divide-y divide-navy-50 mt-2">
          ${shown.map(l => `
            <li class="flex items-center justify-between gap-3 py-2 ${followUpState(l, today) === 'overdue' ? 'text-red-800' : ''}">
              <a href="#leads/${esc(l.id)}" class="min-w-0"><div class="font-medium truncate">${esc(l.name)}</div><div class="text-xs text-navy-700/60">${esc(leadTypeLabel(l.lead_type))} · ${followUpState(l, today) === 'overdue' ? `overdue since ${esc(formatDate(l.next_follow_up_on))}` : 'due today'}</div></a>
              <a href="#log/${esc(l.id)}" class="shrink-0 text-sm px-3 py-2 rounded-xl bg-navy-900 text-white">Log</a>
            </li>`).join('')}
        </ul>
        ${due.length > shown.length ? `<a href="#leads" class="block text-xs text-navy-700/60 mt-1">+ ${esc(due.length - shown.length)} more</a>` : ''}`
        : `<div class="text-sm text-navy-700/60 mt-1">${m.leads.length ? 'Nothing due. Nice work.' : 'Track your leads and get a reminder when it’s time to follow up.'}</div>
           ${m.leads.length ? '' : '<a href="#leads/new" class="inline-block mt-3 text-sm px-4 py-2 rounded-xl border border-navy-200">Add your first lead</a>'}`}
    </div>`;
}

// ---------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------
export function leadsScreen(today) {
  if (!m.leadsAvailable) return `<div class="space-y-4"><h2 class="font-display text-2xl">Leads</h2>${unavailable()}</div>`;
  const list = sortLeads(filterLeads(m.leads, leadFilters, today), today);
  const dueCount = dueLeads(m.leads, today).length;
  return `
    <div class="space-y-4">
      <div class="flex items-center justify-between gap-3">
        <h2 class="font-display text-2xl">Leads</h2>
        <a href="#leads/new" class="text-sm px-4 py-2 rounded-xl btn-primary">+ Add lead</a>
      </div>
      <a href="#log" class="block w-full text-center py-3 rounded-2xl border border-navy-200 bg-white">Log a call, text or meeting</a>
      <div class="grid grid-cols-3 gap-2" role="group" aria-label="Filter leads">
        <select data-input-action="lead-filter" data-filter="type" aria-label="Type" class="border border-navy-200 rounded-xl px-2 py-2 text-sm bg-white">
          <option value="">All types</option>${opts(LEAD_TYPES, leadFilters.type)}
        </select>
        <select data-input-action="lead-filter" data-filter="status" aria-label="Status" class="border border-navy-200 rounded-xl px-2 py-2 text-sm bg-white">
          <option value="" ${leadFilters.status === '' ? 'selected' : ''}>Open</option>
          <option value="all" ${leadFilters.status === 'all' ? 'selected' : ''}>All statuses</option>
          ${opts(LEAD_STATUSES, leadFilters.status)}
        </select>
        <select data-input-action="lead-filter" data-filter="due" aria-label="Follow-up" class="border border-navy-200 rounded-xl px-2 py-2 text-sm bg-white">
          <option value="">Any follow-up</option>
          <option value="due" ${leadFilters.due === 'due' ? 'selected' : ''}>Due now (${esc(dueCount)})</option>
        </select>
      </div>
      ${list.length ? list.map(l => `
        <a href="#leads/${esc(l.id)}" class="block ${CARD} ${dueClass(l, today)}" data-lead-row="${esc(followUpState(l, today) || 'none')}">
          <div class="flex items-start justify-between gap-2">
            <div class="min-w-0">
              <div class="font-medium truncate">${esc(l.name)}</div>
              <div class="text-xs text-navy-700/60">${esc(leadTypeLabel(l.lead_type))}${l.source ? ` · ${esc(l.source)}` : ''}</div>
            </div>
            ${statusBadge(l.status)}
          </div>
          <div class="flex flex-wrap items-center gap-2 mt-2">
            ${followUpBadge(l, today)}
            ${l.last_contacted_at ? `<span class="text-xs text-navy-700/50">Last contact ${esc(formatDate(l.last_contacted_at))}</span>` : '<span class="text-xs text-navy-700/50">Not contacted yet</span>'}
          </div>
        </a>`).join('')
        : `<div class="${CARD} text-sm text-navy-700/60">${m.leads.length ? 'No leads match these filters.' : 'No leads yet. Add the people you’re working with to keep follow-ups on track.'}</div>`}
    </div>`;
}

// ---------------------------------------------------------------------------
// Detail + timeline
// ---------------------------------------------------------------------------
export function leadDetailScreen(id, today) {
  if (!m.leadsAvailable) return unavailable();
  const l = m.leads.find(x => x.id === id);
  if (!l) return `<div class="${CARD} text-sm">Lead not found. <a href="#leads" class="underline">Back to leads</a></div>`;
  const timeline = timelineFor(m.interactions, l.id);
  const tel = l.phone ? String(l.phone).replace(/[^0-9+]/g, '') : '';
  return `
    <div class="space-y-4">
      <a href="#leads" class="text-sm underline">← Leads</a>
      <div class="${CARD} ${dueClass(l, today)}">
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <h2 class="font-display text-2xl break-words">${esc(l.name)}</h2>
            <div class="text-sm text-navy-700/60">${esc(leadTypeLabel(l.lead_type))}</div>
          </div>
          ${statusBadge(l.status)}
        </div>
        <div class="flex flex-wrap items-center gap-2 mt-3">${followUpBadge(l, today)}</div>
        <div class="text-sm mt-3 space-y-1.5">
          ${l.phone ? `<div><span class="text-navy-700/50">Phone:</span> <a class="underline" href="tel:${esc(tel)}">${esc(l.phone)}</a></div>` : ''}
          ${l.email ? `<div class="break-all"><span class="text-navy-700/50">Email:</span> <a class="underline" href="mailto:${esc(l.email)}">${esc(l.email)}</a></div>` : ''}
          ${l.source ? `<div><span class="text-navy-700/50">Source:</span> ${esc(l.source)}</div>` : ''}
          <div><span class="text-navy-700/50">Last contact:</span> ${esc(l.last_contacted_at ? formatDate(l.last_contacted_at) : '—')}</div>
          <div><span class="text-navy-700/50">Next follow-up:</span> ${esc(l.next_follow_up_on ? formatDate(l.next_follow_up_on) : '—')}</div>
          ${l.notes ? `<div class="whitespace-pre-wrap break-words pt-1">${esc(l.notes)}</div>` : ''}
        </div>
        <div class="grid grid-cols-2 gap-2 mt-4">
          <a href="#log/${esc(l.id)}" class="text-center py-3 rounded-xl btn-primary">Log interaction</a>
          <a href="#leads/${esc(l.id)}/edit" class="text-center py-3 rounded-xl border border-navy-200 bg-white">Edit</a>
        </div>
      </div>
      <h3 class="font-medium pt-2">Activity</h3>
      ${timeline.length ? `<ol class="space-y-3">${timeline.map(i => `
        <li class="${CARD}">
          <div class="flex items-center justify-between gap-2">
            <div class="font-medium">${esc(interactionKindLabel(i.kind))} · ${esc(formatDate(i.occurred_on))}</div>
            <button type="button" data-action="delete-interaction" data-id="${esc(i.id)}" data-lead-id="${esc(l.id)}" class="text-xs text-navy-700/50 underline">Delete</button>
          </div>
          ${i.note ? `<div class="text-sm mt-1 whitespace-pre-wrap break-words">${esc(i.note)}</div>` : ''}
          ${i.follow_up_on ? `<div class="text-xs text-navy-700/60 mt-1">Follow-up set for ${esc(formatDate(i.follow_up_on))}</div>` : ''}
        </li>`).join('')}</ol>`
        : `<div class="text-sm text-navy-700/60">No activity logged yet.</div>`}
    </div>`;
}

// ---------------------------------------------------------------------------
// Add / edit lead
// ---------------------------------------------------------------------------
export function leadFormScreen(id, today) {
  if (!m.leadsAvailable) return unavailable();
  const l = id ? m.leads.find(x => x.id === id) : null;
  if (id && !l) return `<div class="${CARD} text-sm">Lead not found. <a href="#leads" class="underline">Back to leads</a></div>`;
  const s = l || { status: 'new', lead_type: '' };
  return `
    <div class="space-y-4">
      <a href="${l ? `#leads/${esc(l.id)}` : '#leads'}" class="text-sm underline">← ${l ? 'Back' : 'Leads'}</a>
      <h2 class="font-display text-2xl">${l ? 'Edit lead' : 'Add a lead'}</h2>
      <form id="lead-form" class="space-y-4" data-id="${esc(l ? l.id : '')}" novalidate>
        <div data-form-error class="hidden text-sm p-3 rounded-xl bg-red-50 text-red-800" role="alert"></div>
        <div class="${CARD} space-y-3">
          <label class="block"><span class="block text-sm mb-1 font-medium">Name *</span>
            <input name="name" required maxlength="200" autocomplete="off" value="${esc(s.name || '')}" class="${INPUT}"></label>
          <div>
            <span class="block text-sm mb-1 font-medium">Type *</span>
            <div class="grid grid-cols-2 gap-2">
              ${LEAD_TYPES.map(([v, lab]) => `
                <label class="cursor-pointer"><input type="radio" name="lead_type" value="${esc(v)}" class="sr-only peer" ${s.lead_type === v ? 'checked' : ''} required>
                  <div class="text-center text-sm py-2.5 rounded-xl border border-navy-200 peer-checked:bg-navy-900 peer-checked:text-white">${esc(lab)}</div></label>`).join('')}
            </div>
          </div>
          <label class="block"><span class="block text-sm mb-1 font-medium">Status</span>
            <select name="status" class="${INPUT}">${opts(LEAD_STATUSES, s.status)}</select></label>
        </div>
        <div class="${CARD} space-y-3">
          <label class="block"><span class="block text-sm mb-1">Phone</span>
            <input name="phone" type="tel" maxlength="40" autocomplete="off" value="${esc(s.phone || '')}" class="${INPUT}"></label>
          <label class="block"><span class="block text-sm mb-1">Email</span>
            <input name="email" type="email" maxlength="320" autocomplete="off" autocapitalize="none" value="${esc(s.email || '')}" class="${INPUT}"></label>
          <label class="block"><span class="block text-sm mb-1">Source</span>
            <input name="source" maxlength="200" placeholder="Open house, referral, Zillow…" value="${esc(s.source || '')}" class="${INPUT}"></label>
          <label class="block"><span class="block text-sm mb-1">Notes</span>
            <textarea name="notes" rows="3" maxlength="5000" class="${INPUT}">${esc(s.notes || '')}</textarea></label>
        </div>
        <div class="${CARD} space-y-3">
          <label class="block"><span class="block text-sm mb-1 font-medium">Next follow-up</span>
            <input id="lead-next-follow-up" name="next_follow_up_on" type="date" value="${esc(s.next_follow_up_on || '')}" class="${INPUT}"></label>
          ${quickButtons('lead-next-follow-up', today)}
          <label class="block"><span class="block text-sm mb-1">Last contacted</span>
            <input name="last_contacted_at" type="date" max="${esc(today)}" value="${esc(s.last_contacted_at || '')}" class="${INPUT}"></label>
          <p class="text-xs text-navy-700/50">Logging an interaction updates these automatically.</p>
        </div>
        <button type="submit" class="w-full btn-primary py-4 rounded-2xl text-base">${l ? 'Save changes' : 'Add lead'}</button>
      </form>
      ${l ? `<button type="button" data-action="delete-lead" data-id="${esc(l.id)}" class="w-full py-3 rounded-xl border border-red-200 text-red-700 bg-white">Delete lead</button>` : ''}
    </div>`;
}

// ---------------------------------------------------------------------------
// Log an interaction (structured: lead picker, date, kind, note, follow-up)
// ---------------------------------------------------------------------------
export function logInteractionScreen(leadId, today) {
  if (!m.leadsAvailable) return unavailable();
  if (!m.leads.length) {
    return `<div class="space-y-4"><h2 class="font-display text-2xl">Log interaction</h2>
      <div class="${CARD} text-sm">Add a lead first. <a href="#leads/new" class="underline">Add a lead</a></div></div>`;
  }
  // Open leads first (alphabetical), then closed/lost.
  const pick = [...m.leads].sort((a, b) =>
    (CLOSED_STATUSES.has(a.status) - CLOSED_STATUSES.has(b.status)) || a.name.localeCompare(b.name));
  const selected = m.leads.some(l => l.id === leadId) ? leadId : '';
  return `
    <div class="space-y-4">
      <a href="${selected ? `#leads/${esc(selected)}` : '#leads'}" class="text-sm underline">← Back</a>
      <h2 class="font-display text-2xl">Log interaction</h2>
      <form id="interaction-form" class="space-y-4" novalidate>
        <div data-form-error class="hidden text-sm p-3 rounded-xl bg-red-50 text-red-800" role="alert"></div>
        <div class="${CARD} space-y-3">
          <label class="block"><span class="block text-sm mb-1 font-medium">Lead *</span>
            <select name="lead_id" required class="${INPUT}">
              <option value="">Choose a lead…</option>
              ${pick.map(l => `<option value="${esc(l.id)}" ${l.id === selected ? 'selected' : ''}>${esc(l.name)} · ${esc(leadTypeLabel(l.lead_type))}${CLOSED_STATUSES.has(l.status) ? ` (${esc(leadStatusLabel(l.status))})` : ''}</option>`).join('')}
            </select></label>
          <div>
            <span class="block text-sm mb-1 font-medium">How</span>
            <div class="grid grid-cols-3 gap-2">
              ${INTERACTION_KINDS.map(([v, lab], i) => `
                <label class="cursor-pointer"><input type="radio" name="kind" value="${esc(v)}" class="sr-only peer" ${i === 0 ? 'checked' : ''}>
                  <div class="text-center text-sm py-2.5 rounded-xl border border-navy-200 peer-checked:bg-navy-900 peer-checked:text-white">${esc(lab)}</div></label>`).join('')}
            </div>
          </div>
          <label class="block"><span class="block text-sm mb-1 font-medium">Date</span>
            <input name="occurred_on" type="date" required max="${esc(today)}" value="${esc(today)}" class="${INPUT}"></label>
          <label class="block"><span class="block text-sm mb-1 font-medium">Note</span>
            <textarea name="note" rows="3" maxlength="5000" placeholder="What did you talk about?" class="${INPUT}"></textarea></label>
        </div>
        <div class="${CARD} space-y-2">
          <label class="block"><span class="block text-sm mb-1 font-medium">Next follow-up (optional)</span>
            <input id="interaction-follow-up" name="follow_up_on" type="date" min="${esc(today)}" class="${INPUT}"></label>
          ${quickButtons('interaction-follow-up', today)}
          <p class="text-xs text-navy-700/50">You’ll get an email reminder the morning it’s due.</p>
        </div>
        <button type="submit" class="w-full btn-primary py-4 rounded-2xl text-base">Save</button>
      </form>
    </div>`;
}
