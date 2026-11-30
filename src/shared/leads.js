// Lead tracker: constants and pure helpers shared by the mentee portal and the
// mentor app. No DOM, no Supabase: everything here is unit-tested.

export const LEAD_TYPES = [
  ['investor', 'Investor'],
  ['seller', 'Seller'],
  ['first_time_buyer', 'First-time buyer'],
  ['mortgage', 'Mortgage'],
];

export const LEAD_STATUSES = [
  ['new', 'New'],
  ['contacted', 'Contacted'],
  ['nurturing', 'Nurturing'],
  ['appointment_set', 'Appointment set'],
  ['under_contract', 'Under contract'],
  ['closed', 'Closed'],
  ['lost', 'Lost'],
];

export const INTERACTION_KINDS = [
  ['call', 'Call'],
  ['text', 'Text'],
  ['email', 'Email'],
  ['in_person', 'In person'],
  ['other', 'Other'],
];

// Statuses that no longer need follow-ups (excluded from "due" and reminders).
export const CLOSED_STATUSES = new Set(['closed', 'lost']);

// Quick buttons on follow-up date inputs: [label, days from today].
export const QUICK_FOLLOW_UPS = [
  ['Tomorrow', 1],
  ['In 3 days', 3],
  ['Next week', 7],
  ['In 2 weeks', 14],
];

const label = (pairs, v) => (pairs.find(p => p[0] === v) || [null, v || '—'])[1];
export const leadTypeLabel = (v) => label(LEAD_TYPES, v);
export const leadStatusLabel = (v) => label(LEAD_STATUSES, v);
export const interactionKindLabel = (v) => label(INTERACTION_KINDS, v);

export const isLeadType = (v) => LEAD_TYPES.some(p => p[0] === v);
export const isLeadStatus = (v) => LEAD_STATUSES.some(p => p[0] === v);
export const isInteractionKind = (v) => INTERACTION_KINDS.some(p => p[0] === v);

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
export function isIsoDate(v) {
  if (typeof v !== 'string' || !ISO_DATE.test(v)) return false;
  const [y, m, d] = v.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10) === v; // rejects 2026-02-30
}

// yyyy-mm-dd of `date` in the browser's local time zone (not UTC: in Central
// time, toISOString() flips to tomorrow every evening).
export function localIsoDate(date = new Date()) {
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${mm}-${dd}`;
}

// Calendar arithmetic on yyyy-mm-dd strings (UTC math, so DST can't shift it).
export function addDays(isoDate, days) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return t.toISOString().slice(0, 10);
}

// 'overdue' | 'today' | 'upcoming' | null (no follow-up or closed/lost lead)
export function followUpState(lead, today) {
  if (!lead || !lead.next_follow_up_on || CLOSED_STATUSES.has(lead.status)) return null;
  if (lead.next_follow_up_on < today) return 'overdue';
  if (lead.next_follow_up_on === today) return 'today';
  return 'upcoming';
}

export function isDue(lead, today) {
  const s = followUpState(lead, today);
  return s === 'overdue' || s === 'today';
}

// Order: overdue (oldest first), due today, upcoming (soonest first), then
// leads with no follow-up (most recently updated first), closed/lost last.
export function sortLeads(leads, today) {
  const rank = (l) => {
    if (CLOSED_STATUSES.has(l.status)) return 4;
    const s = followUpState(l, today);
    return s === 'overdue' ? 0 : s === 'today' ? 1 : s === 'upcoming' ? 2 : 3;
  };
  return [...leads].sort((a, b) => {
    const r = rank(a) - rank(b);
    if (r) return r;
    if (a.next_follow_up_on && b.next_follow_up_on && a.next_follow_up_on !== b.next_follow_up_on) {
      return a.next_follow_up_on < b.next_follow_up_on ? -1 : 1;
    }
    return String(b.updated_at || b.created_at || '').localeCompare(String(a.updated_at || a.created_at || ''));
  });
}

// filters: { type: '' | lead_type, status: '' (open) | 'all' | status, due: '' | 'due' }
export function filterLeads(leads, { type = '', status = '', due = '' } = {}, today) {
  return leads.filter(l => {
    if (type && l.lead_type !== type) return false;
    if (status === '' && CLOSED_STATUSES.has(l.status)) return false;
    if (status && status !== 'all' && l.status !== status) return false;
    if (due === 'due' && !isDue(l, today)) return false;
    return true;
  });
}

// Leads needing a follow-up today or earlier, overdue first.
export function dueLeads(leads, today) {
  return sortLeads(leads.filter(l => isDue(l, today)), today);
}

// Read-only summary for the mentor view.
export function summarizeLeads(leads, today) {
  const byType = Object.fromEntries(LEAD_TYPES.map(([k]) => [k, 0]));
  const byStatus = Object.fromEntries(LEAD_STATUSES.map(([k]) => [k, 0]));
  let open = 0;
  let lastContact = null;
  for (const l of leads) {
    if (l.lead_type in byType) byType[l.lead_type] += 1;
    if (l.status in byStatus) byStatus[l.status] += 1;
    if (!CLOSED_STATUSES.has(l.status)) open += 1;
    if (l.last_contacted_at && (!lastContact || l.last_contacted_at > lastContact)) lastContact = l.last_contacted_at;
  }
  const overdue = sortLeads(leads.filter(l => followUpState(l, today) === 'overdue'), today);
  const dueToday = leads.filter(l => followUpState(l, today) === 'today').length;
  return { total: leads.length, open, byType, byStatus, overdue, dueToday, lastContact };
}

// Interactions for one lead, newest first.
export function timelineFor(interactions, leadId) {
  return interactions
    .filter(i => i.lead_id === leadId)
    .sort((a, b) => (b.occurred_on || '').localeCompare(a.occurred_on || '')
      || String(b.created_at || '').localeCompare(String(a.created_at || '')));
}

// Form -> row. Throws with a user-facing message on invalid input.
const trimOrNull = (v, max) => {
  const s = (v ?? '').toString().trim();
  if (!s) return null;
  if (s.length > max) throw new Error(`Please keep this under ${max} characters.`);
  return s;
};
const dateOrNull = (v, what) => {
  const s = (v ?? '').toString().trim();
  if (!s) return null;
  if (!isIsoDate(s)) throw new Error(`${what} must be a valid date.`);
  return s;
};

export function readLeadFields(get) {
  const name = trimOrNull(get('name'), 200);
  if (!name) throw new Error('Please enter the lead’s name.');
  const lead_type = get('lead_type');
  if (!isLeadType(lead_type)) throw new Error('Please choose a lead type.');
  const status = get('status') || 'new';
  if (!isLeadStatus(status)) throw new Error('Please choose a status.');
  const phone = trimOrNull(get('phone'), 40);
  if (phone && !/^[0-9+().\-\s xX]+$/.test(phone)) throw new Error('Phone can only contain digits, spaces and + ( ) - .');
  const email = trimOrNull(get('email'), 320);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Please enter a valid email address (or leave it empty).');
  return {
    name,
    lead_type,
    status,
    phone,
    email,
    source: trimOrNull(get('source'), 200),
    notes: trimOrNull(get('notes'), 5000),
    last_contacted_at: dateOrNull(get('last_contacted_at'), 'Last contacted'),
    next_follow_up_on: dateOrNull(get('next_follow_up_on'), 'Next follow-up'),
  };
}

export function readInteractionFields(get, today) {
  const lead_id = (get('lead_id') || '').toString();
  if (!lead_id) throw new Error('Please choose a lead.');
  const kind = get('kind') || 'call';
  if (!isInteractionKind(kind)) throw new Error('Please choose how you reached out.');
  const occurred_on = dateOrNull(get('occurred_on'), 'Date') || today;
  return {
    lead_id,
    occurred_on,
    kind,
    note: trimOrNull(get('note'), 5000),
    follow_up_on: dateOrNull(get('follow_up_on'), 'Follow-up date'),
  };
}

// PostgREST / Postgres "table doesn't exist" (migration 0005 not applied yet).
export function isMissingTable(error) {
  if (!error) return false;
  return error.code === 'PGRST205' || error.code === '42P01'
    || /could not find the table|relation .* does not exist/i.test(error.message || '');
}
