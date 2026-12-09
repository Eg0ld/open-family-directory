import type { FamilyMember } from '@/types';

interface MemberWithRelations extends FamilyMember {
  spouse?: FamilyMember;
  parents: FamilyMember[];
  siblings: FamilyMember[];
  children: FamilyMember[];
}

// Format a date nicely (e.g., "June 25, 1929")
function formatDate(dateStr: string | undefined): string | null {
  if (!dateStr) return null;
  const date = new Date(dateStr + 'T00:00:00');
  if (isNaN(date.getTime())) return null;
  return date.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}

// Extract just the year from a date
function getYear(dateStr: string | undefined): string | null {
  if (!dateStr) return null;
  const match = dateStr.match(/^(\d{4})/);
  return match ? match[1] : null;
}

// Format a list of names nicely (e.g., "John, Jane, and Bob")
function formatNameList(names: string[]): string {
  if (names.length === 0) return '';
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`;
}

// Sort siblings by birth date (oldest to youngest)
function sortByBirthDate(members: FamilyMember[]): FamilyMember[] {
  return [...members].sort((a, b) => {
    if (!a.birthDate && !b.birthDate) return 0;
    if (!a.birthDate) return 1;
    if (!b.birthDate) return -1;
    return new Date(a.birthDate).getTime() - new Date(b.birthDate).getTime();
  });
}

// Determine birth order position among siblings
function getBirthOrderPosition(member: FamilyMember, siblings: FamilyMember[]): 'eldest' | 'youngest' | 'middle' | null {
  if (siblings.length === 0) return null;

  const allChildren = sortByBirthDate([member, ...siblings]);
  const position = allChildren.findIndex(m => m.id === member.id);

  if (position === 0) return 'eldest';
  if (position === allChildren.length - 1) return 'youngest';
  return 'middle';
}

// Generate a biography for a family member with relations
export function generateBiography(member: MemberWithRelations): string {
  const parts: string[] = [];
  const firstName = member.firstName;
  const pronoun = member.gender === 'male' ? 'He' : 'She';
  const possessive = member.gender === 'male' ? 'His' : 'Her';
  const isDeceased = !!member.deathDate;

  // Opening: Birth information
  const birthYear = getYear(member.birthDate);
  const birthDateFormatted = formatDate(member.birthDate);

  if (member.birthPlace && birthDateFormatted) {
    parts.push(`${firstName} was born on ${birthDateFormatted} in ${member.birthPlace}.`);
  } else if (birthDateFormatted) {
    parts.push(`${firstName} was born on ${birthDateFormatted}.`);
  } else if (member.birthPlace) {
    parts.push(`${firstName} was born in ${member.birthPlace}.`);
  }

  // Parents with birth order - combine member parents and name-only parents
  const parentNamesFromMembers = member.parents.map(p => `${p.firstName} ${p.lastName}`);
  const parentNamesFromStrings = member.parentNames || [];
  const allParentNames = [...parentNamesFromMembers, ...parentNamesFromStrings];

  if (allParentNames.length > 0) {
    const birthOrder = getBirthOrderPosition(member, member.siblings);
    const totalChildren = member.siblings.length + 1;

    let childDescription = 'the child';
    if (birthOrder && totalChildren > 1) {
      if (birthOrder === 'eldest') {
        childDescription = `the eldest of ${totalChildren} children`;
      } else if (birthOrder === 'youngest') {
        childDescription = `the youngest of ${totalChildren} children`;
      } else {
        childDescription = `one of ${totalChildren} children`;
      }
    }

    if (allParentNames.length === 2) {
      parts.push(`${pronoun} ${isDeceased ? 'was' : 'is'} ${childDescription} of ${allParentNames[0]} and ${allParentNames[1]}.`);
    } else if (allParentNames.length === 1) {
      parts.push(`${possessive} parent ${isDeceased ? 'was' : 'is'} ${allParentNames[0]}.`);
    } else {
      // More than 2 parents (unlikely but handle gracefully)
      parts.push(`${possessive} parents ${isDeceased ? 'were' : 'are'} ${formatNameList(allParentNames)}.`);
    }
  }

  // Siblings (sorted by age, oldest to youngest) - use full names for clickable links
  if (member.siblings.length > 0) {
    const sortedSiblings = sortByBirthDate(member.siblings);
    const siblingFullNames = sortedSiblings.map(s => `${s.firstName} ${s.lastName}`);
    const siblingText = formatNameList(siblingFullNames);
    if (member.siblings.length === 1) {
      parts.push(`${possessive} sibling ${isDeceased ? 'was' : 'is'} ${siblingText}.`);
    } else {
      parts.push(`${possessive} siblings ${isDeceased ? 'were' : 'are'} ${siblingText}.`);
    }
  }

  // Marriage - use linked spouse member or spouseName string
  const spouseDisplayName = member.spouse
    ? `${member.spouse.firstName} ${member.spouse.lastName}`
    : member.spouseName;

  if (spouseDisplayName) {
    if (member.marriageDate) {
      const marriageDateFormatted = formatDate(member.marriageDate);
      if (marriageDateFormatted) {
        parts.push(`${pronoun} married ${spouseDisplayName} on ${marriageDateFormatted}.`);
      } else {
        parts.push(`${pronoun} ${isDeceased ? 'was' : 'is'} married to ${spouseDisplayName}.`);
      }
    } else {
      parts.push(`${pronoun} ${isDeceased ? 'was' : 'is'} married to ${spouseDisplayName}.`);
    }
  }

  // Children - use full names for clickable links
  if (member.children.length > 0) {
    const sortedChildren = sortByBirthDate(member.children);
    const childFullNames = sortedChildren.map(c => `${c.firstName} ${c.lastName}`);
    const childText = formatNameList(childFullNames);
    if (member.children.length === 1) {
      parts.push(`${pronoun} has ${member.children.length} child: ${childText}.`);
    } else {
      parts.push(`${pronoun} has ${member.children.length} children: ${childText}.`);
    }
  }

  // Death
  if (member.deathDate) {
    const deathDateFormatted = formatDate(member.deathDate);
    const deathYear = getYear(member.deathDate);
    const birthYearNum = birthYear ? parseInt(birthYear) : null;
    const deathYearNum = deathYear ? parseInt(deathYear) : null;
    const age = birthYearNum && deathYearNum ? deathYearNum - birthYearNum : null;

    if (deathDateFormatted) {
      if (age) {
        parts.push(`${pronoun} passed away on ${deathDateFormatted} at the age of ${age}.`);
      } else {
        parts.push(`${pronoun} passed away on ${deathDateFormatted}.`);
      }
    }
  }

  return parts.join(' ');
}

// Build member relations from a list of members
export function buildMemberRelations(member: FamilyMember, allMembers: FamilyMember[]): MemberWithRelations {
  const memberMap = new Map<string, FamilyMember>();
  allMembers.forEach(m => memberMap.set(m.id, m));

  // Get spouse
  const spouse = member.spouseId ? memberMap.get(member.spouseId) : undefined;

  // Get parents
  const parents = (member.parentIds || [])
    .map(pid => memberMap.get(pid))
    .filter((p): p is FamilyMember => !!p);

  // Get siblings (same parents)
  const siblings = allMembers.filter(m => {
    if (m.id === member.id) return false;
    if (!member.parentIds || member.parentIds.length === 0) return false;
    if (!m.parentIds || m.parentIds.length === 0) return false;
    // Share at least one parent
    return m.parentIds.some(pid => member.parentIds!.includes(pid));
  });

  // Get children
  const children = allMembers.filter(m =>
    m.parentIds?.includes(member.id)
  );

  return {
    ...member,
    spouse,
    parents,
    siblings,
    children,
  };
}

// Generate and update biographies for all members
export async function updateAllBiographies(
  adminDb: any,
  systemUserId: string = 'system-cron'
): Promise<{ updated: number; errors: string[] }> {
  const now = new Date().toISOString();
  let updated = 0;
  const errors: string[] = [];

  try {
    // Get all family members
    const membersSnapshot = await adminDb.collection('familyMembers').get();
    const dbMembers: FamilyMember[] = membersSnapshot.docs.map((doc: any) => ({
      id: doc.id,
      ...doc.data(),
    })) as FamilyMember[];

    // Generate and update biographies for each member
    for (const member of dbMembers) {
      try {
        const memberWithRelations = buildMemberRelations(member, dbMembers);
        const newBiography = generateBiography(memberWithRelations);

        // Only update if biography has changed
        if (member.biography !== newBiography) {
          await adminDb.collection('familyMembers').doc(member.id).update({
            biography: newBiography,
            updatedAt: now,
            updatedBy: systemUserId,
          });
          updated++;
        }
      } catch (err: any) {
        errors.push(`Failed to update ${member.firstName} ${member.lastName}: ${err.message}`);
      }
    }

    return { updated, errors };
  } catch (err: any) {
    errors.push(`Failed to fetch members: ${err.message}`);
    return { updated, errors };
  }
}
