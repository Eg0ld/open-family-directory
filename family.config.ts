/**
 * Open Family Directory: the one deployment config.
 *
 * Everything that makes a directory one family's lives here or in the places
 * this file points to. Generic code reads `familyConfig` and the helpers
 * below; it never names a family, a domain or a person.
 *
 * Three layers, in order of precedence at runtime:
 *   1. Firestore `settings/*` (admin edits in the app: theme, email template,
 *      the monthly switch, the root member). These win where they exist.
 *   2. This file, filled from NEXT_PUBLIC_* environment variables, so one
 *      build of the code serves any family: a deployment is the code plus
 *      its env (Vercel project settings) plus its Firestore.
 *   3. The defaults written below, for a fresh install.
 * Secrets (Firebase admin, SMTP, CRON_SECRET, Upstash) are env only and are
 * never read here.
 *
 * Every NEXT_PUBLIC_* read below is a literal `process.env.NAME`, never a
 * computed name: Next.js inlines only literal reads into the browser bundle.
 * The values are fixed at BUILD time, so changing one needs a redeploy.
 *
 * Plain TypeScript with no imports, so tests/unit can load it directly.
 *
 * NOTE: `fonts` here only set the CSS font-family used by the theme. The
 * webfonts are loaded at build time in `app/layout.tsx` via next/font.
 */

/** Optional modules. Off means the UI, the screens and the API routes are gone. */
export type FeatureKey =
  | 'email' // monthly birthday email: the Mailer screen, the cron, test sends
  | 'pdf' // the printable directory (PDF export)
  | 'map' // the family map (/map), its pins and geocoding on save
  | 'jewishCalendar' // yahrzeits, Hebrew dates, the after-sunset field
  | 'googleAuth' // the "Sign in with Google" button
  | 'biographies'; // the Biography Generator screen and the cron's bio refresh

export type FeatureFlags = Record<FeatureKey, boolean>;

export interface FamilyConfig {
  /** Display name: page titles, the header, the sign-in screen, emails, the PDF. */
  siteName: string;
  /** The family as an email signs it, e.g. "Smith Family" -> "The Smith Family". */
  familyName: string;
  /** Short description used in page metadata. */
  description: string;
  /** Who an unauthorized person should contact. Empty means "an administrator". */
  supportContact: string;
  /**
   * Short lowercase id for this deployment: browser storage keys, the
   * session-expired event, the rate-limit key prefix and the geocoder's
   * User-Agent. Changing it on a live deployment resets everyone's session
   * timers once and starts fresh rate-limit counters.
   */
  appSlug: string;
  /** The public address of the deployment, e.g. https://family.example.org ('' if unset). */
  siteUrl: string;
  /** Default theme; overridden at runtime by the `settings/theme` Firestore doc. */
  defaultTheme: {
    colors: {
      primary: string;
      secondary: string;
      accent: string;
      text: string;
      background: string;
    };
    fonts: {
      display: string;
      body: string;
    };
  };
  /** The day of the month (1-31) the monthly email goes out, at 1 PM Eastern; a shorter month sends on its last day. */
  emailSendDay: number;
  /** Optional modules; see FeatureKey. */
  features: FeatureFlags;
  /** Wording for members who have passed away; see memorialWording. */
  memorial: MemorialWording;
  /**
   * Family member id to use as the root of the tree, when the admin has not
   * picked one in the app (settings/theme.rootMemberId wins). Optional:
   * without either, the tree picks the head of the largest line
   * (lib/family-root.ts).
   */
  rootMemberId?: string;
}

/** What a fresh install gets when an env variable is unset. */
export const DEFAULT_FEATURES: Readonly<FeatureFlags> = {
  email: true,
  pdf: true,
  map: true,
  jewishCalendar: false,
  googleAuth: true,
  biographies: true,
};

/** The NEXT_PUBLIC_* names this file reads. Documented in .env.example and docs/deployment-config.md. */
export interface FamilyConfigEnv {
  NEXT_PUBLIC_SITE_NAME?: string;
  NEXT_PUBLIC_FAMILY_NAME?: string;
  NEXT_PUBLIC_SITE_DESCRIPTION?: string;
  NEXT_PUBLIC_SUPPORT_CONTACT?: string;
  NEXT_PUBLIC_APP_SLUG?: string;
  NEXT_PUBLIC_SITE_URL?: string;
  NEXT_PUBLIC_ROOT_MEMBER_ID?: string;
  NEXT_PUBLIC_EMAIL_SEND_DAY?: string;
  NEXT_PUBLIC_FEATURE_EMAIL?: string;
  NEXT_PUBLIC_FEATURE_PDF?: string;
  NEXT_PUBLIC_FEATURE_MAP?: string;
  NEXT_PUBLIC_FEATURE_JEWISH_CALENDAR?: string;
  NEXT_PUBLIC_FEATURE_GOOGLE_AUTH?: string;
  NEXT_PUBLIC_FEATURE_BIOGRAPHIES?: string;
  /** Set by Vercel itself, never by hand: 'production', 'preview' or 'development'. */
  NEXT_PUBLIC_VERCEL_ENV?: string;
}

/** "on"/"true"/"1"/"yes" and "off"/"false"/"0"/"no" (any case); anything else keeps the default. */
export function parseFlag(value: string | undefined, fallback: boolean): boolean {
  if (typeof value !== 'string') return fallback;
  const v = value.trim().toLowerCase();
  if (v === 'on' || v === 'true' || v === '1' || v === 'yes') return true;
  if (v === 'off' || v === 'false' || v === '0' || v === 'no') return false;
  return fallback;
}

function text(value: string | undefined, fallback: string): string {
  const v = typeof value === 'string' ? value.trim() : '';
  return v || fallback;
}

/** Lowercase letters, digits and hyphens, 1-32 long; anything else falls back to 'ofd'. */
export function normalizeSlug(value: string | undefined): string {
  const v = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return /^[a-z0-9][a-z0-9-]{0,31}$/.test(v) ? v : 'ofd';
}

/** An http(s) origin without a trailing slash, or ''. */
export function normalizeSiteUrl(value: string | undefined): string {
  const v = typeof value === 'string' ? value.trim() : '';
  if (!/^https?:\/\/[^\s/]+$/i.test(v.replace(/\/+$/, ''))) return '';
  return v.replace(/\/+$/, '');
}

/** A day of the month, 1-31; anything else falls back to the 28th, which every month has. */
export function normalizeSendDay(value: string | undefined): number {
  const v = typeof value === 'string' ? value.trim() : '';
  const day = /^\d{1,2}$/.test(v) ? Number(v) : 0;
  return day >= 1 && day <= 31 ? day : 28;
}

export interface MemorialWording {
  /** Short marker before a deceased member's name in the PDF, e.g. `z"l`. Empty for none. */
  marker: string;
  /** Line shown with a deceased member in the tree. `{pronoun}` becomes "his", "her" or "their". */
  line: string;
  /** What the marker means, printed as the PDF's legend. */
  legend: string;
  /** The PDF's memorial page in its table of contents. */
  pageTitle: string;
  /** The heading on that page. */
  sectionTitle: string;
}

/**
 * Memorial wording follows the Jewish calendar module: with it on, the
 * traditional z"l ("of blessed memory") and yahrzeit wording; otherwise
 * neutral words.
 */
export function memorialWording(jewishCalendar: boolean): MemorialWording {
  return jewishCalendar
    ? {
        marker: 'z"l',
        line: 'May {pronoun} memory be a blessing',
        legend: 'Of Blessed Memory (Zichrono/ah Livracha)',
        pageTitle: 'Yahrzeit Memorial',
        sectionTitle: 'YAHRZEIT (Anniversary In Memory Of)',
      }
    : {
        marker: '',
        line: 'In loving memory',
        legend: 'In loving memory',
        pageTitle: 'In Memoriam',
        sectionTitle: 'IN MEMORIAM',
      };
}

/**
 * Pure: builds the config from an env-like record. `familyConfig` below is this applied to the real env.
 *
 * On a Vercel PREVIEW deployment the email module is off, whatever
 * NEXT_PUBLIC_FEATURE_EMAIL says. Vercel builds a preview of every branch and
 * every Dependabot pull request, and a variable added in its settings goes to
 * Production, Preview and Development unless two boxes are unticked, so a
 * preview usually holds production's SMTP settings and database. With the
 * module off the Mailer screen is a 404 and its routes answer 404, so a
 * preview can neither send nor change the monthly switch or the email
 * wording. See also lib/vercel-preview.ts (the cron and sendEmail).
 */
export function buildFamilyConfig(env: FamilyConfigEnv): FamilyConfig {
  const rootMemberId = text(env.NEXT_PUBLIC_ROOT_MEMBER_ID, '');
  const preview = env.NEXT_PUBLIC_VERCEL_ENV === 'preview';
  const features: FeatureFlags = {
    email: preview ? false : parseFlag(env.NEXT_PUBLIC_FEATURE_EMAIL, DEFAULT_FEATURES.email),
    pdf: parseFlag(env.NEXT_PUBLIC_FEATURE_PDF, DEFAULT_FEATURES.pdf),
    map: parseFlag(env.NEXT_PUBLIC_FEATURE_MAP, DEFAULT_FEATURES.map),
    jewishCalendar: parseFlag(env.NEXT_PUBLIC_FEATURE_JEWISH_CALENDAR, DEFAULT_FEATURES.jewishCalendar),
    googleAuth: parseFlag(env.NEXT_PUBLIC_FEATURE_GOOGLE_AUTH, DEFAULT_FEATURES.googleAuth),
    biographies: parseFlag(env.NEXT_PUBLIC_FEATURE_BIOGRAPHIES, DEFAULT_FEATURES.biographies),
  };
  return {
    siteName: text(env.NEXT_PUBLIC_SITE_NAME, 'Family Directory'),
    familyName: text(env.NEXT_PUBLIC_FAMILY_NAME, 'Family'),
    description: text(env.NEXT_PUBLIC_SITE_DESCRIPTION, 'A private family directory and family tree'),
    supportContact: text(env.NEXT_PUBLIC_SUPPORT_CONTACT, ''),
    appSlug: normalizeSlug(env.NEXT_PUBLIC_APP_SLUG),
    siteUrl: normalizeSiteUrl(env.NEXT_PUBLIC_SITE_URL),
    defaultTheme: {
      colors: {
        primary: '#D77A69',
        secondary: '#DAA520',
        accent: '#BFA674',
        text: '#3C2B1F',
        background: '#FDF8F5',
      },
      fonts: {
        display: 'Playfair Display',
        body: 'Crimson Text',
      },
    },
    emailSendDay: normalizeSendDay(env.NEXT_PUBLIC_EMAIL_SEND_DAY),
    features,
    memorial: memorialWording(features.jewishCalendar),
    ...(rootMemberId ? { rootMemberId } : {}),
  };
}

export const familyConfig: FamilyConfig = buildFamilyConfig({
  NEXT_PUBLIC_SITE_NAME: process.env.NEXT_PUBLIC_SITE_NAME,
  NEXT_PUBLIC_FAMILY_NAME: process.env.NEXT_PUBLIC_FAMILY_NAME,
  NEXT_PUBLIC_SITE_DESCRIPTION: process.env.NEXT_PUBLIC_SITE_DESCRIPTION,
  NEXT_PUBLIC_SUPPORT_CONTACT: process.env.NEXT_PUBLIC_SUPPORT_CONTACT,
  NEXT_PUBLIC_APP_SLUG: process.env.NEXT_PUBLIC_APP_SLUG,
  NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL,
  NEXT_PUBLIC_ROOT_MEMBER_ID: process.env.NEXT_PUBLIC_ROOT_MEMBER_ID,
  NEXT_PUBLIC_EMAIL_SEND_DAY: process.env.NEXT_PUBLIC_EMAIL_SEND_DAY,
  NEXT_PUBLIC_FEATURE_EMAIL: process.env.NEXT_PUBLIC_FEATURE_EMAIL,
  NEXT_PUBLIC_FEATURE_PDF: process.env.NEXT_PUBLIC_FEATURE_PDF,
  NEXT_PUBLIC_FEATURE_MAP: process.env.NEXT_PUBLIC_FEATURE_MAP,
  NEXT_PUBLIC_FEATURE_JEWISH_CALENDAR: process.env.NEXT_PUBLIC_FEATURE_JEWISH_CALENDAR,
  NEXT_PUBLIC_FEATURE_GOOGLE_AUTH: process.env.NEXT_PUBLIC_FEATURE_GOOGLE_AUTH,
  NEXT_PUBLIC_FEATURE_BIOGRAPHIES: process.env.NEXT_PUBLIC_FEATURE_BIOGRAPHIES,
  NEXT_PUBLIC_VERCEL_ENV: process.env.NEXT_PUBLIC_VERCEL_ENV,
});

/** Shorthand for `familyConfig.features[key]`. */
export function isEnabled(key: FeatureKey, config: FamilyConfig = familyConfig): boolean {
  return config.features[key] === true;
}

// ── Wording derived from the config ─────────────────────────────────────
// Each is the default only: an admin's saved email template
// (settings/emailTemplate) or theme (settings/theme) wins where it exists.

/** The email signature line: "The Smith Family". */
export function familySignature(config: FamilyConfig = familyConfig): string {
  return `The ${config.familyName}`;
}

/** The default subject of the monthly email; {month} is filled in when sending. */
export function defaultEmailSubject(config: FamilyConfig = familyConfig): string {
  return `🎂 {month} Birthday Reminders - ${config.familyName}`;
}

/** The default footer line of the monthly email. */
export function defaultEmailFooter(config: FamilyConfig = familyConfig): string {
  return `This is an automated message from the ${config.siteName}.`;
}

/**
 * How the monthly email marks a member who has passed, when the admin has
 * not chosen (settings/emailTemplate's memorial fields win). With the Jewish
 * calendar on: a Star of David over "Remembering This Month" and z"l
 * ("of blessed memory") after each name. Otherwise a dove and no suffix.
 */
export function memorialDefaults(config: FamilyConfig = familyConfig): {
  headerIcon: string;
  rowIcon: string;
  suffix: string;
} {
  return config.features.jewishCalendar
    ? { headerIcon: '✡️', rowIcon: '', suffix: 'z"l' }
    : { headerIcon: '🕊️', rowIcon: '', suffix: '' };
}

/** The sender name when SMTP_FROM_NAME is unset. */
export function defaultFromName(config: FamilyConfig = familyConfig): string {
  return config.siteName;
}

/** Shown to an email address that is not on the list. Names no member or admin address unless configured. */
export function notAuthorizedMessage(config: FamilyConfig = familyConfig): string {
  const who = config.supportContact || 'an administrator';
  return `This email is not authorized to access the ${config.siteName}. Please contact ${who}.`;
}

/** A browser storage key or event name scoped to this deployment: "<slug>.<name>" or "<slug>:<name>". */
export function scopedKey(name: string, separator: '.' | ':' = '.', config: FamilyConfig = familyConfig): string {
  return `${config.appSlug}${separator}${name}`;
}

/** The PDF's file name stem: the site name reduced to [A-Za-z0-9_-]. */
export function pdfFileStem(siteName: string): string {
  const stem = siteName.replace(/\s+/g, '_').replace(/[^A-Za-z0-9_-]/g, '');
  return stem || 'Family_Directory';
}

/** The identifying User-Agent the map's geocoder (Nominatim) requires. NOMINATIM_USER_AGENT overrides it. */
export function geocoderUserAgent(config: FamilyConfig = familyConfig): string {
  const where = config.siteUrl ? `; ${config.siteUrl}` : '';
  return `${config.appSlug}-directory/1.0 (private family directory${where})`;
}

export default familyConfig;
