# Open Family Directory

A private, self-hosted family directory and family tree, built with Next.js,
Firebase and Tailwind CSS. One family per deployment: your own Firebase
project, your own Vercel project, your names and your choice of modules in
the deployment's settings. Free at family scale (Firebase Spark, Vercel
Hobby, a free Upstash database, any SMTP sender).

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

- **Family tree** by lineage, with profiles, photos, biographies, spouses,
  parents and a relationship finder. Every screen has its own address
  (`/`, `/map`, `/admin/mailer`, …).
- **Sign-in for members only**: Firebase Auth (email/password and Google),
  a members list checked on the server, verified emails, idle and absolute
  session limits, revocation on sign-out or removal.
- **Admin screens**: members, the users list (with account linking), theme
  and branding, data tools (missing info, user-member linking, audit log).
  Every admin action is audited.
- **Optional modules**, each switched on or off per deployment
  ([docs/deployment-config.md](docs/deployment-config.md)):
  - the **monthly birthday email** (your SMTP; an admin's on/off switch,
    off until turned on; a "Remembering This Month" block);
  - the **printable directory** (PDF);
  - the **family map** (city-level pins; members can hide themselves);
  - the **Jewish calendar** (yahrzeits, Hebrew dates, the after-sunset field);
  - **Sign in with Google**;
  - the **biography generator**.

## Deploy your own (no terminal)

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2FEg0ld%2Fopen-family-directory&project-name=family-directory&repository-name=family-directory&env=NEXT_PUBLIC_SITE_NAME,NEXT_PUBLIC_FAMILY_NAME,NEXT_PUBLIC_FIREBASE_API_KEY,NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,NEXT_PUBLIC_FIREBASE_PROJECT_ID,NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET,NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,NEXT_PUBLIC_FIREBASE_APP_ID,FIREBASE_ADMIN_PROJECT_ID,FIREBASE_ADMIN_CLIENT_EMAIL,FIREBASE_ADMIN_PRIVATE_KEY&envDefaults=%7B%22NEXT_PUBLIC_SITE_NAME%22%3A%22Family%20Directory%22%2C%22NEXT_PUBLIC_FAMILY_NAME%22%3A%22Family%22%7D&envDescription=Your%20family%27s%20names%2C%20then%20nine%20values%20from%20your%20Firebase%20project%20%28the%20guide%20shows%20where%20each%20one%20is%29.&envLink=https%3A%2F%2Fgithub.com%2FEg0ld%2Fopen-family-directory%2Fblob%2Fmain%2Fdocs%2Fdeploy-your-own.md%232-your-copy-and-your-site)

Your own copy on GitHub, your own site on Vercel, your own Firebase project:
**[docs/deploy-your-own.md](docs/deploy-your-own.md)** walks through it in
plain steps (about 45 minutes, free plans throughout), including the mail
settings, the first admin and how your copy takes updates. Nobody but
you holds a key to any of it.

## Quick start (self-host, with a terminal)

About 15 minutes.

1. **Firebase**: in the [Firebase Console](https://console.firebase.google.com/),
   create a project; turn on **Firestore** (Native mode) and **Authentication**
   (Email/Password, and Google if you want the button); register a **Web app**
   (Project Settings → General) for its config; generate a **service-account
   key** (Project Settings → Service Accounts).
2. **Install and run the setup wizard**:

   ```bash
   npm install
   npm run setup
   ```

   It asks for your names, your modules, the Firebase config and the first
   admin, writes `.env.local`, creates that admin (so the members list has
   someone on it) and can load a small fictional sample family.
3. **Deploy the security rules** to your project:

   ```bash
   npx firebase-tools deploy --only firestore:rules --project <your-project-id>
   ```

4. **Run it**: `npm run dev`, then open http://localhost:3000.
5. **Deploy to Vercel**: import the repository, add every variable from
   `.env.local` under Settings → Environment Variables (and an Upstash
   database: Storage → Upstash), then deploy. The monthly cron is in
   `vercel.json`; it sends nothing until an admin turns the monthly email on.

Doing it by hand instead of the wizard: write the variables in
[docs/deployment-config.md](docs/deployment-config.md) into `.env.local`, then `npm run seed:admin you@example.com` and, optionally,
`npm run import:family` (or `npm run import:family path/to/family.json`).

## Configuration

Everything that makes a deployment one family's is configuration, never
code: names, modules and secrets in the environment, admin edits (theme,
email wording, the monthly switch, the root of the tree) in Firestore.
[docs/deployment-config.md](docs/deployment-config.md) lists every variable and
says which layer wins.

## Checks

```bash
npx tsc --noEmit        # types
npm run lint            # eslint
npm run test:unit       # unit tests (node:test, no install beyond the app's)
npm run build && npm run smoke   # start the build and load every page
cd tests/firestore-rules && npm ci && npm test   # the rules, every caller x collection x operation, in the emulator
```

CI runs the type check, the unit tests and the smoke test on every pull
request (`.github/workflows/ci.yml`), the rules tests when the rules change,
CodeQL, a secret scan and a ZAP baseline scan.

## Data model

`FamilyMember` (`types/index.ts`): names (middle, maiden, previous), gender,
birth, death and marriage dates, places, photo, biography, `spouseId`,
`parentIds`, contact fields, burial details and an optional `hideFromMap`.
Members point at each other by `id`, so give explicit ids in an import file
to wire up relationships (see `data/sample-family.json`).

The members list is the `users` collection: who may sign in, their role,
their mailing-list choice and the member they are linked to.

## Security

See [SECURITY.md](SECURITY.md). The browser reads Firestore for exactly one
thing (its own `users` record); everything else goes through the server.

## License

MIT (see `LICENSE`). Contributions welcome.
