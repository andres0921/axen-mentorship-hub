// Mentee → mentor reviews: constants and pure helpers shared by the mentee
// portal and the mentor app. No DOM, no Supabase: everything here is unit-tested.

export const REVIEW_CADENCE_DAYS = 30;

export const REVIEW_QUESTIONS = [
  ['overall_rating', 'Overall'],
  ['support_rating', 'How supported do you feel?'],
  ['guidance_rating', 'How clear and useful is the guidance?'],
  ['responsiveness_rating', 'How responsive is your mentor?'],
];

const DAYS_MS = 24 * 60 * 60 * 1000;

function asDate(v) {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function nextReviewAllowedAt(latestCreatedAt, now = new Date()) {
  const last = asDate(latestCreatedAt);
  if (!last) return null;
  const next = new Date(last.getTime() + REVIEW_CADENCE_DAYS * DAYS_MS);
  return next.getTime() > asDate(now).getTime() ? next : null;
}

export function latestReview(reviews) {
  const rows = Array.isArray(reviews) ? reviews : [];
  return rows.slice().sort((a, b) => {
    const ta = asDate(a && a.created_at);
    const tb = asDate(b && b.created_at);
    return (tb ? tb.getTime() : 0) - (ta ? ta.getTime() : 0);
  })[0] || null;
}

export function canSubmitReview(reviews, now = new Date()) {
  const latest = latestReview(reviews);
  return !nextReviewAllowedAt(latest && latest.created_at, now);
}

function avg(rows, key) {
  const nums = rows.map(r => Number(r[key])).filter(n => n >= 1 && n <= 5);
  if (!nums.length) return null;
  return Math.round((nums.reduce((s, n) => s + n, 0) / nums.length) * 10) / 10;
}

export function summarizeReviews(reviews) {
  const rows = Array.isArray(reviews) ? reviews : [];
  return {
    count: rows.length,
    avgOverall: avg(rows, 'overall_rating'),
    avgSupport: avg(rows, 'support_rating'),
    avgGuidance: avg(rows, 'guidance_rating'),
    avgResponsiveness: avg(rows, 'responsiveness_rating'),
  };
}

// Staff-facing display. A missing mentee_id (the view nulls it for the
// assigned mentor on anonymous rows) always hides the name and is not linkable,
// even if is_anonymous is somehow false. If mentee_id is present (a different
// admin moderating), the name is shown and an Anonymous badge can still appear.
export function displayReview(row, { mentees = [], menteeNameOf } = {}) {
  const r = row || {};
  const menteeId = r.mentee_id || null;
  let name = null;
  if (menteeId) {
    if (typeof menteeNameOf === 'function') name = menteeNameOf(menteeId);
    else {
      const m = mentees.find(x => x.id === menteeId);
      name = (m && (m.fullName || m.full_name)) || null;
    }
  }
  return {
    id: r.id,
    menteeId,
    mentorId: r.mentor_id || null,
    isAnonymous: !!r.is_anonymous,
    author: menteeId ? (name || 'Mentee') : 'Anonymous mentee',
    linkable: !!menteeId,
    createdAt: r.created_at,
    overallRating: r.overall_rating,
    supportRating: r.support_rating,
    guidanceRating: r.guidance_rating,
    responsivenessRating: r.responsiveness_rating,
    comment: r.comment || '',
  };
}

function rating(v) {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 5 ? n : null;
}

export function readMentorReviewForm(get) {
  const overall = rating(get('overall_rating'));
  const support = rating(get('support_rating'));
  const guidance = rating(get('guidance_rating'));
  const responsiveness = rating(get('responsiveness_rating'));
  if (!overall || !support || !guidance || !responsiveness) {
    throw new Error('Please rate each question from 1 to 5.');
  }
  const comment = String(get('comment') || '').trim();
  if (comment.length > 5000) throw new Error('Please keep your comment to 5,000 characters.');
  const rawAnon = get('is_anonymous');
  const isAnonymous = rawAnon === true || rawAnon === 'on' || rawAnon === 'true' || rawAnon === '1';
  return {
    overall_rating: overall,
    support_rating: support,
    guidance_rating: guidance,
    responsiveness_rating: responsiveness,
    comment: comment || null,
    is_anonymous: isAnonymous,
  };
}
