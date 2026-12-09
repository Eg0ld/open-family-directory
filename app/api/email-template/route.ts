import { NextRequest } from 'next/server';
import { getRequestDb } from '@/lib/tenant';
import { requireAdmin, requireAdminWithCsrf } from '@/lib/api-auth';
import { applyRateLimit } from '@/lib/upstash-rate-limit';
import { familyConfig } from '@/family.config';

export const runtime = 'nodejs';

// GET - Get email template (Admin only)
export async function GET(request: NextRequest) {
  // Apply rate limiting
  const { response: rateLimitResponse } = await applyRateLimit(request, 'standard');
  if (rateLimitResponse) return rateLimitResponse;

  // Require admin authentication
  const { response, auth } = await requireAdmin(request);
  if (response) return response;

  try {
    const db = await getRequestDb();
    const templateDoc = await db.collection('settings').doc('emailTemplate').get();

    if (!templateDoc.exists) {
      // Return default template
      return Response.json({
        template: {
          subject: `🎂 {month} Birthday Reminders - ${familyConfig.familyName}`,
          headerTitle: '🎂 Birthday Reminders',
          headerSubtitle: '{month} Celebrations',
          bodyGreeting: 'Dear Family,',
          bodyText: 'Here are the upcoming birthdays for <strong>{month}</strong>. Please join us in celebrating these special family members!',
          footerText: `This is an automated message from ${familyConfig.siteName}.`,
          footerSubtext: "If you'd like to update your mailing preferences, please contact the family administrator.",
          colors: {
            primary: '#D77A69',
            secondary: '#DAA520',
            accent: '#BFA674',
            text: '#3C2B1F',
          },
        },
      });
    }

    return Response.json({ template: templateDoc.data() });
  } catch (error) {
    console.error('Error fetching email template:', error);
    return Response.json({ error: 'Failed to fetch template' }, { status: 500 });
  }
}

// POST - Update email template (Admin only)
export async function POST(request: NextRequest) {
  // Apply rate limiting
  const { response: rateLimitResponse } = await applyRateLimit(request, 'admin');
  if (rateLimitResponse) return rateLimitResponse;

  // Require admin authentication AND CSRF
  const { response, auth } = await requireAdminWithCsrf(request);
  if (response) return response;

  try {
    const db = await getRequestDb();
    const body = await request.json();
    const { template } = body;

    if (!template) {
      return Response.json({ error: 'Template is required' }, { status: 400 });
    }

    // Colors are interpolated into a CSS context in the outbound HTML email,
    // where escapeHtml does NOT neutralize `;`, `}` or `:` — so an admin-set
    // value could break out of the style context. Require strict hex colors.
    if (template.colors && typeof template.colors === 'object') {
      const HEX_RE = /^#[0-9a-fA-F]{3,8}$/;
      for (const [key, value] of Object.entries(template.colors)) {
        if (value !== undefined && value !== null && value !== '' && (typeof value !== 'string' || !HEX_RE.test(value))) {
          return Response.json(
            { error: `Invalid color value for "${key}": must be a hex color like #RRGGBB` },
            { status: 400 }
          );
        }
      }
    }

    await db.collection('settings').doc('emailTemplate').set({
      ...template,
      updatedAt: new Date().toISOString(),
    });

    return Response.json({ success: true });
  } catch (error) {
    console.error('Error updating email template:', error);
    return Response.json({ error: 'Failed to update template' }, { status: 500 });
  }
}
