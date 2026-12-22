// AXEN Mentorship Hub — mentee portal entry point (/mentee/).
// Mobile-first, hash-routed: #home #checkin[/id] #leads[/new|/id[/edit]] #log[/leadId]
// #sessions #feedback #mentor-feedback #help #account
import '../styles.css';
import './portal.css';
import { supabase } from '../shared/supabase.js';
import { fetchRole, homePathForRole, signOut } from '../shared/auth.js';
import { readAuthRedirectError, clearAuthRedirectParams, redirectErrorMessage } from '../shared/auth-methods.js';
import { createSignIn } from '../shared/signin.js';
import { mountSecurityPanel } from '../shared/security-panel.js';
import { registerActions, installDelegation } from '../shared/actions.js';
import { esc } from '../shared/esc.js';
import { weekOf } from '../shared/format.js';
import * as data from './data.js';
import { m } from './data.js';
import {
  welcomeScreen, onboardingScreen, homeScreen, checkInScreen, readSelfCheckInForm, sessionsScreen,
  feedbackScreen, mentorFeedbackScreen, helpScreen, accountScreen,
} from './views/screens.js';
import {
  leadsScreen, leadDetailScreen, leadFormScreen, logInteractionScreen, followUpsCard, leadFilters,
} from './views/leads.js';
import { localIsoDate, readLeadFields, readInteractionFields } from '../shared/leads.js';
import { readMentorReviewForm } from '../shared/mentor-reviews.js';
import { readOnboardingFields } from '../shared/onboarding.js';
import { icon, initials } from './views/ui.js';
import { downloadFormPdf } from '../shared/form-pdf.js';

const $ = (id) => document.getElementById(id);
const SECTIONS = ['signin', 'not-set-up', 'loading', 'app'];
const TABS = new Set(['home', 'onboarding', 'checkin', 'leads', 'log', 'sessions', 'feedback', 'mentor-feedback', 'help', 'account']);
// Routes that highlight another tab in the bottom bar.
const TAB_FOR = { log: 'leads', 'mentor-feedback': 'feedback' };
// Sections reached through the "More" tab on phones.
const MORE_TABS = new Set(['feedback', 'mentor-feedback', 'help', 'account', 'onboarding']);

// OAuth return error (e.g. Google account not invited): read before
// supabase-js handles the URL, then tidy the address bar.
const redirectError = readAuthRedirectError();
if (redirectError) clearAuthRedirectParams();

let currentUser = null;
let enteringFor = null;
let flash = null; // { text, kind } shown once at the top of the next render

function showSection(id) {
  SECTIONS.forEach(s => $(s).classList.toggle('hidden', s !== id));
  const active = id === 'app' && m.mentee && m.mentee.portal_access === 'active';
  $('tabbar').classList.toggle('hidden', !active);
  document.body.classList.toggle('mp-nav-visible', !!active);
  document.body.classList.toggle('auth-open', id === 'signin');
  if (!active) closeMoreSheet();
  if (id !== 'signin') signin.stop();
}

// ---------------------------------------------------------------------------
// "More" bottom sheet (phones / tablets)
// ---------------------------------------------------------------------------
let moreReturnFocus = null;

function openMoreSheet() {
  const sheet = $('more-sheet');
  if (!sheet || !sheet.classList.contains('hidden')) return;
  moreReturnFocus = document.activeElement;
  sheet.classList.remove('hidden', 'is-closing');
  $('tab-more').setAttribute('aria-expanded', 'true');
  document.body.classList.add('mp-sheet-open');
  const first = sheet.querySelector('.mp-sheet-link');
  if (first) first.focus({ preventScroll: true });
}

function closeMoreSheet({ restoreFocus = false } = {}) {
  const sheet = $('more-sheet');
  if (!sheet || sheet.classList.contains('hidden')) return;
  sheet.classList.add('hidden');
  sheet.classList.remove('is-closing');
  const more = $('tab-more');
  if (more) more.setAttribute('aria-expanded', 'false');
  document.body.classList.remove('mp-sheet-open');
  if (restoreFocus && moreReturnFocus && moreReturnFocus.focus) moreReturnFocus.focus({ preventScroll: true });
  moreReturnFocus = null;
}

document.addEventListener('keydown', (e) => {
  const sheet = $('more-sheet');
  if (!sheet || sheet.classList.contains('hidden')) return;
  if (e.key === 'Escape') { closeMoreSheet({ restoreFocus: true }); return; }
  if (e.key === 'Tab') {
    const items = [...sheet.querySelectorAll('a[href], button:not([disabled])')];
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }
});

// Sidebar: small "Your mentor" card at the bottom (desktop only).
function renderSidebarMentor() {
  const slot = $('sidebar-mentor');
  if (!slot) return;
  const mentor = m.mentor;
  if (!m.mentee || m.mentee.portal_access !== 'active' || !mentor) { slot.innerHTML = ''; return; }
  const name = mentor.full_name || mentor.email || 'Your mentor';
  slot.innerHTML = `
    <div class="mp-side-mentor-label">Your mentor</div>
    <div class="mp-side-mentor-row">
      <span class="mp-avatar" aria-hidden="true">${esc(initials(name))}</span>
      <div class="min-w-0">
        <div class="mp-side-mentor-name">${esc(name)}</div>
        ${mentor.email ? `<a href="mailto:${esc(mentor.email)}" class="mp-side-mentor-mail">${esc(mentor.email)}</a>` : ''}
      </div>
    </div>
    <a href="#help" class="mp-side-mentor-cta">${icon('help')}<span>Ask for help</span></a>`;
}

function renderTopbarInitials() {
  const el = $('topbar-initials');
  if (el) el.textContent = m.mentee ? initials(m.mentee.full_name) : '•';
}

const signin = createSignIn({
  root: $('signin'),
  prefix: 'signin',
  app: 'mentee',
  allowPassword: false, // mentees are passwordless
  onSession: (session) => enter(session),
});

function setFlash(text, kind = 'info') {
  flash = { text, kind };
}

function errorText(err) {
  return (err && err.message) ? err.message : String(err);
}

// ---------------------------------------------------------------------------
// Routing / rendering
// ---------------------------------------------------------------------------
function parseHash() {
  const raw = window.location.hash.replace(/^#/, '');
  const [tab, id, sub] = raw.split('/');
  return { tab: TABS.has(tab) ? tab : 'home', id: id || null, sub: sub || null };
}

function render() {
  if (!m.mentee) return;
  const app = $('app');
  let html;
  let tab = 'home';
  if (m.mentee.portal_access !== 'active') {
    html = welcomeScreen();
    tab = null;
  } else {
    const route = parseHash();
    tab = route.tab;
    const today = localIsoDate();
    if (tab === 'checkin') html = checkInScreen(route.id);
    else if (tab === 'leads' && route.id === 'new') html = leadFormScreen(null, today);
    else if (tab === 'leads' && route.id && route.sub === 'edit') html = leadFormScreen(route.id, today);
    else if (tab === 'leads' && route.id) html = leadDetailScreen(route.id, today);
    else if (tab === 'leads') html = leadsScreen(today);
    else if (tab === 'log') html = logInteractionScreen(route.id, today);
    else if (tab === 'sessions') html = sessionsScreen();
    else if (tab === 'feedback') html = feedbackScreen();
    else if (tab === 'mentor-feedback') html = mentorFeedbackScreen();
    else if (tab === 'help') html = helpScreen();
    else if (tab === 'account') html = accountScreen(currentUser && currentUser.email);
    else if (tab === 'onboarding') html = onboardingScreen();
    else html = homeScreen({ followUps: followUpsCard(today) });
  }
  const banner = flash
    ? `<div class="mb-4 text-sm p-3 rounded-xl ${flash.kind === 'error' ? 'bg-red-50 text-red-800' : 'bg-emerald-50 text-emerald-800'}" role="status">${esc(flash.text)}</div>`
    : '';
  flash = null;
  app.innerHTML = banner + html;
  const security = $('security-panel');
  if (security) mountSecurityPanel(security, { totp: false });
  app.classList.add('view-enter');
  setTimeout(() => app.classList.remove('view-enter'), 250);
  const activeTab = TAB_FOR[tab] || tab;
  document.querySelectorAll('[data-tab]').forEach(a => {
    const t = a.dataset.tab;
    const active = t === activeTab || (t === 'more' && MORE_TABS.has(activeTab));
    a.classList.toggle('active', active);
    if (a.tagName === 'A') {
      if (active && t === activeTab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    }
  });
  renderSidebarMentor();
  renderTopbarInitials();
  closeMoreSheet();
  showSection('app');
}

function go(hash) {
  if (window.location.hash === hash) render();
  else window.location.hash = hash; // hashchange -> render
  window.scrollTo(0, 0);
}

window.addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); });

// Tapping the tab for the page you're already on: close the sheet / scroll to top.
document.addEventListener('click', (e) => {
  const link = e.target.closest('#tabbar a[href], #more-sheet a[href], #portal-sidebar a[href]');
  if (!link) return;
  closeMoreSheet();
  if (link.getAttribute('href') === window.location.hash) window.scrollTo({ top: 0, behavior: 'smooth' });
});

async function refresh() {
  await data.loadMenteeRow();
  await data.loadAll();
  await data.loadOnboarding();
}

// ---------------------------------------------------------------------------
// Sign-in / session
// ---------------------------------------------------------------------------
function showSignIn({ message, kind = 'error' } = {}) {
  currentUser = null;
  enteringFor = null;
  m.mentee = null;
  $('app').innerHTML = '';
  showSection('signin');
  signin.showEmail();
  if (message) signin.showMessage(message, kind);
  window.scrollTo(0, 0);
}

function showNotSetUp(email) {
  $('not-set-up-email').textContent = email || '';
  showSection('not-set-up');
}

async function enter(session) {
  if (!session || !session.user) return;
  if (enteringFor === session.user.id) return;
  enteringFor = session.user.id;
  currentUser = session.user;
  showSection('loading');
  try {
    const { role } = await fetchRole(session.user.id);
    if (role === 'mentor' || role === 'admin') {
      window.location.replace(homePathForRole(role));
      return;
    }
    if (role !== 'mentee') {
      showNotSetUp(session.user.email);
      return;
    }
    const row = await data.loadMenteeRow();
    if (!row) {
      showNotSetUp(session.user.email);
      return;
    }
    await data.loadAll();
    await data.loadOnboarding();
    render();
  } catch (err) {
    console.error(err);
    enteringFor = null;
    $('app').innerHTML = `
      <div class="card p-5 border border-red-200">
        <div class="font-medium text-red-700">Could not load your portal</div>
        <div class="text-sm mt-2">${esc(errorText(err))}</div>
        <button type="button" data-action="retry" class="mt-4 text-sm px-4 py-2 rounded-xl border border-navy-200">Try again</button>
      </div>`;
    SECTIONS.forEach(s => $(s).classList.toggle('hidden', s !== 'app'));
  }
}

// ---------------------------------------------------------------------------
// Actions (event delegation, no inline handlers)
// ---------------------------------------------------------------------------
async function withButton(el, fn) {
  el.disabled = true;
  try {
    await fn();
  } catch (err) {
    console.error(err);
    setFlash(errorText(err), 'error');
    render();
  } finally {
    el.disabled = false;
  }
}

registerActions({
  'download-form-pdf': async (el) => {
    el.disabled = true;
    try {
      await downloadFormPdf({ formType: el.dataset.form, sourceId: el.dataset.id, audience: 'mentee' });
    } catch (err) {
      alert(err && err.message ? err.message : 'Could not download the PDF.');
    } finally {
      el.disabled = false;
    }
  },
  'more-open': () => openMoreSheet(),
  'more-close': () => closeMoreSheet({ restoreFocus: true }),
  'sign-out': (el) => withButton(el, async () => {
    await signOut();
    showSignIn();
  }),
  'retry': () => { enteringFor = null; supabase.auth.getSession().then(({ data: s }) => (s.session ? enter(s.session) : showSignIn())); },
  'ack-feedback': (el) => withButton(el, async () => {
    await data.acknowledgeFeedback(el.dataset.id);
    await data.loadAll();
    render();
  }),
  'cancel-help': (el) => withButton(el, async () => {
    if (!confirm('Cancel this help request?')) return;
    await data.cancelHelpRequest(el.dataset.id);
    await data.loadAll();
    setFlash('Request cancelled.');
    render();
  }),
  'lead-filter': (el) => {
    if (el.dataset.filter in leadFilters) leadFilters[el.dataset.filter] = el.value;
    render();
  },
  'quick-date': (el) => {
    const input = $(el.dataset.target);
    if (input) input.value = el.dataset.date || '';
  },
  'delete-lead': (el) => withButton(el, async () => {
    if (!confirm('Delete this lead and all of its activity? This can’t be undone.')) return;
    await data.deleteLead(el.dataset.id);
    await data.loadLeads();
    setFlash('Lead deleted.');
    go('#leads');
  }),
  'delete-interaction': (el) => withButton(el, async () => {
    if (!confirm('Delete this interaction? The lead’s dates stay as they are.')) return;
    await data.deleteInteraction(el.dataset.id);
    await data.loadLeads();
    render();
  }),
  'help-category': (el) => {
    const note = $('help-personal-note');
    if (note) note.classList.toggle('hidden', el.value !== 'personal');
  },
  'review-anonymous': (el) => {
    const note = $('review-anon-note');
    if (note) note.classList.toggle('hidden', !el.checked);
  },
});
installDelegation(document);

// Form submissions (delegated: forms are re-rendered on every view change).
async function onSubmit(form) {
  if (form.id === 'welcome-form') {
    const phone = (new FormData(form).get('phone') || '').toString().trim();
    if (phone !== (m.mentee.phone || '')) await data.updateMyPhone(phone);
    if (m.onboardingAvailable && form.querySelector('[name="why_real_estate"]')) {
      await data.saveMyOnboarding(readOnboardingFields(form));
    }
    await data.acceptInvitation();
    await refresh();
    setFlash('You’re all set. Welcome to the program!');
    go('#home');
  } else if (form.id === 'self-checkin-form') {
    const fields = readSelfCheckInForm(form);
    const id = form.dataset.id || null;
    if (!id) fields.week_of = form.dataset.week || weekOf();
    await data.saveSelfCheckIn(id, fields);
    await data.loadAll();
    setFlash(id ? 'Check-in updated.' : 'Check-in submitted. Your mentor will review it.');
    if (fields.help_needed) setFlash(`${id ? 'Check-in updated.' : 'Check-in submitted.'} You asked for help: add details on the Help tab so your mentor knows what you need.`);
    go('#home');
  } else if (form.id === 'help-form') {
    const fd = new FormData(form);
    const message = (fd.get('message') || '').toString().trim();
    if (!message) throw new Error('Please describe what you need help with.');
    await data.submitHelpRequest({
      category: fd.get('category'),
      urgency: fd.get('urgency') === 'urgent' ? 'urgent' : 'normal',
      message,
    });
    await data.loadAll();
    setFlash('Sent. Your mentor will get back to you.');
    render();
  } else if (form.id === 'lead-form') {
    const fd = new FormData(form);
    const fields = readLeadFields((k) => fd.get(k));
    const editing = !!form.dataset.id;
    const id = await data.saveLead(form.dataset.id || null, fields);
    await data.loadLeads();
    setFlash(editing ? 'Lead saved.' : 'Lead added.');
    go('#leads/' + id);
  } else if (form.id === 'interaction-form') {
    const fd = new FormData(form);
    const fields = readInteractionFields((k) => fd.get(k), localIsoDate());
    await data.logInteraction(fields);
    await data.loadLeads();
    setFlash(fields.follow_up_on ? 'Logged. Follow-up scheduled.' : 'Logged.');
    go('#leads/' + fields.lead_id);
  } else if (form.id === 'mentor-review-form') {
    const fd = new FormData(form);
    const fields = readMentorReviewForm((k) => fd.get(k));
    await data.submitMentorReview(fields);
    await data.loadMentorReviews();
    setFlash('Thanks — your feedback was sent.');
    go('#mentor-feedback');
  } else if (form.id === 'onboarding-form') {
    await data.saveMyOnboarding(readOnboardingFields(form));
    await data.loadOnboarding();
    setFlash('Your onboarding answers were saved.');
    go('#account');
  } else if (form.id === 'phone-form') {
    await data.updateMyPhone((new FormData(form).get('phone') || '').toString().trim());
    await data.loadMenteeRow();
    setFlash('Phone saved.');
    render();
  }
}

document.addEventListener('submit', async (e) => {
  const form = e.target;
  if (!(form instanceof HTMLFormElement) || !$('app').contains(form)) return;
  e.preventDefault();
  const btn = form.querySelector('[type="submit"]');
  if (btn) btn.disabled = true;
  try {
    await onSubmit(form);
  } catch (err) {
    console.error(err);
    // Forms with an inline error slot keep what the user typed.
    const slot = form.isConnected ? form.querySelector('[data-form-error]') : null;
    if (slot) {
      slot.textContent = errorText(err);
      slot.classList.remove('hidden');
      slot.scrollIntoView({ block: 'center' });
    } else {
      setFlash(errorText(err), 'error');
      render();
    }
  } finally {
    if (btn) btn.disabled = false;
  }
});

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
supabase.auth.onAuthStateChange((event, session) => {
  // Defer Supabase calls out of the auth callback.
  setTimeout(() => {
    if (session && session.user) enter(session);
    else if (event === 'SIGNED_OUT') showSignIn();
  }, 0);
});

supabase.auth.getSession().then(({ data: sessionData }) => {
  if (!sessionData || !sessionData.session) {
    showSignIn(redirectError ? { message: redirectErrorMessage(redirectError) } : {});
    return;
  }
  enter(sessionData.session);
});
