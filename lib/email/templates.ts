import type { BirthdayInfo, YahrzeitInfo } from '@/types';
import { defaultEmailFooter, familySignature, isEnabled, memorialDefaults } from '../../family.config.ts';

export interface EmailTemplate {
  headerTitle: string;
  headerSubtitle: string;
  bodyGreeting: string;
  bodyText: string;
  footerText: string;
  // When false (the default), the per-person avatar badges (photo or
  // initial circle) are hidden. We start with them off until the site is
  // live and real photos exist; an admin can toggle them on later.
  showBadges?: boolean;
  // When true, a separate "In Loving Memory" yahrzeit section is appended
  // below the birthdays. Off by default — the family prefers deceased
  // members listed on their birthdays with an In Loving Memory note.
  showYahrzeits?: boolean;
  // Memorial styling — configurable so any family/tradition can adapt it:
  // icon shown in the "Remembering This Month" heading, optional icon before
  // each remembered name, and an honorific suffix after the name
  // (Jewish convention: z"l — zichrono/ah livracha, "of blessed memory").
  memorialHeaderIcon?: string;
  memorialRowIcon?: string;
  memorialSuffix?: string;
  // Optional line under the "Remembering This Month" heading. Off by
  // default: unset or empty shows the heading alone.
  memorialSubtitle?: string;
  colors: {
    primary: string;
    secondary: string;
    accent: string;
  };
}

// "In Loving Memory (1928–1986)" — birth/death years for a deceased member's
// birthday line. Falls back gracefully if either date is missing.
function memorialNote(member: { birthDate?: string; deathDate?: string }): string {
  const by = member.birthDate?.slice(0, 4);
  const dy = member.deathDate?.slice(0, 4);
  const years = by && dy ? ` (${by}–${dy})` : '';
  return `In Loving Memory${years}`;
}

// Escape HTML special characters to prevent XSS
export function escapeHtml(text: string): string {
  if (!text) return '';
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#x27;');
}

// Render body text: first HTML-escape everything (so no admin-supplied tag can
// survive), THEN re-enable a tiny allowlist: only <strong>...</strong>. Because
// escaping happens first, sequences like &lt;script&gt; can never be turned
// back into real tags. The regexes are global so EVERY <strong> pair is
// restored, not just the first.
function renderBodyText(text: string): string {
  return escapeHtml(text)
    .replace(/&lt;strong&gt;/g, '<strong>')
    .replace(/&lt;\/strong&gt;/g, '</strong>');
}

// Validate and sanitize URL (only allow http/https protocols)
function sanitizeUrl(url: string): string {
  if (!url) return '';
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return escapeHtml(url);
    }
    return '';
  } catch {
    return '';
  }
}

// Birthday email template
export function createBirthdayEmailHTML(
  birthdays: BirthdayInfo[],
  month: string,
  template?: EmailTemplate,
  yahrzeits: YahrzeitInfo[] = []
): string {
  // Use default values if template not provided
  const t = template || {
    headerTitle: '🎂 Birthday Reminders',
    headerSubtitle: '{month} Celebrations',
    bodyGreeting: 'Dear Family,',
    bodyText: 'Here are the upcoming birthdays for <strong>{month}</strong>. Please join us in remembering and celebrating these special family members!',
    footerText: defaultEmailFooter(),
    showBadges: false,
    colors: {
      primary: '#D77A69',
      secondary: '#DAA520',
      accent: '#BFA674',
    },
  };
  // Badges are opt-in: only render the avatar column when explicitly enabled.
  const showBadges = t.showBadges === true;
  // Memorial style: undefined -> the deployment's defaults (family.config.ts
  // memorialDefaults); empty string -> "none".
  const memorialDefault = memorialDefaults();
  const memorialHeaderIcon = (t.memorialHeaderIcon ?? memorialDefault.headerIcon).trim();
  const memorialRowIcon = (t.memorialRowIcon ?? memorialDefault.rowIcon).trim();
  const memorialSuffix = (t.memorialSuffix ?? memorialDefault.suffix).trim();
  const memorialSubtitle = (t.memorialSubtitle ?? '').trim();
  const renderRow = ({ member, age, day }: BirthdayInfo, memorial = false): string => {
        const firstName = escapeHtml(member.firstName);
        const middleName = member.middleName ? escapeHtml(member.middleName) : '';
        const lastName = escapeHtml(member.lastName);
        const displayName = middleName ? `${firstName} ${middleName} ${lastName}` : `${firstName} ${lastName}`;
        const photoUrl = sanitizeUrl(member.photoUrl || '');
        const firstInitial = firstName[0] || '?';

        const badge = !showBadges
          ? ''
          : photoUrl
            ? `<img src="${photoUrl}" alt="${firstName}" style="width: 60px; height: 60px; border-radius: 50%; object-fit: cover;" />`
            : `<div style="width: 60px; height: 60px; border-radius: 50%; background: linear-gradient(135deg, ${escapeHtml(t.colors.primary)}, ${escapeHtml(t.colors.secondary)}); display: flex; align-items: center; justify-content: center; color: white; font-size: 24px; font-weight: bold;">${firstInitial}</div>`;

        return `
      <tr>
        <td style="padding: 15px; border-bottom: 1px solid ${escapeHtml(t.colors.accent)};">
          <div style="display: flex; align-items: center; gap: 15px;">
            ${badge}
            <div>
              <h3 class="mail-text" style="margin: 0; color: #3C2B1F; font-family: 'Playfair Display', serif; font-size: 18px;">
                ${memorial && memorialRowIcon ? `${escapeHtml(memorialRowIcon)} ` : ''}${displayName}${memorial && memorialSuffix ? ` <span class="mail-muted" style="font-weight: 400; font-size: 15px; color: #8B7355;">${escapeHtml(memorialSuffix)}</span>` : ''}
              </h3>
              <p class="mail-muted" style="margin: 5px 0 0 0; color: #8B7355; font-size: 14px;">
                ${escapeHtml(month)} ${day}${getOrdinalSuffix(day)} • ${memorial ? memorialNote(member) : `Turning ${age} ${age === 1 ? 'year' : 'years'} old`}
              </p>
            </div>
          </div>
        </td>
      </tr>
    `;
  };

  // Living members are celebrated; deceased members are remembered in their
  // own block below so the "please join us in celebrating" line only applies
  // to the birthdays list.
  const living = birthdays.filter((b) => !b.member.deathDate);
  const remembered = birthdays.filter((b) => !!b.member.deathDate);
  const birthdayList = living.length > 0
    ? living.map((b) => renderRow(b)).join('')
    : `<tr><td style="padding: 15px; color: #8B7355; font-size: 14px;">No birthdays this month.</td></tr>`;
  const rememberedList = remembered.map((b) => renderRow(b, true)).join('');

  // The page's gradient is on a wrapper, never on <body>. Thunderbird's dark
  // message mode lightens all text, then strips each element's light
  // backgrounds. It takes <body>'s background colour off first, and with none
  // left it overlooks a gradient there, so the text was near-white on cream.
  // It may also skip the dark rules below, so the email must read well
  // without them.
  return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="color-scheme" content="light dark">
  <meta name="supported-color-schemes" content="light dark">
  <style>
    :root { color-scheme: light dark; supported-color-schemes: light dark; }
    @media (prefers-color-scheme: dark) {
      .mail-page { background-color: #171311 !important; background-image: none !important; }
      .mail-card { background-color: #241E1A !important; box-shadow: none !important; }
      .mail-foot { background-color: #1D1815 !important; }
      .mail-text { color: #F4EBE1 !important; }
      .mail-muted { color: #C9B8A3 !important; }
      .mail-note { background-color: #3A3117 !important; border-color: #6B5A26 !important; color: #F5E8B8 !important; }
      .mail-check { background-color: #2A2A2A !important; border-color: #4A4A4A !important; color: #E2E2E2 !important; }
    }
  </style>
  <title>Birthday Reminders - ${month}</title>
  <link href="https://fonts.googleapis.com/css2?family=Playfair+Display:wght@400;600;700&family=Crimson+Text:wght@400;600&display=swap" rel="stylesheet">
</head>
<body class="mail-page" bgcolor="#FFF8E7" style="margin: 0; padding: 0; background-color: #FFF8E7; font-family: 'Crimson Text', serif;">
  <div class="mail-page" style="padding: 40px 0; background-color: #FFF8E7; background-image: linear-gradient(135deg, #FFF8E7 0%, #FFE5D4 100%);">
  <table class="mail-card" bgcolor="#FFFFFF" width="100%" cellpadding="0" cellspacing="0" style="max-width: 600px; margin: 0 auto; background-color: #FFFFFF; border-radius: 16px; overflow: hidden; box-shadow: 0 10px 30px rgba(60, 43, 31, 0.15);">
    <!-- Header -->
    <tr>
      <td style="background: linear-gradient(135deg, ${escapeHtml(t.colors.primary)} 0%, ${escapeHtml(t.colors.secondary)} 100%); padding: 40px 30px; text-align: center;">
        <h1 style="margin: 0; color: white; font-family: 'Playfair Display', serif; font-size: 32px; font-weight: 700; letter-spacing: 1px;">
          ${escapeHtml(t.headerTitle)}
        </h1>
        <p style="margin: 10px 0 0 0; color: rgba(255, 255, 255, 0.95); font-size: 18px;">
          ${escapeHtml(t.headerSubtitle).replace('{month}', escapeHtml(month))}
        </p>
      </td>
    </tr>

    <!-- Content -->
    <tr>
      <td style="padding: 30px;">
        <p class="mail-text" style="margin: 0 0 20px 0; color: #3C2B1F; font-size: 16px; line-height: 1.6;">
          ${escapeHtml(t.bodyGreeting)}
        </p>
        <p class="mail-text" style="margin: 0 0 30px 0; color: #3C2B1F; font-size: 16px; line-height: 1.6;">
          ${renderBodyText(t.bodyText).replace('{month}', escapeHtml(month))}
        </p>

        <!-- Birthday List -->
        <table width="100%" cellpadding="0" cellspacing="0" style="border: 1px solid ${escapeHtml(t.colors.accent)}; border-radius: 8px; overflow: hidden;">
          ${birthdayList}
        </table>

        ${remembered.length === 0 ? '' : `
        <!-- Remembering This Month -->
        <h2 class="mail-text" style="margin: 30px 0 ${memorialSubtitle ? '10px' : '15px'} 0; color: #3C2B1F; font-family: 'Playfair Display', serif; font-size: 22px;">
          ${memorialHeaderIcon ? `${escapeHtml(memorialHeaderIcon)} ` : ''}Remembering This Month
        </h2>${memorialSubtitle ? `
        <p class="mail-muted" style="margin: 0 0 15px 0; color: #8B7355; font-size: 14px; line-height: 1.6;">
          ${escapeHtml(memorialSubtitle)}
        </p>` : ''}
        <table width="100%" cellpadding="0" cellspacing="0" style="border: 1px solid ${escapeHtml(t.colors.accent)}; border-radius: 8px; overflow: hidden;">
          ${rememberedList}
        </table>`}

        ${isEnabled('jewishCalendar') && t.showYahrzeits === true ? createYahrzeitSectionHTML(yahrzeits, month, t) : ''}

        <p class="mail-text" style="margin: 30px 0 0 0; color: #3C2B1F; font-size: 16px; line-height: 1.6;">
          Warm regards,<br>
          <strong>${escapeHtml(familySignature())}</strong>
        </p>
      </td>
    </tr>

    <!-- Footer -->
    <tr>
      <td class="mail-foot" bgcolor="#FFF8E7" style="background-color: #FFF8E7; padding: 20px 30px; text-align: center; border-top: 1px solid ${escapeHtml(t.colors.accent)};">
        <p class="mail-muted" style="margin: 0; color: #8B7355; font-size: 14px;">
          ${escapeHtml(t.footerText)}
        </p>
        <p class="mail-muted" style="margin: 10px 0 0 0; color: #8B7355; font-size: 12px;">
          If you'd like to update your mailing preferences, please contact the family administrator.
        </p>
      </td>
    </tr>
  </table>
  </div>
</body>
</html>
  `;
}

// Yahrzeit (Hebrew memorial anniversary) section, rendered below the birthdays
function createYahrzeitSectionHTML(
  yahrzeits: YahrzeitInfo[],
  month: string,
  t: { colors: { primary: string; secondary: string; accent: string } }
): string {
  if (yahrzeits.length === 0) return '';

  const rows = yahrzeits
    .map(({ member, day, hebrewDate, years }) => {
      const firstName = escapeHtml(member.firstName);
      const middleName = member.middleName ? escapeHtml(member.middleName) : '';
      const lastName = escapeHtml(member.lastName);
      const displayName = middleName ? `${firstName} ${middleName} ${lastName}` : `${firstName} ${lastName}`;
      return `
      <tr>
        <td style="padding: 15px; border-bottom: 1px solid ${escapeHtml(t.colors.accent)};">
          <h3 class="mail-text" style="margin: 0; color: #3C2B1F; font-family: 'Playfair Display', serif; font-size: 18px;">
            🕯️ ${displayName}
          </h3>
          <p class="mail-muted" style="margin: 5px 0 0 0; color: #8B7355; font-size: 14px;">
            ${escapeHtml(month)} ${day}${getOrdinalSuffix(day)} • ${escapeHtml(hebrewDate)} • ${years}${getOrdinalSuffix(years)} yahrzeit
          </p>
        </td>
      </tr>
    `;
    })
    .join('');

  return `
        <h2 class="mail-text" style="margin: 30px 0 10px 0; color: #3C2B1F; font-family: 'Playfair Display', serif; font-size: 22px;">
          In Loving Memory
        </h2>
        <p class="mail-muted" style="margin: 0 0 15px 0; color: #8B7355; font-size: 14px; line-height: 1.6;">
          Yahrzeits observed this month — the Hebrew anniversary of the passing of our loved ones, of blessed memory.
        </p>
        <table width="100%" cellpadding="0" cellspacing="0" style="border: 1px solid ${escapeHtml(t.colors.accent)}; border-radius: 8px; overflow: hidden;">
          ${rows}
        </table>
  `;
}

// Helper function for ordinal suffixes (1st, 2nd, 3rd, etc.)
function getOrdinalSuffix(day: number): string {
  if (day > 3 && day < 21) return 'th';
  switch (day % 10) {
    case 1:
      return 'st';
    case 2:
      return 'nd';
    case 3:
      return 'rd';
    default:
      return 'th';
  }
}

// Plain text version for email clients that don't support HTML
export function createBirthdayEmailText(
  birthdays: BirthdayInfo[],
  month: string,
  yahrzeits: YahrzeitInfo[] = [],
  template?: EmailTemplate
): string {
  const memorialSuffix = (template?.memorialSuffix ?? memorialDefaults().suffix).trim();
  const memorialSubtitle = (template?.memorialSubtitle ?? '').trim();
  // Plain text doesn't need HTML escaping, but we sanitize to remove any potential control characters
  const sanitizeText = (text: string): string => text ? text.replace(/[\x00-\x1F\x7F]/g, '') : '';

  const fullName = (member: BirthdayInfo['member']) =>
    member.middleName
      ? `${sanitizeText(member.firstName)} ${sanitizeText(member.middleName)} ${sanitizeText(member.lastName)}`
      : `${sanitizeText(member.firstName)} ${sanitizeText(member.lastName)}`;

  const safeMonth = sanitizeText(month);

  const living = birthdays.filter((b) => !b.member.deathDate);
  const remembered = birthdays.filter((b) => !!b.member.deathDate);

  const birthdayList = living.length > 0
    ? living.map(({ member, age, day }) => `- ${fullName(member)} (${safeMonth} ${day}, turning ${age})`).join('\n')
    : '- No birthdays this month.';

  const rememberedSection = remembered.length === 0 ? '' : `

Remembering This Month${memorialSubtitle ? `\n${sanitizeText(memorialSubtitle)}` : ''}

${remembered
    .map(({ member, day }) => `- ${fullName(member)}${memorialSuffix ? ` ${memorialSuffix}` : ''} (${safeMonth} ${day}, ${memorialNote(member)})`)
    .join('\n')}`;

  const yahrzeitSection = !isEnabled('jewishCalendar') || yahrzeits.length === 0 ? '' : `

In Loving Memory - yahrzeits observed this month:

${yahrzeits
    .map(({ member, day, hebrewDate, years }) =>
      `- ${fullName(member)} (${safeMonth} ${day}, ${sanitizeText(hebrewDate)}, ${years}${getOrdinalSuffix(years)} yahrzeit)`)
    .join('\n')}`;

  return `
Birthday Reminders - ${safeMonth}

Dear Family,

Here are the upcoming birthdays for ${safeMonth}:

${birthdayList}

Please join us in celebrating these special family members!
${rememberedSection}${yahrzeitSection}

Warm regards,
${sanitizeText(familySignature())}

---
${sanitizeText(defaultEmailFooter())}
  `.trim();
}
