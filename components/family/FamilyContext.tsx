'use client';

import { createContext, useContext, useEffect, useState } from 'react';
import { organizeFamilyTree } from '@/lib/firebase/family';
import { authFetch } from '@/lib/api-client';
import { useAuth } from '@/components/auth/AuthContext';
import type { FamilyMember, FamilyTree } from '@/types';

interface FamilyContextType {
  members: FamilyMember[];
  familyTree: FamilyTree[];
  loading: boolean;
  error: string | null;
  refreshData: (forceRefresh?: boolean) => Promise<void>;
}

const FamilyContext = createContext<FamilyContextType>({
  members: [],
  familyTree: [],
  loading: true,
  error: null,
  refreshData: async () => {},
});

export function useFamily() {
  return useContext(FamilyContext);
}

export function FamilyProvider({ children }: { children: React.ReactNode }) {
  const { currentUser } = useAuth();
  const [members, setMembers] = useState<FamilyMember[]>([]);
  const [familyTree, setFamilyTree] = useState<FamilyTree[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  async function loadFamilyData(forceRefresh: boolean = false) {
    // Don't load if not authenticated
    if (!currentUser) {
      // Signed out: drop the directory from memory, so nothing of it is left
      // in the page (or shown for a moment to the next person to sign in).
      setMembers([]);
      setFamilyTree([]);
      setError(null);
      setLoading(false);
      return;
    }

    try {
      setLoading(true);
      setError(null);

      // Use API instead of direct Firestore access (avoids client-side quota usage)
      // Pass fresh=true to bypass server cache when we know data was just updated
      const url = forceRefresh ? '/api/family?fresh=true' : '/api/family';
      const response = await authFetch(url);
      if (!response.ok) {
        throw new Error('Failed to fetch family data');
      }
      const { members: data } = await response.json();
      setMembers(data);

      // Organize family tree by lineage
      const tree = organizeFamilyTree(data);
      setFamilyTree(tree);
    } catch (err) {
      console.error('Error loading family data:', err);
      setError('Failed to load family data');
    } finally {
      setLoading(false);
    }
  }

  // Load data when user authenticates
  useEffect(() => {
    loadFamilyData();
  }, [currentUser]);

  const value = {
    members,
    familyTree,
    loading,
    error,
    refreshData: loadFamilyData,
  };

  return <FamilyContext.Provider value={value}>{children}</FamilyContext.Provider>;
}
