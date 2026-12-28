# Deployment config

One code base, many families. A **deployment** is three things:

1. **This code**, unchanged. Nothing in it names a family, a person, a domain
   or a Firebase project.
2. **Its environment** (Vercel → Settings → Environment Variables, or
   `.env.local` locally): the family's names and which optional modules are
   on (public, `NEXT_PUBLIC_*`), plus its secrets.
3. **Its own Firebase project**: the members, the users list, and the
   settings an admin edits in the app.

`family.config.ts` is where the code reads the second layer. Read it for the
details; this page is the overview.

## Which layer wins

At runtime, for anything that exists in more than one place:

| Layer | Where | Edited by | Examples |
|---|---|---|---|
| 1. Firestore `settings/*` | the family's Firebase project | an admin, in the app | `theme` (the printed directory's name, colours, root member), `emailTemplate` (subject, wording, memorial style), `monthlyMailer` (the on/off switch) |
| 2. Deployment env | Vercel project settings | whoever deploys | `NEXT_PUBLIC_SITE_NAME`, `NEXT_PUBLIC_FEATURE_MAP` |
| 3. Defaults | `family.config.ts` | nobody (code) | "Family Directory", the default colours |

The `NEXT_PUBLIC_*` values are fixed when the app is **built**. Changing one
in Vercel needs a redeploy.

## Names and identity

| Variable | Default | Used for |
|---|---|---|
| `NEXT_PUBLIC_SITE_NAME` | `Family Directory` | Page titles, the header, the sign-in screen, the PDF and its file name, the email footer and sender name |
| `NEXT_PUBLIC_FAMILY_NAME` | `Family` | Email signature ("The Smith Family") and the default subject ("… Birthday Reminders - Smith Family") |
| `NEXT_PUBLIC_SITE_DESCRIPTION` | a generic line | Page metadata |
| `NEXT_PUBLIC_SUPPORT_CONTACT` | blank ("an administrator") | Who to contact, in the sign-in check's answer for someone who is not on the list. The sign-in screen itself says only "your family administrator" |
| `NEXT_PUBLIC_APP_SLUG` | `ofd` | Browser storage keys (`<slug>.session.start`), the session-expired event, the rate-limit key prefix, the geocoder's User-Agent |
| `NEXT_PUBLIC_SITE_URL` | blank | The geocoder's User-Agent (Nominatim asks for a contact) |
| `NEXT_PUBLIC_ROOT_MEMBER_ID` | blank | The member the tree and the PDF start from when no admin has picked one in Theme settings. Blank: the member with no recorded parents who heads the largest line (`lib/family-root.ts`). Nothing is ever chosen by name. |
| `NEXT_PUBLIC_EMAIL_SEND_DAY` | `28` | The day of the month (1-31) the monthly email goes out, at 1 PM Eastern. A month without that day sends on its last day. |

**Moving an existing site onto this code:** keep its slug. The slug names the
browser's session keys and the rate-limit counters, so a new slug signs
everyone's session timers out once and starts fresh counters. Nothing else is
lost.

## Optional modules

`on`/`off` (also `true`/`false`, `1`/`0`, `yes`/`no`). Anything else keeps the
default.

| Variable | Default | Off means |
|---|---|---|
| `NEXT_PUBLIC_FEATURE_EMAIL` | on | No Monthly Email Management screen (`/admin/mailer` is a 404); the send, test-send, template, email-log and switch API routes answer 404; the cron never reads the switch and never sends. |
| `NEXT_PUBLIC_FEATURE_PDF` | on | No Download PDF button; `/api/generate-pdf` answers 404. |
| `NEXT_PUBLIC_FEATURE_MAP` | on | No Tree/Map switch; `/map` is a 404; `/api/family/map-visibility` answers 404; **nothing is geocoded**, so no member's places are sent to OpenStreetMap's Nominatim. The "hide" checkbox on a member then reads "Hide the street address from other members", which it still does. |
| `NEXT_PUBLIC_FEATURE_JEWISH_CALENDAR` | off | No after-sunset field or Hebrew date on the member form; no yahrzeit section in the email, whatever the template says; the PDF's memorial page is "In Memoriam"; the memorial defaults are a dove and no suffix instead of ✡️ and z"l. Stored fields (`deathAfterSunset`, a burial's `hebrewName`) are kept, never deleted. |
| `NEXT_PUBLIC_FEATURE_GOOGLE_AUTH` | on | No "Continue with Google" button. Turn Google on in Firebase Auth too when this is on. |
| `NEXT_PUBLIC_FEATURE_BIOGRAPHIES` | on | No Biography Generator screen (`/admin/biographies` is a 404; its API answers 404); the monthly cron does not regenerate biographies. |

The core never depends on a module: the tree, Family Tree Info, Directory
Users, Theme and the Data Tools (Missing Info, User-Family Linking, Audit
Logs) are always there.

The modules' npm packages stay installed whatever the flags say (`leaflet`
is loaded only when the map opens; `@hebcal/*` is bundled with the member
form). Splitting them out is possible later; it changes nothing a member
sees.

## Previews never email

Vercel builds a **preview** of every branch and every Dependabot pull
request, and a variable added in its settings goes to Production, Preview
and Development unless you untick two boxes. So a preview usually has your
production SMTP settings, `CRON_SECRET` and database. On a preview the code
therefore holds these, whatever the env says (`lib/vercel-preview.ts`):

- the email module is off, as if `NEXT_PUBLIC_FEATURE_EMAIL=off`: no Mailer
  screen, and the send, test-send, template, email-log and switch routes
  answer 404, so a preview can neither send nor change the monthly switch
  or the email wording;
- the cron route answers 404 before it reads anything (Vercel only calls
  crons on production; this covers a call made by hand);
- `sendEmail()` refuses before it connects.

Vercel tells the code it is a preview through `VERCEL_ENV` and
`NEXT_PUBLIC_VERCEL_ENV`, which it sets itself (Settings → Environment
Variables → "Automatically expose System Environment Variables", on by
default). Everything else on a preview is real: it reads and writes the
database its env points at, so an admin's edits on a preview are edits to
that data.

## Trying it on your computer

Only for a local try with made-up people ([deploy-your-own.md](deploy-your-own.md)), never on a deployment:

| Variable | What it does |
|---|---|
| `NEXT_PUBLIC_FIREBASE_EMULATORS` | `1` points the browser at Firebase's local emulators. Ignored in a production build and for any project id not starting with `demo-` |
| `FIRESTORE_EMULATOR_HOST`, `FIREBASE_AUTH_EMULATOR_HOST` | Where the server finds the emulators (`127.0.0.1:8080`, `127.0.0.1:9099`). Used only together with a `demo-` project id outside production |

## Secrets (never `NEXT_PUBLIC_`)

| Variable | What it is |
|---|---|
| `FIREBASE_ADMIN_PROJECT_ID` | The Firebase project |
| `FIREBASE_ADMIN_CLIENT_EMAIL`, `FIREBASE_ADMIN_PRIVATE_KEY` | Its service account's key; write the key's line breaks as `\n` |
| `GCP_WORKLOAD_PROVIDER`, `GCP_SERVICE_ACCOUNT` | On Vercel, instead of that key ([keyless.md](keyless.md)) |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM_EMAIL` | The mail server for the monthly email (port 587 unless set) |
| `SMTP_FROM_NAME`, `SMTP_REPLY_TO_EMAIL`, `SMTP_REPLY_TO_NAME` | Optional: the sender's name (default: the site name), and where replies go |
| `SES_ACCESS_KEY_ID`, `SES_SECRET_ACCESS_KEY` | Optional, with Amazon SES: a read-only key for the delivery check and the bounce report. It needs `ses:ListSuppressedDestinations`, `ses:GetEmailIdentity` and `ses:GetAccount`. Not `AWS_*` names: Vercel reserves those |
| `SES_ROLE_ARN` | On Vercel, a role instead of that key and the mail login ([keyless.md](keyless.md)) |
| `SES_REGION` | The SES region, when `SMTP_HOST` doesn't name it |
| `CRON_SECRET` | Required in production: a long random string (`openssl rand -base64 32`). The monthly job refuses every call without it |
| `KV_REST_API_URL`, `KV_REST_API_TOKEN` | Upstash Redis, for sessions and rate limits; Vercel's integration sets them. Required in production: without them sign-in answers 503 |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | The same pair, for a database made in Upstash |
| `RATE_LIMIT_PREFIX` | Optional: keeps several apps apart in one Redis (default: the app slug) |
| `NOMINATIM_USER_AGENT`, `NOMINATIM_EMAIL`, `NOMINATIM_BASE_URL` | Optional: how the map's geocoder introduces itself, and which server it asks |

The six public `NEXT_PUBLIC_FIREBASE_*` values come from the Firebase web app
([deploy-your-own.md](deploy-your-own.md#2-your-copy-and-your-site)).

## Checking a deployment's config

- `npm run test:unit`: `tests/unit/family-config.test.ts` covers how every
  variable is read; `tests/unit/screens.test.ts` covers which screens each
  module takes with it.
- `npm run build && npm run smoke`, with the deployment's `NEXT_PUBLIC_*`
  values in the environment: every screen of an enabled module answers 200
  with the deployment's own title, and every screen of a disabled one
  answers 404.
- CI's `FAMILY_NAME_DENYLIST` secret (comma-separated words) makes the
  config test fail when any of those words appears anywhere in the code, so
  a family's own names cannot creep back into the shared code. The words
  are kept in the secret, not in the repository.
