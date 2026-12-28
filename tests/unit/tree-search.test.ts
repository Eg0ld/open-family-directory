import { test } from 'node:test';
import assert from 'node:assert/strict';
import { foldName, pathToMember, searchMembers } from '../../lib/tree-search.ts';

const people = [
  { id: 'a', firstName: 'Abraham', lastName: 'Sample', birthDate: '1921-03-14' },
  { id: 'r', firstName: 'Rachel', lastName: 'Demo', maidenName: 'Sample' },
  { id: 's', firstName: 'Sarah', middleName: 'Rose', lastName: 'Testwood' },
  { id: 'j', firstName: 'José', lastName: 'Núñez-Ortega' },
  { id: 'd', firstName: 'Daniel', lastName: 'Sample' },
];

test('foldName drops case and accents', () => {
  assert.equal(foldName('  José  NÚÑEZ '), 'jose nunez');
});

test('every word must start one of the names', () => {
  assert.deepEqual(searchMembers(people, 'rach dem').map((m) => m.id), ['r']);
  assert.deepEqual(searchMembers(people, 'rose').map((m) => m.id), ['s']);
  assert.deepEqual(searchMembers(people, 'jose ortega').map((m) => m.id), ['j']);
  assert.deepEqual(searchMembers(people, 'xyz'), []);
  assert.deepEqual(searchMembers(people, '   '), []);
});

test('a maiden name finds the person, first-name matches come first', () => {
  const ids = searchMembers(people, 'sa').map((m) => m.id);
  assert.equal(ids[0], 's'); // Sarah: the first name matches
  assert.ok(ids.includes('r')); // Rachel, née Sample
  assert.ok(ids.includes('a') && ids.includes('d'));
});

test('pathToMember finds a primary, a spouse, or nobody', () => {
  const tree = {
    id: 'n1', primary: { id: 'a' }, spouse: { id: 'b' },
    children: [
      { id: 'n2', primary: { id: 'c' }, children: [] },
      { id: 'n3', primary: { id: 'd' }, spouse: { id: 'e' }, children: [{ id: 'n4', primary: { id: 'f' }, children: [] }] },
    ],
  };
  assert.deepEqual(pathToMember(tree, 'b'), ['n1']);
  assert.deepEqual(pathToMember(tree, 'e'), ['n1', 'n3']);
  assert.deepEqual(pathToMember(tree, 'f'), ['n1', 'n3', 'n4']);
  assert.equal(pathToMember(tree, 'zz'), null);
  assert.equal(pathToMember(null, 'a'), null);
});
