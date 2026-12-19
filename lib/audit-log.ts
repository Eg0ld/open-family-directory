/**
 * Audit logging for admin actions
 * Tracks who did what and when for security and compliance
 */

import { adminDb } from './firebase/admin';
import type { QueryDocumentSnapshot, DocumentData } from 'firebase-admin/firestore';
import { safeDetails } from './audit-details';

export type AuditAction =
  | 'user.create'
  | 'user.update'
  | 'user.delete'
  | 'user.bulk_import'
  | 'user.role_change'
  | 'user.mailing_change'
  | 'user.sessions_revoked'
  // users/{id}.authUid changed by an admin (lib/auth/account-link.ts)
  | 'user.unlink_account'
  | 'user.relink_account'
  | 'member.create'
  | 'member.update'
  | 'member.delete'
  | 'member.bulk_update'
  | 'member.merge'
  | 'theme.update'
  | 'theme.reset'
  | 'auth.login'
  | 'auth.logout'
  | 'auth.failed_login'
  | 'data.export'
  | 'data.pdf'
  | 'data.import'
  | 'data.repair'
  | 'email.send'
  | 'email.test'
  | 'email.template_update'
  | 'email.logs_clear'
  // settings/monthlyMailer switched on or off (lib/email/mailerSwitch.ts)
  | 'email.mailer_switch'
  | 'biography.generate'
  | 'relationship.fix';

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

    await adminDb.collection('audit_logs').add(cleanEntry);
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
  // The platform's own header first: the left end of x-forwarded-for is
  // whatever the client sent (same order as the rate limiter).
  const forwarded = request.headers.get('x-forwarded-for');
  const ipAddress =
    request.headers.get('x-vercel-forwarded-for')?.split(',')[0].trim() ||
    forwarded?.split(',')[0].trim() ||
    request.headers.get('x-real-ip') ||
    'unknown';

  const userAgent = request.headers.get('user-agent') || 'unknown';

  return { ipAddress, userAgent };
}

/**
 * Record an action taken through an API route: who (uid and email), from
 * where, what, and on which record. `details` goes through safeDetails; see
 * lib/audit-details.ts for what belongs in it (ids, field names, counts) and
 * what does not (the personal data itself, secrets).
 *
 * Awaited by callers so the record is written before the function is
 * frozen, but it never throws and never fails the action.
 */
export async function auditAction(
  request: Request,
  actor: { userId?: string; email?: string },
  action: AuditAction,
  options: {
    targetId?: string;
    targetType?: string;
    details?: Record<string, unknown>;
    success?: boolean;
    errorMessage?: string;
  } = {}
): Promise<void> {
  await logAuditEvent(action, actor.userId || 'unknown', {
    userEmail: actor.email,
    targetId: options.targetId,
    targetType: options.targetType,
    details: options.details ? safeDetails(options.details) : undefined,
    success: options.success,
    errorMessage: options.errorMessage ? String(safeDetails({ m: options.errorMessage }).m) : undefined,
    ...getRequestMetadata(request),
  });
}

/**
 * Get recent audit logs (for admin dashboard)
 */
export async function getRecentAuditLogs(limit = 50): Promise<AuditLogEntry[]> {
  try {
    const snapshot = await adminDb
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
    const snapshot = await adminDb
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
    const snapshot = await adminDb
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
