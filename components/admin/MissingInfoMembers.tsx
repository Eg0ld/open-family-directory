'use client';

import { useState, useEffect, useMemo } from 'react';
import { authFetch } from '@/lib/api-client';
import type { FamilyMember } from '@/types';

interface MissingField {
  field: string;
  label: string;
}

interface MemberWithMissing {
  member: FamilyMember;
  missingFields: MissingField[];
}

type FilterField = 'all' | 'birthDate' | 'birthPlace' | 'parents' | 'photo' | 'contact';

export default function MissingInfoMembers() {
  const [members, setMembers] = useState<FamilyMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterField>('all');
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    fetchMembers();
  }, []);

  async function fetchMembers() {
    setLoading(true);
    setError(null);
    try {
      const response = await authFetch('/api/family');
      if (!response.ok) {
        throw new Error('Failed to fetch family members');
      }
      const data = await response.json();
      setMembers(data.members || []);
    } catch (err: any) {
      setError(err.message || 'An error occurred');
    } finally {
      setLoading(false);
    }
  }

  // Analyze each member for missing fields
  const membersWithMissing = useMemo(() => {
    const results: MemberWithMissing[] = [];

    for (const member of members) {
      const missingFields: MissingField[] = [];

      // Check birth date
      if (!member.birthDate) {
        missingFields.push({ field: 'birthDate', label: 'Birth Date' });
      }

      // Check birth place
      if (!member.birthPlace) {
        missingFields.push({ field: 'birthPlace', label: 'Birth Place' });
      }

      // Check parents
      const hasLinkedParents = member.parentIds && member.parentIds.length > 0;
      const hasNamedParents = member.parentNames && member.parentNames.length > 0;
      if (!hasLinkedParents && !hasNamedParents) {
        missingFields.push({ field: 'parents', label: 'Parents' });
      }

      // Check photo
      if (!member.photoUrl) {
        missingFields.push({ field: 'photo', label: 'Photo' });
      }

      // Check contact info (at least one form of contact)
      const hasContact = member.email || member.phone || member.cell ||
        (member.address && (member.address.street || member.address.city));
      if (!hasContact && !member.deathDate) {
        // Only flag missing contact for living members
        missingFields.push({ field: 'contact', label: 'Contact Info' });
      }

      if (missingFields.length > 0) {
        results.push({ member, missingFields });
      }
    }

    // Sort by number of missing fields (most missing first)
    results.sort((a, b) => b.missingFields.length - a.missingFields.length);

    return results;
  }, [members]);

  // Filter by selected field
  const filteredMembers = useMemo(() => {
    if (filter === 'all') {
      return membersWithMissing;
    }
    return membersWithMissing.filter(m =>
      m.missingFields.some(f => f.field === filter)
    );
  }, [membersWithMissing, filter]);

  // Count members missing each field
  const fieldCounts = useMemo(() => {
    const counts: Record<FilterField, number> = {
      all: membersWithMissing.length,
      birthDate: 0,
      birthPlace: 0,
      parents: 0,
      photo: 0,
      contact: 0,
    };

    for (const { missingFields } of membersWithMissing) {
      for (const { field } of missingFields) {
        if (field in counts) {
          counts[field as FilterField]++;
        }
      }
    }

    return counts;
  }, [membersWithMissing]);

  function toggleExpanded(id: string) {
    const newExpanded = new Set(expandedIds);
    if (newExpanded.has(id)) {
      newExpanded.delete(id);
    } else {
      newExpanded.add(id);
    }
    setExpandedIds(newExpanded);
  }

  function getMemberDisplayName(member: FamilyMember): string {
    const parts = [member.firstName];
    if (member.middleName) parts.push(member.middleName);
    parts.push(member.lastName);
    if (member.maidenName) parts.push(`(${member.maidenName})`);
    return parts.join(' ');
  }

  function getFieldColor(field: string): string {
    switch (field) {
      case 'birthDate': return 'bg-red-100 text-red-700 border-red-200';
      case 'birthPlace': return 'bg-orange-100 text-orange-700 border-orange-200';
      case 'parents': return 'bg-purple-100 text-purple-700 border-purple-200';
      case 'photo': return 'bg-blue-100 text-blue-700 border-blue-200';
      case 'contact': return 'bg-amber-100 text-amber-700 border-amber-200';
      default: return 'bg-gray-100 text-gray-700 border-gray-200';
    }
  }

  if (loading) {
    return (
      <div className="bg-white rounded-lg shadow-sm border border-gray-100 p-6">
        <div className="flex items-center justify-center py-8">
          <div className="animate-spin rounded-full h-8 w-8 border-t-2 border-b-2 border-primary"></div>
          <span className="ml-3 text-text/60">Analyzing family members...</span>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="bg-white rounded-lg shadow-sm border border-gray-100 p-6">
        <div className="text-red-600 text-center py-8">
          <p>Error: {error}</p>
          <button
            onClick={fetchMembers}
            className="mt-4 px-4 py-2 bg-primary text-white rounded-lg hover:bg-primary/90 transition-colors font-medium"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Summary */}
      <div className="bg-white rounded-lg shadow-sm border border-gray-100 p-6">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold text-text">Members with Missing Information</h2>
          <button
            onClick={fetchMembers}
            disabled={loading}
            className="px-4 py-2 bg-primary text-white rounded-lg hover:bg-primary/90 transition-colors text-sm font-medium disabled:opacity-50"
          >
            Refresh
          </button>
        </div>

        <p className="text-sm text-text/60 mb-4">
          {membersWithMissing.length} of {members.length} members have incomplete information.
        </p>

        {/* Field counts as filter buttons */}
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => setFilter('all')}
            className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors border ${
              filter === 'all'
                ? 'bg-primary text-white border-primary'
                : 'bg-gray-50 text-text/70 border-gray-200 hover:bg-gray-100'
            }`}
          >
            All ({fieldCounts.all})
          </button>
          <button
            onClick={() => setFilter('birthDate')}
            className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors border ${
              filter === 'birthDate'
                ? 'bg-red-600 text-white border-red-600'
                : 'bg-red-50 text-red-700 border-red-200 hover:bg-red-100'
            }`}
          >
            Birth Date ({fieldCounts.birthDate})
          </button>
          <button
            onClick={() => setFilter('birthPlace')}
            className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors border ${
              filter === 'birthPlace'
                ? 'bg-orange-600 text-white border-orange-600'
                : 'bg-orange-50 text-orange-700 border-orange-200 hover:bg-orange-100'
            }`}
          >
            Birth Place ({fieldCounts.birthPlace})
          </button>
          <button
            onClick={() => setFilter('parents')}
            className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors border ${
              filter === 'parents'
                ? 'bg-purple-600 text-white border-purple-600'
                : 'bg-purple-50 text-purple-700 border-purple-200 hover:bg-purple-100'
            }`}
          >
            Parents ({fieldCounts.parents})
          </button>
          <button
            onClick={() => setFilter('photo')}
            className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors border ${
              filter === 'photo'
                ? 'bg-blue-600 text-white border-blue-600'
                : 'bg-blue-50 text-blue-700 border-blue-200 hover:bg-blue-100'
            }`}
          >
            Photo ({fieldCounts.photo})
          </button>
          <button
            onClick={() => setFilter('contact')}
            className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors border ${
              filter === 'contact'
                ? 'bg-amber-600 text-white border-amber-600'
                : 'bg-amber-50 text-amber-700 border-amber-200 hover:bg-amber-100'
            }`}
          >
            Contact ({fieldCounts.contact})
          </button>
        </div>
      </div>

      {/* Results */}
      {filteredMembers.length === 0 ? (
        <div className="bg-green-50 rounded-lg border border-green-200 p-6 text-center">
          <div className="text-green-600 text-4xl mb-2">&#10003;</div>
          <h3 className="font-semibold text-green-700">All Complete!</h3>
          <p className="text-sm text-green-600 mt-1">
            {filter === 'all'
              ? 'All family members have complete information.'
              : `No members are missing ${filter === 'birthDate' ? 'birth date' : filter === 'birthPlace' ? 'birth place' : filter}.`
            }
          </p>
        </div>
      ) : (
        <div className="bg-white rounded-lg shadow-sm border border-gray-100 overflow-hidden">
          <div className="px-4 py-3 border-b border-gray-100 bg-gray-50">
            <span className="font-medium text-text/80">
              {filteredMembers.length} member{filteredMembers.length !== 1 ? 's' : ''} found
            </span>
          </div>
          <div className="divide-y divide-gray-100 max-h-[60vh] overflow-y-auto">
            {filteredMembers.map(({ member, missingFields }) => (
              <div key={member.id} className="p-4 hover:bg-gray-50/50">
                <div
                  className="flex items-start justify-between cursor-pointer"
                  onClick={() => toggleExpanded(member.id)}
                >
                  <div className="flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-text">
                        {getMemberDisplayName(member)}
                      </span>
                      {member.deathDate && (
                        <span className="text-xs text-text/40">(deceased)</span>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-1.5 mt-2">
                      {missingFields.map(({ field, label }) => (
                        <span
                          key={field}
                          className={`text-xs px-2 py-0.5 rounded border ${getFieldColor(field)}`}
                        >
                          {label}
                        </span>
                      ))}
                    </div>
                  </div>
                  <svg
                    className={`w-5 h-5 text-text/40 transform transition-transform ${
                      expandedIds.has(member.id) ? 'rotate-180' : ''
                    }`}
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                  >
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                  </svg>
                </div>

                {expandedIds.has(member.id) && (
                  <div className="mt-3 pt-3 border-t border-gray-100 text-sm text-text/70">
                    <div className="grid grid-cols-2 gap-x-4 gap-y-2">
                      <div>
                        <span className="text-text/50">Gender:</span>{' '}
                        {member.gender === 'male' ? 'Male' : 'Female'}
                      </div>
                      <div>
                        <span className="text-text/50">Birth Date:</span>{' '}
                        {member.birthDate || <span className="text-red-500 italic">missing</span>}
                      </div>
                      <div>
                        <span className="text-text/50">Birth Place:</span>{' '}
                        {member.birthPlace || <span className="text-orange-500 italic">missing</span>}
                      </div>
                      <div>
                        <span className="text-text/50">Parents:</span>{' '}
                        {member.parentIds?.length || member.parentNames?.length ? (
                          [...(member.parentIds || []), ...(member.parentNames || [])].join(', ')
                        ) : (
                          <span className="text-purple-500 italic">missing</span>
                        )}
                      </div>
                      <div>
                        <span className="text-text/50">Photo:</span>{' '}
                        {member.photoUrl ? 'Yes' : <span className="text-blue-500 italic">missing</span>}
                      </div>
                      <div>
                        <span className="text-text/50">Contact:</span>{' '}
                        {member.email || member.phone || member.cell ? (
                          [member.email, member.phone, member.cell].filter(Boolean).join(', ')
                        ) : member.deathDate ? (
                          <span className="text-text/40">N/A (deceased)</span>
                        ) : (
                          <span className="text-amber-500 italic">missing</span>
                        )}
                      </div>
                    </div>
                    <div className="mt-2 text-xs text-text/40 font-mono">
                      ID: {member.id}
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
