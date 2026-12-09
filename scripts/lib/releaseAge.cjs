/**
 * The install quarantine, checked where it can actually be enforced: on the
 * lockfile.
 *
 * `.npmrc` sets `min-release-age`, and npm 11.10.0 or later honours it, but
 * only when npm CHOOSES a version (`npm install <pkg>`, `npm update`,
 * `npm audit fix`). `npm ci`, which every CI job runs, chooses nothing: it
 * installs package-lock.json exactly as written, and does not look at a
 * locked version's age. Nor does plain `npm install` from an in-sync
 * lockfile, which is Vercel's default install command (measured 2026-10-04
 * with npm 11.21.0: both installed a locked 2.2-day-old version). And older
 * npm ignores the key: npm 10, which Node 22 bundles (on Vercel too), without
 * a word; npm 11 before 11.10 with a warning. So a version younger than the
 * window gets installed whenever the lockfile was written by an older npm,
 * by hand, or with the window turned off, and nothing on the install side
 * would notice. This module is the check on the lockfile itself, run by
 * scripts/check-release-age.cjs.
 *
 * Pure functions only: no network, no git, no filesystem.
 */

const REGISTRY = 'https://registry.npmjs.org/';
const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** @typedef {{ name: string, version: string }} Pkg */
/** @typedef {Pkg & { publishedAt: number, ageDays: number }} YoungPkg */

/**
 * `min-release-age` (days) and `min-release-age-exclude` (names or globs)
 * from the text of an .npmrc, read the way npm reads it: `#` and `;` start a
 * comment, the last value of a plain key wins, and `key[]=` appends.
 *
 * @param {string} text
 * @returns {{ minReleaseAgeDays: number | null, exclude: string[] }}
 */
function parseNpmrc(text) {
  /** @type {number | null} */
  let minReleaseAgeDays = null;
  /** @type {string[]} */
  const exclude = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    if (key === 'min-release-age') {
      const days = Number(value);
      minReleaseAgeDays = Number.isFinite(days) && days > 0 ? days : null;
    } else if (key === 'min-release-age-exclude[]' || key === 'min-release-age-exclude') {
      if (value) exclude.push(value);
    }
  }
  return { minReleaseAgeDays, exclude };
}

/**
 * Every package in a v2/v3 lockfile that comes from the public registry, as a
 * Map of `name@version` to `{ name, version }`. Links, bundled dependencies
 * (they arrive inside their parent's tarball, so the parent's age covers
 * them) and anything resolved from git or a file are left out: they have no
 * registry publish time.
 *
 * @param {{ packages?: Record<string, any> } | null | undefined} lock
 * @returns {Map<string, Pkg>}
 */
function registryPackages(lock) {
  /** @type {Map<string, Pkg>} */
  const out = new Map();
  const packages = (lock && lock.packages) || {};
  for (const [path, entry] of Object.entries(packages)) {
    if (!path || !entry || entry.link || entry.inBundle) continue;
    if (typeof entry.resolved !== 'string' || !entry.resolved.startsWith(REGISTRY)) continue;
    if (typeof entry.version !== 'string') continue;
    // An aliased install (`"x": "npm:y@1"`) sits at node_modules/x with the
    // real name in `name`.
    const name = entry.name || path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length);
    out.set(`${name}@${entry.version}`, { name, version: entry.version });
  }
  return out;
}

/**
 * Registry packages in `headLock` that `baseLock` does not already have.
 *
 * @param {{ packages?: Record<string, any> } | null | undefined} baseLock
 * @param {{ packages?: Record<string, any> } | null | undefined} headLock
 * @returns {Pkg[]}
 */
function addedPackages(baseLock, headLock) {
  const base = registryPackages(baseLock);
  return [...registryPackages(headLock)].filter(([key]) => !base.has(key)).map(([, pkg]) => pkg);
}

/**
 * Whether `name` matches one of the exclude patterns. `*` matches within one
 * path segment, as npm's minimatch does, so `@myorg/*` covers a scope.
 *
 * @param {string} name
 * @param {string[]} patterns
 * @returns {boolean}
 */
function isExcluded(name, patterns) {
  return patterns.some((pattern) => {
    const source = pattern
      .split('*')
      .map((part) => part.replace(/[.+?^${}()|[\]\\/]/g, '\\$&'))
      .join('[^/]*');
    return new RegExp(`^${source}$`).test(name);
  });
}

/**
 * Sorts `packages` by the quarantine. `publishedAt` maps `name@version` to
 * the registry's publish time in ms, or to undefined when it could not be
 * found. Returns the ones too young, the excluded ones, and the unknown ones
 * (which the caller must treat as a failure to check, not a pass).
 *
 * @param {Pkg[]} packages
 * @param {Map<string, number | undefined>} publishedAt
 * @param {{ now: number, days: number, exclude?: string[] }} options
 * @returns {{ tooYoung: YoungPkg[], excluded: Pkg[], unknown: Pkg[] }}
 */
function judge(packages, publishedAt, { now, days, exclude = [] }) {
  /** @type {YoungPkg[]} */
  const tooYoung = [];
  /** @type {Pkg[]} */
  const excluded = [];
  /** @type {Pkg[]} */
  const unknown = [];
  for (const pkg of packages) {
    const key = `${pkg.name}@${pkg.version}`;
    if (isExcluded(pkg.name, exclude)) {
      excluded.push(pkg);
      continue;
    }
    const at = publishedAt.get(key);
    if (typeof at !== 'number' || !Number.isFinite(at)) {
      unknown.push(pkg);
      continue;
    }
    const ageDays = (now - at) / MS_PER_DAY;
    if (ageDays < days) tooYoung.push({ ...pkg, publishedAt: at, ageDays });
  }
  return { tooYoung, excluded, unknown };
}

/**
 * The registry URL of a package's full document, which carries `time`.
 *
 * @param {string} name
 * @returns {string}
 */
function packumentUrl(name) {
  return REGISTRY + name.replace('/', '%2f');
}

module.exports = { MS_PER_DAY, parseNpmrc, registryPackages, addedPackages, isExcluded, judge, packumentUrl };
