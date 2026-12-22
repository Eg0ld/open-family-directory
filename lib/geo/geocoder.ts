/**
 * Server-side geocoding with OpenStreetMap Nominatim, cached in Firestore.
 *
 * Nominatim's usage policy (https://operations.osmfoundation.org/policies/nominatim/):
 * an identifying User-Agent, at most 1 request per second, and cache results.
 * So: every lookup goes through `waitForSlot` (in-process spacing, plus a
 * shared Redis token bucket when Upstash is configured, see lib/geo/server.ts),
 * and every answer, including "not found", is stored in `geocodeCache` keyed by
 * the normalised place, so each place is looked up once for the whole family.
 *
 * Only city / region / country text reaches this module (lib/geo/places.ts),
 * and coordinates are rounded to city level before they are cached.
 *
 * No `@/` runtime imports here: scripts/backfill-member-geo.ts uses it with
 * its own Firestore handle.
 */

import { createHash } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { toCityLevelPoint, type PlaceQuery } from './places.ts';
import { geocoderUserAgent } from '../../family.config.ts';

export const GEOCODE_CACHE_COLLECTION = 'geocodeCache';

/** A "not found" is retried after this long, in case the text was fixed upstream. */
const NOT_FOUND_RETRY_MS = 30 * 24 * 60 * 60 * 1000;

const DEFAULT_BASE_URL = 'https://nominatim.openstreetmap.org';
// Nominatim requires an identifying User-Agent: "<appSlug>-directory/1.0 (private
// family directory; <siteUrl>)" from family.config.ts, or NOMINATIM_USER_AGENT.
const DEFAULT_USER_AGENT = geocoderUserAgent();
const MIN_INTERVAL_MS = 1100;

export interface GeocodeDeps {
  /** Resolves when a request may be sent. Defaults to in-process 1.1 s spacing. */
  waitForSlot?: () => Promise<void>;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

export interface CachedPlace {
  key: string;
  label: string;
  found: boolean;
  lat?: number;
  lng?: number;
  source: 'nominatim';
  fetchedAt: string;
}

let lastRequestAt = 0;
let chain: Promise<void> = Promise.resolve();

/** In-process spacing: one request per MIN_INTERVAL_MS from this instance. */
export function spacedSlot(): Promise<void> {
  const next = chain.then(async () => {
    const wait = lastRequestAt + MIN_INTERVAL_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastRequestAt = Date.now();
  });
  chain = next.catch(() => undefined);
  return next;
}

export function cacheDocId(key: string): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 40);
}

/** Build the Nominatim search URL. Structured when we have a city; never a street. */
export function nominatimUrl(query: PlaceQuery, baseUrl = process.env.NOMINATIM_BASE_URL || DEFAULT_BASE_URL): string {
  const params = new URLSearchParams({ format: 'jsonv2', limit: '1', addressdetails: '0', 'accept-language': 'en' });
  if (query.structured) {
    params.set('city', query.structured.city);
    if (query.structured.state) params.set('state', query.structured.state);
    if (query.structured.country) params.set('country', query.structured.country);
  } else {
    params.set('q', query.text ?? query.label);
  }
  const email = process.env.NOMINATIM_EMAIL;
  if (email) params.set('email', email);
  return `${baseUrl.replace(/\/+$/, '')}/search?${params.toString()}`;
}

/** One Nominatim request. Returns a city-level point, null for no match; throws on HTTP/network errors. */
export async function fetchNominatim(
  query: PlaceQuery,
  deps: GeocodeDeps = {},
): Promise<{ lat: number; lng: number } | null> {
  await (deps.waitForSlot ?? spacedSlot)();
  const res = await (deps.fetchImpl ?? fetch)(nominatimUrl(query), {
    headers: {
      'User-Agent': process.env.NOMINATIM_USER_AGENT || DEFAULT_USER_AGENT,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`Nominatim HTTP ${res.status}`);
  const body = (await res.json()) as Array<{ lat?: string; lon?: string }>;
  const hit = Array.isArray(body) ? body[0] : undefined;
  return hit ? toCityLevelPoint(hit.lat, hit.lon) : null;
}

/** Read a cached answer: a point, `null` for a fresh "not found", undefined for a miss. */
export async function readCachedPlace(
  db: Firestore,
  key: string,
  now = Date.now(),
): Promise<{ lat: number; lng: number } | null | undefined> {
  const snap = await db.collection(GEOCODE_CACHE_COLLECTION).doc(cacheDocId(key)).get();
  if (!snap.exists) return undefined;
  const c = snap.data() as CachedPlace;
  if (c.key !== key) return undefined; // hash collision guard
  if (c.found && typeof c.lat === 'number' && typeof c.lng === 'number') return { lat: c.lat, lng: c.lng };
  const age = now - Date.parse(c.fetchedAt || '');
  return Number.isFinite(age) && age < NOT_FOUND_RETRY_MS ? null : undefined;
}

/**
 * Cache-first geocode. Returns the city-level point or null (no match). Throws
 * only when Nominatim could not be asked (network, HTTP error, busy limiter);
 * those are not cached, so the next save or the backfill tries again.
 */
export async function geocodePlace(
  db: Firestore,
  query: PlaceQuery,
  deps: GeocodeDeps = {},
): Promise<{ lat: number; lng: number } | null> {
  const now = deps.now ?? Date.now;
  const cached = await readCachedPlace(db, query.key, now());
  if (cached !== undefined) return cached;

  const point = await fetchNominatim(query, deps);
  const entry: CachedPlace = {
    key: query.key,
    label: query.label,
    found: !!point,
    ...(point && { lat: point.lat, lng: point.lng }),
    source: 'nominatim',
    fetchedAt: new Date(now()).toISOString(),
  };
  await db.collection(GEOCODE_CACHE_COLLECTION).doc(cacheDocId(query.key)).set(entry);
  return point;
}
