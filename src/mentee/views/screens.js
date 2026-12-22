// Mentee portal screens. Every value that came from the database goes through esc().
import { esc, safeUrl } from '../../shared/esc.js';
import { formatDate, formatDateTime, daysInProgram, weekOf, PRIOR_COMMITMENT_LABELS } from '../../shared/format.js';
import { closedRequired, stageCount, scoreThreshold } from '../../shared/program.js';
import { buildTrendChart } from '../../shared/chart.js';
import { REVIEW_QUESTIONS, canSubmitReview, nextReviewAllowedAt, latestReview } from '../../shared/mentor-reviews.js';
import { m } from '../data.js';
import { icon, initials, emptyState } from './ui.js';
import { onboardingFieldsHtml, onboardingAnswersHtml } from '../../shared/onboarding.js';

const INPUT = 'w-full border border-navy-200 rounded-xl px-4 py-3 text-base bg-white';
const CARD = 'card p-5';

// Mentees never see "escalated"; it's an internal mentor/admin state.
const STATUS_LABELS = { active: 'Active', escalated: 'Active', paused: 'Paused', graduated: 'Graduated', dropped: 'Inactive' };
export const HELP_CATEGORIES = [
  ['transaction', 'Transaction question'],
  ['compliance_legal', 'Compliance / legal'],
  ['systems_access', 'Systems access (Lofty, VT, SkySlope…)'],
  ['personal', 'Personal / wellbeing'],
  ['other', 'Other'],
];
const HELP_STATUS = {
  open: ['Waiting for your mentor', 'bg-amber-100 text-amber-800'],
  acknowledged: ['Your mentor is on it', 'bg-navy-100 text-navy-800'],
  resolved: ['Resolved', 'bg-emerald-100 text-emerald-800'],
  escalated: ['Passed to the program team', 'bg-navy-100 text-navy-800'],
  cancelled: ['Cancelled', 'bg-gray-100 text-gray-600'],
};

function firstName(full) {
  return String(full || '').trim().split(/\s+/)[0] || 'there';
}

function line(label, value) {
  if (value === null || value === undefined || value === '') return '';
  return `<div class="mp-kv"><span class="mp-kv-label">${esc(label)}</span><span class="mp-kv-value">${esc(value)}</span></div>`;
}

function scorePill(label, v) {
  return `<div class="text-center"><div class="text-xs text-navy-700/50 mb-1">${esc(label)}</div>${v ? `<span class="score-pill score-${esc(v)}">${esc(v)}</span>` : '<span class="text-navy-700/40">—</span>'}</div>`;
}

export function mentorCard(mentor, { compact = false, feedbackCta = false } = {}) {
  if (!mentor) {
    return `<div class="${CARD} mp-mentor-card">${emptyState({ iconName: 'account', title: 'Your mentor', body: 'Your mentor’s details will appear here.' })}</div>`;
  }
  const booking = safeUrl(mentor.booking_url);
  const name = mentor.full_name || mentor.email || 'Your mentor';
  const tel = mentor.phone ? String(mentor.phone).replace(/[^0-9+]/g, '') : '';
  return `
    <div class="${CARD} mp-mentor-card">
      <div class="mp-eyebrow">Your mentor</div>
      <div class="mp-mentor-row">
        <span class="mp-avatar mp-avatar-lg" aria-hidden="true">${esc(initials(name))}</span>
        <div class="min-w-0">
          <div class="mp-mentor-name">${esc(name)}</div>
          <div class="text-sm text-navy-500">AXEN mentor</div>
        </div>
      </div>
      ${compact ? '' : `
        <div class="mp-contact-list">
          ${mentor.email ? `<a href="mailto:${esc(mentor.email)}" class="mp-contact">${icon('mail')}<span class="break-all">${esc(mentor.email)}</span></a>` : ''}
          ${mentor.phone ? `<a href="tel:${esc(tel)}" class="mp-contact">${icon('phone')}<span>${esc(mentor.phone)}</span></a>` : ''}
        </div>
        ${booking ? `<a href="${esc(booking)}" target="_blank" rel="noopener noreferrer" class="mp-btn mp-btn-dark w-full mt-4">${icon('calendar')}<span>Book time with your mentor</span></a>` : ''}`}
      ${feedbackCta && m.reviewsAvailable ? `<a href="#mentor-feedback" class="mp-btn mp-btn-ghost w-full mt-3">${icon('star')}<span>Leave feedback for your mentor</span></a>` : ''}
    </div>`;
}

function programOverview() {
  const n = stageCount();
  const stages = Array.from({ length: n }, (_, i) => i + 1);
  return `
    <div class="${CARD}">
      <h3 class="font-medium mb-3">How the program works</h3>
      <ol class="space-y-2 text-sm">
        ${stages.map(s => `<li>Stage ${s}</li>`).join('')}
      </ol>
      <h4 class="font-medium mt-4 mb-2 text-sm">To graduate</h4>
      <ul class="text-sm space-y-1 list-disc ml-5">
        <li>${esc(closedRequired())} closed transactions</li>
        <li>All LightSpeed VT modules complete</li>
        <li>Proficient in Lofty CRM</li>
        <li>Connected with your Nexa Lending partner</li>
        <li>Your mentor’s recommendation, approved by the program</li>
      </ul>
    </div>`;
}

// ---------------------------------------------------------------------------
export function welcomeScreen() {
  const me = m.mentee;
  const expanded = m.onboardingAvailable;
  const prefill = m.onboarding || m.onboardingPrefill;
  return `
    <div class="space-y-4 mp-readable">
      <div class="${CARD} mp-welcome-hero text-white">
        <div class="font-display text-3xl">Welcome, ${esc(firstName(me.full_name))}!</div>
        <p class="text-sm text-white/80 mt-2">This is your AXEN mentorship portal: your progress, your sessions, weekly check-ins and a direct line to your mentor.</p>
      </div>
      ${mentorCard(m.mentor)}
      ${programOverview()}
      <form id="welcome-form" class="${CARD} space-y-4">
        <div class="space-y-3">
          <label class="block text-sm font-medium" for="welcome-phone">Confirm your phone number</label>
          <input id="welcome-phone" name="phone" type="tel" autocomplete="tel" value="${esc(me.phone || (prefill && prefill.phone) || '')}" class="${INPUT}" placeholder="(555) 555-5555">
        </div>
        ${expanded ? `
        <div class="pt-4 border-t border-navy-100">
          <h3 class="font-medium">About you and your goals</h3>
          <p class="text-sm text-navy-700/70 mt-1">${prefill
            ? 'We pre-filled what you shared on the intake form. Review it, update anything that changed, and continue.'
            : 'Help your mentor get to know you. Answer what you can; you can update these later from Account.'}</p>
        </div>
        ${onboardingFieldsHtml(prefill || {}, { inputCls: INPUT })}` : ''}
        <div data-form-error class="hidden text-sm p-3 rounded-xl bg-red-50 text-red-800" role="alert"></div>
        <button type="submit" class="w-full btn-primary py-3 rounded-xl">Get started</button>
      </form>
    </div>`;
}

// ---------------------------------------------------------------------------
// Onboarding & goals, editable later from Account (#onboarding).
export function onboardingScreen() {
  if (!m.onboardingAvailable) {
    return `<div>${pageHeader('Onboarding & goals')}<div class="${CARD}">${emptyState({ iconName: 'account', title: 'This isn’t switched on yet' })}</div></div>`;
  }
  const row = m.onboarding || m.onboardingPrefill || {};
  return `
    <div>
      ${pageHeader('Onboarding & goals', { sub: 'Your experience, your “why” and your goals. Your mentor sees these.' })}
      <form id="onboarding-form" class="${CARD} space-y-4 mp-readable">
        ${onboardingFieldsHtml(row, { inputCls: INPUT })}
        <div data-form-error class="hidden text-sm p-3 rounded-xl bg-red-50 text-red-800" role="alert"></div>
        <div class="flex flex-col sm:flex-row gap-2">
          <button type="submit" class="mp-btn mp-btn-gold sm:w-auto w-full"><span>Save</span></button>
          <a href="#account" class="mp-btn mp-btn-ghost sm:w-auto w-full"><span>Back to account</span></a>
        </div>
      </form>
    </div>`;
}

function onboardingAccountCard() {
  if (!m.onboardingAvailable) return '';
  const o = m.onboarding;
  return `
    <div class="${CARD}">
      <div class="flex items-center justify-between gap-2 mb-3">
        <h3 class="font-medium">Onboarding & goals</h3>
        <a href="#onboarding" class="text-sm underline min-h-[44px] inline-flex items-center">${o && o.completed_at ? 'Edit' : 'Fill out'}</a>
      </div>
      ${o ? onboardingAnswersHtml(o) : '<div class="text-sm text-navy-700/60">Tell your mentor about your experience and goals.</div>'}
    </div>`;
}

// ---------------------------------------------------------------------------
function latestSharedCheckIn() {
  return m.checkIns[0] || null; // ordered newest first
}

function thisWeeksSelfCheckIn() {
  const wk = weekOf();
  return m.selfCheckIns.find(s => s.week_of === wk) || null;
}

function nextCheckIn() {
  const ci = latestSharedCheckIn();
  if (ci && (ci.next_check_in_date || ci.next_check_in_format)) {
    return { date: ci.next_check_in_date, format: ci.next_check_in_format };
  }
  const k = m.kickoffs[0];
  if (k && (k.next_check_in_date || k.agreed_check_in_cadence)) {
    return { date: k.next_check_in_date, format: k.agreed_check_in_cadence, link: k.meeting_link };
  }
  return null;
}

function currentCommitment() {
  const ci = m.checkIns.find(c => c.student_commitment);
  if (ci) return { text: ci.student_commitment, due: ci.commitment_due_date };
  const k = m.kickoffs.find(x => x.initial_commitment);
  if (k) return { text: k.initial_commitment, due: k.next_check_in_date };
  return null;
}

const REC_LABEL = {
  not_started: 'Not yet submitted',
  submitted: 'Submitted, awaiting program approval',
  approved: 'Approved 🎓',
  declined: 'Not approved yet, talk to your mentor',
};

// Graduation checklist items (same source as before: m.progress).
function graduationItems() {
  const p = m.progress;
  if (!p) return [];
  return [
    { label: `${p.closed_required} closed transactions`, done: p.closed_done, detail: `${p.closed}/${p.closed_required}`, closed: { n: Number(p.closed) || 0, req: Number(p.closed_required) || 0 } },
    { label: 'LightSpeed VT complete', done: p.vt_complete },
    { label: 'Lofty CRM proficient', done: p.lofty_proficient },
    { label: 'Nexa Lending connected', done: p.nexa_connected },
    { label: 'Mentor recommendation', done: p.recommendation_status === 'approved', detail: REC_LABEL[p.recommendation_status] || p.recommendation_status },
  ];
}

function dealDots(closed) {
  if (!closed || !closed.req || closed.req > 12) return '';
  const filled = Math.max(0, Math.min(closed.n, closed.req));
  return `<span class="mp-deal-dots" role="img" aria-label="${esc(filled)} of ${esc(closed.req)} closed deals">
    ${Array.from({ length: closed.req }, (_, i) => `<span class="mp-deal-dot ${i < filled ? 'is-filled' : ''}" aria-hidden="true">${i < filled ? icon('key') : esc(i + 1)}</span>`).join('')}
  </span>`;
}

function progressRing(done, total) {
  const pct = total ? done / total : 0;
  const r = 34;
  const c = 2 * Math.PI * r;
  return `
    <div class="mp-ring" role="img" aria-label="${esc(done)} of ${esc(total)} graduation steps complete">
      <svg viewBox="0 0 80 80" aria-hidden="true">
        <circle cx="40" cy="40" r="${r}" class="mp-ring-track"/>
        <circle cx="40" cy="40" r="${r}" class="mp-ring-value progress-ring" style="stroke-dasharray:${c.toFixed(2)};stroke-dashoffset:${(c * (1 - pct)).toFixed(2)}"/>
      </svg>
      <div class="mp-ring-label" aria-hidden="true"><span class="mp-ring-num">${esc(done)}</span><span class="mp-ring-den">/${esc(total)}</span></div>
    </div>`;
}

function progressCard() {
  const items = graduationItems();
  if (!items.length) return '';
  const done = items.filter(i => i.done).length;
  return `
    <section class="${CARD} mp-progress" aria-labelledby="grad-progress-title">
      <div class="mp-progress-head">
        ${progressRing(done, items.length)}
        <div class="min-w-0">
          <div class="mp-eyebrow">Road to graduation</div>
          <h3 id="grad-progress-title" class="mp-card-title mp-card-title-lg">Graduation progress</h3>
          <p class="text-sm text-navy-500 mt-0.5">${done === items.length ? 'All steps complete 🎉' : `${items.length - done} step${items.length - done === 1 ? '' : 's'} to go`}</p>
        </div>
      </div>
      <ul class="mp-check-list">
        ${items.map(i => `
          <li class="mp-check-item ${i.done ? 'is-done' : ''}">
            <span class="mp-check-mark" aria-hidden="true">${i.done ? icon('check') : ''}</span>
            <span class="mp-check-text">
              <span class="mp-check-label">${esc(i.label)}<span class="sr-only">${i.done ? ', complete' : ', not complete yet'}</span></span>
              ${i.closed ? dealDots(i.closed) : ''}
            </span>
            ${!i.closed && i.detail ? `<span class="mp-check-detail">${esc(i.detail)}</span>` : ''}
          </li>`).join('')}
      </ul>
      <p class="mp-footnote">Based on the check-ins your mentor has shared with you. A score of ${esc(scoreThreshold())}+ counts as complete.</p>
    </section>`;
}

function stageTrack(stage) {
  const n = Number(stageCount()) || 0;
  const cur = Number(stage) || 0;
  if (!n) return '';
  return `
    <ol class="mp-stage-track" aria-label="Stage ${esc(stage || '—')} of ${esc(n)}">
      ${Array.from({ length: n }, (_, i) => {
        const s = i + 1;
        const state = s < cur ? 'is-done' : s === cur ? 'is-current' : '';
        return `<li class="mp-stage ${state}" ${s === cur ? 'aria-current="step"' : ''}><span class="mp-stage-dot" aria-hidden="true">${s < cur ? icon('check') : esc(s)}</span><span class="mp-stage-label">Stage ${esc(s)}</span></li>`;
      }).join('')}
    </ol>`;
}

// followUps: pre-rendered "Follow-ups due today" card (views/leads.js)
function greeting() {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

function pageHeader(title, { eyebrow = '', sub = '', actions = '', back = '' } = {}) {
  return `
    <header class="mp-page-head">
      ${back ? `<a href="${esc(back.href)}" class="mp-back">${icon('back')}<span>${esc(back.label)}</span></a>` : ''}
      <div class="mp-page-head-row">
        <div class="min-w-0">
          ${eyebrow ? `<div class="mp-eyebrow">${esc(eyebrow)}</div>` : ''}
          <h2 class="mp-page-title">${title}</h2>
          ${sub ? `<p class="mp-page-sub">${sub}</p>` : ''}
        </div>
        ${actions ? `<div class="mp-page-actions">${actions}</div>` : ''}
      </div>
    </header>`;
}

export function homeScreen({ followUps = '' } = {}) {
  const me = m.mentee;
  const sci = thisWeeksSelfCheckIn();
  const next = nextCheckIn();
  const commit = currentCommitment();
  const fb = m.feedback[0];
  const stage = me.current_stage;
  const items = graduationItems();
  const closed = items[0] && items[0].closed;
  const first = firstName(me.full_name);
  const todayLabel = new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });

  const checkInCta = sci
    ? `<div class="mp-hero-status">
         <span class="mp-hero-status-icon" aria-hidden="true">${icon('check')}</span>
         <div class="min-w-0 flex-1">
           <div class="mp-hero-status-title">This week’s check-in is in</div>
           <div class="mp-hero-status-sub">${sci.reviewed_at ? 'Reviewed by your mentor' : 'You can edit it until your mentor reviews it'}</div>
         </div>
         ${sci.reviewed_at ? '' : `<a href="#checkin/${esc(sci.id)}" class="mp-btn mp-btn-glass">${icon('edit')}<span>Edit</span></a>`}
       </div>`
    : `<a href="#checkin" class="mp-btn mp-btn-gold mp-hero-cta">${icon('checkin')}<span>Submit this week’s check-in</span>${icon('arrow', 'mp-btn-arrow')}</a>`;

  return `
    <div class="mp-home">
      <section class="mp-hero mp-span-all" aria-labelledby="home-greeting">
        <div class="mp-hero-main">
          <div class="mp-eyebrow mp-eyebrow-light">${esc(todayLabel)}</div>
          <h2 id="home-greeting" class="mp-hero-title">${esc(greeting())}, ${esc(first)}</h2>
          <div class="mp-hero-meta">
            <span class="mp-chip mp-chip-gold">Stage ${esc(stage || '—')} of ${esc(stageCount())}</span>
            <span class="mp-chip">${icon('clock')}${daysInProgram(me.program_start_date)} days in program</span>
            <span class="mp-chip mp-chip-green"><span class="mp-dot" aria-hidden="true"></span>${esc(STATUS_LABELS[me.status] || 'Active')}</span>
          </div>
          ${stageTrack(stage)}
        </div>
        <div class="mp-hero-side">
          ${closed && closed.req ? `
            <div class="mp-hero-deals">
              <div class="mp-hero-deals-count"><span>${esc(closed.n)}</span><span class="mp-hero-deals-req">/ ${esc(closed.req)}</span></div>
              <div class="mp-hero-deals-label">closed deals toward graduation</div>
              <div class="mp-hero-deals-bar" role="img" aria-label="${esc(closed.n)} of ${esc(closed.req)} closed deals">
                ${Array.from({ length: Math.min(closed.req, 12) }, (_, i) => `<span class="${i < closed.n ? 'is-filled' : ''}"></span>`).join('')}
              </div>
            </div>` : ''}
          ${checkInCta}
        </div>
      </section>

      <div class="mp-home-main">
        ${followUps}
        ${progressCard()}
      </div>

      <aside class="mp-home-aside" aria-label="Your week">
        <section class="${CARD} mp-info-card">
          <div class="mp-info-icon" aria-hidden="true">${icon('calendar')}</div>
          <div class="min-w-0 flex-1">
            <div class="mp-eyebrow">Next check-in</div>
            ${next ? `
              <div class="mp-info-value">${next.date ? esc(formatDate(next.date)) : 'To be scheduled'}</div>
              ${next.format ? `<div class="text-sm text-navy-600 mt-0.5 break-words">${safeUrl(next.format) ? `<a class="underline" target="_blank" rel="noopener noreferrer" href="${esc(safeUrl(next.format))}">Join link</a>` : esc(next.format)}</div>` : ''}
              ${next.link && safeUrl(next.link) ? `<a class="text-sm underline" target="_blank" rel="noopener noreferrer" href="${esc(safeUrl(next.link))}">Meeting link</a>` : ''}`
              : '<div class="text-sm text-navy-500 mt-1">Your mentor will schedule it.</div>'}
          </div>
        </section>

        <section class="${CARD} mp-info-card">
          <div class="mp-info-icon mp-tone-gold" aria-hidden="true">${icon('flag')}</div>
          <div class="min-w-0 flex-1">
            <div class="mp-eyebrow">Current commitment</div>
            ${commit ? `
              <div class="mp-commitment">${esc(commit.text)}</div>
              ${commit.due ? `<div class="text-xs text-navy-500 mt-1.5">Due ${esc(formatDate(commit.due))}</div>` : ''}`
              : '<div class="text-sm text-navy-500 mt-1">No commitment yet. Your next session will set one.</div>'}
          </div>
        </section>

        ${fb ? `
          <a href="#feedback" class="block ${CARD} mp-info-card mp-link-card">
            <div class="mp-info-icon" aria-hidden="true">${icon('feedback')}</div>
            <div class="min-w-0 flex-1">
              <div class="mp-eyebrow">Latest feedback · ${esc(formatDate(fb.date))}</div>
              <div class="mt-1 text-sm line-clamp-3">${esc(fb.strengths || fb.recommended_actions || fb.areas_for_improvement || fb.specific_observations || 'View feedback')}</div>
              ${fb.mentee_acknowledged_at ? '' : '<div class="mp-new-tag">New · tap to read</div>'}
            </div>
            <span class="mp-chevron" aria-hidden="true">${icon('chevron')}</span>
          </a>` : ''}

        ${mentorCard(m.mentor, { compact: false, feedbackCta: true })}

        <a href="#help" class="mp-btn mp-btn-ghost w-full">${icon('help')}<span>Ask your mentor for help</span></a>
      </aside>
    </div>`;
}

// ---------------------------------------------------------------------------
function radio1to5(name, value) {
  return `
    <div class="flex gap-2">
      ${[1, 2, 3, 4, 5].map(n => `
        <label class="cursor-pointer">
          <input type="radio" name="${name}" value="${n}" class="sr-only peer" ${Number(value) === n ? 'checked' : ''}>
          <div class="score-pill score-${n} peer-checked:ring-2 peer-checked:ring-gold-500 peer-checked:ring-offset-2">${n}</div>
        </label>`).join('')}
    </div>`;
}

function numberField(name, label, value) {
  return `<label class="block"><span class="block text-sm mb-1">${esc(label)}</span><input type="number" inputmode="numeric" min="0" name="${esc(name)}" value="${esc(value ?? '')}" class="${INPUT}"></label>`;
}

export function checkInScreen(editId) {
  const existing = editId ? m.selfCheckIns.find(s => s.id === editId) : thisWeeksSelfCheckIn();
  const s = existing || {};
  const locked = !!s.reviewed_at;
  const wk = s.week_of || weekOf();
  const history = m.selfCheckIns.filter(x => x.id !== s.id);
  const form = locked ? `
      <div class="${CARD}">
        <div class="font-medium">Week of ${esc(formatDate(wk))}</div>
        <div class="text-xs text-emerald-700 mt-1">Reviewed by your mentor ${esc(formatDate(s.reviewed_at))} · locked</div>
        ${selfCheckInSummary(s)}
      </div>` : `
      <form id="self-checkin-form" class="space-y-4" data-id="${esc(s.id || '')}" data-week="${esc(wk)}">
        <div class="mp-week-banner">
          <span class="mp-icon-tile mp-tone-gold" aria-hidden="true">${icon('calendar')}</span>
          <div class="min-w-0">
            <div class="font-semibold">Week of ${esc(formatDate(wk))}</div>
            <div class="text-xs text-navy-500">${existing ? 'Editing. You can change this until your mentor reviews it.' : 'Takes about 2 minutes.'}</div>
          </div>
        </div>
        <div class="${CARD} space-y-4">
          <div class="mp-card-head"><div class="mp-card-head-main"><span class="mp-icon-tile" aria-hidden="true">${icon('star')}</span><h3 class="mp-card-title">Rate yourself (1–5)</h3></div></div>
          <div><div class="text-sm mb-2">Lead generation activity</div>${radio1to5('lead_gen_self_score', s.lead_gen_self_score)}</div>
          <div><div class="text-sm mb-2">LightSpeed VT progress</div>${radio1to5('vt_self_score', s.vt_self_score)}</div>
          <div><div class="text-sm mb-2">Lofty CRM usage</div>${radio1to5('lofty_self_score', s.lofty_self_score)}</div>
        </div>
        <div class="${CARD} grid grid-cols-2 gap-3">
          ${numberField('conversations_count', 'Conversations', s.conversations_count)}
          ${numberField('appointments_set', 'Appointments set', s.appointments_set)}
          ${numberField('transactions_in_pipeline', 'In pipeline', s.transactions_in_pipeline)}
          ${numberField('total_closed', 'Total closed', s.total_closed)}
        </div>
        <div class="${CARD} space-y-3">
          <div class="text-sm font-medium">Did you complete your last commitment?</div>
          <div class="grid grid-cols-3 gap-2">
            ${[['yes', 'Yes'], ['partial', 'Partly'], ['not', 'No']].map(([v, l]) => `
              <label class="cursor-pointer"><input type="radio" name="prior_commitment_status" value="${v}" class="sr-only peer" ${s.prior_commitment_status === v ? 'checked' : ''}>
                <div class="mp-segment text-center py-2.5 rounded-xl border border-navy-200 peer-checked:bg-navy-900 peer-checked:text-white peer-checked:border-navy-900">${l}</div></label>`).join('')}
          </div>
          <textarea name="prior_commitment_note" rows="2" maxlength="2000" placeholder="Anything to add?" class="${INPUT}">${esc(s.prior_commitment_note || '')}</textarea>
        </div>
        <div class="${CARD} space-y-3">
          <label class="block"><span class="block text-sm mb-1 font-medium">Wins this week</span><textarea name="wins" rows="3" maxlength="5000" class="${INPUT}">${esc(s.wins || '')}</textarea></label>
          <label class="block"><span class="block text-sm mb-1 font-medium">Blockers</span><textarea name="blockers" rows="3" maxlength="5000" class="${INPUT}">${esc(s.blockers || '')}</textarea></label>
          <label class="mp-help-toggle"><input type="checkbox" name="help_needed" class="w-5 h-5 rounded" ${s.help_needed ? 'checked' : ''}><span class="flex-1">I need help from my mentor</span>${icon('help')}</label>
        </div>
        <button type="submit" class="mp-btn mp-btn-gold w-full mp-btn-lg">${icon('check')}<span>${existing ? 'Save changes' : 'Submit check-in'}</span></button>
      </form>`;
  return `
    <div>
      ${pageHeader('Weekly check-in', { sub: 'A quick weekly pulse for your mentor: your scores, numbers, wins and blockers.' })}
      <div class="mp-split">
      <div class="mp-split-main">${form}</div>
      <aside class="mp-split-aside">
      <h3 class="mp-section-title">History</h3>
      ${history.length ? history.map(h => `
        <div class="${CARD}">
          <div class="flex items-center justify-between gap-2">
            <div class="font-medium">Week of ${esc(formatDate(h.week_of))}</div>
            ${h.reviewed_at
              ? '<span class="text-xs px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800">Reviewed by mentor</span>'
              : `<a href="#checkin/${esc(h.id)}" class="text-xs px-3 py-1.5 rounded-lg border border-navy-200">Edit</a>`}
          </div>
          ${selfCheckInSummary(h)}
        </div>`).join('') : `<div class="${CARD}">${emptyState({ iconName: 'checkin', title: 'No earlier check-ins', body: 'Your past weekly check-ins will show up here.' })}</div>`}
      </aside>
      </div>
    </div>`;
}

function selfCheckInSummary(s) {
  return `
    <div class="grid grid-cols-3 gap-2 mt-3">${scorePill('Lead Gen', s.lead_gen_self_score)}${scorePill('VT', s.vt_self_score)}${scorePill('CRM', s.lofty_self_score)}</div>
    ${line('Conversations', s.conversations_count)}${line('Appointments', s.appointments_set)}
    ${line('Pipeline', s.transactions_in_pipeline)}${line('Closed', s.total_closed)}
    ${line('Last commitment', PRIOR_COMMITMENT_LABELS[s.prior_commitment_status])}
    ${line('Wins', s.wins)}${line('Blockers', s.blockers)}
    ${s.help_needed ? '<div class="text-xs text-red-700 mt-2">You asked for help</div>' : ''}`;
}

export function readSelfCheckInForm(form) {
  const fd = new FormData(form);
  const num = (k) => { const v = fd.get(k); return v === null || v === '' ? null : Math.max(0, Math.floor(Number(v))); };
  const str = (k) => { const v = (fd.get(k) || '').toString().trim(); return v || null; };
  return {
    lead_gen_self_score: num('lead_gen_self_score'),
    vt_self_score: num('vt_self_score'),
    lofty_self_score: num('lofty_self_score'),
    conversations_count: num('conversations_count'),
    appointments_set: num('appointments_set'),
    transactions_in_pipeline: num('transactions_in_pipeline'),
    total_closed: num('total_closed'),
    prior_commitment_status: str('prior_commitment_status'),
    prior_commitment_note: str('prior_commitment_note'),
    wins: str('wins'),
    blockers: str('blockers'),
    help_needed: fd.get('help_needed') === 'on',
  };
}

// ---------------------------------------------------------------------------
export function sessionsScreen() {
  const k = m.kickoffs[0];
  const chartRows = [...m.checkIns].reverse().map(c => ({
    leadGenerationActivity: c.lead_generation_activity,
    lightSpeedVtProgress: c.light_speed_vt_progress,
    loftyCrmUsage: c.lofty_crm_usage,
  }));
  const kickoff = k ? `
        <div class="${CARD} mp-session-card mp-kickoff">
          <div class="mp-card-head"><div class="mp-card-head-main"><span class="mp-icon-tile mp-tone-gold" aria-hidden="true">${icon('flag')}</span>
            <div><div class="mp-eyebrow">Where it started</div><div class="mp-card-title">Kickoff · ${esc(formatDateTime(k.date_time))}</div></div></div></div>
          ${(k.systems_activated || []).length ? `<div class="mp-kv"><span class="mp-kv-label">Systems activated</span><span class="mp-kv-value">${(k.systems_activated || []).map(x => `<span class="inline-block text-xs px-2 py-0.5 rounded-full bg-navy-100 mr-1 mb-1">${esc(x)}</span>`).join('')}</span></div>` : ''}
          ${line('Check-in cadence', k.agreed_check_in_cadence)}
          ${line('Initial commitment', k.initial_commitment)}
          ${line('My why', k.student_why_notes)}
          <div class="mt-3"><button type="button" data-action="download-form-pdf" data-form="kickoff" data-id="${esc(k.id)}" class="text-xs px-3 py-1.5 rounded-lg border border-navy-200 bg-white max-md:min-h-[44px]">Download kickoff PDF</button></div>
        </div>` : '';
  const timeline = m.checkIns.length ? `<ol class="mp-session-list">${m.checkIns.map(c => `
        <li class="${CARD} mp-session-card">
          <div class="mp-session-head">
            <div class="min-w-0">
              <div class="mp-card-title">Check-in${c.check_in_number ? ` #${esc(c.check_in_number)}` : ''}</div>
              <div class="text-xs text-navy-500 mt-0.5">${esc(formatDate(c.date))}${c.meeting_format ? ` · ${esc(c.meeting_format)}` : ''}</div>
            </div>
          </div>
          <div class="mp-score-row">${scorePill('Lead Gen', c.lead_generation_activity)}${scorePill('VT', c.light_speed_vt_progress)}${scorePill('CRM', c.lofty_crm_usage)}</div>
          <div class="mp-kv-list">
          ${line('Pipeline', c.transactions_in_pipeline)}${line('Total closed', c.total_closed)}
          ${line('Direction', c.specific_direction_given)}
          ${line('Last commitment', PRIOR_COMMITMENT_LABELS[c.prior_commitment_status])}
          ${line('Topics', c.topics_discussed)}
          ${line('Key coaching points', c.key_coaching_points)}
          ${c.student_commitment ? line('Your commitment', c.student_commitment + (c.commitment_due_date ? ` (due ${formatDate(c.commitment_due_date)})` : '')) : ''}
          ${c.next_check_in_date || c.next_check_in_format ? line('Next check-in', [c.next_check_in_date ? formatDate(c.next_check_in_date) : '', c.next_check_in_format || ''].filter(Boolean).join(' · ')) : ''}
          </div>
          <div class="mt-3"><button type="button" data-action="download-form-pdf" data-form="check_in" data-id="${esc(c.id)}" class="text-xs px-3 py-1.5 rounded-lg border border-navy-200 bg-white max-md:min-h-[44px]">Download PDF</button></div>
        </li>`).join('')}</ol>`
    : `<div class="${CARD}">${emptyState({ iconName: 'sessions', title: 'No sessions shared yet', body: 'Check-ins your mentor shares with you will appear here.' })}</div>`;
  const chart = m.checkIns.length > 1 ? `<div class="${CARD}"><h3 class="mp-card-title mb-2">Your scores over time</h3>${buildTrendChart(chartRows)}</div>` : '';
  return `
    <div>
      ${pageHeader('Sessions', { sub: 'Your kickoff and every check-in your mentor has shared with you.' })}
      <div class="mp-split">
        <div class="mp-split-main space-y-4">${timeline}</div>
        <aside class="mp-split-aside space-y-4">${chart}${kickoff}</aside>
      </div>
    </div>`;
}

// ---------------------------------------------------------------------------
export function feedbackScreen() {
  return `
    <div>
      ${pageHeader('Feedback', { sub: 'Notes your mentor has shared with you.' })}
      <div class="mp-split">
      <div class="mp-split-main space-y-4">
      ${m.feedback.length ? m.feedback.map(f => `
        <article class="${CARD} mp-feedback-card ${f.mentee_acknowledged_at ? '' : 'is-new'}">
          <div class="mp-feedback-head">
            <span class="mp-icon-tile ${f.mentee_acknowledged_at ? '' : 'mp-tone-gold'}" aria-hidden="true">${icon('feedback')}</span>
            <div class="mp-eyebrow">${esc(formatDate(f.date))}</div>
            ${f.mentee_acknowledged_at ? '' : '<span class="mp-new-tag ml-auto">New</span>'}
          </div>
          <div class="mp-kv-list">
          ${line('Strengths', f.strengths)}
          ${line('Areas for improvement', f.areas_for_improvement)}
          ${line('Observations', f.specific_observations)}
          ${line('Recommended actions', f.recommended_actions)}
          </div>
          ${f.mentee_acknowledged_at
            ? `<div class="mp-ack-done">${icon('check')}<span>Acknowledged ${esc(formatDate(f.mentee_acknowledged_at))}</span></div>`
            : `<button type="button" data-action="ack-feedback" data-id="${esc(f.id)}" class="mp-btn mp-btn-dark mt-4">${icon('check')}<span>Got it</span></button>`}
        </article>`).join('') : `<div class="${CARD}">${emptyState({ iconName: 'feedback', title: 'No feedback shared yet', body: 'When your mentor shares feedback, it will appear here.' })}</div>`}
      </div>
      ${m.reviewsAvailable ? `
      <aside class="mp-split-aside">
        <h3 class="mp-section-title">Feedback for your mentor</h3>
        ${reviewHistoryList()}
        <a href="#mentor-feedback" class="mp-btn mp-btn-ghost w-full mt-3">${icon('star')}<span>Leave feedback for your mentor</span></a>
      </aside>` : ''}
      </div>
    </div>`;
}

// ---------------------------------------------------------------------------
export function helpScreen() {
  return `
    <div>
      ${pageHeader('Get help', { sub: 'Stuck on something? Send your mentor a request and they’ll get back to you.' })}
      <div class="mp-split">
      <div class="mp-split-main">
      <form id="help-form" class="${CARD} space-y-4">
        <label class="block"><span class="block text-sm mb-1">What do you need help with?</span>
          <select name="category" required class="${INPUT}" data-input-action="help-category">
            ${HELP_CATEGORIES.map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join('')}
          </select></label>
        <div id="help-personal-note" class="hidden text-sm p-3 rounded-xl bg-red-50 text-red-800">Your mentor will reach out. If you’re in crisis, call or text <a href="tel:988" class="underline font-semibold">988</a> (Suicide &amp; Crisis Lifeline).</div>
        <label class="block"><span class="block text-sm mb-1">Urgency</span>
          <select name="urgency" class="${INPUT}"><option value="normal">Normal</option><option value="urgent">Urgent</option></select></label>
        <label class="block"><span class="block text-sm mb-1">Message</span>
          <textarea name="message" rows="4" required maxlength="5000" class="${INPUT}" placeholder="Describe what’s going on"></textarea></label>
        <p class="text-xs text-navy-700/50">Your mentor and the program admin can see help requests.</p>
        <button type="submit" class="mp-btn mp-btn-gold w-full mp-btn-lg"><span>Send to my mentor</span>${icon('arrow', 'mp-btn-arrow')}</button>
      </form>
      </div>
      <aside class="mp-split-aside">
      <h3 class="mp-section-title">My requests</h3>
      ${m.helpRequests.length ? m.helpRequests.map(h => {
        const [label, cls] = HELP_STATUS[h.status] || [h.status, 'bg-gray-100'];
        const cat = (HELP_CATEGORIES.find(c => c[0] === h.category) || [null, h.category])[1];
        return `
          <div class="${CARD}">
            <div class="flex items-center justify-between gap-2">
              <div class="font-medium">${esc(cat)}${h.urgency === 'urgent' ? ' <span class="text-xs text-red-700">· urgent</span>' : ''}</div>
              <span class="text-xs px-2 py-0.5 rounded-full ${cls}">${esc(label)}</span>
            </div>
            <div class="text-sm mt-2 whitespace-pre-wrap">${esc(h.message)}</div>
            <div class="text-xs text-navy-700/50 mt-1">${esc(formatDateTime(h.created_at))}</div>
            ${h.mentor_response ? `<div class="text-sm mt-3 p-3 rounded-xl bg-navy-50"><span class="text-navy-700/60">Mentor:</span> ${esc(h.mentor_response)}</div>` : ''}
            ${h.status === 'open' ? `<button type="button" data-action="cancel-help" data-id="${esc(h.id)}" class="mp-btn mp-btn-ghost mt-3">Cancel request</button>` : ''}
          </div>`;
      }).join('') : `<div class="${CARD}">${emptyState({ iconName: 'help', title: 'No requests yet', body: 'Requests you send will be listed here with their status.' })}</div>`}
      </aside>
      </div>
    </div>`;
}

// ---------------------------------------------------------------------------
export function accountScreen(email) {
  const me = m.mentee;
  return `
    <div>
      ${pageHeader('Account', { sub: 'Your details, sign-in and security.' })}
      <div class="mp-split">
      <div class="mp-split-main space-y-4">
      <div class="${CARD}">
        <div class="mp-mentor-row !mt-0 mb-3">
          <span class="mp-avatar mp-avatar-lg" aria-hidden="true">${esc(initials(me.full_name))}</span>
          <div class="min-w-0"><div class="mp-mentor-name">${esc(me.full_name)}</div><div class="text-sm text-navy-500">Mentee</div></div>
        </div>
        <div class="mp-kv-list">
          <div class="mp-kv"><span class="mp-kv-label">Sign-in email</span><span class="mp-kv-value break-all">${esc(email || me.email || '—')}</span></div>
          <div class="mp-kv"><span class="mp-kv-label">Program start</span><span class="mp-kv-value">${esc(formatDate(me.program_start_date))}</span></div>
        </div>
      </div>
      ${onboardingAccountCard()}
      <form id="phone-form" class="${CARD} space-y-3">
        <label class="block"><span class="block text-sm mb-1">Phone</span>
          <input name="phone" type="tel" autocomplete="tel" value="${esc(me.phone || '')}" class="${INPUT}"></label>
        <button type="submit" class="mp-btn mp-btn-ghost w-full sm:w-auto">Save phone</button>
      </form>
      <div id="security-panel" class="${CARD}"></div>
      </div>
      <aside class="mp-split-aside space-y-4">
      ${mentorCard(m.mentor)}
      ${m.reviewsAvailable ? `<a href="#mentor-feedback" class="mp-btn mp-btn-ghost w-full">${icon('star')}<span>Leave feedback for your mentor</span></a>` : ''}
      <button type="button" data-action="sign-out" class="mp-btn mp-btn-danger w-full">${icon('signout')}<span>Sign out</span></button>
      </aside>
      </div>
    </div>`;
}


// ---------------------------------------------------------------------------
function reviewHistoryList() {
  const rows = m.reviews || [];
  if (!rows.length) return `<div class="${CARD}">${emptyState({ iconName: 'star', title: 'You haven’t sent feedback yet' })}</div>`;
  return rows.map(r => `
    <div class="${CARD} mt-3">
      <div class="flex items-center justify-between gap-2">
        <div class="text-xs uppercase tracking-wide text-navy-700/50">${esc(formatDate(r.created_at))}</div>
        ${r.is_anonymous ? '<span class="text-xs px-2 py-0.5 rounded-full bg-navy-100 text-navy-800">Anonymous</span>' : ''}
      </div>
      <div class="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-3">
        ${scorePill('Overall', r.overall_rating)}
        ${scorePill('Support', r.support_rating)}
        ${scorePill('Guidance', r.guidance_rating)}
        ${scorePill('Responsive', r.responsiveness_rating)}
      </div>
      ${r.comment ? `<div class="text-sm mt-3 whitespace-pre-wrap">${esc(r.comment)}</div>` : ''}
    </div>`).join('');
}

export function mentorFeedbackScreen() {
  const mentorName = (m.mentor && (m.mentor.full_name || m.mentor.email)) || 'your mentor';
  if (!m.reviewsAvailable) {
    return `
      <div>
        ${pageHeader('Feedback for my mentor')}
        <div class="${CARD}">${emptyState({ iconName: 'star', title: 'This isn’t switched on yet', body: 'Check back after your mentor turns it on.' })}</div>
      </div>`;
  }
  const locked = !canSubmitReview(m.reviews);
  const nextAt = nextReviewAllowedAt(latestReview(m.reviews) && latestReview(m.reviews).created_at);
  const form = locked
    ? `<div class="${CARD} text-sm text-navy-700/70">You can send more feedback after ${esc(formatDate(nextAt))}.</div>`
    : `
      <form id="mentor-review-form" class="${CARD} space-y-4">
        ${REVIEW_QUESTIONS.map(([name, label]) => `
          <div>
            <div class="text-sm mb-2">${esc(label)}${name === 'overall_rating' ? ' <span class="text-navy-700/50">(required)</span>' : ''}</div>
            ${radio1to5(name)}
          </div>`).join('')}
        <label class="block"><span class="block text-sm mb-1">Comment (optional)</span>
          <textarea name="comment" rows="4" maxlength="5000" class="${INPUT}" placeholder="What should your mentor keep doing, or do differently?"></textarea></label>
        <label class="flex items-start gap-3 text-sm">
          <input type="checkbox" name="is_anonymous" value="on" class="mt-1" data-input-action="review-anonymous">
          <span>Send anonymously</span>
        </label>
        <p id="review-anon-note" class="hidden text-xs text-navy-700/60">Your name will be hidden from your mentor. With a small group, they may still be able to guess who wrote it from the wording or the timing.</p>
        <button type="submit" class="mp-btn mp-btn-gold w-full mp-btn-lg">${icon('star')}<span>Send feedback</span></button>
      </form>`;
  return `
    <div>
      ${pageHeader('Feedback for my mentor', { sub: `Share how ${esc(mentorName)} is doing as your mentor. You can send new feedback once every 30 days.` })}
      <div class="mp-split">
        <div class="mp-split-main">${form}</div>
        <aside class="mp-split-aside space-y-4">
          ${mentorCard(m.mentor, { compact: true })}
          <div>
            <h3 class="mp-section-title">Your submissions</h3>
            ${reviewHistoryList()}
          </div>
        </aside>
      </div>
    </div>`;
}
