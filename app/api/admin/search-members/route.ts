import { NextRequest } from 'next/server';
import { getRequestDb } from '@/lib/tenant';
import { requireAdmin } from '@/lib/api-auth';
import { applyRateLimit } from '@/lib/upstash-rate-limit';
import type { FamilyMember } from '@/types';

export const runtime = 'nodejs';

// GET - Search family members by first name, DOB, or birthplace (Admin only)
export async function GET(request: NextRequest) {
  // Apply rate limiting
  const { response: rateLimitResponse } = await applyRateLimit(request, 'standard');
  if (rateLimitResponse) return rateLimitResponse;

  const { response } = await requireAdmin(request);
  if (response) return response;

  try {
    const db = await getRequestDb();
    const { searchParams } = new URL(request.url);
    const firstName = searchParams.get('firstName')?.toLowerCase();
    const birthDate = searchParams.get('birthDate');
    const birthPlace = searchParams.get('birthPlace')?.toLowerCase();

    if (!firstName && !birthDate && !birthPlace) {
      return Response.json(
        { error: 'At least one search parameter required (firstName, birthDate, or birthPlace)' },
        { status: 400 }
      );
    }

    // Get all family members from database
    const membersSnapshot = await db.collection('familyMembers').get();
    const dbMembers: FamilyMember[] = membersSnapshot.docs.map((doc: any) => ({
      id: doc.id,
      ...doc.data(),
    })) as FamilyMember[];

    // Filter based on search criteria
    const results = dbMembers.filter(member => {
      let matches = true;

      if (firstName) {
        const memberFirstName = member.firstName.toLowerCase();
        const memberMiddleName = member.middleName?.toLowerCase() || '';
        matches = matches && (
          memberFirstName.includes(firstName) ||
          firstName.includes(memberFirstName) ||
          memberMiddleName.includes(firstName)
        );
      }

      if (birthDate) {
        matches = matches && member.birthDate === birthDate;
      }

      if (birthPlace) {
        const memberBirthPlace = member.birthPlace?.toLowerCase() || '';
        matches = matches && (
          memberBirthPlace.includes(birthPlace) ||
          birthPlace.includes(memberBirthPlace)
        );
      }

      return matches;
    });

    // Enrich results with relationship info
    const enrichedResults = results.map(member => {
      const spouse = member.spouseId
        ? dbMembers.find(m => m.id === member.spouseId)
        : null;
      const parents = (member.parentIds || [])
        .map(pid => dbMembers.find(m => m.id === pid))
        .filter(Boolean);
      const children = dbMembers.filter(m =>
        m.parentIds?.includes(member.id)
      );

      return {
        id: member.id,
        firstName: member.firstName,
        middleName: member.middleName,
        lastName: member.lastName,
        maidenName: member.maidenName,
        birthDate: member.birthDate,
        birthPlace: member.birthPlace,
        deathDate: member.deathDate,
        gender: member.gender,
        spouse: spouse ? `${spouse.firstName} ${spouse.lastName}` : null,
        parents: parents.map(p => `${p!.firstName} ${p!.lastName}`),
        children: children.map(c => `${c.firstName} ${c.lastName}`),
      };
    });

    return Response.json({
      count: enrichedResults.length,
      results: enrichedResults,
    });
  } catch (error: any) {
    console.error('Error searching members:', error);
    return Response.json(
      { error: error.message || 'Failed to search members' },
      { status: 500 }
    );
  }
}
