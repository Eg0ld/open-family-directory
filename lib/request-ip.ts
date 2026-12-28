/**
 * The caller's IP address from headers a client cannot forge, in the rate
 * limiter's order (lib/upstash-rate-limit.ts): Vercel's own header, then the
 * proxy's x-real-ip, then the RIGHTMOST x-forwarded-for entry. The leftmost
 * x-forwarded-for entry is whatever the client sent, so it is never used.
 */
export function trustedClientIp(headers: Headers): string | null {
  const vercel = headers.get('x-vercel-forwarded-for');
  if (vercel) return vercel.split(',')[0].trim() || null;
  const real = headers.get('x-real-ip');
  if (real) return real.trim() || null;
  const parts = (headers.get('x-forwarded-for') ?? '').split(',').map((p) => p.trim()).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : null;
}
