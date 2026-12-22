/**
 * CSRF Token API Endpoint
 *
 * GET /api/csrf - Get a fresh CSRF token
 *
 * The client should call this on page load and store the token,
 * then include it in the X-CSRF-Token header for all POST/PUT/DELETE requests.
 */

import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/api-auth'
import { applyRateLimit } from '@/lib/upstash-rate-limit'
import { handleCsrfTokenRequest } from '@/lib/csrf'

export async function GET(request: NextRequest) {
  // Apply rate limiting
  const { response: rateLimitResponse } = await applyRateLimit(request, 'standard')
  if (rateLimitResponse) return rateLimitResponse

  // Require authentication to get CSRF token
  const authError = await requireAuth(request)

  if (authError) {
    return authError
  }

  return handleCsrfTokenRequest()
}
