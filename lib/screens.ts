/**
 * Every screen of the directory has its own address, so a link can open a
 * particular screen (an admin can be sent straight to the monthly email
 * settings, say). This file is the one list of those addresses and the
 * screen each opens. The route files under app/(directory)/ follow it, and
 * tests/unit/screens.test.ts checks the two agree.
 *
 * Plain TypeScript; its one import (family.config.ts) has none, so the unit
 * tests can load it directly.
 *
 *   /                            the family tree (the default)
 *   /map                         the family map
 *   /me                          My details: the member's own record and account
 *   /admin                       -> /admin/family
 *   /admin/family                Family Tree Info
 *   /admin/users                 Directory Users
 *   /admin/mailer                Monthly Email Management
 *   /admin/biographies           Biography Generator
 *   /admin/theme                 Theme & Design Settings
 *   /admin/tools                 -> /admin/tools/missing-info
 *   /admin/tools/<tool>          Data Tools, one address per tool
 *
 * A screen of an optional module (family.config.ts `features`: the map, the
 * monthly email, the biography generator) exists only while that module is
 * on: its tab is not shown and its address is a 404.
 *
 * Signing in never changes the address: the sign-in form is shown AT the
 * address that was asked for, and the screen replaces it once the person is
 * in. So there is no "return to" parameter anywhere, and nothing that could
 * be pointed at another site.
 */

import { familyConfig, type FeatureFlags, type FeatureKey } from '../family.config.ts';

export type TreeView = 'tree' | 'map';

export type AdminTabKey = 'family' | 'users' | 'mailer' | 'biographies' | 'theme' | 'tools';

export type DataToolKey = 'missing-info' | 'linking' | 'audit-logs';

export type Screen =
  | { area: 'tree'; view: TreeView }
  | { area: 'me' }
  | { area: 'admin'; tab: AdminTabKey; tool: DataToolKey | null };

export const TREE_PATH = '/';
export const MAP_PATH = '/map';
export const ME_PATH = '/me';
export const ADMIN_PATH = '/admin';
export const DATA_TOOLS_PATH = '/admin/tools';

/** Where the Sign out button leaves the browser, so the next sign-in opens the tree. */
export const SIGNED_OUT_PATH = TREE_PATH;

/** The admin tabs, in the order the tab bar shows them. The first is what /admin opens. */
export const ADMIN_TABS: readonly { key: AdminTabKey; label: string; path: string; feature?: FeatureKey }[] = [
  { key: 'family', label: 'Family Tree Info', path: '/admin/family' },
  { key: 'users', label: 'Directory Users', path: '/admin/users' },
  { key: 'mailer', label: 'Monthly Email Management', path: '/admin/mailer', feature: 'email' },
  { key: 'biographies', label: 'Biography Generator', path: '/admin/biographies', feature: 'biographies' },
  { key: 'theme', label: 'Theme & Design Settings', path: '/admin/theme' },
  { key: 'tools', label: 'Data Tools', path: DATA_TOOLS_PATH },
];

/** The Data Tools sub-tabs, in order. The first is what /admin/tools opens. */
export const DATA_TOOLS: readonly { key: DataToolKey; label: string; path: string }[] = [
  { key: 'missing-info', label: 'Missing Info', path: '/admin/tools/missing-info' },
  { key: 'linking', label: 'User-Family Linking', path: '/admin/tools/linking' },
  { key: 'audit-logs', label: 'Audit Logs', path: '/admin/tools/audit-logs' },
];

/**
 * Addresses that open another one: the bare section opens its first tab.
 * next.config.ts `redirects()` serves them (a 307 before any page renders).
 */
export const SECTION_REDIRECTS: Readonly<Record<string, string>> = {
  [ADMIN_PATH]: ADMIN_TABS[0].path,
  [DATA_TOOLS_PATH]: DATA_TOOLS[0].path,
};

/** The admin screen the Admin Panel button opens when no other has been visited. */
export const DEFAULT_ADMIN_PATH = ADMIN_TABS[0].path;

/**
 * The address of a screen. Every screen has exactly one.
 */
export function pathForScreen(screen: Screen): string {
  if (screen.area === 'tree') return screen.view === 'map' ? MAP_PATH : TREE_PATH;
  if (screen.area === 'me') return ME_PATH;
  if (screen.tab === 'tools') {
    const tool = DATA_TOOLS.find((t) => t.key === screen.tool) ?? DATA_TOOLS[0];
    return tool.path;
  }
  const tab = ADMIN_TABS.find((t) => t.key === screen.tab);
  return tab ? tab.path : DEFAULT_ADMIN_PATH;
}

/** Every screen's address, tree first. The smoke test requests each of these. */
export const SCREEN_PATHS: readonly string[] = [
  TREE_PATH,
  MAP_PATH,
  ME_PATH,
  ...ADMIN_TABS.filter((t) => t.key !== 'tools').map((t) => t.path),
  ...DATA_TOOLS.map((t) => t.path),
];

/**
 * Whether a screen exists in a deployment with these modules on. The tree,
 * My details, Family Tree Info, Directory Users, Theme and the Data Tools always do.
 */
export function screenEnabled(screen: Screen, features: FeatureFlags = familyConfig.features): boolean {
  if (screen.area === 'tree') return screen.view !== 'map' || features.map === true;
  if (screen.area === 'me') return true;
  const tab = ADMIN_TABS.find((t) => t.key === screen.tab);
  return !tab?.feature || features[tab.feature] === true;
}

/**
 * True when an address is one of our screens but its module is off for this
 * deployment: /map without the map, /admin/mailer without the email module,
 * /admin/biographies without biographies. proxy.ts answers these with a 404
 * BEFORE anything renders. A page calling notFound() is too late for the
 * status: the root and directory layouts have already started streaming a
 * 200, so Next could only swap in the not-found screen.
 */
export function isSwitchedOffScreen(pathname: string, features: FeatureFlags = familyConfig.features): boolean {
  const screen = screenForPath(pathname);
  return screen !== null && !screenEnabled(screen, features);
}

/** The admin tabs this deployment shows, in order. */
export function enabledAdminTabs(
  features: FeatureFlags = familyConfig.features
): readonly { key: AdminTabKey; label: string; path: string; feature?: FeatureKey }[] {
  return ADMIN_TABS.filter((t) => !t.feature || features[t.feature] === true);
}

/** SCREEN_PATHS less the screens of modules that are off. The smoke test requests these. */
export function enabledScreenPaths(features: FeatureFlags = familyConfig.features): string[] {
  return SCREEN_PATHS.filter((path) => {
    const screen = screenForPath(path);
    return screen !== null && screenEnabled(screen, features);
  });
}

/**
 * The screen an address opens, or null if it is not one of ours. Takes a
 * pathname (what usePathname() returns): no query, no fragment, no host.
 * The two section addresses (/admin, /admin/tools) open their first tab.
 * A trailing slash is tolerated; Next.js redirects it away in any case.
 */
export function screenForPath(pathname: string): Screen | null {
  if (typeof pathname !== 'string' || !pathname.startsWith('/') || pathname.startsWith('//')) return null;
  const path = pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
  const target = SECTION_REDIRECTS[path] ?? path;

  if (target === TREE_PATH) return { area: 'tree', view: 'tree' };
  if (target === MAP_PATH) return { area: 'tree', view: 'map' };
  if (target === ME_PATH) return { area: 'me' };

  const tool = DATA_TOOLS.find((t) => t.path === target);
  if (tool) return { area: 'admin', tab: 'tools', tool: tool.key };

  const tab = ADMIN_TABS.find((t) => t.path === target && t.key !== 'tools');
  if (tab) return { area: 'admin', tab: tab.key, tool: null };

  return null;
}

/** True for /admin and everything under it. */
export function isAdminPath(pathname: string): boolean {
  return pathname === ADMIN_PATH || pathname.startsWith(`${ADMIN_PATH}/`);
}

/**
 * Whether the admin screens may be shown, and if not, why. `isAdmin` is the
 * effective status (false while an admin previews the directory as a regular
 * user); `isActualAdmin` ignores the preview.
 */
export type AdminAccess = 'allowed' | 'previewing-as-user' | 'not-admin';

export function adminAccess(auth: { isAdmin: boolean; isActualAdmin: boolean; viewAsUser: boolean }): AdminAccess {
  if (auth.isAdmin) return 'allowed';
  if (auth.isActualAdmin && auth.viewAsUser) return 'previewing-as-user';
  return 'not-admin';
}
