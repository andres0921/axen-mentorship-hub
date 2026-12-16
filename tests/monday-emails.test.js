// @vitest-environment node
// Monday admin emails: api/_lib/monday-emails.js (pure logic, injected fetch),
// the cron hook in api/cron/lead-reminders.js and the preview route. No network,
// no real emails.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  addDays, daysBetween, isMonday, mondayOf, chicagoDateOf, readMondayConfig, buildModel, buildReport,
  buildReminder, buildTodos, buildMondayEmails, runMondayEmails, handleMondayPreview, reportReasons,
  DEFAULT_ADMIN_EMAIL,
} from '../api/_lib/monday-emails.js';
import { RESEND_URL } from '../api/_lib/reminders.js';
import handler from '../api/cron/lead-reminders.js';
import previewHandler from '../api/admin/monday-preview.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SECRET = 'test-cron-secret-0123456789';
const ENV = {
  CRON_SECRET: SECRET,
  SUPABASE_URL: 'https://example.supabase.co/',
  SUPABASE_SERVICE_ROLE_KEY: 'test-service-key',
  RESEND_API_KEY: 're_test_key',
  SITE_URL: 'https://hub.example.com/',
  MONDAY_EMAILS_ENABLED: '1',
};
const ON = ENV;
const AUTH = `Bearer ${SECRET}`;
// Monday 2026-12-14, 14:00 UTC = 8:00 AM CST in Chicago
const MONDAY = new Date('2026-12-14T14:00:00Z');
const TUESDAY = new Date('2026-12-15T14:00:00Z');
const TODAY = '2026-12-14';

// ---------------------------------------------------------------------------
// fixture: 6 mentees, 2 mentors
// ---------------------------------------------------------------------------
const snapshot = () => ({
  profiles: [
    { id: 'u-m1', full_name: 'Maria Mentor', email: 'maria@example.com', role: 'mentor' },
    { id: 'u-m2', full_name: 'Sam Coach', email: 'sam@example.com', role: 'mentor' },
  ],
  mentees: [
    { id: 'a', user_id: 'u-m1', full_name: 'Ava Active', status: 'active', current_stage: 2, portal_access: 'active', mentee_user_id: 'x1', program_start_date: '2026-09-01', created_at: '2026-09-01T00:00:00Z', updated_at: '2026-12-10T00:00:00Z' },
    { id: 'b', user_id: 'u-m1', full_name: 'Ben Behind', status: 'active', current_stage: 1, portal_access: 'active', mentee_user_id: 'x2', program_start_date: '2026-10-01', created_at: '2026-10-01T00:00:00Z', updated_at: '2026-11-20T00:00:00Z' },
    { id: 'c', user_id: 'u-m2', full_name: 'Cara Escalated', status: 'escalated', current_stage: 3, portal_access: 'none', program_start_date: '2026-08-01', created_at: '2026-08-01T00:00:00Z', updated_at: '2026-12-09T00:00:00Z' },
    { id: 'd', user_id: 'u-m2', full_name: 'Dan Done', status: 'graduated', current_stage: 4, portal_access: 'active', mentee_user_id: 'x4', program_start_date: '2026-06-01', created_at: '2026-06-01T00:00:00Z', updated_at: '2026-12-05T18:00:00Z' },
    { id: 'e', user_id: 'u-m2', full_name: 'Eve <script>alert(1)<\/script>', status: 'active', current_stage: 1, portal_access: 'none', program_start_date: '2026-12-01', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' },
    { id: 'f', user_id: 'u-m1', full_name: 'Finn Paused', status: 'paused', current_stage: 1, portal_access: 'none', program_start_date: '2026-07-01', created_at: '2026-07-01T00:00:00Z', updated_at: '2026-11-01T00:00:00Z' },
  ],
  checkIns: [
    { id: 'c1', mentee_id: 'a', date: '2026-12-10', total_closed: 2, next_check_in_date: '2026-12-17', created_at: '2026-12-10T20:00:00Z' },
    { id: 'c2', mentee_id: 'a', date: '2026-11-26', total_closed: 1, next_check_in_date: '2026-12-03', created_at: '2026-11-26T20:00:00Z' },
    { id: 'c3', mentee_id: 'b', date: '2026-11-20', total_closed: 1, next_check_in_date: '2026-11-27', created_at: '2026-11-20T20:00:00Z' },
    { id: 'c4', mentee_id: 'c', date: '2026-12-09', total_closed: 3, next_check_in_date: '2026-12-14', created_at: '2026-12-09T20:00:00Z' },
  ],
  checkInPrivate: [{ check_in_id: 'c4', mentee_id: 'c', escalation_flag: true }],
  selfCheckIns: [
    { id: 's1', mentee_id: 'a', week_of: '2026-12-07', created_at: '2026-12-08T15:00:00Z', help_needed: false, reviewed_at: null },
  ],
  helpRequests: [
    { id: 'h1', mentee_id: 'c', category: 'transaction', urgency: 'urgent', status: 'open', created_at: '2026-12-09T15:00:00Z' },
  ],
  escalations: [{ id: 'x1', mentee_id: 'c', date_of_submission: '2026-12-09', escalation_type: 'Compliance', status: 'submitted' }],
  feedback: [
    { id: 'f1', mentee_id: 'a', date: '2026-12-12', created_at: '2026-12-12T20:00:00Z', shared_with_mentee: true, shared_at: '2026-12-01T20:00:00Z', mentee_acknowledged_at: null },
    { id: 'f2', mentee_id: 'c', date: '2026-12-01', created_at: '2026-12-01T20:00:00Z', shared_with_mentee: false, shared_at: null, mentee_acknowledged_at: null },
  ],
  graduations: [
    { id: 'g1', mentee_id: 'd', status: 'approved', date_of_submission: '2026-12-03', reviewed_at: '2026-12-05T18:00:00Z', created_at: '2026-12-03T10:00:00Z' },
    { id: 'g2', mentee_id: 'e', status: 'submitted', date_of_submission: '2026-12-11', reviewed_at: null, created_at: '2026-12-11T10:00:00Z' },
  ],
  settings: [{ graduation_closed_required: 4 }],
});

// Fake Supabase REST + Resend + auth. Records every call; never touches the network.
function fakeBackend({ snap = snapshot(), log = [], resendFails = new Set(), logTableMissing = false, raceKinds = new Set(), admins = {}, } = {}) {
  const calls = [];
  const db = { log: log.map((l, i) => ({ id: `l${i}`, ...l })) };
  const respond = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => (body === undefined ? '' : JSON.stringify(body)) });
  const tables = {
    mentees: snap.mentees, profiles: snap.profiles, check_ins: snap.checkIns, check_in_private: snap.checkInPrivate,
    self_check_ins: snap.selfCheckIns, help_requests: snap.helpRequests, escalations: snap.escalations,
    mentor_feedback: snap.feedback, graduation_recommendations: snap.graduations, program_settings: snap.settings,
  };
  async function fetchFn(url, init = {}) {
    const u = new URL(url);
    const method = init.method || 'GET';
    calls.push({ url: String(url), method, body: init.body ? JSON.parse(init.body) : undefined, headers: init.headers });
    if (String(url) === RESEND_URL) {
      const body = JSON.parse(init.body);
      if (resendFails.has(body.subject.split(':')[0])) return respond(500, { message: 'boom' });
      return respond(200, { id: 'email_1' });
    }
    if (u.pathname === '/auth/v1/user') {
      const tok = String(init.headers.Authorization).replace('Bearer ', '');
      return admins[tok] ? respond(200, { id: admins[tok].id }) : respond(401, {});
    }
    const table = u.pathname.replace('/rest/v1/', '');
    if (table === 'monday_email_log') {
      if (logTableMissing) return respond(404, { message: 'relation does not exist' });
      if (method === 'GET') {
        const week = u.searchParams.get('week_of').replace('eq.', '');
        return respond(200, db.log.filter(r => r.week_of === week).map(r => ({ email_kind: r.email_kind })));
      }
      if (method === 'POST') {
        const [row] = JSON.parse(init.body);
        if (raceKinds.has(row.email_kind) || db.log.some(r => r.email_kind === row.email_kind && r.week_of === row.week_of)) return respond(201, []);
        const rec = { id: `l${db.log.length}`, ...row };
        db.log.push(rec);
        return respond(201, [rec]);
      }
      if (method === 'DELETE') {
        const kind = u.searchParams.get('email_kind').replace('eq.', '');
        const week = u.searchParams.get('week_of').replace('eq.', '');
        db.log = db.log.filter(r => !(r.email_kind === kind && r.week_of === week));
        return respond(204);
      }
    }
    if (table === 'profiles' && u.searchParams.get('id')) {
      const id = u.searchParams.get('id').replace('eq.', '');
      const adm = Object.values(admins).find(a => a.id === id);
      return respond(200, adm ? [{ role: adm.role }] : []);
    }
    if (tables[table]) {
      const off = Number(u.searchParams.get('offset') || 0);
      const lim = Number(u.searchParams.get('limit') || 1000);
      return respond(200, tables[table].slice(off, off + lim));
    }
    return respond(404, {});
  }
  const sends = () => calls.filter(c => c.url === RESEND_URL);
  return { fetchFn, calls, db, sends };
}

const run = (backend, over = {}) => runMondayEmails({ env: ON, fetch: backend.fetchFn, now: MONDAY, sleep: async () => {}, ...over });

// ---------------------------------------------------------------------------
describe('date helpers', () => {
  it('works on Chicago calendar dates', () => {
    expect(addDays('2026-12-14', -7)).toBe('2026-12-07');
    expect(daysBetween('2026-12-01', '2026-12-14')).toBe(13);
    expect(isMonday('2026-12-14')).toBe(true);
    expect(isMonday('2026-12-15')).toBe(false);
    expect(mondayOf('2026-12-20')).toBe('2026-12-14');
    expect(mondayOf('2026-12-14')).toBe('2026-12-14');
    expect(chicagoDateOf('2026-12-14T03:00:00Z')).toBe('2026-12-13'); // 9 PM Sunday in Chicago
    expect(chicagoDateOf('2026-12-14')).toBe('2026-12-14');
    expect(chicagoDateOf(null)).toBe(null);
  });
});

describe('readMondayConfig', () => {
  it('defaults the recipient to the admin and strips slashes', () => {
    const { missing, config } = readMondayConfig(ENV);
    expect(missing).toEqual([]);
    expect(config.to).toBe(DEFAULT_ADMIN_EMAIL);
    expect(config.supabaseUrl).toBe('https://example.supabase.co');
    expect(config.siteUrl).toBe('https://hub.example.com');
  });
  it('MONDAY_EMAILS_TO wins, then ACTIVITY_ADMIN_EMAIL', () => {
    expect(readMondayConfig({ ...ENV, ACTIVITY_ADMIN_EMAIL: 'Boss@Example.com' }).config.to).toBe('boss@example.com');
    expect(readMondayConfig({ ...ENV, ACTIVITY_ADMIN_EMAIL: 'boss@example.com', MONDAY_EMAILS_TO: 'me@example.com' }).config.to).toBe('me@example.com');
  });
  it('reports missing env by name only and needs no Resend key for a dry run', () => {
    const { missing } = readMondayConfig({});
    expect(missing).toEqual(['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'RESEND_API_KEY']);
    expect(readMondayConfig({ SUPABASE_URL: 'https://x.co', SUPABASE_SERVICE_ROLE_KEY: 'k' }, { dryRun: true }).missing).toEqual([]);
  });
  it('flags an explicitly empty recipient and ignores a non-https meeting link', () => {
    expect(readMondayConfig({ ...ENV, ACTIVITY_ADMIN_EMAIL: '' }).missing[0]).toMatch(/MONDAY_EMAILS_TO/);
    expect(readMondayConfig({ ...ENV, MONDAY_MEETING_URL: 'javascript:alert(1)' }).config.meetingUrl).toBe('');
    expect(readMondayConfig({ ...ENV, MONDAY_MEETING_URL: 'https://zoom.us/j/1' }).config.meetingUrl).toBe('https://zoom.us/j/1');
  });
});

describe('model + weekly report', () => {
  const model = buildModel(snapshot(), TODAY);
  it('computes the cohort from the schema', () => {
    expect(model.required).toBe(4);
    expect(model.lastMonday).toBe('2026-12-07');
    expect(model.lastSunday).toBe('2026-12-13');
    expect(model.live.map(m => m.id).sort()).toEqual(['a', 'b', 'c', 'e']);
    expect(model.paused).toBe(1);
    const by = Object.fromEntries(model.all.map(m => [m.id, m]));
    expect(by.a.closed).toBe(2); // latest check-in, not the older one
    expect(by.a.mentor).toBe('Maria Mentor');
    expect(by.a.daysSince).toBe(4);
    expect(by.b.stale).toBe(true);
    expect(by.b.nextOverdue).toBe(true);
    expect(by.c.escalationFlag).toBe(true);
    expect(by.e.noCheckInEver).toBe(true);
    expect(by.e.stale).toBe(false); // 13 days in program
    expect(model.mentorCheckInsLastWeek).toBe(2); // a (12/10) and c (12/09)
    expect(by.a.selfSubmittedLastWeek).toBe(true);
    expect(by.b.selfSubmittedLastWeek).toBe(false);
  });
  it('lists recent graduations and pending approvals', () => {
    expect(model.recentGrads).toEqual([{ id: 'd', name: 'Dan Done', mentor: 'Sam Coach', date: '2026-12-05' }]);
    expect(model.pendingGrads.map(g => g.id)).toEqual(['e']);
  });
  it('falls back to updated_at for a graduate without an approved recommendation, and ignores old ones', () => {
    const snap = snapshot();
    snap.graduations = [];
    expect(buildModel(snap, TODAY).recentGrads.map(g => g.id)).toEqual(['d']);
    snap.mentees[3].updated_at = '2026-09-01T00:00:00Z';
    expect(buildModel(snap, TODAY).recentGrads).toEqual([]);
  });
  it('explains why someone needs attention', () => {
    const by = Object.fromEntries(model.all.map(m => [m.id, m]));
    expect(reportReasons(by.b)).toEqual(['Check-in overdue (was due Nov 27)', 'No check-in in 24 days']);
    expect(reportReasons(by.c)).toEqual(['Escalated', 'Escalation flag on a check-in']);
    expect(reportReasons(by.a)).toEqual([]);
  });
  it('renders every section with the right numbers', () => {
    const r = buildReport(model, { siteUrl: 'https://hub.example.com' });
    expect(r.subject).toBe('Mentorship weekly report: 4 active mentees, 2 need attention (Dec 14)');
    expect(r.counts).toEqual({ active: 4, attention: 2, escalated: 1, noCheckIn: 1, graduations: 1 });
    for (const s of ['Needs attention (2)', 'graduation at 4 closed deals', 'Recent graduations', 'Dan Done', 'Maria Mentor', 'Sam Coach',
      'Waiting on your approval', 'Check-in overdue (was due Nov 27)', 'Escalated', '1 urgent help request open', '1 paused mentee(s) not listed', 'https://hub.example.com']) {
      expect(r.html).toContain(s);
    }
    expect(r.text).toContain('Ava Active (Maria Mentor): 2/4 closed; last check-in Dec 10');
    expect(r.text).toContain('Eve <script>alert(1)<\/script> (Sam Coach): 0/4 closed; last check-in none');
  });
  it('escapes mentee names in html', () => {
    const r = buildReport(model);
    expect(r.html).not.toContain('<script>');
    expect(r.html).toContain('Eve &lt;script&gt;alert(1)&lt;/script&gt;');
  });
  it('never includes private notes or contact details', () => {
    const snap = snapshot();
    snap.checkInPrivate[0].escalation_notes = 'SECRET-NOTE';
    snap.mentees[0].phone = '555-0100';
    const all = JSON.stringify(buildMondayEmails(snap, TODAY));
    expect(all).not.toContain('SECRET-NOTE');
    expect(all).not.toContain('555-0100');
    expect(all).not.toContain('maria@example.com');
  });
  it('handles an empty program', () => {
    const r = buildReport(buildModel({}, TODAY));
    expect(r.subject).toContain('0 active mentees, 0 need attention');
    expect(r.html).toContain('Nobody is overdue');
    expect(r.html).toContain('No active mentees');
  });
});

describe('feedback reminder', () => {
  const model = buildModel(snapshot(), TODAY);
  it('builds the to-do list per mentor / mentee / admin', () => {
    const t = buildTodos(model);
    const maria = t.mentors.find(g => g.mentor === 'Maria Mentor').items;
    const sam = t.mentors.find(g => g.mentor === 'Sam Coach').items;
    expect(maria).toContain('Feedback for Ben Behind: none given yet');
    expect(maria).toContain('Check-in with Ben Behind: overdue since Nov 27');
    expect(maria.some(i => i.startsWith('Feedback for Ava Active'))).toBe(false); // 2 days ago
    expect(sam).toContain('Check-in with Cara Escalated: due today');
    expect(sam).toContain('Respond to Cara Escalated\'s URGENT help request (open, 5 days old)');
    expect(sam).toContain('Feedback for Eve <script>alert(1)<\/script>: none given yet');
    expect(sam.some(i => i.startsWith('Feedback for Cara'))).toBe(false); // escalated: not part of the 7-day feedback rule
    expect(t.menteeOwes.map(x => x.name)).toEqual(['Ava Active', 'Ben Behind']);
    expect(t.menteeOwes.find(x => x.name === 'Ben Behind').text).toContain('week of Dec 7');
    expect(t.menteeOwes.find(x => x.name === 'Ava Active').text).toContain('not acknowledged');
    expect(t.admin[0].text).toContain('graduation recommendation for Eve');
    expect(t.total).toBe(t.mentors.reduce((n, g) => n + g.items.length, 0) + 2 + 1);
  });
  it('renders the meeting line, sections and an escaped body', () => {
    const r = buildReminder(model, { siteUrl: 'https://hub.example.com', meetingUrl: 'https://zoom.us/j/123' });
    expect(r.subject).toMatch(/^Monday to-do: \d+ feedback\/check-in items to chase \(Dec 14\)$/);
    expect(r.html).toContain('Weekly Mentee Meeting: Zoom, today at 3:00 PM CT');
    expect(r.html).toContain('href="https://zoom.us/j/123"');
    for (const s of ['Mentors owe', 'Mentees owe', 'Waiting on you']) expect(r.html).toContain(s);
    expect(r.html).not.toContain('<script>');
    expect(r.text).toContain('MENTORS OWE');
  });
  it('says so when nothing is overdue', () => {
    const snap = snapshot();
    snap.mentees = [snap.mentees[0]];
    snap.feedback[0].mentee_acknowledged_at = '2026-12-02T00:00:00Z';
    snap.graduations = [];
    snap.selfCheckIns[0].reviewed_at = '2026-12-09T00:00:00Z';
    const r = buildReminder(buildModel(snap, TODAY));
    expect(r.subject).toBe('Monday to-do: nothing overdue (Dec 14)');
    expect(r.html).toContain('Nothing is overdue');
    expect(r.html).not.toContain('Mentors owe');
  });
});

// ---------------------------------------------------------------------------
describe('runMondayEmails', () => {
  it('does nothing unless MONDAY_EMAILS_ENABLED is on (default off)', async () => {
    const b = fakeBackend();
    for (const env of [{ ...ENV, MONDAY_EMAILS_ENABLED: undefined }, { ...ENV, MONDAY_EMAILS_ENABLED: '0' }, { ...ENV, MONDAY_EMAILS_ENABLED: '' }]) {
      expect(await run(b, { env })).toEqual({ status: 'disabled' });
    }
    expect(b.calls).toHaveLength(0);
  });
  it('does nothing on a non-Monday in Chicago, including late Sunday there', async () => {
    const b = fakeBackend();
    expect((await run(b, { now: TUESDAY })).status).toBe('not_monday');
    expect((await run(b, { now: new Date('2026-12-14T05:00:00Z') })).status).toBe('not_monday'); // Sunday 11 PM CST
    expect(b.calls).toHaveLength(0);
  });
  it('fires on Monday in daylight time too (14:00 UTC = 9 AM CDT)', async () => {
    const b = fakeBackend();
    const r = await run(b, { now: new Date('2026-06-15T14:00:00Z') });
    expect(r.status).toBe('ok');
    expect(r.week_of).toBe('2026-06-15');
  });
  it('reports misconfiguration by variable name and sends nothing', async () => {
    const b = fakeBackend();
    const r = await run(b, { env: { ...ENV, RESEND_API_KEY: '' } });
    expect(r.status).toBe('misconfigured');
    expect(r.missing).toEqual(['RESEND_API_KEY']);
    expect(b.calls).toHaveLength(0);
  });
  it('sends both emails to the admin only, once, with idempotency keys', async () => {
    const b = fakeBackend();
    const logs = [];
    const r = await run(b, { log: (m) => logs.push(m) });
    expect(r).toEqual({ status: 'ok', today: TODAY, week_of: TODAY, sent: ['weekly_report', 'feedback_reminder'], skipped: [], failures: [] });
    const sends = b.sends();
    expect(sends).toHaveLength(2);
    for (const s of sends) {
      expect(s.body.to).toEqual([DEFAULT_ADMIN_EMAIL]);
      expect(s.body.from).toBe('AXEN Mentorship Hub <reminders@andresaviles.com>');
      expect(s.headers.Authorization).toBe('Bearer re_test_key');
    }
    expect(sends[0].body.subject).toMatch(/^Mentorship weekly report/);
    expect(sends[1].body.subject).toMatch(/^Monday to-do/);
    expect(sends.map(s => s.headers['Idempotency-Key'])).toEqual(['monday-emails/weekly_report/2026-12-14', 'monday-emails/feedback_reminder/2026-12-14']);
    // no mentor or mentee address anywhere in the outgoing mail
    expect(JSON.stringify(sends.map(s => s.body.to))).not.toMatch(/maria|sam@/);
    expect(b.db.log.map(l => l.email_kind)).toEqual(['weekly_report', 'feedback_reminder']);
    expect(logs.join('\n')).not.toMatch(/Ava|Maria|aaviles|re_test_key|test-service-key/);
  });
  it('honors a custom recipient', async () => {
    const b = fakeBackend();
    await run(b, { env: { ...ENV, MONDAY_EMAILS_TO: 'me@example.com' } });
    expect(b.sends().every(s => s.body.to[0] === 'me@example.com')).toBe(true);
  });
  it('a second run the same week sends nothing (idempotent)', async () => {
    const b = fakeBackend();
    await run(b);
    const again = await run(b, { now: new Date('2026-12-14T20:00:00Z') });
    expect(again.status).toBe('already_sent');
    expect(b.sends()).toHaveLength(2);
  });
  it('sends only the email that is still missing', async () => {
    const b = fakeBackend({ log: [{ email_kind: 'weekly_report', week_of: TODAY }] });
    const r = await run(b);
    expect(r.sent).toEqual(['feedback_reminder']);
    expect(b.sends()).toHaveLength(1);
  });
  it('next week is a new week', async () => {
    const b = fakeBackend({ log: [{ email_kind: 'weekly_report', week_of: '2026-12-07' }, { email_kind: 'feedback_reminder', week_of: '2026-12-07' }] });
    expect((await run(b)).sent).toHaveLength(2);
  });
  it('skips an email another run already claimed', async () => {
    const b = fakeBackend({ raceKinds: new Set(['weekly_report']) });
    const r = await run(b);
    expect(r.skipped).toEqual(['weekly_report']);
    expect(r.sent).toEqual(['feedback_reminder']);
  });
  it('releases the claim when Resend fails, and still sends the other email', async () => {
    const b = fakeBackend({ resendFails: new Set(['Mentorship weekly report']) });
    const r = await run(b);
    expect(r.status).toBe('error');
    expect(r.sent).toEqual(['feedback_reminder']);
    expect(r.failures).toEqual([{ kind: 'weekly_report', error: 'Resend request failed (500)' }]);
    expect(b.db.log.map(l => l.email_kind)).toEqual(['feedback_reminder']);
  });
  it('sends nothing when the log table is missing (migration 0010 not run)', async () => {
    const b = fakeBackend({ logTableMissing: true });
    const r = await run(b);
    expect(r.status).toBe('error');
    expect(r.error).toMatch(/monday_email_log/);
    expect(b.sends()).toHaveLength(0);
  });
  it('dry run reports what would go out without claiming or sending', async () => {
    const b = fakeBackend({ log: [{ email_kind: 'weekly_report', week_of: TODAY }] });
    const r = await run(b, { dryRun: true, env: { ...ENV, RESEND_API_KEY: '' } });
    expect(r).toEqual({ status: 'dry_run', today: TODAY, week_of: TODAY, would_send: ['feedback_reminder'], already_sent: ['weekly_report'] });
    expect(b.calls.every(c => c.method === 'GET')).toBe(true);
    expect(b.sends()).toHaveLength(0);
  });
  it('pages through large tables', async () => {
    const snap = snapshot();
    const extra = Array.from({ length: 1200 }, (_, i) => ({ id: `z${i}`, mentee_id: 'a', date: '2026-01-01', total_closed: 0, next_check_in_date: null, created_at: '2026-01-01T00:00:00Z' }));
    snap.checkIns = [...snap.checkIns, ...extra];
    const b = fakeBackend({ snap });
    await run(b);
    expect(b.calls.filter(c => c.url.includes('/check_ins?')).length).toBe(2);
  });
});

// ---------------------------------------------------------------------------
describe('handleMondayPreview', () => {
  const admins = { 'admin-token': { id: '11111111-1111-1111-1111-111111111111', role: 'admin' }, 'mentor-token': { id: '22222222-2222-2222-2222-222222222222', role: 'mentor' } };
  const preview = (b, over = {}) => handleMondayPreview({ authorization: AUTH, env: { ...ENV, MONDAY_EMAILS_ENABLED: undefined }, fetch: b.fetchFn, now: MONDAY, ...over });
  it('rejects missing and wrong credentials', async () => {
    const b = fakeBackend({ admins });
    expect((await preview(b, { authorization: undefined })).status).toBe(401);
    expect((await preview(b, { authorization: 'Bearer nope' })).status).toBe(401);
    expect((await preview(b, { authorization: 'Bearer mentor-token' })).status).toBe(401);
    expect(b.calls.some(c => c.url.includes('/mentees'))).toBe(false); // no data read before auth
  });
  it('accepts the cron secret or a signed-in admin', async () => {
    const b = fakeBackend({ admins });
    expect((await preview(b)).status).toBe(200);
    expect((await preview(b, { authorization: 'Bearer admin-token' })).status).toBe(200);
  });
  it('renders html without sending, writing or needing the flag', async () => {
    const b = fakeBackend();
    const r = await preview(b);
    expect(r.contentType).toMatch(/text\/html/);
    expect(r.raw).toContain('Weekly report');
    expect(b.sends()).toHaveLength(0);
    expect(b.calls.every(c => c.method === 'GET')).toBe(true);
  });
  it('supports which / format / date', async () => {
    const b = fakeBackend();
    const rem = await preview(b, { query: new URLSearchParams('which=reminder&format=text') });
    expect(rem.raw).toMatch(/^Subject: Monday to-do/);
    const both = await preview(b, { query: new URLSearchParams('which=both&date=2026-12-21') });
    expect(Object.keys(both.body.emails)).toEqual(['weekly_report', 'feedback_reminder']);
    expect(both.body).toMatchObject({ preview: true, sent: false, today: '2026-12-21', is_monday: true });
    expect((await preview(b, { query: new URLSearchParams('date=tomorrow') })).status).toBe(400);
    expect((await preview(b, { query: new URLSearchParams('which=nope') })).status).toBe(400);
    expect((await preview(b, { query: new URLSearchParams('format=pdf') })).status).toBe(400);
  });
  it('405 for non-GET and 503 when unconfigured', async () => {
    const b = fakeBackend();
    expect((await preview(b, { method: 'POST' })).status).toBe(405);
    expect((await preview(b, { env: {} })).status).toBe(503);
  });
});

// ---------------------------------------------------------------------------
// the Vercel adapters
// ---------------------------------------------------------------------------
function callHandler(h, { url = '/api/x', headers = {}, method = 'GET' } = {}) {
  return new Promise((resolveP) => {
    const res = { statusCode: 0, headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(body) { resolveP({ status: this.statusCode, headers: this.headers, body }); } };
    h({ url, method, headers }, res);
  });
}

describe('cron hook (api/cron/lead-reminders.js)', () => {
  it('rejects unauthenticated calls without touching Monday logic', async () => {
    const saved = process.env.CRON_SECRET;
    process.env.CRON_SECRET = SECRET;
    try {
      const r = await callHandler(handler, { headers: {} });
      expect(r.status).toBe(401);
      expect(JSON.parse(r.body).monday_emails).toBeUndefined();
    } finally {
      if (saved === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = saved;
    }
  });
  it('reports monday_emails: disabled by default and keeps the lead-reminder result', async () => {
    const saved = { ...process.env };
    Object.assign(process.env, { CRON_SECRET: SECRET, SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'k' });
    delete process.env.MONDAY_EMAILS_ENABLED;
    const realFetch = globalThis.fetch;
    globalThis.fetch = async () => ({ ok: true, status: 200, text: async () => '[]' });
    try {
      const r = await callHandler(handler, { url: '/api/cron/lead-reminders?dry_run=1', headers: { authorization: AUTH } });
      const body = JSON.parse(r.body);
      expect(r.status).toBe(200);
      expect(body.dry_run).toBe(true);
      expect(body.monday_emails).toEqual({ status: 'disabled' });
    } finally {
      globalThis.fetch = realFetch;
      for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
      Object.assign(process.env, saved);
    }
  });
});

describe('preview route (api/admin/monday-preview.js)', () => {
  it('is 401 without credentials', async () => {
    const saved = { ...process.env };
    Object.assign(process.env, { CRON_SECRET: SECRET, SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'k' });
    try {
      expect((await callHandler(previewHandler)).status).toBe(401);
    } finally {
      for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
      Object.assign(process.env, saved);
    }
  });
});

describe('deployment config', () => {
  it('adds no third cron: only the two existing crons are in vercel.json', () => {
    const cfg = JSON.parse(readFileSync(resolve(root, 'vercel.json'), 'utf8'));
    expect(cfg.crons.map(c => c.path)).toEqual(['/api/cron/lead-reminders', '/api/hooks/activity-notifications?min_age_seconds=300']);
  });
  it('the migration only adds the log table, service-role only', () => {
    const sql = readFileSync(resolve(root, 'supabase/migrations/0010_monday_emails.sql'), 'utf8');
    expect(sql).toMatch(/create table if not exists public\.monday_email_log/);
    expect(sql).toMatch(/unique \(email_kind, week_of\)/);
    expect(sql).toMatch(/enable row level security/);
    expect(sql).toMatch(/revoke all on public\.monday_email_log from anon, authenticated/);
    expect(sql).not.toMatch(/drop (table|column)|delete from|truncate/i);
  });
});
