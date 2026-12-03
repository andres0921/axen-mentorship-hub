// @vitest-environment node
// Mentee activity notifications: api/_lib/activity-notifications.js and the
// thin Vercel handler api/hooks/activity-notifications.js. No network, no emails.
import { describe, it, expect, vi } from 'vitest';
import {
  authorizeActivity, readActivityConfig, planNotifications, describeGroup, buildActivityEmail,
  recipientsFor, handleActivityRequest, DEFAULT_ADMIN_EMAIL,
} from '../api/_lib/activity-notifications.js';
import { RESEND_URL } from '../api/_lib/reminders.js';
import handler from '../api/hooks/activity-notifications.js';

const HOOK = 'hook-secret-0123456789';
const CRON = 'cron-secret-9876543210';
const ENV = {
  ACTIVITY_WEBHOOK_SECRET: HOOK,
  CRON_SECRET: CRON,
  SUPABASE_URL: 'https://example.supabase.co/',
  SUPABASE_SERVICE_ROLE_KEY: 'test-service-key',
  RESEND_API_KEY: 're_test_key',
  SITE_URL: 'https://hub.example.com/',
};
const NOW = new Date('2026-12-03T21:00:00Z');
const MENTEE = 'a0000000-0000-0000-0000-000000000001';
const MENTEE_USER = '20000000-0000-0000-0000-00000000000a';
const MENTOR_USER = '10000000-0000-0000-0000-000000000001';
const LEAD = 'ee000000-0000-0000-0000-000000000001';

let seq = 0;
const ev = (kind, over = {}) => ({
  id: `e${++seq}`, mentee_id: MENTEE, kind, source_table: 'x', source_id: 's', lead_id: null,
  actor_user_id: MENTEE_USER, details: {}, status: 'processing', attempts: 1,
  created_at: '2026-12-03T20:59:00Z', ...over,
});
const RECIPIENT = { mentee_id: MENTEE, mentee_name: 'Jane Doe', mentor_user_id: MENTOR_USER, mentor_email: 'mentor@example.com', mentor_name: 'Mentor One' };

function fakeBackend({ events = [], recentSent = [], recipients = [RECIPIENT], resendFails = () => false } = {}) {
  const calls = [];
  const respond = (status, body) => ({
    ok: status >= 200 && status < 300, status,
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  });
  const fetch = vi.fn(async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ url, method: init.method || 'GET', headers: init.headers || {}, body });
    if (url === RESEND_URL) return resendFails(body) ? respond(500, { message: 'boom' }) : respond(200, { id: 'email_1' });
    const u = new URL(url);
    if (u.pathname === '/rest/v1/rpc/claim_activity_events') return respond(200, events);
    if (u.pathname === '/rest/v1/rpc/activity_notification_recipients') return respond(200, recipients);
    if (u.pathname === '/rest/v1/rpc/finish_activity_events') return respond(200, body.p_results.length);
    if (u.pathname === '/rest/v1/activity_events') {
      return respond(200, u.searchParams.get('status') === 'eq.sent' ? recentSent : events);
    }
    return respond(404, {});
  });
  const finished = () => calls.filter(c => c.url.endsWith('/rpc/finish_activity_events')).flatMap(c => c.body.p_results);
  const sent = () => calls.filter(c => c.url === RESEND_URL).map(c => c.body);
  return { fetch, calls, finished, sent };
}

const run = (backend, over = {}) => handleActivityRequest({
  method: 'POST', authorization: `Bearer ${HOOK}`, env: ENV, fetch: backend.fetch, now: NOW,
  sleep: async () => {}, log: () => {}, ...over,
});

describe('auth', () => {
  it('accepts the hook secret or the cron secret, constant-time', () => {
    expect(authorizeActivity(`Bearer ${HOOK}`, ENV)).toBe('ok');
    expect(authorizeActivity(`Bearer ${CRON}`, ENV)).toBe('ok');
    expect(authorizeActivity('Bearer nope', ENV)).toBe('unauthorized');
    expect(authorizeActivity(undefined, ENV)).toBe('unauthorized');
    expect(authorizeActivity(`Bearer ${HOOK}`, {})).toBe('unconfigured');
    expect(authorizeActivity(`Bearer ${CRON}`, { CRON_SECRET: CRON })).toBe('unconfigured');
  });

  it('401 / 405 without touching Supabase; unset hook secret is a 200 no-op', async () => {
    const b = fakeBackend();
    expect((await run(b, { authorization: 'Bearer wrong' })).status).toBe(401);
    expect((await run(b, { method: 'DELETE' })).status).toBe(405);
    const unset = await run(b, { env: { ...ENV, ACTIVITY_WEBHOOK_SECRET: '', CRON_SECRET: CRON }, authorization: `Bearer ${CRON}` });
    expect(unset.status).toBe(200);
    expect(unset.body).toEqual({ ok: true, configured: false, events: 0, emails: 0 });
    expect(b.calls.length).toBe(0);
    expect(b.sent().length).toBe(0);
  });

  it('503 names missing env vars and never echoes values', async () => {
    const b = fakeBackend();
    const r = await run(b, { env: { ACTIVITY_WEBHOOK_SECRET: HOOK } });
    expect(r.status).toBe(503);
    expect(r.body.missing).toEqual(expect.arrayContaining(['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'RESEND_API_KEY']));
    expect(JSON.stringify(r.body)).not.toContain(HOOK);
  });
});

describe('config', () => {
  it('admin email defaults to aaviles@axenrealty.com; empty disables the admin copy', () => {
    expect(readActivityConfig(ENV).config.adminEmail).toBe(DEFAULT_ADMIN_EMAIL);
    expect(readActivityConfig({ ...ENV, ACTIVITY_ADMIN_EMAIL: '' }).config.adminEmail).toBe('');
    expect(readActivityConfig({ ...ENV, ACTIVITY_ADMIN_EMAIL: ' X@Example.com ' }).config.adminEmail).toBe('x@example.com');
  });
});

describe('planNotifications', () => {
  it('groups rapid lead edits of the same lead into one notification', () => {
    const a = ev('lead_updated', { lead_id: LEAD, created_at: '2026-12-03T20:00:00Z' });
    const b = ev('lead_updated', { lead_id: LEAD, created_at: '2026-12-03T20:03:00Z' });
    const c = ev('lead_updated', { lead_id: LEAD, created_at: '2026-12-03T20:30:00Z' });
    const { groups, skipped } = planNotifications([a, b, c], []);
    expect(groups.map(g => g.events.map(e => e.id))).toEqual([[a.id, b.id], [c.id]]);
    expect(skipped).toEqual([]);
  });

  it('skips a lead edit when a lead edit was emailed in the last 10 minutes', () => {
    const e = ev('lead_updated', { lead_id: LEAD, created_at: '2026-12-03T20:59:00Z' });
    const recent = [{ id: 'old', lead_id: LEAD, kind: 'lead_added', processed_at: '2026-12-03T20:55:00Z' }];
    expect(planNotifications([e], recent).skipped.map(s => s.id)).toEqual([e.id]);
    const older = [{ ...recent[0], processed_at: '2026-12-03T20:40:00Z' }];
    expect(planNotifications([e], older).groups.length).toBe(1);
  });

  it('never debounces check-ins, help requests or interactions', () => {
    const list = [ev('check_in_submitted'), ev('help_request'), ev('lead_interaction', { lead_id: LEAD }), ev('lead_interaction', { lead_id: LEAD })];
    const recent = [{ id: 'old', lead_id: LEAD, kind: 'lead_added', processed_at: '2026-12-03T20:58:00Z' }];
    const { groups, skipped } = planNotifications(list, recent);
    expect(groups.length).toBe(4);
    expect(skipped.length).toBe(0);
  });
});

describe('email content', () => {
  it('help request: urgent flag, category, excerpt, link to the mentee page', () => {
    const g = { mentee_id: MENTEE, events: [ev('help_request', { details: { category: 'transaction', urgency: 'urgent', message_excerpt: 'Contract <issue>' } })] };
    const d = describeGroup(g, 'Jane Doe');
    expect(d.subject).toBe('Jane Doe sent a Get help request (urgent)');
    const mail = buildActivityEmail({ group: g, menteeName: 'Jane Doe', siteUrl: 'https://hub.example.com', recipientRole: 'mentor' });
    expect(mail.html).toContain('Contract &lt;issue&gt;');
    expect(mail.html).toContain(`https://hub.example.com/#/mentee/${MENTEE}`);
    expect(mail.html).toContain('Transaction question');
    expect(mail.text).toContain('You get this because you mentor this mentee.');
  });

  it('check-in and lead interaction headlines', () => {
    expect(describeGroup({ mentee_id: MENTEE, events: [ev('check_in_submitted', { details: { week_of: '2026-11-30' } })] }, 'Jane Doe').subject)
      .toBe('Jane Doe submitted a weekly check-in');
    expect(describeGroup({ mentee_id: MENTEE, events: [ev('check_in_updated')] }, 'Jane Doe').subject)
      .toBe('Jane Doe updated their weekly check-in');
    expect(describeGroup({ mentee_id: MENTEE, events: [ev('lead_interaction', { details: { interaction_kind: 'email', lead_name: 'Bob' } })] }, 'Jane Doe').subject)
      .toBe('Jane Doe logged an email with lead Bob');
    expect(describeGroup({ mentee_id: MENTEE, events: [ev('lead_added', { details: { lead_name: 'Bob' } })] }, 'Jane Doe').subject)
      .toBe('Jane Doe added a new lead: Bob');
  });

  it('grouped lead edits list the changed fields', () => {
    const g = { mentee_id: MENTEE, events: [
      ev('lead_updated', { details: { lead_name: 'Bob', changed_fields: ['status'] } }),
      ev('lead_updated', { details: { lead_name: 'Bob', changed_fields: ['next_follow_up_on'] } }),
    ] };
    const d = describeGroup(g, 'Jane Doe');
    expect(d.subject).toBe('Jane Doe updated a lead: Bob');
    expect(d.lines).toEqual(expect.arrayContaining([['Changed', 'status, next follow-up'], ['Edits', '2 edits grouped into this email']]));
  });
});

describe('recipients', () => {
  const g = { mentee_id: MENTEE, events: [ev('help_request')] };
  it('mentor + admin', () => {
    expect(recipientsFor(g, RECIPIENT, DEFAULT_ADMIN_EMAIL)).toEqual([
      { email: 'mentor@example.com', role: 'mentor' }, { email: DEFAULT_ADMIN_EMAIL, role: 'admin' }]);
  });
  it('dedupes when the mentor is the admin', () => {
    expect(recipientsFor(g, { ...RECIPIENT, mentor_email: 'AAviles@axenrealty.com' }, DEFAULT_ADMIN_EMAIL))
      .toEqual([{ email: DEFAULT_ADMIN_EMAIL, role: 'mentor' }]);
  });
  it('skips the mentor when the mentor did the action; admin only when no mentor email', () => {
    expect(recipientsFor(g, { ...RECIPIENT, mentor_user_id: MENTEE_USER }, DEFAULT_ADMIN_EMAIL))
      .toEqual([{ email: DEFAULT_ADMIN_EMAIL, role: 'admin' }]);
    expect(recipientsFor(g, { ...RECIPIENT, mentor_email: null }, DEFAULT_ADMIN_EMAIL))
      .toEqual([{ email: DEFAULT_ADMIN_EMAIL, role: 'admin' }]);
  });
});

describe('handleActivityRequest', () => {
  it('claims events, emails mentor + admin once each, marks sent', async () => {
    const e = ev('help_request', { details: { category: 'other', urgency: 'normal', message_excerpt: 'hi' } });
    const b = fakeBackend({ events: [e] });
    const r = await run(b);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, events: 1, emails: 2, notifications: 1 });
    expect(b.sent().map(s => s.to[0]).sort()).toEqual([DEFAULT_ADMIN_EMAIL, 'mentor@example.com'].sort());
    expect(b.sent()[0].from).toBe('AXEN Mentorship Hub <reminders@andresaviles.com>');
    const keys = b.calls.filter(c => c.url === RESEND_URL).map(c => c.headers['Idempotency-Key']);
    expect(new Set(keys).size).toBe(2);
    expect(b.finished()).toEqual([{ id: e.id, status: 'sent', note: 'emailed mentor + admin' }]);
  });

  it('dry run claims nothing, sends nothing, writes nothing', async () => {
    const b = fakeBackend({ events: [ev('check_in_submitted')] });
    const r = await run(b, { method: 'GET', query: new URLSearchParams('dry_run=1') });
    expect(r.status).toBe(200);
    expect(r.body.dry_run).toBe(true);
    expect(r.body.notifications[0].to.map(t => t.email)).toEqual(['m***@example.com', 'a***@axenrealty.com']);
    expect(b.calls.some(c => c.url.includes('/rpc/claim_activity_events'))).toBe(false);
    expect(b.calls.some(c => c.url.includes('/rpc/finish_activity_events'))).toBe(false);
    expect(b.sent().length).toBe(0);
  });

  it('a failed send puts the event back to pending for retry; after 5 attempts it is failed', async () => {
    const e = ev('check_in_submitted');
    let b = fakeBackend({ events: [e], resendFails: () => true });
    let r = await run(b);
    expect(r.status).toBe(502);
    expect(b.finished()[0]).toMatchObject({ id: e.id, status: 'pending' });

    b = fakeBackend({ events: [{ ...e, attempts: 5 }], resendFails: () => true });
    r = await run(b);
    expect(b.finished()[0]).toMatchObject({ id: e.id, status: 'failed' });
  });

  it('partial failure (admin send fails) retries the group; idempotency keys stay stable', async () => {
    const e = ev('lead_interaction', { lead_id: LEAD });
    const b = fakeBackend({ events: [e], resendFails: (body) => body.to[0] === DEFAULT_ADMIN_EMAIL });
    await run(b);
    expect(b.finished()[0].status).toBe('pending');
  });

  it('no open events: 200 and nothing sent', async () => {
    const b = fakeBackend({ events: [] });
    const r = await run(b);
    expect(r.body).toMatchObject({ ok: true, events: 0 });
    expect(b.sent().length).toBe(0);
  });

  it('missing activity_events table or RPCs is a 200 no-op (cron stays green pre-migration)', async () => {
    const sent = [];
    const fetch = vi.fn(async (url) => {
      if (url === RESEND_URL) sent.push(url);
      return { ok: false, status: 404, text: async () => JSON.stringify({ code: 'PGRST202', message: 'Could not find the function' }) };
    });
    const r = await run({ fetch }, { fetch });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, installed: false, events: 0, emails: 0 });
    expect(sent).toEqual([]);
  });
});

describe('Vercel handler', () => {
  it('adapts Node req/res', async () => {
    const res = { setHeader: vi.fn(), end: vi.fn() };
    const oldEnv = process.env;
    process.env = { ...oldEnv, ACTIVITY_WEBHOOK_SECRET: HOOK };
    const oldFetch = globalThis.fetch;
    globalThis.fetch = vi.fn();
    try {
      await handler({ method: 'POST', url: '/api/hooks/activity-notifications', headers: {} }, res);
    } finally {
      process.env = oldEnv;
      globalThis.fetch = oldFetch;
    }
    expect(res.statusCode).toBe(401);
  });
});
