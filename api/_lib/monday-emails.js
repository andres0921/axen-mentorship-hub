// Monday admin emails: the weekly mentorship report and the feedback reminder.
// They replace two Grok automations that were reading the wrong Supabase project.
//
// Runs INSIDE the existing daily lead-reminders cron (api/cron/lead-reminders.js,
// 14:00 UTC), so no third Vercel cron is needed. Every run:
//   1. MONDAY_EMAILS_ENABLED must be on (default OFF -> nothing happens)
//   2. today (America/Chicago) must be a Monday
//   3. each email is claimed in public.monday_email_log (unique per kind + week,
//      migration 0010) BEFORE it is sent, so it goes out at most once per week;
//      the claim is released if the send fails
// Both emails go ONLY to the admin (MONDAY_EMAILS_TO, else ACTIVITY_ADMIN_EMAIL,
// else aaviles@axenrealty.com). Never to mentors or mentees.
//
// Pure, dependency-free module: env, fetch, clock and sleep are injected so the
// whole flow is unit-tested (tests/monday-emails.test.js). Files under api/_lib
// are not deployed as functions (leading underscore).
//
// Never logs secrets, recipient addresses, names or message contents.

import {
  DEFAULT_FROM, DEFAULT_SITE_URL, RESEND_URL, TIME_ZONE,
  chicagoToday, escapeHtml, isAuthorized, shortDate,
} from './reminders.js';

export const DEFAULT_ADMIN_EMAIL = 'aaviles@axenrealty.com';
export const KINDS = ['weekly_report', 'feedback_reminder'];
export const NO_CHECKIN_DAYS = 14;
export const FEEDBACK_STALE_DAYS = 7;
export const ACK_STALE_DAYS = 7;
export const GRADUATION_LOOKBACK_DAYS = 30;
export const ESCALATION_LOOKBACK_DAYS = 14;
export const DEFAULT_CLOSED_REQUIRED = 4;
export const DEFAULT_MEETING = 'Weekly Mentee Meeting: Zoom, today at 3:00 PM CT';
const PAGE = 1000;
const SEND_GAP_MS = 600; // Resend default rate limit: 2 requests/second

const isTrue = (v) => ['1', 'true', 'yes', 'on'].includes(String(v || '').toLowerCase());
const json = (status, body) => ({ status, body });
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const esc = escapeHtml;
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const byName = (a, b) => String(a.name).localeCompare(String(b.name));

// ---------------------------------------------------------------------------
// dates (all yyyy-mm-dd strings on the America/Chicago wall calendar)
// ---------------------------------------------------------------------------
const utcMs = (iso) => { const [y, m, d] = String(iso).split('-').map(Number); return Date.UTC(y, m - 1, d); };
export function addDays(iso, n) { return new Date(utcMs(iso) + n * 86400000).toISOString().slice(0, 10); }
export function daysBetween(fromIso, toIso) { return Math.round((utcMs(toIso) - utcMs(fromIso)) / 86400000); }
export function isMonday(iso) { return new Date(utcMs(iso)).getUTCDay() === 1; }
// Monday of the week containing iso.
export function mondayOf(iso) { const dow = new Date(utcMs(iso)).getUTCDay(); return addDays(iso, -((dow + 6) % 7)); }
// Chicago calendar date of a timestamp (a plain yyyy-mm-dd passes through).
export function chicagoDateOf(value) {
  if (!value) return null;
  const s = String(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : chicagoToday(d);
}
const longDate = (iso) => new Date(utcMs(iso)).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });

// ---------------------------------------------------------------------------
// config
// ---------------------------------------------------------------------------
export function readMondayConfig(env, { dryRun = false } = {}) {
  const required = ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'];
  if (!dryRun) required.push('RESEND_API_KEY');
  const missing = required.filter(k => !String(env[k] || '').trim());
  const supabaseUrl = String(env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  if (supabaseUrl && !/^https?:\/\//i.test(supabaseUrl)) missing.push('SUPABASE_URL (must be an https URL)');
  const toRaw = String(env.MONDAY_EMAILS_TO || '').trim()
    || (env.ACTIVITY_ADMIN_EMAIL === undefined ? DEFAULT_ADMIN_EMAIL : String(env.ACTIVITY_ADMIN_EMAIL).trim());
  if (!toRaw) missing.push('MONDAY_EMAILS_TO (recipient must not be empty)');
  const meetingUrl = String(env.MONDAY_MEETING_URL || '').trim();
  return {
    missing,
    config: {
      supabaseUrl,
      serviceKey: String(env.SUPABASE_SERVICE_ROLE_KEY || '').trim(),
      resendKey: String(env.RESEND_API_KEY || '').trim(),
      from: String(env.REMINDER_FROM_EMAIL || '').trim() || DEFAULT_FROM,
      siteUrl: (String(env.SITE_URL || '').trim() || DEFAULT_SITE_URL).replace(/\/+$/, ''),
      to: toRaw.toLowerCase(),
      meeting: String(env.MONDAY_MEETING_NOTE || '').trim() || DEFAULT_MEETING,
      meetingUrl: /^https:\/\//i.test(meetingUrl) ? meetingUrl : '',
    },
  };
}

// ---------------------------------------------------------------------------
// Supabase REST (service role) + Resend, via injected fetch
// ---------------------------------------------------------------------------
class UpstreamError extends Error {}

function restHeaders(cfg, extra = {}) {
  return { apikey: cfg.serviceKey, Authorization: `Bearer ${cfg.serviceKey}`, 'Content-Type': 'application/json', ...extra };
}

async function rest(fetchFn, cfg, path, init = {}) {
  const res = await fetchFn(`${cfg.supabaseUrl}/rest/v1/${path}`, { ...init, headers: restHeaders(cfg, init.headers) });
  if (!res.ok) throw new UpstreamError(`Supabase request failed (${res.status}) on ${path.split('?')[0]}`); // status only
  const body = res.status === 204 ? null : await res.text();
  return body ? JSON.parse(body) : [];
}

async function restAll(fetchFn, cfg, path) {
  const rows = [];
  const sep = path.includes('?') ? '&' : '?';
  for (let offset = 0; ; offset += PAGE) {
    const page = await rest(fetchFn, cfg, `${path}${sep}limit=${PAGE}&offset=${offset}`);
    rows.push(...page);
    if (page.length < PAGE) break;
  }
  return rows;
}

// Everything both emails need. The service role also reads check_in_private,
// but only the escalation flag is used; private notes never reach an email.
export async function fetchSnapshot(fetchFn, cfg, today) {
  const since = addDays(today, -ESCALATION_LOOKBACK_DAYS);
  const get = (p) => restAll(fetchFn, cfg, p);
  const [mentees, profiles, checkIns, checkInPrivate, selfCheckIns, helpRequests, escalations, feedback, graduations, settings] = await Promise.all([
    get('mentees?select=id,user_id,full_name,status,current_stage,program_start_date,portal_access,mentee_user_id,created_at,updated_at&order=id.asc'),
    get('profiles?select=id,full_name,email,role&order=id.asc'),
    get('check_ins?select=id,mentee_id,date,total_closed,next_check_in_date,created_at&order=date.desc,id.asc'),
    get('check_in_private?select=check_in_id,mentee_id,escalation_flag&escalation_flag=eq.true&order=check_in_id.asc'),
    get('self_check_ins?select=id,mentee_id,week_of,created_at,help_needed,reviewed_at&order=created_at.desc,id.asc'),
    get('help_requests?select=id,mentee_id,category,urgency,status,created_at&status=in.(open,acknowledged)&order=created_at.asc,id.asc'),
    get(`escalations?select=id,mentee_id,date_of_submission,escalation_type,status&date_of_submission=gte.${since}&order=date_of_submission.desc,id.asc`),
    get('mentor_feedback?select=id,mentee_id,date,created_at,shared_with_mentee,shared_at,mentee_acknowledged_at&order=date.desc,id.asc'),
    get('graduation_recommendations?select=id,mentee_id,status,date_of_submission,reviewed_at,created_at&order=created_at.desc,id.asc'),
    rest(fetchFn, cfg, 'program_settings?select=graduation_closed_required&limit=1'),
  ]);
  return { mentees, profiles, checkIns, checkInPrivate, selfCheckIns, helpRequests, escalations, feedback, graduations, settings };
}

async function fetchSentKinds(fetchFn, cfg, weekOf) {
  const rows = await rest(fetchFn, cfg, `monday_email_log?select=email_kind&week_of=eq.${weekOf}`);
  return new Set(rows.map(r => r.email_kind));
}

// Insert the (kind, week) row; true only if THIS call inserted it.
async function claim(fetchFn, cfg, kind, weekOf) {
  const rows = await rest(fetchFn, cfg, 'monday_email_log?on_conflict=email_kind,week_of', {
    method: 'POST',
    headers: { Prefer: 'return=representation,resolution=ignore-duplicates' },
    body: JSON.stringify([{ email_kind: kind, week_of: weekOf }]),
  });
  return rows.length > 0;
}

async function release(fetchFn, cfg, kind, weekOf) {
  await rest(fetchFn, cfg, `monday_email_log?email_kind=eq.${kind}&week_of=eq.${weekOf}`, { method: 'DELETE' });
}

async function sendEmail(fetchFn, cfg, { to, subject, html, text, idempotencyKey }) {
  const res = await fetchFn(RESEND_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${cfg.resendKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify({ from: cfg.from, to: [to], subject, html, text }),
  });
  if (!res.ok) throw new UpstreamError(`Resend request failed (${res.status})`);
}

// ---------------------------------------------------------------------------
// shared model: one pass over the snapshot
// ---------------------------------------------------------------------------
const byDateDesc = (a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0);
const groupBy = (rows) => {
  const m = new Map();
  for (const r of rows || []) { if (!m.has(r.mentee_id)) m.set(r.mentee_id, []); m.get(r.mentee_id).push(r); }
  return m;
};

export function buildModel(snapshot, today) {
  const s = snapshot || {};
  const thisMonday = mondayOf(today);
  const lastMonday = addDays(thisMonday, -7);
  const lastSunday = addDays(thisMonday, -1);
  const setting = s.settings && s.settings[0];
  const required = num(setting && setting.graduation_closed_required) || DEFAULT_CLOSED_REQUIRED;

  const profiles = new Map((s.profiles || []).map(p => [p.id, p]));
  const mentorName = (id) => {
    const p = profiles.get(id);
    return (p && (p.full_name || p.email)) || 'Unassigned mentor';
  };
  const ciBy = groupBy((s.checkIns || []).map(c => ({ ...c, date: chicagoDateOf(c.date) || chicagoDateOf(c.created_at) })).filter(c => c.date));
  const scBy = groupBy(s.selfCheckIns);
  const fbBy = groupBy((s.feedback || []).map(f => ({ ...f, date: chicagoDateOf(f.date) || chicagoDateOf(f.created_at) })).filter(f => f.date));
  const flagged = new Set((s.checkInPrivate || []).filter(p => p.escalation_flag !== false).map(p => p.mentee_id));
  const grBy = groupBy(s.graduations);
  const hrBy = groupBy(s.helpRequests);
  const escBy = groupBy(s.escalations);
  const ackBy = groupBy((s.feedback || []).filter(f => f.shared_with_mentee && !f.mentee_acknowledged_at));

  const all = (s.mentees || []).map(m => {
    const cis = (ciBy.get(m.id) || []).slice().sort(byDateDesc);
    const latest = cis[0] || null;
    const lastCheckIn = latest ? latest.date : null;
    const anchor = lastCheckIn || chicagoDateOf(m.program_start_date) || chicagoDateOf(m.created_at);
    const daysSince = anchor ? Math.max(0, daysBetween(anchor, today)) : null;
    const nextCheckIn = latest && latest.next_check_in_date ? latest.next_check_in_date : null;
    const closed = latest ? num(latest.total_closed) : 0;
    const fbs = (fbBy.get(m.id) || []).slice().sort(byDateDesc);
    const sc = scBy.get(m.id) || [];
    const inLastWeek = (iso) => !!iso && iso >= lastMonday && iso <= lastSunday;
    return {
      id: m.id, name: m.full_name || 'Unnamed mentee', status: m.status, stage: m.current_stage,
      mentorId: m.user_id, mentor: mentorName(m.user_id),
      portal: m.portal_access === 'active',
      closed, required,
      lastCheckIn, noCheckInEver: !latest, daysSince, nextCheckIn,
      nextOverdue: !!nextCheckIn && nextCheckIn < today,
      nextToday: nextCheckIn === today,
      stale: daysSince !== null && daysSince >= NO_CHECKIN_DAYS,
      weekCheckIns: cis.filter(c => inLastWeek(c.date)).length,
      selfSubmittedLastWeek: sc.some(r => r.week_of === lastMonday || inLastWeek(chicagoDateOf(r.created_at))),
      lastFeedback: fbs[0] ? fbs[0].date : null,
      escalationFlag: flagged.has(m.id),
      openHelp: hrBy.get(m.id) || [],
      recentEscalations: escBy.get(m.id) || [],
      grads: grBy.get(m.id) || [],
      unreviewedSelf: sc.filter(r => !r.reviewed_at),
      helpNeeded: sc.some(r => r.help_needed && !r.reviewed_at),
      unackedFeedback: ackBy.get(m.id) || [],
    };
  });

  const live = all.filter(m => m.status === 'active' || m.status === 'escalated');

  // Graduations: approved recommendations in the lookback window; mentees that
  // are 'graduated' without a dated approval fall back to updated_at.
  const gradSince = addDays(today, -GRADUATION_LOOKBACK_DAYS);
  const recentGrads = [];
  const seen = new Set();
  for (const m of all) {
    const approved = m.grads.filter(g => g.status === 'approved')
      .map(g => chicagoDateOf(g.reviewed_at) || chicagoDateOf(g.created_at)).filter(Boolean).sort().reverse()[0];
    if (approved && approved >= gradSince) { recentGrads.push({ id: m.id, name: m.name, mentor: m.mentor, date: approved }); seen.add(m.id); }
  }
  for (const raw of s.mentees || []) {
    if (raw.status !== 'graduated' || seen.has(raw.id)) continue;
    const d = chicagoDateOf(raw.updated_at);
    if (d && d >= gradSince) recentGrads.push({ id: raw.id, name: raw.full_name || 'Unnamed mentee', mentor: mentorName(raw.user_id), date: d });
  }
  recentGrads.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : byName(a, b)));

  const pendingGrads = all
    .filter(m => m.status !== 'graduated' && m.grads[0] && m.grads[0].status === 'submitted')
    .map(m => ({ id: m.id, name: m.name, mentor: m.mentor, submitted: chicagoDateOf(m.grads[0].date_of_submission) || chicagoDateOf(m.grads[0].created_at) }));

  return {
    today, thisMonday, lastMonday, lastSunday, required,
    all, live, portalLive: live.filter(m => m.portal), paused: all.filter(m => m.status === 'paused').length,
    mentorCheckInsLastWeek: live.reduce((n, m) => n + m.weekCheckIns, 0),
    recentGrads, pendingGrads,
  };
}

// ---------------------------------------------------------------------------
// shared html bits (inline styles only: email clients)
// ---------------------------------------------------------------------------
const h2 = (t) => `<h2 style="margin:22px 0 8px;font-size:15px;color:#0c1424;border-bottom:2px solid #c9a227;padding-bottom:4px;">${esc(t)}</h2>`;
const note = (t) => `<p style="margin:0;font-size:13px;color:#526894;">${esc(t)}</p>`;
const frame = ({ title, subtitle, width, body, siteUrl, footer }) => `<!doctype html>
<html><body style="margin:0;padding:0;background:#f4f6fb;font-family:Inter,Arial,sans-serif;">
  <div style="max-width:${width}px;margin:0 auto;padding:24px;">
    <div style="background:#0c1424;color:#fff;padding:16px 20px;border-radius:12px 12px 0 0;font-size:18px;">${esc(title)}<div style="font-size:12px;color:#c9d3ea;margin-top:2px;">${esc(subtitle)}</div></div>
    <div style="background:#fff;padding:20px;border-radius:0 0 12px 12px;">
      ${body}
      <p style="margin:22px 0 0;"><a href="${esc(siteUrl)}" style="display:inline-block;background:#c9a227;color:#0c1424;text-decoration:none;font-weight:600;padding:12px 18px;border-radius:10px;">Open the Mentorship Hub</a></p>
      <p style="margin:16px 0 0;font-size:11px;color:#7a8db5;">${esc(footer)}</p>
    </div>
  </div>
</body></html>`;
const TD = 'padding:7px 6px;border-bottom:1px solid #e8edf7;font-size:13px;vertical-align:top;';
const RED = '#b91c1c';

// ---------------------------------------------------------------------------
// email 1: weekly report
// ---------------------------------------------------------------------------
export function reportReasons(m) {
  const r = [];
  if (m.status === 'escalated') r.push('Escalated');
  if (m.escalationFlag) r.push('Escalation flag on a check-in');
  if (m.nextOverdue) r.push(`Check-in overdue (was due ${shortDate(m.nextCheckIn)})`);
  if (m.stale) r.push(m.noCheckInEver ? `No check-in logged yet (${m.daysSince} days in program)` : `No check-in in ${m.daysSince} days`);
  if (m.helpNeeded) r.push('Asked for help in a self check-in');
  return r;
}

export function buildReport(model, { siteUrl = DEFAULT_SITE_URL } = {}) {
  const { today, live, required } = model;
  const rows = live.map(m => ({ ...m, reasons: reportReasons(m) }));
  rows.sort((a, b) => (b.reasons.length > 0) - (a.reasons.length > 0) || b.closed - a.closed || byName(a, b));
  const attention = rows.filter(r => r.reasons.length);
  const noCheckIn = rows.filter(r => r.stale).length;
  const selfExpected = model.portalLive.length;
  const selfDone = model.portalLive.filter(m => m.selfSubmittedLastWeek).length;
  const escalated = live.filter(m => m.status === 'escalated').length;
  const urgentHelp = live.reduce((n, m) => n + m.openHelp.filter(h => h.urgency === 'urgent').length, 0);
  const recentEsc = live.reduce((n, m) => n + m.recentEscalations.length, 0);

  const subject = `Mentorship weekly report: ${plural(live.length, 'active mentee')}, ${attention.length} need attention (${shortDate(today)})`;

  const stat = (n, label, tone = '#0c1424') => `<td style="padding:10px 4px;text-align:center;border:1px solid #e8edf7;"><div style="font-size:21px;font-weight:700;color:${tone};">${esc(n)}</div><div style="font-size:10px;color:#526894;">${esc(label)}</div></td>`;
  const stats = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;"><tr>${[
    stat(live.length, 'Active'),
    stat(escalated, 'Escalated', escalated ? RED : undefined),
    stat(noCheckIn, `No check-in ${NO_CHECKIN_DAYS}d+`, noCheckIn ? RED : undefined),
    stat(model.mentorCheckInsLastWeek, 'Check-ins last wk'),
    stat(selfExpected ? `${selfDone}/${selfExpected}` : '0', 'Self check-ins'),
    stat(model.recentGrads.length, `Graduated ${GRADUATION_LOOKBACK_DAYS}d`),
  ].join('')}</tr></table>`;

  const flagsHtml = attention.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">${attention.map(r => `<tr><td style="${TD}"><b>${esc(r.name)}</b><div style="color:#526894;font-size:12px;">Mentor: ${esc(r.mentor)}</div></td><td style="${TD}color:${RED};">${r.reasons.map(esc).join('<br>')}</td></tr>`).join('')}</table>`
    : note('Nobody is overdue, escalated or flagged.');

  const lastCol = (r) => (r.lastCheckIn
    ? `${esc(shortDate(r.lastCheckIn))} <span style="color:#7a8db5;">(${esc(r.daysSince)}d)</span>`
    : 'None yet');
  const weekCol = (r) => `${esc(r.weekCheckIns)} mentor${r.portal ? (r.selfSubmittedLastWeek ? ' · self ✓' : ` · <span style="color:${RED};">no self</span>`) : ''}`;
  const tableHtml = rows.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;"><tr style="text-align:left;font-size:11px;color:#526894;"><th style="padding:4px 6px;">Mentee / mentor</th><th style="padding:4px 6px;">Closed</th><th style="padding:4px 6px;">Last check-in</th><th style="padding:4px 6px;text-align:right;">Last week</th></tr>${rows.map(r => `<tr><td style="${TD}"><b>${esc(r.name)}</b>${r.stage ? ` <span style="color:#7a8db5;font-size:11px;">Stage ${esc(r.stage)}</span>` : ''}<div style="color:#526894;font-size:12px;">${esc(r.mentor)}</div></td><td style="${TD}white-space:nowrap;"><b>${esc(r.closed)}</b> / ${esc(required)}${r.closed >= required ? ' ✓' : ''}</td><td style="${TD}white-space:nowrap;color:${r.stale || r.nextOverdue ? RED : '#1e2a4a'};">${lastCol(r)}</td><td style="${TD}text-align:right;white-space:nowrap;">${weekCol(r)}</td></tr>`).join('')}</table>`
    : note('No active mentees.');

  const gradHtml = model.recentGrads.length
    ? `<ul style="margin:0;padding-left:18px;font-size:13px;color:#1e2a4a;line-height:1.6;">${model.recentGrads.map(g => `<li>${esc(g.name)} <span style="color:#526894;">(mentor ${esc(g.mentor)}, ${esc(shortDate(g.date))})</span></li>`).join('')}</ul>`
    : note(`No graduations in the last ${GRADUATION_LOOKBACK_DAYS} days.`);
  const pendingHtml = model.pendingGrads.length
    ? `<p style="margin:10px 0 0;font-size:13px;color:#94690d;"><b>Waiting on your approval:</b> ${model.pendingGrads.map(g => `${esc(g.name)} (${esc(g.mentor)})`).join(', ')}</p>` : '';

  const extras = [];
  if (urgentHelp) extras.push(`${plural(urgentHelp, 'urgent help request')} open`);
  if (recentEsc) extras.push(`${plural(recentEsc, 'escalation')} submitted in the last ${ESCALATION_LOOKBACK_DAYS} days`);
  if (model.paused) extras.push(`${model.paused} paused mentee(s) not listed`);
  const extraHtml = extras.length ? `<p style="margin:12px 0 0;font-size:12px;color:#526894;">${extras.map(esc).join(' · ')}</p>` : '';

  const week = `${shortDate(model.lastMonday)} to ${shortDate(model.lastSunday)}`;
  const html = frame({
    title: 'AXEN Mentorship · Weekly report',
    subtitle: `${longDate(today)} · last week: ${week}`,
    width: 640,
    siteUrl,
    body: stats + h2(`Needs attention (${attention.length})`) + flagsHtml
      + h2(`Cohort progress (graduation at ${required} closed deals)`) + tableHtml
      + h2('Recent graduations') + gradHtml + pendingHtml + extraHtml,
    footer: `Closed deals are the total on each mentee's latest mentor check-in. "Last week" counts mentor check-ins logged ${week} and whether the mentee submitted a weekly self check-in. Sent only to you, every Monday.`,
  });

  const text = [
    `Mentorship weekly report, ${longDate(today)}`,
    '',
    `Active ${live.length} · escalated ${escalated} · no check-in ${NO_CHECKIN_DAYS}d+ ${noCheckIn} · mentor check-ins last week ${model.mentorCheckInsLastWeek} · self check-ins ${selfDone}/${selfExpected}`,
    '',
    `NEEDS ATTENTION (${attention.length})`,
    ...(attention.length ? attention.map(r => `- ${r.name} (mentor ${r.mentor}): ${r.reasons.join('; ')}`) : ['- nobody']),
    '',
    `COHORT (graduation at ${required} closed)`,
    ...rows.map(r => `- ${r.name} (${r.mentor}): ${r.closed}/${required} closed; last check-in ${r.lastCheckIn ? shortDate(r.lastCheckIn) : 'none'}; last week ${r.weekCheckIns} mentor check-in(s)${r.portal ? (r.selfSubmittedLastWeek ? ', self check-in yes' : ', no self check-in') : ''}`),
    '',
    `RECENT GRADUATIONS (${GRADUATION_LOOKBACK_DAYS}d)`,
    ...(model.recentGrads.length ? model.recentGrads.map(g => `- ${g.name} (${g.mentor}, ${shortDate(g.date)})`) : ['- none']),
    ...(model.pendingGrads.length ? ['', `Waiting on your approval: ${model.pendingGrads.map(g => g.name).join(', ')}`] : []),
    '',
    siteUrl,
  ].join('\n');

  return { subject, html, text, counts: { active: live.length, attention: attention.length, escalated, noCheckIn, graduations: model.recentGrads.length } };
}

// ---------------------------------------------------------------------------
// email 2: feedback / check-in reminder (a to-do list for the admin)
// ---------------------------------------------------------------------------
export function buildTodos(model) {
  const { today, lastMonday, live } = model;
  const mentorLists = new Map(); // mentorId -> { mentor, items: [] }
  const add = (m, text) => {
    if (!mentorLists.has(m.mentorId)) mentorLists.set(m.mentorId, { mentor: m.mentor, items: [] });
    mentorLists.get(m.mentorId).items.push(text);
  };
  const days = (n) => `${n} day${n === 1 ? '' : 's'}`;
  const age = (ts) => Math.max(0, daysBetween(chicagoDateOf(ts) || today, today));

  for (const m of live.slice().sort(byName)) {
    if (m.status === 'active') {
      const a = m.lastFeedback ? daysBetween(m.lastFeedback, today) : null;
      if (a === null) add(m, `Feedback for ${m.name}: none given yet`);
      else if (a >= FEEDBACK_STALE_DAYS) add(m, `Feedback for ${m.name}: last given ${days(a)} ago`);
    }
    if (m.nextOverdue) add(m, `Check-in with ${m.name}: overdue since ${shortDate(m.nextCheckIn)}`);
    else if (m.nextToday) add(m, `Check-in with ${m.name}: due today`);
    else if (m.stale) add(m, m.noCheckInEver ? `Check-in with ${m.name}: none logged yet` : `Check-in with ${m.name}: none in ${days(m.daysSince)}`);
    if (m.unreviewedSelf.length) {
      const oldest = Math.max(...m.unreviewedSelf.map(r => age(r.created_at)));
      add(m, `Review ${m.name}'s weekly self check-in${m.unreviewedSelf.length > 1 ? ` (${m.unreviewedSelf.length} waiting)` : ''}: oldest ${days(oldest)} old`);
    }
    for (const h of m.openHelp) add(m, `Respond to ${m.name}'s ${h.urgency === 'urgent' ? 'URGENT ' : ''}help request (${h.status}, ${days(age(h.created_at))} old)`);
  }
  const mentors = [...mentorLists.values()].sort((a, b) => String(a.mentor).localeCompare(String(b.mentor)));

  const menteeOwes = [];
  for (const m of model.portalLive) {
    if (!m.selfSubmittedLastWeek) menteeOwes.push({ name: m.name, mentor: m.mentor, text: `weekly self check-in for the week of ${shortDate(lastMonday)} not submitted` });
  }
  for (const m of live) {
    const stale = m.unackedFeedback.filter(f => age(f.shared_at || f.created_at) >= ACK_STALE_DAYS);
    if (stale.length) menteeOwes.push({ name: m.name, mentor: m.mentor, text: `${stale.length} shared feedback not acknowledged (${ACK_STALE_DAYS}+ days)` });
  }
  menteeOwes.sort(byName);

  const admin = model.pendingGrads.map(g => ({ text: `Review graduation recommendation for ${g.name} (mentor ${g.mentor}${g.submitted ? `, submitted ${shortDate(g.submitted)}` : ''})` }));
  const total = mentors.reduce((n, g) => n + g.items.length, 0) + menteeOwes.length + admin.length;
  return { mentors, menteeOwes, admin, total };
}

export function buildReminder(model, { siteUrl = DEFAULT_SITE_URL, meeting = DEFAULT_MEETING, meetingUrl = '' } = {}) {
  const todos = buildTodos(model);
  const { today } = model;
  const subject = todos.total
    ? `Monday to-do: ${plural(todos.total, 'feedback/check-in item')} to chase (${shortDate(today)})`
    : `Monday to-do: nothing overdue (${shortDate(today)})`;

  const ul = (items) => `<ul style="margin:0;padding-left:20px;font-size:13px;color:#1e2a4a;line-height:1.6;">${items.map(i => `<li>${i}</li>`).join('')}</ul>`;
  const mentorHtml = todos.mentors.map(g => `<p style="margin:10px 0 2px;font-weight:600;color:#0c1424;">${esc(g.mentor)} <span style="font-weight:400;color:#526894;font-size:12px;">(${g.items.length})</span></p>${ul(g.items.map(esc))}`).join('');
  const meetingHtml = meetingUrl
    ? `<a href="${esc(meetingUrl)}" style="color:#0c1424;font-weight:600;">${esc(meeting)}</a>`
    : `<b>${esc(meeting)}</b>`;
  const menteeHtml = ul(todos.menteeOwes.map(x => `<b>${esc(x.name)}</b> <span style="color:#526894;">(mentor ${esc(x.mentor)})</span>: ${esc(x.text)}`));

  const html = frame({
    title: 'AXEN Mentorship · Monday to-do',
    subtitle: longDate(today),
    width: 600,
    siteUrl,
    body: `<p style="margin:0 0 4px;font-size:13px;color:#1e2a4a;">📅 ${meetingHtml}</p>`
      + note(todos.total ? `${plural(todos.total, 'item')} to chase this week.` : 'Nothing is overdue. Enjoy the week.')
      + (todos.mentors.length ? h2('Mentors owe') + mentorHtml : '')
      + (todos.menteeOwes.length ? h2('Mentees owe') + menteeHtml : '')
      + (todos.admin.length ? h2('Waiting on you') + ul(todos.admin.map(x => esc(x.text))) : ''),
    footer: `Feedback is due when an active mentee has none in ${FEEDBACK_STALE_DAYS} days. A check-in is due when its next check-in date has arrived or none was logged in ${NO_CHECKIN_DAYS} days. Sent only to you, every Monday.`,
  });

  const text = [
    `Monday to-do, ${longDate(today)}`,
    meeting,
    '',
    todos.total ? `${plural(todos.total, 'item')} to chase this week.` : 'Nothing is overdue.',
    ...(todos.mentors.length ? ['', 'MENTORS OWE', ...todos.mentors.flatMap(g => [`${g.mentor}:`, ...g.items.map(i => `  - ${i}`)])] : []),
    ...(todos.menteeOwes.length ? ['', 'MENTEES OWE', ...todos.menteeOwes.map(x => `- ${x.name} (mentor ${x.mentor}): ${x.text}`)] : []),
    ...(todos.admin.length ? ['', 'WAITING ON YOU', ...todos.admin.map(x => `- ${x.text}`)] : []),
    '',
    siteUrl,
  ].join('\n');

  return { subject, html, text, counts: { total: todos.total, mentors: todos.mentors.length, menteeOwes: todos.menteeOwes.length, admin: todos.admin.length } };
}

export function buildMondayEmails(snapshot, today, config = {}) {
  const model = buildModel(snapshot, today);
  const opts = { siteUrl: config.siteUrl || DEFAULT_SITE_URL, meeting: config.meeting || DEFAULT_MEETING, meetingUrl: config.meetingUrl || '' };
  return { weekly_report: buildReport(model, opts), feedback_reminder: buildReminder(model, opts) };
}

// ---------------------------------------------------------------------------
// scheduled run (called from api/cron/lead-reminders.js after the lead reminders)
// ---------------------------------------------------------------------------
export async function runMondayEmails({
  env = {}, fetch: fetchFn, now = new Date(), dryRun = false,
  sleep = (ms) => new Promise(r => setTimeout(r, ms)), log = () => {},
}) {
  if (!isTrue(env.MONDAY_EMAILS_ENABLED)) return { status: 'disabled' };
  const today = chicagoToday(now);
  if (!isMonday(today)) return { status: 'not_monday', today, time_zone: TIME_ZONE };

  const { missing, config } = readMondayConfig(env, { dryRun });
  if (missing.length) {
    log('monday-emails: not configured');
    return { status: 'misconfigured', today, error: `missing environment variable(s) ${missing.join(', ')}`, missing };
  }
  const weekOf = mondayOf(today);
  try {
    const already = await fetchSentKinds(fetchFn, config, weekOf); // also proves migration 0010 is applied
    const todo = KINDS.filter(k => !already.has(k));
    if (dryRun) return { status: 'dry_run', today, week_of: weekOf, would_send: todo, already_sent: [...already] };
    if (!todo.length) return { status: 'already_sent', today, week_of: weekOf };

    const snapshot = await fetchSnapshot(fetchFn, config, today);
    const emails = buildMondayEmails(snapshot, today, config);
    const sent = [];
    const skipped = [];
    const failures = [];
    for (const kind of todo) {
      let claimed = false;
      try {
        claimed = await claim(fetchFn, config, kind, weekOf);
        if (!claimed) { skipped.push(kind); continue; } // another run got there first
        if (sent.length + failures.length > 0) await sleep(SEND_GAP_MS);
        const { subject, html, text } = emails[kind];
        await sendEmail(fetchFn, config, { to: config.to, subject, html, text, idempotencyKey: `monday-emails/${kind}/${weekOf}` });
        sent.push(kind);
      } catch (err) {
        failures.push({ kind, error: err.message });
        if (claimed) {
          try { await release(fetchFn, config, kind, weekOf); } catch (e) { failures.push({ kind, error: `release failed: ${e.message}` }); }
        }
      }
    }
    log(`monday-emails ${today}: sent ${sent.length}, skipped ${skipped.length}, ${failures.length} failure(s)`);
    return { status: failures.length ? 'error' : 'ok', today, week_of: weekOf, sent, skipped, failures };
  } catch (err) {
    const message = err instanceof UpstreamError ? err.message : 'Unexpected error';
    log(`monday-emails ${today}: ${message}`);
    return { status: 'error', today, week_of: weekOf, error: message };
  }
}

// ---------------------------------------------------------------------------
// admin preview (api/admin/monday-preview.js): renders, never sends or writes
// ---------------------------------------------------------------------------
async function isAdminToken(fetchFn, cfg, token) {
  try {
    const res = await fetchFn(`${cfg.supabaseUrl}/auth/v1/user`, { headers: { apikey: cfg.serviceKey, Authorization: `Bearer ${token}` } });
    if (!res.ok) return false;
    const user = JSON.parse(await res.text());
    if (!user || !/^[0-9a-f-]{36}$/i.test(String(user.id))) return false;
    const rows = await rest(fetchFn, cfg, `profiles?select=role&id=eq.${user.id}`);
    return !!rows[0] && rows[0].role === 'admin';
  } catch { return false; }
}

// Auth: "Bearer ${CRON_SECRET}" or the access token of a signed-in admin.
// Query: which=report|reminder|both (default report), format=html|text|json,
//        date=YYYY-MM-DD (render as if today were that day; default today).
// Returns { status, body } (JSON) or { status, raw, contentType } (html/text).
export async function handleMondayPreview({ method = 'GET', authorization, query = new URLSearchParams(), env = {}, fetch: fetchFn, now = new Date() }) {
  if (method !== 'GET') return json(405, { ok: false, error: 'Method not allowed. Use GET.' });
  const { missing, config } = readMondayConfig(env, { dryRun: true });
  if (missing.length) return json(503, { ok: false, error: `Preview is not configured: missing environment variable(s) ${missing.join(', ')}.`, missing });

  const cron = String(env.CRON_SECRET || '').trim();
  let ok = !!cron && isAuthorized(authorization, cron);
  if (!ok && typeof authorization === 'string') {
    const m = /^Bearer (.+)$/.exec(authorization.trim());
    if (m) ok = await isAdminToken(fetchFn, config, m[1]);
  }
  if (!ok) return json(401, { ok: false, error: 'Unauthorized' });

  const dateParam = String(query.get('date') || '').trim();
  if (dateParam && !/^\d{4}-\d{2}-\d{2}$/.test(dateParam)) return json(400, { ok: false, error: 'date must be YYYY-MM-DD' });
  const which = String(query.get('which') || 'report').toLowerCase();
  if (!['report', 'reminder', 'both'].includes(which)) return json(400, { ok: false, error: 'which must be report, reminder or both' });
  const format = String(query.get('format') || 'html').toLowerCase();
  if (!['html', 'text', 'json'].includes(format)) return json(400, { ok: false, error: 'format must be html, text or json' });

  const today = dateParam || chicagoToday(now);
  try {
    const snapshot = await fetchSnapshot(fetchFn, config, today);
    const emails = buildMondayEmails(snapshot, today, config);
    const picked = which === 'reminder' ? { feedback_reminder: emails.feedback_reminder }
      : which === 'both' ? emails : { weekly_report: emails.weekly_report };
    if (format === 'json' || which === 'both') return json(200, { ok: true, preview: true, sent: false, today, is_monday: isMonday(today), emails: picked });
    const e = Object.values(picked)[0];
    return { status: 200, contentType: format === 'text' ? 'text/plain; charset=utf-8' : 'text/html; charset=utf-8', raw: format === 'text' ? `Subject: ${e.subject}\n\n${e.text}` : e.html };
  } catch (err) {
    return json(502, { ok: false, error: err instanceof UpstreamError ? err.message : 'Unexpected error' });
  }
}
