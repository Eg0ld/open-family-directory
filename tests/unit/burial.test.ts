import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  burialMatchesText,
  burialPlaceQuery,
  cleanBurial,
  effectiveBurial,
  formatBurialPlace,
  formatBurialPlot,
  looksLikeCemetery,
  parseLegacyBurialPlace,
} from '../../lib/geo/burial.ts';

test('cleanBurial keeps known string fields, trims, caps and drops the rest', () => {
  assert.deepEqual(
    cleanBurial({ cemetery: '  Mount  Hebron Cemetery ', plot: '12', row: '', lat: 40.7, evil: 'x', city: 7 }),
    { cemetery: 'Mount Hebron Cemetery', plot: '12' },
  );
  assert.equal(cleanBurial({}), null);
  assert.equal(cleanBurial(null), null);
  assert.equal(cleanBurial('Mount Hebron'), null);
  assert.equal(cleanBurial(['x']), null);
  assert.equal(cleanBurial({ notes: 'a'.repeat(5000) })?.notes?.length, 1000);
  assert.equal(cleanBurial({ notes: 'line one\nline two' })?.notes, 'line one\nline two');
});

test('looksLikeCemetery recognises burial grounds but not towns', () => {
  for (const s of ['Mount Hebron Cemetery', 'Cedar Grove Cemetary', 'King Solomon Memorial Park', 'Har HaMenuchot', 'Jüdischer Friedhof', 'Beth Olam']) {
    assert.equal(looksLikeCemetery(s), true, s);
  }
  for (const s of ['Queens', 'Mount Vernon', 'Jerusalem', 'Highland Park']) {
    assert.equal(looksLikeCemetery(s), false, s);
  }
});

test('parseLegacyBurialPlace: cemetery + city, region, country', () => {
  assert.deepEqual(parseLegacyBurialPlace('Mount Hebron Cemetery, Queens, NY, USA'), {
    cemetery: 'Mount Hebron Cemetery', city: 'Queens', region: 'NY', country: 'USA',
  });
});

test('parseLegacyBurialPlace: two parts are city + region for a code, city + country otherwise', () => {
  assert.deepEqual(parseLegacyBurialPlace('Cedar Grove Cemetery, Springfield, NY'), { cemetery: 'Cedar Grove Cemetery', city: 'Springfield', region: 'NY' });
  assert.deepEqual(parseLegacyBurialPlace('Har HaMenuchot, Jerusalem, Israel'), {
    cemetery: 'Har HaMenuchot', city: 'Jerusalem', country: 'Israel',
  });
  assert.deepEqual(parseLegacyBurialPlace('Haifa, Israel'), { city: 'Haifa', country: 'Israel' });
});

test('parseLegacyBurialPlace keeps the whole text in notes when anything is dropped or unparsed', () => {
  assert.deepEqual(parseLegacyBurialPlace('Wellwood Cemetery, 1675 Wellwood Ave, West Babylon, NY'), {
    cemetery: 'Wellwood Cemetery', city: 'West Babylon', region: 'NY',
    notes: 'Wellwood Cemetery, 1675 Wellwood Ave, West Babylon, NY',
  });
  assert.deepEqual(parseLegacyBurialPlace('Section 4, Row 2'), { notes: 'Section 4, Row 2' });
  assert.deepEqual(parseLegacyBurialPlace('Old Montefiore Cemetery'), { cemetery: 'Old Montefiore Cemetery' });
  assert.equal(parseLegacyBurialPlace('  '), null);
  assert.equal(parseLegacyBurialPlace(undefined), null);
});

test('effectiveBurial prefers the structured field over the legacy text', () => {
  assert.deepEqual(effectiveBurial({ burial: { cemetery: 'A', city: 'B' }, burialPlace: 'C Cemetery, D' }), { cemetery: 'A', city: 'B' });
  assert.deepEqual(effectiveBurial({ burialPlace: 'C Cemetery, D' }), { cemetery: 'C Cemetery', city: 'D' });
  assert.equal(effectiveBurial({}), null);
});

test('formatting: place and plot lines', () => {
  const b = { cemetery: 'Mount Hebron Cemetery', city: 'Queens', region: 'NY', section: 'B', row: '4', plot: '12' };
  assert.equal(formatBurialPlace(b), 'Mount Hebron Cemetery, Queens, NY');
  assert.equal(formatBurialPlot(b), 'Section B, Row 4, Plot 12');
  assert.equal(formatBurialPlot({ plot: '7' }), 'Plot 7');
  assert.equal(formatBurialPlace(null), '');
});

test('burialPlaceQuery asks for the cemetery in its town first, then the town; never the plot', () => {
  const q = burialPlaceQuery({ cemetery: 'Mount Hebron Cemetery', city: 'Queens', region: 'NY', country: 'USA', section: 'B', row: '4', plot: '12' });
  const town = { key: 'queens, ny, usa', label: 'Queens, NY, USA', text: 'Queens, NY, USA' };
  assert.deepEqual(q, { key: 'mount hebron cemetery, queens, ny, usa', label: 'Queens, NY, USA', text: 'Mount Hebron Cemetery, Queens, NY, USA', fallback: town });
  assert.ok(!JSON.stringify(q).includes('12') && !JSON.stringify(q).includes('Section'));
  assert.deepEqual(burialPlaceQuery({ city: 'Queens', region: 'NY', country: 'USA' }), town, 'no cemetery: the town');
  assert.deepEqual(burialPlaceQuery({ cemetery: '  ', city: 'Queens', region: 'NY', country: 'USA' }), town);
  assert.deepEqual(burialPlaceQuery({ cemetery: '100 Cemetery Rd', city: 'Queens', region: 'NY', country: 'USA' }), town, 'a street-like cemetery stays out');
  assert.equal(burialPlaceQuery({ cemetery: 'Mount Hebron Cemetery' }), null);
  assert.equal(burialPlaceQuery({ city: '123 Main St' }), null);
  assert.equal(burialPlaceQuery(null), null);
});

test('burialMatchesText compares seed text with structured or legacy data', () => {
  const text = 'Mount Hebron Cemetery, Queens, NY';
  assert.equal(burialMatchesText(text, { burialPlace: text }), true);
  assert.equal(burialMatchesText(text, { burial: { cemetery: 'Mount Hebron Cemetery', city: 'Queens', region: 'NY', plot: '3' } }), true);
  assert.equal(burialMatchesText(text, { burial: { cemetery: 'Cedar Grove Cemetery', city: 'Springfield' } }), false);
  assert.equal(burialMatchesText(text, {}), false);
  assert.equal(burialMatchesText('', {}), true);
});
