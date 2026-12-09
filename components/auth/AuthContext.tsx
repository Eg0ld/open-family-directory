'use client';

import { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react';
import {
  signInWithEmailAndPassword,
  signInWithPopup,
  createUserWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  sendPasswordResetEmail,
  GoogleAuthProvider,
  User as FirebaseUser,
} from 'firebase/auth';
import { auth } from '@/lib/firebase/config';
import type { User } from '@/types';

interface AuthContextType {
  currentUser: FirebaseUser | null;
  userData: User | null;
  loading: boolean;
  isAdmin: boolean;
  isActualAdmin: boolean; // True admin status (ignores preview mode)
  viewAsUser: boolean; // Preview mode for admins
  authError: string | null;
  idleWarning: boolean;
  signInWithGoogle: () => Promise<{ success: boolean; error?: string }>;
  signInWithEmail: (email: string, password: string) => Promise<{ success: boolean; error?: string }>;
  signUpWithEmail: (email: string, password: string) => Promise<{ success: boolean; error?: string }>;
  logout: () => Promise<void>;
  resetPassword: (email: string) => Promise<void>;
  checkWhitelist: (email: string) => Promise<{ allowed: boolean; message?: string }>;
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
  signInWithGoogle: async () => ({ success: false }),
  signInWithEmail: async () => ({ success: false }),
  signUpWithEmail: async () => ({ success: false }),
  logout: async () => {},
  resetPassword: async () => {},
  checkWhitelist: async () => ({ allowed: false }),
  clearAuthError: () => {},
  toggleViewAsUser: () => {},
});

export function useAuth() {
  return useContext(AuthContext);
}

// Cookie name for middleware auth check
const AUTH_COOKIE_NAME = 'firebase-auth-token';

function setAuthCookie(token: string | null) {
  if (typeof window === 'undefined') return;

  if (token) {
    const secure = window.location.protocol === 'https:' ? '; Secure' : '';
    const sameSite = '; SameSite=Lax';
    // 1 hour max-age aligned with Firebase token expiry (client will refresh if still active)
    document.cookie = `${AUTH_COOKIE_NAME}=${token}; path=/; max-age=${60 * 60}${secure}${sameSite}`;
  } else {
    document.cookie = `${AUTH_COOKIE_NAME}=; path=/; max-age=0`;
  }
}

async function fetchCsrfToken(idToken: string): Promise<void> {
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
  } catch (error) {
    console.error('Failed to fetch CSRF token:', error);
  }
}

async function checkEmailWhitelist(email: string): Promise<{ allowed: boolean; message?: string; user?: any }> {
  try {
    const response = await fetch('/api/auth/check-whitelist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    return await response.json();
  } catch (error) {
    console.error('Whitelist check failed:', error);
    return { allowed: false, message: 'Unable to verify authorization. Please try again.' };
  }
}

async function linkAccountToWhitelist(idToken: string): Promise<{ success: boolean; user?: User; error?: string }> {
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
      return { success: false, error: data.error };
    }
    return { success: true, user: data.user };
  } catch (error) {
    console.error('Account linking failed:', error);
    return { success: false, error: 'Failed to link account' };
  }
}

const IDLE_TIMEOUT = 30 * 60 * 1000;
const WARNING_BEFORE_LOGOUT = 60 * 1000;

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [currentUser, setCurrentUser] = useState<FirebaseUser | null>(null);
  const [userData, setUserData] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [idleWarning, setIdleWarning] = useState(false);
  const [viewAsUser, setViewAsUser] = useState(false);

  const idleTimerRef = useRef<NodeJS.Timeout | null>(null);
  const warningTimerRef = useRef<NodeJS.Timeout | null>(null);

  async function loadUserData(user: FirebaseUser) {
    try {
      // Send the user's ID token so check-whitelist returns the full profile
      // record. It only does so for the email the verified token belongs to;
      // unauthenticated callers receive just an allowed flag.
      const idToken = await user.getIdToken();
      const usersRef = await fetch('/api/auth/check-whitelist', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${idToken}`,
        },
        body: JSON.stringify({ email: user.email }),
      });
      const result = await usersRef.json();

      // check-whitelist returns the full user record so we don't need a
      // direct client Firestore read — that would target the default
      // database, not the tenant database, in managed mode.
      if (result.allowed && result.user) {
        setUserData(result.user as User);
        return;
      }

      setUserData(null);
    } catch (error) {
      console.error('Error loading user data:', error);
      setUserData(null);
    }
  }

  const resetIdleTimer = useCallback(() => {
    if (!currentUser) return;

    if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
    if (warningTimerRef.current) clearTimeout(warningTimerRef.current);

    setIdleWarning(false);

    warningTimerRef.current = setTimeout(() => {
      setIdleWarning(true);
    }, IDLE_TIMEOUT - WARNING_BEFORE_LOGOUT);

    idleTimerRef.current = setTimeout(async () => {
      await signOut(auth);
      setUserData(null);
      setIdleWarning(false);
    }, IDLE_TIMEOUT);
  }, [currentUser]);

  useEffect(() => {
    if (!currentUser) return;

    const activityEvents = ['mousedown', 'mousemove', 'keydown', 'scroll', 'touchstart', 'click'];

    let lastReset = Date.now();
    const throttledReset = () => {
      const now = Date.now();
      if (now - lastReset > 1000) {
        lastReset = now;
        resetIdleTimer();
      }
    };

    activityEvents.forEach(event => {
      window.addEventListener(event, throttledReset, { passive: true });
    });

    resetIdleTimer();

    return () => {
      activityEvents.forEach(event => {
        window.removeEventListener(event, throttledReset);
      });
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
      if (warningTimerRef.current) clearTimeout(warningTimerRef.current);
    };
  }, [currentUser, resetIdleTimer]);

  const signingInRef = useRef(false);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      if (signingInRef.current) {
        return;
      }

      setCurrentUser(user);

      if (user) {
        const token = await user.getIdToken();
        setAuthCookie(token ? 'authenticated' : null);
        await fetchCsrfToken(token);
        await loadUserData(user);
      } else {
        setAuthCookie(null);
        setUserData(null);
        setIdleWarning(false);
      }

      setLoading(false);
    });

    return unsubscribe;
  }, []);

  async function checkWhitelist(email: string): Promise<{ allowed: boolean; message?: string }> {
    return checkEmailWhitelist(email);
  }

  async function processGoogleSignIn(user: FirebaseUser): Promise<{ success: boolean; error?: string }> {
    if (!user.email) {
      await signOut(auth);
      const error = 'No email associated with this Google account';
      setAuthError(error);
      return { success: false, error };
    }

    const whitelistResult = await checkEmailWhitelist(user.email);
    if (!whitelistResult.allowed) {
      await signOut(auth);
      const error = whitelistResult.message || 'Email not authorized';
      setAuthError(error);
      return { success: false, error };
    }

    const idToken = await user.getIdToken();
    const linkResult = await linkAccountToWhitelist(idToken);
    if (!linkResult.success) {
      await signOut(auth);
      const error = linkResult.error || 'Failed to link account';
      setAuthError(error);
      return { success: false, error };
    }

    setAuthCookie('authenticated');
    await fetchCsrfToken(idToken);
    setCurrentUser(user);
    await loadUserData(user);
    return { success: true };
  }

  async function signInWithGoogle(): Promise<{ success: boolean; error?: string }> {
    setAuthError(null);
    signingInRef.current = true;
    const provider = new GoogleAuthProvider();

    try {
      const result = await signInWithPopup(auth, provider);
      const processResult = await processGoogleSignIn(result.user);
      signingInRef.current = false;
      return processResult;
    } catch (error: any) {
      signingInRef.current = false;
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
    try {
      const whitelistResult = await checkEmailWhitelist(email);
      if (!whitelistResult.allowed) {
        signingInRef.current = false;
        const error = whitelistResult.message || 'Email not authorized';
        setAuthError(error);
        return { success: false, error };
      }

      const result = await signInWithEmailAndPassword(auth, email, password);

      const idToken = await result.user.getIdToken();
      await linkAccountToWhitelist(idToken);

      setAuthCookie('authenticated');
      await fetchCsrfToken(idToken);
      setCurrentUser(result.user);
      await loadUserData(result.user);
      signingInRef.current = false;
      return { success: true };
    } catch (error: any) {
      signingInRef.current = false;
      console.error('Email sign-in error:', error);
      let errorMessage = 'Failed to sign in';

      switch (error.code) {
        case 'auth/user-not-found':
          errorMessage = 'No account found with this email. Please sign up first.';
          break;
        case 'auth/wrong-password':
        case 'auth/invalid-credential':
          errorMessage = 'Incorrect password';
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
    try {
      const whitelistResult = await checkEmailWhitelist(email);
      if (!whitelistResult.allowed) {
        signingInRef.current = false;
        const error = whitelistResult.message || 'Email not authorized';
        setAuthError(error);
        return { success: false, error };
      }

      const result = await createUserWithEmailAndPassword(auth, email, password);

      const idToken = await result.user.getIdToken();
      const linkResult = await linkAccountToWhitelist(idToken);
      if (!linkResult.success) {
        signingInRef.current = false;
        await result.user.delete();
        const error = linkResult.error || 'Failed to create account';
        setAuthError(error);
        return { success: false, error };
      }

      setAuthCookie('authenticated');
      await fetchCsrfToken(idToken);
      setCurrentUser(result.user);
      await loadUserData(result.user);
      signingInRef.current = false;
      return { success: true };
    } catch (error: any) {
      signingInRef.current = false;
      console.error('Email sign-up error:', error);
      let errorMessage = 'Failed to create account';

      switch (error.code) {
        case 'auth/email-already-in-use':
          errorMessage = 'An account already exists with this email. Try signing in instead.';
          break;
        case 'auth/weak-password':
          errorMessage = 'Password must be at least 6 characters';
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
    setAuthError(null);
    setAuthCookie(null);
    await signOut(auth);
    setUserData(null);
  }

  async function resetPassword(email: string) {
    setAuthError(null);
    try {
      await sendPasswordResetEmail(auth, email);
    } catch (error: any) {
      const errorMessage = error.message || 'Failed to send password reset email';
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
    idleWarning,
    signInWithGoogle,
    signInWithEmail,
    signUpWithEmail,
    logout,
    resetPassword,
    checkWhitelist,
    clearAuthError,
    toggleViewAsUser,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
