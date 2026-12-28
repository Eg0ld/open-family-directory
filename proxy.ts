/**
 * Response headers for every page and API route. That is ALL this file does.
 *
 * It does not authenticate anyone. Every page (`/`, `/map`, `/admin/...`:
 * one address per screen, lib/screens.ts) is the same shell for everybody
 * and decides in the browser whether to show the sign-in form or the
 * directory; every piece of family data comes from an API route,
 * and each API route checks the caller itself (lib/api-auth.ts verifyAuth:
 * ID token, family membership, session limits, revocation). This file used
 * to read a `firebase-auth-token` cookie and redirect when it "failed", but
 * that cookie only ever held the word "authenticated", which the check
 * rejected, so the redirect fired for everyone and protected nothing. A new
 * page carries no data of its own: protect its DATA in the API routes, as now.
 *
 * Pages:  a per-request nonce and the Content-Security-Policy built from it
 *         (lib/csp.ts), plus no-store and the usual hardening headers.
 * /api/*: `Cache-Control: no-store` on every response, errors included, so
 *         no browser or proxy keeps a copy of family data; and a CSP that
 *         allows nothing.
 *
 * Static files (/_next/static, images, fonts) are not matched: they carry no
 * personal data, are cached for ever by design, and get nosniff and the
 * other static headers from next.config.ts.
 */

import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import { API_CSP, makeNonce, pageCsp } from './lib/csp'
import { isSwitchedOffScreen } from './lib/screens'
import { emulatorOrigins, usesEmulators } from './lib/firebase/emulators'

// Where a switched-off module's screen is sent: a path with no route, so Next
// renders its own 404 page with a 404 status (lib/screens.ts isSwitchedOffScreen).
const MODULE_OFF_PATH = '/_module-off'

const NO_STORE = 'no-store, no-cache, must-revalidate, proxy-revalidate'

function hardeningHeaders(response: NextResponse) {
  response.headers.set('X-Content-Type-Options', 'nosniff')
  response.headers.set('X-Frame-Options', 'DENY')
  response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin')
  response.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')
}

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl

  if (pathname.startsWith('/api/')) {
    const response = NextResponse.next()
    response.headers.set('Cache-Control', NO_STORE)
    response.headers.set('Content-Security-Policy', API_CSP)
    hardeningHeaders(response)
    return response
  }

  // A page. The policy goes on the REQUEST too: Next.js reads the nonce from
  // there while rendering and puts it on every script tag.
  // The auth domain is read by its full name so the build inlines it
  // (next.config.ts env), as it does in the browser bundle: the frame the
  // policy allows is the one the shipped sign-in code opens.
  const nonce = makeNonce()
  const csp = pageCsp({
    nonce,
    dev: process.env.NODE_ENV === 'development',
    authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
    emulators: usesEmulators() ? emulatorOrigins() : [],
  })

  const requestHeaders = new Headers(request.headers)
  requestHeaders.set('x-nonce', nonce)
  requestHeaders.set('Content-Security-Policy', csp)

  // A screen of a module that is off for this deployment (family.config.ts)
  // is a 404 from here, before any layout renders and fixes the status at 200.
  const response = isSwitchedOffScreen(pathname)
    ? NextResponse.rewrite(new URL(MODULE_OFF_PATH, request.url), { request: { headers: requestHeaders } })
    : NextResponse.next({ request: { headers: requestHeaders } })
  response.headers.set('Content-Security-Policy', csp)
  response.headers.set('Cache-Control', NO_STORE)
  response.headers.set('Pragma', 'no-cache')
  response.headers.set('Expires', '0')
  hardeningHeaders(response)
  return response
}

export const config = {
  matcher: [
    /*
     * Everything except Next's static output and files with a static
     * extension. /api/* IS matched (it needs no-store).
     */
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|woff|woff2|ttf|otf|css|js|map)$).*)',
  ],
}
