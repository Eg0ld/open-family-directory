'use client';

import { useState } from 'react';
import { useAuth } from './AuthContext';
import { familyConfig, isEnabled } from '@/family.config';
import { MIN_PASSWORD_LENGTH } from '@/lib/auth/password';
import { PASSWORD_RESET_SENT_MESSAGE } from '@/lib/auth/password-reset-reply';

type AuthMode = 'signin' | 'signup' | 'forgot-password';

export default function LoginForm() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [localError, setLocalError] = useState('');
  const [loading, setLoading] = useState(false);
  const [mode, setMode] = useState<AuthMode>('signin');
  const [resetMessage, setResetMessage] = useState('');

  const {
    signInWithGoogle,
    signInWithEmail,
    signUpWithEmail,
    resetPassword,
    authError,
    clearAuthError
  } = useAuth();

  // Clear errors when switching modes. This happens here rather than in an
  // effect on [mode, clearAuthError]: clearAuthError is a new function on
  // every AuthProvider render, so such an effect also ran whenever a failed
  // sign-in set authError, and wiped the message it was meant to show. It
  // also ran on mount, which would clear the message for a session that was
  // just signed out on page load.
  function switchMode(next: AuthMode) {
    setMode(next);
    setLocalError('');
    clearAuthError();
  }

  // Combine local and context errors
  const displayError = localError || authError;

  async function handleGoogleSignIn() {
    setLocalError('');
    setLoading(true);

    try {
      const result = await signInWithGoogle();
      if (!result.success) {
        setLocalError(result.error || 'Failed to sign in with Google');
      }
    } catch (err) {
      setLocalError('Failed to sign in with Google');
      console.error(err);
    } finally {
      setLoading(false);
    }
  }

  async function handleEmailSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLocalError('');
    setLoading(true);

    try {
      if (mode === 'signup') {
        // Validate passwords match
        if (password !== confirmPassword) {
          setLocalError('Passwords do not match');
          setLoading(false);
          return;
        }

        // Validate password strength
        if (password.length < MIN_PASSWORD_LENGTH) {
          setLocalError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters`);
          setLoading(false);
          return;
        }

        const result = await signUpWithEmail(email, password);
        if (!result.success) {
          setLocalError(result.error || 'Failed to create account');
        }
      } else {
        const result = await signInWithEmail(email, password);
        if (!result.success) {
          setLocalError(result.error || 'Failed to sign in');
        }
      }
    } catch (err) {
      setLocalError('An unexpected error occurred');
      console.error(err);
    } finally {
      setLoading(false);
    }
  }

  async function handlePasswordReset(e: React.FormEvent) {
    e.preventDefault();
    setLocalError('');
    setResetMessage('');
    setLoading(true);

    try {
      await resetPassword(email);
      setResetMessage(PASSWORD_RESET_SENT_MESSAGE);
      setTimeout(() => switchMode('signin'), 3000);
    } catch (err: unknown) {
      setLocalError((err instanceof Error && err.message) || 'Failed to send password reset email');
      console.error(err);
    } finally {
      setLoading(false);
    }
  }

  // Forgot Password View
  if (mode === 'forgot-password') {
    return (
      <div className="min-h-screen flex items-center justify-center heritage-pattern">
        <div className="card max-w-md w-full">
          <h2 className="text-3xl font-display text-center mb-6">Reset Password</h2>

          {displayError && (
            <div className="mb-4 p-3 bg-red-100 border border-red-400 text-red-700 rounded">
              {displayError}
            </div>
          )}
          {resetMessage && (
            <div className="mb-4 p-3 bg-green-100 border border-green-400 text-green-700 rounded">
              {resetMessage}
            </div>
          )}

          <form onSubmit={handlePasswordReset} className="space-y-4">
            <div>
              <label htmlFor="reset-email" className="block text-sm font-ui font-semibold mb-2">
                Email Address
              </label>
              <input
                id="reset-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="input"
                placeholder="your.email@example.com"
                required
              />
            </div>
            <button type="submit" disabled={loading} className="btn-primary w-full">
              {loading ? 'Sending...' : 'Send Reset Link'}
            </button>
            <button
              type="button"
              onClick={() => switchMode('signin')}
              className="btn-outline w-full"
            >
              Back to Sign In
            </button>
          </form>
        </div>
      </div>
    );
  }

  // Main Login/Signup View
  return (
    <div className="min-h-screen flex items-center justify-center heritage-pattern">
      <div className="card max-w-md w-full">
        <div className="text-center mb-8">
          <h1 className="text-4xl font-display mb-2">{familyConfig.siteName}</h1>
          <p className="text-lg text-accent">Welcome to our heritage</p>
        </div>

        {displayError && (
          <div className="mb-4 p-3 bg-red-100 border border-red-400 text-red-700 rounded text-sm">
            {displayError}
          </div>
        )}

        {/* Google Sign-In Button, and the divider under it (family.config.ts googleAuth) */}
        {isEnabled('googleAuth') && (
          <>
        <button
          type="button"
          onClick={handleGoogleSignIn}
          disabled={loading}
          className="w-full flex items-center justify-center gap-3 px-4 py-3 border border-gray-300 rounded-lg bg-white hover:bg-gray-50 transition-colors mb-6 disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <svg className="w-5 h-5" viewBox="0 0 24 24">
            <path
              fill="#4285F4"
              d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
            />
            <path
              fill="#34A853"
              d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
            />
            <path
              fill="#FBBC05"
              d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
            />
            <path
              fill="#EA4335"
              d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
            />
          </svg>
          <span className="font-medium text-gray-700">
            {loading ? 'Signing in...' : 'Continue with Google'}
          </span>
        </button>

        {/* Divider */}
        <div className="relative mb-6">
          <div className="absolute inset-0 flex items-center">
            <div className="w-full border-t border-gray-300"></div>
          </div>
          <div className="relative flex justify-center text-sm">
            <span className="px-2 bg-white text-gray-500">or</span>
          </div>
        </div>
          </>
        )}

        {/* Email/Password Form */}
        <form onSubmit={handleEmailSubmit} className="space-y-4">
          <div>
            <label htmlFor="email" className="block text-sm font-ui font-semibold mb-2">
              Email Address
            </label>
            <input
              id="email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="input"
              placeholder="your.email@example.com"
              required
            />
          </div>

          <div>
            <label htmlFor="password" className="block text-sm font-ui font-semibold mb-2">
              Password
            </label>
            <input
              id="password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="input"
              placeholder="••••••••"
              required
              minLength={mode === 'signup' ? MIN_PASSWORD_LENGTH : undefined}
            />
          </div>

          {mode === 'signup' && (
            <div>
              <label htmlFor="confirmPassword" className="block text-sm font-ui font-semibold mb-2">
                Confirm Password
              </label>
              <input
                id="confirmPassword"
                type="password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="input"
                placeholder="••••••••"
                required
                minLength={MIN_PASSWORD_LENGTH}
              />
            </div>
          )}

          <button type="submit" disabled={loading} className="btn-primary w-full">
            {loading
              ? (mode === 'signup' ? 'Creating Account...' : 'Signing in...')
              : (mode === 'signup' ? 'Create Account' : 'Sign In')}
          </button>
        </form>

        {/* Mode Toggle & Forgot Password */}
        <div className="mt-6 space-y-2 text-center">
          {mode === 'signin' ? (
            <>
              <button
                type="button"
                onClick={() => switchMode('forgot-password')}
                className="text-sm text-primary hover:underline block w-full"
              >
                Forgot your password?
              </button>
              <p className="text-sm text-gray-600">
                Don&apos;t have an account?{' '}
                <button
                  type="button"
                  onClick={() => switchMode('signup')}
                  className="text-primary hover:underline font-semibold inline-block py-2"
                >
                  Sign up
                </button>
              </p>
            </>
          ) : (
            <p className="text-sm text-gray-600">
              Already have an account?{' '}
              <button
                type="button"
                onClick={() => switchMode('signin')}
                className="text-primary hover:underline font-semibold inline-block py-2"
              >
                Sign in
              </button>
            </p>
          )}
        </div>

        {/* Access Notice */}
        <div className="mt-6 p-3 bg-blue-50 border border-blue-200 rounded-lg">
          <p className="text-xs text-blue-700 text-center">
            Access is restricted to authorized family members only.
            Contact an administrator if you need access.
          </p>
        </div>
      </div>
    </div>
  );
}
