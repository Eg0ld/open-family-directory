/**
 * Admin notes about a whitelist member ("Any additional notes..." in User
 * Management) live in their own server-only collection, userNotes/{userId},
 * not on the `users` record.
 *
 * The `users` record is the one document a member's browser may read
 * (firestore.rules: get of their own record, for AuthContext), and a get
 * returns every field. So a note an admin wrote about someone was readable by
 * that someone. firestore.rules gives the browser no access to userNotes; the
 * admin routes read and write it with the Admin SDK.
 *
 * Records written before this change may still carry `notes`.
 * scripts/move-user-notes.ts moves them; until it runs, the admin view falls
 * back to that legacy field, and any admin edit of the notes moves them.
 *
 * Pure, so tests/unit can run it.
 */

export const USER_NOTES_COLLECTION = 'userNotes';

/** The notes text stored in a userNotes document, or undefined. */
export function notesText(data: unknown): string | undefined {
  const notes = (data as { notes?: unknown } | null | undefined)?.notes;
  return typeof notes === 'string' ? notes : undefined;
}

/**
 * Each record with its admin notes: the userNotes document when there is
 * one, else a legacy `notes` field still on the record.
 */
export function withNotes<T extends { id: string; notes?: unknown }>(users: T[], notesById: Map<string, string>): T[] {
  return users.map((user) => {
    if (notesById.has(user.id)) return { ...user, notes: notesById.get(user.id) };
    return user;
  });
}

/** A record to write, without its notes, and the notes to write beside it. */
export function splitNotes<T extends Record<string, unknown>>(record: T): { record: Omit<T, 'notes'>; notes?: string } {
  const { notes, ...rest } = record;
  const text = typeof notes === 'string' && notes.trim() ? notes : undefined;
  return { record: rest, notes: text };
}

export interface NotesMove {
  id: string;
  /** Write the legacy notes to userNotes (false when a userNotes doc already exists: it wins). */
  copy: boolean;
}

/**
 * What scripts/move-user-notes.ts does: every record still carrying a
 * `notes` field has it removed, after copying it to userNotes unless a
 * userNotes document for that record already exists (written by an admin
 * edit since, so newer).
 */
export function planNotesMove(
  records: Array<{ id: string; data: Record<string, unknown> }>,
  existingNoteIds: Set<string>
): NotesMove[] {
  return records
    .filter(({ data }) => data.notes !== undefined)
    .map(({ id, data }) => ({
      id,
      copy: !existingNoteIds.has(id) && typeof data.notes === 'string' && data.notes.trim() !== '',
    }));
}
