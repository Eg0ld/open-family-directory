/**
 * Trying the directory on your own computer, with Firebase's local emulators
 * and made-up people instead of a Firebase project (docs/deploy-your-own.md).
 *
 * On only in development, only when NEXT_PUBLIC_FIREBASE_EMULATORS is "1", and
 * only for a project id starting with "demo-", which Firebase reserves for
 * emulators: such a project can never reach a real database.
 */
export const EMULATOR_HOST = '127.0.0.1';
export const AUTH_EMULATOR_PORT = 9099;
export const FIRESTORE_EMULATOR_PORT = 8080;

export function usesEmulators(
  env: { NODE_ENV?: string; flag?: string; projectId?: string } = {
    NODE_ENV: process.env.NODE_ENV,
    flag: process.env.NEXT_PUBLIC_FIREBASE_EMULATORS,
    projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
  },
): boolean {
  return env.NODE_ENV !== 'production' && env.flag === '1' && (env.projectId ?? '').startsWith('demo-');
}

/** The browser's extra connect-src origins while it talks to the emulators. */
export function emulatorOrigins(): string[] {
  return [
    `http://${EMULATOR_HOST}:${AUTH_EMULATOR_PORT}`,
    `http://${EMULATOR_HOST}:${FIRESTORE_EMULATOR_PORT}`,
    `ws://${EMULATOR_HOST}:${FIRESTORE_EMULATOR_PORT}`,
  ];
}
