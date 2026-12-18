import { test } from 'node:test';
import assert from 'node:assert/strict';
import { notesText, planNotesMove, splitNotes, withNotes } from '../../lib/users/notes.ts';

test('withNotes: the userNotes document wins, a legacy field is the fallback', () => {
  const users = [
    { id: 'a', firstName: 'Ann', notes: 'old note on the record' },
    { id: 'b', firstName: 'Ben', notes: 'legacy only' },
    { id: 'c', firstName: 'Cal' },
  ];
  const out = withNotes(users, new Map([['a', 'moved note'], ['c', '']]));
  assert.deepEqual(out, [
    { id: 'a', firstName: 'Ann', notes: 'moved note' },
    { id: 'b', firstName: 'Ben', notes: 'legacy only' },
    { id: 'c', firstName: 'Cal', notes: '' },
  ]);
});

test('splitNotes: the record to write never carries notes', () => {
  assert.deepEqual(splitNotes({ firstName: 'Ann', notes: 'call first' }), { record: { firstName: 'Ann' }, notes: 'call first' });
  assert.deepEqual(splitNotes({ firstName: 'Ann', notes: '   ' }), { record: { firstName: 'Ann' }, notes: undefined });
  assert.deepEqual(splitNotes({ firstName: 'Ann' }), { record: { firstName: 'Ann' }, notes: undefined });
});

test('notesText reads text only', () => {
  assert.equal(notesText({ notes: 'x' }), 'x');
  assert.equal(notesText({ notes: 3 }), undefined);
  assert.equal(notesText(undefined), undefined);
});

test('planNotesMove: copies legacy notes unless userNotes already has newer ones, removes every legacy field', () => {
  const plan = planNotesMove(
    [
      { id: 'a', data: { notes: 'legacy a' } },
      { id: 'b', data: { notes: 'legacy b' } },
      { id: 'c', data: { notes: '' } },
      { id: 'd', data: { firstName: 'Dee' } },
    ],
    new Set(['b'])
  );
  assert.deepEqual(plan, [
    { id: 'a', copy: true },
    { id: 'b', copy: false },
    { id: 'c', copy: false },
  ]);
});
