// The admin's colors reach every member, through a route that gives out the
// colors and nothing else from settings/theme.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..', '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

test('the route answers members only, and only with colors', () => {
  const route = read('app/api/settings/theme/route.ts');
  assert.ok(route.indexOf('verifyAuth(request)') < route.indexOf(".doc('theme').get()"), 'the caller is checked before the read');
  assert.match(route, /unauthorizedResponse/);
  assert.match(route, /Response\.json\(\{ colors:/);
  assert.doesNotMatch(route, /rootMemberId|siteName|doc\.data\(\) as/);
});

test('every signed-in screen asks for them, and a screen keeps its own title', () => {
  assert.match(read('app/layout.tsx'), /<AuthProvider>\s*<SavedTheme \/>/);
  const provider = read('components/theme/ThemeProvider.tsx');
  assert.match(provider, /authFetch\('\/api\/settings\/theme'\)/);
  assert.doesNotMatch(provider, /document\.title/);
});

test('the Theme screen offers only what it changes', () => {
  assert.doesNotMatch(read('components/admin/ThemeSettings.tsx'), /Display Font|Body Font|browser title/);
});
