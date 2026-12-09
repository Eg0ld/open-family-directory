import { NextRequest } from 'next/server';
import { getRequestDb } from '@/lib/tenant';
import { requireAdmin, requireAdminWithCsrf } from '@/lib/api-auth';
import { applyRateLimit } from '@/lib/upstash-rate-limit';
import { validateThemeSettings } from '@/lib/validation';
import { logAuditEvent, getRequestMetadata } from '@/lib/audit-log';
import type { ThemeSettings } from '@/types';
import { familyConfig } from '@/family.config';

export const runtime = 'nodejs';

const DEFAULT_THEME: ThemeSettings = {
  siteName: familyConfig.siteName,
  colors: { ...familyConfig.defaultTheme.colors },
  fonts: { ...familyConfig.defaultTheme.fonts },
};

// GET - Get current theme settings (Admin only)
export async function GET(request: NextRequest) {
  // Apply rate limiting
  const { response: rateLimitResponse } = await applyRateLimit(request, 'standard');
  if (rateLimitResponse) return rateLimitResponse;

  const { response } = await requireAdmin(request);
  if (response) return response;

  try {
    const db = await getRequestDb();
    const doc = await db.collection('settings').doc('theme').get();

    if (!doc.exists) {
      // Return default theme if no custom theme exists
      return Response.json({ theme: DEFAULT_THEME });
    }

    return Response.json({ theme: doc.data() as ThemeSettings });
  } catch (error) {
    console.error('Error fetching theme settings:', error);
    return Response.json(
      { error: (error as Error).message || 'Failed to fetch theme settings' },
      { status: 500 }
    );
  }
}

// POST - Save theme settings (Admin only)
export async function POST(request: NextRequest) {
  // Apply rate limiting
  const { response: rateLimitResponse } = await applyRateLimit(request, 'admin');
  if (rateLimitResponse) return rateLimitResponse;

  // Require admin authentication AND CSRF
  const { response, auth } = await requireAdminWithCsrf(request);
  if (response) return response;

  const { ipAddress, userAgent } = getRequestMetadata(request);

  try {
    const db = await getRequestDb();
    const body = await request.json();
    const { theme } = body;

    if (!theme) {
      return Response.json({ error: 'Theme settings required' }, { status: 400 });
    }

    // Validate and sanitize theme settings (including color validation)
    const validation = validateThemeSettings(theme);
    if (!validation.valid) {
      await logAuditEvent('theme.update', auth.userId!, {
        userEmail: auth.email,
        ipAddress,
        userAgent,
        success: false,
        errorMessage: validation.errors.join('; '),
        details: { attemptedColors: theme.colors },
      });

      return Response.json(
        { error: 'Invalid theme settings', details: validation.errors },
        { status: 400 }
      );
    }

    // Build theme data with validated/sanitized values
    const themeData: ThemeSettings = {
      siteName: validation.sanitized!.siteName,
      colors: {
        primary: validation.sanitized!.colors.primary || DEFAULT_THEME.colors.primary,
        secondary: validation.sanitized!.colors.secondary || DEFAULT_THEME.colors.secondary,
        accent: validation.sanitized!.colors.accent || DEFAULT_THEME.colors.accent,
        text: validation.sanitized!.colors.text || DEFAULT_THEME.colors.text,
        background: validation.sanitized!.colors.background || DEFAULT_THEME.colors.background,
      },
      fonts: {
        display: validation.sanitized!.fonts?.display || DEFAULT_THEME.fonts?.display || '',
        body: validation.sanitized!.fonts?.body || DEFAULT_THEME.fonts?.body || '',
      },
      rootMemberId: validation.sanitized!.rootMemberId,
      updatedAt: new Date().toISOString(),
    };

    await db.collection('settings').doc('theme').set(themeData);

    // Audit log
    await logAuditEvent('theme.update', auth.userId!, {
      userEmail: auth.email,
      targetId: 'theme',
      targetType: 'settings',
      ipAddress,
      userAgent,
      success: true,
      details: {
        siteName: themeData.siteName,
        colors: themeData.colors,
      },
    });

    return Response.json({ success: true, theme: themeData });
  } catch (error) {
    console.error('Error saving theme settings:', error);

    await logAuditEvent('theme.update', auth.userId!, {
      userEmail: auth.email,
      ipAddress,
      userAgent,
      success: false,
      errorMessage: (error as Error).message,
    });

    return Response.json(
      { error: (error as Error).message || 'Failed to save theme settings' },
      { status: 500 }
    );
  }
}

// DELETE - Reset to default theme (Admin only)
export async function DELETE(request: NextRequest) {
  // Apply rate limiting
  const { response: rateLimitResponse } = await applyRateLimit(request, 'admin');
  if (rateLimitResponse) return rateLimitResponse;

  // Require admin authentication AND CSRF
  const { response, auth } = await requireAdminWithCsrf(request);
  if (response) return response;

  const { ipAddress, userAgent } = getRequestMetadata(request);

  try {
    const db = await getRequestDb();
    await db.collection('settings').doc('theme').set({
      ...DEFAULT_THEME,
      updatedAt: new Date().toISOString(),
    });

    // Audit log
    await logAuditEvent('theme.reset', auth.userId!, {
      userEmail: auth.email,
      targetId: 'theme',
      targetType: 'settings',
      ipAddress,
      userAgent,
      success: true,
      details: { resetTo: 'default' },
    });

    return Response.json({ success: true, theme: DEFAULT_THEME });
  } catch (error) {
    console.error('Error resetting theme settings:', error);

    await logAuditEvent('theme.reset', auth.userId!, {
      userEmail: auth.email,
      ipAddress,
      userAgent,
      success: false,
      errorMessage: (error as Error).message,
    });

    return Response.json(
      { error: (error as Error).message || 'Failed to reset theme settings' },
      { status: 500 }
    );
  }
}
