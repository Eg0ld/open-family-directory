/**
 * A `limit` query parameter as a whole number from 1 to max: missing,
 * malformed, zero or negative gives the default, and anything larger gives max.
 */
export function queryLimit(raw: string | null, fallback: number, max: number): number {
  const n = Number.parseInt(raw ?? '', 10);
  if (!Number.isFinite(n) || n < 1) return Math.min(fallback, max);
  return Math.min(n, max);
}

/** Splits items into groups of at most size, for Firestore batches (500 writes each at most). */
export function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
