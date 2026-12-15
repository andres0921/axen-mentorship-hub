// Progression form PDF emails (DB trigger -> outbox public.form_deliveries
// -> pg_net -> POST api/hooks/form-deliveries, or the safety-net cron).
//
// Dependencies (pdf-lib, via progression-pdf.js), env, fetch and clock are
// injected so the flow is unit-tested (tests/form-deliveries.test.js).
//
// Flow (POST/GET, Authorization: Bearer ${FORM_DELIVERY_SECRET} from the database
// dispatcher, or Bearer ${CRON_SECRET} from Vercel Cron):
//   1. read private.form_delivery_settings (enabled, admin BCC, test recipient)
//   2. claim open outbox rows (pending, or processing abandoned > 10 min)
//   3. for each row: load the form (form_delivery_context), check the recipient
//      is allowed, render the PDF for that recipient's copy, email it through
//      Resend as an attachment (admin BCC unless the admin is the recipient)
//   4. record sent / skipped, or pending for a retry (failed after 5 attempts)
// ?dry_run=1 lists what would be sent; claims, writes and sends nothing.
//
// Test mode: if test_recipient (DB setting) or FORM_EMAIL_TEST_TO (env) is set,
// EVERY email goes only to that address, with no BCC, and the subject is
// prefixed [TEST].
//
// Never logs secrets, recipient addresses or form contents.

import { createHash } from 'node:crypto';
import {
  DEFAULT_FROM, DEFAULT_SITE_URL, RESEND_URL,
  escapeHtml, isAuthorized, maskEmail,
} from './reminders.js';
import { renderFormPdf, pdfFilename } from './progression-pdf.js';
import { pdfDataFromContext, deliverySkipReason, recipientEmail } from './progression-data.js';

export const DEFAULT_ADMIN_EMAIL = 'aaviles@axenrealty.com';
export const MAX_ATTEMPTS = 5;
const SEND_GAP_MS = 600;
const CLAIM_LIMIT = 50;

const isTrue = (v) => ['1', 'true', 'yes'].includes(String(v || '').toLowerCase());
const json = (status, body) => ({ status, body });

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
    headers: {
      apikey: cfg.serviceKey,
      Authorization: `Bearer ${cfg.serviceKey}`,
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  if (!res.ok) {
    if (isNotInstalled(res.status, text)) throw new NotInstalledError('form_deliveries is not installed');
    throw new UpstreamError(`Supabase request failed (${res.status}) on ${path.split('?')[0]}`);
  }
  return text ? JSON.parse(text) : null;
}

export const rpc = (fetchFn, cfg, name, args) =>
  call(fetchFn, cfg, `rpc/${name}`, { method: 'POST', body: JSON.stringify(args || {}) });

// ---------------------------------------------------------------------------
// config
// ---------------------------------------------------------------------------
export function readFormConfig(env, { dryRun = false } = {}) {
  const required = ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'];
  if (!dryRun) required.push('RESEND_API_KEY');
  const missing = required.filter(k => !String(env[k] || '').trim());
  const supabaseUrl = String(env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  if (supabaseUrl && !/^https?:\/\//i.test(supabaseUrl)) missing.push('SUPABASE_URL (must be an https URL)');
  return {
    missing,
    config: {
      supabaseUrl,
      anonKey: String(env.SUPABASE_ANON_KEY || '').trim(),
      serviceKey: String(env.SUPABASE_SERVICE_ROLE_KEY || '').trim(),
      resendKey: String(env.RESEND_API_KEY || '').trim(),
      from: String(env.REMINDER_FROM_EMAIL || '').trim() || DEFAULT_FROM,
      siteUrl: (String(env.SITE_URL || '').trim() || DEFAULT_SITE_URL).replace(/\/+$/, ''),
      testTo: String(env.FORM_EMAIL_TEST_TO || '').trim() || null,
    },
  };
}

// Inert until FORM_DELIVERY_SECRET is set, like the activity hook.
export function authorizeFormHook(authorization, env) {
  const hook = String(env.FORM_DELIVERY_SECRET || '').trim();
  const cron = String(env.CRON_SECRET || '').trim();
  if (!hook) return 'unconfigured';
  if (isAuthorized(authorization, hook)) return 'ok';
  if (cron && isAuthorized(authorization, cron)) return 'ok';
  return 'unauthorized';
}

// ---------------------------------------------------------------------------
// planning
// ---------------------------------------------------------------------------
const FORM_LABELS = {
  check_in: 'Check-in recap',
  kickoff: 'Kickoff summary',
  graduation: 'Graduation recommendation',
  escalation: 'Escalation document',
};

export function buildFormEmail({ delivery, ctx, siteUrl, testMode = false }) {
  const m = ctx.mentee || {};
  const mentor = ctx.mentor || {};
  const name = m.full_name || 'your mentee';
  const first = String(m.full_name || '').trim().split(/\s+/)[0] || 'there';
  const mentorFirst = String(mentor.full_name || '').trim().split(/\s+/)[0] || 'your mentor';
  const role = delivery.recipient_role;
  const c = ctx.source || {};
  let subject;
  let headline;
  let body;
  let link;
  let linkLabel;

  if (delivery.form_type === 'check_in') {
    const n = c.check_in_number ? ` #${c.check_in_number}` : '';
    if (role === 'mentor') {
      subject = `Check-in${n} recap: ${name}`;
      headline = `Check-in${n} recap for ${name}`;
      body = `The attached PDF is your mentor copy of this check-in, including your mentor-only notes.${c.shared_with_mentee ? '' : ' This check-in is not shared with the mentee, so they did not receive it.'}`;
    } else {
      subject = `Your check-in${n} recap from ${mentorFirst}`;
      headline = `Hi ${first}, here is your check-in${n} recap`;
      body = `${mentor.full_name || 'Your mentor'} shared this check-in with you. The attached PDF has your scores, direction, commitment and next check-in.`;
    }
  } else if (delivery.form_type === 'kickoff') {
    subject = role === 'mentor' ? `Kickoff summary: ${name}` : `Your kickoff summary from ${mentorFirst}`;
    headline = role === 'mentor' ? `Kickoff summary for ${name}` : `Hi ${first}, here is your kickoff summary`;
    body = 'The attached PDF summarizes the kickoff session: your why, expectations, systems, check-in schedule and first commitment.';
    if (role === 'mentor') body = `The attached PDF summarizes the kickoff session with ${name}.`;
  } else if (delivery.form_type === 'graduation') {
    subject = role === 'mentor' ? `Graduation approved: ${name}` : 'Congratulations on graduating!';
    headline = role === 'mentor' ? `${name} has graduated` : `Congratulations, ${first}!`;
    body = role === 'mentor'
      ? `The graduation recommendation for ${name} was approved. The attached PDF is the filled graduation recommendation form.`
      : 'Your graduation was approved. The attached PDF is your graduation recommendation form.';
  } else {
    subject = `Escalation document: ${name}`;
    headline = `Escalation document for ${name}`;
    body = 'The attached PDF is the escalation document. It is for the mentor and admin only and is never sent to the mentee.';
  }

  if (role === 'mentee') {
    link = `${siteUrl}/mentee/`;
    linkLabel = 'Open your portal';
  } else {
    link = `${siteUrl}/#/mentee/${encodeURIComponent(delivery.mentee_id)}`;
    linkLabel = 'Open in the hub';
  }
  if (testMode) subject = `[TEST -> ${role}] ${subject}`;

  const html = `<!doctype html>
<html><body style="margin:0;padding:0;background:#f4f6fb;font-family:Inter,Arial,sans-serif;">
  <div style="max-width:560px;margin:0 auto;padding:24px;">
    <div style="background:#0d1b3e;color:#c9a028;padding:16px 20px;border-radius:12px 12px 0 0;font-size:14px;letter-spacing:1px;">AXEN XCELERATE UNIVERSITY</div>
    <div style="background:#fff;padding:20px;border-radius:0 0 12px 12px;">
      <p style="margin:0 0 10px;color:#0d1b3e;font-size:17px;font-weight:600;">${escapeHtml(headline)}</p>
      <p style="margin:0 0 14px;color:#0c1424;font-size:14px;line-height:1.5;">${escapeHtml(body)}</p>
      <p style="margin:20px 0 0;"><a href="${escapeHtml(link)}" style="display:inline-block;background:#c9a028;color:#0d1b3e;text-decoration:none;font-weight:600;padding:12px 18px;border-radius:10px;">${escapeHtml(linkLabel)}</a></p>
      <p style="margin:16px 0 0;font-size:12px;color:#7a8db5;">${escapeHtml(FORM_LABELS[delivery.form_type] || 'Progression form')} from the AXEN Mentorship Hub.</p>
    </div>
  </div>
</body></html>`;
  const text = [headline, '', body, '', `${linkLabel}: ${link}`].join('\n');
  return { subject, html, text };
}

// Decide recipients for one delivery. settings: { bcc_admin, admin_email, test_recipient }
export function planRecipients(delivery, ctx, settings, envTestTo = null) {
  const skip = deliverySkipReason(delivery, ctx);
  if (skip) return { skip };
  const to = recipientEmail(delivery.recipient_role, ctx);
  if (!to) {
    return { skip: delivery.recipient_role === 'mentee' ? 'mentee has no email or portal is not active' : 'mentor has no email' };
  }
  const testTo = envTestTo || settings.test_recipient || null;
  if (testTo) return { to: testTo, bcc: [], testMode: true, intended: to };
  const admin = settings.bcc_admin === false ? null : String(settings.admin_email || DEFAULT_ADMIN_EMAIL).trim().toLowerCase();
  const bcc = admin && admin !== String(to).toLowerCase() ? [admin] : [];
  return { to, bcc, testMode: false };
}

async function sendEmail(fetchFn, cfg, { to, bcc, subject, html, text, attachments, idempotencyKey }) {
  const payload = { from: cfg.from, to: [to], subject, html, text, attachments };
  if (bcc && bcc.length) payload.bcc = bcc;
  const res = await fetchFn(RESEND_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${cfg.resendKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new UpstreamError(`Resend request failed (${res.status})`);
}

// Process claimed deliveries. Returns { results, stats, planned } .
export async function processDeliveries(deliveries, { fetchFn, cfg, settings, dryRun, sleep, log }) {
  const results = [];
  const planned = [];
  const stats = { emails: 0, skipped: 0, retry: 0, failed: 0 };
  const failures = [];
  const cache = new Map();
  let sends = 0;

  for (const d of deliveries) {
    const key = `${d.form_type}/${d.source_id}`;
    let ctx;
    try {
      if (!cache.has(key)) cache.set(key, await rpc(fetchFn, cfg, 'form_delivery_context', { p_form_type: d.form_type, p_source_id: d.source_id }));
      ctx = cache.get(key);
    } catch (err) {
      if (err instanceof NotInstalledError) throw err;
      results.push({ id: d.id, status: (d.attempts || 1) >= MAX_ATTEMPTS ? 'failed' : 'pending', note: 'could not load form' });
      stats.retry += 1;
      continue;
    }

    const plan = planRecipients(d, ctx, settings, cfg.testTo);
    if (plan.skip) {
      stats.skipped += 1;
      results.push({ id: d.id, status: 'skipped', note: plan.skip });
      planned.push({ form: d.form_type, recipient: d.recipient_role, trigger: d.trigger_kind, mentee: ctx && ctx.mentee ? ctx.mentee.full_name : null, skip: plan.skip });
      continue;
    }

    const audience = d.recipient_role === 'mentee' ? 'mentee' : 'mentor';
    let pdf;
    try {
      pdf = await renderFormPdf(d.form_type, pdfDataFromContext(ctx, audience));
    } catch (err) {
      stats.failed += 1;
      results.push({ id: d.id, status: 'failed', note: `PDF failed: ${err.message}`.slice(0, 300) });
      continue;
    }
    const filename = pdfFilename(d.form_type, { ...ctx, source: ctx.source }, audience);
    const email = buildFormEmail({ delivery: d, ctx, siteUrl: cfg.siteUrl, testMode: plan.testMode });
    planned.push({
      form: d.form_type, recipient: d.recipient_role, trigger: d.trigger_kind,
      mentee: ctx.mentee ? ctx.mentee.full_name : null,
      subject: email.subject, attachment: filename, pdf_bytes: pdf.length,
      to: maskEmail(plan.to), bcc: plan.bcc.map(maskEmail), test_mode: plan.testMode,
    });
    if (dryRun) continue;

    if (sends++ > 0) await sleep(SEND_GAP_MS);
    try {
      await sendEmail(fetchFn, cfg, {
        to: plan.to, bcc: plan.bcc, ...email,
        attachments: [{ filename, content: Buffer.from(pdf).toString('base64') }],
        idempotencyKey: `form-delivery/${d.id}`,
      });
      stats.emails += 1;
      results.push({ id: d.id, status: 'sent', note: `emailed ${d.recipient_role}${plan.bcc.length ? ' (admin bcc)' : ''}${plan.testMode ? ' [test recipient]' : ''}` });
    } catch (err) {
      const giveUp = (d.attempts || 1) >= MAX_ATTEMPTS;
      if (giveUp) stats.failed += 1; else stats.retry += 1;
      failures.push({ id: d.id, error: err.message });
      results.push({ id: d.id, status: giveUp ? 'failed' : 'pending', note: err.message });
    }
  }
  return { results, stats, planned, failures };
}

async function loadSettings(fetchFn, cfg) {
  const rows = await rpc(fetchFn, cfg, 'form_delivery_settings', {});
  const s = Array.isArray(rows) ? rows[0] : rows;
  return s || { enabled: false, bcc_admin: true, admin_email: DEFAULT_ADMIN_EMAIL, test_recipient: null };
}

export async function fetchOpenDeliveries(fetchFn, cfg, minAgeSeconds, now = new Date()) {
  const age = minAgeSeconds > 0 ? `&created_at=lte.${new Date(now.getTime() - minAgeSeconds * 1000).toISOString()}` : '';
  return call(fetchFn, cfg, `form_deliveries?select=*&status=in.(pending,processing)${age}&order=created_at.asc&limit=${CLAIM_LIMIT}`);
}

// ---------------------------------------------------------------------------
// entry point
// ---------------------------------------------------------------------------
export async function handleFormDeliveryRequest({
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

  const auth = authorizeFormHook(authorization, env);
  if (auth === 'unconfigured') {
    log('form-deliveries: FORM_DELIVERY_SECRET is not set; nothing was sent');
    return json(200, { ok: true, configured: false, deliveries: 0, emails: 0 });
  }
  if (auth !== 'ok') return json(401, { ok: false, error: 'Unauthorized' });

  const dryRun = isTrue(query.get('dry_run'));
  const minAge = Math.max(0, Math.min(86400, Number.parseInt(query.get('min_age_seconds') || '0', 10) || 0));
  const { missing, config } = readFormConfig(env, { dryRun });
  if (missing.length) {
    return json(503, { ok: false, error: `Progression form emails are not configured: missing environment variable(s) ${missing.join(', ')}. Nothing was sent.`, missing });
  }

  try {
    const settings = await loadSettings(fetchFn, config);
    // The safety-net cron respects the switch. (Rows can only be queued while
    // enabled or by the manual button, which also requires enabled.)
    if (!settings.enabled && !dryRun) {
      log('form-deliveries: feature is switched off; nothing was sent');
      return json(200, { ok: true, enabled: false, deliveries: 0, emails: 0 });
    }

    const deliveries = dryRun
      ? await fetchOpenDeliveries(fetchFn, config, minAge, now)
      : await rpc(fetchFn, config, 'claim_form_deliveries', { p_limit: CLAIM_LIMIT, p_min_age_seconds: minAge });

    if (!deliveries || !deliveries.length) {
      log('form-deliveries: no open deliveries');
      return json(200, { ok: true, dry_run: dryRun, enabled: !!settings.enabled, deliveries: 0, emails: 0 });
    }

    const out = await processDeliveries(deliveries, { fetchFn, cfg: config, settings, dryRun, sleep, log });
    if (dryRun) {
      return json(200, { ok: true, dry_run: true, enabled: !!settings.enabled, deliveries: deliveries.length, planned: out.planned });
    }
    await rpc(fetchFn, config, 'finish_form_deliveries', { p_results: out.results });
    log(`form-deliveries: ${deliveries.length} delivery(ies), ${out.stats.emails} email(s) sent, ${out.stats.skipped} skipped, ${out.stats.retry} to retry, ${out.stats.failed} failed`);
    return json(out.failures.length ? 502 : 200, { ok: out.failures.length === 0, deliveries: deliveries.length, ...out.stats });
  } catch (err) {
    if (err instanceof NotInstalledError) {
      log('form-deliveries: outbox is not installed (migration 0009); nothing was sent');
      return json(200, { ok: true, dry_run: dryRun, installed: false, deliveries: 0, emails: 0 });
    }
    const message = err instanceof UpstreamError ? err.message : 'Unexpected error';
    log(`form-deliveries: ${message}`);
    return json(502, { ok: false, error: message });
  }
}

export { NotInstalledError };
export const _hash = (s) => createHash('sha256').update(String(s)).digest('hex');
