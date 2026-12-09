'use client';

import { useEffect, useState, useCallback } from 'react';
import type { ThemeSettings } from '@/types';
import { familyConfig } from '@/family.config';

const DEFAULT_THEME: ThemeSettings = {
  siteName: familyConfig.siteName,
  colors: { ...familyConfig.defaultTheme.colors },
  fonts: { ...familyConfig.defaultTheme.fonts },
};

function applyTheme(themeSettings: ThemeSettings) {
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

  // Update document title with site name
  if (themeSettings?.siteName) {
    document.title = themeSettings.siteName;
  }
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setTheme] = useState<ThemeSettings>(DEFAULT_THEME);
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

// Hook to update theme settings (called from admin panel)
export function useThemeUpdate() {
  const updateTheme = useCallback((newTheme: ThemeSettings) => {
    if (typeof window === 'undefined' || !newTheme) return;

    try {
      // Save to localStorage for instant apply on next load
      localStorage.setItem('theme-settings', JSON.stringify(newTheme));

      // Apply immediately
      applyTheme(newTheme);
    } catch (e) {
      console.warn('Failed to save theme:', e);
    }
  }, []);

  return { updateTheme };
}
