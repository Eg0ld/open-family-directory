'use client';

import { useId, useMemo, useRef, useState } from 'react';
import type { FamilyMember } from '@/types';
import { searchMembers } from '@/lib/tree-search';

interface PersonSearchProps {
  members: FamilyMember[];
  /** Called with the person picked: the tree opens to them and shows their card. */
  onPick: (member: FamilyMember) => void;
}

function birthYear(member: FamilyMember): string {
  return member.birthDate ? member.birthDate.slice(0, 4) : '';
}

/** "Find a person": type part of any name, pick one, and the tree goes to them. */
export default function PersonSearch({ members, onPick }: PersonSearchProps) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const results = useMemo(() => searchMembers(members, query), [members, query]);

  function pick(member: FamilyMember) {
    setQuery('');
    setOpen(false);
    setActive(0);
    inputRef.current?.blur();
    onPick(member);
  }

  return (
    <div className="relative w-full sm:max-w-sm" data-testid="person-search">
      <label htmlFor={`${listId}-input`} className="sr-only">Find a person</label>
      <input
        ref={inputRef}
        id={`${listId}-input`}
        type="search"
        autoComplete="off"
        placeholder="Find a person by name"
        value={query}
        role="combobox"
        aria-expanded={open && results.length > 0}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && results[active] ? `${listId}-${results[active].id}` : undefined}
        onChange={(event) => {
          setQuery(event.target.value);
          setOpen(true);
          setActive(0);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            setActive((i) => Math.min(i + 1, results.length - 1));
          } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            setActive((i) => Math.max(i - 1, 0));
          } else if (event.key === 'Enter' && results[active]) {
            event.preventDefault();
            pick(results[active]);
          } else if (event.key === 'Escape') {
            setOpen(false);
          }
        }}
        className="w-full min-h-11 px-3 py-2 rounded-lg border border-gray-300 bg-white text-base sm:text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
      />
      {open && query.trim() !== '' && (
        <ul
          id={listId}
          role="listbox"
          className="absolute z-40 mt-1 w-full max-h-80 overflow-y-auto rounded-lg border border-gray-200 bg-white shadow-lg"
        >
          {results.length === 0 ? (
            <li className="px-3 py-3 text-sm text-text/60">No one by that name</li>
          ) : (
            results.map((member, index) => (
              <li
                key={member.id}
                id={`${listId}-${member.id}`}
                role="option"
                aria-selected={index === active}
                onMouseDown={(event) => {
                  event.preventDefault();
                  pick(member);
                }}
                onMouseEnter={() => setActive(index)}
                className={`px-3 py-3 cursor-pointer ${index === active ? 'bg-primary/10' : ''}`}
              >
                <span className="font-medium">
                  {[member.firstName, member.middleName, member.lastName].filter(Boolean).join(' ')}
                </span>
                {member.maidenName && <span className="italic text-text/60"> née {member.maidenName}</span>}
                {birthYear(member) && <span className="text-text/60"> · {birthYear(member)}</span>}
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}
