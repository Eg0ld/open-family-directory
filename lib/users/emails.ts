/**
 * The email fields of a whitelist (`users`) record, as they are written.
 *
 * Every lookup that decides who may sign in compares LOWERCASED, trimmed
 * addresses (lib/api-auth.ts findWhitelistUser, lib/auth/whitelist.ts). The
 * admin routes used to store what was typed, so a member entered as
 * `Jane@Gmail.com` could never be matched and was locked out, and the
 * duplicate check missed them. Every route that writes one of these fields
 * goes through here, so what is stored is what is looked up.
 *
 * Pure, so tests/unit can run it.
 */

import { normalizeEmail } from '../auth/whitelist.ts';

export const USER_EMAIL_FIELDS = ['email', 'email2', 'email3'] as const;
export type UserEmailField = (typeof USER_EMAIL_FIELDS)[number];

// Each domain label excludes dots, so a long run of dots can't be split between the parts many ways (ReDoS).
const EMAIL_SHAPE = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/;

export type UserEmailsResult =
  | { ok: true; emails: Partial<Record<UserEmailField, string>> }
  | { ok: false; error: string };

/**
 * The email fields present in `body`, lowercased and trimmed.
 *
 * A field that is absent (undefined) is left out, so an update leaves it
 * alone. null or '' is kept as '' (an update clears it), except for `email`,
 * which may not be empty. Anything that is not text, or not shaped like an
 * address, is refused with a message naming the field.
 */
export function normalizeUserEmails(body: Record<string, unknown>): UserEmailsResult {
  const emails: Partial<Record<UserEmailField, string>> = {};
  for (const field of USER_EMAIL_FIELDS) {
    const raw = body[field];
    if (raw === undefined) continue;
    if (raw !== null && typeof raw !== 'string') {
      return { ok: false, error: `${field} must be text` };
    }
    const value = normalizeEmail(raw);
    if (!value && field === 'email') {
      return { ok: false, error: 'email cannot be empty' };
    }
    if (value && !EMAIL_SHAPE.test(value)) {
      return { ok: false, error: `${field} is not a valid email address` };
    }
    emails[field] = value;
  }
  return { ok: true, emails };
}

/**
 * The first of these addresses that is on another member's record, in any of
 * its email fields, or null. An address on two records would sign its owner
 * in as whichever is found first.
 */
export async function addressTaken(
  addresses: Iterable<string | undefined>,
  holders: (field: UserEmailField, address: string) => Promise<{ id: string }[]>,
  exceptId?: string
): Promise<string | null> {
  for (const address of new Set(addresses)) {
    if (!address) continue;
    for (const field of USER_EMAIL_FIELDS) {
      if ((await holders(field, address)).some(({ id }) => id !== exceptId)) return address;
    }
  }
  return null;
}

export interface EmailFix {
  id: string;
  field: UserEmailField;
  from: string;
  to: string;
}

export interface EmailBackfillPlan {
  /** Fields to rewrite, lowercased and trimmed. */
  fixes: EmailFix[];
  /**
   * Fields NOT rewritten: the lowercased address is already on another
   * record, so rewriting would make sign-in pick either record. Resolve by
   * hand.
   */
  collisions: Array<EmailFix & { otherIds: string[] }>;
  /** Fields holding something other than text. Reported, never touched. */
  notText: Array<{ id: string; field: UserEmailField }>;
}

/** What scripts/normalize-user-emails.ts would change in the `users` records. */
export function planEmailBackfill(records: Array<{ id: string; data: Record<string, unknown> }>): EmailBackfillPlan {
  const owners = new Map<string, Set<string>>();
  for (const { id, data } of records) {
    for (const field of USER_EMAIL_FIELDS) {
      const address = normalizeEmail(data[field]);
      if (!address) continue;
      if (!owners.has(address)) owners.set(address, new Set());
      owners.get(address)!.add(id);
    }
  }

  const plan: EmailBackfillPlan = { fixes: [], collisions: [], notText: [] };
  for (const { id, data } of records) {
    for (const field of USER_EMAIL_FIELDS) {
      const raw = data[field];
      if (raw === undefined || raw === null) continue;
      if (typeof raw !== 'string') {
        plan.notText.push({ id, field });
        continue;
      }
      const to = normalizeEmail(raw);
      if (to === raw) continue;
      const otherIds = [...(owners.get(to) ?? [])].filter((other) => other !== id);
      if (to && otherIds.length > 0) plan.collisions.push({ id, field, from: raw, to, otherIds });
      else plan.fixes.push({ id, field, from: raw, to });
    }
  }
  return plan;
}

/** The address in `value`, lowercased and trimmed, if it is shaped like one; otherwise ''. */
export function usableEmail(value: unknown): string {
  const address = normalizeEmail(value);
  return EMAIL_SHAPE.test(address) ? address : '';
}

/** "j***@gmail.com": enough to recognise an address in a terminal, not to copy it. */
export function maskEmail(address: string): string {
  const at = address.lastIndexOf('@');
  if (at < 1) return address ? `${address[0]}***` : '';
  return `${address[0]}***${address.slice(at)}`;
}
