/**
 * Central versionless Exam code registry and entity-ID prefix classifier.
 *
 * SERVER-ONLY MODULE: Do NOT import at runtime from any `'use client'` file or
 * shared browser helper (such as `learner-copy.ts` or `scenario-labels.ts`).
 * Isolation is enforced by `tests/content/client-contract-import-guard.test.ts`
 * rather than Next.js's `server-only` package so `tsx`-executed CLI scripts
 * (`pnpm content:cli`) run cleanly.
 */

export const PRODUCTION_EXAM_CODES = ['ccar-f', 'ccdv-f', 'ccar-p', 'ccdv-p'] as const;
export type ProductionExamCode = (typeof PRODUCTION_EXAM_CODES)[number];

export const TEST_ONLY_EXAM_CODES = ['demo-f'] as const;
export type TestOnlyExamCode = (typeof TEST_ONLY_EXAM_CODES)[number];

export type ExamCode = ProductionExamCode | TestOnlyExamCode;

export type ExamPrefixStem = 'ccdvf' | 'ccarp' | 'ccdvp' | 'demof';
export type ReservedEntityIdPrefix = `${ExamPrefixStem}-`;
export type ReservedWidgetIdPrefix = `${ExamPrefixStem}_`;
export type ReservedExamPrefix = ReservedEntityIdPrefix | ReservedWidgetIdPrefix;

export const RESERVED_ENTITY_ID_PREFIXES: readonly ReservedEntityIdPrefix[] = [
  'ccdvf-',
  'ccarp-',
  'ccdvp-',
  'demof-',
] as const;

export const RESERVED_WIDGET_ID_PREFIXES: readonly ReservedWidgetIdPrefix[] = [
  'ccdvf_',
  'ccarp_',
  'ccdvp_',
  'demof_',
] as const;

export const ALL_RESERVED_EXAM_PREFIXES: readonly ReservedExamPrefix[] = [
  'ccdvf-',
  'ccdvf_',
  'ccarp-',
  'ccarp_',
  'ccdvp-',
  'ccdvp_',
  'demof-',
  'demof_',
] as const;

export interface ExamRegistryEntry {
  readonly code: ExamCode;
  readonly liveRowId: number;
  /** Bare prefix stem without separator (`null` for unprefixed `ccar-f`). */
  readonly prefixStem: ExamPrefixStem | null;
  /** Hyphenated entity ID prefix (`null` for unprefixed `ccar-f`). */
  readonly idPrefix: ReservedEntityIdPrefix | null;
  /** Underscore widget asset ID prefix (`null` for unprefixed `ccar-f`). */
  readonly widgetPrefix: ReservedWidgetIdPrefix | null;
  readonly shortName: string;
  readonly fullName: string;
  readonly acceptedAliases: readonly string[];
  readonly testOnly: boolean;
}

export class UnknownExamCodeError extends Error {
  readonly rawInput: string;

  constructor(rawInput: string, detail?: string) {
    const suffix = detail ? `: ${detail}` : '';
    super(`Unknown exam code "${rawInput}"${suffix}`);
    this.name = 'UnknownExamCodeError';
    this.rawInput = rawInput;
  }
}

export const PRODUCTION_EXAM_REGISTRY: readonly ExamRegistryEntry[] = [
  {
    code: 'ccar-f',
    liveRowId: 1,
    prefixStem: null,
    idPrefix: null,
    widgetPrefix: null,
    shortName: 'Architect – Foundations',
    fullName: 'Claude Certified Architect – Foundations',
    acceptedAliases: ['CCA-F', 'CCAR-F', 'ccar-f-v1.2'],
    testOnly: false,
  },
  {
    code: 'ccdv-f',
    liveRowId: 2,
    prefixStem: 'ccdvf',
    idPrefix: 'ccdvf-',
    widgetPrefix: 'ccdvf_',
    shortName: 'Developer – Foundations',
    fullName: 'Claude Certified Developer – Foundations',
    acceptedAliases: ['CCDV-F', 'ccdv-f-v1.1'],
    testOnly: false,
  },
  {
    code: 'ccar-p',
    liveRowId: 3,
    prefixStem: 'ccarp',
    idPrefix: 'ccarp-',
    widgetPrefix: 'ccarp_',
    shortName: 'Architect – Professional',
    fullName: 'Claude Certified Architect – Professional',
    acceptedAliases: ['CCAR-P', 'ccar-p-v1.1'],
    testOnly: false,
  },
  {
    code: 'ccdv-p',
    liveRowId: 4,
    prefixStem: 'ccdvp',
    idPrefix: 'ccdvp-',
    widgetPrefix: 'ccdvp_',
    shortName: 'Developer – Professional',
    fullName: 'Claude Certified Developer – Professional',
    acceptedAliases: ['CCDV-P', 'ccdv-p-v1.0'],
    testOnly: false,
  },
] as const;

const DEMO_F_REGISTRY_ENTRY: ExamRegistryEntry = {
  code: 'demo-f',
  liveRowId: 90,
  prefixStem: 'demof',
  idPrefix: 'demof-',
  widgetPrefix: 'demof_',
  shortName: 'Demo – Foundations',
  fullName: 'Claude Certified Demo – Foundations',
  acceptedAliases: ['DEMO-F'],
  testOnly: true,
};

const ALL_ENTRIES: readonly ExamRegistryEntry[] = [
  ...PRODUCTION_EXAM_REGISTRY,
  DEMO_F_REGISTRY_ENTRY,
];

const ENTRY_BY_CODE: ReadonlyMap<ExamCode, ExamRegistryEntry> = new Map(
  ALL_ENTRIES.map((entry) => [entry.code, entry])
);

const ENTRY_BY_LIVE_ROW_ID: ReadonlyMap<number, ExamRegistryEntry> = new Map(
  ALL_ENTRIES.map((entry) => [entry.liveRowId, entry])
);

const CODE_BY_NORMALIZED_TOKEN: ReadonlyMap<string, ExamCode> = new Map(
  ALL_ENTRIES.flatMap((entry) => [
    [entry.code.toLowerCase(), entry.code] as const,
    ...entry.acceptedAliases.map((alias) => [alias.toLowerCase(), entry.code] as const),
  ])
);

const PREFIX_TO_EXAM_CODE: ReadonlyArray<readonly [ReservedExamPrefix, ExamCode]> = [
  ['ccdvf-', 'ccdv-f'],
  ['ccdvf_', 'ccdv-f'],
  ['ccarp-', 'ccar-p'],
  ['ccarp_', 'ccar-p'],
  ['ccdvp-', 'ccdv-p'],
  ['ccdvp_', 'ccdv-p'],
  ['demof-', 'demo-f'],
  ['demof_', 'demo-f'],
];

/**
 * Returns true only when the non-production test-adapter gate is enabled
 * (`NODE_ENV === 'test' || INTROSPECT_TEST_ADAPTERS === '1'`), and strictly false whenever
 * `NODE_ENV === 'production'` or `VERCEL_ENV` is `'production'` or `'preview'`.
 *
 * When enabled, the synthetic `demo-f` exam code and `demof-`/`demof_` prefixes are active.
 */
export function isTestExamEnvironment(): boolean {
  if (
    process.env.NODE_ENV === 'production' ||
    process.env.VERCEL_ENV === 'production' ||
    process.env.VERCEL_ENV === 'preview'
  ) {
    return false;
  }
  return (
    process.env.NODE_ENV === 'test' ||
    process.env.INTROSPECT_TEST_ADAPTERS === '1'
  );
}

/**
 * Lists all production Exam registry entries (`ccar-f`, `ccdv-f`, `ccar-p`, `ccdv-p`),
 * always excluding test-only `demo-f`.
 */
export function listProductionExams(): readonly ExamRegistryEntry[] {
  return PRODUCTION_EXAM_REGISTRY;
}

/**
 * Lists currently registered Exam entries for the active environment
 * (includes `demo-f` strictly when `isTestExamEnvironment()` is true).
 */
export function listRegisteredExams(): readonly ExamRegistryEntry[] {
  return isTestExamEnvironment() ? ALL_ENTRIES : PRODUCTION_EXAM_REGISTRY;
}

/**
 * Trims surrounding whitespace and normalizes a canonical Exam code or accepted alias
 * case-insensitively to its versionless canonical `ExamCode`.
 *
 * - `CCA-F`, `CCAR-F`, `ccar-f-v1.2`, `ccar-f` -> `'ccar-f'`
 * - `CCDV-F`, `ccdv-f-v1.1`, `ccdv-f` -> `'ccdv-f'`
 * - `CCAR-P`, `ccar-p-v1.1`, `ccar-p` -> `'ccar-p'`
 * - `CCDV-P`, `ccdv-p-v1.0`, `ccdv-p` -> `'ccdv-p'`
 * - `DEMO-F` / `demo-f` -> `'demo-f'` (ONLY when `isTestExamEnvironment()` is true; throws otherwise)
 *
 * Always throws `UnknownExamCodeError` on unrecognized inputs and never falls back to `ccar-f`.
 */
export function normalizeExamCode(raw: string): ExamCode {
  if (typeof raw !== 'string') {
    throw new UnknownExamCodeError(String(raw), 'expected a string');
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new UnknownExamCodeError(raw, 'exam code cannot be empty');
  }
  const resolved = CODE_BY_NORMALIZED_TOKEN.get(trimmed.toLowerCase());
  if (!resolved) {
    throw new UnknownExamCodeError(raw);
  }
  const entry = ENTRY_BY_CODE.get(resolved)!;
  if (entry.testOnly && !isTestExamEnvironment()) {
    throw new UnknownExamCodeError(raw);
  }
  return resolved;
}

/**
 * Returns true iff `raw` normalizes to a registered Exam code in the active environment.
 */
export function isRegisteredExamCode(raw: string): boolean {
  try {
    normalizeExamCode(raw);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves a canonical Exam code or accepted alias to its registry metadata row.
 * Throws `UnknownExamCodeError` on unknown codes or test-only `demo-f` when `isTestExamEnvironment()` is false.
 */
export function getExamRegistryEntry(examCodeOrAlias: string): ExamRegistryEntry {
  const code = normalizeExamCode(examCodeOrAlias);
  return ENTRY_BY_CODE.get(code)!;
}

/**
 * Resolves an Exam registry entry by its numeric live-row ID (1, 2, 3, 4; or 90 in tests).
 * Throws `UnknownExamCodeError` if unrecognized or if `90` is requested when `isTestExamEnvironment()` is false.
 */
export function getExamByLiveRowId(liveRowId: number): ExamRegistryEntry {
  if (!Number.isInteger(liveRowId)) {
    throw new UnknownExamCodeError(String(liveRowId), 'live row ID must be an integer');
  }
  const entry = ENTRY_BY_LIVE_ROW_ID.get(liveRowId);
  if (!entry || (entry.testOnly && !isTestExamEnvironment())) {
    throw new UnknownExamCodeError(String(liveRowId), 'unknown live row ID');
  }
  return entry;
}

/**
 * Returns the matching reserved Exam prefix (`ccdvf-`, `ccdvf_`, `ccarp-`, `ccarp_`,
 * `ccdvp-`, `ccdvp_`, `demof-`, `demof_`) if `id` starts with one (case-insensitively
 * after trimming), or `null` otherwise. Always includes `demof-`/`demof_` regardless
 * of `NODE_ENV` so Architect Foundations clash guards reject them in every environment.
 */
export function findReservedExamPrefix(id: string): ReservedExamPrefix | null {
  if (typeof id !== 'string') return null;
  const lower = id.trim().toLowerCase();
  for (const [prefix] of PREFIX_TO_EXAM_CODE) {
    if (lower.startsWith(prefix)) {
      return prefix;
    }
  }
  return null;
}

/**
 * Returns true iff `id` begins with any reserved non-`ccar-f` Exam prefix.
 */
export function hasReservedExamPrefix(id: string): boolean {
  return findReservedExamPrefix(id) !== null;
}

/**
 * Classifies an entity or widget ID to its owning `ExamCode` strictly from reserved prefixes:
 * - `ccdvf-` / `ccdvf_` -> `'ccdv-f'`
 * - `ccarp-` / `ccarp_` -> `'ccar-p'`
 * - `ccdvp-` / `ccdvp_` -> `'ccdv-p'`
 * - `demof-` / `demof_` -> `'demo-f'` when `NODE_ENV === 'test'`; throws `UnknownExamCodeError` otherwise
 * - no reserved prefix  -> `'ccar-f'`
 *
 * Throws `UnknownExamCodeError` on empty/non-string IDs.
 */
export function examOfId(id: string): ExamCode {
  if (typeof id !== 'string' || id.trim().length === 0) {
    throw new UnknownExamCodeError(String(id), 'entity ID cannot be empty');
  }
  const lower = id.trim().toLowerCase();
  for (const [prefix, examCode] of PREFIX_TO_EXAM_CODE) {
    if (lower.startsWith(prefix)) {
      const entry = ENTRY_BY_CODE.get(examCode)!;
      if (entry.testOnly && !isTestExamEnvironment()) {
        throw new UnknownExamCodeError(id, `reserved test-only prefix "${prefix}" is not registered outside tests`);
      }
      return examCode;
    }
  }
  return 'ccar-f';
}

/**
 * Checks whether a hyphen-prefixed entity ID satisfies the prefix expectation for `examCode`:
 * - For `ccar-f`: must NOT start with any reserved Exam prefix.
 * - For prefixed exams: must start with the exact lowercase `<p>-` prefix.
 */
export function hasExpectedEntityPrefix(id: string, examCode: ExamCode): boolean {
  const entry = getExamRegistryEntry(examCode);
  if (entry.idPrefix === null) {
    return !hasReservedExamPrefix(id);
  }
  return id.startsWith(entry.idPrefix);
}

/**
 * Checks whether a widget asset ID satisfies the prefix expectation for `examCode`:
 * - For `ccar-f`: must NOT start with any reserved Exam prefix.
 * - For prefixed exams: must start with the exact lowercase `<p>_` widget prefix.
 */
export function hasExpectedWidgetPrefix(id: string, examCode: ExamCode): boolean {
  const entry = getExamRegistryEntry(examCode);
  if (entry.widgetPrefix === null) {
    return !hasReservedExamPrefix(id);
  }
  return id.startsWith(entry.widgetPrefix);
}
