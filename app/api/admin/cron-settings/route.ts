import { NextRequest } from 'next/server';
import { getRequestDb } from '@/lib/tenant';
import { requireAdmin, requireAdminWithCsrf } from '@/lib/api-auth';
import { applyRateLimit } from '@/lib/upstash-rate-limit';
import { logAuditEvent, getRequestMetadata } from '@/lib/audit-log';

export const runtime = 'nodejs';

export interface CronSettings {
  enabled: boolean;
  dayOfMonth: number;
  updatedAt?: string;
  updatedBy?: string;
}

const DEFAULTS: CronSettings = { enabled: true, dayOfMonth: 28 };

export async function GET(request: NextRequest) {
  const { response: rl } = await applyRateLimit(request, 'standard');
  if (rl) return rl;

  const { response } = await requireAdmin(request);
  if (response) return response;

  try {
    const db = await getRequestDb();
    const doc = await db.collection('settings').doc('cron').get();
    const settings: CronSettings = doc.exists
      ? { ...DEFAULTS, ...(doc.data() as Partial<CronSettings>) }
      : DEFAULTS;
    return Response.json({ settings });
  } catch {
    return Response.json({ error: 'Failed to load cron settings' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const { response: rl } = await applyRateLimit(request, 'admin');
  if (rl) return rl;

  const { response, auth } = await requireAdminWithCsrf(request);
  if (response) return response;

  const { ipAddress, userAgent } = getRequestMetadata(request);

  try {
    const body = await request.json();
    const { enabled, dayOfMonth } = body;

    if (typeof enabled !== 'boolean') {
      return Response.json({ error: 'enabled must be a boolean' }, { status: 400 });
    }
    if (typeof dayOfMonth !== 'number' || !Number.isInteger(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 28) {
      return Response.json({ error: 'dayOfMonth must be an integer between 1 and 28' }, { status: 400 });
    }

    const settings: CronSettings = {
      enabled,
      dayOfMonth,
      updatedAt: new Date().toISOString(),
      updatedBy: auth.userId,
    };

    const db = await getRequestDb();
    await db.collection('settings').doc('cron').set(settings);

    await logAuditEvent('cron.update', auth.userId!, {
      userEmail: auth.email,
      targetId: 'cron',
      targetType: 'settings',
      ipAddress,
      userAgent,
      success: true,
      details: { enabled, dayOfMonth },
    });

    return Response.json({ settings });
  } catch {
    return Response.json({ error: 'Failed to save cron settings' }, { status: 500 });
  }
}
