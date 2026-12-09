#!/usr/bin/env node
/**
 * Fails when the Firebase client SDK is split across two versions of
 * @firebase/app (B129).
 *
 *   node scripts/check-one-firebase.mjs
 *
 * Two copies of @firebase/app inside the `firebase` package are two Firebase
 * registries: firebase/auth and the rest register with one, getAuth() looks
 * in the other, and every render that touches Firebase fails. A firebase
 * major whose own @firebase/app is newer than the one its sub-packages were
 * hoisted onto does exactly that: Levi answered 500 on every page from
 * 2026-10-24 to 10-27 with type checks and unit tests green, and the same
 * split was found on 10-31 in rat-a-tat-cat #134 (firebase 13.0.0: 0.16.3
 * beside 0.16.2) and open-family-directory #39 (13.1.0: 0.16.4 beside 0.16.2).
 *
 * Only copies reached through `firebase` count. firebase-admin carries its
 * own (@firebase/database-compat's), which the client never loads: Levi's
 * main, answering 200, has 0.16.3 there beside the client's 0.16.2. Those are
 * listed, not failed. A project without the client SDK passes.
 *
 * Reads `npm ls @firebase/app --all --json --package-lock-only`: the tree
 * package-lock.json describes, which is exactly what `npm ci` and Vercel
 * install, so it needs no node_modules and can run before the install. npm
 * exits non-zero on any problem in the tree but still prints the JSON.
 */
import { execFileSync } from 'node:child_process'

let out = ''
try {
  out = execFileSync('npm', ['ls', '@firebase/app', '--all', '--json', '--package-lock-only'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
} catch (error) {
  out = error.stdout ?? ''
}

let tree
try {
  tree = JSON.parse(out || '{}')
} catch {
  console.error('check-one-firebase: `npm ls` did not print JSON (is there a package-lock.json?).')
  process.exit(2)
}

/** Every @firebase/app version under `node`, each with the first path that reaches it. */
function versionsUnder(node, path, found = new Map()) {
  for (const [name, dep] of Object.entries(node?.dependencies ?? {})) {
    const here = [...path, `${name}@${dep?.version ?? '?'}`]
    if (name === '@firebase/app' && dep?.version && !found.has(dep.version)) found.set(dep.version, here.join(' > '))
    versionsUnder(dep, here, found)
  }
  return found
}

const top = tree.dependencies ?? {}
const client = top.firebase ? versionsUnder(top.firebase, [`firebase@${top.firebase.version}`]) : new Map()
// The client SDK's own copy, when @firebase/app is hoisted beside it rather than nested inside.
if (top.firebase && top['@firebase/app']?.version && !client.size) client.set(top['@firebase/app'].version, '@firebase/app (top level)')
const elsewhere = [...versionsUnder(tree, [])].filter(([, path]) => !path.startsWith('firebase@'))

for (const [version, path] of elsewhere) if (!client.has(version)) console.log(`check-one-firebase: not the client's, not counted: ${version} via ${path}`)
if (!top.firebase) {
  console.log('check-one-firebase: no `firebase` client SDK installed; nothing to check.')
} else if (client.size <= 1) {
  console.log(`check-one-firebase: the firebase ${top.firebase.version} client uses one @firebase/app (${[...client.keys()][0] ?? 'hoisted'}).`)
} else {
  console.error(`check-one-firebase: the firebase ${top.firebase.version} client is split across ${client.size} versions of @firebase/app:`)
  for (const [version, path] of client) console.error(`  ${version}  via ${path}`)
  console.error('Its packages would register with one copy and look in the other. Hold the update back, or update until npm resolves one.')
  process.exit(1)
}
