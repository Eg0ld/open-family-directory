import { NextRequest } from 'next/server';
import { adminDb } from '@/lib/firebase/admin';
import { requireAdmin, requireAdminWithCsrf } from '@/lib/api-auth';
import { applyRateLimit } from '@/lib/upstash-rate-limit';
import { auditAction } from '@/lib/audit-log';
import type { FamilyMember } from '@/types';
import { featureOff } from '@/lib/feature-gate';

export const runtime = 'nodejs';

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
    if (!a.birthDate) return 1; // No date goes to end
    if (!b.birthDate) return -1;
    return new Date(a.birthDate).getTime() - new Date(b.birthDate).getTime();
  });
}

// Deduplicate family members by checking for name variations (e.g., "Alex" vs "Alex Jordan")
// This handles cases where database has duplicate entries with different name formats
function deduplicateMembers(members: FamilyMember[], excludeMember?: FamilyMember): FamilyMember[] {
  const seen = new Map<string, FamilyMember>();

  // Get the first name word to exclude (handles duplicate records with same name)
  const excludeFirstWord = excludeMember?.firstName.toLowerCase().split(' ')[0];

  // Sort by firstName length (prefer shorter names like "Alex" over "Alex Jordan")
  const sorted = [...members].sort((a, b) => a.firstName.length - b.firstName.length);

  for (const member of sorted) {
    // Get the first word of the first name for comparison
    const firstNameLower = member.firstName.toLowerCase().split(' ')[0];

    // Skip if this matches the member we want to exclude (by ID or by name)
    // This handles duplicate records like "Sam Rivera" and "Sam Lee Rivera"
    if (excludeMember && (member.id === excludeMember.id || firstNameLower === excludeFirstWord)) {
      continue;
    }

    // Skip if we already have someone with this first name word
    let isDuplicate = false;
    for (const [, existing] of seen) {
      const existingFirstWord = existing.firstName.toLowerCase().split(' ')[0];
      if (firstNameLower === existingFirstWord) {
        isDuplicate = true;
        break;
      }
    }

    if (!isDuplicate) {
      seen.set(member.id, member);
    }
  }

  return Array.from(seen.values());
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

// Generate a biography for a family member
function generateBiography(member: MemberWithRelations): string {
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

  // Parents with birth order (use deduplicated siblings for accurate count)
  if (member.parents.length > 0) {
    const parentNames = member.parents.map(p => `${p.firstName} ${p.lastName}`);
    const dedupedSiblings = deduplicateMembers(member.siblings, member);
    const birthOrder = getBirthOrderPosition(member, dedupedSiblings);
    const totalChildren = dedupedSiblings.length + 1;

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

    if (member.parents.length === 2) {
      parts.push(`${pronoun} ${isDeceased ? 'was' : 'is'} ${childDescription} of ${parentNames[0]} and ${parentNames[1]}.`);
    } else {
      parts.push(`${possessive} parent ${isDeceased ? 'was' : 'is'} ${parentNames[0]}.`);
    }
  }

  // Siblings (deduplicated and sorted by age, oldest to youngest)
  // Exclude the member themselves and deduplicate name variations
  const uniqueSiblings = deduplicateMembers(member.siblings, member);
  if (uniqueSiblings.length > 0) {
    const sortedSiblings = sortByBirthDate(uniqueSiblings);
    const siblingFirstNames = sortedSiblings.map(s => s.firstName);
    const siblingText = formatNameList(siblingFirstNames);
    if (uniqueSiblings.length === 1) {
      parts.push(`${possessive} sibling ${isDeceased ? 'was' : 'is'} ${siblingText}.`);
    } else {
      parts.push(`${possessive} siblings ${isDeceased ? 'were' : 'are'} ${siblingText}.`);
    }
  }

  // Marriage
  if (member.spouse) {
    const spouseName = `${member.spouse.firstName} ${member.spouse.lastName}`;
    // Note: We don't have wedding date in the FamilyMember type, but could add it
    parts.push(`${pronoun} ${isDeceased ? 'was' : 'is'} married to ${spouseName}.`);
  }

  // Children (deduplicated to handle name variations)
  const uniqueChildren = deduplicateMembers(member.children);
  if (uniqueChildren.length > 0) {
    const sortedChildren = sortByBirthDate(uniqueChildren);
    const childFirstNames = sortedChildren.map(c => c.firstName);
    const childText = formatNameList(childFirstNames);
    if (uniqueChildren.length === 1) {
      parts.push(`${pronoun} has ${uniqueChildren.length} child: ${childText}.`);
    } else {
      parts.push(`${pronoun} has ${uniqueChildren.length} children: ${childText}.`);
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

// GET - Preview generated biographies (Admin only)
export async function GET(request: NextRequest) {
  const off = featureOff('biographies');
  if (off) return off;

  // Apply rate limiting
  const { response: rateLimitResponse } = await applyRateLimit(request, 'standard');
  if (rateLimitResponse) return rateLimitResponse;

  const { response } = await requireAdmin(request);
  if (response) return response;

  try {
    const { searchParams } = new URL(request.url);
    const memberId = searchParams.get('memberId'); // Optional: generate for specific member

    // Get all family members from database
    const membersSnapshot = await adminDb.collection('familyMembers').get();
    const dbMembers: FamilyMember[] = membersSnapshot.docs.map((doc: any) => ({
      id: doc.id,
      ...doc.data(),
    })) as FamilyMember[];

    // Create lookup map
    const memberMap = new Map<string, FamilyMember>();
    dbMembers.forEach(m => memberMap.set(m.id, m));

    // Build relationships for each member
    const membersWithRelations: MemberWithRelations[] = dbMembers
      .filter(m => !memberId || m.id === memberId)
      .map(member => {
        // Get spouse
        const spouse = member.spouseId ? memberMap.get(member.spouseId) : undefined;

        // Get parents
        const parents = (member.parentIds || [])
          .map(pid => memberMap.get(pid))
          .filter((p): p is FamilyMember => !!p);

        // Get siblings (same parents)
        const siblings = dbMembers.filter(m => {
          if (m.id === member.id) return false;
          if (!member.parentIds || member.parentIds.length === 0) return false;
          if (!m.parentIds || m.parentIds.length === 0) return false;
          // Share at least one parent
          return m.parentIds.some(pid => member.parentIds!.includes(pid));
        });

        // Get children
        const children = dbMembers.filter(m =>
          m.parentIds?.includes(member.id)
        );

        return {
          ...member,
          spouse,
          parents,
          siblings,
          children,
        };
      });

    // Generate biographies
    const biographies = membersWithRelations.map(member => ({
      id: member.id,
      name: `${member.firstName} ${member.lastName}`,
      currentBiography: member.biography || null,
      generatedBiography: generateBiography(member),
      hasChanges: (member.biography || '') !== generateBiography(member),
    }));

    return Response.json({
      count: biographies.length,
      biographies,
    });
  } catch (error: any) {
    console.error('Error generating biographies:', error);
    return Response.json(
      { error: error.message || 'Failed to generate biographies' },
      { status: 500 }
    );
  }
}

// POST - Apply generated biographies to database (Admin only)
export async function POST(request: NextRequest) {
  const off = featureOff('biographies');
  if (off) return off;

  // Apply rate limiting
  const { response: rateLimitResponse } = await applyRateLimit(request, 'admin');
  if (rateLimitResponse) return rateLimitResponse;

  // Require admin authentication AND CSRF
  const { response, auth } = await requireAdminWithCsrf(request);
  if (response) return response;

  try {
    const body = await request.json();
    const { memberIds, overwriteExisting = false } = body;

    // Get all family members from database
    const membersSnapshot = await adminDb.collection('familyMembers').get();
    const dbMembers: FamilyMember[] = membersSnapshot.docs.map((doc: any) => ({
      id: doc.id,
      ...doc.data(),
    })) as FamilyMember[];

    // Create lookup map
    const memberMap = new Map<string, FamilyMember>();
    dbMembers.forEach(m => memberMap.set(m.id, m));

    // Filter to specified members or all
    const targetMembers = memberIds
      ? dbMembers.filter(m => memberIds.includes(m.id))
      : dbMembers;

    const batch = adminDb.batch();
    const updates: { id: string; name: string; biography: string }[] = [];
    const skipped: { id: string; name: string; reason: string }[] = [];

    for (const member of targetMembers) {
      // Skip if member has existing bio and we're not overwriting
      if (member.biography && !overwriteExisting) {
        skipped.push({
          id: member.id,
          name: `${member.firstName} ${member.lastName}`,
          reason: 'Has existing biography',
        });
        continue;
      }

      // Get spouse
      const spouse = member.spouseId ? memberMap.get(member.spouseId) : undefined;

      // Get parents
      const parents = (member.parentIds || [])
        .map(pid => memberMap.get(pid))
        .filter((p): p is FamilyMember => !!p);

      // Get siblings
      const siblings = dbMembers.filter(m => {
        if (m.id === member.id) return false;
        if (!member.parentIds || member.parentIds.length === 0) return false;
        if (!m.parentIds || m.parentIds.length === 0) return false;
        return m.parentIds.some(pid => member.parentIds!.includes(pid));
      });

      // Get children
      const children = dbMembers.filter(m =>
        m.parentIds?.includes(member.id)
      );

      const memberWithRelations: MemberWithRelations = {
        ...member,
        spouse,
        parents,
        siblings,
        children,
      };

      const biography = generateBiography(memberWithRelations);

      // Update in batch
      const docRef = adminDb.collection('familyMembers').doc(member.id);
      batch.update(docRef, {
        biography,
        updatedAt: new Date().toISOString(),
        updatedBy: auth.userId!,
      });

      updates.push({
        id: member.id,
        name: `${member.firstName} ${member.lastName}`,
        biography,
      });
    }

    // Commit all updates
    await batch.commit();

    await auditAction(request, { userId: auth.userId, email: auth.email }, 'biography.generate', {
      targetType: 'familyMember',
      details: { updated: updates.length, skipped: skipped.length, overwriteExisting: !!overwriteExisting },
    });

    return Response.json({
      success: true,
      updated: updates.length,
      skippedCount: skipped.length,
      updates,
      skipped,
    });
  } catch (error: any) {
    console.error('Error applying biographies:', error);
    return Response.json(
      { error: error.message || 'Failed to apply biographies' },
      { status: 500 }
    );
  }
}
