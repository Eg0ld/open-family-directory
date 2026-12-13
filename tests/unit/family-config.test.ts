import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  DEFAULT_FEATURES,
  buildFamilyConfig,
  defaultEmailFooter,
  defaultEmailSubject,
  familySignature,
  geocoderUserAgent,
  memorialDefaults,
  normalizeSendDay,
  normalizeSiteUrl,
  normalizeSlug,
  notAuthorizedMessage,
  parseFlag,
  pdfFileStem,
  scopedKey,
} from '../../family.config.ts';

const ROOT = join(import.meta.dirname, '..', '..');

test('a fresh install: generic names, every module but the Jewish calendar on', () => {
  const c = buildFamilyConfig({});
  assert.equal(c.siteName, 'Family Directory');
  assert.equal(c.familyName, 'Family');
  assert.equal(c.supportContact, '');
  assert.equal(c.appSlug, 'ofd');
  assert.equal(c.siteUrl, '');
  assert.equal(c.rootMemberId, undefined);
  assert.deepEqual(c.features, { ...DEFAULT_FEATURES });
  assert.equal(c.features.jewishCalendar, false);
});

test('a deployment is its env: every name and flag comes through', () => {
  const c = buildFamilyConfig({
    NEXT_PUBLIC_SITE_NAME: ' Smith Family Directory ',
    NEXT_PUBLIC_FAMILY_NAME: 'Smith Family',
    NEXT_PUBLIC_SITE_DESCRIPTION: 'The Smiths',
    NEXT_PUBLIC_SUPPORT_CONTACT: 'admin@smith.example',
    NEXT_PUBLIC_APP_SLUG: 'Smith',
    NEXT_PUBLIC_SITE_URL: 'https://smith.example/',
    NEXT_PUBLIC_ROOT_MEMBER_ID: 'm-1',
    NEXT_PUBLIC_FEATURE_EMAIL: 'off',
    NEXT_PUBLIC_FEATURE_PDF: 'false',
    NEXT_PUBLIC_FEATURE_MAP: '0',
    NEXT_PUBLIC_FEATURE_JEWISH_CALENDAR: 'on',
    NEXT_PUBLIC_FEATURE_GOOGLE_AUTH: 'no',
    NEXT_PUBLIC_FEATURE_BIOGRAPHIES: 'Yes',
  });
  assert.equal(c.siteName, 'Smith Family Directory');
  assert.equal(c.familyName, 'Smith Family');
  assert.equal(c.description, 'The Smiths');
  assert.equal(c.supportContact, 'admin@smith.example');
  assert.equal(c.appSlug, 'smith');
  assert.equal(c.siteUrl, 'https://smith.example');
  assert.equal(c.rootMemberId, 'm-1');
  assert.deepEqual(c.features, {
    email: false,
    pdf: false,
    map: false,
    jewishCalendar: true,
    googleAuth: false,
    biographies: true,
  });
});

test('flags: only clear words count; anything else keeps the default', () => {
  for (const v of ['on', 'ON', 'true', '1', 'yes', ' on ']) assert.equal(parseFlag(v, false), true, v);
  for (const v of ['off', 'False', '0', 'no']) assert.equal(parseFlag(v, true), false, v);
  for (const v of [undefined, '', 'maybe', 'enabled']) {
    assert.equal(parseFlag(v, true), true, String(v));
    assert.equal(parseFlag(v, false), false, String(v));
  }
});

test('the send day is a day of the month, or the 28th', () => {
  for (const [value, day] of [['29', 29], ['1', 1], ['31', 31], [' 15 ', 15]] as const) assert.equal(normalizeSendDay(value), day);
  for (const bad of [undefined, '', '0', '32', '-1', '2.5', 'last', '029']) assert.equal(normalizeSendDay(bad), 28, String(bad));
  assert.equal(buildFamilyConfig({}).emailSendDay, 28);
  assert.equal(buildFamilyConfig({ NEXT_PUBLIC_EMAIL_SEND_DAY: '29' }).emailSendDay, 29);
});

test('slug and site URL are checked, never trusted', () => {
  assert.equal(normalizeSlug('smith'), 'smith');
  assert.equal(normalizeSlug('my-family-2'), 'my-family-2');
  for (const bad of [undefined, '', '-x', 'a b', 'a.b', 'a:b', 'x'.repeat(33), '<script>']) {
    assert.equal(normalizeSlug(bad), 'ofd', String(bad));
  }
  assert.equal(normalizeSiteUrl('https://family.example.org'), 'https://family.example.org');
  assert.equal(normalizeSiteUrl('http://localhost:3000/'), 'http://localhost:3000');
  for (const bad of [undefined, '', 'family.example.org', 'javascript:alert(1)', 'https://a.example/path', 'https://a b']) {
    assert.equal(normalizeSiteUrl(bad), '', String(bad));
  }
});

test('the wording a deployment gets from its names', () => {
  const c = buildFamilyConfig({ NEXT_PUBLIC_SITE_NAME: 'Smith Family Directory', NEXT_PUBLIC_FAMILY_NAME: 'Smith Family' });
  assert.equal(familySignature(c), 'The Smith Family');
  assert.equal(defaultEmailSubject(c), '🎂 {month} Birthday Reminders - Smith Family');
  assert.equal(defaultEmailFooter(c), 'This is an automated message from the Smith Family Directory.');
  assert.equal(
    notAuthorizedMessage(c),
    'This email is not authorized to access the Smith Family Directory. Please contact an administrator.',
  );
  assert.equal(
    notAuthorizedMessage(buildFamilyConfig({ NEXT_PUBLIC_SUPPORT_CONTACT: 'help@smith.example' })),
    'This email is not authorized to access the Family Directory. Please contact help@smith.example.',
  );
  assert.equal(pdfFileStem('Smith Family Directory'), 'Smith_Family_Directory');
  assert.equal(pdfFileStem('a"b\r\nc;d'), 'ab_cd');
  assert.equal(pdfFileStem('!!!'), 'Family_Directory');
});

test('keys and the geocoder agent are scoped by the slug', () => {
  const c = buildFamilyConfig({ NEXT_PUBLIC_APP_SLUG: 'smith', NEXT_PUBLIC_SITE_URL: 'https://smith.example' });
  assert.equal(scopedKey('session.start', '.', c), 'smith.session.start');
  assert.equal(scopedKey('session-expired', ':', c), 'smith:session-expired');
  assert.equal(geocoderUserAgent(c), 'smith-directory/1.0 (private family directory; https://smith.example)');
  assert.equal(geocoderUserAgent(buildFamilyConfig({})), 'ofd-directory/1.0 (private family directory)');
});

test('memorial defaults follow the Jewish-calendar module', () => {
  assert.deepEqual(memorialDefaults(buildFamilyConfig({ NEXT_PUBLIC_FEATURE_JEWISH_CALENDAR: 'on' })), {
    headerIcon: '✡️',
    rowIcon: '',
    suffix: 'z"l',
  });
  assert.deepEqual(memorialDefaults(buildFamilyConfig({})), { headerIcon: '🕊️', rowIcon: '', suffix: '' });
});

test('the tree and the PDF word a member who has passed by the Jewish-calendar module', () => {
  const jewish = buildFamilyConfig({ NEXT_PUBLIC_FEATURE_JEWISH_CALENDAR: 'on' }).memorial;
  assert.equal(jewish.marker, 'z"l');
  assert.equal(jewish.line, 'May {pronoun} memory be a blessing');
  assert.equal(jewish.pageTitle, 'Yahrzeit Memorial');
  const neutral = buildFamilyConfig({}).memorial;
  assert.equal(neutral.marker, '');
  assert.equal(neutral.line, 'In loving memory');
  assert.equal(neutral.sectionTitle, 'IN MEMORIAM');
});

// The repo must not carry one family's names or addresses in its code; a
// deployment's env and Firestore carry them instead. The words to look for
// are themselves private, so they are not written here: CI passes them in
// FAMILY_NAME_DENYLIST (a repository secret, comma-separated, case-
// insensitive, matched as whole words). Without it the check has nothing to
// look for and says so.
test('no family-specific names, hosts or project ids in the code', (t) => {
  const terms = (process.env.FAMILY_NAME_DENYLIST ?? '')
    .split(',')
    .map((w) => w.trim())
    .filter((w) => w.length >= 3);
  if (terms.length === 0) {
    t.skip('FAMILY_NAME_DENYLIST is not set');
    return;
  }
  const escape = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const banned = terms.map((w) => new RegExp(`(^|[^a-z0-9])${escape(w)}($|[^a-z0-9])`, 'i'));
  const skipDirs = new Set(['node_modules', '.next', '.git']);
  const hits: string[] = [];
  const scan = (full: string) => {
    const text = readFileSync(full, 'utf8');
    banned.forEach((re, i) => {
      if (re.test(text)) hits.push(`${relative(ROOT, full)}: term #${i + 1}`);
    });
  };
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (skipDirs.has(name)) continue;
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(ts|tsx|mjs|cjs|js|json|rules|yml|yaml|md)$/.test(name) && name !== 'package-lock.json') scan(full);
    }
  };
  for (const top of ['app', 'components', 'lib', 'types', 'scripts', 'tests', 'data', 'docs', '.github']) {
    try {
      walk(join(ROOT, top));
    } catch {
      // a directory this checkout does not have
    }
  }
  for (const file of ['family.config.ts', 'proxy.ts', 'next.config.ts', 'firestore.rules', 'package.json', 'vercel.json', 'README.md', 'SECURITY.md']) {
    scan(join(ROOT, file));
  }
  // Hits name the file and the term's position in the list, never the term.
  assert.deepEqual(hits, []);
});
