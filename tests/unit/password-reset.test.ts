import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createPasswordResetHandler,
  isPlausibleEmail,
  passwordResetEmail,
  sendResetIfAccount,
  PASSWORD_RESET_INVALID_EMAIL,
  type PasswordResetDeps,
  type ResetMessage,
} from '../../lib/auth/password-reset.ts';
import { PASSWORD_RESET_UNAVAILABLE, resetReplyAction } from '../../lib/auth/password-reset-reply.ts';

const LINK = 'https://example.firebaseapp.com/__/auth/action?mode=resetPassword&oobCode=abc&apiKey=k';

/** Dependencies that record what they were asked, with the deferred work held until `runLater()`. */
function fakeDeps(accounts: string[], overrides: Partial<PasswordResetDeps> = {}) {
  const sent: ResetMessage[] = [];
  const lookups: string[] = [];
  const logs: string[] = [];
  const pending: Array<() => Promise<void>> = [];
  const deps: PasswordResetDeps = {
    rateLimit: async () => null,
    ready: () => true,
    later: (work) => {
      pending.push(work);
    },
    addressAllowed: async () => true,
    findAccount: async (email) => {
      lookups.push(email);
      return accounts.includes(email) ? { email } : null;
    },
    resetLink: async () => LINK,
    send: async (message) => {
      sent.push(message);
    },
    siteName: 'Example Family Directory',
    log: (message) => logs.push(message),
    ...overrides,
  };
  const runLater = async () => {
    while (pending.length) await pending.shift()!();
  };
  return { deps, sent, lookups, logs, runLater };
}

const post = (body: unknown) =>
  new Request('http://localhost/api/auth/password-reset', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

test('an address with an account gets the email, from the work done after the reply', async () => {
  const f = fakeDeps(['alice@example.com']);
  const reply = await createPasswordResetHandler(f.deps)(post({ email: '  Alice@Example.com ' }));
  assert.equal(reply.status, 200);
  assert.deepEqual(await reply.json(), { ok: true });
  assert.equal(f.lookups.length, 0, 'nothing is looked up before the reply');
  await f.runLater();
  assert.deepEqual(f.lookups, ['alice@example.com']);
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].to, 'alice@example.com');
  assert.ok(f.logs.includes('Password reset request: sent'));
});

test('an address without an account gets the same reply and no email', async () => {
  const known = fakeDeps(['alice@example.com']);
  const unknown = fakeDeps(['alice@example.com']);
  const a = await createPasswordResetHandler(known.deps)(post({ email: 'alice@example.com' }));
  const b = await createPasswordResetHandler(unknown.deps)(post({ email: 'nobody@example.com' }));
  assert.equal(a.status, b.status);
  assert.deepEqual(await a.json(), await b.json());
  await unknown.runLater();
  assert.equal(unknown.sent.length, 0);
});

test('a malformed address is refused before anything is looked up', async () => {
  for (const body of [{ email: 'not-an-address' }, { email: '' }, { email: 42 }, {}, 'not json', null]) {
    const f = fakeDeps(['alice@example.com']);
    const reply = await createPasswordResetHandler(f.deps)(post(body));
    assert.equal(reply.status, 400, JSON.stringify(body));
    assert.equal((await reply.json()).error, PASSWORD_RESET_INVALID_EMAIL);
    await f.runLater();
    assert.equal(f.lookups.length, 0);
  }
});

test('over the per-IP limit, the limiter answers and nothing else runs', async () => {
  const tooMany = new Response('{}', { status: 429 });
  const f = fakeDeps(['alice@example.com'], { rateLimit: async () => tooMany });
  const reply = await createPasswordResetHandler(f.deps)(post({ email: 'alice@example.com' }));
  assert.equal(reply, tooMany);
  await f.runLater();
  assert.equal(f.lookups.length, 0);
});

test('when the site cannot send mail itself it says so, for the browser to fall back', async () => {
  const f = fakeDeps(['alice@example.com'], { ready: () => false });
  const reply = await createPasswordResetHandler(f.deps)(post({ email: 'alice@example.com' }));
  assert.equal(reply.status, 503);
  assert.equal((await reply.json()).error, PASSWORD_RESET_UNAVAILABLE);
});

test('an address over its own limit is not looked up or mailed', async () => {
  const f = fakeDeps(['alice@example.com'], { addressAllowed: async () => false });
  assert.equal(await sendResetIfAccount('alice@example.com', f.deps), 'address-limited');
  assert.equal(f.lookups.length, 0);
  assert.equal(f.sent.length, 0);
});

test('a failed send is logged without the address and never throws', async () => {
  const f = fakeDeps(['alice@example.com'], {
    send: async () => {
      throw new TypeError('SES said no to alice@example.com');
    },
  });
  assert.equal(await sendResetIfAccount('alice@example.com', f.deps), 'failed');
  assert.ok(f.logs.every((line) => !line.includes('alice')), f.logs.join('\n'));
});

test('the email carries the link, the Google line, and escapes what it is given', () => {
  const m = passwordResetEmail('alice@example.com', LINK, 'Example Family Directory');
  assert.equal(m.subject, 'Reset your password for the Example Family Directory');
  assert.ok(m.html.includes('href="https://example.firebaseapp.com/__/auth/action?mode=resetPassword&amp;oobCode=abc&amp;apiKey=k"'));
  assert.ok(m.html.includes('<strong>Joined with Google?</strong>'));
  const hostile = passwordResetEmail('a@example.com', 'https://x.test/"><script>', '<b>Site</b>');
  assert.ok(!hostile.html.includes('<script>'));
  assert.ok(!hostile.html.includes('<b>Site</b>'));
});

test('plausible addresses', () => {
  assert.ok(isPlausibleEmail('a@b.co'));
  assert.ok(!isPlausibleEmail('a@b'));
  assert.ok(!isPlausibleEmail('a b@c.de'));
  assert.ok(!isPlausibleEmail(`${'a'.repeat(250)}@b.co`));
});

test('the browser: done, fall back to Firebase, or show the error', () => {
  assert.deepEqual(resetReplyAction(200, { ok: true }), { kind: 'done' });
  assert.deepEqual(resetReplyAction(503, { error: PASSWORD_RESET_UNAVAILABLE }), { kind: 'fallback' });
  assert.equal(resetReplyAction(503, { error: 'Service unavailable' }).kind, 'error');
  assert.equal(resetReplyAction(429, null).kind, 'error');
  assert.deepEqual(resetReplyAction(400, { error: PASSWORD_RESET_INVALID_EMAIL }), { kind: 'error', message: PASSWORD_RESET_INVALID_EMAIL });
  assert.equal(resetReplyAction(500, 'not an object').kind, 'error');
});
