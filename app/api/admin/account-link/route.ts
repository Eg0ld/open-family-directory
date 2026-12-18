import { NextRequest } from 'next/server';
import { getAuth, type UserRecord } from 'firebase-admin/auth';
import { getApps } from 'firebase-admin/app';
import { FieldValue, type CollectionReference, type Transaction } from 'firebase-admin/firestore';
import { adminDb } from '@/lib/firebase/admin';
import { requireAdmin, requireAdminWithCsrf } from '@/lib/api-auth';
import { applyRateLimit, getClientIdentifier } from '@/lib/upstash-rate-limit';
import { revokeAccountSessions } from '@/lib/auth/session-store';
import {
  createAccountLinkHandlers,
  type AccountSummary,
  type LinkState,
} from '@/lib/auth/account-link';

export const runtime = 'nodejs';

// Admin only: see or change which sign-in account a member's whitelist record
// is linked to (users/{id}.authUid). GET shows the link; POST unlinks it or
// moves it to another account, with an audit_logs entry written in the same
// transaction. The rules are in lib/auth/account-link.ts.

function summarize(user: UserRecord): AccountSummary {
  return {
    uid: user.uid,
    email: user.email,
    emailVerified: user.emailVerified,
    disabled: user.disabled,
    providerIds: user.providerData.map((p) => p.providerId),
    createdAt: user.metadata.creationTime || undefined,
    lastSignInAt: user.metadata.lastSignInTime || undefined,
  };
}

function isNotFound(error: unknown): boolean {
  return (error as { code?: string })?.code === 'auth/user-not-found';
}

async function getAccount(find: () => Promise<UserRecord>): Promise<AccountSummary | null> {
  try {
    return summarize(await find());
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

function usersRef(): CollectionReference {
  return adminDb.collection('users');
}

async function readState(userId: string, targetUid: string | null): Promise<LinkState> {
  const snap = await usersRef().doc(userId).get();
  const linked = targetUid ? await usersRef().where('authUid', '==', targetUid).limit(5).get() : null;
  return {
    record: snap.exists ? { id: snap.id, data: snap.data() ?? {} } : null,
    targetLinkedTo: linked ? linked.docs.map((d) => d.id) : [],
  };
}

const handlers = createAccountLinkHandlers({
  rateLimit: async (request, tier) => (await applyRateLimit(request as NextRequest, tier)).response,

  async requireAdmin(request, { csrf }) {
    const gate = csrf ? requireAdminWithCsrf : requireAdmin;
    const { response, auth } = await gate(request as NextRequest);
    if (response) return { response };
    return { response: null, admin: { uid: auth.userId!, email: auth.email, whitelistId: auth.whitelistId } };
  },

  getAccountByUid: (uid) => getAccount(() => getAuth().getUser(uid)),
  getAccountByEmail: (email) => getAccount(() => getAuth().getUserByEmail(email)),
  readState,

  async commit(userId, targetUid, previousUid, decide) {
    const ref = usersRef().doc(userId);
    return adminDb.runTransaction(async (tx: Transaction) => {
      const snap = await tx.get(ref);
      const linked = targetUid
        ? await tx.get(usersRef().where('authUid', '==', targetUid).limit(5))
        : null;
      // Only when the old account is to be deleted: what else it is linked to.
      const previousLinked = previousUid
        ? await tx.get(usersRef().where('authUid', '==', previousUid).limit(5))
        : null;
      const plan = decide({
        record: snap.exists ? { id: snap.id, data: snap.data() ?? {} } : null,
        targetLinkedTo: linked ? linked.docs.map((d) => d.id) : [],
        previousLinkedTo: previousLinked ? previousLinked.docs.map((d) => d.id) : undefined,
      });
      if (!plan.ok) return plan;

      const update: Record<string, unknown> = { ...plan.set };
      for (const field of plan.remove) update[field] = FieldValue.delete();
      tx.update(ref, update);
      tx.set(adminDb.collection('audit_logs').doc(), plan.audit);
      return plan;
    });
  },

  async afterChange({ previousUid, newUid, deleteOld, role }) {
    const warnings: string[] = [];
    let oldAccountDeleted = false;
    if (getApps().length === 0) {
      return {
        oldAccountDeleted,
        warnings: ['Firebase Admin is not initialised; the old account was not signed out or deleted.'],
      };
    }
    const auth = getAuth();

    if (previousUid && previousUid !== newUid) {
      // Asked for: delete the old account outright (see lib/auth/account-link.ts
      // for what an account left in place can still do). Its sessions die
      // with it. A failure falls through to revoking them.
      if (deleteOld) {
        try {
          await auth.deleteUser(previousUid);
          oldAccountDeleted = true;
        } catch (error) {
          if (isNotFound(error)) {
            oldAccountDeleted = true;
          } else {
            console.error('Could not delete the old account:', error);
            warnings.push(
              `The link changed, but the old account (${previousUid}) could not be deleted. ` +
                'Delete it in the Firebase console.'
            );
          }
        }
      }

      // Otherwise the old account loses its sessions and its (unused) claims.
      // It can sign in afresh, though: verifyAuth no longer finds this record
      // by authUid, but still accepts the account if its VERIFIED email is
      // one of the record's addresses (the plan warns).
      if (!oldAccountDeleted) {
        try {
          // Revokes its refresh tokens and drops the cached revocation
          // answer, so ID tokens already issued are refused at once.
          if (!(await revokeAccountSessions(previousUid))) {
            warnings.push("The link changed, but the old account's sessions could not be revoked.");
          }
          await auth.setCustomUserClaims(previousUid, null);
        } catch (error) {
          if (!isNotFound(error)) {
            console.error('Could not revoke the old account:', error);
            warnings.push("The link changed, but the old account's sessions could not be revoked.");
          }
        }
      }
    }

    // Same claims link-account sets (harmless metadata; nothing reads them).
    if (newUid) {
      try {
        await auth.setCustomUserClaims(newUid, { whitelisted: true, admin: role === 'admin' });
      } catch (error) {
        console.error('Could not set claims on the new account:', error);
      }
    }
    return { oldAccountDeleted, warnings };
  },

  now: () => new Date().toISOString(),
  meta: (request) => ({
    ipAddress: getClientIdentifier(request as NextRequest),
    userAgent: request.headers.get('user-agent') || undefined,
  }),
});

export async function GET(request: NextRequest) {
  return handlers.GET(request);
}

export async function POST(request: NextRequest) {
  return handlers.POST(request);
}
