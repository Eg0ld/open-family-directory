/**
 * The on/off switch for the automatic monthly email (the cron, lib/email/schedule.ts).
 *
 * It lives in Firestore at settings/monthlyMailer and is flipped from the
 * admin's Monthly Email Management tab. The email goes out only when an admin
 * has switched it ON: a missing record, a record without `enabled: true`, or a
 * read that fails all count as OFF, so a fresh install or an outage never sends
 * by surprise. The manual "Send" buttons in the tab are an admin's explicit
 * action and are not affected.
 */
export const MAILER_SWITCH_COLLECTION = 'settings';
export const MAILER_SWITCH_DOC = 'monthlyMailer';

export interface MailerSwitch {
  enabled: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
}

/** Reads a stored record; anything but `enabled: true` is off. */
export function parseMailerSwitch(data: unknown): MailerSwitch {
  const d = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
  return {
    enabled: d.enabled === true,
    updatedAt: typeof d.updatedAt === 'string' ? d.updatedAt : null,
    updatedBy: typeof d.updatedBy === 'string' ? d.updatedBy : null,
  };
}

/** The minimal Firestore surface this needs, so tests can pass a fake. */
export interface SwitchStore {
  collection(name: string): {
    doc(id: string): { get(): Promise<{ exists: boolean; data(): unknown }> };
  };
}

/** The current switch. A failed read is OFF, never an error that lets mail through. */
export async function readMailerSwitch(db: SwitchStore): Promise<MailerSwitch> {
  try {
    const snap = await db.collection(MAILER_SWITCH_COLLECTION).doc(MAILER_SWITCH_DOC).get();
    return parseMailerSwitch(snap.exists ? snap.data() : undefined);
  } catch (error) {
    console.error('Monthly email switch could not be read; treating it as off:', error instanceof Error ? error.name : typeof error);
    return { enabled: false, updatedAt: null, updatedBy: null };
  }
}
