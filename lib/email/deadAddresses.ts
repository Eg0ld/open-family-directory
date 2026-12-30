/**
 * Before a monthly run: which recipients are at a domain that takes no mail
 * at all, so the run skips them and its report names them, instead of
 * counting as "sent" an email that can only bounce.
 *
 * Only a definite answer from DNS skips anyone (lib/email/deliveryCheck.ts
 * checkDomain): the domain does not exist, it publishes a null MX (it
 * refuses all mail), or it has no mail server at all. A domain that merely
 * looks risky, looks like a typo, or could not be looked up in time still
 * gets the email. Each domain is looked up once, a few at a time, within one
 * time bound for the whole check; past it, everyone left is sent to.
 *
 * Nothing here writes or sends anything. Pure apart from the injected
 * resolver, so tests/unit can run it.
 */

import { checkDomain, type DnsLookup } from './deliveryCheck.ts';

export type DeadReason = 'no-domain' | 'refuses-mail' | 'no-mail-server';

export interface DeadAddress {
  userId: string;
  name: string;
  email: string;
  reason: DeadReason;
}

export const DEAD_REASON_TEXT: Record<DeadReason, string> = {
  'no-domain': 'the domain does not exist',
  'refuses-mail': 'the domain takes no mail',
  'no-mail-server': 'the domain has no mail server',
};

interface Recipient {
  id: string;
  email?: string;
  firstName?: string;
  lastName?: string;
}

export interface DeadCheckOptions {
  /** Per lookup (default 2500 ms), whole check (default 10000 ms), domains at once (default 5). */
  lookupMs?: number;
  totalMs?: number;
  concurrency?: number;
}

const DEAD = new Set<string>(['no-domain', 'refuses-mail', 'no-mail-server']);

const displayName = (r: Recipient) =>
  [r.firstName, r.lastName].map((part) => (part ?? '').trim()).filter(Boolean).join(' ') || (r.email ?? '');

/** The recipients to send to, and the ones skipped because their domain takes no mail. Never throws. */
export async function splitDeadAddresses<T extends Recipient>(
  dns: DnsLookup,
  recipients: T[],
  options: DeadCheckOptions = {},
): Promise<{ live: T[]; dead: DeadAddress[] }> {
  const lookupMs = options.lookupMs ?? 2500;
  const deadline = Date.now() + (options.totalMs ?? 10_000);
  const remaining = () => deadline - Date.now();
  const timeLeft = () => Math.min(lookupMs, remaining());

  const domains = [...new Set(recipients.map((r) => (r.email ?? '').slice((r.email ?? '').lastIndexOf('@') + 1)).filter(Boolean))];
  const verdicts = new Map<string, DeadReason>();
  let next = 0;
  const worker = async () => {
    while (next < domains.length && remaining() > 0) {
      const domain = domains[next++];
      try {
        const verdict = await checkDomain(dns, domain, timeLeft);
        if (DEAD.has(verdict.kind)) verdicts.set(domain, verdict.kind as DeadReason);
      } catch {
        // checkDomain does not throw; if it ever did, the address is sent to.
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, options.concurrency ?? 5) }, worker));

  const live: T[] = [];
  const dead: DeadAddress[] = [];
  for (const r of recipients) {
    const email = r.email ?? '';
    const reason = verdicts.get(email.slice(email.lastIndexOf('@') + 1));
    if (reason) dead.push({ userId: r.id, name: displayName(r), email, reason });
    else live.push(r);
  }
  dead.sort((a, b) => a.name.localeCompare(b.name));
  return { live, dead };
}
