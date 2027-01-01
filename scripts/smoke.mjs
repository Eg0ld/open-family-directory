#!/usr/bin/env node
/**
 * Smoke test: start the BUILT app and load every page.
 *
 *   npm run build && npm run smoke
 *
 * A Firebase major can break the server render so that every page answers
 * 500 while typecheck and the unit tests stay green: they never render a
 * page. This does. It runs `next start` on the
 * `.next` build, then:
 *
 *   - every screen address of an enabled module (lib/screens.ts
 *     enabledScreenPaths) answers 200 with an
 *     HTML page that carries the shell and that screen's own <title>, and its
 *     client-navigation (RSC) request answers 200 too;
 *   - /admin and /admin/tools redirect to their first tab;
 *   - an unknown address answers 404;
 *   - `/api/family` without a token answers 401 JSON (the API routes load and
 *     their auth check runs; a broken server import would be a 500);
 *   - `/_next/image` answers 404 (the optimizer is off, next.config.ts);
 *   - the page CSP's frame-src allows the Firebase auth host that `/`'s own
 *     JavaScript was built with (the `authDomain` in the served chunks), and
 *     no wildcard: Google sign-in opens a hidden frame on exactly that host
 *     (lib/csp.ts);
 *   - the server printed no error while doing it.
 *
 * Then it starts the build again with a fake Upstash that fails every command
 * (as a database over its monthly quota does) and checks the API still
 * answers: `/` 200, `/api/family` 401 (the standard tier lets the request
 * through) and POST `/api/auth/check-whitelist` 503 (the auth tier refuses),
 * never a 500 (lib/rate-limit-core.ts).
 *
 * Signed out, as here, every page renders the loading shell on the server
 * and decides in the browser what to show, so this needs no account and no
 * secrets. It does need NEXT_PUBLIC_FIREBASE_* at BUILD time (next.config.ts
 * inlines them; the Firebase SDK refuses to start without them); CI passes
 * placeholders. Exit code 0 only if every check passed.
 *
 * Options (env): SMOKE_PORT (default 3123), SMOKE_READY_TIMEOUT_MS (60000).
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ADMIN_TABS, DATA_TOOLS, SCREEN_PATHS, SECTION_REDIRECTS, enabledScreenPaths } from '../lib/screens.ts';
import { familyConfig } from '../family.config.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.SMOKE_PORT || 3123);
const BASE = `http://127.0.0.1:${PORT}`;
const READY_TIMEOUT_MS = Number(process.env.SMOKE_READY_TIMEOUT_MS || 60000);
// The site name the build was made with: family.config.ts reads the same
// NEXT_PUBLIC_SITE_NAME here as at build time ('Family Directory' when unset, as in CI).
const SITE_TITLE = familyConfig.siteName;
// Screens of modules switched off for this deployment must be 404s.
const ENABLED_PATHS = enabledScreenPaths();
const DISABLED_PATHS = SCREEN_PATHS.filter((p) => !ENABLED_PATHS.includes(p));

// What the server log must not contain. Next prints "⨯" before a render
// error; the rest are the usual ways a crash reads.
const SERVER_ERROR = /⨯|\bError:|Unhandled|uncaught|ECONNREFUSED|FATAL/i;
// What a page must not show: Next's error pages. Matched against the HTML
// with its <script> payloads removed, because every page carries Next's 404
// template in its RSC payload, unrendered.
const ERROR_PAGE = /Internal Server Error|Application error|This page could not be found/;
// Repeated until nothing changes, so a block that removing another one joins up is removed too; the end tag
// may carry spaces or junk before its '>'.
const visible = (html) => {
  let previous;
  do {
    previous = html;
    html = html.replace(/<script\b[\s\S]*?<\/script\b[^>]*>/gi, '');
  } while (html !== previous);
  return html;
};

if (!existsSync(join(ROOT, '.next', 'BUILD_ID'))) {
  console.error('smoke: no build found (.next/BUILD_ID). Run `npm run build` first.');
  process.exit(2);
}

const expectedTitle = new Map([
  ['/', SITE_TITLE],
  ['/map', `Family Map · ${SITE_TITLE}`],
  ...ADMIN_TABS.filter((t) => t.key !== 'tools').map((t) => [t.path, `${t.label} · ${SITE_TITLE}`]),
  ...DATA_TOOLS.map((t) => [t.path, `${t.label} · ${SITE_TITLE}`]),
]);

const htmlEscape = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// One `next start` at a time. Upstash settings from the caller's shell are
// dropped, so the first run is the build as CI sees it (no Upstash).
let log = '';
let exited = false;
let server = null;
function startServer(extraEnv = {}) {
  const env = { ...process.env, NODE_ENV: 'production' };
  for (const key of ['KV_REST_API_URL', 'KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN']) {
    delete env[key];
  }
  Object.assign(env, extraEnv);
  log = '';
  exited = false;
  server = spawn(join(ROOT, 'node_modules', '.bin', 'next'), ['start', '-p', String(PORT), '-H', '127.0.0.1'], {
    cwd: ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });
  server.on('exit', () => { exited = true; });
}
async function stopServer() {
  if (!server || exited) return;
  const gone = new Promise((r) => server.once('exit', r));
  server.kill('SIGTERM');
  await Promise.race([gone, new Promise((r) => setTimeout(r, 5000))]);
}
startServer();

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

async function waitForReady() {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (exited) throw new Error('next start exited before it was ready');
    try {
      await fetch(`${BASE}/`, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  throw new Error(`next start not ready after ${READY_TIMEOUT_MS} ms`);
}

async function main() {
  await waitForReady();

  for (const path of DISABLED_PATHS) {
    const res = await fetch(`${BASE}${path}`, { redirect: 'manual' });
    await res.text();
    check(`GET ${path} (module off)`, res.status === 404, `status ${res.status}`);
  }

  for (const path of ENABLED_PATHS) {
    const res = await fetch(`${BASE}${path}`, { redirect: 'manual' });
    const body = await res.text();
    const title = expectedTitle.get(path);
    const problems = [];
    if (res.status !== 200) problems.push(`status ${res.status}`);
    if (!(res.headers.get('content-type') || '').includes('text/html')) problems.push(`content-type ${res.headers.get('content-type')}`);
    if (ERROR_PAGE.test(visible(body))) problems.push(`error page: ${visible(body).match(ERROR_PAGE)[0]}`);
    if (!visible(body).includes('Loading...')) problems.push('no app shell (the "Loading..." screen) in the HTML');
    if (title && !body.includes(`<title>${htmlEscape(title)}</title>`)) problems.push(`title is not "${title}"`);
    if (!res.headers.get('content-security-policy')?.includes('nonce-')) problems.push('no nonce CSP header');
    check(`GET ${path}`, problems.length === 0, problems.join('; ') || `200, "${title}"`);

    // What a client-side navigation (a <Link> or router.push) asks for. Next
    // first redirects a bare RSC request to the same address with ?_rsc.
    const rsc = await fetch(`${BASE}${path}`, { headers: { RSC: '1' } });
    const rscBody = await rsc.text();
    check(
      `GET ${path} (RSC, client navigation)`,
      rsc.status === 200 && (rsc.headers.get('content-type') || '').includes('text/x-component') && rscBody.length > 0,
      `${rsc.status} ${rsc.headers.get('content-type')}`,
    );
  }

  for (const [from, to] of Object.entries(SECTION_REDIRECTS)) {
    const res = await fetch(`${BASE}${from}`, { redirect: 'manual' });
    await res.arrayBuffer();
    const location = res.headers.get('location') || '';
    const target = location ? new URL(location, BASE) : null;
    check(
      `GET ${from} redirects to ${to}`,
      [301, 302, 303, 307, 308].includes(res.status) && target?.origin === new URL(BASE).origin && target?.pathname === to,
      `${res.status} -> ${location || '(no location)'}`,
    );
  }

  for (const path of ['/no-such-screen', '/admin/no-such-tab', '/admin/tools/no-such-tool']) {
    const res = await fetch(`${BASE}${path}`, { redirect: 'manual' });
    await res.arrayBuffer();
    check(`GET ${path} is a 404`, res.status === 404, String(res.status));
  }

  await checkAuthFrame();

  await checkFamilyNeedsToken('');

  const image = `${BASE}/_next/image?url=${encodeURIComponent('https://storage.googleapis.com/some-bucket/x.png')}&w=64&q=75`;
  const imageRes = await fetch(image, { redirect: 'manual' });
  await imageRes.arrayBuffer();
  check('GET /_next/image is a 404 (the optimizer is off)', imageRes.status === 404, String(imageRes.status));

  // Give the server a moment to print anything the requests caused.
  await new Promise((r) => setTimeout(r, 1000));
  checkLog('');

  await upstashDown();
}

// The sign-in frame. The CSP comes from proxy.ts and the authDomain from the
// browser bundle; both are inlined from NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN at
// build time, and this checks they agree. Every /_next/static chunk the HTML
// names is read (script tags and the RSC payload), and the Firebase config
// in them must carry exactly one authDomain.
async function checkAuthFrame() {
  const res = await fetch(`${BASE}/`);
  const html = await res.text();
  const csp = res.headers.get('content-security-policy') || '';
  const frameSrc = csp
    .split(';')
    .map((d) => d.trim().split(/\s+/))
    .find(([name]) => name === 'frame-src')
    ?.slice(1) ?? [];

  const chunks = new Set(html.match(/\/_next\/static\/[A-Za-z0-9._~\/-]+\.js/g) ?? []);
  const domains = new Set();
  for (const chunk of chunks) {
    const js = await (await fetch(`${BASE}${chunk}`)).text();
    for (const m of js.matchAll(/\bauthDomain:\s*(["'])([^"'\\]*)\1/g)) domains.add(m[2]);
  }
  const [domain] = domains;
  const expected = domain ? `https://${domain.trim().toLowerCase()}` : '';
  const problems = [];
  if (domains.size !== 1) {
    problems.push(`${domains.size} authDomain values in ${chunks.size} chunks${domains.size ? `: ${[...domains].join(', ')}` : ''}`);
  } else if (!frameSrc.includes(expected)) {
    problems.push(`frame-src does not allow ${expected}`);
  }
  if (frameSrc.some((source) => source.includes('*'))) problems.push('frame-src has a wildcard');
  if (!frameSrc.some((source) => source === 'https://accounts.google.com')) {
    problems.push('frame-src does not allow https://accounts.google.com');
  }
  check(
    'CSP frame-src allows the auth host the browser bundle was built with',
    problems.length === 0,
    problems.length ? `${problems.join('; ')} (frame-src ${frameSrc.join(' ') || 'missing'})` : `frame-src ${frameSrc.join(' ')}`,
  );
}

async function checkFamilyNeedsToken(prefix) {
  const res = await fetch(`${BASE}/api/family`, { redirect: 'manual' });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* reported below */ }
  check(
    `${prefix}GET /api/family without a token is a 401`,
    res.status === 401 && json?.success === false && typeof json?.error === 'string',
    `${res.status} ${text.slice(0, 120)}`,
  );
}

function checkLog(prefix) {
  const errorLines = log.split('\n').filter((line) => SERVER_ERROR.test(line));
  check(`${prefix}server log has no errors`, errorLines.length === 0, errorLines.slice(0, 5).join(' | '));
}

// The app again, with Upstash answering every command the way a database over
// its quota does. The API must degrade (401/503), not fall over (500).
async function upstashDown() {
  const prefix = 'Upstash failing: ';
  let calls = 0;
  const upstash = createServer((req, res) => {
    calls++;
    req.resume();
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'ERR max requests limit exceeded. Limit: 500000, Usage: 500000' }));
  });
  await new Promise((resolve) => upstash.listen(0, '127.0.0.1', resolve));
  try {
    await stopServer();
    startServer({
      UPSTASH_REDIS_REST_URL: `http://127.0.0.1:${upstash.address().port}`,
      UPSTASH_REDIS_REST_TOKEN: 'smoke-test-placeholder',
    });
    await waitForReady();

    const home = await fetch(`${BASE}/`, { redirect: 'manual' });
    const body = await home.text();
    check(`${prefix}GET / is the app shell`, home.status === 200 && visible(body).includes('Loading...'), String(home.status));

    await checkFamilyNeedsToken(prefix);

    const res = await fetch(`${BASE}/api/auth/check-whitelist`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
      redirect: 'manual',
    });
    const text = await res.text();
    check(`${prefix}POST /api/auth/check-whitelist is a 503 (auth tier)`, res.status === 503, `${res.status} ${text.slice(0, 120)}`);
    check(`${prefix}the fake Upstash was actually called`, calls > 0, `${calls} calls`);

    await new Promise((r) => setTimeout(r, 1000));
    checkLog(prefix);
  } finally {
    upstash.close();
  }
}

let code = 0;
try {
  await main();
} catch (error) {
  check('smoke run', false, error instanceof Error ? error.message : String(error));
} finally {
  await stopServer();
  const failed = results.filter((r) => !r.ok);
  code = failed.length === 0 ? 0 : 1;
  console.log(`\nsmoke: ${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) {
    console.log('--- server log ---');
    console.log(log.trim());
  }
}
process.exit(code);
