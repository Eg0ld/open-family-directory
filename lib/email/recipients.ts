/**
 * Who the monthly email goes to: every `users` record on the mailing list
 * (mailingList == true) whose `email` is a usable address.
 *
 * The cron, the manual send and the test send's count all read the list
 * here, so the number the test email reports is the number the live run
 * sends to. A record on the list with an empty or malformed `email` is left
 * out and counted, instead of being tried and failing.
 *
 * Pure apart from the injected store, so tests/unit can run it.
 */

import { usableEmail } from '../users/emails.ts';
import type { User } from '@/types';

/** The minimal Firestore query surface this needs, so tests can pass a fake. */
export interface RecipientStore {
  collection(name: string): {
    where(field: string, op: '==', value: unknown): {
      get(): Promise<{ docs: Array<{ id: string; data(): unknown }> }>;
    };
  };
}

/** A query and a single-document read: what the test send and the report need. */
export interface MailerStore {
  collection(name: string): {
    doc(id: string): { get(): Promise<{ exists: boolean; data(): unknown }> };
    where(field: string, op: '==', value: unknown): {
      get(): Promise<{ docs: Array<{ id: string; data(): unknown }> }>;
    };
  };
}

export interface MailingList {
  /** Everyone the monthly email goes to, each `email` lowercased and trimmed. */
  recipients: User[];
  /** On the list, but with no usable address: left out. */
  withoutEmail: number;
}

export async function mailingListRecipients(db: RecipientStore): Promise<MailingList> {
  const snapshot = await db.collection('users').where('mailingList', '==', true).get();
  const list: MailingList = { recipients: [], withoutEmail: 0 };
  for (const doc of snapshot.docs) {
    const user = { id: doc.id, ...(doc.data() as object) } as User;
    const email = usableEmail(user.email);
    if (email) list.recipients.push({ ...user, email });
    else list.withoutEmail++;
  }
  return list;
}
