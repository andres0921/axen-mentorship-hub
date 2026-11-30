// Vercel Cron: daily lead follow-up reminder emails (see vercel.json "crons";
// 14:00 UTC = 8 AM Central standard time / 9 AM daylight time).
// Vercel calls this with "Authorization: Bearer ${CRON_SECRET}".
// All logic lives in ../_lib/reminders.js (unit-tested); this file only adapts
// the Node request/response.
import { handleReminderRequest } from '../_lib/reminders.js';

export default async function handler(req, res) {
  const url = new URL(req.url || '/', 'http://localhost');
  const result = await handleReminderRequest({
    method: req.method,
    authorization: req.headers && req.headers.authorization,
    query: url.searchParams,
    env: process.env,
    fetch: globalThis.fetch,
    log: (msg) => console.log(msg), // counts only, never secrets or contact details
  });
  res.statusCode = result.status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(result.body));
}
