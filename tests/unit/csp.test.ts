import { test } from 'node:test';
import assert from 'node:assert/strict';
import { API_CSP, authFrameSource, makeNonce, pageCsp } from '../../lib/csp.ts';

const NONCE = 'AAAAAAAAAAAAAAAAAAAAAAAA';
const AUTH_DOMAIN = 'example-family.firebaseapp.com';

function directives(csp: string): Map<string, string[]> {
  return new Map(
    csp.split(';').map((part) => {
      const [name, ...values] = part.trim().split(/\s+/);
      return [name, values] as [string, string[]];
    })
  );
}

test('script-src: the nonce and strict-dynamic, and no unsafe-inline or unsafe-eval in production', () => {
  const script = directives(pageCsp({ nonce: NONCE })).get('script-src')!;
  assert.ok(script.includes(`'nonce-${NONCE}'`));
  assert.ok(script.includes("'strict-dynamic'"));
  assert.ok(!script.includes("'unsafe-inline'"));
  assert.ok(!script.includes("'unsafe-eval'"));
  assert.ok(!script.some((source) => source === '*' || source === 'https:' || source === 'data:'));
});

test('unsafe-eval appears only for next dev', () => {
  assert.ok(directives(pageCsp({ nonce: NONCE, dev: true })).get('script-src')!.includes("'unsafe-eval'"));
  assert.ok(!pageCsp({ nonce: NONCE, dev: false }).includes('unsafe-eval'));
});

test('style-src carries no nonce (a nonce would switch its unsafe-inline off)', () => {
  const style = directives(pageCsp({ nonce: NONCE })).get('style-src')!;
  assert.ok(style.includes("'unsafe-inline'"));
  assert.ok(!style.some((source) => source.startsWith("'nonce-")));
});

test('what Google sign-in, Firebase and the map need is allowed', () => {
  const csp = directives(pageCsp({ nonce: NONCE, authDomain: AUTH_DOMAIN }));
  // Whole sources compared, never a substring of one.
  const allows = (directive: string, source: string) => csp.get(directive)!.some((s) => s === source);
  assert.ok(allows('script-src', 'https://apis.google.com'));
  assert.ok(allows('frame-src', `https://${AUTH_DOMAIN}`));
  assert.ok(allows('frame-src', 'https://accounts.google.com'));
  assert.ok(allows('connect-src', 'https://*.googleapis.com'));
  assert.ok(allows('img-src', 'https://tile.openstreetmap.org'));
  assert.ok(allows('font-src', 'https://fonts.gstatic.com'));
});

test('frame-src is exactly the project\'s auth domain and accounts.google.com: no wildcard, no self', () => {
  const frame = directives(pageCsp({ nonce: NONCE, authDomain: AUTH_DOMAIN })).get('frame-src')!;
  assert.deepEqual(frame, [`https://${AUTH_DOMAIN}`, 'https://accounts.google.com']);
  assert.ok(!frame.some((source) => source.includes('*')));
  assert.ok(!frame.includes("'self'"));
  for (const dev of [false, true]) {
    assert.ok(!pageCsp({ nonce: NONCE, dev, authDomain: AUTH_DOMAIN }).includes('*.firebaseapp.com'));
  }
});

test('the auth domain: trimmed and lower-cased, a custom domain is fine', () => {
  assert.equal(authFrameSource(AUTH_DOMAIN), `https://${AUTH_DOMAIN}`);
  assert.equal(authFrameSource(`  ${AUTH_DOMAIN}\n`), `https://${AUTH_DOMAIN}`);
  assert.equal(authFrameSource('Example-Family.FirebaseApp.com'), `https://${AUTH_DOMAIN}`);
  assert.equal(authFrameSource('auth.example.family'), 'https://auth.example.family');
  assert.equal(authFrameSource('smoke-test.invalid'), 'https://smoke-test.invalid');
});

test('an auth domain that is not a bare hostname is left out, never emitted and never a throw', () => {
  const bad = [
    undefined,
    '',
    '   ',
    '*.firebaseapp.com',
    '*',
    'example-family.firebaseapp.com; script-src *',
    'example-family.firebaseapp.com https://evil.example',
    "example-family.firebaseapp.com'",
    'https://example-family.firebaseapp.com',
    '//example-family.firebaseapp.com',
    'example-family.firebaseapp.com/__/auth',
    'example-family.firebaseapp.com:443',
    'example-family.firebaseapp.com.',
    '.firebaseapp.com',
    'example..firebaseapp.com',
    '-example.firebaseapp.com',
    'example-.firebaseapp.com',
    'example_family.firebaseapp.com',
    'example\nfamily.firebaseapp.com',
    'example-family.firebaseapp.com\n; frame-src *',
    `${'a'.repeat(64)}.firebaseapp.com`,
    `${'a.'.repeat(127)}com`,
  ];
  for (const value of bad) {
    assert.equal(authFrameSource(value), null, JSON.stringify(value));
    const csp = pageCsp({ nonce: NONCE, authDomain: value });
    assert.deepEqual(directives(csp).get('frame-src'), ['https://accounts.google.com'], JSON.stringify(value));
    assert.ok(!csp.includes('firebaseapp'), JSON.stringify(value));
  }
});

test('the auth domain changes frame-src and nothing else', () => {
  const without = directives(pageCsp({ nonce: NONCE }));
  const withHost = directives(pageCsp({ nonce: NONCE, authDomain: AUTH_DOMAIN }));
  assert.deepEqual([...withHost.keys()], [...without.keys()]);
  for (const [name, values] of without) {
    if (name !== 'frame-src') assert.deepEqual(withHost.get(name), values, name);
  }
});

test('the page cannot be framed, and plugins, base and form targets are locked', () => {
  const csp = directives(pageCsp({ nonce: NONCE }));
  assert.deepEqual(csp.get('frame-ancestors'), ["'none'"]);
  assert.deepEqual(csp.get('object-src'), ["'none'"]);
  assert.deepEqual(csp.get('base-uri'), ["'self'"]);
  assert.deepEqual(csp.get('form-action'), ["'self'"]);
  assert.deepEqual(csp.get('default-src'), ["'self'"]);
});

test('a nonce that could break out of the header is refused', () => {
  for (const bad of ['', 'short', "abc'; script-src *", 'AAAAAAAAAAAAAAAA; x', 'AAAAAAAA AAAAAAAA', 'AAAAAAAAAAAAAAAA\n']) {
    assert.throws(() => pageCsp({ nonce: bad }), /nonce/, JSON.stringify(bad));
  }
});

test('makeNonce: 18 random bytes, base64, different every time, accepted by pageCsp', () => {
  const seen = new Set<string>();
  for (let i = 0; i < 200; i++) {
    const nonce = makeNonce();
    assert.match(nonce, /^[A-Za-z0-9+/]{24}$/);
    assert.doesNotThrow(() => pageCsp({ nonce }));
    seen.add(nonce);
  }
  assert.equal(seen.size, 200);
  assert.equal(makeNonce((bytes) => bytes.fill(255)), '/'.repeat(24));
});

test('API responses get a policy that allows nothing', () => {
  const csp = directives(API_CSP);
  assert.deepEqual(csp.get('default-src'), ["'none'"]);
  assert.deepEqual(csp.get('frame-ancestors'), ["'none'"]);
});
