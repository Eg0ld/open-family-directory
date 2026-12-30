/**
 * Burial details (cemetery, plot, the name on the stone) for yahrzeit visits.
 * Pure functions only, so they run under `node --test` and in scripts.
 *
 * The map pin for a burial is CITY level, like every other pin. It is looked
 * up from the cemetery's name with its town first, because a town's name alone
 * can be ambiguous (two Mission Hills in California, miles apart) where the
 * cemetery's is not; then from the town alone if the cemetery is not found.
 * A cemetery is a public place, so its name is the only addition; the
 * section, row and plot never leave, and the answer is rounded to city level
 * either way (lib/geo/places.ts).
 */

import type { BurialInfo, FamilyMember } from '@/types';
import { foldText, looksLikeStreet, normalizePlaceKey, tidy } from './text.ts';

export const BURIAL_FIELDS = [
  'cemetery', 'city', 'region', 'country', 'section', 'row', 'plot', 'hebrewName', 'notes',
] as const satisfies ReadonlyArray<keyof BurialInfo>;

const MAX_LEN: Record<keyof BurialInfo, number> = {
  cemetery: 200, city: 120, region: 120, country: 120,
  section: 60, row: 60, plot: 60, hebrewName: 200, notes: 1000,
};

/**
 * Validate a burial object from a request body: strings only, trimmed,
 * length-capped, unknown keys and empty values dropped. Null when nothing is left.
 */
export function cleanBurial(input: unknown): BurialInfo | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const src = input as Record<string, unknown>;
  const out: BurialInfo = {};
  for (const field of BURIAL_FIELDS) {
    const v = src[field];
    if (typeof v !== 'string') continue;
    // notes may keep line breaks; everything else is one line
    const t = field === 'notes' ? v.normalize('NFKC').trim() : tidy(v);
    if (t) out[field] = t.slice(0, MAX_LEN[field]);
  }
  return Object.keys(out).length ? out : null;
}

// A first comma part naming a burial ground rather than a town.
const CEMETERY_RE =
  /\b(cemetery|cemetary|cemeteries|memorial|mausoleum|necropolis|beth olam|beit olam|bet olam|chevra|kadisha|burial|friedhof|cimetiere|cementerio|cimitero|hakvarot|kvarot|har ha\w+|gardens)\b/;

/** True when a place part names a cemetery ("Mount Hebron Cemetery", "Har HaMenuchot"). */
export function looksLikeCemetery(part: string): boolean {
  return CEMETERY_RE.test(foldText(part));
}

/**
 * Turn a legacy free-text burialPlace into structured fields.
 *   "Mount Hebron Cemetery, Queens, NY, USA" -> cemetery + city/region/country
 *   "Jerusalem, Israel"                       -> city + country
 * Anything that does not parse cleanly is kept whole in `notes`, so nothing
 * the family typed is lost.
 */
export function parseLegacyBurialPlace(text: string | null | undefined): BurialInfo | null {
  const original = tidy(text ?? '');
  if (!original) return null;
  const parts = original.split(',').map(tidy).filter(Boolean);
  if (parts.length === 0) return null;

  const out: BurialInfo = {};
  let rest = parts;
  if (looksLikeCemetery(parts[0])) {
    out.cemetery = parts[0];
    rest = parts.slice(1);
  }
  const place = rest.filter((p) => !looksLikeStreet(p) && !looksLikeCemetery(p));
  const lossy = place.length !== rest.length || place.length > 3;
  const [city, a, b] = place.slice(-3);
  if (city) out.city = city;
  if (place.length >= 3) {
    out.region = a;
    out.country = b;
  } else if (a) {
    // "Queens, NY" vs "Haifa, Israel": a two-letter code is a state/region.
    if (/^[A-Za-z]{2}$/.test(a.replace(/\./g, ''))) out.region = a;
    else out.country = a;
  }
  if (lossy || (!out.cemetery && !out.city)) out.notes = original;
  return cleanBurial(out);
}

/** The burial details to use: the structured field, else the parsed legacy text. */
export function effectiveBurial(member: Pick<FamilyMember, 'burial' | 'burialPlace'>): BurialInfo | null {
  return cleanBurial(member.burial) ?? parseLegacyBurialPlace(member.burialPlace);
}

/** "City, Region, Country" of a burial (no cemetery), or ''. */
export function formatBurialTown(b: BurialInfo | null | undefined): string {
  return b ? [b.city, b.region, b.country].filter(Boolean).join(', ') : '';
}

/** "Cemetery, City, Region, Country", or ''. */
export function formatBurialPlace(b: BurialInfo | null | undefined): string {
  return b ? [b.cemetery, formatBurialTown(b)].filter(Boolean).join(', ') : '';
}

/** "Section B, Row 4, Plot 12", or ''. */
export function formatBurialPlot(b: BurialInfo | null | undefined): string {
  if (!b) return '';
  return [b.section && `Section ${b.section}`, b.row && `Row ${b.row}`, b.plot && `Plot ${b.plot}`]
    .filter(Boolean)
    .join(', ');
}

interface BurialQuery {
  key: string;
  label: string;
  text: string;
  fallback?: { key: string; label: string; text: string };
}

/**
 * The geocoder query for a burial: "cemetery, city, region, country" when
 * there is a cemetery, with the town alone as its fallback; otherwise the
 * town. Needs a city. The label is always the town, as the map shows it.
 */
export function burialPlaceQuery(b: BurialInfo | null | undefined): BurialQuery | null {
  if (!b?.city || looksLikeStreet(b.city)) return null;
  const parts = [b.city, b.region, b.country].filter((p): p is string => !!p && !looksLikeStreet(p));
  const label = parts.join(', ');
  const town = { key: normalizePlaceKey(parts), label, text: label };
  const cemetery = tidy(b.cemetery ?? '');
  if (!cemetery || looksLikeStreet(cemetery)) return town;
  const withCemetery = [cemetery, ...parts];
  return { key: normalizePlaceKey(withCemetery), label, text: withCemetery.join(', '), fallback: town };
}

/** Does a seed's free-text burial place agree with what the member has stored? */
export function burialMatchesText(text: string | null | undefined, member: Pick<FamilyMember, 'burial' | 'burialPlace'>): boolean {
  const t = foldText(text ?? '');
  if (!t) return true;
  if (foldText(member.burialPlace ?? '') === t) return true;
  const stored = effectiveBurial(member);
  if (!stored) return false;
  if (foldText(formatBurialPlace(stored)) === t) return true;
  return foldText(formatBurialPlace(parseLegacyBurialPlace(text))) === foldText(formatBurialPlace(stored));
}
