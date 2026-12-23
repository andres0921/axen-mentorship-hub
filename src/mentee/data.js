// Mentee portal data access. Queries ONLY mentee-safe tables/columns and RPCs;
// RLS enforces it anyway (private side tables, escalations and graduation
// recommendations return nothing to a mentee).
import { supabase } from '../shared/supabase.js';
import { throwIfError } from '../shared/format.js';
import { loadProgramSettings } from '../shared/program.js';
import { isMissingTable } from '../shared/leads.js';

export const m = {
  mentee: null,
  mentor: null,
  progress: null,
  checkIns: [],
  kickoffs: [],
  feedback: [],
  selfCheckIns: [],
  helpRequests: [],
  leads: [],
  interactions: [],
  leadsAvailable: true,
  reviews: [],
  reviewsAvailable: true,
  onboarding: null,
  onboardingPrefill: null,
  onboardingAvailable: true,
};

const CHECK_IN_COLUMNS = [
  'id', 'check_in_number', 'date', 'stage_at_time', 'meeting_format',
  'lead_generation_activity', 'light_speed_vt_progress', 'lofty_crm_usage',
  'transactions_in_pipeline', 'total_closed', 'specific_direction_given', 'prior_commitment_status',
  'topics_discussed', 'key_coaching_points', 'student_commitment', 'commitment_due_date',
  'next_check_in_date', 'next_check_in_format', 'created_at',
].join(', ');

const FEEDBACK_COLUMNS = 'id, date, feedback_type, strengths, areas_for_improvement, specific_observations, recommended_actions, shared_at, mentee_acknowledged_at, created_at';
const KICKOFF_COLUMNS = 'id, date_time, meeting_link, student_why_notes, expectations_notes, systems_activated, agreed_check_in_cadence, initial_commitment, next_check_in_date, created_at';

export async function loadMenteeRow() {
  const { data, error } = await supabase
    .from('mentees')
    .select('id, full_name, email, phone, program_start_date, current_stage, status, portal_access')
    .maybeSingle();
  throwIfError(error, 'Could not load your record');
  m.mentee = data;
  return data;
}

export async function loadAll() {
  const [ciRes, koRes, fbRes, sciRes, hrRes, mentorRes, progRes] = await Promise.all([
    supabase.from('check_ins').select(CHECK_IN_COLUMNS).order('date', { ascending: false }).order('created_at', { ascending: false }),
    supabase.from('kickoff_sessions').select(KICKOFF_COLUMNS).order('date_time', { ascending: false }),
    supabase.from('mentor_feedback').select(FEEDBACK_COLUMNS).order('date', { ascending: false }),
    supabase.from('self_check_ins').select('*').order('week_of', { ascending: false }),
    supabase.from('help_requests').select('id, category, urgency, message, status, mentor_response, created_at, updated_at').order('created_at', { ascending: false }),
    supabase.rpc('get_my_mentor'),
    supabase.rpc('get_my_graduation_progress'),
    loadProgramSettings(supabase),
  ]);
  throwIfError(ciRes.error, 'Could not load sessions');
  throwIfError(koRes.error, 'Could not load kickoff');
  throwIfError(fbRes.error, 'Could not load feedback');
  throwIfError(sciRes.error, 'Could not load your check-ins');
  throwIfError(hrRes.error, 'Could not load help requests');
  throwIfError(mentorRes.error, 'Could not load your mentor');
  throwIfError(progRes.error, 'Could not load graduation progress');
  m.checkIns = ciRes.data || [];
  m.kickoffs = koRes.data || [];
  m.feedback = fbRes.data || [];
  m.selfCheckIns = sciRes.data || [];
  m.helpRequests = hrRes.data || [];
  m.mentor = Array.isArray(mentorRes.data) ? (mentorRes.data[0] || null) : (mentorRes.data || null);
  m.progress = progRes.data || null;
  await loadLeads();
  await loadMentorReviews();
}

// ---------------------------------------------------------------------------
// Lead tracker (migration 0005). If the tables don't exist yet the Leads tab
// shows a "not available yet" note instead of breaking the whole portal.
// ---------------------------------------------------------------------------
const LEAD_COLUMNS = 'id, name, lead_type, status, phone, email, source, notes, last_contacted_at, next_follow_up_on, created_at, updated_at';
const INTERACTION_COLUMNS = 'id, lead_id, occurred_on, kind, note, follow_up_on, created_at';

export async function loadLeads() {
  const [leadsRes, intRes] = await Promise.all([
    supabase.from('leads').select(LEAD_COLUMNS).order('updated_at', { ascending: false }),
    supabase.from('lead_interactions').select(INTERACTION_COLUMNS)
      .order('occurred_on', { ascending: false }).order('created_at', { ascending: false }).limit(2000),
  ]);
  if (isMissingTable(leadsRes.error) || isMissingTable(intRes.error)) {
    m.leadsAvailable = false;
    m.leads = [];
    m.interactions = [];
    return;
  }
  throwIfError(leadsRes.error, 'Could not load your leads');
  throwIfError(intRes.error, 'Could not load lead activity');
  m.leadsAvailable = true;
  m.leads = leadsRes.data || [];
  m.interactions = intRes.data || [];
}

export async function saveLead(id, fields) {
  if (id) {
    const { data, error } = await supabase.from('leads')
      .update({ ...fields, updated_at: new Date().toISOString() }).eq('id', id).select('id');
    throwIfError(error, 'Could not update the lead');
    if (!data || !data.length) throw new Error('Could not update the lead: it no longer exists.');
    return id;
  }
  const { data, error } = await supabase.from('leads').insert({ ...fields, mentee_id: m.mentee.id }).select('id').single();
  throwIfError(error, 'Could not add the lead');
  return data.id;
}

export async function deleteLead(id) {
  const { error } = await supabase.from('leads').delete().eq('id', id);
  throwIfError(error, 'Could not delete the lead');
}

// The database trigger updates the lead's last_contacted_at / next_follow_up_on.
export async function logInteraction(fields) {
  const { error } = await supabase.from('lead_interactions').insert({ ...fields, mentee_id: m.mentee.id });
  throwIfError(error, 'Could not log the interaction');
}

export async function deleteInteraction(id) {
  const { error } = await supabase.from('lead_interactions').delete().eq('id', id);
  throwIfError(error, 'Could not delete the interaction');
}

export async function acceptInvitation() {
  const { error } = await supabase.rpc('accept_invitation');
  throwIfError(error, 'Could not activate your portal');
}

export async function updateMyPhone(phone) {
  const { error } = await supabase.rpc('update_my_phone', { p_phone: phone || null });
  throwIfError(error, 'Could not update your phone');
}

export async function saveSelfCheckIn(id, fields) {
  if (id) {
    const { data, error } = await supabase.from('self_check_ins').update(fields).eq('id', id).select('id');
    throwIfError(error, 'Could not update your check-in');
    if (!data || !data.length) throw new Error('This check-in has already been reviewed by your mentor and can no longer be edited.');
    return;
  }
  const { error } = await supabase.from('self_check_ins').insert({ ...fields, mentee_id: m.mentee.id });
  if (error && error.code === '23505') throw new Error('You already submitted a check-in for this week. Edit it instead.');
  throwIfError(error, 'Could not submit your check-in');
}

export async function submitHelpRequest({ category, urgency, message }) {
  const { error } = await supabase.from('help_requests').insert({ mentee_id: m.mentee.id, category, urgency, message });
  throwIfError(error, 'Could not send your request');
}

export async function cancelHelpRequest(id) {
  const { error } = await supabase.rpc('cancel_help_request', { p_id: id });
  throwIfError(error, 'Could not cancel the request');
}

export async function acknowledgeFeedback(id) {
  const { error } = await supabase.rpc('acknowledge_feedback', { p_feedback_id: id });
  throwIfError(error, 'Could not acknowledge');
}


// ---------------------------------------------------------------------------
// Mentor reviews (migration 0007). If the table is missing the form shows
// "isn't switched on yet" instead of breaking the portal.
// ---------------------------------------------------------------------------
const REVIEW_COLUMNS = 'id, overall_rating, support_rating, guidance_rating, responsiveness_rating, comment, is_anonymous, created_at';

export async function loadMentorReviews() {
  const res = await supabase.from('mentor_reviews')
    .select(REVIEW_COLUMNS)
    .order('created_at', { ascending: false });
  if (isMissingTable(res.error)) {
    m.reviewsAvailable = false;
    m.reviews = [];
    return;
  }
  throwIfError(res.error, 'Could not load your mentor feedback');
  m.reviewsAvailable = true;
  m.reviews = res.data || [];
}

export async function submitMentorReview(fields) {
  // No .select(): INSERT without RETURNING, so we never depend on the SELECT
  // policy applying to a brand-new row (see migration 0006).
  const { error } = await supabase.from('mentor_reviews').insert({
    ...fields,
    mentee_id: m.mentee.id,
  });
  if (error && (error.code === 'P0001' || /only active mentees|send more feedback after/i.test(error.message || ''))) {
    throw new Error(error.message);
  }
  throwIfError(error, 'Could not send your feedback');
}

// ---------------------------------------------------------------------------
// Onboarding profile (migration 0011). Read/written only through the mentee's
// own RPCs. If the migration isn't applied yet the portal falls back to the
// original phone-only welcome screen.
// ---------------------------------------------------------------------------
export async function loadOnboarding() {
  const { data, error } = await supabase.rpc('get_my_onboarding');
  if (error) {
    if (isMissingTable(error) || error.code === 'PGRST202' || /could not find the function/i.test(error.message || '')) {
      m.onboardingAvailable = false;
      m.onboarding = null;
      m.onboardingPrefill = null;
      return;
    }
    throwIfError(error, 'Could not load your onboarding answers');
  }
  m.onboardingAvailable = true;
  m.onboarding = (data && data.profile) || null;
  m.onboardingPrefill = (data && data.prefill) || null;
}

export async function saveMyOnboarding(fields) {
  const { error } = await supabase.rpc('save_my_onboarding', { p_data: fields });
  if (error && (error.code === '22023' || error.code === 'P0001')) throw new Error(error.message);
  throwIfError(error, 'Could not save your onboarding answers');
}
