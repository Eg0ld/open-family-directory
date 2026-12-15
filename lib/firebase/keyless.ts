/**
 * Signing in to Firebase from Vercel with no stored key.
 *
 * Vercel gives each request a short-lived identity token. A workload identity
 * pool in the Firebase project trusts that token for one Vercel project and
 * exchanges it for an hour's access as the project's service account.
 *
 *   GCP_WORKLOAD_PROVIDER  projects/<number>/locations/global/workloadIdentityPools/<pool>/providers/<provider>
 *   GCP_SERVICE_ACCOUNT    the service account to act as
 *
 * Both are names, not secrets. With both set on Vercel,
 * FIREBASE_ADMIN_PRIVATE_KEY is not read even when it is there, so a
 * deployment that works this way shows the key can be deleted.
 * docs/keyless.md sets it up.
 */
import { GoogleAuth } from 'google-auth-library';
import { applicationDefault, type Credential } from 'firebase-admin/app';
import type { Firestore } from 'firebase-admin/firestore';

export interface Keyless {
  provider: string;
  serviceAccount: string;
}

const PROVIDER = /^projects\/\d+\/locations\/global\/workloadIdentityPools\/[a-z0-9-]+\/providers\/[a-z0-9-]+$/;
const SERVICE_ACCOUNT = /^[a-z0-9-]+@[a-z0-9.-]+\.gserviceaccount\.com$/;

/** What firebase-admin itself asks for with a key. */
const SCOPES = [
  'https://www.googleapis.com/auth/cloud-platform',
  'https://www.googleapis.com/auth/firebase.database',
  'https://www.googleapis.com/auth/firebase.messaging',
  'https://www.googleapis.com/auth/identitytoolkit',
  'https://www.googleapis.com/auth/userinfo.email',
];

/** The settings when they are there, null when they are not; throws on half a pair or a wrong shape. */
export function keylessFromEnv(env: Record<string, string | undefined>): Keyless | null {
  const provider = env.GCP_WORKLOAD_PROVIDER?.trim();
  const serviceAccount = env.GCP_SERVICE_ACCOUNT?.trim();
  // Only Vercel issues the token: anywhere else the key is the way in.
  if (env.VERCEL !== '1' || (!provider && !serviceAccount)) return null;
  if (!provider || !PROVIDER.test(provider)) {
    throw new Error('GCP_WORKLOAD_PROVIDER must look like projects/<number>/locations/global/workloadIdentityPools/<pool>/providers/<provider>');
  }
  if (!serviceAccount || !SERVICE_ACCOUNT.test(serviceAccount)) {
    throw new Error('GCP_SERVICE_ACCOUNT must be a service account address, ending in .gserviceaccount.com');
  }
  return { provider, serviceAccount };
}

/** Where the identity token comes from; a test passes its own. */
export type TokenSource = () => Promise<string>;
const vercelToken: TokenSource = async () => (await import('@vercel/oidc')).getVercelOidcToken();

/** What a Google library signs in with: who to become, and where to get the token from. */
export function externalAccount({ provider, serviceAccount }: Keyless, token: TokenSource = vercelToken) {
  return {
    type: 'external_account' as const,
    audience: `//iam.googleapis.com/${provider}`,
    subject_token_type: 'urn:ietf:params:oauth:token-type:jwt',
    token_url: 'https://sts.googleapis.com/v1/token',
    service_account_impersonation_url: `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${serviceAccount}:generateAccessToken`,
    subject_token_supplier: { getSubjectToken: token },
  };
}

/**
 * firebase-admin's credential, signing in this way. The library takes a key or
 * the machine's own login and nothing else, so this is its own-login credential
 * with the sign-in replaced (tests/unit/keyless.test.ts fails if a new version
 * moves it).
 */
export function keylessCredential(keyless: Keyless, projectId: string, token?: TokenSource): Credential {
  const credential = applicationDefault();
  (credential as unknown as { googleAuth: GoogleAuth }).googleAuth = new GoogleAuth({
    credentials: externalAccount(keyless, token),
    scopes: SCOPES,
    projectId,
  });
  return credential;
}

/** Gives Firestore the same sign-in. Once, before it is used: it has a client of its own. */
export function signInFirestore(db: Firestore, keyless: Keyless, token?: TokenSource): void {
  db.settings({ credentials: externalAccount(keyless, token) as object });
}
