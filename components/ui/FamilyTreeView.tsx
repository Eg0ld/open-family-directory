'use client';

import React, { useState, useRef, useEffect, useCallback } from 'react';
import { useFamily } from '@/components/family/FamilyContext';
import { useAuth } from '@/components/auth/AuthContext';
import { authFetch } from '@/lib/api-client';
import EditMemberModal from '@/components/admin/EditMemberModal';
import MemberCombobox from '@/components/ui/MemberCombobox';
import dynamic from 'next/dynamic';
import type { FamilyMember, User } from '@/types';
import { parseLocalDate } from '@/lib/dates';
import { familyConfig, isEnabled } from '@/family.config';
import { memorialLine } from '@/lib/memorial';
import { pickRootMember } from '@/lib/family-root';
import { effectiveBurial, formatBurialPlace, formatBurialPlot } from '@/lib/geo/burial';
import type { TreeView } from '@/lib/screens';
import PersonSearch from './PersonSearch';
import { pathToMember } from '@/lib/tree-search';

// Map of family member ID to linked user profile
// Leaflet needs `window`, and the tree should not pay for it: load on demand.
const FamilyMap = dynamic(() => import('@/components/ui/FamilyMap'), {
  ssr: false,
  loading: () => <div className="card text-center text-text/60">Loading map…</div>,
});

type UserProfileMap = Map<string, Pick<User, 'id' | 'email' | 'phone1' | 'phone2' | 'address'>>;

// A member's address (state, zip) or a linked user's (region, postalCode).
type AnyAddress = NonNullable<FamilyMember['address']> & NonNullable<User['address']>;

interface TreeNode {
  id: string;
  primary: FamilyMember;
  spouse?: FamilyMember;
  children: TreeNode[];
  generation: number;
}

interface BreadcrumbItem {
  id: string;
  name: string;
  generation: number;
}

// Parse biography text and make family member names clickable
function renderBiographyWithLinks(
  biography: string,
  members: FamilyMember[],
  onMemberClick: (member: FamilyMember) => void
): React.ReactNode[] {
  if (!biography) return [];

  // Create maps for both full names and first names
  const fullNameToMember = new Map<string, FamilyMember>();
  // null marks a first name shared by several members (not matched).
  const firstNameToMember = new Map<string, FamilyMember | null>();

  members.forEach(m => {
    const fullName = `${m.firstName} ${m.lastName}`;
    fullNameToMember.set(fullName, m);

    // For first names, only add if unique enough (3+ chars) to avoid false matches
    const firstName = m.firstName.split(' ')[0]; // Get first word of first name
    if (firstName.length >= 3) {
      // If multiple members have the same first name, don't use it for matching
      if (firstNameToMember.has(firstName)) {
        firstNameToMember.set(firstName, null); // Mark as ambiguous
      } else {
        firstNameToMember.set(firstName, m);
      }
    }
  });

  // Remove ambiguous first names
  for (const [name, member] of firstNameToMember) {
    if (member === null) {
      firstNameToMember.delete(name);
    }
  }

  // Combine all matchable names, with full names first (longer = higher priority)
  const allNames = [
    ...Array.from(fullNameToMember.keys()),
    ...Array.from(firstNameToMember.keys()),
  ].sort((a, b) => b.length - a.length);

  // Build regex pattern to match any name with word boundaries
  const escapedNames = allNames.map(name =>
    name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  );
  const pattern = new RegExp(`\\b(${escapedNames.join('|')})\\b`, 'g');

  // Split text by matched names
  const parts = biography.split(pattern);

  return parts.map((part, index) => {
    // Try full name first, then first name
    const member = fullNameToMember.get(part) || firstNameToMember.get(part);
    if (member) {
      return (
        <button
          key={index}
          onClick={() => onMemberClick(member)}
          className="text-primary hover:underline font-semibold"
        >
          {part}
        </button>
      );
    }
    return <span key={index}>{part}</span>;
  });
}

interface FamilyTreeViewProps {
  /** Tree or map. The address decides (/ or /map, lib/screens.ts). */
  viewMode: TreeView;
  /** The Tree / Map switch: navigates to the other address. */
  onViewModeChange: (mode: TreeView) => void;
}

export default function FamilyTreeView({ viewMode, onViewModeChange }: FamilyTreeViewProps) {
  const { members, refreshData } = useFamily();
  const { isAdmin, userData } = useAuth();
  const [selectedPerson, setSelectedPerson] = useState<FamilyMember | null>(null);
  const [editingMember, setEditingMember] = useState<FamilyMember | null>(null);
  const [expandedPath, setExpandedPath] = useState<string[]>([]);
  const [rootNode, setRootNode] = useState<TreeNode | null>(null);
  const [configuredRootId, setConfiguredRootId] = useState<string | null>(null);
  const [showAncestors, setShowAncestors] = useState(false);
  const [userProfiles, setUserProfiles] = useState<UserProfileMap>(new Map());
  const [showRelationshipFinder, setShowRelationshipFinder] = useState(false);
  const [relationshipPerson1, setRelationshipPerson1] = useState<FamilyMember | null>(null);
  const [relationshipPerson2, setRelationshipPerson2] = useState<FamilyMember | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  // "Hide me from the map": the server resolves which member is "me".
  async function setSelfHiddenOnMap(hidden: boolean) {
    const response = await authFetch('/api/family/map-visibility', {
      method: 'POST',
      body: JSON.stringify({ hidden }),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || 'Could not update map visibility');
    }
    await refreshData(true);
  }

  // Load linked user profiles (family member ID -> user contact info)
  useEffect(() => {
    async function loadUserProfiles() {
      try {
        const response = await authFetch('/api/family/linked-profiles');
        if (response.ok) {
          const data = await response.json();
          const profileMap = new Map<string, Pick<User, 'id' | 'email' | 'phone1' | 'phone2' | 'address'>>();
          for (const item of data.profiles || []) {
            profileMap.set(item.familyMemberId, {
              id: item.id,
              email: item.email,
              phone1: item.phone1,
              phone2: item.phone2,
              address: item.address,
            });
          }
          setUserProfiles(profileMap);
        }
      } catch (error) {
        console.error('Error loading user profiles:', error);
      }
    }
    loadUserProfiles();
  }, []);

  // Load configured root member ID from public settings endpoint
  useEffect(() => {
    async function loadRootSetting() {
      try {
        // Use public endpoint that doesn't require admin auth
        const response = await authFetch('/api/settings/root-member');
        if (response.ok) {
          const data = await response.json();
          if (data.rootMemberId) {
            setConfiguredRootId(data.rootMemberId);
          }
        }
      } catch (error) {
        console.error('Error loading root member setting:', error);
      }
    }
    loadRootSetting();
  }, []);

  // Build tree structure from members
  useEffect(() => {
    if (members.length === 0) return;

    const memberMap = new Map(members.map(m => [m.id, m]));

    // The configured root, else the parentless member heading the largest line
    // (lib/family-root.ts). Never chosen by name.
    const primaryFounder: FamilyMember | undefined = pickRootMember(members, configuredRootId);

    if (!primaryFounder) return;

    // Build tree recursively with ancestor cycle detection
    // Track the current ancestor path to detect cycles (not all visited nodes)
    // isRootLevel is used to filter out first marriage children at the founding generation
    function buildNode(person: FamilyMember, generation: number, ancestorIds: Set<string>, isRootLevel: boolean = false): TreeNode {
      const spouse = person.spouseId ? memberMap.get(person.spouseId) : undefined;
      const previousSpouse = person.previousSpouseId ? memberMap.get(person.previousSpouseId) : undefined;

      // Get children (people who have this person or either spouse as a parent)
      let childMembers = members.filter(m =>
        m.parentIds?.includes(person.id) ||
        (spouse && m.parentIds?.includes(spouse.id)) ||
        (previousSpouse && m.parentIds?.includes(previousSpouse.id))
      );

      // At root level (founding couple), filter out children from first marriage
      // These are children who have the primary parent but NOT the current spouse as parent
      if (isRootLevel && spouse) {
        childMembers = childMembers.filter(m => {
          if (!m.parentIds) return false;
          // Only include children who have BOTH founding parents
          const hasPrimaryParent = m.parentIds.includes(person.id);
          const hasCurrentSpouse = m.parentIds.includes(spouse.id);
          return hasPrimaryParent && hasCurrentSpouse;
        });
      }

      // Deduplicate children (in case both parents are listed)
      const uniqueChildren = [...new Map(childMembers.map(c => [c.id, c])).values()];

      // Sort children by birth date
      uniqueChildren.sort((a, b) => {
        if (!a.birthDate) return 1;
        if (!b.birthDate) return -1;
        return a.birthDate.localeCompare(b.birthDate);
      });

      // Create new ancestor set for children (includes current person and spouses)
      const childAncestors = new Set(ancestorIds);
      childAncestors.add(person.id);
      if (spouse) {
        childAncestors.add(spouse.id);
      }
      if (previousSpouse) {
        childAncestors.add(previousSpouse.id);
      }

      // For children, use the primary person (not the spouse who married in)
      const childNodes = uniqueChildren
        .filter(child => {
          // Cycle detection: skip if child is an ancestor (would create infinite loop)
          if (ancestorIds.has(child.id)) {
            console.warn(`Cycle detected: ${child.firstName} ${child.lastName} (${child.id}) is listed as both ancestor and descendant`);
            return false;
          }
          // If child has a spouse who is also a child of these parents, skip the spouse
          if (child.spouseId) {
            const childSpouse = memberMap.get(child.spouseId);
            if (childSpouse && uniqueChildren.some(c => c.id === childSpouse.id)) {
              // Keep the one who is biologically related (has this couple as parents)
              const childHasParent = child.parentIds?.includes(person.id) ||
                                    (spouse && child.parentIds?.includes(spouse.id)) ||
                                    (previousSpouse && child.parentIds?.includes(previousSpouse.id));
              return childHasParent;
            }
          }
          return true;
        })
        .map(child => buildNode(child, generation + 1, childAncestors));

      return {
        id: person.id,
        primary: person,
        spouse,
        children: childNodes,
        generation,
      };
    }

    const tree = buildNode(primaryFounder, 0, new Set<string>(), true); // true = root level (filter first marriage children)
    // Rebuilt, and the root re-expanded, whenever the members or the root
    // setting change. Deriving it during render instead would also reset the
    // expanded path there; left as it is.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setRootNode(tree);

    // Auto-expand the root
    setExpandedPath([tree.id]);
  }, [members, configuredRootId]);

  // Scroll to show expanded content
  useEffect(() => {
    if (containerRef.current && expandedPath.length > 0) {
      // Smooth scroll to the right to show new column
      setTimeout(() => {
        containerRef.current?.scrollTo({
          left: containerRef.current.scrollWidth,
          behavior: 'smooth',
        });
      }, 100);
    }
  }, [expandedPath]);

  // Get nodes along the expanded path
  const getExpandedNodes = useCallback((): TreeNode[] => {
    if (!rootNode) return [];

    const nodes: TreeNode[] = [rootNode];
    let current = rootNode;

    for (let i = 1; i < expandedPath.length; i++) {
      const nextId = expandedPath[i];
      const next = current.children.find(c => c.id === nextId);
      if (next) {
        nodes.push(next);
        current = next;
      } else {
        break;
      }
    }

    return nodes;
  }, [rootNode, expandedPath]);

  // Handle expanding a node
  function handleExpand(node: TreeNode, columnIndex: number) {
    // Truncate path to this column and add new node
    const newPath = [...expandedPath.slice(0, columnIndex + 1), node.id];
    setExpandedPath(newPath);
  }

  // Handle collapsing (clicking on expanded node)
  function handleCollapse(columnIndex: number) {
    // Truncate path to before this column
    setExpandedPath(expandedPath.slice(0, columnIndex));
  }

  // Get breadcrumb trail
  function getBreadcrumbs(): BreadcrumbItem[] {
    const nodes = getExpandedNodes();
    return nodes.map(node => ({
      id: node.id,
      name: getCoupleDisplayName(node),
      generation: node.generation,
    }));
  }

  // "Find a person": open the tree to the family card they are on, bring that
  // card into view with a short highlight, and open their card.
  function findPerson(member: FamilyMember) {
    const path = pathToMember(rootNode, member.id);
    if (path && viewMode === 'tree') {
      setExpandedPath(path);
      const nodeId = path[path.length - 1];
      // After the columns render and the usual scroll to the newest column.
      setTimeout(() => {
        const card = containerRef.current?.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(nodeId)}"]`);
        if (!card) return;
        card.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
        card.classList.add('ring-4', 'ring-primary', 'rounded-lg');
        setTimeout(() => card.classList.remove('ring-4', 'ring-primary', 'rounded-lg'), 2500);
      }, 400);
    }
    setSelectedPerson(member);
  }

  // Navigate to breadcrumb
  function navigateToBreadcrumb(index: number) {
    setExpandedPath(expandedPath.slice(0, index + 1));
  }

  function ageText(age: number): string {
    return `${age} ${age === 1 ? 'year' : 'years'} old`;
  }

  function calculateAge(birthDate: string, deathDate?: string): number {
    const birth = parseLocalDate(birthDate);
    const end = deathDate ? parseLocalDate(deathDate) : new Date();
    let age = end.getFullYear() - birth.getFullYear();
    // Adjust if birthday hasn't occurred yet this year
    const birthMonthDay = (birth.getMonth() + 1) * 100 + birth.getDate();
    const endMonthDay = (end.getMonth() + 1) * 100 + end.getDate();
    if (endMonthDay < birthMonthDay) age--;
    return age;
  }

  function getAgeDisplay(birthDate: string, deathDate?: string, gender?: 'male' | 'female'): string {
    const age = calculateAge(birthDate, deathDate);
    if (deathDate) {
      const { marker } = familyConfig.memorial;
      const line = memorialLine(gender);
      return marker ? `${marker} · ${line}` : line;
    }
    return ageText(age);
  }

  function formatDate(dateString: string): string {
    const date = parseLocalDate(dateString);
    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  // Get display name for a couple
  function getCoupleDisplayName(node: TreeNode): string {
    const primary = node.primary;
    const spouse = node.spouse;

    if (spouse) {
      // Use primary's last name, show both first names
      return `${primary.firstName} & ${spouse.firstName} ${primary.lastName}`;
    }
    return `${primary.firstName} ${primary.lastName}`;
  }

  // Count descendants at each generation level
  function countDescendants(node: TreeNode): {
    children: number;
    grandchildren: number;
    greatGrandchildren: number;
    greatGreatGrandchildren: number;
    greatGreatGreatGrandchildren: number;
  } {
    let grandchildren = 0;
    let greatGrandchildren = 0;
    let greatGreatGrandchildren = 0;
    let greatGreatGreatGrandchildren = 0;

    for (const child of node.children) {
      grandchildren += child.children.length;
      for (const grandchild of child.children) {
        greatGrandchildren += grandchild.children.length;
        for (const greatGrandchild of grandchild.children) {
          greatGreatGrandchildren += greatGrandchild.children.length;
          for (const greatGreatGrandchild of greatGrandchild.children) {
            greatGreatGreatGrandchildren += greatGreatGrandchild.children.length;
          }
        }
      }
    }

    return {
      children: node.children.length,
      grandchildren,
      greatGrandchildren,
      greatGreatGrandchildren,
      greatGreatGreatGrandchildren,
    };
  }

  // Format descendant counts for display
  function formatDescendantCounts(node: TreeNode): string[] {
    const counts = countDescendants(node);
    const parts: string[] = [];

    if (counts.children > 0) {
      parts.push(`${counts.children} ${counts.children === 1 ? 'child' : 'children'}`);
    }
    if (counts.grandchildren > 0) {
      parts.push(`${counts.grandchildren} ${counts.grandchildren === 1 ? 'grandchild' : 'grandchildren'}`);
    }
    if (counts.greatGrandchildren > 0) {
      parts.push(`${counts.greatGrandchildren} great-${counts.greatGrandchildren === 1 ? 'grandchild' : 'grandchildren'}`);
    }
    if (counts.greatGreatGrandchildren > 0) {
      parts.push(`${counts.greatGreatGrandchildren} great-great-${counts.greatGreatGrandchildren === 1 ? 'grandchild' : 'grandchildren'}`);
    }
    if (counts.greatGreatGreatGrandchildren > 0) {
      parts.push(`${counts.greatGreatGreatGrandchildren} great-great-great-${counts.greatGreatGreatGrandchildren === 1 ? 'grandchild' : 'grandchildren'}`);
    }

    return parts;
  }

  // Get maiden name - either explicit or derived from parents
  function getMaidenName(person: FamilyMember): string | null {
    // Only return explicitly saved maiden name - no auto-derivation for display
    // Auto-derivation only happens as a suggestion in the edit form
    return person.maidenName || null;
  }

  type RelationshipResult = {
    text: string;
    marriedTo?: FamilyMember;
  };

  function calculateRelationship(person1: FamilyMember, person2: FamilyMember, useYour = false): RelationshipResult {
    if (person1.id === person2.id) {
      return { text: useYour ? 'This is you' : 'Same person' };
    }

    const memberMap = new Map(members.map(m => [m.id, m]));
    const p1Name = useYour ? 'your' : `${person1.firstName}'s`;

    // Get all ancestors with their generation distance
    function getAncestors(person: FamilyMember, visited = new Set<string>()): Map<string, number> {
      const ancestors = new Map<string, number>();
      ancestors.set(person.id, 0);

      function traverse(current: FamilyMember, generation: number) {
        if (visited.has(current.id)) return;
        visited.add(current.id);

        if (!current.parentIds) return;

        for (const parentId of current.parentIds) {
          const parent = memberMap.get(parentId);
          if (parent) {
            const existingGen = ancestors.get(parentId);
            if (existingGen === undefined || generation + 1 < existingGen) {
              ancestors.set(parentId, generation + 1);
            }
            traverse(parent, generation + 1);
          }
        }
      }

      traverse(person, 0);
      return ancestors;
    }

    function getBloodRelationshipTitle(fromPerson: FamilyMember, toPerson: FamilyMember): string | null {
      if (fromPerson.parentIds?.includes(toPerson.id)) {
        return toPerson.gender === 'female' ? 'mother' : 'father';
      }
      if (toPerson.parentIds?.includes(fromPerson.id)) {
        return toPerson.gender === 'female' ? 'daughter' : 'son';
      }
      if (fromPerson.parentIds && toPerson.parentIds) {
        const sharedParents = fromPerson.parentIds.filter(id => toPerson.parentIds?.includes(id));
        if (sharedParents.length > 0) {
          return toPerson.gender === 'female' ? 'sister' : 'brother';
        }
      }
      const fromAncestors = getAncestors(fromPerson);
      const toAncestors = getAncestors(toPerson);

      const toDistFromFrom = fromAncestors.get(toPerson.id);
      if (toDistFromFrom !== undefined && toDistFromFrom > 1) {
        const greats = toDistFromFrom > 2 ? 'great-'.repeat(toDistFromFrom - 2) : '';
        return `${greats}${toPerson.gender === 'female' ? 'grandmother' : 'grandfather'}`;
      }
      const fromDistFromTo = toAncestors.get(fromPerson.id);
      if (fromDistFromTo !== undefined && fromDistFromTo > 1) {
        const greats = fromDistFromTo > 2 ? 'great-'.repeat(fromDistFromTo - 2) : '';
        return `${greats}${toPerson.gender === 'female' ? 'granddaughter' : 'grandson'}`;
      }

      let closestAncestor: { id: string; dist1: number; dist2: number } | null = null;
      for (const [ancestorId, dist1] of fromAncestors) {
        const dist2 = toAncestors.get(ancestorId);
        if (dist2 !== undefined && dist1 > 0 && dist2 > 0) {
          if (!closestAncestor || (dist1 + dist2) < (closestAncestor.dist1 + closestAncestor.dist2)) {
            closestAncestor = { id: ancestorId, dist1, dist2 };
          }
        }
      }

      if (closestAncestor) {
        const { dist1, dist2 } = closestAncestor;
        if (dist1 === 1 && dist2 === 2) {
          return toPerson.gender === 'female' ? 'niece' : 'nephew';
        }
        if (dist1 === 2 && dist2 === 1) {
          return toPerson.gender === 'female' ? 'aunt' : 'uncle';
        }
        if (dist1 === 1 && dist2 > 2) {
          const greats = 'great-'.repeat(dist2 - 2);
          return `${greats}${toPerson.gender === 'female' ? 'niece' : 'nephew'}`;
        }
        if (dist2 === 1 && dist1 > 2) {
          const greats = 'great-'.repeat(dist1 - 2);
          return `${greats}${toPerson.gender === 'female' ? 'aunt' : 'uncle'}`;
        }
        const cousinDegree = Math.min(dist1, dist2) - 1;
        if (cousinDegree > 0) {
          const removal = Math.abs(dist1 - dist2);
          const ordinal = (n: number) => {
            if (n === 1) return 'first';
            if (n === 2) return 'second';
            if (n === 3) return 'third';
            if (n === 4) return 'fourth';
            if (n === 5) return 'fifth';
            if (n === 6) return 'sixth';
            return `${n}th`;
          };
          let rel = `${ordinal(cousinDegree)} cousin`;
          if (removal > 0) {
            const removalText = removal === 1 ? 'once' : removal === 2 ? 'twice' : removal === 3 ? 'three times' : `${removal} times`;
            rel += ` ${removalText} removed`;
          }
          return rel;
        }
      }

      return null;
    }

    if (person1.parentIds?.includes(person2.id)) {
      return { text: `${person2.firstName} is ${p1Name} ${person2.gender === 'female' ? 'mother' : 'father'}` };
    }
    if (person2.parentIds?.includes(person1.id)) {
      return { text: `${person2.firstName} is ${p1Name} ${person2.gender === 'female' ? 'daughter' : 'son'}` };
    }
    if (person1.spouseId === person2.id || person2.spouseId === person1.id) {
      return { text: useYour ? `${person2.firstName} is your spouse` : `${person1.firstName} and ${person2.firstName} are married` };
    }
    if (person1.parentIds && person2.parentIds) {
      const sharedParents = person1.parentIds.filter(id => person2.parentIds?.includes(id));
      if (sharedParents.length > 0) {
        return { text: `${person2.firstName} is ${p1Name} ${person2.gender === 'female' ? 'sister' : 'brother'}` };
      }
    }

    const person1Spouse = person1.spouseId ? memberMap.get(person1.spouseId) : null;

    if (person1Spouse && person1Spouse.parentIds?.includes(person2.id)) {
      return { text: `${person2.firstName} is ${p1Name} ${person2.gender === 'female' ? 'mother' : 'father'}-in-law` };
    }

    const person1Children = members.filter(m => m.parentIds?.includes(person1.id));
    for (const child of person1Children) {
      if (child.spouseId === person2.id || person2.spouseId === child.id) {
        return { text: `${person2.firstName} is ${p1Name} ${person2.gender === 'female' ? 'daughter' : 'son'}-in-law` };
      }
    }

    if (person1Spouse && person1Spouse.parentIds && person2.parentIds) {
      const spouseSharedParents = person1Spouse.parentIds.filter(id => person2.parentIds?.includes(id));
      if (spouseSharedParents.length > 0 && person2.id !== person1Spouse.id) {
        return { text: `${person2.firstName} is ${p1Name} ${person2.gender === 'female' ? 'sister' : 'brother'}-in-law` };
      }
    }
    if (person1.parentIds) {
      const person1Siblings = members.filter(m =>
        m.id !== person1.id &&
        m.parentIds?.some(pid => person1.parentIds?.includes(pid))
      );
      for (const sibling of person1Siblings) {
        if (sibling.spouseId === person2.id || person2.spouseId === sibling.id) {
          return { text: `${person2.firstName} is ${p1Name} ${person2.gender === 'female' ? 'sister' : 'brother'}-in-law` };
        }
      }
    }

    const ancestors1 = getAncestors(person1);
    const ancestors2 = getAncestors(person2);

    const person2DistFromPerson1 = ancestors1.get(person2.id);
    if (person2DistFromPerson1 !== undefined && person2DistFromPerson1 > 1) {
      const greats = person2DistFromPerson1 > 2 ? 'great-'.repeat(person2DistFromPerson1 - 2) : '';
      const title = person2.gender === 'female' ? 'grandmother' : 'grandfather';
      return { text: `${person2.firstName} is ${p1Name} ${greats}${title}` };
    }
    const person1DistFromPerson2 = ancestors2.get(person1.id);
    if (person1DistFromPerson2 !== undefined && person1DistFromPerson2 > 1) {
      const greats = person1DistFromPerson2 > 2 ? 'great-'.repeat(person1DistFromPerson2 - 2) : '';
      const title = person2.gender === 'female' ? 'granddaughter' : 'grandson';
      return { text: `${person2.firstName} is ${p1Name} ${greats}${title}` };
    }

    let closestCommonAncestor: { id: string; dist1: number; dist2: number } | null = null;

    for (const [ancestorId, dist1] of ancestors1) {
      const dist2 = ancestors2.get(ancestorId);
      if (dist2 !== undefined && dist1 > 0 && dist2 > 0) {
        if (!closestCommonAncestor || (dist1 + dist2) < (closestCommonAncestor.dist1 + closestCommonAncestor.dist2)) {
          closestCommonAncestor = { id: ancestorId, dist1, dist2 };
        }
      }
    }

    if (!closestCommonAncestor) {
      const person2Spouse = person2.spouseId ? memberMap.get(person2.spouseId) : null;
      if (person2Spouse) {
        const relationToSpouse = getBloodRelationshipTitle(person1, person2Spouse);
        if (relationToSpouse) {
          const tense = person2.deathDate ? 'was married to' : 'is married to';
          return {
            text: `${person2.firstName} ${tense} ${p1Name} ${relationToSpouse} `,
            marriedTo: person2Spouse
          };
        }
      }
      return { text: 'No direct blood relationship found' };
    }

    const { dist1, dist2 } = closestCommonAncestor;

    if (dist1 === 1 && dist2 === 2) {
      return { text: `${person2.firstName} is ${p1Name} ${person2.gender === 'female' ? 'niece' : 'nephew'}` };
    }
    if (dist1 === 2 && dist2 === 1) {
      return { text: `${person2.firstName} is ${p1Name} ${person2.gender === 'female' ? 'aunt' : 'uncle'}` };
    }
    if (dist1 === 1 && dist2 > 2) {
      const greats = 'great-'.repeat(dist2 - 2);
      return { text: `${person2.firstName} is ${p1Name} ${greats}${person2.gender === 'female' ? 'niece' : 'nephew'}` };
    }
    if (dist2 === 1 && dist1 > 2) {
      const greats = 'great-'.repeat(dist1 - 2);
      return { text: `${person2.firstName} is ${p1Name} ${greats}${person2.gender === 'female' ? 'aunt' : 'uncle'}` };
    }

    const cousinDegree = Math.min(dist1, dist2) - 1;
    const removal = Math.abs(dist1 - dist2);

    if (cousinDegree === 0) {
      return { text: 'Close family relationship' };
    }

    const ordinal = (n: number) => {
      if (n === 1) return 'first';
      if (n === 2) return 'second';
      if (n === 3) return 'third';
      if (n === 4) return 'fourth';
      if (n === 5) return 'fifth';
      if (n === 6) return 'sixth';
      return `${n}th`;
    };

    let relationship = `${ordinal(cousinDegree)} cousin`;
    if (removal > 0) {
      const removalText = removal === 1 ? 'once' : removal === 2 ? 'twice' : removal === 3 ? 'three times' : `${removal} times`;
      relationship += `, ${removalText} removed`;
    }

    return { text: `${person2.firstName} is ${p1Name} ${relationship}` };
  }

  // Render a single person card (for detail modal)
  function renderPersonCard(person: FamilyMember, isSpouse = false) {
    const isDeceased = !!person.deathDate;
    const maidenName = getMaidenName(person);

    return (
      <button
        key={person.id}
        onClick={(e) => {
          e.stopPropagation();
          setSelectedPerson(person);
        }}
        className={`flex items-center gap-3 p-2 rounded-lg hover:bg-gray-50 transition-colors text-left w-full ${
          isSpouse ? 'border-l-2 border-accent/30 ml-2 pl-4' : ''
        }`}
      >
        {person.photoUrl ? (
          <img
            src={person.photoUrl}
            alt={`${person.firstName} ${person.lastName}`}
            className="w-10 h-10 rounded-full object-cover border-2 border-primary/30"
          />
        ) : (
          <div className={`w-10 h-10 rounded-full flex items-center justify-center text-white font-display text-lg border-2 ${
            isDeceased
              ? 'bg-gray-400 border-gray-300'
              : 'bg-gradient-to-br from-primary to-secondary border-primary/30'
          }`}>
            {person.firstName[0]}
          </div>
        )}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className={`font-medium truncate ${isDeceased ? 'text-text/60' : 'text-text'}`}>
              {person.firstName} {person.middleName ? `${person.middleName} ` : ''}{person.lastName}
            </span>
            {isDeceased && <span className="text-xs text-text/40">🕯️</span>}
          </div>
          {/* Maiden name - explicit or derived from parents */}
          {maidenName && (
            <div className="text-xs text-text/50 italic">née {maidenName}</div>
          )}
          {person.birthDate && (
            <div className="text-xs text-text/50">
              {formatDate(person.birthDate)}
              {person.birthDate && ` · ${getAgeDisplay(person.birthDate, person.deathDate, person.gender)}`}
            </div>
          )}
        </div>
      </button>
    );
  }

  // Render a couple node (expandable)
  function renderCoupleNode(node: TreeNode, isExpanded: boolean, onExpand: () => void, onCollapse: () => void) {
    const hasChildren = node.children.length > 0;
    const isDeceased = !!node.primary.deathDate && (!node.spouse || !!node.spouse.deathDate);

    // Look up previous spouse if there is one
    const previousSpouse = node.primary.previousSpouseId
      ? members.find(m => m.id === node.primary.previousSpouseId)
      : null;
    const previousSpouseName = previousSpouse
      ? `${previousSpouse.firstName} ${previousSpouse.lastName}`
      : node.primary.previousSpouseName;

    return (
      <div
        className={`bg-white rounded-lg border-2 transition-all cursor-pointer ${
          isExpanded
            ? 'border-primary shadow-lg'
            : hasChildren
              ? 'border-gray-200 hover:border-primary/50 hover:shadow-md'
              : 'border-gray-100'
        }`}
        onClick={hasChildren ? (isExpanded ? onCollapse : onExpand) : undefined}
      >
        <div className="p-3">
          {/* Primary person */}
          {renderPersonCard(node.primary)}

          {/* Previous Spouse (deceased/divorced) */}
          {(previousSpouse || previousSpouseName) && (
            <>
              <div className="flex items-center gap-2 my-1 ml-2">
                <div className="h-px flex-1 bg-gray-300"></div>
                <span className="text-text/50 text-xs">
                  married{node.primary.previousMarriageDate && ` ${node.primary.previousMarriageDate.split('-')[0]}`}
                </span>
                <div className="h-px flex-1 bg-gray-300"></div>
              </div>
              {previousSpouse ? (
                renderPersonCard(previousSpouse, true)
              ) : (
                <div className="flex items-center gap-3 p-2 rounded-lg border-l-2 border-gray-300 ml-2 pl-4">
                  <div className="w-10 h-10 rounded-full bg-gray-400 flex items-center justify-center text-white font-display text-lg">
                    {previousSpouseName![0]}
                  </div>
                  <div className="flex-1 min-w-0">
                    <span className="font-medium text-text/60">{previousSpouseName}</span>
                    <div className="text-xs text-text/40">(not in tree)</div>
                  </div>
                </div>
              )}
            </>
          )}

          {/* Current Spouse */}
          {node.spouse && (
            <>
              <div className="flex items-center gap-2 my-1 ml-2">
                <div className="h-px flex-1 bg-accent/20"></div>
                <span className="text-accent text-xs">
                  married{node.primary.marriageDate && ` ${node.primary.marriageDate.split('-')[0]}`}
                </span>
                <div className="h-px flex-1 bg-accent/20"></div>
              </div>
              {renderPersonCard(node.spouse, true)}
            </>
          )}
        </div>

        {/* Children indicator with descendant counts */}
        {hasChildren && (
          <div className={`flex items-center justify-between px-3 py-2 border-t ${
            isExpanded ? 'bg-primary/5 border-primary/20' : 'bg-gray-50 border-gray-100'
          }`}>
            <div className="flex flex-col gap-0.5">
              {formatDescendantCounts(node).map((text, idx) => (
                <span key={idx} className={`text-xs font-medium ${idx === 0 ? 'text-text/60' : 'text-text/40'}`}>
                  {text}
                </span>
              ))}
            </div>
            <span className={`text-lg transition-transform ${isExpanded ? 'rotate-90' : ''}`}>
              →
            </span>
          </div>
        )}
      </div>
    );
  }

  // Render the founding couple as equals (side-by-side)
  function renderFoundingCouple(node: TreeNode, isExpanded: boolean, onExpand: () => void, onCollapse: () => void) {
    const hasChildren = node.children.length > 0;

    // Render individual founder card (more compact for side-by-side layout)
    function renderFounderCard(person: FamilyMember) {
      const isDeceased = !!person.deathDate;

      return (
        <button
          onClick={(e) => {
            e.stopPropagation();
            setSelectedPerson(person);
          }}
          className="flex flex-col items-center gap-2 p-3 rounded-lg hover:bg-amber-100 transition-colors text-center flex-1"
        >
          {person.photoUrl ? (
            <img
              src={person.photoUrl}
              alt={`${person.firstName} ${person.lastName}`}
              className="w-14 h-14 rounded-full object-cover border-3 border-amber-400 shadow-md"
            />
          ) : (
            <div className={`w-14 h-14 rounded-full flex items-center justify-center text-white font-display text-xl border-3 shadow-md ${
              isDeceased
                ? 'bg-gray-400 border-gray-300'
                : 'bg-gradient-to-br from-amber-500 to-amber-600 border-amber-400'
            }`}>
              {person.firstName[0]}
            </div>
          )}
          <div className="min-w-0 text-center">
            <div className="flex items-center justify-center gap-1">
              <span className={`font-semibold text-sm ${isDeceased ? 'text-text/60' : 'text-text'}`}>
                {person.firstName}
              </span>
              {isDeceased && <span className="text-xs text-text/40">🕯️</span>}
            </div>
            <div className={`font-medium text-sm ${isDeceased ? 'text-text/50' : 'text-text/70'}`}>
              {person.middleName ? `${person.middleName} ` : ''}{person.lastName}
            </div>
            {person.birthDate && (
              <div className="text-xs text-text/50 mt-0.5">
                {getYear(person.birthDate)}{person.deathDate ? ` - ${getYear(person.deathDate)}` : ''}
              </div>
            )}
          </div>
        </button>
      );
    }

    // Get year from date string
    function getYear(dateStr: string): string {
      return dateStr.split('-')[0];
    }

    return (
      <div
        className={`bg-white rounded-lg border-2 transition-all cursor-pointer ${
          isExpanded
            ? 'border-amber-500 shadow-lg'
            : hasChildren
              ? 'border-amber-200 hover:border-amber-400 hover:shadow-md'
              : 'border-amber-100'
        }`}
        onClick={hasChildren ? (isExpanded ? onCollapse : onExpand) : undefined}
      >
        <div className="p-2">
          {/* Both founders side-by-side */}
          <div className="flex items-center gap-2">
            {renderFounderCard(node.primary)}

            {node.spouse && (
              <>
                {/* Ampersand connector */}
                <div className="flex flex-col items-center justify-center">
                  <div className="text-2xl font-display text-amber-500">&</div>
                </div>
                {renderFounderCard(node.spouse)}
              </>
            )}
          </div>
        </div>

        {/* Children indicator with descendant counts */}
        {hasChildren && (
          <div className={`flex items-center justify-between px-3 py-2 border-t ${
            isExpanded ? 'bg-amber-100/50 border-amber-200' : 'bg-amber-50 border-amber-100'
          }`}>
            <div className="flex flex-col gap-0.5">
              {formatDescendantCounts(node).map((text, idx) => (
                <span key={idx} className={`text-xs font-medium ${idx === 0 ? 'text-text/60' : 'text-text/40'}`}>
                  {text}
                </span>
              ))}
            </div>
            <span className={`text-lg transition-transform ${isExpanded ? 'rotate-90' : ''}`}>
              →
            </span>
          </div>
        )}
      </div>
    );
  }

  // Render a column of children
  function renderColumn(parentNode: TreeNode, columnIndex: number) {
    const expandedChildId = expandedPath[columnIndex + 1];

    return (
      <div key={`column-${columnIndex}`} className="flex-shrink-0 w-[85vw] max-w-72 sm:w-72 snap-start flex flex-col">
        {/* Column header */}
        <div className="bg-gradient-to-r from-primary to-secondary text-white px-4 py-2 rounded-t-lg">
          <h3 className="font-display font-semibold text-sm">
            Generation {parentNode.generation + 2}
          </h3>
          <p className="text-xs text-white/70">
            Children of {getCoupleDisplayName(parentNode)}
          </p>
        </div>

        {/* Children list */}
        <div className="flex-1 bg-white/50 backdrop-blur rounded-b-lg border border-gray-200 border-t-0 p-3 space-y-3 sm:overflow-y-auto sm:max-h-[calc(100vh-300px)]">
          {parentNode.children.map(child => (
            <div key={child.id} data-node-id={child.id}>
              {renderCoupleNode(
                child,
                child.id === expandedChildId,
                () => handleExpand(child, columnIndex),
                () => handleCollapse(columnIndex + 1)
              )}
            </div>
          ))}
        </div>
      </div>
    );
  }

  const expandedNodes = getExpandedNodes();
  const breadcrumbs = getBreadcrumbs();

  // Get parents of the founding couple (paternal = the root member's parents, maternal = their spouse's parents)
  // Also get first marriage info (previous spouse and their children)
  const getFoundingAncestralInfo = useCallback(() => {
    if (!rootNode) return { paternal: null, maternal: null, firstMarriage: null };

    const memberMap = new Map(members.map(m => [m.id, m]));

    // Get primary's parents (the root member's parents = paternal side)
    let paternalParents: { father?: FamilyMember; mother?: FamilyMember } | null = null;
    if (rootNode.primary.parentIds && rootNode.primary.parentIds.length > 0) {
      const parents = rootNode.primary.parentIds
        .map(pid => memberMap.get(pid))
        .filter((p): p is FamilyMember => !!p);

      if (parents.length > 0) {
        const father = parents.find(p => p.gender === 'male');
        const mother = parents.find(p => p.gender === 'female');
        paternalParents = { father, mother };
      }
    }

    // Get spouse's parents (the spouse's parents = maternal side)
    let maternalParents: { father?: FamilyMember; mother?: FamilyMember } | null = null;
    if (rootNode.spouse?.parentIds && rootNode.spouse.parentIds.length > 0) {
      const parents = rootNode.spouse.parentIds
        .map(pid => memberMap.get(pid))
        .filter((p): p is FamilyMember => !!p);

      if (parents.length > 0) {
        const father = parents.find(p => p.gender === 'male');
        const mother = parents.find(p => p.gender === 'female');
        maternalParents = { father, mother };
      }
    }

    // Get first marriage info - children of primary who don't have current spouse as parent
    // These are children from a previous marriage
    let firstMarriage: { spouse?: FamilyMember; children: FamilyMember[] } | null = null;
    if (rootNode.spouse) {
      // Find children of primary whose mother is NOT the current spouse
      const firstMarriageChildren = members.filter(m => {
        if (!m.parentIds) return false;
        // Must have primary as parent
        const hasPrimaryAsParent = m.parentIds.includes(rootNode.primary.id);
        // Must NOT have current spouse as parent
        const hasCurrentSpouseAsParent = m.parentIds.includes(rootNode.spouse!.id);
        return hasPrimaryAsParent && !hasCurrentSpouseAsParent;
      });

      if (firstMarriageChildren.length > 0) {
        // Try to find the first spouse - look for the other parent of these children
        let firstSpouse: FamilyMember | undefined;
        for (const child of firstMarriageChildren) {
          if (child.parentIds) {
            const otherParentId = child.parentIds.find(pid => pid !== rootNode.primary.id);
            if (otherParentId) {
              firstSpouse = memberMap.get(otherParentId);
              if (firstSpouse) break;
            }
          }
        }

        // Sort children by birth date
        const sortedChildren = [...firstMarriageChildren].sort((a, b) => {
          if (!a.birthDate) return 1;
          if (!b.birthDate) return -1;
          return a.birthDate.localeCompare(b.birthDate);
        });

        firstMarriage = { spouse: firstSpouse, children: sortedChildren };
      }
    }

    return { paternal: paternalParents, maternal: maternalParents, firstMarriage };
  }, [rootNode, members]);

  const foundingAncestralInfo = getFoundingAncestralInfo();
  const hasAncestors = !!(foundingAncestralInfo.paternal || foundingAncestralInfo.maternal || foundingAncestralInfo.firstMarriage);

  if (!rootNode) {
    return (
      <div className="card text-center text-text/60 py-12">
        <p>No family data available yet.</p>
        <p className="text-sm mt-2">Add family members in the Admin Panel to see the tree.</p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="card">
        <div className="flex flex-col gap-3 sm:flex-row sm:justify-between sm:items-start mb-4">
          <div>
            <h2 className="text-2xl font-display mb-2">{viewMode === 'map' ? 'Family Map' : 'Family Tree'}</h2>
            <p className="text-text/70 font-ui text-sm">
              {viewMode === 'map'
                ? 'Click a pin to see who is there, then a name to open their card'
                : 'Click on a family to expand and view their children'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 sm:gap-4">
            {isEnabled('map') && (
            <div className="inline-flex rounded-lg border border-gray-200 p-0.5 text-sm" role="group" aria-label="View">
              {(['tree', 'map'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => onViewModeChange(mode)}
                  aria-pressed={viewMode === mode}
                  className={`px-4 py-2 sm:px-3 sm:py-1 rounded-md transition-colors ${
                    viewMode === mode ? 'bg-primary text-white' : 'text-text/70 hover:bg-gray-100'
                  }`}
                >
                  {mode === 'tree' ? 'Tree' : 'Map'}
                </button>
              ))}
            </div>
            )}
            <button
              onClick={() => {
                const self = members.find(m => m.id === userData?.familyMemberId);
                if (self && !relationshipPerson1) setRelationshipPerson1(self);
                setShowRelationshipFinder(true);
              }}
              className="flex items-center gap-2 px-3 py-2.5 sm:py-1.5 text-sm bg-secondary/10 text-secondary hover:bg-secondary/20 rounded-lg transition-colors"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
              </svg>
              Find Relationship
            </button>
            <div className="sm:text-right">
              <div className="text-sm text-text/60">
                <strong>{members.length}</strong> family members
              </div>
            </div>
          </div>
        </div>

        <div className="mb-3">
          <PersonSearch members={members} onPick={findPerson} />
        </div>

        {/* Breadcrumb navigation */}
        {viewMode === 'tree' && breadcrumbs.length > 1 && (
          <div className="flex items-center gap-2 flex-wrap bg-gray-50 rounded-lg p-2">
            {breadcrumbs.map((crumb, index) => (
              <div key={crumb.id} className="flex items-center">
                {index > 0 && <span className="text-text/30 mx-1">→</span>}
                <button
                  onClick={() => navigateToBreadcrumb(index)}
                  className={`px-3 py-2 sm:px-2 sm:py-1 rounded text-sm transition-colors ${
                    index === breadcrumbs.length - 1
                      ? 'bg-primary text-white font-medium'
                      : 'text-text/70 hover:text-primary hover:bg-primary/10'
                  }`}
                >
                  {crumb.name}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {viewMode === 'map' && (
        <FamilyMap
          members={members}
          onSelectMember={setSelectedPerson}
          selfMember={members.find(m => m.id === userData?.familyMemberId) ?? null}
          onSetSelfHidden={setSelfHiddenOnMap}
        />
      )}

      {/* Horizontal scrolling tree (kept mounted, hidden, while the map is shown) */}
      <div
        ref={containerRef}
        className={viewMode === 'map' ? 'hidden' : 'overflow-x-auto pb-4 snap-x snap-mandatory sm:snap-none'}
        style={{ scrollBehavior: 'smooth' }}
      >
        <div className="flex gap-6 min-w-max p-1">
          {/* Ancestors columns (shown when expanded) */}
          {showAncestors && hasAncestors && (
            <>
              {/* First Marriage (previous spouse and children) */}
              {foundingAncestralInfo.firstMarriage && (
                <div className="flex-shrink-0 w-[85vw] max-w-64 sm:w-64 snap-start">
                  <div className="bg-gradient-to-r from-rose-600 to-rose-500 text-white px-4 py-2 rounded-t-lg">
                    <h3 className="font-display font-semibold text-sm">
                      First Marriage
                    </h3>
                    <p className="text-xs text-white/70">
                      {rootNode.primary.firstName}&apos;s Previous Family
                    </p>
                  </div>
                  <div className="bg-rose-50 rounded-b-lg border-2 border-rose-200 border-t-0 p-3 space-y-2">
                    {/* First Spouse */}
                    {foundingAncestralInfo.firstMarriage.spouse && (
                      <button
                        onClick={() => setSelectedPerson(foundingAncestralInfo.firstMarriage!.spouse!)}
                        className="flex items-center gap-2 p-2 rounded-lg hover:bg-rose-100 transition-colors text-left w-full border-b border-rose-200 pb-3"
                      >
                        <div className="w-8 h-8 rounded-full bg-gray-400 flex items-center justify-center text-white text-sm">
                          {foundingAncestralInfo.firstMarriage.spouse.firstName[0]}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="font-medium text-sm text-text/70 truncate">
                            {foundingAncestralInfo.firstMarriage.spouse.firstName} {foundingAncestralInfo.firstMarriage.spouse.lastName}
                          </div>
                          <div className="text-xs text-text/50">🕯️ First Spouse</div>
                        </div>
                      </button>
                    )}
                    {/* Children from first marriage */}
                    {foundingAncestralInfo.firstMarriage.children.length > 0 && (
                      <div className="pt-1">
                        <p className="text-xs text-rose-600 uppercase tracking-wide mb-2 font-medium">
                          Children ({foundingAncestralInfo.firstMarriage.children.length})
                        </p>
                        {foundingAncestralInfo.firstMarriage.children.map(child => (
                          <button
                            key={child.id}
                            onClick={() => setSelectedPerson(child)}
                            className="flex items-center gap-2 p-2 rounded-lg hover:bg-rose-100 transition-colors text-left w-full"
                          >
                            <div className="w-8 h-8 rounded-full bg-gray-400 flex items-center justify-center text-white text-sm">
                              {child.firstName[0]}
                            </div>
                            <div className="flex-1 min-w-0">
                              <div className="font-medium text-sm text-text/70 truncate">
                                {child.firstName} {child.lastName}
                              </div>
                              <div className="text-xs text-text/50">🕯️ {child.gender === 'male' ? 'Son' : 'Daughter'}</div>
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Paternal ancestors (the root member's parents) */}
              {foundingAncestralInfo.paternal && (
                <div className="flex-shrink-0 w-[85vw] max-w-64 sm:w-64 snap-start">
                  <div className="bg-gradient-to-r from-slate-600 to-slate-500 text-white px-4 py-2 rounded-t-lg">
                    <h3 className="font-display font-semibold text-sm">
                      Paternal Line
                    </h3>
                    <p className="text-xs text-white/70">
                      {rootNode.primary.firstName}&apos;s Parents
                    </p>
                  </div>
                  <div className="bg-slate-50 rounded-b-lg border-2 border-slate-200 border-t-0 p-3 space-y-2">
                    {foundingAncestralInfo.paternal.father && (
                      <button
                        onClick={() => setSelectedPerson(foundingAncestralInfo.paternal!.father!)}
                        className="flex items-center gap-2 p-2 rounded-lg hover:bg-slate-100 transition-colors text-left w-full"
                      >
                        <div className="w-8 h-8 rounded-full bg-gray-400 flex items-center justify-center text-white text-sm">
                          {foundingAncestralInfo.paternal.father.firstName[0]}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="font-medium text-sm text-text/70 truncate">
                            {foundingAncestralInfo.paternal.father.firstName} {foundingAncestralInfo.paternal.father.lastName}
                          </div>
                          <div className="text-xs text-text/50">🕯️ Father</div>
                        </div>
                      </button>
                    )}
                    {foundingAncestralInfo.paternal.mother && (
                      <button
                        onClick={() => setSelectedPerson(foundingAncestralInfo.paternal!.mother!)}
                        className="flex items-center gap-2 p-2 rounded-lg hover:bg-slate-100 transition-colors text-left w-full"
                      >
                        <div className="w-8 h-8 rounded-full bg-gray-400 flex items-center justify-center text-white text-sm">
                          {foundingAncestralInfo.paternal.mother.firstName[0]}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="font-medium text-sm text-text/70 truncate">
                            {foundingAncestralInfo.paternal.mother.firstName} {foundingAncestralInfo.paternal.mother.lastName}
                          </div>
                          <div className="text-xs text-text/50">🕯️ Mother</div>
                        </div>
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Maternal ancestors (the spouse's parents) */}
              {foundingAncestralInfo.maternal && rootNode.spouse && (
                <div className="flex-shrink-0 w-[85vw] max-w-64 sm:w-64 snap-start">
                  <div className="bg-gradient-to-r from-slate-600 to-slate-500 text-white px-4 py-2 rounded-t-lg">
                    <h3 className="font-display font-semibold text-sm">
                      Maternal Line
                    </h3>
                    <p className="text-xs text-white/70">
                      {rootNode.spouse.firstName}&apos;s Parents
                    </p>
                  </div>
                  <div className="bg-slate-50 rounded-b-lg border-2 border-slate-200 border-t-0 p-3 space-y-2">
                    {foundingAncestralInfo.maternal.father && (
                      <button
                        onClick={() => setSelectedPerson(foundingAncestralInfo.maternal!.father!)}
                        className="flex items-center gap-2 p-2 rounded-lg hover:bg-slate-100 transition-colors text-left w-full"
                      >
                        <div className="w-8 h-8 rounded-full bg-gray-400 flex items-center justify-center text-white text-sm">
                          {foundingAncestralInfo.maternal.father.firstName[0]}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="font-medium text-sm text-text/70 truncate">
                            {foundingAncestralInfo.maternal.father.firstName} {foundingAncestralInfo.maternal.father.lastName}
                          </div>
                          <div className="text-xs text-text/50">🕯️ Father</div>
                        </div>
                      </button>
                    )}
                    {foundingAncestralInfo.maternal.mother && (
                      <button
                        onClick={() => setSelectedPerson(foundingAncestralInfo.maternal!.mother!)}
                        className="flex items-center gap-2 p-2 rounded-lg hover:bg-slate-100 transition-colors text-left w-full"
                      >
                        <div className="w-8 h-8 rounded-full bg-gray-400 flex items-center justify-center text-white text-sm">
                          {foundingAncestralInfo.maternal.mother.firstName[0]}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="font-medium text-sm text-text/70 truncate">
                            {foundingAncestralInfo.maternal.mother.firstName} {foundingAncestralInfo.maternal.mother.lastName}
                          </div>
                          <div className="text-xs text-text/50">🕯️ Mother</div>
                        </div>
                      </button>
                    )}
                  </div>
                </div>
              )}

            </>
          )}

          {/* Root column - Founding Couple */}
          <div className="flex-shrink-0 w-[85vw] max-w-80 sm:w-80 snap-start">
            <div className="bg-gradient-to-r from-amber-600 to-amber-500 text-white px-4 py-2 rounded-t-lg">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="font-display font-semibold text-sm">
                    Founding Generation
                  </h3>
                  <p className="text-xs text-white/70">
                    Generation 1
                  </p>
                </div>
                {/* Expand ancestors button */}
                {hasAncestors && (
                  <button
                    onClick={() => setShowAncestors(!showAncestors)}
                    className="px-2 py-1 text-xs bg-white/20 hover:bg-white/30 rounded transition-colors"
                    title={showAncestors ? 'Hide ancestors' : 'Show ancestors'}
                  >
                    {showAncestors ? '← Hide' : '← Ancestors'}
                  </button>
                )}
              </div>
            </div>
            <div className="bg-amber-50 rounded-b-lg border-2 border-amber-200 border-t-0 p-3" data-node-id={rootNode.id}>
              {renderFoundingCouple(
                rootNode,
                rootNode.children.length > 0 && expandedPath.includes(rootNode.id),
                () => handleExpand(rootNode, -1),
                () => setExpandedPath([rootNode.id])
              )}
            </div>
          </div>

          {/* Expanded generations */}
          {expandedNodes.slice(0, -1).map((node, index) => (
            node.children.length > 0 && renderColumn(node, index)
          ))}

          {/* Show children of the last expanded node if it has children */}
          {expandedNodes.length > 0 &&
           expandedNodes[expandedNodes.length - 1].children.length > 0 && (
            renderColumn(expandedNodes[expandedNodes.length - 1], expandedNodes.length - 1)
          )}
        </div>
      </div>

      {/* Person Detail Modal */}
      {selectedPerson && (
        <div className="modal-overlay" onClick={() => setSelectedPerson(null)}>
          <div className="modal-content max-w-md" onClick={(e) => e.stopPropagation()}>
            <div className="p-6">
              <div className="flex justify-between items-start mb-6">
                <div>
                  <h2 className="text-2xl font-display text-primary">
                    {selectedPerson.firstName} {selectedPerson.middleName ? `${selectedPerson.middleName} ` : ''}{selectedPerson.lastName}
                  </h2>
                  {getMaidenName(selectedPerson) && (
                    <p className="text-sm text-text/60 font-ui">
                      née {getMaidenName(selectedPerson)}
                    </p>
                  )}
                  {selectedPerson.previousName && (
                    <p className="text-sm text-text/60 font-ui">
                      (formerly {selectedPerson.previousName})
                    </p>
                  )}
                </div>
                <button
                  onClick={() => setSelectedPerson(null)}
                  className="text-text/50 hover:text-text text-2xl leading-none"
                >
                  ×
                </button>
              </div>

              {(() => {
                const loggedInMemberId = userData?.familyMemberId;
                if (!loggedInMemberId || loggedInMemberId === selectedPerson.id) {
                  return null;
                }

                const loggedInMember = members.find(m => m.id === loggedInMemberId);
                if (!loggedInMember) {
                  return null;
                }

                const relationship = calculateRelationship(loggedInMember, selectedPerson, true);

                if (relationship.text === 'No direct blood relationship found') {
                  return null;
                }

                return (
                  <div className="mb-4 bg-gradient-to-r from-secondary/10 to-primary/10 rounded-lg p-3 border border-secondary/20">
                    <div className="flex items-center gap-2 flex-wrap">
                      <svg className="w-5 h-5 text-secondary flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z" />
                      </svg>
                      <span className="text-sm font-medium text-text/80">
                        {relationship.marriedTo ? (
                          <>
                            {relationship.text.split(relationship.marriedTo.firstName)[0]}
                            <button
                              onClick={() => setSelectedPerson(relationship.marriedTo!)}
                              className="text-primary hover:underline font-semibold"
                            >
                              {relationship.marriedTo.firstName}
                            </button>
                          </>
                        ) : (
                          relationship.text
                        )}
                      </span>
                    </div>
                  </div>
                );
              })()}

              {selectedPerson.photoUrl && (
                <div className="mb-6 text-center">
                  <img
                    src={selectedPerson.photoUrl}
                    alt={`${selectedPerson.firstName} ${selectedPerson.lastName}`}
                    className="w-32 h-32 rounded-full object-cover mx-auto border-4 border-primary shadow-lg"
                  />
                </div>
              )}

              <div className="space-y-4 font-ui">
                {selectedPerson.birthDate && (
                  <div className="flex justify-between items-start">
                    <div>
                      <p className="text-xs text-text/50 uppercase tracking-wide">Born</p>
                      <p className="font-semibold">{formatDate(selectedPerson.birthDate)}</p>
                    </div>
                    {!selectedPerson.deathDate && (
                      <span className="px-2 py-1 bg-emerald-100 text-emerald-700 text-sm rounded">
                        {ageText(calculateAge(selectedPerson.birthDate))}
                      </span>
                    )}
                  </div>
                )}

                {selectedPerson.deathDate && selectedPerson.birthDate && (
                  <div className="bg-gray-50 rounded-lg p-3 border border-gray-200">
                    <div className="flex items-center gap-2 mb-2">
                      <span className="text-lg">🕯️</span>
                      <p className="text-xs text-text/50 uppercase tracking-wide">
                        {familyConfig.memorial.marker ? `${familyConfig.memorial.marker} · ` : ''}{memorialLine(selectedPerson.gender)}
                      </p>
                    </div>
                    <p className="font-semibold">{formatDate(selectedPerson.deathDate)}</p>
                    <p className="text-sm text-text/70 mt-1">
                      Passed at age {calculateAge(selectedPerson.birthDate, selectedPerson.deathDate)}
                    </p>
                  </div>
                )}

                {selectedPerson.birthPlace && (
                  <div>
                    <p className="text-xs text-text/50 uppercase tracking-wide">Birth Place</p>
                    <p className="font-semibold">{selectedPerson.birthPlace}</p>
                  </div>
                )}

                {selectedPerson.deathDate && selectedPerson.deathPlace && (
                  <div>
                    <p className="text-xs text-text/50 uppercase tracking-wide">Place of Passing</p>
                    <p className="font-semibold">{selectedPerson.deathPlace}</p>
                  </div>
                )}

                {selectedPerson.deathDate && (() => {
                  const burial = effectiveBurial(selectedPerson);
                  if (!burial) return null;
                  const where = formatBurialPlace(burial);
                  const plot = formatBurialPlot(burial);
                  return (
                    <div>
                      <p className="text-xs text-text/50 uppercase tracking-wide">Burial</p>
                      {where && <p className="font-semibold">{where}</p>}
                      {plot && <p className="text-sm">{plot}</p>}
                      {burial.hebrewName && (
                        <p className="text-sm" dir="auto">
                          <span className="text-text/50">On the stone: </span>
                          {burial.hebrewName}
                        </p>
                      )}
                      {burial.notes && <p className="text-sm text-text/70 whitespace-pre-line">{burial.notes}</p>}
                    </div>
                  );
                })()}

                {selectedPerson.biography && (
                  <div>
                    <p className="text-xs text-text/50 uppercase tracking-wide">Biography</p>
                    <p className="text-sm leading-relaxed mt-1">
                      {renderBiographyWithLinks(selectedPerson.biography, members, setSelectedPerson)}
                    </p>
                  </div>
                )}

                {/* Show spouse info */}
                {(selectedPerson.spouseId || selectedPerson.spouseName) && (
                  <div>
                    <p className="text-xs text-text/50 uppercase tracking-wide">Spouse</p>
                    {(() => {
                      const spouse = selectedPerson.spouseId
                        ? members.find(m => m.id === selectedPerson.spouseId)
                        : null;

                      if (spouse) {
                        return (
                          <div>
                            <button
                              onClick={() => setSelectedPerson(spouse)}
                              className="text-primary hover:underline font-semibold"
                            >
                              {spouse.firstName} {spouse.lastName}
                            </button>
                            {selectedPerson.marriageDate && (
                              <p className="text-sm text-text/70 mt-1">
                                💍 Married {formatDate(selectedPerson.marriageDate)}
                              </p>
                            )}
                          </div>
                        );
                      } else if (selectedPerson.spouseName) {
                        return (
                          <div>
                            <span className="font-semibold text-text/70">{selectedPerson.spouseName}</span>
                            <span className="text-xs text-text/40 ml-2">(not in tree)</span>
                            {selectedPerson.marriageDate && (
                              <p className="text-sm text-text/70 mt-1">
                                💍 Married {formatDate(selectedPerson.marriageDate)}
                              </p>
                            )}
                          </div>
                        );
                      }
                      return null;
                    })()}
                  </div>
                )}

                {/* Show previous spouse info */}
                {(selectedPerson.previousSpouseId || selectedPerson.previousSpouseName) && (
                  <div>
                    <p className="text-xs text-text/50 uppercase tracking-wide">Previous Spouse</p>
                    {(() => {
                      const prevSpouse = selectedPerson.previousSpouseId
                        ? members.find(m => m.id === selectedPerson.previousSpouseId)
                        : null;

                      if (prevSpouse) {
                        return (
                          <div>
                            <button
                              onClick={() => setSelectedPerson(prevSpouse)}
                              className="text-primary hover:underline font-semibold"
                            >
                              {prevSpouse.firstName} {prevSpouse.lastName}
                            </button>
                            {prevSpouse.deathDate && <span className="text-xs text-text/40 ml-2">🕯️</span>}
                            {selectedPerson.previousMarriageDate && (
                              <p className="text-sm text-text/70 mt-1">
                                💍 Married {formatDate(selectedPerson.previousMarriageDate)}
                              </p>
                            )}
                          </div>
                        );
                      } else if (selectedPerson.previousSpouseName) {
                        return (
                          <div>
                            <span className="font-semibold text-text/70">{selectedPerson.previousSpouseName}</span>
                            <span className="text-xs text-text/40 ml-2">(not in tree)</span>
                            {selectedPerson.previousMarriageDate && (
                              <p className="text-sm text-text/70 mt-1">
                                💍 Married {formatDate(selectedPerson.previousMarriageDate)}
                              </p>
                            )}
                          </div>
                        );
                      }
                      return null;
                    })()}
                  </div>
                )}

                {/* Show parents */}
                {((selectedPerson.parentIds && selectedPerson.parentIds.length > 0) ||
                  (selectedPerson.parentNames && selectedPerson.parentNames.length > 0)) && (
                  <div>
                    <p className="text-xs text-text/50 uppercase tracking-wide">Parents</p>
                    <div className="flex gap-2 flex-wrap items-center">
                      {/* Linked parent members */}
                      {selectedPerson.parentIds?.map((pid, index) => {
                        const parent = members.find(m => m.id === pid);
                        return parent ? (
                          <span key={pid} className="flex items-center gap-2">
                            {index > 0 && <span className="text-text/30">&</span>}
                            <button
                              onClick={() => setSelectedPerson(parent)}
                              className="text-primary hover:underline font-semibold"
                            >
                              {parent.firstName}{parent.middleName ? ` ${parent.middleName}` : ''} {parent.lastName}
                            </button>
                          </span>
                        ) : null;
                      })}
                      {/* Name-only parents */}
                      {selectedPerson.parentNames?.map((name, index) => {
                        const showAmpersand = (selectedPerson.parentIds?.length || 0) > 0 || index > 0;
                        return (
                          <span key={name} className="flex items-center gap-2">
                            {showAmpersand && <span className="text-text/30">&</span>}
                            <span className="font-semibold text-text/70">{name}</span>
                          </span>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Contact Info (from family member record or linked user profile) */}
                {(() => {
                  const linkedProfile = userProfiles.get(selectedPerson.id);

                  // Get contact info - prefer family member data, fall back to linked profile
                  const email = selectedPerson.email || linkedProfile?.email;
                  const phone = selectedPerson.phone || linkedProfile?.phone1;
                  const cell = selectedPerson.cell || linkedProfile?.phone2;
                  const fax = selectedPerson.fax;
                  const address = selectedPerson.address?.street
                    ? selectedPerson.address
                    : linkedProfile?.address;

                  const hasContact = email || phone || cell || fax || address?.street;
                  if (!hasContact) return null;

                  return (
                    <div className="bg-blue-50 rounded-lg p-3 border border-blue-200">
                      <p className="text-xs text-blue-600 uppercase tracking-wide mb-2 font-medium">Contact Information</p>
                      <div className="space-y-2">
                        {email && (
                          <div className="flex items-center gap-2">
                            <svg className="w-4 h-4 text-blue-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
                            </svg>
                            <a href={`mailto:${email}`} className="text-sm text-blue-700 hover:underline">
                              {email}
                            </a>
                          </div>
                        )}
                        {phone && (
                          <div className="flex items-center gap-2">
                            <svg className="w-4 h-4 text-blue-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z" />
                            </svg>
                            <a href={`tel:${phone}`} className="text-sm text-blue-700 hover:underline">
                              {phone}
                            </a>
                            <span className="text-xs text-blue-400">Home</span>
                          </div>
                        )}
                        {cell && (
                          <div className="flex items-center gap-2">
                            <svg className="w-4 h-4 text-blue-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 18h.01M8 21h8a2 2 0 002-2V5a2 2 0 00-2-2H8a2 2 0 00-2 2v14a2 2 0 002 2z" />
                            </svg>
                            <a href={`tel:${cell}`} className="text-sm text-blue-700 hover:underline">
                              {cell}
                            </a>
                            <span className="text-xs text-blue-400">Cell</span>
                          </div>
                        )}
                        {fax && (
                          <div className="flex items-center gap-2">
                            <svg className="w-4 h-4 text-blue-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 17h2a2 2 0 002-2v-4a2 2 0 00-2-2H5a2 2 0 00-2 2v4a2 2 0 002 2h2m2 4h6a2 2 0 002-2v-4a2 2 0 00-2-2H9a2 2 0 00-2 2v4a2 2 0 002 2zm8-12V5a2 2 0 00-2-2H9a2 2 0 00-2 2v4h10z" />
                            </svg>
                            <span className="text-sm text-blue-700">{fax}</span>
                            <span className="text-xs text-blue-400">Fax</span>
                          </div>
                        )}
                        {address?.street && (
                          <div className="flex items-start gap-2">
                            <svg className="w-4 h-4 text-blue-500 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z" />
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 11a3 3 0 11-6 0 3 3 0 016 0z" />
                            </svg>
                            <span className="text-sm text-blue-700">
                              {address.street}
                              {((address as AnyAddress).city) && `, ${(address as AnyAddress).city}`}
                              {((address as AnyAddress).state || (address as AnyAddress).region) && `, ${(address as AnyAddress).state || (address as AnyAddress).region}`}
                              {((address as AnyAddress).zip || (address as AnyAddress).postalCode) && ` ${(address as AnyAddress).zip || (address as AnyAddress).postalCode}`}
                              {(address as AnyAddress).country && `, ${(address as AnyAddress).country}`}
                            </span>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })()}
              </div>

              <div className="flex gap-3 mt-6">
                {isAdmin && (
                  <button
                    onClick={() => {
                      setEditingMember(selectedPerson);
                      setSelectedPerson(null);
                    }}
                    className="btn-outline flex-1"
                  >
                    Edit
                  </button>
                )}
                <button onClick={() => setSelectedPerson(null)} className={`btn-primary ${isAdmin ? 'flex-1' : 'w-full'}`}>
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Relationship Finder Modal */}
      {showRelationshipFinder && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-xl max-w-md w-full max-h-[90vh] overflow-y-auto">
            <div className="p-6">
              <div className="flex justify-between items-center mb-4">
                <h3 className="text-xl font-display font-semibold text-text">Find Relationship</h3>
                <button
                  onClick={() => {
                    setShowRelationshipFinder(false);
                    setRelationshipPerson1(null);
                    setRelationshipPerson2(null);
                  }}
                  className="text-text/50 hover:text-text transition-colors"
                >
                  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>

              <p className="text-sm text-text/60 mb-6">
                {relationshipPerson1 && relationshipPerson1.id === userData?.familyMemberId
                  ? 'It starts with you. Pick anyone to see how you are related, or change the first person to compare any two.'
                  : 'Select two family members to discover how they are related.'}
              </p>

              {/* Person 1 Selection */}
              <div className="mb-4">
                <MemberCombobox
                  value={relationshipPerson1?.id || ''}
                  onChange={(memberId) => {
                    const member = members.find(m => m.id === memberId);
                    setRelationshipPerson1(member || null);
                  }}
                  members={members}
                  placeholder="Search for a family member..."
                  label={relationshipPerson1 && relationshipPerson1.id === userData?.familyMemberId ? 'First Person (you)' : 'First Person'}
                  allowCreate={false}
                />
              </div>

              {/* Person 2 Selection */}
              <div className="mb-6">
                <MemberCombobox
                  value={relationshipPerson2?.id || ''}
                  onChange={(memberId) => {
                    const member = members.find(m => m.id === memberId);
                    setRelationshipPerson2(member || null);
                  }}
                  members={members}
                  placeholder="Search for a family member..."
                  label="Second Person"
                  allowCreate={false}
                />
              </div>

              {/* Relationship Result */}
              {relationshipPerson1 && relationshipPerson2 && (
                <div className="bg-gradient-to-r from-secondary/10 to-primary/10 rounded-lg p-4 border border-secondary/20">
                  <div className="flex items-center gap-3 mb-3">
                    {/* Person 1 avatar */}
                    <div className="flex-shrink-0">
                      {relationshipPerson1.photoUrl ? (
                        <img
                          src={relationshipPerson1.photoUrl}
                          alt={relationshipPerson1.firstName}
                          className="w-10 h-10 rounded-full object-cover border-2 border-secondary/30"
                        />
                      ) : (
                        <div className="w-10 h-10 rounded-full bg-gradient-to-br from-primary to-secondary flex items-center justify-center text-white font-display">
                          {relationshipPerson1.firstName[0]}
                        </div>
                      )}
                    </div>
                    {/* Connection icon */}
                    <div className="flex-shrink-0">
                      <svg className="w-6 h-6 text-secondary" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4" />
                      </svg>
                    </div>
                    {/* Person 2 avatar */}
                    <div className="flex-shrink-0">
                      {relationshipPerson2.photoUrl ? (
                        <img
                          src={relationshipPerson2.photoUrl}
                          alt={relationshipPerson2.firstName}
                          className="w-10 h-10 rounded-full object-cover border-2 border-secondary/30"
                        />
                      ) : (
                        <div className="w-10 h-10 rounded-full bg-gradient-to-br from-primary to-secondary flex items-center justify-center text-white font-display">
                          {relationshipPerson2.firstName[0]}
                        </div>
                      )}
                    </div>
                  </div>
                  <p className="text-text font-medium text-center">
                    {calculateRelationship(relationshipPerson1, relationshipPerson2, relationshipPerson1.id === userData?.familyMemberId).text}
                  </p>
                </div>
              )}

              {/* Hint when no selection */}
              {(!relationshipPerson1 || !relationshipPerson2) && (
                <div className="text-center text-text/40 text-sm py-4">
                  {relationshipPerson1 && relationshipPerson1.id === userData?.familyMemberId
                    ? 'Pick someone to see how you are related'
                    : 'Select both people to see their relationship'}
                </div>
              )}

              <button
                onClick={() => {
                  setShowRelationshipFinder(false);
                  setRelationshipPerson1(null);
                  setRelationshipPerson2(null);
                }}
                className="btn-primary w-full mt-4"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Member Modal (Admin only) */}
      {editingMember && isAdmin && (
        <EditMemberModal
          member={editingMember}
          allMembers={members}
          onClose={() => setEditingMember(null)}
          onSave={() => {
            refreshData(true); // Force fresh data after edit
            setEditingMember(null);
          }}
        />
      )}
    </div>
  );
}
