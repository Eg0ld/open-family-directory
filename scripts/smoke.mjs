#!/usr/bin/env node
/**
 * Smoke test (B129): start the BUILT app and request its main pages.
 *
 *   npm run build && node scripts/smoke.mjs
 *
 * Levi answered 500 on every page from 2026-10-24 to 10-27 (a Firebase major
 * broke the server render) and nothing noticed for three and a half days:
 * type checks and unit tests never render a page. This does. It starts the
 * production build, then every address in CHECKS answers the status it
 * should (a page with HTML that is not an error page, a redirect to the right
 * place, an API refusing a caller with no credentials), and the server prints
 * no error while it happens. Exit 0 only if every check passed.
 *
 * Needs no secrets and no account: signed out is what it checks.
 * Options (env): SMOKE_PORT (default 3123), SMOKE_READY_TIMEOUT_MS (60000).
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const PORT = Number(process.env.SMOKE_PORT || 3123)
const BASE = `http://127.0.0.1:${PORT}`
const READY_TIMEOUT_MS = Number(process.env.SMOKE_READY_TIMEOUT_MS || 60000)

const BUILT = '.next/BUILD_ID'
const START = [join(ROOT, 'node_modules', '.bin', 'next'), ['start', '-p', String(PORT), '-H', '127.0.0.1']]
const START_ENV = {}

// The addresses, and what each must answer signed out.
const CHECKS = [
  { path: '/', status: 200, page: true, why: 'the sign-in page, rendered on the server' },
  { path: '/admin', status: [307, 308], redirect: '/', why: 'signed out: sent to sign in (proxy.ts)' },
  { path: '/api/family', status: 401, why: 'no token: the route loads and refuses' },
]

// What the server log must not contain: Next prints "⨯" before a render error;
// the rest are the usual ways a crash reads.
const SERVER_ERROR = /⨯|\bError:|Unhandled|uncaught|FATAL/i
// What a page must not show. Matched against the HTML without its <script>
// payloads: Next carries its 404 template, unrendered, in every page's RSC data.
const ERROR_PAGE = /Internal Server Error|Application error|This page could not be found/
const visible = (html) => html.replace(/<script\b[\s\S]*?<\/script>/gi, '')

if (!existsSync(join(ROOT, BUILT))) {
  console.error(`smoke: no build found (${BUILT}). Build first.`)
  process.exit(2)
}

let log = ''
let exited = false
const server = spawn(START[0], START[1], {
  cwd: ROOT,
  env: { ...process.env, NODE_ENV: 'production', PORT: String(PORT), ...START_ENV },
  stdio: ['ignore', 'pipe', 'pipe'],
})
server.stdout.on('data', (d) => { log += d })
server.stderr.on('data', (d) => { log += d })
server.on('exit', () => { exited = true })

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
}

async function waitForReady() {
  const deadline = Date.now() + READY_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (exited) throw new Error('the server exited before it was ready')
    try {
      await fetch(`${BASE}/`, { redirect: 'manual', signal: AbortSignal.timeout(5000) })
      return
    } catch {
      await new Promise((r) => setTimeout(r, 500))
    }
  }
  throw new Error(`the server was not ready after ${READY_TIMEOUT_MS} ms`)
}

async function main() {
  await waitForReady()
  for (const c of CHECKS) {
    const method = c.method ?? 'GET'
    const res = await fetch(`${BASE}${c.path}`, { method, redirect: 'manual', headers: c.headers ?? {} })
    const body = await res.text()
    const problems = []
    const want = Array.isArray(c.status) ? c.status : [c.status]
    if (!want.includes(res.status)) problems.push(`status ${res.status}, wanted ${want.join(' or ')}`)
    if (c.page) {
      if (!(res.headers.get('content-type') || '').includes('text/html')) problems.push(`content-type ${res.headers.get('content-type')}`)
      if (ERROR_PAGE.test(visible(body))) problems.push(`error page: ${visible(body).match(ERROR_PAGE)[0]}`)
      if (c.contains && !body.includes(c.contains)) problems.push(`no "${c.contains}" in the page`)
    }
    if (c.redirect) {
      const location = res.headers.get('location') || ''
      const target = location ? new URL(location, BASE) : null
      if (target?.pathname !== c.redirect) problems.push(`redirects to ${location || '(nowhere)'}, wanted ${c.redirect}`)
    }
    check(`${method} ${c.path}${c.why ? ` (${c.why})` : ''}`, problems.length === 0, problems.join('; ') || String(res.status))
  }
  // A moment for the server to print anything the requests caused.
  await new Promise((r) => setTimeout(r, 1000))
  const errorLines = log.split('\n').filter((line) => SERVER_ERROR.test(line))
  check('server log has no errors', errorLines.length === 0, errorLines.slice(0, 5).join(' | '))
}

let code = 0
try {
  await main()
} catch (error) {
  check('smoke run', false, error instanceof Error ? error.message : String(error))
} finally {
  if (!exited) {
    const gone = new Promise((r) => server.once('exit', r))
    server.kill('SIGTERM')
    await Promise.race([gone, new Promise((r) => setTimeout(r, 5000))])
  }
  const failed = results.filter((r) => !r.ok)
  code = failed.length === 0 ? 0 : 1
  console.log(`\nsmoke: ${results.length - failed.length}/${results.length} checks passed`)
  if (failed.length) {
    console.log('--- server log ---')
    console.log(log.trim())
  }
}
process.exit(code)
