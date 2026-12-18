/**
 * The monthly email's template as stored in settings/emailTemplate.
 *
 * POST /api/email-template used to spread whatever JSON it was given into the
 * document. A template missing `subject` or `colors` then made every send throw
 * (`template.subject.replace`, `t.colors.primary`), so nothing went out, and a
 * "colour" is written into CSS, so `#fff url(https://...)` planted a remote
 * image (a tracking pixel) in every recipient's mail.
 *
 * Now:
 *  - parseEmailTemplate is the SAVE check: known fields only, each of the
 *    right type and length, colours exactly #rrggbb. Anything wrong is refused
 *    with a list of what. Unknown fields (updatedAt, old ones) are dropped.
 *  - resolveEmailTemplate is the SEND side: whatever is stored, every field
 *    that is missing or invalid is replaced by its default, field by field, so
 *    a bad document degrades to the default wording instead of failing.
 *
 * Pure, so tests/unit can run it.
 */

import type { EmailTemplate } from './templates.ts';
import { defaultEmailFooter, defaultEmailSubject } from '../../family.config.ts';

export interface StoredEmailTemplate extends EmailTemplate {
  subject: string;
}

export const DEFAULT_EMAIL_TEMPLATE: StoredEmailTemplate = {
  subject: defaultEmailSubject(),
  headerTitle: '🎂 Birthday Reminders',
  headerSubtitle: '{month} Celebrations',
  bodyGreeting: 'Dear Family,',
  bodyText:
    'Here are the upcoming birthdays for <strong>{month}</strong>. Please join us in remembering and celebrating these special family members!',
  footerText: defaultEmailFooter(),
  showBadges: false,
  colors: {
    primary: '#D77A69',
    secondary: '#DAA520',
    accent: '#BFA674',
  },
};

type TextField = 'subject' | 'headerTitle' | 'headerSubtitle' | 'bodyGreeting' | 'bodyText' | 'footerText';
type OptionalTextField = 'memorialHeaderIcon' | 'memorialRowIcon' | 'memorialSuffix' | 'memorialSubtitle';
type FlagField = 'showBadges' | 'showYahrzeits';
type ColorField = keyof StoredEmailTemplate['colors'];

// Longest accepted value. Single-line fields may not hold line breaks or
// other control characters (the subject becomes a mail header).
const TEXT_FIELDS: Record<TextField, { max: number; multiline: boolean }> = {
  subject: { max: 200, multiline: false },
  headerTitle: { max: 200, multiline: false },
  headerSubtitle: { max: 200, multiline: false },
  bodyGreeting: { max: 200, multiline: false },
  bodyText: { max: 5000, multiline: true },
  footerText: { max: 1000, multiline: true },
};
const OPTIONAL_TEXT_FIELDS: Record<OptionalTextField, { max: number; multiline: boolean }> = {
  memorialHeaderIcon: { max: 16, multiline: false },
  memorialRowIcon: { max: 16, multiline: false },
  memorialSuffix: { max: 40, multiline: false },
  memorialSubtitle: { max: 500, multiline: true },
};
const FLAG_FIELDS: FlagField[] = ['showBadges', 'showYahrzeits'];
const COLOR_FIELDS: ColorField[] = ['primary', 'secondary', 'accent'];

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const CONTROL_ANY = /[\u0000-\u001F\u007F]/;
// Tab, line feed and carriage return are allowed in multi-line fields.
const CONTROL_EXCEPT_NEWLINES = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

function textProblem(value: unknown, rule: { max: number; multiline: boolean }): string | null {
  if (typeof value !== 'string') return 'must be text';
  if (value.length > rule.max) return `must be at most ${rule.max} characters`;
  if ((rule.multiline ? CONTROL_EXCEPT_NEWLINES : CONTROL_ANY).test(value)) {
    return rule.multiline ? 'contains control characters' : 'must be one line';
  }
  return null;
}

export function isHexColor(value: unknown): value is string {
  return typeof value === 'string' && HEX_COLOR.test(value);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

export type ParseTemplateResult =
  | { ok: true; template: StoredEmailTemplate }
  | { ok: false; errors: string[] };

/** The save check. Every required field present and valid, or a list of what is wrong. */
export function parseEmailTemplate(input: unknown): ParseTemplateResult {
  const source = asRecord(input);
  if (!source) return { ok: false, errors: ['template must be an object'] };

  const errors: string[] = [];
  const out: Partial<StoredEmailTemplate> = {};

  for (const [field, rule] of Object.entries(TEXT_FIELDS) as Array<[TextField, (typeof TEXT_FIELDS)[TextField]]>) {
    const value = source[field];
    if (value === undefined) {
      errors.push(`${field} is required`);
      continue;
    }
    const problem = textProblem(value, rule);
    if (problem) errors.push(`${field} ${problem}`);
    else out[field] = value as string;
  }
  if (typeof out.subject === 'string' && !out.subject.trim()) errors.push('subject cannot be empty');

  for (const [field, rule] of Object.entries(OPTIONAL_TEXT_FIELDS) as Array<[OptionalTextField, (typeof OPTIONAL_TEXT_FIELDS)[OptionalTextField]]>) {
    const value = source[field];
    if (value === undefined) continue;
    const problem = textProblem(value, rule);
    if (problem) errors.push(`${field} ${problem}`);
    else out[field] = value as string;
  }

  for (const field of FLAG_FIELDS) {
    const value = source[field];
    if (value === undefined) continue;
    if (typeof value !== 'boolean') errors.push(`${field} must be true or false`);
    else out[field] = value;
  }

  const colors = asRecord(source.colors);
  if (!colors) {
    errors.push('colors is required');
  } else {
    const outColors: Partial<StoredEmailTemplate['colors']> = {};
    for (const key of COLOR_FIELDS) {
      if (isHexColor(colors[key])) outColors[key] = colors[key];
      else errors.push(`colors.${key} must be a colour like #D77A69`);
    }
    out.colors = outColors as StoredEmailTemplate['colors'];
  }

  return errors.length > 0 ? { ok: false, errors } : { ok: true, template: out as StoredEmailTemplate };
}

/**
 * The template a send uses: the stored one, with every missing or invalid
 * field replaced by its default. Never throws.
 */
export function resolveEmailTemplate(stored: unknown): StoredEmailTemplate {
  const source = asRecord(stored) ?? {};
  const out: StoredEmailTemplate = { ...DEFAULT_EMAIL_TEMPLATE, colors: { ...DEFAULT_EMAIL_TEMPLATE.colors } };

  for (const [field, rule] of Object.entries(TEXT_FIELDS) as Array<[TextField, (typeof TEXT_FIELDS)[TextField]]>) {
    const value = source[field];
    if (value !== undefined && !textProblem(value, rule)) out[field] = value as string;
  }
  if (!out.subject.trim()) out.subject = DEFAULT_EMAIL_TEMPLATE.subject;

  for (const [field, rule] of Object.entries(OPTIONAL_TEXT_FIELDS) as Array<[OptionalTextField, (typeof OPTIONAL_TEXT_FIELDS)[OptionalTextField]]>) {
    const value = source[field];
    if (value !== undefined && !textProblem(value, rule)) out[field] = value as string;
  }

  for (const field of FLAG_FIELDS) {
    if (typeof source[field] === 'boolean') out[field] = source[field] as boolean;
  }

  const colors = asRecord(source.colors) ?? {};
  for (const key of COLOR_FIELDS) {
    if (isHexColor(colors[key])) out.colors[key] = colors[key];
  }
  return out;
}
