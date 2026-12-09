'use client';

import { useState, useEffect } from 'react';
import { authFetch } from '@/lib/api-client';
import { useThemeUpdate } from '@/components/theme/ThemeProvider';
import { useFamily } from '@/components/family/FamilyContext';
import type { ThemeSettings as ThemeSettingsType } from '@/types';
import { familyConfig } from '@/family.config';

const DEFAULT_THEME: ThemeSettingsType = {
  siteName: familyConfig.siteName,
  colors: { ...familyConfig.defaultTheme.colors },
  fonts: { ...familyConfig.defaultTheme.fonts },
};

export default function ThemeSettings() {
  const [theme, setTheme] = useState<ThemeSettingsType>(DEFAULT_THEME);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const { updateTheme } = useThemeUpdate();
  const { members } = useFamily();

  // Get potential root members (those who could be founders - sorted by name)
  const potentialRoots = members
    .filter(m => m.gender === 'male' || !m.spouseId) // Primary people or unmarried
    .sort((a, b) => `${a.lastName} ${a.firstName}`.localeCompare(`${b.lastName} ${b.firstName}`));

  useEffect(() => {
    loadTheme();
  }, []);

  async function loadTheme() {
    try {
      setLoading(true);
      const response = await authFetch('/api/admin/theme-settings');
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Failed to load theme');
      if (data.theme) {
        setTheme(data.theme);
      }
    } catch (error) {
      console.error('Error loading theme:', error);
      showMessage('error', error instanceof Error ? error.message : 'Failed to load theme');
    } finally {
      setLoading(false);
    }
  }

  async function handleSave() {
    setSaving(true);
    try {
      const response = await authFetch('/api/admin/theme-settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ theme }),
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || 'Failed to save theme');
      }

      // Apply theme immediately to the page
      updateTheme(theme);

      showMessage('success', 'Theme settings saved and applied!');
    } catch (error: any) {
      showMessage('error', error.message);
    } finally {
      setSaving(false);
    }
  }

  async function handleReset() {
    if (!confirm('Are you sure you want to reset to default theme? This cannot be undone.')) {
      return;
    }

    setSaving(true);
    try {
      const response = await authFetch('/api/admin/theme-settings', {
        method: 'DELETE',
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || 'Failed to reset theme');
      }

      const data = await response.json();
      setTheme(data.theme);

      // Apply default theme immediately
      updateTheme(data.theme);

      showMessage('success', 'Theme reset to default and applied!');
    } catch (error: any) {
      showMessage('error', error.message);
    } finally {
      setSaving(false);
    }
  }

  async function syncToEmailTemplate() {
    setSyncing(true);
    try {
      // First get current email template
      const templateResponse = await authFetch('/api/email-template');
      const templateData = await templateResponse.json();

      if (!templateResponse.ok) {
        throw new Error(templateData.error || 'Failed to fetch email template');
      }

      // Update email template with theme colors
      const updatedTemplate = {
        ...templateData.template,
        colors: {
          primary: theme.colors.primary,
          secondary: theme.colors.secondary,
          accent: theme.colors.accent,
        },
      };

      const saveResponse = await authFetch('/api/email-template', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ template: updatedTemplate }),
      });

      if (!saveResponse.ok) {
        const error = await saveResponse.json();
        throw new Error(error.error || 'Failed to update email template');
      }

      showMessage('success', 'Email template colors synced with theme!');
    } catch (error: any) {
      showMessage('error', error.message);
    } finally {
      setSyncing(false);
    }
  }

  function showMessage(type: 'success' | 'error', text: string) {
    setMessage({ type, text });
    setTimeout(() => setMessage(null), 5000);
  }

  if (loading) {
    return (
      <div className="card">
        <div className="text-center py-8">
          <div className="inline-block animate-spin rounded-full h-12 w-12 border-t-4 border-b-4 border-primary"></div>
          <p className="mt-4 text-text/70">Loading theme settings...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="card">
        <div className="flex justify-between items-center mb-6">
          <div>
            <h2 className="text-2xl font-display">Theme & Design Settings</h2>
            <p className="text-text/70 mt-1">Customize the look and feel of your directory</p>
          </div>
          <div className="flex gap-3">
            <button onClick={handleReset} className="btn-outline">
              Reset to Default
            </button>
            <button onClick={handleSave} disabled={saving} className="btn-primary">
              {saving ? 'Saving...' : 'Save Theme'}
            </button>
          </div>
        </div>

        {message && (
          <div
            className={`mb-4 p-4 rounded-lg ${
              message.type === 'success'
                ? 'bg-green-100 border border-green-400 text-green-700'
                : 'bg-red-100 border border-red-400 text-red-700'
            }`}
          >
            {message.text}
          </div>
        )}

        <div className="space-y-6">
          {/* Site Name */}
          <div>
            <label className="block text-sm font-ui font-semibold mb-2">Site Name</label>
            <input
              type="text"
              value={theme.siteName}
              onChange={(e) => setTheme({ ...theme, siteName: e.target.value })}
              className="input max-w-md"
              placeholder={familyConfig.siteName}
            />
            <p className="text-xs text-text/60 mt-1">Displayed in the header and browser title</p>
          </div>

          {/* Family Tree Root Setting */}
          <div className="border-t pt-6">
            <h3 className="font-display text-lg mb-4">Family Tree Settings</h3>
            <div>
              <label className="block text-sm font-ui font-semibold mb-2">Root Family Member</label>
              <select
                value={theme.rootMemberId || ''}
                onChange={(e) => setTheme({ ...theme, rootMemberId: e.target.value || undefined })}
                className="input max-w-md"
              >
                <option value="">Auto-detect (first founder without parents)</option>
                {potentialRoots.map(m => (
                  <option key={m.id} value={m.id}>
                    {m.firstName} {m.lastName}
                    {m.birthDate ? ` (b. ${m.birthDate.split('-')[0]})` : ''}
                  </option>
                ))}
              </select>
              <p className="text-xs text-text/60 mt-1">
                Select the founding member whose family tree should be displayed. Their spouse will automatically be included.
              </p>
              {theme.rootMemberId && (
                <div className="mt-2 p-3 bg-amber-50 border border-amber-200 rounded-lg">
                  <p className="text-sm text-amber-800">
                    <strong>Selected:</strong>{' '}
                    {(() => {
                      const member = members.find(m => m.id === theme.rootMemberId);
                      if (!member) return 'Member not found';
                      const spouse = member.spouseId ? members.find(m => m.id === member.spouseId) : null;
                      return spouse
                        ? `${member.firstName} & ${spouse.firstName} ${member.lastName}`
                        : `${member.firstName} ${member.lastName}`;
                    })()}
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* Colors Section */}
          <div className="border-t pt-6">
            <h3 className="font-display text-lg mb-4">Color Scheme</h3>
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4">
              <div>
                <label className="block text-sm font-ui font-semibold mb-2">Primary</label>
                <div className="flex gap-2">
                  <input
                    type="color"
                    value={theme.colors.primary}
                    onChange={(e) =>
                      setTheme({
                        ...theme,
                        colors: { ...theme.colors, primary: e.target.value },
                      })
                    }
                    className="w-12 h-10 rounded cursor-pointer border border-gray-300"
                  />
                  <input
                    type="text"
                    value={theme.colors.primary}
                    onChange={(e) =>
                      setTheme({
                        ...theme,
                        colors: { ...theme.colors, primary: e.target.value },
                      })
                    }
                    className="input flex-1 text-sm"
                  />
                </div>
                <p className="text-xs text-text/60 mt-1">Buttons, links</p>
              </div>

              <div>
                <label className="block text-sm font-ui font-semibold mb-2">Secondary</label>
                <div className="flex gap-2">
                  <input
                    type="color"
                    value={theme.colors.secondary}
                    onChange={(e) =>
                      setTheme({
                        ...theme,
                        colors: { ...theme.colors, secondary: e.target.value },
                      })
                    }
                    className="w-12 h-10 rounded cursor-pointer border border-gray-300"
                  />
                  <input
                    type="text"
                    value={theme.colors.secondary}
                    onChange={(e) =>
                      setTheme({
                        ...theme,
                        colors: { ...theme.colors, secondary: e.target.value },
                      })
                    }
                    className="input flex-1 text-sm"
                  />
                </div>
                <p className="text-xs text-text/60 mt-1">Highlights, badges</p>
              </div>

              <div>
                <label className="block text-sm font-ui font-semibold mb-2">Accent</label>
                <div className="flex gap-2">
                  <input
                    type="color"
                    value={theme.colors.accent}
                    onChange={(e) =>
                      setTheme({
                        ...theme,
                        colors: { ...theme.colors, accent: e.target.value },
                      })
                    }
                    className="w-12 h-10 rounded cursor-pointer border border-gray-300"
                  />
                  <input
                    type="text"
                    value={theme.colors.accent}
                    onChange={(e) =>
                      setTheme({
                        ...theme,
                        colors: { ...theme.colors, accent: e.target.value },
                      })
                    }
                    className="input flex-1 text-sm"
                  />
                </div>
                <p className="text-xs text-text/60 mt-1">Borders, subtle elements</p>
              </div>

              <div>
                <label className="block text-sm font-ui font-semibold mb-2">Text</label>
                <div className="flex gap-2">
                  <input
                    type="color"
                    value={theme.colors.text}
                    onChange={(e) =>
                      setTheme({
                        ...theme,
                        colors: { ...theme.colors, text: e.target.value },
                      })
                    }
                    className="w-12 h-10 rounded cursor-pointer border border-gray-300"
                  />
                  <input
                    type="text"
                    value={theme.colors.text}
                    onChange={(e) =>
                      setTheme({
                        ...theme,
                        colors: { ...theme.colors, text: e.target.value },
                      })
                    }
                    className="input flex-1 text-sm"
                  />
                </div>
                <p className="text-xs text-text/60 mt-1">Main text color</p>
              </div>

              <div>
                <label className="block text-sm font-ui font-semibold mb-2">Background</label>
                <div className="flex gap-2">
                  <input
                    type="color"
                    value={theme.colors.background}
                    onChange={(e) =>
                      setTheme({
                        ...theme,
                        colors: { ...theme.colors, background: e.target.value },
                      })
                    }
                    className="w-12 h-10 rounded cursor-pointer border border-gray-300"
                  />
                  <input
                    type="text"
                    value={theme.colors.background}
                    onChange={(e) =>
                      setTheme({
                        ...theme,
                        colors: { ...theme.colors, background: e.target.value },
                      })
                    }
                    className="input flex-1 text-sm"
                  />
                </div>
                <p className="text-xs text-text/60 mt-1">Page background</p>
              </div>
            </div>
          </div>

          {/* Fonts Section */}
          <div className="border-t pt-6">
            <h3 className="font-display text-lg mb-4">Typography</h3>
            <div className="grid grid-cols-2 gap-4 max-w-xl">
              <div>
                <label className="block text-sm font-ui font-semibold mb-2">Display Font</label>
                <select
                  value={theme.fonts?.display || ''}
                  onChange={(e) =>
                    setTheme({
                      ...theme,
                      fonts: { ...theme.fonts!, display: e.target.value },
                    })
                  }
                  className="input"
                >
                  <option value="Cormorant Garamond">Cormorant Garamond (Default)</option>
                  <option value="Playfair Display">Playfair Display</option>
                  <option value="Lora">Lora</option>
                  <option value="Merriweather">Merriweather</option>
                  <option value="Georgia">Georgia</option>
                </select>
                <p className="text-xs text-text/60 mt-1">Headers and titles</p>
              </div>

              <div>
                <label className="block text-sm font-ui font-semibold mb-2">Body Font</label>
                <select
                  value={theme.fonts?.body || ''}
                  onChange={(e) =>
                    setTheme({
                      ...theme,
                      fonts: { ...theme.fonts!, body: e.target.value },
                    })
                  }
                  className="input"
                >
                  <option value="Raleway">Raleway (Default)</option>
                  <option value="Open Sans">Open Sans</option>
                  <option value="Lato">Lato</option>
                  <option value="Roboto">Roboto</option>
                  <option value="Inter">Inter</option>
                </select>
                <p className="text-xs text-text/60 mt-1">Body text and UI</p>
              </div>
            </div>
          </div>

          {/* Preview Section */}
          <div className="border-t pt-6">
            <h3 className="font-display text-lg mb-4">Preview</h3>
            <div
              className="rounded-lg p-6 border"
              style={{ backgroundColor: theme.colors.background }}
            >
              <h4
                className="text-2xl mb-2"
                style={{
                  color: theme.colors.text,
                  fontFamily: theme.fonts?.display || 'serif',
                }}
              >
                {theme.siteName}
              </h4>
              <p
                className="mb-4"
                style={{
                  color: theme.colors.text,
                  fontFamily: theme.fonts?.body || 'sans-serif',
                }}
              >
                This is a preview of how your theme will look. The colors and fonts you select above will be applied throughout the directory.
              </p>
              <div className="flex gap-3">
                <button
                  className="px-4 py-2 rounded-lg text-white font-semibold"
                  style={{ backgroundColor: theme.colors.primary }}
                >
                  Primary Button
                </button>
                <button
                  className="px-4 py-2 rounded-lg text-white font-semibold"
                  style={{ backgroundColor: theme.colors.secondary }}
                >
                  Secondary
                </button>
                <span
                  className="px-4 py-2 rounded-lg border-2"
                  style={{
                    borderColor: theme.colors.accent,
                    color: theme.colors.text,
                  }}
                >
                  Accent Border
                </span>
              </div>
            </div>
          </div>

          {/* Sync to Email */}
          <div className="border-t pt-6">
            <div className="bg-blue-50 border border-blue-200 rounded-lg p-4">
              <h4 className="font-ui font-semibold text-blue-800 mb-2">Sync Colors to Email Template</h4>
              <p className="text-sm text-blue-700 mb-3">
                Keep your email templates consistent with your site theme by syncing the primary, secondary, and accent colors.
              </p>
              <button
                onClick={syncToEmailTemplate}
                disabled={syncing}
                className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors font-ui font-semibold disabled:opacity-50"
              >
                {syncing ? 'Syncing...' : 'Sync Colors to Email Template'}
              </button>
            </div>
          </div>

          {/* Note about theme changes */}
          <div className="border-t pt-6">
            <div className="bg-green-50 border border-green-200 rounded-lg p-4">
              <p className="text-sm text-green-800 font-ui">
                <strong>Live Preview:</strong> Theme changes are applied immediately when you save.
                Colors update across the entire site in real-time.
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
