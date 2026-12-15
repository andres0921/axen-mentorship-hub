// PDF progression forms in the AXU-M9 "Mentor Toolkit" look.
//
// Pure module (only depends on pdf-lib): builds
//   - check-in recap      (mentor copy includes mentor-only notes; mentee copy never does)
//   - kickoff summary
//   - graduation recommendation (filled form; mentee copy omits mentor-only review fields)
//   - escalation document (mentor/admin only; never rendered for a mentee)
// from plain data objects. Used by the email sender (api/_lib/form-deliveries.js),
// the on-the-fly download route (api/forms/pdf.js) and the sample generator.
//
// Standard PDF fonts use WinAnsi: text is sanitised (smart quotes, dashes,
// bullets) and anything else unsupported becomes '?'.

import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

export const FORM_TYPES = ['check_in', 'kickoff', 'graduation', 'escalation'];

const NAVY = rgb(0x0d / 255, 0x1b / 255, 0x3e / 255);
const GOLD = rgb(0xc9 / 255, 0xa0 / 255, 0x28 / 255);
const ALT = rgb(0xf4 / 255, 0xf6 / 255, 0xfa / 255);
const LINE = rgb(0.8, 0.8, 0.8);
const TEXT = rgb(0.12, 0.14, 0.2);
const MUTED = rgb(0.45, 0.48, 0.55);
const WHITE = rgb(1, 1, 1);

const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN = 54;
const CONTENT_W = PAGE_W - 2 * MARGIN;
const BOTTOM = 64;

export const SCORE_LABELS = { 1: '1 Off Track', 2: '2 Behind', 3: '3 On Track', 4: '4 Ahead', 5: '5 Excelling' };
export const RESOURCE_OPTIONS = [
  ['lightspeed_vt', 'LightSpeed VT'],
  ['live_onboarding', 'Axen Live Onboarding (Tue / Wed / Thu at 11 AM MT)'],
  ['live_agent_support', 'Live Agent Support Zoom (8 AM - 6 PM PDT)'],
  ['deal_desk', 'Deal Desk / Transaction Coordinator'],
  ['success_center', 'Axen Success Center Google Drive'],
  ['other', 'Other'],
];
const PRIOR_COMMITMENT = {
  yes: 'Yes - fully completed',
  partial: 'Partially completed - details below',
  not: 'Not completed - reason below',
};
const ESCALATION_TYPES = [
  ['disengaged', 'Disengaged Student - repeated missed check-ins or non-commitment pattern'],
  ['compliance_legal', 'Compliance / Legal Question - requires State Broker involvement immediately'],
  ['mental_health', 'Mental Health or Personal Crisis - beyond mentor scope'],
  ['financial_crisis', 'Financial Crisis - requires referral to appropriate resources'],
  ['family_emergency', 'Family Emergency - student requires accommodation or pause'],
  ['other', 'Other - described in Section 3'],
];
const ESCALATION_ACTIONS = [
  'Attempted to contact student',
  'Addressed the issue directly in a check-in session',
  'Documented pattern in Check-In Form',
  'Adjusted check-in frequency',
  'Referred student to a specific Axen resource',
  'Other',
];

// ---------------------------------------------------------------------------
// text helpers
// ---------------------------------------------------------------------------
const CHAR_MAP = {
  '\u2018': "'", '\u2019': "'", '\u201A': "'", '\u201C': '"', '\u201D': '"', '\u201E': '"',
  '\u2013': '-', '\u2014': '-', '\u2212': '-', '\u2026': '...', '\u2022': '-', '\u25A0': '',
  '\u00A0': ' ', '\u2009': ' ', '\u202F': ' ', '\u2192': '->', '\u2713': 'x', '\u2714': 'x',
  '\u2611': 'x', '\u2610': '', '\u2691': '!', '\uFE0F': '',
};

export function pdfSafe(value) {
  if (value === null || value === undefined) return '';
  let s = String(value).replace(/\r\n?/g, '\n').replace(/\t/g, '  ');
  s = s.replace(/[\u2018\u2019\u201A\u201C\u201D\u201E\u2013\u2014\u2212\u2026\u2022\u25A0\u00A0\u2009\u202F\u2192\u2713\u2714\u2611\u2610\u2691\uFE0F]/g, ch => CHAR_MAP[ch] ?? '');
  // Drop characters Helvetica/WinAnsi cannot encode.
  return s.replace(/[^\n\x20-\x7E\xA0-\xFF\u20AC\u201A\u0192\u2026\u2020\u2021\u02C6\u2030\u0160\u2039\u0152\u017D\u2018-\u201D\u02DC\u2122\u0161\u203A\u0153\u017E\u0178]/g, '?');
}

export function formatDate(value) {
  if (!value) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value));
  if (!m) return pdfSafe(value);
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' });
}

export function formatDateTime(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return pdfSafe(value);
  return d.toLocaleString('en-US', {
    timeZone: 'America/Chicago', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
  }) + ' CT';
}

function money(v) {
  if (v === null || v === undefined || v === '') return '';
  const n = Number(v);
  return Number.isFinite(n) ? '$' + n.toLocaleString('en-US', { maximumFractionDigits: 0 }) : pdfSafe(v);
}

const val = (v) => (v === null || v === undefined || v === '' ? '' : pdfSafe(v));

// ---------------------------------------------------------------------------
// layout engine
// ---------------------------------------------------------------------------
class Doc {
  constructor(pdf, fonts, { title, subtitle }) {
    this.pdf = pdf;
    this.f = fonts.regular;
    this.b = fonts.bold;
    this.i = fonts.italic;
    this.title = title;
    this.subtitle = subtitle;
    this.page = null;
    this.y = 0;
    this.newPage();
  }

  newPage() {
    this.page = this.pdf.addPage([PAGE_W, PAGE_H]);
    // top banner
    this.page.drawRectangle({ x: MARGIN, y: PAGE_H - 50, width: CONTENT_W, height: 22, color: NAVY });
    this.centered('AXEN XCELERATE UNIVERSITY', PAGE_H - 43, 7.5, this.b, GOLD);
    this.page.drawLine({ start: { x: MARGIN, y: PAGE_H - 52 }, end: { x: PAGE_W - MARGIN, y: PAGE_H - 52 }, thickness: 1.2, color: GOLD });
    this.centered(this.title, PAGE_H - 76, 20, this.b, NAVY);
    if (this.subtitle) this.centered(this.subtitle, PAGE_H - 92, 9.5, this.i, GOLD);
    this.y = PAGE_H - 112;
  }

  centered(text, y, size, font, color) {
    const t = pdfSafe(text);
    const w = font.widthOfTextAtSize(t, size);
    this.page.drawText(t, { x: (PAGE_W - w) / 2, y, size, font, color });
  }

  ensure(h) {
    if (this.y - h < BOTTOM) this.newPage();
  }

  gap(h = 8) { this.y -= h; }

  wrap(text, font, size, width) {
    const out = [];
    for (const para of pdfSafe(text).split('\n')) {
      const words = para.split(/\s+/).filter(Boolean);
      if (!words.length) { out.push(''); continue; }
      let line = '';
      for (let w of words) {
        // hard-break very long tokens
        while (font.widthOfTextAtSize(w, size) > width) {
          let k = w.length;
          while (k > 1 && font.widthOfTextAtSize(w.slice(0, k), size) > width) k--;
          if (line) { out.push(line); line = ''; }
          out.push(w.slice(0, k));
          w = w.slice(k);
        }
        const cand = line ? line + ' ' + w : w;
        if (font.widthOfTextAtSize(cand, size) <= width) line = cand;
        else { if (line) out.push(line); line = w; }
      }
      out.push(line);
    }
    return out;
  }

  section(label) {
    this.ensure(96);
    this.y -= 20;
    this.page.drawRectangle({ x: MARGIN, y: this.y, width: CONTENT_W, height: 20, color: NAVY });
    this.page.drawText(pdfSafe(label), { x: MARGIN + 8, y: this.y + 6, size: 9.5, font: this.b, color: WHITE });
    this.y -= 2;
  }

  paragraph(text, { size = 9, italic = false, color = TEXT, indent = 0 } = {}) {
    const font = italic ? this.i : this.f;
    const lines = this.wrap(text, font, size, CONTENT_W - 12 - indent);
    for (const ln of lines) {
      this.ensure(size + 4);
      this.y -= size + 4;
      if (ln) this.page.drawText(ln, { x: MARGIN + 6 + indent, y: this.y, size, font, color });
    }
    this.y -= 3;
  }

  // Two-column label / value rows. rows: [[label, value]] or [[label, value, {bold}]]
  kvRows(rows, { labelW = 170 } = {}) {
    const size = 9;
    let alt = false;
    for (const [label, value, opts = {}] of rows) {
      const lines = this.wrap(val(value), this.f, size, CONTENT_W - labelW - 14);
      const h = Math.max(1, lines.length) * (size + 3) + 7;
      this.ensure(h);
      const top = this.y;
      this.page.drawRectangle({
        x: MARGIN, y: top - h, width: CONTENT_W, height: h,
        color: alt ? ALT : WHITE, borderColor: LINE, borderWidth: 0.5,
      });
      this.page.drawText(pdfSafe(label), { x: MARGIN + 6, y: top - size - 4, size, font: this.b, color: NAVY });
      lines.forEach((ln, idx) => {
        if (ln) this.page.drawText(ln, { x: MARGIN + labelW, y: top - size - 4 - idx * (size + 3), size, font: opts.bold ? this.b : this.f, color: TEXT });
      });
      this.y = top - h;
      alt = !alt;
    }
  }

  // Label on the left, a block of text on the right (notes). Always at least minLines tall.
  textBlock(label, value, { minLines = 2, labelW = 170 } = {}) {
    const size = 9;
    const lines = this.wrap(val(value), this.f, size, CONTENT_W - labelW - 14);
    while (lines.length < minLines) lines.push('');
    const h = lines.length * (size + 3) + 8;
    this.ensure(Math.min(h, 120));
    // Split across pages if very long.
    let idx = 0;
    let first = true;
    while (idx < lines.length) {
      const avail = Math.floor((this.y - BOTTOM - 8) / (size + 3));
      if (avail < 1) { this.newPage(); continue; }
      const chunk = lines.slice(idx, idx + avail);
      const hgt = chunk.length * (size + 3) + 8;
      const top = this.y;
      this.page.drawRectangle({ x: MARGIN, y: top - hgt, width: CONTENT_W, height: hgt, color: WHITE, borderColor: LINE, borderWidth: 0.5 });
      if (first) {
        const lab = this.wrap(label, this.b, size, labelW - 10);
        lab.forEach((ln, j) => this.page.drawText(ln, { x: MARGIN + 6, y: top - size - 4 - j * (size + 3), size, font: this.b, color: NAVY }));
      }
      chunk.forEach((ln, j) => {
        if (ln) this.page.drawText(ln, { x: MARGIN + labelW, y: top - size - 4 - j * (size + 3), size, font: this.f, color: TEXT });
      });
      this.y = top - hgt;
      idx += chunk.length;
      first = false;
    }
  }

  // Score row: label + five options, selected one highlighted.
  scoreRow(label, score, alt) {
    const size = 8.5;
    const labelW = 150;
    const h = 20;
    this.ensure(h);
    const top = this.y;
    this.page.drawRectangle({ x: MARGIN, y: top - h, width: CONTENT_W, height: h, color: alt ? ALT : WHITE, borderColor: LINE, borderWidth: 0.5 });
    this.page.drawText(pdfSafe(label), { x: MARGIN + 6, y: top - 13, size: 9, font: this.b, color: NAVY });
    const optW = (CONTENT_W - labelW) / 5;
    for (let n = 1; n <= 5; n++) {
      const x = MARGIN + labelW + (n - 1) * optW;
      const selected = Number(score) === n;
      if (selected) this.page.drawRectangle({ x: x + 2, y: top - h + 3, width: optW - 4, height: h - 6, color: GOLD });
      const t = SCORE_LABELS[n];
      const w = (selected ? this.b : this.f).widthOfTextAtSize(t, size);
      this.page.drawText(t, { x: x + (optW - w) / 2, y: top - 13, size, font: selected ? this.b : this.f, color: selected ? NAVY : MUTED });
    }
    this.y = top - h;
  }

  checkbox(x, y, checked, size = 8) {
    this.page.drawRectangle({ x, y, width: size, height: size, borderColor: NAVY, borderWidth: 0.8, color: WHITE });
    if (checked) {
      this.page.drawLine({ start: { x: x + 1.5, y: y + size / 2 }, end: { x: x + size / 2.4, y: y + 1.8 }, thickness: 1.3, color: NAVY });
      this.page.drawLine({ start: { x: x + size / 2.4, y: y + 1.8 }, end: { x: x + size - 1.2, y: y + size - 1.2 }, thickness: 1.3, color: NAVY });
    }
  }

  // Checkbox list rows: [[checked, text]]
  checkRows(items) {
    const size = 9;
    for (const [checked, text] of items) {
      const lines = this.wrap(text, checked ? this.b : this.f, size, CONTENT_W - 32);
      const h = lines.length * (size + 3) + 7;
      this.ensure(h);
      const top = this.y;
      this.page.drawRectangle({ x: MARGIN, y: top - h, width: CONTENT_W, height: h, color: WHITE, borderColor: LINE, borderWidth: 0.5 });
      this.checkbox(MARGIN + 8, top - size - 5, !!checked);
      lines.forEach((ln, j) => this.page.drawText(ln, { x: MARGIN + 24, y: top - size - 4 - j * (size + 3), size, font: checked ? this.b : this.f, color: checked ? TEXT : MUTED }));
      this.y = top - h;
    }
  }

  // Generic table. columns: [{label, width, align}] widths are fractions.
  table(columns, rows, { minRows = 0 } = {}) {
    const size = 8.5;
    const widths = columns.map(c => c.width * CONTENT_W);
    const header = () => {
      const h = 22;
      this.ensure(h + 18);
      const top = this.y;
      this.page.drawRectangle({ x: MARGIN, y: top - h, width: CONTENT_W, height: h, color: NAVY });
      let x = MARGIN;
      columns.forEach((c, k) => {
        this.page.drawText(pdfSafe(c.label), { x: x + 5, y: top - 14, size: 8, font: this.b, color: GOLD });
        x += widths[k];
      });
      this.y = top - h;
    };
    header();
    const all = [...rows];
    while (all.length < minRows) all.push(columns.map(() => ''));
    all.forEach((r, ri) => {
      const cellLines = r.map((v, k) => this.wrap(val(v), this.f, size, widths[k] - 10));
      const n = Math.max(1, ...cellLines.map(l => l.length));
      const h = n * (size + 3) + 8;
      if (this.y - h < BOTTOM) { this.newPage(); header(); }
      const top = this.y;
      this.page.drawRectangle({ x: MARGIN, y: top - h, width: CONTENT_W, height: h, color: ri % 2 ? ALT : WHITE, borderColor: LINE, borderWidth: 0.5 });
      let x = MARGIN;
      cellLines.forEach((lines, k) => {
        lines.forEach((ln, j) => {
          if (!ln) return;
          const tx = columns[k].align === 'center'
            ? x + (widths[k] - this.f.widthOfTextAtSize(ln, size)) / 2
            : x + 5;
          this.page.drawText(ln, { x: tx, y: top - size - 4 - j * (size + 3), size, font: this.f, color: TEXT });
        });
        x += widths[k];
      });
      this.y = top - h;
    });
  }

  // Blank signature / printed name / date lines, like the paper forms.
  signatureBlock(labels) {
    const h = 30;
    this.ensure(h * Math.ceil(labels.length / 2) + 6);
    this.y -= 10;
    for (let k = 0; k < labels.length; k += 2) {
      const pair = labels.slice(k, k + 2);
      const top = this.y;
      pair.forEach((label, j) => {
        const x = MARGIN + j * (CONTENT_W / 2) + 6;
        const w = CONTENT_W / 2 - 30;
        this.page.drawLine({ start: { x, y: top - 14 }, end: { x: x + w, y: top - 14 }, thickness: 0.7, color: NAVY });
        this.page.drawText(pdfSafe(label), { x, y: top - 25, size: 8, font: this.b, color: NAVY });
      });
      this.y = top - h;
    }
  }

  finish() {
    const pages = this.pdf.getPages();
    pages.forEach((p, k) => {
      p.drawLine({ start: { x: MARGIN, y: 46 }, end: { x: PAGE_W - MARGIN, y: 46 }, thickness: 1, color: GOLD });
      const t = 'Axen Xcelerate University - Mentor Toolkit | AXU-M9';
      const w = this.i.widthOfTextAtSize(t, 7.5);
      p.drawText(t, { x: (PAGE_W - w) / 2, y: 34, size: 7.5, font: this.i, color: GOLD });
      const pn = `Page ${k + 1} of ${pages.length}`;
      p.drawText(pn, { x: PAGE_W - MARGIN - this.f.widthOfTextAtSize(pn, 7.5), y: 34, size: 7.5, font: this.f, color: MUTED });
    });
  }
}

async function newDoc(title, subtitle, metaTitle) {
  const pdf = await PDFDocument.create();
  pdf.setTitle(metaTitle || title);
  pdf.setProducer('AXEN Mentorship Hub');
  pdf.setCreator('AXEN Mentorship Hub');
  const fonts = {
    regular: await pdf.embedFont(StandardFonts.Helvetica),
    bold: await pdf.embedFont(StandardFonts.HelveticaBold),
    italic: await pdf.embedFont(StandardFonts.HelveticaOblique),
  };
  return new Doc(pdf, fonts, { title, subtitle });
}

function copyLabel(audience) {
  return audience === 'mentee' ? 'Mentee copy' : 'Mentor copy';
}

// ---------------------------------------------------------------------------
// Check-in recap
// ---------------------------------------------------------------------------
// data: { checkIn, privateNotes, mentee, mentor, previous, closedRequired, audience }
export async function renderCheckInPdf(data) {
  const c = data.checkIn || {};
  const audience = data.audience === 'mentee' ? 'mentee' : 'mentor';
  const d = await newDoc('Check-In Form', `Axen Xcelerate University - Mentor Toolkit  |  ${copyLabel(audience)}`,
    `Check-in recap - ${val(data.mentee && data.mentee.full_name)}`);
  const stage = c.stage_at_time ? `Stage ${c.stage_at_time}` : '';
  const numStage = [c.check_in_number ? `#${c.check_in_number}` : '', stage].filter(Boolean).join(' / ');
  const required = Number(data.closedRequired) || 4;
  const closed = c.total_closed === null || c.total_closed === undefined ? null : Number(c.total_closed);

  d.section('SESSION INFORMATION');
  d.kvRows([
    ['Student Name', data.mentee && data.mentee.full_name],
    ['Mentor Name', data.mentor && data.mentor.full_name],
    ['Date of This Check-In', formatDate(c.date)],
    ['Date of Last Check-In', data.previous ? formatDate(data.previous.date) : ''],
    ['Check-In # / Stage', numStage],
    ['Meeting Format', c.meeting_format],
  ]);

  d.section('STEP 1 - ASSESS: WHERE IS THE STUDENT RIGHT NOW?');
  d.scoreRow('Lead Generation Activity', c.lead_generation_activity, false);
  d.scoreRow('LightSpeed VT Progress', c.light_speed_vt_progress, true);
  d.scoreRow('Lofty CRM Usage', c.lofty_crm_usage, false);
  d.kvRows([
    ['Transactions in Pipeline', c.transactions_in_pipeline],
    ['Total Closed (to date)', closed === null ? '' : `${closed}  (${Math.min(closed, required)} of ${required} closed toward graduation)`, { bold: true }],
  ]);
  if (audience === 'mentor') d.textBlock('General Assessment Notes\n(mentor only)', data.privateNotes && data.privateNotes.general_assessment_notes);

  d.section('STEP 2 - DIRECT: WHAT IS THE FOCUS FOR THIS PERIOD?');
  d.textBlock('Specific Direction Given', c.specific_direction_given);
  d.gap(4);
  d.paragraph('Resources Directed To:', { size: 9 });
  const chosen = Array.isArray(c.resources_directed_to) ? c.resources_directed_to : [];
  const note = val(c.resources_directed_note);
  d.checkRows(RESOURCE_OPTIONS.map(([key, label]) => {
    const on = chosen.includes(key);
    let text = label;
    if (key === 'lightspeed_vt') text = `LightSpeed VT - Module: ${on && note && !chosen.includes('other') ? note : '___________________________'}`;
    if (key === 'other') text = `Other: ${on && note && chosen.includes('other') ? note : '___________________________'}`;
    if (key === 'lightspeed_vt' && on && note && chosen.includes('other')) text = 'LightSpeed VT - Module (see note below)';
    return [on, text];
  }));
  if (note && chosen.includes('lightspeed_vt') && chosen.includes('other')) {
    d.textBlock('Module / Other detail', note, { minLines: 1 });
  }

  d.section('STEP 3 - VERIFY: DID THEY DO WHAT THEY COMMITTED TO?');
  d.checkRows(['yes', 'partial', 'not'].map(k => [c.prior_commitment_status === k, PRIOR_COMMITMENT[k]]));
  if (audience === 'mentor') d.textBlock('Verification Notes (mentor only)', data.privateNotes && data.privateNotes.verification_notes, { minLines: 1 });

  d.section('STEP 4 - STRATEGIZE: REAL-WORLD COACHING NOTES');
  d.textBlock('Topics Discussed', c.topics_discussed);
  d.textBlock('Key Coaching Points', c.key_coaching_points);

  d.section('STEP 5 - HOLD THE LINE: COMMITMENTS FOR NEXT SESSION');
  d.table([
    { label: 'STUDENT COMMITMENT', width: 0.72 },
    { label: 'DUE BEFORE NEXT CHECK-IN', width: 0.28 },
  ], [[c.student_commitment, formatDate(c.commitment_due_date)]], { minRows: 1 });

  if (audience === 'mentor') {
    const p = data.privateNotes || {};
    d.section('ESCALATION FLAG (MENTOR ONLY)');
    d.checkRows([
      [!p.escalation_flag, 'No escalation needed'],
      [!!p.escalation_flag, 'Escalation required - documented and submitted to National Director'],
    ]);
    d.textBlock('Escalation Notes', p.escalation_notes, { minLines: 1 });
  }

  d.section('NEXT CHECK-IN');
  d.kvRows([
    ['Next Check-In Date', formatDate(c.next_check_in_date)],
    ['Format / Link', c.next_check_in_format],
  ]);

  d.section('SIGNATURES');
  d.signatureBlock(['Mentor Signature', 'Date', 'Student Signature', 'Date']);
  d.finish();
  return d.pdf.save();
}

// ---------------------------------------------------------------------------
// Kickoff summary
// ---------------------------------------------------------------------------
const KICKOFF_SYSTEMS = [
  'Lofty CRM - configured with contacts',
  'SkySlope - account created',
  'LightSpeed VT - logged in and started',
  'axenstart.com - bookmarked',
  'Google Workspace - set up',
  'Axen Live Onboarding - registered',
];

function systemActive(systems, label) {
  const key = label.split(' - ')[0].toLowerCase().replace(/[^a-z]/g, '');
  return (systems || []).some(s => {
    const k = String(s).toLowerCase().replace(/[^a-z]/g, '');
    return k && (key.startsWith(k) || k.startsWith(key) || key.includes(k));
  });
}

export async function renderKickoffPdf(data) {
  const k = data.kickoff || {};
  const audience = data.audience === 'mentee' ? 'mentee' : 'mentor';
  const d = await newDoc('Kickoff Summary', `First Mentor-Student Session - Axen Xcelerate University  |  ${copyLabel(audience)}`,
    `Kickoff summary - ${val(data.mentee && data.mentee.full_name)}`);

  d.section('SESSION DETAILS');
  d.kvRows([
    ['Student Name', data.mentee && data.mentee.full_name],
    ['Mentor Name', data.mentor && data.mentor.full_name],
    ['Date / Time', formatDateTime(k.date_time)],
    ['Meeting Link / Phone', k.meeting_link],
  ]);

  d.section("STEP 1 & 2 - THE STUDENT'S WHY");
  d.paragraph('Find your why and you will find your way. Revisit these answers whenever motivation dips - the WHY is the fuel.', { italic: true, color: MUTED });
  d.textBlock("Student's Why / Notes", k.student_why_notes, { minLines: 4 });

  d.section('STEP 3 - EXPECTATIONS');
  d.textBlock('Expectations Covered / Questions', k.expectations_notes, { minLines: 3 });

  d.section('STEP 4 - SYSTEMS ACTIVE');
  const systems = Array.isArray(k.systems_activated) ? k.systems_activated : [];
  const known = new Set();
  const rows = KICKOFF_SYSTEMS.map(label => {
    const on = systemActive(systems, label);
    if (on) systems.forEach(s => { if (systemActive([s], label)) known.add(s); });
    return [label, on ? 'Yes' : 'No / not recorded'];
  });
  systems.filter(s => !known.has(s)).forEach(s => rows.push([pdfSafe(s), 'Yes']));
  d.table([{ label: 'SYSTEM', width: 0.7 }, { label: 'ACTIVE?', width: 0.3 }], rows);

  d.section('STEP 5 - THE 80/20 DAILY ROUTINE');
  d.paragraph('From day one, 80 percent of every workday goes to lead generation. The other 20 percent is everything else.', { italic: true });

  d.section('STEP 6 - CHECK-IN CADENCE');
  d.kvRows([['Agreed Check-In Schedule', k.agreed_check_in_cadence]]);

  d.section('STEP 7 - COMMITMENT');
  d.textBlock("Student's Stated Commitment", k.initial_commitment);

  d.section('NEXT CHECK-IN');
  d.kvRows([['Date', formatDate(k.next_check_in_date)]]);

  d.section('SIGNATURES');
  d.signatureBlock(['Mentor Signature', 'Date', 'Student Signature', 'Date']);
  d.finish();
  return d.pdf.save();
}

// ---------------------------------------------------------------------------
// Graduation recommendation
// ---------------------------------------------------------------------------
export async function renderGraduationPdf(data) {
  const g = data.graduation || {};
  const audience = data.audience === 'mentee' ? 'mentee' : 'mentor';
  const m = data.mentee || {};
  const mentor = data.mentor || {};
  const required = Number(data.closedRequired) || 4;
  const d = await newDoc('Graduation Recommendation Form', 'Submitted by Mentor to National Director - Axen Xcelerate University',
    `Graduation - ${val(m.full_name)}`);
  d.paragraph('This form is submitted when a mentor believes their student has met all program requirements and is ready to graduate. All five requirements must be confirmed before submission.', { italic: true, color: MUTED });

  d.section('SECTION 1 - STUDENT & MENTOR INFORMATION');
  d.kvRows([
    ['Student Full Name', m.full_name],
    ['Student Email', m.email],
    ['Student Phone', m.phone],
    ['Mentor Full Name', mentor.full_name],
    ['Mentor Email', mentor.email],
    ['Date of Submission', formatDate(g.date_of_submission)],
    ['Program Start Date', formatDate(g.program_start_date || m.program_start_date)],
  ]);

  d.section('SECTION 2 - GRADUATION REQUIREMENTS VERIFICATION');
  const reqs = [
    [`${required} Closed Residential Transactions`, '(all fully closed and documented)', g.closed_transactions_confirmed],
    ['All LightSpeed VT Modules Completed', '(100% confirmed in dashboard)', g.light_speed_vt_completed],
    ['Connected with Nexa Lending Partner', '(student using Nexa for pre-approvals)', g.nexa_lending_connected],
    ['Proficient in Lofty CRM', '(manages pipeline independently)', g.lofty_crm_proficient],
    ['Mentor Graduation Recommendation', '(mentor confirms student is ready)', g.mentor_recommends],
  ];
  d.table([
    { label: '#', width: 0.06 },
    { label: 'REQUIREMENT', width: 0.66 },
    { label: 'STATUS', width: 0.28 },
  ], reqs.map(([name, sub, ok], idx) => [String(idx + 1), `${name}\n${sub}`, ok ? '[x] Confirmed' : '[  ] Not confirmed']));

  d.section('SECTION 3 - TRANSACTION DOCUMENTATION');
  const tx = Array.isArray(g.closed_transactions) ? g.closed_transactions : [];
  d.paragraph(`Closed deals documented: ${tx.length} of ${required} required to graduate.`, { size: 9 });
  d.table([
    { label: '#', width: 0.06 },
    { label: 'PROPERTY ADDRESS', width: 0.44 },
    { label: 'CLOSE DATE', width: 0.17 },
    { label: 'SALE PRICE', width: 0.15 },
    { label: 'SKYSLOPE FILE #', width: 0.18 },
  ], tx.map((t, idx) => [String(idx + 1), t.propertyAddress, formatDate(t.closeDate) || t.closeDate, money(t.salePrice), t.skySlopeFileNumber]),
  { minRows: required });

  d.section('SECTION 4 - MENTOR RECOMMENDATION STATEMENT');
  d.textBlock('Why is this student ready to graduate?', g.mentor_recommendation_statement, { minLines: 4 });

  d.section('SECTION 5 - MENTOR CERTIFICATION & SIGNATURE');
  d.paragraph(`By signing below, I confirm that all requirements in Section 2 have been verified, all transactions are documented in Section 3, and I am recommending this student for graduation.`, { italic: true, size: 8.5 });
  d.signatureBlock(['Mentor Signature', 'Date', 'Printed Name', '']);

  d.section('SECTION 6 - NATIONAL DIRECTOR APPROVAL (Office Use Only)');
  const st = g.status || 'submitted';
  d.checkRows([
    [st === 'approved', 'Approved - Student Graduation Confirmed'],
    [st === 'submitted', 'Pending - Additional Requirements Needed (see notes)'],
    [st === 'declined', 'Not Approved - Returned to Mentor (see notes)'],
  ]);
  const rows = [['Approval Date', g.reviewed_at ? formatDateTime(g.reviewed_at) : '']];
  if (audience === 'mentor') rows.unshift(['National Director Notes (mentor only)', g.review_note || '']);
  d.kvRows(rows);
  d.signatureBlock(['ND Signature', 'Approval Date']);
  d.finish();
  return d.pdf.save();
}

// ---------------------------------------------------------------------------
// Escalation (mentor/admin only)
// ---------------------------------------------------------------------------
export async function renderEscalationPdf(data) {
  if (data.audience === 'mentee') throw new Error('Escalation documents are never shared with the mentee');
  const e = data.escalation || {};
  const d = await newDoc('Escalation Document', 'Mentor Escalation Report - Axen Xcelerate University  |  Mentor copy',
    `Escalation - ${val(data.mentee && data.mentee.full_name)}`);
  d.paragraph('This document is submitted to the National Director when a student situation exceeds mentor scope. Do not share with the student.', { italic: true, color: MUTED });

  d.section('SECTION 1 - PARTIES INVOLVED');
  d.kvRows([
    ['Student Full Name', data.mentee && data.mentee.full_name],
    ['Mentor Full Name', data.mentor && data.mentor.full_name],
    ['Date of Submission', formatDate(e.date_of_submission)],
    ['Student Program Stage', e.student_program_stage],
  ]);

  d.section('SECTION 2 - ESCALATION TYPE');
  const type = String(e.escalation_type || '');
  const known = ESCALATION_TYPES.some(([k]) => k === type);
  d.checkRows(ESCALATION_TYPES.map(([k, label]) => [(known ? k === type : k === 'other'), label]));
  if (type && !known) d.kvRows([['Type recorded', type]]);

  d.section('SECTION 3 - SITUATION SUMMARY');
  d.textBlock('What happened? When did it start? Check-ins affected?', e.situation_summary, { minLines: 4 });

  d.section('SECTION 4 - ACTIONS ALREADY TAKEN');
  const actions = Array.isArray(e.actions_already_taken) ? e.actions_already_taken.map(a => String(a)) : [];
  const matched = new Set();
  d.checkRows(ESCALATION_ACTIONS.map(label => {
    const hit = actions.find(a => a.toLowerCase().includes(label.toLowerCase().slice(0, 18)) || label.toLowerCase().includes(a.toLowerCase()));
    if (hit) matched.add(hit);
    return [!!hit, hit && hit !== label ? hit : label];
  }));
  const rest = actions.filter(a => !matched.has(a));
  if (rest.length) d.textBlock('Other actions', rest.join('\n'), { minLines: 1 });

  d.section('SECTION 5 - RECOMMENDED NEXT STEP');
  d.textBlock('What outcome are you requesting from the National Director?', e.recommended_next_step, { minLines: 2 });
  d.textBlock('Additional Context', e.additional_context, { minLines: 2 });

  d.section('SECTION 6 - MENTOR SIGNATURE');
  d.signatureBlock(['Mentor Signature', 'Date Submitted', 'Printed Name', '']);

  d.section('SECTION 7 - NATIONAL DIRECTOR APPROVAL (Office Use Only)');
  d.checkRows([
    [false, 'Approved'],
    [false, 'Pending - Additional Requirements Needed (see notes)'],
    [false, 'Not Approved - Returned to Mentor (see notes)'],
  ]);
  d.signatureBlock(['ND Signature', 'Approval Date']);
  d.paragraph('Submit this document directly to the National Director. Do not share with the student.', { italic: true, color: MUTED });
  d.finish();
  return d.pdf.save();
}

export async function renderFormPdf(formType, data) {
  switch (formType) {
    case 'check_in': return renderCheckInPdf(data);
    case 'kickoff': return renderKickoffPdf(data);
    case 'graduation': return renderGraduationPdf(data);
    case 'escalation': return renderEscalationPdf(data);
    default: throw new Error(`Unknown form type: ${formType}`);
  }
}

const slug = (s) => pdfSafe(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'mentee';

export function pdfFilename(formType, ctx, audience) {
  const name = slug(ctx.mentee && ctx.mentee.full_name);
  const who = audience === 'mentee' ? '' : '-mentor-copy';
  switch (formType) {
    case 'check_in': {
      const c = ctx.source || {};
      return `AXU-M9-Check-In-${c.check_in_number ? c.check_in_number + '-' : ''}${name}-${c.date || ''}${who}.pdf`.replace(/-\.pdf$/, '.pdf');
    }
    case 'kickoff': return `AXU-M9-Kickoff-Summary-${name}${who}.pdf`;
    case 'graduation': return `AXU-M9-Graduation-Recommendation-${name}${who}.pdf`;
    case 'escalation': return `AXU-M9-Escalation-${name}.pdf`;
    default: return `AXU-M9-Form-${name}.pdf`;
  }
}
