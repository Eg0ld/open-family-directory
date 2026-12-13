/**
 * Interactive setup wizard for self-host deployments.
 *
 * - Captures branding, Firebase client + admin credentials, optional SMTP.
 * - Writes .env.local.
 * - Runs seed:admin (creates first admin's Firebase Auth + Firestore docs).
 * - Optionally runs import:family (loads sample family).
 *
 * Goal: take a fresh clone from "git clone" to "npm run dev with admin logged
 * in" in one command. Fully automating Firebase project creation requires an
 * interactive Google OAuth flow we can't ship as a plain Node script — the
 * wizard surfaces clear next steps for the few console clicks that remain.
 */
import readline from 'node:readline';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

function ask(q) {
  return new Promise((resolve) => rl.question(q, (answer) => resolve(answer.trim())));
}

async function askDefault(q, def) {
  const suffix = def !== undefined && def !== '' ? ` [${def}]` : '';
  const a = await ask(`${q}${suffix}: `);
  return a === '' ? (def ?? '') : a;
}

async function askRequired(q) {
  while (true) {
    const a = await ask(`${q}: `);
    if (a !== '') return a;
    console.log('  (required)');
  }
}

async function yesNo(q, def = true) {
  const hint = def ? 'Y/n' : 'y/N';
  const a = (await ask(`${q} [${hint}]: `)).toLowerCase();
  if (a === '') return def;
  return a.startsWith('y');
}

function randomToken(len) {
  return randomBytes(len).toString('base64url');
}

function shellEscape(value) {
  // Escape backslashes and double quotes for safe inclusion in a "..."-quoted
  // env value. Newlines are preserved literally so private keys round-trip.
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

async function main() {
  console.log('\n🌳 Open Family Directory — setup wizard\n');
  console.log('This will write .env.local, create your admin login, and optionally load sample data.\n');

  // ── Branding ─────────────────────────────────────────────────────────
  console.log('── Branding ──');
  const siteName = await askDefault('Site name (shown in headers, titles, emails)', 'The Smith Family Directory');
  const familyName = await askDefault('Family name (used in email signatures: "The {x}")', 'Smith Family');
  const description = await askDefault('Short site description', 'A modern family directory and tree visualization');
  const supportContact = await askDefault('Support contact shown to unauthorized users (blank: "an administrator")', '');
  const appSlugInput = await askDefault('Short id for this site (lowercase letters, digits, hyphens)', 'ofd');
  const appSlug = /^[a-z0-9][a-z0-9-]{0,31}$/.test(appSlugInput) ? appSlugInput : 'ofd';
  const siteUrl = await askDefault('Public address once deployed (blank if not known yet)', '');

  // ── Modules (family.config.ts features) ──────────────────────────────
  console.log('\n── Optional modules ──');
  const wantMap = await yesNo('Family map (city-level pins; places are looked up on OpenStreetMap)?', true);
  const wantJewishCalendar = await yesNo('Jewish calendar (yahrzeits, Hebrew dates, the after-sunset field)?', false);
  const wantPdf = await yesNo('Printable directory (PDF export)?', true);
  const wantGoogle = await yesNo('"Sign in with Google" button (enable Google in Firebase Auth too)?', true);
  const wantBios = await yesNo('Biography generator?', true);

  // ── Firebase Web App ─────────────────────────────────────────────────
  console.log('\n── Firebase Web App config ──');
  console.log('Firebase Console → Project Settings → General → Your apps → Web app → SDK setup and configuration.');
  const fbApiKey = await askRequired('apiKey');
  const fbAuthDomain = await askRequired('authDomain');
  const fbProjectId = await askRequired('projectId');
  const fbStorageBucket = await askRequired('storageBucket');
  const fbMessagingSenderId = await askRequired('messagingSenderId');
  const fbAppId = await askRequired('appId');

  // ── Service account ──────────────────────────────────────────────────
  console.log('\n── Firebase Admin service account ──');
  console.log('Firebase Console → Project Settings → Service Accounts → Generate new private key (downloads a JSON).');
  let sa = null;
  while (!sa) {
    const saPath = await askDefault('Path to the service-account JSON', './service-account.json');
    if (!existsSync(saPath)) {
      console.log(`  File not found: ${saPath}`);
      continue;
    }
    try {
      sa = JSON.parse(readFileSync(saPath, 'utf8'));
      if (!sa.project_id || !sa.client_email || !sa.private_key) {
        console.log('  This does not look like a Firebase service-account JSON.');
        sa = null;
      }
    } catch (e) {
      console.log(`  Could not parse JSON: ${e.message}`);
    }
  }

  // ── Admin login ──────────────────────────────────────────────────────
  console.log('\n── First admin login ──');
  const adminEmail = await askRequired('Admin email');
  const adminPasswordInput = await askDefault('Admin password (blank to generate one)', '');
  const adminFirstName = await askDefault('Admin first name', 'Admin');
  const adminLastName = await askDefault('Admin last name', 'User');
  const finalAdminPassword = adminPasswordInput || randomToken(9);

  // ── SMTP (optional) ──────────────────────────────────────────────────
  console.log('\n── Email (optional) ──');
  const wantSMTP = await yesNo('Configure SMTP for birthday emails now?', false);
  let smtp = null;
  if (wantSMTP) {
    smtp = {
      host: await askDefault('SMTP host', 'smtp.gmail.com'),
      port: await askDefault('SMTP port', '587'),
      user: await askRequired('SMTP user'),
      password: await askRequired('SMTP password (Gmail: use an App Password)'),
      fromName: await askDefault('From name', siteName),
      fromEmail: await askDefault('From email', adminEmail),
    };
  }

  // ── Upstash (optional) ───────────────────────────────────────────────
  console.log('\n── Rate limiting (optional, recommended for production) ──');
  const wantUpstash = await yesNo('Configure Upstash Redis now?', false);
  let upstash = null;
  if (wantUpstash) {
    upstash = {
      url: await askRequired('UPSTASH_REDIS_REST_URL'),
      token: await askRequired('UPSTASH_REDIS_REST_TOKEN'),
    };
  }

  // ── Sample data choice ───────────────────────────────────────────────
  console.log('\n── Sample data ──');
  const loadSample = await yesNo('Load the included sample family (3 generations) to verify the setup?', true);

  // ── Write .env.local ─────────────────────────────────────────────────
  const envPath = '.env.local';
  if (existsSync(envPath)) {
    const overwrite = await yesNo(`\n.env.local already exists — overwrite?`, false);
    if (!overwrite) {
      console.log('Aborted — your existing .env.local was not modified.');
      rl.close();
      return;
    }
  }

  const lines = [
    `# Generated by 'npm run setup' on ${new Date().toISOString()}`,
    '',
    '# Deployment config (family.config.ts reads these; see docs/deployment-config.md)',
    `NEXT_PUBLIC_SITE_NAME="${shellEscape(siteName)}"`,
    `NEXT_PUBLIC_FAMILY_NAME="${shellEscape(familyName)}"`,
    `NEXT_PUBLIC_SITE_DESCRIPTION="${shellEscape(description)}"`,
    `NEXT_PUBLIC_SUPPORT_CONTACT="${shellEscape(supportContact)}"`,
    `NEXT_PUBLIC_APP_SLUG=${appSlug}`,
    `NEXT_PUBLIC_SITE_URL="${shellEscape(siteUrl)}"`,
    `NEXT_PUBLIC_FEATURE_MAP=${wantMap ? 'on' : 'off'}`,
    `NEXT_PUBLIC_FEATURE_JEWISH_CALENDAR=${wantJewishCalendar ? 'on' : 'off'}`,
    `NEXT_PUBLIC_FEATURE_PDF=${wantPdf ? 'on' : 'off'}`,
    `NEXT_PUBLIC_FEATURE_GOOGLE_AUTH=${wantGoogle ? 'on' : 'off'}`,
    `NEXT_PUBLIC_FEATURE_BIOGRAPHIES=${wantBios ? 'on' : 'off'}`,
    // The monthly email needs SMTP; without it the module stays off.
    `NEXT_PUBLIC_FEATURE_EMAIL=${smtp ? 'on' : 'off'}`,
    '',
    '# Firebase Web App',
    `NEXT_PUBLIC_FIREBASE_API_KEY="${shellEscape(fbApiKey)}"`,
    `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN="${shellEscape(fbAuthDomain)}"`,
    `NEXT_PUBLIC_FIREBASE_PROJECT_ID="${shellEscape(fbProjectId)}"`,
    `NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET="${shellEscape(fbStorageBucket)}"`,
    `NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID="${shellEscape(fbMessagingSenderId)}"`,
    `NEXT_PUBLIC_FIREBASE_APP_ID="${shellEscape(fbAppId)}"`,
    '',
    '# Firebase Admin SDK',
    `FIREBASE_ADMIN_PROJECT_ID="${shellEscape(sa.project_id)}"`,
    `FIREBASE_ADMIN_CLIENT_EMAIL="${shellEscape(sa.client_email)}"`,
    `FIREBASE_ADMIN_PRIVATE_KEY="${sa.private_key.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`,
    '',
    `CRON_SECRET="${randomToken(32)}"`,
  ];
  if (smtp) {
    lines.push(
      '',
      '# SMTP',
      `SMTP_HOST="${shellEscape(smtp.host)}"`,
      `SMTP_PORT=${smtp.port}`,
      `SMTP_USER="${shellEscape(smtp.user)}"`,
      `SMTP_PASSWORD="${shellEscape(smtp.password)}"`,
      `SMTP_FROM_NAME="${shellEscape(smtp.fromName)}"`,
      `SMTP_FROM_EMAIL="${shellEscape(smtp.fromEmail)}"`
    );
  }
  if (upstash) {
    lines.push(
      '',
      '# Upstash',
      `UPSTASH_REDIS_REST_URL="${shellEscape(upstash.url)}"`,
      `UPSTASH_REDIS_REST_TOKEN="${shellEscape(upstash.token)}"`
    );
  }
  writeFileSync(envPath, lines.join('\n') + '\n');
  console.log(`\n✅ Wrote ${envPath}`);

  // Close the wizard's readline before spawning subprocesses that take stdin.
  rl.close();

  // ── Seed admin ───────────────────────────────────────────────────────
  console.log(`\n── Seeding admin ${adminEmail} ──`);
  const seed = spawnSync(
    process.execPath,
    ['scripts/seed-admin.mjs', adminEmail, finalAdminPassword, adminFirstName, adminLastName],
    { stdio: 'inherit' }
  );
  if (seed.status !== 0) {
    console.error('\n❌ Seed failed. Fix the issue above and re-run `npm run seed:admin`.');
    process.exit(1);
  }

  // ── Sample data ──────────────────────────────────────────────────────
  if (loadSample) {
    console.log('\n── Loading sample family ──');
    const imp = spawnSync(process.execPath, ['scripts/import-family.mjs'], { stdio: 'inherit' });
    if (imp.status !== 0) {
      console.warn('\n⚠ Sample import failed — you can re-run `npm run import:family` later.');
    }
  }

  // ── Done ─────────────────────────────────────────────────────────────
  console.log('\n🎉 Setup complete.\n');
  console.log('Next steps:');
  console.log('   1. npm run dev   (then open http://localhost:3000)');
  console.log(`   2. Sign in as ${adminEmail}${adminPasswordInput ? '' : `  (password: ${finalAdminPassword})`}`);
  console.log('   3. To deploy: `npx vercel` and copy your .env.local values into the Vercel project.');
}

main().catch((err) => {
  console.error('\nSetup failed:', err.message || err);
  rl.close();
  process.exit(1);
});
