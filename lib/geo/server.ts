/**
 * Save-time geocoding for API routes (Admin SDK; never imported by the client).
 * Does nothing when the map module is off (family.config.ts).
 */

import { FieldValue, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { adminDb } from '@/lib/firebase/admin';
import { geocoderRateLimiter } from '@/lib/upstash-rate-limit';
import type { FamilyMember, User } from '@/types';
import { spacedSlot } from './geocoder.ts';
import { computeMemberGeo } from './memberGeo.ts';
import { pickLinkedAddress } from './places.ts';
import { isEnabled } from '@/family.config';

/**
 * One Nominatim request per second across every server instance: the shared
 * Redis token bucket when Upstash is configured, plus in-process spacing.
 */
async function waitForSlot(): Promise<void> {
  await spacedSlot();
  if (geocoderRateLimiter) {
    const { success } = await geocoderRateLimiter.blockUntilReady('nominatim', 5000);
    if (!success) throw new Error('Geocoder busy');
  }
}

/**
 * Recompute and store a member's pins after a save. Never throws: a save must
 * not fail because the map could not be updated (the backfill script retries).
 */
export async function refreshMemberGeo(memberId: string): Promise<void> {
  // No map for this deployment: nothing is geocoded, so no place leaves for Nominatim.
  if (!isEnabled('map')) return;
  try {
    const ref = adminDb.collection('familyMembers').doc(memberId);
    const snap = await ref.get();
    if (!snap.exists) return;
    const member = snap.data() as Partial<FamilyMember>;
    // Home fallback: the address on a user profile linked to this member.
    const linked = await adminDb.collection('users').where('familyMemberId', '==', memberId).get();
    const linkedAddress = pickLinkedAddress(
      linked.docs.map((d: QueryDocumentSnapshot) => ({ id: d.id, address: (d.data() as Partial<User>).address })),
    );
    const { geo, changed, failed } = await computeMemberGeo(adminDb, member, { waitForSlot }, { linkedAddress });
    if (failed.length) console.warn('Geocoding %s incomplete: %s', logLine(memberId), failed.join('; '));
    if (!changed) return;
    await ref.update({ geo: Object.keys(geo).length ? geo : FieldValue.delete() });
  } catch (error) {
    console.error('Geocoding %s failed:', logLine(memberId), error);
  }
}

/** An id from a request, as one log line: a line break in it could forge an entry. */
function logLine(value: string): string {
  return value.replace(/\n|\r/g, '');
}

/** Refresh several members (e.g. both sides of a user-profile link change). Never throws. */
export async function refreshMembersGeo(memberIds: Array<string | null | undefined>): Promise<void> {
  if (!isEnabled('map')) return;
  for (const id of new Set(memberIds.filter((x): x is string => typeof x === 'string' && x !== ''))) {
    await refreshMemberGeo(id);
  }
}
