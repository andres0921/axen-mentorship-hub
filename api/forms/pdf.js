// On-the-fly PDF download and manual "Email PDF" for progression forms.
//
// POST /api/forms/pdf  { action: 'download' | 'email', form_type, source_id, audience?, recipients? }
// Authorization: Bearer <the signed-in user's Supabase access token>
//
//   download -> application/pdf generated now (works even while emails are off)
//   email    -> queues deliveries through public.request_form_delivery() AS THE
//               CALLER (so the database checks mentor/admin rights and the
//               feature switch), then processes the queue right away.
//
// Access rules (checked here with the service role after verifying the token):
//   mentor copy: the mentee's assigned mentor, or an admin
//   mentee copy: the mentee themself, only for shared check-ins, kickoffs and
//                approved graduations; never escalations
// Never logs tokens, emails or form contents.

import { renderFormPdf, pdfFilename, FORM_TYPES } from '../_lib/progression-pdf.js';
import { pdfDataFromContext, deliverySkipReason } from '../_lib/progression-data.js';
import { readFormConfig, processDeliveries, rpc } from '../_lib/form-deliveries.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function send(res, status, body, headers = {}) {
  res.statusCode = status;
  for (const [k, v] of Object.entries({ 'Cache-Control': 'no-store', ...headers })) res.setHeader(k, v);
  if (Buffer.isBuffer(body)) return res.end(body);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  return res.end(JSON.stringify(body));
}

async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') { try { return JSON.parse(req.body); } catch { return {}; } }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const text = Buffer.concat(chunks).toString('utf8');
  try { return text ? JSON.parse(text) : {}; } catch { return {}; }
}

async function sb(fetchFn, cfg, path, { key, token, ...init } = {}) {
  const res = await fetchFn(`${cfg.supabaseUrl}${path}`, {
    ...init,
    headers: { apikey: key, Authorization: `Bearer ${token || key}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  return { ok: res.ok, status: res.status, data };
}

export async function handleFormsRequest({
  method, authorization, body, env = {}, fetch: fetchFn = globalThis.fetch,
  sleep = (ms) => new Promise(r => setTimeout(r, ms)), log = () => {},
}) {
  if (method !== 'POST') return { status: 405, body: { ok: false, error: 'Use POST.' } };
  const m = /^Bearer\s+(\S+)$/i.exec(String(authorization || '').trim());
  if (!m) return { status: 401, body: { ok: false, error: 'Sign in required.' } };
  const userToken = m[1];

  const { missing, config } = readFormConfig(env, { dryRun: true });
  if (missing.length) return { status: 503, body: { ok: false, error: 'PDF forms are not configured on the server.' } };

  const action = body && body.action === 'email' ? 'email' : 'download';
  const formType = body && body.form_type;
  const sourceId = body && body.source_id;
  if (!FORM_TYPES.includes(formType) || !UUID.test(String(sourceId || ''))) {
    return { status: 400, body: { ok: false, error: 'Unknown form.' } };
  }

  // 1. who is calling
  const userRes = await sb(fetchFn, config, '/auth/v1/user', { key: config.serviceKey, token: userToken });
  const uid = userRes.ok && userRes.data && userRes.data.id;
  if (!uid) return { status: 401, body: { ok: false, error: 'Your session has expired. Sign in again.' } };

  const prof = await sb(fetchFn, config, `/rest/v1/profiles?select=role&id=eq.${encodeURIComponent(uid)}`, { key: config.serviceKey });
  const role = prof.ok && prof.data && prof.data[0] ? prof.data[0].role : null;

  // 2. the form
  let ctx;
  try {
    ctx = await rpc(fetchFn, config, 'form_delivery_context', { p_form_type: formType, p_source_id: sourceId });
  } catch (err) {
    log('forms: could not load form');
    return { status: 502, body: { ok: false, error: 'Could not load this form.' } };
  }
  if (!ctx || !ctx.source) return { status: 404, body: { ok: false, error: 'Form not found.' } };

  const menteeId = ctx.mentee && ctx.mentee.id;
  const mentorId = ctx.mentee && ctx.mentee.mentor_user_id;
  const isAdmin = role === 'admin';
  const isMentor = !!mentorId && mentorId === uid && (role === 'mentor' || isAdmin);
  const menteeRow = await sb(fetchFn, config, `/rest/v1/mentees?select=mentee_user_id&id=eq.${encodeURIComponent(menteeId)}`, { key: config.serviceKey });
  const isMentee = !!(menteeRow.ok && menteeRow.data && menteeRow.data[0] && menteeRow.data[0].mentee_user_id === uid);
  const staff = isAdmin || isMentor;

  if (action === 'download') {
    let audience = body.audience === 'mentee' ? 'mentee' : (body.audience === 'mentor' ? 'mentor' : (staff ? 'mentor' : 'mentee'));
    if (audience === 'mentor' && !staff) return { status: 403, body: { ok: false, error: 'Not allowed.' } };
    if (!staff && !isMentee) return { status: 403, body: { ok: false, error: 'Not allowed.' } };
    if (audience === 'mentee') {
      const skip = deliverySkipReason({ recipient_role: 'mentee' }, ctx);
      // Staff may preview the mentee copy of an unshared check-in; the mentee may not.
      if (skip && !(staff && skip === 'check-in is not shared with the mentee')) {
        return { status: 403, body: { ok: false, error: skip } };
      }
    }
    if (formType === 'escalation' && !staff) return { status: 403, body: { ok: false, error: 'Not allowed.' } };
    if (formType === 'graduation' && ctx.source.status !== 'approved' && !staff) {
      return { status: 403, body: { ok: false, error: 'Not allowed.' } };
    }
    const pdf = await renderFormPdf(formType, pdfDataFromContext(ctx, audience));
    return {
      status: 200,
      body: Buffer.from(pdf),
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${pdfFilename(formType, ctx, audience)}"`,
      },
    };
  }

  // email
  if (!staff) return { status: 403, body: { ok: false, error: 'Only the mentor or admin can email this form.' } };
  const recipients = Array.isArray(body.recipients) ? body.recipients.filter(r => r === 'mentor' || r === 'mentee') : null;
  const reqRes = await sb(fetchFn, config, '/rest/v1/rpc/request_form_delivery', {
    key: config.anonKey || config.serviceKey,
    token: userToken,
    method: 'POST',
    body: JSON.stringify({ p_form_type: formType, p_source_id: sourceId, p_recipients: recipients && recipients.length ? recipients : null }),
  });
  if (!reqRes.ok) {
    const msg = reqRes.data && (reqRes.data.message || reqRes.data.hint);
    const notInstalled = reqRes.status === 404 || (reqRes.data && reqRes.data.code === 'PGRST202');
    return { status: notInstalled ? 503 : 400, body: { ok: false, error: notInstalled ? 'Progression form emails are not installed yet (migration 0009).' : (msg || 'Could not queue this email.') } };
  }
  const queued = reqRes.data || {};

  // Process the queue now so the email goes out without waiting for the dispatcher.
  let sent = null;
  if (config.resendKey) {
    try {
      const rows = await rpc(fetchFn, config, 'form_delivery_settings', {});
      const settings = (Array.isArray(rows) ? rows[0] : rows) || { enabled: false };
      if (settings.enabled) {
        const claimed = await rpc(fetchFn, config, 'claim_form_deliveries', { p_limit: 20, p_min_age_seconds: 0 });
        if (claimed && claimed.length) {
          const out = await processDeliveries(claimed, { fetchFn, cfg: config, settings, dryRun: false, sleep, log });
          await rpc(fetchFn, config, 'finish_form_deliveries', { p_results: out.results });
          sent = out.stats;
        }
      }
    } catch (err) {
      log('forms: queued, but immediate send failed; the dispatcher/cron will retry');
    }
  }
  return { status: 200, body: { ok: true, ...queued, sent } };
}

export default async function handler(req, res) {
  try {
    const body = req.method === 'POST' ? await readBody(req) : {};
    const result = await handleFormsRequest({
      method: req.method,
      authorization: req.headers && req.headers.authorization,
      body,
      env: process.env,
      log: (msg) => console.log(msg),
    });
    return send(res, result.status, result.body, result.headers || {});
  } catch (err) {
    console.log('forms: unexpected error');
    return send(res, 500, { ok: false, error: 'Unexpected error.' });
  }
}
