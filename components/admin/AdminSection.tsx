'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useAuth } from '@/components/auth/AuthContext';
import TreeScreen from '@/components/ui/TreeScreen';
import { adminAccess, enabledAdminTabs, pathForScreen, screenForPath } from '@/lib/screens';

/**
 * Every /admin address: the admin tab bar, and the tab the address names
 * below it (`children`, from app/(directory)/admin/<tab>/page.tsx).
 *
 * Someone who is not an admin, or an admin previewing the directory as a
 * regular user, gets no admin screen at all (`children` is never mounted,
 * so nothing of it is fetched): the family tree, with a line saying why.
 * The admin API routes check the caller themselves in any case.
 */
export default function AdminSection({ children }: { children: React.ReactNode }) {
  const { isAdmin, isActualAdmin, viewAsUser } = useAuth();
  const pathname = usePathname();
  const access = adminAccess({ isAdmin, isActualAdmin, viewAsUser });

  if (access !== 'allowed') {
    return (
      <div className="space-y-4">
        <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm font-ui text-amber-800">
          {access === 'previewing-as-user'
            ? 'Admin pages are hidden while you view the directory as a regular user. Exit Preview to open this page.'
            : 'That page is only for directory admins, so here is the family tree.'}
        </p>
        <TreeScreen />
      </div>
    );
  }

  const screen = screenForPath(pathname);
  const activeTab = screen?.area === 'admin' ? screen.tab : null;

  return (
    <div className="space-y-6">
      {/* Admin Tabs */}
      <div className="bg-white rounded-lg shadow-sm border border-gray-100 p-1 inline-flex gap-1 flex-wrap">
        {enabledAdminTabs().map((tab) => {
          const active = activeTab === tab.key;
          return (
            <Link
              key={tab.key}
              href={pathForScreen({ area: 'admin', tab: tab.key, tool: null })}
              aria-current={active ? 'page' : undefined}
              className={`px-4 py-2 rounded-md text-sm font-medium transition-colors ${
                active
                  ? 'bg-primary text-white shadow-sm'
                  : 'text-text/70 hover:text-text hover:bg-gray-50'
              }`}
            >
              {tab.label}
            </Link>
          );
        })}
      </div>

      {/* Admin Content */}
      {children}
    </div>
  );
}
