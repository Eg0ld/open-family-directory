import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MIN_PASSWORD_LENGTH } from '../../lib/auth/password.ts';

const ROOT = join(import.meta.dirname, '..', '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');

test('linking an account checks the token was not revoked first', () => {
  const route = read('app/api/auth/link-account/route.ts');
  const verify = route.indexOf('verifyIdToken(idToken)');
  const revoked = route.indexOf('await tokenRevoked(decodedToken)');
  const write = route.indexOf(".update({");
  assert.ok(verify > 0 && revoked > verify, 'the revocation check follows the token check');
  assert.ok(write > revoked, 'and comes before any write');
  assert.match(route, /RevocationUnavailableError[\s\S]*status: 503/, 'no answer means a refusal, as elsewhere');
});

test('the sign-in error does not say whether an account exists', () => {
  const ctx = read('components/auth/AuthContext.tsx');
  assert.doesNotMatch(ctx, /No account found/);
  assert.match(ctx, /case 'auth\/user-not-found':\s*case 'auth\/wrong-password':\s*case 'auth\/invalid-credential':/);
});

test('new passwords need 8 characters; sign-in accepts the shorter old ones', () => {
  assert.equal(MIN_PASSWORD_LENGTH, 8);
  const form = read('components/auth/LoginForm.tsx');
  assert.match(form, /password\.length < MIN_PASSWORD_LENGTH/);
  assert.match(form, /minLength=\{mode === 'signup' \? MIN_PASSWORD_LENGTH : undefined\}/);
  assert.doesNotMatch(form, /minLength=\{6\}/);
});
