/**
 * Input validation utilities for API endpoints
 */

/**
 * Validate a hex color code
 * Accepts: #RGB, #RRGGBB (with or without #)
 */
export function isValidHexColor(color: string): boolean {
  if (typeof color !== 'string') return false;

  // Remove # if present
  const hex = color.startsWith('#') ? color.slice(1) : color;

  // Must be 3 or 6 hex characters
  return /^[0-9A-Fa-f]{3}$|^[0-9A-Fa-f]{6}$/.test(hex);
}

/**
 * Normalize a hex color to #RRGGBB format
 */
export function normalizeHexColor(color: string): string | null {
  if (!isValidHexColor(color)) return null;

  let hex = color.startsWith('#') ? color.slice(1) : color;

  // Expand shorthand (#RGB to #RRGGBB)
  if (hex.length === 3) {
    hex = hex
      .split('')
      .map(c => c + c)
      .join('');
  }

  return `#${hex.toUpperCase()}`;
}

/**
 * Validate theme colors object
 */
export function validateThemeColors(colors: Record<string, string>): {
  valid: boolean;
  errors: string[];
  normalized: Record<string, string>;
} {
  const errors: string[] = [];
  const normalized: Record<string, string> = {};
  const requiredColors = ['primary', 'secondary', 'accent', 'text', 'background'];

  for (const key of requiredColors) {
    const color = colors[key];

    if (!color) {
      errors.push(`Missing required color: ${key}`);
      continue;
    }

    const normalizedColor = normalizeHexColor(color);
    if (!normalizedColor) {
      errors.push(`Invalid color format for ${key}: "${color}" (expected hex like #FF5733)`);
    } else {
      normalized[key] = normalizedColor;
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    normalized,
  };
}

/**
 * Validate email format
 */
export function isValidEmail(email: string): boolean {
  if (typeof email !== 'string') return false;

  // Basic email regex - not perfect but catches most issues
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  return emailRegex.test(email) && email.length <= 254;
}

/**
 * Sanitize a string for safe storage
 * Removes potentially dangerous characters
 */
export function sanitizeString(input: string, maxLength = 1000): string {
  if (typeof input !== 'string') return '';

  return input
    .trim()
    .slice(0, maxLength)
    // Remove null bytes
    .replace(/\0/g, '')
    // Remove control characters except newlines and tabs
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
}

/**
 * Validate a date string in YYYY-MM-DD format
 */
export function isValidDateString(dateStr: string): boolean {
  if (typeof dateStr !== 'string') return false;

  const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
  if (!dateRegex.test(dateStr)) return false;

  const date = new Date(dateStr);
  return !isNaN(date.getTime());
}

/**
 * Validate font family name (basic check)
 */
export function isValidFontFamily(font: string): boolean {
  if (typeof font !== 'string') return false;

  // Allow alphanumeric, spaces, and common punctuation
  // Max 100 chars, no special characters that could cause issues
  return /^[a-zA-Z0-9\s\-',]+$/.test(font) && font.length <= 100;
}

/**
 * Validate a site name
 */
export function isValidSiteName(name: string): boolean {
  if (typeof name !== 'string') return false;

  const sanitized = sanitizeString(name, 100);
  return sanitized.length >= 1 && sanitized.length <= 100;
}

/**
 * Validate and sanitize theme settings
 */
export interface ThemeValidationResult {
  valid: boolean;
  errors: string[];
  sanitized?: {
    siteName: string;
    colors: Record<string, string>;
    fonts?: {
      display?: string;
      body?: string;
    };
    rootMemberId?: string;
  };
}

export function validateThemeSettings(theme: Record<string, unknown>): ThemeValidationResult {
  const errors: string[] = [];

  // Validate site name
  if (!theme.siteName || typeof theme.siteName !== 'string') {
    errors.push('Site name is required');
  } else if (!isValidSiteName(theme.siteName as string)) {
    errors.push('Site name must be 1-100 characters');
  }

  // Validate colors
  if (!theme.colors || typeof theme.colors !== 'object') {
    errors.push('Colors object is required');
  } else {
    const colorValidation = validateThemeColors(theme.colors as Record<string, string>);
    if (!colorValidation.valid) {
      errors.push(...colorValidation.errors);
    }
  }

  // Validate fonts (optional)
  if (theme.fonts && typeof theme.fonts === 'object') {
    const fonts = theme.fonts as Record<string, string>;
    if (fonts.display && !isValidFontFamily(fonts.display)) {
      errors.push('Invalid display font name');
    }
    if (fonts.body && !isValidFontFamily(fonts.body)) {
      errors.push('Invalid body font name');
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  // Build sanitized output
  const colorValidation = validateThemeColors(theme.colors as Record<string, string>);
  const fonts = theme.fonts as Record<string, string> | undefined;

  return {
    valid: true,
    errors: [],
    sanitized: {
      siteName: sanitizeString(theme.siteName as string, 100),
      colors: colorValidation.normalized,
      fonts: fonts
        ? {
            display: fonts.display ? sanitizeString(fonts.display, 100) : undefined,
            body: fonts.body ? sanitizeString(fonts.body, 100) : undefined,
          }
        : undefined,
      rootMemberId: theme.rootMemberId
        ? sanitizeString(theme.rootMemberId as string, 100)
        : undefined,
    },
  };
}
