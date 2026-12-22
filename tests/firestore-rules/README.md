# Firestore rules tests

Emulator unit tests for [`../../firestore.rules`](../../firestore.rules).

This is a separate npm package on purpose: `firebase-tools` is large and is
not needed by the app, so it stays out of the root `package.json` (the Vercel
build and the Dependabot `npm audit` gate never see it).

## Run

Needs Node 20+ and **Java 21+** on `PATH` (the Firestore emulator is a JVM
program).

```sh
cd tests/firestore-rules
npm ci
npm test
```

`npm test` starts a local Firestore emulator under the project id
`demo-open-family-directory`. A `demo-` project id is emulator-only, so the tests
cannot read or write any real Firebase project. The test harness loads
`../../firestore.rules` into the emulator itself.

To check a different ruleset against the same expectations (for example the
one currently deployed), point `RULES_FILE` at it:

```sh
RULES_FILE=/path/to/deployed.rules npm test
```

CI runs these tests (`.github/workflows/firestore-rules.yml`) when the rules or
this directory change.

## What is covered

The app makes exactly one client-SDK Firestore call:
`components/auth/AuthContext.tsx` `loadUserData()` does
`getDoc(doc(db, 'users', <whitelist record id>))`. Everything else goes through
API routes, which use the Admin SDK and bypass rules.

| Area | Expectation |
| --- | --- |
| `users/{id}` own record | A signed-in person can **get** the record linked to them (`authUid == uid`) or keyed by their uid (bulk import), with or without custom claims. This is the app's one client read. |
| `users` others | No get of anyone else's record, no list/query, for anyone, including holders of the `admin` claim (claims are never revoked). |
| `users` writes | No create/update/delete by anyone: no self-edit, no `role: 'admin'`, no binding an unlinked record, no creating a record keyed by your own uid. |
| `userNotes` | Admin notes about a member: no client read or write for anyone, the member it is about included (their readable `users` record no longer carries them). |
| `familyMembers` | No client get/list/write for anyone (signed out, stranger, member, admin, stale claims). |
| `settings` (`cron`, `emailTemplate`, `theme`) | No client read or write: no one can switch `settings/cron` back on or edit the template from a browser. |
| `emailLogs`, `emailDeliveries` (and its `recipients`), `emailCronRuns`, `audit_logs`, `tenants`, unknown collections, subcollections | Denied. |
| Full matrix | Every caller (signed out, stranger, member by uid-keyed and by linked record, admin, stale-claims former admin) x every collection x get, list, single-doc query, create, overwrite, merge, update, delete; collection-group queries; subcollections under any record. All denied except the own-record get. A stranger's get of `users/<own uid>` succeeds and is empty (that record never exists), pinned on purpose. |

If you add a client-SDK read or write, add a narrowly scoped rule and a test
here in the same change.
