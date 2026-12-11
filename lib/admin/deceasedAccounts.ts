import type { FamilyMember, User } from '@/types';

/**
 * Accounts that belong to a family member who has passed away, so an admin reviewing the account list can find and
 * remove them. An account linked to a member is judged by that member alone. An account that is not linked is
 * matched by first and last name, which can be wrong, so it is reported as a name match for the admin to check.
 */
export interface DeceasedMatch {
  memberId: string;
  name: string;
  deathDate: string;
  how: 'linked' | 'name';
}

const nameKey = (first?: string, last?: string) =>
  `${(first ?? '').trim().toLowerCase()}|${(last ?? '').trim().toLowerCase()}`;

export function deceasedMatchFor(
  user: Pick<User, 'firstName' | 'lastName' | 'familyMemberId'>,
  members: Pick<FamilyMember, 'id' | 'firstName' | 'lastName' | 'deathDate'>[],
): DeceasedMatch | null {
  if (user.familyMemberId) {
    const linked = members.find((m) => m.id === user.familyMemberId);
    if (!linked?.deathDate) return null;
    return { memberId: linked.id, name: `${linked.firstName} ${linked.lastName}`, deathDate: linked.deathDate, how: 'linked' };
  }
  const key = nameKey(user.firstName, user.lastName);
  const same = members.filter((m) => nameKey(m.firstName, m.lastName) === key);
  // Two members with the user's name, one living and one not, leave nothing to go on.
  if (same.length !== 1 || !same[0].deathDate) return null;
  return { memberId: same[0].id, name: `${same[0].firstName} ${same[0].lastName}`, deathDate: same[0].deathDate, how: 'name' };
}

/** A full YYYY-MM-DD date as words in US English; any other text as given. */
export function deathDateLabel(deathDate: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(deathDate);
  if (!m) return deathDate;
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
}
