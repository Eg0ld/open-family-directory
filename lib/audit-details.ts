/**
 * What goes into an audit record's `details`, and what never does.
 *
 * An audit record answers who did what to which record, and when. It is not
 * a second copy of the directory: it holds record ids, the NAMES of the
 * fields that changed, counts, and a role change's before and after. It
 * never holds the values (names, addresses, phone numbers, dates,
 * passwords), so reading the log, or leaking it, discloses nothing the
 * action itself did not. Two records keep a before and after: a role change
 * and the monthly-email switch (lib/users/mailing-change.ts).
 *
 * Pure, so tests/unit can run it.
 */

/** Keys whose mere presence is not worth recording (bookkeeping, identifiers). */
const NOT_A_CHANGE = new Set(['userId', 'memberId', 'id', 'updatedAt', 'updatedBy', 'createdAt', 'createdBy', 'mailingListChangedAt', 'mailingListChangedBy']);

/**
 * The names of the fields a request set, sorted. Values are dropped.
 * `undefined` means "not sent", so it is not a change.
 */
export function changedFieldNames(input: unknown): string[] {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return [];
  return Object.entries(input as Record<string, unknown>)
    .filter(([key, value]) => value !== undefined && !NOT_A_CHANGE.has(key))
    .map(([key]) => key)
    .sort();
}

/** A role as stored: anything that is not 'admin' is an ordinary member. */
export function roleOf(value: unknown): 'admin' | 'user' {
  return value === 'admin' ? 'admin' : 'user';
}

export interface RoleChange {
  from: 'admin' | 'user';
  to: 'admin' | 'user';
  kind: 'promotion' | 'demotion';
}

/**
 * The role change an update makes, or null if it makes none. `requested`
 * undefined means the update did not touch the role.
 */
export function roleChange(current: unknown, requested: unknown): RoleChange | null {
  if (requested === undefined) return null;
  const from = roleOf(current);
  const to = roleOf(requested);
  if (from === to) return null;
  return { from, to, kind: to === 'admin' ? 'promotion' : 'demotion' };
}

const MAX_IDS = 50;

/** A list of record ids for an audit record: capped, with the true count kept. */
export function idList(ids: readonly unknown[]): { count: number; ids: string[]; truncated?: true } {
  const clean = ids.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 128);
  return clean.length > MAX_IDS
    ? { count: clean.length, ids: clean.slice(0, MAX_IDS), truncated: true }
    : { count: clean.length, ids: clean };
}

/**
 * Details reduced to what may be stored: strings are cut to a short length
 * and anything that looks like an email address inside one is masked, so a
 * caller that passes an error message cannot put an address in the log.
 */
export function safeDetails(details: Record<string, unknown>): Record<string, unknown> {
  const mask = (text: string) =>
    text.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]').slice(0, 300);
  const clean = (value: unknown, depth: number): unknown => {
    if (typeof value === 'string') return mask(value);
    if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value;
    if (Array.isArray(value)) return depth > 2 ? '[…]' : value.slice(0, MAX_IDS).map((v) => clean(v, depth + 1));
    if (typeof value === 'object' && value !== null) {
      if (depth > 2) return '[…]';
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
          .filter(([, v]) => v !== undefined)
          .map(([k, v]) => [k, clean(v, depth + 1)])
      );
    }
    return undefined;
  };
  return clean(details, 0) as Record<string, unknown>;
}
