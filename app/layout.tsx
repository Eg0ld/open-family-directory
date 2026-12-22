import type { Metadata } from 'next';
import { connection } from 'next/server';
import { Playfair_Display, Crimson_Text, Source_Sans_3 } from 'next/font/google';
import './globals.css';
import { AuthProvider } from '@/components/auth/AuthContext';
import { FamilyProvider } from '@/components/family/FamilyContext';
import { SavedTheme, ThemeProvider } from '@/components/theme/ThemeProvider';
import { familyConfig } from '@/family.config';

const playfair = Playfair_Display({
  subsets: ['latin'],
  variable: '--font-playfair',
  display: 'swap',
});

const crimson = Crimson_Text({
  weight: ['400', '600', '700'],
  subsets: ['latin'],
  variable: '--font-crimson',
  display: 'swap',
});

const sourceSans = Source_Sans_3({
  subsets: ['latin'],
  variable: '--font-source',
  display: 'swap',
});

export const metadata: Metadata = {
  // A screen with its own title (app/(directory)/**/page.tsx) shows it first.
  title: { default: familyConfig.siteName, template: `%s · ${familyConfig.siteName}` },
  description: familyConfig.description,
};

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Render per request, never at build time. The Content-Security-Policy
  // carries a fresh nonce for every request (proxy.ts, lib/csp.ts), and
  // Next.js can only stamp it on the page's scripts while rendering that
  // request. A prerendered page would have scripts with no nonce, and the
  // policy would block all of them: a blank page.
  await connection();

  return (
    <html lang="en" className={`${playfair.variable} ${crimson.variable} ${sourceSans.variable}`}>
      <body>
        <ThemeProvider>
          <AuthProvider>
            <SavedTheme />
            <FamilyProvider>{children}</FamilyProvider>
          </AuthProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
