// The "Deploy with Vercel" button: the README's and the guide's are the same
// link, it asks for real variables, and it never pre-fills a secret.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..', '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const BUTTON = /\(https:\/\/vercel\.com\/new\/clone\?[^)\s]+\)/g;

test('the README and the guide carry the same Deploy button', () => {
  const inReadme = read('README.md').match(BUTTON) ?? [];
  const inGuide = read('docs/deploy-your-own.md').match(BUTTON) ?? [];
  assert.equal(inReadme.length, 1);
  assert.equal(inGuide.length, 1);
  assert.equal(inReadme[0], inGuide[0]);
});

test('the button asks for documented variables, explains each, and pre-fills no secret', () => {
  const link = new URL((read('README.md').match(BUTTON) ?? [''])[0].slice(1, -1));
  assert.equal(link.searchParams.get('repository-url'), 'https://github.com/Eg0ld/open-family-directory');
  const names = (link.searchParams.get('env') ?? '').split(',');
  assert.ok(names.length > 0);
  const reference = read('docs/deployment-config.md');
  const guide = read('docs/deploy-your-own.md');
  for (const name of names) {
    assert.ok(reference.includes(name) || name.startsWith('NEXT_PUBLIC_FIREBASE_'), `${name} is in the reference`);
    assert.ok(guide.includes(`| \`${name}\` |`), `${name} has a row in the guide's table`);
  }
  for (const name of Object.keys(JSON.parse(link.searchParams.get('envDefaults') ?? '{}'))) {
    assert.ok(names.includes(name), `${name} is asked for`);
    assert.match(name, /^NEXT_PUBLIC_(SITE|FAMILY)_NAME$/, `${name} is a name, never a secret`);
  }
  // The help link lands on the guide's section.
  assert.match(link.searchParams.get('envLink') ?? '', /docs\/deploy-your-own\.md#2-your-copy-and-your-site$/);
  assert.match(guide, /^## 2\. Your copy and your site$/m);
});
