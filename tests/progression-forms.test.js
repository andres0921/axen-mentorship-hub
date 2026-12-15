import { describe, it, expect, vi } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { renderFormPdf, pdfFilename, pdfSafe } from '../api/_lib/progression-pdf.js';
import { pdfDataFromContext, deliverySkipReason, recipientEmail } from '../api/_lib/progression-data.js';
import { planRecipients, handleFormDeliveryRequest, buildFormEmail } from '../api/_lib/form-deliveries.js';
import { handleFormsRequest } from '../api/forms/pdf.js';

// Pull text out of a pdf-lib PDF by inflating content streams and decoding the
// hex TJ strings (good enough to assert which fields appear).
import { inflateSync } from 'node:zlib';
function pdfText(bytes) {
  const buf = Buffer.from(bytes);
  let out = '';
  let idx = 0;
  while (true) {
    const s = buf.indexOf('stream', idx);
    if (s < 0) break;
    let start = s + 6;
    if (buf[start] === 0x0d) start++;
    if (buf[start] === 0x0a) start++;
    const e = buf.indexOf('endstream', start);
    if (e < 0) break;
    let content;
    try { content = inflateSync(buf.subarray(start, e)).toString('latin1'); } catch { content = buf.subarray(start, e).toString('latin1'); }
    for (const m of content.matchAll(/<([0-9A-Fa-f]+)>\s*Tj/g)) out += Buffer.from(m[1], 'hex').toString('latin1') + '\n';
    idx = e + 9;
  }
  return out;
}

const mentee = { id: '11111111-1111-1111-1111-111111111111', full_name: 'Jordan Sample', email: 'jordan@example.com', portal_access: 'active', mentor_user_id: 'mentor-1', status: 'active' };
const mentor = { id: 'mentor-1', full_name: 'Taylor Mentor', email: 'taylor@example.com' };
const checkInCtx = {
  form_type: 'check_in',
  source: { id: 'c1', check_in_number: 2, date: '2026-12-08', shared_with_mentee: true, total_closed: 1, resources_directed_to: ['deal_desk'], created_at: '2026-12-08T10:00:00Z' },
  private: { general_assessment_notes: 'PRIVATE-ASSESS', verification_notes: 'PRIVATE-VERIFY', escalation_flag: true, escalation_notes: 'PRIVATE-ESC' },
  history: [],
  mentee, mentor, graduation_closed_required: 4,
};

describe('progression PDFs', () => {
  it('mentor copy includes private notes; mentee copy never does', async () => {
    const mentorPdf = pdfText(await renderFormPdf('check_in', pdfDataFromContext(checkInCtx, 'mentor')));
    const menteePdf = pdfText(await renderFormPdf('check_in', pdfDataFromContext(checkInCtx, 'mentee')));
    expect(mentorPdf).toContain('PRIVATE-ASSESS');
    expect(mentorPdf).toContain('PRIVATE-VERIFY');
    expect(mentorPdf).toContain('Escalation required');
    expect(menteePdf).not.toContain('PRIVATE-ASSESS');
    expect(menteePdf).not.toContain('PRIVATE-VERIFY');
    expect(menteePdf).not.toContain('PRIVATE-ESC');
    expect(menteePdf).not.toContain('mentor only');
    expect(menteePdf).toContain('Jordan Sample');
    expect(menteePdf).toContain('1 of 4 closed toward graduation');
    expect(menteePdf).toContain('Deal Desk');
    expect(menteePdf).toContain('Mentor Signature');
  });

  it('graduation mentee copy omits the admin review note', async () => {
    const ctx = { form_type: 'graduation', source: { status: 'approved', review_note: 'ADMIN-NOTE', closed_transactions: [] }, mentee, mentor };
    const mentorPdf = pdfText(await renderFormPdf('graduation', pdfDataFromContext(ctx, 'mentor')));
    const menteePdf = pdfText(await renderFormPdf('graduation', pdfDataFromContext(ctx, 'mentee')));
    expect(mentorPdf).toContain('ADMIN-NOTE');
    expect(menteePdf).not.toContain('ADMIN-NOTE');
    expect(menteePdf).toContain('Approved - Student Graduation Confirmed');
  });

  it('escalation PDF refuses a mentee audience', async () => {
    await expect(renderFormPdf('escalation', { audience: 'mentee', escalation: {}, mentee, mentor })).rejects.toThrow(/never shared/);
  });

  it('produces valid PDFs and handles unicode text', async () => {
    const bytes = await renderFormPdf('kickoff', { kickoff: { student_why_notes: 'Smart “quotes” — dash • bullet 日本語' }, mentee, mentor, audience: 'mentee' });
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBeGreaterThanOrEqual(1);
    expect(pdfSafe('a — b')).toBe('a - b');
    expect(pdfFilename('check_in', checkInCtx, 'mentor')).toBe('AXU-M9-Check-In-2-jordan-sample-2026-12-08-mentor-copy.pdf');
  });
});

describe('delivery rules', () => {
  it('never sends escalations or unshared check-ins to the mentee', () => {
    expect(deliverySkipReason({ recipient_role: 'mentee' }, { form_type: 'escalation', source: {} })).toMatch(/never/);
    expect(deliverySkipReason({ recipient_role: 'mentee' }, { form_type: 'check_in', source: { shared_with_mentee: false } })).toMatch(/not shared/);
    expect(deliverySkipReason({ recipient_role: 'mentor' }, { form_type: 'check_in', source: { shared_with_mentee: false } })).toBeNull();
    expect(deliverySkipReason({ recipient_role: 'mentee' }, { form_type: 'graduation', source: { status: 'submitted' } })).toMatch(/not approved/);
  });

  it('BCCs the admin unless disabled or the admin is the recipient', () => {
    const d = { recipient_role: 'mentor', form_type: 'check_in' };
    expect(planRecipients(d, checkInCtx, { bcc_admin: true, admin_email: 'aaviles@axenrealty.com' }).bcc).toEqual(['aaviles@axenrealty.com']);
    expect(planRecipients(d, checkInCtx, { bcc_admin: false }).bcc).toEqual([]);
    const adminMentor = { ...checkInCtx, mentor: { ...mentor, email: 'aaviles@axenrealty.com' } };
    expect(planRecipients(d, adminMentor, { bcc_admin: true }).bcc).toEqual([]);
  });

  it('test recipient redirects everything with no BCC', () => {
    const p = planRecipients({ recipient_role: 'mentee', form_type: 'check_in' }, checkInCtx, { bcc_admin: true, test_recipient: 'test@example.com' });
    expect(p.to).toBe('test@example.com');
    expect(p.bcc).toEqual([]);
    expect(p.testMode).toBe(true);
    const e = buildFormEmail({ delivery: { recipient_role: 'mentee', form_type: 'check_in', mentee_id: mentee.id }, ctx: checkInCtx, siteUrl: 'https://x', testMode: true });
    expect(e.subject.startsWith('[TEST -> mentee]')).toBe(true);
  });

  it('mentee without active portal gets nothing', () => {
    expect(recipientEmail('mentee', { mentee: { ...mentee, portal_access: 'revoked' } })).toBeNull();
  });
});

// ---- hook ---------------------------------------------------------------
function fakeFetch(routes, calls) {
  return async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, init });
    for (const [match, handler] of routes) {
      if (u.includes(match)) {
        const r = await handler(init);
        return { ok: r.status < 300, status: r.status, text: async () => JSON.stringify(r.body ?? null), json: async () => r.body };
      }
    }
    return { ok: false, status: 500, text: async () => '{}', json: async () => ({}) };
  };
}

const env = { SUPABASE_URL: 'https://db.example.com', SUPABASE_SERVICE_ROLE_KEY: 'svc', RESEND_API_KEY: 're', FORM_DELIVERY_SECRET: 'hook', CRON_SECRET: 'cron' };

describe('form delivery hook', () => {
  it('is inert until FORM_DELIVERY_SECRET is set', async () => {
    const r = await handleFormDeliveryRequest({ authorization: 'Bearer cron', env: { ...env, FORM_DELIVERY_SECRET: '' }, fetch: vi.fn() });
    expect(r.body.configured).toBe(false);
  });

  it('rejects bad secrets', async () => {
    const r = await handleFormDeliveryRequest({ authorization: 'Bearer nope', env, fetch: vi.fn() });
    expect(r.status).toBe(401);
  });

  it('sends nothing while the feature is off', async () => {
    const calls = [];
    const fetch = fakeFetch([['rpc/form_delivery_settings', () => ({ status: 200, body: [{ enabled: false }] })]], calls);
    const r = await handleFormDeliveryRequest({ authorization: 'Bearer hook', env, fetch });
    expect(r.body.enabled).toBe(false);
    expect(calls.some(c => c.url.includes('claim_form_deliveries'))).toBe(false);
  });

  it('reports not installed before migration 0009', async () => {
    const fetch = fakeFetch([['rpc/form_delivery_settings', () => ({ status: 404, body: { code: 'PGRST202' } })]], []);
    const r = await handleFormDeliveryRequest({ authorization: 'Bearer hook', env, fetch });
    expect(r.body.installed).toBe(false);
  });

  it('sends the mentor copy with PDF attachment and admin BCC, skips mentee for unshared check-ins', async () => {
    const calls = [];
    const deliveries = [
      { id: 'd1', mentee_id: mentee.id, form_type: 'check_in', source_id: 'c1', recipient_role: 'mentor', trigger_kind: 'created', attempts: 1 },
      { id: 'd2', mentee_id: mentee.id, form_type: 'check_in', source_id: 'c2', recipient_role: 'mentee', trigger_kind: 'created', attempts: 1 },
    ];
    const fetch = fakeFetch([
      ['rpc/form_delivery_settings', () => ({ status: 200, body: [{ enabled: true, bcc_admin: true, admin_email: 'aaviles@axenrealty.com', test_recipient: null }] })],
      ['rpc/claim_form_deliveries', () => ({ status: 200, body: deliveries })],
      ['rpc/form_delivery_context', (init) => {
        const a = JSON.parse(init.body);
        return { status: 200, body: a.p_source_id === 'c1' ? checkInCtx : { ...checkInCtx, source: { ...checkInCtx.source, id: 'c2', shared_with_mentee: false } } };
      }],
      ['rpc/finish_form_deliveries', () => ({ status: 200, body: 2 })],
      ['api.resend.com', () => ({ status: 200, body: { id: 'msg' } })],
    ], calls);
    const r = await handleFormDeliveryRequest({ authorization: 'Bearer hook', env, fetch, sleep: async () => {} });
    expect(r.body.emails).toBe(1);
    expect(r.body.skipped).toBe(1);
    const sent = calls.filter(c => c.url.includes('api.resend.com')).map(c => JSON.parse(c.init.body));
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toEqual(['taylor@example.com']);
    expect(sent[0].bcc).toEqual(['aaviles@axenrealty.com']);
    expect(sent[0].attachments[0].filename).toMatch(/mentor-copy\.pdf$/);
    expect(Buffer.from(sent[0].attachments[0].content, 'base64').subarray(0, 4).toString()).toBe('%PDF');
    expect(pdfText(Buffer.from(sent[0].attachments[0].content, 'base64'))).toContain('PRIVATE-ASSESS');
    const fin = JSON.parse(calls.find(c => c.url.includes('finish_form_deliveries')).init.body);
    expect(fin.p_results.find(x => x.id === 'd2').status).toBe('skipped');
  });

  it('dry run claims, writes and sends nothing', async () => {
    const calls = [];
    const fetch = fakeFetch([
      ['rpc/form_delivery_settings', () => ({ status: 200, body: [{ enabled: true, bcc_admin: true }] })],
      ['form_deliveries?select=', () => ({ status: 200, body: [{ id: 'd1', mentee_id: mentee.id, form_type: 'check_in', source_id: 'c1', recipient_role: 'mentee', trigger_kind: 'created' }] })],
      ['rpc/form_delivery_context', () => ({ status: 200, body: checkInCtx })],
    ], calls);
    const r = await handleFormDeliveryRequest({ authorization: 'Bearer cron', query: new URLSearchParams('dry_run=1'), env, fetch });
    expect(r.body.dry_run).toBe(true);
    expect(r.body.planned[0].to).toBe('j***@example.com');
    expect(calls.some(c => c.url.includes('claim_') || c.url.includes('finish_') || c.url.includes('resend'))).toBe(false);
  });
});

describe('download / email API', () => {
  const users = { 'tok-mentor': 'mentor-1', 'tok-mentee': 'mentee-user', 'tok-other': 'mentor-2', 'tok-admin': 'admin-1' };
  const roles = { 'mentor-1': 'mentor', 'mentor-2': 'mentor', 'admin-1': 'admin', 'mentee-user': 'mentee' };
  function api(ctx) {
    const calls = [];
    const fetch = async (url, init = {}) => {
      const u = String(url);
      calls.push({ url: u, init });
      const ok = (body, status = 200) => ({ ok: status < 300, status, text: async () => JSON.stringify(body) });
      if (u.includes('/auth/v1/user')) {
        const tok = String(init.headers.Authorization).replace('Bearer ', '');
        return users[tok] ? ok({ id: users[tok] }) : ok({}, 401);
      }
      if (u.includes('/rest/v1/profiles')) {
        const id = decodeURIComponent(/id=eq\.([^&]+)/.exec(u)[1]);
        return ok([{ role: roles[id] }]);
      }
      if (u.includes('/rest/v1/mentees')) return ok([{ mentee_user_id: 'mentee-user' }]);
      if (u.includes('rpc/form_delivery_context')) return ok(ctx);
      return ok({}, 404);
    };
    return { fetch, calls };
  }

  it('mentor downloads the mentor copy with private notes', async () => {
    const { fetch } = api(checkInCtx);
    const r = await handleFormsRequest({ method: 'POST', authorization: 'Bearer tok-mentor', body: { action: 'download', form_type: 'check_in', source_id: 'cccccccc-0000-0000-0000-000000000001' }, env, fetch });
    expect(r.status).toBe(200);
    expect(r.headers['Content-Type']).toBe('application/pdf');
    expect(pdfText(r.body)).toContain('PRIVATE-ASSESS');
  });

  it('mentee downloads only the mentee copy', async () => {
    const { fetch } = api(checkInCtx);
    const r = await handleFormsRequest({ method: 'POST', authorization: 'Bearer tok-mentee', body: { action: 'download', form_type: 'check_in', source_id: 'cccccccc-0000-0000-0000-000000000001' }, env, fetch });
    expect(r.status).toBe(200);
    expect(pdfText(r.body)).not.toContain('PRIVATE-ASSESS');
    const r2 = await handleFormsRequest({ method: 'POST', authorization: 'Bearer tok-mentee', body: { action: 'download', form_type: 'check_in', source_id: 'cccccccc-0000-0000-0000-000000000001', audience: 'mentor' }, env, fetch });
    expect(r2.status).toBe(403);
  });

  it('mentee cannot download an unshared check-in or any escalation', async () => {
    const unshared = { ...checkInCtx, source: { ...checkInCtx.source, shared_with_mentee: false } };
    let r = await handleFormsRequest({ method: 'POST', authorization: 'Bearer tok-mentee', body: { action: 'download', form_type: 'check_in', source_id: 'cccccccc-0000-0000-0000-000000000001' }, env, fetch: api(unshared).fetch });
    expect(r.status).toBe(403);
    r = await handleFormsRequest({ method: 'POST', authorization: 'Bearer tok-mentee', body: { action: 'download', form_type: 'escalation', source_id: 'cccccccc-0000-0000-0000-000000000001' }, env, fetch: api({ form_type: 'escalation', source: {}, mentee, mentor }).fetch });
    expect(r.status).toBe(403);
  });

  it('another mentor cannot download', async () => {
    const { fetch } = api(checkInCtx);
    const r = await handleFormsRequest({ method: 'POST', authorization: 'Bearer tok-other', body: { action: 'download', form_type: 'check_in', source_id: 'cccccccc-0000-0000-0000-000000000001' }, env, fetch });
    expect(r.status).toBe(403);
  });

  it('requires a session', async () => {
    const r = await handleFormsRequest({ method: 'POST', authorization: '', body: {}, env, fetch: vi.fn() });
    expect(r.status).toBe(401);
  });
});
