// @vitest-environment node
// Lead reminder cron: api/_lib/reminders.js (pure logic, injected fetch) and the
// thin Vercel handler in api/cron/lead-reminders.js. No network, no emails.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  chicagoToday, isAuthorized, groupDueLeads, buildEmail, handleReminderRequest, readConfig,
  maskEmail, reminderKey, DEFAULT_FROM, RESEND_URL,
} from '../api/_lib/reminders.js';
import handler from '../api/cron/lead-reminders.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SECRET = 'test-cron-secret-0123456789';
const ENV = {
  CRON_SECRET: SECRET,
  SUPABASE_URL: 'https://example.supabase.co/',
  SUPABASE_SERVICE_ROLE_KEY: 'test-service-key',
  RESEND_API_KEY: 're_test_key',
  SITE_URL: 'https://hub.example.com/',
};
const AUTH = `Bearer ${SECRET}`;
// 2026-03-10 15:00 UTC = 10:00 CDT on Mar 10
const NOW = new Date('2026-03-10T15:00:00Z');

const mentee = (id, over = {}) => ({ id, full_name: `Mentee ${id}`, email: `${id}@example.com`, portal_access: 'active', mentee_user_id: `u-${id}`, ...over });
const row = (id, menteeObj, follow, over = {}) => ({ id, name: `Lead ${id}`, lead_type: 'seller', status: 'new', next_follow_up_on: follow, mentee: menteeObj, ...over });

// Fake Supabase REST + Resend. Records every call; never touches the network.
function fakeBackend({ leads = [], reminders = [], resendFails = new Set(), supabaseStatus = 200 } = {}) {
  const calls = [];
  const db = { reminders: reminders.map((r, i) => ({ id: `r${i}`, ...r })) };
  let seq = 100;
  const respond = (status, body) => ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
    json: async () => body,
  });
  const fetch = vi.fn(async (url, init = {}) => {
    const method = init.method || 'GET';
    calls.push({ url, method, headers: init.headers || {}, body: init.body ? JSON.parse(init.body) : undefined });
    if (url === RESEND_URL) {
      const to = JSON.parse(init.body).to[0];
      return resendFails.has(to) ? respond(500, { message: 'boom' }) : respond(200, { id: 'email_1' });
    }
    if (supabaseStatus !== 200) return respond(supabaseStatus, { message: 'bad' });
    const u = new URL(url);
    if (u.pathname === '/rest/v1/leads') {
      const lte = u.searchParams.get('next_follow_up_on').replace('lte.', '');
      const offset = Number(u.searchParams.get('offset') || 0);
      return respond(200, leads.filter(l => l.next_follow_up_on <= lte).slice(offset, offset + 1000));
    }
    if (u.pathname === '/rest/v1/lead_reminders' && method === 'GET') {
      const ids = u.searchParams.get('lead_id').replace(/^in\.\(|\)$/g, '').split(',');
      return respond(200, db.reminders.filter(r => ids.includes(r.lead_id)).map(({ lead_id, follow_up_on }) => ({ lead_id, follow_up_on })));
    }
    if (u.pathname === '/rest/v1/lead_reminders' && method === 'POST') {
      const inserted = [];
      for (const r of JSON.parse(init.body)) {
        if (!db.reminders.some(x => x.lead_id === r.lead_id && x.follow_up_on === r.follow_up_on)) {
          const rec = { id: `r${seq++}`, ...r, sent_at: 'now' };
          db.reminders.push(rec);
          inserted.push(rec);
        }
      }
      return respond(201, inserted);
    }
    if (u.pathname === '/rest/v1/lead_reminders' && method === 'DELETE') {
      const ids = u.searchParams.get('id').replace(/^in\.\(|\)$/g, '').split(',');
      db.reminders = db.reminders.filter(r => !ids.includes(r.id));
      return respond(204);
    }
    return respond(404, {});
  });
  return { fetch, calls, db };
}

const run = (over = {}) => handleReminderRequest({
  method: 'GET', authorization: AUTH, query: new URLSearchParams(), env: ENV, now: NOW, sleep: async () => {}, ...over,
});

describe('chicagoToday', () => {
  it('uses the America/Chicago calendar date, not UTC', () => {
    // 03:00 UTC Mar 10 is still Mar 9 in Chicago (CDT, UTC-5)
    expect(chicagoToday(new Date('2026-03-10T03:00:00Z'))).toBe('2026-03-09');
    expect(chicagoToday(new Date('2026-03-10T05:00:00Z'))).toBe('2026-03-10');
    // winter (CST, UTC-6): 05:30 UTC Jan 15 = 23:30 Jan 14
    expect(chicagoToday(new Date('2026-01-15T05:30:00Z'))).toBe('2026-01-14');
    expect(chicagoToday(new Date('2026-01-15T06:00:00Z'))).toBe('2026-01-15');
    // the cron time (14:00 UTC) is the same Chicago day all year
    expect(chicagoToday(new Date('2026-01-15T14:00:00Z'))).toBe('2026-01-15');
    expect(chicagoToday(new Date('2026-07-15T14:00:00Z'))).toBe('2026-07-15');
    // New Year's Eve evening in Chicago is already Jan 1 in UTC
    expect(chicagoToday(new Date('2027-01-01T02:00:00Z'))).toBe('2026-12-31');
  });
});

describe('isAuthorized', () => {
  it('requires exactly "Bearer <CRON_SECRET>"', () => {
    expect(isAuthorized(AUTH, SECRET)).toBe(true);
    expect(isAuthorized(`Bearer ${SECRET}x`, SECRET)).toBe(false);
    expect(isAuthorized(SECRET, SECRET)).toBe(false);
    expect(isAuthorized('Basic abc', SECRET)).toBe(false);
    expect(isAuthorized(undefined, SECRET)).toBe(false);
    expect(isAuthorized('Bearer ', '')).toBe(false);
    expect(isAuthorized('Bearer undefined', undefined)).toBe(false);
  });
});

describe('groupDueLeads', () => {
  const today = '2026-03-10';
  const a = mentee('a');
  const b = mentee('b');
  it('groups due leads by mentee, overdue first, skipping logged, future, closed and inactive', () => {
    const rows = [
      row('1', a, '2026-03-10', { name: 'Zed' }),
      row('2', a, '2026-03-02'),
      row('3', b, '2026-03-10'),
      row('4', a, '2026-03-11'), // future
      row('5', a, '2026-03-01', { status: 'closed' }),
      row('6', a, '2026-03-05'), // already reminded
      row('7', mentee('c', { portal_access: 'revoked' }), '2026-03-10'),
      row('8', mentee('d', { email: null }), '2026-03-10'),
      row('9', mentee('e', { mentee_user_id: null }), '2026-03-10'),
      row('10', a, '2026-03-10', { name: 'Amy' }),
    ];
    const groups = groupDueLeads(rows, new Set([reminderKey('6', '2026-03-05')]), today);
    expect(groups.map(g => g.mentee.id)).toEqual(['a', 'b']);
    expect(groups[0].leads.map(l => l.id)).toEqual(['2', '10', '1']);
    expect(groups[1].leads.map(l => l.id)).toEqual(['3']);
    expect(groups[0].leads[0]).toEqual({ id: '2', name: 'Lead 2', lead_type: 'seller', status: 'new', follow_up_on: '2026-03-02' });
  });
  it('a new follow-up date on an already-reminded lead is reminded again', () => {
    const groups = groupDueLeads([row('6', a, '2026-03-10')], new Set([reminderKey('6', '2026-03-05')]), today);
    expect(groups).toHaveLength(1);
  });
});

describe('buildEmail', () => {
  const XSS = '<script>alert("x")</script>';
  it('escapes every interpolated value in the HTML and links to SITE_URL/mentee', () => {
    const e = buildEmail({
      mentee: { full_name: `${XSS} Smith` },
      leads: [
        { id: '1', name: XSS, lead_type: '<b>', status: '"onmouseover=', follow_up_on: '2026-03-02' },
        { id: '2', name: 'Bo & Co', lead_type: 'investor', status: 'new', follow_up_on: '2026-03-10' },
      ],
      today: '2026-03-10',
      siteUrl: 'https://hub.example.com',
    });
    expect(e.html).not.toContain('<script>');
    expect(e.html).not.toContain('<b>');
    expect(e.html).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
    expect(e.html).toContain('Bo &amp; Co');
    expect(e.html).toContain('&quot;onmouseover=');
    expect(e.html).toContain('href="https://hub.example.com/mentee#leads"');
    expect(e.html).toContain('overdue since Mar 2');
    expect(e.html).toContain('due today');
    expect(e.subject).toBe('2 lead follow-ups due today (1 overdue)');
    expect(e.text).toContain('https://hub.example.com/mentee#leads');
  });
  it('singular subject', () => {
    expect(buildEmail({ mentee: {}, leads: [{ id: '1', name: 'A', lead_type: 'seller', status: 'new', follow_up_on: '2026-03-10' }], today: '2026-03-10', siteUrl: 'x' }).subject)
      .toBe('1 lead follow-up due today');
  });
});

describe('readConfig', () => {
  it('defaults FROM and SITE_URL, trims trailing slashes', () => {
    const { missing, config } = readConfig({ ...ENV, SITE_URL: '' });
    expect(missing).toEqual([]);
    expect(config.from).toBe(DEFAULT_FROM);
    expect(DEFAULT_FROM).toBe('AXEN Mentorship Hub <reminders@andresaviles.com>');
    expect(config.siteUrl).toBe('https://mentorship.andresaviles.com');
    expect(config.supabaseUrl).toBe('https://example.supabase.co');
  });
  it('RESEND_API_KEY is only required for real sends', () => {
    expect(readConfig({ ...ENV, RESEND_API_KEY: '' }).missing).toEqual(['RESEND_API_KEY']);
    expect(readConfig({ ...ENV, RESEND_API_KEY: '' }, { dryRun: true }).missing).toEqual([]);
  });
});

describe('handleReminderRequest: auth and config', () => {
  it('405 for non-GET', async () => {
    expect((await run({ method: 'POST' })).status).toBe(405);
  });
  it('503 when CRON_SECRET is not set (nothing fetched)', async () => {
    const be = fakeBackend();
    const r = await run({ env: { ...ENV, CRON_SECRET: '' }, fetch: be.fetch });
    expect(r.status).toBe(503);
    expect(r.body.error).toMatch(/CRON_SECRET/);
    expect(be.fetch).not.toHaveBeenCalled();
  });
  it('401 without the right bearer token (nothing fetched)', async () => {
    const be = fakeBackend();
    for (const authorization of [undefined, 'Bearer wrong', SECRET]) {
      const r = await run({ authorization, fetch: be.fetch });
      expect(r.status).toBe(401);
    }
    expect(be.fetch).not.toHaveBeenCalled();
  });
  it('503 with a clear error naming missing env vars, sends nothing', async () => {
    const be = fakeBackend({ leads: [row('1', mentee('a'), '2026-03-10')] });
    const r = await run({ env: { CRON_SECRET: SECRET }, fetch: be.fetch });
    expect(r.status).toBe(503);
    expect(r.body.ok).toBe(false);
    expect(r.body.missing).toEqual(['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'RESEND_API_KEY']);
    expect(r.body.error).toMatch(/Nothing was sent/);
    expect(be.fetch).not.toHaveBeenCalled();
  });
  it('never echoes secret values in responses', async () => {
    const be = fakeBackend();
    const r = await run({ env: { ...ENV, RESEND_API_KEY: '' }, fetch: be.fetch });
    const out = JSON.stringify(r.body);
    for (const v of [SECRET, ENV.SUPABASE_SERVICE_ROLE_KEY]) expect(out).not.toContain(v);
  });
});

describe('handleReminderRequest: dry run', () => {
  it('returns the would-be emails without sending or writing anything', async () => {
    const a = mentee('a');
    const be = fakeBackend({
      leads: [row('1', a, '2026-03-10'), row('2', a, '2026-03-01'), row('3', mentee('b'), '2026-03-09')],
      reminders: [{ lead_id: '3', follow_up_on: '2026-03-09' }],
    });
    const r = await run({ query: new URLSearchParams('dry_run=1'), env: { ...ENV, RESEND_API_KEY: '' }, fetch: be.fetch });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, dry_run: true, today: '2026-03-10', mentees: 1, leads: 2 });
    expect(r.body.emails[0]).toMatchObject({ mentee_id: 'a', to: 'a***@example.com', subject: '2 lead follow-ups due today (1 overdue)' });
    expect(r.body.emails[0].leads.map(l => l.id)).toEqual(['2', '1']);
    expect(be.calls.filter(c => c.url === RESEND_URL)).toHaveLength(0);
    expect(be.calls.filter(c => c.method !== 'GET')).toHaveLength(0);
  });
});

describe('handleReminderRequest: real run', () => {
  it('queries Chicago "today", emails one digest per mentee, logs reminders, is idempotent', async () => {
    const a = mentee('a');
    const b = mentee('b');
    const be = fakeBackend({ leads: [row('1', a, '2026-03-10'), row('2', a, '2026-03-04'), row('3', b, '2026-03-10'), row('4', b, '2026-03-11')] });
    const logs = [];
    const r = await run({ fetch: be.fetch, log: (m) => logs.push(m) });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, emailed: 2, leads: 3, failures: [] });

    const leadsCall = be.calls.find(c => c.url.includes('/rest/v1/leads?'));
    expect(leadsCall.url.startsWith('https://example.supabase.co/rest/v1/leads?')).toBe(true);
    expect(leadsCall.url).toContain('next_follow_up_on=lte.2026-03-10');
    expect(leadsCall.url).toContain('status=not.in.(closed,lost)');
    // the lead's own columns (before the mentee embed) never include contact details
    const leadCols = new URL(leadsCall.url).searchParams.get('select').split(',mentee:')[0].split(',');
    expect(leadCols).toEqual(['id', 'name', 'lead_type', 'status', 'next_follow_up_on']);
    expect(leadsCall.headers.apikey).toBe('test-service-key');

    const sends = be.calls.filter(c => c.url === RESEND_URL);
    expect(sends.map(s => s.body.to)).toEqual([['a@example.com'], ['b@example.com']]);
    expect(sends[0].body.from).toBe(DEFAULT_FROM);
    expect(sends[0].body.subject).toBe('2 lead follow-ups due today (1 overdue)');
    expect(sends[0].body.html).toContain('https://hub.example.com/mentee#leads');
    expect(sends[0].headers.Authorization).toBe('Bearer re_test_key');
    expect(sends[0].headers['Idempotency-Key']).toBe('lead-reminders/a/2026-03-10');
    expect(be.db.reminders.map(x => `${x.lead_id}|${x.follow_up_on}`).sort())
      .toEqual(['1|2026-03-10', '2|2026-03-04', '3|2026-03-10']);

    // logs: counts only, no addresses / names / secrets
    const logText = logs.join('\n');
    expect(logText).toMatch(/emailed 2 mentee\(s\) about 3 lead\(s\)/);
    for (const s of ['a@example.com', 'Lead 1', 'Mentee a', SECRET, 're_test_key', 'test-service-key']) expect(logText).not.toContain(s);

    // second run the same day: nothing new to send
    const again = await run({ fetch: be.fetch });
    expect(again.body).toMatchObject({ ok: true, emailed: 0, mentees: 0 });
    expect(be.calls.filter(c => c.url === RESEND_URL)).toHaveLength(2);
  });

  it('a lead claimed by a concurrent run is not emailed twice', async () => {
    const a = mentee('a');
    const be = fakeBackend({ leads: [row('1', a, '2026-03-10')] });
    // simulate another run inserting between our read and our claim
    const realFetch = be.fetch.getMockImplementation();
    be.fetch.mockImplementation(async (url, init = {}) => {
      if (String(url).includes('/lead_reminders') && init.method === 'POST') be.db.reminders.push({ id: 'other', lead_id: '1', follow_up_on: '2026-03-10' });
      return realFetch(url, init);
    });
    const r = await run({ fetch: be.fetch });
    expect(r.body).toMatchObject({ emailed: 0, skipped: 1 });
    expect(be.calls.filter(c => c.url === RESEND_URL)).toHaveLength(0);
  });

  it('a failed send releases its claim (retried next run) and returns 502', async () => {
    const be = fakeBackend({ leads: [row('1', mentee('a'), '2026-03-10'), row('2', mentee('b'), '2026-03-10')], resendFails: new Set(['a@example.com']) });
    const r = await run({ fetch: be.fetch });
    expect(r.status).toBe(502);
    expect(r.body).toMatchObject({ ok: false, emailed: 1, failures: [{ mentee_id: 'a', error: 'Resend request failed (500)' }] });
    expect(be.db.reminders.map(x => x.lead_id)).toEqual(['2']);
  });

  it('Supabase errors return 502 without leaking the URL query or keys', async () => {
    const be = fakeBackend({ supabaseStatus: 401 });
    const r = await run({ fetch: be.fetch });
    expect(r.status).toBe(502);
    expect(r.body.error).toBe('Supabase request failed (401) on leads');
    expect(be.calls.filter(c => c.url === RESEND_URL)).toHaveLength(0);
  });
});

describe('Vercel handler', () => {
  afterEach(() => vi.unstubAllEnvs());
  const fakeRes = () => {
    const res = { headers: {}, statusCode: 0, body: '' };
    res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; };
    res.end = (b) => { res.body = b; };
    return res;
  };
  it('rejects requests without the cron secret and never calls fetch', async () => {
    vi.stubEnv('CRON_SECRET', SECRET);
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => { throw new Error('no network in tests'); });
    try {
      const res = fakeRes();
      await handler({ method: 'GET', url: '/api/cron/lead-reminders', headers: {} }, res);
      expect(res.statusCode).toBe(401);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(JSON.parse(res.body)).toEqual({ ok: false, error: 'Unauthorized' });
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
  it('503 when env is missing even with a valid token', async () => {
    vi.stubEnv('CRON_SECRET', SECRET);
    vi.stubEnv('SUPABASE_URL', '');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');
    vi.stubEnv('RESEND_API_KEY', '');
    const res = fakeRes();
    await handler({ method: 'GET', url: '/api/cron/lead-reminders?dry_run=1', headers: { authorization: AUTH } }, res);
    expect(res.statusCode).toBe(503);
    expect(JSON.parse(res.body).missing).toEqual(['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']);
  });
});

describe('vercel.json', () => {
  const vercel = JSON.parse(readFileSync(resolve(root, 'vercel.json'), 'utf8'));
  it('schedules the reminder cron daily at 14:00 UTC', () => {
    expect(vercel.crons).toContainEqual({ path: '/api/cron/lead-reminders', schedule: '0 14 * * *' });
  });
  it('no rewrite captures /api routes', () => {
    for (const r of vercel.rewrites || []) {
      expect(r.source.startsWith('/api')).toBe(false);
      expect(r.source).not.toMatch(/^\/\(\.\*\)$|^\/:path\*$/);
    }
  });
  it('masks emails for dry-run output', () => {
    expect(maskEmail('jane@example.com')).toBe('j***@example.com');
    expect(maskEmail('')).toBe('***');
  });
});
