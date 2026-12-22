// Post-build smoke test for dist/ (run after `npm run build`).
// Checks: entry pages exist, every local script/stylesheet/image they reference
// exists, no inline <script> blocks or inline on* handlers / javascript: URLs,
// no server secrets anywhere in the output, and the vercel.json CSP is present.
// Never prints file contents (the public anon key ships in the JS bundle).
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, resolve, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const failures = [];
const fail = (msg) => failures.push(msg);

if (!existsSync(dist)) {
  console.error('dist/ not found. Run `npm run build` first.');
  process.exit(1);
}

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}
const files = walk(dist);

// 1. entry pages
const PAGES = ['index.html', 'mentee/index.html', 'auth/confirm/index.html', 'intake/index.html'];
for (const page of PAGES) {
  if (!existsSync(join(dist, page))) fail(`missing dist/${page}`);
}

// 2. per-page checks
const attrRe = /<(script|link|img)\b([^>]*)>/gi;
for (const page of PAGES) {
  const file = join(dist, page);
  if (!existsSync(file)) continue;
  const html = readFileSync(file, 'utf8');

  // inline scripts: any <script> without src, or with a body
  for (const mt of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (!/\bsrc\s*=/.test(mt[1])) fail(`${page}: inline <script> block`);
    else if (mt[2].trim()) fail(`${page}: <script src> with an inline body`);
  }
  // inline event handlers / javascript: URLs
  if (/<[^>]+\son[a-z]+\s*=/i.test(html)) fail(`${page}: inline on* event handler attribute`);
  if (/(href|src|action)\s*=\s*["']?\s*javascript:/i.test(html)) fail(`${page}: javascript: URL`);
  // every local script/css/img must exist
  let scripts = 0;
  for (const mt of html.matchAll(attrRe)) {
    const tag = mt[1].toLowerCase();
    const attrs = mt[2];
    const ref = (attrs.match(tag === 'link' ? /\bhref\s*=\s*["']([^"']+)["']/i : /\bsrc\s*=\s*["']([^"']+)["']/i) || [])[1];
    if (!ref) continue;
    if (tag === 'link' && !/\brel\s*=\s*["'](stylesheet|icon|modulepreload|preload)["']/i.test(attrs)) continue;
    if (/^(https?:)?\/\//i.test(ref) || ref.startsWith('data:')) {
      if (tag === 'script') fail(`${page}: third-party script ${ref}`);
      continue;
    }
    if (tag === 'script') scripts++;
    const clean = ref.split(/[?#]/)[0];
    const target = clean.startsWith('/') ? join(dist, clean) : join(dist, dirname(page), clean);
    if (!existsSync(target)) fail(`${page}: referenced file missing: ${ref}`);
  }
  if (scripts === 0) fail(`${page}: no local module script found`);
  if (/\/src\//.test(html)) fail(`${page}: still references /src/ (unbuilt)`);
  // mentor app: responsive chrome (hamburger drawer below md, fixed sidebar md+)
  if (page === 'index.html') {
    if (!/id="nav-toggle"[^>]*aria-controls="sidebar"/.test(html)) fail('index.html: hamburger #nav-toggle (aria-controls="sidebar") missing');
    if (!/<aside\b[^>]*id="sidebar"/.test(html)) fail('index.html: <aside id="sidebar"> missing');
    if (!/<main\b[^>]*\bmd:ml-64\b/.test(html)) fail('index.html: <main> should offset with md:ml-64');
    if (!/id="mentor-tabbar"/.test(html)) fail('index.html: mobile tab bar #mentor-tabbar missing');
    if (!/name="viewport"[^>]*viewport-fit=cover/.test(html)) fail('index.html: viewport must include viewport-fit=cover');
    if (!/<link\b[^>]*rel="manifest"[^>]*href="\/manifest\.webmanifest"/.test(html)) fail('index.html: manifest link missing');
  }
  // sign-in: 8-digit email code is the primary path on both apps (accepts 6–8)
  if (page === 'index.html' || page === 'mentee/index.html') {
    const pfx = page === 'index.html' ? 'auth' : 'signin';
    const tag = (html.match(new RegExp(`id="${pfx}-code"[^>]*`)) || [])[0] || '';
    if (!/autocomplete="one-time-code"/.test(tag)) fail(`${page}: #${pfx}-code one-time-code input missing`);
    if (!/inputmode="numeric"/.test(tag)) fail(`${page}: #${pfx}-code inputmode=numeric missing`);
    if (!/maxlength="8"/.test(tag)) fail(`${page}: #${pfx}-code must accept 8 digits (maxlength=8)`);
    if (!/Email me a sign-in code/.test(html)) fail(`${page}: "Email me a sign-in code" button missing`);
    // Mentor MFA may still say "6-digit" for the authenticator app. The email
    // sign-in step (and the whole mentee page) must not.
    if (page === 'mentee/index.html' && /6-digit/.test(html)) fail(`${page}: email sign-in copy still says 6-digit`);
    if (page === 'index.html' && (/>6-digit code</.test(html) || /sent it a 6-digit/.test(html) || /send you a 6-digit/.test(html))) {
      fail(`${page}: email sign-in copy still says 6-digit`);
    }
  }

}

// 3. secrets / legacy leftovers in ANY output file
for (const file of files) {
  const rel = relative(dist, file);
  const buf = readFileSync(file);
  const text = buf.toString('latin1');
  if (/service_role/i.test(text)) fail(`${rel}: contains "service_role"`);
  // supabase-js itself contains the bare literal `sb_secret_` (a key-prefix
  // check), so flag the prefix only when a key body follows it.
  if (/sb_secret_[A-Za-z0-9_-]{8,}/.test(text)) fail(`${rel}: contains an sb_secret_ key`);
  const bare = (text.match(/sb_secret_/g) || []).length;
  const libraryPrefixChecks = (text.match(/[`'"]sb_secret_[`'"]/g) || []).length;
  if (bare !== libraryPrefixChecks) fail(`${rel}: unexpected "sb_secret_" occurrence`);
  if (/SUPABASE_SERVICE_ROLE_KEY/.test(text)) fail(`${rel}: contains SUPABASE_SERVICE_ROLE_KEY`);
  // a JWT whose payload says role=service_role
  for (const jwt of text.matchAll(/eyJ[A-Za-z0-9_-]{10,}\.(eyJ[A-Za-z0-9_-]{10,})\.[A-Za-z0-9_-]{10,}/g)) {
    try {
      const payload = JSON.parse(Buffer.from(jwt[1], 'base64url').toString('utf8'));
      if (payload.role && payload.role !== 'anon') fail(`${rel}: contains a JWT with role "${payload.role}"`);
    } catch { /* not a JWT */ }
  }
  if (/cdn\.tailwindcss\.com|cdn\.jsdelivr\.net/.test(text)) fail(`${rel}: references a runtime CDN`);
}
if (existsSync(join(dist, 'js/app.js'))) fail('legacy js/app.js shipped in dist');

// 3b. web app manifest: same-origin, valid JSON, icons present (CSP default-src 'self')
const manifestPath = join(dist, 'manifest.webmanifest');
if (!existsSync(manifestPath)) fail('missing dist/manifest.webmanifest');
else {
  try {
    const m = JSON.parse(readFileSync(manifestPath, 'utf8'));
    if (m.start_url !== '/' || m.display !== 'standalone') fail('manifest: start_url "/" and display "standalone" expected');
    for (const icon of m.icons || []) {
      if (!icon.src.startsWith('/')) fail(`manifest: icon ${icon.src} must be same-origin`);
      else if (!existsSync(join(dist, icon.src))) fail(`manifest: icon file missing ${icon.src}`);
    }
    if (!(m.icons || []).some(i => i.sizes === '512x512')) fail('manifest: 512x512 icon missing');
  } catch (err) {
    fail(`manifest unreadable: ${err.message}`);
  }
}

// 4. vercel.json headers
try {
  const vercel = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8'));
  const headers = (vercel.headers || []).flatMap((h) => h.headers || []);
  const get = (k) => (headers.find((h) => h.key.toLowerCase() === k.toLowerCase()) || {}).value || '';
  const csp = get('Content-Security-Policy');
  if (!/script-src 'self'(;|$)/.test(csp)) fail("vercel.json: CSP script-src must be exactly 'self'");
  if (!/frame-ancestors 'none'/.test(csp)) fail('vercel.json: CSP missing frame-ancestors');
  if (get('X-Frame-Options') !== 'DENY') fail('vercel.json: X-Frame-Options must be DENY');
  if (get('X-Content-Type-Options') !== 'nosniff') fail('vercel.json: X-Content-Type-Options must be nosniff');
  if (vercel.outputDirectory !== 'dist') fail('vercel.json: outputDirectory must be dist');
} catch (err) {
  fail(`vercel.json unreadable: ${err.message}`);
}

if (failures.length) {
  console.error(`dist smoke test FAILED (${failures.length}):`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(`dist smoke test passed: ${PAGES.length} pages, ${files.length} files checked.`);
