import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deathDateLabel, deceasedMatchFor } from '../../lib/admin/deceasedAccounts.ts';

const members = [
  { id: 'arthur-hartwell', firstName: 'Arthur', lastName: 'Hartwell', deathDate: '2026-12-09' },
  { id: 'grace-hartwell', firstName: 'Grace', lastName: 'Hartwell' },
  { id: 'tom-hartwell-1', firstName: 'Tom', lastName: 'Hartwell', deathDate: '1990-05-01' },
  { id: 'tom-hartwell-2', firstName: 'Tom', lastName: 'Hartwell' },
];

test('an account linked to a member who passed away is flagged as linked', () => {
  const match = deceasedMatchFor({ firstName: 'Art', lastName: 'H', familyMemberId: 'arthur-hartwell' }, members);
  assert.deepEqual(match, { memberId: 'arthur-hartwell', name: 'Arthur Hartwell', deathDate: '2026-12-09', how: 'linked' });
});

test('an account linked to a living member is not flagged, whatever its name', () => {
  assert.equal(deceasedMatchFor({ firstName: 'Arthur', lastName: 'Hartwell', familyMemberId: 'grace-hartwell' }, members), null);
});

test('an unlinked account is matched by first and last name, as a name match', () => {
  const match = deceasedMatchFor({ firstName: ' arthur', lastName: 'HARTWELL ' }, members);
  assert.equal(match?.how, 'name');
  assert.equal(match?.memberId, 'arthur-hartwell');
});

test('no flag when the name is shared by more than one member, or the member is living', () => {
  assert.equal(deceasedMatchFor({ firstName: 'Tom', lastName: 'Hartwell' }, members), null);
  assert.equal(deceasedMatchFor({ firstName: 'Grace', lastName: 'Hartwell' }, members), null);
  assert.equal(deceasedMatchFor({ firstName: 'Nobody', lastName: 'Here' }, members), null);
});

test('the date reads as a date', () => {
  assert.equal(deathDateLabel('2026-12-09'), 'December 9, 2026');
  assert.equal(deathDateLabel('1990'), '1990');
});
