// Renders both Monday emails from FAKE sample data (no network, no database).
//   node scripts/sample-monday-emails.mjs [outDir]
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildMondayEmails } from '../api/_lib/monday-emails.js';

const out = resolve(process.argv[2] || 'sample-emails');
mkdirSync(out, { recursive: true });
const today = '2026-12-14'; // a Monday

const mentor = (id, full_name) => ({ id, full_name, email: id + '@example.com', role: 'mentor' });
const mentee = (id, user_id, full_name, status, stage, portal, start) => ({
  id, user_id, full_name, status, current_stage: stage, portal_access: portal ? 'active' : 'none',
  mentee_user_id: portal ? 'mu-' + id : null, program_start_date: start, created_at: start + 'T12:00:00Z', updated_at: '2026-12-01T12:00:00Z',
});
const ci = (id, mentee_id, date, total_closed, next) => ({ id, mentee_id, date, total_closed, next_check_in_date: next, created_at: date + 'T20:00:00Z' });

const snapshot = {
  profiles: [mentor('m1', 'Maria Lopez'), mentor('m2', 'Sam Carter'), mentor('m3', 'Priya Shah')],
  mentees: [
    mentee('a', 'm1', 'Ava Thompson', 'active', 3, true, '2026-08-10'),
    mentee('b', 'm1', 'Ben Rivera', 'active', 1, true, '2026-10-05'),
    mentee('c', 'm2', 'Cara Nguyen', 'escalated', 3, false, '2026-07-20'),
    mentee('d', 'm2', 'Dan Okafor', 'graduated', 4, true, '2026-05-04'),
    mentee('e', 'm3', 'Eli Brooks', 'active', 2, true, '2026-09-14'),
    mentee('f', 'm3', 'Fiona Park', 'active', 1, false, '2026-12-02'),
    mentee('g', 'm1', 'Gus Martin', 'paused', 1, false, '2026-06-01'),
  ],
  checkIns: [
    ci('1', 'a', '2026-12-10', 3, '2026-12-17'), ci('2', 'a', '2026-12-03', 2, '2026-12-10'),
    ci('3', 'b', '2026-11-19', 1, '2026-11-26'),
    ci('4', 'c', '2026-12-09', 2, '2026-12-14'),
    ci('5', 'e', '2026-12-11', 1, '2026-12-18'),
  ],
  checkInPrivate: [{ check_in_id: '4', mentee_id: 'c', escalation_flag: true }],
  selfCheckIns: [
    { id: 's1', mentee_id: 'a', week_of: '2026-12-07', created_at: '2026-12-08T15:00:00Z', help_needed: false, reviewed_at: null },
    { id: 's2', mentee_id: 'e', week_of: '2026-12-07', created_at: '2026-12-09T15:00:00Z', help_needed: true, reviewed_at: null },
  ],
  helpRequests: [{ id: 'h1', mentee_id: 'c', category: 'transaction', urgency: 'urgent', status: 'open', created_at: '2026-12-09T15:00:00Z' }],
  escalations: [{ id: 'x1', mentee_id: 'c', date_of_submission: '2026-12-09', escalation_type: 'Compliance', status: 'submitted' }],
  feedback: [
    { id: 'f1', mentee_id: 'a', date: '2026-12-11', created_at: '2026-12-11T20:00:00Z', shared_with_mentee: true, shared_at: '2026-12-01T20:00:00Z', mentee_acknowledged_at: null },
    { id: 'f2', mentee_id: 'e', date: '2026-12-02', created_at: '2026-12-02T20:00:00Z', shared_with_mentee: true, shared_at: '2026-12-02T20:00:00Z', mentee_acknowledged_at: '2026-12-03T20:00:00Z' },
  ],
  graduations: [
    { id: 'g1', mentee_id: 'd', status: 'approved', date_of_submission: '2026-12-03', reviewed_at: '2026-12-05T18:00:00Z', created_at: '2026-12-03T10:00:00Z' },
    { id: 'g2', mentee_id: 'a', status: 'submitted', date_of_submission: '2026-12-11', reviewed_at: null, created_at: '2026-12-11T10:00:00Z' },
  ],
  settings: [{ graduation_closed_required: 4 }],
};

const emails = buildMondayEmails(snapshot, today, { siteUrl: 'https://mentorship.andresaviles.com' });
const names = { weekly_report: 'weekly-report', feedback_reminder: 'feedback-reminder' };
for (const [kind, e] of Object.entries(emails)) {
  writeFileSync(resolve(out, names[kind] + '.html'), e.html);
  writeFileSync(resolve(out, names[kind] + '.txt'), 'Subject: ' + e.subject + '\n\n' + e.text + '\n');
  console.log(kind + ': ' + e.subject);
}
