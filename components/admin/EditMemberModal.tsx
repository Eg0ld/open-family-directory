'use client';

import { useState, useMemo } from 'react';
import { authFetch } from '@/lib/api-client';
import Autocomplete from '@/components/ui/Autocomplete';
import MemberCombobox from '@/components/ui/MemberCombobox';
import { getHebrewDeathDate, formatHebrewDate, getNextYahrzeit } from '@/lib/yahrzeit';
import { isEnabled } from '@/family.config';
import type { BurialInfo, FamilyMember } from '@/types';
import { BURIAL_FIELDS, effectiveBurial, formatBurialTown } from '@/lib/geo/burial';

type BurialForm = Record<keyof BurialInfo, string>;

function burialForm(member: FamilyMember | null): BurialForm {
  // Pre-filled from the structured field, or parsed from the legacy free text
  const b = member ? effectiveBurial(member) : null;
  return Object.fromEntries(BURIAL_FIELDS.map((f) => [f, b?.[f] ?? ''])) as BurialForm;
}

/**
 * A maiden name to suggest from the parents: the first linked parent whose
 * last name differs from the member's, else the last word of the first
 * name-only parent. Only for married people (a spouse is set). null when
 * nothing can be derived.
 */
function deriveMaidenName(
  form: { lastName: string; spouseId: string; spouseName: string; parentIds: string[]; parentNames: string[] },
  allMembers: FamilyMember[],
): string | null {
  if (!form.spouseId && !form.spouseName) return null;
  const currentLastName = form.lastName;
  if (!currentLastName) return null;

  // Try to derive from linked parents first
  for (const parentId of form.parentIds) {
    const parent = allMembers.find(m => m.id === parentId);
    if (parent && parent.lastName && parent.lastName !== currentLastName) return parent.lastName;
  }

  // Try to derive from name-only parents
  if (form.parentNames.length > 0) {
    const parts = form.parentNames[0].trim().split(/\s+/);
    if (parts.length >= 2) {
      const parentLastName = parts[parts.length - 1];
      if (parentLastName && parentLastName !== currentLastName) return parentLastName;
    }
  }
  return null;
}

interface EditMemberModalProps {
  member: FamilyMember | null; // null = adding new member
  allMembers: FamilyMember[];
  onClose: () => void;
  onSave: () => void;
}

export default function EditMemberModal({ member, allMembers, onClose, onSave }: EditMemberModalProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isDeceased, setIsDeceased] = useState(!!member?.deathDate);
  // Track if user has manually edited maiden name - once touched, don't auto-derive
  // For existing members, always consider it "touched" so we never auto-derive (preserves user's choice)
  // Auto-derive only applies to NEW members being created
  const [maidenNameTouched, setMaidenNameTouched] = useState(!!member);
  const [formData, setFormData] = useState({
    firstName: member?.firstName || '',
    middleName: member?.middleName || '',
    lastName: member?.lastName || '',
    maidenName: member?.maidenName || '',
    previousName: member?.previousName || '',
    gender: (member?.gender || 'male') as 'male' | 'female',
    birthDate: member?.birthDate || '',
    deathDate: member?.deathDate || '',
    deathAfterSunset: member?.deathAfterSunset || false,
    birthPlace: member?.birthPlace || '',
    deathPlace: member?.deathPlace || '',
    burial: burialForm(member),
    hideFromMap: member?.hideFromMap || false,
    marriageDate: member?.marriageDate || '',
    photoUrl: member?.photoUrl || '',
    biography: member?.biography || '',
    spouseId: member?.spouseId || '',
    spouseName: member?.spouseName || '',
    previousSpouseId: member?.previousSpouseId || '',
    previousSpouseName: member?.previousSpouseName || '',
    previousMarriageDate: member?.previousMarriageDate || '',
    parentIds: member?.parentIds || [] as string[],
    parentNames: member?.parentNames || [] as string[],
    email: member?.email || '',
    phone: member?.phone || '',
    cell: member?.cell || '',
    fax: member?.fax || '',
    address: {
      street: member?.address?.street || '',
      city: member?.address?.city || '',
      state: member?.address?.state || '',
      zip: member?.address?.zip || '',
      country: member?.address?.country || '',
    },
  });

  // Update deceased state when a different member record arrives while the
  // form is open. Adjusted during render rather than in an effect
  // (https://react.dev/learn/you-might-not-need-an-effect#adjusting-some-state-when-a-prop-changes).
  const [shownMember, setShownMember] = useState(member);
  if (member !== shownMember) {
    setShownMember(member);
    if (member?.deathDate) setIsDeceased(true);
  }

  // Auto-derive maiden name from parents if not already set and user hasn't
  // touched it. Only applies to MARRIED people (have a spouse set). Once set,
  // the field is no longer empty, so this runs at most once per derivation.
  if (!maidenNameTouched && !formData.maidenName) {
    const derived = deriveMaidenName(formData, allMembers);
    if (derived) setFormData(prev => ({ ...prev, maidenName: derived }));
  }

  // Extract unique birthplaces for autocomplete
  const uniqueBirthplaces = useMemo(() => {
    const places = allMembers
      .map(m => m.birthPlace)
      .filter((place): place is string => !!place && place.trim() !== '')
      .map(place => place.trim());
    return [...new Set(places)].sort();
  }, [allMembers]);

  // Places already used anywhere (birth, death, burial) for the death/burial autocompletes
  const uniquePlaces = useMemo(() => {
    const places = allMembers
      .flatMap(m => [m.birthPlace, m.deathPlace, formatBurialTown(effectiveBurial(m))])
      .filter((place): place is string => !!place && place.trim() !== '')
      .map(place => place.trim());
    return [...new Set(places)].sort();
  }, [allMembers]);

  // Cemeteries already recorded, with the town each is in (for the autocomplete)
  const knownCemeteries = useMemo(() => {
    const byName = new Map<string, BurialInfo>();
    for (const m of allMembers) {
      const b = effectiveBurial(m);
      if (b?.cemetery && !byName.has(b.cemetery)) byName.set(b.cemetery, b);
    }
    return byName;
  }, [allMembers]);

  function setBurial(field: keyof BurialInfo, value: string) {
    setFormData(prev => {
      const next = { ...prev.burial, [field]: value };
      // Picking a known cemetery fills in its town when that is still empty
      const known = field === 'cemetery' ? knownCemeteries.get(value) : undefined;
      if (known && !next.city && !next.region && !next.country) {
        next.city = known.city ?? '';
        next.region = known.region ?? '';
        next.country = known.country ?? '';
      }
      return { ...prev, burial: next };
    });
  }

  function getMemberName(id: string): string {
    const m = allMembers.find(m => m.id === id);
    if (!m) return 'Unknown';
    return m.middleName
      ? `${m.firstName} ${m.middleName} ${m.lastName}`
      : `${m.firstName} ${m.lastName}`;
  }

  // Handle spouse selection (existing member or new name)
  function handleSpouseChange(memberId: string, newMemberName?: string) {
    if (memberId === '__NEW__' && newMemberName) {
      // User entered a name not in the tree - save as spouseName
      setFormData({ ...formData, spouseId: '', spouseName: newMemberName });
    } else if (memberId) {
      // Selected an existing member
      setFormData({ ...formData, spouseId: memberId, spouseName: '' });
    } else {
      // Cleared
      setFormData({ ...formData, spouseId: '', spouseName: '' });
    }
  }

  // Handle previous spouse selection (existing member or new name)
  function handlePreviousSpouseChange(memberId: string, newMemberName?: string) {
    if (memberId === '__NEW__' && newMemberName) {
      setFormData({ ...formData, previousSpouseId: '', previousSpouseName: newMemberName });
    } else if (memberId) {
      setFormData({ ...formData, previousSpouseId: memberId, previousSpouseName: '' });
    } else {
      setFormData({ ...formData, previousSpouseId: '', previousSpouseName: '', previousMarriageDate: '' });
    }
  }

  // Handle adding a parent (existing member or new name)
  function handleAddParent(memberId: string, newMemberName?: string) {
    if (memberId === '__NEW__' && newMemberName) {
      // User entered a name not in the tree - add to parentNames
      if (!formData.parentNames.includes(newMemberName)) {
        setFormData({ ...formData, parentNames: [...formData.parentNames, newMemberName] });
      }
    } else if (memberId) {
      // Selected an existing member - add to parentIds
      if (!formData.parentIds.includes(memberId)) {
        setFormData({ ...formData, parentIds: [...formData.parentIds, memberId] });
      }
    }
  }

  // Remove a parent by ID
  function handleRemoveParentId(parentId: string) {
    setFormData({ ...formData, parentIds: formData.parentIds.filter(id => id !== parentId) });
  }

  // Remove a parent by name
  function handleRemoveParentName(parentName: string) {
    setFormData({ ...formData, parentNames: formData.parentNames.filter(name => name !== parentName) });
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);

    try {
      const submitData = {
        ...formData,
        deathDate: isDeceased ? formData.deathDate : '',
        deathAfterSunset: isDeceased ? formData.deathAfterSunset : false,
        deathPlace: isDeceased ? formData.deathPlace : '',
        burial: isDeceased ? formData.burial : null,
      };

      if (member) {
        // Update existing member
        const response = await authFetch('/api/family', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            memberId: member.id,
            ...submitData,
          }),
        });

        if (!response.ok) {
          const data = await response.json();
          throw new Error(data.error || 'Failed to update family member');
        }
      } else {
        // Create new member
        const response = await authFetch('/api/family', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(submitData),
        });

        if (!response.ok) {
          const data = await response.json();
          throw new Error(data.error || 'Failed to create family member');
        }
      }

      onSave();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  async function handleDelete() {
    if (!member) return;
    if (!confirm('Are you sure you want to delete this family member? This action cannot be undone.')) {
      return;
    }

    setLoading(true);
    try {
      const response = await authFetch(`/api/family?memberId=${member.id}`, {
        method: 'DELETE',
      });

      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.error || 'Failed to delete family member');
      }

      onSave();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-content max-w-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="p-6">
          <div className="flex justify-between items-start mb-6">
            <h2 className="text-2xl font-display">
              {member ? 'Edit Family Member' : 'Add New Family Member'}
            </h2>
            <button
              onClick={onClose}
              className="text-text/50 hover:text-text text-2xl leading-none"
            >
              ×
            </button>
          </div>

          {error && (
            <div className="mb-4 p-4 rounded-lg bg-red-100 border border-red-400 text-red-700">
              {error}
            </div>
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

            <div className="grid grid-cols-3 gap-4">
              <div>
                <label className="block text-sm font-ui font-semibold mb-2">Maiden Name</label>
                <input
                  type="text"
                  value={formData.maidenName}
                  onChange={(e) => {
                    setMaidenNameTouched(true);
                    setFormData({ ...formData, maidenName: e.target.value });
                  }}
                  className="input"
                  placeholder="Before marriage"
                />
              </div>
              <div>
                <label className="block text-sm font-ui font-semibold mb-2">Previous Name</label>
                <input
                  type="text"
                  value={formData.previousName}
                  onChange={(e) => setFormData({ ...formData, previousName: e.target.value })}
                  className="input"
                  placeholder="Before name change"
                />
              </div>
              <div>
                <label className="block text-sm font-ui font-semibold mb-2">Gender *</label>
                <select
                  value={formData.gender}
                  onChange={(e) => setFormData({ ...formData, gender: e.target.value as 'male' | 'female' })}
                  className="input"
                  required
                >
                  <option value="male">Male</option>
                  <option value="female">Female</option>
                </select>
              </div>
            </div>

            {/* Dates */}
            <div className="border-t pt-4">
              <h3 className="font-ui font-semibold text-lg mb-3">Dates</h3>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-ui font-semibold mb-2">Birth Date</label>
                  <input
                    type="date"
                    value={formData.birthDate}
                    onChange={(e) => setFormData({ ...formData, birthDate: e.target.value })}
                    className="input"
                  />
                </div>
                <div>
                  <div className="flex items-center gap-3 mb-2">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={isDeceased}
                        onChange={(e) => {
                          setIsDeceased(e.target.checked);
                          // Clear deathDate when unchecking deceased
                          if (!e.target.checked) setFormData(prev => (prev.deathDate ? { ...prev, deathDate: '' } : prev));
                        }}
                        className="w-4 h-4 rounded border-gray-300 text-primary focus:ring-primary"
                      />
                      <span className="text-sm font-ui font-semibold">Deceased</span>
                    </label>
                  </div>
                  {isDeceased && (
                    <input
                      type="date"
                      value={formData.deathDate}
                      onChange={(e) => setFormData({ ...formData, deathDate: e.target.value })}
                      className="input"
                      placeholder="Death date"
                    />
                  )}
                </div>
              </div>
              {isEnabled('jewishCalendar') && isDeceased && formData.deathDate && (
                <div className="mt-3 p-3 rounded-lg bg-amber-50 border border-amber-200 space-y-2">
                  <label className="block text-sm font-ui font-semibold">Time of Passing</label>
                  <p className="text-xs text-text/60">
                    The Hebrew day begins at sunset. If the passing was after sunset, the
                    yahrzeit is observed on the next Hebrew date.
                  </p>
                  <div className="flex gap-4">
                    <label className="flex items-center gap-2 cursor-pointer text-sm">
                      <input
                        type="radio"
                        name="deathAfterSunset"
                        checked={!formData.deathAfterSunset}
                        onChange={() => setFormData({ ...formData, deathAfterSunset: false })}
                      />
                      Before sunset
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer text-sm">
                      <input
                        type="radio"
                        name="deathAfterSunset"
                        checked={formData.deathAfterSunset}
                        onChange={() => setFormData({ ...formData, deathAfterSunset: true })}
                      />
                      After sunset
                    </label>
                  </div>
                  {(() => {
                    try {
                      const hd = getHebrewDeathDate(formData.deathDate, formData.deathAfterSunset);
                      const next = getNextYahrzeit({
                        ...(member || {}),
                        deathDate: formData.deathDate,
                        deathAfterSunset: formData.deathAfterSunset,
                      } as FamilyMember);
                      return (
                        <p className="text-xs text-text/70">
                          🕯️ Hebrew date of passing: <strong>{formatHebrewDate(hd)} {hd.getFullYear()}</strong>
                          {next && (
                            <> • Next yahrzeit: <strong>{next.hebrewDate}</strong> ({new Date(next.date + 'T00:00:00').toLocaleDateString()})</>
                          )}
                        </p>
                      );
                    } catch {
                      return null;
                    }
                  })()}
                </div>
              )}
            </div>

            {/* Additional Info */}
            <div className="border-t pt-4">
              <h3 className="font-ui font-semibold text-lg mb-3">Additional Information</h3>
              <div className="space-y-3">
                <Autocomplete
                  label="Birth Place"
                  value={formData.birthPlace}
                  onChange={(value) => setFormData({ ...formData, birthPlace: value })}
                  suggestions={uniqueBirthplaces}
                  placeholder="e.g., Brooklyn, NY, USA"
                  helpText="Format: City, State/Region, Country"
                />

                {isDeceased && (
                  <Autocomplete
                    label="Place of Passing"
                    value={formData.deathPlace}
                    onChange={(value) => setFormData({ ...formData, deathPlace: value })}
                    suggestions={uniquePlaces}
                    placeholder="e.g., Boca Raton, FL, USA"
                    helpText="City, State/Region, Country"
                  />
                )}

                {isDeceased && (
                  <fieldset className="border rounded-lg p-3 space-y-3">
                    <legend className="px-1 font-ui font-semibold text-sm">Burial{isEnabled('jewishCalendar') ? ' (for yahrzeit visits)' : ''}</legend>
                    <Autocomplete
                      label="Cemetery"
                      value={formData.burial.cemetery}
                      onChange={(value) => setBurial('cemetery', value)}
                      suggestions={[...knownCemeteries.keys()].sort()}
                      placeholder="e.g., Oak Hill Cemetery"
                    />
                    <div className="grid grid-cols-3 gap-3">
                      {([
                        ['city', 'City', 'Queens'],
                        ['region', 'State / Region', 'NY'],
                        ['country', 'Country', 'USA'],
                      ] as const).map(([field, label, placeholder]) => (
                        <div key={field}>
                          <label className="block text-sm font-ui font-semibold mb-1">{label}</label>
                          <input
                            type="text"
                            value={formData.burial[field]}
                            onChange={(e) => setBurial(field, e.target.value)}
                            placeholder={placeholder}
                            className="input"
                          />
                        </div>
                      ))}
                    </div>
                    <div className="grid grid-cols-3 gap-3">
                      {([
                        ['section', 'Section / Block'],
                        ['row', 'Row'],
                        ['plot', 'Plot / Grave #'],
                      ] as const).map(([field, label]) => (
                        <div key={field}>
                          <label className="block text-sm font-ui font-semibold mb-1">{label}</label>
                          <input
                            type="text"
                            value={formData.burial[field]}
                            onChange={(e) => setBurial(field, e.target.value)}
                            className="input"
                          />
                        </div>
                      ))}
                    </div>
                    <div>
                      <label className="block text-sm font-ui font-semibold mb-1">{isEnabled('jewishCalendar') ? 'Hebrew name on the stone' : 'Name on the stone'}</label>
                      <input
                        type="text"
                        dir="auto"
                        value={formData.burial.hebrewName}
                        onChange={(e) => setBurial('hebrewName', e.target.value)}
                        placeholder={isEnabled('jewishCalendar') ? 'e.g., אברהם בן יצחק' : 'As written on the stone'}
                        className="input"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-ui font-semibold mb-1">Notes / directions</label>
                      <textarea
                        value={formData.burial.notes}
                        onChange={(e) => setBurial('notes', e.target.value)}
                        rows={2}
                        placeholder="e.g., Enter by the north gate; society plot of the Lodzer Verein"
                        className="input"
                      />
                    </div>
                    {isEnabled('map') && <p className="text-xs text-text/50">The map shows the cemetery&apos;s city only, never the plot.</p>}
                  </fieldset>
                )}

                <label className="flex items-center gap-2 cursor-pointer text-sm">
                  <input
                    type="checkbox"
                    checked={formData.hideFromMap}
                    onChange={(e) => setFormData({ ...formData, hideFromMap: e.target.checked })}
                    className="w-4 h-4 rounded border-gray-300 text-primary focus:ring-primary"
                  />
                  <span className="font-ui font-semibold">{isEnabled('map') ? 'Hide from the family map' : 'Hide the street address from other members'}</span>
                  <span className="text-xs text-text/50">{isEnabled('map') ? '(also hides the street address and zip code from other members; the city still shows)' : '(and the zip code; the city still shows)'}</span>
                </label>

                <div>
                  <label className="block text-sm font-ui font-semibold mb-2">Photo URL</label>
                  <input
                    type="url"
                    value={formData.photoUrl}
                    onChange={(e) => setFormData({ ...formData, photoUrl: e.target.value })}
                    className="input"
                    placeholder="https://..."
                  />
                </div>

                <div>
                  <label className="block text-sm font-ui font-semibold mb-2">Biography</label>
                  {formData.biography ? (
                    <div className="bg-gray-50 border border-gray-200 rounded-lg p-3 text-sm text-text/70 min-h-[100px]">
                      {formData.biography}
                    </div>
                  ) : (
                    <div className="bg-gray-50 border border-gray-200 rounded-lg p-3 text-sm text-text/50 italic min-h-[60px]">
                      No biography yet
                    </div>
                  )}
                  <p className="text-xs text-text/50 mt-1">
                    Biographies are auto-generated. Use the Biography Update Tool in the admin panel to regenerate.
                  </p>
                </div>
              </div>
            </div>

            {/* Relationships */}
            <div className="border-t pt-4">
              <h3 className="font-ui font-semibold text-lg mb-3">Relationships</h3>
              <div className="space-y-3">
                {/* Current Spouse */}
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <MemberCombobox
                      label="Spouse"
                      value={formData.spouseId}
                      onChange={handleSpouseChange}
                      members={allMembers}
                      excludeIds={member ? [member.id] : []}
                      placeholder="Search or add name..."
                      helpText={formData.spouseName && !formData.spouseId ? `(not in tree)` : undefined}
                      allowCreate={true}
                      initialName={formData.spouseName}
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-ui font-semibold mb-2">Wedding Date</label>
                    <input
                      type="date"
                      value={formData.marriageDate}
                      onChange={(e) => setFormData({ ...formData, marriageDate: e.target.value })}
                      className="input"
                      disabled={!formData.spouseId && !formData.spouseName}
                    />
                    {!formData.spouseId && !formData.spouseName && (
                      <p className="text-xs text-text/50 mt-1">Select a spouse first</p>
                    )}
                  </div>
                </div>

                {/* Previous Spouse (for remarriage cases) */}
                <div className="grid grid-cols-2 gap-4 pt-2 border-t border-dashed">
                  <div>
                    <MemberCombobox
                      label="Previous Spouse"
                      value={formData.previousSpouseId}
                      onChange={handlePreviousSpouseChange}
                      members={allMembers}
                      excludeIds={member ? [member.id] : []}
                      placeholder="If remarried..."
                      helpText={formData.previousSpouseName && !formData.previousSpouseId ? `(not in tree)` : 'For widowed/divorced'}
                      allowCreate={true}
                      initialName={formData.previousSpouseName}
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-ui font-semibold mb-2">Previous Wedding Date</label>
                    <input
                      type="date"
                      value={formData.previousMarriageDate}
                      onChange={(e) => setFormData({ ...formData, previousMarriageDate: e.target.value })}
                      className="input"
                      disabled={!formData.previousSpouseId && !formData.previousSpouseName}
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-ui font-semibold mb-2">Parents</label>

                  {/* Show selected parents as removable tags */}
                  {(formData.parentIds.length > 0 || formData.parentNames.length > 0) && (
                    <div className="flex flex-wrap gap-2 mb-2">
                      {formData.parentIds.map(id => (
                        <span
                          key={id}
                          className="inline-flex items-center gap-1 px-2 py-1 bg-primary/10 text-primary rounded-lg text-sm"
                        >
                          {getMemberName(id)}
                          <button
                            type="button"
                            onClick={() => handleRemoveParentId(id)}
                            className="hover:text-red-500 font-bold"
                          >
                            ×
                          </button>
                        </span>
                      ))}
                      {formData.parentNames.map(name => (
                        <span
                          key={name}
                          className="inline-flex items-center gap-1 px-2 py-1 bg-amber-100 text-amber-700 rounded-lg text-sm"
                        >
                          {name}
                          <button
                            type="button"
                            onClick={() => handleRemoveParentName(name)}
                            className="hover:text-red-500 font-bold"
                          >
                            ×
                          </button>
                        </span>
                      ))}
                    </div>
                  )}

                  {/* Add parent combobox */}
                  <MemberCombobox
                    value=""
                    onChange={handleAddParent}
                    members={allMembers}
                    excludeIds={member ? [member.id, ...formData.parentIds] : formData.parentIds}
                    placeholder="Search or add parent name..."
                    helpText="Select from tree or type a name"
                    allowCreate={true}
                  />
                </div>
              </div>
            </div>

            <div className="flex gap-3 pt-4 border-t">
              <button type="submit" disabled={loading} className="btn-primary flex-1">
                {loading ? 'Saving...' : member ? 'Update Member' : 'Create Member'}
              </button>
              {member && (
                <button
                  type="button"
                  onClick={handleDelete}
                  disabled={loading}
                  className="px-4 py-2 bg-red-100 border-2 border-red-400 text-red-700 rounded-lg hover:bg-red-500 hover:text-white transition-all font-ui font-semibold"
                >
                  Delete
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                className="btn-outline flex-1"
              >
                Cancel
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
