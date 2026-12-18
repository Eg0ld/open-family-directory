import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupCoupleChildren } from '../../lib/pdf/child-groups.ts';
import type { FamilyMember } from '../../types';

function person(id: string, firstName: string, extra: Partial<FamilyMember> = {}): FamilyMember {
  return { id, firstName, lastName: 'Hartwell', gender: 'male', ...extra } as FamilyMember;
}

const samuel = person('samuel', 'Samuel', { spouseId: 'rose', previousSpouseId: 'edith' });
const rose = person('rose', 'Rose', { gender: 'female', spouseId: 'samuel' });
const edith = person('edith', 'Edith', { gender: 'female' });
const map = new Map([samuel, rose, edith].map(m => [m.id, m]));

test('children of both partners stay with the couple', () => {
  const arthur = person('arthur', 'Arthur', { parentIds: ['samuel', 'rose'] });
  const r = groupCoupleChildren(samuel, rose, [arthur], map);
  assert.deepEqual(r.couple.map(c => c.id), ['arthur']);
  assert.equal(r.others.length, 0);
});

test('a child listing only one partner stays with the couple', () => {
  const a = person('a', 'Ada', { parentIds: ['samuel'] });
  const b = person('b', 'Ben', { parentIds: ['rose'] });
  const r = groupCoupleChildren(samuel, rose, [a, b], map);
  assert.deepEqual(r.couple.map(c => c.id), ['a', 'b']);
});

test('a child of an earlier marriage gets its own group, not lost', () => {
  const arthur = person('arthur', 'Arthur', { parentIds: ['samuel', 'rose'] });
  const eleanor = person('eleanor', 'Eleanor', { parentIds: ['samuel', 'edith'] });
  const r = groupCoupleChildren(samuel, rose, [eleanor, arthur], map);
  assert.deepEqual(r.couple.map(c => c.id), ['arthur']);
  assert.equal(r.others.length, 1);
  assert.equal(r.others[0].heading, 'Samuel & Edith');
  assert.deepEqual(r.others[0].children.map(c => c.id), ['eleanor']);
});

test('the earlier spouse is not in the tree: heading is the partner alone', () => {
  const eleanor = person('eleanor', 'Eleanor', { parentIds: ['samuel', 'ghost'] });
  const r = groupCoupleChildren(samuel, rose, [eleanor], map);
  assert.equal(r.couple.length, 0);
  assert.equal(r.others[0].heading, 'Samuel');
});

test("the spouse's earlier child is grouped under the spouse", () => {
  const owen = person('owen', 'Owen', { parentIds: ['rose', 'edith'] });
  const r = groupCoupleChildren(samuel, rose, [owen], map);
  assert.equal(r.others[0].heading, 'Rose & Edith');
});

test('siblings from the same earlier marriage share one group, duplicates dropped', () => {
  const e1 = person('e1', 'Eleanor', { parentIds: ['samuel', 'edith'] });
  const e2 = person('e2', 'Edmund', { parentIds: ['edith', 'samuel'] });
  const r = groupCoupleChildren(samuel, rose, [e1, e2, e1], map);
  assert.equal(r.others.length, 1);
  assert.deepEqual(r.others[0].children.map(c => c.id), ['e1', 'e2']);
});

test('without a current spouse all children stay in one list', () => {
  const eleanor = person('eleanor', 'Eleanor', { parentIds: ['samuel', 'edith'] });
  const r = groupCoupleChildren(samuel, undefined, [eleanor], map);
  assert.deepEqual(r.couple.map(c => c.id), ['eleanor']);
  assert.equal(r.others.length, 0);
});
