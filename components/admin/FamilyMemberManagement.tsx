'use client';

import { useState, useEffect, useMemo } from 'react';
import { authFetch } from '@/lib/api-client';
import EditMemberModal from '@/components/admin/EditMemberModal';
import type { FamilyMember } from '@/types';
import { parseLocalDate } from '@/lib/dates';
import { isEnabled } from '@/family.config';

export default function FamilyMemberManagement() {
  const [members, setMembers] = useState<FamilyMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [showModal, setShowModal] = useState(false);
  const [editingMember, setEditingMember] = useState<FamilyMember | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Filter members by search query
  const filteredMembers = useMemo(() => {
    if (!searchQuery.trim()) return members;
    const query = searchQuery.toLowerCase().trim();
    return members.filter(m => {
      const fullName = `${m.firstName} ${m.middleName || ''} ${m.lastName}`.toLowerCase().replace(/\s+/g, ' ').trim();
      return fullName.includes(query) ||
        m.firstName.toLowerCase().includes(query) ||
        m.lastName.toLowerCase().includes(query) ||
        (m.middleName && m.middleName.toLowerCase().includes(query)) ||
        (m.maidenName && m.maidenName.toLowerCase().includes(query)) ||
        (m.previousName && m.previousName.toLowerCase().includes(query)) ||
        (m.birthPlace && m.birthPlace.toLowerCase().includes(query));
    });
  }, [members, searchQuery]);

  useEffect(() => {
    loadMembers();
  }, []);

  function openAddModal() {
    setEditingMember(null);
    setShowModal(true);
  }

  function openEditModal(member: FamilyMember) {
    setEditingMember(member);
    setShowModal(true);
  }

  function handleModalClose() {
    setShowModal(false);
    setEditingMember(null);
  }

  async function handleModalSave() {
    showMessage('success', editingMember ? 'Family member updated successfully' : 'Family member created successfully');
    await loadMembers();
  }

  async function loadMembers() {
    try {
      setLoading(true);
      const response = await authFetch('/api/family');
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Failed to load family members');
      setMembers(data.members || []);
    } catch (error) {
      console.error('Error loading family members:', error);
      showMessage('error', error instanceof Error ? error.message : 'Failed to load family members');
    } finally {
      setLoading(false);
    }
  }

  function showMessage(type: 'success' | 'error', text: string) {
    setMessage({ type, text });
    setTimeout(() => setMessage(null), 5000);
  }

  async function handleDelete(memberId: string) {
    if (!confirm('Are you sure you want to delete this family member? This action cannot be undone.')) {
      return;
    }

    setLoading(true);
    try {
      const response = await authFetch(`/api/family?memberId=${memberId}`, {
        method: 'DELETE',
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || 'Failed to delete family member');
      }

      showMessage('success', 'Family member deleted successfully');
      await loadMembers();
    } catch (error) {
      showMessage('error', error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  }

  // Helper function to find member name by ID
  function getMemberName(id: string): string {
    const member = members.find(m => m.id === id);
    if (!member) return 'Unknown';
    return member.middleName
      ? `${member.firstName} ${member.middleName} ${member.lastName}`
      : `${member.firstName} ${member.lastName}`;
  }

  // Helper function to calculate age
  function calculateAge(birthDate: string | undefined, deathDate?: string): number | null {
    if (!birthDate) return null;
    const birth = parseLocalDate(birthDate);
    const end = deathDate ? parseLocalDate(deathDate) : new Date();
    return end.getFullYear() - birth.getFullYear();
  }

  return (
    <div className="space-y-6">
      <div className="card">
        <div className="flex justify-between items-center mb-6">
          <div>
            <h2 className="text-2xl font-display">Family Member Management</h2>
            <p className="text-text/70 mt-1">Edit family tree data, relationships, and biographical information</p>
            <p className="text-sm font-ui font-semibold text-primary mt-2">
              👥 {members.length} family members
            </p>
          </div>
          <button onClick={openAddModal} className="btn-primary">
            + Add Family Member
          </button>
        </div>

        {message && (
          <div
            className={`mb-4 p-4 rounded-lg ${
              message.type === 'success'
                ? 'bg-green-100 border border-green-400 text-green-700'
                : 'bg-red-100 border border-red-400 text-red-700'
            }`}
          >
            {message.text}
          </div>
        )}

        {/* Search Box */}
        <div className="mb-4">
          <div className="relative">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search by name, maiden name, or birthplace..."
              className="input w-full pl-10"
            />
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-text/40">🔍</span>
            {searchQuery && (
              <button
                onClick={() => setSearchQuery('')}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-text/40 hover:text-text"
              >
                ✕
              </button>
            )}
          </div>
          {searchQuery && (
            <p className="text-sm text-text/60 mt-1">
              Found {filteredMembers.length} of {members.length} members
            </p>
          )}
        </div>

        {loading && members.length === 0 ? (
          <div className="text-center py-8">
            <div className="inline-block animate-spin rounded-full h-12 w-12 border-t-4 border-b-4 border-primary"></div>
          </div>
        ) : (
          <div className="space-y-3">
            {filteredMembers.map((member) => {
              const age = calculateAge(member.birthDate, member.deathDate);
              return (
                <div key={member.id} className="bg-amber-50 border border-accent/30 rounded-lg p-4">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-3 mb-2">
                        <h3 className="font-ui font-semibold text-lg">
                          {member.firstName} {member.middleName && `${member.middleName} `}{member.lastName}
                        </h3>
                        <span className={`px-3 py-1 rounded-full text-xs font-ui font-semibold ${
                          member.gender === 'male' ? 'bg-blue-100 text-blue-700' : 'bg-pink-100 text-pink-700'
                        }`}>
                          {member.gender}
                        </span>
                        {member.deathDate && (
                          <span className="px-3 py-1 rounded-full text-xs font-ui font-semibold bg-gray-300 text-gray-700">
                            Deceased
                          </span>
                        )}
                      </div>
                      <div className="text-sm text-text/70 font-ui space-y-1">
                        {member.birthDate && (
                        <p>
                          🎂 Born: {parseLocalDate(member.birthDate).toLocaleDateString()}
                          {age && ` (${age} ${age === 1 ? 'year' : 'years'}${member.deathDate ? ' at death' : ' old'})`}
                        </p>
                        )}
                        {member.deathDate && (
                          <p>🕯️ Died: {parseLocalDate(member.deathDate).toLocaleDateString()}{isEnabled('jewishCalendar') && member.deathAfterSunset ? ' (after sunset)' : ''}</p>
                        )}
                        {member.birthPlace && <p>📍 {member.birthPlace}</p>}
                        {(member.spouseId || member.spouseName) && (
                          <p>💑 Spouse: {member.spouseId ? getMemberName(member.spouseId) : member.spouseName}{member.spouseName && !member.spouseId && ' (not in tree)'}</p>
                        )}
                        {((member.parentIds?.length ?? 0) > 0 || (member.parentNames?.length ?? 0) > 0) && (
                          <p>👨‍👩‍👧 Parents: {[
                            ...(member.parentIds || []).map(id => getMemberName(id)),
                            ...(member.parentNames || []).map(name => `${name} (not in tree)`)
                          ].join(', ')}</p>
                        )}
                        {member.biography && (
                          <p className="mt-2 text-xs italic">&quot;{member.biography.substring(0, 100)}...&quot;</p>
                        )}
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        onClick={() => openEditModal(member)}
                        className="px-4 py-2 bg-white border-2 border-primary text-primary rounded-lg hover:bg-primary hover:text-white transition-all font-ui font-semibold"
                      >
                        Edit
                      </button>
                      <button
                        onClick={() => handleDelete(member.id)}
                        className="px-4 py-2 bg-red-100 border-2 border-red-400 text-red-700 rounded-lg hover:bg-red-500 hover:text-white transition-all font-ui font-semibold"
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Add/Edit Family Member Modal */}
      {showModal && (
        <EditMemberModal
          member={editingMember}
          allMembers={members}
          onClose={handleModalClose}
          onSave={handleModalSave}
        />
      )}
    </div>
  );
}
