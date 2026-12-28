import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cityOnlyAddress, groupPins, matchesBornIn, pinNote, selectPins, withoutHiddenGeo, withoutHiddenStreet, type MapFilters } from '../../lib/geo/mapFilters.ts';
import type { FamilyMember, GeoPin } from '../../types/index.ts';

const NYC: GeoPin = { key: 'new york, ny, usa', label: 'New York, NY, USA', lat: 40.7, lng: -74 };
const TLV: GeoPin = { key: 'tel aviv, israel', label: 'Tel Aviv, Israel', lat: 32.1, lng: 34.8 };
const LEBA: GeoPin = { key: 'leba, poland', label: 'Łeba, Poland', lat: 54.76, lng: 17.56 };

function member(id: string, extra: Partial<FamilyMember>): FamilyMember {
  return {
    id, firstName: id, lastName: 'Example', gender: 'male',
    createdAt: '', createdBy: '', updatedAt: '', updatedBy: '',
    ...extra,
  };
}

const living = member('Avi', { birthPlace: 'Łeba, Poland', geo: { home: NYC, birth: LEBA } });
const passed = member('Ben', { deathDate: '1990-01-01', birthPlace: 'Tel Aviv', geo: { death: NYC, birth: TLV, home: TLV } });
const hidden = member('Cal', { hideFromMap: true, geo: { home: NYC, birth: LEBA } });
const noGeo = member('Dan', { birthPlace: 'Leba' });
const all = [living, passed, hidden, noGeo];

const F = (f: Partial<MapFilters>): MapFilters => ({ living: false, passed: false, born: false, bornIn: '', ...f });
const ids = (pins: ReturnType<typeof selectPins>) => pins.map((p) => `${p.member.id}:${p.kind}`);

test('living shows home pins of living members only', () => {
  assert.deepEqual(ids(selectPins(all, F({ living: true }))), ['Avi:home']);
});

test('passed shows death pins only (a stale home pin on someone who passed is ignored)', () => {
  assert.deepEqual(ids(selectPins(all, F({ passed: true }))), ['Ben:death']);
});

test('born shows birth pins for everyone not hidden', () => {
  assert.deepEqual(ids(selectPins(all, F({ born: true }))), ['Avi:birth', 'Ben:birth']);
});

test('hidden members never appear, whatever the filters', () => {
  const pins = selectPins(all, F({ living: true, passed: true, born: true }));
  assert.ok(!pins.some((p) => p.member.id === 'Cal'));
});

test('born-in narrows every layer by birthplace, ignoring case and accents', () => {
  assert.equal(matchesBornIn('Łeba, Poland', 'leba'), true);
  assert.equal(matchesBornIn('Tel Aviv', 'LEBA'), false);
  assert.equal(matchesBornIn(undefined, ''), true);
  assert.equal(matchesBornIn(undefined, 'x'), false);
  assert.deepEqual(ids(selectPins(all, F({ living: true, passed: true, born: true, bornIn: 'Leba' }))), ['Avi:home', 'Avi:birth']);
});

test('groupPins puts everyone in one city on one marker, sorted', () => {
  const groups = groupPins(selectPins(all, F({ living: true, passed: true, born: true })));
  assert.equal(groups.length, 3);
  const nyc = groups[0];
  assert.equal(nyc.label, 'New York, NY, USA');
  assert.deepEqual(nyc.kinds, ['home', 'death']);
  assert.deepEqual(nyc.pins.map((p) => p.member.id), ['Avi', 'Ben']);
});

test('withoutHiddenGeo strips pins only from hidden members', () => {
  assert.equal(withoutHiddenGeo(hidden).geo, undefined);
  assert.equal(hidden.geo?.home, NYC, 'does not mutate the input');
  assert.equal(withoutHiddenGeo(living), living);
});

test('buried shows burial pins of members who passed, and the popup names the cemetery only', () => {
  const QNS: GeoPin = { key: 'queens, ny', label: 'Queens, NY', lat: 40.7, lng: -73.8 };
  const buried = member('Ari', {
    deathDate: '2000-01-01',
    burial: { cemetery: 'Mount Hebron Cemetery', city: 'Queens', region: 'NY', section: 'B', plot: '12' },
    geo: { burial: QNS },
  });
  const staleLiving = member('Fay', { geo: { burial: QNS } });
  const legacy = member('Gil', { deathDate: 'Unknown', burialPlace: 'Haifa, Israel', geo: { burial: TLV } });
  const pins = selectPins([...all, buried, staleLiving, legacy], F({ buried: true }));
  assert.deepEqual(ids(pins), ['Ari:burial', 'Gil:burial']);
  assert.deepEqual(ids(selectPins([buried], F({ passed: true, living: true, born: true }))), []);
  assert.equal(pinNote(pins[0]), 'buried here, Mount Hebron Cemetery');
  assert.ok(!pinNote(pins[0]).includes('12'));
  assert.equal(pinNote(pins[1]), 'buried here');
  assert.equal(pinNote({ member: living, kind: 'home' }), 'lives here');
});

test('a member hidden from the map has no street or zip in what members are sent', () => {
  const address = { street: '1 Main St', city: 'Brooklyn', state: 'NY', zip: '11201', country: 'USA' };
  const hiddenMember = member('h', { hideFromMap: true, address });
  const shown = member('s', { address });
  assert.deepEqual(withoutHiddenStreet(hiddenMember).address, { city: 'Brooklyn', state: 'NY', country: 'USA' });
  assert.equal(withoutHiddenStreet(shown), shown);
  // The cached original is not modified.
  assert.equal(hiddenMember.address?.street, '1 Main St');
  assert.equal(withoutHiddenStreet(member('n', { hideFromMap: true })).address, undefined);
});

test('cityOnlyAddress drops a profile address street and postal code', () => {
  assert.deepEqual(
    cityOnlyAddress({ street: '2 Elm St', city: 'Haifa', region: 'Haifa', postalCode: '31000', country: 'Israel' }),
    { city: 'Haifa', region: 'Haifa', country: 'Israel' }
  );
});

test('the family cache is served only while its version is current and young', async () => {
  const { isFamilyCacheFresh } = await import('../../lib/family-cache-policy.ts');
  const base = { cachedAt: 1_000, cachedVersion: 4, currentVersion: 4, now: 1_000 + 60_000 };
  assert.equal(isFamilyCacheFresh(base), true);
  // Another instance wrote: the version moved.
  assert.equal(isFamilyCacheFresh({ ...base, currentVersion: 5 }), false);
  // Older than two minutes.
  assert.equal(isFamilyCacheFresh({ ...base, now: 1_000 + 120_000 }), false);
  // The version could not be read, or the copy predates versions.
  assert.equal(isFamilyCacheFresh({ ...base, currentVersion: null }), false);
  assert.equal(isFamilyCacheFresh({ ...base, cachedVersion: null }), false);
});
