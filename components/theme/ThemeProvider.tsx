'use client';

import { useEffect, useState, useCallback } from 'react';
import type { ThemeSettings } from '@/types';
import { useAuth } from '@/components/auth/AuthContext';
import { familyConfig } from '@/family.config';
import { authFetch } from '@/lib/api-client';

/** What a screen takes from the theme. The site's name is the deployment's, and each screen has its own title. */
type ThemeColors = Pick<ThemeSettings, 'colors'>;

const DEFAULT_THEME: ThemeColors = { colors: { ...familyConfig.defaultTheme.colors } };

function applyTheme(themeSettings: ThemeColors) {
  if (typeof window === 'undefined') return;

  const root = document.documentElement;

  // Apply colors as CSS custom properties
  if (themeSettings?.colors) {
    if (themeSettings.colors.primary) root.style.setProperty('--color-primary', themeSettings.colors.primary);
    if (themeSettings.colors.secondary) root.style.setProperty('--color-secondary', themeSettings.colors.secondary);
    if (themeSettings.colors.accent) root.style.setProperty('--color-accent', themeSettings.colors.accent);
    if (themeSettings.colors.text) root.style.setProperty('--color-text', themeSettings.colors.text);
    if (themeSettings.colors.background) root.style.setProperty('--theme-background', themeSettings.colors.background);
  }
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setTheme] = useState<ThemeColors>(DEFAULT_THEME);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    async function loadTheme() {
      try {
        if (typeof window !== 'undefined') {
          const cached = localStorage.getItem('theme-settings');
          if (cached) {
            const parsedTheme = JSON.parse(cached);
            if (parsedTheme) {
              applyTheme(parsedTheme);
              setTheme(parsedTheme);
            }
          }
        }
      } catch (e) {
        // Ignore localStorage/parsing errors
        console.warn('Failed to load cached theme:', e);
      }
      setLoaded(true);
    }

    loadTheme();
  }, []);

  useEffect(() => {
    if (loaded && theme) {
      applyTheme(theme);
    }
  }, [theme, loaded]);

  return <>{children}</>;
}

/**
 * Brings the admin's saved colors to a signed-in member, and keeps them in the
 * browser so the next visit opens in them. Inside AuthProvider: the colors are
 * for members, like everything else here.
 */
export function SavedTheme() {
  const { userData } = useAuth();
  const { updateTheme } = useThemeUpdate();
  const signedInAs = userData?.id;

  useEffect(() => {
    if (!signedInAs) return;
    let current = true;
    authFetch('/api/settings/theme')
      .then((response) => (response.ok ? response.json() : null))
      .then((answer: ThemeColors | null) => {
        if (current && answer?.colors) updateTheme(answer);
      })
      // Colors only: the page stays as it is.
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [signedInAs, updateTheme]);

  return null;
}

// Hook to update theme settings (called from admin panel)
export function useThemeUpdate() {
  const updateTheme = useCallback((newTheme: ThemeColors) => {
    if (typeof window === 'undefined' || !newTheme) return;

    try {
      // Save to localStorage for instant apply on next load
      localStorage.setItem('theme-settings', JSON.stringify({ colors: newTheme.colors }));

      // Apply immediately
      applyTheme(newTheme);
    } catch (e) {
      console.warn('Failed to save theme:', e);
    }
  }, []);

  return { updateTheme };
}
