import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isEmptyPlan, isPastOrTodayDate, planSelfEdit, selfContactView } from '../../lib/users/self-edit.ts';

const TODAY = '2026-12-12';
const member = {
  id: 'grace-hartwell',
  firstName: 'Grace',
  lastName: 'Hartwell',
  gender: 'female' as const,
  birthDate: '1961-04-02',
  phone: '555-0100',
  address: { street: '12 Elm St', city: 'Riverton', state: 'ON', zip: 'K0K 1A0', country: 'Canada' },
};
const account = { email: 'grace@example.com', mailingList: true };
const current = { member, account };

function plan(body: unknown, cur: Parameters<typeof planSelfEdit>[1] = current) {
  const result = planSelfEdit(body, cur, TODAY);
  if (!result.ok) throw new Error(result.errors.join(' | '));
  return result.plan;
}

function errors(body: unknown, cur: Parameters<typeof planSelfEdit>[1] = current): string[] {
  const result = planSelfEdit(body, cur, TODAY);
  assert.equal(result.ok, false, 'expected the save to be refused');
  return result.ok ? [] : result.errors;
}

test('only what changed is written, trimmed', () => {
  const p = plan({ member: { firstName: ' Grace ', middleName: ' Anne ', phone: '555-0100', birthPlace: 'Riverton' } });
  assert.deepEqual(p.member, { middleName: 'Anne', birthPlace: 'Riverton' });
  assert.deepEqual(p.account, {});
});

test('a save that changes nothing is an empty plan', () => {
  assert.ok(isEmptyPlan(plan({ member: { firstName: 'Grace', lastName: 'Hartwell' }, account: { mailingList: true } })));
});

test('an empty field clears it, but the first and last names are required', () => {
  assert.deepEqual(plan({ member: { phone: '' } }).member, { phone: '' });
  assert.match(errors({ member: { lastName: '  ' } })[0], /Last name can't be empty/);
});

test('fields that place a member in the tree or decide who signs in are refused', () => {
  for (const field of ['parentIds', 'spouseId', 'gender', 'deathDate', 'burial', 'hideFromMap', 'photoUrl', 'biography']) {
    assert.match(errors({ member: { [field]: 'x' } }).join(' '), /only be changed by an admin/, field);
  }
  for (const field of ['email', 'email2', 'role', 'familyMemberId', 'authUid']) {
    assert.match(errors({ account: { [field]: 'x' } }).join(' '), /only be changed by an admin/, field);
  }
  assert.match(errors({ memberId: 'someone-else', member: {} })[0], /"memberId" can't be changed here/);
});

test('one bad field refuses the whole save', () => {
  const errs = errors({ member: { middleName: 'Anne', email: 'not-an-address' } });
  assert.deepEqual(errs, ['Email is not an email address.']);
});

test('email is lowercased; phones take digits, punctuation and an extension', () => {
  assert.deepEqual(plan({ member: { email: ' Grace@Example.COM ' } }).member, { email: 'grace@example.com' });
  assert.deepEqual(plan({ member: { cell: '+1 (555) 010-0199 ext. 4' } }).member, { cell: '+1 (555) 010-0199 ext. 4' });
  assert.match(errors({ member: { cell: 'call me' } })[0], /Cell can hold digits/);
});

test('lengths are capped', () => {
  assert.match(errors({ member: { firstName: 'G'.repeat(81) } })[0], /too long/);
  assert.match(errors({ member: { address: { street: 'x'.repeat(121) } } })[0], /too long/);
});

test('the date of birth is a real past date', () => {
  assert.deepEqual(plan({ member: { birthDate: '1961-04-03' } }).member, { birthDate: '1961-04-03' });
  assert.deepEqual(plan({ member: { birthDate: '' } }).member, { birthDate: '' });
  for (const bad of ['1961-02-30', '04/02/1961', '2027-01-01', '1700-01-01']) {
    assert.match(errors({ member: { birthDate: bad } })[0], /real date/, bad);
  }
  assert.ok(isPastOrTodayDate(TODAY, TODAY));
});

test('the address is replaced whole, and emptying every part removes it', () => {
  const moved = { street: '3 Oak Ave', city: 'Lakeview', state: 'ON', zip: '', country: 'Canada' };
  assert.deepEqual(plan({ member: { address: moved } }).member, {
    address: { street: '3 Oak Ave', city: 'Lakeview', state: 'ON', country: 'Canada' },
  });
  assert.deepEqual(plan({ member: { address: { street: '', city: '', state: '', zip: '', country: '' } } }).member, { address: null });
  assert.deepEqual(plan({ member: { address: { ...member.address } } }).member, {});
  assert.match(errors({ member: { address: { lat: '1' } } })[0], /Address "lat" can't be changed here/);
});

test('the monthly email can be turned off and on; a missing setting counts as off, as the mailer counts it', () => {
  assert.deepEqual(plan({ account: { mailingList: false } }).account, { mailingList: false });
  assert.deepEqual(plan({ account: { mailingList: true } }, { member, account: {} }).account, { mailingList: true });
  assert.deepEqual(plan({ account: { mailingList: false } }, { member, account: {} }).account, {});
  assert.match(errors({ account: { mailingList: 'no' } })[0], /on or off/);
});

test('an unlinked account can change its email setting but has no record to edit', () => {
  const unlinked = { member: null, account };
  assert.deepEqual(plan({ account: { mailingList: false } }, unlinked).account, { mailingList: false });
  assert.match(errors({ member: { firstName: 'Grace' } }, unlinked)[0], /not linked to a family record/);
});

test('a record marked as passed away is left to an admin', () => {
  const passed = { member: { ...member, deathDate: '2026-12-09' }, account };
  assert.match(errors({ member: { phone: '555-0101' } }, passed)[0], /passed away/);
});

test('My details shows the record\'s contact details, or else the account\'s, as the tree does', () => {
  const view = selfContactView(
    { firstName: 'Tom', lastName: 'Hartwell' },
    { email: 'tom@example.com', phone1: '555-0110', phone2: '555-0111', address: { city: 'Riverton', region: 'ON', postalCode: 'K0K', country: 'Canada' } }
  );
  assert.deepEqual(view, {
    email: 'tom@example.com',
    phone: '555-0110',
    cell: '555-0111',
    address: { street: '', city: 'Riverton', state: 'ON', zip: 'K0K', country: 'Canada' },
  });
  assert.equal(selfContactView(member, { email: 'other@example.com' }).email, 'other@example.com');
  assert.equal(selfContactView({ ...member, email: 'grace.h@example.com' }, account).email, 'grace.h@example.com');
  assert.equal(selfContactView(member, account).address?.street, '12 Elm St');
});
