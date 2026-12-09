'use client';

import { useState, useRef, useEffect, useMemo } from 'react';
import type { FamilyMember } from '@/types';

interface MemberComboboxProps {
  value: string;
  onChange: (memberId: string, newMemberName?: string) => void;
  members: FamilyMember[];
  excludeIds?: string[];
  placeholder?: string;
  label?: string;
  helpText?: string;
  allowCreate?: boolean;
  initialName?: string;
  linkedUserMap?: Map<string, string>; // Map of memberId -> userName for showing already-linked members
}

export default function MemberCombobox({
  value,
  onChange,
  members,
  excludeIds = [],
  placeholder = 'Search or type a name...',
  label,
  helpText,
  allowCreate = true,
  initialName = '',
  linkedUserMap,
}: MemberComboboxProps) {
  const [inputValue, setInputValue] = useState(initialName);
  const [isOpen, setIsOpen] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Get the selected member's display name
  const selectedMember = useMemo(() => {
    if (!value) return null;
    return members.find(m => m.id === value);
  }, [value, members]);

  // Initialize input value from selected member or initialName
  useEffect(() => {
    if (selectedMember) {
      const displayName = selectedMember.middleName
        ? `${selectedMember.firstName} ${selectedMember.middleName} ${selectedMember.lastName}`
        : `${selectedMember.firstName} ${selectedMember.lastName}`;
      setInputValue(displayName);
    } else if (initialName) {
      setInputValue(initialName);
    } else if (!value) {
      setInputValue('');
    }
  }, [selectedMember, value, initialName]);

  // Filter and sort members based on input
  const filteredMembers = useMemo(() => {
    const searchTerm = inputValue.toLowerCase().trim();

    return members
      .filter(m => {
        // Exclude specified IDs
        if (excludeIds.includes(m.id)) return false;

        // Filter by search term
        if (!searchTerm) return true;

        const fullName = `${m.firstName} ${m.middleName || ''} ${m.lastName}`.toLowerCase();
        const simpleName = `${m.firstName} ${m.lastName}`.toLowerCase();

        return fullName.includes(searchTerm) || simpleName.includes(searchTerm);
      })
      .sort((a, b) => {
        const aName = `${a.firstName} ${a.lastName}`.toLowerCase();
        const bName = `${b.firstName} ${b.lastName}`.toLowerCase();
        const searchLower = searchTerm.toLowerCase();

        // Prioritize names that start with the search term
        const aStarts = aName.startsWith(searchLower);
        const bStarts = bName.startsWith(searchLower);
        if (aStarts && !bStarts) return -1;
        if (!aStarts && bStarts) return 1;

        return aName.localeCompare(bName);
      })
      .slice(0, 10); // Limit suggestions
  }, [members, inputValue, excludeIds]);

  // Check if input matches any existing member exactly
  const exactMatch = useMemo(() => {
    const searchTerm = inputValue.toLowerCase().trim();
    if (!searchTerm) return null;

    return members.find(m => {
      const fullName = `${m.firstName} ${m.middleName || ''} ${m.lastName}`.toLowerCase().trim();
      const simpleName = `${m.firstName} ${m.lastName}`.toLowerCase();
      return fullName === searchTerm || simpleName === searchTerm;
    });
  }, [members, inputValue]);

  // Check if we should show "Add new" option
  const showAddNew = useMemo(() => {
    if (!allowCreate) return false;
    const trimmed = inputValue.trim();
    if (!trimmed) return false;
    if (trimmed.split(/\s+/).length < 2) return false; // Need at least first and last name
    if (exactMatch) return false; // Already exists
    return true;
  }, [allowCreate, inputValue, exactMatch]);

  // Close dropdown when clicking outside
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (wrapperRef.current && !wrapperRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setInputValue(e.target.value);
    setIsOpen(true);
    setHighlightedIndex(-1);

    // Clear selection if input changes from selected value
    if (value && selectedMember) {
      const displayName = selectedMember.middleName
        ? `${selectedMember.firstName} ${selectedMember.middleName} ${selectedMember.lastName}`
        : `${selectedMember.firstName} ${selectedMember.lastName}`;
      if (e.target.value !== displayName) {
        onChange(''); // Clear the selection
      }
    }
  };

  const handleSelectMember = (member: FamilyMember) => {
    const displayName = member.middleName
      ? `${member.firstName} ${member.middleName} ${member.lastName}`
      : `${member.firstName} ${member.lastName}`;
    setInputValue(displayName);
    onChange(member.id);
    setIsOpen(false);
    inputRef.current?.focus();
  };

  const handleAddNew = () => {
    const trimmed = inputValue.trim();
    onChange('__NEW__', trimmed); // Special marker to indicate new member
    setIsOpen(false);
  };

  const handleClear = () => {
    setInputValue('');
    onChange('');
    inputRef.current?.focus();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    const totalOptions = filteredMembers.length + (showAddNew ? 1 : 0);

    if (!isOpen) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        setIsOpen(true);
        e.preventDefault();
      }
      return;
    }

    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        setHighlightedIndex(prev => (prev < totalOptions - 1 ? prev + 1 : prev));
        break;
      case 'ArrowUp':
        e.preventDefault();
        setHighlightedIndex(prev => (prev > 0 ? prev - 1 : -1));
        break;
      case 'Enter':
        e.preventDefault();
        if (highlightedIndex >= 0) {
          if (highlightedIndex < filteredMembers.length) {
            const member = filteredMembers[highlightedIndex];
            const isLinked = linkedUserMap?.get(member.id);
            if (!isLinked) {
              handleSelectMember(member);
            }
          } else if (showAddNew) {
            handleAddNew();
          }
        } else {
          setIsOpen(false);
        }
        break;
      case 'Escape':
        setIsOpen(false);
        break;
      case 'Tab':
        setIsOpen(false);
        break;
    }
  };

  const getMemberDisplayInfo = (member: FamilyMember) => {
    const name = member.middleName
      ? `${member.firstName} ${member.middleName} ${member.lastName}`
      : `${member.firstName} ${member.lastName}`;

    const birthYear = member.birthDate?.split('-')[0];
    const isDeceased = !!member.deathDate;

    return { name, birthYear, isDeceased };
  };

  return (
    <div ref={wrapperRef} className="relative">
      {label && (
        <label className="block text-sm font-ui font-semibold mb-2">{label}</label>
      )}
      <div className="relative">
        <input
          ref={inputRef}
          type="text"
          value={inputValue}
          onChange={handleInputChange}
          onFocus={() => setIsOpen(true)}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          className="input pr-8"
          autoComplete="off"
        />
        {(value || inputValue) && (
          <button
            type="button"
            onClick={handleClear}
            className="absolute right-2 top-1/2 -translate-y-1/2 text-text/40 hover:text-text/70 transition-colors"
            title="Clear"
          >
            ×
          </button>
        )}
      </div>
      {helpText && (
        <p className="text-xs text-text/50 mt-1">{helpText}</p>
      )}

      {isOpen && (filteredMembers.length > 0 || showAddNew) && (
        <ul className="absolute z-50 w-full mt-1 bg-white border border-accent/30 rounded-lg shadow-lg max-h-60 overflow-y-auto">
          {filteredMembers.map((member, index) => {
            const { name, birthYear, isDeceased } = getMemberDisplayInfo(member);
            const linkedToUser = linkedUserMap?.get(member.id);
            const isDisabled = !!linkedToUser;
            return (
              <li
                key={member.id}
                onClick={() => !isDisabled && handleSelectMember(member)}
                className={`px-3 py-2 transition-colors ${
                  isDisabled
                    ? 'cursor-not-allowed bg-gray-50 opacity-60'
                    : index === highlightedIndex
                      ? 'cursor-pointer bg-primary/10 text-primary'
                      : 'cursor-pointer hover:bg-amber-50'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className={`text-sm font-ui ${isDeceased ? 'text-text/60' : ''}`}>
                    {name}
                    {isDeceased && <span className="ml-1 text-xs">🕯️</span>}
                  </span>
                  <div className="flex items-center gap-2">
                    {linkedToUser && (
                      <span className="text-xs text-red-600">
                        Already linked to {linkedToUser}
                      </span>
                    )}
                    {!linkedToUser && birthYear && (
                      <span className="text-xs text-text/40">b. {birthYear}</span>
                    )}
                  </div>
                </div>
              </li>
            );
          })}

          {showAddNew && (
            <li
              onClick={handleAddNew}
              className={`px-3 py-2 cursor-pointer transition-colors border-t border-gray-100 ${
                highlightedIndex === filteredMembers.length
                  ? 'bg-amber-50 text-amber-700'
                  : 'hover:bg-amber-50 text-amber-600'
              }`}
            >
              <div className="flex items-center gap-2">
                <span className="text-lg">+</span>
                <span className="text-sm font-ui">
                  Save "<strong>{inputValue.trim()}</strong>" <span className="text-amber-500">(name only, not in tree)</span>
                </span>
              </div>
            </li>
          )}
        </ul>
      )}

      {isOpen && filteredMembers.length === 0 && !showAddNew && inputValue.trim() && (
        <div className="absolute z-50 w-full mt-1 bg-white border border-accent/30 rounded-lg shadow-lg p-3">
          <p className="text-sm text-text/50">
            No members found. {allowCreate && 'Type a full name (first and last) to save as name only.'}
          </p>
        </div>
      )}
    </div>
  );
}
