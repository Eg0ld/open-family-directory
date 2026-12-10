# Open Family Directory

An open-source, **family-agnostic** directory and family-tree app built with Next.js, Firebase, and Tailwind CSS. Plug in your own family's data, set your branding in one file, and deploy for free on your own infrastructure — or run it as a managed multi-tenant service.

## Screenshots

These use a made-up family, with drawn portraits.

![The family tree, one column per generation, with each couple's children opened beside them](docs/screenshots/family-tree.jpg)

| A member's profile | Find Relationship |
|---|---|
| ![A profile with dates, birthplace, biography, spouse and parents](docs/screenshots/profile.jpg) | ![Two members chosen and how they are related](docs/screenshots/find-relationship.jpg) |

| The admin's member list | On a phone |
|---|---|
| ![The admin tabs and the member list with Edit and Delete](docs/screenshots/admin-members.jpg) | ![The family tree on a phone](docs/screenshots/phone-tree.jpg) |

## Features

- **Family tree** organized by lineage (founders → descendants), with profiles, photos, biographies, spouse/parent relationships.
- **Birthday emails** — optional automated monthly reminders via your own SMTP, with a live admin sender and a Vercel cron.
- **Auth & roles** — Firebase Auth (email/password + Google), email whitelist, admin/user roles, server-side enforcement via the Admin SDK.
- **Admin tools** — member CRUD, theme/branding editor, biographies written from each member's family data, user↔member linking, PDF export.
- **Configurable branding** — site name, family name, colors, fonts, and feature flags in a single `family.config.ts`.

## Tech stack

Next.js 16 (App Router) · TypeScript · Tailwind CSS v4 · Firebase Firestore + Auth + Admin SDK · Nodemailer (SMTP) · Upstash Redis (rate limiting) · Vercel-ready.

## Quick start (self-host)

Estimated time: ~15 minutes. Cost at family scale: **$0** on free tiers (Firebase Spark + Vercel Hobby + a free email sender).

### 1. Create a Firebase project

1. In the [Firebase Console](https://console.firebase.google.com/), create a project.
2. Enable **Firestore** (Native mode) and **Authentication** → enable the **Email/Password** and (optionally) **Google** providers.
3. Project Settings → **General**: register a Web App and copy its config (the `NEXT_PUBLIC_FIREBASE_*` values).
4. Project Settings → **Service Accounts** → **Generate new private key** (the `FIREBASE_ADMIN_*` values).

### 2. Configure environment

```bash
cp .env.example .env.local
```

Fill in the Firebase client + admin values. SMTP and Upstash are optional for local dev but recommended for production (see the reference below).

### 3. Set your branding

Edit **`family.config.ts`** — `siteName`, `familyName`, `supportContact`, default theme colors/fonts, and feature flags. This is the single source of truth for self-host branding. (Admins can also tweak colors and the site name live from the in-app Theme settings.)

### 4. Install and run the setup wizard

```bash
npm install
npm run setup
```

The wizard asks for your branding, Firebase config, and admin login, then writes `.env.local`, creates your first admin (Firebase Auth + Firestore doc together — solving the whitelist chicken-and-egg), and optionally loads the sample family. After it finishes:

```bash
npm run dev   # http://localhost:3000
```

If you prefer to set things up manually, copy `.env.example` to `.env.local`, edit `family.config.ts`, and run the individual commands directly:

```bash
npm run seed:admin your-email@example.com yourPassword "Your" "Name"
npm run import:family              # or pass your own JSON: npm run import:family path/to/family.json
```

Log in with the admin email/password you just seeded. To use your own data, copy `data/sample-family.json`, replace the `members` array (each member follows the `FamilyMember` shape in `types/index.ts`), and re-run `npm run import:family`.

### 5. Deploy to Vercel

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2FEg0ld%2Fopen-family-directory&env=NEXT_PUBLIC_FIREBASE_API_KEY,NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,NEXT_PUBLIC_FIREBASE_PROJECT_ID,NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET,NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,NEXT_PUBLIC_FIREBASE_APP_ID,FIREBASE_ADMIN_PROJECT_ID,FIREBASE_ADMIN_CLIENT_EMAIL,FIREBASE_ADMIN_PRIVATE_KEY,CRON_SECRET&envDescription=Your%20Firebase%20project%20web%20config%20and%20service%20account,%20and%20a%20random%20CRON_SECRET%20%28openssl%20rand%20-base64%2032%29.&envLink=https%3A%2F%2Fgithub.com%2FEg0ld%2Fopen-family-directory%23environment-variables&project-name=family-directory)

The button copies this repository into your own GitHub account and asks for the variables it needs: the six
`NEXT_PUBLIC_FIREBASE_*` values and the three `FIREBASE_ADMIN_*` values from step 1, and a `CRON_SECRET`. Add the
optional ones (email, Upstash) afterwards under **Settings → Environment Variables**, then redeploy. Then edit
`family.config.ts` in your copy for your family's name and colors; each change you push deploys.

Prefer the command line? `npm i -g vercel && vercel`, then add the same variables in the project's settings.

The monthly birthday cron is configured in `vercel.json`.

### 6. Keeping your copy up to date

Your copy includes a weekly job (`.github/workflows/sync-upstream.yml`) that checks this repository for changes.
When there are some, it opens a pull request in your copy; merge it and Vercel deploys the update. It never runs in
this repository, only in copies.

- **Updates without the pull request:** set the repository variable `OFD_AUTO_MERGE` to `true` (**Settings →
  Secrets and variables → Actions → Variables**). A change that merges cleanly is then pushed straight in, and only
  one that conflicts with your own edits waits as a pull request.
- **When an update changes the automation itself** (files under `.github/workflows`), GitHub doesn't let the job
  push it, so it opens an issue with the one command to run instead.
- **Run it now:** **Actions → Updates from Open Family Directory → Run workflow**.

## Deployment modes

The app reads `NEXT_PUBLIC_DEPLOYMENT_MODE`:

- **`self-host`** (default) — a single family on its own Firebase project (free default database). This is what the Quick Start above sets up.
- **`managed`** — multi-tenant: many families served from one deployment, each isolated in its own Firestore database, routed by subdomain. Not finished: the monthly cron runs only for the default database.

## Environment variables

| Variable | Required | Description |
|---|---|---|
| `NEXT_PUBLIC_DEPLOYMENT_MODE` | no | `self-host` (default) or `managed`. |
| `NEXT_PUBLIC_FIREBASE_*` | yes | Firebase Web App client config (6 values). |
| `FIREBASE_ADMIN_PROJECT_ID` / `_CLIENT_EMAIL` / `_PRIVATE_KEY` | yes | Service-account credentials for server-side writes. Keep the quotes and `\n` in the private key. |
| `SMTP_HOST` / `_PORT` / `_USER` / `_PASSWORD` / `_FROM_NAME` / `_FROM_EMAIL` | for emails | SMTP credentials for birthday emails (e.g. Gmail App Password, or a free transactional tier). |
| `CRON_SECRET` | production | Secret guarding the cron endpoint. Generate with `openssl rand -base64 32`. |
| `UPSTASH_REDIS_REST_URL` / `_TOKEN` | production | Upstash Redis for distributed rate limiting. Free tier from [Upstash](https://console.upstash.com/). |
| `PRESERVED_AUTH_EMAILS` | no | Comma-separated emails the "clear auth users" tool never deletes. |
| `RATE_LIMIT_PREFIX` | no | Redis key prefix (default `ofd`). |

## Project structure

```
open-family-directory/
├── family.config.ts          # Branding & feature flags (edit this)
├── app/                       # Next.js App Router (pages + API routes)
├── components/                # UI, auth, family, admin, theme
├── lib/                       # firebase, email, pdf, auth, rate-limit
├── types/                     # FamilyMember, User, ThemeSettings, ...
├── data/sample-family.json    # Sample data for `npm run import:family`
├── scripts/                   # seed-admin.mjs, import-family.mjs
├── firestore.rules            # Security rules (deploy to Firebase)
└── vercel.json                # Build config + birthday cron
```

## Data model

`FamilyMember` (see `types/index.ts`): names (incl. middle/maiden/previous), gender, birth/death/marriage dates, birthplace, photo, biography, `spouseId`/`spouseName`, `parentIds`/`parentNames`, and contact fields. Members reference each other by `id`, so include explicit ids in your import JSON to wire up relationships.

## License

MIT (see `LICENSE`). Contributions welcome.
