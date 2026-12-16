// Client helpers for progression form PDFs: on-the-fly download and the
// manual "Email PDF" action. Both call POST /api/forms/pdf with the signed-in
// user's access token; the server checks access.

import { supabase } from './supabase.js';

async function callFormsApi(payload) {
  const { data } = await supabase.auth.getSession();
  const token = data && data.session && data.session.access_token;
  if (!token) throw new Error('Please sign in again.');
  const res = await fetch('/api/forms/pdf', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(payload),
  });
  return res;
}

async function errorMessage(res, fallback) {
  try {
    const j = await res.json();
    return (j && j.error) || fallback;
  } catch {
    return fallback;
  }
}

export async function downloadFormPdf({ formType, sourceId, audience }) {
  const res = await callFormsApi({ action: 'download', form_type: formType, source_id: sourceId, audience });
  if (!res.ok) throw new Error(await errorMessage(res, 'Could not create the PDF.'));
  const blob = await res.blob();
  const cd = res.headers.get('Content-Disposition') || '';
  const name = (/filename="([^"]+)"/.exec(cd) || [])[1] || 'AXU-M9-form.pdf';
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

const ROLE_LABEL = { mentor: 'mentor', mentee: 'mentee' };

export async function emailFormPdf({ formType, sourceId, recipients }) {
  const res = await callFormsApi({ action: 'email', form_type: formType, source_id: sourceId, recipients });
  if (!res.ok) throw new Error(await errorMessage(res, 'Could not email the PDF.'));
  const j = await res.json();
  const queued = (j.queued || []).map(r => ROLE_LABEL[r] || r);
  const skipped = Object.entries(j.skipped || {}).map(([r, why]) => `${r}: ${why}`);
  let msg = queued.length ? `PDF email queued for the ${queued.join(' and ')}.` : 'Nothing was queued.';
  if (j.sent && typeof j.sent.emails === 'number') msg += ` ${j.sent.emails} email${j.sent.emails === 1 ? '' : 's'} sent.`;
  if (skipped.length) msg += ` Skipped - ${skipped.join('; ')}.`;
  return msg;
}

// Small button pair used on mentor/admin pages.
export function pdfButtons({ formType, sourceId, audience = 'mentor', email = true, menteeCopy = false }) {
  const cls = 'text-xs px-3 py-1.5 rounded-lg border border-navy-200 bg-white max-md:min-h-[44px] max-md:text-sm';
  return `<span class="inline-flex flex-wrap gap-2 items-center">
    <button type="button" data-action="download-form-pdf" data-form="${formType}" data-id="${sourceId}" data-audience="${audience}" class="${cls}">Download PDF</button>
    ${menteeCopy ? `<button type="button" data-action="download-form-pdf" data-form="${formType}" data-id="${sourceId}" data-audience="mentee" class="${cls}">Download mentee copy</button>` : ''}
    ${email ? `<button type="button" data-action="email-form-pdf" data-form="${formType}" data-id="${sourceId}" class="${cls}">Email PDF</button>` : ''}
  </span>`;
}
