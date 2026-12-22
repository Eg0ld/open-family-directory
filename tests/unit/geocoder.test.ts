import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { cacheDocId, fetchNominatim, geocodePlace, nominatimUrl } from '../../lib/geo/geocoder.ts';
import { placeFromAddress, placeFromText } from '../../lib/geo/places.ts';

const noWait = async () => {};

test('nominatimUrl sends a structured city query, never the street or zip', () => {
  const q = placeFromAddress({ street: '9 Elm Street', city: 'Teaneck', state: 'NJ', zip: '07666', country: 'USA' })!;
  const url = new URL(nominatimUrl(q, 'https://example.test'));
  assert.equal(url.origin + url.pathname, 'https://example.test/search');
  assert.equal(url.searchParams.get('city'), 'Teaneck');
  assert.equal(url.searchParams.get('state'), 'NJ');
  assert.equal(url.searchParams.get('country'), 'USA');
  assert.equal(url.searchParams.get('limit'), '1');
  assert.ok(!url.search.includes('Elm') && !url.search.includes('07666'));
});

test('nominatimUrl uses q= for free text, already stripped of street parts', () => {
  const q = placeFromText('Beth Israel Hospital, 330 Brookline Ave, Boston, MA, USA')!;
  const url = new URL(nominatimUrl(q, 'https://example.test/'));
  assert.equal(url.searchParams.get('q'), 'Boston, MA, USA');
});

test('fetchNominatim waits for a slot, sends a User-Agent and rounds the answer', async () => {
  let waited = 0;
  let headers: Headers | undefined;
  const fakeFetch = (async (_url: string, init?: RequestInit) => {
    headers = new Headers(init?.headers);
    return new Response(JSON.stringify([{ lat: '42.3554', lon: '-71.0605' }]), { status: 200 });
  }) as typeof fetch;
  const point = await fetchNominatim(placeFromText('Boston, MA')!, {
    fetchImpl: fakeFetch,
    waitForSlot: async () => { waited++; },
  });
  assert.equal(waited, 1);
  assert.match(headers?.get('user-agent') ?? '', /ofd-directory/);
  assert.deepEqual(point, { lat: 42.4, lng: -71.1 });
});

test('fetchNominatim returns null for no match and throws on HTTP errors', async () => {
  const empty = (async () => new Response('[]', { status: 200 })) as unknown as typeof fetch;
  assert.equal(await fetchNominatim(placeFromText('Nowhere')!, { fetchImpl: empty, waitForSlot: noWait }), null);
  const busy = (async () => new Response('slow down', { status: 429 })) as unknown as typeof fetch;
  await assert.rejects(fetchNominatim(placeFromText('Boston')!, { fetchImpl: busy, waitForSlot: noWait }), /429/);
});

// Minimal in-memory stand-in for the two Firestore calls geocodePlace makes.
function fakeDb() {
  const docs = new Map<string, unknown>();
  const db = {
    collection: (name: string) => ({
      doc: (id: string) => ({
        get: async () => ({ exists: docs.has(`${name}/${id}`), data: () => docs.get(`${name}/${id}`) }),
        set: async (data: unknown) => { docs.set(`${name}/${id}`, data); },
      }),
    }),
  };
  return { db: db as unknown as Firestore, docs };
}

test('geocodePlace looks each place up once, then serves it from the cache', async () => {
  const { db, docs } = fakeDb();
  let calls = 0;
  const fakeFetch = (async () => {
    calls++;
    return new Response(JSON.stringify([{ lat: '31.7683', lon: '35.2137' }]), { status: 200 });
  }) as unknown as typeof fetch;
  const deps = { fetchImpl: fakeFetch, waitForSlot: noWait };

  const a = await geocodePlace(db, placeFromText('Jerusalem, Israel')!, deps);
  const b = await geocodePlace(db, placeFromText('  jerusalem ,  ISRAEL ')!, deps);
  assert.deepEqual(a, { lat: 31.8, lng: 35.2 });
  assert.deepEqual(b, a);
  assert.equal(calls, 1);
  const stored = docs.get(`geocodeCache/${cacheDocId('jerusalem, israel')}`) as Record<string, unknown>;
  assert.equal(stored.found, true);
  assert.equal(stored.lat, 31.8);
});

test('geocodePlace caches "not found" too, but not failures', async () => {
  const { db } = fakeDb();
  let calls = 0;
  const notFound = (async () => { calls++; return new Response('[]', { status: 200 }); }) as unknown as typeof fetch;
  assert.equal(await geocodePlace(db, placeFromText('Atlantis')!, { fetchImpl: notFound, waitForSlot: noWait }), null);
  assert.equal(await geocodePlace(db, placeFromText('Atlantis')!, { fetchImpl: notFound, waitForSlot: noWait }), null);
  assert.equal(calls, 1);

  const down = (async () => { calls++; throw new Error('network down'); }) as unknown as typeof fetch;
  await assert.rejects(geocodePlace(db, placeFromText('Paris')!, { fetchImpl: down, waitForSlot: noWait }));
  await assert.rejects(geocodePlace(db, placeFromText('Paris')!, { fetchImpl: down, waitForSlot: noWait }));
  assert.equal(calls, 3, 'a failed lookup is retried next time');
});
