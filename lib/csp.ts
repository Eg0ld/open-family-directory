/**
 * The Content-Security-Policy, in one place. proxy.ts is the only caller and
 * sets it on every response it handles; nothing else in the app sends one.
 *
 * PAGES get a nonce-based policy. proxy.ts makes a fresh nonce per request,
 * puts it in this header on the REQUEST as well as the response, and Next.js
 * reads it from there and stamps it on every script it renders
 * (node_modules/next/dist/docs/01-app/02-guides/content-security-policy.md).
 * That only works for pages rendered per request, which is why
 * app/layout.tsx awaits connection().
 *
 *  - script-src has no 'unsafe-inline': an injected <script> or inline
 *    handler has no nonce and does not run.
 *  - 'strict-dynamic' lets a script that carries the nonce load others. That
 *    is how Next loads its chunks, and how Firebase's Google sign-in loads
 *    https://apis.google.com/js/api.js. Browsers that understand it ignore
 *    'self' and the host; those are there for the few that do not.
 *  - frame-src names the ONE host Google sign-in frames: the project's
 *    authDomain (NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN). signInWithPopup talks to
 *    the popup through a hidden https://<authDomain>/__/auth/iframe, so that
 *    host has to be allowed, and nobody else's. It used to be
 *    https://*.firebaseapp.com: any Firebase project's sign-in pages, anyone
 *    can make one. 'self' is gone too: no page frames the app, and every
 *    response refuses to be framed (frame-ancestors 'none', X-Frame-Options).
 *  - style-src KEEPS 'unsafe-inline'. React writes style="" attributes into
 *    server-rendered HTML and a nonce cannot cover an attribute, so a nonce
 *    here would break styling for no gain worth the risk. (A nonce in
 *    style-src would also switch 'unsafe-inline' off, so none is given.)
 *
 * API responses are JSON, a PDF or an event stream: nothing in them should
 * ever load or run anything, so they get a policy that allows nothing.
 *
 * Pure, so tests/unit can run it.
 */

export interface CspOptions {
  nonce: string;
  /** `next dev` needs eval: React rebuilds server error stacks with it. */
  dev?: boolean;
  /**
   * The Firebase authDomain the browser bundle was built with
   * (NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN), a bare hostname. Anything else is
   * left out of the policy: see authFrameSource.
   */
  authDomain?: string;
  /** Extra connect-src origins: the local emulators in development (lib/firebase/emulators.ts). */
  emulators?: string[];
}

/** Base64 or base64url only: anything else could break out of the header. */
const NONCE_SHAPE = /^[A-Za-z0-9+/_-]{16,}={0,2}$/;

/** Dot-separated DNS labels, nothing else: no scheme, port, path, wildcard, quote, space or ';'. */
const HOSTNAME_SHAPE = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

/**
 * `https://<authDomain>` for frame-src, or null when the value is missing or
 * is not a bare hostname. Surrounding whitespace is trimmed (an env value
 * pasted with a newline) and case is folded. Null leaves the host OUT rather
 * than throwing: a throw here would answer 500 on every page, and a missing
 * host costs only Google sign-in.
 */
export function authFrameSource(authDomain: string | undefined): string | null {
  if (typeof authDomain !== 'string') return null;
  const host = authDomain.trim().toLowerCase();
  return HOSTNAME_SHAPE.test(host) ? `https://${host}` : null;
}

export function pageCsp({ nonce, dev = false, authDomain, emulators = [] }: CspOptions): string {
  if (!NONCE_SHAPE.test(nonce)) throw new Error('CSP nonce has an unexpected shape');
  const authFrame = authFrameSource(authDomain);
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ''} https://apis.google.com`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    // googleusercontent: Google profile photos. firebasestorage / googleapis:
    // member photos. tile.openstreetmap.org: family map tiles.
    "img-src 'self' data: blob: https://*.googleusercontent.com https://*.googleapis.com https://tile.openstreetmap.org",
    // Firebase Auth and Firestore from the browser.
    `connect-src 'self' https://*.googleapis.com https://*.google.com https://*.firebaseio.com wss://*.firebaseio.com https://*.firebase.google.com${emulators.length ? ` ${emulators.join(' ')}` : ''}`,
    // The Google sign-in popup talks to the page through a hidden frame on
    // the project's own authDomain, and that host only.
    `frame-src ${authFrame ? `${authFrame} ` : ''}https://accounts.google.com`,
    "frame-ancestors 'none'",
    "form-action 'self'",
    "base-uri 'self'",
    "object-src 'none'",
  ].join('; ');
}

export const API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

/** 18 random bytes as base64 (24 characters, no padding). */
export function makeNonce(randomBytes: (bytes: Uint8Array) => Uint8Array = (b) => crypto.getRandomValues(b)): string {
  const bytes = randomBytes(new Uint8Array(18));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
