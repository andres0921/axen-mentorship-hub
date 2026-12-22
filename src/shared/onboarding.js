// Agent onboarding (migration 0011): option lists, labels, field rendering and
// reading shared by the public intake page (/intake/), the mentee portal
// onboarding, and the mentor/admin Intakes view + "Onboarding & Goals" card.
// Every database-sourced value rendered here goes through esc().
import { esc } from './esc.js';

export const INTAKE_PATH = '/intake/';

export const EXPERIENCE_LEVELS = [
  ['not_licensed', 'Not licensed yet'],
  ['newly_licensed', 'Newly licensed (just passed)'],
  ['under_1_year', 'Licensed under 1 year'],
  ['1_3_years', 'Licensed 1–3 years'],
  ['3_plus_years', 'Licensed 3+ years'],
];
export const LICENSE_STATUSES = [
  ['licensed_active', 'Licensed and active with a brokerage'],
  ['licensed_inactive', 'Licensed but inactive'],
  ['in_progress', 'License in progress (course / exam)'],
  ['not_started', 'Haven’t started the license yet'],
];
export const SYSTEMS = [
  ['lofty_crm', 'Lofty CRM'],
  ['lightspeed_vt', 'LightSpeed VT'],
  ['skyslope', 'SkySlope'],
  ['nexa_lending', 'Nexa Lending'],
  ['none', 'None yet'],
];
export const CONTACT_METHODS = [
  ['text', 'Text message'],
  ['call', 'Phone call'],
  ['email', 'Email'],
  ['any', 'Any of these'],
];
export const MONDAY_MEETING = [
  ['yes', 'Yes, Mondays at 3 PM CT work for me'],
  ['sometimes', 'Sometimes, it depends on the week'],
  ['no', 'No, I need a different time'],
];
export const INTAKE_STATUSES = [
  ['new', 'New'],
  ['reviewed', 'Reviewed'],
  ['converted', 'Converted'],
  ['archived', 'Archived'],
];

const label = (pairs, v) => (pairs.find(p => p[0] === v) || [null, v || ''])[1];
export const experienceLabel = (v) => label(EXPERIENCE_LEVELS, v);
export const licenseLabel = (v) => label(LICENSE_STATUSES, v);
export const systemLabel = (v) => label(SYSTEMS, v);
export const contactLabel = (v) => label(CONTACT_METHODS, v);
export const mondayLabel = (v) => label(MONDAY_MEETING, v);
export const intakeStatusLabel = (v) => label(INTAKE_STATUSES, v);

export const INTAKE_STATUS_CLASS = {
  new: 'bg-gold-100 text-gold-800',
  reviewed: 'bg-navy-100 text-navy-800',
  converted: 'bg-emerald-100 text-emerald-800',
  archived: 'bg-gray-100 text-gray-600',
};

export function systemsText(row) {
  const list = Array.isArray(row && row.systems) ? row.systems.map(systemLabel) : [];
  if (row && row.systems_other) list.push(row.systems_other);
  return list.join(', ');
}

// Labelled answers for read-only displays (mentor card, intake detail).
export function onboardingAnswers(row) {
  if (!row) return [];
  const deals = row.deals_closed === null || row.deals_closed === undefined || row.deals_closed === '' ? '' : String(row.deals_closed);
  return [
    ['Real estate experience', experienceLabel(row.experience_level)],
    ['License status', licenseLabel(row.license_status)],
    ['Deals closed so far', deals],
    ['Their “why”', row.why_real_estate || ''],
    ['90-day goal', row.goal_90_days || ''],
    ['12-month goal', row.goal_12_months || ''],
    ['Biggest challenge', row.biggest_challenge || ''],
    ['Systems set up / comfortable with', systemsText(row)],
    ['Preferred contact', contactLabel(row.preferred_contact)],
    ['Weekly availability', row.weekly_availability || ''],
    ['Monday 3 PM CT meeting', mondayLabel(row.monday_meeting_ok)],
  ].filter(([, v]) => v !== '' && v !== null && v !== undefined);
}

export function onboardingAnswersHtml(row, { labelClass = 'text-navy-700/50', valueClass = '' } = {}) {
  const rows = onboardingAnswers(row);
  if (!rows.length) return '<div class="text-sm text-navy-700/50">No answers yet.</div>';
  return '<dl class="space-y-3 text-sm break-words">' + rows.map(([l, v]) =>
    '<div><dt class="' + labelClass + '">' + esc(l) + '</dt><dd class="whitespace-pre-wrap ' + valueClass + '">' + esc(v) + '</dd></div>').join('')
    + '</dl>';
}

// ---------------------------------------------------------------------------
// Form fields (shared by /intake/ and the portal onboarding)
// ---------------------------------------------------------------------------
const val = (row, k) => (row && row[k] !== null && row[k] !== undefined ? row[k] : '');

function selectField(name, legend, options, current, inputCls) {
  return `
    <label class="block"><span class="block text-sm font-medium mb-1">${esc(legend)}</span>
      <select name="${name}" class="${inputCls}">
        <option value="">Choose one…</option>
        ${options.map(([v, l]) => `<option value="${esc(v)}"${current === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}
      </select></label>`;
}

function textArea(name, legend, current, inputCls, { rows = 3, max = 2000, placeholder = '', hint = '' } = {}) {
  return `
    <label class="block"><span class="block text-sm font-medium mb-1">${esc(legend)}</span>
      ${hint ? `<span class="block text-xs text-navy-700/60 mb-1">${esc(hint)}</span>` : ''}
      <textarea name="${name}" rows="${rows}" maxlength="${max}" class="${inputCls}" placeholder="${esc(placeholder)}">${esc(current)}</textarea></label>`;
}

function systemsField(current, other, inputCls, checkCls) {
  const set = new Set(Array.isArray(current) ? current : []);
  return `
    <fieldset>
      <legend class="block text-sm font-medium mb-1">Systems you’re already set up on or comfortable with</legend>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-1">
        ${SYSTEMS.map(([v, l]) => `<label class="flex items-center gap-2 min-h-[44px] cursor-pointer text-sm">
          <input type="checkbox" name="systems" value="${esc(v)}" class="${checkCls}"${set.has(v) ? ' checked' : ''}> ${esc(l)}</label>`).join('')}
      </div>
      <input name="systems_other" type="text" maxlength="300" value="${esc(other || '')}" class="mt-1 ${inputCls}" placeholder="Other tools you use (optional)" aria-label="Other systems">
    </fieldset>`;
}

// The onboarding questions. `row` pre-fills answers.
export function onboardingFieldsHtml(row = {}, { inputCls, checkCls = 'h-5 w-5 shrink-0' } = {}) {
  return `
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
      ${selectField('experience_level', 'Real estate experience', EXPERIENCE_LEVELS, val(row, 'experience_level'), inputCls)}
      ${selectField('license_status', 'License status', LICENSE_STATUSES, val(row, 'license_status'), inputCls)}
    </div>
    <label class="block"><span class="block text-sm font-medium mb-1">Deals closed so far (optional)</span>
      <input name="deals_closed" type="number" inputmode="numeric" min="0" max="10000" step="1" value="${esc(val(row, 'deals_closed'))}" class="${inputCls}" placeholder="0"></label>
    ${textArea('why_real_estate', 'Your “why”', val(row, 'why_real_estate'), inputCls, { rows: 4, max: 4000, hint: 'What got you into real estate, and what do you want out of mentorship?' })}
    ${textArea('goal_90_days', 'Your 90-day goal', val(row, 'goal_90_days'), inputCls, { max: 2000 })}
    ${textArea('goal_12_months', 'Your 12-month goal', val(row, 'goal_12_months'), inputCls, { max: 2000 })}
    ${textArea('biggest_challenge', 'Biggest current challenge', val(row, 'biggest_challenge'), inputCls, { max: 4000, hint: 'Where do you want the most help right now?' })}
    ${systemsField(row && row.systems, row && row.systems_other, inputCls, checkCls)}
    ${selectField('preferred_contact', 'Preferred way to reach you', CONTACT_METHODS, val(row, 'preferred_contact'), inputCls)}
    ${textArea('weekly_availability', 'Weekly availability', val(row, 'weekly_availability'), inputCls, { rows: 2, max: 1000, placeholder: 'e.g. weekday evenings, Saturday mornings' })}
    ${selectField('monday_meeting_ok', 'Weekly mentee meeting: Mondays at 3 PM CT', MONDAY_MEETING, val(row, 'monday_meeting_ok'), inputCls)}`;
}

const KEYS = ['experience_level', 'license_status', 'deals_closed', 'why_real_estate', 'goal_90_days',
  'goal_12_months', 'biggest_challenge', 'systems_other', 'preferred_contact', 'weekly_availability', 'monday_meeting_ok'];

// Read answers from a form. Returns a plain object (strings trimmed, systems array).
export function readOnboardingFields(form) {
  const fd = new FormData(form);
  const out = {};
  for (const k of KEYS) out[k] = String(fd.get(k) ?? '').trim();
  out.systems = fd.getAll('systems').map(String);
  return out;
}
