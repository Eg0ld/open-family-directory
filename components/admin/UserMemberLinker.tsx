'use client';

import { useState, useEffect } from 'react';
import { authFetch } from '@/lib/api-client';
import MemberCombobox from '@/components/ui/MemberCombobox';
import type { FamilyMember } from '@/types';

interface MatchResult {
  user: {
    id: string;
    name: string;
    email: string;
    birthday?: string;
    phone1?: string;
  };
  currentLink?: {
    memberId: string;
    memberName: string;
  };
  suggestedMatches: {
    memberId: string;
    memberName: string;
    confidence: 'high' | 'medium' | 'low';
    reasons: string[];
  }[];
}

interface MatchData {
  summary: {
    totalUsers: number;
    linked: number;
    unlinked: number;
    suggested: number;
  };
  results: MatchResult[];
}

export default function UserMemberLinker() {
  const [data, setData] = useState<MatchData | null>(null);
  const [familyMembers, setFamilyMembers] = useState<FamilyMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [linking, setLinking] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [filter, setFilter] = useState<'all' | 'unlinked' | 'suggested' | 'linked'>('suggested');
  const [searchQuery, setSearchQuery] = useState('');
  const [manualLinkUser, setManualLinkUser] = useState<string | null>(null);
  const [selectedMemberId, setSelectedMemberId] = useState('');

  useEffect(() => {
    loadData();
  }, []);

  async function loadData() {
    setLoading(true);
    try {
      const [matchResponse, membersResponse] = await Promise.all([
        authFetch('/api/admin/match-users'),
        authFetch('/api/family'),
      ]);

      if (matchResponse.ok) {
        const matchData = await matchResponse.json();
        setData(matchData);
      }

      if (membersResponse.ok) {
        const membersData = await membersResponse.json();
        setFamilyMembers(membersData.members || []);
      }
    } catch (error) {
      console.error('Error loading data:', error);
      showMessage('error', 'Failed to load data');
    } finally {
      setLoading(false);
    }
  }

  function showMessage(type: 'success' | 'error', text: string) {
    setMessage({ type, text });
    setTimeout(() => setMessage(null), 5000);
  }

  async function autoLinkHighConfidence() {
    setLinking(true);
    try {
      const response = await authFetch('/api/admin/match-users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ autoLinkHighConfidence: true }),
      });

      const result = await response.json();
      if (response.ok) {
        showMessage('success', `Auto-linked ${result.autoLinked} users to family members`);
        await loadData();
      } else {
        throw new Error(result.error);
      }
    } catch (error) {
      showMessage('error', error instanceof Error ? error.message : 'Failed to auto-link');
    } finally {
      setLinking(false);
    }
  }

  async function linkUser(userId: string, memberId: string | null) {
    setLinking(true);
    try {
      const response = await authFetch('/api/admin/match-users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, familyMemberId: memberId }),
      });

      const result = await response.json();
      if (response.ok) {
        showMessage('success', memberId ? 'User linked to family member' : 'User unlinked');
        setManualLinkUser(null);
        await loadData();
      } else {
        throw new Error(result.error);
      }
    } catch (error) {
      showMessage('error', error instanceof Error ? error.message : 'Failed to link user');
    } finally {
      setLinking(false);
    }
  }

  const filteredResults = data?.results.filter(r => {
    // Apply filter
    if (filter === 'linked' && !r.currentLink) return false;
    if (filter === 'unlinked' && r.currentLink) return false;
    if (filter === 'suggested' && (r.currentLink || r.suggestedMatches.length === 0)) return false;

    // Apply search
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      return r.user.name.toLowerCase().includes(q) ||
             r.user.email.toLowerCase().includes(q) ||
             r.currentLink?.memberName.toLowerCase().includes(q);
    }
    return true;
  }) || [];

  if (loading) {
    return <div className="text-center py-8 text-text/60">Loading user matching data...</div>;
  }

  return (
    <div className="space-y-6">
      {/* Header with stats */}
      <div className="bg-white rounded-lg border border-gray-200 p-4">
        <div className="flex justify-between items-start mb-4">
          <div>
            <h3 className="font-display font-semibold text-lg">User-to-Family Matching</h3>
            <p className="text-sm text-text/60">
              Link site users to their family tree profiles
            </p>
          </div>
          <button
            onClick={autoLinkHighConfidence}
            disabled={linking}
            className="btn-primary text-sm"
          >
            {linking ? 'Linking...' : 'Auto-Link High Confidence'}
          </button>
        </div>

        {data && (
          <div className="grid grid-cols-4 gap-4 text-center">
            <div className="bg-gray-50 rounded-lg p-3">
              <div className="text-2xl font-bold text-text">{data.summary.totalUsers}</div>
              <div className="text-xs text-text/60">Total Users</div>
            </div>
            <div className="bg-green-50 rounded-lg p-3">
              <div className="text-2xl font-bold text-green-600">{data.summary.linked}</div>
              <div className="text-xs text-text/60">Linked</div>
            </div>
            <div className="bg-amber-50 rounded-lg p-3">
              <div className="text-2xl font-bold text-amber-600">{data.summary.suggested}</div>
              <div className="text-xs text-text/60">Has Suggestions</div>
            </div>
            <div className="bg-red-50 rounded-lg p-3">
              <div className="text-2xl font-bold text-red-600">{data.summary.unlinked}</div>
              <div className="text-xs text-text/60">Unlinked</div>
            </div>
          </div>
        )}
      </div>

      {/* Message */}
      {message && (
        <div className={`p-4 rounded-lg ${
          message.type === 'success' ? 'bg-green-50 text-green-800' : 'bg-red-50 text-red-800'
        }`}>
          {message.text}
        </div>
      )}

      {/* Filters and search */}
      <div className="flex gap-4 items-center">
        <div className="flex gap-2">
          {(['all', 'suggested', 'unlinked', 'linked'] as const).map(f => (
            <button
              key={f}
              onClick={() => setFilter(f)}
              className={`px-3 py-1.5 text-sm rounded-lg transition-colors ${
                filter === f
                  ? 'bg-primary text-white'
                  : 'bg-gray-100 text-text/70 hover:bg-gray-200'
              }`}
            >
              {f.charAt(0).toUpperCase() + f.slice(1)}
            </button>
          ))}
        </div>
        <input
          type="text"
          placeholder="Search users..."
          value={searchQuery}
          onChange={e => setSearchQuery(e.target.value)}
          className="input flex-1"
        />
      </div>

      {/* Results list */}
      <div className="space-y-3">
        {filteredResults.length === 0 ? (
          <div className="text-center py-8 text-text/60">
            No users match the current filter
          </div>
        ) : (
          filteredResults.map(result => (
            <div
              key={result.user.id}
              className="bg-white rounded-lg border border-gray-200 p-4"
            >
              <div className="flex justify-between items-start">
                <div className="flex-1">
                  <div className="font-medium">{result.user.name}</div>
                  <div className="text-sm text-text/60">{result.user.email}</div>
                </div>

                <div className="text-right">
                  {result.currentLink ? (
                    <div className="flex items-center gap-2">
                      <span className="text-sm text-green-600 font-medium">
                        Linked to {result.currentLink.memberName}
                      </span>
                      <button
                        onClick={() => linkUser(result.user.id, null)}
                        className="text-xs text-red-500 hover:text-red-700"
                        title="Unlink"
                      >
                        Unlink
                      </button>
                    </div>
                  ) : (
                    <button
                      onClick={() => {
                        setManualLinkUser(result.user.id);
                        setSelectedMemberId('');
                      }}
                      className="text-sm text-primary hover:underline"
                    >
                      Link manually
                    </button>
                  )}
                </div>
              </div>

              {/* Suggested matches */}
              {!result.currentLink && result.suggestedMatches.length > 0 && (
                <div className="mt-3 pt-3 border-t border-gray-100">
                  <div className="text-xs text-text/50 mb-2">Suggested matches:</div>
                  <div className="flex flex-wrap gap-2">
                    {result.suggestedMatches.map(match => (
                      <button
                        key={match.memberId}
                        onClick={() => linkUser(result.user.id, match.memberId)}
                        disabled={linking}
                        className={`px-3 py-1.5 rounded-lg text-sm transition-colors flex items-center gap-2 ${
                          match.confidence === 'high'
                            ? 'bg-green-100 text-green-800 hover:bg-green-200'
                            : match.confidence === 'medium'
                              ? 'bg-amber-100 text-amber-800 hover:bg-amber-200'
                              : 'bg-gray-100 text-text/70 hover:bg-gray-200'
                        }`}
                        title={match.reasons.join(', ')}
                      >
                        <span>{match.memberName}</span>
                        <span className="text-xs opacity-70">
                          ({match.confidence})
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {manualLinkUser === result.user.id && (
                <div className="mt-3 pt-3 border-t border-gray-100">
                  <div className="flex gap-2 items-center">
                    <div className="flex-1">
                      <MemberCombobox
                        value={selectedMemberId}
                        onChange={setSelectedMemberId}
                        members={familyMembers}
                        placeholder="Search for a family member..."
                        allowCreate={false}
                      />
                    </div>
                    <button
                      onClick={() => selectedMemberId && linkUser(result.user.id, selectedMemberId)}
                      disabled={!selectedMemberId || linking}
                      className="btn-primary"
                    >
                      Link
                    </button>
                    <button
                      onClick={() => setManualLinkUser(null)}
                      className="btn-outline"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
