// Admin-only preview of the two Monday emails: renders them from live data
// WITHOUT sending anything or writing anything.
//   curl -H "Authorization: Bearer $CRON_SECRET" \
//     "https://mentorship.andresaviles.com/api/admin/monday-preview?which=reminder" > reminder.html
// Auth: Bearer CRON_SECRET, or the access token of a signed-in admin.
// Query: which=report|reminder|both, format=html|text|json, date=YYYY-MM-DD.
// All logic lives in ../_lib/monday-emails.js (unit-tested).
import { handleMondayPreview } from '../_lib/monday-emails.js';

export default async function handler(req, res) {
  const url = new URL(req.url || '/', 'http://localhost');
  const result = await handleMondayPreview({
    method: req.method,
    authorization: req.headers && req.headers.authorization,
    query: url.searchParams,
    env: process.env,
    fetch: globalThis.fetch,
  });
  res.statusCode = result.status;
  res.setHeader('Cache-Control', 'no-store');
  if (result.raw !== undefined) {
    res.setHeader('Content-Type', result.contentType);
    res.end(result.raw);
    return;
  }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(result.body));
}
