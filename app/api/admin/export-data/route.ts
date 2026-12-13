import { NextRequest } from 'next/server';
import { adminDb } from '@/lib/firebase/admin';
import { requireAdmin } from '@/lib/api-auth';
import { applyRateLimit } from '@/lib/upstash-rate-limit';
import type { FamilyMember, User } from '@/types';
import { auditAction } from '@/lib/audit-log';

export const runtime = 'nodejs';

// GET - Export all family data (Admin only)
export async function GET(request: NextRequest) {
  // Apply rate limiting
  const { response: rateLimitResponse } = await applyRateLimit(request, 'standard');
  if (rateLimitResponse) return rateLimitResponse;

  const { response, auth } = await requireAdmin(request);
  if (response) return response;

  try {
    // Get all family members
    const membersSnapshot = await adminDb.collection('familyMembers').get();
    const familyMembers: FamilyMember[] = membersSnapshot.docs.map((doc: any) => ({
      id: doc.id,
      ...doc.data(),
    })) as FamilyMember[];

    // Get all users
    const usersSnapshot = await adminDb.collection('users').get();
    const users: User[] = usersSnapshot.docs.map((doc: any) => ({
      id: doc.id,
      ...doc.data(),
    })) as User[];

    // Build relationship map
    const memberMap = new Map(familyMembers.map(m => [m.id, m]));

    // Create enriched family data with relationship names
    const enrichedMembers = familyMembers.map(member => {
      const spouse = member.spouseId ? memberMap.get(member.spouseId) : null;
      const parents = (member.parentIds || []).map(id => memberMap.get(id)).filter(Boolean);

      // Find children (members who have this member as a parent)
      const children = familyMembers.filter(m =>
        m.parentIds?.includes(member.id)
      );

      return {
        ...member,
        _spouseName: spouse ? `${spouse.firstName} ${spouse.lastName}` : null,
        _parentNames: parents.map(p => p ? `${p.firstName} ${p.lastName}` : 'Unknown'),
        _childrenNames: children.map(c => `${c.firstName} ${c.lastName}`),
        _childrenCount: children.length,
      };
    });

    // Sort by last name, then first name
    enrichedMembers.sort((a, b) => {
      const lastNameCompare = a.lastName.localeCompare(b.lastName);
      if (lastNameCompare !== 0) return lastNameCompare;
      return a.firstName.localeCompare(b.firstName);
    });

    // Generate summary statistics
    const stats = {
      totalFamilyMembers: familyMembers.length,
      totalUsers: users.length,
      membersWithSpouse: familyMembers.filter(m => m.spouseId).length,
      membersWithParents: familyMembers.filter(m => m.parentIds && m.parentIds.length > 0).length,
      membersWithChildren: familyMembers.filter(m =>
        familyMembers.some(child => child.parentIds?.includes(m.id))
      ).length,
      deceasedMembers: familyMembers.filter(m => m.deathDate).length,
      membersWithBirthPlace: familyMembers.filter(m => m.birthPlace).length,
      membersWithPhoto: familyMembers.filter(m => m.photoUrl).length,
      uniqueBirthPlaces: [...new Set(familyMembers.map(m => m.birthPlace).filter(Boolean))].sort(),
    };

    await auditAction(request, { userId: auth.userId, email: auth.email }, 'data.export', {
      targetType: 'directory',
      details: { format: 'json', familyMembers: familyMembers.length, users: users.length },
    });

    return Response.json({
      exportDate: new Date().toISOString(),
      stats,
      familyMembers: enrichedMembers,
      users: users.map(u => ({
        id: u.id,
        firstName: u.firstName,
        lastName: u.lastName,
        email: u.email,
        role: u.role,
        mailingList: u.mailingList,
        hasAccount: u.hasAccount,
      })),
    });
  } catch (error: any) {
    console.error('Error exporting data:', error);
    return Response.json(
      { error: error.message || 'Failed to export data' },
      { status: 500 }
    );
  }
}
