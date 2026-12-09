# Security Documentation

> **Last Updated:** December 2024
> **Security Model:** Firebase Auth + CSRF + Redis Rate Limiting

This document explains how security works in the Open Family Directory application. It's intended for developers and security auditors.

---

## Table of Contents

1. [Architecture Overview](#architecture-overview)
2. [Authentication](#authentication)
3. [CSRF Protection](#csrf-protection)
4. [Rate Limiting](#rate-limiting)
5. [Route Protection (Proxy)](#route-protection-proxy)
6. [API Security Patterns](#api-security-patterns)
7. [Cron Job Security](#cron-job-security)
8. [Security Headers](#security-headers)
9. [Environment Variables](#environment-variables)
10. [Security Checklist](#security-checklist)

---

## Architecture Overview

```
┌─────────────────────────────────────────────────────────────────────────┐
│                              CLIENT                                      │
│  ┌─────────────┐    ┌─────────────┐    ┌─────────────┐                 │
│  │ Firebase JS │    │ CSRF Token  │    │   Cookies   │                 │
│  │    Auth     │    │  (Header)   │    │ (Session)   │                 │
│  └──────┬──────┘    └──────┬──────┘    └──────┬──────┘                 │
└─────────┼──────────────────┼──────────────────┼─────────────────────────┘
          │                  │                  │
          ▼                  ▼                  ▼
┌─────────────────────────────────────────────────────────────────────────┐
│                         NEXT.JS SERVER                                   │
│                                                                          │
│  ┌──────────────────────────────────────────────────────────────────┐  │
│  │                      PROXY (proxy.ts)                             │  │
│  │  • Checks authentication cookies                                  │  │
│  │  • Redirects unauthenticated users to /login                      │  │
│  │  • Adds security headers to all responses                         │  │
│  └──────────────────────────────────────────────────────────────────┘  │
│                                │                                         │
│                                ▼                                         │
│  ┌──────────────────────────────────────────────────────────────────┐  │
│  │                      API ROUTES                                    │  │
│  │  ┌─────────────┐  ┌─────────────┐  ┌─────────────┐               │  │
│  │  │ Rate Limit  │→ │ Auth Check  │→ │ CSRF Check  │→ Handler      │  │
│  │  │  (Redis)    │  │ (Firebase)  │  │ (POST only) │               │  │
│  │  └─────────────┘  └─────────────┘  └─────────────┘               │  │
│  └──────────────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────────────┘
                                 │
          ┌──────────────────────┼──────────────────────┐
          ▼                      ▼                      ▼
   ┌─────────────┐       ┌─────────────┐       ┌─────────────┐
   │  Firebase   │       │   Upstash   │       │  Firestore  │
   │    Auth     │       │    Redis    │       │  Database   │
   └─────────────┘       └─────────────┘       └─────────────┘
```

---

## Authentication

### Authentication Flow

1. **User visits the app** - Proxy checks for auth cookie
2. **If no cookie** - Redirects to `/login`
3. **User authenticates** via Firebase (Google OAuth)
4. **Firebase returns JWT** - Stored in cookie
5. **Subsequent requests** - Cookie sent automatically, verified server-side

### Server-Side Token Verification

```typescript
// lib/api-auth.ts
export async function verifyAuth(request: NextRequest) {
  const token = getTokenFromRequest(request)

  if (!token) {
    return { authenticated: false, error: 'No token' }
  }

  try {
    const decodedToken = await adminAuth.verifyIdToken(token)
    return {
      authenticated: true,
      userId: decodedToken.uid,
      email: decodedToken.email
    }
  } catch {
    return { authenticated: false, error: 'Invalid token' }
  }
}
```

### Directory Access and Admin Role

A valid Firebase token is not enough on its own: anyone can create an account
in the project. `verifyAuth` (`lib/api-auth.ts`) asks `assertTenantMembership`
(`lib/tenant.ts`) for the caller's role, and answers 403 when there is none.

- **Self-host:** the caller needs a `users` record whose `authUid` is their uid
  (written by `/api/auth/link-account`), or else a record whose `email`,
  `email2` or `email3` is the token's address **and** the token says that
  address is verified. The role, `admin` included, comes from that record
  only, so removing or demoting a member takes effect at their next request.
- **Managed:** the caller needs the tenant's claim in their token or a `users`
  record linked to their uid in that tenant's database.

`verifyAdminAuth` additionally requires the role `admin`.

---

## CSRF Protection

### The Double Submit Cookie Pattern

```
┌─────────────────────────────────────────────────────────────────┐
│  1. GET /api/csrf                                               │
│     Server generates random token                               │
│     → Sets cookie: csrf-token=abc123                           │
│     → Returns JSON: { csrfToken: "abc123" }                    │
│                                                                  │
│  2. Client stores token, includes in POST requests:             │
│     Cookie: csrf-token=abc123    (automatic)                    │
│     Header: X-CSRF-Token: abc123 (explicit)                     │
│                                                                  │
│  3. Server validates: cookie === header                         │
│     Match → Process request                                     │
│     No match → 403 Forbidden                                    │
└─────────────────────────────────────────────────────────────────┘
```

### Why It Works

- Attackers CAN trigger requests with cookies (browser sends them)
- Attackers CANNOT read cookies (same-origin policy)
- Attackers CANNOT set custom headers cross-origin
- Therefore: only legitimate requests have matching values

### Implementation

```typescript
// lib/csrf.ts
export function validateCsrfToken(request: NextRequest): boolean {
  const cookieToken = request.cookies.get('csrf-token')?.value
  const headerToken = request.headers.get('X-CSRF-Token')

  if (!cookieToken || !headerToken) return false

  // Constant-time comparison prevents timing attacks
  return crypto.timingSafeEqual(
    Buffer.from(cookieToken),
    Buffer.from(headerToken)
  )
}
```

---

## Rate Limiting

### Why Distributed Rate Limiting?

Vercel functions are serverless - each request may hit a different instance:

```
WITHOUT REDIS:                     WITH REDIS:
┌────────┐ ┌────────┐ ┌────────┐   ┌────────┐ ┌────────┐ ┌────────┐
│ Srv A  │ │ Srv B  │ │ Srv C  │   │ Srv A  │ │ Srv B  │ │ Srv C  │
│ Cnt:5  │ │ Cnt:0  │ │ Cnt:0  │   └───┬────┘ └───┬────┘ └───┬────┘
└────────┘ └────────┘ └────────┘       └──────────┼──────────┘
  Each has own counter!                           ▼
  Attacker gets 15 requests              ┌─────────────┐
                                         │    Redis    │
                                         │  Cnt: 5     │
                                         └─────────────┘
                                         Single shared counter
```

### Rate Limit Tiers

| Type | Limit | Window | Use Case |
|------|-------|--------|----------|
| `standard` | 100 | 1 min | Normal API calls |
| `auth` | 10 | 1 min | Login, password reset |
| `admin` | 30 | 1 min | Admin operations |
| `sensitive` | 5 | 1 min | Dangerous operations |

### Redis Key Structure

```
ofd:ratelimit:standard:192.168.1.1
│    │         │        │
│    │         │        └── Client IP
│    │         └── Rate limit tier
│    └── Feature namespace
└── App prefix (shared Redis with other apps)
```

### Usage Example

```typescript
export async function POST(request: NextRequest) {
  // Step 1: Rate limit check (FIRST!)
  const { response: rateLimitResponse } = await applyRateLimit(request, 'admin')
  if (rateLimitResponse) return rateLimitResponse  // 429

  // Step 2: Auth + CSRF check
  const { response } = await requireAdminWithCsrf(request)
  if (response) return response  // 401 or 403

  // Step 3: Handle request
}
```

---

## Route Protection (Proxy)

### What It Does

The proxy (`proxy.ts`) runs before every page and API route:

```typescript
export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl

  // Skip static files
  if (pathname.startsWith('/_next') || pathname.includes('.')) {
    return NextResponse.next()
  }

  // Allow public routes
  if (pathname.startsWith('/api/') || pathname === '/login') {
    return NextResponse.next()
  }

  // Check authentication
  const authCookie = request.cookies.get('firebase-auth-token')
  if (!authCookie?.value) {
    return NextResponse.redirect(new URL('/login', request.url))
  }

  // Add security headers
  const response = NextResponse.next()
  response.headers.set('X-Frame-Options', 'DENY')
  // ... more headers
  return response
}
```

### Public vs Protected Routes

| Route | Protection | Reason |
|-------|-----------|--------|
| `/login` | Public | Must be accessible to authenticate |
| `/api/*` | Self-managed | API routes handle own auth |
| `/_next/*` | Public | Static assets |
| Everything else | Protected | Requires authentication |

---

## API Security Patterns

### Pattern 1: Admin GET (Read-Only)

```typescript
export async function GET(request: NextRequest) {
  // Rate limit
  const { response: rl } = await applyRateLimit(request, 'standard')
  if (rl) return rl

  // Admin check (no CSRF for GET)
  const { response } = await requireAdmin(request)
  if (response) return response

  // Handle request
}
```

### Pattern 2: Admin POST (State-Changing)

```typescript
export async function POST(request: NextRequest) {
  // Rate limit
  const { response: rl } = await applyRateLimit(request, 'admin')
  if (rl) return rl

  // Admin + CSRF check
  const { response, auth } = await requireAdminWithCsrf(request)
  if (response) return response

  // Handle request
}
```

### Pattern 3: Sensitive Operations

```typescript
export async function DELETE(request: NextRequest) {
  // Stricter rate limit for dangerous operations
  const { response: rl } = await applyRateLimit(request, 'sensitive')
  if (rl) return rl

  const { response } = await requireAdminWithCsrf(request)
  if (response) return response

  // Handle deletion
}
```

---

## Cron Job Security

### How Cron Routes Are Protected

Cron endpoints use a shared secret instead of user authentication:

```typescript
// app/api/cron/send-birthday-emails/route.ts
export async function GET(request: NextRequest) {
  // Verify request is from Vercel Cron
  const authHeader = request.headers.get('authorization')
  const expectedAuth = `Bearer ${process.env.CRON_SECRET}`

  if (authHeader !== expectedAuth) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 })
  }

  // Process cron job
}
```

### Setting Up CRON_SECRET

1. Generate a secure random string: `openssl rand -hex 32`
2. Add to Vercel environment variables: `CRON_SECRET=<your-secret>`
3. Configure in `vercel.json`:

```json
{
  "crons": [{
    "path": "/api/cron/send-birthday-emails",
    "schedule": "0 9 1 * *"
  }]
}
```

Vercel automatically sends the `Authorization: Bearer <CRON_SECRET>` header.

---

## Security Headers

Applied by the proxy to all responses:

| Header | Value | Purpose |
|--------|-------|---------|
| `X-Content-Type-Options` | `nosniff` | Prevents MIME sniffing |
| `X-Frame-Options` | `DENY` | Prevents clickjacking |
| `X-XSS-Protection` | `1; mode=block` | Legacy XSS protection |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | Controls referrer |
| `Permissions-Policy` | `camera=(), microphone=()` | Disables APIs |

---

## Environment Variables

### Required for Security

| Variable | Purpose | Required In |
|----------|---------|-------------|
| `FIREBASE_ADMIN_PRIVATE_KEY` | Token verification | Vercel + Local |
| `UPSTASH_REDIS_REST_URL` | Rate limiting | Vercel + Local |
| `UPSTASH_REDIS_REST_TOKEN` | Rate limiting | Vercel + Local |
| `CRON_SECRET` | Cron job auth | Vercel only |

### Never Expose These

```
FIREBASE_ADMIN_PRIVATE_KEY   # Service account private key
UPSTASH_REDIS_REST_TOKEN     # Redis access
SMTP_PASSWORD                # Email credentials
CRON_SECRET                  # Cron authentication
```

---

## Security Checklist

### For Developers

- [ ] All POST/PUT/DELETE use `requireAdminWithCsrf`
- [ ] All routes have rate limiting FIRST
- [ ] No `NEXT_PUBLIC_` prefix on secrets
- [ ] Input validation on user data
- [ ] Audit log for sensitive operations

### For Deployment

- [ ] `UPSTASH_REDIS_REST_URL` set in Vercel
- [ ] `UPSTASH_REDIS_REST_TOKEN` set in Vercel
- [ ] `CRON_SECRET` set in Vercel
- [ ] Firebase service account configured

### For Security Auditors

- [ ] **Authentication**: Firebase Auth with server-side JWT verification
- [ ] **Authorization**: directory access and the admin role come from the member's `users` record
- [ ] **CSRF**: Double Submit Cookie on all state-changing routes
- [ ] **Rate Limiting**: Distributed via Upstash Redis
- [ ] **Cron Security**: Bearer token authentication
- [ ] **Headers**: Security headers via proxy
- [ ] **Audit Trail**: `logAuditEvent()` on sensitive operations

---

## Questions?

For security concerns, contact the development team.
