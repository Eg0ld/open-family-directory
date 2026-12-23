# Security Documentation

> **Security Model:** Firebase Auth + CSRF + Redis Rate Limiting

This document explains how security works in Open Family Directory. It's intended for developers and security auditors.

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
in the project. `verifyAuth` (`lib/api-auth.ts`) looks up the caller's `users`
record and answers 403 when there is none:

1. the record whose `authUid` is the caller's uid (written by
   `/api/auth/link-account`), or else
2. a record whose `email`, `email2` or `email3` is the token's address, only
   when the token says that address is verified.

The role, `admin` included, comes from that record only, so removing or
demoting a member takes effect at their next request. `verifyAdminAuth` also
requires the role `admin`.

### Sessions and automatic sign-out

Every number is in `lib/auth/session-policy.ts`.

| Limit | Value | What happens |
|-------|-------|--------------|
| Idle | 30 minutes without activity | A warning 2 minutes before, with **Stay signed in**; then every tab signs out |
| Absolute | 12 hours after the sign-in | A 2 minute notice; then every tab signs out, active or not |

Firebase keeps a login in the browser for ever and refreshes its ID token for
ever, so "has a valid token" is true of a login made months ago. Both limits
are therefore enforced in two places:

- **Server** (`lib/auth/session.ts`, called from `verifyAuth`, so every API
  route). Absolute: the token's `auth_time`, which a refresh does not change.
  Idle and sign-out: a record per sign-in (`<uid>:<auth_time>`) in the Upstash
  Redis the rate limiter uses. The record expires after 36 minutes (idle + one
  heartbeat + slack) and each accepted request renews it; no record and a
  sign-in older than that is refused. **Sign out** leaves an "ended" marker for
  the rest of the 12 hours, so the same sign-in is refused even if someone
  kept its refresh token. A refused session gets `401` with
  `code: "session-expired"`.
- **Browser** (`components/auth/AuthContext.tsx`, `lib/auth/session-storage.ts`).
  The last activity and the sign-in time are in `localStorage`, shared by all
  tabs: activity in one tab keeps the others open, the limit signs all of
  them out, and a browser reopened after the limit signs out before it shows
  or fetches anything. While the person is active the browser calls
  `GET /api/auth/session` every 5 minutes so the server's idle clock follows
  them. Sign-out removes the session record, both cookies, the member's
  profile and the family data from the page.

**Revocation** (`lib/auth/revocation.ts`). A token is also refused when its
account was deleted or disabled, or its refresh tokens were revoked after the
sign-in. Asking Firebase that on every request would add a network round trip
(roughly 50 to 200 ms) to every API call, so the answer is cached per account
for 60 seconds in Redis: one Redis read per request, one Firebase lookup per
active account per minute. This app revokes, and drops the cached answer so
it bites on the next request, when:

- someone clicks **Sign out** (their account is signed out on every device;
  an idle or absolute time-out ends only that browser's session);
- an admin deletes a member's record, or changes a member from admin to user;
- an admin unlinks or relinks a sign-in account.

Disabling or deleting an account in the Firebase console bites within a
minute.

Things to know:

- If Redis cannot be reached, the idle check is skipped for that request and
  logged (`Session store unavailable`); the absolute limit still holds. If
  the Firebase lookup for revocation fails, the request is let through and
  logged (`Could not check token revocation`).
- Without Upstash configured (local development) only the absolute limit is
  enforced on the server.
- Deploying this signs everyone out once: no existing login has a record.
- `firestore.rules` does not check session age. The browser's only direct
  Firestore read is the caller's own `users` record.

### Audit log

Every action that changes something, and every export or PDF download,
writes a record to `audit_logs` (`auditAction` in `lib/audit-log.ts`): who
(uid and email), from which address, what, which record, when, and whether
it worked. Read it with `GET /api/admin/audit-logs`.

A record holds record ids, the **names** of the fields that changed, counts,
and for a role change the role before and after (`user.role_change`). It
never holds the values: no names, addresses, phone numbers, dates or email
addresses of the people acted on (`lib/audit-details.ts`). When adding a
route that changes data, call `auditAction` on its success path.

### Adding people (bulk import)

User Management → Bulk Import creates whitelist records only: **no sign-in
accounts and no passwords** (`lib/users/bulk-import.ts`). Each person then
signs in with Google, or signs up with their email and a password of their
own and clicks the verification link, exactly like someone added one at a
time. The import used to create a Firebase account per row with a password.

### Membership is never answered for someone else

`POST /api/auth/check-whitelist` needs a Firebase ID token and answers only
about the caller's **own** record: the one linked to their account
(`authUid`), or the one matching their email **if that email is verified**.
The email in the request body is ignored. Without a token it returns 401 and
looks nothing up. An unverified account with no linked record gets
`{ verificationRequired: true }` whether or not its address is on the list,
and no email lookup is made for it. `POST /api/auth/link-account` resolves
the record the same way (`lib/auth/whitelist.ts`).

So there is no membership check before sign-in. Sign-up creates the account
and mails a verification link to everyone; a person learns whether they have
access only after signing in with a verified email, and only about that
address. A Google account whose address Google has not verified is mailed a
verification link too, and the next Google sign-in goes through.

### Changing a member's sign-in link (admins)

User Management → **Sign-in** on a member shows the account their record is
linked to (email, verified or not, providers, created, last sign-in) and lets
another admin **unlink** it or **link a different account**
(`/api/admin/account-link`, `lib/auth/account-link.ts`). This is how to undo a
link made before email verification was required, by an account someone else
created for the member's address.

- Admin + CSRF, sensitive rate-limit tier; an admin cannot change their own
  record.
- Refused if the link changed since the admin loaded it.
- A new link must be to an existing, enabled account whose **verified** email
  is one of the record's own addresses and which no other record is linked to.
- An admin cannot unlink their own account from any record, or link their
  own account to someone else's.
- The record change and its `audit_logs` entry (`user.unlink_account` /
  `user.relink_account`, with the admin's reason, both accounts and what
  happened to the old one) are written in one transaction.
- The old account is then either **deleted** (the "Also delete the old
  sign-in account" box) or signed out: refresh tokens revoked, custom claims
  cleared. Deleting is refused if that account is linked to another record.

Unlinking alone does **not** shut the old account out in two cases, and the
panel says so before and after:

- Its email is verified and still one of the member's addresses. verifyAuth
  accepts a verified address on a record, and link-account links an unlinked
  record to it again at its next sign-in. Remove the address from the member,
  or delete the account.
- It is an unverified account holding the member's address, which is what a
  takeover looked like before link-account required a verified address. Signing in with it makes the app mail that
  address a verification link; if the member opens it, the account is
  verified and links itself again. And Firebase keeps one account per
  address, so while it exists the member cannot sign up with that address.
  Delete it.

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
<appSlug>:ratelimit:standard:192.168.1.1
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

`proxy.ts` sets response headers. It does **not** authenticate anyone.

There is one page, `/`. It is the same shell for everybody and decides in the
browser whether to show the sign-in form or the directory. Every piece of
family data comes from an API route, and each API route checks the caller
itself with `verifyAuth` (`lib/api-auth.ts`): a valid Firebase ID token, a
record on the family list, the session limits, and revocation.

| Path | What the proxy adds |
|------|---------------------|
| Pages | A fresh nonce and the Content-Security-Policy built from it; `no-store`; the hardening headers |
| `/api/*` | `Cache-Control: no-store` on every response, errors included; a CSP that allows nothing |
| `/_next/static/*`, images, fonts | Not matched. They get the static headers from `next.config.ts` |

The proxy used to read a `firebase-auth-token` cookie and redirect when it
"failed". That cookie only ever held the word `authenticated`, which the
check rejected, so it redirected everyone and protected nothing. It is gone,
and the browser no longer sets the cookie. If a second page is added, protect
its data in the API routes, as now.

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

| Header | Value | Set by |
|--------|-------|--------|
| `Content-Security-Policy` | see below | `proxy.ts`, from `lib/csp.ts` |
| `Cache-Control` | `no-store, …` on pages and `/api/*` | `proxy.ts` (and `next.config.ts` for `/api/*`) |
| `X-Content-Type-Options` | `nosniff` | both |
| `X-Frame-Options` | `DENY` | both |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | both |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=()` | both |
| `Strict-Transport-Security` | two years, preload | Vercel |

`X-XSS-Protection` is no longer sent: browsers have removed the filter it
controlled, and the CSP does the job.

### Content-Security-Policy

Written in one place, `lib/csp.ts`, and sent only by `proxy.ts`.

- **`script-src 'self' 'nonce-…' 'strict-dynamic' https://apis.google.com`**,
  with no `'unsafe-inline'`. The proxy makes a new nonce for every request;
  Next.js reads it from the request's CSP header and puts it on every script
  it renders. An injected `<script>` or inline handler has no nonce and does
  not run. `'strict-dynamic'` lets a trusted script load others, which is how
  Next loads its chunks and how Firebase loads Google's sign-in script.
- **Pages are rendered per request** because of this (`await connection()` in
  `app/layout.tsx`). A prerendered page has scripts with no nonce, and the
  policy would block all of them. Do not remove that line without removing
  the nonce.
- **`style-src` keeps `'unsafe-inline'`.** React writes `style=""` attributes
  into server-rendered HTML and a nonce cannot cover an attribute.
- `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'self'`,
  `form-action 'self'`.
- `next dev` adds `'unsafe-eval'` (React needs it in development only).
- API responses get `default-src 'none'`.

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
