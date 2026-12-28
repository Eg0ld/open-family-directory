// Fills the local emulators with a made-up family, for trying the directory on your own computer
// (docs/deploy-your-own.md, "Try it on your computer"). Every person here is invented.
//
//   FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099 \
//     node scripts/seed-emulator.mjs
//
// Refuses to run unless both emulator variables are set, so it can never write to a real project.
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

const projectId = process.env.FIREBASE_ADMIN_PROJECT_ID || 'demo-open-family';
if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST || !projectId.startsWith('demo-')) {
  console.error('Set FIRESTORE_EMULATOR_HOST and FIREBASE_AUTH_EMULATOR_HOST, and use a demo- project id.');
  process.exit(2);
}
initializeApp({ projectId });
const db = getFirestore();
const auth = getAuth();

const now = new Date().toISOString();
const stamp = { createdAt: now, createdBy: 'seed', updatedAt: now, updatedBy: 'seed' };
const city = {
  toronto: { city: 'Toronto', state: 'ON', country: 'Canada', geo: { key: 'toronto, on, canada', label: 'Toronto, ON', lat: 43.65, lng: -79.38 } },
  montreal: { city: 'Montreal', state: 'QC', country: 'Canada', geo: { key: 'montreal, qc, canada', label: 'Montreal, QC', lat: 45.5, lng: -73.57 } },
  newyork: { city: 'New York', state: 'NY', country: 'USA', geo: { key: 'new york, ny, usa', label: 'New York, NY', lat: 40.71, lng: -74.01 } },
  telaviv: { city: 'Tel Aviv', state: '', country: 'Israel', geo: { key: 'tel aviv, israel', label: 'Tel Aviv', lat: 32.08, lng: 34.78 } },
};

// id, first, last, gender, birth, parents [father, mother], spouse, place, extras
const people = [
  ['p1', 'Abraham', 'Sample', 'male', '1921-03-14', [], 'p2', 'montreal', { deathDate: '1998-11-02' }],
  ['p2', 'Rose', 'Sample', 'female', '1924-07-30', [], 'p1', 'montreal', { maidenName: 'Example', deathDate: '2009-05-17' }],
  ['p3', 'David', 'Sample', 'male', '1948-01-09', ['p1', 'p2'], 'p4', 'toronto', { email: 'david@example.com' }],
  ['p4', 'Miriam', 'Sample', 'female', '1951-02-21', [], 'p3', 'toronto', { maidenName: 'Placeholder' }],
  ['p5', 'Sarah', 'Testwood', 'female', '1952-12-03', ['p1', 'p2'], 'p6', 'newyork', { maidenName: 'Sample', email: 'sarah@example.com' }],
  ['p6', 'Martin', 'Testwood', 'male', '1950-04-11', [], 'p5', 'newyork', {}],
  ['p7', 'Jonathan', 'Sample', 'male', '1975-06-18', ['p3', 'p4'], 'p8', 'toronto', { email: 'jon@example.com', cell: '555-0101' }],
  ['p8', 'Leah', 'Sample', 'female', '1977-08-25', [], 'p7', 'toronto', { maidenName: 'Fakeman' }],
  ['p9', 'Rachel', 'Demo', 'female', '1979-10-01', ['p3', 'p4'], 'p10', 'telaviv', { maidenName: 'Sample', email: 'rachel@example.com' }],
  ['p10', 'Yoni', 'Demo', 'male', '1978-03-05', [], 'p9', 'telaviv', {}],
  ['p11', 'Daniel', 'Testwood', 'male', '1980-09-12', ['p6', 'p5'], '', 'newyork', { email: 'dan@example.com' }],
  ['p12', 'Hannah', 'Testwood-Longername', 'female', '1983-01-27', ['p6', 'p5'], 'p13', 'newyork', {}],
  ['p13', 'Christopher', 'Testwood-Longername', 'male', '1982-05-30', [], 'p12', 'newyork', {}],
  ['p14', 'Noa', 'Sample', 'female', '2004-02-14', ['p7', 'p8'], '', 'toronto', {}],
  ['p15', 'Owen', 'Sample', 'male', '2006-11-20', ['p7', 'p8'], '', 'toronto', {}],
  ['p16', 'Maya', 'Sample', 'female', '2010-01-03', ['p7', 'p8'], '', 'toronto', {}],
  ['p17', 'Ari', 'Demo', 'male', '2008-07-07', ['p10', 'p9'], '', 'telaviv', {}],
  ['p18', 'Tamar', 'Demo', 'female', '2011-12-12', ['p10', 'p9'], '', 'telaviv', {}],
  ['p19', 'Lily', 'Testwood-Longername', 'female', '2015-01-19', ['p13', 'p12'], '', 'newyork', {}],
  ['p20', 'Benjamin', 'Testwood-Longername', 'male', '2017-01-25', ['p13', 'p12'], '', 'newyork', {}],
];

const batch = db.batch();
for (const [id, firstName, lastName, gender, birthDate, parentIds, spouseId, place, extra] of people) {
  const where = city[place];
  const doc = {
    firstName, lastName, gender, birthDate, parentIds, biography: '', photoUrl: '',
    ...(spouseId ? { spouseId } : {}),
    address: { street: `${10 + Number(id.slice(1))} Example Street`, city: where.city, state: where.state, zip: 'A1A 1A1', country: where.country },
    geo: { home: where.geo },
    ...extra,
    ...stamp,
  };
  batch.set(db.collection('familyMembers').doc(id), doc);
}

const accounts = [
  { id: 'u-admin', email: 'admin@example.com', firstName: 'Jonathan', lastName: 'Sample', role: 'admin', familyMemberId: 'p7' },
  { id: 'u-member', email: 'member@example.com', firstName: 'Rachel', lastName: 'Demo', role: 'user', familyMemberId: 'p9' },
];
for (const a of accounts) {
  batch.set(db.collection('users').doc(a.id), {
    email: a.email, firstName: a.firstName, lastName: a.lastName, role: a.role, familyMemberId: a.familyMemberId,
    mailingList: true, hasAccount: true, ...stamp,
  });
}
await batch.commit();

for (const a of accounts) {
  try {
    await auth.createUser({ email: a.email, password: 'family-demo-1', emailVerified: true, displayName: `${a.firstName} ${a.lastName}` });
  } catch (error) {
    if (error?.code !== 'auth/email-already-exists') throw error;
  }
}
console.log(`Seeded ${people.length} people and ${accounts.length} accounts (password: family-demo-1):`);
for (const a of accounts) console.log(`  ${a.email} (${a.role})`);
