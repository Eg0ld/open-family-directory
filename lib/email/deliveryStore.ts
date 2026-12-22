/**
 * Firestore side of lib/email/delivery.ts: the per-month delivery ledger and
 * the cron's once-a-month lock. Server only (Admin SDK); firestore.rules
 * gives the browser no access to either collection.
 *
 *   emailDeliveries/{YYYY-MM}/recipients/{userId}
 *     { status: 'sending' | 'sent' | 'failed', via, runId, attempts,
 *       claimedAt, sentAt | failedAt, code }
 *     One entry per person per month's email. No address is stored: the
 *     user id says who, to anyone allowed to look it up.
 *   emailCronRuns/{YYYY-MM}
 *     { status: 'running' | 'finished', startedAt, finishedAt, counts,
 *       notReached: user ids the report named, followUpAt }
 *     Created by the first cron run for that month's email; any later run
 *     that month finds it and sends nothing.
 *
 * To deliberately send a month's email again to people who already got it,
 * delete emailDeliveries/{YYYY-MM} (and its recipients) in the console.
 */

import { FieldValue, type DocumentReference, type Firestore } from 'firebase-admin/firestore';
import { mayClaim, runStatus, type DeliveryCounts, type DeliveryLedger } from './delivery';
import { followUpDue, type StoredRun } from './bounces';
import type { LedgerEntry } from './deliveryCheck';

export const DELIVERIES_COLLECTION = 'emailDeliveries';
export const CRON_RUNS_COLLECTION = 'emailCronRuns';

export function firestoreLedger(db: Firestore, key: string, via: 'cron' | 'manual', runId: string): DeliveryLedger {
  const recipients = db.collection(DELIVERIES_COLLECTION).doc(key).collection('recipients');
  return {
    claim(recipientId) {
      const ref = recipients.doc(recipientId);
      return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!mayClaim(snap.exists ? snap.data() : undefined)) return false;
        tx.set(
          ref,
          { status: 'sending', via, runId, claimedAt: new Date().toISOString(), attempts: FieldValue.increment(1) },
          { merge: true }
        );
        return true;
      });
    },
    async settle(recipientId, outcome) {
      const now = new Date().toISOString();
      await recipients
        .doc(recipientId)
        .set(
          outcome.ok ? { status: 'sent', sentAt: now } : { status: 'failed', failedAt: now, code: outcome.code },
          { merge: true }
        );
    },
  };
}

/**
 * Every ledger entry for these months, read only, for the test send's
 * delivery check: an address whose latest entry failed is flagged there.
 * A month is one entry per person on the list, so this is a few dozen reads.
 */
export async function ledgerEntries(db: Firestore, months: string[]): Promise<LedgerEntry[]> {
  const snapshots = await Promise.all(
    months.map((key) => db.collection(DELIVERIES_COLLECTION).doc(key).collection('recipients').get())
  );
  return snapshots.flatMap((snapshot, i) =>
    snapshot.docs.map((doc) => {
      const data = doc.data();
      return {
        userId: doc.id,
        month: months[i],
        status: typeof data.status === 'string' ? data.status : '',
        code: typeof data.code === 'string' ? data.code : undefined,
      };
    })
  );
}

/** Whether a run already took this month's lock. Read-only. */
export async function cronRunTaken(db: Firestore, key: string): Promise<boolean> {
  return (await db.collection(CRON_RUNS_COLLECTION).doc(key).get()).exists;
}

/** Takes the cron's lock for this month's email. False when a run already took it. */
export function claimCronRun(db: Firestore, key: string): Promise<boolean> {
  const ref = db.collection(CRON_RUNS_COLLECTION).doc(key);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists) return false;
    tx.create(ref, { status: 'running', startedAt: new Date().toISOString() });
    return true;
  });
}

/** Notes the people a run's report named, so the follow-up does not name them again. Ids, never addresses. */
export async function noteNotReached(db: Firestore, key: string, userIds: string[]): Promise<void> {
  await db.collection(CRON_RUNS_COLLECTION).doc(key).set({ notReached: userIds }, { merge: true });
}

/** Takes a finished run's follow-up, once. Its record, or null when it is not due or already taken. */
export function claimFollowUp(db: Firestore, key: string, now: Date): Promise<StoredRun | null> {
  const ref = db.collection(CRON_RUNS_COLLECTION).doc(key);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const run = snap.exists ? (snap.data() as StoredRun) : undefined;
    if (!followUpDue(run, now)) return null;
    tx.set(ref, { followUpAt: now.toISOString() }, { merge: true });
    return run!;
  });
}

export async function releaseFollowUp(db: Firestore, key: string): Promise<void> {
  await db.collection(CRON_RUNS_COLLECTION).doc(key).set({ followUpAt: FieldValue.delete() }, { merge: true });
}

export async function finishCronRun(db: Firestore, key: string, counts: DeliveryCounts): Promise<void> {
  const { total, sent, failed, skipped } = counts;
  await db
    .collection(CRON_RUNS_COLLECTION)
    .doc(key)
    .set({ status: 'finished', finishedAt: new Date().toISOString(), total, sent, failed, skipped }, { merge: true });
}

export interface SendLog {
  /** Running counts, after each recipient. Best effort. */
  progress(counts: DeliveryCounts): Promise<void>;
  /** Final status, counts and errors. Best effort. */
  finish(counts: DeliveryCounts): Promise<void>;
}

/**
 * The emailLogs entry for a send, created BEFORE the first email goes, with
 * status `sending`, and updated as it goes. A run cut off by the time limit
 * leaves its entry at `sending` with the counts so far.
 */
export async function startSendLog(db: Firestore, entry: Record<string, unknown>): Promise<SendLog> {
  let ref: DocumentReference;
  try {
    ref = await db.collection('emailLogs').add({
      ...entry,
      status: 'sending',
      successCount: 0,
      failedCount: 0,
      skippedCount: 0,
      sentAt: new Date().toISOString(),
    });
  } catch (error) {
    // The ledger still guards against double sends; only the admin's log is missing.
    console.error('Email log could not be written:', error instanceof Error ? error.name : typeof error);
    return { progress: async () => {}, finish: async () => {} };
  }
  const write = async (data: Record<string, unknown>) => {
    try {
      await ref.update({ ...data, updatedAt: new Date().toISOString() });
    } catch (error) {
      console.error('Email log could not be updated:', error instanceof Error ? error.name : typeof error);
    }
  };
  return {
    progress: (c) => write({ successCount: c.sent, failedCount: c.failed, skippedCount: c.skipped }),
    finish: (c) =>
      write({
        status: runStatus(c),
        successCount: c.sent,
        failedCount: c.failed,
        skippedCount: c.skipped,
        errors: c.errors,
        finishedAt: new Date().toISOString(),
      }),
  };
}
