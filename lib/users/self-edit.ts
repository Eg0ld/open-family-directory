/**
 * What a member may change about themselves from the My details screen, and
 * how each value is checked. The server applies only what this returns.
 *
 * A member edits their own family record (names, birth, contact details) and
 * one account setting (the monthly email). Everything that places them in the
 * tree (parents, spouses, gender, dates of death, burial) and everything that
 * decides who may sign in (the account's email addresses, the role) stays
 * with an admin: a member who could add an address could let anyone in, and
 * one who could change a parent could rearrange the tree for everyone.
 *
 * Plain TypeScript with no imports beyond types, so tests/unit can run it.
 */

import type { FamilyMember, User } from '../../types/index.ts';
import { mailingOn } from './mailing-change.ts';

/** The family-record fields a member may change, with their longest allowed length. */
export const SELF_MEMBER_TEXT_FIELDS = {
  firstName: 80,
  middleName: 80,
  lastName: 80,
  maidenName: 80,
  previousName: 80,
  birthPlace: 120,
  email: 254,
  phone: 40,
  cell: 40,
} as const;

export type SelfMemberTextField = keyof typeof SELF_MEMBER_TEXT_FIELDS;

export const SELF_ADDRESS_FIELDS = ['street', 'city', 'state', 'zip', 'country'] as const;
export type SelfAddressField = (typeof SELF_ADDRESS_FIELDS)[number];
const ADDRESS_MAX = 120;

/** A name the record must always have. */
const REQUIRED: ReadonlySet<SelfMemberTextField> = new Set(['firstName', 'lastName']);

export interface SelfMemberValues {
  firstName?: string;
  middleName?: string;
  lastName?: string;
  maidenName?: string;
  previousName?: string;
  birthDate?: string;
  birthPlace?: string;
  email?: string;
  phone?: string;
  cell?: string;
  address?: Partial<Record<SelfAddressField, string>>;
}

export interface SelfEditRequest {
  member?: SelfMemberValues;
  account?: { mailingList?: boolean };
}

/**
 * The parsed change. `member` holds each changed field's new value; an empty
 * string means "clear it". `address` is the whole new address, or null to
 * remove it. Only fields that differ from the current record appear.
 */
export interface SelfEditPlan {
  member: Partial<Record<SelfMemberTextField | 'birthDate', string>> & {
    address?: Partial<Record<SelfAddressField, string>> | null;
  };
  account: { mailingList?: boolean };
}

export type SelfEditResult = { ok: true; plan: SelfEditPlan } | { ok: false; errors: string[] };

const LABELS: Record<SelfMemberTextField | 'birthDate', string> = {
  firstName: 'First name',
  middleName: 'Middle name',
  lastName: 'Last name',
  maidenName: 'Maiden name',
  previousName: 'Previous last name',
  birthDate: 'Date of birth',
  birthPlace: 'Place of birth',
  email: 'Email',
  phone: 'Phone',
  cell: 'Cell',
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE = /^[0-9+().\-\s]*(?:(?:ext\.?|x)\s*[0-9]+)?$/i;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Trimmed, control characters removed. */
export function cleanText(value: string): string {
  return value.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** A real calendar date written YYYY-MM-DD, not after `today` (also YYYY-MM-DD). */
export function isPastOrTodayDate(value: string, today: string): boolean {
  const m = DATE.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return false;
  if (y < 1800) return false;
  return value <= today;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sameAddress(
  a: Partial<Record<SelfAddressField, string>> | null | undefined,
  b: Partial<Record<SelfAddressField, string>> | null | undefined
): boolean {
  return SELF_ADDRESS_FIELDS.every((k) => (a?.[k] ?? '') === (b?.[k] ?? ''));
}

/**
 * Checks a My details save against the member's current record and account.
 * Refuses the whole save on any problem, naming each, so nothing is half
 * written. A key it does not know is a problem too: the screen never sends
 * one, so it means a caller trying a field that is an admin's.
 */
export function planSelfEdit(
  body: unknown,
  current: { member: Partial<FamilyMember> | null; account: Partial<User> },
  today: string
): SelfEditResult {
  const errors: string[] = [];
  const plan: SelfEditPlan = { member: {}, account: {} };

  if (!isPlainObject(body)) return { ok: false, errors: ['Nothing to save.'] };
  for (const key of Object.keys(body)) {
    if (key !== 'member' && key !== 'account') errors.push(`"${key}" can't be changed here.`);
  }

  const member = body.member;
  if (member !== undefined) {
    if (!isPlainObject(member)) {
      errors.push('Your details could not be read.');
    } else if (!current.member) {
      errors.push('Your account is not linked to a family record yet. Ask an admin to link it.');
    } else if (current.member.deathDate) {
      errors.push('This family record is marked as someone who has passed away, so only an admin can change it.');
    } else {
      const allowed = new Set<string>([...Object.keys(SELF_MEMBER_TEXT_FIELDS), 'birthDate', 'address']);
      for (const key of Object.keys(member)) {
        if (!allowed.has(key)) errors.push(`"${key}" can only be changed by an admin.`);
      }

      for (const field of Object.keys(SELF_MEMBER_TEXT_FIELDS) as SelfMemberTextField[]) {
        if (!(field in member)) continue;
        const raw = member[field];
        if (typeof raw !== 'string') {
          errors.push(`${LABELS[field]} must be text.`);
          continue;
        }
        const value = field === 'email' ? raw.trim().toLowerCase() : cleanText(raw);
        if (value.length > SELF_MEMBER_TEXT_FIELDS[field]) {
          errors.push(`${LABELS[field]} is too long (at most ${SELF_MEMBER_TEXT_FIELDS[field]} characters).`);
          continue;
        }
        if (REQUIRED.has(field) && !value) {
          errors.push(`${LABELS[field]} can't be empty.`);
          continue;
        }
        if (field === 'email' && value && !EMAIL.test(value)) {
          errors.push('Email is not an email address.');
          continue;
        }
        if ((field === 'phone' || field === 'cell') && value && !PHONE.test(value)) {
          errors.push(`${LABELS[field]} can hold digits, spaces, + ( ) - . and an extension.`);
          continue;
        }
        if (value !== (current.member[field] ?? '')) plan.member[field] = value;
      }

      if ('birthDate' in member) {
        const raw = member.birthDate;
        if (typeof raw !== 'string') {
          errors.push('Date of birth must be text.');
        } else {
          const value = raw.trim();
          if (value && !isPastOrTodayDate(value, today)) {
            errors.push('Date of birth must be a real date, written YYYY-MM-DD, and not in the future.');
          } else if (value !== (current.member.birthDate ?? '')) {
            plan.member.birthDate = value;
          }
        }
      }

      if ('address' in member) {
        const raw = member.address;
        if (raw !== null && !isPlainObject(raw)) {
          errors.push('The address could not be read.');
        } else {
          const next: Partial<Record<SelfAddressField, string>> = {};
          let bad = false;
          for (const key of Object.keys(raw ?? {})) {
            if (!(SELF_ADDRESS_FIELDS as readonly string[]).includes(key)) {
              errors.push(`Address "${key}" can't be changed here.`);
              bad = true;
            }
          }
          for (const key of SELF_ADDRESS_FIELDS) {
            const part = raw?.[key];
            if (part === undefined) continue;
            if (typeof part !== 'string') {
              errors.push('Each part of the address must be text.');
              bad = true;
              continue;
            }
            const value = cleanText(part);
            if (value.length > ADDRESS_MAX) {
              errors.push(`The address's ${key} is too long (at most ${ADDRESS_MAX} characters).`);
              bad = true;
              continue;
            }
            if (value) next[key] = value;
          }
          if (!bad) {
            const empty = Object.keys(next).length === 0;
            const before = current.member.address;
            if (!sameAddress(empty ? null : next, before)) plan.member.address = empty ? null : next;
          }
        }
      }
    }
  }

  const account = body.account;
  if (account !== undefined) {
    if (!isPlainObject(account)) {
      errors.push('Your account settings could not be read.');
    } else {
      for (const key of Object.keys(account)) {
        if (key !== 'mailingList') errors.push(`Account "${key}" can only be changed by an admin.`);
      }
      if ('mailingList' in account) {
        if (typeof account.mailingList !== 'boolean') errors.push('The monthly email setting must be on or off.');
        else if (account.mailingList !== mailingOn(current.account.mailingList)) {
          plan.account.mailingList = account.mailingList;
        }
      }
    }
  }

  return errors.length ? { ok: false, errors } : { ok: true, plan };
}

/** True when the plan changes nothing. */
export function isEmptyPlan(plan: SelfEditPlan): boolean {
  return Object.keys(plan.member).length === 0 && Object.keys(plan.account).length === 0;
}

/**
 * What My details shows in its contact fields: the record's own value, or
 * else the linked account's, as the tree does when it shows a member. Saving
 * writes to the record, so what the member sees is what they edit.
 */
export function selfContactView(
  member: Partial<FamilyMember>,
  account: Partial<User>
): Pick<SelfMemberValues, 'email' | 'phone' | 'cell' | 'address'> {
  const own = member.address;
  const hasOwn = own && SELF_ADDRESS_FIELDS.some((k) => own[k]);
  const fromAccount = account.address
    ? {
        street: account.address.street,
        city: account.address.city,
        state: account.address.region,
        zip: account.address.postalCode,
        country: account.address.country,
      }
    : undefined;
  const address = hasOwn ? own : fromAccount;
  return {
    email: member.email || account.email || '',
    phone: member.phone || account.phone1 || '',
    cell: member.cell || account.phone2 || '',
    address: Object.fromEntries(SELF_ADDRESS_FIELDS.map((k) => [k, address?.[k] ?? ''])) as Record<SelfAddressField, string>,
  };
}
