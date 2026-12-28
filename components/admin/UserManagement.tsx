'use client';

import { useState, useEffect, useMemo } from 'react';
import { authFetch } from '@/lib/api-client';
import MemberCombobox from '@/components/ui/MemberCombobox';
import AccountLinkModal from '@/components/admin/AccountLinkModal';
import type { User, FamilyMember } from '@/types';
import { deathDateLabel, deceasedMatchFor, type DeceasedMatch } from '@/lib/admin/deceasedAccounts';
import { mailingNote } from '@/lib/users/mailing-change';

export default function UserManagement() {
  const [users, setUsers] = useState<User[]>([]);
  const [familyMembers, setFamilyMembers] = useState<FamilyMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [showAddModal, setShowAddModal] = useState(false);
  const [editingUser, setEditingUser] = useState<User | null>(null);
  const [linkUser, setLinkUser] = useState<User | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [onlyDeceased, setOnlyDeceased] = useState(false);
  const [formData, setFormData] = useState({
    email: '',
    firstName: '',
    middleName: '',
    lastName: '',
    nickname: '',
    email2: '',
    email3: '',
    phone1: '',
    phone2: '',
    birthday: '',
    addressStreet: '',
    addressCity: '',
    addressRegion: '',
    addressPostalCode: '',
    addressCountry: '',
    notes: '',
    role: 'user',
    mailingList: true,
    familyMemberId: '',
  });
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [showEmail2, setShowEmail2] = useState(false);
  const [showEmail3, setShowEmail3] = useState(false);
  const [showPhone2, setShowPhone2] = useState(false);

  useEffect(() => {
    loadUsers();
    loadFamilyMembers();
  }, []);

  async function loadUsers() {
    try {
      setLoading(true);
      const response = await authFetch('/api/users');
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Failed to load users');
      setUsers(data.users || []);
    } catch (error) {
      console.error('Error loading users:', error);
      showMessage('error', error instanceof Error ? error.message : 'Failed to load users');
    } finally {
      setLoading(false);
    }
  }

  async function loadFamilyMembers() {
    try {
      const response = await authFetch('/api/family');
      const data = await response.json();
      if (response.ok) {
        setFamilyMembers(data.members || []);
      }
    } catch (error) {
      console.error('Error loading family members:', error);
    }
  }

  function showMessage(type: 'success' | 'error', text: string) {
    setMessage({ type, text });
    setTimeout(() => setMessage(null), 5000);
  }

  function openAddModal() {
    setEditingUser(null);
    setFormData({
      email: '',
      firstName: '',
      middleName: '',
      lastName: '',
      nickname: '',
      email2: '',
      email3: '',
      phone1: '',
      phone2: '',
      birthday: '',
      addressStreet: '',
      addressCity: '',
      addressRegion: '',
      addressPostalCode: '',
      addressCountry: '',
      notes: '',
      role: 'user',
      mailingList: true,
      familyMemberId: '',
    });
    setShowEmail2(false);
    setShowEmail3(false);
    setShowPhone2(false);
    setShowAddModal(true);
  }

  function openEditModal(user: User) {
    setEditingUser(user);
    setFormData({
      email: user.email,
      firstName: user.firstName,
      middleName: user.middleName || '',
      lastName: user.lastName,
      nickname: user.nickname || '',
      email2: user.email2 || '',
      email3: user.email3 || '',
      phone1: user.phone1 || '',
      phone2: user.phone2 || '',
      birthday: user.birthday || '',
      addressStreet: user.address?.street || '',
      addressCity: user.address?.city || '',
      addressRegion: user.address?.region || '',
      addressPostalCode: user.address?.postalCode || '',
      addressCountry: user.address?.country || '',
      notes: user.notes || '',
      role: user.role,
      mailingList: user.mailingList,
      familyMemberId: user.familyMemberId || '',
    });
    setShowEmail2(!!user.email2);
    setShowEmail3(!!user.email3);
    setShowPhone2(!!user.phone2);
    setShowAddModal(true);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);

    try {
      if (editingUser) {
        // Update user
        const response = await authFetch('/api/users', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            userId: editingUser.id,
            ...formData,
          }),
        });

        if (!response.ok) {
          const error = await response.json();
          throw new Error(error.error || 'Failed to update user');
        }
        showMessage('success', 'User updated successfully');
      } else {
        // Create new user (whitelist entry - no password needed)
        const response = await authFetch('/api/users', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(formData),
        });

        if (!response.ok) {
          const error = await response.json();
          throw new Error(error.error || 'Failed to create user');
        }
        showMessage('success', 'User added to whitelist successfully. They can now create an account.');
      }

      setShowAddModal(false);
      await loadUsers();
    } catch (error: unknown) {
      showMessage('error', error instanceof Error ? error.message : 'Something went wrong');
    } finally {
      setLoading(false);
    }
  }

  async function handleDelete(userId: string) {
    if (!confirm('Are you sure you want to delete this user? This will also remove their login access if they have created an account.')) {
      return;
    }

    setLoading(true);
    try {
      const response = await authFetch(`/api/users?userId=${userId}`, {
        method: 'DELETE',
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || 'Failed to delete user');
      }

      showMessage('success', 'User deleted successfully');
      await loadUsers();
    } catch (error: unknown) {
      showMessage('error', error instanceof Error ? error.message : 'Something went wrong');
    } finally {
      setLoading(false);
    }
  }

  async function toggleMailingList(user: User) {
    setLoading(true);
    try {
      const response = await authFetch('/api/users', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId: user.id,
          mailingList: !user.mailingList,
        }),
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || 'Failed to update mailing list');
      }

      showMessage('success', `Mailing list updated for ${user.firstName}`);
      await loadUsers();
    } catch (error: unknown) {
      showMessage('error', error instanceof Error ? error.message : 'Something went wrong');
    } finally {
      setLoading(false);
    }
  }

  const mailingListCount = users.filter(u => u.mailingList).length;
  const accountCount = users.filter(u => u.hasAccount).length;

  // Accounts that belong to a member who has passed away, for an admin to review and remove.
  const deceasedByUser = useMemo(() => {
    const map = new Map<string, DeceasedMatch>();
    for (const user of users) {
      const match = deceasedMatchFor(user, familyMembers);
      if (match) map.set(user.id, match);
    }
    return map;
  }, [users, familyMembers]);

  // Filter users by search query
  const filteredUsers = useMemo(() => {
    const shown = onlyDeceased ? users.filter((user) => deceasedByUser.has(user.id)) : users;
    if (!searchQuery.trim()) return shown;
    const query = searchQuery.toLowerCase().trim();
    return shown.filter(user => {
      const fullName = `${user.firstName} ${user.middleName || ''} ${user.lastName}`.toLowerCase().replace(/\s+/g, ' ').trim();
      const firstName = user.firstName.toLowerCase();
      const lastName = user.lastName.toLowerCase();
      const email = user.email.toLowerCase();
      const email2 = (user.email2 || '').toLowerCase();
      const email3 = (user.email3 || '').toLowerCase();
      return fullName.includes(query) ||
             firstName.includes(query) ||
             lastName.includes(query) ||
             email.includes(query) ||
             email2.includes(query) ||
             email3.includes(query);
    });
  }, [users, searchQuery, onlyDeceased, deceasedByUser]);

  function getLinkedFamilyMemberName(familyMemberId?: string) {
    if (!familyMemberId) return null;
    const member = familyMembers.find(m => m.id === familyMemberId);
    return member ? `${member.firstName} ${member.lastName}` : null;
  }

  const linkedUserMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const user of users) {
      if (user.familyMemberId && user.id !== editingUser?.id) {
        // Use user's name, falling back to family member name for middle name
        const member = familyMembers.find(m => m.id === user.familyMemberId);
        const middleName = user.middleName || member?.middleName;
        const name = middleName
          ? `${user.firstName} ${middleName} ${user.lastName}`
          : `${user.firstName} ${user.lastName}`;
        map.set(user.familyMemberId, name);
      }
    }
    return map;
  }, [users, editingUser, familyMembers]);

  return (
    <div className="space-y-6">
      <div className="card">
        <div className="flex justify-between items-center mb-6">
          <div>
            <h2 className="text-2xl font-display">User Management (Whitelist)</h2>
            <p className="text-text/70 mt-1">Manage authorized users who can access the directory</p>
            <div className="flex gap-4 mt-2">
              <p className="text-sm font-ui font-semibold text-primary">
                {mailingListCount} of {users.length} on mailing list
              </p>
              <p className="text-sm font-ui font-semibold text-green-600">
                {accountCount} have created accounts
              </p>
            </div>
          </div>
          <button onClick={openAddModal} className="btn-primary">
            + Add to Whitelist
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
              placeholder="Search by name or email..."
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
              Found {filteredUsers.length} of {users.length} users
            </p>
          )}
        </div>

        {loading && users.length === 0 ? (
          <div className="text-center py-8">
            <div className="inline-block animate-spin rounded-full h-12 w-12 border-t-4 border-b-4 border-primary"></div>
          </div>
        ) : (
          <div className="space-y-3">
            {(deceasedByUser.size > 0 || onlyDeceased) && (
              <div className="flex items-center justify-between gap-3 flex-wrap bg-gray-100 border border-gray-300 rounded-lg px-4 py-2">
                <p className="text-sm font-ui text-gray-700">
                  {deceasedByUser.size} account{deceasedByUser.size === 1 ? '' : 's'} belong{deceasedByUser.size === 1 ? 's' : ''} to members who have passed away.
                </p>
                <button
                  onClick={() => setOnlyDeceased(!onlyDeceased)}
                  className="px-3 py-1 rounded-lg text-sm font-ui font-semibold bg-white border border-gray-400 text-gray-700 hover:bg-gray-200"
                >
                  {onlyDeceased ? 'Show all accounts' : 'Show only these'}
                </button>
              </div>
            )}
            {filteredUsers.map((user) => (
              <div key={user.id} className="bg-amber-50 border border-accent/30 rounded-lg p-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap mb-2">
                      <h3 className="font-ui font-semibold text-lg">
                        {user.firstName} {user.middleName && `${user.middleName} `}{user.lastName}
                      </h3>
                      <span
                        className={`px-2 py-0.5 rounded-full text-xs font-ui font-semibold ${
                          user.role === 'admin'
                            ? 'bg-secondary text-white'
                            : 'bg-gray-300 text-gray-700'
                        }`}
                      >
                        {user.role}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-xs font-ui font-semibold ${
                          user.hasAccount
                            ? 'bg-green-100 text-green-700'
                            : 'bg-yellow-100 text-yellow-700'
                        }`}
                      >
                        {user.hasAccount ? 'Has Account' : 'No Account'}
                      </span>
                      <button
                        onClick={() => toggleMailingList(user)}
                        className={`px-2 py-0.5 rounded-full text-xs font-ui font-semibold transition-colors ${
                          user.mailingList
                            ? 'bg-blue-100 text-blue-700 hover:bg-blue-200'
                            : 'bg-gray-200 text-gray-600 hover:bg-gray-300'
                        }`}
                      >
                        {user.mailingList ? 'On Mailing List' : 'Not on List'}
                      </button>
                      {mailingNote(user) && (
                        <span className="text-xs font-ui text-text/60">{mailingNote(user)}</span>
                      )}
                      {deceasedByUser.has(user.id) && (
                        <span
                          className="px-2 py-0.5 rounded-full text-xs font-ui font-semibold bg-gray-700 text-white"
                          title={deceasedByUser.get(user.id)!.how === 'name'
                            ? `Not linked: a family member with this name, ${deceasedByUser.get(user.id)!.name}, passed away. Check it is the same person before removing.`
                            : `Linked to ${deceasedByUser.get(user.id)!.name}, who passed away.`}
                        >
                          Passed away {deathDateLabel(deceasedByUser.get(user.id)!.deathDate)}
                          {deceasedByUser.get(user.id)!.how === 'name' ? ' (name match, check before removing)' : ''}
                        </span>
                      )}
                    </div>
                    <p className="text-sm text-text/70 font-ui">{user.email}</p>
                    {(user.email2 || user.email3) && (
                      <p className="text-xs text-text/50 font-ui">
                        Also: {[user.email2, user.email3].filter(Boolean).join(', ')}
                      </p>
                    )}
                    {user.phone1 && (
                      <p className="text-sm text-text/70 font-ui">{user.phone1}</p>
                    )}
                    {user.familyMemberId && (
                      <p className="text-xs text-primary font-ui mt-1">
                        Linked to: {getLinkedFamilyMemberName(user.familyMemberId) || 'Unknown member'}
                      </p>
                    )}
                    {user.createdAt && (
                      <p className="text-xs text-text/50 font-ui mt-1">
                        Added: {new Date(user.createdAt).toLocaleDateString()}
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      onClick={() => setLinkUser(user)}
                      className="px-4 py-2 bg-white border-2 border-accent text-text rounded-lg hover:bg-accent/20 transition-all font-ui font-semibold"
                      title="See or change the sign-in account linked to this record"
                    >
                      Sign-in
                    </button>
                    <button
                      onClick={() => openEditModal(user)}
                      className="px-4 py-2 bg-white border-2 border-primary text-primary rounded-lg hover:bg-primary hover:text-white transition-all font-ui font-semibold"
                    >
                      Edit
                    </button>
                    <button
                      onClick={() => handleDelete(user.id)}
                      className="px-4 py-2 bg-red-100 border-2 border-red-400 text-red-700 rounded-lg hover:bg-red-500 hover:text-white transition-all font-ui font-semibold"
                    >
                      Delete
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {linkUser && (
        <AccountLinkModal
          key={linkUser.id}
          user={linkUser}
          onClose={() => setLinkUser(null)}
          onChanged={loadUsers}
        />
      )}

      {/* Add/Edit User Modal */}
      {showAddModal && (
        <div className="modal-overlay" onClick={() => setShowAddModal(false)}>
          <div className="modal-content" onClick={(e) => e.stopPropagation()}>
            <div className="p-6">
              <h2 className="text-2xl font-display mb-2">
                {editingUser ? 'Edit User' : 'Add to Whitelist'}
              </h2>
              {!editingUser && (
                <p className="text-sm text-text/70 mb-4">
                  Adding a user to the whitelist allows them to create an account using Google or Email/Password.
                </p>
              )}

              <form onSubmit={handleSubmit} className="space-y-4 max-h-[70vh] overflow-y-auto pr-2">
                {/* Basic Info */}
                <div className="grid grid-cols-3 gap-4">
                  <div>
                    <label className="block text-sm font-ui font-semibold mb-2">First Name *</label>
                    <input
                      type="text"
                      value={formData.firstName}
                      onChange={(e) => setFormData({ ...formData, firstName: e.target.value })}
                      className="input"
                      required
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-ui font-semibold mb-2">Middle Name</label>
                    <input
                      type="text"
                      value={formData.middleName}
                      onChange={(e) => setFormData({ ...formData, middleName: e.target.value })}
                      className="input"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-ui font-semibold mb-2">Last Name *</label>
                    <input
                      type="text"
                      value={formData.lastName}
                      onChange={(e) => setFormData({ ...formData, lastName: e.target.value })}
                      className="input"
                      required
                    />
                  </div>
                </div>

                <div className="border-t pt-4">
                  <div className="flex items-center justify-between mb-3">
                    <div>
                      <h3 className="font-ui font-semibold text-lg">Email Addresses</h3>
                      <p className="text-xs text-text/60">Users can log in with any of these</p>
                    </div>
                    {(!showEmail2 || !showEmail3) && (
                      <button
                        type="button"
                        onClick={() => {
                          if (!showEmail2) setShowEmail2(true);
                          else if (!showEmail3) setShowEmail3(true);
                        }}
                        className="text-sm text-primary hover:underline flex items-center gap-1"
                      >
                        <span className="text-lg leading-none">+</span> Add email
                      </button>
                    )}
                  </div>
                  <div className="space-y-3">
                    <div>
                      <label className="block text-sm font-ui font-semibold mb-2">Primary Email *</label>
                      <input
                        type="email"
                        value={formData.email}
                        onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                        className="input"
                        required
                      />
                    </div>
                    {showEmail2 && (
                      <div>
                        <div className="flex items-center justify-between mb-2">
                          <label className="text-sm font-ui font-semibold">Secondary Email</label>
                          <button
                            type="button"
                            onClick={() => {
                              setShowEmail2(false);
                              setFormData({ ...formData, email2: '' });
                            }}
                            className="text-xs text-red-500 hover:underline"
                          >
                            Remove
                          </button>
                        </div>
                        <input
                          type="email"
                          value={formData.email2}
                          onChange={(e) => setFormData({ ...formData, email2: e.target.value })}
                          className="input"
                          placeholder="Optional"
                        />
                      </div>
                    )}
                    {showEmail3 && (
                      <div>
                        <div className="flex items-center justify-between mb-2">
                          <label className="text-sm font-ui font-semibold">Third Email</label>
                          <button
                            type="button"
                            onClick={() => {
                              setShowEmail3(false);
                              setFormData({ ...formData, email3: '' });
                            }}
                            className="text-xs text-red-500 hover:underline"
                          >
                            Remove
                          </button>
                        </div>
                        <input
                          type="email"
                          value={formData.email3}
                          onChange={(e) => setFormData({ ...formData, email3: e.target.value })}
                          className="input"
                          placeholder="Optional"
                        />
                      </div>
                    )}
                  </div>
                </div>

                <div className="border-t pt-4">
                  <div className="flex items-center justify-between mb-3">
                    <h3 className="font-ui font-semibold text-lg">Phone</h3>
                    {!showPhone2 && (
                      <button
                        type="button"
                        onClick={() => setShowPhone2(true)}
                        className="text-sm text-primary hover:underline flex items-center gap-1"
                      >
                        <span className="text-lg leading-none">+</span> Add phone
                      </button>
                    )}
                  </div>
                  <div className={showPhone2 ? 'grid grid-cols-2 gap-4' : ''}>
                    <div>
                      <label className="block text-sm font-ui font-semibold mb-2">Phone</label>
                      <input
                        type="tel"
                        value={formData.phone1}
                        onChange={(e) => setFormData({ ...formData, phone1: e.target.value })}
                        className="input"
                        placeholder="(555) 123-4567"
                      />
                    </div>
                    {showPhone2 && (
                      <div>
                        <div className="flex items-center justify-between mb-2">
                          <label className="text-sm font-ui font-semibold">Phone 2</label>
                          <button
                            type="button"
                            onClick={() => {
                              setShowPhone2(false);
                              setFormData({ ...formData, phone2: '' });
                            }}
                            className="text-xs text-red-500 hover:underline"
                          >
                            Remove
                          </button>
                        </div>
                        <input
                          type="tel"
                          value={formData.phone2}
                          onChange={(e) => setFormData({ ...formData, phone2: e.target.value })}
                          className="input"
                          placeholder="Optional"
                        />
                      </div>
                    )}
                  </div>
                </div>

                {/* Address Section */}
                <div className="border-t pt-4">
                  <h3 className="font-ui font-semibold text-lg mb-3">Address</h3>
                  <div className="space-y-3">
                    <div>
                      <label className="block text-sm font-ui font-semibold mb-2">Street Address</label>
                      <input
                        type="text"
                        value={formData.addressStreet}
                        onChange={(e) => setFormData({ ...formData, addressStreet: e.target.value })}
                        className="input"
                        placeholder="123 Main St"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="block text-sm font-ui font-semibold mb-2">City</label>
                        <input
                          type="text"
                          value={formData.addressCity}
                          onChange={(e) => setFormData({ ...formData, addressCity: e.target.value })}
                          className="input"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-ui font-semibold mb-2">State/Region</label>
                        <input
                          type="text"
                          value={formData.addressRegion}
                          onChange={(e) => setFormData({ ...formData, addressRegion: e.target.value })}
                          className="input"
                          placeholder="CA"
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="block text-sm font-ui font-semibold mb-2">Postal Code</label>
                        <input
                          type="text"
                          value={formData.addressPostalCode}
                          onChange={(e) => setFormData({ ...formData, addressPostalCode: e.target.value })}
                          className="input"
                          placeholder="90210"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-ui font-semibold mb-2">Country</label>
                        <input
                          type="text"
                          value={formData.addressCountry}
                          onChange={(e) => setFormData({ ...formData, addressCountry: e.target.value })}
                          className="input"
                          placeholder="USA"
                        />
                      </div>
                    </div>
                  </div>
                </div>

                <div className="border-t pt-4">
                  <h3 className="font-ui font-semibold text-lg mb-3">Link to Family Tree</h3>
                  <p className="text-xs text-text/60 mb-3">Optionally connect this user to their profile in the family tree</p>
                  <MemberCombobox
                    value={formData.familyMemberId}
                    onChange={(value) => setFormData({ ...formData, familyMemberId: value })}
                    members={familyMembers}
                    placeholder="Search for a family member..."
                    allowCreate={false}
                    linkedUserMap={linkedUserMap}
                  />
                  {formData.familyMemberId && (
                    <button
                      type="button"
                      onClick={() => setFormData({ ...formData, familyMemberId: '' })}
                      className="text-xs text-red-500 hover:underline mt-2"
                    >
                      Remove link
                    </button>
                  )}
                </div>

                {/* Notes */}
                <div className="border-t pt-4">
                  <label className="block text-sm font-ui font-semibold mb-2">Notes</label>
                  <textarea
                    value={formData.notes}
                    onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
                    className="input min-h-[80px]"
                    placeholder="Any additional notes..."
                  />
                </div>

                <div>
                  <label className="block text-sm font-ui font-semibold mb-2">Role</label>
                  <select
                    value={formData.role}
                    onChange={(e) => setFormData({ ...formData, role: e.target.value })}
                    className="input"
                  >
                    <option value="user">User</option>
                    <option value="admin">Admin</option>
                  </select>
                </div>

                <div className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    id="mailingList"
                    checked={formData.mailingList}
                    onChange={(e) => setFormData({ ...formData, mailingList: e.target.checked })}
                    className="w-4 h-4 mt-0.5"
                  />
                  <label htmlFor="mailingList" className="text-sm">
                    <span className="font-ui font-semibold">Add to mailing list (receive birthday emails)</span>
                    <span className="block text-xs text-text/50">
                      The automatic monthly email goes out only while its switch on Monthly Email Management is on.
                    </span>
                  </label>
                </div>

                <div className="flex gap-3 pt-4">
                  <button type="submit" disabled={loading} className="btn-primary flex-1">
                    {loading ? 'Saving...' : editingUser ? 'Update User' : 'Add to Whitelist'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowAddModal(false)}
                    className="btn-outline flex-1"
                  >
                    Cancel
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
