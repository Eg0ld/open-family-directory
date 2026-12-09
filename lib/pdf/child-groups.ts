import type { FamilyMember } from '../../types';

export interface ChildGroup {
  /** "A & B" style heading for a group outside the couple, e.g. "Samuel & Rose". */
  heading: string;
  children: FamilyMember[];
}

export interface CoupleChildren {
  /** Children of the couple (both parents, or one listed parent who is a partner). */
  couple: FamilyMember[];
  /** Children whose other listed parent is someone else, grouped by that parent. */
  others: ChildGroup[];
}

/**
 * Split the children of a member and their current spouse into the couple's own
 * children and groups from an earlier marriage. `candidates` are the children of
 * either partner, already in the order to display. Pure, so it can be tested
 * without rendering a PDF.
 */
export function groupCoupleChildren(
  primary: FamilyMember,
  spouse: FamilyMember | undefined,
  candidates: FamilyMember[],
  memberMap: Map<string, FamilyMember>
): CoupleChildren {
  const couple: FamilyMember[] = [];
  const others: ChildGroup[] = [];
  const otherIndex = new Map<string, ChildGroup>();
  const seen = new Set<string>();

  // Without a current spouse there is no couple to separate from.
  if (!spouse) {
    for (const child of candidates) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      couple.push(child);
    }
    return { couple, others };
  }

  for (const child of candidates) {
    if (seen.has(child.id)) continue;
    seen.add(child.id);

    const parents = [...new Set(child.parentIds ?? [])];
    const hasPrimary = parents.includes(primary.id);
    const hasSpouse = parents.includes(spouse.id);

    if (hasPrimary && hasSpouse) {
      couple.push(child);
      continue;
    }
    if (parents.length === 1 && (hasPrimary || hasSpouse)) {
      couple.push(child);
      continue;
    }

    const anchor = hasPrimary ? primary : spouse;
    const otherId = parents.find(id => id !== primary.id && id !== spouse.id);
    if (!otherId) {
      couple.push(child);
      continue;
    }
    const other = memberMap.get(otherId);
    const key = `${anchor.id}|${otherId}`;
    let group = otherIndex.get(key);
    if (!group) {
      group = {
        heading: other ? `${anchor.firstName} & ${other.firstName}` : anchor.firstName,
        children: [],
      };
      otherIndex.set(key, group);
      others.push(group);
    }
    group.children.push(child);
  }

  return { couple, others };
}
