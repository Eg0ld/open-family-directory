import { NextRequest } from 'next/server';
import { requireAdmin } from '@/lib/api-auth';
import { applyRateLimit } from '@/lib/upstash-rate-limit';
import { getRecentAuditLogs, getUserAuditLogs } from '@/lib/audit-log';
import { queryLimit } from '@/lib/query-limit';

export const runtime = 'nodejs';

// GET - Get audit logs (Admin only)
export async function GET(request: NextRequest) {
  // Apply rate limiting
  const { response: rateLimitResponse } = await applyRateLimit(request, 'standard');
  if (rateLimitResponse) return rateLimitResponse;

  const { response, auth } = await requireAdmin(request);
  if (response) return response;

  try {
    const { searchParams } = new URL(request.url);
    const userId = searchParams.get('userId');
    const limitParam = searchParams.get('limit');
    const limit = queryLimit(limitParam, 50, 100);

    let logs;
    if (userId) {
      logs = await getUserAuditLogs(userId, limit);
    } else {
      logs = await getRecentAuditLogs(limit);
    }

    return Response.json({ logs });
  } catch (error) {
    console.error('Error fetching audit logs:', error);
    return Response.json(
      { error: (error as Error).message || 'Failed to fetch audit logs' },
      { status: 500 }
    );
  }
}
