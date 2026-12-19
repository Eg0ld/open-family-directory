/**
 * A member's monthly-email switch: what counts as on, what a change records,
 * and the line the members list shows for it.
 *
 * On means `mailingList === true`, the same test the mailer uses to pick its
 * recipients (lib/email/recipients.ts), so what a member and an admin see is
 * what the next monthly email will do. A record without the field is off.
 *
 * Unlike other audit records, a change of this switch keeps its before and
 * after: "who stopped the monthly email, and when" is the question an admin
 * asks, and on or off discloses nothing about the person.
 *
 * Pure, so tests/unit can run it.
 */

export type MailingState = 'on' | 'off';
export type MailingChangedBy = 'self' | 'admin';

export interface MailingChange {
  from: MailingState;
  to: MailingState;
}

export function mailingOn(value: unknown): boolean {
  return value === true;
}

/** The change an update makes, or null. `requested` undefined means the update did not touch it. */
export function mailingChange(current: unknown, requested: unknown): MailingChange | null {
  if (typeof requested !== 'boolean') return null;
  const from: MailingState = mailingOn(current) ? 'on' : 'off';
  const to: MailingState = requested ? 'on' : 'off';
  return from === to ? null : { from, to };
}

/** The fields stored on the member's record beside the switch when it changes. */
export function mailingStamp(by: MailingChangedBy, at: string): { mailingListChangedAt: string; mailingListChangedBy: MailingChangedBy } {
  return { mailingListChangedAt: at, mailingListChangedBy: by };
}

const DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' });

/**
 * "Off since Dec 18, 2026, by themselves", or null for a record whose switch
 * has not changed since this was recorded.
 */
export function mailingNote(user: { mailingList?: unknown; mailingListChangedAt?: unknown; mailingListChangedBy?: unknown }): string | null {
  if (typeof user.mailingListChangedAt !== 'string') return null;
  const at = new Date(user.mailingListChangedAt);
  if (Number.isNaN(at.getTime())) return null;
  const state = mailingOn(user.mailingList) ? 'On' : 'Off';
  const by = user.mailingListChangedBy === 'self' ? 'by themselves' : 'by an admin';
  return `${state} since ${DAY.format(at)}, ${by}`;
}

/** The audit log's words for a change record's details. */
export function mailingAuditLabel(details: unknown): string | null {
  if (typeof details !== 'object' || details === null) return null;
  const d = details as { to?: unknown; self?: unknown };
  if (d.to !== 'on' && d.to !== 'off') return null;
  return `Monthly Email ${d.to === 'on' ? 'On' : 'Off'}${d.self === true ? ' · own change' : ''}`;
}
