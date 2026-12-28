import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { keylessCredential, keylessFromEnv, signInFirestore } from './keyless';

// Initialize Firebase Admin SDK (server-side only)
// Only initialize if credentials are available (skip during build)
const projectId = process.env.FIREBASE_ADMIN_PROJECT_ID;
if (getApps().length === 0 && projectId) {
  const keyless = keylessFromEnv(process.env);
  // The local emulators (lib/firebase/emulators.ts): firebase-admin finds them through
  // FIRESTORE_EMULATOR_HOST and FIREBASE_AUTH_EMULATOR_HOST and needs no credentials.
  const emulated = process.env.NODE_ENV !== 'production' && projectId.startsWith('demo-') &&
    Boolean(process.env.FIRESTORE_EMULATOR_HOST) && Boolean(process.env.FIREBASE_AUTH_EMULATOR_HOST);
  if (emulated) {
    initializeApp({ projectId });
  } else if (keyless) {
    initializeApp({ credential: keylessCredential(keyless, projectId), projectId });
    signInFirestore(getFirestore(), keyless);
  } else if (process.env.FIREBASE_ADMIN_CLIENT_EMAIL && process.env.FIREBASE_ADMIN_PRIVATE_KEY) {
    initializeApp({
      credential: cert({
        projectId,
        clientEmail: process.env.FIREBASE_ADMIN_CLIENT_EMAIL,
        privateKey: process.env.FIREBASE_ADMIN_PRIVATE_KEY.replace(/\\n/g, '\n'),
      }),
    });
  }
}

const adminDb = getApps().length > 0 ? getFirestore() : null as any;

export { adminDb };
