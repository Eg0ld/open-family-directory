'use client';

import { useAuth } from '@/components/auth/AuthContext';
import LoginForm from '@/components/auth/LoginForm';
import Dashboard from '@/components/ui/Dashboard';

/**
 * The frame around every screen (app/(directory)/layout.tsx): the loading
 * screen, then the sign-in form or the directory. This was app/page.tsx
 * when the directory had one address.
 *
 * Signed out, every address shows the sign-in form in place, and the screen
 * that address names is not mounted at all, so none of its data is fetched.
 * Signing in does not navigate: the address the person opened is still the
 * address, so once they are in they see the screen it names (lib/screens.ts).
 */
export default function AppShell({ children }: { children: React.ReactNode }) {
  const { currentUser, loading } = useAuth();

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center heritage-pattern">
        <div className="text-center">
          <div className="inline-block animate-spin rounded-full h-16 w-16 border-t-4 border-b-4 border-primary mb-4"></div>
          <p className="text-xl font-display text-text">Loading...</p>
        </div>
      </div>
    );
  }

  if (!currentUser) {
    return <LoginForm />;
  }

  return <Dashboard>{children}</Dashboard>;
}
