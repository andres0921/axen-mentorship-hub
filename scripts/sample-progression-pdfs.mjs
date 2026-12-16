// Generates sample progression PDFs with FAKE data for review.
// Usage: node scripts/sample-progression-pdfs.mjs [outDir]
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderFormPdf, pdfFilename } from '../api/_lib/progression-pdf.js';
import { pdfDataFromContext } from '../api/_lib/progression-data.js';

const out = resolve(process.argv[2] || '../sample-pdfs');
mkdirSync(out, { recursive: true });

const mentee = { id: 'm1', full_name: 'Jordan Sample', email: 'jordan.sample@example.com', phone: '(214) 555-0142', program_start_date: '2026-09-01', current_stage: 2, status: 'active', portal_access: 'active' };
const mentor = { id: 'u1', full_name: 'Taylor Mentor', email: 'taylor.mentor@example.com' };

const longText = 'Jordan followed up with every open lead within 24 hours and booked two buyer consultations. Focus for next week: finish the LightSpeed VT listing module, add 25 contacts to Lofty, and hold two open houses. We role-played the "thinking about selling" objection and agreed on a shorter follow-up text.';

const checkIn = {
  id: 'c3', mentee_id: 'm1', check_in_number: 3, date: '2026-12-08', stage_at_time: 2, meeting_format: 'Zoom',
  lead_generation_activity: 4, light_speed_vt_progress: 3, lofty_crm_usage: 2,
  transactions_in_pipeline: 2, total_closed: 1,
  specific_direction_given: 'Prioritize warm outreach to the sphere; block 8-10 AM daily for calls.',
  resources_directed_to: ['lightspeed_vt', 'live_onboarding', 'deal_desk'],
  resources_directed_note: 'Module 4 - Listings & Pricing',
  prior_commitment_status: 'partial',
  topics_discussed: 'Follow-up cadence, open house plan, CRM hygiene. Notes with "smart quotes" and an em dash — checked.',
  key_coaching_points: longText,
  student_commitment: 'Call 20 sphere contacts and log every conversation in Lofty.',
  commitment_due_date: '2026-12-14',
  next_check_in_date: '2026-12-15', next_check_in_format: 'Zoom',
  shared_with_mentee: true, created_at: '2026-12-08T15:00:00Z',
};
const checkInCtx = {
  form_type: 'check_in', source: checkIn,
  private: { general_assessment_notes: 'MENTOR ONLY: strong momentum, but CRM discipline is slipping. Watch for missed follow-ups.', verification_notes: 'MENTOR ONLY: 12 of 20 calls logged.', escalation_flag: false, escalation_notes: null },
  history: [
    { id: 'c1', date: '2026-11-20', shared_with_mentee: true },
    { id: 'c2', date: '2026-12-01', shared_with_mentee: false },
    { id: 'c3', date: '2026-12-08', shared_with_mentee: true },
  ],
  mentee, mentor, graduation_closed_required: 4,
};

const kickoffCtx = {
  form_type: 'kickoff',
  source: { id: 'k1', date_time: '2026-09-02T20:00:00Z', meeting_link: 'https://zoom.example.com/j/000000', student_why_notes: 'Wants to build a business that gives her family more time and flexibility. Inspired by her aunt, a top agent.', expectations_notes: 'Weekly check-ins for the first 30 days, then bi-weekly. Every session ends with a commitment.', systems_activated: ['Lofty CRM', 'LightSpeed VT', 'SkySlope', 'Nexa Lending'], agreed_check_in_cadence: 'Weekly on Tuesdays at 3 PM CT', initial_commitment: 'Import all contacts into Lofty and finish VT Module 1.', next_check_in_date: '2026-09-09' },
  mentee, mentor, graduation_closed_required: 4,
};

const graduationCtx = {
  form_type: 'graduation',
  source: {
    id: 'g1', date_of_submission: '2026-12-10', program_start_date: '2026-03-02',
    closed_transactions_confirmed: true, light_speed_vt_completed: true, nexa_lending_connected: true, lofty_crm_proficient: true, mentor_recommends: true,
    closed_transactions: [
      { propertyAddress: '101 Sample St, Dallas TX', closeDate: '2026-06-12', salePrice: 385000, skySlopeFileNumber: 'SS-1001' },
      { propertyAddress: '202 Example Ave, Plano TX', closeDate: '2026-08-03', salePrice: 412500, skySlopeFileNumber: 'SS-1002' },
      { propertyAddress: '303 Placeholder Dr, Frisco TX', closeDate: '2026-10-19', salePrice: 525000, skySlopeFileNumber: 'SS-1003' },
      { propertyAddress: '404 Faux Ln, McKinney TX', closeDate: '2026-12-01', salePrice: 349900, skySlopeFileNumber: 'SS-1004' },
    ],
    mentor_recommendation_statement: 'Jordan consistently runs the 80/20 routine, manages the pipeline independently in Lofty, and has closed four transactions with excellent client reviews. Ready to graduate.',
    status: 'approved', reviewed_at: '2026-12-12T18:30:00Z', review_note: 'MENTOR ONLY: approved by admin; schedule graduation shout-out.',
  },
  mentee: { ...mentee, status: 'graduated' }, mentor, graduation_closed_required: 4,
};

const escalationCtx = {
  form_type: 'escalation',
  source: { id: 'e1', date_of_submission: '2026-12-05', student_program_stage: 'Stage 2', escalation_type: 'disengaged', situation_summary: 'Missed three check-ins in a row since Nov 10; no response to calls or texts.', actions_already_taken: ['Attempted to contact student — dates: Nov 12, Nov 17, Nov 24', 'Adjusted check-in frequency', 'Sent a handwritten note'], recommended_next_step: 'Student review / intervention from the National Director', additional_context: 'Possible personal issue; handle with care.', status: 'submitted' },
  mentee, mentor, graduation_closed_required: 4,
};

const jobs = [
  ['check_in', checkInCtx, 'mentor'], ['check_in', checkInCtx, 'mentee'],
  ['kickoff', kickoffCtx, 'mentor'], ['kickoff', kickoffCtx, 'mentee'],
  ['graduation', graduationCtx, 'mentor'], ['graduation', graduationCtx, 'mentee'],
  ['escalation', escalationCtx, 'mentor'],
];
for (const [type, ctx, audience] of jobs) {
  const bytes = await renderFormPdf(type, pdfDataFromContext(ctx, audience));
  const file = `${out}/${pdfFilename(type, ctx, audience)}`;
  writeFileSync(file, bytes);
  console.log(file, bytes.length, 'bytes');
}
