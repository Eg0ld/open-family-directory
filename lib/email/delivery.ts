/**
 * Sending one month's birthday email to everyone on the mailing list, without
 * ever mailing anyone twice and without losing the record of what was sent.
 *
 * The manual send and the cron used to loop over the recipients and write
 * their emailLogs entry (and the audit record) only after the loop. With
 * 500 ms per recipient and the function's time limit, a send that ran out of
 * time left no record at all, and a retry mailed everyone again.
 *
 * Now every recipient goes through a LEDGER for the month the email is about
 * (emailDeliveries/{YYYY-MM}/recipients/{userId}, lib/email/deliveryStore.ts):
 *   - before sending, the recipient is CLAIMED in a transaction. A claim
 *     succeeds only if they have no entry, or their last attempt failed;
 *   - after sending, the entry is settled as `sent` or `failed`.
 * So a retry, a second click, or the manual send after the cron, skips
 * everyone already sent. A recipient whose send was cut off mid-way stays
 * `sending` and is skipped too: we cannot know whether that email left, and
 * a missed email is better than a duplicate. The cron's own run is locked
 * once per month as well (claimCronRun).
 *
 * Pure apart from the injected store and sender, so tests/unit can run it.
 */

export type DeliveryStatus = 'sending' | 'sent' | 'failed';

/** May this run send to a recipient whose ledger entry is `existing`? */
export function mayClaim(existing: unknown): boolean {
  if (!existing || typeof existing !== 'object') return true;
  return (existing as { status?: unknown }).status === 'failed';
}

/** "2026-11" for November 2026 (monthIndex is 0-11). */
export function monthKey(year: number, monthIndex: number): string {
  return `${year}-${String(monthIndex + 1).padStart(2, '0')}`;
}

/** The SMTP reply code (or error code) of a failed send. Never its text, which can hold the address. */
export function sendErrorCode(error: unknown): string {
  const e = error as { responseCode?: unknown; code?: unknown } | null;
  const code = e?.responseCode ?? e?.code ?? 'error';
  const text = String(code);
  return /^[A-Za-z0-9_.-]{1,40}$/.test(text) ? text : 'error';
}

export interface DeliveryLedger {
  /** True if this run may send to the recipient now (and has claimed them). */
  claim(recipientId: string): Promise<boolean>;
  /** Records how a claimed send ended. */
  settle(recipientId: string, outcome: { ok: true } | { ok: false; code: string }): Promise<void>;
}

export interface DeliveryCounts {
  total: number;
  sent: number;
  failed: number;
  skipped: number;
  errors: string[];
}

export type DeliveryEvent = 'sending' | 'sent' | 'failed' | 'skipped';

export interface DeliverOptions<R extends { id: string }> {
  recipients: R[];
  ledger: DeliveryLedger;
  send(recipient: R): Promise<void>;
  /** Called before and after each recipient, with the running counts. */
  onProgress?(counts: DeliveryCounts, event: DeliveryEvent, recipient: R): Promise<void> | void;
  /** Who a failure line names. Default: the record id. Never pass the address. */
  label?(recipient: R): string;
  /** Pause between sends (SMTP rate limits). */
  delayMs?: number;
  sleep?(ms: number): Promise<void>;
}

export async function deliverToAll<R extends { id: string }>(options: DeliverOptions<R>): Promise<DeliveryCounts> {
  const { recipients, ledger, send, onProgress } = options;
  const delayMs = options.delayMs ?? 500;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const counts: DeliveryCounts = { total: recipients.length, sent: 0, failed: 0, skipped: 0, errors: [] };
  const label = options.label ?? ((recipient: R) => `user ${recipient.id}`);
  const fail = (recipient: R, code: string) => {
    counts.failed++;
    // A code, never the SMTP text: that can hold the address.
    counts.errors.push(`Failed to send to ${label(recipient)}: ${code}`);
  };

  for (const recipient of recipients) {
    let claimed: boolean;
    try {
      claimed = await ledger.claim(recipient.id);
    } catch {
      // The ledger cannot be read, so it is unknown whether they already got
      // it: do not send. Nothing was written, so a retry can claim them.
      fail(recipient, 'ledger-unavailable');
      await onProgress?.(counts, 'failed', recipient);
      continue;
    }
    if (!claimed) {
      counts.skipped++;
      await onProgress?.(counts, 'skipped', recipient);
      continue;
    }

    await onProgress?.(counts, 'sending', recipient);
    let outcome: { ok: true } | { ok: false; code: string };
    try {
      await send(recipient);
      outcome = { ok: true };
      counts.sent++;
    } catch (error) {
      outcome = { ok: false, code: sendErrorCode(error) };
      fail(recipient, outcome.code);
    }
    try {
      await ledger.settle(recipient.id, outcome);
    } catch {
      // The entry stays `sending`, which a retry skips: never a second email.
      console.error(`Delivery ledger: could not record the result for user ${recipient.id}`);
    }
    await onProgress?.(counts, outcome.ok ? 'sent' : 'failed', recipient);
    if (delayMs > 0) await sleep(delayMs);
  }
  return counts;
}

/** The emailLogs status for a finished run. */
export function runStatus(counts: Pick<DeliveryCounts, 'sent' | 'failed'>): 'success' | 'partial' | 'failed' {
  if (counts.failed === 0) return 'success';
  return counts.sent > 0 ? 'partial' : 'failed';
}
