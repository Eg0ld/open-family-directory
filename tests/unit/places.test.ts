import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanPlaceParts,
  looksLikeStreet,
  normalizePlaceKey,
  placeFromAddress,
  placeFromText,
  pickLinkedAddress,
  placeQueryFor,
  planGeoUpdate,
  roundToCityLevel,
  sameGeo,
  toCityLevelPoint,
  userAddressToMemberAddress,
} from '../../lib/geo/places.ts';
import type { FamilyMember } from '../../types/index.ts';

test('normalizePlaceKey folds case, accents, dots and spacing', () => {
  assert.equal(normalizePlaceKey(['  Zürich ', 'ZH', 'Switzerland']), 'zurich, zh, switzerland');
  assert.equal(normalizePlaceKey(['St. Louis', 'MO.', 'U.S.A.']), 'st louis, mo, usa');
  assert.equal(normalizePlaceKey(['Brooklyn', '', undefined, null, 'USA']), 'brooklyn, usa');
  assert.equal(normalizePlaceKey(['Tel  Aviv', 'Israel']), normalizePlaceKey(['tel aviv', 'ISRAEL']));
});

test('looksLikeStreet catches numbers, streets, units and hospitals but not city names', () => {
  for (const s of ['123 Main St', '11201', 'Apt 4B', 'Ocean Avenue', 'Flatbush Ave', 'Mount Sinai Hospital', 'PO Box 9']) {
    assert.equal(looksLikeStreet(s), true, s);
  }
  for (const s of ['St. Louis', 'Brooklyn', 'New York', 'Ramat Gan', 'Saint Paul', 'Drive']) {
    assert.equal(looksLikeStreet(s), false, s);
  }
});

test('cleanPlaceParts drops street-like parts and keeps the last three', () => {
  assert.deepEqual(cleanPlaceParts('Mount Sinai Hospital, 1 Gustave L Levy Pl, New York, NY, USA'), ['New York', 'NY', 'USA']);
  assert.deepEqual(cleanPlaceParts('Brooklyn, NY 11201, USA'), ['Brooklyn', 'USA']);
  assert.deepEqual(cleanPlaceParts(' , ,'), []);
  assert.deepEqual(cleanPlaceParts(undefined), []);
});

test('placeFromText builds a city-level query or null', () => {
  const q = placeFromText('Brooklyn, NY, USA');
  assert.deepEqual(q, { key: 'brooklyn, ny, usa', label: 'Brooklyn, NY, USA', text: 'Brooklyn, NY, USA' });
  assert.equal(placeFromText('123 Main Street'), null);
  assert.equal(placeFromText(''), null);
});

test('placeFromAddress never uses street or zip, and needs a city', () => {
  const q = placeFromAddress({ street: '1 Main St', city: 'Boca Raton', state: 'FL', zip: '33431', country: 'USA' });
  assert.ok(q);
  assert.equal(q.key, 'boca raton, fl, usa');
  assert.deepEqual(q.structured, { city: 'Boca Raton', state: 'FL', country: 'USA' });
  assert.ok(!JSON.stringify(q).includes('Main'));
  assert.ok(!JSON.stringify(q).includes('33431'));
  assert.equal(placeFromAddress({ street: '1 Main St', zip: '33431' }), null);
  assert.equal(placeFromAddress({ city: '33431' }), null);
  assert.equal(placeFromAddress(undefined), null);
});

test('roundToCityLevel rounds to one decimal (about 11 km)', () => {
  assert.equal(roundToCityLevel(40.678178), 40.7);
  assert.equal(roundToCityLevel(-73.944158), -73.9);
  assert.equal(roundToCityLevel(-0.04), 0);
  assert.ok(!Object.is(roundToCityLevel(-0.04), -0));
});

test('toCityLevelPoint parses Nominatim strings and rejects junk', () => {
  assert.deepEqual(toCityLevelPoint('32.0853', '34.7818'), { lat: 32.1, lng: 34.8 });
  assert.equal(toCityLevelPoint('abc', '1'), null);
  assert.equal(toCityLevelPoint(91, 0), null);
  assert.equal(toCityLevelPoint(0, 181), null);
  assert.equal(toCityLevelPoint(undefined, 1), null);
});

const base = { firstName: 'A', lastName: 'B', gender: 'female' } as Partial<FamilyMember>;

test('planGeoUpdate: living member gets home and birth lookups, no death', () => {
  const steps = planGeoUpdate({ ...base, address: { city: 'Haifa', country: 'Israel' }, birthPlace: 'Haifa, Israel', deathPlace: 'Ignored' });
  assert.deepEqual(steps.map((s) => `${s.kind}:${s.action}`), ['home:lookup', 'birth:lookup']);
});

test('planGeoUpdate: a member who passed gets a death pin and loses the home pin', () => {
  const steps = planGeoUpdate({
    ...base,
    deathDate: 'Unknown',
    deathPlace: 'Miami, FL, USA',
    address: { city: 'Miami' },
    geo: { home: { key: 'miami', label: 'Miami', lat: 25.8, lng: -80.2 } },
  });
  assert.deepEqual(steps.map((s) => `${s.kind}:${s.action}`), ['home:remove', 'death:lookup']);
});

test('planGeoUpdate keeps a pin whose place text is unchanged and re-looks-up a changed one', () => {
  const steps = planGeoUpdate({
    ...base,
    birthPlace: 'Brooklyn, N.Y., USA',
    address: { city: 'Queens', state: 'NY' },
    geo: {
      birth: { key: 'brooklyn, ny, usa', label: 'Brooklyn, NY, USA', lat: 40.7, lng: -73.9 },
      home: { key: 'brooklyn, ny', label: 'Brooklyn, NY', lat: 40.7, lng: -73.9 },
    },
  });
  assert.deepEqual(steps.map((s) => `${s.kind}:${s.action}`), ['home:lookup', 'birth:keep']);
});

test('sameGeo compares pins by value', () => {
  const pin = { key: 'k', label: 'K', lat: 1, lng: 2 };
  assert.equal(sameGeo(undefined, {}), true);
  assert.equal(sameGeo({ home: pin }, { home: { ...pin } }), true);
  assert.equal(sameGeo({ home: pin }, { home: { ...pin, lat: 1.1 } }), false);
  assert.equal(sameGeo({ home: pin }, {}), false);
});

test('normalizePlaceKey folds letters NFKD leaves alone', () => {
  assert.equal(normalizePlaceKey(['Łeba', 'Poland']), 'leba, poland');
  assert.equal(normalizePlaceKey(['Gießen']), 'giessen');
});

test('planGeoUpdate: a burial pin comes from the cemetery, then its town, only for those who passed', () => {
  const burial = { cemetery: 'Mount Hebron Cemetery', city: 'Queens', region: 'NY', plot: '12' };
  const passed = planGeoUpdate({ ...base, deathDate: '2001-02-03', burial });
  const lookup = passed.find((s) => s.kind === 'burial');
  assert.ok(lookup && lookup.action === 'lookup');
  assert.equal(lookup.query.key, 'mount hebron cemetery, queens, ny');
  assert.equal(lookup.query.label, 'Queens, NY');
  assert.equal(lookup.query.fallback?.key, 'queens, ny');
  assert.deepEqual(planGeoUpdate({ ...base, burial }), []);
});

test('planGeoUpdate: a legacy burialPlace still yields a burial pin', () => {
  const steps = planGeoUpdate({ ...base, deathDate: 'Unknown', burialPlace: 'Cedar Grove Cemetery, Springfield, NY' });
  assert.deepEqual(steps.map((s) => `${s.kind}:${s.action}`), ['burial:lookup']);
});

test('home falls back to the linked user profile address, city level, own address first', () => {
  const linkedAddress = userAddressToMemberAddress({ street: '1 Main St', city: 'Haifa', region: 'Haifa District', postalCode: '33000', country: 'Israel' });
  assert.deepEqual(linkedAddress, { city: 'Haifa', state: 'Haifa District', country: 'Israel' });
  const steps = planGeoUpdate({ ...base }, { linkedAddress });
  assert.equal(steps.length, 1);
  const step = steps[0];
  assert.ok(step.action === 'lookup');
  assert.equal(step.query.key, 'haifa, haifa district, israel');
  assert.ok(!JSON.stringify(step.query).includes('Main'));
  const own = placeQueryFor('home', { ...base, address: { city: 'Tel Aviv' } }, { linkedAddress });
  assert.equal(own?.key, 'tel aviv');
  assert.equal(placeQueryFor('home', { ...base, deathDate: 'Unknown' }, { linkedAddress }), null);
});

test('pickLinkedAddress picks a stable usable profile address', () => {
  assert.equal(pickLinkedAddress([]), undefined);
  assert.equal(pickLinkedAddress([{ id: 'a', address: { street: '5 Elm St' } }]), undefined);
  assert.deepEqual(
    pickLinkedAddress([
      { id: 'z', address: { city: 'Boston' } },
      { id: 'b', address: { city: 'Apt 4' } },
      { id: 'c', address: { city: 'Denver', region: 'CO' } },
    ]),
    { city: 'Denver', state: 'CO' },
  );
});
