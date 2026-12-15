// Progression form PDF emails: woken by the database dispatcher (pg_net,
// migration 0009) with "Authorization: Bearer ${FORM_DELIVERY_SECRET}", and by
// the safety-net Vercel cron ("Bearer ${CRON_SECRET}").
// All logic lives in ../_lib/form-deliveries.js (unit-tested).
import { handleFormDeliveryRequest } from '../_lib/form-deliveries.js';

export default async function handler(req, res) {
  const url = new URL(req.url || '/', 'http://localhost');
  const result = await handleFormDeliveryRequest({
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
