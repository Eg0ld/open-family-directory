/**
 * Bulk import of people allowed to sign in (User Management → Bulk Import).
 *
 * An imported person gets a whitelist record and NO sign-in account and NO
 * password. They make their own account the way everyone else does: "Sign in
 * with Google", or sign up with their email and a password of their choosing
 * and click the verification link. link-account then ties that account to
 * the record made here, by its verified email.
 *
 * The import used to create a Firebase account per row with a password (one
 * shared `defaultPassword`, a per-row one from the CSV, or a random one
 * nobody was told). A shared password is a key to every imported account; a
 * random one left an account its owner could not open, squatting on their
 * address. Any `password` or `defaultPassword` sent now is ignored.
 *
 * Pure, so tests/unit can run it.
 */

import { normalizeEmail } from '../auth/whitelist.ts';

export interface ImportRecord {
  firstName: string;
  lastName: string;
  email: string;
  role: 'user';
  mailingList: true;
  hasAccount: false;
  createdAt: string;
  createdBy: 'bulk-import';
  [optional: string]: unknown;
}

export interface ImportPlan {
  records: ImportRecord[];
  /** One line per row not imported. Row numbers, not names or addresses. */
  skipped: string[];
}

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const OPTIONAL_TEXT = ['middleName', 'nickname', 'phone1', 'phone2', 'birthday', 'notes'] as const;
const MAX_TEXT = 500;

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, MAX_TEXT) : '';
}

/**
 * Turn the uploaded rows into whitelist records.
 * `takenEmails`: every address already on the list (email, email2, email3),
 * normalized. A row whose address is taken, or repeats an earlier row, is
 * skipped: one address must lead to one record.
 */
export function planBulkImport(rows: unknown, takenEmails: Iterable<string>, now: string): ImportPlan {
  const taken = new Set(takenEmails);
  const plan: ImportPlan = { records: [], skipped: [] };
  if (!Array.isArray(rows)) return plan;

  rows.forEach((row, index) => {
    const label = `Row ${index + 1}`;
    if (typeof row !== 'object' || row === null) {
      plan.skipped.push(`${label}: not a record`);
      return;
    }
    const source = row as Record<string, unknown>;
    const firstName = text(source.firstName);
    const lastName = text(source.lastName);
    const email = normalizeEmail(source.email);
    if (!firstName || !lastName || !email) {
      plan.skipped.push(`${label}: first name, last name and email are required`);
      return;
    }
    if (!EMAIL_SHAPE.test(email)) {
      plan.skipped.push(`${label}: the email address is not valid`);
      return;
    }

    const extra = [normalizeEmail(source.email2), normalizeEmail(source.email3)].filter(
      (address) => address && EMAIL_SHAPE.test(address)
    );
    if ([email, ...extra].some((address) => taken.has(address))) {
      plan.skipped.push(`${label}: already on the list`);
      return;
    }

    const record: ImportRecord = {
      firstName,
      lastName,
      email,
      role: 'user',
      mailingList: true,
      hasAccount: false,
      createdAt: now,
      createdBy: 'bulk-import',
    };
    for (const key of OPTIONAL_TEXT) {
      const value = text(source[key]);
      if (value) record[key] = value;
    }
    if (extra[0]) record.email2 = extra[0];
    if (extra[1]) record.email3 = extra[1];
    if (typeof source.address === 'object' && source.address !== null && !Array.isArray(source.address)) {
      const address = Object.fromEntries(
        Object.entries(source.address as Record<string, unknown>)
          .filter(([key]) => ['street', 'city', 'region', 'postalCode', 'country'].includes(key))
          .map(([key, value]) => [key, text(value)])
          .filter(([, value]) => value)
      );
      if (Object.keys(address).length > 0) record.address = address;
    }

    plan.records.push(record);
    [email, ...extra].forEach((address) => taken.add(address));
  });

  return plan;
}
