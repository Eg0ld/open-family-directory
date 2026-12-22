import { NextRequest } from 'next/server';
import { adminDb } from '@/lib/firebase/admin';
import { requireAdmin, requireAdminWithCsrf } from '@/lib/api-auth';
import { applyRateLimit } from '@/lib/upstash-rate-limit';
import { auditAction } from '@/lib/audit-log';
import { changedFieldNames } from '@/lib/audit-details';
import { parseEmailTemplate, resolveEmailTemplate } from '@/lib/email/templateSettings';
import { featureOff } from '@/lib/feature-gate';

export const runtime = 'nodejs';

// GET - Get email template (Admin only)
export async function GET(request: NextRequest) {
  const off = featureOff('email');
  if (off) return off;

  // Apply rate limiting
  const { response: rateLimitResponse } = await applyRateLimit(request, 'standard');
  if (rateLimitResponse) return rateLimitResponse;

  // Require admin authentication
  const { response, auth } = await requireAdmin(request);
  if (response) return response;

  try {
    const templateDoc = await adminDb.collection('settings').doc('emailTemplate').get();

    // What the sends would use: the stored template with any missing or
    // invalid field replaced by its default (the default when none is stored).
    return Response.json({ template: resolveEmailTemplate(templateDoc.exists ? templateDoc.data() : undefined) });
  } catch (error) {
    console.error('Error fetching email template:', error);
    return Response.json({ error: 'Failed to fetch template' }, { status: 500 });
  }
}

// POST - Update email template (Admin only)
export async function POST(request: NextRequest) {
  const off = featureOff('email');
  if (off) return off;

  // Apply rate limiting
  const { response: rateLimitResponse } = await applyRateLimit(request, 'admin');
  if (rateLimitResponse) return rateLimitResponse;

  // Require admin authentication AND CSRF
  const { response, auth } = await requireAdminWithCsrf(request);
  if (response) return response;

  try {
    const body = await request.json();

    if (!body?.template) {
      return Response.json({ error: 'Template is required' }, { status: 400 });
    }

    // Known fields only, each checked; colours exactly #rrggbb.
    const parsed = parseEmailTemplate(body.template);
    if (!parsed.ok) {
      return Response.json(
        { error: `The template was not saved: ${parsed.errors.join('; ')}`, errors: parsed.errors },
        { status: 400 }
      );
    }
    const template = parsed.template;

    await adminDb.collection('settings').doc('emailTemplate').set({
      ...template,
      updatedAt: new Date().toISOString(),
    });

    await auditAction(request, { userId: auth.userId, email: auth.email }, 'email.template_update', {
      targetId: 'emailTemplate',
      targetType: 'settings',
      details: { fields: changedFieldNames(template) },
    });

    return Response.json({ success: true });
  } catch (error) {
    console.error('Error updating email template:', error);
    return Response.json({ error: 'Failed to update template' }, { status: 500 });
  }
}
