import { NextRequest } from 'next/server';
import { getAuth } from 'firebase-admin/auth';
import { getApps } from 'firebase-admin/app';
import { requireAdminWithCsrf } from '@/lib/api-auth';
import { applyRateLimit } from '@/lib/upstash-rate-limit';
import { getRequestDb } from '@/lib/tenant';
import { familyConfig } from '@/family.config';

export const runtime = 'nodejs';

// Emails to preserve (never delete). Set via the PRESERVED_AUTH_EMAILS env var
// as a comma-separated list, e.g. "owner@example.com,admin@example.com".
const PRESERVED_EMAILS = (process.env.PRESERVED_AUTH_EMAILS || '')
  .split(',')
  .map(e => e.trim().toLowerCase())
  .filter(Boolean);

// POST - Clear all Firebase Auth users except preserved ones
export async function POST(request: NextRequest) {
  // Apply rate limiting (sensitive for dangerous operation)
  const { response: rateLimitResponse } = await applyRateLimit(request, 'sensitive');
  if (rateLimitResponse) return rateLimitResponse;

  // Require admin authentication AND CSRF
  const { response, auth: adminAuth } = await requireAdminWithCsrf(request);
  if (response) return response;

  if (getApps().length === 0) {
    return Response.json({ error: 'Firebase Admin not initialized' }, { status: 500 });
  }

  try {
    const firebaseAuth = getAuth();
    const results = {
      preserved: [] as string[],
      deleted: [] as string[],
      errors: [] as string[],
    };

    // List all users (Firebase has a limit of 1000 per call)
    let nextPageToken: string | undefined;
    let allUsers: { uid: string; email: string }[] = [];

    do {
      const listUsersResult = await firebaseAuth.listUsers(1000, nextPageToken);
      allUsers.push(
        ...listUsersResult.users.map(user => ({
          uid: user.uid,
          email: user.email || '',
        }))
      );
      nextPageToken = listUsersResult.pageToken;
    } while (nextPageToken);

    // CRITICAL: getAuth() operates on the single shared Firebase project that
    // backs EVERY tenant. In managed mode a tenant admin must only be able to
    // wipe accounts belonging to THEIR tenant — never project-wide. Restrict
    // the deletion set to uids linked in this tenant's users collection.
    if (familyConfig.deploymentMode === 'managed') {
      const db = await getRequestDb();
      const usersSnap = await db.collection('users').get();
      const tenantUids = new Set<string>();
      usersSnap.docs.forEach((doc) => {
        const authUid = doc.data()?.authUid;
        if (typeof authUid === 'string' && authUid) tenantUids.add(authUid);
        // Provisioned admins are keyed by uid as the doc id.
        tenantUids.add(doc.id);
      });
      allUsers = allUsers.filter((u) => tenantUids.has(u.uid));
    }

    // Process each user
    for (const user of allUsers) {
      const email = user.email.toLowerCase();

      // Check if this email should be preserved
      if (PRESERVED_EMAILS.some(preserved => preserved.toLowerCase() === email)) {
        results.preserved.push(user.email);
        continue;
      }

      // Delete the user
      try {
        await firebaseAuth.deleteUser(user.uid);
        results.deleted.push(user.email);
      } catch (error: any) {
        results.errors.push(`Failed to delete ${user.email}: ${error.message}`);
      }
    }

    return Response.json({
      success: true,
      message: `Cleared ${results.deleted.length} users, preserved ${results.preserved.length}`,
      results,
    });
  } catch (error: any) {
    console.error('Error clearing auth users:', error);
    return Response.json(
      { error: error.message || 'Failed to clear auth users' },
      { status: 500 }
    );
  }
}
