/**
 * Tenant resolution for Open Family Directory.
 *
 * Convention: subdomain == familyId == Firestore named-database id.
 *   smith.openfamilydirectory.com → familyId 'smith' → DB 'smith'
 *
 * Self-host (DEPLOYMENT_MODE=self-host) ignores tenants: the default Firestore
 * database is used and `getRequestDb()` returns it. Managed mode reads the
 * tenant from the `x-family-id` request header, which `proxy.ts` stamps from
 * the request host.
 *
 * `getRequestDb()` fails closed in managed mode if no tenant is resolved —
 * silently hitting the default DB would be a cross-tenant data leak.
 */
import { headers } from 'next/headers';
import type { Firestore } from 'firebase-admin/firestore';
import { familyConfig } from '@/family.config';
import { getDb } from './firebase/admin';

export const TENANT_HEADER = 'x-family-id';

/**
 * Parse a host header value into a familyId by subdomain. Pure / Edge-safe.
 * Returns null when no tenant can be derived (apex domain, IP, etc.).
 */
export function resolveTenantFromHost(host: string | null | undefined): string | null {
  if (!host) return null;
  const hostname = host.split(':')[0].toLowerCase();

  // Dev shortcut: localhost / 127.0.0.1 → use DEV_FAMILY_ID if set.
  if (hostname === 'localhost' || hostname === '127.0.0.1') {
    return process.env.DEV_FAMILY_ID || null;
  }

  // Treat the leading label as the family id when there is a subdomain.
  const parts = hostname.split('.');
  if (parts.length < 3) return null;
  const sub = parts[0];

  // Common non-tenant subdomains we should never treat as a tenant.
  if (sub === 'www' || sub === 'api') return null;
  return sub;
}

/** Read the current request's familyId. Returns null in self-host mode. */
export async function getRequestTenant(): Promise<string | null> {
  if (familyConfig.deploymentMode === 'self-host') return null;
  const h = await headers();
  return h.get(TENANT_HEADER);
}

/**
 * Resolve the Firestore instance for the current request:
 *   self-host → default DB
 *   managed   → named DB matching the request's familyId (throws if missing)
 *
 * Call once at the top of each route handler and use the returned `db` for
 * the rest of the handler.
 */
export async function getRequestDb(): Promise<Firestore> {
  if (familyConfig.deploymentMode === 'self-host') {
    return getDb();
  }
  const familyId = await getRequestTenant();
  if (!familyId) {
    throw new Error(
      'Tenant could not be resolved for this request — refusing to fall back to the default database.'
    );
  }
  return getDb(familyId);
}

/**
 * Assert that a caller is a member of the request's tenant before serving
 * tenant data. This is the binding that prevents a valid token minted for one
 * family (all tenants share a single Firebase project) from reading another
 * family's data via the Host-selected database.
 *
 * Self-host has no tenants, but a valid token still proves nothing: anyone
 * can create an account in the Firebase project. The caller must have a
 * `users` record linked to their uid, or else a whitelisted email that the
 * token says is verified (an unverified address is free to claim). See
 * `selfHostRole`.
 *
 * In managed mode a caller is a member when EITHER:
 *   - their token carries a `tenantRoles[familyId]` custom claim
 *     (provision-tenant sets this for the tenant admin), OR
 *   - the tenant's `users` collection has a document whose `authUid` equals
 *     the caller's uid (set by link-account when a whitelisted member signs in).
 *
 * Returns the resolved role string ('admin' etc.) when the claim is present,
 * 'member' when matched by an authUid doc, or null when the caller is NOT a
 * member of the Host tenant (the cross-tenant case — reject with 403).
 */
export async function assertTenantMembership(
  uid: string,
  tenantRoles?: Record<string, string> | unknown,
  identity: { email?: string; emailVerified?: boolean } = {}
): Promise<string | null> {
  if (familyConfig.deploymentMode === 'self-host') {
    return selfHostRole(uid, identity.email, identity.emailVerified);
  }

  const familyId = await getRequestTenant();
  if (!familyId) {
    throw new Error(
      'Tenant could not be resolved for this request — refusing to fall back to the default database.'
    );
  }

  // Cheap path: a custom claim that names this tenant proves membership.
  if (
    tenantRoles &&
    typeof tenantRoles === 'object' &&
    typeof (tenantRoles as Record<string, unknown>)[familyId] === 'string'
  ) {
    return (tenantRoles as Record<string, string>)[familyId];
  }

  // Fallback: the caller's uid is linked to a user record in THIS tenant DB.
  const db = getDb(familyId);
  const snap = await db
    .collection('users')
    .where('authUid', '==', uid)
    .limit(1)
    .get();
  if (!snap.empty) {
    const role = snap.docs[0].data()?.role;
    return typeof role === 'string' ? role : 'member';
  }

  return null;
}

/**
 * The caller's role in a self-hosted directory, or null when they are not on
 * it. First the record linked to their uid (link-account writes `authUid`);
 * then, for a member whose link has not happened yet, a record whose email,
 * email2 or email3 is the token's address, only when the token says that
 * address is verified. A custom claim is never trusted here: the record is
 * the only place a role is kept, so a removed or demoted member loses access
 * with it.
 */
async function selfHostRole(
  uid: string,
  email?: string,
  emailVerified?: boolean
): Promise<string | null> {
  const db = getDb();
  const roleOf = (data: Record<string, unknown> | undefined) =>
    typeof data?.role === 'string' ? data.role : 'member';

  const byUid = await db.collection('users').where('authUid', '==', uid).limit(1).get();
  if (!byUid.empty) return roleOf(byUid.docs[0].data());

  const normalized = email?.toLowerCase().trim();
  if (!normalized || emailVerified !== true) return null;
  for (const field of ['email', 'email2', 'email3'] as const) {
    const snap = await db.collection('users').where(field, '==', normalized).limit(1).get();
    if (!snap.empty) return roleOf(snap.docs[0].data());
  }
  return null;
}
