// Signing in to Firebase and Amazon SES with Vercel's identity token: when it
// is on, what it asks for, and that no key or password is needed or leaked.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { externalAccount, keylessCredential, keylessFromEnv, signInFirestore } from '../../lib/firebase/keyless.ts';
import { resetRoleCredentials, roleCredentials, sendAsRole, sesAccess, sesRoleFromEnv } from '../../lib/email/sesRole.ts';
import { mailConfigFromEnv, mailReady } from '../../lib/email/config.ts';
import { sendEmail } from '../../lib/email/smtp.ts';

const ROOT = join(import.meta.dirname, '..', '..');
const PROVIDER = 'projects/123456789012/locations/global/workloadIdentityPools/vercel/providers/family';
const ACCOUNT = 'firebase-adminsdk-abc@our-family.iam.gserviceaccount.com';
const ON = { VERCEL: '1', GCP_WORKLOAD_PROVIDER: PROVIDER, GCP_SERVICE_ACCOUNT: ACCOUNT };
const ROLE = { arn: 'arn:aws:iam::123456789012:role/family-mail', region: 'us-east-1' };
const NOW = new Date('2026-12-01T12:00:00Z');

afterEach(resetRoleCredentials);

test('Firebase: on only on Vercel with both names; half a pair or a wrong shape stops the start', () => {
  assert.deepEqual(keylessFromEnv(ON), { provider: PROVIDER, serviceAccount: ACCOUNT });
  assert.equal(keylessFromEnv({}), null);
  assert.equal(keylessFromEnv({ VERCEL: '1' }), null);
  assert.equal(keylessFromEnv({ ...ON, VERCEL: undefined }), null, 'a local copy keeps using its key');
  assert.throws(() => keylessFromEnv({ ...ON, GCP_SERVICE_ACCOUNT: '' }), /GCP_SERVICE_ACCOUNT/);
  assert.throws(() => keylessFromEnv({ ...ON, GCP_WORKLOAD_PROVIDER: 'vercel' }), /GCP_WORKLOAD_PROVIDER/);
});

test('Firebase: the settings name the provider and the account, and fetch the token when asked', async () => {
  const settings = externalAccount({ provider: PROVIDER, serviceAccount: ACCOUNT }, async () => 'the-token');
  assert.equal(settings.audience, `//iam.googleapis.com/${PROVIDER}`);
  assert.ok(settings.service_account_impersonation_url.endsWith(`/serviceAccounts/${ACCOUNT}:generateAccessToken`));
  assert.equal(await settings.subject_token_supplier.getSubjectToken(), 'the-token');
});

test('Firebase: firebase-admin still signs in where this replaces it', async () => {
  const keyless = { provider: PROVIDER, serviceAccount: ACCOUNT };
  const asked: string[] = [];
  const credential = keylessCredential(keyless, 'our-family', async () => {
    asked.push('token');
    throw new Error('no token here');
  });
  // Its own sign-in would look for a key file or a metadata server; this one asks for Vercel's token.
  await assert.rejects(credential.getAccessToken(), /no token here/);
  assert.deepEqual(asked, ['token']);
  const app = initializeApp({ credential, projectId: 'our-family' }, 'keyless-test');
  try {
    const db = getFirestore(app);
    signInFirestore(db, keyless, async () => 't');
    assert.equal(db.collection('users').path, 'users');
  } finally {
    await deleteApp(app);
  }
});

/** Amazon, answering the sign-in and one send. */
function amazon(overrides: { signIn?: () => Response; send?: () => Response; from?: Date } = {}) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const doFetch = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), init });
    if (String(url).startsWith('https://sts.')) {
      return (overrides.signIn ?? (() => Response.json({
        AssumeRoleWithWebIdentityResponse: { AssumeRoleWithWebIdentityResult: { Credentials: {
          AccessKeyId: 'ASIATEST', SecretAccessKey: 'short-lived', SessionToken: 'session', Expiration: (overrides.from ?? NOW).getTime() / 1000 + 900,
        } } },
      })))();
    }
    return (overrides.send ?? (() => Response.json({ MessageId: 'm-1' })))();
  }) as unknown as typeof fetch;
  return { calls, doFetch };
}

test('SES: the role and its region come from the settings, and a wrong one is named', () => {
  assert.equal(sesRoleFromEnv({}), null);
  assert.deepEqual(sesRoleFromEnv({ SES_ROLE_ARN: ROLE.arn, SES_REGION: 'us-east-1' }), ROLE);
  assert.deepEqual(sesRoleFromEnv({ SES_ROLE_ARN: ROLE.arn, SMTP_HOST: 'email-smtp.us-east-1.amazonaws.com' }), ROLE);
  assert.throws(() => sesRoleFromEnv({ SES_ROLE_ARN: ROLE.arn }), /SES_REGION/);
  assert.throws(() => sesRoleFromEnv({ SES_ROLE_ARN: 'family-mail', SES_REGION: 'us-east-1' }), /SES_ROLE_ARN/);
});

test('SES: one sign-in serves many sends, and is made again shortly before it ends', async () => {
  const { calls, doFetch } = amazon();
  const at = (ms: number) => ({ fetch: doFetch, token: async () => 'vercel-token', now: () => new Date(NOW.getTime() + ms) });
  assert.equal((await roleCredentials(ROLE, at(0))).sessionToken, 'session');
  await roleCredentials(ROLE, at(12 * 60_000));
  assert.equal(calls.length, 1);
  await roleCredentials(ROLE, at(14 * 60_000));
  assert.equal(calls.length, 2);
  const asked = new URLSearchParams(String(calls[0].init.body));
  assert.equal(asked.get('RoleArn'), ROLE.arn);
  assert.equal(asked.get('WebIdentityToken'), 'vercel-token');
});

test('SES: a send is signed with the role\'s session and carries the whole message', async () => {
  const { calls, doFetch } = amazon();
  const sent = await sendAsRole(ROLE, { from: '"Family" <mail@ourfamily.com>', to: ['a@example.com'], raw: Buffer.from('Subject: hello\r\n\r\nhi') }, { fetch: doFetch, token: async () => 't', now: () => NOW });
  assert.deepEqual(sent, { messageId: 'm-1' });
  const send = calls[1];
  assert.equal(send.url, 'https://email.us-east-1.amazonaws.com/v2/email/outbound-emails');
  const headers = send.init.headers as Record<string, string>;
  assert.equal(headers['x-amz-security-token'], 'session');
  assert.match(headers.authorization, /SignedHeaders=content-type;host;x-amz-date;x-amz-security-token,/);
  const body = JSON.parse(String(send.init.body));
  assert.deepEqual(body.Destination, { ToAddresses: ['a@example.com'] });
  assert.equal(Buffer.from(body.Content.Raw.Data, 'base64').toString(), 'Subject: hello\r\n\r\nhi');
});

test('SES: a refusal names what Amazon answered, and neither the token nor the account', async () => {
  const refused = amazon({ signIn: () => Response.json({ Error: { Code: 'AccessDenied', Message: `Not authorized for ${ROLE.arn}` } }, { status: 403 }) });
  const failed = await roleCredentials(ROLE, { fetch: refused.doFetch, token: async () => 'vercel-token', now: () => NOW }).then(() => null, (e: Error) => e);
  assert.match(failed?.message ?? '', /AccessDenied/);
  assert.doesNotMatch(failed?.message ?? '', /vercel-token|123456789012/);
  const unsent = amazon({ send: () => new Response('{"message":"arn:aws:ses:us-east-1:123456789012:identity/x"}', { status: 400, headers: { 'x-amzn-errortype': 'MessageRejected:http://x' } }) });
  await assert.rejects(
    sendAsRole(ROLE, { from: 'a@x.org', to: ['b@x.org'], raw: Buffer.from('x') }, { fetch: unsent.doFetch, token: async () => 't', now: () => NOW }),
    { message: 'Amazon SES refused the message: MessageRejected' }
  );
});

test('SES: the suppression list is read as the role, with no key', async () => {
  const { calls, doFetch } = amazon({ send: () => Response.json({ ProductionAccessEnabled: true, SendingEnabled: true }) });
  const access = sesAccess({ SES_ROLE_ARN: ROLE.arn, SES_REGION: 'us-east-1' }, { fetch: doFetch, token: async () => 't' });
  assert.ok('reader' in access);
  assert.deepEqual(await access.reader.getAccount(), { productionAccess: true, sendingEnabled: true });
  assert.equal((calls[1].init.headers as Record<string, string>)['x-amz-security-token'], 'session');
  assert.deepEqual(sesAccess({ SMTP_HOST: 'smtp.gmail.com' }), { missing: 'not-ses' }, 'without the role, the key decides as before');
});

test('the mail settings: ready with a login or with the role, never without a sender', () => {
  const login = { SMTP_HOST: 'smtp.example.com', SMTP_USER: 'u', SMTP_PASSWORD: 'p', SMTP_FROM_EMAIL: 'mail@ourfamily.com' };
  assert.equal(mailReady(mailConfigFromEnv(login, 'Our Family')), true);
  assert.equal(mailConfigFromEnv(login, 'Our Family').fromName, 'Our Family');
  assert.equal(mailReady(mailConfigFromEnv({ ...login, SMTP_PASSWORD: '' }, '')), false);
  const role = { SES_ROLE_ARN: ROLE.arn, SES_REGION: 'us-east-1', SMTP_FROM_EMAIL: 'mail@ourfamily.com' };
  assert.equal(mailReady(mailConfigFromEnv(role, '')), true);
  assert.equal(mailReady(mailConfigFromEnv({ ...role, SMTP_FROM_EMAIL: '' }, '')), false);
});

test('with the role set, sendEmail builds the same message and opens no mail server', async () => {
  const { calls, doFetch } = amazon({ from: new Date() });
  await roleCredentials(ROLE, { fetch: doFetch, token: async () => 't' });
  const real = globalThis.fetch;
  globalThis.fetch = doFetch;
  try {
    // The host would refuse a connection: reaching it would fail the send.
    await sendEmail({
      to: 'cousin@example.com', subject: 'Birthdays', html: '<p>Mazal tov</p>',
      config: { host: '127.0.0.1', port: 9, user: 'u', password: 'p', fromName: 'Our Family', fromEmail: 'mail@ourfamily.com', replyToEmail: 'admin@ourfamily.com', replyToName: 'Admin', sesRole: ROLE },
    });
  } finally {
    globalThis.fetch = real;
  }
  const body = JSON.parse(String(calls.at(-1)?.init.body));
  assert.equal(body.FromEmailAddress, '"Our Family" <mail@ourfamily.com>');
  const raw = Buffer.from(body.Content.Raw.Data, 'base64').toString();
  assert.match(raw, /^From: Our Family <mail@ourfamily\.com>\r$/m);
  assert.match(raw, /^Reply-To: Admin <admin@ourfamily\.com>\r$/m);
  assert.match(raw, /^Subject: Birthdays\r$/m);
  assert.match(raw, /Mazal tov/);
});

test('every route reads the settings in one place, and the guide covers each name', () => {
  for (const route of ['cron/send-birthday-emails', 'send-birthday-emails', 'send-test-email']) {
    const source = readFileSync(join(ROOT, 'app/api', route, 'route.ts'), 'utf8');
    assert.match(source, /mailConfigFromEnv\(process\.env, defaultFromName\(\)\)/, route);
    assert.doesNotMatch(source, /process\.env\.SMTP_/, route);
  }
  const guide = readFileSync(join(ROOT, 'docs/keyless.md'), 'utf8');
  for (const name of ['GCP_WORKLOAD_PROVIDER', 'GCP_SERVICE_ACCOUNT', 'SES_ROLE_ARN', 'SES_REGION']) assert.ok(guide.includes(`\`${name}\``), name);
});
