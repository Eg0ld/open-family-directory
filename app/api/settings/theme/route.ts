import { NextRequest } from 'next/server';
import { adminDb } from '@/lib/firebase/admin';
import { verifyAuth, unauthorizedResponse } from '@/lib/api-auth';
import { applyRateLimit } from '@/lib/upstash-rate-limit';
import { familyConfig } from '@/family.config';

export const runtime = 'nodejs';

// GET - The colors the admin saved, for any whitelisted family member, or the
// deployment's own. Only the colors: the rest of settings/theme is the admin
// screen's (app/api/admin/theme-settings).
export async function GET(request: NextRequest) {
  const { response: rateLimitResponse } = await applyRateLimit(request, 'standard');
  if (rateLimitResponse) return rateLimitResponse;

  const auth = await verifyAuth(request);
  if (!auth.authenticated) return unauthorizedResponse(auth.error);

  const defaults = familyConfig.defaultTheme.colors;
  try {
    const doc = await adminDb.collection('settings').doc('theme').get();
    return Response.json({ colors: { ...defaults, ...(doc.exists ? doc.data()?.colors : null) } });
  } catch (error) {
    console.error('Error fetching the theme colors:', error instanceof Error ? error.name : typeof error);
    return Response.json({ error: 'The theme could not be read' }, { status: 500 });
  }
}
