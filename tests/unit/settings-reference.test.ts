// docs/deployment-config.md is the one list of settings: every variable the
// code reads is in it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..', '..');
/** Set by Vercel, Node or Next.js, not by whoever deploys. */
const PLATFORM = /^(NODE_ENV|VERCEL|VERCEL_[A-Z_]+|NEXT_PUBLIC_VERCEL_[A-Z_]+|NEXT_RUNTIME|CI)$/;

function* sources(dir: string): Generator<string> {
  for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) yield* sources(path);
    else if (/\.tsx?$/.test(entry.name)) yield path;
  }
}

test('every setting the code reads is documented', () => {
  const reference = readFileSync(join(ROOT, 'docs/deployment-config.md'), 'utf8');
  const missing = new Set<string>();
  for (const path of [...sources('app'), ...sources('lib'), ...sources('components'), 'family.config.ts', 'proxy.ts', 'next.config.ts']) {
    const source = readFileSync(join(ROOT, path), 'utf8');
    for (const [, name] of source.matchAll(/\benv\.([A-Z][A-Z0-9_]+)\b/g)) {
      if (PLATFORM.test(name) || name.startsWith('NEXT_PUBLIC_FIREBASE_') || reference.includes(name)) continue;
      missing.add(`${name} (${path})`);
    }
  }
  assert.deepEqual([...missing], []);
});
