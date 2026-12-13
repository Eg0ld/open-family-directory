import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LINKED_ELSEWHERE_MESSAGE,
  NOT_A_MEMBER_MESSAGE,
  SIGN_IN_UNAVAILABLE_MESSAGE,
  UNVERIFIED_EMAIL_MESSAGE,
  classifyWhitelistReply,
  linkFailureOutcome,
  sessionRefusalMessage,
  verifyEmailMessage,
} from '../../lib/auth-messages.ts';

test('classifyWhitelistReply reads the new verificationRequired answer', () => {
  assert.equal(classifyWhitelistReply(true, { allowed: true, user: { id: 'x' } }), 'member');
  assert.equal(classifyWhitelistReply(true, { allowed: false }), 'not-member');
  assert.equal(classifyWhitelistReply(true, { verificationRequired: true }), 'unverified');
  // A 401 (no token) or any failure is never "not a member".
  assert.equal(classifyWhitelistReply(false, { error: 'Sign in first.' }), 'unavailable');
  assert.equal(classifyWhitelistReply(false, { allowed: false }), 'unavailable');
  assert.equal(classifyWhitelistReply(true, {}), 'unavailable');
  assert.equal(classifyWhitelistReply(true, null), 'unavailable');
});

test('an unverified Google sign-in is mailed a verification link and told to come back with Google', () => {
  const outcome = linkFailureOutcome(403, false, 'pat@example.com', 'google');
  assert.equal(outcome.sendVerification, true);
  assert.match(outcome.message, /pat@example\.com/);
  assert.match(outcome.message, /sign in with Google again/);
  assert.doesNotMatch(outcome.message, /password/);
});

test('an unverified password sign-in gets the password wording', () => {
  const outcome = linkFailureOutcome(403, false, 'pat@example.com', 'password');
  assert.equal(outcome.sendVerification, true);
  assert.match(outcome.message, /sign in with your password/);
  assert.equal(outcome.message, verifyEmailMessage('pat@example.com', 'password'));
});

test('other link failures send nothing', () => {
  assert.deepEqual(linkFailureOutcome(403, true, 'a@b.c', 'google'), {
    sendVerification: false,
    message: NOT_A_MEMBER_MESSAGE,
  });
  assert.deepEqual(linkFailureOutcome(409, true, 'a@b.c', 'google'), {
    sendVerification: false,
    message: LINKED_ELSEWHERE_MESSAGE,
  });
  // A 409 cannot reach an unverified caller, but if it did, no email.
  assert.equal(linkFailureOutcome(409, false, 'a@b.c', 'google').sendVerification, false);
  assert.deepEqual(linkFailureOutcome(500, false, 'a@b.c', 'google'), {
    sendVerification: false,
    message: SIGN_IN_UNAVAILABLE_MESSAGE,
  });
  assert.equal(linkFailureOutcome(undefined, false, 'a@b.c', 'password').sendVerification, false);
});

test('sessionRefusalMessage needs both checks to refuse', () => {
  assert.equal(sessionRefusalMessage('not-member', 401), NOT_A_MEMBER_MESSAGE);
  assert.equal(sessionRefusalMessage('not-member', 403), NOT_A_MEMBER_MESSAGE);
  assert.equal(sessionRefusalMessage('unverified', 401), UNVERIFIED_EMAIL_MESSAGE);
  assert.equal(sessionRefusalMessage('not-member', 200), null);
  assert.equal(sessionRefusalMessage('unverified', 200), null);
  assert.equal(sessionRefusalMessage('not-member', undefined), null);
  assert.equal(sessionRefusalMessage('unavailable', 401), null);
  assert.equal(sessionRefusalMessage('member', 401), null);
});

test('no message says whether an address is on the list', () => {
  for (const m of [verifyEmailMessage('a@b.c', 'google'), verifyEmailMessage('a@b.c', 'password'), UNVERIFIED_EMAIL_MESSAGE]) {
    assert.doesNotMatch(m, /not (on|in) the|authorized users|whitelist/i);
  }
});
