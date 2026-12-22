// @vitest-environment jsdom
// Agent onboarding (migration 0011): public intake endpoint (api/_lib/intake.js),
// shared onboarding helpers, public /intake/ page wiring. No network, no emails.
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  handleIntakeRequest, validateIntake, buildAdminEmail, isCrossSite, hashIp,
  MAX_BODY_BYTES, RATE_PER_IP_HOUR, RATE_PER_EMAIL_DAY,
} from '../api/_lib/intake.js';
import {
  onboardingFieldsHtml, onboardingAnswers, onboardingAnswersHtml, readOnboardingFields, systemsText,
} from '../src/shared/onboarding.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(resolve(root, p), 'utf8');

const ENV = {
  SUPABASE_URL: 'https://example.supabase.co/',
  SUPABASE_SERVICE_ROLE_KEY: 'test-service-key',
  RESEND_API_KEY: 're_test',
};
const HOST = { host: 'mentorship.andresaviles.com', origin: 'https://mentorship.andresaviles.com', 'x-forwarded-for': '203.0.113.9' };

const GOOD = {
  full_name: 'Dana <b>New</b>', email: 'Dana@Example.com', phone: '(214) 555-0100',
  experience_level: 'newly_licensed', license_status: 'licensed_active', deals_closed: '2',
  why_real_estate: 'Flexibility & family', goal_90_days: 'First deal', goal_12_months: '8 deals',
  biggest_challenge: 'Lead gen', systems: ['lofty_crm', 'skyslope'], preferred_contact: 'text',
  weekly_availability: 'Evenings', monday_meeting_ok: 'yes',
};

// Fake Supabase REST: counts recent rows, records inserts.
function fakeFetch({ ipCount = 0, emailCount = 0, insertStatus = 201, resendOk = true, missingTable = false } = {}) {
  const calls = [];
  const fn = vi.fn(async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const u = String(url);
    if (u.startsWith('https://api.resend.com/')) {
      return new Response(resendOk ? '{}' : 'err', { status: resendOk ? 200 : 500 });
    }
    if (missingTable) return new Response(JSON.stringify({ code: 'PGRST205', message: 'Could not find the table' }), { status: 404 });
    if ((init.method || 'GET') === 'GET') {
      const n = u.includes('ip_hash=eq.') ? ipCount : emailCount;
      return new Response(JSON.stringify(Array.from({ length: n }, (_, i) => ({ id: i }))), { status: 200 });
    }
    return new Response('', { status: insertStatus });
  });
  fn.calls = calls;
  return fn;
}

const post = (body, opts = {}) => handleIntakeRequest({
  method: 'POST', headers: { ...HOST, ...(opts.headers || {}) },
  rawBody: typeof body === 'string' ? body : JSON.stringify(body),
  env: opts.env || ENV, fetch: opts.fetch || fakeFetch(), log: () => {},
});

const inserts = (f) => f.calls.filter(c => c.init.method === 'POST' && c.url.includes('/rest/v1/agent_intakes'));
const emails = (f) => f.calls.filter(c => c.url.startsWith('https://api.resend.com/'));

describe('intake validation', () => {
  it('normalises a good submission', () => {
    const r = validateIntake(GOOD);
    expect(r.email).toBe('dana@example.com');
    expect(r.full_name).toBe('Dana <b>New</b>');
    expect(r.deals_closed).toBe(2);
    expect(r.systems).toEqual(['lofty_crm', 'skyslope']);
  });
  it.each([
    [{ ...GOOD, full_name: '' }, /full name/],
    [{ ...GOOD, email: 'nope' }, /valid email/],
    [{ ...GOOD, phone: 'call me' }, /phone/],
    [{ ...GOOD, experience_level: 'veteran' }, /experience/],
    [{ ...GOOD, systems: ['hack'] }, /systems/],
    [{ ...GOOD, deals_closed: '2.5' }, /whole number/],
    [{ ...GOOD, why_real_estate: 'x'.repeat(4001) }, /too long/],
    [{ ...GOOD, monday_meeting_ok: 'maybe' }, /Monday/],
  ])('rejects bad input %#', (body, re) => {
    expect(() => validateIntake(body)).toThrow(re);
  });
});

describe('POST /api/intake', () => {
  it('stores the row with the service role and notifies the admin only', async () => {
    const f = fakeFetch();
    const res = await post(GOOD, { fetch: f });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    const ins = inserts(f);
    expect(ins).toHaveLength(1);
    expect(ins[0].init.headers.Authorization).toBe('Bearer test-service-key');
    const row = JSON.parse(ins[0].init.body);
    expect(row.email).toBe('dana@example.com');
    expect(row.ip_hash).toBe(hashIp('203.0.113.9', 'test-service-key'));
    expect(row.ip_hash).not.toContain('203.0.113.9');
    const mail = emails(f);
    expect(mail).toHaveLength(1);
    const payload = JSON.parse(mail[0].init.body);
    expect(payload.to).toEqual(['aaviles@axenrealty.com']);
    expect(payload.html).toContain('Dana &lt;b&gt;New&lt;/b&gt;');
    expect(payload.html).not.toContain('<b>New</b>');
  });

  it('succeeds even if the admin email fails', async () => {
    const res = await post(GOOD, { fetch: fakeFetch({ resendOk: false }) });
    expect(res.status).toBe(200);
  });

  it('skips the email without RESEND_API_KEY or when disabled', async () => {
    for (const env of [{ ...ENV, RESEND_API_KEY: '' }, { ...ENV, INTAKE_NOTIFY_ENABLED: '0' }]) {
      const f = fakeFetch();
      expect((await post(GOOD, { fetch: f, env })).status).toBe(200);
      expect(emails(f)).toHaveLength(0);
      expect(inserts(f)).toHaveLength(1);
    }
  });

  it('honeypot: pretends success and stores nothing', async () => {
    const f = fakeFetch();
    const res = await post({ ...GOOD, company_website: 'http://spam' }, { fetch: f });
    expect(res.status).toBe(200);
    expect(f.calls).toHaveLength(0);
  });

  it('rejects oversized, invalid JSON, non-POST and cross-site requests', async () => {
    expect((await post(JSON.stringify({ ...GOOD, why_real_estate: 'x'.repeat(MAX_BODY_BYTES) }))).status).toBe(413);
    expect((await post('{bad')).status).toBe(400);
    expect((await handleIntakeRequest({ method: 'GET', headers: HOST, env: ENV })).status).toBe(405);
    expect((await post(GOOD, { headers: { origin: 'https://evil.example' } })).status).toBe(403);
    expect((await post(GOOD, { headers: { 'sec-fetch-site': 'cross-site' } })).status).toBe(403);
    expect(isCrossSite({ host: 'a.com', origin: 'https://a.com' })).toBe(false);
  });

  it('returns 400 with a friendly message for invalid fields', async () => {
    const res = await post({ ...GOOD, email: 'bad' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/valid email/);
  });

  it('rate limits per IP and per email', async () => {
    expect((await post(GOOD, { fetch: fakeFetch({ ipCount: RATE_PER_IP_HOUR }) })).status).toBe(429);
    const f = fakeFetch({ emailCount: RATE_PER_EMAIL_DAY });
    expect((await post(GOOD, { fetch: f })).status).toBe(429);
    expect(inserts(f)).toHaveLength(0);
  });

  it('reports 503 when migration 0011 is missing or env is missing', async () => {
    const res = await post(GOOD, { fetch: fakeFetch({ missingTable: true }) });
    expect(res.status).toBe(503);
    expect(res.body.error).toMatch(/isn’t switched on/);
    expect((await post(GOOD, { env: {} })).status).toBe(503);
  });

  it('admin email builder escapes and links to the Intakes view', () => {
    const m = buildAdminEmail(validateIntake(GOOD), 'https://mentorship.andresaviles.com');
    expect(m.subject).toBe('New agent intake: Dana <b>New</b>');
    expect(m.text).toContain('#/intakes');
    expect(m.html).toContain('Flexibility &amp; family');
  });
});

describe('shared onboarding helpers', () => {
  it('renders fields pre-filled and escaped', () => {
    const html = onboardingFieldsHtml({ why_real_estate: '<img src=x>', systems: ['lofty_crm'], experience_level: '1_3_years', deals_closed: 0 }, { inputCls: 'in' });
    expect(html).toContain('&lt;img src=x&gt;');
    expect(html).not.toContain('<img src=x>');
    expect(html).toMatch(/value="lofty_crm"[^>]*checked/);
    expect(html).toMatch(/value="1_3_years" selected/);
    expect(html).toContain('Mondays at 3 PM CT');
    for (const label of ['Lofty CRM', 'LightSpeed VT', 'SkySlope', 'Nexa Lending']) expect(html).toContain(label);
  });

  it('reads fields from a form', () => {
    document.body.innerHTML = `<form id="f">${onboardingFieldsHtml({ systems: ['nexa_lending'], why_real_estate: ' hi ' }, { inputCls: 'in' })}</form>`;
    const out = readOnboardingFields(document.getElementById('f'));
    expect(out.systems).toEqual(['nexa_lending']);
    expect(out.why_real_estate).toBe('hi');
  });

  it('lists labelled answers and escapes them', () => {
    const rows = onboardingAnswers({ experience_level: '3_plus_years', systems: ['none'], systems_other: 'Follow Up Boss', deals_closed: 0 });
    expect(rows).toContainEqual(['Real estate experience', 'Licensed 3+ years']);
    expect(systemsText({ systems: ['none'], systems_other: 'Follow Up Boss' })).toBe('None yet, Follow Up Boss');
    expect(onboardingAnswersHtml({ biggest_challenge: '<script>x</script>' })).not.toContain('<script>');
  });
});

describe('wiring', () => {
  it('builds /intake/ and routes it', () => {
    expect(read('vite.config.js')).toContain("intake/index.html");
    const v = JSON.parse(read('vercel.json'));
    expect(v.rewrites.map(r => r.source)).toEqual(expect.arrayContaining(['/intake', '/intake/']));
    expect(read('intake/index.html')).toContain('/src/intake/main.js');
    expect(read('intake/index.html')).not.toMatch(/<script>(?![^]*src)/);
  });

  it('public intake page has a honeypot and posts to /api/intake', () => {
    const js = read('src/intake/main.js');
    expect(js).toContain('company_website');
    expect(js).toContain("'/api/intake'");
    expect(js).not.toContain('supabase');
  });

  it('migration locks anon out and enables RLS', () => {
    const sql = read('supabase/migrations/0011_agent_onboarding.sql');
    expect(sql).toMatch(/alter table public\.agent_intakes enable row level security/);
    expect(sql).toMatch(/alter table public\.mentee_onboarding enable row level security/);
    expect(sql).toMatch(/revoke all on public\.agent_intakes from anon, authenticated/);
    expect(sql).toMatch(/revoke all on public\.mentee_onboarding from anon, authenticated/);
  });

  it('mentor app has the Intakes view and the onboarding card', () => {
    expect(read('index.html')).toContain('data-view="intakes"');
    expect(read('src/mentor/views/menteeDetail.js')).toContain('renderOnboardingCard(m.id)');
    expect(read('src/mentor/views/intakes.js')).toContain('Copy intake link');
  });

  it('portal welcome screen includes onboarding fields', () => {
    const s = read('src/mentee/views/screens.js');
    expect(s).toContain('onboardingFieldsHtml(prefill || {}');
    expect(read('src/mentee/main.js')).toContain("form.id === 'onboarding-form'");
  });
});
