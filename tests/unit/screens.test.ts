import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import {
  ADMIN_TABS,
  DATA_TOOLS,
  DEFAULT_ADMIN_PATH,
  MAP_PATH,
  SCREEN_PATHS,
  SECTION_REDIRECTS,
  SIGNED_OUT_PATH,
  TREE_PATH,
  adminAccess,
  enabledAdminTabs,
  enabledScreenPaths,
  isAdminPath,
  isSwitchedOffScreen,
  pathForScreen,
  screenEnabled,
  screenForPath,
  type Screen,
} from '../../lib/screens.ts';

const ROOT = join(import.meta.dirname, '..', '..');

function allScreens(): Screen[] {
  return [
    { area: 'tree', view: 'tree' },
    { area: 'tree', view: 'map' },
    { area: 'me' },
    ...ADMIN_TABS.filter((t) => t.key !== 'tools').map((t): Screen => ({ area: 'admin', tab: t.key, tool: null })),
    ...DATA_TOOLS.map((t): Screen => ({ area: 'admin', tab: 'tools', tool: t.key })),
  ];
}

test('the tree is / and the map is /map', () => {
  assert.deepEqual(screenForPath('/'), { area: 'tree', view: 'tree' });
  assert.deepEqual(screenForPath('/map'), { area: 'tree', view: 'map' });
  assert.equal(pathForScreen({ area: 'tree', view: 'tree' }), '/');
  assert.equal(pathForScreen({ area: 'tree', view: 'map' }), '/map');
});

test('/me is My details, in every deployment', () => {
  assert.deepEqual(screenForPath('/me'), { area: 'me' });
  assert.equal(pathForScreen({ area: 'me' }), '/me');
  assert.equal(
    screenEnabled({ area: 'me' }, { email: false, pdf: false, map: false, jewishCalendar: false, googleAuth: false, biographies: false }),
    true,
  );
  assert.ok(!isAdminPath('/me'));
});

test('/admin/mailer is the Monthly Email Management tab', () => {
  assert.deepEqual(screenForPath('/admin/mailer'), { area: 'admin', tab: 'mailer', tool: null });
  assert.equal(ADMIN_TABS.find((t) => t.path === '/admin/mailer')?.label, 'Monthly Email Management');
});

test('every admin tab and every data tool has its own address', () => {
  assert.deepEqual(
    ADMIN_TABS.map((t) => t.path),
    ['/admin/family', '/admin/users', '/admin/mailer', '/admin/biographies', '/admin/theme', '/admin/tools'],
  );
  assert.deepEqual(
    DATA_TOOLS.map((t) => t.path),
    [
      '/admin/tools/missing-info',
      '/admin/tools/linking',
      '/admin/tools/audit-logs',
    ],
  );
});

test('every screen round-trips: screen -> address -> the same screen', () => {
  const screens = allScreens();
  const paths = screens.map(pathForScreen);
  assert.equal(new Set(paths).size, screens.length, 'two screens share an address');
  for (const screen of screens) {
    assert.deepEqual(screenForPath(pathForScreen(screen)), screen);
  }
  assert.deepEqual([...paths].sort(), [...SCREEN_PATHS].sort());
});

test('every address round-trips: address -> screen -> the same address', () => {
  for (const path of SCREEN_PATHS) {
    const screen = screenForPath(path);
    assert.ok(screen, `${path} opens no screen`);
    assert.equal(pathForScreen(screen), path);
  }
});

test('/admin opens the first admin tab, /admin/tools the first tool', () => {
  assert.equal(SECTION_REDIRECTS['/admin'], '/admin/family');
  assert.equal(SECTION_REDIRECTS['/admin/tools'], '/admin/tools/missing-info');
  assert.equal(DEFAULT_ADMIN_PATH, '/admin/family');
  assert.deepEqual(screenForPath('/admin'), { area: 'admin', tab: 'family', tool: null });
  assert.deepEqual(screenForPath('/admin/tools'), { area: 'admin', tab: 'tools', tool: 'missing-info' });
  // The Data Tools tab links straight to its first tool, not via the redirect.
  assert.equal(pathForScreen({ area: 'admin', tab: 'tools', tool: null }), '/admin/tools/missing-info');
});

test('a trailing slash is tolerated', () => {
  assert.deepEqual(screenForPath('/admin/mailer/'), { area: 'admin', tab: 'mailer', tool: null });
  assert.deepEqual(screenForPath('/map/'), { area: 'tree', view: 'map' });
});

test('anything else is not a screen (Next.js answers 404)', () => {
  for (const path of [
    '',
    'admin/mailer',
    '/admin/nope',
    '/admin/validation', // the old in-memory key for Data Tools
    '/admin/tools/nope',
    '/admin/mailer/extra',
    '/admin/tools/missing-info/extra',
    '/admin/tools/verification', // a one-off tool of an older copy, not part of Open Family
    '/map/extra',
    '/maps',
    '/tree',
    '/ADMIN/MAILER',
    '//evil.example',
    '//evil.example/admin/mailer',
    'https://evil.example/admin/mailer',
    '/admin/../map',
  ]) {
    assert.equal(screenForPath(path), null, path);
  }
});

test('isAdminPath: /admin and below, nothing else', () => {
  for (const path of ['/admin', '/admin/', '/admin/mailer', '/admin/tools/linking']) assert.ok(isAdminPath(path), path);
  for (const path of ['/', '/map', '/administrator', '/api/admin/verify-data', '/admins']) assert.ok(!isAdminPath(path), path);
});

test('admin screens: admins only, and not while previewing as a user', () => {
  assert.equal(adminAccess({ isAdmin: true, isActualAdmin: true, viewAsUser: false }), 'allowed');
  assert.equal(adminAccess({ isAdmin: false, isActualAdmin: true, viewAsUser: true }), 'previewing-as-user');
  assert.equal(adminAccess({ isAdmin: false, isActualAdmin: false, viewAsUser: false }), 'not-admin');
  // viewAsUser is only ever on for an admin, but if it were set for anyone
  // else they are still just not an admin.
  assert.equal(adminAccess({ isAdmin: false, isActualAdmin: false, viewAsUser: true }), 'not-admin');
});

test('after Sign out the browser is left on the tree, an address of this site', () => {
  assert.equal(SIGNED_OUT_PATH, TREE_PATH);
  assert.ok(SIGNED_OUT_PATH.startsWith('/') && !SIGNED_OUT_PATH.startsWith('//'));
  assert.ok(screenForPath(SIGNED_OUT_PATH));
});

// ---- The route files agree with lib/screens.ts --------------------------

function pageFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...pageFiles(full));
    else if (/^page\.(tsx|ts|jsx|js)$/.test(name)) out.push(full);
  }
  return out;
}

/** app/(directory)/admin/tools/linking/page.tsx -> /admin/tools/linking */
function urlOf(pageFile: string): string {
  const segments = relative(join(ROOT, 'app'), pageFile)
    .split(sep)
    .slice(0, -1)
    .filter((s) => !(s.startsWith('(') && s.endsWith(')')));
  return `/${segments.join('/')}`;
}

test('there is a page file for every screen, and no other page', () => {
  const pages = pageFiles(join(ROOT, 'app'))
    .filter((f) => !relative(join(ROOT, 'app'), f).startsWith(`api${sep}`))
    .map(urlOf)
    .sort();
  assert.deepEqual(pages, [...SCREEN_PATHS].sort());
});

test('next.config.ts redirects /admin and /admin/tools as lib/screens.ts says', async () => {
  const { default: nextConfig } = await import('../../next.config.ts');
  const redirects = await nextConfig.redirects!();
  assert.deepEqual(
    redirects.map((r: { source: string; destination: string; permanent?: boolean }) => [r.source, r.destination, r.permanent]),
    Object.entries(SECTION_REDIRECTS).map(([from, to]) => [from, to, false]),
  );
});

test('every page sits inside app/(directory), behind the sign-in', () => {
  for (const file of pageFiles(join(ROOT, 'app'))) {
    const rel = relative(join(ROOT, 'app'), file);
    if (rel.startsWith(`api${sep}`)) continue;
    assert.ok(rel.startsWith(`(directory)${sep}`), `${rel} is outside app/(directory), so no sign-in guards it`);
  }
});

// ---- No return-to address: signing in never navigates -------------------

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (full === join(ROOT, 'app', 'api')) continue;
      out.push(...sourceFiles(full));
    } else if (/\.(tsx|ts)$/.test(name)) out.push(full);
  }
  return out;
}

test('the sign-in path never navigates, so the person lands on the address they opened', () => {
  for (const rel of ['components/ui/AppShell.tsx', 'components/auth/LoginForm.tsx', 'components/auth/AuthContext.tsx']) {
    const source = readFileSync(join(ROOT, rel), 'utf8');
    assert.doesNotMatch(source, /useRouter|router\.|redirect\(|window\.location|location\.(assign|replace|href)/, rel);
  }
});

/** The text between the bracket at `open` and its partner. */
function bracketed(source: string, open: number): string {
  const pairs: Record<string, string> = { '(': ')', '{': '}' };
  const stack: string[] = [];
  for (let i = open; i < source.length; i++) {
    const c = source[i];
    if (c in pairs) stack.push(pairs[c]);
    else if (c === stack[stack.length - 1]) {
      stack.pop();
      if (stack.length === 0) return source.slice(open + 1, i);
    }
  }
  throw new Error(`unbalanced at ${open}`);
}

test('every navigation in the app goes to an address from lib/screens.ts, never one read from the URL', () => {
  // A return-to parameter (?next=, ?redirect=) read from the address and
  // navigated to is an open redirect. There is none: each call below names
  // one of the fixed addresses.
  const allowed = /^(TREE_PATH|MAP_PATH|SIGNED_OUT_PATH|DEFAULT_ADMIN_PATH|SECTION_REDIRECTS\[[A-Z_]+\]|pathForScreen\([\s\S]*\))$/;
  const calls: string[] = [];
  for (const file of [...sourceFiles(join(ROOT, 'app')), ...sourceFiles(join(ROOT, 'components'))]) {
    const source = readFileSync(file, 'utf8');
    const rel = relative(ROOT, file);
    assert.doesNotMatch(source, /window\.location\s*=|location\.(assign|replace)\(|location\.href\s*=/, rel);
    assert.doesNotMatch(source, /searchParams|useSearchParams/, `${rel} reads the query string`);
    for (const match of source.matchAll(/\b(?:router\.(?:push|replace|prefetch)|redirect|permanentRedirect)\(/g)) {
      const argument = bracketed(source, match.index! + match[0].length - 1).trim();
      calls.push(`${rel}: ${argument}`);
      assert.match(argument, allowed, `${rel} navigates to ${argument}`);
    }
  }
  // Dashboard (Sign out, View as User) and TreeScreen (Tree / Map).
  assert.equal(calls.length, 3, calls.join('\n'));
});

test('every Link goes to a fixed address too', () => {
  const allowed = /^(TREE_PATH|MAP_PATH|ME_PATH|inAdmin \? TREE_PATH : lastAdminPath|tool\.path|pathForScreen\([\s\S]*\))$/;
  let links = 0;
  for (const file of [...sourceFiles(join(ROOT, 'app')), ...sourceFiles(join(ROOT, 'components'))]) {
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(/<Link\b/g)) {
      const at = source.indexOf('href={', match.index);
      assert.ok(at > 0, `${relative(ROOT, file)}: a Link without href={...}`);
      const href = bracketed(source, at + 'href='.length).trim();
      assert.match(href, allowed, `${relative(ROOT, file)}: href={${href}}`);
      links++;
    }
  }
  // Dashboard (title, Admin Panel), AdminSection (tabs), DataTools (tools),
  // UserMenu (My details), MyDetails (back to the tree).
  assert.equal(links, 6);
});

test('MAP_PATH and TREE_PATH are the two tree addresses', () => {
  assert.deepEqual(SCREEN_PATHS.slice(0, 2), [TREE_PATH, MAP_PATH]);
});

const ALL_ON = { email: true, pdf: true, map: true, jewishCalendar: true, googleAuth: true, biographies: true };

test('a module that is off takes its screens with it', () => {
  assert.deepEqual(enabledScreenPaths(ALL_ON), [...SCREEN_PATHS]);

  const noMap = { ...ALL_ON, map: false };
  assert.equal(screenEnabled({ area: 'tree', view: 'map' }, noMap), false);
  assert.equal(screenEnabled({ area: 'tree', view: 'tree' }, noMap), true);
  assert.ok(!enabledScreenPaths(noMap).includes(MAP_PATH));

  const noMail = { ...ALL_ON, email: false };
  assert.ok(!enabledAdminTabs(noMail).some((t) => t.key === 'mailer'));
  assert.ok(!enabledScreenPaths(noMail).includes('/admin/mailer'));
  assert.equal(screenEnabled({ area: 'admin', tab: 'mailer', tool: null }, noMail), false);

  const noBios = { ...ALL_ON, biographies: false };
  assert.ok(!enabledScreenPaths(noBios).includes('/admin/biographies'));

  // The core screens never depend on a module.
  const allOff = { email: false, pdf: false, map: false, jewishCalendar: false, googleAuth: false, biographies: false };
  assert.deepEqual(
    enabledAdminTabs(allOff).map((t) => t.key),
    ['family', 'users', 'theme', 'tools'],
  );
  assert.ok(enabledScreenPaths(allOff).includes(TREE_PATH));
  assert.ok(enabledScreenPaths(allOff).includes(DEFAULT_ADMIN_PATH));
});

test('every disabled-able screen page checks its module (notFound when off)', () => {
  for (const [file, feature] of [
    ['app/(directory)/(tree)/map/page.tsx', 'map'],
    ['app/(directory)/admin/mailer/page.tsx', 'email'],
    ['app/(directory)/admin/biographies/page.tsx', 'biographies'],
  ]) {
    const src = readFileSync(join(ROOT, file), 'utf8');
    assert.ok(src.includes(`if (!isEnabled('${feature}')) notFound();`), file);
  }
});

test('a switched-off screen is answered 404 by proxy.ts, before any layout renders', () => {
  const allOff = { email: false, pdf: false, map: false, jewishCalendar: false, googleAuth: false, biographies: false };
  for (const path of ['/map', '/map/', '/admin/mailer', '/admin/biographies']) {
    assert.equal(isSwitchedOffScreen(path, allOff), true, path);
    assert.equal(isSwitchedOffScreen(path, ALL_ON), false, path);
  }
  // The core screens, and addresses that are not screens at all (Next 404s
  // those by itself), are never "switched off".
  for (const path of ['/', '/admin', '/admin/family', '/admin/users', '/admin/theme', '/admin/tools', '/admin/tools/audit-logs', '/nope', '/api/family']) {
    assert.equal(isSwitchedOffScreen(path, allOff), false, path);
  }
  // A page's own notFound() comes after the layouts have started streaming a
  // 200, so the status has to be decided in proxy.ts.
  const proxy = readFileSync(join(ROOT, 'proxy.ts'), 'utf8');
  assert.match(proxy, /isSwitchedOffScreen\(pathname\)/);
  assert.match(proxy, /NextResponse\.rewrite\(new URL\(MODULE_OFF_PATH/);
  assert.ok(!existsSync(join(ROOT, 'app', '_module-off')), 'the rewrite target must have no route');
});
