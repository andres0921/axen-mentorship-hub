// Mentee activity notifications (DB trigger -> outbox public.activity_events
// -> pg_net -> POST api/hooks/activity-notifications.js, or the daily cron).
//
// Pure, dependency-free module: env, fetch and clock are injected so the whole
// flow is unit-tested (tests/activity-notifications.test.js). Files under
// api/_lib are not deployed as functions (leading underscore).
//
// Flow (POST/GET, Authorization: Bearer ${ACTIVITY_WEBHOOK_SECRET} from the
// database dispatcher, or Bearer ${CRON_SECRET} from Vercel Cron):
//   1. claim open outbox rows (public.claim_activity_events: pending, or
//      processing abandoned > 10 min ago) -> status 'processing'
//   2. look up each mentee's assigned mentor (activity_notification_recipients)
//   3. group: one email per mentee activity; rapid lead edits of the same lead
//      collapse into one email; events already emailed for that lead in the
//      last DEBOUNCE window are skipped
//   4. send via Resend to the mentor + the admin (ACTIVITY_ADMIN_EMAIL), one
//      message each, with a Resend Idempotency-Key so retries never duplicate
//   5. record the outcome (finish_activity_events): sent / skipped, or back to
//      pending for a retry (failed after MAX_ATTEMPTS)
// ?dry_run=1 builds the emails but claims, writes and sends nothing.
//
// Never logs secrets, recipient addresses or message contents.

import { createHash } from 'node:crypto';
import {
  DEFAULT_FROM, DEFAULT_SITE_URL, RESEND_URL, TIME_ZONE,
  escapeHtml, isAuthorized, maskEmail, shortDate,
} from './reminders.js';

export const DEFAULT_ADMIN_EMAIL = 'aaviles@axenrealty.com';
export const DEBOUNCE_MINUTES = 10;
export const MAX_ATTEMPTS = 5;
const SEND_GAP_MS = 600; // Resend default rate limit: 2 requests/second
const CLAIM_LIMIT = 100;

const LEAD_TYPE_LABELS = { investor: 'Investor', seller: 'Seller', first_time_buyer: 'First-time buyer', mortgage: 'Mortgage' };
const LEAD_STATUS_LABELS = {
  new: 'New', contacted: 'Contacted', nurturing: 'Nurturing', appointment_set: 'Appointment set',
  under_contract: 'Under contract', closed: 'Closed', lost: 'Lost',
};
const INTERACTION_LABELS = { call: 'Call', text: 'Text', email: 'Email', in_person: 'In person', other: 'Other' };
const HELP_CATEGORY_LABELS = {
  transaction: 'Transaction question', compliance_legal: 'Compliance / legal',
  systems_access: 'Systems access (Lofty, VT, SkySlope…)', personal: 'Personal / wellbeing', other: 'Other',
};
const LEAD_FIELD_LABELS = {
  name: 'name', lead_type: 'type', status: 'status', phone: 'phone', email: 'email', source: 'source',
  notes: 'notes', last_contacted_at: 'last contact', next_follow_up_on: 'next follow-up',
};
const LEAD_EDIT_KINDS = new Set(['lead_added', 'lead_updated']);

const isTrue = (v) => ['1', 'true', 'yes'].includes(String(v || '').toLowerCase());
const json = (status, body) => ({ status, body });

// ---------------------------------------------------------------------------
// config
// ---------------------------------------------------------------------------
export function readActivityConfig(env, { dryRun = false } = {}) {
  const required = ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'];
  if (!dryRun) required.push('RESEND_API_KEY');
  const missing = required.filter(k => !String(env[k] || '').trim());
  const supabaseUrl = String(env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  if (supabaseUrl && !/^https?:\/\//i.test(supabaseUrl)) missing.push('SUPABASE_URL (must be an https URL)');
  const adminRaw = String(env.ACTIVITY_ADMIN_EMAIL ?? '').trim();
  return {
    missing,
    config: {
      supabaseUrl,
      serviceKey: String(env.SUPABASE_SERVICE_ROLE_KEY || '').trim(),
      resendKey: String(env.RESEND_API_KEY || '').trim(),
      from: String(env.REMINDER_FROM_EMAIL || '').trim() || DEFAULT_FROM,
      siteUrl: (String(env.SITE_URL || '').trim() || DEFAULT_SITE_URL).replace(/\/+$/, ''),
      // Unset -> default admin. Explicit empty string -> no admin copy.
      adminEmail: (env.ACTIVITY_ADMIN_EMAIL === undefined ? DEFAULT_ADMIN_EMAIL : adminRaw).toLowerCase(),
    },
  };
}

// Accepts the database dispatcher's secret or the Vercel cron secret.
export function authorizeActivity(authorization, env) {
  // The hook is inert until ACTIVITY_WEBHOOK_SECRET is set (go-live step).
  // CRON_SECRET alone is not enough: that secret is already on production for
  // the lead-reminder cron, and the safety-net cron would otherwise start work
  // (and 502 if 0008 isn't applied) as soon as this route deploys.
  const hook = String(env.ACTIVITY_WEBHOOK_SECRET || '').trim();
  const cron = String(env.CRON_SECRET || '').trim();
  if (!hook) return 'unconfigured';
  if (isAuthorized(authorization, hook)) return 'ok';
  if (cron && isAuthorized(authorization, cron)) return 'ok';
  return 'unauthorized';
}

// ---------------------------------------------------------------------------
// grouping + debounce
// ---------------------------------------------------------------------------
const ts = (v) => (v ? Date.parse(v) : NaN);

// events: claimed outbox rows. recentSent: rows with status 'sent' for the same
// leads (any time; filtered here by DEBOUNCE_MINUTES).
// Returns { groups: [{ mentee_id, lead_id, events: [...] }], skipped: [{ id, note }] }
export function planNotifications(events, recentSent = [], { now = new Date(), debounceMinutes = DEBOUNCE_MINUTES } = {}) {
  const windowMs = debounceMinutes * 60_000;
  const sorted = [...(events || [])].sort((a, b) => ts(a.created_at) - ts(b.created_at));
  const groups = [];
  const byLead = new Map();
  const skipped = [];

  const sentRecently = (leadId, at) => (recentSent || []).some(s =>
    s.lead_id === leadId && LEAD_EDIT_KINDS.has(s.kind)
    && Number.isFinite(ts(s.processed_at)) && at - ts(s.processed_at) < windowMs && ts(s.processed_at) <= at + 60_000);

  for (const e of sorted) {
    if (LEAD_EDIT_KINDS.has(e.kind) && e.lead_id) {
      const g = byLead.get(e.lead_id);
      if (g && ts(e.created_at) - ts(g.events[g.events.length - 1].created_at) < windowMs) {
        g.events.push(e);
        continue;
      }
      if (sentRecently(e.lead_id, ts(e.created_at))) {
        skipped.push({ id: e.id, note: `debounced: lead edit emailed within ${debounceMinutes} min` });
        continue;
      }
      const ng = { mentee_id: e.mentee_id, lead_id: e.lead_id, events: [e] };
      byLead.set(e.lead_id, ng);
      groups.push(ng);
      continue;
    }
    groups.push({ mentee_id: e.mentee_id, lead_id: e.lead_id || null, events: [e] });
  }
  return { groups, skipped };
}

// ---------------------------------------------------------------------------
// email
// ---------------------------------------------------------------------------
export function chicagoDateTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-US', {
    timeZone: TIME_ZONE, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  }) + ' CT';
}

const label = (map, v) => (v === null || v === undefined || v === '' ? '' : (map[v] || String(v)));
const clip = (s, n) => {
  const t = String(s || '').trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};

// Describes one group. Returns { subject, headline, lines: [[label, value]], linkLabel }
export function describeGroup(group, menteeName) {
  const first = group.events[0];
  const last = group.events[group.events.length - 1];
  const d = { ...(first.details || {}), ...(last.details || {}) };
  const name = menteeName || 'A mentee';
  const lead = d.lead_name ? d.lead_name : 'a lead';
  const lines = [];
  let headline;
  let linkLabel = 'Open in the hub';

  switch (first.kind) {
    case 'check_in_submitted':
    case 'check_in_updated': {
      const updated = first.kind === 'check_in_updated';
      headline = `${name} ${updated ? 'updated their weekly check-in' : 'submitted a weekly check-in'}`;
      if (d.week_of) lines.push(['Week of', shortDate(d.week_of)]);
      if (d.conversations_count !== null && d.conversations_count !== undefined) lines.push(['Conversations', String(d.conversations_count)]);
      if (d.appointments_set !== null && d.appointments_set !== undefined) lines.push(['Appointments set', String(d.appointments_set)]);
      if (d.help_needed) lines.push(['Help needed', 'Yes, the mentee asked for help in this check-in']);
      linkLabel = 'View the check-in';
      break;
    }
    case 'help_request': {
      const urgent = d.urgency === 'urgent';
      headline = `${name} sent a Get help request${urgent ? ' (urgent)' : ''}`;
      if (d.category) lines.push(['Category', label(HELP_CATEGORY_LABELS, d.category)]);
      lines.push(['Urgency', urgent ? 'Urgent' : 'Normal']);
      if (d.message_excerpt) lines.push(['Message', clip(d.message_excerpt, 280)]);
      linkLabel = 'View the help request';
      break;
    }
    case 'lead_added':
    case 'lead_updated': {
      const added = group.events.some(e => e.kind === 'lead_added');
      const edits = group.events.filter(e => e.kind === 'lead_updated').length;
      headline = added
        ? `${name} added a new lead: ${d.lead_name || 'a lead'}${edits ? ' (and edited it)' : ''}`
        : `${name} updated a lead: ${d.lead_name || 'a lead'}`;
      if (d.lead_type) lines.push(['Type', label(LEAD_TYPE_LABELS, d.lead_type)]);
      if (d.lead_status) lines.push(['Status', label(LEAD_STATUS_LABELS, d.lead_status)]);
      const changed = [...new Set(group.events.flatMap(e => (e.details && e.details.changed_fields) || []))]
        .map(f => LEAD_FIELD_LABELS[f] || f);
      if (!added && changed.length) lines.push(['Changed', changed.join(', ')]);
      if (edits > 1) lines.push(['Edits', `${edits} edits grouped into this email`]);
      linkLabel = 'View the mentee’s leads';
      break;
    }
    case 'lead_interaction': {
      const kind = label(INTERACTION_LABELS, d.interaction_kind) || 'contact';
      headline = `${name} logged ${/^[aeiou]/i.test(kind) ? 'an' : 'a'} ${kind.toLowerCase()} with lead ${lead}`;
      if (d.occurred_on) lines.push(['Date', shortDate(d.occurred_on)]);
      if (d.lead_status) lines.push(['Lead status', label(LEAD_STATUS_LABELS, d.lead_status)]);
      if (d.follow_up_on) lines.push(['Next follow-up', shortDate(d.follow_up_on)]);
      linkLabel = 'View the mentee’s leads';
      break;
    }
    default:
      headline = `${name} was active in the hub`;
  }
  const subject = headline.replace(/[“”]/g, '');
  return { subject, headline, lines, linkLabel, when: chicagoDateTime(last.created_at) };
}

export function menteeLink(siteUrl, menteeId) {
  return `${siteUrl}/#/mentee/${encodeURIComponent(menteeId)}`;
}

export function buildActivityEmail({ group, menteeName, siteUrl, recipientRole }) {
  const { subject, headline, lines, linkLabel, when } = describeGroup(group, menteeName);
  const link = menteeLink(siteUrl, group.mentee_id);
  const rows = lines.map(([k, v]) => `
        <tr>
          <td style="padding:6px 12px 6px 0;color:#526894;font-size:13px;white-space:nowrap;vertical-align:top;">${escapeHtml(k)}</td>
          <td style="padding:6px 0;color:#0c1424;font-size:14px;vertical-align:top;">${escapeHtml(v).replace(/\n/g, '<br>')}</td>
        </tr>`).join('');
  const footer = recipientRole === 'admin'
    ? 'You get this as the AXEN Mentorship admin when a mentee is active.'
    : 'You get this because you mentor this mentee.';

  const html = `<!doctype html>
<html><body style="margin:0;padding:0;background:#f4f6fb;font-family:Inter,Arial,sans-serif;">
  <div style="max-width:560px;margin:0 auto;padding:24px;">
    <div style="background:#0c1424;color:#fff;padding:16px 20px;border-radius:12px 12px 0 0;font-size:18px;">AXEN Mentorship</div>
    <div style="background:#fff;padding:20px;border-radius:0 0 12px 12px;">
      <p style="margin:0 0 6px;color:#0c1424;font-size:17px;font-weight:600;">${escapeHtml(headline)}</p>
      ${when ? `<p style="margin:0 0 14px;color:#7a8db5;font-size:12px;">${escapeHtml(when)}</p>` : ''}
      ${rows ? `<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">${rows}
      </table>` : ''}
      <p style="margin:20px 0 0;"><a href="${escapeHtml(link)}" style="display:inline-block;background:#c9a227;color:#0c1424;text-decoration:none;font-weight:600;padding:12px 18px;border-radius:10px;">${escapeHtml(linkLabel)}</a></p>
      <p style="margin:16px 0 0;font-size:12px;color:#7a8db5;">${escapeHtml(footer)}</p>
    </div>
  </div>
</body></html>`;

  const text = [
    headline,
    ...(when ? [when] : []),
    '',
    ...lines.map(([k, v]) => `${k}: ${v}`),
    '',
    `${linkLabel}: ${link}`,
    '',
    footer,
  ].join('\n');

  return { subject, html, text };
}

// Mentor + admin, deduplicated (case-insensitive). Mentor skipped when they are
// the mentee themselves or have no email.
export function recipientsFor(group, recipientRow, adminEmail) {
  const out = [];
  const seen = new Set();
  const mentor = recipientRow && recipientRow.mentor_email ? String(recipientRow.mentor_email).trim().toLowerCase() : '';
  const actor = group.events[0].actor_user_id;
  const mentorIsActor = recipientRow && actor && recipientRow.mentor_user_id === actor;
  if (mentor && !mentorIsActor) {
    out.push({ email: mentor, role: 'mentor' });
    seen.add(mentor);
  }
  const admin = String(adminEmail || '').trim().toLowerCase();
  if (admin && !seen.has(admin)) out.push({ email: admin, role: 'admin' });
  return out;
}

// ---------------------------------------------------------------------------
// Supabase REST + Resend
// ---------------------------------------------------------------------------
class UpstreamError extends Error {}
class NotInstalledError extends UpstreamError {}

function isNotInstalled(status, bodyText) {
  if (status === 404) return true;
  try {
    const code = JSON.parse(bodyText || '{}').code;
    return ['PGRST202', 'PGRST205', '42P01'].includes(code);
  } catch {
    return false;
  }
}

async function call(fetchFn, cfg, path, init = {}) {
  const res = await fetchFn(`${cfg.supabaseUrl}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: cfg.serviceKey, Authorization: `Bearer ${cfg.serviceKey}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    if (isNotInstalled(res.status, text)) throw new NotInstalledError();
    throw new UpstreamError(`Supabase request failed (${res.status}) on ${path.split('?')[0]}`);
  }
  const body = res.status === 204 ? null : await res.text();
  return body ? JSON.parse(body) : [];
}

const rpc = (fetchFn, cfg, name, args) => call(fetchFn, cfg, `rpc/${name}`, { method: 'POST', body: JSON.stringify(args) });

export async function fetchOpenEvents(fetchFn, cfg, minAgeSeconds, now = new Date()) {
  const age = minAgeSeconds > 0 ? `&created_at=lte.${new Date(now.getTime() - minAgeSeconds * 1000).toISOString()}` : '';
  return call(fetchFn, cfg, `activity_events?select=*&status=in.(pending,processing)${age}&order=created_at.asc&limit=${CLAIM_LIMIT}`);
}

export async function fetchRecentSentLeadEvents(fetchFn, cfg, leadIds, sinceIso) {
  const ids = [...new Set(leadIds.filter(Boolean))];
  if (!ids.length) return [];
  return call(fetchFn, cfg, 'activity_events?select=id,lead_id,kind,processed_at&status=eq.sent'
    + `&kind=in.(lead_added,lead_updated)&lead_id=in.(${ids.join(',')})&processed_at=gte.${encodeURIComponent(sinceIso)}`);
}

export async function fetchRecipients(fetchFn, cfg, menteeIds) {
  const ids = [...new Set(menteeIds)];
  if (!ids.length) return new Map();
  const rows = await rpc(fetchFn, cfg, 'activity_notification_recipients', { p_mentee_ids: ids });
  return new Map((rows || []).map(r => [r.mentee_id, r]));
}

async function sendEmail(fetchFn, cfg, { to, subject, html, text, idempotencyKey }) {
  const res = await fetchFn(RESEND_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${cfg.resendKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify({ from: cfg.from, to: [to], subject, html, text }),
  });
  if (!res.ok) throw new UpstreamError(`Resend request failed (${res.status})`);
}

const idemKey = (events, role) =>
  `activity/${createHash('sha256').update(events.map(e => e.id).sort().join(',')).digest('hex').slice(0, 32)}/${role}`;

// ---------------------------------------------------------------------------
// entry point
// ---------------------------------------------------------------------------
export async function handleActivityRequest({
  method = 'POST',
  authorization,
  query = new URLSearchParams(),
  env = {},
  fetch: fetchFn,
  now = new Date(),
  sleep = (ms) => new Promise(r => setTimeout(r, ms)),
  log = () => {},
}) {
  if (method !== 'POST' && method !== 'GET') return json(405, { ok: false, error: 'Method not allowed. Use POST or GET.' });

  const auth = authorizeActivity(authorization, env);
  if (auth === 'unconfigured') {
    log('activity-notifications: ACTIVITY_WEBHOOK_SECRET is not set; nothing was sent');
    return json(200, { ok: true, configured: false, events: 0, emails: 0 });
  }
  if (auth !== 'ok') return json(401, { ok: false, error: 'Unauthorized' });

  const dryRun = isTrue(query.get('dry_run'));
  const minAge = Math.max(0, Math.min(86400, Number.parseInt(query.get('min_age_seconds') || '0', 10) || 0));
  const { missing, config } = readActivityConfig(env, { dryRun });
  if (missing.length) {
    return json(503, { ok: false, error: `Activity notifications are not configured: missing environment variable(s) ${missing.join(', ')}. Nothing was sent.`, missing });
  }

  try {
    const events = dryRun
      ? await fetchOpenEvents(fetchFn, config, minAge, now)
      : await rpc(fetchFn, config, 'claim_activity_events', { p_limit: CLAIM_LIMIT, p_min_age_seconds: minAge });

    if (!events.length) {
      log('activity-notifications: no open events');
      return json(200, { ok: true, dry_run: dryRun, events: 0, emails: 0 });
    }

    const leadIds = events.filter(e => LEAD_EDIT_KINDS.has(e.kind)).map(e => e.lead_id);
    const since = new Date(now.getTime() - DEBOUNCE_MINUTES * 60_000).toISOString();
    const recentSent = await fetchRecentSentLeadEvents(fetchFn, config, leadIds, since);
    const recipients = await fetchRecipients(fetchFn, config, events.map(e => e.mentee_id));
    const { groups, skipped } = planNotifications(events, recentSent, { now });

    const planned = groups.map(g => {
      const r = recipients.get(g.mentee_id);
      return { group: g, menteeName: r ? r.mentee_name : null, to: recipientsFor(g, r, config.adminEmail) };
    });

    if (dryRun) {
      log(`activity-notifications dry run: ${events.length} event(s), ${planned.length} notification(s)`);
      return json(200, {
        ok: true, dry_run: true, events: events.length, skipped: skipped.length,
        notifications: planned.map(p => ({
          kinds: p.group.events.map(e => e.kind),
          mentee: p.menteeName,
          subject: describeGroup(p.group, p.menteeName).subject,
          to: p.to.map(t => ({ role: t.role, email: maskEmail(t.email) })),
        })),
      });
    }

    const results = skipped.map(s => ({ id: s.id, status: 'skipped', note: s.note }));
    let emails = 0;
    let sentGroups = 0;
    let retried = 0;
    let failed = 0;
    const failures = [];
    let sends = 0;

    for (const p of planned) {
      const ids = p.group.events.map(e => e.id);
      const attempts = Math.max(...p.group.events.map(e => e.attempts || 1));
      if (!p.to.length) {
        results.push(...ids.map(id => ({ id, status: 'skipped', note: 'no recipient (no mentor email and no admin email)' })));
        continue;
      }
      const errors = [];
      for (const rcpt of p.to) {
        if (sends++ > 0) await sleep(SEND_GAP_MS);
        const email = buildActivityEmail({ group: p.group, menteeName: p.menteeName, siteUrl: config.siteUrl, recipientRole: rcpt.role });
        try {
          await sendEmail(fetchFn, config, { to: rcpt.email, ...email, idempotencyKey: idemKey(p.group.events, rcpt.role) });
          emails += 1;
        } catch (err) {
          errors.push(`${rcpt.role}: ${err.message}`);
        }
      }
      if (!errors.length) {
        sentGroups += 1;
        results.push(...ids.map(id => ({ id, status: 'sent', note: `emailed ${p.to.map(t => t.role).join(' + ')}` })));
      } else {
        const giveUp = attempts >= MAX_ATTEMPTS;
        if (giveUp) failed += 1; else retried += 1;
        failures.push({ events: ids.length, error: errors.join('; ') });
        results.push(...ids.map(id => ({ id, status: giveUp ? 'failed' : 'pending', note: errors.join('; ') })));
      }
    }

    await rpc(fetchFn, config, 'finish_activity_events', { p_results: results });
    log(`activity-notifications: ${events.length} event(s), ${emails} email(s) sent, ${skipped.length} skipped, ${retried} to retry, ${failed} failed`);
    return json(failures.length ? 502 : 200, {
      ok: failures.length === 0, dry_run: false, events: events.length, notifications: sentGroups,
      emails, skipped: skipped.length, retry: retried, failed, failures,
    });
  } catch (err) {
    if (err instanceof NotInstalledError) {
      log('activity-notifications: outbox is not installed; nothing was sent');
      return json(200, { ok: true, dry_run: dryRun, installed: false, events: 0, emails: 0 });
    }
    const message = err instanceof UpstreamError ? err.message : 'Unexpected error';
    log(`activity-notifications: ${message}`);
    return json(502, { ok: false, error: message });
  }
}
