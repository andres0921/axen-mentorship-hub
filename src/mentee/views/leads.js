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
import { icon, initials, emptyState } from './ui.js';

const INPUT = 'w-full border border-navy-200 rounded-xl px-4 py-3 text-base bg-white';
const CARD = 'card p-5';

function pageHead(title, { eyebrow = '', sub = '', actions = '', back = '' } = {}) {
  return `
    <header class="mp-page-head">
      ${back ? `<a href="${esc(back.href)}" class="mp-back">${icon('back')}<span>${esc(back.label)}</span></a>` : ''}
      <div class="mp-page-head-row">
        <div class="min-w-0">
          ${eyebrow ? `<div class="mp-eyebrow">${esc(eyebrow)}</div>` : ''}
          <h2 class="mp-page-title">${title}</h2>
          ${sub ? `<p class="mp-page-sub">${sub}</p>` : ''}
        </div>
        ${actions ? `<div class="mp-page-actions">${actions}</div>` : ''}
      </div>
    </header>`;
}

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
    <section class="${CARD} mp-followups" data-followups-card aria-labelledby="followups-title">
      <div class="mp-card-head">
        <div class="mp-card-head-main">
          <span class="mp-icon-tile ${overdue ? 'mp-tone-red' : 'mp-tone-gold'}" aria-hidden="true">${icon('clock')}</span>
          <div class="min-w-0">
            <h3 id="followups-title" class="mp-card-title">Follow-ups due today</h3>
            ${overdue ? `<div class="text-xs text-red-700 font-medium mt-0.5">${esc(overdue)} overdue</div>` : ''}
          </div>
        </div>
        <div class="mp-card-head-aside"><a href="#leads" class="mp-text-link">All leads ${icon('chevron')}</a></div>
      </div>
      ${due.length ? `
        <ul class="mp-followup-list">
          ${shown.map(l => {
            const od = followUpState(l, today) === 'overdue';
            return `
            <li class="mp-followup-item ${od ? 'is-overdue' : ''}">
              <span class="mp-avatar mp-avatar-lead" aria-hidden="true">${esc(initials(l.name))}</span>
              <a href="#leads/${esc(l.id)}" class="min-w-0 flex-1"><div class="font-medium truncate">${esc(l.name)}</div><div class="text-xs ${od ? 'text-red-700' : 'text-navy-500'}">${esc(leadTypeLabel(l.lead_type))} · ${od ? `overdue since ${esc(formatDate(l.next_follow_up_on))}` : 'due today'}</div></a>
              <a href="#log/${esc(l.id)}" class="mp-log-btn" aria-label="Log an interaction with ${esc(l.name)}">${icon('plus')}<span>Log</span></a>
            </li>`;
          }).join('')}
        </ul>
        ${due.length > shown.length ? `<a href="#leads" class="block text-xs text-navy-500 mt-2">+ ${esc(due.length - shown.length)} more</a>` : ''}`
        : `${m.leads.length
            ? emptyState({ iconName: 'check', title: 'Nothing due. Nice work.', body: 'You’re on top of your follow-ups.' })
            : emptyState({ iconName: 'leads', title: 'No leads yet', body: 'Track your leads and get a reminder when it’s time to follow up.', action: '<a href="#leads/new" class="mp-btn mp-btn-ghost">Add your first lead</a>' })}`}
    </section>`;
}

// ---------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------
export function leadsScreen(today) {
  if (!m.leadsAvailable) return `<div class="space-y-4">${pageHead('Leads')}${unavailable()}</div>`;
  const list = sortLeads(filterLeads(m.leads, leadFilters, today), today);
  const due = dueLeads(m.leads, today);
  const dueCount = due.length;
  const overdueCount = due.filter(l => followUpState(l, today) === 'overdue').length;
  const openCount = m.leads.filter(l => !CLOSED_STATUSES.has(l.status)).length;
  return `
    <div class="mp-leads space-y-4">
      ${pageHead('Leads', {
        sub: 'Everyone you’re working with, and when to follow up.',
        actions: `
          <a href="#log" class="mp-btn mp-btn-ghost">${icon('chat')}<span>Log interaction</span></a>
          <a href="#leads/new" class="mp-btn mp-btn-gold">${icon('plus')}<span>Add lead</span></a>`,
      })}
      ${m.leads.length ? `
      <div class="mp-stat-row" role="group" aria-label="Lead summary">
        <div class="mp-stat"><span class="mp-stat-num">${esc(openCount)}</span><span class="mp-stat-label">Open leads</span></div>
        <div class="mp-stat ${dueCount ? 'is-due' : ''}"><span class="mp-stat-num">${esc(dueCount)}</span><span class="mp-stat-label">Follow-ups due</span></div>
        <div class="mp-stat ${overdueCount ? 'is-overdue' : ''}"><span class="mp-stat-num">${esc(overdueCount)}</span><span class="mp-stat-label">Overdue</span></div>
      </div>` : ''}
      <div class="mp-filter-row" role="group" aria-label="Filter leads">
        <label class="mp-filter"><span class="mp-filter-label">Type</span>
          <select data-input-action="lead-filter" data-filter="type" aria-label="Type" class="mp-select">
            <option value="">All types</option>${opts(LEAD_TYPES, leadFilters.type)}
          </select></label>
        <label class="mp-filter"><span class="mp-filter-label">Status</span>
          <select data-input-action="lead-filter" data-filter="status" aria-label="Status" class="mp-select">
            <option value="" ${leadFilters.status === '' ? 'selected' : ''}>Open</option>
            <option value="all" ${leadFilters.status === 'all' ? 'selected' : ''}>All statuses</option>
            ${opts(LEAD_STATUSES, leadFilters.status)}
          </select></label>
        <label class="mp-filter"><span class="mp-filter-label">Follow-up</span>
          <select data-input-action="lead-filter" data-filter="due" aria-label="Follow-up" class="mp-select">
            <option value="">Any follow-up</option>
            <option value="due" ${leadFilters.due === 'due' ? 'selected' : ''}>Due now (${esc(dueCount)})</option>
          </select></label>
      </div>
      ${list.length ? `<div class="mp-lead-grid">${list.map(l => `
        <a href="#leads/${esc(l.id)}" class="card mp-lead-card ${dueClass(l, today)}" data-lead-row="${esc(followUpState(l, today) || 'none')}">
          <span class="mp-avatar mp-avatar-lead" aria-hidden="true">${esc(initials(l.name))}</span>
          <div class="mp-lead-body min-w-0">
            <div class="mp-lead-top">
              <div class="font-semibold mp-lead-name">${esc(l.name)}</div>
              ${statusBadge(l.status)}
            </div>
            <div class="text-xs text-navy-500">${esc(leadTypeLabel(l.lead_type))}${l.source ? ` · ${esc(l.source)}` : ''}</div>
            <div class="mp-lead-meta">
              ${followUpBadge(l, today)}
              ${l.last_contacted_at ? `<span class="text-xs text-navy-500">Last contact ${esc(formatDate(l.last_contacted_at))}</span>` : '<span class="text-xs text-navy-500">Not contacted yet</span>'}
            </div>
          </div>
          <span class="mp-chevron hidden sm:inline-flex" aria-hidden="true">${icon('chevron')}</span>
        </a>`).join('')}</div>`
        : `<div class="${CARD}">${m.leads.length
            ? emptyState({ iconName: 'leads', title: 'No leads match these filters', body: 'Try a different type, status or follow-up filter.' })
            : emptyState({ iconName: 'leads', title: 'No leads yet', body: 'Add the people you’re working with to keep follow-ups on track.', action: `<a href="#leads/new" class="mp-btn mp-btn-gold">${icon('plus')}<span>Add your first lead</span></a>` })}</div>`}
    </div>`;
}

// ---------------------------------------------------------------------------
// Detail + timeline
// ---------------------------------------------------------------------------
const KIND_ICON = { call: 'phone', text: 'chat', email: 'mail', in_person: 'leads', other: 'spark' };

export function leadDetailScreen(id, today) {
  if (!m.leadsAvailable) return unavailable();
  const l = m.leads.find(x => x.id === id);
  if (!l) return `<div class="${CARD} text-sm">Lead not found. <a href="#leads" class="underline">Back to leads</a></div>`;
  const timeline = timelineFor(m.interactions, l.id);
  const tel = l.phone ? String(l.phone).replace(/[^0-9+]/g, '') : '';
  return `
    <div class="mp-lead-detail">
      <a href="#leads" class="mp-back">${icon('back')}<span>Leads</span></a>
      <div class="mp-detail-grid">
        <section class="${CARD} mp-detail-card ${dueClass(l, today)}">
          <div class="mp-detail-head">
            <span class="mp-avatar mp-avatar-xl" aria-hidden="true">${esc(initials(l.name))}</span>
            <div class="min-w-0 flex-1">
              <h2 class="mp-page-title break-words">${esc(l.name)}</h2>
              <div class="text-sm text-navy-500">${esc(leadTypeLabel(l.lead_type))}</div>
            </div>
            ${statusBadge(l.status)}
          </div>
          <div class="flex flex-wrap items-center gap-2 mt-3 empty:hidden">${followUpBadge(l, today)}</div>
          <dl class="mp-facts">
            ${l.phone ? `<div class="mp-fact"><dt>${icon('phone')}<span>Phone</span></dt><dd><a class="underline" href="tel:${esc(tel)}">${esc(l.phone)}</a></dd></div>` : ''}
            ${l.email ? `<div class="mp-fact"><dt>${icon('mail')}<span>Email</span></dt><dd class="break-all"><a class="underline" href="mailto:${esc(l.email)}">${esc(l.email)}</a></dd></div>` : ''}
            ${l.source ? `<div class="mp-fact"><dt>${icon('spark')}<span>Source</span></dt><dd>${esc(l.source)}</dd></div>` : ''}
            <div class="mp-fact"><dt>${icon('clock')}<span>Last contact</span></dt><dd>${esc(l.last_contacted_at ? formatDate(l.last_contacted_at) : '—')}</dd></div>
            <div class="mp-fact"><dt>${icon('calendar')}<span>Next follow-up</span></dt><dd>${esc(l.next_follow_up_on ? formatDate(l.next_follow_up_on) : '—')}</dd></div>
          </dl>
          ${l.notes ? `<div class="mp-notes whitespace-pre-wrap break-words">${esc(l.notes)}</div>` : ''}
          <div class="grid grid-cols-2 gap-2 mt-4">
            <a href="#log/${esc(l.id)}" class="mp-btn mp-btn-gold">${icon('plus')}<span>Log<span class="mp-hide-xs"> interaction</span></span></a>
            <a href="#leads/${esc(l.id)}/edit" class="mp-btn mp-btn-ghost">${icon('edit')}<span>Edit</span></a>
          </div>
        </section>
        <section class="mp-detail-activity">
          <h3 class="mp-section-title">Activity</h3>
          ${timeline.length ? `<ol class="mp-timeline">${timeline.map(i => `
            <li class="mp-timeline-item">
              <span class="mp-timeline-icon" aria-hidden="true">${icon(KIND_ICON[i.kind] || 'spark')}</span>
              <div class="card mp-timeline-card">
                <div class="flex items-center justify-between gap-2">
                  <div class="font-medium">${esc(interactionKindLabel(i.kind))} · ${esc(formatDate(i.occurred_on))}</div>
                  <button type="button" data-action="delete-interaction" data-id="${esc(i.id)}" data-lead-id="${esc(l.id)}" class="mp-text-btn">Delete</button>
                </div>
                ${i.note ? `<div class="text-sm mt-1 whitespace-pre-wrap break-words">${esc(i.note)}</div>` : ''}
                ${i.follow_up_on ? `<div class="text-xs text-navy-500 mt-1">Follow-up set for ${esc(formatDate(i.follow_up_on))}</div>` : ''}
              </div>
            </li>`).join('')}</ol>`
            : `<div class="${CARD}">${emptyState({ iconName: 'chat', title: 'No activity logged yet', body: 'Log a call, text or meeting to start this lead’s timeline.', action: `<a href="#log/${esc(l.id)}" class="mp-btn mp-btn-ghost">${icon('plus')}<span>Log interaction</span></a>` })}</div>`}
        </section>
      </div>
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
      ${pageHead(l ? 'Edit lead' : 'Add a lead', { back: { href: l ? `#leads/${esc(l.id)}` : '#leads', label: l ? 'Back' : 'Leads' } })}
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
      ${pageHead('Log interaction', { back: { href: selected ? `#leads/${esc(selected)}` : '#leads', label: 'Back' } })}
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
