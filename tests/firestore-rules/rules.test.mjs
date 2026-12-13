// Emulator tests for ../../firestore.rules.
//
// Run:  cd tests/firestore-rules && npm ci && npm test
// (needs Java 21+ on PATH for the Firestore emulator; see README.md here).
//
// Everything runs against a local emulator under the demo-open-family-directory
// project id. "demo-" project ids are emulator-only, so nothing here can reach
// any real Firebase project.
//
// RULES_FILE=/path/to/other.rules npm test evaluates a different ruleset
// against the same expectations (used to show what the currently deployed
// ruleset allows).

import { readFileSync } from 'node:fs';
import { after, before, beforeEach, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  collectionGroup,
  deleteDoc,
  doc,
  documentId,
  getDoc,
  getDocs,
  query,
  setDoc,
  setLogLevel,
  updateDoc,
  where,
} from 'firebase/firestore';

// Expected denials are the point of most tests; keep the SDK from logging each.
setLogLevel('silent');

const rulesPath =
  process.env.RULES_FILE ?? fileURLToPath(new URL('../../firestore.rules', import.meta.url));

let testEnv;

// Accounts. Claims mirror what /api/auth/link-account sets
// ({ whitelisted, admin }); `stranger` is a fresh self-sign-up with no claims.
const ALICE = 'alice-uid'; // member, record created by POST /api/users (auto id)
const BOB = 'bob-uid'; // member, record created by /api/users/bulk-import (id == uid)
const ADMIN = 'admin-uid'; // admin, auto-id record
const STRANGER = 'stranger-uid'; // anyone on the internet with a Firebase account
const FORMER = 'former-uid'; // removed/demoted person whose token still has old claims

const ALICE_REC = 'autoIdAlice0001';
const ADMIN_REC = 'autoIdAdmin0001';
const UNLINKED_REC = 'autoIdCarol0001'; // whitelisted, never signed in

const ctx = {
  anon: () => testEnv.unauthenticatedContext().firestore(),
  stranger: () => testEnv.authenticatedContext(STRANGER).firestore(),
  alice: () =>
    testEnv.authenticatedContext(ALICE, { whitelisted: true, admin: false }).firestore(),
  bob: () => testEnv.authenticatedContext(BOB, { whitelisted: true, admin: false }).firestore(),
  admin: () =>
    testEnv.authenticatedContext(ADMIN, { whitelisted: true, admin: true }).firestore(),
  former: () =>
    testEnv.authenticatedContext(FORMER, { whitelisted: true, admin: true }).firestore(),
};

before(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: 'demo-open-family-directory',
    firestore: { rules: readFileSync(rulesPath, 'utf8') },
  });
});

after(async () => {
  await testEnv?.cleanup();
});

beforeEach(async () => {
  await testEnv.clearFirestore();
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, 'users', ALICE_REC), {
      firstName: 'Alice', email: 'alice@example.com', role: 'user',
      hasAccount: true, authUid: ALICE, familyMemberId: 'm1',
    });
    await setDoc(doc(db, 'userNotes', ALICE_REC), { notes: 'admin note about Alice' });
    await setDoc(doc(db, 'users', BOB), {
      firstName: 'Bob', email: 'bob@example.com', role: 'user', createdBy: 'bulk-import',
    });
    await setDoc(doc(db, 'users', ADMIN_REC), {
      firstName: 'Ada', email: 'ada@example.com', role: 'admin', hasAccount: true, authUid: ADMIN,
    });
    await setDoc(doc(db, 'users', UNLINKED_REC), {
      firstName: 'Carol', email: 'carol@example.com', role: 'user', hasAccount: false,
    });
    await setDoc(doc(db, 'familyMembers', 'm1'), {
      firstName: 'Alice', lastName: 'Example', birthDate: '1980-02-03',
      phone: '555-0100', address: '1 Main St',
    });
    await setDoc(doc(db, 'settings', 'cron'), { enabled: false, dayOfMonth: 28 });
    await setDoc(doc(db, 'settings', 'emailTemplate'), { subject: 'Birthdays', body: '...' });
    await setDoc(doc(db, 'settings', 'theme'), { siteName: 'Example Family Directory' });
    await setDoc(doc(db, 'emailLogs', 'l1'), { to: 'alice@example.com', type: 'cron' });
    await setDoc(doc(db, 'emailDeliveries', '2026-11', 'recipients', ALICE_REC), { status: 'sent', via: 'cron' });
    await setDoc(doc(db, 'emailCronRuns', '2026-11'), { status: 'finished' });
    await setDoc(doc(db, 'audit_logs', 'a1'), { action: 'update', actor: ADMIN });
    await setDoc(doc(db, 'tenants', 't1'), { name: 'other family' });
    await setDoc(doc(db, 'geocodeCache', 'g1'), {
      key: 'brooklyn, ny, usa', label: 'Brooklyn, NY, USA', found: true, lat: 40.7, lng: -73.9,
    });
  });
});

// ---------------------------------------------------------------------------
// The app's only client-SDK call: AuthContext.loadUserData()
//   getDoc(doc(db, 'users', <whitelist record id>))
// These MUST keep passing or members see "Welcome, Guest" and admins lose the
// admin panel (isActualAdmin comes from userData.role).
// ---------------------------------------------------------------------------
describe('app flow: a member reads their own whitelist record', () => {
  test('linked member (auto-id record, authUid == uid)', async () => {
    const snap = await assertSucceeds(getDoc(doc(ctx.alice(), 'users', ALICE_REC)));
    if (!snap.exists() || snap.data().firstName !== 'Alice') throw new Error('wrong doc');
  });

  test('bulk-imported member (record id == uid, no authUid yet)', async () => {
    await assertSucceeds(getDoc(doc(ctx.bob(), 'users', BOB)));
  });

  test('admin reads own record (role drives the admin UI)', async () => {
    const snap = await assertSucceeds(getDoc(doc(ctx.admin(), 'users', ADMIN_REC)));
    if (snap.data().role !== 'admin') throw new Error('wrong doc');
  });

  test('works without any custom claims (fresh token before refresh)', async () => {
    const noClaims = testEnv.authenticatedContext(ALICE).firestore();
    await assertSucceeds(getDoc(doc(noClaims, 'users', ALICE_REC)));
  });
});

describe('users: nobody reads anyone else', () => {
  test('signed-out cannot read any record', async () => {
    await assertFails(getDoc(doc(ctx.anon(), 'users', ALICE_REC)));
    await assertFails(getDoc(doc(ctx.anon(), 'users', BOB)));
  });

  test('stranger cannot read an unlinked or linked record', async () => {
    await assertFails(getDoc(doc(ctx.stranger(), 'users', UNLINKED_REC)));
    await assertFails(getDoc(doc(ctx.stranger(), 'users', ALICE_REC)));
  });

  test("member cannot read another member's record", async () => {
    await assertFails(getDoc(doc(ctx.alice(), 'users', ADMIN_REC)));
    await assertFails(getDoc(doc(ctx.alice(), 'users', BOB)));
    await assertFails(getDoc(doc(ctx.alice(), 'users', UNLINKED_REC)));
  });

  test('admin claim does not grant reading other records (claims are never revoked)', async () => {
    await assertFails(getDoc(doc(ctx.admin(), 'users', ALICE_REC)));
    await assertFails(getDoc(doc(ctx.former(), 'users', ALICE_REC)));
  });

  test('no listing or querying the whitelist, by anyone', async () => {
    await assertFails(getDocs(collection(ctx.stranger(), 'users')));
    await assertFails(getDocs(collection(ctx.alice(), 'users')));
    await assertFails(getDocs(collection(ctx.admin(), 'users')));
    await assertFails(getDocs(query(collection(ctx.alice(), 'users'), where('authUid', '==', ALICE))));
    await assertFails(getDocs(query(collection(ctx.admin(), 'users'), where('role', '==', 'admin'))));
  });
});

describe('userNotes: what admins write about a member, server only', () => {
  test('a member cannot read the notes about them, by any path', async () => {
    await assertFails(getDoc(doc(ctx.alice(), 'userNotes', ALICE_REC)));
    await assertFails(getDocs(collection(ctx.alice(), 'userNotes')));
    // Their own record, which they can read, does not carry the notes.
    const own = await assertSucceeds(getDoc(doc(ctx.alice(), 'users', ALICE_REC)));
    if ('notes' in own.data()) throw new Error('notes on the member-readable record');
  });

  test('the admin claim does not open it either', async () => {
    await assertFails(getDoc(doc(ctx.admin(), 'userNotes', ALICE_REC)));
    await assertFails(setDoc(doc(ctx.admin(), 'userNotes', ALICE_REC), { notes: 'x' }));
  });
});

describe('users: no client writes (no self-edit, no escalation)', () => {
  test('member cannot make themselves admin', async () => {
    await assertFails(updateDoc(doc(ctx.alice(), 'users', ALICE_REC), { role: 'admin' }));
  });

  test('member cannot edit any field of their own record', async () => {
    await assertFails(updateDoc(doc(ctx.alice(), 'users', ALICE_REC), { firstName: 'Mallory' }));
    await assertFails(updateDoc(doc(ctx.bob(), 'users', BOB), { email: 'evil@example.com' }));
  });

  test("member cannot edit another member's record", async () => {
    await assertFails(updateDoc(doc(ctx.alice(), 'users', ADMIN_REC), { role: 'user' }));
  });

  test('stranger cannot create a record keyed by their own uid', async () => {
    await assertFails(
      setDoc(doc(ctx.stranger(), 'users', STRANGER), { role: 'admin', email: 'x@example.com' }),
    );
  });

  test('stranger cannot bind an unlinked record to themselves', async () => {
    await assertFails(
      setDoc(doc(ctx.stranger(), 'users', UNLINKED_REC), { authUid: STRANGER }, { merge: true }),
    );
  });

  test('nobody can delete a record, even with the admin claim', async () => {
    await assertFails(deleteDoc(doc(ctx.alice(), 'users', ALICE_REC)));
    await assertFails(deleteDoc(doc(ctx.admin(), 'users', ALICE_REC)));
  });
});

describe('familyMembers: API routes only', () => {
  for (const who of ['anon', 'stranger', 'alice', 'admin', 'former']) {
    test(`${who}: cannot get or list`, async () => {
      await assertFails(getDoc(doc(ctx[who](), 'familyMembers', 'm1')));
      await assertFails(getDocs(collection(ctx[who](), 'familyMembers')));
    });
  }

  test('member cannot create, edit or delete a family member', async () => {
    await assertFails(setDoc(doc(ctx.alice(), 'familyMembers', 'new'), { firstName: 'X' }));
    await assertFails(updateDoc(doc(ctx.alice(), 'familyMembers', 'm1'), { phone: '555-0199' }));
    await assertFails(deleteDoc(doc(ctx.alice(), 'familyMembers', 'm1')));
  });

  test('admin claim does not allow client writes either', async () => {
    await assertFails(updateDoc(doc(ctx.admin(), 'familyMembers', 'm1'), { phone: '555-0199' }));
  });

  // Family map: "hide me" goes through POST /api/family/map-visibility, which
  // resolves the member from the caller's whitelist record. The client cannot
  // flip it (or plant pins) on any record directly, its own included.
  test('member cannot set hideFromMap or geo on their own record', async () => {
    await assertFails(updateDoc(doc(ctx.alice(), 'familyMembers', 'm1'), { hideFromMap: true }));
    await assertFails(
      updateDoc(doc(ctx.alice(), 'familyMembers', 'm1'), {
        geo: { home: { key: 'x', label: 'x', lat: 0, lng: 0 } },
      })
    );
  });
});

describe('geocodeCache: server only', () => {
  for (const who of ['anon', 'stranger', 'alice', 'admin', 'former']) {
    test(`${who}: cannot read, list or write the geocoder cache`, async () => {
      const db = ctx[who]();
      await assertFails(getDoc(doc(db, 'geocodeCache', 'g1')));
      await assertFails(getDocs(collection(db, 'geocodeCache')));
      await assertFails(setDoc(doc(db, 'geocodeCache', 'g2'), { key: 'x', lat: 1, lng: 1 }));
      await assertFails(updateDoc(doc(db, 'geocodeCache', 'g1'), { lat: 0 }));
      await assertFails(deleteDoc(doc(db, 'geocodeCache', 'g1')));
    });
  }
});

describe('settings: API routes and scripts only', () => {
  for (const who of ['anon', 'stranger', 'alice', 'admin']) {
    test(`${who}: cannot read cron, emailTemplate or theme`, async () => {
      for (const id of ['cron', 'emailTemplate', 'theme']) {
        await assertFails(getDoc(doc(ctx[who](), 'settings', id)));
      }
      await assertFails(getDocs(collection(ctx[who](), 'settings')));
    });
  }

  test('nobody can switch settings/cron back on', async () => {
    for (const who of ['stranger', 'alice', 'admin', 'former']) {
      await assertFails(setDoc(doc(ctx[who](), 'settings', 'cron'), { enabled: true }));
      await assertFails(updateDoc(doc(ctx[who](), 'settings', 'cron'), { enabled: true }));
    }
  });

  test('nobody can edit the email template or theme', async () => {
    for (const who of ['stranger', 'alice', 'admin']) {
      await assertFails(setDoc(doc(ctx[who](), 'settings', 'emailTemplate'), { body: '<script>' }));
      await assertFails(updateDoc(doc(ctx[who](), 'settings', 'theme'), { siteName: 'x' }));
    }
  });
});

describe('logs and everything else: denied', () => {
  for (const who of ['anon', 'stranger', 'alice', 'admin']) {
    test(`${who}: no access to emailLogs, audit_logs, tenants or unknown collections`, async () => {
      const db = ctx[who]();
      await assertFails(getDoc(doc(db, 'emailLogs', 'l1')));
      await assertFails(getDocs(collection(db, 'emailLogs')));
      await assertFails(setDoc(doc(db, 'emailLogs', 'x'), { to: 'a@example.com' }));
      await assertFails(getDoc(doc(db, 'audit_logs', 'a1')));
      await assertFails(setDoc(doc(db, 'audit_logs', 'x'), { action: 'forged' }));
      await assertFails(deleteDoc(doc(db, 'audit_logs', 'a1')));
      await assertFails(getDoc(doc(db, 'tenants', 't1')));
      await assertFails(getDoc(doc(db, 'somethingNew', 'x')));
      await assertFails(setDoc(doc(db, 'somethingNew', 'x'), { a: 1 }));
    });
  }

  test('subcollections under an own record are not granted', async () => {
    await assertFails(getDoc(doc(ctx.alice(), 'users', ALICE_REC, 'private', 'x')));
    await assertFails(setDoc(doc(ctx.alice(), 'users', ALICE_REC, 'private', 'x'), { a: 1 }));
  });
});

// ---------------------------------------------------------------------------
// Full matrix (B51): every role x every collection x every operation.
//
// The blocks above test the cases that matter most by name. This one makes
// sure no cell of the grid is untested: each of the six callers (signed out,
// stranger, two members, admin, stale-claims former admin) tries get, list,
// create, overwrite, update and delete on every collection the app has, plus
// collection-group queries and subcollections. Every cell must be denied; the
// only grants in firestore.rules are the own-record gets tested at the top.
// ---------------------------------------------------------------------------
const ROLES = ['anon', 'stranger', 'alice', 'bob', 'admin', 'former'];

// collection -> an existing (seeded) document id in it
const SERVER_ONLY = {
  familyMembers: 'm1',
  settings: 'cron',
  audit_logs: 'a1',
  emailLogs: 'l1',
  emailCronRuns: '2026-11',
  userNotes: ALICE_REC,
  geocodeCache: 'g1',
  tenants: 't1',
};

describe('matrix: server-only collections deny every operation to every caller', () => {
  for (const who of ROLES) {
    for (const [coll, id] of Object.entries(SERVER_ONLY)) {
      test(`${who} x ${coll}`, async () => {
        const db = ctx[who]();
        await assertFails(getDoc(doc(db, coll, id)));
        await assertFails(getDocs(collection(db, coll)));
        await assertFails(getDocs(query(collection(db, coll), where(documentId(), '==', id))));
        await assertFails(setDoc(doc(db, coll, `new-${who}`), { probe: who }));
        await assertFails(setDoc(doc(db, coll, id), { probe: who }));
        await assertFails(setDoc(doc(db, coll, id), { probe: who }, { merge: true }));
        await assertFails(updateDoc(doc(db, coll, id), { probe: who }));
        await assertFails(deleteDoc(doc(db, coll, id)));
      });
    }
  }
});

// Whose record is whose: the record each signed-in caller may GET (and only get).
const OWN_REC = { alice: ALICE_REC, bob: BOB, admin: ADMIN_REC };
const ALL_RECS = [ALICE_REC, BOB, ADMIN_REC, UNLINKED_REC];

describe('matrix: users, every caller x every record', () => {
  for (const who of ROLES) {
    test(`${who}: no get of any record but their own, and no writes at all`, async () => {
      const db = ctx[who]();
      for (const rec of ALL_RECS) {
        if (rec !== OWN_REC[who]) await assertFails(getDoc(doc(db, 'users', rec)));
        await assertFails(setDoc(doc(db, 'users', rec), { probe: who }));
        await assertFails(setDoc(doc(db, 'users', rec), { role: 'admin' }, { merge: true }));
        await assertFails(updateDoc(doc(db, 'users', rec), { authUid: `${who}-uid` }));
        await assertFails(deleteDoc(doc(db, 'users', rec)));
      }
      await assertFails(getDocs(collection(db, 'users')));
      await assertFails(setDoc(doc(db, 'users', `new-${who}`), { role: 'user' }));
    });
  }

  test("own record: get only, for each member and the admin", async () => {
    for (const [who, rec] of Object.entries(OWN_REC)) {
      await assertSucceeds(getDoc(doc(ctx[who](), 'users', rec)));
    }
  });

  // Known and harmless: `userId == request.auth.uid` lets anyone GET the
  // record id equal to their own uid. For a stranger that record does not
  // exist, so the read succeeds and returns nothing. Pinned so a change to
  // that clause is a deliberate one.
  test('stranger: get of users/<own uid> succeeds and is empty', async () => {
    const snap = await assertSucceeds(getDoc(doc(ctx.stranger(), 'users', STRANGER)));
    if (snap.exists()) throw new Error('expected no document');
  });
});

// The delivery ledger is a subcollection (emailDeliveries/{month}/recipients),
// so the matrix above does not reach it.
describe('matrix: the email delivery ledger denies every operation to every caller', () => {
  for (const who of ROLES) {
    test(`${who} x emailDeliveries/*/recipients`, async () => {
      const db = ctx[who]();
      const recipients = collection(db, 'emailDeliveries', '2026-11', 'recipients');
      await assertFails(getDoc(doc(recipients, ALICE_REC)));
      await assertFails(getDocs(recipients));
      await assertFails(getDocs(collectionGroup(db, 'recipients')));
      await assertFails(setDoc(doc(recipients, `new-${who}`), { status: 'sent' }));
      await assertFails(updateDoc(doc(recipients, ALICE_REC), { status: 'failed' }));
      await assertFails(deleteDoc(doc(recipients, ALICE_REC)));
      await assertFails(getDoc(doc(db, 'emailDeliveries', '2026-11')));
      await assertFails(setDoc(doc(db, 'emailDeliveries', '2026-11'), { probe: who }));
    });
  }
});

describe('matrix: collection-group queries and subcollections', () => {
  for (const who of ROLES) {
    test(`${who}: no collection-group read of any collection`, async () => {
      const db = ctx[who]();
      for (const coll of ['users', ...Object.keys(SERVER_ONLY), 'private']) {
        await assertFails(getDocs(collectionGroup(db, coll)));
      }
    });

    test(`${who}: no subcollection under any record`, async () => {
      const db = ctx[who]();
      const parents = [
        ['users', OWN_REC[who] ?? ALICE_REC],
        ['users', UNLINKED_REC],
        ['familyMembers', 'm1'],
        ['settings', 'cron'],
      ];
      for (const [coll, id] of parents) {
        await assertFails(getDoc(doc(db, coll, id, 'private', 'x')));
        await assertFails(getDocs(collection(db, coll, id, 'private')));
        await assertFails(setDoc(doc(db, coll, id, 'private', 'x'), { probe: who }));
      }
    });
  }
});
