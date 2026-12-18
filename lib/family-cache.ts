/**
 * Keeps GET /api/family's per-instance member cache from serving stale data
 * after a write.
 *
 * The cache lives in each server instance's memory for up to two minutes,
 * and a write only cleared it on the instance that handled the write, so the
 * others kept serving a deleted member, or a member who had just hidden
 * from the map, until their copy expired. Now each write bumps a version
 * number in settings/familyCache, and every GET reads it (one document read,
 * against the whole collection the cache saves) and refetches when its copy
 * is older. If the version cannot be read, the GET refetches.
 *
 * Writes that bump it: /api/family POST/PUT/DELETE and
 * /api/family/map-visibility. The admin data tools that write familyMembers
 * in bulk do not; their changes still show within the two minutes.
 */

import { FieldValue } from 'firebase-admin/firestore';
import { adminDb } from './firebase/admin';

export { FAMILY_CACHE_TTL_MS, isFamilyCacheFresh } from './family-cache-policy';

function versionDoc() {
  return adminDb.collection('settings').doc('familyCache');
}

/** The current version, or null when it cannot be read (treat the cache as stale). */
export async function readFamilyVersion(): Promise<number | null> {
  try {
    const snap = await versionDoc().get();
    const version = snap.exists ? snap.data()?.version : 0;
    return typeof version === 'number' ? version : 0;
  } catch (error) {
    console.error('Family cache version could not be read:', error instanceof Error ? error.name : typeof error);
    return null;
  }
}

/** Marks the family data changed for every instance. Best effort: the TTL still bounds staleness. */
export async function markFamilyChanged(): Promise<void> {
  try {
    await versionDoc().set({ version: FieldValue.increment(1), changedAt: new Date().toISOString() }, { merge: true });
  } catch (error) {
    console.error('Family cache version could not be bumped:', error instanceof Error ? error.name : typeof error);
  }
}
