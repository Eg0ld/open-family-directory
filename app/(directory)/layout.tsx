import AppShell from '@/components/ui/AppShell';

// Every screen of the directory (lib/screens.ts lists them). AppShell shows
// the sign-in form at any of these addresses until the person is signed in,
// then the directory frame with the screen inside it. The frame stays
// mounted while the person moves between screens.
export default function DirectoryLayout({ children }: { children: React.ReactNode }) {
  return <AppShell>{children}</AppShell>;
}
