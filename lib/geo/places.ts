/**
 * Place handling for the family map. Pure functions only (no Firestore, no
 * network) so they run under `node --test` and in scripts.
 *
 * PRIVACY: the map is city level, always. Two rules enforce it:
 *  1. Only city / region / country text is ever sent to the geocoder, and for
 *     a burial the cemetery's name, a public place (lib/geo/burial.ts).
 *     Address `street` and `zip` are never read here, and any comma-separated
 *     part of a free-text place that looks like a street, a house number or a
 *     postal code is dropped before the query is built (cleanPlaceParts).
 *  2. Whatever the geocoder returns is rounded to CITY_LEVEL_DECIMALS before
 *     it is stored, so even a too-precise answer cannot become a street pin.
 */

import type { FamilyMember, GeoKind, GeoPin, MemberGeo, User } from '@/types';
import { cleanPlaceParts, looksLikeStreet, normalizePlaceKey, tidy } from './text.ts';
import { burialPlaceQuery, effectiveBurial } from './burial.ts';

export { cleanPlaceParts, foldText, looksLikeStreet, normalizePlaceKey, stripDiacritics } from './text.ts';

/** 1 decimal place is about 11 km of latitude: a city, never a street. */
export const CITY_LEVEL_DECIMALS = 1;

export interface PlaceQuery {
  /** Normalised "city, region, country": the cache key and the change marker. */
  key: string;
  /** What the person typed, minus anything street-like. Shown on the map. */
  label: string;
  /** Structured query (from `address`): city is required. */
  structured?: { city: string; state?: string; country?: string };
  /** Free-text query (from birthPlace / deathPlace / burial). */
  text?: string;
  /** Asked when this query finds nothing; the pin keeps this query's key and label. */
  fallback?: PlaceQuery;
}

/** City-level query for a free-text place, or null if nothing usable is left. */
export function placeFromText(text: string | null | undefined): PlaceQuery | null {
  const parts = cleanPlaceParts(text);
  if (parts.length === 0) return null;
  const label = parts.join(', ');
  return { key: normalizePlaceKey(parts), label, text: label };
}

/** City-level query for an `address`. Needs a city; street and zip are ignored. */
export function placeFromAddress(address: FamilyMember['address'] | null | undefined): PlaceQuery | null {
  if (!address) return null;
  const clean = (v?: string) => (v && !looksLikeStreet(v) ? tidy(v) : '');
  const city = clean(address.city);
  if (!city) return null;
  const state = clean(address.state);
  const country = clean(address.country);
  const parts = [city, state, country].filter(Boolean);
  return {
    key: normalizePlaceKey(parts),
    label: parts.join(', '),
    structured: { city, ...(state && { state }), ...(country && { country }) },
  };
}

/** deathDate may be a date or a placeholder like "Unknown"; any value means passed. */
export function isDeceased(member: Pick<FamilyMember, 'deathDate'>): boolean {
  return String(member.deathDate ?? '').trim() !== '';
}

/**
 * Facts from outside the member record. `linkedAddress` is the address on the
 * user profile linked to this member (User.familyMemberId), used for the home
 * pin when the member record itself has no city.
 */
export interface GeoContext {
  linkedAddress?: FamilyMember['address'];
}

/** A User profile address in the member-address shape (region -> state; street/zip dropped). */
export function userAddressToMemberAddress(address: User['address'] | null | undefined): FamilyMember['address'] | undefined {
  if (!address) return undefined;
  const out: NonNullable<FamilyMember['address']> = {};
  if (address.city) out.city = address.city;
  if (address.region) out.state = address.region;
  if (address.country) out.country = address.country;
  return out.city ? out : undefined;
}

/**
 * The home fallback from the user profiles linked to a member: the first
 * (by id, so it is stable) whose address yields a city.
 */
export function pickLinkedAddress(
  users: Array<Pick<User, 'id' | 'address'>>,
): FamilyMember['address'] | undefined {
  for (const u of [...users].sort((a, b) => a.id.localeCompare(b.id))) {
    const addr = userAddressToMemberAddress(u.address);
    if (addr && placeFromAddress(addr)) return addr;
  }
  return undefined;
}

/**
 * The place each pin kind should come from. Home is the CURRENT address, so
 * it only applies to the living (the member's own address, else the linked
 * user profile's); death and burial pins only to those who have passed.
 */
export function placeQueryFor(kind: GeoKind, member: Partial<FamilyMember>, ctx: GeoContext = {}): PlaceQuery | null {
  const deceased = isDeceased(member);
  switch (kind) {
    case 'home':
      return deceased ? null : placeFromAddress(member.address) ?? placeFromAddress(ctx.linkedAddress);
    case 'birth':
      return placeFromText(member.birthPlace);
    case 'death':
      return deceased ? placeFromText(member.deathPlace) : null;
    case 'burial':
      return deceased ? burialPlaceQuery(effectiveBurial(member)) : null;
  }
}

export const GEO_KINDS: GeoKind[] = ['home', 'birth', 'death', 'burial'];

export type GeoStep =
  | { kind: GeoKind; action: 'keep' }
  | { kind: GeoKind; action: 'remove' }
  | { kind: GeoKind; action: 'lookup'; query: PlaceQuery };

/**
 * What a save needs to do to the member's pins: keep a pin whose place text is
 * unchanged, look up a new or changed place, remove one whose place is gone.
 * Kinds with neither a pin nor a place are omitted.
 */
export function planGeoUpdate(member: Partial<FamilyMember>, ctx: GeoContext = {}): GeoStep[] {
  const steps: GeoStep[] = [];
  for (const kind of GEO_KINDS) {
    const query = placeQueryFor(kind, member, ctx);
    const current = member.geo?.[kind];
    if (!query) {
      if (current) steps.push({ kind, action: 'remove' });
    } else if (current && current.key === query.key) {
      steps.push({ kind, action: 'keep' });
    } else {
      steps.push({ kind, action: 'lookup', query });
    }
  }
  return steps;
}

/** Round one coordinate to city level (and turn -0 into 0). */
export function roundToCityLevel(value: number): number {
  const f = 10 ** CITY_LEVEL_DECIMALS;
  const r = Math.round(value * f) / f;
  return Object.is(r, -0) ? 0 : r;
}

/** Validate and round a geocoder answer; null for anything out of range. */
export function toCityLevelPoint(lat: unknown, lng: unknown): { lat: number; lng: number } | null {
  const la = typeof lat === 'string' ? Number(lat) : lat;
  const lo = typeof lng === 'string' ? Number(lng) : lng;
  if (typeof la !== 'number' || typeof lo !== 'number') return null;
  if (!Number.isFinite(la) || !Number.isFinite(lo)) return null;
  if (la < -90 || la > 90 || lo < -180 || lo > 180) return null;
  return { lat: roundToCityLevel(la), lng: roundToCityLevel(lo) };
}

/** Build the stored pin for a query and a (rounded) point. */
export function makePin(query: PlaceQuery, point: { lat: number; lng: number }): GeoPin {
  return { key: query.key, label: query.label, lat: point.lat, lng: point.lng };
}

/** True when two geo objects hold the same pins. */
export function sameGeo(a: MemberGeo | undefined, b: MemberGeo | undefined): boolean {
  for (const kind of GEO_KINDS) {
    const x = a?.[kind];
    const y = b?.[kind];
    if (!x && !y) continue;
    if (!x || !y) return false;
    if (x.key !== y.key || x.label !== y.label || x.lat !== y.lat || x.lng !== y.lng) return false;
  }
  return true;
}
