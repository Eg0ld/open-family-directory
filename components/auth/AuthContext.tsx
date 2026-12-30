'use client';

import { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react';
import {
  signInWithEmailAndPassword,
  signInWithPopup,
  createUserWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  sendPasswordResetEmail,
  sendEmailVerification,
  GoogleAuthProvider,
  User as FirebaseUser,
} from 'firebase/auth';
import { doc, getDoc } from 'firebase/firestore';
import { auth, db } from '@/lib/firebase/config';
import {
  classifyWhitelistReply,
  linkFailureMessage,
  linkFailureOutcome,
  sessionRefusalMessage,
  signedOutMessage,
  verifyEmailMessage,
  type WhitelistAnswer,
} from '@/lib/auth-messages';
import { SESSION_EXPIRED_EVENT, isSessionExpiredResponse } from '@/lib/api-client';
import { resetReplyAction } from '@/lib/auth/password-reset-reply';
import { SESSION_POLICY, clientSessionState, heartbeatDue, type SessionEndReason } from '@/lib/auth/session-policy';
import {
  SESSION_STORAGE_KEYS,
  browserStorage,
  createSessionClock,
  parseEndSignal,
  type SessionClock,
  type SessionEndSignal,
} from '@/lib/auth/session-storage';
import type { User } from '@/types';
import { MIN_PASSWORD_LENGTH } from '@/lib/auth/password';

export interface SessionWarning {
  /** 'idle' can be extended by activity; 'absolute' cannot. */
  reason: SessionEndReason;
  secondsLeft: number;
}

interface AuthContextType {
  currentUser: FirebaseUser | null;
  userData: User | null;
  loading: boolean;
  isAdmin: boolean;
  isActualAdmin: boolean; // True admin status (ignores preview mode)
  viewAsUser: boolean; // Preview mode for admins
  authError: string | null;
  /** True while the "about to be signed out" warning is showing. */
  idleWarning: boolean;
  /** The warning's details, or null: which limit, and the seconds left. */
  sessionWarning: SessionWarning | null;
  /** The warning's "Stay signed in" button (idle limit only). */
  staySignedIn: () => void;
  signInWithGoogle: () => Promise<{ success: boolean; error?: string }>;
  signInWithEmail: (email: string, password: string) => Promise<{ success: boolean; error?: string }>;
  signUpWithEmail: (email: string, password: string) => Promise<{ success: boolean; error?: string }>;
  logout: () => Promise<void>;
  resetPassword: (email: string) => Promise<void>;
  clearAuthError: () => void;
  toggleViewAsUser: () => void;
}

const AuthContext = createContext<AuthContextType>({
  currentUser: null,
  userData: null,
  loading: true,
  isAdmin: false,
  isActualAdmin: false,
  viewAsUser: false,
  authError: null,
  idleWarning: false,
  sessionWarning: null,
  staySignedIn: () => {},
  signInWithGoogle: async () => ({ success: false }),
  signInWithEmail: async () => ({ success: false }),
  signUpWithEmail: async () => ({ success: false }),
  logout: async () => {},
  resetPassword: async () => {},
  clearAuthError: () => {},
  toggleViewAsUser: () => {},
});

export function useAuth() {
  return useContext(AuthContext);
}

// proxy.ts used to read a `firebase-auth-token` cookie. It never held a
// token (only the word "authenticated") and nothing reads it any more, so
// it is no longer set; this removes one left by an earlier version.
function clearLegacyAuthCookie() {
  if (typeof window === 'undefined') return;
  document.cookie = 'firebase-auth-token=; path=/; max-age=0';
}

// The csrf-token cookie is readable by script (double-submit), so sign-out
// can and does remove it.
function clearCsrfCookie() {
  if (typeof window === 'undefined') return;
  document.cookie = 'csrf-token=; path=/; max-age=0';
}

// The timing record every tab shares (lib/auth/session-storage.ts). Created
// on first use, in the browser only.
let sharedSessionClock: SessionClock | null = null;
function sessionClock(): SessionClock {
  if (!sharedSessionClock) sharedSessionClock = createSessionClock(browserStorage());
  return sharedSessionClock;
}

interface CsrfResult {
  // The HTTP status, or undefined if the request failed. /api/csrf is behind
  // verifyAuth, so a 401/403 also means the server did not accept this
  // account as a family member (see sessionRefusalMessage)...
  status: number | undefined;
  // ...unless it is the server saying this session is over (idle too long,
  // past the absolute limit, signed out): then the person just signs in again.
  sessionExpired: boolean;
}

async function fetchCsrfToken(idToken: string): Promise<CsrfResult> {
  try {
    const response = await fetch('/api/csrf', {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${idToken}`
      }
    });
    if (!response.ok) {
      console.warn('Failed to fetch CSRF token:', response.status);
    }
    return { status: response.status, sessionExpired: await isSessionExpiredResponse(response) };
  } catch (error) {
    console.error('Failed to fetch CSRF token:', error);
    return { status: undefined, sessionExpired: false };
  }
}

// Fields /api/auth/check-whitelist returns for the caller's own record.
interface WhitelistUser {
  id: string;
  firstName?: string;
  lastName?: string;
  role?: string;
  hasAccount?: boolean;
}

// Pull the Firebase error code/message out of a caught value.
function errorInfo(error: unknown): { code?: string; message?: string } {
  return (error ?? {}) as { code?: string; message?: string };
}

async function linkAccountToWhitelist(idToken: string): Promise<{ success: boolean; user?: User; error?: string; status?: number }> {
  try {
    const response = await fetch('/api/auth/link-account', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${idToken}`,
      },
    });
    const data = await response.json();
    if (!response.ok) {
      return { success: false, error: data.error, status: response.status };
    }
    return { success: true, user: data.user };
  } catch (error) {
    console.error('Account linking failed:', error);
    return { success: false, error: 'Failed to link account' };
  }
}

// link-account only binds a member record to a verified email (anyone can
// create a password account for any address). Email/password accounts start
// unverified, and so, now and then, does a Google account (Google does not
// vouch for every address it signs in). Mail the owner a verification link;
// they sign in again once they have clicked it, and the same account then
// carries email_verified. A failed send (e.g. Firebase throttling repeat
// sends) is not fatal: the next sign-in attempt sends another.
async function trySendVerification(user: FirebaseUser): Promise<void> {
  try {
    await sendEmailVerification(user);
  } catch (error) {
    console.warn('Could not send verification email:', errorInfo(error).code);
  }
}

async function sendVerificationAndSignOut(user: FirebaseUser): Promise<void> {
  await trySendVerification(user);
  await signOut(auth);
}

// Best effort, and never for long: signing out must not hang on the network.
const SIGN_OUT_CALL_TIMEOUT_MS = 4000;

// Mark this sign-in ended on the server (DELETE /api/auth/session), so its
// tokens are refused from now on. Firebase's own signOut only forgets the
// login in this browser; it does not invalidate anything.
async function recordSignOut(user: FirebaseUser, everywhere: boolean): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SIGN_OUT_CALL_TIMEOUT_MS);
  try {
    const idToken = await Promise.race([
      user.getIdToken(),
      new Promise<null>(resolve => setTimeout(() => resolve(null), SIGN_OUT_CALL_TIMEOUT_MS)),
    ]);
    if (!idToken) return;
    // The Sign out button also revokes the account's refresh tokens (every
    // device); a time-out ends this session only.
    await fetch(everywhere ? '/api/auth/session?everywhere=1' : '/api/auth/session', {
      method: 'DELETE',
      headers: { 'Authorization': `Bearer ${idToken}` },
      keepalive: true,
      signal: controller.signal,
    });
  } catch (error) {
    console.warn('Could not record the sign-out on the server:', errorInfo(error).code ?? 'request failed');
  } finally {
    clearTimeout(timer);
  }
}

const ACTIVITY_EVENTS = ['mousedown', 'mousemove', 'keydown', 'scroll', 'touchstart', 'click'] as const;

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [currentUser, setCurrentUser] = useState<FirebaseUser | null>(null);
  const [userData, setUserData] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [sessionWarning, setSessionWarning] = useState<SessionWarning | null>(null);
  const [viewAsUser, setViewAsUser] = useState(false);

  // When this tab last told the server the person is active.
  const lastHeartbeatRef = useRef(0);
  // True while endSession runs, so its own sign-out is not handled twice.
  const endingSessionRef = useRef(false);
  // Set when a signed-in account is turned away. The next Google sign-in then
  // shows Google's account chooser. Otherwise Google may silently reuse the
  // same account, and the person could not try a different one.
  const forceAccountChooserRef = useRef(false);

  // Loads the member's profile. Also returns check-whitelist's answer, which
  // is one of the two membership signals.
  async function loadUserData(user: FirebaseUser): Promise<WhitelistAnswer> {
    let answer: WhitelistAnswer = 'unavailable';
    try {
      // check-whitelist needs the ID token and answers only about this
      // account's own record (linked to it, or matching its verified email).
      // The body's email is ignored; it is sent for older servers.
      const idToken = await user.getIdToken();
      const usersRef = await fetch('/api/auth/check-whitelist', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${idToken}`,
        },
        body: JSON.stringify({ email: user.email }),
      });
      const result: { allowed?: boolean; user?: WhitelistUser } = await usersRef.json();
      answer = classifyWhitelistReply(usersRef.ok, result);

      if (answer === 'member' && result.user) {
        const userDoc = await getDoc(doc(db, 'users', result.user.id));
        if (userDoc.exists()) {
          setUserData({
            id: userDoc.id,
            ...userDoc.data(),
          } as User);
          return answer;
        }
      }
    } catch (error) {
      console.error('Error loading user data:', error);
    }
    setUserData(null);
    return answer;
  }

  // Turn away an account that got through Firebase sign-in but may not use
  // the directory. It is fully signed out, with no Firebase session, auth
  // cookie or user data left, and the login screen shows `message`. Any
  // account, including a different one, can then sign in normally.
  async function rejectSignIn(message: string): Promise<{ success: false; error: string }> {
    forceAccountChooserRef.current = true;
    sessionClock().end('user', Date.now());
    clearLegacyAuthCookie();
    clearCsrfCookie();
    await signOut(auth);
    setCurrentUser(null);
    setUserData(null);
    setAuthError(message);
    return { success: false, error: message };
  }

  // End the session everywhere: on the server (so this sign-in's tokens are
  // refused from now on), in this tab, and in every other tab (Firebase
  // carries the sign-out across tabs; the shared record carries the reason).
  // Nothing of the session is left in the browser afterwards.
  //   'user'      the Sign out button
  //   'idle'      the idle limit
  //   'absolute'  the absolute limit
  //   'server'    the server said the session is over (it already knows)
  // `fromOtherTab`: another tab ended it and told us; do not announce again.
  const endSession = useCallback(async (reason: SessionEndSignal, fromOtherTab = false) => {
    if (endingSessionRef.current) return;
    endingSessionRef.current = true;
    const user = auth.currentUser;
    const tellServer = !!user && reason !== 'server' && !fromOtherTab;
    try {
      // First, with nothing awaited: lock this screen and tell the other tabs.
      if (!fromOtherTab) sessionClock().end(reason, Date.now());
      clearLegacyAuthCookie();
      clearCsrfCookie();
      setCurrentUser(null);
      setUserData(null);
      setSessionWarning(null);
      setViewAsUser(false);

      // Then the server, which needs the token, so before Firebase signs out.
      // The sign-in form stays behind the loading screen meanwhile: a new
      // sign-in started now would be undone by the signOut below.
      if (tellServer && user) {
        setLoading(true);
        await recordSignOut(user, reason === 'user');
      }
      await signOut(auth);
      setAuthError(signedOutMessage(reason));
    } finally {
      if (tellServer) setLoading(false);
      endingSessionRef.current = false;
    }
  }, []);

  // Last step of every sign-in. The directory opens only after the server
  // has had a chance to say the account is not a member. If it says so, the
  // account is signed straight back out.
  async function completeSignIn(user: FirebaseUser, idToken: string): Promise<{ success: boolean; error?: string }> {
    // Both limits count from the sign-in. /api/csrf below is the session's
    // first request to the server, which starts its idle clock there too.
    sessionClock().begin(Date.now());
    lastHeartbeatRef.current = Date.now();
    const { status: csrfStatus } = await fetchCsrfToken(idToken);
    const answer = await loadUserData(user);
    const refusal = sessionRefusalMessage(answer, csrfStatus);
    if (refusal) {
      return rejectSignIn(refusal);
    }
    forceAccountChooserRef.current = false;
    setCurrentUser(user);
    return { success: true };
  }

  // The shared record says the session is over. If another tab ended it
  // (its marker is there), end for that tab's reason and do not announce it
  // again; otherwise this tab is the one that noticed the limit.
  const expireSession = useCallback((limit: SessionEndReason | null) => {
    const signal = sessionClock().endSignal();
    return signal ? endSession(signal, true) : endSession(limit ?? 'idle');
  }, [endSession]);

  // Tell the server the person is still here, at most once per heartbeat
  // interval. authFetch-style handling: a "session ended" answer signs out.
  const sendHeartbeat = useCallback(async () => {
    lastHeartbeatRef.current = Date.now();
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) return;
      const response = await fetch('/api/auth/session', {
        headers: { 'Authorization': `Bearer ${idToken}` },
      });
      if (await isSessionExpiredResponse(response)) {
        window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
      }
    } catch {
      // Offline or a failed request: the next activity tries again.
      lastHeartbeatRef.current = 0;
    }
  }, []);

  // Record activity, unless the session has already run out: then sign out
  // instead. That order matters. A laptop woken after hours delivers the
  // wake-up mouse move before any timer, and it must not revive the session.
  const noteActivity = useCallback(() => {
    const now = Date.now();
    const state = clientSessionState(now, sessionClock().read());
    if (state.phase === 'expired') {
      void expireSession(state.reason);
      return;
    }
    sessionClock().markActivity(now);
    if (heartbeatDue(now, lastHeartbeatRef.current)) void sendHeartbeat();
  }, [expireSession, sendHeartbeat]);

  // The warning's "Stay signed in" button. Any activity does the same; the
  // button is there so the way out of the warning is obvious.
  const staySignedIn = useCallback(() => {
    noteActivity();
    setSessionWarning(null);
  }, [noteActivity]);

  // While signed in: watch the shared record against the clock.
  //
  // The check compares timestamps, it does not count timer ticks, so a tab
  // that was asleep or throttled in the background is judged by the real
  // time that passed. And the record is shared, so activity in one tab keeps
  // every tab signed in, and the limit signs every tab out.
  useEffect(() => {
    if (!currentUser) return;

    let lastNoted = 0;
    const onActivity = () => {
      const now = Date.now();
      if (now - lastNoted < SESSION_POLICY.activityWriteThrottleMs) return;
      lastNoted = now;
      noteActivity();
    };

    const evaluate = () => {
      const state = clientSessionState(Date.now(), sessionClock().read());
      if (state.phase === 'expired') {
        void expireSession(state.reason);
      } else if (state.phase === 'warning' && state.reason) {
        setSessionWarning({ reason: state.reason, secondsLeft: Math.ceil(state.msLeft / 1000) });
      } else {
        setSessionWarning(null);
      }
    };

    // Another tab ended the session: show why, and clear this tab at once.
    const onStorage = (event: StorageEvent) => {
      if (event.key !== SESSION_STORAGE_KEYS.end) return;
      const reason = parseEndSignal(event.newValue);
      if (reason) void endSession(reason, true);
    };

    // An API call was refused because the server has ended the session.
    const onServerExpiry = () => void endSession('server');

    ACTIVITY_EVENTS.forEach(event => {
      window.addEventListener(event, onActivity, { passive: true });
    });
    window.addEventListener('focus', evaluate);
    document.addEventListener('visibilitychange', evaluate);
    window.addEventListener('storage', onStorage);
    window.addEventListener(SESSION_EXPIRED_EVENT, onServerExpiry);
    const timer = setInterval(evaluate, 1000);

    return () => {
      ACTIVITY_EVENTS.forEach(event => {
        window.removeEventListener(event, onActivity);
      });
      window.removeEventListener('focus', evaluate);
      document.removeEventListener('visibilitychange', evaluate);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener(SESSION_EXPIRED_EVENT, onServerExpiry);
      clearInterval(timer);
    };
  }, [currentUser, noteActivity, endSession, expireSession]);

  const signingInRef = useRef(false);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      if (signingInRef.current) {
        return;
      }

      // A saved login (a reload, or the browser reopened). Firebase keeps it
      // for ever; the session record decides whether it is still good. If
      // the idle or absolute limit passed while the page was closed, sign
      // out before anything is shown or fetched. This is the check that was
      // missing when a login made months earlier still opened the directory.
      if (user && !endingSessionRef.current) {
        const saved = clientSessionState(Date.now(), sessionClock().read());
        if (saved.phase === 'expired') {
          await expireSession(saved.reason);
          setLoading(false);
          return;
        }
      }

      setCurrentUser(user);

      if (user) {
        // Opening the page is activity.
        sessionClock().markActivity(Date.now());
        lastHeartbeatRef.current = Date.now();
        const token = await user.getIdToken();
        clearLegacyAuthCookie();
        const { status: csrfStatus, sessionExpired } = await fetchCsrfToken(token);
        // The server's own limits said no (it is the authority: this
        // browser's record can be edited, the server's cannot).
        if (sessionExpired) {
          await endSession('server');
          setLoading(false);
          return;
        }
        const answer = await loadUserData(user);
        // A saved session for an account that is not (or no longer) a family
        // member, or not verified and not linked to one. Without this it
        // opened an empty directory ("Welcome, Guest", "No family data
        // available yet"). On page load the loading screen stays up until
        // setLoading below, so that never shows now.
        const refusal = sessionRefusalMessage(answer, csrfStatus);
        if (refusal) {
          await rejectSignIn(refusal);
        }
      } else {
        clearLegacyAuthCookie();
        clearCsrfCookie();
        setUserData(null);
        setSessionWarning(null);
        setViewAsUser(false);
      }

      setLoading(false);
    });

    return unsubscribe;
  }, [endSession, expireSession]);

  // There is no membership check before sign-in any more: check-whitelist
  // answers only a signed-in caller about their own record, so that it cannot
  // be used to test addresses. link-account is the gate; it refuses a
  // non-member (with a verified email) and an unverified email alike.
  async function processGoogleSignIn(user: FirebaseUser): Promise<{ success: boolean; error?: string }> {
    if (!user.email) {
      return rejectSignIn('No email associated with this Google account');
    }

    const idToken = await user.getIdToken();
    const linkResult = await linkAccountToWhitelist(idToken);
    if (!linkResult.success) {
      const outcome = linkFailureOutcome(linkResult.status, user.emailVerified, user.email, 'google');
      // Before this, a Google account whose address Google had not verified
      // was refused with no way forward. The link goes to that address, and
      // the next Google sign-in, as the same Firebase user, is verified.
      if (outcome.sendVerification) await trySendVerification(user);
      return rejectSignIn(outcome.message);
    }

    return completeSignIn(user, idToken);
  }

  async function signInWithGoogle(): Promise<{ success: boolean; error?: string }> {
    setAuthError(null);
    signingInRef.current = true;
    // Written before Firebase signs in, so another open tab that picks the
    // new login up never finds it without a session record.
    sessionClock().begin(Date.now());
    const provider = new GoogleAuthProvider();
    if (forceAccountChooserRef.current) {
      provider.setCustomParameters({ prompt: 'select_account' });
    }

    try {
      const result = await signInWithPopup(auth, provider);
      const processResult = await processGoogleSignIn(result.user);
      signingInRef.current = false;
      return processResult;
    } catch (err: unknown) {
      signingInRef.current = false;
      const error = errorInfo(err);
      console.error('Google sign-in error:', error.code || error.message);

      let errorMessage = 'Failed to sign in with Google';
      if (error.code === 'auth/popup-closed-by-user') {
        errorMessage = 'Sign-in popup was closed. Please try again.';
      } else if (error.code === 'auth/popup-blocked') {
        errorMessage = 'Popup was blocked. Please allow popups and try again.';
      } else if (error.code === 'auth/unauthorized-domain') {
        errorMessage = 'This domain is not authorized for sign-in. Please contact the administrator.';
      } else if (error.message) {
        errorMessage = error.message;
      }

      setAuthError(errorMessage);
      return { success: false, error: errorMessage };
    }
  }

  async function signInWithEmail(email: string, password: string): Promise<{ success: boolean; error?: string }> {
    setAuthError(null);
    signingInRef.current = true;
    // Written before Firebase signs in, so another open tab that picks the
    // new login up never finds it without a session record.
    sessionClock().begin(Date.now());
    try {
      const result = await signInWithEmailAndPassword(auth, email, password);

      const idToken = await result.user.getIdToken();
      const linkResult = await linkAccountToWhitelist(idToken);
      const linkOutcome = linkResult.success
        ? null
        : linkFailureOutcome(linkResult.status, result.user.emailVerified, email, 'password');
      if (linkOutcome?.sendVerification) {
        // Not linked yet and the email is unproven: link-account refused it.
        // (Members already linked to this account are let through unverified.)
        await sendVerificationAndSignOut(result.user);
        signingInRef.current = false;
        const error = linkOutcome.message;
        setAuthError(error);
        return { success: false, error };
      }

      // Linked to another account that still exists: that one is the way in.
      if (linkOutcome && linkResult.status === 409) {
        signingInRef.current = false;
        return rejectSignIn(linkOutcome.message);
      }

      // Other link failures are not fatal here (as before): a member already
      // linked to this account is still accepted by the API routes.
      // completeSignIn turns the account away only if the server confirms
      // it is not a member.
      const outcome = await completeSignIn(result.user, idToken);
      signingInRef.current = false;
      return outcome;
    } catch (err: unknown) {
      signingInRef.current = false;
      const error = errorInfo(err);
      console.error('Email sign-in error:', err);
      let errorMessage = 'Failed to sign in';

      switch (error.code) {
        // One answer whether or not an account exists, so the form does not
        // tell a stranger which addresses have one.
        case 'auth/user-not-found':
        case 'auth/wrong-password':
        case 'auth/invalid-credential':
          errorMessage = 'The email or password is not right. New here? Sign up first.';
          break;
        case 'auth/invalid-email':
          errorMessage = 'Invalid email address';
          break;
        case 'auth/too-many-requests':
          errorMessage = 'Too many failed attempts. Please try again later.';
          break;
        default:
          errorMessage = error.message || 'Failed to sign in';
      }

      setAuthError(errorMessage);
      return { success: false, error: errorMessage };
    }
  }

  async function signUpWithEmail(email: string, password: string): Promise<{ success: boolean; error?: string }> {
    setAuthError(null);
    signingInRef.current = true;
    // Written before Firebase signs in, so another open tab that picks the
    // new login up never finds it without a session record.
    sessionClock().begin(Date.now());
    try {
      // No membership check first: it would tell anyone whether an address is
      // on the list. Everyone who signs up gets a verification link; whether
      // they are a member is answered once they sign in with a verified
      // email, and only about their own address.
      const result = await createUserWithEmailAndPassword(auth, email, password);

      // A brand-new password account is unverified, and link-account would
      // refuse it. Keep the account (so the verification link has something
      // to verify) and have them sign in once they have clicked it.
      if (!result.user.emailVerified) {
        await sendVerificationAndSignOut(result.user);
        signingInRef.current = false;
        const error = verifyEmailMessage(email, 'password');
        setAuthError(error);
        return { success: false, error };
      }

      const idToken = await result.user.getIdToken();
      const linkResult = await linkAccountToWhitelist(idToken);
      if (!linkResult.success) {
        signingInRef.current = false;
        await result.user.delete();
        const error = linkFailureMessage(linkResult.status, result.user.emailVerified);
        setAuthError(error);
        return { success: false, error };
      }

      const outcome = await completeSignIn(result.user, idToken);
      signingInRef.current = false;
      return outcome;
    } catch (err: unknown) {
      signingInRef.current = false;
      const error = errorInfo(err);
      console.error('Email sign-up error:', err);
      let errorMessage = 'Failed to create account';

      switch (error.code) {
        case 'auth/email-already-in-use':
          errorMessage = 'An account already exists with this email. Try signing in instead.';
          break;
        case 'auth/weak-password':
          errorMessage = `Password must be at least ${MIN_PASSWORD_LENGTH} characters`;
          break;
        case 'auth/invalid-email':
          errorMessage = 'Invalid email address';
          break;
        default:
          errorMessage = error.message || 'Failed to create account';
      }

      setAuthError(errorMessage);
      return { success: false, error: errorMessage };
    }
  }

  async function logout() {
    await endSession('user');
  }

  async function resetPassword(email: string) {
    setAuthError(null);
    try {
      // The site sends the email from its own address (lib/auth/password-reset.ts);
      // Firebase's own email only when the site can't send mail itself.
      const response = await fetch('/api/auth/password-reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      const action = resetReplyAction(response.status, await response.json().catch(() => null));
      if (action.kind === 'fallback') await sendPasswordResetEmail(auth, email);
      else if (action.kind === 'error') throw new Error(action.message);
    } catch (error: unknown) {
      const errorMessage = errorInfo(error).message || 'Failed to send password reset email';
      setAuthError(errorMessage);
      throw new Error(errorMessage);
    }
  }

  function clearAuthError() {
    setAuthError(null);
  }

  function toggleViewAsUser() {
    setViewAsUser(prev => !prev);
  }

  const isActualAdmin = userData?.role === 'admin';

  const value = {
    currentUser,
    userData,
    loading,
    isAdmin: isActualAdmin && !viewAsUser, // Effective admin status (respects preview mode)
    isActualAdmin, // True admin status (ignores preview mode)
    viewAsUser,
    authError,
    idleWarning: sessionWarning !== null,
    sessionWarning,
    staySignedIn,
    signInWithGoogle,
    signInWithEmail,
    signUpWithEmail,
    logout,
    resetPassword,
    clearAuthError,
    toggleViewAsUser,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
