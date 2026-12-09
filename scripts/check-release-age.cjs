#!/usr/bin/env node
/**
 * Fails when package-lock.json adds a registry version published less than
 * `min-release-age` days ago (from .npmrc), compared with a base ref.
 *
 *   node scripts/check-release-age.cjs                  # vs origin/main
 *   node scripts/check-release-age.cjs --base FETCH_HEAD
 *   node scripts/check-release-age.cjs --all            # every locked package
 *
 * Copied from Eg0ld/ketubah-designer (scripts/check-release-age.js and
 * scripts/lib/releaseAge.js, 2026-10-04); keep the copies in step. `.cjs` so
 * it runs the same whatever package.json's "type" says.
 *
 * Why the lockfile and not npm: see scripts/lib/releaseAge.cjs. In short,
 * `npm ci` (every CI job) and `npm install` from an in-sync lockfile both
 * install the lockfile as written, so this is the only place a too-new
 * version can be caught whoever wrote it.
 *
 * Plain Node with no dependencies, on purpose: CI runs it BEFORE `npm ci`,
 * and an `npx` of anything here would itself be an install that skips the
 * quarantine.
 *
 * To let one package through early (a security fix, say), add it to .npmrc
 * as `min-release-age-exclude[]=<name>`; npm 11.17+ honours the same line.
 *
 * Exit codes: 0 clean, 1 something too young, 2 could not check (unreadable
 * base, registry failure). A failure to check is never reported as a pass.
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { MS_PER_DAY, parseNpmrc, registryPackages, addedPackages, judge, packumentUrl } = require('./lib/releaseAge.cjs');

const ROOT = path.resolve(__dirname, '..');
const CONCURRENCY = 8;
const TIMEOUT_MS = 30_000;

function arg(name) {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
}

function fail(message) {
  console.error(`release-age: ${message}`);
  process.exit(2);
}

async function publishTime(pkg) {
  const res = await fetch(packumentUrl(pkg.name), {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`${res.status} for ${pkg.name}`);
  const doc = await res.json();
  const at = Date.parse(doc && doc.time && doc.time[pkg.version]);
  return Number.isFinite(at) ? at : undefined;
}

async function publishTimes(packages) {
  const times = new Map();
  const errors = [];
  let next = 0;
  async function worker() {
    while (next < packages.length) {
      const pkg = packages[next++];
      try {
        times.set(`${pkg.name}@${pkg.version}`, await publishTime(pkg));
      } catch (err) {
        errors.push(`${pkg.name}@${pkg.version}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return { times, errors };
}

async function main() {
  const { minReleaseAgeDays: days, exclude } = parseNpmrc(fs.readFileSync(path.join(ROOT, '.npmrc'), 'utf8'));
  if (!days) {
    console.log('release-age: .npmrc sets no min-release-age, so there is no quarantine to check');
    return;
  }

  let head;
  try {
    head = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
  } catch (err) {
    fail(`cannot read package-lock.json: ${err.message}`);
  }

  let packages;
  let scope;
  if (process.argv.includes('--all')) {
    packages = [...registryPackages(head).values()];
    scope = 'locked packages';
  } else {
    const base = arg('--base') || 'origin/main';
    let baseLock;
    try {
      baseLock = JSON.parse(execFileSync('git', ['show', `${base}:package-lock.json`], {
        cwd: ROOT,
        encoding: 'utf8',
        maxBuffer: 256 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
      }));
    } catch (err) {
      fail(`cannot read package-lock.json at ${base} (fetch it first?): ${String(err.message).split('\n')[0]}`);
    }
    packages = addedPackages(baseLock, head);
    scope = `versions new since ${base}`;
  }

  if (packages.length === 0) {
    console.log(`release-age: no ${scope}; nothing to check`);
    return;
  }

  const { times, errors } = await publishTimes(packages);
  const now = Date.now();
  const { tooYoung, excluded, unknown } = judge(packages, times, { now, days, exclude });

  console.log(`release-age: checked ${packages.length} ${scope}, quarantine ${days} days`);
  for (const pkg of excluded) console.log(`  excluded by .npmrc: ${pkg.name}@${pkg.version}`);

  if (tooYoung.length) {
    console.error(`\nToo new to install (published less than ${days} days ago):`);
    for (const pkg of tooYoung.sort((a, b) => b.publishedAt - a.publishedAt)) {
      const ready = new Date(pkg.publishedAt + days * MS_PER_DAY).toISOString().slice(0, 16).replace('T', ' ');
      console.error(`  ${pkg.name}@${pkg.version}  published ${pkg.ageDays.toFixed(1)} days ago; clears ${ready} UTC`);
    }
    console.error('\nWait until it clears and re-run, pin the previous version, or, for a fix that cannot');
    console.error('wait, add `min-release-age-exclude[]=<name>` to .npmrc.');
  }

  if (errors.length || unknown.length) {
    console.error('\nCould not check:');
    for (const line of errors) console.error(`  ${line}`);
    for (const pkg of unknown) {
      if (!errors.some((line) => line.startsWith(`${pkg.name}@${pkg.version}:`))) {
        console.error(`  ${pkg.name}@${pkg.version}: no publish time in the registry document`);
      }
    }
  }

  if (tooYoung.length) process.exit(1);
  if (errors.length || unknown.length) process.exit(2);
  console.log(`release-age: ok, nothing under ${days} days old${excluded.length ? ` apart from ${excluded.length} excluded` : ''}`);
}

main().catch((err) => fail(err && err.stack ? err.stack : String(err)));
