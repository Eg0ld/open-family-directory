/**
 * Work out a member's map pins from their place fields. Shared by the save
 * path (lib/geo/server.ts) and scripts/backfill-member-geo.ts.
 */

import type { Firestore } from 'firebase-admin/firestore';
import type { FamilyMember, MemberGeo } from '@/types';
import { geocodePlace, type GeocodeDeps } from './geocoder.ts';
import { makePin, planGeoUpdate, sameGeo, type GeoContext } from './places.ts';

export interface MemberGeoResult {
  geo: MemberGeo;
  changed: boolean;
  lookups: number;
  failed: string[];
}

/**
 * Resolve every pin for one member. A place that cannot be found drops its
 * pin; one whose lookup FAILED (network, busy) also drops its old pin when the
 * place changed, because the old pin is now wrong, and is retried next time.
 */
export async function computeMemberGeo(
  db: Firestore,
  member: Partial<FamilyMember>,
  deps: GeocodeDeps = {},
  ctx: GeoContext = {},
): Promise<MemberGeoResult> {
  const geo: MemberGeo = {};
  const failed: string[] = [];
  let lookups = 0;
  for (const step of planGeoUpdate(member, ctx)) {
    if (step.action === 'keep') {
      geo[step.kind] = member.geo![step.kind];
    } else if (step.action === 'lookup') {
      lookups++;
      try {
        let point = await geocodePlace(db, step.query, deps);
        if (!point && step.query.fallback) {
          lookups++;
          point = await geocodePlace(db, step.query.fallback, deps);
        }
        // Keyed by the first query, so an unchanged place is kept next time without a lookup.
        if (point) geo[step.kind] = makePin(step.query, point);
      } catch (error) {
        failed.push(`${step.kind}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  return { geo, changed: !sameGeo(member.geo, geo), lookups, failed };
}
