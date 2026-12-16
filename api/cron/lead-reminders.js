// Vercel Cron: daily lead follow-up reminder emails (see vercel.json "crons";
// 14:00 UTC = 8 AM Central standard time / 9 AM daylight time).
// Vercel calls this with "Authorization: Bearer ${CRON_SECRET}".
// All logic lives in ../_lib/reminders.js and ../_lib/monday-emails.js
// (unit-tested); this file only adapts the Node request/response.
//
// The same daily run also drives the two Monday admin emails (weekly report +
// feedback reminder) instead of a third cron slot: they only fire when
// MONDAY_EMAILS_ENABLED is on AND today is a Monday in America/Chicago, at most
// once per week (see ../_lib/monday-emails.js). A failure there never changes
// what the lead reminders did, but is reported in the response and as a 502.
import { handleReminderRequest, isAuthorized } from '../_lib/reminders.js';
import { runMondayEmails } from '../_lib/monday-emails.js';

export default async function handler(req, res) {
  const url = new URL(req.url || '/', 'http://localhost');
  const authorization = req.headers && req.headers.authorization;
  const log = (msg) => console.log(msg); // counts only, never secrets or contact details
  const result = await handleReminderRequest({
    method: req.method,
    authorization,
    query: url.searchParams,
    env: process.env,
    fetch: globalThis.fetch,
    log,
  });

  let body = result.body;
  let status = result.status;
  const authorized = req.method === 'GET' && isAuthorized(authorization, process.env.CRON_SECRET);
  if (authorized) {
    let monday;
    try {
      monday = await runMondayEmails({
        env: process.env,
        fetch: globalThis.fetch,
        dryRun: ['1', 'true', 'yes'].includes(String(url.searchParams.get('dry_run') || '').toLowerCase()),
        log,
      });
    } catch {
      monday = { status: 'error', error: 'Unexpected error' };
    }
    body = { ...body, monday_emails: monday };
    if ((monday.status === 'error' || monday.status === 'misconfigured') && status < 400) status = 502;
  }

  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}
