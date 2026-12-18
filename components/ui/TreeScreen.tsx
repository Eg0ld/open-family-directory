'use client';

import { usePathname, useRouter } from 'next/navigation';
import FamilyTreeView from '@/components/ui/FamilyTreeView';
import { MAP_PATH, pathForScreen, type TreeView } from '@/lib/screens';
import { isEnabled } from '@/family.config';

/**
 * The family tree at / and the family map at /map. Both addresses share the
 * layout this is rendered from (app/(directory)/(tree)/layout.tsx), so
 * switching between them keeps the tree mounted, with its place, as the
 * Tree / Map switch always did.
 */
export default function TreeScreen() {
  const pathname = usePathname();
  const router = useRouter();
  // With the map module off, /map is a 404 (its page) and this shows the tree.
  const viewMode: TreeView = pathname === MAP_PATH && isEnabled('map') ? 'map' : 'tree';

  return (
    <FamilyTreeView
      viewMode={viewMode}
      onViewModeChange={(mode) => router.push(pathForScreen({ area: 'tree', view: mode }))}
    />
  );
}
