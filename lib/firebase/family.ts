import { collection, getDocs, doc, getDoc, addDoc, updateDoc, deleteDoc, query, orderBy } from 'firebase/firestore';
import { db } from './config';
import type { FamilyMember, FamilyTree } from '@/types';
import { parseLocalDate, ageOnNextBirthday } from '@/lib/dates';

// Get all family members
export async function getAllFamilyMembers(): Promise<FamilyMember[]> {
  const membersRef = collection(db, 'familyMembers');
  const q = query(membersRef, orderBy('firstName'));
  const snapshot = await getDocs(q);

  return snapshot.docs.map(doc => ({
    id: doc.id,
    ...doc.data(),
  })) as FamilyMember[];
}

// Get a single family member by ID
export async function getFamilyMember(id: string): Promise<FamilyMember | null> {
  const docRef = doc(db, 'familyMembers', id);
  const docSnap = await getDoc(docRef);

  if (docSnap.exists()) {
    return {
      id: docSnap.id,
      ...docSnap.data(),
    } as FamilyMember;
  }

  return null;
}

// Add a new family member
export async function addFamilyMember(member: Omit<FamilyMember, 'id'>): Promise<string> {
  const membersRef = collection(db, 'familyMembers');
  const docRef = await addDoc(membersRef, member);
  return docRef.id;
}

// Update a family member
export async function updateFamilyMember(id: string, data: Partial<FamilyMember>): Promise<void> {
  const docRef = doc(db, 'familyMembers', id);
  await updateDoc(docRef, data);
}

// Delete a family member
export async function deleteFamilyMember(id: string): Promise<void> {
  const docRef = doc(db, 'familyMembers', id);
  await deleteDoc(docRef);
}

// Get birthdays in a specific month
// Excludes members with placeholder dates (January 1st) indicating unknown exact birthday
export function getBirthdaysInMonth(members: FamilyMember[], month: number) {
  return members
    .filter(member => {
      if (!member.birthDate) return false;
      const birthDate = parseLocalDate(member.birthDate);
      // Exclude January 1st birthdays - these are placeholder dates for unknown exact birthdays
      if (birthDate.getMonth() === 0 && birthDate.getDate() === 1) return false;
      return birthDate.getMonth() === month;
    })
    .map(member => {
      const birthDate = parseLocalDate(member.birthDate!);
      const age = ageOnNextBirthday(birthDate, month);

      return {
        member,
        age,
        day: birthDate.getDate(),
      };
    })
    .sort((a, b) => a.day - b.day);
}

// Organize family members by lineage (family-based structure)
export function organizeFamilyTree(members: FamilyMember[]) {
  // Find patriarch/matriarch (members with no parents OR whose parents don't exist in database)
  const memberIds = new Set(members.map(m => m.id));
  const founders = members.filter(m => {
    // No parent IDs = founder
    if (!m.parentIds || m.parentIds.length === 0) return true;
    // Parent IDs exist but none of them are in the database = effective founder (broken links)
    const hasValidParent = m.parentIds.some(pid => memberIds.has(pid));
    return !hasValidParent;
  });

  // Build tree recursively with cycle detection
  function buildTree(person: FamilyMember, visited: Set<string> = new Set()): FamilyTree {
    // Prevent infinite recursion from circular parent-child relationships
    if (visited.has(person.id)) {
      console.warn(`Circular reference detected in tree for ${person.firstName} ${person.lastName} (${person.id})`);
      return {
        id: person.id,
        name: `${person.firstName} ${person.lastName} (circular ref)`,
        generation: 0,
        children: [],
        data: person,
      };
    }
    visited.add(person.id);

    const children = members.filter(m =>
      m.parentIds?.includes(person.id)
    );

    const spouse = person.spouseId ? members.find(m => m.id === person.spouseId) : undefined;

    return {
      id: person.id,
      name: `${person.firstName} ${person.lastName}`,
      generation: calculateGeneration(person, members),
      spouse: spouse ? {
        id: spouse.id,
        name: `${spouse.firstName} ${spouse.lastName}`,
        generation: calculateGeneration(spouse, members),
        children: [],
        data: spouse,
      } : undefined,
      children: children.map(child => buildTree(child, new Set(visited))),
      data: person,
    };
  }

  return founders.map(founder => buildTree(founder));
}

// Calculate generation (0 = founders, 1 = their children, etc.)
// Uses depth limit to prevent infinite recursion from circular references
function calculateGeneration(person: FamilyMember, allMembers: FamilyMember[], depth: number = 0): number {
  // Safety limit - no family tree should realistically be deeper than 20 generations
  if (depth > 20) {
    console.warn(`Max depth reached for ${person.firstName} ${person.lastName} - possible circular reference`);
    return depth;
  }

  if (!person.parentIds || person.parentIds.length === 0) {
    return 0; // Founder
  }

  const parent = allMembers.find(m => person.parentIds?.includes(m.id));
  if (!parent) {
    // Parent ID exists but parent not found - they were likely merged/deleted
    // Return 0 only if this is the first level (no valid ancestry found)
    // Otherwise, this person is as far back as we can trace
    return 0;
  }

  return calculateGeneration(parent, allMembers, depth + 1) + 1;
}
