/**
 * Finding a person: matching what was typed against every name a member has,
 * and the path through the tree (components/ui/FamilyTreeView.tsx) to the
 * family card they appear on.
 *
 * Pure, so tests/unit can run it.
 */

export interface SearchableMember {
  id: string;
  firstName: string;
  middleName?: string;
  lastName: string;
  maidenName?: string;
  previousName?: string;
  birthDate?: string;
}

export interface PathNode {
  id: string;
  primary: { id: string };
  spouse?: { id: string };
  children: PathNode[];
}

/** Lowercase, without accents or punctuation, for comparing names. */
export function foldName(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s'-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function nameParts(member: SearchableMember): string[] {
  return [member.firstName, member.middleName, member.lastName, member.maidenName, member.previousName]
    .filter((part): part is string => Boolean(part))
    .flatMap((part) => foldName(part).split(/[\s-]+/))
    .filter(Boolean);
}

/**
 * Members whose names match every word typed, each word as the start of one of
 * their names: "rach dem" finds Rachel Demo, "sample" finds Sarah née Sample.
 * Best first: a match on the first name, then by last and first name.
 */
export function searchMembers<T extends SearchableMember>(members: T[], query: string, limit = 8): T[] {
  const words = foldName(query).split(/[\s-]+/).filter(Boolean);
  if (words.length === 0) return [];
  const hits = members.filter((member) => {
    const parts = nameParts(member);
    return words.every((word) => parts.some((part) => part.startsWith(word)));
  });
  const first = (m: T) => (foldName(m.firstName).startsWith(words[0]) ? 0 : 1);
  return hits
    .sort((a, b) => first(a) - first(b) || foldName(a.lastName).localeCompare(foldName(b.lastName)) || foldName(a.firstName).localeCompare(foldName(b.firstName)))
    .slice(0, limit);
}

/**
 * The tree's expanded path (the ids from the root down) that shows the family
 * card a member is on, as the main person or the spouse, or null when they are
 * on no card (an in-law outside the tree, say).
 */
export function pathToMember(root: PathNode | null, memberId: string): string[] | null {
  if (!root) return null;
  const seen = new Set<string>();
  const walk = (node: PathNode, trail: string[]): string[] | null => {
    if (seen.has(node.id)) return null;
    seen.add(node.id);
    const here = [...trail, node.id];
    if (node.primary.id === memberId || node.spouse?.id === memberId) return here;
    for (const child of node.children) {
      const found = walk(child, here);
      if (found) return found;
    }
    return null;
  };
  return walk(root, []);
}
