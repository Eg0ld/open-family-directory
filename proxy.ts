/**
 * Next.js Middleware for Server-Side Route Protection
 *
 * This middleware enforces authentication on all routes except:
 * - /api/* (API routes handle their own auth)
 * - Static files
 *
 * The homepage (/) shows login if not authenticated, so it's effectively protected.
 * This middleware adds an extra layer of security to prevent SSR of protected content.
 */

import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'

// Edge-runtime middleware: avoid importing firebase-admin (Node-only) or
// any module that does. Anything tenant-related used here is inlined below.
const DEPLOYMENT_MODE = process.env.NEXT_PUBLIC_DEPLOYMENT_MODE || 'self-host'
const TENANT_HEADER = 'x-family-id'

function resolveTenantFromHost(host: string | null | undefined): string | null {
  if (!host) return null
  const hostname = host.split(':')[0].toLowerCase()
  if (hostname === 'localhost' || hostname === '127.0.0.1') {
    return process.env.DEV_FAMILY_ID || null
  }
  const parts = hostname.split('.')
  if (parts.length < 3) return null
  const sub = parts[0]
  if (sub === 'www' || sub === 'api') return null
  return sub
}

/**
 * Lightweight JWT validation for middleware (Edge runtime compatible)
 * This doesn't verify the signature (that requires Firebase Admin SDK),
 * but checks structure and expiration to catch most invalid tokens quickly.
 * Full validation happens in API routes.
 */
function isTokenStructureValid(token: string): boolean {
  try {
    // Check basic structure - JWT has 3 parts separated by dots
    const parts = token.split('.')
    if (parts.length !== 3) {
      return false
    }

    // Check minimum token length (Firebase tokens are typically 800+ chars)
    if (token.length < 100) {
      return false
    }

    // Decode payload (middle part) to check expiration
    // Note: We can't verify the signature in Edge runtime, but we can check expiration
    const payloadBase64 = parts[1]
    const payloadJson = atob(payloadBase64.replace(/-/g, '+').replace(/_/g, '/'))
    const payload = JSON.parse(payloadJson)

    // Check if token is expired
    const now = Math.floor(Date.now() / 1000)
    if (payload.exp && payload.exp < now) {
      // Token is expired
      return false
    }

    // Check if token was issued in the future (clock skew protection)
    // Allow 5 minutes of clock skew
    if (payload.iat && payload.iat > now + 300) {
      return false
    }

    // Check for required Firebase claims
    if (!payload.user_id && !payload.uid && !payload.sub) {
      return false
    }

    return true
  } catch {
    // Any error in parsing means invalid token
    return false
  }
}

// Routes that DON'T require authentication
const PUBLIC_ROUTES = [
  '/api/', // API routes handle their own auth
]

// Check if the path is a public route
function isPublicRoute(pathname: string): boolean {
  return PUBLIC_ROUTES.some(route => pathname.startsWith(route))
}

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl

  // Skip middleware for static files and Next.js internals
  if (
    pathname.startsWith('/_next') ||
    pathname.includes('.') || // Static files like .ico, .png, etc.
    pathname === '/favicon.ico' ||
    pathname === '/robots.txt' ||
    pathname === '/sitemap.xml' ||
    pathname === '/manifest.json'
  ) {
    return NextResponse.next()
  }

  // In managed mode, every downstream request carries the resolved family id
  // in a request header so route handlers can scope Firestore to that tenant's
  // named database. Build the rewritten Headers once and reuse below.
  const requestHeaders = new Headers(request.headers)
  let tenantOk = true
  if (DEPLOYMENT_MODE === 'managed') {
    const host = request.headers.get('host')
    const familyId = resolveTenantFromHost(host)
    if (familyId) {
      requestHeaders.set(TENANT_HEADER, familyId)
    } else {
      tenantOk = false
    }
  }

  // Allow public routes (APIs handle their own auth) — but still propagate
  // the tenant header so they can read it.
  if (isPublicRoute(pathname)) {
    return NextResponse.next({ request: { headers: requestHeaders } })
  }

  // Block unresolved tenants in managed mode (after the static/api short-circuits
  // above) before any authenticated app rendering.
  if (DEPLOYMENT_MODE === 'managed' && !tenantOk) {
    return new NextResponse('No tenant matched this hostname.', { status: 404 })
  }

  // Check for authentication cookie
  // The AuthContext sets this cookie when user authenticates via Firebase
  const authCookie = request.cookies.get('firebase-auth-token') ||
                     request.cookies.get('__session')

  // Check for authorization header (for programmatic access)
  const authHeader = request.headers.get('Authorization')

  // Get the actual token value
  const token = authCookie?.value || (authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null)

  // Validate token structure and expiration (lightweight check without Firebase Admin)
  // Full validation happens in API routes
  const isAuthenticated = token ? isTokenStructureValid(token) : false

  // For the homepage, we allow access but the page itself handles showing login/content
  // For all other routes, we enforce authentication
  if (pathname === '/') {
    // Homepage handles its own auth UI - allow through but add security headers
    const response = NextResponse.next({ request: { headers: requestHeaders } })
    addSecurityHeaders(response)
    return response
  }

  // All other routes require authentication
  if (!isAuthenticated) {
    // Redirect to homepage (which shows login form)
    const homeUrl = new URL('/', request.url)
    return NextResponse.redirect(homeUrl)
  }

  // User is authenticated - add security headers and continue
  const response = NextResponse.next({ request: { headers: requestHeaders } })
  addSecurityHeaders(response)
  return response
}

function addSecurityHeaders(response: NextResponse) {
  // Security headers
  response.headers.set('X-Content-Type-Options', 'nosniff')
  response.headers.set('X-Frame-Options', 'DENY')
  response.headers.set('X-XSS-Protection', '1; mode=block')
  response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin')
  response.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')

  // Content Security Policy - allows Firebase
  const csp = [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' https://apis.google.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: blob: https://*.googleapis.com https://*.googleusercontent.com",
    "connect-src 'self' https://*.googleapis.com https://*.google.com https://*.firebaseio.com wss://*.firebaseio.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com",
    "frame-src 'self' https://*.firebaseapp.com",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ')
  response.headers.set('Content-Security-Policy', csp)

  // Prevent caching of protected pages
  response.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate')
  response.headers.set('Pragma', 'no-cache')
  response.headers.set('Expires', '0')
}

// Configure which routes the middleware runs on
export const config = {
  matcher: [
    /*
     * Match all request paths except:
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico (favicon file)
     * - public folder files with extensions
     */
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|woff|woff2|ttf|otf|css|js|map)$).*)',
  ],
}
