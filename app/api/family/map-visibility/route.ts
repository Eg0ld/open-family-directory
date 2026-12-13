import { NextRequest } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { adminDb } from '@/lib/firebase/admin';
import { verifyAuth, unauthorizedResponse } from '@/lib/api-auth';
import { requireCsrf } from '@/lib/csrf';
import { applyRateLimit } from '@/lib/upstash-rate-limit';
import { logAuditEvent, getRequestMetadata } from '@/lib/audit-log';
import { markFamilyChanged } from '@/lib/family-cache';
import { featureOff } from '@/lib/feature-gate';

export const runtime = 'nodejs';

// POST { hidden: boolean } - "hide me from the family map".
// Any signed-in member, for THEIR OWN linked family member only: the target is
// read from their whitelist record server-side, never taken from the request.
// Admins hide anyone else from the edit form (PUT /api/family, hideFromMap).
export async function POST(request: NextRequest) {
  const off = featureOff('map');
  if (off) return off;

  const { response: rateLimitResponse } = await applyRateLimit(request, 'standard');
  if (rateLimitResponse) return rateLimitResponse;

  const csrfError = requireCsrf(request);
  if (csrfError) return csrfError;

  const auth = await verifyAuth(request);
  if (!auth.authenticated || !auth.whitelistId) {
    return unauthorizedResponse(auth.error);
  }

  try {
    const body = await request.json().catch(() => null);
    if (!body || typeof body.hidden !== 'boolean') {
      return Response.json({ error: 'Expected { hidden: boolean }' }, { status: 400 });
    }

    const userDoc = await adminDb.collection('users').doc(auth.whitelistId).get();
    const memberId = userDoc.exists ? userDoc.data()?.familyMemberId : undefined;
    if (!memberId || typeof memberId !== 'string') {
      return Response.json(
        { error: 'Your account is not linked to a family member yet. Ask an admin to link it.' },
        { status: 400 }
      );
    }

    const ref = adminDb.collection('familyMembers').doc(memberId);
    if (!(await ref.get()).exists) {
      return Response.json({ error: 'Linked family member not found' }, { status: 404 });
    }

    await ref.update({
      hideFromMap: body.hidden ? true : FieldValue.delete(),
      updatedAt: new Date().toISOString(),
      updatedBy: auth.userId,
    });
    // /api/family's member cache lives in that route's own module instance
    // on each server instance; this tells every one of them to refetch
    // (lib/family-cache.ts). The client also reloads with ?fresh=true.
    await markFamilyChanged();

    const meta = getRequestMetadata(request);
    await logAuditEvent('member.update', auth.userId!, {
      userEmail: auth.email,
      targetId: memberId,
      targetType: 'familyMember',
      details: { hideFromMap: body.hidden, self: true },
      ...meta,
    });

    return Response.json({ success: true, memberId, hidden: body.hidden });
  } catch (error) {
    console.error('Error updating map visibility:', error);
    return Response.json({ error: 'Failed to update map visibility' }, { status: 500 });
  }
}
