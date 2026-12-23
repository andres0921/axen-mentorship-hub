// Public agent intake form (POST /api/intake), migration 0011.
//
// Pure, dependency-free logic with injected env/fetch so it is unit-tested
// (tests/agent-onboarding.test.js). The public page /intake/ posts JSON here;
// this module validates it and inserts ONE row into public.agent_intakes with
// the service role. anon has no direct access to that table (RLS, no grants).
//
// Spam / abuse protection:
//   - honeypot field `company_website` (bots fill it): pretend success, store nothing
//   - payload size cap (MAX_BODY_BYTES)
//   - per-IP limit (RATE_PER_IP_HOUR) and per-email limit (RATE_PER_EMAIL_DAY),
//     counted from recent rows; only a sha256 of the IP is stored
//   - same-origin check (Origin / Sec-Fetch-Site) when the browser sends it
//
// Admin notification: if RESEND_API_KEY is set, one email goes to the admin
// (INTAKE_NOTIFY_EMAIL, else ACTIVITY_ADMIN_EMAIL, else aaviles@axenrealty.com)
// unless INTAKE_NOTIFY_ENABLED is 0/false. Email failures never fail the
// submission. The applicant is NEVER emailed.
// Never logs names, emails, phone numbers or answers.

import { createHash } from 'node:crypto';
import { escapeHtml, RESEND_URL, DEFAULT_FROM, DEFAULT_SITE_URL } from './reminders.js';

export const MAX_BODY_BYTES = 20 * 1024;
export const RATE_PER_IP_HOUR = 5;
export const RATE_PER_EMAIL_DAY = 3;
export const DEFAULT_ADMIN_EMAIL = 'aaviles@axenrealty.com';

export const EXPERIENCE_LEVELS = ['not_licensed', 'newly_licensed', 'under_1_year', '1_3_years', '3_plus_years'];
export const LICENSE_STATUSES = ['licensed_active', 'licensed_inactive', 'in_progress', 'not_started'];
export const SYSTEMS = ['lofty_crm', 'lightspeed_vt', 'skyslope', 'nexa_lending', 'none'];
export const CONTACT_METHODS = ['text', 'call', 'email', 'any'];
export const MONDAY_MEETING = ['yes', 'sometimes', 'no'];

const LABELS = {
  not_licensed: 'Not licensed yet', newly_licensed: 'Newly licensed', under_1_year: 'Licensed under 1 year',
  '1_3_years': 'Licensed 1-3 years', '3_plus_years': 'Licensed 3+ years',
  licensed_active: 'Licensed and active', licensed_inactive: 'Licensed but inactive',
  in_progress: 'License in progress', not_started: 'License not started',
  lofty_crm: 'Lofty CRM', lightspeed_vt: 'LightSpeed VT', skyslope: 'SkySlope', nexa_lending: 'Nexa Lending', none: 'None yet',
  text: 'Text message', call: 'Phone call', email: 'Email', any: 'Any',
  yes: 'Yes', sometimes: 'Sometimes', no: 'No',
};
const label = (v) => (v ? (LABELS[v] || String(v)) : '');

const EMAIL_RE = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/;
const PHONE_RE = /^[0-9+().\-\s xX]+$/;

class FieldError extends Error {}

function str(body, key, max, { required = false, what = key } = {}) {
  const raw = body[key];
  if (raw !== undefined && raw !== null && typeof raw !== 'string' && typeof raw !== 'number') {
    throw new FieldError(`Invalid ${what}.`);
  }
  const s = raw === undefined || raw === null ? '' : String(raw).replace(/\r\n?/g, '\n').trim();
  if (!s) {
    if (required) throw new FieldError(`Please enter your ${what}.`);
    return null;
  }
  if (s.length > max) throw new FieldError(`Your ${what} is too long (${max} characters max).`);
  return s;
}

function choice(body, key, allowed, what) {
  const s = str(body, key, 40);
  if (s === null) return null;
  if (!allowed.includes(s)) throw new FieldError(`Invalid ${what}.`);
  return s;
}

// Validate + normalise a submission. Throws FieldError with a user-safe message.
export function validateIntake(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new FieldError('Invalid submission.');
  const full_name = str(body, 'full_name', 200, { required: true, what: 'full name' });
  const emailRaw = str(body, 'email', 320, { required: true, what: 'email' });
  const email = emailRaw.toLowerCase();
  if (!EMAIL_RE.test(email)) throw new FieldError('Please enter a valid email address.');
  const phone = str(body, 'phone', 40, { required: true, what: 'phone number' });
  if (!PHONE_RE.test(phone) || (phone.match(/\d/g) || []).length < 7) throw new FieldError('Please enter a valid phone number.');

  let deals_closed = null;
  const deals = body.deals_closed;
  if (deals !== undefined && deals !== null && String(deals).trim() !== '') {
    const n = Number(String(deals).trim());
    if (!Number.isInteger(n) || n < 0 || n > 10000) throw new FieldError('Deals closed must be a whole number.');
    deals_closed = n;
  }

  let systems = [];
  if (body.systems !== undefined && body.systems !== null) {
    if (!Array.isArray(body.systems) || body.systems.length > 10) throw new FieldError('Invalid systems list.');
    for (const s of body.systems) {
      if (typeof s !== 'string' || !SYSTEMS.includes(s)) throw new FieldError('Invalid systems list.');
      if (!systems.includes(s)) systems.push(s);
    }
  }

  return {
    full_name,
    email,
    phone,
    experience_level: choice(body, 'experience_level', EXPERIENCE_LEVELS, 'experience level'),
    license_status: choice(body, 'license_status', LICENSE_STATUSES, 'license status'),
    deals_closed,
    why_real_estate: str(body, 'why_real_estate', 4000, { what: '“why”' }),
    goal_90_days: str(body, 'goal_90_days', 2000, { what: '90-day goal' }),
    goal_12_months: str(body, 'goal_12_months', 2000, { what: '12-month goal' }),
    biggest_challenge: str(body, 'biggest_challenge', 4000, { what: 'biggest challenge' }),
    systems,
    systems_other: str(body, 'systems_other', 300, { what: 'other systems' }),
    preferred_contact: choice(body, 'preferred_contact', CONTACT_METHODS, 'contact preference'),
    weekly_availability: str(body, 'weekly_availability', 1000, { what: 'availability' }),
    monday_meeting_ok: choice(body, 'monday_meeting_ok', MONDAY_MEETING, 'Monday meeting answer'),
  };
}

export function isHoneypotTripped(body) {
  const v = body && typeof body === 'object' ? body.company_website : null;
  return v !== undefined && v !== null && String(v).trim() !== '';
}

export function clientIp(headers = {}) {
  const h = (k) => {
    const v = headers[k] ?? headers[k.toLowerCase()];
    return Array.isArray(v) ? v[0] : v;
  };
  const xff = h('x-forwarded-for');
  const ip = (xff ? String(xff).split(',')[0] : (h('x-real-ip') || '')).trim();
  return ip || 'unknown';
}

export function hashIp(ip, salt) {
  return createHash('sha256').update(`intake|${salt}|${ip}`, 'utf8').digest('hex');
}

// Browser POSTs from another site are rejected; non-browser clients (no Origin)
// are still subject to the honeypot + rate limits.
export function isCrossSite(headers = {}) {
  const sfs = String(headers['sec-fetch-site'] || '').toLowerCase();
  if (sfs && sfs !== 'same-origin' && sfs !== 'none') return true;
  const origin = headers.origin;
  const host = headers['x-forwarded-host'] || headers.host;
  if (origin && host) {
    try { return new URL(origin).host !== String(host).split(',')[0].trim(); } catch { return true; }
  }
  return false;
}

const isFalse = (v) => ['0', 'false', 'no', 'off'].includes(String(v || '').trim().toLowerCase());

export function readIntakeConfig(env) {
  const supabaseUrl = String(env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const serviceKey = String(env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const missing = [];
  if (!supabaseUrl || !/^https?:\/\//i.test(supabaseUrl)) missing.push('SUPABASE_URL');
  if (!serviceKey) missing.push('SUPABASE_SERVICE_ROLE_KEY');
  const notifyTo = String(env.INTAKE_NOTIFY_EMAIL ?? env.ACTIVITY_ADMIN_EMAIL ?? DEFAULT_ADMIN_EMAIL).trim().toLowerCase();
  return {
    missing,
    config: {
      supabaseUrl,
      serviceKey,
      resendKey: String(env.RESEND_API_KEY || '').trim(),
      from: String(env.REMINDER_FROM_EMAIL || '').trim() || DEFAULT_FROM,
      siteUrl: (String(env.SITE_URL || '').trim() || DEFAULT_SITE_URL).replace(/\/+$/, ''),
      notify: !isFalse(env.INTAKE_NOTIFY_ENABLED) && !!notifyTo && EMAIL_RE.test(notifyTo),
      notifyTo,
    },
  };
}

async function sb(fetchFn, cfg, path, init = {}) {
  const res = await fetchFn(`${cfg.supabaseUrl}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: cfg.serviceKey,
      Authorization: `Bearer ${cfg.serviceKey}`,
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  return { ok: res.ok, status: res.status, data, headers: res.headers };
}

async function countSince(fetchFn, cfg, filter, sinceIso) {
  const res = await sb(fetchFn, cfg,
    `agent_intakes?select=id&${filter}&created_at=gte.${encodeURIComponent(sinceIso)}&limit=50`,
    { method: 'GET' });
  if (!res.ok) return { ok: false, status: res.status, data: res.data };
  return { ok: true, n: Array.isArray(res.data) ? res.data.length : 0 };
}

// ---------------------------------------------------------------------------
// admin notification email
// ---------------------------------------------------------------------------
export function buildAdminEmail(row, siteUrl) {
  const rows = [
    ['Name', row.full_name], ['Email', row.email], ['Phone', row.phone],
    ['Experience', label(row.experience_level)], ['License status', label(row.license_status)],
    ['Deals closed', row.deals_closed === null || row.deals_closed === undefined ? '' : String(row.deals_closed)],
    ['Their “why”', row.why_real_estate], ['90-day goal', row.goal_90_days], ['12-month goal', row.goal_12_months],
    ['Biggest challenge', row.biggest_challenge],
    ['Systems', [...(row.systems || []).map(label), row.systems_other || ''].filter(Boolean).join(', ')],
    ['Preferred contact', label(row.preferred_contact)], ['Weekly availability', row.weekly_availability],
    ['Mondays 3 PM CT', label(row.monday_meeting_ok)],
  ].filter(([, v]) => v);
  const link = `${siteUrl}/#/intakes`;
  const subject = `New agent intake: ${String(row.full_name).replace(/[\r\n]+/g, ' ').slice(0, 120)}`;
  const html = `<div style="font-family:Inter,Arial,sans-serif;color:#1e2a4a;max-width:640px">
<h2 style="font-family:'Playfair Display',Georgia,serif;color:#0c1424">New agent intake</h2>
<table style="border-collapse:collapse;width:100%">${rows.map(([k, v]) => `
<tr><td style="padding:6px 10px 6px 0;vertical-align:top;color:#526894;white-space:nowrap">${escapeHtml(k)}</td>
<td style="padding:6px 0;vertical-align:top;white-space:pre-wrap">${escapeHtml(v)}</td></tr>`).join('')}
</table>
<p style="margin-top:16px"><a href="${escapeHtml(link)}" style="color:#94690d">Open Intakes in the Mentorship Hub</a></p>
</div>`;
  const text = ['New agent intake', '', ...rows.map(([k, v]) => `${k}: ${v}`), '', `Open Intakes: ${link}`].join('\n');
  return { subject, html, text };
}

async function notifyAdmin(fetchFn, cfg, row, log) {
  if (!cfg.notify || !cfg.resendKey) return 'skipped';
  try {
    const mail = buildAdminEmail(row, cfg.siteUrl);
    const res = await fetchFn(RESEND_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg.resendKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: cfg.from, to: [cfg.notifyTo], subject: mail.subject, html: mail.html, text: mail.text }),
    });
    if (!res.ok) { log(`intake: admin notification failed (${res.status})`); return 'failed'; }
    return 'sent';
  } catch {
    log('intake: admin notification failed (network)');
    return 'failed';
  }
}

// ---------------------------------------------------------------------------
// request handler
// ---------------------------------------------------------------------------
const reply = (status, body) => ({ status, body });

export async function handleIntakeRequest({
  method, headers = {}, rawBody = '', env = {}, fetch: fetchFn = globalThis.fetch,
  now = () => new Date(), log = () => {},
}) {
  if (method !== 'POST') return reply(405, { ok: false, error: 'Use POST.' });
  if (isCrossSite(headers)) return reply(403, { ok: false, error: 'Cross-site submissions are not allowed.' });

  const raw = typeof rawBody === 'string' ? rawBody : JSON.stringify(rawBody ?? '');
  if (Buffer.byteLength(raw, 'utf8') > MAX_BODY_BYTES) return reply(413, { ok: false, error: 'Your submission is too large.' });
  let body;
  if (typeof rawBody === 'object' && rawBody !== null) body = rawBody;
  else { try { body = raw ? JSON.parse(raw) : null; } catch { body = null; } }
  if (!body || typeof body !== 'object') return reply(400, { ok: false, error: 'Invalid submission.' });

  // Honeypot: look successful to the bot, store nothing.
  if (isHoneypotTripped(body)) return reply(200, { ok: true });

  let row;
  try {
    row = validateIntake(body);
  } catch (err) {
    if (err instanceof FieldError) return reply(400, { ok: false, error: err.message });
    throw err;
  }

  const { missing, config } = readIntakeConfig(env);
  if (missing.length) {
    log(`intake: missing env ${missing.join(', ')}`);
    return reply(503, { ok: false, error: 'The intake form isn’t available right now. Please try again later.' });
  }

  const ipHash = hashIp(clientIp(headers), config.serviceKey);
  const t = now().getTime();
  try {
    const byIp = await countSince(fetchFn, config, `ip_hash=eq.${ipHash}`, new Date(t - 3600e3).toISOString());
    if (!byIp.ok) return dbError(byIp, log);
    if (byIp.n >= RATE_PER_IP_HOUR) return reply(429, { ok: false, error: 'Too many submissions. Please try again in a little while.' });
    const byEmail = await countSince(fetchFn, config, `email=eq.${encodeURIComponent(row.email)}`, new Date(t - 86400e3).toISOString());
    if (!byEmail.ok) return dbError(byEmail, log);
    if (byEmail.n >= RATE_PER_EMAIL_DAY) return reply(429, { ok: false, error: 'We already received your form. We’ll be in touch soon.' });

    const ins = await sb(fetchFn, config, 'agent_intakes', {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ ...row, ip_hash: ipHash }),
    });
    if (!ins.ok) return dbError(ins, log);
  } catch {
    log('intake: database request failed (network)');
    return reply(502, { ok: false, error: 'We couldn’t save your form. Please try again.' });
  }

  const notified = await notifyAdmin(fetchFn, config, row, log);
  log(`intake: stored 1, admin notification ${notified}`);
  return reply(200, { ok: true });
}

function dbError(res, log) {
  const code = res.data && res.data.code;
  if (res.status === 404 || code === 'PGRST205' || code === '42P01') {
    log('intake: agent_intakes table missing (migration 0011 not applied)');
    return reply(503, { ok: false, error: 'The intake form isn’t switched on yet. Please try again later.' });
  }
  log(`intake: database error (${res.status}${code ? ' ' + code : ''})`);
  return reply(502, { ok: false, error: 'We couldn’t save your form. Please try again.' });
}
