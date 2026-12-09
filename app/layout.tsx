import type { Metadata } from 'next';
import { Playfair_Display, Crimson_Text, Source_Sans_3 } from 'next/font/google';
import './globals.css';
import { AuthProvider } from '@/components/auth/AuthContext';
import { FamilyProvider } from '@/components/family/FamilyContext';
import { ThemeProvider } from '@/components/theme/ThemeProvider';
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
  title: familyConfig.siteName,
  description: familyConfig.description,
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className={`${playfair.variable} ${crimson.variable} ${sourceSans.variable}`}>
      <body>
        <ThemeProvider>
          <AuthProvider>
            <FamilyProvider>{children}</FamilyProvider>
          </AuthProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
