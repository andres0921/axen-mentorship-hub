// Public agent intake form endpoint: POST /api/intake (JSON body).
// No login. All logic lives in ./_lib/intake.js (unit-tested).
import { handleIntakeRequest, MAX_BODY_BYTES } from './_lib/intake.js';

async function readRaw(req) {
  if (typeof req.body === 'string') return req.body;
  if (req.body && typeof req.body === 'object') return req.body;
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    chunks.push(c);
    if (size > MAX_BODY_BYTES * 2) break; // handler rejects > MAX_BODY_BYTES
  }
  return Buffer.concat(chunks).toString('utf8');
}

export default async function handler(req, res) {
  let result;
  try {
    result = await handleIntakeRequest({
      method: req.method,
      headers: req.headers || {},
      rawBody: await readRaw(req),
      env: process.env,
      fetch: globalThis.fetch,
      log: (msg) => console.log(msg),
    });
  } catch {
    result = { status: 500, body: { ok: false, error: 'Something went wrong. Please try again.' } };
  }
  res.statusCode = result.status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(result.body));
}
