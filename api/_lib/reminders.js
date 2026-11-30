// Daily lead follow-up reminders (Vercel cron -> api/cron/lead-reminders.js).
//
// Pure, dependency-free module: env, fetch, clock and sleep are injected so the
// whole flow is unit-tested (tests/reminders.test.js). Files under api/_lib are
// not deployed as functions (leading underscore).
//
// Flow (GET, Authorization: Bearer ${CRON_SECRET}):
//   1. today = calendar date in America/Chicago
//   2. leads with next_follow_up_on <= today, status not closed/lost, whose
//      mentee has an active portal login and an email
//   3. drop (lead, follow_up_on) pairs already in lead_reminders
//   4. per mentee: claim the pairs in lead_reminders (insert, ignore duplicates;
//      only rows this run inserted are emailed), send ONE digest via Resend,
//      and release the claim if the send fails so tomorrow's run retries.
// ?dry_run=1 does 1-3 and returns the would-be emails; nothing is written or sent.
//
// Never logs secrets, recipient addresses, lead names or lead contact details
// (lead phone/email are never even selected).

import { createHash, timingSafeEqual } from 'node:crypto';

export const TIME_ZONE = 'America/Chicago';
export const DEFAULT_FROM = 'AXEN Mentorship Hub <reminders@andresaviles.com>';
export const DEFAULT_SITE_URL = 'https://mentorship.andresaviles.com';
export const RESEND_URL = 'https://api.resend.com/emails';
const PAGE = 1000;
const CHUNK = 100;
// Resend's default rate limit is 2 requests/second.
const SEND_GAP_MS = 600;

const TYPE_LABELS = { investor: 'Investor', seller: 'Seller', first_time_buyer: 'First-time buyer', mortgage: 'Mortgage' };
const STATUS_LABELS = {
  new: 'New', contacted: 'Contacted', nurturing: 'Nurturing', appointment_set: 'Appointment set',
  under_contract: 'Under contract', closed: 'Closed', lost: 'Lost',
};

// ---------------------------------------------------------------------------
// small pure helpers
// ---------------------------------------------------------------------------
export function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// yyyy-mm-dd of `now` on the wall calendar in America/Chicago (DST-aware).
export function chicagoToday(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const get = (t) => parts.find(p => p.type === t).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

// "Mar 3" for a yyyy-mm-dd string (no time-zone shift).
export function shortDate(iso) {
  const [y, m, d] = String(iso).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });
}

const sha = (s) => createHash('sha256').update(String(s), 'utf8').digest();
// Constant-time check of "Authorization: Bearer <secret>".
export function isAuthorized(authorization, secret) {
  if (!secret || typeof authorization !== 'string') return false;
  const m = /^Bearer (.+)$/.exec(authorization.trim());
  if (!m) return false;
  return timingSafeEqual(sha(m[1]), sha(secret));
}

export function maskEmail(email) {
  const [user, domain] = String(email || '').split('@');
  if (!domain) return '***';
  return `${user.slice(0, 1)}***@${domain}`;
}

const isTrue = (v) => ['1', 'true', 'yes'].includes(String(v || '').toLowerCase());

// Required env (names only in errors; values are never echoed).
export function readConfig(env, { dryRun = false } = {}) {
  const required = ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'];
  if (!dryRun) required.push('RESEND_API_KEY');
  const missing = required.filter(k => !String(env[k] || '').trim());
  const supabaseUrl = String(env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  if (supabaseUrl && !/^https?:\/\//i.test(supabaseUrl)) missing.push('SUPABASE_URL (must be an https URL)');
  return {
    missing,
    config: {
      supabaseUrl,
      serviceKey: String(env.SUPABASE_SERVICE_ROLE_KEY || '').trim(),
      resendKey: String(env.RESEND_API_KEY || '').trim(),
      from: String(env.REMINDER_FROM_EMAIL || '').trim() || DEFAULT_FROM,
      siteUrl: (String(env.SITE_URL || '').trim() || DEFAULT_SITE_URL).replace(/\/+$/, ''),
    },
  };
}

// ---------------------------------------------------------------------------
// grouping
// ---------------------------------------------------------------------------
export const reminderKey = (leadId, date) => `${leadId}|${date}`;

// rows: leads with an embedded `mentee` ({ id, full_name, email, portal_access, mentee_user_id }).
// sent: Set of reminderKey() already logged in lead_reminders.
// Returns [{ mentee: { id, full_name, email }, leads: [...] }] sorted by mentee id,
// each group's leads overdue-first (oldest follow-up first), then by name.
export function groupDueLeads(rows, sent, today) {
  const groups = new Map();
  for (const r of rows || []) {
    const mentee = r.mentee;
    if (!r.next_follow_up_on || r.next_follow_up_on > today) continue;
    if (r.status === 'closed' || r.status === 'lost') continue;
    if (sent.has(reminderKey(r.id, r.next_follow_up_on))) continue;
    if (!mentee || !mentee.email || mentee.portal_access !== 'active' || !mentee.mentee_user_id) continue;
    if (!groups.has(mentee.id)) {
      groups.set(mentee.id, { mentee: { id: mentee.id, full_name: mentee.full_name, email: mentee.email }, leads: [] });
    }
    groups.get(mentee.id).leads.push({
      id: r.id, name: r.name, lead_type: r.lead_type, status: r.status, follow_up_on: r.next_follow_up_on,
    });
  }
  const out = [...groups.values()].sort((a, b) => (a.mentee.id < b.mentee.id ? -1 : 1));
  for (const g of out) {
    g.leads.sort((a, b) => (a.follow_up_on < b.follow_up_on ? -1 : a.follow_up_on > b.follow_up_on ? 1 : String(a.name).localeCompare(String(b.name))));
  }
  return out;
}

// ---------------------------------------------------------------------------
// email
// ---------------------------------------------------------------------------
export function buildEmail({ mentee, leads, today, siteUrl }) {
  const first = String(mentee.full_name || '').trim().split(/\s+/)[0] || 'there';
  const overdue = leads.filter(l => l.follow_up_on < today).length;
  const n = leads.length;
  const subject = `${n} lead follow-up${n === 1 ? '' : 's'} due today${overdue ? ` (${overdue} overdue)` : ''}`;
  const link = `${siteUrl}/mentee#leads`;
  const when = (l) => (l.follow_up_on < today ? `overdue since ${shortDate(l.follow_up_on)}` : 'due today');
  const typeOf = (l) => TYPE_LABELS[l.lead_type] || l.lead_type;
  const statusOf = (l) => STATUS_LABELS[l.status] || l.status;

  const rows = leads.map(l => `
        <tr>
          <td style="padding:8px 0;border-bottom:1px solid #e8edf7;">
            <div style="font-weight:600;color:#0c1424;">${escapeHtml(l.name)}</div>
            <div style="font-size:13px;color:#526894;">${escapeHtml(typeOf(l))} · ${escapeHtml(statusOf(l))}</div>
          </td>
          <td style="padding:8px 0;border-bottom:1px solid #e8edf7;text-align:right;font-size:13px;white-space:nowrap;color:${l.follow_up_on < today ? '#b91c1c' : '#94690d'};">${escapeHtml(when(l))}</td>
        </tr>`).join('');

  const html = `<!doctype html>
<html><body style="margin:0;padding:0;background:#f4f6fb;font-family:Inter,Arial,sans-serif;">
  <div style="max-width:560px;margin:0 auto;padding:24px;">
    <div style="background:#0c1424;color:#fff;padding:16px 20px;border-radius:12px 12px 0 0;font-size:18px;">AXEN Mentorship</div>
    <div style="background:#fff;padding:20px;border-radius:0 0 12px 12px;">
      <p style="margin:0 0 12px;color:#0c1424;">Hi ${escapeHtml(first)},</p>
      <p style="margin:0 0 16px;color:#1e2a4a;">These leads are ready for a follow-up today:</p>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">${rows}
      </table>
      <p style="margin:20px 0 0;"><a href="${escapeHtml(link)}" style="display:inline-block;background:#c9a227;color:#0c1424;text-decoration:none;font-weight:600;padding:12px 18px;border-radius:10px;">Open my leads</a></p>
      <p style="margin:16px 0 0;font-size:12px;color:#7a8db5;">You get this email when a follow-up date you set arrives. Log the interaction in the portal to set the next one.</p>
    </div>
  </div>
</body></html>`;

  const text = [
    `Hi ${first},`,
    '',
    'These leads are ready for a follow-up today:',
    ...leads.map(l => `- ${l.name} (${typeOf(l)}, ${statusOf(l)}): ${when(l)}`),
    '',
    `Open my leads: ${link}`,
  ].join('\n');

  return { subject, html, text };
}

// ---------------------------------------------------------------------------
// Supabase REST (PostgREST) + Resend, via injected fetch
// ---------------------------------------------------------------------------
class UpstreamError extends Error {}

function restHeaders(cfg, extra = {}) {
  return { apikey: cfg.serviceKey, Authorization: `Bearer ${cfg.serviceKey}`, 'Content-Type': 'application/json', ...extra };
}

async function rest(fetchFn, cfg, path, init = {}) {
  const res = await fetchFn(`${cfg.supabaseUrl}/rest/v1/${path}`, { ...init, headers: restHeaders(cfg, init.headers) });
  if (!res.ok) {
    // Status only: PostgREST error bodies can echo filter values.
    throw new UpstreamError(`Supabase request failed (${res.status}) on ${path.split('?')[0]}`);
  }
  const body = res.status === 204 ? null : await res.text();
  return body ? JSON.parse(body) : [];
}

export async function fetchDueLeads(fetchFn, cfg, today) {
  const select = 'id,name,lead_type,status,next_follow_up_on,mentee:mentees!inner(id,full_name,email,portal_access,mentee_user_id)';
  const base = `leads?select=${encodeURIComponent(select)}&next_follow_up_on=lte.${today}`
    + '&status=not.in.(closed,lost)&mentee.portal_access=eq.active&order=next_follow_up_on.asc,id.asc';
  const rows = [];
  for (let offset = 0; ; offset += PAGE) {
    const page = await rest(fetchFn, cfg, `${base}&limit=${PAGE}&offset=${offset}`);
    rows.push(...page);
    if (page.length < PAGE) break;
  }
  return rows;
}

export async function fetchSentKeys(fetchFn, cfg, leadIds) {
  const sent = new Set();
  const ids = [...new Set(leadIds)];
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    const rows = await rest(fetchFn, cfg, `lead_reminders?select=lead_id,follow_up_on&lead_id=in.(${chunk.join(',')})`);
    for (const r of rows) sent.add(reminderKey(r.lead_id, r.follow_up_on));
  }
  return sent;
}

// Insert (lead, date) rows, ignoring ones another run already logged.
// Returns only the rows THIS call inserted.
async function claim(fetchFn, cfg, leads) {
  return rest(fetchFn, cfg, 'lead_reminders?on_conflict=lead_id,follow_up_on', {
    method: 'POST',
    headers: { Prefer: 'return=representation,resolution=ignore-duplicates' },
    body: JSON.stringify(leads.map(l => ({ lead_id: l.id, follow_up_on: l.follow_up_on }))),
  });
}

async function release(fetchFn, cfg, rows) {
  if (!rows.length) return;
  await rest(fetchFn, cfg, `lead_reminders?id=in.(${rows.map(r => r.id).join(',')})`, { method: 'DELETE' });
}

async function sendEmail(fetchFn, cfg, { to, subject, html, text, idempotencyKey }) {
  const res = await fetchFn(RESEND_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.resendKey}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify({ from: cfg.from, to: [to], subject, html, text }),
  });
  if (!res.ok) throw new UpstreamError(`Resend request failed (${res.status})`);
}

// ---------------------------------------------------------------------------
// entry point used by the Vercel function
// ---------------------------------------------------------------------------
const json = (status, body) => ({ status, body });

export async function handleReminderRequest({
  method = 'GET',
  authorization,
  query = new URLSearchParams(),
  env = {},
  fetch: fetchFn,
  now = new Date(),
  sleep = (ms) => new Promise(r => setTimeout(r, ms)),
  log = () => {},
}) {
  if (method !== 'GET') return json(405, { ok: false, error: 'Method not allowed. Use GET.' });

  const secret = String(env.CRON_SECRET || '').trim();
  if (!secret) return json(503, { ok: false, error: 'Lead reminders are not configured: missing environment variable CRON_SECRET.' });
  if (!isAuthorized(authorization, secret)) return json(401, { ok: false, error: 'Unauthorized' });

  const dryRun = isTrue(query.get('dry_run'));
  const { missing, config } = readConfig(env, { dryRun });
  if (missing.length) {
    return json(503, { ok: false, error: `Lead reminders are not configured: missing environment variable(s) ${missing.join(', ')}. Nothing was sent.`, missing });
  }

  const today = chicagoToday(now);
  try {
    const rows = await fetchDueLeads(fetchFn, config, today);
    const sent = await fetchSentKeys(fetchFn, config, rows.map(r => r.id));
    const groups = groupDueLeads(rows, sent, today);

    if (dryRun) {
      log(`lead-reminders dry run ${today}: ${groups.length} mentee(s), ${groups.reduce((n, g) => n + g.leads.length, 0)} lead(s)`);
      return json(200, {
        ok: true,
        dry_run: true,
        today,
        time_zone: TIME_ZONE,
        mentees: groups.length,
        leads: groups.reduce((n, g) => n + g.leads.length, 0),
        emails: groups.map(g => ({
          mentee_id: g.mentee.id,
          to: maskEmail(g.mentee.email),
          subject: buildEmail({ ...g, today, siteUrl: config.siteUrl }).subject,
          leads: g.leads.map(l => ({ id: l.id, name: l.name, follow_up_on: l.follow_up_on })),
        })),
      });
    }

    let emailed = 0;
    let leadsEmailed = 0;
    let skipped = 0;
    const failures = [];
    for (const g of groups) {
      const claimed = await claim(fetchFn, config, g.leads);
      const mine = new Set(claimed.map(r => reminderKey(r.lead_id, r.follow_up_on)));
      const leads = g.leads.filter(l => mine.has(reminderKey(l.id, l.follow_up_on)));
      if (!leads.length) { skipped += 1; continue; } // another run got there first
      if (emailed + failures.length > 0) await sleep(SEND_GAP_MS);
      const email = buildEmail({ mentee: g.mentee, leads, today, siteUrl: config.siteUrl });
      try {
        await sendEmail(fetchFn, config, {
          to: g.mentee.email, ...email, idempotencyKey: `lead-reminders/${g.mentee.id}/${today}`,
        });
        emailed += 1;
        leadsEmailed += leads.length;
      } catch (err) {
        failures.push({ mentee_id: g.mentee.id, error: err.message });
        try { await release(fetchFn, config, claimed); } catch (e) { failures.push({ mentee_id: g.mentee.id, error: `release failed: ${e.message}` }); }
      }
    }
    log(`lead-reminders ${today}: emailed ${emailed} mentee(s) about ${leadsEmailed} lead(s); ${failures.length} failure(s); ${skipped} skipped`);
    return json(failures.length ? 502 : 200, {
      ok: failures.length === 0, dry_run: false, today, time_zone: TIME_ZONE,
      mentees: groups.length, emailed, leads: leadsEmailed, skipped, failures,
    });
  } catch (err) {
    const message = err instanceof UpstreamError ? err.message : 'Unexpected error';
    log(`lead-reminders ${today}: ${message}`);
    return json(502, { ok: false, today, error: message });
  }
}
