/**
 * Seed the first admin account.
 *
 * Creates a Firebase Auth user AND a matching `users/{uid}` Firestore doc with
 * role 'admin', so you can log in and manage the directory immediately. This
 * solves the bootstrap problem: the app's whitelist requires an admin to exist
 * before anyone can sign in.
 *
 * Usage:
 *   node scripts/seed-admin.mjs <email> [password] [firstName] [lastName]
 *
 * SEED_ADMIN_PASSWORD, when set, gives the password without putting it on the command line, where other users
 * on the machine can read it. With neither, the account gets a random password nobody sees, and the script
 * prints a one-time link for choosing one.
 *
 * Requires FIREBASE_ADMIN_* credentials in .env.local (see docs/deployment-config.md).
 */
import { config as loadEnv } from 'dotenv';
import { randomBytes } from 'node:crypto';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

loadEnv({ path: '.env.local' });
loadEnv(); // fall back to .env

const [, , emailArg, passwordArg, firstNameArg, lastNameArg] = process.argv;

if (!emailArg) {
  console.error('Usage: node scripts/seed-admin.mjs <email> [password] [firstName] [lastName]');
  process.exit(1);
}

const email = emailArg.toLowerCase().trim();
const chosenPassword = passwordArg || process.env.SEED_ADMIN_PASSWORD || '';
const password = chosenPassword || randomBytes(24).toString('base64url');
const firstName = firstNameArg || 'Admin';
const lastName = lastNameArg || 'User';

const { FIREBASE_ADMIN_PROJECT_ID, FIREBASE_ADMIN_CLIENT_EMAIL, FIREBASE_ADMIN_PRIVATE_KEY } = process.env;

if (!FIREBASE_ADMIN_PROJECT_ID || !FIREBASE_ADMIN_CLIENT_EMAIL || !FIREBASE_ADMIN_PRIVATE_KEY) {
  console.error('Missing FIREBASE_ADMIN_* env vars. Add them to .env.local (see docs/deployment-config.md).');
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

const auth = getAuth();
const db = getFirestore();

async function main() {
  // Create or reuse the Auth user.
  let uid;
  let createdNew = false;
  try {
    const existing = await auth.getUserByEmail(email);
    uid = existing.uid;
    console.log(`Auth user already exists: ${email} (${uid})`);
  } catch {
    const created = await auth.createUser({ email, password, emailVerified: true });
    uid = created.uid;
    createdNew = true;
    console.log(`Created Auth user: ${email} (${uid})`);
  }

  // Admin custom claim (defense-in-depth; also enables direct Firestore rules).
  await auth.setCustomUserClaims(uid, { admin: true });

  // Firestore user doc keyed by UID so server-side admin checks resolve.
  const now = new Date().toISOString();
  await db.collection('users').doc(uid).set(
    {
      firstName,
      lastName,
      email,
      role: 'admin',
      mailingList: true,
      hasAccount: true,
      authUid: uid,
      createdAt: now,
      createdBy: 'seed-admin-script',
    },
    { merge: true }
  );

  console.log('\n✅ Admin ready.');
  console.log(`   Email:    ${email}`);
  if (createdNew && chosenPassword) {
    console.log('   Password: the one you chose');
  } else if (createdNew) {
    const link = await auth.generatePasswordResetLink(email);
    console.log('   Choose a password with this one-time link (it expires in an hour):');
    console.log(`   ${link}`);
  } else {
    console.log('   Password: (unchanged — existing account)');
  }
  process.exit(0);
}

main().catch((err) => {
  console.error('Failed to seed admin:', err.message || err);
  process.exit(1);
});
