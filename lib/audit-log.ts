/**
 * Audit logging for admin actions
 * Tracks who did what and when for security and compliance
 */

import { getRequestDb } from './tenant';
import type { QueryDocumentSnapshot, DocumentData } from 'firebase-admin/firestore';

export type AuditAction =
  | 'user.create'
  | 'user.update'
  | 'user.delete'
  | 'user.bulk_import'
  | 'member.create'
  | 'member.update'
  | 'member.delete'
  | 'member.bulk_update'
  | 'theme.update'
  | 'theme.reset'
  | 'auth.login'
  | 'auth.logout'
  | 'auth.failed_login'
  | 'data.export'
  | 'data.import'
  | 'biography.generate'
  | 'relationship.fix'
  | 'cron.update';

export interface AuditLogEntry {
  id?: string;
  action: AuditAction;
  userId: string;
  userEmail?: string;
  targetId?: string;
  targetType?: string;
  details?: Record<string, unknown>;
  ipAddress?: string;
  userAgent?: string;
  timestamp: string;
  success: boolean;
  errorMessage?: string;
}

/**
 * Log an admin action to the audit log
 */
export async function logAuditEvent(
  action: AuditAction,
  userId: string,
  options: {
    userEmail?: string;
    targetId?: string;
    targetType?: string;
    details?: Record<string, unknown>;
    ipAddress?: string;
    userAgent?: string;
    success?: boolean;
    errorMessage?: string;
  } = {}
): Promise<void> {
  try {
    const entry: Omit<AuditLogEntry, 'id'> = {
      action,
      userId,
      userEmail: options.userEmail,
      targetId: options.targetId,
      targetType: options.targetType,
      details: options.details,
      ipAddress: options.ipAddress,
      userAgent: options.userAgent,
      timestamp: new Date().toISOString(),
      success: options.success ?? true,
      errorMessage: options.errorMessage,
    };

    // Remove undefined values
    const cleanEntry = Object.fromEntries(
      Object.entries(entry).filter(([, v]) => v !== undefined)
    );

    const db = await getRequestDb();
    await db.collection('audit_logs').add(cleanEntry);
  } catch (error) {
    // Don't fail the main operation if audit logging fails
    console.error('Failed to write audit log:', error);
  }
}

/**
 * Helper to extract request metadata for audit logging
 */
export function getRequestMetadata(request: Request): {
  ipAddress: string;
  userAgent: string;
} {
  const forwarded = request.headers.get('x-forwarded-for');
  const ipAddress =
    forwarded?.split(',')[0].trim() ||
    request.headers.get('x-real-ip') ||
    'unknown';

  const userAgent = request.headers.get('user-agent') || 'unknown';

  return { ipAddress, userAgent };
}

/**
 * Get recent audit logs (for admin dashboard)
 */
export async function getRecentAuditLogs(limit = 50): Promise<AuditLogEntry[]> {
  try {
    const db = await getRequestDb();
    const snapshot = await db
      .collection('audit_logs')
      .orderBy('timestamp', 'desc')
      .limit(limit)
      .get();

    return snapshot.docs.map((doc: QueryDocumentSnapshot<DocumentData>) => ({
      id: doc.id,
      ...doc.data(),
    })) as AuditLogEntry[];
  } catch (error) {
    console.error('Failed to fetch audit logs:', error);
    return [];
  }
}

/**
 * Get audit logs for a specific user
 */
export async function getUserAuditLogs(
  userId: string,
  limit = 50
): Promise<AuditLogEntry[]> {
  try {
    const db = await getRequestDb();
    const snapshot = await db
      .collection('audit_logs')
      .where('userId', '==', userId)
      .orderBy('timestamp', 'desc')
      .limit(limit)
      .get();

    return snapshot.docs.map((doc: QueryDocumentSnapshot<DocumentData>) => ({
      id: doc.id,
      ...doc.data(),
    })) as AuditLogEntry[];
  } catch (error) {
    console.error('Failed to fetch user audit logs:', error);
    return [];
  }
}

/**
 * Get audit logs for a specific target (e.g., a family member)
 */
export async function getTargetAuditLogs(
  targetId: string,
  targetType: string,
  limit = 50
): Promise<AuditLogEntry[]> {
  try {
    const db = await getRequestDb();
    const snapshot = await db
      .collection('audit_logs')
      .where('targetId', '==', targetId)
      .where('targetType', '==', targetType)
      .orderBy('timestamp', 'desc')
      .limit(limit)
      .get();

    return snapshot.docs.map((doc: QueryDocumentSnapshot<DocumentData>) => ({
      id: doc.id,
      ...doc.data(),
    })) as AuditLogEntry[];
  } catch (error) {
    console.error('Failed to fetch target audit logs:', error);
    return [];
  }
}
