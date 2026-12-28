# Deploy your own family directory

This guide puts a private directory for your family on the internet, in
about 45 minutes, without a terminal. Everything runs in accounts you own.

## Try it on your computer first

You can try the directory with a made-up family before making a Firebase project. It runs on Firebase's local
emulators, which need Java 21 or later.

```bash
npm ci
(cd tests/firestore-rules && npm ci)    # brings the Firebase emulators
tests/firestore-rules/node_modules/.bin/firebase emulators:start --only auth,firestore --project demo-open-family
```

In a second terminal:

```bash
export FIREBASE_ADMIN_PROJECT_ID=demo-open-family NEXT_PUBLIC_FIREBASE_PROJECT_ID=demo-open-family
export FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099
export NEXT_PUBLIC_FIREBASE_EMULATORS=1 NEXT_PUBLIC_FIREBASE_API_KEY=demo-key NEXT_PUBLIC_FEATURE_GOOGLE_AUTH=0
node scripts/seed-emulator.mjs
npm run dev
```

Open http://localhost:3000 and sign in as `admin@example.com` or `member@example.com`, password `family-demo-1`.
Everything stays on your computer: a project id starting with `demo-` can't reach a real Firebase project, and the
emulator switch is ignored in a production build.

## What you need

| Account | Plan | What it holds |
|---|---|---|
| [GitHub](https://github.com/signup) | Free | Your copy of the code (a private repository) |
| [Vercel](https://vercel.com/signup) (sign up with GitHub) | Hobby, free for personal, non-commercial use | The website itself |
| A Google account, for [Firebase](https://console.firebase.google.com/) | Spark, free | The members, the sign-ins, the settings |
| Optional: an email account that can send by SMTP | your provider's | The monthly birthday email |

The free plans are plenty for a family. Firebase's free Spark plan allows
1 GiB of data and tens of thousands of reads a day; a directory of a few
hundred people uses a small part of that. No card is needed anywhere.

**Who can see what.** Your copy, your site and your data live only in your
accounts. The Open Family Directory project holds no password, key or token
for any of them, cannot see your family's data and cannot change your site.
Updates reach you only as pull requests that you choose to merge
([Updates](#updates)).

## 1. Firebase (15 minutes)

1. In the [Firebase console](https://console.firebase.google.com/), **Create
   a project**. Any name. Google Analytics is not needed.
2. **Build → Firestore Database → Create database**: production mode, and a
   location near your family.
3. Still in Firestore, open the **Rules** tab, replace everything there with
   the text of [`firestore.rules`](../firestore.rules), and **Publish**.
   These rules are what keep one member from reading another's account
   record; do not skip this.
4. **Build → Authentication → Get started → Sign-in method**: turn on
   **Email/Password**, and **Google** if you want the "Continue with Google"
   button.
5. **Project settings** (the gear) **→ General → Your apps →** the web icon
   (`</>`). Register the app (no Hosting). Leave the page open: it shows
   six values, `apiKey` to `appId`, that you paste in step 2.
6. **Project settings → Service accounts → Generate new private key.** A
   file downloads. It is a password to your whole database: you need three
   values from it in step 2, and then delete the file.

## 2. Your copy and your site

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2FEg0ld%2Fopen-family-directory&project-name=family-directory&repository-name=family-directory&env=NEXT_PUBLIC_SITE_NAME,NEXT_PUBLIC_FAMILY_NAME,NEXT_PUBLIC_FIREBASE_API_KEY,NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,NEXT_PUBLIC_FIREBASE_PROJECT_ID,NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET,NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,NEXT_PUBLIC_FIREBASE_APP_ID,FIREBASE_ADMIN_PROJECT_ID,FIREBASE_ADMIN_CLIENT_EMAIL,FIREBASE_ADMIN_PRIVATE_KEY&envDefaults=%7B%22NEXT_PUBLIC_SITE_NAME%22%3A%22Family%20Directory%22%2C%22NEXT_PUBLIC_FAMILY_NAME%22%3A%22Family%22%7D&envDescription=Your%20family%27s%20names%2C%20then%20nine%20values%20from%20your%20Firebase%20project%20%28the%20guide%20shows%20where%20each%20one%20is%29.&envLink=https%3A%2F%2Fgithub.com%2FEg0ld%2Fopen-family-directory%2Fblob%2Fmain%2Fdocs%2Fdeploy-your-own.md%232-your-copy-and-your-site)

The button makes a private copy of this code in your GitHub account, creates
a Vercel project from it, and asks for these values:

| Name | What to paste |
|---|---|
| `NEXT_PUBLIC_SITE_NAME` | Your directory's name, e.g. `Smith Family Directory` |
| `NEXT_PUBLIC_FAMILY_NAME` | How emails sign off: `Smith Family` gives "The Smith Family" |
| `NEXT_PUBLIC_FIREBASE_API_KEY` | `apiKey` from step 1.5 |
| `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN` | `authDomain` |
| `NEXT_PUBLIC_FIREBASE_PROJECT_ID` | `projectId` |
| `NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET` | `storageBucket` |
| `NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID` | `messagingSenderId` |
| `NEXT_PUBLIC_FIREBASE_APP_ID` | `appId` |
| `FIREBASE_ADMIN_PROJECT_ID` | `project_id` from the file of step 1.6 |
| `FIREBASE_ADMIN_CLIENT_EMAIL` | `client_email` from that file |
| `FIREBASE_ADMIN_PRIVATE_KEY` | `private_key` from that file: everything between the quotes, from `-----BEGIN PRIVATE KEY-----` to `-----END PRIVATE KEY-----\n` |

Rather not store a private key? Deploy with it first, then follow
[`keyless.md`](keyless.md), which replaces it with short-lived sign-ins.

Then **Deploy**. The first build takes a few minutes. Your site's address is
shown at the end (something like `family-directory-xyz.vercel.app`).

## 3. Sessions database (3 minutes)

Sign-in needs a small Redis database for sessions and rate limits, and
refuses to work without one.

In Vercel, open your project → **Storage → Create Database → Upstash for
Redis** (the free plan) → connect it to the project. Then **Deployments →**
the newest one **→ ⋯ → Redeploy**, so the site picks it up.

## 4. Let your address sign in (2 minutes)

Firebase → **Authentication → Settings → Authorized domains → Add domain**:
your site's address from step 2, without `https://`. Add your own domain
too if you give the site one later (Vercel → Settings → Domains).

## 5. The first admin (5 minutes)

The directory lets in only people on its members list, so the first person
goes on the list by hand:

1. Firebase → **Firestore Database → Start collection**, named `users`.
2. Document ID: **Auto-ID**. Add these fields (all of type string unless
   noted): `email` = your email address in lowercase, `role` = `admin`,
   `firstName`, `lastName`, and `mailingList` (boolean) = `true`. **Save**.
3. Open your site and sign in with that same address: **Continue with
   Google**, or **Sign up** with a password (Firebase then emails you a link
   to confirm the address).

You are now the admin. Add everyone else from the site's admin screens.

Prefer a terminal? `npm install && npm run setup` in your copy does steps
1.5 to 5 for a local copy, and can load a small fictional family to try it.

## 6. Optional: the monthly birthday email

Once a month (the 28th at 1 PM Eastern, or the day you set in
`NEXT_PUBLIC_EMAIL_SEND_DAY`) the directory can email everyone on the
mailing list the coming month's birthdays, with a memorial section for
those who have passed. It is off until an admin switches it on.

1. Vercel → your project → **Settings → Environment Variables**. Add each
   of these for **Production only** (untick Preview and Development):
   - `SMTP_HOST`, `SMTP_PORT` (usually `587`), `SMTP_USER`, `SMTP_PASSWORD`,
     `SMTP_FROM_EMAIL`: your email provider's SMTP settings. With Gmail, turn
     on 2-step verification and make an **app password**; a sending service
     (Amazon SES, Brevo, Postmark and others) works the same way.
   - Optional: `SMTP_FROM_NAME` (default: the site name), `SMTP_REPLY_TO_EMAIL`,
     `SMTP_REPLY_TO_NAME`.
   - `CRON_SECRET`: a long random string (a password generator's 32
     characters). Vercel sends it when it starts the monthly job; without it
     the job refuses to run.
2. **Redeploy** (Deployments → ⋯ → Redeploy).
3. On the site: **Admin → Monthly Email Management**. Send yourself a test,
   then switch the monthly email on.

Preview deployments (Vercel builds one for every branch and pull request)
never send email, whatever their settings say. Don't want the email at all?
Set `NEXT_PUBLIC_FEATURE_EMAIL` to `off`.

## 7. Your names and modules

Everything else that makes the directory yours is a setting, never a code
change: the description, who to contact, the map, the printable directory,
the Jewish calendar, the Google button, the biographies.
[`deployment-config.md`](deployment-config.md) lists them all. Add them in
Vercel → Settings → Environment Variables and redeploy. Colours, fonts and
the wording of the email are edited in the site itself, by an admin.

## Updates

Your copy has a weekly job (`.github/workflows/sync-upstream.yml`) that
checks Open Family Directory for changes. When there are some, it opens a
pull request in your copy. Nothing changes on your site until you merge it;
Vercel builds a preview of it first (the link is in the pull request's
checks). It never runs in Open Family Directory's own repository, only in
copies.

- **Updates without the pull request:** set the repository variable
  `OFD_AUTO_MERGE` to `true` (**Settings → Secrets and variables → Actions →
  Variables**). A change that merges cleanly is then pushed straight in, and
  only one that conflicts with your own edits waits as a pull request.
- **When an update changes the automation itself** (files under
  `.github/workflows`), GitHub doesn't let the job push it, so it opens an
  issue with the one command to run instead.
- **Run it now:** **Actions → Updates from Open Family Directory → Run
  workflow**.
- **If an update went wrong:** Vercel → Deployments → the previous
  production deployment → ⋯ → **Instant Rollback** puts the old version back
  at once.
- Dependabot (`.github/dependabot.yml`) also proposes dependency updates as
  pull requests in your copy. The weekly job carries the same updates, so you
  can delete that file if you would rather have fewer pull requests.

The Deploy button works only while Open Family Directory's repository is
public.
