/**
 * Text helpers for place handling. Pure, no imports, so places.ts and
 * burial.ts can both use them without importing each other in a cycle.
 */

// Letters NFKD does not decompose (Łeba, Øresund, Straße).
const EXTRA_FOLDS: Record<string, string> = {
  'ł': 'l', 'Ł': 'L', 'ø': 'o', 'Ø': 'O', 'đ': 'd', 'Đ': 'D', 'ß': 'ss', 'æ': 'ae', 'Æ': 'AE', 'œ': 'oe', 'Œ': 'OE', 'ı': 'i',
};

export function stripDiacritics(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '') // combining marks (accents)
    .replace(/[łŁøØđĐßæÆœŒı]/g, (c) => EXTRA_FOLDS[c] ?? c);
}

/** Case- and accent-insensitive form for comparisons. */
export function foldText(s: string): string {
  return stripDiacritics(s).toLowerCase().replace(/\s+/g, ' ').trim();
}

export function tidy(s: string): string {
  return s.normalize('NFKC').replace(/\s+/g, ' ').trim();
}

/** Lower-case, accent-free, punctuation-light form of one place part. */
export function normalizePart(s: string): string {
  return stripDiacritics(tidy(s))
    .toLowerCase()
    .replace(/[.'"’]/g, '') // dots, quotes, apostrophes
    .replace(/\s+/g, ' ')
    .replace(/^[\s,;:\-]+|[\s,;:\-]+$/g, '')
    .trim();
}

/** Normalised cache key for a list of place parts (empty parts dropped). */
export function normalizePlaceKey(parts: Array<string | null | undefined>): string {
  return parts
    .map((p) => (p ? normalizePart(p) : ''))
    .filter(Boolean)
    .join(', ');
}

const STREET_SUFFIXES = new Set([
  'street', 'avenue', 'ave', 'road', 'rd', 'boulevard', 'blvd', 'lane', 'ln',
  'drive', 'terrace', 'highway', 'hwy', 'parkway', 'pkwy',
]);
const UNIT_PREFIXES = new Set(['apt', 'apartment', 'suite', 'unit', 'floor', 'box', 'po', 'p.o.']);

/** True for a part that is (or contains) a street, unit, number or postcode. */
export function looksLikeStreet(part: string): boolean {
  const p = normalizePart(part);
  if (!p) return false;
  if (/\d/.test(p)) return true; // house numbers, postcodes, PO boxes, "Apt 4"
  if (p.includes('hospital')) return true;
  const words = p.split(' ');
  if (UNIT_PREFIXES.has(words[0])) return true;
  return words.length > 1 && STREET_SUFFIXES.has(words[words.length - 1]);
}

/**
 * Split free text on commas, drop empty and street-like parts, and keep the
 * last three (city, region, country): "Mount Sinai Hospital, New York, NY,
 * USA" -> ["New York", "NY", "USA"].
 */
export function cleanPlaceParts(text: string | null | undefined): string[] {
  if (!text) return [];
  return text
    .split(',')
    .map(tidy)
    .filter((p) => p && !looksLikeStreet(p))
    .slice(-3);
}

