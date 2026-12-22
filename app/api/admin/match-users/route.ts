import { NextRequest } from 'next/server';
import { adminDb } from '@/lib/firebase/admin';
import { requireAdmin, requireAdminWithCsrf } from '@/lib/api-auth';
import { applyRateLimit } from '@/lib/upstash-rate-limit';
import { auditAction } from '@/lib/audit-log';
import type { User, FamilyMember } from '@/types';
import { refreshMembersGeo } from '@/lib/geo/server';

export const runtime = 'nodejs';

interface MatchResult {
  user: {
    id: string;
    name: string;
    email: string;
    birthday?: string;
    phone1?: string;
  };
  currentLink?: {
    memberId: string;
    memberName: string;
  };
  suggestedMatches: {
    memberId: string;
    memberName: string;
    confidence: 'high' | 'medium' | 'low';
    reasons: string[];
  }[];
}

// Normalize name for comparison
function normalizeName(name: string): string {
  return name.toLowerCase().replace(/[^a-z]/g, '');
}

// Calculate name similarity (simple)
function nameSimilarity(name1: string, name2: string): number {
  const n1 = normalizeName(name1);
  const n2 = normalizeName(name2);
  if (n1 === n2) return 1;
  if (n1.includes(n2) || n2.includes(n1)) return 0.8;
  return 0;
}

// GET - Get all users with their match status
export async function GET(request: NextRequest) {
  // Apply rate limiting
  const { response: rateLimitResponse } = await applyRateLimit(request, 'standard');
  if (rateLimitResponse) return rateLimitResponse;

  const { response } = await requireAdmin(request);
  if (response) return response;

  try {
    // Get all users
    const usersSnapshot = await adminDb.collection('users').get();
    const users: User[] = usersSnapshot.docs.map((doc: any) => ({
      id: doc.id,
      ...doc.data(),
    })) as User[];

    // Get all family members
    const membersSnapshot = await adminDb.collection('familyMembers').get();
    const members: FamilyMember[] = membersSnapshot.docs.map((doc: any) => ({
      id: doc.id,
      ...doc.data(),
    })) as FamilyMember[];

    const memberMap = new Map(members.map(m => [m.id, m]));

    const results: MatchResult[] = [];
    const linkedCount = { linked: 0, unlinked: 0, suggested: 0 };

    for (const user of users) {
      const result: MatchResult = {
        user: {
          id: user.id,
          name: `${user.firstName} ${user.lastName}`,
          email: user.email,
          birthday: user.birthday,
          phone1: user.phone1,
        },
        suggestedMatches: [],
      };

      // Check if already linked
      if (user.familyMemberId) {
        const linkedMember = memberMap.get(user.familyMemberId);
        if (linkedMember) {
          result.currentLink = {
            memberId: linkedMember.id,
            memberName: `${linkedMember.firstName} ${linkedMember.lastName}`,
          };
          linkedCount.linked++;
        }
      }

      // If not linked, find potential matches
      if (!user.familyMemberId) {
        const userFirstNorm = normalizeName(user.firstName);
        const userLastNorm = normalizeName(user.lastName);

        for (const member of members) {
          const memberFirstNorm = normalizeName(member.firstName);
          const memberLastNorm = normalizeName(member.lastName);
          const reasons: string[] = [];
          let confidence: 'high' | 'medium' | 'low' = 'low';

          // Check first name match
          const firstMatch = nameSimilarity(user.firstName, member.firstName);
          // Check last name match
          const lastMatch = nameSimilarity(user.lastName, member.lastName);

          // Check birthday match
          const birthdayMatch = user.birthday && member.birthDate &&
            user.birthday === member.birthDate;

          // Exact name match
          if (firstMatch === 1 && lastMatch === 1) {
            reasons.push('Exact name match');
            confidence = birthdayMatch ? 'high' : 'medium';
          } else if (firstMatch >= 0.8 && lastMatch >= 0.8) {
            reasons.push('Similar name');
            confidence = birthdayMatch ? 'high' : 'low';
          } else if (firstMatch === 1 && lastMatch >= 0.8) {
            reasons.push('First name match, similar last name');
            confidence = birthdayMatch ? 'medium' : 'low';
          } else {
            continue; // No meaningful match
          }

          if (birthdayMatch) {
            reasons.push('Birthday match');
            confidence = 'high';
          }

          // Check maiden name for married women
          if (member.maidenName && lastMatch < 1) {
            const maidenMatch = nameSimilarity(user.lastName, member.maidenName);
            if (maidenMatch === 1) {
              reasons.push('Maiden name match');
              confidence = firstMatch === 1 ? 'high' : 'medium';
            }
          }

          if (reasons.length > 0) {
            result.suggestedMatches.push({
              memberId: member.id,
              memberName: `${member.firstName} ${member.lastName}`,
              confidence,
              reasons,
            });
          }
        }

        // Sort by confidence (high > medium > low)
        result.suggestedMatches.sort((a, b) => {
          const order = { high: 0, medium: 1, low: 2 };
          return order[a.confidence] - order[b.confidence];
        });

        // Limit to top 3 suggestions
        result.suggestedMatches = result.suggestedMatches.slice(0, 3);

        if (result.suggestedMatches.length > 0) {
          linkedCount.suggested++;
        } else {
          linkedCount.unlinked++;
        }
      }

      results.push(result);
    }

    // Sort: unlinked with suggestions first, then unlinked without, then linked
    results.sort((a, b) => {
      if (!a.currentLink && a.suggestedMatches.length > 0) return -1;
      if (!b.currentLink && b.suggestedMatches.length > 0) return 1;
      if (!a.currentLink && !b.currentLink) return 0;
      if (!a.currentLink) return -1;
      if (!b.currentLink) return 1;
      return 0;
    });

    return Response.json({
      summary: {
        totalUsers: users.length,
        ...linkedCount,
      },
      results,
    });
  } catch (error: any) {
    console.error('Error matching users:', error);
    return Response.json(
      { error: error.message || 'Failed to match users' },
      { status: 500 }
    );
  }
}

// POST - Link a user to a family member
export async function POST(request: NextRequest) {
  // Apply rate limiting
  const { response: rateLimitResponse } = await applyRateLimit(request, 'admin');
  if (rateLimitResponse) return rateLimitResponse;

  // Require admin authentication AND CSRF
  const { response, auth } = await requireAdminWithCsrf(request);
  if (response) return response;

  try {
    const body = await request.json();
    const { userId, familyMemberId, autoLinkHighConfidence } = body;

    const now = new Date().toISOString();

    // Auto-link all high confidence matches
    if (autoLinkHighConfidence) {
      // Get all users and members
      const usersSnapshot = await adminDb.collection('users').get();
      const users: User[] = usersSnapshot.docs.map((doc: any) => ({
        id: doc.id,
        ...doc.data(),
      })) as User[];

      const membersSnapshot = await adminDb.collection('familyMembers').get();
      const members: FamilyMember[] = membersSnapshot.docs.map((doc: any) => ({
        id: doc.id,
        ...doc.data(),
      })) as FamilyMember[];

      const batch = adminDb.batch();
      const linked: { userId: string; userName: string; memberId: string; memberName: string }[] = [];

      for (const user of users) {
        if (user.familyMemberId) continue; // Already linked

        const userFirstNorm = normalizeName(user.firstName);
        const userLastNorm = normalizeName(user.lastName);

        for (const member of members) {
          const memberFirstNorm = normalizeName(member.firstName);
          const memberLastNorm = normalizeName(member.lastName);

          // Only auto-link if exact name AND birthday match
          if (userFirstNorm === memberFirstNorm &&
              userLastNorm === memberLastNorm &&
              user.birthday && member.birthDate &&
              user.birthday === member.birthDate) {

            const userRef = adminDb.collection('users').doc(user.id);
            batch.update(userRef, {
              familyMemberId: member.id,
              updatedAt: now,
            });

            linked.push({
              userId: user.id,
              userName: `${user.firstName} ${user.lastName}`,
              memberId: member.id,
              memberName: `${member.firstName} ${member.lastName}`,
            });
            break;
          }
        }
      }

      await batch.commit();

      // Newly linked profiles can supply a home pin (city level)
      await refreshMembersGeo(linked.map((l) => l.memberId));

      await auditAction(request, { userId: auth.userId, email: auth.email }, 'user.update', {
        targetType: 'user',
        details: { route: 'match-users', autoLinked: linked.length },
      });

      return Response.json({
        success: true,
        autoLinked: linked.length,
        linked,
      });
    }

    // Manual link single user
    if (!userId) {
      return Response.json({ error: 'userId is required' }, { status: 400 });
    }

    const updateData: any = {
      updatedAt: now,
    };

    if (familyMemberId) {
      updateData.familyMemberId = familyMemberId;
    } else {
      // Unlink - use FieldValue.delete() equivalent
      updateData.familyMemberId = null;
    }

    const before = await adminDb.collection('users').doc(userId).get();
    await adminDb.collection('users').doc(userId).update(updateData);
    await refreshMembersGeo([before.data()?.familyMemberId, familyMemberId]);

    await auditAction(request, { userId: auth.userId, email: auth.email }, 'user.update', {
      targetId: userId,
      targetType: 'user',
      details: { route: 'match-users', fields: ['familyMemberId'], linkedMemberId: familyMemberId || null },
    });

    return Response.json({
      success: true,
      userId,
      familyMemberId: familyMemberId || null,
    });
  } catch (error: any) {
    console.error('Error linking user:', error);
    return Response.json(
      { error: error.message || 'Failed to link user' },
      { status: 500 }
    );
  }
}
