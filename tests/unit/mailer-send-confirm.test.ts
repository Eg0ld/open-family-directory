import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { confirmQuestion, people, sendGate } from '../../lib/email/sendConfirm.ts';

const ROOT = join(import.meta.dirname, '..', '..');

test('a count-only request is answered with the count and sends nothing', () => {
  assert.deepEqual(sendGate({ month: 11, countOnly: true }, 40), { kind: 'count' });
});

test('a send goes ahead only with the confirmed count matching the list', () => {
  assert.deepEqual(sendGate({ month: 11, confirmCount: 40 }, 40), { kind: 'send' });
});

test('a send without a confirmed count is refused', () => {
  for (const body of [{ month: 11 }, { month: 11, confirmCount: '40' }, { month: 11, confirmCount: 40.5 }, null]) {
    const gate = sendGate(body, 40);
    assert.equal(gate.kind, 'refuse');
  }
});

test('a send whose count no longer matches the list is refused and says the new number', () => {
  const gate = sendGate({ month: 11, confirmCount: 39 }, 40);
  assert.equal(gate.kind, 'refuse');
  assert.match(gate.kind === 'refuse' ? gate.reason : '', /now reaches 40 people, not 39 people/);
});

test('countOnly must be exactly true', () => {
  assert.equal(sendGate({ countOnly: 'yes' }, 3).kind, 'refuse');
});

test('the question names the number, the month and anyone left out', () => {
  assert.equal(people(1), '1 person');
  assert.equal(people(2), '2 people');
  assert.equal(
    confirmQuestion(40, 'December'),
    'Are you sure? This emails 40 people the December birthdays email.',
  );
  assert.equal(
    confirmQuestion(1, 'May', 2),
    'Are you sure? This emails 1 person the May birthdays email. 2 more are on the list without a usable address and will be left out.',
  );
});

test('the send route and the Mailer screen both use the gate', () => {
  const route = readFileSync(join(ROOT, 'app/api/send-birthday-emails/route.ts'), 'utf8');
  assert.match(route, /sendGate\(body, recipients\.length\)/);
  const screen = readFileSync(join(ROOT, 'components/admin/BirthdayMailer.tsx'), 'utf8');
  assert.match(screen, /countOnly: true/);
  assert.match(screen, /confirmCount/);
  assert.match(screen, /data-testid="send-confirm"/);
});
