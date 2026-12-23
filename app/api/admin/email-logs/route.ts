import { NextRequest } from 'next/server';
import { adminDb } from '@/lib/firebase/admin';
import { requireAdmin, requireAdminWithCsrf } from '@/lib/api-auth';
import { applyRateLimit } from '@/lib/upstash-rate-limit';
import { auditAction } from '@/lib/audit-log';
import { featureOff } from '@/lib/feature-gate';
import { chunks, queryLimit } from '@/lib/query-limit';

export const runtime = 'nodejs';

export interface EmailLog {
  id: string;
  type: 'birthday' | 'test' | 'cron' | 'manual';
  subject: string;
  recipients: string[];
  recipientCount: number;
  sentBy: string;
  sentByEmail: string;
  sentAt: string;
  status: 'success' | 'partial' | 'failed';
  successCount: number;
  failedCount: number;
  errors?: string[];
  month?: number; // For birthday emails
}

// GET - Get email logs with pagination
export async function GET(request: NextRequest) {
  const off = featureOff('email');
  if (off) return off;

  // Apply rate limiting
  const { response: rateLimitResponse } = await applyRateLimit(request, 'standard');
  if (rateLimitResponse) return rateLimitResponse;

  const { response } = await requireAdmin(request);
  if (response) return response;

  try {
    const { searchParams } = new URL(request.url);
    const limit = queryLimit(searchParams.get('limit'), 50, 500);
    const type = searchParams.get('type'); // Filter by type

    let query = adminDb.collection('emailLogs')
      .orderBy('sentAt', 'desc')
      .limit(limit);

    if (type) {
      query = adminDb.collection('emailLogs')
        .where('type', '==', type)
        .orderBy('sentAt', 'desc')
        .limit(limit);
    }

    const snapshot = await query.get();
    const logs: EmailLog[] = snapshot.docs.map((doc: any) => ({
      id: doc.id,
      ...doc.data(),
    })) as EmailLog[];

    // Get summary stats
    const allLogsSnapshot = await adminDb.collection('emailLogs').get();
    const allLogs: EmailLog[] = allLogsSnapshot.docs.map((doc: any) => ({
      id: doc.id,
      ...doc.data(),
    })) as EmailLog[];

    const summary = {
      total: allLogs.length,
      byType: {
        birthday: allLogs.filter((l: EmailLog) => l.type === 'birthday').length,
        test: allLogs.filter((l: EmailLog) => l.type === 'test').length,
        cron: allLogs.filter((l: EmailLog) => l.type === 'cron').length,
        manual: allLogs.filter((l: EmailLog) => l.type === 'manual').length,
      },
      totalEmails: allLogs.reduce((sum: number, l: EmailLog) => sum + (l.recipientCount || 0), 0),
    };

    return Response.json({ logs, summary });
  } catch (error: any) {
    console.error('Error fetching email logs:', error);
    return Response.json(
      { error: error.message || 'Failed to fetch email logs' },
      { status: 500 }
    );
  }
}

// DELETE - Clear email logs (all or by type)
export async function DELETE(request: NextRequest) {
  const off = featureOff('email');
  if (off) return off;

  // Apply rate limiting
  const { response: rateLimitResponse } = await applyRateLimit(request, 'admin');
  if (rateLimitResponse) return rateLimitResponse;

  // Require admin authentication AND CSRF
  const { response, auth } = await requireAdminWithCsrf(request);
  if (response) return response;

  try {
    const { searchParams } = new URL(request.url);
    const type = searchParams.get('type'); // Optional: clear only specific type
    const logId = searchParams.get('id'); // Optional: delete single log

    // Delete single log
    if (logId) {
      await adminDb.collection('emailLogs').doc(logId).delete();
      await auditAction(request, { userId: auth.userId, email: auth.email }, 'email.logs_clear', {
        targetId: logId,
        targetType: 'emailLog',
        details: { deleted: 1 },
      });
      return Response.json({ success: true, deleted: 1 });
    }

    // Get logs to delete
    let query = adminDb.collection('emailLogs');
    if (type) {
      query = query.where('type', '==', type) as any;
    }

    const snapshot = await query.get();
    // A Firestore batch holds at most 500 writes.
    for (const group of chunks(snapshot.docs, 400)) {
      const batch = adminDb.batch();
      group.forEach((doc: any) => batch.delete(doc.ref));
      await batch.commit();
    }

    await auditAction(request, { userId: auth.userId, email: auth.email }, 'email.logs_clear', {
      targetType: 'emailLog',
      details: { deleted: snapshot.size, type: type || 'all' },
    });

    return Response.json({
      success: true,
      deleted: snapshot.size,
    });
  } catch (error: any) {
    console.error('Error deleting email logs:', error);
    return Response.json(
      { error: error.message || 'Failed to delete email logs' },
      { status: 500 }
    );
  }
}

// Helper function to log an email send (used by other APIs)
export async function logEmailSend(data: Omit<EmailLog, 'id' | 'sentAt'>) {
  const log = {
    ...data,
    sentAt: new Date().toISOString(),
  };

  await adminDb.collection('emailLogs').add(log);
  return log;
}
