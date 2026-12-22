import { NextRequest } from 'next/server';
import { adminDb } from '@/lib/firebase/admin';
import { requireAdmin, requireAdminWithCsrf } from '@/lib/api-auth';
import { applyRateLimit } from '@/lib/upstash-rate-limit';
import { logAuditEvent, getRequestMetadata } from '@/lib/audit-log';
import { MAILER_SWITCH_COLLECTION, MAILER_SWITCH_DOC, readMailerSwitch } from '@/lib/email/mailerSwitch';
import { featureOff } from '@/lib/feature-gate';

// GET - Is the automatic monthly email on? (Admin only)
export async function GET(request: NextRequest) {
  const off = featureOff('email');
  if (off) return off;

  const { response: rateLimitResponse } = await applyRateLimit(request, 'standard');
  if (rateLimitResponse) return rateLimitResponse;

  const { response } = await requireAdmin(request);
  if (response) return response;

  return Response.json(await readMailerSwitch(adminDb));
}

// POST - Switch the automatic monthly email on or off (Admin only, CSRF)
export async function POST(request: NextRequest) {
  const off = featureOff('email');
  if (off) return off;

  const { response: rateLimitResponse } = await applyRateLimit(request, 'admin');
  if (rateLimitResponse) return rateLimitResponse;

  const { response, auth } = await requireAdminWithCsrf(request);
  if (response) return response;

  const { ipAddress, userAgent } = getRequestMetadata(request);

  let enabled: unknown;
  try {
    ({ enabled } = await request.json());
  } catch {
    return Response.json({ error: 'Send { "enabled": true } or { "enabled": false }' }, { status: 400 });
  }
  if (typeof enabled !== 'boolean') {
    return Response.json({ error: 'Send { "enabled": true } or { "enabled": false }' }, { status: 400 });
  }

  try {
    const record = { enabled, updatedAt: new Date().toISOString(), updatedBy: auth.email ?? auth.userId ?? null };
    await adminDb.collection(MAILER_SWITCH_COLLECTION).doc(MAILER_SWITCH_DOC).set(record);
    await logAuditEvent('email.mailer_switch', auth.userId!, {
      userEmail: auth.email,
      targetId: MAILER_SWITCH_DOC,
      targetType: 'settings',
      ipAddress,
      userAgent,
      success: true,
      details: { enabled },
    });
    return Response.json(record);
  } catch (error) {
    console.error('Error saving the monthly email switch:', error);
    return Response.json({ error: 'Failed to save the switch' }, { status: 500 });
  }
}
