import { SCENARIO_ARCHETYPES, type ScenarioArchetype } from '@/lib/content/scenario-archetypes';

const SCENARIO_PREFIX_RE = /^Scenario\s+\d+\s*[:—–-]\s*/i;

/**
 * Canonical short scenario names used everywhere in the app (Issue #189).
 */
export const SCENARIO_ARCHETYPE_SHORT_NAMES: Readonly<Record<ScenarioArchetype, string>> = {
  A1: 'Customer support',
  A2: 'Code generation',
  A3: 'Multi-agent research',
  A4: 'Developer productivity',
  A5: 'Claude Code in CI',
  A6: 'Data extraction',
} as const;

const NORMALIZED_NAME_TO_ARCHETYPE: Readonly<Record<string, ScenarioArchetype>> = {
  // Archetype codes
  a1: 'A1',
  a2: 'A2',
  a3: 'A3',
  a4: 'A4',
  a5: 'A5',
  a6: 'A6',
  // Official Exam Guide names
  'customer support resolution agent': 'A1',
  'code generation with claude code': 'A2',
  'multi-agent research system': 'A3',
  'multi agent research system': 'A3',
  'developer productivity with claude': 'A4',
  'claude code for continuous integration': 'A5',
  'structured data extraction': 'A6',
  // Short names (idempotent)
  'customer support': 'A1',
  'code generation': 'A2',
  'multi-agent research': 'A3',
  'multi agent research': 'A3',
  'developer productivity': 'A4',
  'claude code in ci': 'A5',
  'data extraction': 'A6',
};

function normalizeScenarioLookupKey(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Normalizes a scenario archetype code (`A1`..`A6`), official exam-guide name,
 * or app short name to its canonical `ScenarioArchetype`, or `null` if unknown.
 */
export function normalizeScenarioArchetype(
  raw: string | null | undefined
): ScenarioArchetype | null {
  if (typeof raw !== 'string') return null;
  const key = normalizeScenarioLookupKey(raw);
  if (!key) return null;
  return NORMALIZED_NAME_TO_ARCHETYPE[key] ?? null;
}

export interface ScenarioShortNameInput {
  archetype?: string | null;
  title?: string | null;
  scenarioNumber?: number | null;
}

/**
 * Resolves a scenario's canonical short name from its archetype or exam-guide name,
 * returning `null` if neither maps to one of the 6 exam scenarios.
 */
export function resolveScenarioShortNameOrNull(
  input: string | ScenarioShortNameInput | null | undefined
): string | null {
  if (!input) return null;
  if (typeof input === 'string') {
    const direct = normalizeScenarioArchetype(input);
    if (direct) return SCENARIO_ARCHETYPE_SHORT_NAMES[direct];
    const stripped = stripScenarioPrefix(input);
    const fromStripped = normalizeScenarioArchetype(stripped);
    return fromStripped ? SCENARIO_ARCHETYPE_SHORT_NAMES[fromStripped] : null;
  }

  const fromArchetype = normalizeScenarioArchetype(input.archetype);
  if (fromArchetype) {
    return SCENARIO_ARCHETYPE_SHORT_NAMES[fromArchetype];
  }

  if (typeof input.title === 'string' && input.title.trim()) {
    const fromTitle = normalizeScenarioArchetype(input.title);
    if (fromTitle) return SCENARIO_ARCHETYPE_SHORT_NAMES[fromTitle];
    const fromStrippedTitle = normalizeScenarioArchetype(stripScenarioPrefix(input.title));
    if (fromStrippedTitle) return SCENARIO_ARCHETYPE_SHORT_NAMES[fromStrippedTitle];
  }

  return null;
}

/**
 * Returns the canonical short name for a scenario, falling back to `Scenario N`
 * only if neither archetype nor title matches one of the 6 exam scenarios.
 */
export function getScenarioShortName(
  input: string | ScenarioShortNameInput | null | undefined
): string {
  const resolved = resolveScenarioShortNameOrNull(input);
  if (resolved) return resolved;
  if (input && typeof input === 'object') {
    if (typeof input.scenarioNumber === 'number' && Number.isFinite(input.scenarioNumber)) {
      return `Scenario ${input.scenarioNumber}`;
    }
    if (typeof input.title === 'string' && input.title.trim()) {
      return stripScenarioPrefix(input.title);
    }
  } else if (typeof input === 'string' && input.trim()) {
    return stripScenarioPrefix(input);
  }
  return 'Scenario';
}

export { SCENARIO_ARCHETYPES };

/**
 * Strips any leading `Scenario N:` / `Scenario N —` / `Scenario N -` prefix from a scenario title
 * so surfaces that render the scenario number never produce doubled `"Scenario 1: Scenario 1:"` labels.
 */
export function stripScenarioPrefix(title: string): string {
  const trimmed = title.trim();
  let current = trimmed;
  while (SCENARIO_PREFIX_RE.test(current)) {
    const next = current.replace(SCENARIO_PREFIX_RE, '').trim();
    if (!next || next === current) break;
    current = next;
  }
  return current || trimmed;
}

/**
 * Formats a scenario heading cleanly as `Scenario N: <cleanTitle>` without doubled prefixes.
 */
export function formatScenarioHeading(scenarioNumber: number, title: string): string {
  const cleanTitle = stripScenarioPrefix(title);
  if (!cleanTitle || /^Scenario\s+\d+$/i.test(cleanTitle)) {
    return `Scenario ${scenarioNumber}`;
  }
  return `Scenario ${scenarioNumber}: ${cleanTitle}`;
}
