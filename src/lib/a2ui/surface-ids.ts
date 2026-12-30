/**
 * Surface ids and the catalog id, with no imports at all.
 *
 * Client code imports these from here, never from `ccaf-catalog-shared.ts`: that module builds the
 * widget schemas when it loads, so one id import pulls zod and `@a2ui/web_core` into the first
 * page load of every Lesson and Debrief.
 */
export const CCAF_CATALOG_ID =
  'https://introspect.app/catalogs/ccaf/v1/catalog.json' as const;

export const MAX_SURFACE_ID_LENGTH = 60 as const;

/** Same pattern as `isValidUax31Identifier` in `@a2ui/web_core`; a test compares the two. */
const UAX31_IDENTIFIER = /^[\p{XID_Start}_][\p{XID_Continue}]*$/u;

export function isValidUax31Identifier(name: string): boolean {
  return UAX31_IDENTIFIER.test(name);
}

export function assertValidUax31Identifier(id: string, label = 'identifier'): void {
  if (!isValidUax31Identifier(id)) {
    throw new Error(`Invalid UAX #31 ${label}: "${id}"`);
  }
}

/**
 * Guarantees every A2UI v1.0 surfaceId and component id is a valid UAX #31 identifier
 * (no hyphens, starts with letter or underscore).
 */
export function makeUax31Id(prefix: string, raw: string): string {
  const cleanPrefix = prefix.replace(/[^A-Za-z0-9_]/g, '_').replace(/^[^A-Za-z_]/, 's_');
  const cleanRaw = raw.replace(/[^A-Za-z0-9_]/g, '_').replace(/^_+/, '');
  const candidate = `${cleanPrefix}_${cleanRaw || Date.now().toString(36)}`
    .replace(/_+/g, '_')
    .slice(0, 60);
  if (!isValidUax31Identifier(candidate)) {
    return `${cleanPrefix}_${Date.now().toString(36)}`;
  }
  return candidate;
}

/**
 * Canonical Stage surfaceId: strictly UAX #31 `stage_<instanceId>`.
 */
export function makeStageSurfaceId(instanceId: string): string {
  const trimmed = instanceId.trim();
  if (trimmed.startsWith('stage_') && isValidUax31Identifier(trimmed) && trimmed.length <= 60) {
    return trimmed;
  }
  return makeUax31Id('stage', trimmed.replace(/^stage_/, ''));
}

/**
 * Canonical Inline surfaceId: strictly UAX #31 `inline_<instanceId>`.
 */
export function makeInlineSurfaceId(instanceId: string): string {
  const trimmed = instanceId.trim();
  if (trimmed.startsWith('inline_') && isValidUax31Identifier(trimmed) && trimmed.length <= 60) {
    return trimmed;
  }
  return makeUax31Id('inline', trimmed.replace(/^inline_/, ''));
}
