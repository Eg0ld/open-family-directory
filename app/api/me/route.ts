import { NextRequest } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { adminDb } from '@/lib/firebase/admin';
import { verifyAuth, unauthorizedResponse } from '@/lib/api-auth';
import { requireCsrf } from '@/lib/csrf';
import { applyRateLimit } from '@/lib/upstash-rate-limit';
import { auditAction } from '@/lib/audit-log';
import { markFamilyChanged } from '@/lib/family-cache';
import { refreshMemberGeo } from '@/lib/geo/server';
import { isEmptyPlan, planSelfEdit, selfContactView, SELF_MEMBER_TEXT_FIELDS } from '@/lib/users/self-edit';
import { mailingChange, mailingOn, mailingStamp } from '@/lib/users/mailing-change';
import type { FamilyMember, User } from '@/types';

export const runtime = 'nodejs';

// The signed-in member's own family record and account, for the My details
// screen. Which record is theirs is read from their whitelist record on the
// server (verifyAuth's whitelistId, then its familyMemberId), never taken
// from the request, so a member can only ever read or change their own.

async function loadOwn(whitelistId: string): Promise<{
  account: Partial<User>;
  memberId: string | null;
  member: Partial<FamilyMember> | null;
}> {
  const userSnap = await adminDb.collection('users').doc(whitelistId).get();
  const account = (userSnap.exists ? userSnap.data() : {}) as Partial<User>;
  const memberId = typeof account.familyMemberId === 'string' && account.familyMemberId ? account.familyMemberId : null;
  if (!memberId) return { account, memberId: null, member: null };
  const memberSnap = await adminDb.collection('familyMembers').doc(memberId).get();
  return { account, memberId, member: memberSnap.exists ? (memberSnap.data() as Partial<FamilyMember>) : null };
}

function todayInEastern(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

function view(account: Partial<User>, memberId: string | null, member: Partial<FamilyMember> | null) {
  const names = member
    ? Object.fromEntries(
        (Object.keys(SELF_MEMBER_TEXT_FIELDS) as (keyof typeof SELF_MEMBER_TEXT_FIELDS)[])
          .filter((k) => !['email', 'phone', 'cell'].includes(k))
          .map((k) => [k, member[k] ?? ''])
      )
    : null;
  return {
    account: {
      firstName: account.firstName ?? '',
      lastName: account.lastName ?? '',
      email: account.email ?? '',
      mailingList: mailingOn(account.mailingList),
    },
    member:
      member && memberId
        ? {
            id: memberId,
            ...names,
            birthDate: member.birthDate ?? '',
            ...selfContactView(member, account),
            passedAway: Boolean(member.deathDate),
            hideFromMap: member.hideFromMap === true,
          }
        : null,
  };
}

// GET - the caller's own record and account
export async function GET(request: NextRequest) {
  const { response: rateLimitResponse } = await applyRateLimit(request, 'standard');
  if (rateLimitResponse) return rateLimitResponse;

  const auth = await verifyAuth(request);
  if (!auth.authenticated || !auth.whitelistId) return unauthorizedResponse(auth.error);

  try {
    const { account, memberId, member } = await loadOwn(auth.whitelistId);
    return Response.json(view(account, memberId, member));
  } catch (error) {
    console.error('Error reading own details:', error);
    return Response.json({ error: 'Failed to load your details' }, { status: 500 });
  }
}

// PUT { member?: {...}, account?: { mailingList } } - save the caller's own changes
export async function PUT(request: NextRequest) {
  const { response: rateLimitResponse } = await applyRateLimit(request, 'standard');
  if (rateLimitResponse) return rateLimitResponse;

  const csrfError = requireCsrf(request);
  if (csrfError) return csrfError;

  const auth = await verifyAuth(request);
  if (!auth.authenticated || !auth.whitelistId) return unauthorizedResponse(auth.error);

  try {
    const body = await request.json().catch(() => null);
    const { account, memberId, member } = await loadOwn(auth.whitelistId);
    const result = planSelfEdit(body, { member, account }, todayInEastern());
    if (!result.ok) return Response.json({ error: result.errors.join(' '), errors: result.errors }, { status: 400 });

    const { plan } = result;
    if (isEmptyPlan(plan)) return Response.json({ success: true, changed: [], ...view(account, memberId, member) });

    const now = new Date().toISOString();
    const memberFields = Object.keys(plan.member);
    if (memberId && memberFields.length) {
      const update: Record<string, unknown> = { updatedAt: now, updatedBy: auth.userId };
      // planSelfEdit never empties a required name, so an empty value is always a field to clear.
      for (const [field, value] of Object.entries(plan.member)) {
        update[field] = value === '' || value === null ? FieldValue.delete() : value;
      }
      await adminDb.collection('familyMembers').doc(memberId).update(update);
      if ('address' in plan.member || 'birthPlace' in plan.member) await refreshMemberGeo(memberId);
      await markFamilyChanged();
      await auditAction(request, { userId: auth.userId, email: auth.email }, 'member.update', {
        targetId: memberId,
        targetType: 'familyMember',
        details: { fields: memberFields, self: true },
      });
    }

    const mailing = mailingChange(account.mailingList, plan.account.mailingList);
    if (mailing) {
      await adminDb.collection('users').doc(auth.whitelistId).update({
        mailingList: plan.account.mailingList,
        ...mailingStamp('self', now),
        updatedAt: now,
        updatedBy: auth.userId,
      });
      await auditAction(request, { userId: auth.userId, email: auth.email }, 'user.mailing_change', {
        targetId: auth.whitelistId,
        targetType: 'user',
        details: { ...mailing, self: true },
      });
    }

    const after = await loadOwn(auth.whitelistId);
    return Response.json({
      success: true,
      changed: [...memberFields, ...Object.keys(plan.account)],
      ...view(after.account, after.memberId, after.member),
    });
  } catch (error) {
    console.error('Error saving own details:', error);
    return Response.json({ error: 'Failed to save your details' }, { status: 500 });
  }
}
