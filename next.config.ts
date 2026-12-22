import type { NextConfig } from 'next';

// Headers for every response, static files included. The
// Content-Security-Policy is NOT here: it needs a per-request nonce, so
// proxy.ts sets it (from lib/csp.ts, the one place it is written), along
// with no-store for pages and /api.
const securityHeaders = [
  {
    key: 'X-Frame-Options',
    value: 'DENY',
  },
  {
    key: 'X-Content-Type-Options',
    value: 'nosniff',
  },
  {
    key: 'Permissions-Policy',
    value: 'camera=(), microphone=(), geolocation=()',
  },
  {
    key: 'Referrer-Policy',
    value: 'strict-origin-when-cross-origin',
  },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  images: {
    // Nothing uses next/image (photos are plain <img>), so the optimizer is
    // off and /_next/image answers 404. It used to allow *.googleapis.com,
    // which includes storage.googleapis.com/<anyone's bucket>: an open proxy
    // that spent this project's image quota on any public object.
    unoptimized: true,
  },
  env: {
    NEXT_PUBLIC_FIREBASE_API_KEY: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
    NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
    NEXT_PUBLIC_FIREBASE_PROJECT_ID: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
    NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET,
    NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
    NEXT_PUBLIC_FIREBASE_APP_ID: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
  },
  // /admin and /admin/tools open their first tab. Here rather than as
  // redirect() in a page, because the pages render inside the sign-in gate
  // (app/(directory)/layout.tsx): signed out, a page's redirect() never ran
  // and the address stayed /admin. Must match lib/screens.ts SECTION_REDIRECTS
  // (tests/unit/screens.test.ts checks).
  async redirects() {
    return [
      { source: '/admin', destination: '/admin/family', permanent: false },
      { source: '/admin/tools', destination: '/admin/tools/missing-info', permanent: false },
    ];
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: securityHeaders,
      },
      {
        // Belt and braces with proxy.ts: nothing under /api is ever stored.
        source: '/api/:path*',
        headers: [{ key: 'Cache-Control', value: 'no-store, no-cache, must-revalidate, proxy-revalidate' }],
      },
    ];
  },
};

export default nextConfig;
