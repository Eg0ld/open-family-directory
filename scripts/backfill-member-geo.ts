/**
 * Backfill family-map pins (familyMembers.geo) for existing members.
 *
 *   npx tsx scripts/backfill-member-geo.ts            # dry run (default)
 *   npx tsx scripts/backfill-member-geo.ts --apply    # geocode and write
 *
 * DRY RUN reads familyMembers and geocodeCache only. It sends nothing to the
 * geocoder and writes nothing; it prints which members would change and which
 * places would need a lookup (each distinct place once).
 *
 * --apply WRITES PRODUCTION DATA: it asks OpenStreetMap Nominatim for each
 * uncached place (city / region / country only, at most 1 request per second,
 * results cached in geocodeCache) and updates `geo` on the members that
 * changed. It also copies a legacy free-text `burialPlace` into a structured
 * `burial` (lib/geo/burial.ts) where the member has none yet; `burialPlace`
 * itself is left in place. No other field is touched.
 * Safe to re-run: unchanged pins are kept and cached places are not re-asked.
 *
 * Living members with no city in their own address are mapped from the
 * address on a linked user profile (users.familyMemberId), city level only.
 *
 * Optional: --limit=N to process only the first N members that need work.
 */
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import * as path from 'path';
import { fileURLToPath } from 'url';
import * as dotenv from 'dotenv';
import type { BurialInfo, FamilyMember, GeoKind, User } from '../types/index.ts';
import { isDeceased, pickLinkedAddress, placeFromAddress, placeQueryFor, planGeoUpdate, type GeoContext } from '../lib/geo/places.ts';
import { parseLegacyBurialPlace } from '../lib/geo/burial.ts';
import { readCachedPlace } from '../lib/geo/geocoder.ts';
import { computeMemberGeo } from '../lib/geo/memberGeo.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.join(__dirname, '..', '.env.local') });

const apply = process.argv.includes('--apply');
const limitArg = process.argv.find((a) => a.startsWith('--limit='));
const limit = limitArg ? Number(limitArg.split('=')[1]) : Infinity;

if (
  getApps().length === 0 &&
  process.env.FIREBASE_ADMIN_PROJECT_ID &&
  process.env.FIREBASE_ADMIN_CLIENT_EMAIL &&
  process.env.FIREBASE_ADMIN_PRIVATE_KEY
) {
  initializeApp({
    credential: cert({
      projectId: process.env.FIREBASE_ADMIN_PROJECT_ID,
      clientEmail: process.env.FIREBASE_ADMIN_CLIENT_EMAIL,
      privateKey: process.env.FIREBASE_ADMIN_PRIVATE_KEY.replace(/\\n/g, '\n'),
    }),
  });
}
if (getApps().length === 0) {
  console.error('Firebase Admin credentials missing (FIREBASE_ADMIN_* in .env.local).');
  process.exit(1);
}

const db = getFirestore();

function name(m: Partial<FamilyMember>): string {
  return [m.firstName, m.lastName].filter(Boolean).join(' ');
}

type Member = Partial<FamilyMember> & { id: string };

async function main() {
  console.log(apply ? 'APPLY: geocoding and writing familyMembers.geo' : 'DRY RUN: nothing is sent or written');

  const [memberSnap, userSnap] = await Promise.all([
    db.collection('familyMembers').get(),
    db.collection('users').get(),
  ]);

  // Home fallback: addresses on user profiles linked to a member
  const usersByMember = new Map<string, Array<Pick<User, 'id' | 'address'>>>();
  for (const d of userSnap.docs) {
    const u = d.data() as Partial<User>;
    if (!u.familyMemberId) continue;
    const list = usersByMember.get(u.familyMemberId) ?? [];
    list.push({ id: d.id, address: u.address });
    usersByMember.set(u.familyMemberId, list);
  }
  const ctxFor = (id: string): GeoContext => ({ linkedAddress: pickLinkedAddress(usersByMember.get(id) ?? []) });

  // Legacy burialPlace -> structured burial (only where none exists yet)
  const burialMigrations = new Map<string, BurialInfo>();
  const members: Member[] = memberSnap.docs.map((d) => {
    const m = { id: d.id, ...(d.data() as Partial<FamilyMember>) };
    if (!m.burial && m.burialPlace?.trim()) {
      const parsed = parseLegacyBurialPlace(m.burialPlace);
      if (parsed) {
        burialMigrations.set(m.id, parsed);
        m.burial = parsed;
      }
    }
    return m;
  });

  // Counts per layer: members with a usable place
  const usable: Record<GeoKind, number> = { home: 0, death: 0, burial: 0, birth: 0 };
  let homeFromProfile = 0;
  let livingNoPlace = 0;
  let burialNoCity = 0;
  let burialNotesOnly = 0;
  for (const m of members) {
    const ctx = ctxFor(m.id);
    for (const kind of Object.keys(usable) as GeoKind[]) if (placeQueryFor(kind, m, ctx)) usable[kind]++;
    if (!isDeceased(m)) {
      if (!placeFromAddress(m.address) && placeFromAddress(ctx.linkedAddress)) homeFromProfile++;
      if (!placeQueryFor('home', m, ctx)) livingNoPlace++;
    } else if (m.burial) {
      if (m.burial.cemetery && !m.burial.city) burialNoCity++;
      if (!m.burial.cemetery && !m.burial.city) burialNotesOnly++;
    }
  }
  const deceased = members.filter((m) => isDeceased(m)).length;
  console.log(`${members.length} members (${members.length - deceased} living, ${deceased} passed); ${usersByMember.size} linked to a user profile.`);
  console.log(`Usable places: living/address ${usable.home} (${homeFromProfile} from a linked profile), passed/deathPlace ${usable.death}, burial ${usable.burial}, born-in ${usable.birth}.`);
  console.log(`Living with no city anywhere: ${livingNoPlace}. Burials with a cemetery but no city: ${burialNoCity}; burial text that did not parse (kept as notes): ${burialNotesOnly}.`);
  console.log(`${burialMigrations.size} legacy burialPlace values to copy into structured burial.`);

  const work = members
    .filter((m) => burialMigrations.has(m.id) || planGeoUpdate(m, ctxFor(m.id)).some((s) => s.action !== 'keep'))
    .slice(0, limit);
  console.log(`${work.length} members need pins added, changed or removed, or a burial copied.`);

  if (!apply) {
    const places = new Map<string, string>();
    for (const m of work) {
      const steps = planGeoUpdate(m, ctxFor(m.id));
      const todo = steps.filter((s) => s.action !== 'keep').map((s) => `${s.kind} ${s.action}`);
      if (burialMigrations.has(m.id)) todo.push('burial copied');
      console.log(`  ${name(m)}: ${todo.join(', ')}`);
      for (const s of steps) if (s.action === 'lookup') places.set(s.query.key, s.query.label);
    }
    let cached = 0;
    for (const key of places.keys()) if ((await readCachedPlace(db, key)) !== undefined) cached++;
    const toAsk = places.size - cached;
    console.log(`\n${places.size} distinct places: ${cached} cached, ${toAsk} to look up (about ${Math.ceil(toAsk * 1.1)} s at 1 request/s).`);
    for (const [key, label] of places) console.log(`  ${label}  [${key}]`);
    console.log('\nRe-run with --apply to geocode and write.');
    return;
  }

  let updated = 0;
  let migrated = 0;
  let failedMembers = 0;
  for (const m of work) {
    const { geo, changed, lookups, failed } = await computeMemberGeo(db, m, {}, ctxFor(m.id));
    if (failed.length) {
      failedMembers++;
      console.warn(`  ${name(m)}: ${failed.join('; ')}`);
    }
    const update: Record<string, unknown> = {};
    if (changed) update.geo = Object.keys(geo).length ? geo : FieldValue.delete();
    const burial = burialMigrations.get(m.id);
    if (burial) update.burial = burial;
    if (Object.keys(update).length) {
      await db.collection('familyMembers').doc(m.id).update(update);
      if (changed) updated++;
      if (burial) migrated++;
      console.log(`  ${name(m)}: ${Object.keys(geo).join(', ') || 'no pins'} (${lookups} lookups)${burial ? ', burial copied' : ''}`);
    }
  }
  console.log(`\nDone: ${updated} members' pins updated, ${migrated} burials copied, ${failedMembers} with failed lookups (re-run to retry).`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
