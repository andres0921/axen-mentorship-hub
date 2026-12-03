// Mentee activity notifications: woken by the database dispatcher (pg_net,
// migration 0008) with "Authorization: Bearer ${ACTIVITY_WEBHOOK_SECRET}", and
// by the daily Vercel cron as a safety net ("Bearer ${CRON_SECRET}").
// All logic lives in ../_lib/activity-notifications.js (unit-tested).
import { handleActivityRequest } from '../_lib/activity-notifications.js';

export default async function handler(req, res) {
  const url = new URL(req.url || '/', 'http://localhost');
  const result = await handleActivityRequest({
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
