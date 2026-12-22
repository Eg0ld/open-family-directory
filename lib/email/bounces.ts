/**
 * Who the monthly email is not reaching, for the report to the admins.
 *
 * A send counts as "sent" when the mail server accepts it. An address that no
 * longer works bounces minutes later, to Amazon SES and not to this app, and
 * SES then puts it on the account's suppression list: every later email to it
 * is accepted and dropped. So the list is what says who gets nothing. It is
 * read (lib/email/sesApi.ts, a read-only key) right after a run, for the
 * people it already names, and once more the day after the cron's run, for
 * the ones that bounced since.
 *
 * Nothing here stops a send or changes a count: an address taken off the list
 * in the SES console gets the next email as usual.
 *
 * Pure apart from the injected reader and store, so tests/unit can run it.
 */

import type { SesAccess } from './sesApi.ts';

export interface NotReached {
  userId: string;
  name: string;
  email: string;
  /** They marked an earlier email as spam; otherwise the address bounced. */
  complaint: boolean;
}

export type BounceCheck =
  | { state: 'checked'; people: NotReached[] }
  /** The list was not read. not-ses: this deployment does not send through SES, so there is none. */
  | { state: 'unchecked'; why: 'not-ses' | 'no-key' | 'no-region' | 'failed' };

interface Person {
  id: string;
  firstName?: string;
  lastName?: string;
  email: string;
}

/** The recipients (each `email` lowercased and trimmed) on SES's suppression list. Never throws. */
export async function findNotReached(ses: SesAccess, recipients: Person[], ms = 8000): Promise<BounceCheck> {
  if ('missing' in ses) return { state: 'unchecked', why: ses.missing };
  try {
    const listed = await ses.reader.listSuppressed(Date.now() + ms);
    // A list read only in part would leave people out without saying so.
    if (!listed.complete) return { state: 'unchecked', why: 'failed' };
    const reasons = new Map(listed.addresses.map((a) => [a.email, a.reason]));
    const people = recipients
      .filter((r) => reasons.has(r.email))
      .map((r) => ({
        userId: r.id,
        name: [r.firstName, r.lastName].map((part) => (part ?? '').trim()).filter(Boolean).join(' ') || r.email,
        email: r.email,
        complaint: /complaint/i.test(reasons.get(r.email) ?? ''),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return { state: 'checked', people };
  } catch (error) {
    // The kind only: SES's own text can hold the account or an address.
    console.error('Suppression list could not be read:', (error as { kind?: unknown })?.kind ?? 'error');
    return { state: 'unchecked', why: 'failed' };
  }
}

/** How long after a run the follow-up looks, so late bounces are in. */
export const FOLLOW_UP_AFTER_MS = 12 * 60 * 60 * 1000;
/** A run older than this is left alone: the next month's report covers it. */
export const FOLLOW_UP_UNTIL_MS = 7 * 24 * 60 * 60 * 1000;

/** The cron's record of a run (emailCronRuns/{YYYY-MM}), as read back. */
export interface StoredRun {
  status?: unknown;
  finishedAt?: unknown;
  followUpAt?: unknown;
  /** User ids the run's own report already named. */
  notReached?: unknown;
}

/** Whether a run is due its one look back. */
export function followUpDue(run: StoredRun | undefined, now: Date): boolean {
  if (!run || run.status !== 'finished' || run.followUpAt) return false;
  const finished = typeof run.finishedAt === 'string' ? Date.parse(run.finishedAt) : NaN;
  const age = now.getTime() - finished;
  return age >= FOLLOW_UP_AFTER_MS && age <= FOLLOW_UP_UNTIL_MS;
}

export interface FollowUpDeps {
  /** Takes the run's follow-up in a transaction: its record if it was due, else null. Only one caller gets it. */
  claim(): Promise<StoredRun | null>;
  /** Gives the claim back, so a later firing tries again. */
  release(): Promise<void>;
  recipients(): Promise<Person[]>;
  ses: SesAccess;
  /** Emails the admins about these people. */
  report(people: NotReached[]): Promise<{ sent: number }>;
}

export type FollowUp = 'not-due' | 'unchecked' | 'nobody-new' | 'reported' | 'not-sent';

/** The look back, a day after a run: reports only people the run's report did not name. */
export async function followUpRun(deps: FollowUpDeps): Promise<FollowUp> {
  if ('missing' in deps.ses) return 'unchecked';
  const run = await deps.claim();
  if (!run) return 'not-due';
  try {
    const check = await findNotReached(deps.ses, await deps.recipients());
    if (check.state !== 'checked') {
      await deps.release();
      return 'unchecked';
    }
    const known = new Set(Array.isArray(run.notReached) ? run.notReached : []);
    const fresh = check.people.filter((p) => !known.has(p.userId));
    if (fresh.length === 0) return 'nobody-new';
    const { sent } = await deps.report(fresh);
    if (sent > 0) return 'reported';
    await deps.release();
    return 'not-sent';
  } catch (error) {
    await deps.release();
    throw error;
  }
}
