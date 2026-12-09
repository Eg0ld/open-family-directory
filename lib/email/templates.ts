import type { BirthdayInfo } from '@/types';
import { familyConfig } from '@/family.config';

interface EmailTemplate {
  headerTitle: string;
  headerSubtitle: string;
  bodyGreeting: string;
  bodyText: string;
  footerText: string;
  colors: {
    primary: string;
    secondary: string;
    accent: string;
  };
}

// "In Loving Memory (1928–1986)" — birth/death years for a deceased member's
// birthday line. Falls back to the bare note if either year is unknown.
function memorialNote(member: { birthDate?: string; deathDate?: string }): string {
  const by = member.birthDate?.slice(0, 4);
  const dy = member.deathDate?.slice(0, 4);
  const years = by && dy ? ` (${by}–${dy})` : '';
  return `🕯️ In Loving Memory${years}`;
}

// Escape HTML special characters to prevent XSS
function escapeHtml(text: string): string {
  if (!text) return '';
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#x27;');
}

// Render body text: first HTML-escape everything (so no admin-supplied tag can
// survive), THEN re-enable a tiny allowlist — only <strong>…</strong>. Because
// escaping happens first, sequences like &lt;script&gt; can never be turned
// back into real tags; only the two explicit <strong> markers are restored.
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
  template?: EmailTemplate
): string {
  // Use default values if template not provided
  const t = template || {
    headerTitle: '🎂 Birthday Reminders',
    headerSubtitle: '{month} Celebrations',
    bodyGreeting: 'Dear Family,',
    bodyText: 'Here are the upcoming birthdays for <strong>{month}</strong>. Please join us in celebrating these special family members!',
    footerText: `This is an automated message from ${familyConfig.siteName}.`,
    colors: {
      primary: '#D77A69',
      secondary: '#DAA520',
      accent: '#BFA674',
    },
  };
  const birthdayList = birthdays
    .map(
      ({ member, age, day }) => {
        const firstName = escapeHtml(member.firstName);
        const middleName = member.middleName ? escapeHtml(member.middleName) : '';
        const lastName = escapeHtml(member.lastName);
        const displayName = middleName ? `${firstName} ${middleName} ${lastName}` : `${firstName} ${lastName}`;
        const photoUrl = sanitizeUrl(member.photoUrl || '');
        const firstInitial = firstName[0] || '?';

        return `
      <tr>
        <td style="padding: 15px; border-bottom: 1px solid ${escapeHtml(t.colors.accent)};">
          <div style="display: flex; align-items: center; gap: 15px;">
            ${
              photoUrl
                ? `<img src="${photoUrl}" alt="${firstName}" style="width: 60px; height: 60px; border-radius: 50%; object-fit: cover;" />`
                : `<div style="width: 60px; height: 60px; border-radius: 50%; background: linear-gradient(135deg, ${escapeHtml(t.colors.primary)}, ${escapeHtml(t.colors.secondary)}); display: flex; align-items: center; justify-content: center; color: white; font-size: 24px; font-weight: bold;">${firstInitial}</div>`
            }
            <div>
              <h3 style="margin: 0; color: #3C2B1F; font-family: 'Playfair Display', serif; font-size: 18px;">
                ${displayName}
              </h3>
              <p style="margin: 5px 0 0 0; color: #8B7355; font-size: 14px;">
                ${escapeHtml(month)} ${day}${getOrdinalSuffix(day)} • ${member.deathDate ? memorialNote(member) : `Turning ${age} years old`}
              </p>
            </div>
          </div>
        </td>
      </tr>
    `;
      }
    )
    .join('');

  return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Birthday Reminders - ${month}</title>
  <link href="https://fonts.googleapis.com/css2?family=Playfair+Display:wght@400;600;700&family=Crimson+Text:wght@400;600&display=swap" rel="stylesheet">
</head>
<body style="margin: 0; padding: 0; background: linear-gradient(135deg, #FFF8E7 0%, #FFE5D4 100%); font-family: 'Crimson Text', serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="max-width: 600px; margin: 40px auto; background: white; border-radius: 16px; overflow: hidden; box-shadow: 0 10px 30px rgba(60, 43, 31, 0.15);">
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
        <p style="margin: 0 0 20px 0; color: #3C2B1F; font-size: 16px; line-height: 1.6;">
          ${escapeHtml(t.bodyGreeting)}
        </p>
        <p style="margin: 0 0 30px 0; color: #3C2B1F; font-size: 16px; line-height: 1.6;">
          ${renderBodyText(t.bodyText).replace('{month}', escapeHtml(month))}
        </p>

        <!-- Birthday List -->
        <table width="100%" cellpadding="0" cellspacing="0" style="border: 1px solid ${escapeHtml(t.colors.accent)}; border-radius: 8px; overflow: hidden;">
          ${birthdayList}
        </table>

        <p style="margin: 30px 0 0 0; color: #3C2B1F; font-size: 16px; line-height: 1.6;">
          Warm regards,<br>
          <strong>The ${escapeHtml(familyConfig.familyName)}</strong>
        </p>
      </td>
    </tr>

    <!-- Footer -->
    <tr>
      <td style="background: #FFF8E7; padding: 20px 30px; text-align: center; border-top: 1px solid ${escapeHtml(t.colors.accent)};">
        <p style="margin: 0; color: #8B7355; font-size: 14px;">
          ${escapeHtml(t.footerText)}
        </p>
        <p style="margin: 10px 0 0 0; color: #8B7355; font-size: 12px;">
          If you'd like to update your mailing preferences, please contact the family administrator.
        </p>
      </td>
    </tr>
  </table>
</body>
</html>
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
export function createBirthdayEmailText(birthdays: BirthdayInfo[], month: string): string {
  // Plain text doesn't need HTML escaping, but we sanitize to remove any potential control characters
  const sanitizeText = (text: string): string => text ? text.replace(/[\x00-\x1F\x7F]/g, '') : '';

  const birthdayList = birthdays
    .map(({ member, age, day }) => {
      const name = member.middleName
        ? `${sanitizeText(member.firstName)} ${sanitizeText(member.middleName)} ${sanitizeText(member.lastName)}`
        : `${sanitizeText(member.firstName)} ${sanitizeText(member.lastName)}`;
      return `- ${name} (${sanitizeText(month)} ${day}, ${member.deathDate ? memorialNote(member).replace('🕯️ ', '') : `turning ${age}`})`;
    })
    .join('\n');

  const safeMonth = sanitizeText(month);

  return `
Birthday Reminders - ${safeMonth}

Dear Family,

Here are the upcoming birthdays for ${safeMonth}:

${birthdayList}

Please join us in celebrating these special family members!

Warm regards,
The ${familyConfig.familyName}

---
This is an automated message from ${familyConfig.siteName}.
  `.trim();
}
