/**
 * Rules that keep the directory from losing its last admin. An admin is a
 * users record with role 'admin' (lib/api-auth.ts), so demoting or deleting
 * the last one, or yourself, would lock the admin pages until someone edits
 * Firestore by hand.
 */
export const ROLES = ['admin', 'user'] as const;
export type Role = (typeof ROLES)[number];

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value);
}

/** Why this role change is refused, or null when it may go ahead. */
export function roleChangeRefusal(opts: {
  currentRole: unknown;
  newRole: unknown;
  isSelf: boolean;
  adminCount: number;
}): string | null {
  if (opts.newRole === undefined) return null;
  if (!isRole(opts.newRole)) return 'Role must be admin or user';
  if (opts.currentRole !== 'admin' || opts.newRole === 'admin') return null;
  if (opts.isSelf) return 'You cannot remove your own admin role. Ask another admin.';
  if (opts.adminCount <= 1) return 'This is the only admin. Make someone else an admin first.';
  return null;
}

/** Why deleting this user is refused, or null when it may go ahead. */
export function deleteRefusal(opts: { role: unknown; isSelf: boolean; adminCount: number }): string | null {
  if (opts.isSelf) return 'You cannot delete your own account here. Ask another admin.';
  if (opts.role === 'admin' && opts.adminCount <= 1) return 'This is the only admin. Make someone else an admin first.';
  return null;
}
