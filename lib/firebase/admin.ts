import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getFirestore, Firestore } from 'firebase-admin/firestore';

// Initialize Firebase Admin SDK (server-side only)
// Only initialize if credentials are available (skip during build)
if (
  getApps().length === 0 &&
  process.env.FIREBASE_ADMIN_PROJECT_ID &&
  process.env.FIREBASE_ADMIN_CLIENT_EMAIL &&
  process.env.FIREBASE_ADMIN_PRIVATE_KEY
) {
  initializeApp({
    credential: cert({
      projectId: process.env.FIREBASE_ADMIN_PROJECT_ID,
      clientEmail: process.env.FIREBASE_ADMIN_CLIENT_EMAIL,
      privateKey: process.env.FIREBASE_ADMIN_PRIVATE_KEY.replace(/\\n/g, '\n'),
    }),
  });
}

/**
 * Get a Firestore instance.
 *
 * @param databaseId Named database id (managed mode, one per family). Omit
 *   for the default database — that's the right call for self-host, the
 *   tenants/control-plane lookup, and any cross-tenant utilities.
 *
 * Most data-bearing route code should not call this directly; use
 * `getRequestDb()` from `@/lib/tenant`, which threads the request's tenant
 * automatically and fails closed in managed mode if no tenant is resolved.
 */
export function getDb(databaseId?: string): Firestore {
  const app = getApps()[0];
  if (!app) {
    throw new Error('Firebase Admin not initialized — missing FIREBASE_ADMIN_* env vars');
  }
  return databaseId ? getFirestore(app, databaseId) : getFirestore(app);
}

/**
 * Default-database accessor. Safe for the control plane (tenants lookup) and
 * for self-host data access. In managed mode, do NOT use this for tenant
 * data — that's a cross-tenant leak. Use `getRequestDb()` instead.
 */
const adminDb = getApps().length > 0 ? getFirestore() : null as any;

export { adminDb };
