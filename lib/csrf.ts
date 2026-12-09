/**
 * CSRF Protection for API Routes
 *
 * Implements the Double Submit Cookie pattern:
 * 1. Server generates a random CSRF token
 * 2. Token is sent in both a cookie AND must be included in request headers
 * 3. Server verifies both values match
 *
 * This prevents CSRF because:
 * - Attackers can't read the cookie value (same-origin policy)
 * - Attackers can't set custom headers on cross-origin requests
 */

import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'

// CSRF token settings
const CSRF_COOKIE_NAME = 'csrf-token'
const CSRF_HEADER_NAME = 'x-csrf-token'
const CSRF_TOKEN_LENGTH = 32 // bytes

/**
 * Generate a cryptographically secure CSRF token
 */
export function generateCsrfToken(): string {
  return crypto.randomBytes(CSRF_TOKEN_LENGTH).toString('hex')
}

/**
 * Set CSRF cookie on response
 * Call this when user authenticates
 */
export function setCsrfCookie(response: NextResponse, token?: string): string {
  const csrfToken = token || generateCsrfToken()

  response.cookies.set(CSRF_COOKIE_NAME, csrfToken, {
    httpOnly: false, // Must be readable by JavaScript to send in header
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/',
    maxAge: 60 * 60 // 1 hour, aligned with Firebase auth token expiry
  })

  return csrfToken
}

/**
 * Get CSRF token from request (both cookie and header)
 */
export function getCsrfTokens(request: NextRequest): {
  cookieToken: string | undefined
  headerToken: string | undefined
} {
  const cookieToken = request.cookies.get(CSRF_COOKIE_NAME)?.value
  const headerToken = request.headers.get(CSRF_HEADER_NAME) || undefined

  return { cookieToken, headerToken }
}

/**
 * Verify CSRF token - checks that cookie and header match
 * Uses timing-safe comparison to prevent timing attacks
 */
export function verifyCsrfToken(request: NextRequest): {
  valid: boolean
  error?: string
} {
  const { cookieToken, headerToken } = getCsrfTokens(request)

  // Both must be present
  if (!cookieToken) {
    return { valid: false, error: 'CSRF cookie missing' }
  }

  if (!headerToken) {
    return { valid: false, error: 'CSRF header missing' }
  }

  // Token must be reasonable length
  if (cookieToken.length !== CSRF_TOKEN_LENGTH * 2) { // hex is 2 chars per byte
    return { valid: false, error: 'Invalid CSRF cookie format' }
  }

  if (headerToken.length !== CSRF_TOKEN_LENGTH * 2) {
    return { valid: false, error: 'Invalid CSRF header format' }
  }

  // Timing-safe comparison
  const cookieBuffer = Buffer.from(cookieToken, 'hex')
  const headerBuffer = Buffer.from(headerToken, 'hex')

  if (cookieBuffer.length !== headerBuffer.length) {
    return { valid: false, error: 'CSRF token mismatch' }
  }

  try {
    if (!crypto.timingSafeEqual(cookieBuffer, headerBuffer)) {
      return { valid: false, error: 'CSRF token mismatch' }
    }
  } catch {
    return { valid: false, error: 'CSRF validation failed' }
  }

  return { valid: true }
}

/**
 * Middleware helper to require CSRF token on state-changing requests
 * Returns NextResponse if CSRF check fails, null if successful
 */
export function requireCsrf(request: NextRequest): NextResponse | null {
  // Only check CSRF on state-changing methods
  const method = request.method.toUpperCase()
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    return null // GET/HEAD/OPTIONS don't need CSRF
  }

  const result = verifyCsrfToken(request)

  if (!result.valid) {
    console.warn(`CSRF validation failed: ${result.error}`, {
      path: request.nextUrl.pathname,
      method: request.method
    })

    return NextResponse.json(
      {
        error: 'CSRF validation failed',
        message: 'Please refresh the page and try again'
      },
      { status: 403 }
    )
  }

  return null
}

/**
 * API endpoint handler to get a fresh CSRF token
 * Call this from client-side on page load
 */
export function handleCsrfTokenRequest(): NextResponse {
  const token = generateCsrfToken()
  const response = NextResponse.json({ csrfToken: token })
  setCsrfCookie(response, token)
  return response
}
