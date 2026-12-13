/**
 * Which pins the family map shows. Pure, so it is unit-tested and the map
 * component only draws what this returns.
 */

import type { FamilyMember, GeoKind, GeoPin } from '@/types';
import { foldText as fold, isDeceased } from './places.ts';
import { effectiveBurial } from './burial.ts';

export interface MapFilters {
  /** Where living members live now (current address, city level). */
  living: boolean;
  /** Where members who have passed died. */
  passed: boolean;
  /** Where members were born. */
  born: boolean;
  /** Where members who have passed are buried (the cemetery's city). */
  buried?: boolean;
  /** Optional "born in" narrowing: only people whose birthPlace matches. */
  bornIn?: string;
}

export const DEFAULT_MAP_FILTERS: MapFilters = { living: true, passed: true, born: false, buried: false, bornIn: '' };

export interface MapPin {
  member: FamilyMember;
  kind: GeoKind;
  pin: GeoPin;
}

export interface MapGroup {
  lat: number;
  lng: number;
  label: string;
  kinds: GeoKind[];
  pins: MapPin[];
}

/** Case- and accent-insensitive "birthPlace contains needle"; empty needle matches all. */
export function matchesBornIn(birthPlace: string | undefined, needle: string | undefined): boolean {
  const n = fold(needle ?? '');
  if (!n) return true;
  return fold(birthPlace ?? '').includes(n);
}

/** The pins to draw for the current filters. Hidden members never appear. */
export function selectPins(members: FamilyMember[], filters: MapFilters): MapPin[] {
  const out: MapPin[] = [];
  for (const member of members) {
    if (member.hideFromMap) continue;
    const geo = member.geo;
    if (!geo) continue;
    if (!matchesBornIn(member.birthPlace, filters.bornIn)) continue;
    const deceased = isDeceased(member);
    if (filters.living && !deceased && geo.home) out.push({ member, kind: 'home', pin: geo.home });
    if (filters.passed && deceased && geo.death) out.push({ member, kind: 'death', pin: geo.death });
    if (filters.born && geo.birth) out.push({ member, kind: 'birth', pin: geo.birth });
    if (filters.buried && deceased && geo.burial) out.push({ member, kind: 'burial', pin: geo.burial });
  }
  return out;
}

const KIND_ORDER: GeoKind[] = ['home', 'death', 'burial', 'birth'];

/**
 * One marker per city: pins at the same rounded point share a group, so a
 * city with twelve relatives is one marker with a list, not twelve stacked.
 */
export function groupPins(pins: MapPin[]): MapGroup[] {
  const groups = new Map<string, MapGroup>();
  for (const p of pins) {
    const id = `${p.pin.lat},${p.pin.lng}`;
    let g = groups.get(id);
    if (!g) {
      g = { lat: p.pin.lat, lng: p.pin.lng, label: p.pin.label, kinds: [], pins: [] };
      groups.set(id, g);
    }
    if (!g.kinds.includes(p.kind)) g.kinds.push(p.kind);
    g.pins.push(p);
  }
  const name = (m: FamilyMember) => `${m.lastName} ${m.firstName}`.toLowerCase();
  for (const g of groups.values()) {
    g.kinds.sort((a, b) => KIND_ORDER.indexOf(a) - KIND_ORDER.indexOf(b));
    g.pins.sort(
      (a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || name(a.member).localeCompare(name(b.member)),
    );
  }
  return [...groups.values()].sort((a, b) => b.pins.length - a.pins.length || a.label.localeCompare(b.label));
}

/** Drop the pins of a member who chose to be hidden. GET /api/family applies it server-side. */
export function withoutHiddenGeo(member: FamilyMember): FamilyMember {
  if (!member.hideFromMap || !member.geo) return member;
  const copy = { ...member };
  delete copy.geo;
  return copy;
}

/**
 * An address with the street and postal code taken out: city, region and
 * country stay, the same level the map's pins show.
 */
export function cityOnlyAddress<A extends object>(address: A): A {
  const copy = { ...address } as Record<string, unknown>;
  delete copy.street;
  delete copy.zip;
  delete copy.postalCode;
  return copy as A;
}

/**
 * "Hide me from the map" also keeps a member's street address from the
 * other members: the map never showed more than the city, so a person who
 * asked not to be placed on it should not be findable to the door from the
 * directory either. GET /api/family (the member's address) and
 * /api/family/linked-profiles (a linked profile's address, which the
 * directory shows when the member has none) apply this for every caller but
 * admins, who edit the full record.
 */
export function withoutHiddenStreet<T extends { hideFromMap?: boolean; address?: object }>(member: T): T {
  if (!member.hideFromMap || !member.address) return member;
  return { ...member, address: cityOnlyAddress(member.address) };
}

const KIND_NOTE: Record<GeoKind, string> = {
  home: 'lives here',
  death: 'passed here',
  burial: 'buried here',
  birth: 'born here',
};

/**
 * The note shown after a name in a popup or the list of places. A burial pin
 * names the cemetery (the pin itself is only the city): "buried here, Mount
 * Hebron Cemetery". Never the section, row or plot.
 */
export function pinNote(p: Pick<MapPin, 'member' | 'kind'>): string {
  if (p.kind === 'burial') {
    const cemetery = effectiveBurial(p.member)?.cemetery;
    if (cemetery) return `${KIND_NOTE.burial}, ${cemetery}`;
  }
  return KIND_NOTE[p.kind];
}
