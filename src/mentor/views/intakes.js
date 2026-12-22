// Mentor/admin "Intakes" view: submissions from the public agent intake form
// (/intake/), with status filters, a Copy intake link button, and
// Convert to mentee / link to existing mentee. Migration 0011.
import { esc } from '../../shared/esc.js';
import { formatDateTime } from '../../shared/format.js';
import {
  INTAKE_PATH, INTAKE_STATUSES, INTAKE_STATUS_CLASS, intakeStatusLabel, onboardingAnswersHtml,
} from '../../shared/onboarding.js';
import { state, isAdmin, isMyMentee } from '../state.js';
import { dom, setHeader, emptyState } from './common.js';
import { modalShell } from './forms.js';

export const INTAKE_URL = `https://mentorship.andresaviles.com${INTAKE_PATH}`;

// View-local UI state (survives re-renders).
export const intakeUi = { filter: 'new', openId: null };

export function newIntakeCount() {
  return (state.intakes || []).filter(i => i.status === 'new').length;
}

function statusPill(status) {
  return `<span class="text-xs px-2.5 py-1 rounded-full ${INTAKE_STATUS_CLASS[status] || 'bg-gray-100'}">${esc(intakeStatusLabel(status))}</span>`;
}

function menteeName(id) {
  const m = (state.mentees || []).find(x => x.id === id);
  return m ? m.fullName : null;
}

export function matchingMentees(intake) {
  const email = String(intake.email || '').trim().toLowerCase();
  if (!email) return [];
  return (state.mentees || []).filter(m => String(m.email || '').trim().toLowerCase() === email);
}

function intakeCard(i) {
  const open = intakeUi.openId === i.id;
  const id = esc(i.id);
  const converted = i.status === 'converted' && i.mentee_id;
  const name = converted ? menteeName(i.mentee_id) : null;
  const matches = converted ? [] : matchingMentees(i);
  return `
    <div class="card p-5" data-intake-id="${id}">
      <div class="flex flex-wrap items-start justify-between gap-2">
        <div class="min-w-0">
          <div class="font-medium break-words">${esc(i.full_name)}</div>
          <div class="text-sm text-navy-700/60 break-all">${esc(i.email)}${i.phone ? ` · ${esc(i.phone)}` : ''}</div>
          <div class="text-xs text-navy-700/50 mt-1">Submitted ${esc(formatDateTime(i.created_at))}</div>
        </div>
        ${statusPill(i.status)}
      </div>
      ${open ? `<div class="mt-4 pt-4 border-t">${onboardingAnswersHtml(i)}</div>` : ''}
      <div class="mt-4 flex flex-wrap gap-2">
        <button type="button" data-action="intake-toggle" data-id="${id}" class="text-sm px-3 py-2 rounded-lg border max-md:min-h-[44px]" aria-expanded="${open}">${open ? 'Hide answers' : 'View answers'}</button>
        ${converted
          ? (name ? `<button type="button" data-action="open-mentee" data-mentee-id="${esc(i.mentee_id)}" class="text-sm px-3 py-2 rounded-lg border max-md:min-h-[44px]">Open mentee: ${esc(name)}</button>` : '')
          : `<button type="button" data-action="intake-convert" data-id="${id}" class="text-sm px-3 py-2 rounded-lg btn-primary max-md:min-h-[44px]">Convert to Mentee</button>
             <button type="button" data-action="intake-link" data-id="${id}" class="text-sm px-3 py-2 rounded-lg border max-md:min-h-[44px]">Link to existing mentee</button>`}
        ${i.status === 'new' ? `<button type="button" data-action="intake-status" data-id="${id}" data-status="reviewed" class="text-sm px-3 py-2 rounded-lg border max-md:min-h-[44px]">Mark reviewed</button>` : ''}
        ${i.status !== 'archived' && !converted ? `<button type="button" data-action="intake-status" data-id="${id}" data-status="archived" class="text-sm px-3 py-2 rounded-lg border max-md:min-h-[44px]">Archive</button>` : ''}
        ${i.status === 'archived' ? `<button type="button" data-action="intake-status" data-id="${id}" data-status="new" class="text-sm px-3 py-2 rounded-lg border max-md:min-h-[44px]">Restore</button>` : ''}
      </div>
      ${matches.length && !converted ? `<div class="text-xs text-amber-800 mt-2">A mentee with this email already exists: ${matches.map(m => esc(m.fullName)).join(', ')}. Use “Link to existing mentee” instead of creating a duplicate.</div>` : ''}
    </div>`;
}

export function renderIntakes() {
  setHeader('Intakes', 'Agents who filled out the public intake form');
  const linkBar = `
    <div class="card p-4 flex flex-wrap items-center gap-3">
      <div class="min-w-0 flex-1">
        <div class="text-xs uppercase tracking-wide text-navy-700/50">Shareable intake link</div>
        <div class="text-sm break-all"><a href="${esc(INTAKE_URL)}" target="_blank" rel="noopener noreferrer" class="underline">${esc(INTAKE_URL)}</a></div>
      </div>
      <button type="button" data-action="copy-intake-link" class="text-sm px-4 py-2 rounded-lg btn-primary max-md:min-h-[44px]">Copy intake link</button>
    </div>`;

  if (!state.intakesAvailable) {
    dom.app.innerHTML = `<div class="space-y-4 max-w-4xl">${linkBar}
      <div class="card p-6">${emptyState({ icon: '📝', title: 'Intakes aren’t switched on yet', body: 'Run migration 0011_agent_onboarding.sql in Supabase to start collecting intake forms.' })}</div></div>`;
    return;
  }

  const all = state.intakes || [];
  const filter = intakeUi.filter;
  const rows = filter === 'all' ? all : all.filter(i => i.status === filter);
  const tabs = [['all', 'All'], ...INTAKE_STATUSES].map(([v, l]) => {
    const n = v === 'all' ? all.length : all.filter(i => i.status === v).length;
    const on = filter === v;
    return `<button type="button" data-action="intake-filter" data-filter="${v}" aria-pressed="${on}"
      class="text-sm px-3 py-2 rounded-full border max-md:min-h-[44px] ${on ? 'bg-navy-900 text-white border-navy-900' : 'bg-white'}">${esc(l)} <span class="opacity-70">${n}</span></button>`;
  }).join('');

  dom.app.innerHTML = `
    <div class="space-y-4 max-w-4xl">
      ${linkBar}
      <div class="flex flex-wrap gap-2" role="group" aria-label="Filter intakes by status">${tabs}</div>
      ${rows.length ? rows.map(intakeCard).join('') : `<div class="card p-6">${emptyState({ icon: '📝', title: filter === 'new' ? 'No new intakes' : 'No intakes here', body: 'Send the intake link to an agent and their answers will show up here.' })}</div>`}
    </div>`;
}

// Link-to-existing-mentee modal.
export function openLinkIntakeModal(intakeId) {
  const intake = (state.intakes || []).find(i => i.id === intakeId);
  if (!intake) return;
  const manageable = (state.mentees || []).filter(m => isAdmin() || isMyMentee(m.id));
  const matches = new Set(matchingMentees(intake).map(m => m.id));
  const sorted = [...manageable].sort((a, b) => (matches.has(b.id) - matches.has(a.id)) || String(a.fullName).localeCompare(String(b.fullName)));
  document.getElementById('modal-root').innerHTML = modalShell(`
    <h3 class="font-display text-xl mb-2">Link intake to a mentee</h3>
    <p class="text-sm text-navy-700/70 mb-4">${esc(intake.full_name)}’s answers will be added to the mentee’s Onboarding & Goals card (unless they already have one).</p>
    <form id="link-intake-form" class="space-y-3" data-intake-id="${esc(intake.id)}">
      <label class="block"><span class="block text-sm mb-1">Mentee</span>
        <select name="menteeId" required class="w-full border border-navy-200 rounded-lg px-3 py-2 max-md:min-h-[44px] max-md:text-base">
          <option value="">Choose a mentee…</option>
          ${sorted.map(m => `<option value="${esc(m.id)}">${esc(m.fullName)}${m.email ? ` (${esc(m.email)})` : ''}${matches.has(m.id) ? ' · same email' : ''}</option>`).join('')}
        </select></label>
      <div data-form-error class="hidden text-sm text-red-700" role="alert"></div>
      <div class="sheet-actions flex gap-2 pt-2 max-md:flex-row-reverse">
        <button type="submit" class="btn-primary px-6 py-2 rounded-lg max-md:min-h-[44px] max-md:flex-1">Link</button>
        <button type="button" data-action="close-modal" class="px-6 py-2 rounded-lg border max-md:min-h-[44px] max-md:flex-1">Cancel</button>
      </div>
    </form>`);
}

// "Onboarding & Goals" card on the mentee detail page.
export function renderOnboardingCard(menteeId) {
  if (!state.intakesAvailable && !state.onboardingAvailable) return '';
  const o = (state.onboarding || []).find(x => x.mentee_id === menteeId);
  const intake = (state.intakes || []).find(i => i.mentee_id === menteeId);
  let source = '';
  if (o) {
    source = o.source === 'intake' ? 'From the public intake form' : 'From the mentee portal onboarding';
    if (o.source === 'intake' && o.completed_at) source += ' · reviewed by the mentee in the portal';
  }
  return `
    <div class="card p-6">
      <h3 class="font-medium mb-1">Onboarding & Goals</h3>
      ${o ? `<div class="text-xs text-navy-700/50 mb-3">${esc(source)}${o.updated_at ? ` · updated ${esc(formatDateTime(o.updated_at))}` : ''}</div>
        ${onboardingAnswersHtml(o)}`
        : `<div class="text-sm text-navy-700/50">No onboarding answers yet.${intake ? ' An intake form is linked to this mentee.' : ' They’ll appear after the mentee completes onboarding in the portal, or when an intake form is converted or linked.'}</div>`}
    </div>`;
}
