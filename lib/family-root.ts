/**
 * Which member the family tree (and the PDF) starts from.
 *
 *  1. The configured root: the admin's pick (settings/theme.rootMemberId) or
 *     the deployment's NEXT_PUBLIC_ROOT_MEMBER_ID (family.config.ts), when
 *     that member exists.
 *  2. Otherwise the member with no parents on record who heads the largest
 *     line: the most descendants, counted through parentIds. A founding couple
 *     tie, so the male partner is preferred (the tree draws the other as the
 *     spouse), then the older, then the lower id, so the choice is stable.
 *  3. With nobody to head a line: the first parentless member, else the first.
 *
 * It never matches names: the root is data, not code.
 *
 * Pure, so tests/unit can run it.
 */
import type { FamilyMember } from '../types/index.ts';

type RootCandidate = Pick<FamilyMember, 'id' | 'parentIds' | 'birthDate'> & { gender?: FamilyMember['gender'] };

function hasNoParents(m: RootCandidate): boolean {
  return !m.parentIds || m.parentIds.length === 0;
}

/** Number of distinct descendants of each member, following parentIds downwards. Cycle-safe. */
export function descendantCounts(members: readonly RootCandidate[]): Map<string, number> {
  const children = new Map<string, string[]>();
  for (const m of members) {
    for (const parentId of m.parentIds ?? []) {
      const list = children.get(parentId);
      if (list) list.push(m.id);
      else children.set(parentId, [m.id]);
    }
  }
  const counts = new Map<string, number>();
  for (const m of members) {
    const seen = new Set<string>([m.id]);
    const queue = [...(children.get(m.id) ?? [])];
    let count = 0;
    while (queue.length > 0) {
      const id = queue.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      count++;
      for (const child of children.get(id) ?? []) queue.push(child);
    }
    counts.set(m.id, count);
  }
  return counts;
}

export function pickRootMember<T extends RootCandidate>(
  members: readonly T[],
  configuredRootId?: string | null
): T | undefined {
  if (members.length === 0) return undefined;

  if (configuredRootId) {
    const configured = members.find((m) => m.id === configuredRootId);
    if (configured) return configured;
  }

  const counts = descendantCounts(members);
  const heads = members.filter((m) => hasNoParents(m) && (counts.get(m.id) ?? 0) > 0);
  if (heads.length > 0) {
    return [...heads].sort((a, b) => {
      const byLine = (counts.get(b.id) ?? 0) - (counts.get(a.id) ?? 0);
      if (byLine !== 0) return byLine;
      const byGender = Number(b.gender === 'male') - Number(a.gender === 'male');
      if (byGender !== 0) return byGender;
      if (a.birthDate && b.birthDate && a.birthDate !== b.birthDate) return a.birthDate.localeCompare(b.birthDate);
      if (a.birthDate && !b.birthDate) return -1;
      if (!a.birthDate && b.birthDate) return 1;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    })[0];
  }

  return members.find(hasNoParents) ?? members[0];
}
