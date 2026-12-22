/**
 * Import family members from a JSON file into Firestore.
 *
 * The JSON must be `{ "members": [ ... ] }` where each member matches the
 * FamilyMember shape (see types/index.ts). Members may include an explicit
 * `id` so that `parentIds` / `spouseId` references resolve; otherwise an id
 * is generated. Re-running is safe — existing ids are overwritten (merge).
 *
 * Usage:
 *   node scripts/import-family.mjs [path-to-json]   (default: data/sample-family.json)
 *
 * Requires FIREBASE_ADMIN_* credentials in .env.local (see docs/deployment-config.md).
 */
import { config as loadEnv } from 'dotenv';
import { readFileSync } from 'node:fs';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

loadEnv({ path: '.env.local' });
loadEnv();

const filePath = process.argv[2] || 'data/sample-family.json';

const { FIREBASE_ADMIN_PROJECT_ID, FIREBASE_ADMIN_CLIENT_EMAIL, FIREBASE_ADMIN_PRIVATE_KEY } = process.env;

if (!FIREBASE_ADMIN_PROJECT_ID || !FIREBASE_ADMIN_CLIENT_EMAIL || !FIREBASE_ADMIN_PRIVATE_KEY) {
  console.error('Missing FIREBASE_ADMIN_* env vars. Add them to .env.local (see docs/deployment-config.md).');
  process.exit(1);
}

let payload;
try {
  payload = JSON.parse(readFileSync(filePath, 'utf8'));
} catch (err) {
  console.error(`Could not read/parse ${filePath}: ${err.message}`);
  process.exit(1);
}

const members = Array.isArray(payload) ? payload : payload.members;
if (!Array.isArray(members) || members.length === 0) {
  console.error('No members found. Expected { "members": [ ... ] } or a top-level array.');
  process.exit(1);
}

if (getApps().length === 0) {
  initializeApp({
    credential: cert({
      projectId: FIREBASE_ADMIN_PROJECT_ID,
      clientEmail: FIREBASE_ADMIN_CLIENT_EMAIL,
      privateKey: FIREBASE_ADMIN_PRIVATE_KEY.replace(/\\n/g, '\n'),
    }),
  });
}

const db = getFirestore();

async function main() {
  const now = new Date().toISOString();
  let written = 0;

  // Firestore batches cap at 500 ops.
  for (let i = 0; i < members.length; i += 400) {
    const batch = db.batch();
    for (const raw of members.slice(i, i + 400)) {
      const { id, ...data } = raw;
      const ref = id ? db.collection('familyMembers').doc(id) : db.collection('familyMembers').doc();
      batch.set(
        ref,
        {
          ...data,
          createdAt: data.createdAt || now,
          createdBy: data.createdBy || 'import-script',
          updatedAt: now,
          updatedBy: 'import-script',
        },
        { merge: true }
      );
      written++;
    }
    await batch.commit();
  }

  console.log(`✅ Imported ${written} family member(s) from ${filePath}.`);
  process.exit(0);
}

main().catch((err) => {
  console.error('Import failed:', err.message || err);
  process.exit(1);
});
