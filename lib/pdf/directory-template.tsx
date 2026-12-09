import React from 'react';
import { familyConfig } from '@/family.config';
import {
  Document,
  Page,
  Text,
  View,
  StyleSheet,
  Link,
} from '@react-pdf/renderer';
import type { FamilyMember } from '@/types';
import { groupCoupleChildren } from './child-groups';
import { memorialPrefix, memorialLine } from '@/lib/memorial';

// Color palette matching the web UI
const colors = {
  primary: '#D77A69',
  secondary: '#DAA520',
  text: '#3C2B1F',
  textLight: '#666666',
  textMuted: '#999999',
  background: '#FFFFFF',
  backgroundAlt: '#FDF8F5',
  border: '#BFA674',
  navBg: '#F5F0EB',
};

const styles = StyleSheet.create({
  page: {
    flexDirection: 'column',
    backgroundColor: colors.background,
    padding: 40,
    fontFamily: 'Helvetica',
  },
  coverPage: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: colors.backgroundAlt,
  },
  coverTitle: {
    fontSize: 36,
    fontFamily: 'Helvetica-Bold',
    color: colors.text,
    marginBottom: 10,
  },
  coverSubtitle: {
    fontSize: 24,
    color: colors.primary,
    marginBottom: 30,
  },
  coverYear: {
    fontSize: 48,
    fontFamily: 'Helvetica-Bold',
    color: colors.secondary,
  },
  // Table of Contents
  tocTitle: {
    fontSize: 24,
    fontFamily: 'Helvetica-Bold',
    color: colors.primary,
    marginBottom: 20,
    textAlign: 'center',
  },
  tocSection: {
    marginBottom: 12,
  },
  tocGeneration: {
    fontSize: 14,
    fontFamily: 'Helvetica-Bold',
    color: colors.text,
    marginBottom: 4,
  },
  tocSubtitle: {
    fontSize: 10,
    color: colors.textLight,
    marginBottom: 6,
  },
  tocFamilies: {
    marginLeft: 16,
  },
  tocFamily: {
    fontSize: 9,
    color: colors.textLight,
    marginBottom: 2,
  },
  // Navigation sidebar (breadcrumb path)
  navSidebar: {
    position: 'absolute',
    left: 10,
    top: 60,
    width: 90,
    padding: 8,
    backgroundColor: colors.navBg,
    borderRadius: 4,
  },
  navItem: {
    fontSize: 7,
    color: colors.textLight,
    marginBottom: 3,
  },
  navItemActive: {
    fontSize: 7,
    fontFamily: 'Helvetica-Bold',
    color: colors.primary,
    marginBottom: 3,
  },
  navArrow: {
    fontSize: 6,
    color: colors.textMuted,
    marginLeft: 2,
    marginBottom: 3,
  },
  // Generation page styles
  pageContent: {
    marginLeft: 100, // Leave room for nav sidebar
  },
  generationHeader: {
    backgroundColor: colors.primary,
    paddingVertical: 10,
    paddingHorizontal: 14,
    marginBottom: 16,
    borderRadius: 4,
  },
  generationTitle: {
    fontSize: 16,
    fontFamily: 'Helvetica-Bold',
    color: colors.background,
  },
  generationSubtitle: {
    fontSize: 10,
    color: 'rgba(255,255,255,0.85)',
    marginTop: 2,
  },
  // Family unit styles
  familyUnit: {
    marginBottom: 18,
    paddingBottom: 14,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  coupleContainer: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginBottom: 8,
  },
  personCard: {
    flex: 1,
    backgroundColor: colors.backgroundAlt,
    padding: 8,
    borderRadius: 4,
    marginRight: 6,
  },
  personName: {
    fontSize: 11,
    fontFamily: 'Helvetica-Bold',
    color: colors.text,
  },
  personDetails: {
    fontSize: 9,
    color: colors.textLight,
    marginTop: 2,
  },
  marriedDivider: {
    fontSize: 8,
    color: colors.textMuted,
    marginRight: 6,
    paddingTop: 10,
  },
  // Children section
  childrenSection: {
    marginLeft: 12,
    marginTop: 6,
    paddingLeft: 10,
    borderLeftWidth: 2,
    borderLeftColor: colors.secondary,
  },
  childrenHeader: {
    fontSize: 9,
    fontFamily: 'Helvetica-Bold',
    color: colors.textLight,
    marginBottom: 4,
  },
  childRow: {
    flexDirection: 'row',
    marginBottom: 3,
    flexWrap: 'wrap',
  },
  childBullet: {
    fontSize: 9,
    color: colors.secondary,
    marginRight: 4,
  },
  childName: {
    fontSize: 9,
    color: colors.text,
  },
  childSpouse: {
    fontSize: 9,
    color: colors.textLight,
  },
  // Birthday page styles
  sectionTitle: {
    fontSize: 18,
    fontFamily: 'Helvetica-Bold',
    color: colors.primary,
    marginBottom: 15,
    paddingBottom: 5,
    borderBottomWidth: 2,
    borderBottomColor: colors.secondary,
  },
  birthdayRow: {
    flexDirection: 'row',
    marginBottom: 4,
    fontSize: 9,
  },
  birthdayName: {
    width: '35%',
  },
  birthdayDate: {
    width: '25%',
  },
  birthdayPlace: {
    width: '40%',
  },
  monthHeader: {
    fontSize: 12,
    fontFamily: 'Helvetica-Bold',
    color: colors.primary,
    marginTop: 12,
    marginBottom: 6,
  },
  tableHeader: {
    flexDirection: 'row',
    marginBottom: 8,
    paddingBottom: 4,
    borderBottomWidth: 1,
    borderBottomColor: colors.text,
    fontSize: 10,
    fontFamily: 'Helvetica-Bold',
  },
  footer: {
    position: 'absolute',
    bottom: 20,
    left: 40,
    right: 40,
    textAlign: 'center',
    fontSize: 8,
    color: colors.textMuted,
  },
  pageNumber: {
    position: 'absolute',
    bottom: 20,
    right: 40,
    fontSize: 10,
    color: colors.textLight,
  },
});

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

interface DirectoryPDFProps {
  familyMembers: FamilyMember[];
  siteName?: string;
  rootMemberId?: string;
}

interface TreeNode {
  id: string;
  primary: FamilyMember;
  spouse?: FamilyMember;
  children: TreeNode[];
  /** Children from an earlier marriage of a partner, shown after the couple's block. */
  otherGroups?: { heading: string; children: TreeNode[] }[];
  generation: number;
}

interface GenerationData {
  generation: number;
  label: string;
  subtitle?: string;
  families: TreeNode[];
  ancestorPath: string[];
}

// Helper to get year from date
function getYear(dateStr: string | undefined | null): string {
  if (!dateStr || typeof dateStr !== 'string') return '';
  try {
    const date = new Date(dateStr + 'T00:00:00');
    if (isNaN(date.getTime())) return '';
    return date.getFullYear().toString();
  } catch {
    return '';
  }
}

// Helper to format full date
function formatDate(dateStr: string | undefined | null): string {
  if (!dateStr || typeof dateStr !== 'string') return '';
  try {
    const date = new Date(dateStr + 'T00:00:00');
    if (isNaN(date.getTime())) return '';
    const month = MONTHS[date.getMonth()];
    const day = date.getDate();
    const year = date.getFullYear();
    return `${month} ${day}, ${year}`;
  } catch {
    return '';
  }
}

// Helper to get short date
function formatShortDate(dateStr: string | undefined | null): string {
  if (!dateStr || typeof dateStr !== 'string') return '';
  try {
    const date = new Date(dateStr + 'T00:00:00');
    if (isNaN(date.getTime())) return '';
    const month = MONTHS[date.getMonth()];
    const day = date.getDate();
    const year = date.getFullYear();
    return `${month.substring(0, 3)}. ${day}, ${year}`;
  } catch {
    return '';
  }
}

// Helper to get month index
function getMonthFromDate(dateStr: string | undefined | null): number {
  if (!dateStr || typeof dateStr !== 'string') return -1;
  try {
    const date = new Date(dateStr + 'T00:00:00');
    if (isNaN(date.getTime())) return -1;
    return date.getMonth();
  } catch {
    return -1;
  }
}

// Get couple display name
function getCoupleDisplayName(node: TreeNode): string {
  if (node.spouse) {
    return `${node.primary.firstName} & ${node.spouse.firstName}`;
  }
  return `${node.primary.firstName} ${node.primary.lastName}`;
}

// Build tree structure starting from a specific root
function buildFamilyTree(
  familyMembers: FamilyMember[],
  rootMemberId?: string
): { tree: TreeNode | null; generations: GenerationData[] } {
  const validMembers = familyMembers.filter(m => m && m.id && m.firstName && m.lastName);
  const memberMap = new Map(validMembers.map(m => [m.id, m]));
  const processedIds = new Set<string>();

  // Get children of a member (deduplicated, sorted by birth date)
  const getChildren = (parentId: string): FamilyMember[] => {
    const seenIds = new Set<string>();
    return validMembers
      .filter(m => {
        if (m.parentIds?.includes(parentId) && !seenIds.has(m.id)) {
          seenIds.add(m.id);
          return true;
        }
        return false;
      })
      .sort((a, b) => {
        if (a.birthDate && b.birthDate) {
          return a.birthDate.localeCompare(b.birthDate);
        }
        return 0;
      });
  };

  // Recursively build tree node
  const buildNode = (member: FamilyMember, generation: number, visited: Set<string>): TreeNode | null => {
    if (visited.has(member.id)) return null;
    visited.add(member.id);
    processedIds.add(member.id);

    const spouse = member.spouseId ? memberMap.get(member.spouseId) : undefined;
    if (spouse) {
      processedIds.add(spouse.id);
    }

    // Get children (from both parents)
    const childrenFromPrimary = getChildren(member.id);
    const childrenFromSpouse = spouse ? getChildren(spouse.id) : [];

    // Merge and deduplicate children
    const allChildIds = new Set<string>();
    const allChildren: FamilyMember[] = [];
    [...childrenFromPrimary, ...childrenFromSpouse].forEach(child => {
      if (!allChildIds.has(child.id)) {
        allChildIds.add(child.id);
        allChildren.push(child);
      }
    });

    // Sort by birth date
    allChildren.sort((a, b) => {
      if (a.birthDate && b.birthDate) {
        return a.birthDate.localeCompare(b.birthDate);
      }
      return 0;
    });

    const grouped = groupCoupleChildren(member, spouse, allChildren, memberMap);
    const buildNodes = (list: FamilyMember[]): TreeNode[] => {
      const nodes: TreeNode[] = [];
      for (const child of list) {
        if (child.id === member.spouseId) continue;
        const childNode = buildNode(child, generation + 1, new Set(visited));
        if (childNode) {
          nodes.push(childNode);
        }
      }
      return nodes;
    };

    const childNodes = buildNodes(grouped.couple);
    const otherGroups = grouped.others
      .map(g => ({ heading: g.heading, children: buildNodes(g.children) }))
      .filter(g => g.children.length > 0);

    return {
      id: member.id,
      primary: member,
      spouse,
      children: childNodes,
      otherGroups,
      generation,
    };
  };

  // Find the root member
  let rootMember: FamilyMember | undefined;

  if (rootMemberId) {
    rootMember = memberMap.get(rootMemberId);
  }

  if (!rootMember) {
    // Find members without parents who have children
    const potentialRoots = validMembers.filter(m =>
      (!m.parentIds || m.parentIds.length === 0) &&
      getChildren(m.id).length > 0
    );
    // Pick the oldest one
    potentialRoots.sort((a, b) => {
      if (a.birthDate && b.birthDate) {
        return a.birthDate.localeCompare(b.birthDate);
      }
      return 0;
    });
    rootMember = potentialRoots[0];
  }

  if (!rootMember) {
    return { tree: null, generations: [] };
  }

  // Build the tree
  const tree = buildNode(rootMember, 0, new Set());
  if (!tree) {
    return { tree: null, generations: [] };
  }

  // Organize into generations
  const generationMap = new Map<number, TreeNode[]>();

  const collectByGeneration = (node: TreeNode) => {
    if (!generationMap.has(node.generation)) {
      generationMap.set(node.generation, []);
    }
    generationMap.get(node.generation)!.push(node);

    for (const child of node.children) {
      collectByGeneration(child);
    }
    for (const group of node.otherGroups ?? []) {
      for (const child of group.children) {
        collectByGeneration(child);
      }
    }
  };

  collectByGeneration(tree);

  // Build ancestor path for each generation
  const generations: GenerationData[] = [];
  const ancestorPath: string[] = [];

  // Sort generations by number
  const sortedGens = Array.from(generationMap.keys()).sort((a, b) => a - b);

  for (const genNum of sortedGens) {
    const families = generationMap.get(genNum)!;

    // Determine label and subtitle
    let label: string;
    let subtitle: string | undefined;

    if (genNum === 0) {
      const rootName = getCoupleDisplayName(tree);
      label = 'The Root';
      subtitle = `${rootName} ${tree.primary.lastName}`;
      ancestorPath.push(rootName);
    } else {
      label = `Generation ${genNum + 1}`;
      // Get parents of this generation
      const parentGenFamilies = generationMap.get(genNum - 1);
      if (parentGenFamilies && parentGenFamilies.length > 0) {
        const parentNames = parentGenFamilies.map(f => getCoupleDisplayName(f)).join(', ');
        subtitle = `Children of ${parentNames}`;
      }
      if (families.length > 0) {
        ancestorPath.push(families.map(f => getCoupleDisplayName(f)).join(', '));
      }
    }

    generations.push({
      generation: genNum,
      label,
      subtitle,
      families,
      ancestorPath: [...ancestorPath],
    });
  }

  return { tree, generations };
}

// Cover Page
function CoverPage({ siteName }: { siteName: string }) {
  const year = new Date().getFullYear();
  return (
    <Page size="LETTER" style={styles.coverPage}>
      <Text style={styles.coverTitle}>{siteName}</Text>
      <Text style={styles.coverSubtitle}>Family Directory</Text>
      <Text style={styles.coverYear}>{year}</Text>
    </Page>
  );
}

// Table of Contents Page
function TableOfContentsPage({ generations, siteName }: { generations: GenerationData[]; siteName: string }) {
  return (
    <Page size="LETTER" style={styles.page}>
      <Text style={styles.tocTitle}>Table of Contents</Text>

      {generations.map((gen, idx) => (
        <View key={idx} style={styles.tocSection}>
          <Text style={styles.tocGeneration}>{gen.label}</Text>
          {gen.subtitle && (
            <Text style={styles.tocSubtitle}>{gen.subtitle}</Text>
          )}
          <View style={styles.tocFamilies}>
            {gen.families.slice(0, 8).map((family, fidx) => (
              <Text key={fidx} style={styles.tocFamily}>
                {family.primary.deathDate ? memorialPrefix() : ''}
                {family.primary.firstName} {family.primary.lastName}
                {family.spouse ? ` & ${family.spouse.firstName}` : ''}
                {family.children.length > 0 ? ` (${family.children.length} ${family.children.length === 1 ? 'child' : 'children'})` : ''}
              </Text>
            ))}
            {gen.families.length > 8 && (
              <Text style={styles.tocFamily}>...and {gen.families.length - 8} more families</Text>
            )}
          </View>
        </View>
      ))}

      <View style={styles.tocSection}>
        <Text style={styles.tocGeneration}>Birthdays & Birth Places</Text>
      </View>

      <View style={styles.tocSection}>
        <Text style={styles.tocGeneration}>{familyConfig.memorial.pageTitle}</Text>
      </View>

      <Text style={styles.pageNumber} render={({ pageNumber }) => pageNumber} fixed />
    </Page>
  );
}

// Navigation Sidebar Component
function NavSidebar({ ancestorPath, currentGen }: { ancestorPath: string[]; currentGen: string }) {
  return (
    <View style={styles.navSidebar}>
      {ancestorPath.map((name, idx) => (
        <View key={idx}>
          {idx > 0 && <Text style={styles.navArrow}>|</Text>}
          <Text style={idx === ancestorPath.length - 1 ? styles.navItemActive : styles.navItem}>
            {name.length > 12 ? name.substring(0, 12) + '...' : name}
          </Text>
        </View>
      ))}
      <Text style={styles.navArrow}>|</Text>
      <Text style={styles.navItemActive}>{currentGen}</Text>
    </View>
  );
}

// Person Card Component
function PersonCard({ member }: { member: FamilyMember }) {
  const isDeceased = !!member.deathDate;
  const birthYear = getYear(member.birthDate);
  const deathYear = getYear(member.deathDate);

  return (
    <View style={styles.personCard}>
      <Text style={styles.personName}>
        {isDeceased && memorialPrefix()}
        {member.firstName} {member.lastName}
      </Text>
      <Text style={styles.personDetails}>
        {birthYear && `b. ${birthYear}`}
        {deathYear && ` - d. ${deathYear}`}
        {member.birthPlace && ` | ${member.birthPlace}`}
      </Text>
    </View>
  );
}

function memorialLegend(): string {
  const { marker, line } = familyConfig.memorial;
  const text = memorialLine('their', line);
  return marker ? `${marker} = ${text}` : text;
}

function renderChildRow(child: TreeNode) {
  return (
    <View key={child.id} style={styles.childRow}>
      <Text style={styles.childBullet}>*</Text>
      <Text style={styles.childName}>
        {child.primary.deathDate && memorialPrefix()}
        {child.primary.firstName} {child.primary.lastName}
        {child.primary.birthDate && ` (${getYear(child.primary.birthDate)})`}
      </Text>
      {child.spouse && (
        <Text style={styles.childSpouse}>
          {' '}m. {child.spouse.firstName} {child.spouse.lastName}
        </Text>
      )}
    </View>
  );
}

// Family Unit Component
function FamilyUnit({ node }: { node: TreeNode }) {
  const hasChildren = node.children.length > 0;
  const otherGroups = node.otherGroups ?? [];

  return (
    <View style={styles.familyUnit} wrap={false}>
      <View style={styles.coupleContainer}>
        <PersonCard member={node.primary} />
        {node.spouse && (
          <>
            <Text style={styles.marriedDivider}>married</Text>
            <PersonCard member={node.spouse} />
          </>
        )}
      </View>

      {hasChildren && (
        <View style={styles.childrenSection}>
          <Text style={styles.childrenHeader}>
            {node.children.length} {node.children.length === 1 ? 'Child' : 'Children'}:
          </Text>
          {node.children.map(renderChildRow)}
        </View>
      )}

      {otherGroups.map((group, gidx) => (
        <View key={gidx} style={styles.childrenSection}>
          <Text style={styles.childrenHeader}>
            {group.children.length} {group.children.length === 1 ? 'Child' : 'Children'} of {group.heading}:
          </Text>
          {group.children.map(renderChildRow)}
        </View>
      ))}
    </View>
  );
}

// Generation Page Component
function GenerationPage({ genData }: { genData: GenerationData }) {
  // Build the path for nav sidebar
  const navPath = genData.ancestorPath.slice(0, -1); // All ancestors except current

  return (
    <Page size="LETTER" style={styles.page} wrap>
      {/* Navigation sidebar */}
      {navPath.length > 0 && (
        <NavSidebar ancestorPath={navPath} currentGen={genData.label} />
      )}

      <View style={genData.generation > 0 ? styles.pageContent : undefined}>
        {/* Generation header */}
        <View style={styles.generationHeader}>
          <Text style={styles.generationTitle}>{genData.label}</Text>
          {genData.subtitle && (
            <Text style={styles.generationSubtitle}>{genData.subtitle}</Text>
          )}
        </View>

        {/* Family units */}
        {genData.families.map((family) => (
          <FamilyUnit key={family.id} node={family} />
        ))}
      </View>

      <Text style={styles.footer}>
        {memorialLegend()}
      </Text>
      <Text style={styles.pageNumber} render={({ pageNumber }) => pageNumber} fixed />
    </Page>
  );
}

// Birthdays Page Component
function BirthdaysPage({ familyMembers }: { familyMembers: FamilyMember[] }) {
  const validMembers = familyMembers.filter(m => m && m.firstName && m.lastName);

  const birthdaysByMonth: { [key: number]: FamilyMember[] } = {};

  validMembers.forEach(member => {
    if (member.birthDate) {
      const month = getMonthFromDate(member.birthDate);
      if (month >= 0) {
        if (!birthdaysByMonth[month]) {
          birthdaysByMonth[month] = [];
        }
        birthdaysByMonth[month].push(member);
      }
    }
  });

  Object.keys(birthdaysByMonth).forEach(month => {
    birthdaysByMonth[parseInt(month)].sort((a, b) => {
      const dayA = new Date(a.birthDate + 'T00:00:00').getDate();
      const dayB = new Date(b.birthDate + 'T00:00:00').getDate();
      return dayA - dayB;
    });
  });

  return (
    <Page size="LETTER" style={styles.page} wrap>
      <Text style={styles.sectionTitle}>BIRTHDAYS AND BIRTH PLACES</Text>

      <View style={styles.tableHeader}>
        <Text style={styles.birthdayName}>Name</Text>
        <Text style={styles.birthdayDate}>Date</Text>
        <Text style={styles.birthdayPlace}>Birth Place</Text>
      </View>

      {MONTHS.map((monthName, monthIndex) => {
        const members = birthdaysByMonth[monthIndex];
        if (!members || members.length === 0) return null;

        return (
          <View key={monthIndex} wrap={false}>
            <Text style={styles.monthHeader}>{monthName.toUpperCase()}</Text>
            {members.map((member, idx) => (
              <View key={idx} style={styles.birthdayRow}>
                <Text style={styles.birthdayName}>
                  {member.deathDate && '* '}
                  {member.firstName} {member.lastName}
                </Text>
                <Text style={styles.birthdayDate}>
                  {formatShortDate(member.birthDate)}
                </Text>
                <Text style={styles.birthdayPlace}>
                  {member.birthPlace || ''}
                </Text>
              </View>
            ))}
          </View>
        );
      })}

      <Text style={styles.footer}>
        * {memorialLine('their')} | Generated on {new Date().toLocaleDateString()}
      </Text>
      <Text style={styles.pageNumber} render={({ pageNumber }) => pageNumber} fixed />
    </Page>
  );
}

// Memorial (Yahrzeit) Page Component
function MemorialPage({ familyMembers }: { familyMembers: FamilyMember[] }) {
  const validMembers = familyMembers.filter(m => m && m.firstName && m.lastName);

  const deceasedByMonth: { [key: number]: FamilyMember[] } = {};

  validMembers.forEach(member => {
    if (member.deathDate) {
      const month = getMonthFromDate(member.deathDate);
      if (month >= 0) {
        if (!deceasedByMonth[month]) {
          deceasedByMonth[month] = [];
        }
        deceasedByMonth[month].push(member);
      }
    }
  });

  Object.keys(deceasedByMonth).forEach(month => {
    deceasedByMonth[parseInt(month)].sort((a, b) => {
      const dayA = new Date(a.deathDate! + 'T00:00:00').getDate();
      const dayB = new Date(b.deathDate! + 'T00:00:00').getDate();
      return dayA - dayB;
    });
  });

  const hasDeceased = Object.keys(deceasedByMonth).length > 0;

  if (!hasDeceased) return null;

  return (
    <Page size="LETTER" style={styles.page} wrap>
      <Text style={styles.sectionTitle}>{familyConfig.memorial.pageTitle.toUpperCase()}</Text>

      {MONTHS.map((monthName, monthIndex) => {
        const members = deceasedByMonth[monthIndex];
        if (!members || members.length === 0) return null;

        return (
          <View key={monthIndex}>
            <Text style={styles.monthHeader}>{monthName.toUpperCase()}</Text>
            {members.map((member, idx) => (
              <View key={idx} style={{ marginBottom: 8 }}>
                <Text style={{ fontSize: 10, fontFamily: 'Helvetica-Bold' }}>
                  {member.firstName} {member.lastName}
                </Text>
                <Text style={{ fontSize: 9, color: '#666666', marginLeft: 10 }}>
                  {formatDate(member.deathDate!)}
                </Text>
              </View>
            ))}
          </View>
        );
      })}

      <Text style={styles.pageNumber} render={({ pageNumber }) => pageNumber} fixed />
    </Page>
  );
}

// Main Document Component
export function DirectoryPDF({
  familyMembers,
  siteName = familyConfig.siteName,
  rootMemberId
}: DirectoryPDFProps) {
  const { generations } = buildFamilyTree(familyMembers, rootMemberId);

  return (
    <Document>
      <CoverPage siteName={siteName} />
      <TableOfContentsPage generations={generations} siteName={siteName} />
      {generations.map((genData, idx) => (
        <GenerationPage key={idx} genData={genData} />
      ))}
      <BirthdaysPage familyMembers={familyMembers} />
      <MemorialPage familyMembers={familyMembers} />
    </Document>
  );
}

export default DirectoryPDF;
