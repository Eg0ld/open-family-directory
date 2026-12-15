/**
 * The test send's delivery check: which addresses on the live run's list may
 * not receive the monthly email, and how the sending domain is set up.
 *
 * Per address (each address gets its most telling reason):
 *   - on SES's account-level suppression list (lib/email/sesApi.ts). SES
 *     accepts the message from the app and then drops it, so nothing in the
 *     app ever fails: the likeliest "sent but never arrived";
 *   - at a domain that looks like a typo of a big provider (gmial.com);
 *   - at a domain that does not exist, refuses all mail (a null MX, RFC 7505),
 *     has no mail server at all, or lists no mail server but has a website
 *     (mail falls back to that host and usually goes nowhere: "risky");
 *   - the last send to it failed, per the delivery ledger.
 * Each domain is looked up once, a few at a time, with a timeout per lookup
 * and one for the whole check. A lookup that fails or times out is "could
 * not check", never a problem with the address.
 *
 * Sender: the From domain's SPF (does it name amazonses.com) and DMARC
 * policy, and, with an SES API key, the identity's DKIM status and whether
 * the account is still in the sandbox.
 *
 * The check never throws and never runs past its bound: on any error it
 * reports "could not check". Its result holds addresses, so it goes only to
 * the admin who pressed "Send Test to Me" (the test email, the API answer,
 * the Mailer tab). Nothing here writes anything or sends anything.
 *
 * Pure apart from the injected resolver, SES reader and ledger read, so
 * tests/unit can run it with fakes.
 */

import type { SesAccess, SesAccount, SesIdentity, SuppressedAddress } from './sesApi.ts';

export interface MxRecord {
  exchange: string;
  priority: number;
}

/** The node:dns/promises Resolver methods used. */
export interface DnsLookup {
  resolveMx(domain: string): Promise<MxRecord[]>;
  resolve4(domain: string): Promise<string[]>;
  resolve6(domain: string): Promise<string[]>;
  resolveTxt(domain: string): Promise<string[][]>;
}

/** One delivery-ledger entry (lib/email/deliveryStore.ts). No address: the user id says who. */
export interface LedgerEntry {
  userId: string;
  /** The ledger's month key, "2026-11". */
  month: string;
  /** 'sending', 'sent' or 'failed'. */
  status: string;
  /** A failure's SMTP reply code or error code (lib/email/delivery.ts sendErrorCode). */
  code?: string;
}

export interface DeliveryCheckDeps {
  dns: DnsLookup;
  ses: SesAccess;
  /** The delivery ledger's entries for recent months. An address whose latest one failed is flagged. */
  recentSends?: () => Promise<LedgerEntry[]>;
  /** The From address (SMTP_FROM_EMAIL). */
  fromEmail?: string;
  /** Per lookup (default 2500 ms), whole check (10000 ms), lookups at once (5). */
  lookupMs?: number;
  totalMs?: number;
  concurrency?: number;
}

export type Reason =
  | 'suppressed-bounce'
  | 'suppressed-complaint'
  | 'typo'
  | 'no-domain'
  | 'refuses-mail'
  | 'no-mail-server'
  | 'send-failed'
  | 'no-mx';

/** Most telling first: an address with two problems is listed under the first. */
const REASON_ORDER: Reason[] = [
  'suppressed-bounce', 'suppressed-complaint', 'typo', 'no-domain', 'refuses-mail', 'no-mail-server', 'send-failed', 'no-mx',
];

export interface DeliveryGroup {
  reason: Reason;
  /** For the domain reasons. */
  domain?: string;
  /** For a typo: the provider it looks like. */
  suggestion?: string;
  /** "2 at gmial.com (looks like a typo of gmail.com)". */
  text: string;
  /** The addresses, a failed send's with its month and code. */
  addresses: string[];
}

export interface SenderCheck {
  domain: string;
  spf: 'includes-ses' | 'no-ses' | 'none' | 'unknown';
  dmarc: 'none' | 'quarantine' | 'reject' | 'missing' | 'unknown';
  dkim: string;
  /** False: SES still in the sandbox. undefined: not checked. */
  productionAccess?: boolean;
  sendingEnabled?: boolean;
  lines: string[];
}

export interface DeliveryCheck {
  status: 'checked' | 'could-not-check';
  addresses: number;
  domains: number;
  /** Addresses that may not receive. */
  flagged: number;
  /** Addresses at a domain that could not be looked up, with nothing else wrong. */
  unchecked: number;
  /** Addresses with no problem found. */
  fine: number;
  summary: string;
  groups: DeliveryGroup[];
  /** What was not checked, the suppression list's state, the sender. */
  notes: string[];
  sender?: SenderCheck;
}

// --- Typos of the big providers ----------------------------------------------

/** Real mail domains: never reported as a typo, even when one is close to another. */
const KNOWN_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'yahoo.com', 'ymail.com', 'rocketmail.com', 'yahoo.ca', 'yahoo.co.uk',
  'hotmail.com', 'hotmail.ca', 'hotmail.co.uk', 'outlook.com', 'live.com', 'live.ca', 'msn.com',
  'aol.com', 'aim.com', 'icloud.com', 'me.com', 'mac.com', 'mail.com', 'email.com', 'gmx.com', 'gmx.net',
  'comcast.net', 'verizon.net', 'att.net', 'sbcglobal.net', 'bellsouth.net', 'cox.net', 'charter.net',
  'earthlink.net', 'optonline.net', 'protonmail.com', 'proton.me', 'pm.me', 'fastmail.com', 'zoho.com',
  'yandex.com', 'hey.com', 'walla.co.il', 'bezeqint.net', 'netvision.net.il',
]);

/** What a typo is compared against. Short names (aol, me) only by their ending: "aol.con". */
const MAJOR_PROVIDERS = [
  'gmail.com', 'yahoo.com', 'hotmail.com', 'outlook.com', 'icloud.com', 'aol.com', 'live.com', 'msn.com',
  'comcast.net', 'verizon.net', 'att.net', 'sbcglobal.net', 'protonmail.com', 'me.com',
];

/** Endings that are slips for .com or .net, not real ones a provider uses. */
const TLD_SLIPS: Record<string, string[]> = {
  com: ['co', 'con', 'cm', 'cmo', 'ocm', 'om', 'comm', 'cpm', 'vom', 'xom', 'cim', 'coom', 'comn', 'clm'],
  net: ['ne', 'nt', 'nett', 'ner', 'met', 'bet', 'nte', 'et'],
};

/** Edit distance counting a swap of two neighbours as one edit (gmial -> gmail). */
export function editDistance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/** The big provider `domain` looks like a slip for, if any. */
export function likelyTypoOf(domain: string): string | null {
  if (KNOWN_DOMAINS.has(domain)) return null;
  const dot = domain.lastIndexOf('.');
  if (dot < 1) return null;
  const name = domain.slice(0, dot);
  const tld = domain.slice(dot + 1);
  let best: { provider: string; distance: number } | null = null;
  for (const provider of MAJOR_PROVIDERS) {
    const pDot = provider.lastIndexOf('.');
    const pName = provider.slice(0, pDot);
    const pTld = provider.slice(pDot + 1);
    const tldOk = tld === pTld || TLD_SLIPS[pTld]?.includes(tld);
    if (!tldOk) continue;
    // Names of 4 letters or fewer only by their ending: "aon.com" is a real company.
    const allowed = pName.length <= 4 ? 0 : pName.length >= 7 ? 2 : 1;
    const distance = editDistance(name, pName);
    if (distance === 0 && tld === pTld) return null;
    if (distance > allowed) continue;
    if (!best || distance < best.distance) best = { provider, distance };
  }
  return best?.provider ?? null;
}

// --- Bounding -----------------------------------------------------------------

const TIMED_OUT = Symbol('timed out');

/** `promise`, or TIMED_OUT after `ms`. Never throws for the timeout; clears its timer. */
async function within<T>(promise: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<typeof TIMED_OUT>((resolve) => { timer = setTimeout(() => resolve(TIMED_OUT), Math.max(0, ms)); }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Calls `fn` on every item, at most `limit` at once. */
async function eachLimited<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++];
      await fn(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), items.length) }, worker));
}

const errorCode = (error: unknown) => String((error as { code?: unknown } | null)?.code ?? '');

// --- Domains ------------------------------------------------------------------

export type DomainVerdict =
  | { kind: 'ok' }
  | { kind: 'typo'; suggestion: string }
  | { kind: 'no-domain' | 'refuses-mail' | 'no-mail-server' | 'no-mx' }
  | { kind: 'unknown' };

/** One domain's verdict. Lookups that fail or run out of time are 'unknown', never a problem. */
export async function checkDomain(dns: DnsLookup, domain: string, timeLeft: () => number): Promise<DomainVerdict> {
  const suggestion = likelyTypoOf(domain);
  if (suggestion) return { kind: 'typo', suggestion };
  const lookup = async <T>(run: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; code: string }> => {
    try {
      const value = await within(Promise.resolve().then(run), timeLeft());
      return value === TIMED_OUT ? { ok: false, code: 'TIMEOUT' } : { ok: true, value };
    } catch (error) {
      return { ok: false, code: errorCode(error) };
    }
  };

  const mx = await lookup(() => dns.resolveMx(domain));
  if (mx.ok && mx.value.length > 0) {
    // A null MX is one record pointing at "." (node gives ''): the domain takes no mail.
    const real = mx.value.some((r) => r.exchange !== '' && r.exchange !== '.');
    return real ? { kind: 'ok' } : { kind: 'refuses-mail' };
  }
  if (!mx.ok && (mx.code === 'ENOTFOUND' || mx.code === 'EBADNAME')) return { kind: 'no-domain' };
  if (!mx.ok && mx.code !== 'ENODATA') return { kind: 'unknown' };

  // No MX: mail falls back to the domain's own address, if it has one.
  const [a, aaaa] = await Promise.all([lookup(() => dns.resolve4(domain)), lookup(() => dns.resolve6(domain))]);
  const has = (r: typeof a) => r.ok && r.value.length > 0;
  const none = (r: typeof a) => (r.ok && r.value.length === 0) || (!r.ok && (r.code === 'ENODATA' || r.code === 'ENOTFOUND'));
  if (has(a) || has(aaaa)) return { kind: 'no-mx' };
  if (none(a) && none(aaaa)) return { kind: 'no-mail-server' };
  return { kind: 'unknown' };
}

// --- Sender -------------------------------------------------------------------

async function txt(dns: DnsLookup, name: string, timeLeft: () => number): Promise<string[] | 'missing' | 'unknown'> {
  try {
    const records = await within(Promise.resolve().then(() => dns.resolveTxt(name)), timeLeft());
    if (records === TIMED_OUT) return 'unknown';
    return records.map((chunks) => chunks.join(''));
  } catch (error) {
    const code = errorCode(error);
    return code === 'ENODATA' || code === 'ENOTFOUND' ? 'missing' : 'unknown';
  }
}

const DKIM_WORDS: Record<string, string> = {
  SUCCESS: 'verified in SES',
  PENDING: 'still pending in SES',
  FAILED: 'failing in SES',
  TEMPORARY_FAILURE: 'temporarily failing in SES',
  NOT_STARTED: 'not set up in SES',
};

async function checkSender(
  dns: DnsLookup,
  ses: SesAccess,
  fromEmail: string,
  timeLeft: () => number,
  denied: Set<string>
): Promise<SenderCheck | undefined> {
  const domain = fromEmail.slice(fromEmail.lastIndexOf('@') + 1).trim().toLowerCase();
  if (!fromEmail.includes('@') || !domain.includes('.')) return undefined;

  const spfTask = txt(dns, domain, timeLeft).then((records): SenderCheck['spf'] => {
    if (records === 'unknown') return 'unknown';
    if (records === 'missing') return 'none';
    const spf = records.find((r) => /^v=spf1(\s|$)/i.test(r.trim()));
    if (!spf) return 'none';
    return /\binclude:amazonses\.com\b/i.test(spf) ? 'includes-ses' : 'no-ses';
  });
  const dmarcTask = (async (): Promise<SenderCheck['dmarc']> => {
    const labels = domain.split('.');
    // The From domain's own record, else its parent's (a subdomain inherits it).
    const names = labels.length > 2 ? [domain, labels.slice(1).join('.')] : [domain];
    for (const name of names) {
      const records = await txt(dns, `_dmarc.${name}`, timeLeft);
      if (records === 'unknown') return 'unknown';
      const record = records === 'missing' ? undefined : records.find((r) => /^v=DMARC1\s*(;|$)/i.test(r.trim()));
      if (!record) continue;
      const policy = /(?:^|;)\s*p\s*=\s*(none|quarantine|reject)\s*(?:;|$)/i.exec(record)?.[1]?.toLowerCase();
      return (policy as SenderCheck['dmarc'] | undefined) ?? 'none';
    }
    return 'missing';
  })();

  const sesCall = async <T>(permission: string, run: () => Promise<T>): Promise<T | 'unknown'> => {
    try {
      const value = await within(Promise.resolve().then(run), timeLeft());
      return value === TIMED_OUT ? 'unknown' : value;
    } catch (error) {
      if ((error as { kind?: unknown })?.kind === 'denied') denied.add(permission);
      if ((error as { kind?: unknown })?.kind === 'bad-key') denied.add('bad-key');
      return 'unknown';
    }
  };
  const reader = 'reader' in ses ? ses.reader : null;
  const identityTask: Promise<SesIdentity | null | 'unknown' | 'no-key'> = reader
    ? sesCall('ses:GetEmailIdentity', async () => (await reader.getIdentity(domain)) ?? (await reader.getIdentity(fromEmail.trim().toLowerCase())))
    : Promise.resolve('no-key');
  const accountTask: Promise<SesAccount | 'unknown' | 'no-key'> = reader
    ? sesCall('ses:GetAccount', () => reader.getAccount())
    : Promise.resolve('no-key');

  const [spf, dmarc, identity, account] = await Promise.all([spfTask, dmarcTask, identityTask, accountTask]);

  const dkim =
    identity === 'no-key' ? 'not checked (no SES API key)'
      : identity === 'unknown' ? 'could not be checked'
        : identity === null ? `not checked: SES has no identity named ${domain}`
          : identity.dkimSigning === false ? 'signing is off in SES'
            : DKIM_WORDS[identity.dkimStatus ?? ''] ?? 'unknown';
  const spfWords = {
    'includes-ses': 'SPF includes amazonses.com',
    'no-ses': 'SPF does not include amazonses.com',
    none: 'no SPF record',
    unknown: 'SPF could not be checked',
  }[spf];
  const dmarcWords = {
    none: 'DMARC policy none (reports only)',
    quarantine: 'DMARC policy quarantine (failing mail goes to spam)',
    reject: 'DMARC policy reject (failing mail is refused)',
    missing: 'no DMARC record',
    unknown: 'DMARC could not be checked',
  }[dmarc];
  const lines = [`Sender ${domain}: ${spfWords}; ${dmarcWords}; DKIM ${dkim}.`];

  const check: SenderCheck = { domain, spf, dmarc, dkim, lines };
  if (account !== 'no-key' && account !== 'unknown') {
    check.productionAccess = account.productionAccess;
    check.sendingEnabled = account.sendingEnabled;
    if (!account.sendingEnabled) lines.push('SES account: sending is paused, so nothing is delivered.');
    else if (!account.productionAccess) lines.push('SES account: still in the sandbox, so it delivers only to addresses verified in SES.');
  }
  // DMARC that acts on failures, with DKIM not verified and no custom MAIL FROM domain:
  // SES's own bounce domain does not match the From domain, so nothing passes DMARC.
  if ((dmarc === 'quarantine' || dmarc === 'reject') && identity !== 'no-key' && identity !== 'unknown' && identity !== null
    && !(identity.dkimSigning !== false && identity.dkimStatus === 'SUCCESS') && !identity.mailFromVerified) {
    lines.push(`Without verified DKIM, mail from ${domain} fails DMARC and is ${dmarc === 'reject' ? 'refused' : 'sent to spam'}.`);
  }
  return check;
}

// --- The check ------------------------------------------------------------------

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "November's email" for "2026-11". */
function monthWords(key: string): string {
  const month = Number(key.slice(5, 7));
  return month >= 1 && month <= 12 ? `${MONTHS[month - 1]}'s email` : 'a recent email';
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function groupText(reason: Reason, count: number, domain?: string, suggestion?: string): string {
  const at = `${count} at ${domain}`;
  switch (reason) {
    case 'suppressed-bounce': return `${count} suppressed by SES after a bounce`;
    case 'suppressed-complaint': return `${count} suppressed by SES after a spam complaint`;
    case 'typo': return `${at} (looks like a typo of ${suggestion})`;
    case 'no-domain': return `${at} (the domain doesn't exist)`;
    case 'refuses-mail': return `${at} (the domain accepts no email)`;
    case 'no-mail-server': return `${at} (the domain has no mail server)`;
    case 'no-mx': return `${at} (the domain lists no mail server, so mail may not arrive)`;
    case 'send-failed': return `${count} failed the last time they were sent`;
  }
}

const PERMISSIONS = ['ses:ListSuppressedDestinations', 'ses:GetEmailIdentity', 'ses:GetAccount'];

export function couldNotCheck(addresses = 0): DeliveryCheck {
  return {
    status: 'could-not-check', addresses, domains: 0, flagged: 0, unchecked: 0, fine: 0,
    summary: 'Could not check this time.', groups: [], notes: [],
  };
}

/** `run()`, or "could not check" if it throws or takes longer than `ms`. Never throws. */
export async function guardedCheck(run: () => Promise<DeliveryCheck>, ms: number, addresses: number): Promise<DeliveryCheck> {
  const result = await within(
    Promise.resolve().then(run).catch(() => couldNotCheck(addresses)),
    ms
  );
  return result === TIMED_OUT ? couldNotCheck(addresses) : result;
}

/** The check for `recipients` (each `email` already lowercased and trimmed). Never throws. */
export function checkDelivery(deps: DeliveryCheckDeps, recipients: Array<{ id: string; email: string }>): Promise<DeliveryCheck> {
  return guardedCheck(() => runCheck(deps, recipients), (deps.totalMs ?? 10_000) + 250, recipients.length);
}

async function runCheck(deps: DeliveryCheckDeps, recipients: Array<{ id: string; email: string }>): Promise<DeliveryCheck> {
  const lookupMs = deps.lookupMs ?? 2500;
  const deadline = Date.now() + (deps.totalMs ?? 10_000);
  const remaining = () => deadline - Date.now();
  const timeLeft = () => Math.min(lookupMs, remaining());

  const byDomain = new Map<string, string[]>();
  for (const r of recipients) {
    const domain = r.email.slice(r.email.lastIndexOf('@') + 1);
    if (!byDomain.has(domain)) byDomain.set(domain, []);
    byDomain.get(domain)!.push(r.email);
  }

  // Domains, a few at a time; none started once the time is up.
  const verdicts = new Map<string, DomainVerdict>();
  const domainsTask = eachLimited([...byDomain.keys()], deps.concurrency ?? 5, async (domain) => {
    verdicts.set(domain, remaining() <= 0 ? { kind: 'unknown' } : await checkDomain(deps.dns, domain, timeLeft));
  });

  // SES's suppression list, matched against the list's addresses.
  const denied = new Set<string>();
  const reader = 'reader' in deps.ses ? deps.ses.reader : null;
  const suppressionTask = (async (): Promise<{ state: 'checked' | 'partial' | 'unknown'; found: SuppressedAddress[] }> => {
    if (!reader || recipients.length === 0) return { state: 'unknown', found: [] };
    try {
      const listed = await within(reader.listSuppressed(deadline - 500), remaining());
      if (listed === TIMED_OUT) return { state: 'unknown', found: [] };
      const wanted = new Set(recipients.map((r) => r.email));
      return { state: listed.complete ? 'checked' : 'partial', found: listed.addresses.filter((s) => wanted.has(s.email)) };
    } catch (error) {
      const kind = (error as { kind?: unknown })?.kind;
      if (kind === 'denied') denied.add('ses:ListSuppressedDestinations');
      if (kind === 'bad-key') denied.add('bad-key');
      return { state: 'unknown', found: [] };
    }
  })();

  // Recent sends in the ledger.
  const failuresTask = (async (): Promise<LedgerEntry[] | null> => {
    if (!deps.recentSends) return [];
    try {
      const found = await within(Promise.resolve().then(deps.recentSends), remaining());
      return found === TIMED_OUT ? null : found;
    } catch {
      return null;
    }
  })();

  const senderTask = deps.fromEmail
    ? checkSender(deps.dns, deps.ses, deps.fromEmail, timeLeft, denied).catch(() => undefined)
    : Promise.resolve(undefined);

  const [, suppression, failures, sender] = await Promise.all([domainsTask, suppressionTask, failuresTask, senderTask]);

  // Each address's most telling reason.
  const reasonOf = new Map<string, { reason: Reason; domain?: string; suggestion?: string; detail?: string }>();
  const consider = (email: string, entry: { reason: Reason; domain?: string; suggestion?: string; detail?: string }) => {
    const current = reasonOf.get(email);
    if (!current || REASON_ORDER.indexOf(entry.reason) < REASON_ORDER.indexOf(current.reason)) reasonOf.set(email, entry);
  };
  for (const s of suppression.found) {
    consider(s.email, { reason: /complaint/i.test(s.reason) ? 'suppressed-complaint' : 'suppressed-bounce' });
  }
  let uncheckedDomains: string[] = [];
  for (const [domain, emails] of byDomain) {
    const verdict = verdicts.get(domain) ?? { kind: 'unknown' };
    if (verdict.kind === 'unknown') uncheckedDomains.push(domain);
    if (verdict.kind === 'ok' || verdict.kind === 'unknown') continue;
    for (const email of emails) {
      consider(email, { reason: verdict.kind, domain, suggestion: verdict.kind === 'typo' ? verdict.suggestion : undefined });
    }
  }
  const emailOf = new Map(recipients.map((r) => [r.id, r.email]));
  // Only the latest month counts: a failure followed by a good send is not flagged.
  const latest = new Map<string, LedgerEntry>();
  for (const entry of failures ?? []) {
    const prior = latest.get(entry.userId);
    if (!prior || entry.month > prior.month) latest.set(entry.userId, entry);
  }
  for (const [userId, entry] of latest) {
    const email = emailOf.get(userId);
    if (email && entry.status === 'failed') {
      consider(email, { reason: 'send-failed', detail: `${monthWords(entry.month)}, code ${entry.code || 'unknown'}` });
    }
  }

  // Groups: by domain for the domain reasons, by reason otherwise; in REASON_ORDER.
  const groups = new Map<string, DeliveryGroup>();
  for (const [email, entry] of reasonOf) {
    const key = `${entry.reason}|${entry.domain ?? ''}`;
    if (!groups.has(key)) groups.set(key, { reason: entry.reason, domain: entry.domain, suggestion: entry.suggestion, text: '', addresses: [] });
    groups.get(key)!.addresses.push(entry.detail ? `${email} (${entry.detail})` : email);
  }
  const ordered = [...groups.values()].sort(
    (a, b) => REASON_ORDER.indexOf(a.reason) - REASON_ORDER.indexOf(b.reason) || b.addresses.length - a.addresses.length || (a.domain ?? '').localeCompare(b.domain ?? '')
  );
  for (const g of ordered) {
    g.addresses.sort();
    g.text = groupText(g.reason, g.addresses.length, g.domain, g.suggestion);
  }

  const flagged = reasonOf.size;
  uncheckedDomains = uncheckedDomains.sort();
  const unchecked = uncheckedDomains.reduce((n, d) => n + (byDomain.get(d) ?? []).filter((e) => !reasonOf.has(e)).length, 0);
  const fine = recipients.length - flagged - unchecked;
  const total = recipients.length;

  let summary: string;
  if (total === 0) summary = 'Nobody on the mailing list to check.';
  else if (flagged > 0) {
    summary = `${flagged} of ${plural(total, 'address', 'addresses')} may not receive: ${ordered.map((g) => g.text).join(', ')}.`;
    if (unchecked > 0) summary += ` No problem found with ${fine} more; ${unchecked} could not be checked.`;
    else if (fine > 0) summary += ` No problem found with the other ${fine === 1 ? 'one' : fine}.`;
  } else if (unchecked === 0) {
    summary = `No problem found with ${total === 1 ? 'the 1 address' : `the ${total} addresses`} (${plural(byDomain.size, 'domain', 'domains')}).`;
  } else if (fine > 0) {
    summary = `No problem found with ${fine} of ${plural(total, 'address', 'addresses')}; ${unchecked} could not be checked.`;
  } else {
    summary = `Could not check the ${plural(total, 'address', 'addresses')} this time.`;
  }

  const notes: string[] = [];
  if (uncheckedDomains.length > 0) {
    notes.push(`Could not check ${plural(uncheckedDomains.length, 'domain', 'domains')} (the lookup failed or ran out of time), ${plural(unchecked, 'address', 'addresses')}: ${uncheckedDomains.join(', ')}.`);
  }
  if (suppression.found.length > 0) {
    notes.push('SES drops mail to a suppressed address without telling the app. Once the address works again, remove it in the SES console under Suppression list.');
  }
  if (denied.has('bad-key')) {
    notes.push('SES checks: AWS refused the sign-in (check SES_ROLE_ARN, or SES_ACCESS_KEY_ID and SES_SECRET_ACCESS_KEY).');
  } else if (denied.size > 0) {
    notes.push(`SES checks not readable: the AWS key needs ${PERMISSIONS.filter((p) => denied.has(p)).join(', ')}.`);
  }
  if ('missing' in deps.ses) {
    if (deps.ses.missing === 'no-key') {
      notes.push("Not checked: SES's suppression list (addresses SES stopped sending to after a bounce or complaint). It needs an AWS key with read access; the SMTP login can't read it.");
    } else if (deps.ses.missing === 'no-region') {
      notes.push("Not checked: SES's suppression list. Set SES_REGION, since the SMTP host doesn't name one.");
    }
  } else if (total > 0 && !denied.has('ses:ListSuppressedDestinations') && !denied.has('bad-key')) {
    if (suppression.state === 'unknown') notes.push("SES's suppression list could not be checked this time.");
    else if (suppression.state === 'partial') notes.push("SES's suppression list was only partly read (it is very long, or time ran out).");
    else if (suppression.found.length === 0) notes.push("None of these addresses are on SES's suppression list.");
  }
  if (failures === null) notes.push('Recent failed sends could not be read this time.');
  if (sender) notes.push(...sender.lines);

  return { status: 'checked', addresses: total, domains: byDomain.size, flagged, unchecked, fine, summary, groups: ordered, notes, sender };
}

/** The check as plain lines, for the test email. */
export function deliveryLines(check: DeliveryCheck): string[] {
  return [
    check.summary,
    ...check.groups.map((g) => `• ${g.text}: ${g.addresses.join(', ')}`),
    ...check.notes,
  ];
}
