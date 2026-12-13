import { NextRequest } from 'next/server';
import type { QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { adminDb } from '@/lib/firebase/admin';
import { requireAdminWithCsrf } from '@/lib/api-auth';
import { applyRateLimit } from '@/lib/upstash-rate-limit';
import { auditAction } from '@/lib/audit-log';
import { normalizeEmail } from '@/lib/auth/whitelist';
import { planBulkImport } from '@/lib/users/bulk-import';
import { USER_NOTES_COLLECTION, splitNotes } from '@/lib/users/notes';

export const runtime = 'nodejs';

const MAX_ROWS = 500;

// POST - Bulk import people onto the whitelist (Admin only).
//
// Creates whitelist records only: no sign-in accounts and no passwords. Each
// person then signs in with Google, or signs up with their own password and
// verifies their email. See lib/users/bulk-import.ts.
export async function POST(request: NextRequest) {
  const { response: rateLimitResponse } = await applyRateLimit(request, 'admin');
  if (rateLimitResponse) return rateLimitResponse;

  const { response, auth } = await requireAdminWithCsrf(request);
  if (response) return response;

  try {
    const body = await request.json();
    const users: unknown = body?.users;

    if (!Array.isArray(users)) {
      return Response.json({ error: 'Invalid users array' }, { status: 400 });
    }
    if (users.length > MAX_ROWS) {
      return Response.json({ error: `At most ${MAX_ROWS} rows per import` }, { status: 400 });
    }

    // Every address already on the list.
    const existing = await adminDb.collection('users').get();
    const taken: string[] = [];
    existing.docs.forEach((doc: QueryDocumentSnapshot) => {
      const data = doc.data();
      for (const field of ['email', 'email2', 'email3']) {
        const address = normalizeEmail(data[field]);
        if (address) taken.push(address);
      }
    });

    const plan = planBulkImport(users, taken, new Date().toISOString());

    // Firestore batches hold 500 writes; a row is at most two (the record,
    // and its admin notes, which go to userNotes: lib/users/notes.ts).
    for (let start = 0; start < plan.records.length; start += 200) {
      const batch = adminDb.batch();
      for (const row of plan.records.slice(start, start + 200)) {
        const { record, notes } = splitNotes(row);
        const ref = adminDb.collection('users').doc();
        batch.set(ref, record);
        if (notes) {
          batch.set(adminDb.collection(USER_NOTES_COLLECTION).doc(ref.id), {
            notes,
            updatedAt: row.createdAt,
            updatedBy: auth.userId || 'bulk-import',
          });
        }
      }
      await batch.commit();
    }

    await auditAction(request, { userId: auth.userId, email: auth.email }, 'user.bulk_import', {
      targetType: 'user',
      details: { rows: users.length, created: plan.records.length, skipped: plan.skipped.length },
    });

    return Response.json({
      success: true,
      results: {
        total: users.length,
        created: plan.records.length,
        skipped: plan.skipped.length,
        errors: plan.skipped,
      },
    });
  } catch (error) {
    console.error('Error bulk importing users:', error);
    return Response.json({ error: 'Failed to bulk import users' }, { status: 500 });
  }
}
