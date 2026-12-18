import { test } from 'node:test';
import assert from 'node:assert/strict';
import { descendantCounts, pickRootMember } from '../../lib/family-root.ts';

type M = { id: string; parentIds?: string[]; gender?: 'male' | 'female'; birthDate?: string };

// Two lines: a couple (a + b) with three generations below, and a smaller
// one (x) with one child. Spouses who married in have no parents on record.
const family: M[] = [
  { id: 'b', gender: 'female', birthDate: '1902-01-01' },
  { id: 'a', gender: 'male', birthDate: '1900-01-01' },
  { id: 'c1', parentIds: ['a', 'b'], birthDate: '1925-01-01' },
  { id: 'c2', parentIds: ['a', 'b'], birthDate: '1927-01-01' },
  { id: 'inlaw', gender: 'male', birthDate: '1924-01-01' },
  { id: 'g1', parentIds: ['c1', 'inlaw'] },
  { id: 'gg1', parentIds: ['g1'] },
  { id: 'x', gender: 'male', birthDate: '1890-01-01' },
  { id: 'x1', parentIds: ['x'] },
];

test('the configured root wins when it exists', () => {
  assert.equal(pickRootMember(family, 'c2')?.id, 'c2');
  assert.equal(pickRootMember(family, 'gone')?.id, 'a');
  assert.equal(pickRootMember(family, null)?.id, 'a');
});

test('otherwise the head of the largest line; a founding couple ties and the male partner leads', () => {
  const counts = descendantCounts(family);
  assert.equal(counts.get('a'), 4);
  assert.equal(counts.get('b'), 4);
  assert.equal(counts.get('inlaw'), 2);
  assert.equal(counts.get('x'), 1);
  // Older than a, but heads a smaller line.
  assert.equal(pickRootMember(family)?.id, 'a');
});

test('ties beyond gender go to the older, then the lower id, whatever the input order', () => {
  const twins: M[] = [
    { id: 'q', birthDate: '1950-01-01' },
    { id: 'p', birthDate: '1940-01-01' },
    { id: 'q1', parentIds: ['q'] },
    { id: 'p1', parentIds: ['p'] },
  ];
  assert.equal(pickRootMember(twins)?.id, 'p');
  assert.equal(pickRootMember([...twins].reverse())?.id, 'p');
  const undated: M[] = [{ id: 'n2' }, { id: 'n1' }, { id: 'k', parentIds: ['n1', 'n2'] }];
  assert.equal(pickRootMember(undated)?.id, 'n1');
});

test('cycles in bad data do not hang or double count', () => {
  const loop: M[] = [
    { id: 'r' },
    { id: 's', parentIds: ['r', 't'] },
    { id: 't', parentIds: ['s'] },
  ];
  assert.equal(descendantCounts(loop).get('r'), 2);
  assert.equal(pickRootMember(loop)?.id, 'r');
});

test('nobody heads a line: the first parentless member, else the first; empty is undefined', () => {
  assert.equal(pickRootMember([{ id: 'only' }])?.id, 'only');
  assert.equal(pickRootMember([{ id: 'kid', parentIds: ['missing'] }, { id: 'solo' }])?.id, 'solo');
  assert.equal(pickRootMember([{ id: 'kid', parentIds: ['missing'] }])?.id, 'kid');
  assert.equal(pickRootMember([]), undefined);
});
