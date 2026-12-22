import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  checkDelivery,
  checkDomain,
  deliveryLines,
  editDistance,
  guardedCheck,
  likelyTypoOf,
  type DeliveryCheck,
  type DnsLookup,
  type LedgerEntry,
  type MxRecord,
} from '../../lib/email/deliveryCheck.ts';
import {
  regionFromSmtpHost,
  sesAccessFromEnv,
  sesReader,
  SesApiError,
  sigV4,
  type SesAccess,
  type SesReader,
} from '../../lib/email/sesApi.ts';
import { recentLedgerMonths, sendTestEmail } from '../../lib/email/testSend.ts';
import type { MailerStore } from '../../lib/email/recipients.ts';

// --- Fakes: no live DNS, no AWS ----------------------------------------------------

const fail = (code: string) => Object.assign(new Error(code), { code });
const HANG = 'HANG';

type Answer<T> = T | string; // a string is an error code to throw, or HANG
interface Zone { mx?: Answer<MxRecord[]>; a?: Answer<string[]>; aaaa?: Answer<string[]>; txt?: Answer<string[][]> }

/** A resolver answering from `zones`; anything not listed does not exist. Counts calls and lookups in flight. */
function fakeDns(zones: Record<string, Zone>, delayMs = 0) {
  const calls: string[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const answer = async <T>(kind: keyof Zone, name: string): Promise<T> => {
    calls.push(`${kind} ${name}`);
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
      const zone = zones[name];
      if (!zone) throw fail('ENOTFOUND');
      const value = zone[kind];
      if (value === HANG) return await new Promise<T>(() => {});
      if (typeof value === 'string') throw fail(value);
      if (value === undefined) throw fail('ENODATA');
      return value as T;
    } finally {
      inFlight--;
    }
  };
  const dns: DnsLookup = {
    resolveMx: (name) => answer('mx', name),
    resolve4: (name) => answer('a', name),
    resolve6: (name) => answer('aaaa', name),
    resolveTxt: (name) => answer('txt', name),
  };
  return { dns, calls, maxInFlight: () => maxInFlight };
}

const MX = (host: string): MxRecord[] => [{ exchange: host, priority: 10 }];
const NULL_MX: MxRecord[] = [{ exchange: '', priority: 0 }];
const NO_SES: SesAccess = { missing: 'no-key' };

/** An SES reader answering from fixed data; a value that is an Error is thrown. */
function fakeSes(over: Partial<{ suppressed: Array<{ email: string; reason: string }> | Error; identity: object | null | Error; account: object | Error }>) {
  const calls: string[] = [];
  const reader: SesReader = {
    async listSuppressed() {
      calls.push('list');
      if (over.suppressed instanceof Error) throw over.suppressed;
      return { addresses: over.suppressed ?? [], complete: true };
    },
    async getIdentity(identity) {
      calls.push(`identity ${identity}`);
      if (over.identity instanceof Error) throw over.identity;
      return (over.identity === undefined ? { dkimStatus: 'SUCCESS', dkimSigning: true } : over.identity) as never;
    },
    async getAccount() {
      calls.push('account');
      if (over.account instanceof Error) throw over.account;
      return (over.account ?? { productionAccess: true, sendingEnabled: true }) as never;
    },
  };
  return { access: { reader, region: 'us-east-1' } as SesAccess, calls };
}

const people = (emails: string[]) => emails.map((email, i) => ({ id: `u${i}`, email }));

// --- Typos ---------------------------------------------------------------------------

test('typos of the big providers are caught', () => {
  const cases: Array<[string, string]> = [
    ['gmial.com', 'gmail.com'], ['gamil.com', 'gmail.com'], ['gmail.co', 'gmail.com'], ['gmail.con', 'gmail.com'],
    ['gmai.com', 'gmail.com'], ['hotmial.com', 'hotmail.com'], ['hotmai.com', 'hotmail.com'], ['yahooo.com', 'yahoo.com'],
    ['yaho.com', 'yahoo.com'], ['outlok.com', 'outlook.com'], ['outllook.com', 'outlook.com'], ['iclod.com', 'icloud.com'],
    ['aol.con', 'aol.com'], ['comcast.ner', 'comcast.net'], ['verizon.nett', 'verizon.net'],
  ];
  for (const [domain, expected] of cases) assert.equal(likelyTypoOf(domain), expected, domain);
});

test('real domains, including ones a letter away from a big provider, are not typos', () => {
  for (const domain of [
    'gmail.com', 'ymail.com', 'mail.com', 'email.com', 'yahoo.ca', 'yahoo.co.uk', 'hotmail.co.uk', 'live.ca',
    'aim.com', 'aon.com', 'att.net', 'me.com', 'mac.com', 'example.org', 'ourfamily.com', 'gmx.com', 'hotmail.fr',
  ]) {
    assert.equal(likelyTypoOf(domain), null, domain);
  }
});

test('edit distance counts a swapped pair as one edit', () => {
  assert.equal(editDistance('gmial', 'gmail'), 1);
  assert.equal(editDistance('gmail', 'gmail'), 0);
  assert.equal(editDistance('hotmai', 'hotmail'), 1);
  assert.equal(editDistance('', 'abc'), 3);
});

// --- One domain ----------------------------------------------------------------------

test('each kind of domain gets its verdict; failed lookups are unknown, not bad', async () => {
  const { dns } = fakeDns({
    'good.org': { mx: MX('mx.good.org') },
    'nullmx.org': { mx: NULL_MX, a: ['192.0.2.1'] },
    'webonly.org': { mx: 'ENODATA', a: ['192.0.2.1'] },
    'v6only.org': { mx: 'ENODATA', a: 'ENODATA', aaaa: ['2001:db8::1'] },
    'nothing.org': { mx: 'ENODATA', a: 'ENODATA', aaaa: 'ENODATA' },
    'servfail.org': { mx: 'ESERVFAIL' },
    'slow.org': { mx: HANG },
    'halfslow.org': { mx: 'ENODATA', a: 'ENODATA', aaaa: HANG },
  });
  const left = () => 30;
  const verdict = async (domain: string) => (await checkDomain(dns, domain, left)).kind;
  assert.equal(await verdict('good.org'), 'ok');
  assert.equal(await verdict('nullmx.org'), 'refuses-mail');
  assert.equal(await verdict('webonly.org'), 'no-mx');
  assert.equal(await verdict('v6only.org'), 'no-mx');
  assert.equal(await verdict('nothing.org'), 'no-mail-server');
  assert.equal(await verdict('missing.invalid'), 'no-domain');
  assert.equal(await verdict('servfail.org'), 'unknown');
  assert.equal(await verdict('slow.org'), 'unknown');
  assert.equal(await verdict('halfslow.org'), 'unknown');
  // A typo is reported without looking it up.
  assert.deepEqual(await checkDomain(dns, 'gmial.com', left), { kind: 'typo', suggestion: 'gmail.com' });
});

// --- The whole check ---------------------------------------------------------------------

test('the check groups problem addresses by reason, counts the rest, and looks each domain up once', async () => {
  const { dns, calls, maxInFlight } = fakeDns({
    'gmail.com': { mx: MX('gmail-smtp-in.l.google.com') },
    'nullmx.org': { mx: NULL_MX },
    'slow.org': { mx: HANG },
    ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`d${i}.org`, { mx: MX(`mx.d${i}.org`) }])),
  }, 5);
  const ses = fakeSes({ suppressed: [{ email: 'carl@gmail.com', reason: 'BOUNCE' }, { email: 'someone-else@x.org', reason: 'BOUNCE' }] });
  const fine = [...Array.from({ length: 30 }, (_, i) => `p${i}@gmail.com`), ...Array.from({ length: 12 }, (_, i) => `p@d${i}.org`)];
  const recipients = people(['ann@gmial.com', 'bob@gmial.com', 'carl@gmail.com', 'dee@nowhere.invalid', 'eve@nullmx.org', 'fay@slow.org', ...fine]);

  const check = await checkDelivery({ dns, ses: ses.access, lookupMs: 60, totalMs: 1000, concurrency: 3 }, recipients);

  assert.equal(check.status, 'checked');
  assert.equal(check.addresses, 48);
  assert.equal(check.flagged, 5);
  assert.equal(check.unchecked, 1);
  assert.equal(check.fine, 42);
  assert.equal(
    check.summary,
    '5 of 48 addresses may not receive: 1 suppressed by SES after a bounce, 2 at gmial.com (looks like a typo of gmail.com), '
      + "1 at nowhere.invalid (the domain doesn't exist), 1 at nullmx.org (the domain accepts no email). "
      + 'No problem found with 42 more; 1 could not be checked.'
  );
  assert.deepEqual(check.groups.map((g) => [g.reason, g.addresses]), [
    ['suppressed-bounce', ['carl@gmail.com']],
    ['typo', ['ann@gmial.com', 'bob@gmial.com']],
    ['no-domain', ['dee@nowhere.invalid']],
    ['refuses-mail', ['eve@nullmx.org']],
  ]);
  // Fine addresses are counted, never listed.
  assert.doesNotMatch(JSON.stringify(check), /p\d+@gmail\.com|p@d\d+\.org/);
  // A suppressed address that is not on the list is not mentioned.
  assert.doesNotMatch(JSON.stringify(check), /someone-else/);
  assert.ok(check.notes.some((n) => /Could not check 1 domain .*: slow\.org\./.test(n)));
  assert.ok(check.notes.some((n) => /remove it in the SES console under Suppression list/.test(n)));
  // Each domain once (gmail.com has 31 people on it), and never more than 3 at a time.
  const mxCalls = calls.filter((c) => c.startsWith('mx '));
  assert.equal(mxCalls.length, new Set(mxCalls).size);
  assert.equal(mxCalls.filter((c) => c === 'mx gmail.com').length, 1);
  assert.ok(!mxCalls.includes('mx gmial.com'), 'a typo is not looked up');
  assert.ok(maxInFlight() <= 3, `at most 3 lookups at once, saw ${maxInFlight()}`);
});

test('nothing wrong: one line, and SES says none are suppressed', async () => {
  const { dns } = fakeDns({ 'gmail.com': { mx: MX('gmail-smtp-in.l.google.com') }, 'a.org': { mx: MX('mx.a.org') } });
  const check = await checkDelivery({ dns, ses: fakeSes({}).access }, people(['x@gmail.com', 'y@gmail.com', 'z@a.org']));
  assert.equal(check.summary, 'No problem found with the 3 addresses (2 domains).');
  assert.deepEqual(check.groups, []);
  assert.ok(check.notes.includes("None of these addresses are on SES's suppression list."));
});

test('the whole check is bounded: lookups that never answer end as "could not check" in time', async () => {
  const { dns } = fakeDns({ 'a.org': { mx: HANG }, 'b.org': { mx: HANG }, 'c.org': { mx: HANG }, 'd.org': { mx: HANG } });
  const started = Date.now();
  const check = await checkDelivery(
    { dns, ses: NO_SES, lookupMs: 100, totalMs: 150, concurrency: 1, fromEmail: 'noreply@a.org' },
    people(['1@a.org', '2@b.org', '3@c.org', '4@d.org'])
  );
  const took = Date.now() - started;
  assert.ok(took < 600, `took ${took} ms`);
  assert.equal(check.flagged, 0);
  assert.equal(check.unchecked, 4);
  assert.equal(check.summary, 'Could not check the 4 addresses this time.');
});

test('errors anywhere never escape: a throwing resolver, SES or ledger still gives an answer', async () => {
  const throwing: DnsLookup = {
    resolveMx: () => { throw new Error('boom'); },
    resolve4: () => { throw new Error('boom'); },
    resolve6: () => { throw new Error('boom'); },
    resolveTxt: () => { throw new Error('boom'); },
  };
  const check = await checkDelivery(
    {
      dns: throwing,
      ses: fakeSes({ suppressed: new Error('down'), identity: new Error('down'), account: new Error('down') }).access,
      recentSends: async () => { throw new Error('firestore down'); },
      fromEmail: 'noreply@ourfamily.com',
    },
    people(['a@b.org'])
  );
  assert.equal(check.status, 'checked');
  assert.equal(check.unchecked, 1);
  assert.ok(check.notes.includes('Recent failed sends could not be read this time.'));
  assert.ok(check.notes.includes("SES's suppression list could not be checked this time."));

  const thrown = await guardedCheck(async () => { throw new Error('bug'); }, 1000, 7);
  assert.equal(thrown.status, 'could-not-check');
  assert.equal(thrown.summary, 'Could not check this time.');
  const hung = await guardedCheck(() => new Promise<DeliveryCheck>(() => {}), 30, 7);
  assert.equal(hung.status, 'could-not-check');
});

test('SES: no key, no permission, and a refused key each say so plainly', async () => {
  const { dns } = fakeDns({ 'a.org': { mx: MX('mx.a.org') } });
  const list = people(['x@a.org']);

  const noKey = await checkDelivery({ dns, ses: NO_SES }, list);
  assert.ok(noKey.notes.some((n) => /^Not checked: SES's suppression list .*the SMTP login can't read it\.$/.test(n)));

  const denied = new SesApiError('denied', 'AccessDeniedException');
  const noRights = await checkDelivery(
    { dns, ses: fakeSes({ suppressed: denied, identity: denied, account: denied }).access, fromEmail: 'noreply@a.org' },
    list
  );
  assert.ok(noRights.notes.includes('SES checks not readable: the AWS key needs ses:ListSuppressedDestinations, ses:GetEmailIdentity, ses:GetAccount.'));
  assert.ok(!noRights.notes.some((n) => /could not be checked this time/.test(n)), 'AccessDenied is not reported twice');

  const badKey = await checkDelivery({ dns, ses: fakeSes({ suppressed: new SesApiError('bad-key', 'UnrecognizedClientException') }).access }, list);
  assert.ok(badKey.notes.some((n) => /AWS refused the sign-in/.test(n)));
});

test('failed sends: flagged when the latest month failed, not when a later one went through', async () => {
  const { dns } = fakeDns({ 'a.org': { mx: MX('mx.a.org') } });
  const ledger: LedgerEntry[] = [
    { userId: 'u0', month: '2026-11', status: 'failed', code: '550' },
    { userId: 'u1', month: '2026-10', status: 'failed', code: '550' },
    { userId: 'u1', month: '2026-11', status: 'sent' },
    { userId: 'gone', month: '2026-11', status: 'failed', code: '550' },
  ];
  const check = await checkDelivery({ dns, ses: NO_SES, recentSends: async () => ledger }, people(['x@a.org', 'y@a.org']));
  assert.deepEqual(check.groups.map((g) => [g.text, g.addresses]), [
    ['1 failed the last time they were sent', ["x@a.org (November's email, code 550)"]],
  ]);
});

test('sender: SPF, DMARC and DKIM in one line, with a warning only when it matters', async () => {
  const zones = {
    'ourfamily.com': { txt: [['v=spf1 include:amazonses.com ', '~all']] },
    '_dmarc.ourfamily.com': { txt: [['v=DMARC1; p=quarantine; rua=mailto:d@ourfamily.com']] },
    'mail.other.org': { txt: [['v=spf1 mx -all']] },
    '_dmarc.other.org': { txt: [['v=DMARC1; p=reject']] },
  };
  const { dns } = fakeDns(zones);

  const good = await checkDelivery({ dns, ses: fakeSes({}).access, fromEmail: 'noreply@ourfamily.com' }, []);
  assert.equal(good.summary, 'Nobody on the mailing list to check.');
  assert.deepEqual(good.sender?.lines, [
    'Sender ourfamily.com: SPF includes amazonses.com; DMARC policy quarantine (failing mail goes to spam); DKIM verified in SES.',
  ]);

  // A subdomain with no DMARC record of its own takes its parent's; DKIM pending; still in the sandbox.
  const ses = fakeSes({ identity: { dkimStatus: 'PENDING', dkimSigning: true }, account: { productionAccess: false, sendingEnabled: true } });
  const bad = await checkDelivery({ dns, ses: ses.access, fromEmail: 'News@Mail.Other.org' }, []);
  assert.deepEqual(bad.sender?.lines, [
    'Sender mail.other.org: SPF does not include amazonses.com; DMARC policy reject (failing mail is refused); DKIM still pending in SES.',
    'SES account: still in the sandbox, so it delivers only to addresses verified in SES.',
    'Without verified DKIM, mail from mail.other.org fails DMARC and is refused.',
  ]);
  assert.deepEqual(ses.calls.filter((c) => c.startsWith('identity')), ['identity mail.other.org']);

  const noKey = await checkDelivery({ dns, ses: NO_SES, fromEmail: 'noreply@nowhere.invalid' }, []);
  assert.deepEqual(noKey.sender?.lines, ['Sender nowhere.invalid: no SPF record; no DMARC record; DKIM not checked (no SES API key).']);
});

test('the email lines: summary, each group with its addresses, then the notes', () => {
  const lines = deliveryLines({
    status: 'checked', addresses: 3, domains: 2, flagged: 2, unchecked: 0, fine: 1,
    summary: 'S', notes: ['N'],
    groups: [{ reason: 'typo', domain: 'gmial.com', suggestion: 'gmail.com', text: '2 at gmial.com (looks like a typo of gmail.com)', addresses: ['a@gmial.com', 'b@gmial.com'] }],
  });
  assert.deepEqual(lines, ['S', '• 2 at gmial.com (looks like a typo of gmail.com): a@gmial.com, b@gmial.com', 'N']);
});

// --- SES API ----------------------------------------------------------------------------

test('SigV4 matches AWS\'s published example signature', () => {
  const signed = sigV4({
    method: 'GET', host: 'iam.amazonaws.com', path: '/',
    query: [['Version', '2010-05-08'], ['Action', 'ListUsers']],
    headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8' },
    region: 'us-east-1', service: 'iam',
    accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
    now: new Date('2015-08-30T12:36:00Z'),
  });
  assert.equal(signed.signature, '5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7');
  assert.equal(signed.url, 'https://iam.amazonaws.com/?Action=ListUsers&Version=2010-05-08');
  assert.equal(
    signed.headers.authorization,
    'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/iam/aws4_request, SignedHeaders=content-type;host;x-amz-date, Signature=5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7'
  );
});

function fakeFetch(handler: (url: URL) => { status: number; body?: unknown; type?: string }) {
  const requests: Array<{ url: URL; headers: Record<string, string> }> = [];
  const doFetch = (async (input: string | URL, init?: { headers?: Record<string, string> }) => {
    const url = new URL(String(input));
    requests.push({ url, headers: init?.headers ?? {} });
    const { status, body, type } = handler(url);
    return new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers: type ? { 'x-amzn-errortype': type } : {},
    });
  }) as typeof fetch;
  return { doFetch, requests };
}

test('the SES reader pages the suppression list, signs every call, and reads DKIM and the account', async () => {
  const { doFetch, requests } = fakeFetch((url) => {
    if (url.pathname === '/v2/email/suppression/addresses') {
      return url.searchParams.get('NextToken')
        ? { status: 200, body: { SuppressedDestinationSummaries: [{ EmailAddress: 'B@x.org', Reason: 'COMPLAINT' }] } }
        : { status: 200, body: { SuppressedDestinationSummaries: [{ EmailAddress: 'a@x.org', Reason: 'BOUNCE' }], NextToken: 'tok+/=' } };
    }
    if (url.pathname === '/v2/email/identities/ourfamily.com') {
      return { status: 200, body: { DkimAttributes: { Status: 'SUCCESS', SigningEnabled: true }, VerifiedForSendingStatus: true, MailFromAttributes: { MailFromDomainStatus: 'SUCCESS' } } };
    }
    if (url.pathname === '/v2/email/account') return { status: 200, body: { ProductionAccessEnabled: false, SendingEnabled: true } };
    return { status: 404, type: 'NotFoundException' };
  });
  const reader = sesReader({ region: 'us-east-1', credentials: { accessKeyId: 'AKIDTEST', secretAccessKey: 'secret' }, fetch: doFetch, now: () => new Date('2026-11-11T00:00:00Z') });

  assert.deepEqual(await reader.listSuppressed(Date.now() + 5000), {
    addresses: [{ email: 'a@x.org', reason: 'BOUNCE' }, { email: 'b@x.org', reason: 'COMPLAINT' }],
    complete: true,
  });
  assert.equal(requests[1].url.searchParams.get('NextToken'), 'tok+/=');
  assert.deepEqual(await reader.getIdentity('ourfamily.com'), { dkimStatus: 'SUCCESS', dkimSigning: true, verified: true, mailFromVerified: true });
  assert.equal(await reader.getIdentity('noreply@ourfamily.com'), null);
  assert.equal(requests.at(-1)!.url.pathname, '/v2/email/identities/noreply%40ourfamily.com');
  assert.deepEqual(await reader.getAccount(), { productionAccess: false, sendingEnabled: true });
  for (const r of requests) {
    assert.equal(r.url.host, 'email.us-east-1.amazonaws.com');
    assert.match(r.headers.authorization, /^AWS4-HMAC-SHA256 Credential=AKIDTEST\/20261111\/us-east-1\/ses\/aws4_request, SignedHeaders=host;x-amz-date, Signature=[0-9a-f]{64}$/);
    assert.equal(r.headers['x-amz-date'], '20261111T000000Z');
    assert.doesNotMatch(JSON.stringify(r), /secret/);
  }
});

test('SES errors: AccessDenied and a refused key are told apart; the AWS message is never kept', async () => {
  const run = async (status: number, type: string) => {
    const { doFetch } = fakeFetch(() => ({ status, type, body: { message: 'User: arn:aws:iam::123456789012:user/smtp is not authorized' } }));
    const reader = sesReader({ region: 'us-east-1', credentials: { accessKeyId: 'A', secretAccessKey: 'S' }, fetch: doFetch });
    return reader.getAccount().then(() => null, (error: SesApiError) => error);
  };
  const denied = await run(403, 'AccessDeniedException:http://internal.amazon.com/coral/');
  assert.equal(denied?.kind, 'denied');
  assert.doesNotMatch(denied?.message ?? '', /arn:|123456789012/);
  assert.equal((await run(403, 'UnrecognizedClientException'))?.kind, 'bad-key');
  assert.equal((await run(500, 'InternalFailure'))?.kind, 'failed');
});

test('SES access from the environment: the region from the SMTP host, or why there is none', () => {
  assert.equal(regionFromSmtpHost('email-smtp.us-east-1.amazonaws.com'), 'us-east-1');
  assert.equal(regionFromSmtpHost('email-smtp.eu-west-2.amazonaws.com'), 'eu-west-2');
  assert.equal(regionFromSmtpHost('smtp.gmail.com'), null);
  assert.deepEqual(sesAccessFromEnv({ SMTP_HOST: 'email-smtp.us-east-1.amazonaws.com' }), { missing: 'no-key' });
  assert.deepEqual(sesAccessFromEnv({ SMTP_HOST: 'smtp.gmail.com' }), { missing: 'not-ses' });
  assert.deepEqual(sesAccessFromEnv({ SES_ACCESS_KEY_ID: 'A', SES_SECRET_ACCESS_KEY: 'S' }), { missing: 'no-region' });
  const ok = sesAccessFromEnv({ SMTP_HOST: 'email-smtp.us-east-1.amazonaws.com', SES_ACCESS_KEY_ID: 'A', SES_SECRET_ACCESS_KEY: 'S', SES_REGION: 'us-west-2' });
  assert.ok('reader' in ok && ok.region === 'us-west-2');
});

// --- In the test send ------------------------------------------------------------------------

const ADMIN = 'admin@example.com';
const HTML = '<html><body><p>December birthdays</p></body></html>';
const NOW = new Date('2026-11-09T15:00:00Z');

function listDb(emails: string[]): MailerStore {
  return {
    collection: (name) => ({
      doc: () => ({ get: async () => ({ exists: false, data: () => undefined }) }),
      where: () => ({
        get: async () => ({ docs: name === 'users' ? emails.map((email, i) => ({ id: `u${i}`, data: () => ({ email, mailingList: true }) })) : [] }),
      }),
    }),
  };
}

test('the ledger months read for failures: the next run\'s and the two before', () => {
  assert.deepEqual(recentLedgerMonths(NOW), ['2026-12', '2026-11', '2026-10']);
  assert.deepEqual(recentLedgerMonths(new Date('2027-01-05T00:00:00Z')), ['2027-02', '2027-01', '2026-12']);
});

test('the test email carries the check, still goes to the admin alone, and lists only flagged addresses', async () => {
  const { dns } = fakeDns({ 'gmail.com': { mx: MX('gmail-smtp-in.l.google.com') } });
  const sent: Array<{ to: string; html: string }> = [];
  const seen: { months?: string[] } = {};
  const result = await sendTestEmail(
    {
      db: listDb(['ann@gmial.com', 'ok1@gmail.com', 'ok2@gmail.com']),
      send: async (message) => { sent.push(message); },
      checkDelivery: (recipients, months) => { seen.months = months; return checkDelivery({ dns, ses: NO_SES }, recipients); },
      now: NOW,
    },
    { to: ADMIN, month: 11, subject: '[TEST] December', html: HTML }
  );
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, ADMIN);
  assert.deepEqual(seen.months, ['2026-12', '2026-11', '2026-10']);
  assert.equal(result.delivery?.summary, '1 of 3 addresses may not receive: 1 at gmial.com (looks like a typo of gmail.com). No problem found with the other 2.');
  const html = sent[0].html;
  assert.ok(html.includes('<strong>Delivery check</strong>'));
  assert.ok(html.includes('• 1 at gmial.com (looks like a typo of gmail.com): ann@gmial.com'));
  assert.ok(html.indexOf('Delivery check') < html.indexOf('December birthdays'));
  assert.doesNotMatch(html, /ok\d@gmail\.com/);
});

test('a check that throws or hangs never stops or delays the test email past its bound', async () => {
  for (const checkDelivery of [
    async () => { throw new Error('bug'); },
    () => new Promise<DeliveryCheck>(() => {}),
  ]) {
    const sent: string[] = [];
    const started = Date.now();
    const result = await sendTestEmail(
      { db: listDb(['a@b.org']), send: async (m) => { sent.push(m.html); }, checkDelivery, checkMs: 50, now: NOW },
      { to: ADMIN, month: 11, subject: 's', html: HTML }
    );
    assert.ok(Date.now() - started < 500);
    assert.equal(sent.length, 1);
    assert.equal(result.delivery?.status, 'could-not-check');
    assert.ok(sent[0].includes('Could not check this time.'));
  }
});
