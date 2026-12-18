/** When GET /api/family may serve its cached copy (lib/family-cache.ts). Pure, for tests/unit. */

export const FAMILY_CACHE_TTL_MS = 2 * 60 * 1000;

export function isFamilyCacheFresh(cache: {
  cachedAt: number;
  cachedVersion: number | null;
  currentVersion: number | null;
  now: number;
  ttlMs?: number;
}): boolean {
  const { cachedAt, cachedVersion, currentVersion, now } = cache;
  const ttlMs = cache.ttlMs ?? FAMILY_CACHE_TTL_MS;
  if (currentVersion === null || cachedVersion === null) return false;
  return cachedVersion === currentVersion && now - cachedAt < ttlMs;
}
