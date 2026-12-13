'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { DATA_TOOLS } from '@/lib/screens';

/**
 * Data Tools: the sub-tab bar, and the tool the address names below it
 * (`children`, from app/(directory)/admin/tools/<tool>/page.tsx). Each tool
 * has its own address, /admin/tools/<tool>; the list is in lib/screens.ts.
 */
export default function DataTools({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();

  return (
    <div className="space-y-6">
      {/* Sub-tabs for Data Tools */}
      <div className="flex gap-2 border-b border-gray-200 pb-2 flex-wrap">
        {DATA_TOOLS.map((tool) => {
          const active = pathname === tool.path;
          return (
            <Link
              key={tool.key}
              href={tool.path}
              aria-current={active ? 'page' : undefined}
              className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                active
                  ? 'bg-primary text-white'
                  : 'bg-gray-100 text-text/70 hover:text-text hover:bg-gray-200'
              }`}
            >
              {tool.label}
            </Link>
          );
        })}
      </div>

      {/* Content */}
      {children}
    </div>
  );
}
