/**
 * The "Are you sure?" step before "Send to Mailing List", so a real send
 * never happens at one click.
 *
 * The screen first asks the send route for the count only (`countOnly: true`),
 * shows "This emails N people", and sends with `confirmCount: N`. The route
 * refuses a send whose count no longer matches the list (someone joined or
 * left in between, or a caller that skipped the question), so the number the
 * admin confirmed is the number that is sent.
 *
 * Pure, so tests/unit can run it.
 */

export type SendGate =
  | { kind: 'count' }
  | { kind: 'send' }
  | { kind: 'refuse'; reason: string };

/** What the send route does with a request body, given the list's size now. */
export function sendGate(body: unknown, recipients: number): SendGate {
  const b = (body ?? {}) as { countOnly?: unknown; confirmCount?: unknown };
  if (b.countOnly === true) return { kind: 'count' };
  if (!Number.isInteger(b.confirmCount)) {
    return { kind: 'refuse', reason: 'Confirm the number of people first: this send needs confirmCount.' };
  }
  if (b.confirmCount !== recipients) {
    return {
      kind: 'refuse',
      reason: `The mailing list changed: it now reaches ${people(recipients)}, not ${people(b.confirmCount as number)}. Nothing was sent; confirm again.`,
    };
  }
  return { kind: 'send' };
}

/** "1 person" / "12 people". */
export function people(n: number): string {
  return `${n} ${n === 1 ? 'person' : 'people'}`;
}

/** The question the screen asks before a real send. */
export function confirmQuestion(recipients: number, monthName: string, withoutEmail = 0): string {
  const left = withoutEmail > 0
    ? ` ${withoutEmail} more ${withoutEmail === 1 ? 'is' : 'are'} on the list without a usable address and will be left out.`
    : '';
  return `Are you sure? This emails ${people(recipients)} the ${monthName} birthdays email.${left}`;
}
