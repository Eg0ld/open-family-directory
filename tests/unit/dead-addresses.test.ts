import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DnsLookup, MxRecord } from '../../lib/email/deliveryCheck.ts';
import { splitDeadAddresses } from '../../lib/email/deadAddresses.ts';
import { buildRunReport, type RunReport } from '../../lib/email/runReport.ts';

const fail = (code: string) => Object.assign(new Error(code), { code });

/** A resolver over fixed zones; a missing domain is ENOTFOUND, a missing record ENODATA. */
function fakeDns(zones: Record<string, { mx?: MxRecord[] | string; a?: string[] | string; hang?: boolean }>) {
  const asked: string[] = [];
  const answer = async <T>(kind: 'mx' | 'a', name: string): Promise<T> => {
    asked.push(`${kind} ${name}`);
    const zone = zones[name];
    if (!zone) throw fail('ENOTFOUND');
    if (zone.hang) return new Promise<T>(() => {});
    const value = zone[kind];
    if (typeof value === 'string') throw fail(value);
    if (value === undefined) throw fail('ENODATA');
    return value as T;
  };
  const dns: DnsLookup = {
    resolveMx: (name) => answer('mx', name),
    resolve4: (name) => answer('a', name),
    resolve6: async () => { throw fail('ENODATA'); },
    resolveTxt: async () => [],
  };
  return { dns, asked };
}

const person = (id: string, email: string, firstName = '', lastName = '') => ({ id, email, firstName, lastName });

test('a domain that refuses mail, does not exist or has no mail server is left out and named', async () => {
  const { dns, asked } = fakeDns({
    'example.com': { mx: [{ exchange: 'mx.example.com', priority: 10 }] },
    'nullmx.example': { mx: [{ exchange: '', priority: 0 }] },
    'nomail.example': { a: 'ENODATA' },
    'website.example': { a: ['192.0.2.1'] },
  });
  const { live, dead } = await splitDeadAddresses(dns, [
    person('u1', 'ada@example.com', 'Ada', 'Example'),
    person('u2', 'bea@nullmx.example', 'Bea', 'Sample'),
    person('u3', 'cy@gone.example', 'Cy', 'Sample'),
    person('u4', 'dee@nomail.example'),
    person('u5', 'eve@website.example', 'Eve'),
    person('u6', 'fay@example.com', 'Fay'),
  ]);
  assert.deepEqual(live.map((r) => r.id), ['u1', 'u5', 'u6'], 'no MX but a website is risky, not dead: it is still sent');
  assert.deepEqual(dead, [
    { userId: 'u2', name: 'Bea Sample', email: 'bea@nullmx.example', reason: 'refuses-mail' },
    { userId: 'u3', name: 'Cy Sample', email: 'cy@gone.example', reason: 'no-domain' },
    { userId: 'u4', name: 'dee@nomail.example', email: 'dee@nomail.example', reason: 'no-mail-server' },
  ]);
  assert.equal(asked.filter((q) => q === 'mx example.com').length, 1, 'each domain is looked up once');
});

test('a lookup that fails or runs out of time never leaves anyone out', async () => {
  const { dns } = fakeDns({ 'slow.example': { hang: true }, 'broken.example': { mx: 'ESERVFAIL' } });
  const started = Date.now();
  const { live, dead } = await splitDeadAddresses(dns, [person('u1', 'a@slow.example'), person('u2', 'b@broken.example')], { lookupMs: 50, totalMs: 200 });
  assert.deepEqual(live.map((r) => r.id), ['u1', 'u2']);
  assert.deepEqual(dead, []);
  assert.ok(Date.now() - started < 2000);
});

test('a typo of a big provider is still sent: only DNS decides who is skipped', async () => {
  const { dns } = fakeDns({ 'gmial.com': { mx: [{ exchange: 'mx.gmial.com', priority: 1 }] } });
  const { live } = await splitDeadAddresses(dns, [person('u1', 'a@gmial.com')]);
  assert.deepEqual(live.map((r) => r.id), ['u1']);
});

test('the run report names the people left out and why', () => {
  const report: RunReport = {
    via: 'cron', month: 0, year: 2027, counts: { total: 2, sent: 2, failed: 0, skipped: 0 }, withoutEmail: 0, finished: true,
    deadAddresses: [{ userId: 'u2', name: 'Bea <Sample>', email: 'bea@nullmx.example', reason: 'refuses-mail' }],
  };
  const { subject, html } = buildRunReport(report);
  assert.equal(subject, "Monthly email report, January 2027: 2 sent, 1 not sent (address can't receive mail)");
  assert.ok(html.includes('<strong>Bea &lt;Sample&gt;</strong>, bea@nullmx.example: the domain takes no mail'));
  assert.ok(html.includes("Address can&#x27;t receive mail (not sent)"));
  assert.ok(!buildRunReport({ ...report, deadAddresses: [] }).html.includes('cannot receive mail'));
});
