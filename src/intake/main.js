// Public agent intake form (/intake/). No login. Posts JSON to /api/intake,
// which validates and stores the submission (migration 0011).
import '../styles.css';
import { onboardingFieldsHtml, readOnboardingFields } from '../shared/onboarding.js';

const INPUT = 'w-full border border-navy-200 rounded-xl px-4 py-3 text-base bg-white';
const root = document.getElementById('intake-root');

function renderForm() {
  root.innerHTML = `
    <div class="card p-6 sm:p-8 mb-5 bg-navy-900 text-white border-0" style="background:#0c1424">
      <div class="text-xs uppercase tracking-wide text-gold-400">AXEN Mentorship</div>
      <h1 class="font-display text-3xl mt-1">Tell us about you</h1>
      <p class="text-sm text-white/80 mt-2">A few quick questions about your experience and goals so we can match you with the right mentor and support. It takes about 5 minutes.</p>
    </div>
    <form id="intake-form" class="card p-5 sm:p-8 space-y-4" novalidate>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label class="block sm:col-span-2"><span class="block text-sm font-medium mb-1">Full name <span class="text-red-600" aria-hidden="true">*</span></span>
          <input name="full_name" type="text" autocomplete="name" maxlength="200" required class="${INPUT}"></label>
        <label class="block"><span class="block text-sm font-medium mb-1">Email <span class="text-red-600" aria-hidden="true">*</span></span>
          <input name="email" type="email" autocomplete="email" inputmode="email" maxlength="320" required class="${INPUT}"></label>
        <label class="block"><span class="block text-sm font-medium mb-1">Phone number <span class="text-red-600" aria-hidden="true">*</span></span>
          <input name="phone" type="tel" autocomplete="tel" maxlength="40" required class="${INPUT}" placeholder="(555) 555-5555"></label>
      </div>
      ${onboardingFieldsHtml({}, { inputCls: INPUT })}
      <div aria-hidden="true" style="position:absolute;left:-10000px;width:1px;height:1px;overflow:hidden">
        <label>Company website <input name="company_website" type="text" tabindex="-1" autocomplete="off"></label>
      </div>
      <div data-form-error class="hidden text-sm p-3 rounded-xl bg-red-50 text-red-800" role="alert"></div>
      <button type="submit" class="w-full btn-primary py-3 rounded-xl text-base">Submit</button>
      <p class="text-xs text-navy-700/60 text-center">Your answers go only to the AXEN mentorship team.</p>
    </form>`;
}

function renderThanks(name) {
  const first = String(name || '').trim().split(/\s+/)[0];
  root.innerHTML = `
    <div class="card p-8 text-center">
      <div class="mx-auto mb-4 h-14 w-14 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center text-3xl" aria-hidden="true">✓</div>
      <h1 class="font-display text-3xl">Thank you${first ? ', ' + escapeText(first) : ''}!</h1>
      <p class="text-sm text-navy-700/80 mt-3">We received your answers. Andres and the AXEN mentorship team will review them and reach out about next steps.</p>
    </div>`;
  window.scrollTo(0, 0);
}

function escapeText(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

renderForm();

root.addEventListener('submit', async (e) => {
  const form = e.target;
  if (!(form instanceof HTMLFormElement) || form.id !== 'intake-form') return;
  e.preventDefault();
  const err = form.querySelector('[data-form-error]');
  const showError = (msg) => { err.textContent = msg; err.classList.remove('hidden'); err.scrollIntoView({ block: 'center' }); };
  err.classList.add('hidden');

  const fd = new FormData(form);
  const payload = {
    full_name: String(fd.get('full_name') || '').trim(),
    email: String(fd.get('email') || '').trim(),
    phone: String(fd.get('phone') || '').trim(),
    company_website: String(fd.get('company_website') || ''),
    ...readOnboardingFields(form),
  };
  if (!payload.full_name) return showError('Please enter your full name.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payload.email)) return showError('Please enter a valid email address.');
  if ((payload.phone.match(/\d/g) || []).length < 7) return showError('Please enter a valid phone number.');

  const btn = form.querySelector('[type="submit"]');
  btn.disabled = true;
  btn.textContent = 'Sending…';
  try {
    const res = await fetch('/api/intake', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    let body = null;
    try { body = await res.json(); } catch { /* non-JSON */ }
    if (!res.ok || !body || !body.ok) {
      showError((body && body.error) || 'We couldn’t send your form. Please try again.');
      return;
    }
    renderThanks(payload.full_name);
  } catch {
    showError('We couldn’t reach the server. Check your connection and try again.');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Submit';
  }
});
