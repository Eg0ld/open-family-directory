/**
 * API routes of an optional module answer 404 when the module is off for
 * this deployment (family.config.ts `features`), as if the route did not
 * exist. Call it first in the handler, before rate limiting or auth, so a
 * switched-off module costs nothing and tells a caller nothing.
 *
 *   const off = featureOff('pdf');
 *   if (off) return off;
 */
import { isEnabled, type FeatureKey } from '../family.config.ts';

export function featureOff(key: FeatureKey): Response | null {
  if (isEnabled(key)) return null;
  return Response.json({ error: 'Not found' }, { status: 404, headers: { 'Cache-Control': 'no-store' } });
}
