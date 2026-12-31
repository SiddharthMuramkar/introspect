/**
 * Single source of truth for the learner-facing product identity.
 * Internal cookies, storage prefixes, HTTP headers, catalog URIs,
 * WorkOS metadata keys, database/env/package names, and infra keep `introspect`.
 */
export const PRODUCT_NAME = 'Introclaude' as const;
export const SUPPORT_EMAIL = 'support@introclaude.online' as const;
export const PRODUCT_TAGLINE = 'Claude Certified Architect exam prep' as const;
export const PRODUCT_DESCRIPTION =
  'Lessons, labs and a tutor for the Claude Certified Architect – Foundations exam.' as const;

export const APPEARANCE_STORAGE_KEY = 'introclaude-appearance' as const;

/**
 * Tiny pre-paint script that restores a persisted Light/Dark choice onto
 * `document.documentElement.dataset.appearance` before CSS evaluates `light-dark()`.
 * Leaves React-managed `<meta name="color-scheme">` untouched pre-hydration so Next.js
 * never duplicates it; `AppearanceControl` syncs `<meta>` post-hydration.
 * Exported here so `layout.tsx` renders the exact bytes hashed by `proxy.ts` CSP.
 */
export const APPEARANCE_INIT_SCRIPT = `(function(){try{var v=localStorage.getItem(${JSON.stringify(
  APPEARANCE_STORAGE_KEY
)});if(v==='light'||v==='dark'){document.documentElement.dataset.appearance=v;}}catch(e){}})();`;

/** Canonical brand hex colors used exclusively by browser/OS metadata and OG image rendering. */
export const BRAND_COLORS = {
  lightCanvas: '#F5F5F7',
  darkCanvas: '#0F1115',
  darkSurface: '#1B1E25',
  lightInk: '#1D1D1F',
  darkInk: '#F5F5F7',
  darkInkMuted: '#B2B8C5',
  accentLight: '#0071E3',
  accentDark: '#0068D6',
  accentHighlight: '#5AA9FF',
  white: '#FFFFFF',
} as const;
