/**
 * Provision a new tenant (managed mode).
 *
 * Creates a named Firestore database for the family, seeds an admin login
 * and default theme, and writes a `tenants/{familyId}` mapping in the
 * default database. Convention: familyId == subdomain == databaseId, so
 * `proxy.ts` can resolve `smith.<host>` → DB `smith` with no extra lookup.
 *
 * Auth: protected by a shared PROVISION_SECRET header — this is a control-
 * plane endpoint, not user-facing. Treat the secret like a root credential
 * and rotate if exposed.
 *
 * Self-host deployments don't need this endpoint and can leave it alone.
 */
import { NextRequest } from 'next/server';
import { getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { getDb } from '@/lib/firebase/admin';
import { familyConfig } from '@/family.config';
import { applyRateLimit } from '@/lib/upstash-rate-limit';

export const runtime = 'nodejs';
// DB creation usually completes in 10–30s; allow some headroom.
export const maxDuration = 60;

interface ProvisionBody {
  familyId: string;
  adminEmail: string;
  /** Optional — generated securely if omitted. Returned in the response. */
  adminPassword?: string;
  adminFirstName?: string;
  adminLastName?: string;
  /** Per-tenant branding overrides — fall back to family.config defaults. */
  siteName?: string;
  familyName?: string;
  /** Firestore location, e.g. 'nam5' (us multi-region) or 'us-central1'. */
  locationId?: string;
  /** Optional plan label stored on the tenant doc. */
  plan?: string;
}

const FAMILY_ID_RE = /^[a-z0-9](?:[a-z0-9-]{1,28}[a-z0-9])?$/;

// Constant-time secret comparison (hash first to normalize length).
function secretsMatch(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

function genPassword() {
  return randomBytes(12).toString('base64url');
}

async function getAccessToken(): Promise<string> {
  const app = getApps()[0];
  if (!app) throw new Error('Firebase Admin not initialized — missing FIREBASE_ADMIN_* env vars');
  const cred = (app.options as { credential?: unknown }).credential as
    | { getAccessToken: () => Promise<{ access_token: string }> }
    | undefined;
  if (!cred?.getAccessToken) throw new Error('Service-account credential missing getAccessToken');
  const tok = await cred.getAccessToken();
  return tok.access_token;
}

async function createNamedDatabase(
  projectId: string,
  databaseId: string,
  locationId: string,
  accessToken: string
): Promise<{ name: string }> {
  const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases?databaseId=${encodeURIComponent(databaseId)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'FIRESTORE_NATIVE', locationId }),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Firestore createDatabase failed (${res.status}): ${body}`);
  }
  return res.json();
}

async function pollOperation(operationName: string, accessToken: string, timeoutMs = 50_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const res = await fetch(`https://firestore.googleapis.com/v1/${operationName}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Operation poll failed (${res.status}): ${body}`);
    }
    const op = (await res.json()) as { done?: boolean; error?: unknown };
    if (op.done) {
      if (op.error) throw new Error(`Provisioning operation failed: ${JSON.stringify(op.error)}`);
      return;
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error('Provisioning operation timed out — Firestore is still creating the database');
}

export async function POST(request: NextRequest) {
  // Modest rate limit; this is rarely called and should never be public.
  const { response: rateLimitResponse } = await applyRateLimit(request, 'sensitive');
  if (rateLimitResponse) return rateLimitResponse;

  // Control-plane auth: shared secret header.
  const provided = request.headers.get('x-provision-secret');
  const expected = process.env.PROVISION_SECRET;
  if (!expected || !provided || !secretsMatch(provided, expected)) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  }

  if (familyConfig.deploymentMode !== 'managed') {
    return Response.json(
      { error: 'Tenant provisioning is only available when DEPLOYMENT_MODE=managed' },
      { status: 400 }
    );
  }

  let body: ProvisionBody;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const familyId = (body.familyId || '').toLowerCase().trim();
  const adminEmail = (body.adminEmail || '').toLowerCase().trim();
  const adminFirstName = body.adminFirstName || 'Admin';
  const adminLastName = body.adminLastName || 'User';
  const siteName = body.siteName || familyConfig.siteName;
  const familyName = body.familyName || familyConfig.familyName;
  const locationId = body.locationId || process.env.FIRESTORE_LOCATION_ID || 'nam5';
  const plan = body.plan || 'free';

  if (!FAMILY_ID_RE.test(familyId)) {
    return Response.json(
      {
        error:
          'familyId must be 2–30 chars, lowercase letters/digits/hyphens, and start/end with a letter or digit.',
      },
      { status: 400 }
    );
  }
  if (!adminEmail || !adminEmail.includes('@')) {
    return Response.json({ error: 'adminEmail is required and must be a valid email' }, { status: 400 });
  }

  const projectId = process.env.FIREBASE_ADMIN_PROJECT_ID;
  if (!projectId) {
    return Response.json({ error: 'FIREBASE_ADMIN_PROJECT_ID is not set' }, { status: 500 });
  }

  // Refuse to clobber an existing tenant.
  const defaultDb = getDb();
  const tenantDocRef = defaultDb.collection('tenants').doc(familyId);
  const existing = await tenantDocRef.get();
  if (existing.exists) {
    return Response.json({ error: `Tenant '${familyId}' already exists` }, { status: 409 });
  }

  const accessToken = await getAccessToken();

  // 1. Create the named Firestore database.
  let opName: string;
  try {
    const op = await createNamedDatabase(projectId, familyId, locationId, accessToken);
    opName = op.name;
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 500 });
  }

  // 2. Wait for it to be ready.
  try {
    await pollOperation(opName, accessToken);
  } catch (err) {
    return Response.json(
      {
        error: (err as Error).message,
        partial: true,
        operation: opName,
        hint: 'The database is still being created. Once it is ready, re-run provision with the same familyId to finish seeding.',
      },
      { status: 504 }
    );
  }

  // 3. Create (or reuse) the admin's Firebase Auth user.
  const auth = getAuth();
  const password = body.adminPassword || genPassword();
  let uid: string;
  let createdNew = false;
  try {
    const existingUser = await auth.getUserByEmail(adminEmail);
    uid = existingUser.uid;
  } catch {
    const newUser = await auth.createUser({ email: adminEmail, password, emailVerified: true });
    uid = newUser.uid;
    createdNew = true;
  }

  // Per-tenant admin claim. The API layer also reads users/{uid}.role from the
  // tenant DB, but firestore.rules now genuinely enforces this claim shape
  // (tenantRoles[database] == 'admin') so direct-client reads are tenant-scoped.
  await auth.setCustomUserClaims(uid, { tenantRoles: { [familyId]: 'admin' } });

  // 4. Seed the new tenant database.
  const tenantDb = getDb(familyId);
  const now = new Date().toISOString();

  await tenantDb.collection('users').doc(uid).set({
    firstName: adminFirstName,
    lastName: adminLastName,
    email: adminEmail,
    role: 'admin',
    mailingList: true,
    hasAccount: true,
    authUid: uid,
    createdAt: now,
    createdBy: 'provision-tenant',
  });

  await tenantDb.collection('settings').doc('theme').set({
    siteName,
    colors: { ...familyConfig.defaultTheme.colors },
    fonts: { ...familyConfig.defaultTheme.fonts },
    updatedAt: now,
  });

  // 5. Record the tenant in the control-plane (default DB).
  await tenantDocRef.set({
    familyId,
    subdomain: familyId,
    databaseId: familyId,
    siteName,
    familyName,
    plan,
    status: 'active',
    locationId,
    adminEmail,
    adminUid: uid,
    createdAt: now,
  });

  return Response.json({
    success: true,
    familyId,
    subdomain: familyId,
    databaseId: familyId,
    locationId,
    adminUid: uid,
    adminEmail,
    adminPassword: createdNew ? password : undefined,
    note: createdNew
      ? 'Admin Firebase Auth account was created with the returned password. Share it once and have the admin rotate it.'
      : 'Admin email already had a Firebase Auth account; password unchanged.',
  });
}
