/**
 * Open Family Directory — single source of truth for branding & features.
 *
 * SELF-HOST: edit the values below once; they drive site name, default theme,
 * fonts, and which features are enabled. Admins can still tweak colors / site
 * name live from the in-app Theme settings (stored in the `settings/theme`
 * Firestore doc), which override these defaults at runtime.
 *
 * MANAGED: `deploymentMode` becomes 'managed' and per-family branding is read
 * from each tenant's `settings/theme` doc instead of this file.
 *
 * NOTE: `fonts` here only set the CSS font-family used by the theme. The actual
 * webfonts are loaded at build time in `app/layout.tsx` via next/font — to swap
 * to a different font family you must also update the imports there.
 */

export type DeploymentMode = 'self-host' | 'managed';

export interface FamilyConfig {
  /** Display name used in titles, emails, and the login screen. */
  siteName: string;
  /** Family name used in email signatures, e.g. "Smith Family" -> "The Smith Family". */
  familyName: string;
  /** Short description used in page metadata. */
  description: string;
  /** Where access requests / questions should be directed (shown to unauthorized users). */
  supportContact: string;
  /** 'self-host' (single family) or 'managed' (multi-tenant SaaS). */
  deploymentMode: DeploymentMode;
  /** Default theme; overridden at runtime by the `settings/theme` Firestore doc. */
  defaultTheme: {
    colors: {
      primary: string;
      secondary: string;
      accent: string;
      text: string;
      background: string;
    };
    fonts: {
      display: string;
      body: string;
    };
  };
  /** Toggle optional features off if a family does not want them. */
  featureFlags: {
    emailsEnabled: boolean;
    pdfEnabled: boolean;
    googleAuth: boolean;
  };
  /**
   * Wording used for deceased family members. Defaults are neutral; a family
   * with its own tradition sets these values (for example a marker such as
   * `z"l` and a line such as "May {pronoun} memory be a blessing").
   */
  memorial: {
    /** Short marker printed before a deceased member's name in the PDF, e.g. `z"l`. Empty for none. */
    marker: string;
    /**
     * Line shown with a deceased member in the tree view, and used as the PDF
     * legend. `{pronoun}` becomes "his", "her" or "their" by gender.
     */
    line: string;
    /** Title of the PDF's memorial (anniversary) page and its table-of-contents entry. */
    pageTitle: string;
  };
  /** Family member ID to use as the root of the tree (optional). */
  rootMemberId?: string;
}

export const familyConfig: FamilyConfig = {
  // Env overrides let the setup wizard (`npm run setup`) configure branding
  // without touching this file. Hardcode here for the long-term source of
  // truth once you've finalized your branding.
  siteName: process.env.NEXT_PUBLIC_SITE_NAME || 'Family Directory',
  familyName: process.env.NEXT_PUBLIC_FAMILY_NAME || 'Family',
  description:
    process.env.NEXT_PUBLIC_SITE_DESCRIPTION || 'A modern family directory and tree visualization',
  supportContact: process.env.NEXT_PUBLIC_SUPPORT_CONTACT || 'your-admin@example.com',
  deploymentMode:
    (process.env.NEXT_PUBLIC_DEPLOYMENT_MODE as DeploymentMode) ?? 'self-host',
  defaultTheme: {
    colors: {
      primary: '#D77A69',
      secondary: '#DAA520',
      accent: '#BFA674',
      text: '#3C2B1F',
      background: '#FDF8F5',
    },
    fonts: {
      display: 'Playfair Display',
      body: 'Crimson Text',
    },
  },
  featureFlags: {
    emailsEnabled: true,
    pdfEnabled: true,
    googleAuth: true,
  },
  memorial: {
    marker: '',
    line: 'In loving memory',
    pageTitle: 'In Memoriam',
  },
};

export default familyConfig;
