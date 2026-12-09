'use client';

import { useAuth } from '@/components/auth/AuthContext';
import LoginForm from '@/components/auth/LoginForm';
import Dashboard from '@/components/ui/Dashboard';

export default function Home() {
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

  return <Dashboard />;
}
